import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { documentKindNames, secretKinds, sourceLimits, type DocumentKind, type SourceAccount, type SourceReadView } from "../../../../../packages/shared/src/sources.js";
import { StateSeal } from "../sealed.js";
import { RunnerError } from "../../protocol.js";
import { fit, type BoundItem, type DocumentAdapter } from "./document-http.js";
import { feishuAdapter } from "./feishu.js";
import { googleDriveAdapter } from "./google-drive.js";
import { notionAdapter } from "./notion.js";
import { dropboxAdapter } from "./dropbox.js";
import { onedriveAdapter } from "./onedrive.js";
import { keptOAuthSecret, SourceOAuth, type SourceOAuthOptions, type SourceOAuthSecret } from "./oauth.js";
import { hostOAuthKinds, isHostOAuthKind, type HostOAuthKind } from "../../../../../packages/shared/src/source-oauth.js";

const DIRECTORY = "sources";
const FILE_BYTES = 64 * 1024;

export const hostDocumentKinds: readonly DocumentKind[] = [...new Set<DocumentKind>([...secretKinds, ...hostOAuthKinds])];

const adapters: Partial<Record<DocumentKind, DocumentAdapter>> = { notion: notionAdapter, "google-drive": googleDriveAdapter, feishu: feishuAdapter, dropbox: dropboxAdapter, onedrive: onedriveAdapter };

interface KeptAccount extends SourceAccount { secret: string }

export function documentAdapter(provider: unknown): { kind: DocumentKind; adapter: DocumentAdapter } {
  const adapter = typeof provider === "string" ? adapters[provider as DocumentKind] : undefined;
  if (!adapter) {
    throw new RunnerError(400, `A host keeps an account for ${hostDocumentKinds.map(kind => documentKindNames[kind]).join(", ")}: Notion, Google Drive and Feishu with a secret its person pastes, and Notion, Google Drive, Dropbox and OneDrive by signing in on a page that comes back to the host. Tencent Docs only lets a registered website sign in, which the mesh has none of`);
  }
  return { kind: provider as DocumentKind, adapter };
}

export class HostSources {
  readonly #folder: string;
  #turn: Promise<unknown> = Promise.resolve();
  readonly #seal: StateSeal;
  readonly oauth: SourceOAuth;

  constructor(directory: string, private readonly now: () => number, oauth: SourceOAuthOptions = {}) {
    this.#folder = join(directory, DIRECTORY);
    this.#seal = StateSeal.for(dirname(directory));
    this.oauth = new SourceOAuth(now, oauth);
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
      const method = value.method === "oauth" && keptOAuthSecret(value.secret) ? "oauth" : "secret";
      if (method === "secret" && !secretKinds.includes(provider)) return undefined;
      return { provider, method, name: value.name, createdAt: value.createdAt, secret: value.secret };
    } catch {
      return undefined;
    }
  }

  async list(): Promise<SourceAccount[]> {
    const found: SourceAccount[] = [];
    for (const provider of hostDocumentKinds) {
      const kept = await this.#kept(provider);
      if (kept) found.push({ provider, method: kept.method, name: kept.name, createdAt: kept.createdAt });
    }
    return found;
  }

  async has(provider: DocumentKind): Promise<boolean> {
    return await this.#kept(provider) !== undefined;
  }

  async #save(kind: DocumentKind, method: SourceAccount["method"], name: string, secret: string, createdAt = new Date(this.now()).toISOString()): Promise<SourceAccount> {
    const account: SourceAccount = { provider: kind, method, name: name.slice(0, sourceLimits.title), createdAt };
    await mkdir(this.#folder, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(this.#folder, 0o700);
    await this.#seal.write(join(this.#folder, `${kind}.json`), `${JSON.stringify({ version: 1, ...account, secret })}\n`, "replace");
    return account;
  }

  connect(provider: unknown, input: Record<string, unknown>): Promise<SourceAccount> {
    return this.#serial(async () => {
      const { kind, adapter } = documentAdapter(provider);
      if (!secretKinds.includes(kind)) throw new RunnerError(400, `${adapter.name} signs in on its own page: sign in under the host's document accounts in the app`);
      const { secret, name } = await adapter.connect(input);
      return this.#save(kind, "secret", name, secret);
    });
  }

  async signIn(provider: unknown): Promise<{ url: string; redirect: string; expiresAt: string }> {
    if (!isHostOAuthKind(provider)) throw new RunnerError(400, "This host signs in on a provider's page to Notion, Google Drive, Dropbox and OneDrive");
    return this.oauth.start(provider, (kind, secret, name) => this.#saveOAuth(kind, secret, name));
  }

  async finishSignIn(address: unknown): Promise<SourceAccount> {
    const kind = await this.oauth.finish(address, (signed, secret, name) => this.#saveOAuth(signed, secret, name));
    return (await this.list()).find(account => account.provider === kind)!;
  }

  #saveOAuth(kind: HostOAuthKind, secret: SourceOAuthSecret, name: string): Promise<SourceAccount> {
    return this.#serial(() => this.#save(kind, "oauth", name, JSON.stringify(secret)));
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
    if (!kept) throw new RunnerError(409, `This host keeps no ${adapter.name} account: its person keeps one first under the host's document accounts in the app`);
    const held = kept.method === "oauth" && isHostOAuthKind(kind) ? keptOAuthSecret(kept.secret) : undefined;
    if (held && isHostOAuthKind(kind)) {
      const fresh = await this.oauth.refreshed(kind, held);
      if (fresh) {
        const secret = JSON.stringify(fresh);
        await this.#serial(() => this.#save(kind, "oauth", kept.name, secret, kept.createdAt));
        return { adapter, kept: { ...kept, secret } };
      }
    }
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
