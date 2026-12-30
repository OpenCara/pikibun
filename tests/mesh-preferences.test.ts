import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { ApiError, type Api } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor, type MeshWorkspace } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { decodeMeshCode, type MeshCode } from "../packages/shared/src/mesh.js";
import { askOwn } from "../packages/shared/src/mesh-asks.js";
import { backupLimits, openBackup, parsePersonBackup, sealBackup, type PersonBackup } from "../packages/shared/src/mesh-backup.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { newBrowserKey, newRecoveryCode } from "../packages/shared/src/mesh-keys.js";
import {
  changePreferences, MeshPreferences, mergePreferences, parseKeptPreferences, PREFERENCES_FILE, preferenceLimits, preferenceValues, type KeptPreferences, type Preferences,
} from "../packages/shared/src/mesh-preferences.js";
import { MemoryKeep, memoryStorage } from "../packages/shared/src/mesh-storage.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const bounded = { timeout: 120_000 };
const PASSPHRASE = "correct horse battery staple";
const FEWEST = backupLimits.iterations.fewest;
const A = "A".repeat(43);
const B = "B".repeat(43);
const W1 = "W".repeat(43);
const W2 = "X".repeat(43);
const NOON = Date.parse("2026-12-03T12:00:00.000Z");
const DAY_AFTER = Date.parse("2026-12-04T12:00:00.000Z");
const LATEST = "9999-12-31T23:59:59.999Z";

setTimeout(() => { process.stderr.write("tests/mesh-preferences.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-preferences.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, background = false): Promise<Host> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-preferences-")));
  await chmod(directory, 0o700);
  const remove = () => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const mesh = await HostMesh.start(directory, { ...loopback, syncMs: 3_600_000, name, background }).catch(async (error: unknown) => {
    await remove();
    throw error;
  });
  let closing: Promise<void> | undefined;
  const close = mesh.close.bind(mesh);
  mesh.close = () => {
    closing ??= close();
    return closing;
  };
  t.after(async () => {
    await mesh.close();
    await remove();
  });
  return Object.assign(mesh, { directory });
}

interface App extends MeshDoor { client: MeshClient }

