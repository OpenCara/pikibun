import assert from "node:assert/strict";
import test from "node:test";
import { peerDevices, type RelayLogs } from "../apps/runner/src/mesh/relay-vouch.js";
import { workspaceHostOf, workspaceKey, workspaceKeys } from "../packages/shared/src/mesh-holders.js";
import { LogStore, RefusedOperation } from "../packages/shared/src/mesh-log-store.js";
import { newBrowserKey } from "../packages/shared/src/mesh-keys.js";
import { MeshLogs } from "../packages/shared/src/mesh-logs.js";
import { peerSettingKey } from "../packages/shared/src/mesh-peers.js";
import { MemoryLogStorage, memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { personSuccessor, SUCCESSOR_SETTING, USER_RULES, type UserDevice, type UserLogState } from "../packages/shared/src/user-log.js";
import { WORKSPACE_RULES, type WorkspaceLogState } from "../packages/shared/src/workspace-log.js";

const id = (fill: string) => fill.repeat(43).slice(0, 43);
const [fay, ada, gus, ws] = [id("f"), id("a"), id("g"), id("w")];
const key = Buffer.alloc(32, 7).toString("base64url");
const fays = Buffer.alloc(32, 1).toString("base64url");

type Listing = { person: string; signed?: boolean };
type Write = { by: string; state: "inactive" | null };

interface Case {
  what: string;
  listed: Listing[];
  removed?: string[];
  writes?: Write[];
  holder?: string;
  off: boolean;
}

const cases: Case[] = [
  { what: "a key one member lists is theirs", listed: [{ person: ada }], holder: ada, off: false },
  { what: "a key two members list and that signed in neither is nobody's", listed: [{ person: ada }, { person: gus }], off: false },
  { what: "a key two members list is the one's in whose log it signed", listed: [{ person: ada, signed: true }, { person: gus }], holder: ada, off: false },
  { what: "and nobody's where it signed in both", listed: [{ person: ada, signed: true }, { person: gus, signed: true }], off: false },
  { what: "a removed member's listing doesn't count, so removing them releases the key", listed: [{ person: ada }, { person: gus }], removed: [gus], holder: ada, off: false },
  { what: "nor where it signed in the removed member's log only", listed: [{ person: ada }, { person: gus, signed: true }], removed: [gus], holder: ada, off: false },
  { what: "a key only a removed member lists is nobody's in the workspace", listed: [{ person: gus }], removed: [gus], off: false },
  { what: "a key turned off as its holder's is off", listed: [{ person: ada }, { person: gus }], removed: [gus], writes: [{ by: fay, state: "inactive" }], holder: ada, off: true },
  { what: "an admin who lists the owner's key and writes it off as her own turns nothing off", listed: [{ person: fay, signed: true }, { person: ada }], writes: [{ by: ada, state: "inactive" }], holder: fay, off: false },
  { what: "a key with no holder is off where any member who lists it has it off", listed: [{ person: ada }, { person: gus }], writes: [{ by: ada, state: "inactive" }], off: true },
  { what: "and on again once that is undone", listed: [{ person: ada }, { person: gus }], writes: [{ by: ada, state: "inactive" }, { by: ada, state: null }], off: false },
];

function workspace(item: Case): WorkspaceLogState {
  const roles: WorkspaceLogState["roles"] = { [fay]: "owner", [ada]: "admin", [gus]: "member" };
  const grants: WorkspaceLogState["grants"] = {};
  for (const person of item.removed ?? []) {
    delete roles[person];
    grants[person] = id("r");
  }
  const writes = item.writes ?? [];
  const setting = peerSettingKey(key);
  return {
    log: ws, rules: 1, name: "Team", founder: fay, owners: [fay], roles, unconfirmed: {}, grants,
    settings: writes.length ? { [setting]: writes.at(-1)!.state ? { state: writes.at(-1)!.state! } : null } : {},
    offers: [], successors: [], heads: [], waiting: [], refused: [],
    ...(writes.length ? { peerWrites: { [setting]: writes.map(write => ({ value: write.state ? { state: write.state } : null, by: { person: write.by } })) } } : {}),
  } as WorkspaceLogState;
}

function users(item: Case): Map<string, UserLogState> {
  const found = new Map<string, UserLogState>();
  for (const person of [fay, ada, gus]) {
    const devices: UserDevice[] = person === fay ? [{ key: fays, kind: "host", name: "Fay's", enrolled: id("e"), signed: true }] : [];
    const listing = item.listed.find(entry => entry.person === person);
    if (listing) devices.push({ key, kind: "host", name: "Listed", enrolled: id("e"), ...(listing.signed ? { signed: true as const } : {}) });
    found.set(person, { log: person, rules: 1, devices, leaving: [], removed: {}, removedBrowsers: [], settings: {}, heads: [], waiting: [], refused: [] } as unknown as UserLogState);
  }
  return found;
}

function store(state: WorkspaceLogState, people: Map<string, UserLogState>): LogStore {
  return {
    version: 1,
    workspace: async (log: string) => log === ws ? state : undefined,
    user: async (person: string) => people.get(person),
    logs: async () => [{ id: ws, kind: "workspace" }],
    kind: async (log: string) => log === ws ? "workspace" : people.has(log) ? "user" : undefined,
  } as unknown as LogStore;
}

test("every place that asks whose a key is, and whether it is off, answers alike: one resolver over the workspace's current members", async () => {
  for (const item of cases) {
    const state = workspace(item);
    const people = users(item);
    const user = async (person: string) => people.get(person);
    const logs = new MeshLogs(memoryStorage().keep, store(state, people), { device: fays } as never, undefined, { kind: "host", name: "Fay" });
    const relay: RelayLogs = { device: fays, me: async () => ({ person: fay, state: people.get(fay)! }), store: store(state, people) } as unknown as RelayLogs;
    const reads = await logs.answer({ type: "kept" }, key).then(answer => answer.type === "kept" && answer.logs.includes(ws), () => false);
    const lists = item.listed.some(entry => entry.person === fay);
    const found = {
      holder: {
        resolver: (await workspaceKey(state, user, key)).holder,
        walk: (await workspaceKeys(state, user)).get(key)?.holder,
        deviceOwner: await logs.deviceOwner(ws, key),
        hostOf: await workspaceHostOf(state, user, key),
      },
      off: {
        resolver: (await workspaceKey(state, user, key)).off,
        walk: (await workspaceKeys(state, user)).get(key)?.off ?? false,
        deviceOff: await logs.deviceOff(state, id("x"), key),
        readers: !reads,
        relayVouch: !lists && !(await peerDevices(relay)).has(key),
      },
    };
    const listers = item.listed.filter(entry => !item.removed?.includes(entry.person));
    const reader = item.listed.length > 0 && !item.off;
    assert.deepEqual(found, {
      holder: { resolver: item.holder, walk: item.holder, deviceOwner: item.holder, hostOf: item.holder },
      off: { resolver: item.off, walk: item.off, deviceOff: item.off, readers: !reader, relayVouch: !lists && (item.off || !listers.length) },
    }, item.what);
    assert.deepEqual((await logs.deviceListings(ws, key)).map(entry => entry.person), listers.map(entry => entry.person).sort(), `${item.what}: only current members' listings`);
  }
});

test("every place that asks whose a key is follows a member who handed their log over: a carried device answers once it accepted in the successor", async () => {
  const [laptop, desktop, recovery, renewed, adas] = await Promise.all([newBrowserKey(), newBrowserKey(), newBrowserKey(), newBrowserKey(), newBrowserKey()]);
  const storage = new MemoryLogStorage();
  const store = new LogStore(storage);
  const founding = (name: string, more: object = {}) => ({ type: "found" as const, kind: "user" as const, rules: USER_RULES, nonce: `${name}-holders-test-nonce`, device: { kind: "host" as const, name }, ...more });
  const fay = (await store.sign(laptop, "user", {}, founding("Laptop", { recovery: recovery.device }))).id;
  await store.sign(laptop, "user", { log: fay }, { type: "enrol", device: desktop.device, kind: "host", name: "Desktop" });
  const ada = (await store.sign(adas, "user", {}, founding("Ada"))).id;
  const team = (await store.sign(adas, "workspace", { actor: ada }, { type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce: "holders-test-workspace", name: "Team", founder: ada })).id;
  await store.sign(adas, "workspace", { log: team, actor: ada }, { type: "role", member: fay, role: "member" });
  await store.sign(desktop, "workspace", { log: team, actor: fay }, { type: "offer", name: "skill.notes", value: { before: true } });

  const { founding: next } = personSuccessor((await store.userLog(fay))!, { signer: laptop.device, recovery: renewed.device, nonce: "holders-test-successor" });
  const successor = (await store.sign(laptop, "user", {}, next)).id;
  const kept = { [team]: await store.heads(team) };
  for (const device of [laptop, desktop]) await store.sign(recovery, "user", { log: fay }, { type: "remove", device: device.device, kept });
  await store.sign(recovery, "user", { log: fay }, { type: "setting", key: SUCCESSOR_SETTING, value: { log: successor } });

  const user = (person: string) => store.user(person);
  const logs = new MeshLogs(memoryStorage().keep, store, adas, undefined, { kind: "host", name: "Ada" });
  const relay = { device: adas.device, me: async () => ({ person: ada, state: (await store.user(ada))!, log: ada }), store } as unknown as RelayLogs;
  const answers = async (key: string) => {
    const state = (await store.workspace(team))!;
    return {
      resolver: (await workspaceKey(state, user, key)).holder, walk: (await workspaceKeys(state, user)).get(key)?.holder, deviceOwner: await logs.deviceOwner(team, key),
      hostOf: await workspaceHostOf(state, user, key),
      reads: await logs.answer({ type: "kept" }, key).then(answer => answer.type === "kept" && answer.logs.includes(team), () => false),
      relayVouch: (await peerDevices(relay)).has(key),
    };
  };
  const holds = { resolver: fay, walk: fay, deviceOwner: fay, hostOf: fay, reads: true, relayVouch: true };
  const nobody = { resolver: undefined, walk: undefined, deviceOwner: undefined, hostOf: undefined, reads: false, relayVouch: false };
  assert.deepEqual((await store.chain(fay))?.current, successor);
  assert.deepEqual((await store.userLog(fay))?.devices, [], "the old log lists nobody");
  assert.deepEqual(await answers(laptop.device), holds, "the device that handed over is the person's, through the successor");
  assert.deepEqual(await answers(desktop.device), nobody, "a carried device that hasn't accepted yet is nobody's");
  assert.equal((await store.workspace(team))?.offers.length, 1, "and what it signed that the hand-over kept stands");
  await assert.rejects(store.sign(desktop, "workspace", { log: team, actor: fay }, { type: "offer", name: "skill.later", value: { after: true } }),
    (error: unknown) => error instanceof RefusedOperation && error.reason === "device", "while what it signs since counts for nothing");

  const other = new LogStore(storage);
  assert.deepEqual((await other.user(fay))?.awaiting?.map(device => device.key), [desktop.device]);
  await store.sign(desktop, "user", { log: successor }, { type: "accept" });
  assert.deepEqual(await answers(desktop.device), holds, "once it accepted, it is the person's everywhere");
  assert.deepEqual((await other.user(fay))?.devices.map(device => device.key).sort(), [laptop.device, desktop.device].sort(), "and another store over the same storage sees it at once");
  await store.sign(desktop, "workspace", { log: team, actor: fay }, { type: "offer", name: "skill.later", value: { after: true } });
  assert.equal((await store.workspace(team))?.offers.length, 2);
});

test("a device only removed members list is still kept from the log where it was turned off as theirs", async () => {
  const item: Case = { what: "", listed: [{ person: gus }], removed: [gus], writes: [{ by: fay, state: "inactive" }], off: false };
  const state = workspace(item);
  const people = users(item);
  const logs = new MeshLogs(memoryStorage().keep, store(state, people), { device: fays } as never, undefined, { kind: "host", name: "Fay" });
  assert.equal(await logs.deviceOwner(ws, key), undefined, "it is no member's");
  await assert.rejects(logs.answer({ type: "kept" }, key), (error: unknown) => error instanceof Error && /Only a person's own devices/.test(error.message),
    "and it reads nothing of the log, as before its person was removed");
  const on = workspace({ ...item, writes: [] });
  const reading = new MeshLogs(memoryStorage().keep, store(on, people), { device: fays } as never, undefined, { kind: "host", name: "Fay" });
  assert.deepEqual(await reading.answer({ type: "kept" }, key), { type: "kept", logs: [ws] }, "while one never turned off still reads the log up to the removal");
});
