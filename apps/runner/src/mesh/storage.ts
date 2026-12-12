import { chmod, lstat, mkdir, readdir, readFile, rm, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { logLimits } from "../../../../packages/shared/src/mesh-log.js";
import { LogStore } from "../../../../packages/shared/src/mesh-log-store.js";
import type { LogStorage, MeshKeep } from "../../../../packages/shared/src/mesh-storage.js";
import { createFilled, writePrivate } from "../private-file.js";
import { sealedPath, StateSeal } from "./sealed.js";

const ENTRY_FILE_LIMIT = 2 * logLimits.operationBytes;
const FRESH_NS = 2_000_000_000n;
const LOG_NAME = /^[A-Za-z0-9_-]{1,128}$/;
const KEPT_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}(\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127})?$/;

async function privateDirectory(path: string): Promise<string> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${path} must be a directory`);
  if (process.platform !== "win32") await chmod(path, 0o700);
  return path;
}

export class FileLogStorage implements LogStorage {
  constructor(readonly root: string) {
    if (!isAbsolute(root)) throw new Error("The logs' directory must be an absolute path");
  }

  #path(log: string, id?: string): string {
    if (!LOG_NAME.test(log) || (id !== undefined && !LOG_NAME.test(id))) throw new Error("Invalid log");
    return id === undefined ? join(this.root, log) : join(this.root, log, `${id}.json`);
  }

  logs(): Promise<string[]> { return readdir(this.root); }

  async stamp(log: string): Promise<string | undefined> {
    try {
      const path = this.#path(log);
      const stat = await lstat(path, { bigint: true });
      if (!stat.isDirectory()) return undefined;
      const changed = `${stat.ino}:${stat.mtimeNs}`;
      if (BigInt(Date.now()) * 1_000_000n - stat.mtimeNs > FRESH_NS) return changed;
      return `${changed}:${(await readdir(path)).filter(name => name.endsWith(".json")).length}`;
    } catch {
      return undefined;
    }
  }

  async ids(log: string): Promise<string[]> {
    return (await readdir(this.#path(log))).filter(name => name.endsWith(".json")).map(name => name.slice(0, -5));
  }

  async read(log: string, id: string): Promise<string | undefined> {
    try {
      const path = this.#path(log, id);
      const stat = await lstat(path);
      return stat.isFile() && stat.size <= ENTRY_FILE_LIMIT ? await readFile(path, "utf8") : undefined;
    } catch {
      return undefined;
    }
  }

  async write(log: string, id: string, text: string): Promise<void> {
    const path = this.#path(log, id);
    await privateDirectory(dirname(path));
    await createFilled(path, text);
  }

  async forget(log: string): Promise<void> {
    await rm(this.#path(log), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const turns = new Map<string, Promise<unknown>>();

function inTurn<T>(path: string, work: () => Promise<T>): Promise<T> {
  const mine = (turns.get(path) ?? Promise.resolve()).then(work, work);
  const settled = mine.then(() => undefined, () => undefined);
  turns.set(path, settled);
  void settled.then(() => { if (turns.get(path) === settled) turns.delete(path); });
  return mine;
}

export class FileKeep implements MeshKeep {
  constructor(readonly directory: string) {
    if (!isAbsolute(directory)) throw new Error("The mesh's directory must be an absolute path");
  }

  path(name: string): string {
    if (!KEPT_NAME.test(name)) throw new Error("Invalid name for something a host keeps");
    return join(this.directory, ...name.split("/"));
  }

  async #made(name: string): Promise<string> {
    const path = this.path(name);
    await privateDirectory(dirname(path));
    return path;
  }

  #secret(name: string): boolean {
    return sealedPath(dirname(this.directory), this.path(name));
  }

  async #sealed(name: string, text: string): Promise<string> {
    return this.#secret(name) ? StateSeal.for(dirname(this.directory)).seal(this.path(name), text) : text;
  }

  async read(name: string): Promise<string | undefined> {
    let text: string;
    try { text = await readFile(this.path(name), "utf8"); } catch { return undefined; }
    return this.#secret(name) ? StateSeal.for(dirname(this.directory)).open(name.split("/").at(-1)!, text) : text;
  }

  async write(name: string, text: string): Promise<void> {
    await writePrivate(await this.#made(name), await this.#sealed(name, text), "replace", this.#secret(name));
  }

  async create(name: string, text: string): Promise<boolean> {
    const path = await this.#made(name);
    const sealed = await this.#sealed(name, text);
    return inTurn(path, () => createFilled(path, sealed, this.#secret(name)));
  }

  remove(name: string): Promise<boolean> {
    const path = this.path(name);
    return inTurn(path, async () => {
      try {
        await unlink(path);
        return true;
      } catch {
        return false;
      }
    });
  }
}

export const fileLogStore = (root: string): LogStore => new LogStore(new FileLogStorage(root));
