import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { documentKindNames, secretKinds, sourceLimits, type DocumentKind, type SourceAccount, type SourceReadView } from "../../../../../packages/shared/src/sources.js";
import { StateSeal } from "../sealed.js";
import { RunnerError } from "../../protocol.js";
import { fit, type BoundItem, type DocumentAdapter } from "./document-http.js";
import { feishuAdapter } from "./feishu.js";
import { googleDriveAdapter } from "./google-drive.js";
import { notionAdapter } from "./notion.js";

const DIRECTORY = "sources";
const FILE_BYTES = 64 * 1024;

export const hostDocumentKinds: readonly DocumentKind[] = secretKinds;

const adapters: Partial<Record<DocumentKind, DocumentAdapter>> = { notion: notionAdapter, "google-drive": googleDriveAdapter, feishu: feishuAdapter };

interface KeptAccount extends SourceAccount { secret: string }

export function documentAdapter(provider: unknown): { kind: DocumentKind; adapter: DocumentAdapter } {
  const adapter = typeof provider === "string" ? adapters[provider as DocumentKind] : undefined;
  if (!adapter) {
    throw new RunnerError(400, `A host keeps an account for ${hostDocumentKinds.map(kind => documentKindNames[kind]).join(", ")}: each signs in with a secret its person pastes. The others sign in on a page that comes back to a Pikibun server, and the mesh has none`);
  }
  return { kind: provider as DocumentKind, adapter };
}

export class HostSources {
  readonly #folder: string;
  #turn: Promise<unknown> = Promise.resolve();
  readonly #seal: StateSeal;

  constructor(directory: string, private readonly now: () => number) {
    this.#folder = join(directory, DIRECTORY);
    this.#seal = StateSeal.for(dirname(directory));
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(work, work);
    this.#turn = done.catch(() => {});
    return done;
  }

  async #kept(provider: DocumentKind): Promise<KeptAccount | undefined> {
    try {
      const path = join(this.#folder, `${provider}.json`);
      const found = await lstat(path);
      if (!found.isFile() || found.size > FILE_BYTES) return undefined;
      const value = JSON.parse(await this.#seal.read(path)) as Partial<KeptAccount> & { version?: unknown };
      if (value.version !== 1 || value.provider !== provider || typeof value.secret !== "string" || !value.secret || typeof value.name !== "string" || typeof value.createdAt !== "string") return undefined;
      return { provider, method: "secret", name: value.name, createdAt: value.createdAt, secret: value.secret };
    } catch {
      return undefined;
    }
  }

  async list(): Promise<SourceAccount[]> {
    const found: SourceAccount[] = [];
    for (const provider of hostDocumentKinds) {
      const kept = await this.#kept(provider);
      if (kept) found.push({ provider, method: "secret", name: kept.name, createdAt: kept.createdAt });
    }
    return found;
  }

  async has(provider: DocumentKind): Promise<boolean> {
    return await this.#kept(provider) !== undefined;
  }

  connect(provider: unknown, input: Record<string, unknown>): Promise<SourceAccount> {
    return this.#serial(async () => {
      const { kind, adapter } = documentAdapter(provider);
      const { secret, name } = await adapter.connect(input);
      const account: SourceAccount = { provider: kind, method: "secret", name: name.slice(0, sourceLimits.title), createdAt: new Date(this.now()).toISOString() };
      await mkdir(this.#folder, { recursive: true, mode: 0o700 });
      if (process.platform !== "win32") await chmod(this.#folder, 0o700);
      await this.#seal.write(join(this.#folder, `${kind}.json`), `${JSON.stringify({ version: 1, ...account, secret })}\n`, "replace");
      return account;
    });
  }

  remove(provider: unknown): Promise<boolean> {
    return this.#serial(async () => {
      const { kind } = documentAdapter(provider);
      if (!await this.#kept(kind)) return false;
      await unlink(join(this.#folder, `${kind}.json`)).catch(() => {});
      return true;
    });
  }

  async #account(provider: unknown): Promise<{ adapter: DocumentAdapter; kept: KeptAccount }> {
    const { kind, adapter } = documentAdapter(provider);
    const kept = await this.#kept(kind);
    if (!kept) throw new RunnerError(409, `This host keeps no ${adapter.name} account: its person keeps one first (pikibun mesh source ${kind})`);
    return { adapter, kept };
  }

  async resolve(provider: unknown, target: unknown): Promise<BoundItem> {
    const { adapter, kept } = await this.#account(provider);
    return adapter.resolve(kept.secret, target);
  }

  async read(provider: DocumentKind, root: BoundItem, item: string | null): Promise<SourceReadView> {
    const { adapter, kept } = await this.#account(provider);
    return fit<SourceReadView>({ source: root.title, kind: provider, ...await adapter.read(kept.secret, root, item) });
  }
}
