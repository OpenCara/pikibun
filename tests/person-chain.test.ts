import assert from "node:assert/strict";
import test from "node:test";
import { UnknownRules } from "../packages/shared/src/log-rules.js";
import type { LogEntry } from "../packages/shared/src/mesh-log.js";
import { servedHostKey, servedHosts, servesOn, trustedHostKey } from "../packages/shared/src/mesh-trust.js";
import {
  followPerson, personSuccessor, resolveUser, SUCCESSOR_SETTING, USER_RULES, vouchFor, vouching,
  type FollowedPerson, type UserAction, type UserFounding, type UserLogState,
} from "../packages/shared/src/user-log.js";
import { resolveWorkspace, WORKSPACE_RULES, type MemberRole, type WorkspaceAction } from "../packages/shared/src/workspace-log.js";
import { generator, padded, shuffle, UnsignedLog } from "./helpers/logs.js";

const [laptop, desktop, tablet, thief, code, renewed, stolen, third, ws, early, late] =
  ["laptop", "desktop", "tablet", "thief", "code", "renewed", "stolen", "third", "workspace", "early", "late"].map(padded) as [string, string, string, string, string, string, string, string, string, string, string];
const nonce = "person-chain-test-nonce";

type Entries = LogEntry<UserAction>[];

class Log {
  readonly #log = new UnsignedLog<UserAction>();

