import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, truncate, unlink } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, isAbsolute, join } from "node:path";
import { logLimits } from "../../../../packages/shared/src/mesh-log.js";
import { LogStore } from "../../../../packages/shared/src/mesh-log-store.js";
import type { LogStorage, MeshKeep } from "../../../../packages/shared/src/mesh-storage.js";
import { createFilled, writePrivate } from "../identity.js";

const ENTRY_FILE_LIMIT = 2 * logLimits.operationBytes;
const FRESH_NS = 2_000_000_000n;
const DISCARD_TRIES = 3;
const DISCARD_RETRY_MS = 20;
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
    await rm(this.#path(log), { recursive: true, force: true });
  }
}

async function discard(path: string): Promise<void> {
  let emptied = false;
  let failure: unknown;
  for (let attempt = 0; attempt < DISCARD_TRIES; attempt++) {
    if (attempt) await delay(DISCARD_RETRY_MS);
    if (!emptied) emptied = await truncate(path, 0).then(() => true, () => false);
    try {
      await unlink(path);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      failure = error;
    }
  }
  if (!emptied) throw new Error(`What was taken away could be neither emptied nor deleted, and can still be read where it was moved to: ${path}`, { cause: failure });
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

  async read(name: string): Promise<string | undefined> {
    try { return await readFile(this.path(name), "utf8"); } catch { return undefined; }
  }

  async write(name: string, text: string): Promise<void> {
    await writePrivate(await this.#made(name), text, "replace");
  }

  async create(name: string, text: string): Promise<boolean> {
    return createFilled(await this.#made(name), text);
  }

  async remove(name: string): Promise<boolean> {
    let taken: string;
    try {
      const path = this.path(name);
      taken = `${path}.${randomBytes(8).toString("hex")}.taken`;
      await rename(path, taken);
    } catch {
      return false;
    }
    await discard(taken);
    return true;
  }
}

export const fileLogStore = (root: string): LogStore => new LogStore(new FileLogStorage(root));
