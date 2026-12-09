import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { windowsSystemProgram } from "./program-path.js";

const ACL_MS = 30_000;
const SYSTEM = "S-1-5-18";
const ADMINISTRATORS = "S-1-5-32-544";

let user: Promise<string | undefined> | undefined;

export function windowsUser(): Promise<string | undefined> {
  user ??= new Promise(resolve => {
    execFile(windowsSystemProgram("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { windowsHide: true, timeout: ACL_MS }, (error, stdout) => {
      resolve(error ? undefined : /"(S-1-[0-9]+(?:-[0-9]+)+)"\s*$/m.exec(String(stdout))?.[1]);
    });
  });
  return user;
}

export async function ownerOnlyAcl(path: string): Promise<boolean> {
  if (process.platform !== "win32") return true;
  const sid = await windowsUser();
  if (!sid) return false;
  return new Promise(resolve => {
    execFile(windowsSystemProgram("icacls.exe"), [path, "/inheritance:r", "/grant:r", `*${sid}:F`, `*${SYSTEM}:F`, `*${ADMINISTRATORS}:F`, "/q"], { windowsHide: true, timeout: ACL_MS },
      error => resolve(!error));
  });
}

export async function writePrivate(path: string, content: string | Uint8Array, mode: "create" | "replace", secret = false): Promise<boolean> {
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  const handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    if (secret && process.platform === "win32") await ownerOnlyAcl(temporary);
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

export async function createFilled(path: string, content: string, secret = false): Promise<boolean> {
  return writePrivate(path, content, "create", secret);
}