async function app(t: TestContext, name: string): Promise<App> {
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name, ...loopback, background: false });
  t.after(() => client.close());
  return { client, ...createMeshDoor({ client, askMs: 3_000 }) };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  for (let attempt = 0; attempt < 300; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const refused = (status: number, text?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!text || text.test(error.message));
const refusedAt = (status: number, code: string, said?: RegExp) => (error: unknown) => error instanceof ApiError && error.status === status && error.code === code && (!said || said.test(error.message));
const put = <T>(api: Api, path: string, body: unknown = {}) => api<T>(path, { method: "PUT", body });
const post = <T>(api: Api, path: string, body: unknown = {}) => api<T>(path, { method: "POST", body });
const invitation = (code: string) => decodeMeshCode(code) as Extract<MeshCode, { kind: "join" }>;
const values = async (mesh: Host) => preferenceValues(await mesh.logs.preferences.kept((await mesh.logs.me()).person));

test("a preference is the latest one set, by when it was set and then by which device, and a clearing travels as one", () => {
  const first = changePreferences({}, { theme: "dark", workspaceOrder: [W1, W2] }, A, NOON);
  assert.equal(first.changed, true);
  assert.deepEqual(preferenceValues(first.kept), { theme: "dark", workspaceOrder: [W1, W2] });
  assert.equal(first.kept.theme!.at, "2026-12-03T12:00:00.000Z");
  assert.equal(changePreferences(first.kept, { theme: "dark" }, B, NOON + 1000).changed, false, "setting what is already set changes nothing");

  const behind = changePreferences(first.kept, { theme: "light" }, B, NOON - 60_000);
  assert.equal(behind.kept.theme!.at, "2026-12-03T12:00:00.001Z", "a change is later than what it replaced, though the device's clock is behind");
  assert.deepEqual(mergePreferences(first.kept, behind.kept, DAY_AFTER), { kept: behind.kept, changed: true });
  assert.deepEqual(mergePreferences(behind.kept, first.kept, DAY_AFTER), { kept: behind.kept, changed: false }, "an older one changes nothing, and a merge twice is a merge once");

  const tie = (by: string, theme: "dark" | "pikibun"): KeptPreferences => ({ theme: { value: theme, at: "2026-12-03T13:00:00.000Z", by } });
  assert.equal(mergePreferences(tie(A, "dark"), tie(B, "pikibun"), DAY_AFTER).kept.theme!.value, "pikibun");
  assert.equal(mergePreferences(tie(B, "pikibun"), tie(A, "dark"), DAY_AFTER).kept.theme!.value, "pikibun", "of two set at once, the same device's wins everywhere");

  const cleared = changePreferences(behind.kept, { theme: null, language: "zh-Hant" }, A, NOON + 5000);
  assert.deepEqual(preferenceValues(cleared.kept), { theme: null, language: "zh-Hant", workspaceOrder: [W1, W2] }, "a cleared one is kept as cleared, so that it travels");
  assert.equal(mergePreferences(first.kept, cleared.kept, DAY_AFTER).kept.theme!.value, null);

  for (const [change, what] of [
    [{ font: "big" }, /isn't one/], [{ theme: "blue" }, /theme/], [{ language: "not a language" }, /language/], [{ workspaceOrder: [W1, W1] }, /workspaceOrder/],
    [{ workspaceOrder: ["short"] }, /workspaceOrder/], [{ hiddenWorkspaces: Array.from({ length: preferenceLimits.workspaces + 1 }, (_, at) => `${String(at).padStart(4, "0")}${"W".repeat(39)}`) }, /hiddenWorkspaces/],
  ] as const) assert.throws(() => changePreferences({}, change, A, NOON), refused(400, what));

  assert.deepEqual(parseKeptPreferences(JSON.parse(JSON.stringify(cleared.kept))), cleared.kept);
  for (const wrong of [
    { theme: { value: "dark", at: "2026-12-03T12:00:00.000Z" } }, { theme: { value: "dark", at: "2026-12-03T12:00:00.000Z", by: A, more: 1 } },
    { theme: { value: "dark", at: "yesterday", by: A } }, { theme: { value: "dark", at: "2026-12-03T12:00:00.000Z", by: "me" } },
    { font: "big" }, [], "theme",
  ]) assert.equal(parseKeptPreferences(wrong), undefined, JSON.stringify(wrong));
  assert.deepEqual(parseKeptPreferences({ font: { value: "big", at: "2026-12-03T12:00:00.000Z", by: A }, theme: { value: "dark", at: "2026-12-03T12:00:00.000Z", by: A } }),
    { theme: { value: "dark", at: "2026-12-03T12:00:00.000Z", by: A } }, "a preference of a later version is left out, and the rest are kept");
});

test("a merge leaves out a preference dated more than five minutes ahead of the device's clock, and a change made after one kept from before reads back from the file", async () => {
  const at = (ms: number) => new Date(ms).toISOString();
  const dark = (when: string, by = B): KeptPreferences => ({ theme: { value: "dark", at: when, by } });
  assert.equal(preferenceLimits.aheadMs, 5 * 60_000);
  assert.deepEqual(mergePreferences({}, dark(LATEST), NOON), { kept: {}, changed: false }, "one dated at the end of time wins nothing");
  assert.deepEqual(mergePreferences({}, dark(at(NOON + 6 * 60_000)), NOON), { kept: {}, changed: false });
  assert.deepEqual(mergePreferences({}, dark(at(NOON + 4 * 60_000)), NOON), { kept: dark(at(NOON + 4 * 60_000)), changed: true }, "a clock a little ahead is taken");
  assert.equal(mergePreferences({}, dark(at(NOON + 6 * 60_000)), NOON + 2 * 60_000).changed, true, "and one left out is taken once the device's clock comes near it");

  const pinned: KeptPreferences = { theme: { value: "pikibun", at: LATEST, by: B } };
  assert.deepEqual(mergePreferences(pinned, dark(at(NOON), A), NOON), { kept: dark(at(NOON), A), changed: true }, "one kept from before is beaten by any other");
  assert.deepEqual(mergePreferences(dark(at(NOON), A), pinned, NOON), { kept: dark(at(NOON), A), changed: false });
  const changed = changePreferences(pinned, { theme: "light" }, A, NOON);
  assert.equal(changed.kept.theme!.at, at(NOON), "a change made after it is dated by the device's clock, not after it");
  for (const now of [NOON, Date.parse(LATEST) - 1000, Date.parse(LATEST) + 1000]) {
    const made = changePreferences(pinned, { theme: "light" }, A, now).kept;
    assert.deepEqual(parseKeptPreferences(JSON.parse(JSON.stringify(made))), made, `a change at ${now} is dated with a time the file takes`);
  }

  const keep = new MemoryKeep();
  await keep.write(PREFERENCES_FILE, JSON.stringify({ version: 1, person: A, preferences: { ...pinned, language: { value: "ja", at: at(NOON), by: B } } }));
  const kept = new MeshPreferences(keep, () => NOON);
  assert.deepEqual(preferenceValues(await kept.kept(A)), { theme: "pikibun", language: "ja" });
  assert.equal((await kept.merge(A, { theme: { value: "dark", at: LATEST, by: A } })).changed, false, "the device's own clock bounds what it merges");
  await kept.change(A, { theme: "light" }, B, NOON + 1);
  assert.deepEqual(preferenceValues(await kept.kept(A)), { theme: "light", language: "ja" }, "the file still reads, with the change in it");
  assert.equal(JSON.parse((await keep.read(PREFERENCES_FILE))!).preferences.theme.at, at(NOON + 1));
});

test("a browser sets all of its person's preferences on their hosts, those the hosts act on included, and a host takes from it only what it set itself", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const tab = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name: "Browser", ...loopback, background: false, kind: "browser", device: await newBrowserKey() });
  t.after(() => tab.close());
  await tab.enrol(await laptop.logs.enrolCode("browser"));
  const phone = await app(t, "Phone");
  await phone.client.enrol(await laptop.logs.enrolCode());
  const { person } = await laptop.logs.me();
  const send = (from: MeshClient, preferences: unknown) => askOwn(from.endpoint, person, laptop.address(), "preferences", { preferences });

  const set = { theme: "dark", instructions: "Answer as the browser asked.", environment: { APP_FROM: "browser" }, hostDefaults: { previewMiB: 25 } };
  await tab.setPreferences(set);
  assert.equal((await send(tab, await tab.logs.preferences.kept(person))).status, 200);
  assert.deepEqual(await values(laptop), set, "a browser sets the preferences hosts act on, as the owner decided");
  assert.deepEqual(await laptop.hostDefaults(), { previewMiB: 25 });
  assert.deepEqual(Object.values(await laptop.logs.preferences.kept(person)).map(entry => entry.by), [tab.device, tab.device, tab.device, tab.device]);

  const now = new Date().toISOString();
  const named = await send(tab, { language: { value: "fr", at: now, by: phone.client.device }, theme: { value: "light", at: now, by: tab.device } });
  assert.equal(named.status, 200);
  assert.deepEqual([(await values(laptop)).language, (await values(laptop)).theme], [undefined, "light"], "what a browser sends in another device's name is left out, and what it sets itself is taken");
  assert.equal((await send(tab, { theme: { value: "pikibun", at: LATEST, by: tab.device } })).status, 200);
  assert.equal((await values(laptop)).theme, "light", "and one dated far ahead of the host's clock is left out");
  assert.equal((await send(phone.client, { language: { value: "fr", at: now, by: tab.device } })).status, 200);
  assert.equal((await values(laptop)).language, "fr", "an app passes on what another device set, as a host does");
});

