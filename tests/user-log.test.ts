import assert from "node:assert/strict";
import test from "node:test";
import { base64url, publicKeyOf } from "../packages/shared/src/identity.js";
import { UnknownRules } from "../packages/shared/src/log-rules.js";
import { parseOperation, signOperation, verifyOperation, type LogEntry, type LogOperation } from "../packages/shared/src/mesh-log.js";
import {
  deviceHolder, deviceNameKey, judgeUser, KNOWN_USER_RULES, personSuccessor, resolveUser, SUCCESSOR_SETTING, userLog, USER_RULES, vouchFor, vouching,
  type DeviceKind, type UserAction, type UserFounding, type UserLogState,
} from "../packages/shared/src/user-log.js";
import { resolveWorkspace, WORKSPACE_RULES, type WorkspaceAction } from "../packages/shared/src/workspace-log.js";
import { deviceDescriptionKey } from "../packages/shared/src/host-descriptions.js";
import { servedFromBrowserOnly, servedHostKey, servedHosts, servesOn, trustedFromBrowserOnly, trustedHostKey, trustedHosts, untrustsHost } from "../packages/shared/src/mesh-trust.js";
import { generator, padded, shuffle, UnsignedLog } from "./helpers/logs.js";

const [laptop, desktop, phone, tablet, browser, kiosk, stranger, phrase] = ["laptop", "desktop", "phone", "tablet", "browser", "kiosk", "stranger", "phrase"].map(padded) as [string, string, string, string, string, string, string, string];
const nonce = "person-log-test-nonce";
const until = "2026-12-07T00:00:00.000Z";

class Person {
  readonly #log = new UnsignedLog<UserAction>();

