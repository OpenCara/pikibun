import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";

export async function writePrivate(path: string, content: string | Uint8Array, mode: "create" | "replace"): Promise<boolean> {
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  const handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally { await handle.close(); }
  try {
    if (mode === "replace") { await rename(temporary, path); return true; }
    try { await link(temporary, path); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return false; throw error; }
  } finally {
    if (mode === "create") await unlink(temporary).catch(() => {});
  }
}

export async function appendPrivate(path: string, content: string): Promise<void> {
  const handle = await open(path, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally { await handle.close(); }
}

export async function createFilled(path: string, content: string): Promise<boolean> {
  return writePrivate(path, content, "create");
}
