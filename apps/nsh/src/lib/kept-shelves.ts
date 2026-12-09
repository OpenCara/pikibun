import { mkdir, readdir, readFile, rename, unlink, writeFile } from "fs/promises";
import nshProcess from "process";
import { host, platform, Storage } from "nsh";

export type ShelfKind = "files" | "page" | "storage";

export interface ShelfLimits {
  sessions: number;
  bytes: number;
  each: number;
}

export interface KeptShelf {
  kind: ShelfKind;
  most: ShelfLimits;
  ids(): Promise<string[]>;
  read(id: string): Promise<string | undefined>;
  write(id: string, text: string): Promise<void>;
  remove(id: string): Promise<void>;
}

export const roomy: ShelfLimits = { sessions: 20, bytes: 50 * 1024 * 1024, each: 8 * 1024 * 1024 };
export const tight: ShelfLimits = { sessions: 6, bytes: 1_000_000, each: 1_000_000 };
export const KEPT_FOLDER = "kept-sessions";
export const STORED_PREFIX = "pikibun.keptSession.";

const KEPT_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/;
export const keptId = (id: string): boolean => KEPT_ID.test(id) && !id.endsWith(".tmp");

const separator = () => (platform.os === "windows" ? "\\" : "/");

export function keptFolder(dataDir: string | null | undefined): string | null {
  return dataDir ? `${dataDir.replace(/[\\/]+$/, "")}${separator()}${KEPT_FOLDER}` : null;
}

export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code < 0xdc00 && index + 1 < text.length) { bytes += 4; index++; }
    else bytes += 3;
  }
  return bytes;
}

class FileShelf implements KeptShelf {
  readonly kind = "files" as const;
  readonly most = roomy;

  constructor(private readonly root: string) {}

  #path(id: string): string {
    if (!keptId(id)) throw new Error("Invalid kept session");
    return `${this.root}${separator()}${id}.json`;
  }

  async ids(): Promise<string[]> {
    let names: string[];
    try { names = await readdir(this.root); } catch { return []; }
    const found: string[] = [];
    for (const name of names) {
      if (name.endsWith(".tmp")) await unlink(`${this.root}${separator()}${name}`).catch(() => undefined);
      else if (name.endsWith(".json") && keptId(name.slice(0, -5))) found.push(name.slice(0, -5));
    }
    return found;
  }

  async read(id: string): Promise<string | undefined> {
    try { return await readFile(this.#path(id), "utf8"); } catch { return undefined; }
  }

  async write(id: string, text: string): Promise<void> {
    const path = this.#path(id);
    const partial = `${path}.${Math.random().toString(36).slice(2, 12)}.tmp`;
    await writeFile(partial, text);
    try { await rename(partial, path); }
    catch (error) {
      await unlink(partial).catch(() => undefined);
      throw error;
    }
  }

  async remove(id: string): Promise<void> {
    await unlink(this.#path(id)).catch(() => undefined);
  }
}

class PageShelf implements KeptShelf {
  readonly kind = "page" as const;
  readonly most = roomy;

  #call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    return host.call<T>(`page.kept.${name}`, args, { timeout: 0 });
  }

  async ids(): Promise<string[]> {
    const found = await this.#call<unknown>("ids");
    return Array.isArray(found) ? found.filter((id): id is string => typeof id === "string" && keptId(id)) : [];
  }

  async read(id: string): Promise<string | undefined> {
    if (!keptId(id)) return undefined;
    const found = await this.#call<unknown>("read", { id }).catch(() => undefined);
    return typeof found === "string" ? found : undefined;
  }

  async write(id: string, text: string): Promise<void> {
    if (!keptId(id)) throw new Error("Invalid kept session");
    await this.#call("write", { id, text });
  }

  async remove(id: string): Promise<void> {
    if (keptId(id)) await this.#call("remove", { id }).catch(() => undefined);
  }
}

class StoredShelf implements KeptShelf {
  readonly kind = "storage" as const;
  readonly most = tight;

  async ids(): Promise<string[]> {
    return (await storedViewKeys()).map(key => key.slice(STORED_PREFIX.length)).filter(keptId);
  }

  async read(id: string): Promise<string | undefined> {
    if (!keptId(id)) return undefined;
    return await Storage.getItem(`${STORED_PREFIX}${id}`).catch(() => null) ?? undefined;
  }

  async write(id: string, text: string): Promise<void> {
    if (!keptId(id)) throw new Error("Invalid kept session");
    await Storage.setItem(`${STORED_PREFIX}${id}`, text);
  }

  async remove(id: string): Promise<void> {
    if (keptId(id)) await Storage.removeItem(`${STORED_PREFIX}${id}`).catch(() => undefined);
  }
}

async function storedViewKeys(): Promise<string[]> {
  try { return (await Storage.keys()).filter(key => key.startsWith(STORED_PREFIX)); } catch { return []; }
}

export async function forgetStoredViews(): Promise<void> {
  for (const key of await storedViewKeys()) await Storage.removeItem(key).catch(() => undefined);
}

export async function fileShelf(dataDir: string | null | undefined = nshProcess.dataDir): Promise<KeptShelf | undefined> {
  const root = keptFolder(dataDir);
  if (!root) return undefined;
  try {
    await mkdir(root, { recursive: true });
    const probe = `${root}${separator()}.probe`;
    await writeFile(probe, "1");
    await unlink(probe);
    return new FileShelf(root);
  } catch {
    return undefined;
  }
}

export async function pageShelf(): Promise<KeptShelf | undefined> {
  if (platform.os !== "web") return undefined;
  try {
    if (!host.available()) return undefined;
    const shelf = new PageShelf();
    await shelf.ids();
    return shelf;
  } catch {
    return undefined;
  }
}

export const storedShelf = (): KeptShelf => new StoredShelf();

export async function chooseShelf(): Promise<KeptShelf> {
  return (await pageShelf()) ?? (await fileShelf()) ?? storedShelf();
}