  get entries(): LogEntry<UserAction>[] { return this.#log.entries; }

  get log(): string { return this.#log.log; }

  static async found(more: Partial<UserFounding> = {}, first = laptop): Promise<Person> {
    const person = new Person();
    await person.#log.add({ device: first }, { type: "found", kind: "user", rules: USER_RULES, nonce, device: { kind: "host", name: "Laptop" }, ...more }, []);
    return person;
  }

  static async from(founding: UserFounding, signer: string): Promise<Person> {
    const person = new Person();
    await person.#log.add({ device: signer }, founding, []);
    return person;
  }

  accept(device: string, seen?: string[]): Promise<string> { return this.act(device, { type: "accept" }, seen); }

  awaiting(): string[] { return (this.state().awaiting ?? []).map(device => device.key); }

  heads(): string[] { return this.#log.heads(); }

  act(device: string, action: UserAction, seen: string[] = this.heads()): Promise<string> { return this.#log.add({ device }, action, seen); }

  enrol(by: string, device: string, kind: DeviceKind = "host", seen?: string[]): Promise<string> {
    return this.act(by, { type: "enrol", device, kind, name: `A ${kind}`, ...(kind === "browser" ? { until } : {}) }, seen);
  }

  remove(by: string, device: string, kept: Record<string, string[]> = {}, seen?: string[]): Promise<string> { return this.act(by, { type: "remove", device, kept }, seen); }

  state(): UserLogState { return resolveUser(this.log, this.entries); }

  devices(): string[] { return this.state().devices.map(device => device.key); }

  reason(id: string) { return this.state().refused.find(refusal => refusal.id === id)?.reason; }
}

test("a person's log starts from their first device, and from a recovery key above it where they made one", async () => {
  const fay = await Person.found();
  assert.deepEqual(fay.state(), {
    log: fay.log, rules: 1, devices: [{ key: laptop, kind: "host", name: "Laptop", enrolled: fay.log, signed: true }], leaving: [], removed: {}, removedBrowsers: [], settings: {},
    heads: [fay.log], waiting: [], refused: [],
  });
  const careful = await Person.found({ recovery: phrase, settings: { name: "Fay" } });
  assert.equal(careful.state().recovery, phrase);
  assert.deepEqual(careful.devices(), [laptop], "the recovery key is no device");
  assert.deepEqual(careful.state().settings, { name: "Fay" });
  assert.equal((await Person.found({ recovery: laptop })).state().recovery, undefined, "a device isn't its own recovery key");

  const newer = await Person.found({ rules: 3 });
  assert.throws(() => newer.state(), (error: unknown) => error instanceof UnknownRules && error.rules === 3 && error.kind === "person");
  assert.deepEqual([USER_RULES, KNOWN_USER_RULES], [1, [1, 2]], "people are founded with rules 1 still, and rules 2 are known");
  assert.throws(() => resolveUser(fay.log, []), /founding operation is missing/);
});

test("any device enrols another, which ranks below it, and a browser enrols nothing", async () => {
  const fay = await Person.found();
  const second = await fay.enrol(laptop, desktop);
  const third = await fay.enrol(desktop, phone, "app");
  const page = await fay.enrol(phone, browser, "browser");
  assert.deepEqual(fay.state().devices, [
    { key: laptop, kind: "host", name: "Laptop", enrolled: fay.log, signed: true },
    { key: desktop, kind: "host", name: "A host", enrolled: second, signed: true },
    { key: phone, kind: "app", name: "A app", enrolled: third, signed: true },
    { key: browser, kind: "browser", name: "A browser", until, enrolled: page },
  ]);
  assert.equal(fay.reason(await fay.enrol(browser, tablet, "app")), "unauthorised", "a browser's key enrols nothing");
  assert.equal(fay.reason(await fay.enrol(stranger, tablet)), "unauthorised", "nor does a key that was never enrolled");
  assert.equal(fay.reason(await fay.enrol(stranger, stranger)), "malformed", "nobody enrols themselves");
  assert.equal(fay.reason(await fay.enrol(desktop, laptop)), "founder");
  await fay.enrol(laptop, phone, "browser");
  assert.equal(fay.state().devices.find(device => device.key === phone)?.kind, "browser", "an older device changes what a newer one is");
  assert.equal(fay.reason(await fay.enrol(phone, tablet)), "unauthorised");
  assert.equal(vouchFor(fay.state(), phone, padded("team")), "browser");
  assert.equal(vouchFor(fay.state(), desktop, padded("team")), "device");
  await fay.remove(laptop, phone, { [padded("team")]: [padded("kept")] });
  assert.deepEqual(vouchFor(fay.state(), phone, padded("team")), { kept: [padded("kept")], browser: true }, "a removed browser's key is a browser's still, in what its removal kept");
  assert.deepEqual(fay.state().removedBrowsers, [phone]);
  await fay.enrol(desktop, phone, "app");
  assert.deepEqual(fay.devices(), [laptop, desktop, phone, browser], "a removed key can be enrolled again, by a device older than it was");
  assert.equal(vouchFor(fay.state(), phone, padded("team")), "device", "which trusts all that key ever signed: a host that comes back makes a new key instead");
  assert.deepEqual([fay.state().removed, fay.state().removedBrowsers], [{}, []]);
  await fay.remove(laptop, phone, { [padded("team")]: [padded("kept")] });
  assert.deepEqual(vouchFor(fay.state(), phone, padded("team")), { kept: [padded("kept")] }, "a key is what its last enrolment that stands made it");

  const twice = await Person.found();
  await twice.enrol(laptop, desktop);
  const start = twice.heads();
  await twice.enrol(desktop, tablet, "browser", start);
  await twice.enrol(laptop, tablet, "app", start);
  assert.deepEqual(twice.state().devices.find(device => device.key === tablet)?.kind, "app", "of two enrolments of one key made without knowledge of each other, the older device's stands");
  assert.deepEqual(resolveUser(twice.log, [...twice.entries].reverse()), twice.state());
});

test("an older device outranks a newer one: a device removes the ones enrolled after it and never one before", async () => {
  const fay = await Person.found();
  await fay.enrol(laptop, desktop);
  await fay.enrol(laptop, phone, "app");
  await fay.enrol(phone, browser, "browser");
  assert.equal(fay.reason(await fay.remove(phone, laptop)), "founder", "nobody removes the first device where there is no recovery key");
  assert.equal(fay.reason(await fay.remove(phone, desktop)), "unauthorised", "a stolen new phone can't evict a host");
  assert.equal(fay.reason(await fay.remove(browser, phone)), "unauthorised");
  assert.equal(fay.reason(await fay.remove(laptop, laptop)), "founder");

  const start = fay.heads();
  const byNewer = await fay.remove(phone, desktop, {}, start);
  const byOlder = await fay.remove(desktop, phone, {}, start);
  assert.deepEqual([fay.reason(byNewer), fay.reason(byOlder)], ["unauthorised", undefined], "two devices never validly remove each other");
  assert.deepEqual(fay.devices(), [laptop, desktop, browser], "what the removed device had enrolled, and its remover had seen, stays");

  const backdated = await fay.enrol(phone, tablet, "host", start);
  assert.equal(fay.reason(backdated), "overridden", "a removed device's key can still sign as if before, and what its removal never named is dropped");
  assert.equal(fay.reason(await fay.remove(desktop, browser)), undefined);
  assert.deepEqual(fay.devices(), [laptop, desktop]);
  assert.deepEqual(Object.keys(fay.state().removed).sort(), [browser, phone].sort());

  const chain = await Person.found();
  const enrolled = await chain.enrol(laptop, desktop);
  await chain.enrol(desktop, phone, "app");
  await chain.enrol(phone, browser, "browser");
  await chain.remove(laptop, desktop, {}, [enrolled]);
  assert.deepEqual(chain.devices(), [laptop], "and what a device enrolled that its removal hadn't seen goes with it, with whatever that enrolled");
  assert.deepEqual(resolveUser(chain.log, shuffle(chain.entries)), chain.state());
});

test("a recovery key outranks every device, and nothing in the log changes it", async () => {
  const fay = await Person.found({ recovery: phrase });
  await fay.enrol(laptop, desktop);
  assert.equal(fay.reason(await fay.remove(laptop, phrase)), "founder");
  assert.equal(fay.reason(await fay.remove(phrase, phrase)), "founder");
  assert.equal(fay.reason(await fay.enrol(laptop, phrase)), "founder");
  assert.equal(fay.reason(await fay.remove(desktop, laptop)), "unauthorised");

  const start = fay.heads();
  const stolen = await fay.enrol(laptop, stranger, "host", start);
  await fay.remove(phrase, laptop, {}, start);
  assert.equal(fay.reason(stolen), "overridden", "it removes the first device too, with what that device did unseen");
  await fay.enrol(phrase, tablet, "app");
  assert.deepEqual(fay.devices(), [desktop, tablet]);
  assert.equal(fay.state().recovery, phrase);
  assert.equal(vouchFor(fay.state(), phrase, fay.log), "unknown", "it acts in its person's log only");
});

test("a device removes itself, which stops what it does at once and stands for the others once an older device confirms it", async () => {
  const [team, other] = [padded("team"), padded("other")];
  const [first, second, third] = [padded("first"), padded("second"), padded("third")];
  const fay = await Person.found();
  await fay.enrol(laptop, desktop);
  await fay.enrol(laptop, phone, "app");
  const start = fay.heads();
  const left = await fay.remove(phone, phone, { [team]: [first] });
  assert.deepEqual(fay.devices(), [laptop, desktop]);
  assert.deepEqual(fay.state().leaving, [phone]);
  assert.deepEqual(fay.state().removed, { [phone]: { [team]: [first] } });
  assert.equal(fay.reason(await fay.enrol(phone, tablet)), "unauthorised", "it enrols nothing after that");

  const asBefore = await fay.remove(phone, phone, { [team]: [second], [other]: [third] }, start);
  assert.deepEqual(fay.state().removed[phone], { [other]: [third], [team]: [first, second] }, "until it is confirmed, its key can still vouch for more by signing as if before");
  await fay.remove(desktop, phone, { [team]: [first] }, [left]);
  assert.deepEqual(fay.state().leaving, []);
  assert.deepEqual(fay.state().removed[phone], { [team]: [first] }, "the confirmation never saw that, so it is dropped");
  assert.equal(fay.reason(asBefore), undefined);
  assert.deepEqual(resolveUser(fay.log, [...fay.entries].reverse()), fay.state());
});

test("any device keeps its person's settings, a reserved key needs a full device, and the older device's value stands", async () => {
  const fay = await Person.found({ settings: { name: "Fay" } });
  await fay.enrol(laptop, phone, "app");
  await fay.enrol(phone, browser, "browser");
  const start = fay.heads();
  await fay.act(browser, { type: "setting", key: "name", value: "Fay B." }, start);
  assert.equal(fay.state().settings.name, "Fay B.");
  await fay.act(phone, { type: "setting", key: "name", value: "Fay P." }, start);
  assert.equal(fay.state().settings.name, "Fay P.");
  assert.equal(fay.reason(await fay.act(browser, { type: "setting", key: "reserved.trusted", value: [browser] })), "unauthorised");
  await fay.act(phone, { type: "setting", key: "reserved.trusted", value: [laptop] });
  assert.equal(fay.reason(await fay.act(stranger, { type: "setting", key: "name", value: "Eve" })), "unauthorised");
  await fay.act(laptop, { type: "setting", key: "name", value: null });
  assert.deepEqual(fay.state().settings, { "reserved.trusted": [laptop] });
});

test("a person's log keeps who wrote each trusted. and served. setting, and of those their hosts read only what a full device wrote", async () => {
  const [home, studio, pocket, page, shared, other] = [1, 2, 3, 4, 7, 8].map(fill => base64url(new Uint8Array(32).fill(fill))) as [string, string, string, string, string, string];
  const fay = await Person.found({ settings: { [servedHostKey(shared)]: true } }, home);
  await fay.enrol(home, studio);
  await fay.enrol(home, pocket, "app");
  await fay.enrol(pocket, page, "browser");
  await fay.act(page, { type: "setting", key: trustedHostKey(studio), value: true });
  await fay.act(page, { type: "setting", key: servedHostKey(other), value: true });
  assert.equal(fay.state().settings[trustedHostKey(studio)], true, "a browser's write counts in the log as before, as a person's log has no successor to move to other rules");
  assert.deepEqual(fay.state().trustWrites, {
    [servedHostKey(other)]: [{ value: true, by: { device: page, browser: true } }],
    [servedHostKey(shared)]: [{ value: true, by: { device: home } }],
    [trustedHostKey(studio)]: [{ value: true, by: { device: page, browser: true } }],
  });
  assert.deepEqual(trustedHosts(fay.state()), [], "a browser's trusted. trusts no host");
  assert.deepEqual([untrustsHost(fay.state(), studio), untrustsHost(fay.state(), home)], [false, false], "and a host only a browser trusted, or none did, isn't untrusted either");
  assert.deepEqual([servesOn(fay.state(), other), servesOn(fay.state(), shared), servedHosts(fay.state())], [false, true, [shared]], "nor does its served. let a host serve");
  assert.deepEqual([trustedFromBrowserOnly(fay.state()), servedFromBrowserOnly(fay.state())], [[studio], [other]], "the app says which of them its person's settings name, for a full device to confirm");

  await fay.act(pocket, { type: "setting", key: trustedHostKey(studio), value: true });
  assert.deepEqual(trustedHosts(fay.state()), [studio], "an app's write trusts it");
  assert.deepEqual(trustedFromBrowserOnly(fay.state()), [], "and confirms it");
  await fay.act(page, { type: "setting", key: trustedHostKey(studio), value: null });
  assert.equal(fay.state().settings[trustedHostKey(studio)], undefined);
  assert.deepEqual(trustedHosts(fay.state()), [studio], "a browser's write after an app's doesn't change it");
  assert.equal(untrustsHost(fay.state(), studio), false);
  assert.deepEqual(trustedFromBrowserOnly(fay.state()), [], "a browser's untrust after an app's trust leaves a trusted host, which needs no confirming");
  await fay.act(home, { type: "setting", key: servedHostKey(shared), value: null });
  assert.deepEqual(servedHosts(fay.state()), []);
  await fay.act(page, { type: "setting", key: servedHostKey(shared), value: true });
  assert.deepEqual([servedHosts(fay.state()), servedFromBrowserOnly(fay.state())], [[], [other, shared].sort()], "nor does a browser's write after a full device's untrust");
  await fay.act(pocket, { type: "setting", key: servedHostKey(other), value: true });
  assert.deepEqual([servedHosts(fay.state()), servedFromBrowserOnly(fay.state())], [[other], [shared]]);

  await fay.enrol(home, page, "host");
  assert.deepEqual(trustedHosts(fay.state()), [studio], "what a key wrote as a browser stays a browser's once it is enrolled again as a full device");
  await fay.act(page, { type: "setting", key: trustedHostKey(studio), value: null });
  assert.deepEqual(trustedHosts(fay.state()), [], "and what it writes as one counts");
  assert.equal(untrustsHost(fay.state(), studio), true, "a full device's untrust is one");
  assert.equal(untrustsHost(fay.state(), stranger), false, "a key the log doesn't list as a host of the person is neither");
  await fay.act(home, { type: "setting", key: trustedHostKey(studio), value: true });
  await fay.remove(home, studio);
  assert.deepEqual([trustedHosts(fay.state()), untrustsHost(fay.state(), studio)], [[], true], "and a host its person removed is untrusted, whatever was written last");
  assert.deepEqual(resolveUser(fay.log, [...fay.entries].reverse()), fay.state());
  assert.equal((await Person.found()).state().trustWrites, undefined, "a log with no such setting has no record of them");
});

test("a device is renamed by a setting of its person's log, which any of their devices signs, and is listed by the name it was enrolled with without one", async () => {
  const [first, second, third] = [1, 2, 3].map(fill => base64url(new Uint8Array(32).fill(fill))) as [string, string, string];
  const fay = await Person.found({}, first);
  await fay.enrol(first, second);
  await fay.enrol(first, third, "app");
  await fay.enrol(first, laptop);
  assert.match(deviceNameKey(second), /^device-name\.[0-9a-f]{64}$/);
  await fay.act(second, { type: "setting", key: deviceNameKey(second), value: "Studio" });
  assert.equal(fay.state().devices.find(device => device.key === second)?.name, "Studio");
  await fay.act(third, { type: "setting", key: deviceNameKey(first), value: "Old laptop" });
  assert.equal(fay.state().devices[0]!.name, "Old laptop", "from another of the person's devices too");
  await fay.act(first, { type: "setting", key: deviceNameKey(third), value: "\u0000" });
  await fay.act(first, { type: "setting", key: deviceNameKey(second), value: 7 });
  assert.deepEqual(fay.state().devices.map(device => device.name), ["Old laptop", "A host", "A app", "A host"], "a value that is no name leaves the enrolled one, as does a key that names no device");
  assert.equal(fay.reason(await fay.act(stranger, { type: "setting", key: deviceNameKey(second), value: "Eve's" })), "unauthorised");
  await fay.act(first, { type: "setting", key: deviceNameKey(first), value: null });
  assert.equal(fay.state().devices[0]!.name, "Laptop");
  assert.deepEqual(resolveUser(fay.log, [...fay.entries].reverse()), fay.state());
});

test("a host says where it is reached, and only for itself: an app and a browser are listed with no address, whatever they sign", async () => {
  const fay = await Person.found();
  await fay.enrol(laptop, desktop);
  await fay.enrol(laptop, phone, "app");
  await fay.enrol(laptop, browser, "browser");
  const start = fay.heads();
  await fay.act(laptop, { type: "address", relay: "https://relay.example/", direct: ["203.0.113.7:4433"] }, start);
  await fay.act(desktop, { type: "address", relay: "https://relay.example/" }, start);
  await fay.act(phone, { type: "address", relay: "https://relay.example/" }, start);
  await fay.act(browser, { type: "address", relay: "https://elsewhere.example/" }, start);
  assert.deepEqual(fay.state().devices.map(device => device.address), [
    { device: laptop, relay: "https://relay.example/", direct: ["203.0.113.7:4433"] }, { device: desktop, relay: "https://relay.example/" }, undefined, undefined,
  ], "so nobody dials an app that is closed, or a page");
  await fay.act(laptop, { type: "address", relay: "https://other.example/" });
  await fay.act(desktop, { type: "address" });
  assert.deepEqual(fay.state().devices.map(device => device.address), [{ device: laptop, relay: "https://other.example/" }, undefined, undefined, undefined],
    "the last one a host signed stands, and one with nothing in it takes the address away");
  await fay.enrol(laptop, phone, "host");
  assert.deepEqual(fay.state().devices.find(device => device.key === phone)?.address, { device: phone, relay: "https://relay.example/" }, "a key that is made a host is reached where it said");
  assert.equal(fay.reason(await fay.act(stranger, { type: "address", relay: "https://evil.example/" })), "unauthorised");
  assert.deepEqual(resolveUser(fay.log, [...fay.entries].reverse()), fay.state());
});

test("in a workspace, an operation counts only from a device its person's log vouches for, and from a removed one only up to what its removal kept", async () => {
  const fay = await Person.found();
  await fay.enrol(laptop, phone, "app");
  const olga = await Person.found({}, desktop);
  const people = new Map([[fay.log, fay], [olga.log, olga]]);
  const team = new UnsignedLog<WorkspaceAction>();
  await team.add({ actor: fay.log, device: laptop }, { type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce, name: "Team", founder: fay.log }, []);
  const state = () => resolveWorkspace(team.log, team.entries, vouching(person => people.get(person)?.state(), team.log));
  const reason = (id: string) => state().refused.find(refusal => refusal.id === id)?.reason;
  const member = (name: string) => padded(name);

  const start = team.heads();
  const fromPhone = await team.add({ actor: fay.log, device: phone }, { type: "role", member: olga.log, role: "admin" }, start);
  const fromOlga = await team.add({ actor: olga.log, device: desktop }, { type: "role", member: member("max"), role: "member" }, [fromPhone]);
  assert.equal(reason(await team.add({ actor: fay.log, device: stranger }, { type: "role", member: member("eve"), role: "owner" }, start)), "device", "a key its person never enrolled");
  assert.equal(reason(await team.add({ actor: fay.log, device: desktop }, { type: "role", member: member("eve"), role: "owner" }, start)), "device", "another person's device");
  assert.equal(reason(await team.add({ actor: member("nobody"), device: laptop }, { type: "name", name: "Theirs" }, start)), "device", "a person whose log isn't known");
  assert.deepEqual(state().roles, { [fay.log]: "owner", [member("max")]: "member", [olga.log]: "admin" });

  await fay.remove(laptop, phone, { [team.log]: [fromPhone] });
  const backdated = await team.add({ actor: fay.log, device: phone }, { type: "role", member: member("eve"), role: "owner" }, start);
  const later = await team.add({ actor: fay.log, device: phone }, { type: "name", name: "Taken" }, team.heads());
  assert.deepEqual([reason(backdated), reason(later), reason(fromPhone), reason(fromOlga)], ["device", "device", undefined, undefined],
    "what the stolen phone signs counts only where its removal kept it, however it is dated");
  assert.equal(state().name, "Team");
  assert.deepEqual(resolveWorkspace(team.log, [...team.entries].reverse(), vouching(person => people.get(person)?.state(), team.log)), state());

  const strict = await Person.found();
  await strict.enrol(laptop, phone, "app");
  await strict.remove(laptop, phone);
  people.set(fay.log, strict);
  assert.deepEqual([reason(fromPhone), reason(fromOlga)], ["device", "unauthorised"], "a removal that keeps nothing drops all the device did there, and what stood on it");
  assert.deepEqual(state().roles, { [fay.log]: "owner" });
});

test("in a workspace, what a person's browser signs is a browser's, enrolled or removed, until its key is made a full device", async () => {
  const fay = await Person.found();
  await fay.enrol(laptop, browser, "browser");
  const people = new Map([[fay.log, fay]]);
  const team = new UnsignedLog<WorkspaceAction>();
  await team.add({ actor: fay.log, device: laptop }, { type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce, name: "Team", founder: fay.log }, []);
  const state = () => resolveWorkspace(team.log, team.entries, vouching(person => people.get(person)?.state(), team.log));
  const reason = (id: string) => state().refused.find(refusal => refusal.id === id)?.reason;
  const start = team.heads();
  const admin = await team.add({ actor: fay.log, device: browser }, { type: "role", member: padded("ada"), role: "admin" }, start);
  const added = await team.add({ actor: fay.log, device: browser }, { type: "role", member: padded("max"), role: "member" }, start);
  assert.deepEqual([reason(admin), reason(added)], ["browser", undefined], "the workspace's judgement learns the device's kind from its person's log");
  assert.deepEqual(state().roles, { [fay.log]: "owner", [padded("max")]: "member" });

  await fay.remove(laptop, browser, { [team.log]: team.heads() });
  const late = await team.add({ actor: fay.log, device: browser }, { type: "role", member: padded("mia"), role: "member" }, team.heads());
  assert.deepEqual([reason(admin), reason(added), reason(late)], ["browser", undefined, "device"], "its removal keeps what it had seen, as a browser's, and drops what it signs after");

  await fay.enrol(laptop, browser, "host");
  assert.deepEqual([reason(admin), reason(added), reason(late)], [undefined, undefined, undefined],
    "a key enrolled again as a full device is one in all it ever signed: a browser that comes back makes a new key instead");
});

async function randomPerson(seed: number, size: number, rules = 1): Promise<Person> {
  const random = generator(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const keys = [laptop, desktop, phone, tablet, browser, kiosk];
  const person = await Person.found({ rules, ...seed % 2 ? { recovery: phrase } : {} });
  const logs = [padded("team"), padded("other")];
  for (let step = 0; step < size; step++) {
    const known = person.entries.map(entry => entry.id);
    const seen = random() < 0.35 ? person.heads() : [...new Set(Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(known)))];
    const enrolled = [...person.devices(), ...person.awaiting()];
    const fresh = () => padded(`device-${seed}-${Math.floor(random() * 16)}`);
    const by = random() < 0.1 && seed % 2 ? phrase : random() < 0.8 && enrolled.length ? pick(enrolled) : pick([...keys, stranger]);
    const roll = random();
    if (rules >= 2 && random() < 0.2) await person.accept(random() < 0.8 && person.awaiting().length ? pick(person.awaiting()) : by, seen);
    else if (roll < 0.05) await person.act(by, { type: "address", relay: `https://relay-${step}.example/` }, seen);
    else if (roll < 0.1) await person.act(by, { type: "setting", key: pick(["name", "reserved.trusted"]), value: step % 4 ? step : null }, seen);
    else if (roll < 0.6) await person.enrol(by, random() < 0.7 ? fresh() : pick(keys), pick(["host", "host", "app", "browser"] as const), seen);
    else await person.remove(by, random() < 0.2 ? by : random() < 0.8 && enrolled.length ? pick(enrolled) : fresh(), random() < 0.5 ? { [pick(logs)]: [pick(known)] } : {}, seen);
  }
  return person;
}

for (const rules of KNOWN_USER_RULES) test(`random logs of a person under rules ${rules} settle in one pass, whatever order they arrive in`, { timeout: 300_000 }, async () => {
  let refusedSomewhere = 0;
  let overriddenSomewhere = 0;
  let removedSomewhere = 0;
  let awaitingSomewhere = 0;
  const seeds = Number(process.env.USER_LOG_SEEDS ?? 300);
  const longest = Number(process.env.USER_LOG_SIZE ?? 60);
  for (let seed = 1; seed <= seeds; seed++) {
    const person = await randomPerson(seed, 20 + (seed % longest), rules);
    const judged = judgeUser(person.log, person.entries);
    const { state } = judged;
    assert.equal(judged.revisions, 0, `seed ${seed}: a verdict changed once every operation was judged`);
    assert.deepEqual(resolveUser(person.log, [...person.entries].reverse()), state, `seed ${seed}: reversed`);
    assert.deepEqual(resolveUser(person.log, shuffle(person.entries, generator(seed * 7919))), state, `seed ${seed}: shuffled`);

    const keys = state.devices.map(device => device.key);
    assert.equal(new Set(keys).size, keys.length, `seed ${seed}: a device is listed once`);
    assert.ok(!keys.includes(stranger) && !keys.includes(phrase), `seed ${seed}: the recovery key is no device, and nobody enrolled the stranger`);
    if (seed % 2 === 0) assert.equal(keys[0], laptop, `seed ${seed}: without a recovery key the first device stays first`);
    assert.ok(keys.every(key => !(key in state.removed)), `seed ${seed}: a device is enrolled or removed`);
    assert.ok(state.leaving.every(key => key in state.removed), `seed ${seed}: a device that left is removed`);
    assert.ok(state.refused.every(refusal => refusal.reason !== "unsettled"), `seed ${seed}`);
    const full = state.devices.filter(device => device.kind !== "browser").length;
    assert.ok(state.devices.slice(0, full).every(device => device.kind !== "browser"), `seed ${seed}: full devices come before browsers`);
    if (rules >= 2) {
      const waiting = (state.awaiting ?? []).map(device => device.key);
      assert.ok(state.devices.every(device => device.signed), `seed ${seed}: under rules 2 a device is listed only once it signed there`);
      assert.ok(waiting.every(key => !keys.includes(key) && !(key in state.removed)), `seed ${seed}: a key awaits, is a device or was removed`);
      const counted = judged.counted;
      assert.ok(Object.keys(state.removed).every(key => person.entries.some(entry => entry.operation.device === key && counted.has(entry.id))), `seed ${seed}: a key removed is listed as removed only where it had signed`);
      if (waiting.length) awaitingSomewhere++;
    } else assert.equal(state.awaiting, undefined);
    if (state.refused.length) refusedSomewhere++;
    if (state.refused.some(refusal => refusal.reason === "overridden")) overriddenSomewhere++;
    if (Object.keys(state.removed).length) removedSomewhere++;
  }
  assert.ok(refusedSomewhere > seeds * 0.9 && overriddenSomewhere > seeds * 0.3 && removedSomewhere > seeds * 0.5,
    `of ${seeds} random logs, ${refusedSomewhere} refuse something, ${overriddenSomewhere} override something and ${removedSomewhere} remove a device`);
  if (rules >= 2) assert.ok(awaitingSomewhere > seeds * 0.3, `of ${seeds} random logs, ${awaitingSomewhere} have a key awaiting`);
});

test("a log says which of its devices have signed in it, and what a key signed in one log can't be carried into another, so a key listed by two people is the one's where it signed", async () => {
  const pair = async () => {
    const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
    return { privateKey: keys.privateKey, publicKey: await publicKeyOf(keys.publicKey) };
  };
  const [host, eve, spare] = [await pair(), await pair(), await pair()];
  const at = "2026-12-10T00:00:00.000Z";
  const found = (by: Awaited<ReturnType<typeof pair>>, name: string) => signOperation(by.privateKey, { device: by.publicKey, seen: [], at, action: { type: "found", kind: "user", rules: 1, nonce, device: { kind: "host", name } } }, userLog);
  const [fay, ada] = [await found(host, "Fay's host"), await found(eve, "Ada's host")];
  const address = await signOperation(host.privateKey, { log: fay.id, device: host.publicKey, seen: [fay.id], at, action: { type: "address", relay: "https://relay.example/" } }, userLog);
  const listed = await signOperation(eve.privateKey, { log: ada.id, device: eve.publicKey, seen: [ada.id], at, action: { type: "enrol", device: host.publicKey, kind: "host", name: "Not mine" } }, userLog);
  const kiosked = await signOperation(eve.privateKey, { log: ada.id, device: eve.publicKey, seen: [listed.id], at, action: { type: "enrol", device: spare.publicKey, kind: "host", name: "Spare" } }, userLog);

  const faysHost = resolveUser(fay.id, [fay, address]).devices.find(device => device.key === host.publicKey);
  assert.equal(faysHost?.signed, true, "the host signed its log's founding and its address there");
  const carried = resolveUser(ada.id, [ada, listed, kiosked, fay, address]);
  assert.equal(carried.devices.find(device => device.key === host.publicKey)?.signed, undefined, "what the host signed in its own log counts in no other one");
  assert.equal(carried.devices.find(device => device.key === spare.publicKey)?.signed, undefined, "and a key that only was listed signed nothing");
  assert.equal(carried.devices.find(device => device.key === eve.publicKey)?.signed, true);
  await assert.rejects(verifyOperation({ ...address, operation: { ...address.operation, log: ada.id, seen: [ada.id] } }, userLog), /Invalid signature/,
    "an operation names its log, and naming another breaks its signature");

  const listing = (person: string, state: UserLogState) => ({ person, signed: state.devices.find(device => device.key === host.publicKey)?.signed === true });
  const fays = resolveUser(fay.id, [fay, address]);
  assert.equal(deviceHolder([listing(fay.id, fays), listing(ada.id, carried)]), fay.id, "of two people who list a key, it is the one's in whose log it signed");
  assert.equal(deviceHolder([{ person: ada.id, signed: false }]), ada.id, "a key one person lists is theirs");
  assert.equal(deviceHolder([{ person: ada.id, signed: false }, { person: fay.id, signed: false }]), undefined, "and one it signed for none of is nobody's");
  assert.equal(deviceHolder([{ person: ada.id, signed: true }, { person: fay.id, signed: true }]), undefined, "as is one it signed for more than one of");
});

test("a person's operations name no actor, and their actions are parsed strictly", async () => {
  const pair = async () => {
    const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
    return { privateKey: keys.privateKey, publicKey: await publicKeyOf(keys.publicKey) };
  };
  const [first, second] = [await pair(), await pair()];
  const at = "2026-11-30T00:00:00.000Z";
  const founding: LogOperation<UserAction> = { device: first.publicKey, seen: [], at, action: { type: "found", kind: "user", rules: 1, nonce, device: { kind: "host", name: "Laptop" }, recovery: phrase } };
  const root = await signOperation(first.privateKey, founding, userLog);
  const enrol = await signOperation(first.privateKey, { log: root.id, device: first.publicKey, seen: [root.id], at, action: { type: "enrol", device: second.publicKey, kind: "browser", name: "Firefox", until } }, userLog);
  const kept = await signOperation(second.privateKey, { log: root.id, device: second.publicKey, seen: [enrol.id], at, action: { type: "remove", device: second.publicKey, kept: { [root.id]: [enrol.id, root.id].sort() } } }, userLog);
  const state = resolveUser(root.id, [await verifyOperation(kept, userLog), await verifyOperation(enrol, userLog), root]);
  assert.deepEqual(state.devices.map(device => device.key), [first.publicKey]);
  assert.deepEqual(state.removed, { [second.publicKey]: { [root.id]: [enrol.id, root.id].sort() } });
  await assert.rejects(signOperation(second.privateKey, enrol.operation, userLog), /names another device/);

  const valid = enrol.operation;
  const invalid: unknown[] = [
    { ...valid, actor: root.id }, { ...founding, action: { ...founding.action, kind: "workspace" } }, { ...founding, action: { ...founding.action, device: { kind: "browser", name: "Page" } } },
    { ...founding, action: { ...founding.action, device: { kind: "host", name: " " } } }, { ...founding, action: { ...founding.action, device: { kind: "host" } } },
    { ...founding, action: { ...founding.action, recovery: "short" } }, { ...founding, action: { ...founding.action, rules: 1.5 } }, { ...founding, action: { ...founding.action, nonce: "short" } },
    { ...founding, action: { ...founding.action, settings: { name: null } } }, { ...founding, action: { ...founding.action, founder: phrase } },
    { ...valid, action: { type: "enrol", device: second.publicKey, kind: "browser", name: "Firefox" } }, { ...valid, action: { type: "enrol", device: second.publicKey, kind: "watch", name: "Watch" } },
    { ...valid, action: { type: "enrol", device: "short", kind: "host", name: "Host" } }, { ...valid, action: { type: "enrol", device: second.publicKey, kind: "host", name: "x".repeat(101) } },
    { ...valid, action: { type: "enrol", device: second.publicKey, kind: "host", name: "Host", until: "tomorrow" } }, { ...valid, action: { type: "enrol", device: second.publicKey, kind: "host" } },
    { ...valid, action: { type: "remove", device: second.publicKey } }, { ...valid, action: { type: "remove", device: second.publicKey, kept: [] } },
    { ...valid, action: { type: "remove", device: second.publicKey, kept: { short: [root.id] } } }, { ...valid, action: { type: "remove", device: second.publicKey, kept: { [root.id]: [] } } },
    { ...valid, action: { type: "remove", device: second.publicKey, kept: { [root.id]: [root.id, root.id] } } }, { ...valid, action: { type: "remove", device: second.publicKey, kept: { [root.id]: ["short"] } } },
    { ...valid, action: { type: "setting", key: "Name", value: "Fay" } }, { ...valid, action: { type: "address", relay: "ftp://relay.example/" } },
    { ...valid, action: { type: "address", direct: ["not-an-address"] } }, { ...valid, action: { type: "address", direct: [] } }, { ...valid, action: { type: "address", device: second.publicKey } }, { ...valid, action: { type: "role", member: root.id, role: "admin" } }, { ...valid, action: founding.action },
  ];
  for (const value of invalid) assert.throws(() => parseOperation(value, userLog), /Invalid (person )?operation/, JSON.stringify(value)?.slice(0, 140));
  assert.deepEqual(parseOperation({ ...valid, action: { type: "enrol", device: second.publicKey, kind: "host", name: "Server", until } }, userLog).action, { type: "enrol", device: second.publicKey, kind: "host", name: "Server", until });
});

test("a founding of rules this Pikibun doesn't know is kept as it was signed, and its log is reported as following them", async () => {
  const later = { device: laptop, seen: [], at: "2026-12-30T00:00:00.000Z", action: { type: "found", kind: "user", rules: 3, nonce, witness: { kind: "later", keys: [desktop] } } };
  const parsed = parseOperation(later, userLog);
  assert.deepEqual(parsed.action, later.action, "fields of a later version are kept, so its ID is the one its signer computed");
  const person = await Person.from(parsed.action as UserFounding, laptop);
  assert.throws(() => person.state(), (error: unknown) => error instanceof UnknownRules && error.rules === 3 && error.kind === "person");
  for (const action of [{ ...later.action, kind: "workspace" }, { ...later.action, rules: 0 }, { ...later.action, rules: "3" }]) {
    assert.throws(() => parseOperation({ ...later, action }, userLog), /Invalid person operation/);
  }
});

test("under rules 2 a listed key is one of the person's devices only once it has signed there: its countersignature (#716)", async () => {
  const fay = await Person.found({ rules: 2 });
  assert.deepEqual([fay.devices(), fay.awaiting(), fay.state().rules], [[laptop], [], 2], "the founding is its signer's");
  const listed = await fay.enrol(laptop, desktop);
  assert.deepEqual([fay.devices(), fay.awaiting()], [[laptop], [desktop]]);
  assert.equal(vouchFor(fay.state(), desktop, padded("team")), "unknown", "an enrolment the key never countersigned vouches for nothing");
  assert.equal(fay.reason(await fay.accept(stranger)), "unauthorised", "a key nobody listed accepts nothing");
  assert.equal(fay.reason(await fay.accept(desktop, [fay.log])), "unauthorised", "nor does a key whose acceptance doesn't have its listing in its past");
  assert.deepEqual(fay.awaiting(), [desktop]);
  await fay.accept(desktop, [listed]);
  assert.deepEqual([fay.devices(), fay.awaiting()], [[laptop, desktop], []]);
  assert.equal(fay.state().devices[1]!.signed, true);
  assert.equal(vouchFor(fay.state(), desktop, padded("team")), "device");

  await fay.enrol(laptop, phone, "app");
  await fay.act(phone, { type: "setting", key: "name", value: "Fay" });
  assert.deepEqual(fay.devices(), [laptop, desktop, phone], "any operation of its own that counts is its acceptance");
  await fay.enrol(phone, browser, "browser");
  assert.deepEqual(fay.awaiting(), [browser]);
  await fay.accept(browser);
  assert.equal(vouchFor(fay.state(), browser, padded("team")), "browser", "a browser accepts too, and is a browser");

  await fay.enrol(desktop, tablet);
  await fay.remove(laptop, tablet, { [padded("team")]: [padded("kept")] });
  assert.deepEqual([fay.awaiting(), fay.state().removed[tablet], vouchFor(fay.state(), tablet, padded("team"))], [[], undefined, "unknown"],
    "a key removed before it countersigned is nobody's, even in what its removal kept");
  await fay.enrol(desktop, kiosk);
  await fay.accept(kiosk);
  await fay.remove(laptop, kiosk, { [padded("team")]: [padded("kept")] });
  assert.deepEqual(vouchFor(fay.state(), kiosk, padded("team")), { kept: [padded("kept")] }, "one removed after it did is removed as today");
  assert.deepEqual(resolveUser(fay.log, shuffle(fay.entries)), fay.state());

  const late = await Person.found({ rules: 2 });
  const enrolled = await late.enrol(laptop, desktop);
  const start = late.heads();
  const unseen = await late.accept(desktop, [enrolled]);
  await late.remove(laptop, desktop, {}, start);
  assert.deepEqual([late.reason(unseen), late.awaiting(), late.devices()], ["overridden", [], [laptop]], "an acceptance its key's removal hadn't seen is dropped with it");

  const ada = await Person.found({ rules: 2 }, kiosk);
  await ada.enrol(kiosk, laptop);
  assert.deepEqual([ada.devices(), ada.awaiting()], [[kiosk], [laptop]], "another person who lists someone's key lists it as awaiting, for good");
  const listing = (person: string, state: UserLogState) => state.devices.some(device => device.key === laptop) ? [{ person, signed: true }] : [];
  assert.equal(deviceHolder([...listing(fay.log, fay.state()), ...listing(ada.log, ada.state())]), fay.log, "so the key is its own person's alone");

  const old = await Person.found();
  assert.deepEqual([old.reason(await old.accept(laptop)), old.reason(await old.act(laptop, { type: "succeed", successor: padded("next") }))], ["malformed", "malformed"],
    "under rules 1 neither operation exists: hosts older than rules 2 refuse them before checking a signature");
  assert.equal(old.state().awaiting, undefined);
});

test("only the top of a person's log names its successor: its recovery key, or its first device where there is none", async () => {
  const [next, rival] = [padded("next"), padded("rival")];
  const fay = await Person.found({ recovery: phrase });
  await fay.enrol(phrase, desktop);
  await fay.act(laptop, { type: "setting", key: SUCCESSOR_SETTING, value: { log: rival } });
  assert.equal(fay.state().successors, undefined, "under rules 1 a full device's reserved.successor is a setting like another, and names no successor");
  assert.deepEqual(fay.state().settings[SUCCESSOR_SETTING], { log: rival });
  await fay.act(phrase, { type: "setting", key: SUCCESSOR_SETTING, value: { log: "short" } });
  await fay.act(phrase, { type: "setting", key: SUCCESSOR_SETTING, value: next });
  assert.equal(fay.state().successors, undefined, "a value that names no log names none");
  await fay.act(phrase, { type: "setting", key: SUCCESSOR_SETTING, value: { log: next } });
  await fay.act(phrase, { type: "setting", key: SUCCESSOR_SETTING, value: null });
  assert.deepEqual(fay.state().successors, [next], "the recovery key's names one, and null takes none back");
  await fay.act(laptop, { type: "setting", key: SUCCESSOR_SETTING, value: { log: rival } });
  assert.deepEqual(fay.state().successors, [next]);
  await fay.act(phrase, { type: "setting", key: SUCCESSOR_SETTING, value: { log: rival } });
  assert.deepEqual(fay.state().successors, [next, rival].sort(), "two are both listed: what they mean is for whoever follows the person");
  const plain = await Person.found();
  await plain.enrol(laptop, desktop);
  await plain.act(desktop, { type: "setting", key: SUCCESSOR_SETTING, value: { log: rival } });
  await plain.act(laptop, { type: "setting", key: SUCCESSOR_SETTING, value: { log: next } });
  assert.deepEqual(plain.state().successors, [next], "without a recovery key the first device is the top");

  const newer = await Person.found({ rules: 2, recovery: phrase });
  await newer.enrol(laptop, desktop);
  await newer.accept(desktop);
  await newer.enrol(laptop, browser, "browser");
  await newer.accept(browser);
  assert.equal(newer.reason(await newer.act(laptop, { type: "succeed", successor: rival })), "unauthorised", "under rules 2 a device below the top names none");
  assert.equal(newer.reason(await newer.act(browser, { type: "succeed", successor: rival })), "browser");
  assert.equal(newer.reason(await newer.act(stranger, { type: "succeed", successor: rival })), "unauthorised");
  await newer.act(phrase, { type: "setting", key: SUCCESSOR_SETTING, value: { log: rival } });
  assert.equal(newer.state().successors, undefined, "and the setting names none under rules 2");
  await newer.act(phrase, { type: "succeed", successor: next });
  assert.deepEqual(newer.state().successors, [next]);
  assert.deepEqual(resolveUser(newer.log, [...newer.entries].reverse()), newer.state());
});

test("a successor's founding carries the person's devices in their order, a new recovery key and their settings, and each device is in it once it accepts", async () => {
  const [home, studio, pocket, page, other, renewed] = [1, 2, 3, 4, 5, 6].map(fill => base64url(new Uint8Array(32).fill(fill))) as [string, string, string, string, string, string];
  const fay = await Person.found({ recovery: phrase, settings: { name: "Fay", "claim.github": { login: "fay" } } }, home);
  await fay.enrol(home, studio);
  await fay.enrol(home, pocket, "app");
  await fay.enrol(home, page, "browser");
  await fay.act(home, { type: "setting", key: deviceNameKey(studio), value: "Studio" });
  await fay.act(home, { type: "setting", key: deviceNameKey(pocket), value: "Pocket" });
  await fay.act(home, { type: "setting", key: deviceDescriptionKey(studio), value: { text: "The studio's host" } });
  await fay.act(home, { type: "setting", key: deviceDescriptionKey(pocket), value: { text: "The pocket app" } });
  await fay.act(home, { type: "setting", key: trustedHostKey(studio), value: true });
  await fay.act(home, { type: "setting", key: trustedHostKey(pocket), value: true });
  await fay.act(page, { type: "setting", key: trustedHostKey(studio), value: null });
  await fay.act(page, { type: "setting", key: servedHostKey(other), value: true });
  await fay.act(home, { type: "setting", key: servedHostKey(renewed), value: true });
  await fay.act(home, { type: "setting", key: "reserved.trusted", value: [home] });
  await fay.act(home, { type: "setting", key: SUCCESSOR_SETTING, value: { log: padded("abandoned") } });
  const state = fay.state();
  const options = { signer: home, recovery: renewed, nonce: "successor-test-nonce", devices: [page, studio, home] };

  assert.throws(() => personSuccessor(state, { ...options, signer: page }), /hosts or apps/, "a browser hands nothing over");
  assert.throws(() => personSuccessor(state, { ...options, signer: pocket }), /hosts or apps/, "the device handing over is carried over");
  assert.throws(() => personSuccessor(state, { ...options, devices: [home, stranger] }), /person's devices/);
  assert.throws(() => personSuccessor(state, { ...options, recovery: phrase }), /new recovery key/);
  assert.throws(() => personSuccessor(state, { ...options, recovery: studio }), /new recovery key/);
  const plain = await Person.found();
  await plain.enrol(laptop, desktop);
  assert.throws(() => personSuccessor(plain.state(), { signer: desktop, recovery: renewed, nonce, devices: [desktop] }), /first device/, "a log with no recovery key carries its first device");

  const { founding, settings: rest } = personSuccessor(state, options);
  assert.deepEqual(rest, {});
  assert.deepEqual(founding, {
    type: "found", kind: "user", rules: 2, nonce: options.nonce, recovery: renewed, predecessor: { log: fay.log, heads: state.heads },
    devices: [{ key: home, kind: "host", name: "Laptop" }, { key: studio, kind: "host", name: "Studio" }, { key: page, kind: "browser", name: "A browser", until }],
    settings: {
      "claim.github": { login: "fay" }, [deviceDescriptionKey(studio)]: { text: "The studio's host" }, [deviceNameKey(studio)]: "Studio", name: "Fay", "reserved.trusted": [home],
      [servedHostKey(renewed)]: true, [trustedHostKey(studio)]: true,
    },
  }, "in the old log's order; a device left out takes its name, description and trust with it, a browser's trust is no full device's, and the old successor isn't carried");
  assert.deepEqual(parseOperation({ device: home, seen: [], at: "2026-12-30T00:00:00.000Z", action: founding }, userLog).action, founding);

  const next = await Person.from(founding, home);
  assert.deepEqual([next.devices(), next.awaiting(), next.state().recovery, next.state().predecessor], [[home], [studio, page], renewed, founding.predecessor]);
  assert.deepEqual(next.state().settings, founding.settings);
  assert.deepEqual(trustedHosts(next.state()), [], "a carried host is trusted once it is in the successor");
  await next.act(studio, { type: "address", relay: "https://relay.example/" });
  assert.deepEqual([next.devices(), trustedHosts(next.state())], [[home, studio], [studio]], "a host accepts by signing its address there");
  await next.accept(page);
  assert.deepEqual(next.devices(), [home, studio, page]);
  assert.equal(next.reason(await next.remove(studio, home)), "unauthorised", "the carried devices keep their order");
  assert.equal(next.reason(await next.remove(phrase, studio)), "unauthorised", "the old recovery key is nobody in the successor");
  await next.remove(renewed, page);
  assert.deepEqual(next.devices(), [home, studio], "the new one is its top");
  assert.deepEqual(resolveUser(next.log, shuffle(next.entries)), next.state());

  await fay.act(phrase, { type: "setting", key: SUCCESSOR_SETTING, value: { log: next.log } });
  assert.throws(() => personSuccessor(fay.state(), options), /handed over already/);
  const ruled = await Person.found({ rules: 2, recovery: phrase });
  const again = personSuccessor(ruled.state(), { signer: laptop, recovery: renewed, nonce: options.nonce });
  assert.deepEqual(again.founding.devices, [{ key: laptop, kind: "host", name: "Laptop" }], "a rules-2 log is handed over the same way, to start again shorter");
  await next.enrol(home, pocket, "app");
  await next.enrol(home, other, "browser");
  assert.deepEqual([next.devices(), next.awaiting()], [[home, studio], [pocket, other]]);
  const onward = personSuccessor(next.state(), { signer: home, recovery: phrase, nonce: options.nonce });
  assert.deepEqual(onward.founding.devices?.map(device => device.key), [home, studio, pocket, other],
    "a device still awaiting is carried again, after the full devices that accepted, and a browser after every full device");
  assert.throws(() => personSuccessor(next.state(), { signer: pocket, recovery: phrase, nonce: options.nonce }), /hosts or apps/, "but hands nothing over");

  const ordered = await Person.from({ ...founding, devices: [founding.devices![2]!, founding.devices![1]!, founding.devices![0]!] }, home);
  await ordered.accept(page);
  await ordered.accept(studio);
  assert.deepEqual(ordered.devices(), [studio, home, page], "full devices rank in the order listed, and browsers below them all");
  await assert.rejects(async () => (await Person.from({ ...founding, devices: [founding.devices![1]!] }, home)).state(), /lists the device that signs it/);
  await assert.rejects(async () => (await Person.from({ ...founding, devices: [{ ...founding.devices![0]!, kind: "browser", until }] }, home)).state(), /as a host or an app/);
});

test("a founding of rules 2 is parsed strictly, with a predecessor, a recovery key and the devices it carries, or as rules 1's", () => {
  const at = "2026-12-30T00:00:00.000Z";
  const successor = {
    type: "found", kind: "user", rules: 2, nonce, recovery: phrase, predecessor: { log: padded("old"), heads: [padded("head")] },
    devices: [{ key: laptop, kind: "host", name: "Laptop" }, { key: browser, kind: "browser", name: "Page", until }],
  };
  const operation = (action: unknown) => ({ device: laptop, seen: [], at, action });
  assert.deepEqual(parseOperation(operation(successor), userLog).action, successor);
  const plain = { type: "found", kind: "user", rules: 2, nonce, device: { kind: "app", name: "Phone" } };
  assert.deepEqual(parseOperation(operation(plain), userLog).action, plain);
  const { recovery: _recovery, ...unrecoverable } = successor;
  const { devices: _devices, ...empty } = successor;
  const invalid: unknown[] = [
    unrecoverable, empty, { ...successor, device: { kind: "host", name: "Laptop" } }, { ...successor, rules: 1 }, { ...plain, devices: successor.devices },
    { ...plain, rules: 1, predecessor: successor.predecessor }, { ...successor, devices: [] }, { ...successor, devices: [successor.devices[0], successor.devices[0]] },
    { ...successor, devices: [{ key: phrase, kind: "host", name: "Recovery" }] }, { ...successor, devices: [{ key: browser, kind: "browser", name: "Page" }] },
    { ...successor, devices: [{ key: laptop, kind: "watch", name: "Watch" }] }, { ...successor, devices: [{ key: laptop, kind: "host", name: "Laptop", extra: 1 }] },
    { ...successor, devices: Array.from({ length: 257 }, (_, index) => ({ key: padded(`device-${index}`), kind: "host", name: "Host" })) },
    { ...successor, predecessor: { log: "short", heads: [padded("head")] } }, { ...successor, predecessor: { log: padded("old"), heads: [] } },
    { ...successor, predecessor: { log: padded("old"), heads: [padded("b"), padded("a")] } }, { ...successor, predecessor: { log: padded("old") } },
  ];
  for (const action of invalid) assert.throws(() => parseOperation(operation(action), userLog), /Invalid person operation/, JSON.stringify(action).slice(0, 140));
  const later = { log: padded("log"), device: laptop, seen: [padded("log")], at };
  assert.deepEqual(parseOperation({ ...later, action: { type: "accept" } }, userLog).action, { type: "accept" });
  assert.deepEqual(parseOperation({ ...later, action: { type: "succeed", successor: padded("next") } }, userLog).action, { type: "succeed", successor: padded("next") });
  for (const action of [{ type: "accept", device: laptop }, { type: "succeed", successor: "short" }, { type: "succeed" }, { type: "succeed", successor: padded("next"), heads: [] }]) {
    assert.throws(() => parseOperation({ ...later, action }, userLog), /Invalid person operation/, JSON.stringify(action));
  }
});