  get log(): string { return this.#log.log; }

  get entries(): Entries { return this.#log.entries; }

  static async found(first: string, more: Partial<UserFounding> = {}): Promise<Log> {
    const made = new Log();
    await made.#log.add({ device: first }, { type: "found", kind: "user", rules: USER_RULES, nonce, device: { kind: "host", name: "First" }, ...more }, []);
    return made;
  }

  static async from(founding: UserFounding, signer: string): Promise<Log> {
    const made = new Log();
    await made.#log.add({ device: signer }, founding, []);
    return made;
  }

  heads(): string[] { return this.#log.heads(); }

  act(device: string, action: UserAction, seen: string[] = this.heads()): Promise<string> { return this.#log.add({ device }, action, seen); }

  enrol(by: string, device: string): Promise<string> { return this.act(by, { type: "enrol", device, kind: "host", name: "Host" }); }

  name(top: string, successor: string, seen?: string[]): Promise<string> {
    return this.state().rules === 1 ? this.act(top, { type: "setting", key: SUCCESSOR_SETTING, value: { log: successor } }, seen) : this.act(top, { type: "succeed", successor }, seen);
  }

  state(entries: Entries = this.entries): UserLogState { return resolveUser(this.log, entries); }
}

async function follow(person: string, logs: readonly Log[], order: (entries: Entries) => Entries = entries => entries): Promise<FollowedPerson> {
  const held = new Map(logs.map(item => [item.log, item]));
  const followed = await followPerson(person, async log => {
    const item = held.get(log);
    if (!item) return undefined;
    const founding = item.entries.find(entry => entry.id === log)!;
    let state: UserLogState | undefined;
    try { state = item.state(order(item.entries)); } catch (error) { if (!(error instanceof UnknownRules)) throw error; }
    return { log, first: founding.operation.device, founding: founding.operation.action as UserFounding, ...(state ? { state } : {}) };
  });
  assert.ok(followed);
  return followed;
}

interface HandOver { top: string; signer: string; recovery: string; kept: Record<string, string[]>; devices?: string[] }

async function handOver(old: Log, options: HandOver): Promise<{ successor: Log; removals: Map<string, string> }> {
  const state = old.state();
  const { founding } = personSuccessor(state, { signer: options.signer, recovery: options.recovery, nonce, ...(options.devices ? { devices: options.devices } : {}) });
  const successor = await Log.from(founding, options.signer);
  const seen = old.heads();
  const removals = new Map<string, string>();
  for (const device of [...state.devices, ...state.awaiting ?? []]) {
    if (!state.recovery && device.key === state.devices[0]!.key) continue;
    removals.set(device.key, await old.act(options.top, { type: "remove", device: device.key, kept: options.kept }, seen));
  }
  await old.name(options.top, successor.log);
  return { successor, removals };
}

const keys = (devices: readonly { key: string }[] | undefined) => (devices ?? []).map(device => device.key);

test("a person who never handed over is answered by their one log, exactly as before", async () => {
  const fay = await Log.found(laptop, { recovery: code });
  await fay.enrol(laptop, desktop);
  const { chain, state } = await follow(fay.log, [fay]);
  assert.deepEqual(chain, { person: fay.log, logs: [fay.log], current: fay.log });
  assert.deepEqual(state, fay.state());
});

test("a hand-over moves the person to the successor: the old log answers through its removals only, and a carried device counts once it accepts", async () => {
  const fay = await Log.found(laptop, { recovery: code, settings: { name: "Fay" } });
  await fay.enrol(laptop, desktop);
  const { successor } = await handOver(fay, { top: code, signer: laptop, recovery: renewed, kept: { [ws]: [early] } });
  assert.deepEqual(fay.state().devices, [], "a host that doesn't know successors sees a person with no devices");

  let { chain, state } = await follow(fay.log, [fay, successor]);
  assert.deepEqual(chain, { person: fay.log, logs: [fay.log, successor.log], current: successor.log });
  assert.deepEqual([state.log, state.recovery, state.settings.name], [successor.log, renewed, "Fay"], "the person is read from their current log");
  assert.deepEqual([keys(state.devices), keys(state.awaiting)], [[laptop], [desktop]]);
  assert.equal(vouchFor(state, laptop, ws), "device", "the device that handed over signed the successor, and counts for everything");
  assert.deepEqual(vouchFor(state, desktop, ws), { kept: [early] }, "a carried device waiting counts in what its removal from the old log kept");
  assert.deepEqual(vouchFor(state, desktop, "other".padEnd(43, "_")), { kept: [] });

  await successor.act(desktop, { type: "accept" });
  ({ state } = await follow(fay.log, [fay, successor]));
  assert.equal(vouchFor(state, desktop, ws), "device", "and for everything once it signed in the successor");
  assert.equal(state.removed[desktop], undefined);

  await fay.act(code, { type: "enrol", device: tablet, kind: "host", name: "Late" });
  await fay.act(tablet, { type: "address", relay: "https://relay.example/" });
  ({ state } = await follow(fay.log, [fay, successor]));
  assert.ok(keys(fay.state().devices).includes(tablet), "the old code still enrols a device in the old log");
  assert.equal(vouchFor(state, tablet, ws), "unknown", "which gets nothing: nothing new counts through the old log");
});

test("only the top names a successor, and only a log that names the old one as its predecessor is followed", async () => {
  const fay = await Log.found(laptop, { recovery: code });
  await fay.enrol(laptop, desktop);
  const gus = await Log.found(tablet, { recovery: stolen });
  const elsewhere = await Log.from(personSuccessor(gus.state(), { signer: tablet, recovery: third, nonce }).founding, tablet);
  const claimed = await Log.from(personSuccessor(fay.state(), { signer: desktop, recovery: third, nonce, devices: [desktop] }).founding, desktop);

  await fay.act(desktop, { type: "setting", key: SUCCESSOR_SETTING, value: { log: claimed.log } });
  assert.deepEqual((await follow(fay.log, [fay, claimed])).chain.current, fay.log, "a device below the top names nothing under rules 1");
  await fay.act(code, { type: "setting", key: SUCCESSOR_SETTING, value: { log: elsewhere.log } });
  const { chain, state } = await follow(fay.log, [fay, elsewhere, claimed]);
  assert.deepEqual(chain, { person: fay.log, logs: [fay.log], current: fay.log }, "a log whose founding names another predecessor is nobody's successor");
  assert.deepEqual(keys(state.devices), [laptop, desktop]);

  const solo = await Log.found(laptop);
  await solo.enrol(laptop, desktop);
  const founding: UserFounding = {
    type: "found", kind: "user", rules: 2, nonce, recovery: third, predecessor: { log: solo.log, heads: solo.heads() }, devices: [{ key: desktop, kind: "host", name: "Desktop" }],
  };
  const without = await Log.from(founding, desktop);
  await solo.act(laptop, { type: "setting", key: SUCCESSOR_SETTING, value: { log: without.log } });
  assert.equal((await follow(solo.log, [solo, without])).chain.current, solo.log, "where the old log names no recovery key, a successor lists its first device");
});

test("a successor the host lacks stops the chain until it has it, and the person's devices count only through their removals meanwhile", async () => {
  const fay = await Log.found(laptop, { recovery: code, rules: 2 });
  await fay.enrol(laptop, desktop);
  await fay.act(desktop, { type: "accept" });
  const { successor } = await handOver(fay, { top: code, signer: laptop, recovery: renewed, kept: { [ws]: [early] } });
  assert.deepEqual(fay.state().successors, [successor.log], "rules 2 name it by succeed");
  const { chain, state } = await follow(fay.log, [fay]);
  assert.deepEqual(chain, { person: fay.log, logs: [fay.log], missing: [successor.log] });
  assert.deepEqual([state.devices, vouchFor(state, laptop, ws), vouchFor(state, desktop, ws)], [[], { kept: [early] }, { kept: [early] }]);
  assert.equal((await follow(fay.log, [fay, successor])).chain.current, successor.log);

  const newer = await Log.from({ type: "found", kind: "user", rules: 3, nonce, predecessor: { log: successor.log, heads: successor.heads() } } as unknown as UserFounding, laptop);
  await successor.name(renewed, newer.log);
  const unread = await follow(fay.log, [fay, successor, newer]);
  assert.deepEqual(unread.chain, { person: fay.log, logs: [fay.log, successor.log], unknown: [newer.log] }, "a successor of rules this host doesn't know stops the chain too");
  assert.deepEqual(unread.state.devices, []);
});

test("a chain goes on through each hand-over, and the answers of its logs add up", async () => {
  const fay = await Log.found(laptop, { recovery: code });
  await fay.enrol(laptop, desktop);
  await fay.enrol(laptop, tablet);
  const first = await handOver(fay, { top: code, signer: laptop, recovery: renewed, kept: { [ws]: [early] }, devices: [laptop, desktop] });
  await first.successor.act(desktop, { type: "accept" });
  const second = await handOver(first.successor, { top: renewed, signer: laptop, recovery: third, kept: { [ws]: [late] } });
  const { chain, state } = await follow(fay.log, [fay, first.successor, second.successor]);
  assert.deepEqual(chain, { person: fay.log, logs: [fay.log, first.successor.log, second.successor.log], current: second.successor.log });
  assert.deepEqual([keys(state.devices), keys(state.awaiting)], [[laptop], [desktop]]);
  assert.deepEqual(vouchFor(state, desktop, ws), { kept: [early, late].sort() }, "what any log of the chain lets a key count in, it counts in");
  assert.deepEqual(vouchFor(state, tablet, ws), { kept: [early] }, "a device left out keeps what its removal kept");
  await second.successor.act(desktop, { type: "accept" });
  assert.equal(vouchFor((await follow(fay.log, [fay, first.successor, second.successor])).state, desktop, ws), "device");
});

test("two successors freeze the person: hosts follow neither, the hand-over's removals stand, and nothing either successor lists counts", async () => {
  const fay = await Log.found(laptop, { recovery: code });
  await fay.enrol(laptop, desktop);
  const { successor } = await handOver(fay, { top: code, signer: laptop, recovery: renewed, kept: { [ws]: [early] } });
  await successor.act(desktop, { type: "accept" });
  const rival = await Log.from({
    type: "found", kind: "user", rules: 2, nonce, recovery: stolen, predecessor: { log: fay.log, heads: fay.entries.slice(0, 1).map(entry => entry.id) },
    devices: [{ key: thief, kind: "host", name: "Thief" }],
  }, thief);
  await fay.name(code, rival.log, fay.entries.slice(0, 1).map(entry => entry.id));
  const { chain, state } = await follow(fay.log, [fay, successor, rival]);
  assert.deepEqual(chain, { person: fay.log, logs: [fay.log], contested: [successor.log, rival.log].sort() });
  assert.deepEqual(state.devices, []);
  assert.deepEqual([vouchFor(state, laptop, ws), vouchFor(state, desktop, ws), vouchFor(state, thief, ws)], [{ kept: [early] }, { kept: [early] }, "unknown"]);
  const shuffled = await follow(fay.log, [rival, fay, successor], entries => [...entries].reverse());
  assert.deepEqual(shuffled, { chain, state }, "whichever order the logs and their operations arrive in");
});

test("however a chain stops, the person has no settings and lets no host act for them, whatever the old code wrote after the hand-over", async () => {
  const host = Buffer.alloc(32, 7).toString("base64url");
  const stops: Record<"contested" | "missing" | "unknown", (old: Log, successor: Log) => Promise<Log[]>> = {
    contested: async (old, successor) => {
      const rival = await Log.from({
        type: "found", kind: "user", rules: 2, nonce, recovery: stolen, predecessor: { log: old.log, heads: [old.log] },
        devices: [{ key: thief, kind: "host", name: "Thief" }], settings: { name: "Rival", [servedHostKey(host)]: true },
      }, thief);
      await old.name(code, rival.log);
      return [old, successor, rival];
    },
    missing: async (old, successor) => {
      await old.name(code, padded("nobody-holds-this"));
      return [old, successor];
    },
    unknown: async (old, successor) => {
      const newer = await Log.from({ type: "found", kind: "user", rules: 3, nonce, predecessor: { log: successor.log, heads: successor.heads() } } as unknown as UserFounding, laptop);
      for (const [key, value] of [["name", "Old code"], [servedHostKey(host), true]] as const) await successor.act(renewed, { type: "setting", key, value });
      await successor.name(renewed, newer.log);
      return [old, successor, newer];
    },
  };
  for (const rules of [1, 2]) {
    for (const [how, stop] of Object.entries(stops)) {
      const fay = await Log.found(laptop, { recovery: code, rules, settings: { name: "Fay" } });
      const { successor } = await handOver(fay, { top: code, signer: laptop, recovery: renewed, kept: { [ws]: [early] } });
      for (const [key, value] of [["name", "Old code"], ["claim.github", { login: "thief" }], [servedHostKey(host), true], [trustedHostKey(host), true]] as const) {
        await fay.act(code, { type: "setting", key, value });
      }
      assert.equal(servesOn(fay.state(), host), true, "the old log by itself still takes what the old code signs");
      const before = (await follow(fay.log, [fay, successor])).state;
      assert.deepEqual([before.settings, servesOn(before, host)], [{ name: "Fay" }, false], "which counts for nothing while the successor is current");

      const { chain, state } = await follow(fay.log, await stop(fay, successor));
      const which = `rules ${rules}, ${how}`;
      assert.ok(chain[how as keyof typeof stops]?.length, which);
      assert.equal(chain.current, undefined, which);
      assert.deepEqual([state.settings, state.trustWrites, servesOn(state, host), servedHosts(state), state.devices], [{}, undefined, false, [], []], which);
      assert.deepEqual(vouchFor(state, laptop, ws), { kept: [early] }, `${which}: what the hand-over kept stands`);
    }
  }
});

interface Member {
  name: string;
  person: string;
  code: string;
  hosts: [string, string];
  old: Log;
  before?: Entries;
  successor?: Log;
  rival?: Log;
  removals?: Map<string, string>;
  accepted: Set<string>;
  thief?: string;
}

async function member(name: string, rules: number): Promise<Member> {
  const hosts: [string, string] = [padded(`${name}-one`), padded(`${name}-two`)];
  const code = padded(`${name}-code`);
  const old = await Log.found(hosts[0], { recovery: code, rules });
  await old.enrol(hosts[0], hosts[1]);
  if (rules >= 2) await old.act(hosts[1], { type: "accept" });
  return { name, person: old.log, code, hosts, old, accepted: new Set() };
}

function kept(item: Member, without: ReadonlySet<string>): UserLogState {
  if (!item.before) return item.old.state();
  const removals = new Set([...item.removals!].filter(([device]) => !without.has(device)).map(([, id]) => id));
  return item.old.state([...item.before, ...item.old.entries.filter(entry => removals.has(entry.id))]);
}

async function randomTeam(seed: number, size: number) {
  const random = generator(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const members = [await member("fay", 1 + (seed % 2)), await member("ada", 1 + ((seed >> 1) % 2)), await member("gus", 1)];
  const team = new UnsignedLog<WorkspaceAction>();
  const [fay, ada, gus] = members.map(item => item.person) as [string, string, string];
  await team.add({ actor: fay, device: members[0]!.hosts[0] }, { type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce, name: "Team", founder: fay, roles: { [ada]: "admin", [gus]: "collaborator" } }, []);
  const handing = new Map(members.filter(() => random() < 0.7).map(item => [item, Math.floor(size * (0.2 + random() * 0.6))]));
  for (let step = 0; step < size; step++) {
    for (const [item, at] of handing) {
      if (at !== step) continue;
      const known = team.ids();
      const seenThen = random() < 0.7 ? team.heads() : [pick(known)];
      item.before = [...item.old.entries];
      const made = await handOver(item.old, { top: item.code, signer: item.hosts[0], recovery: padded(`${item.name}-new`), kept: { [team.log]: seenThen } });
      item.successor = made.successor;
      item.removals = made.removals;
      item.accepted.add(item.hosts[0]);
      if (random() < 0.4) {
        item.thief = padded(`${item.name}-thief`);
        await item.old.act(item.code, { type: "enrol", device: item.thief, kind: "host", name: "Thief" });
        if (item.old.state().rules >= 2) await item.old.act(item.thief, { type: "accept" });
        if (seed % 3 === 0) {
          item.rival = await Log.from({
            type: "found", kind: "user", rules: 2, nonce, recovery: padded(`${item.name}-stolen`), predecessor: { log: item.old.log, heads: [item.old.log] },
            devices: [{ key: item.thief, kind: "host", name: "Thief" }],
          }, item.thief);
          await item.old.name(item.code, item.rival.log);
        }
      }
    }
    for (const item of members) {
      if (item.successor && !item.accepted.has(item.hosts[1]) && random() < 0.08) {
        await item.successor.act(item.hosts[1], { type: "accept" });
        item.accepted.add(item.hosts[1]);
      }
    }
    const actor = pick(members);
    const device = actor.thief && random() < 0.2 ? actor.thief : pick(actor.hosts);
    const seen = random() < 0.6 ? team.heads() : [...new Set(Array.from({ length: 1 + Math.floor(random() * 2) }, () => pick(team.ids())))];
    const roll = random();
    const action: WorkspaceAction = roll < 0.2 ? { type: "name", name: `Name ${step}` }
      : roll < 0.35 ? { type: "setting", key: "theme", value: step }
        : { type: "role", member: pick([ada, gus]), role: pick<MemberRole>(["owner", "admin", "collaborator", "member", "none"]) };
    await team.add({ actor: actor.person, device }, action, seen);
  }
  return { team, members };
}

test("random workspaces whose members hand over partway judge alike in any order, as if each member had removed what never followed, and once every carried device accepts, as if each had kept one log", { timeout: 300_000 }, async () => {
  const seeds = Number(process.env.PERSON_CHAIN_SEEDS ?? 150);
  let handed = 0;
  let differed = 0;
  let frozen = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const { team, members } = await randomTeam(seed, 20 + (seed % 40));
    const logsOf = (item: Member) => [item.old, ...item.successor ? [item.successor] : [], ...item.rival ? [item.rival] : []];
    const judge = async (order: (entries: Entries) => Entries) => {
      const people = new Map<string, UserLogState>();
      for (const item of members) people.set(item.person, (await follow(item.person, logsOf(item), order)).state);
      return resolveWorkspace(team.log, order === identity ? team.entries : shuffle(team.entries, generator(seed * 31)), vouching(person => people.get(person), team.log));
    };
    const identity = (entries: Entries) => entries;
    const partway = await judge(identity);
    assert.deepEqual(await judge(entries => shuffle(entries, generator(seed * 7919))), partway, `seed ${seed}: shuffled`);
    const removedInstead = new Map(members.map(item => [item.person, kept(item, item.rival ? new Set() : item.accepted)]));
    assert.deepEqual(resolveWorkspace(team.log, team.entries, vouching(person => removedInstead.get(person), team.log)), partway,
      `seed ${seed}: as if each member who handed over had removed, with what the hand-over kept, the devices that haven't accepted, or every device where two successors froze them`);

    for (const item of members) {
      if (!item.successor || item.rival) continue;
      for (const host of item.hosts) if (!item.accepted.has(host)) await item.successor.act(host, { type: "accept" });
    }
    const accepted = await judge(identity);
    const oneLog = new Map(members.map(item => [item.person, item.rival ? kept(item, new Set()) : item.before ? item.old.state(item.before) : item.old.state()]));
    assert.deepEqual(resolveWorkspace(team.log, team.entries, vouching(person => oneLog.get(person), team.log)), accepted,
      `seed ${seed}: once every carried device accepted, as if each member had kept one log with the same devices`);
    if (members.some(item => item.successor)) handed++;
    if (members.some(item => item.rival)) frozen++;
    if (JSON.stringify(partway) !== JSON.stringify(accepted)) differed++;
  }
  assert.ok(handed > seeds * 0.8 && frozen > seeds * 0.05 && differed > seeds * 0.1,
    `of ${seeds} random workspaces, ${handed} have a member hand over, ${frozen} one frozen by two successors, and ${differed} count more once every carried device accepted`);
});