test("a person's chat default, the host, model and reasoning level their sessions start with, is a private preference", () => {
  const chat = { connectorId: A, provider: "anthropic", modelId: "claude-opus-5-5", thinkingLevel: "high" };
  const set = changePreferences({}, { chat }, A, NOON);
  assert.deepEqual(preferenceValues(set.kept), { chat });
  assert.deepEqual(parseKeptPreferences(JSON.parse(JSON.stringify(set.kept))), set.kept);
  assert.equal(changePreferences(set.kept, { chat: { ...chat } }, A, NOON + 1).changed, false);
  assert.deepEqual(preferenceValues(changePreferences({}, { chat: { connectorId: A, provider: "faux", modelId: "m" } }, A, NOON).kept).chat, { connectorId: A, provider: "faux", modelId: "m" }, "a model without reasoning levels has none");
  for (const wrong of [{ ...chat, thinkingLevel: "huge" }, { ...chat, modelId: "" }, { ...chat, provider: 7 }, { ...chat, access: "read" }, { provider: "a", modelId: "b" }, { ...chat, modelId: "x".repeat(257) }, { ...chat, modelId: "a\nb" }, "claude"]) {
    assert.throws(() => changePreferences({}, { chat: wrong }, A, NOON), refused(400, /chat/), JSON.stringify(wrong));
  }
});

