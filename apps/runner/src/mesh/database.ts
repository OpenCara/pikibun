import { chmod, lstat, mkdir, readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { databaseLimits, emptyDatabase, parseDatabase, type WorkspaceDatabaseDocument } from "../../../../packages/shared/src/workspace-database.js";
import { StateSeal } from "./sealed.js";

const LIVE = "database";
const COPIES = "database-copies";
const LOG_ID = /^[A-Za-z0-9_-]{43}$/;

export class HostDatabase {
  readonly #folder: string;
  readonly #copies: string;
  readonly #seal: StateSeal;
  readonly #turns = new Map<string, Promise<unknown>>();

  constructor(directory: string, private readonly now: () => number) {
    this.#folder = join(directory, LIVE);
    this.#copies = join(directory, COPIES);
    this.#seal = StateSeal.for(dirname(directory));
  }

  #path(folder: string, workspace: string, suffix = ""): string {
    if (!LOG_ID.test(workspace)) throw new Error("A workspace's database is named by its log");
    return join(folder, `${workspace}${suffix}.json`);
  }

  async #load(path: string, workspace: string): Promise<WorkspaceDatabaseDocument | undefined> {
    try {
      const found = await lstat(path);
      if (!found.isFile() || found.size > databaseLimits.bytes * 2) return undefined;
      return parseDatabase(JSON.parse(await this.#seal.read(path)), workspace);
    } catch {
      return undefined;
    }
  }

  async #save(folder: string, path: string, doc: WorkspaceDatabaseDocument): Promise<void> {
    const text = `${JSON.stringify(doc)}\n`;
    if (text.length > databaseLimits.bytes) throw new Error("A workspace's database holds at most 4 MB");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(folder, 0o700);
    await this.#seal.write(path, text, "replace");
  }

  async has(workspace: string): Promise<boolean> {
    return (await this.#load(this.#path(this.#folder, workspace), workspace)) !== undefined;
  }

  async read(workspace: string): Promise<WorkspaceDatabaseDocument> {
    return await this.#load(this.#path(this.#folder, workspace), workspace) ?? emptyDatabase(workspace, new Date(this.now()).toISOString());
  }

  change<T>(workspace: string, work: (doc: WorkspaceDatabaseDocument) => Promise<{ doc?: WorkspaceDatabaseDocument; answer: T }> | { doc?: WorkspaceDatabaseDocument; answer: T }): Promise<T> {
    const run = async () => {
      const { doc, answer } = await work(await this.read(workspace));
      if (doc) await this.#save(this.#folder, this.#path(this.#folder, workspace), doc);
      return answer;
    };
    const done = (this.#turns.get(workspace) ?? Promise.resolve()).then(run, run);
    this.#turns.set(workspace, done.catch(() => {}));
    return done;
  }

  async adopt(workspace: string, doc: WorkspaceDatabaseDocument): Promise<boolean> {
    return this.change(workspace, async current => {
      const live = await this.has(workspace);
      const newer = !live || current.savedAt < doc.savedAt || current.memory.revision < doc.memory.revision;
      return newer ? { doc: { ...doc, workspace }, answer: true } : { answer: false };
    });
  }

  async keepCopy(workspace: string, value: unknown): Promise<boolean> {
    const doc = parseDatabase(value, workspace);
    if (!doc) return false;
    const stamp = doc.savedAt.replace(/[^0-9]/g, "").slice(0, 17) || String(this.now());
    await this.#save(this.#copies, this.#path(this.#copies, workspace, `.${stamp}`), doc);
    const kept = (await readdir(this.#copies).catch(() => [] as string[])).filter(name => name.startsWith(`${workspace}.`) && name.endsWith(".json")).sort();
    for (const old of kept.slice(0, Math.max(0, kept.length - databaseLimits.copies))) await unlink(join(this.#copies, old)).catch(() => {});
    return true;
  }

  async latestCopy(workspace: string): Promise<WorkspaceDatabaseDocument | undefined> {
    const kept = (await readdir(this.#copies).catch(() => [] as string[])).filter(name => name.startsWith(`${workspace}.`) && name.endsWith(".json")).sort();
    const live = await this.#load(this.#path(this.#folder, workspace), workspace);
    const copy = kept.length ? await this.#load(join(this.#copies, kept.at(-1)!), workspace) : undefined;
    if (!live) return copy;
    if (!copy) return live;
    return copy.savedAt > live.savedAt ? copy : live;
  }
}
