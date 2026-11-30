import { base64url, canonicalJson } from "../../../packages/shared/src/identity";
import type { Vouching } from "../../../packages/shared/src/log-rules";
import { buildLogGraph, type LogEntry } from "../../../packages/shared/src/mesh-log";
import { judgeUser, resolveUser, USER_RULES, type DeviceKind, type UserAction, type UserFounding, type UserLogState } from "../../../packages/shared/src/user-log";
import { judgeWorkspace, resolveWorkspace, WORKSPACE_RULES, type MemberRole, type WorkspaceAction, type WorkspaceFounding, type WorkspaceLogState } from "../../../packages/shared/src/workspace-log";
import { generator, padded, shuffle, UnsignedLog } from "../../../tests/helpers/logs";

const encoder = new TextEncoder();
const [laptop, desktop, phone, tablet, browser, kiosk, stranger, phrase] = ["laptop", "desktop", "phone", "tablet", "browser", "kiosk", "stranger", "phrase"].map(padded) as [string, string, string, string, string, string, string, string];
const [fay, olga, otto, ada, abe, max, mia, vic, eve] = ["fay", "olga", "otto", "ada", "abe", "max", "mia", "vic", "eve"].map(padded) as [string, string, string, string, string, string, string, string, string];
const until = "2026-12-07T00:00:00.000Z";
const everyone: Vouching = () => "device";

export interface RulesRun {
  logs: number;
  operations: number;
  refused: number;
  overridden: number;
  digest: string;
  milliseconds: number;
}

export type Progress = (done: number, of: number) => void | Promise<void>;

