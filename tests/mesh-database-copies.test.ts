import assert from "node:assert/strict";
import test from "node:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostDatabase } from "../apps/runner/src/mesh/database.js";
import { addNote, emptyDatabase } from "../packages/shared/src/workspace-database.js";

const WORKSPACE = "w".repeat(43);

test("a host that becomes a workspace's database's home starts from a copy whose memory was never edited, and keeps a newer live database over an older copy", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "mesh-database-")));
  if (process.platform !== "win32") await chmod(root, 0o700);
  t.after(() => rm(root, { recursive: true, force: true }));
  let now = Date.UTC(2026, 11, 1);
  const databases = new HostDatabase(join(root, "mesh"), () => now);
  const noted = addNote(emptyDatabase(WORKSPACE, "2026-11-30T00:00:00.000Z"), { id: "n1", author: "a".repeat(43), session: null, text: "Ship small", at: "2026-11-30T00:00:00.000Z" }).doc;
  assert.equal(noted.memory.revision, 0, "a note doesn't change the memory's revision");
  assert.equal(await databases.keepCopy(WORKSPACE, noted), true);
  assert.equal(await databases.has(WORKSPACE), false);
  const copy = await databases.latestCopy(WORKSPACE);
  assert.ok(copy);
  assert.equal(await databases.adopt(WORKSPACE, copy), true, "no live database is older than any copy, even one saved before now");
  assert.deepEqual((await databases.read(WORKSPACE)).notes.map(note => note.text), ["Ship small"]);
  now += 60_000;
  await databases.change(WORKSPACE, doc => ({ doc: { ...doc, savedAt: new Date(now).toISOString() }, answer: undefined }));
  assert.equal(await databases.adopt(WORKSPACE, copy), false, "an older copy doesn't replace the live database");
});