test("a person's environment for their sessions is a private preference of APP_ names, none of them a secret's", () => {
  const set = changePreferences({}, { environment: { APP_TEAM: "platform", APP_REGION: "eu" } }, A, NOON);
  assert.deepEqual(preferenceValues(set.kept), { environment: { APP_REGION: "eu", APP_TEAM: "platform" } }, "kept in the order of its names");
  assert.equal(changePreferences(set.kept, { environment: { APP_REGION: "eu", APP_TEAM: "platform" } }, A, NOON + 1).changed, false);
  assert.deepEqual(parseKeptPreferences(JSON.parse(JSON.stringify(set.kept))), set.kept);
  for (const wrong of [{ HOME: "/tmp" }, { APP_API_KEY: "k" }, { APP_TOKEN: "t" }, { APP_X: 7 }, { APP_X: "a\u0000b" }, Object.fromEntries(Array.from({ length: 33 }, (_, at) => [`APP_${at}`, "x"])), ["APP_X"]]) {
    assert.throws(() => changePreferences({}, { environment: wrong }, A, NOON), refused(400, /environment/), JSON.stringify(wrong));
  }
  assert.equal(preferenceValues(changePreferences(set.kept, { environment: null }, B, NOON + 5).kept).environment, null, "a cleared one travels as cleared");
});

test("a person's own instructions for their sessions are a private preference of bounded text", () => {
  const set = changePreferences({}, { instructions: "Answer briefly." }, A, NOON);
  assert.deepEqual(preferenceValues(set.kept), { instructions: "Answer briefly." });
  assert.deepEqual(parseKeptPreferences(JSON.parse(JSON.stringify(set.kept))), set.kept);
  for (const wrong of ["", "  ", 7, ["x"], "a\u0000b", "x".repeat(8001)]) {
    assert.throws(() => changePreferences({}, { instructions: wrong as string }, A, NOON), refused(400, /instructions/), JSON.stringify(wrong));
  }
  assert.equal(preferenceValues(changePreferences(set.kept, { instructions: null }, B, NOON + 5).kept).instructions, null, "cleared ones travel as cleared");
});