function holds(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

async function digestOf(text: string): Promise<string> {
  const encoded = encoder.encode(text);
  const bytes = new Uint8Array(new ArrayBuffer(encoded.length));
  bytes.set(encoded);
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

class Person {
  readonly #log = new UnsignedLog<UserAction>();

  get entries(): LogEntry<UserAction>[] { return this.#log.entries; }

  get log(): string { return this.#log.log; }

  static async found(more: Partial<UserFounding> = {}): Promise<Person> {
    const person = new Person();
    await person.#log.add({ device: laptop }, { type: "found", kind: "user", rules: USER_RULES, nonce: "person-log-test-nonce", device: { kind: "host", name: "Laptop" }, ...more }, []);
    return person;
  }

  heads(): string[] { return this.#log.heads(); }

  act(device: string, action: UserAction, seen: string[]): Promise<string> { return this.#log.add({ device }, action, seen); }

  enrol(by: string, device: string, kind: DeviceKind, seen: string[]): Promise<string> {
    return this.act(by, { type: "enrol", device, kind, name: `A ${kind}`, ...(kind === "browser" ? { until } : {}) }, seen);
  }

  remove(by: string, device: string, kept: Record<string, string[]>, seen: string[]): Promise<string> { return this.act(by, { type: "remove", device, kept }, seen); }

  state(): UserLogState { return resolveUser(this.log, this.entries); }

  devices(): string[] { return this.state().devices.map(device => device.key); }
}

async function randomPerson(seed: number, size: number): Promise<Person> {
  const random = generator(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const keys = [laptop, desktop, phone, tablet, browser, kiosk];
  const person = await Person.found(seed % 2 ? { recovery: phrase } : {});
  const logs = [padded("team"), padded("other")];
  for (let step = 0; step < size; step++) {
    const known = person.entries.map(entry => entry.id);
    const seen = random() < 0.35 ? person.heads() : [...new Set(Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(known)))];
    const enrolled = person.devices();
    const fresh = () => padded(`device-${seed}-${Math.floor(random() * 16)}`);
    const by = random() < 0.1 && seed % 2 ? phrase : random() < 0.8 && enrolled.length ? pick(enrolled) : pick([...keys, stranger]);
    const roll = random();
    if (roll < 0.05) await person.act(by, { type: "address", relay: `https://relay-${step}.example/` }, seen);
    else if (roll < 0.1) await person.act(by, { type: "setting", key: pick(["name", "reserved.trusted"]), value: step % 4 ? step : null }, seen);
    else if (roll < 0.6) await person.enrol(by, random() < 0.7 ? fresh() : pick(keys), pick(["host", "host", "app", "browser"] as const), seen);
    else await person.remove(by, random() < 0.2 ? by : random() < 0.8 && enrolled.length ? pick(enrolled) : fresh(), random() < 0.5 ? { [pick(logs)]: [pick(known)] } : {}, seen);
  }
  return person;
}

export async function randomPeople(seeds: number, longest = 60, progress?: Progress): Promise<RulesRun> {
  const started = Date.now();
  const digests: string[] = [];
  let operations = 0;
  let refused = 0;
  let overridden = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const person = await randomPerson(seed, 20 + (seed % longest));
    const judged = judgeUser(person.log, person.entries);
    const { state } = judged;
    const written = canonicalJson(state);
    holds(judged.revisions === 0, `person ${seed}: a verdict changed once every operation was judged`);
    holds(canonicalJson(resolveUser(person.log, [...person.entries].reverse())) === written, `person ${seed}: reversed, the log settles otherwise`);
    holds(canonicalJson(resolveUser(person.log, shuffle(person.entries, generator(seed * 7919)))) === written, `person ${seed}: shuffled, the log settles otherwise`);
    const keys = state.devices.map(device => device.key);
    holds(new Set(keys).size === keys.length, `person ${seed}: a device is listed twice`);
    holds(!keys.includes(stranger) && !keys.includes(phrase), `person ${seed}: the recovery key or the stranger is a device`);
    holds(seed % 2 !== 0 || keys[0] === laptop, `person ${seed}: without a recovery key the first device didn't stay first`);
    holds(keys.every(key => !(key in state.removed)), `person ${seed}: a device is both enrolled and removed`);
    holds(state.leaving.every(key => key in state.removed), `person ${seed}: a device that left isn't removed`);
    holds(state.refused.every(refusal => refusal.reason !== "unsettled"), `person ${seed}: an operation stayed unsettled`);
    const full = state.devices.filter(device => device.kind !== "browser").length;
    holds(state.devices.slice(0, full).every(device => device.kind !== "browser"), `person ${seed}: a browser ranks before a full device`);
    operations += person.entries.length;
    if (state.refused.length) refused++;
    if (state.refused.some(refusal => refusal.reason === "overridden")) overridden++;
    digests.push(await digestOf(written));
    await progress?.(seed, seeds);
  }
  return { logs: seeds, operations, refused, overridden, digest: await digestOf(digests.join("\n")), milliseconds: Date.now() - started };
}

class Workspace {
  readonly #log = new UnsignedLog<WorkspaceAction>();

  get entries(): LogEntry<WorkspaceAction>[] { return this.#log.entries; }

  get log(): string { return this.#log.log; }

  static async found(more: Partial<WorkspaceFounding>): Promise<Workspace> {
    const workspace = new Workspace();
    await workspace.#log.add({ actor: fay, device: laptop }, { type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce: "workspace-log-test-nonce", name: "Team", founder: fay, ...more }, []);
    return workspace;
  }

  heads(): string[] { return this.#log.heads(); }

  act(actor: string, action: WorkspaceAction, seen: string[]): Promise<string> { return this.#log.add({ actor, device: laptop }, action, seen); }

  state(): WorkspaceLogState { return resolveWorkspace(this.log, this.entries, everyone); }
}

async function randomWorkspace(seed: number, size: number): Promise<Workspace> {
  const random = generator(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const people = [fay, olga, otto, ada, abe, max, mia, vic, eve];
  const contested = seed % 3 === 0;
  const roles: MemberRole[] = contested ? ["owner", "owner", "admin", "member", "none"] : ["owner", "admin", "admin", "collaborator", "member", "viewer", "none", "none"];
  const team = await Workspace.found(random() < 0.5 ? { owners: [olga], roles: { [ada]: "admin", [max]: "member" } } : { roles: { [ada]: "admin", [abe]: "admin" } });
  for (let step = 0; step < size; step++) {
    const known = team.entries.map(entry => entry.id);
    const seen = random() < (contested ? 0.35 : 0.55) ? team.heads() : [...new Set(Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(known)))];
    const now = team.state().roles;
    const managers = people.filter(member => now[member] === "owner" || now[member] === "admin");
    const actor = random() < 0.7 ? pick(managers) : pick(people);
    const roll = random();
    if (roll < 0.05) await team.act(actor, { type: "name", name: `Name ${step}` }, seen);
    else if (roll < 0.07) await team.act(actor, { type: "setting", key: pick(["theme", "reserved.plan"]), value: step % 5 ? step : null }, seen);
    else if (roll < 0.1) await team.act(actor, { type: "succeed", successor: pick(known) }, seen);
    else await team.act(actor, { type: "role", member: roll < (contested ? 0.4 : 0.25) ? actor : pick(people.slice(0, -1)), role: pick(roles) }, seen);
  }
  return team;
}

export async function randomWorkspaces(seeds: number, longest = 60, progress?: Progress): Promise<RulesRun> {
  const started = Date.now();
  const digests: string[] = [];
  let operations = 0;
  let refused = 0;
  let overridden = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const team = await randomWorkspace(seed, 20 + (seed % longest));
    const judged = judgeWorkspace(team.log, team.entries, everyone);
    const { state } = judged;
    const written = canonicalJson(state);
    holds(judged.revisions === 0, `workspace ${seed}: a verdict changed once every operation was judged`);
    holds(canonicalJson(resolveWorkspace(team.log, [...team.entries].reverse(), everyone)) === written, `workspace ${seed}: reversed, the log settles otherwise`);
    holds(canonicalJson(resolveWorkspace(team.log, shuffle(team.entries, generator(seed * 7919)), everyone)) === written, `workspace ${seed}: shuffled, the log settles otherwise`);
    holds(state.owners[0] === fay, `workspace ${seed}: the founder isn't the first owner`);
    holds([...state.owners].sort().join() === Object.keys(state.roles).filter(member => state.roles[member] === "owner").sort().join(), `workspace ${seed}: the owners' order names others than the owners`);
    holds(state.roles[eve] === undefined, `workspace ${seed}: the stranger has a role`);
    holds(state.refused.every(refusal => refusal.reason !== "unsettled" && refusal.reason !== "malformed"), `workspace ${seed}: an operation stayed unsettled`);
    const graph = buildLogGraph(team.log, team.entries);
    const author = (id: string) => team.entries.find(entry => entry.id === id)!.operation.actor ?? "";
    holds(state.grants[fay] === team.log, `workspace ${seed}: a change to the founder counted`);
    for (const [member, grant] of Object.entries(state.grants)) {
      holds(judged.counted.has(grant), `workspace ${seed}: ${member}'s role comes from an operation that doesn't count`);
      const other = state.grants[author(grant)];
      if (grant === team.log || other === undefined || other === team.log || author(other) !== member) continue;
      holds(!graph.concurrent(graph.index(grant)!, graph.index(other)!), `workspace ${seed}: two operations decide each other's authors, neither having seen the other`);
    }
    operations += team.entries.length;
    if (state.refused.length) refused++;
    if (state.refused.some(refusal => refusal.reason === "overridden")) overridden++;
    digests.push(await digestOf(written));
    await progress?.(seed, seeds);
  }
  return { logs: seeds, operations, refused, overridden, digest: await digestOf(digests.join("\n")), milliseconds: Date.now() - started };
}
