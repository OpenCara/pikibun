import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { chmod, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { credentialLimits, HostCredentials, parseRemoved } from "../apps/runner/src/mesh/credentials.js";
import { RecordsFull, SealedRecords, Serial } from "../apps/runner/src/mesh/personal-records.js";

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "personal-records-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const device = (seed: string) => Buffer.alloc(32, seed).toString("base64url");
const at = Date.parse("2026-12-13T10:00:00.000Z");

interface Note { id: string; text: string; changedAt: string; origin?: string }

const notes = {
  id: /^[a-z]{4}$/, limits: { records: 3, fileBytes: 4096, removed: 10, removedDays: 30 },
  parse: (id: string, value: unknown): Note | undefined => {
    const input = value as Record<string, unknown> | null;
    return input && input.version === 1 && input.id === id && typeof input.text === "string" && typeof input.changedAt === "string"
      ? { id, text: input.text, changedAt: input.changedAt, ...(typeof input.origin === "string" ? { origin: input.origin } : {}) } : undefined;
  },
  order: (left: Note, right: Note) => (left.id < right.id ? -1 : 1),
  changedAt: (note: Note) => note.changedAt,
};

test("a person's records are files a host keeps and passes to the others it trusts, with what was removed remembered", async t => {
  const mesh = join(await temporary(t), "mesh");
  const store = new SealedRecords<Note>(mesh, "notes", notes);
  assert.deepEqual(await store.list(), []);
  const first = await store.insert({ id: "aaaa", text: "one", changedAt: "2026-12-13T10:00:00.000Z", origin: device("a") });
  await store.insert({ id: "bbbb", text: "two", changedAt: "2026-12-13T10:00:00.000Z" });
  await store.insert({ id: "cccc", text: "three", changedAt: "2026-12-13T10:00:00.000Z" });
  await assert.rejects(store.insert({ id: "dddd", text: "four", changedAt: "2026-12-13T10:00:00.000Z" }), RecordsFull, "a store holds at most its limit");
  await assert.rejects(store.insert({ ...first }), "a record isn't written over by another of its ID");
  const file = join(store.directory, "aaaa.json");
  assert.equal(JSON.parse(await readFile(file, "utf8")).version, 1, "a record is its file, sealed once its host keeps a key in a keychain");
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await store.get("aaaa"), first);
  assert.equal(await store.get("../x"), undefined);

  const other = new SealedRecords<Note>(join(await temporary(t), "mesh"), "notes", notes);
  assert.deepEqual(await other.merge(await store.list(), {}), { added: ["aaaa", "bbbb", "cccc"], replaced: [], removed: [] });
  const changed = { ...first, text: "one, again", changedAt: "2026-12-13T11:00:00.000Z" };
  assert.deepEqual(await other.merge([changed], {}), { added: [], replaced: ["aaaa"], removed: [] }, "a record changed later replaces the one kept");
  assert.deepEqual(await other.merge([first], {}), { added: [], replaced: [], removed: [] }, "and an older one doesn't");
  assert.equal((await other.get("aaaa"))?.text, "one, again");

  assert.equal(await store.remove("bbbb", () => at), true);
  assert.equal(await store.remove("bbbb", () => at), false);
  assert.deepEqual(await other.merge(await store.list(), await store.removed(() => at)), { added: [], replaced: [], removed: ["bbbb"] });
  assert.deepEqual(await store.merge(await other.list(), await other.removed(() => at), () => at), { added: [], replaced: ["aaaa"], removed: [] }, "a removed record doesn't come back");
  assert.deepEqual(await store.removed(() => at + 31 * 86_400_000), {}, "a removal is remembered for its days only");
  assert.deepEqual(await store.keepOnly(device("b")), ["aaaa"], "a host no longer trusted forgets what another gave it");
});

test("changes to a store happen one after another", async () => {
  const serial = new Serial();
  const order: string[] = [];
  const slow = serial.run(async () => { await new Promise(resolve => setTimeout(resolve, 20)); order.push("slow"); });
  const failing = serial.run(async () => { order.push("failing"); throw new Error("no"); });
  const after = serial.run(async () => { order.push("after"); return 7; });
  await slow;
  await assert.rejects(failing, /no/);
  assert.equal(await after, 7, "a change that fails doesn't stop the next one");
  assert.deepEqual(order, ["slow", "failing", "after"]);
});

test("a Git credential being removed doesn't come back from a host that passes it back meanwhile", async t => {
  const store = new HostCredentials(join(await temporary(t), "mesh"));
  const kept = await store.add({ host: "github.com", token: "ghp_raceraceraceRACE" }, () => at, device("a"));
  assert.equal(kept.provider, "github");
  assert.deepEqual(await Promise.all([store.remove(kept.id, () => at + 1), store.merge([kept], {}, () => at + 1), store.merge([kept], {}, () => at + 1)]),
    [true, { added: [], removed: [] }, { added: [], removed: [] }]);
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(Object.keys(await store.removed(() => at + 2)), [kept.id]);
  assert.deepEqual(parseRemoved(await store.removed(() => at + 2)), await store.removed(() => at + 2));
  assert.equal(parseRemoved({ "not-an-id": new Date(at).toISOString() }), undefined);

  const given = await store.add({ host: "github.com", token: "ghp_givengivenGIVEN" }, () => at, device("a"));
  assert.deepEqual(await Promise.all([store.keepOnly(device("b")), store.merge([given], {}, () => at, () => Promise.resolve(false))]), [[given.id], { added: [], removed: [] }],
    "a merge that waited behind a host's forgetting, and that its trust no longer admits, writes nothing back (#823)");
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(await store.merge([given], {}, () => at, () => Promise.resolve(true)), { added: [given.id], removed: [] }, "and one it admits does");
  assert.equal(await store.remove(given.id, () => at), true);

  const many = await Promise.all(Array.from({ length: 3 }, (_, index) => store.add({ host: "gitlab.com", token: `glpat-${index}xxxxxxxx`, account: `account ${index}` }, () => at + index)));
  assert.deepEqual((await store.list()).map(item => item.id), many.map(item => item.id), "credentials added at once are all kept");
  assert.equal(credentialLimits.credentials, 200);
});