test("a device keeps its person's preferences in one file, which another person's preferences replace, and reads the order and hiding it kept before", async () => {
  const keep = new MemoryKeep();
  const kept = new MeshPreferences(keep);
  await keep.write(PREFERENCES_FILE, JSON.stringify({ order: [W2, W1, "not an ID"], hidden: [W2] }));
  const legacy = await kept.kept(A);
  assert.deepEqual(preferenceValues(legacy), { hiddenWorkspaces: [W2] }, "a list with something other than workspaces' IDs in it is dropped");
  await keep.write(PREFERENCES_FILE, JSON.stringify({ order: [W2, W1], hidden: [W2] }));
  assert.deepEqual(preferenceValues(await kept.kept(A)), { workspaceOrder: [W2, W1], hiddenWorkspaces: [W2] });
  assert.equal((await kept.kept(A)).workspaceOrder!.at, "1970-01-01T00:00:00.000Z", "what a device kept before counts as older than anything set since");

  await kept.change(A, { theme: "dark" }, B, NOON);
  assert.deepEqual(JSON.parse((await keep.read(PREFERENCES_FILE))!).person, A);
  assert.deepEqual(preferenceValues(await kept.kept(A)), { theme: "dark", workspaceOrder: [W2, W1], hiddenWorkspaces: [W2] });
  assert.deepEqual(await kept.kept(B), {}, "a device that became someone else's doesn't give them its former person's preferences");
  assert.equal((await kept.merge(B, { language: { value: "ja", at: "2026-12-03T12:00:00.000Z", by: A } })).changed, true);
  assert.deepEqual(preferenceValues(await kept.kept(B)), { language: "ja" });
  assert.deepEqual(await kept.kept(A), {});
  await Promise.all(["dark", "light", "pikibun"].map((theme, at) => kept.change(B, { theme }, A, NOON + at)));
  assert.deepEqual(preferenceValues(await kept.kept(B)), { language: "ja", theme: "pikibun" }, "changes on one device are made one at a time");
});

test("a backup holds its person's preferences, and a backup without them still opens", bounded, async () => {
  const person = "P".repeat(43);
  const preferences = changePreferences({}, { theme: "pikibun", workspaceOrder: [W1] }, A, NOON).kept;
  const made: PersonBackup = { person, recoveryCode: newRecoveryCode(), madeAt: "2026-12-03T00:00:00.000Z", madeBy: "D".repeat(43), logs: [{ log: person, kind: "user", entries: [{ any: "thing" }] }] };
  assert.deepEqual(await openBackup(await sealBackup({ ...made, preferences }, PASSPHRASE, { iterations: FEWEST }), PASSPHRASE), { ...made, preferences });
  assert.deepEqual(await openBackup(await sealBackup(made, PASSPHRASE, { iterations: FEWEST }), PASSPHRASE), made, "a version 1 file without them is what it was");
  assert.deepEqual(parsePersonBackup({ ...made, version: 1, preferences: {} }), made, "no preferences are none");
  assert.throws(() => parsePersonBackup({ ...made, version: 1, preferences: { theme: { value: "blue", at: "2026-12-03T12:00:00.000Z", by: A } } }), refused(400));
  assert.throws(() => parsePersonBackup({ ...made, version: 1, preferences: "dark" }), refused(400));
  assert.equal(JSON.parse(await sealBackup({ ...made, preferences }, PASSPHRASE, { iterations: FEWEST })).version, 1);
});

