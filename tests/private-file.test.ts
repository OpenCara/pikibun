import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilled, windowsUser, writePrivate } from "../apps/runner/src/private-file.js";
import { windowsSystemProgram } from "../apps/runner/src/program-path.js";

function savedAcl(path: string, saved: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(windowsSystemProgram("icacls.exe"), [path, "/save", saved, "/q"], { windowsHide: true }, error => {
      if (error) { reject(error); return; }
      readFile(saved).then(bytes => resolve(bytes.toString("utf16le").split(/\r?\n/)[1] ?? ""), reject);
    });
  });
}

test("a secret file is its user's alone: mode 0600, or on Windows an ACL that grants only its user, SYSTEM and Administrators, whatever the folder grants", async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "private-file-")));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const replaced = join(directory, "token.json");
  const created = join(directory, "device.json");
  assert.equal(await writePrivate(replaced, "first", "replace", true), true);
  assert.equal(await writePrivate(replaced, "second", "replace", true), true);
  assert.equal(await createFilled(created, "made", true), true);
  assert.equal(await createFilled(created, "again", true), false, "a file made once isn't made again");
  assert.equal(await readFile(replaced, "utf8"), "second");
  assert.equal(await readFile(created, "utf8"), "made");
  if (process.platform !== "win32") {
    for (const path of [replaced, created]) assert.equal((await stat(path)).mode & 0o777, 0o600, path);
    return;
  }
  const user: string | undefined = await windowsUser();
  assert.ok(user, "whoami names this Windows user");
  const own: string = user;
  for (const path of [replaced, created]) {
    const sddl = await savedAcl(path, join(directory, "saved.acl"));
    assert.match(sddl, /^D:P/, `${path} inherits nothing from its folder: ${sddl}`);
    const entries: string[][] = [...sddl.matchAll(/\(([^)]*)\)/g)].map(match => (match[1] ?? "").split(";"));
    const named: string[] = entries.map((entry: string[]): string => entry[5] === "LA" && own.endsWith("-500") ? own : entry[5] ?? "");
    assert.deepEqual(named.sort(), [own, "SY", "BA"].sort(), `only the user, SYSTEM and Administrators: ${sddl}`);
    for (const entry of entries) assert.ok(entry[0] === "A" && !entry[1]!.includes("ID"), `${sddl}`);
  }
});