test("a person's preferences go between their own devices through their own hosts, into their backup, and to no other member", { timeout: 240_000 }, async t => {
  const laptop = await host(t, "Laptop");
  const desktop = await host(t, "Desktop");
  const enrol = decodeMeshCode(await laptop.logs.enrolCode());
  assert.ok(enrol?.kind === "enrol");
  assert.equal(await desktop.logs.enrolWith(enrol), laptop.person);
  const phone = await app(t, "Phone");
  await phone.client.enrol(await laptop.logs.enrolCode());
  const ws = await laptop.logs.foundWorkspace("Team");
  const cy = await host(t, "Cy's box");
  await cy.logs.join(invitation(await laptop.logs.inviteCode(ws, "member")));
  await until(async () => (await laptop.logs.me()).state.devices.filter(device => device.kind === "host" && device.address).length, count => count === 2, "both hosts saying where they are reached");
  await Promise.all([desktop.logs.pull(laptop.address(), [laptop.person]), phone.client.sync()]);
  await until(async () => (await phone.client.ownHosts()).filter(item => item.address).length, count => count === 2, "the phone learning where its person's hosts are");

  await assert.rejects(put(phone.api, "/api/me/preferences", { font: "big" }), refusedAt(400, "invalid_input", /private preferences are theme, language/));
  await assert.rejects(put(phone.api, "/api/me/preferences", { theme: "blue" }), refusedAt(400, "refused", /theme/));
  const set = await put<{ preferences: Preferences }>(phone.api, "/api/me/preferences", { theme: "dark", language: "ja" });
  assert.deepEqual(set.preferences, { theme: "dark", language: "ja" });
  await until(() => values(desktop), found => found.theme === "dark", "the desktop keeping what the phone set");
  assert.deepEqual(await values(laptop), { theme: "dark", language: "ja" });

  const workspaces = await phone.client.workspaces();
  assert.equal(workspaces.length, 1);
  const hidden = await put<{ workspaces: MeshWorkspace[] }>(phone.api, `/api/workspaces/${ws}/hidden`, { hidden: true });
  assert.deepEqual(hidden.workspaces.filter(item => !item.personal).map(item => [item.id, item.hidden === true]), [[ws, true]]);
  await until(() => values(laptop), found => found.hiddenWorkspaces?.[0] === ws, "hiding a workspace reaching the laptop");

  const { person } = await desktop.logs.me();
  await desktop.logs.preferences.change(person, { language: "ko" }, desktop.device, Date.now() + 1000);
  await desktop.sessions.own.sharePreferences();
  assert.equal((await values(laptop)).language, "ko", "one host passes a change to the other");
  await phone.client.sharePreferences();
  assert.deepEqual((await phone.api<{ preferences: Preferences }>("/api/me/preferences")).preferences, { theme: "dark", language: "ko", hiddenWorkspaces: [ws] });

  const tablet = await app(t, "Tablet");
  await tablet.client.enrol(await laptop.logs.enrolCode());
  await tablet.client.sync();
  await tablet.client.sharePreferences();
  assert.deepEqual((await tablet.api<{ preferences: Preferences }>("/api/me/preferences")).preferences, { theme: "dark", language: "ko", hiddenWorkspaces: [ws] }, "a new device of theirs gets them");
  assert.deepEqual((await tablet.api<{ workspaces: MeshWorkspace[] }>("/api/workspaces")).workspaces.filter(item => !item.personal).map(item => item.hidden === true), [true]);

  assert.equal(await cy.logs.keep.read(PREFERENCES_FILE), undefined, "another member's host keeps none of them");
  await assert.rejects(askOwn(cy.endpoint, cy.person, laptop.address(), "preferences", { preferences: {} }), refused(404, /another person's/));
  await assert.rejects(askOwn(cy.endpoint, laptop.person, laptop.address(), "preferences", { preferences: {} }), refused(403, /doesn't list this device/));
  const own = await askOwn(desktop.endpoint, person, laptop.address(), "preferences", { preferences: { theme: "dark" } });
  assert.deepEqual([own.status, own.body], [400, { error: "That isn't a person's private preferences" }]);
  for (const log of [laptop.person, ws]) {
    const text = JSON.stringify(await laptop.logs.store.entries(log));
    assert.ok(!text.includes("\"ko\"") && !text.includes("hiddenWorkspaces"), "they are in no log");
  }

  const fresh = await app(t, "Spare phone");
  const made = await post<{ backup: string; name: string; holds: { workspaces: number; people: number; preferences: boolean; backupKeys?: number } }>(phone.api, "/api/me/backup",
    { passphrase: PASSPHRASE, recoveryCode: await laptop.logs.savedRecovery() });
  assert.match(made.name, /^pikibun-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const { backupKeys, ...held } = made.holds;
  assert.deepEqual(held, { workspaces: 1, people: 1, preferences: true });
  assert.ok(backupKeys, "with the backup keys its person's hosts make as they are asked for them");
  const restored = await fresh.client.restore(made.backup, PASSPHRASE);
  assert.equal(restored.person, person);
  assert.deepEqual(await fresh.client.preferences(), { theme: "dark", language: "ko", hiddenWorkspaces: [ws] }, "a restored device has them before any host is up");
  const onDisk = JSON.parse(await readFile(join(laptop.directory, "mesh", PREFERENCES_FILE), "utf8")) as { person?: string };
  assert.equal(onDisk.person, person, "a host keeps them beside its logs, as its person's");
});

test("the command line's backup holds a host's preferences, and restoring it onto a running host gives that host them", bounded, async t => {
  const laptop = await host(t, "Laptop");
  await laptop.logs.preferences.change(laptop.person, { theme: "pikibun" }, laptop.device, Date.now());
  const files = await realpath(await mkdtemp(join(tmpdir(), "mesh-preferences-files-")));
  t.after(() => rm(files, { recursive: true, force: true }));
  const file = join(files, "fay.pikibun-backup");
  const run = async (directory: string, ...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 20_000, () => Promise.resolve(`${PASSPHRASE}\n`));
    return output;
  };
  assert.match(await run(laptop.directory, "backup", file), /It holds your private preferences too/);
  const running = await host(t, "Running", true);
  assert.match(await run(running.directory, "restore", file), new RegExp(`^This host is now a device of person ${laptop.person}`));
  assert.deepEqual(await values(running), { theme: "pikibun" });
});

test("You › Profile's backup: what it would hold, the recovery code where the device keeps none, and the passphrase's length", bounded, async t => {
  const tablet = await app(t, "Tablet");
  const founded = await tablet.client.found();
  const ws = await tablet.client.foundWorkspace("Team");
  await put(tablet.api, "/api/workspaces/order", { workspaceIds: [ws] });
  assert.deepEqual(await tablet.api("/api/me/backup"), { recovery: true, kept: true, workspaces: 1, preferences: true });
  await assert.rejects(post(tablet.api, "/api/me/backup", { passphrase: "short" }), refusedAt(400, "refused", /at least 12 characters/));
  await assert.rejects(post(tablet.api, "/api/me/backup", { passphrase: PASSPHRASE, more: 1 }), refusedAt(400, "invalid_input"));
  const made = await post<{ backup: string; bytes: number; holds: { workspaces: number; people: number; preferences: boolean } }>(tablet.api, "/api/me/backup", { passphrase: PASSPHRASE });
  assert.deepEqual(made.holds, { workspaces: 1, people: 0, preferences: true });
  assert.equal(made.bytes, Buffer.byteLength(made.backup));
  assert.ok(!made.backup.includes(founded.person) && !made.backup.includes(founded.recoveryCode));
  assert.deepEqual((await openBackup(made.backup, PASSPHRASE)).preferences?.workspaceOrder?.value, [ws]);

  await tablet.api("/api/me/recovery", { method: "DELETE" });
  assert.deepEqual(await tablet.api("/api/me/backup"), { recovery: true, kept: false, workspaces: 1, preferences: true });
  await assert.rejects(post(tablet.api, "/api/me/backup", { passphrase: PASSPHRASE }), refusedAt(409, "refused", /keeps no copy of your recovery code/));
  await assert.rejects(post(tablet.api, "/api/me/backup", { passphrase: PASSPHRASE, recoveryCode: newRecoveryCode() }), refusedAt(403, "refused", /isn't your recovery code/));
  const typed = await post<{ backup: string }>(tablet.api, "/api/me/backup", { passphrase: PASSPHRASE, recoveryCode: founded.recoveryCode.toLowerCase() });
  assert.equal((await openBackup(typed.backup, PASSPHRASE)).recoveryCode, founded.recoveryCode);
});
