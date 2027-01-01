import { DEVICE_DESCRIPTION_SETTING } from "./host-descriptions.js";
import { fromBase64url } from "./identity.js";
import { parseMeshAddress, type MeshAddress } from "./mesh.js";
import { buildLogGraph, DEVICE_KEY, logLimits, OPERATION_ID, type LogEntry, type LogKind } from "./mesh-log.js";
import {
  BELOW, foundingSlot, judgeRanks, jsonValue, latestSettings, parseSettings, RESERVED_SETTING, seniority, settingAllowed, settingKey, settingLimits, settingValue, settingWrites, UnknownRules,
  type Json, type Level, type Refusal, type Tier, type Vouch, type Vouching,
} from "./log-rules.js";

export const USER_RULES = 1;
export const KNOWN_USER_RULES: readonly number[] = [1, 2];
export const SUCCESSOR_USER_RULES = 2;

export const SUCCESSOR_SETTING = `${RESERVED_SETTING}successor`;

export const userLogLimits = {
  name: 100,
  keptLogs: 256,
  foundingDevices: 256,
} as const;

export const deviceKinds = ["host", "app", "browser"] as const;
export type DeviceKind = (typeof deviceKinds)[number];
export type FullDeviceKind = Exclude<DeviceKind, "browser">;

export interface CarriedDevice {
  key: string;
  kind: DeviceKind;
  name: string;
  until?: string;
}

export interface UserFounding {
  type: "found";
  kind: "user";
  rules: number;
  nonce: string;
  device?: { kind: FullDeviceKind; name: string };
  recovery?: string;
  settings?: Record<string, Json>;
  predecessor?: { log: string; heads: string[] };
  devices?: CarriedDevice[];
}

export type UserAction =
  | UserFounding
  | { type: "enrol"; device: string; kind: DeviceKind; name: string; until?: string }
  | { type: "remove"; device: string; kept: Record<string, string[]> }
  | { type: "address"; relay?: string; direct?: string[] }
  | { type: "setting"; key: string; value: Json }
  | { type: "accept" }
  | { type: "succeed"; successor: string };

export interface UserDevice {
  key: string;
  kind: DeviceKind;
  name: string;
  until?: string;
  enrolled: string;
  address?: MeshAddress;
  signed?: true;
}

export interface DeviceListing {
  person: string;
  signed: boolean;
}

export const TRUSTED_SETTING = "trusted.";
export const SERVED_SETTING = "served.";

export interface DeviceSettingWrite {
  value: Json;
  by: { device: string; browser?: true };
}

export interface UserLogState {
  log: string;
  rules: number;
  recovery?: string;
  devices: UserDevice[];
  awaiting?: UserDevice[];
  successors?: string[];
  predecessor?: { log: string; heads: string[] };
  leaving: string[];
  removed: Record<string, Record<string, string[]>>;
  removedBrowsers: string[];
  settings: Record<string, Json>;
  trustWrites?: Record<string, DeviceSettingWrite[]>;
  heads: string[];
  waiting: string[];
  refused: { id: string; reason: Refusal }[];
}

export interface UserJudgement {
  state: UserLogState;
  counted: Set<string>;
  idle: Set<string>;
  revisions: number;
  revised: string[];
}

const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const TIER: Record<string, Tier> = { device: 0, browser: 2, none: 3 };
const RANK: Record<string, number> = { device: 2, browser: 1, none: 0 };

function malformed(): never { throw new Error("Invalid person operation"); }

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function exact(input: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  return required.every(key => key in input) && Object.keys(input).every(key => required.includes(key) || optional.includes(key));
}

const deviceKey = (value: unknown): value is string => typeof value === "string" && DEVICE_KEY.test(value);

function deviceName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= userLogLimits.name && !/[\x00-\x1f\x7f]/.test(value);
}

export const DEVICE_NAME_SETTING = "device-name.";

const deviceHex = (device: string): string => Array.from(fromBase64url(device), byte => byte.toString(16).padStart(2, "0")).join("");

export function deviceNameKey(device: string): string {
  return `${DEVICE_NAME_SETTING}${deviceHex(device)}`;
}

export const validDeviceName = (value: unknown): value is string => deviceName(value);

function parseHeads(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > logLimits.seen) malformed();
  const heads = value as unknown[];
  if (heads.some((head, index) => typeof head !== "string" || !OPERATION_ID.test(head) || (index > 0 && !((heads[index - 1] as string) < head)))) malformed();
  return [...heads as string[]];
}

function parseUntil(kind: DeviceKind, until: unknown): { until?: string } {
  if (until === undefined ? kind === "browser" : typeof until !== "string" || !TIMESTAMP.test(until)) malformed();
  return until === undefined ? {} : { until: until as string };
}

function parseCarried(value: unknown, recovery: string): CarriedDevice[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > userLogLimits.foundingDevices) malformed();
  const keys = new Set([recovery]);
  return (value as unknown[]).map(item => {
    const device = record(item);
    if (!device || !exact(device, ["key", "kind", "name"], ["until"]) || !deviceKey(device.key) || keys.has(device.key)
      || typeof device.kind !== "string" || !(deviceKinds as readonly string[]).includes(device.kind) || !deviceName(device.name)) malformed();
    keys.add(device.key);
    const kind = device.kind as DeviceKind;
    return { key: device.key, kind, name: device.name, ...parseUntil(kind, device.until) };
  });
}

function parseFounding(input: Record<string, unknown>): UserFounding {
  if (input.kind !== "user" || !Number.isSafeInteger(input.rules) || (input.rules as number) < 1) malformed();
  const rules = input.rules as number;
  if (!KNOWN_USER_RULES.includes(rules)) {
    if (!jsonValue(input)) malformed();
    return input as unknown as UserFounding;
  }
  const succeeding = rules >= 2 && input.predecessor !== undefined;
  const fields = succeeding ? ["type", "kind", "rules", "nonce", "recovery", "predecessor", "devices"] : ["type", "kind", "rules", "nonce", "device"];
  if (!exact(input, fields, succeeding ? ["settings"] : ["recovery", "settings"]) || typeof input.nonce !== "string" || !NONCE.test(input.nonce)) malformed();
  const founding: UserFounding = { type: "found", kind: "user", rules, nonce: input.nonce };
  if (input.recovery !== undefined) {
    if (!deviceKey(input.recovery)) malformed();
    founding.recovery = input.recovery;
  }
  if (succeeding) {
    const predecessor = record(input.predecessor);
    if (!predecessor || !exact(predecessor, ["log", "heads"]) || typeof predecessor.log !== "string" || !OPERATION_ID.test(predecessor.log)) malformed();
    founding.predecessor = { log: predecessor.log, heads: parseHeads(predecessor.heads) };
    founding.devices = parseCarried(input.devices, founding.recovery!);
  } else {
    const device = record(input.device);
    if (!device || !exact(device, ["kind", "name"]) || (device.kind !== "host" && device.kind !== "app") || !deviceName(device.name)) malformed();
    founding.device = { kind: device.kind, name: device.name };
  }
  if (input.settings !== undefined) {
    const settings = parseSettings(input.settings);
    if (!settings) malformed();
    founding.settings = settings;
  }
  return founding;
}

function parseKept(value: unknown): Record<string, string[]> {
  const input = record(value);
  if (!input || Object.keys(input).length > userLogLimits.keptLogs) malformed();
  const kept: Record<string, string[]> = {};
  for (const [log, heads] of Object.entries(input)) {
    if (!OPERATION_ID.test(log) || !Array.isArray(heads) || heads.length < 1 || heads.length > logLimits.seen) malformed();
    const named = heads as unknown[];
    if (named.some((head, index) => typeof head !== "string" || !OPERATION_ID.test(head) || (index > 0 && !((named[index - 1] as string) < head)))) malformed();
    kept[log] = [...named as string[]];
  }
  return kept;
}

export function parseUserAction(value: unknown, founding: boolean): UserAction {
  const input = record(value);
  if (!input || (input.type === "found") !== founding) malformed();
  if (input.type === "found") return parseFounding(input);
  if (input.type === "enrol" && exact(input, ["type", "device", "kind", "name"], ["until"]) && deviceKey(input.device)
    && typeof input.kind === "string" && (deviceKinds as readonly string[]).includes(input.kind) && deviceName(input.name)) {
    const kind = input.kind as DeviceKind;
    return { type: "enrol", device: input.device, kind, name: input.name, ...parseUntil(kind, input.until) };
  }
  if (input.type === "accept" && exact(input, ["type"])) return { type: "accept" };
  if (input.type === "succeed" && exact(input, ["type", "successor"]) && typeof input.successor === "string" && OPERATION_ID.test(input.successor)) {
    return { type: "succeed", successor: input.successor };
  }
  if (input.type === "remove" && exact(input, ["type", "device", "kept"]) && deviceKey(input.device)) return { type: "remove", device: input.device, kept: parseKept(input.kept) };
  if (input.type === "address" && exact(input, ["type"], ["relay", "direct"])) {
    const address = parseMeshAddress({ device: "A".repeat(43), ...(input.relay === undefined ? {} : { relay: input.relay }), ...(input.direct === undefined ? {} : { direct: input.direct }) });
    if (!address || (Array.isArray(input.direct) && input.direct.length === 0)) malformed();
    return { type: "address", ...(address.relay === undefined ? {} : { relay: address.relay }), ...(address.direct === undefined ? {} : { direct: address.direct }) };
  }
  if (input.type === "setting" && exact(input, ["type", "key", "value"]) && settingKey(input.key) && settingValue(input.value)) return { type: "setting", key: input.key, value: input.value };
  return malformed();
}

export const userLog: LogKind<UserAction> = { actor: false, action: parseUserAction };

export function judgeUser(log: string, given: Iterable<LogEntry<UserAction>>): UserJudgement {
  const graph = buildLogGraph(log, given);
  const ids = graph.entries.map(entry => entry.id);
  const actors = graph.entries.map(entry => entry.operation.device);
  const actions = graph.entries.map(entry => entry.operation.action);
  const founding = actions[0]!;
  if (founding.type !== "found") throw new Error("The log's founding operation is missing");
  if (!KNOWN_USER_RULES.includes(founding.rules)) throw new UnknownRules(founding.rules, "person");
  const countersigned = founding.rules >= 2;
  const first = actors[0]!;
  const carried = new Map((founding.devices ?? []).map(device => [device.key, device]));
  if (founding.devices && carried.get(first)?.kind !== "host" && carried.get(first)?.kind !== "app") throw new Error("A successor's founding lists the device that signs it, as a host or an app");
  const recovery = founding.recovery !== undefined && founding.recovery !== first ? founding.recovery : undefined;
  const founder = recovery ?? first;

  const start = new Map<string, { role: string; level: Level }>([[founder, { role: "device", level: foundingSlot(0) }]]);
  if (founding.devices) {
    let place = 0;
    for (const device of founding.devices) {
      start.set(device.key, device.kind === "browser" ? { role: "browser", level: BELOW } : { role: "device", level: foundingSlot(++place) });
    }
  } else if (recovery) start.set(first, { role: "device", level: foundingSlot(1) });

  const left = new Map<string, number[]>();
  const addressed = new Map<string, number[]>();
  actions.forEach((action, node) => {
    const own = action.type === "address" ? addressed : action.type === "remove" && action.device === actors[node] ? left : undefined;
    if (!own) return;
    const nodes = own.get(actors[node]!);
    if (nodes) nodes.push(node); else own.set(actors[node]!, [node]);
  });
  const upfront = (action: UserAction, node: number): Refusal | undefined =>
    node > 0 && (action.type === "found" || (action.type === "enrol" && action.device === actors[node])
      || (!countersigned && (action.type === "accept" || action.type === "succeed"))) ? "malformed" : undefined;

  const judged = judgeRanks(graph, {
    founder, start, actors, out: "none", tiers: TIER, ranks: RANK,
    changes: actions.map(action => action.type === "enrol" ? { subject: action.device, role: action.kind === "browser" ? "browser" : "device" }
      : action.type === "remove" ? { subject: action.device, role: "none" } : undefined),
    refused: actions.map(upfront),
    permits: (node, level) => {
      const action = actions[node]!;
      if (action.type === "address" || action.type === "accept") return level.kind <= 2;
      if (action.type === "succeed") return actors[node] === founder;
      return action.type === "setting" && settingAllowed(action.key, level, 2);
    },
  });
  for (const [node, reason] of judged.reasons) {
    if (reason === "unauthorised" && actions[node]!.type === "succeed" && judged.standing(node).level.kind === TIER.browser) judged.reasons.set(node, "browser");
  }

  const signers = new Set(actors.filter((_, node) => judged.counts(node)));
  const enrolled: { device: UserDevice; level: Level }[] = [];
  const awaiting: { device: UserDevice; level: Level }[] = [];
  const leaving: string[] = [];
  const removed: Record<string, Record<string, string[]>> = {};
  const removedBrowsers: string[] = [];
  for (const key of judged.subjects) {
    if (key === recovery) continue;
    const now = judged.acting(key);
    const changes = judged.changesTo(key);
    if (now.role !== "none") {
      const by = actions[now.by]!;
      const listed = by.type === "enrol" ? { kind: by.kind, name: by.name, until: by.until, enrolled: ids[now.by]! }
        : { ...carried.get(key) ?? founding.device!, enrolled: log };
      const device: UserDevice = { key, kind: listed.kind, name: listed.name, ...(listed.until === undefined ? {} : { until: listed.until }), enrolled: listed.enrolled };
      const reached = judged.replay(addressed.get(key) ?? []).at(-1);
      const address = reached === undefined ? undefined : actions[reached]!;
      if (device.kind === "host" && address?.type === "address" && (address.relay !== undefined || address.direct !== undefined)) {
        device.address = { device: key, ...(address.relay === undefined ? {} : { relay: address.relay }), ...(address.direct === undefined ? {} : { direct: address.direct }) };
      }
      if (signers.has(key)) device.signed = true;
      (countersigned && !signers.has(key) ? awaiting : enrolled).push({ device, level: now.level });
      continue;
    }
    if (!start.has(key) && !changes.some(node => actions[node]!.type === "enrol")) continue;
    if (countersigned && !signers.has(key)) continue;
    if (now.granted !== "none") leaving.push(key);
    const enrolments = changes.map(node => actions[node]!).filter(action => action.type === "enrol");
    if (enrolments.at(-1)?.kind === "browser") removedBrowsers.push(key);
    const kept = new Map<string, Set<string>>();
    const keep = (node: number) => {
      const action = actions[node]!;
      if (action.type !== "remove") return;
      for (const [other, heads] of Object.entries(action.kept)) {
        const all = kept.get(other) ?? new Set<string>();
        for (const head of heads) all.add(head);
        kept.set(other, all);
      }
    };
    changes.forEach(keep);
    (left.get(key) ?? []).filter(node => judged.counts(node) && judged.standing(node).level.kind !== 3).forEach(keep);
    removed[key] = Object.fromEntries([...kept].sort(([left], [right]) => (left < right ? -1 : 1)).map(([other, heads]) => [other, [...heads].sort()]));
  }

  const settingOf = (node: number) => {
    const action = actions[node]!;
    return action.type === "setting" ? action : undefined;
  };
  const settings = latestSettings(graph, judged, founding.settings, settingOf);
  const trusting = (key: string) => key.startsWith(TRUSTED_SETTING) || key.startsWith(SERVED_SETTING);
  const trustWrites = settingWrites(graph, judged, settingOf, trusting,
    (node): DeviceSettingWrite["by"] => ({ device: actors[node]!, ...(judged.standing(node).level.kind === TIER.browser ? { browser: true as const } : {}) }));
  for (const [key, value] of Object.entries(founding.settings ?? {})) {
    if (trusting(key)) trustWrites[key] = [{ value, by: { device: first } }, ...trustWrites[key] ?? []];
  }
  const successors = new Set<string>();
  actions.forEach((action, node) => {
    if (!judged.counts(node)) return;
    if (action.type === "succeed") successors.add(action.successor);
    if (!countersigned && action.type === "setting" && action.key === SUCCESSOR_SETTING && actors[node] === founder) {
      const named = record(action.value);
      if (named && exact(named, ["log"]) && typeof named.log === "string" && OPERATION_ID.test(named.log)) successors.add(named.log);
    }
  });
  if (Object.keys(settings).some(key => key.startsWith(DEVICE_NAME_SETTING))) {
    for (const { device } of [...enrolled, ...awaiting]) {
      let renamed: Json | undefined;
      try { renamed = settings[deviceNameKey(device.key)]; } catch { continue; }
      if (deviceName(renamed)) device.name = renamed;
    }
  }

  return {
    state: {
      log, rules: founding.rules,
      ...(recovery ? { recovery } : {}),
      devices: enrolled.sort(bySeniority).map(item => item.device),
      ...(countersigned ? { awaiting: awaiting.sort(bySeniority).map(item => item.device) } : {}),
      ...(successors.size ? { successors: [...successors].sort() } : {}),
      ...(founding.predecessor ? { predecessor: founding.predecessor } : {}),
      leaving, removed, removedBrowsers: removedBrowsers.sort(),
      settings,
      ...(Object.keys(trustWrites).length ? { trustWrites: Object.fromEntries(Object.entries(trustWrites).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) } : {}),
      heads: graph.heads, waiting: graph.waiting,
      refused: [...judged.reasons.keys()].sort((left, right) => left - right).map(node => ({ id: ids[node]!, reason: judged.reasons.get(node)! })),
    },
    counted: new Set(ids.filter((_, node) => judged.counts(node))),
    idle: new Set(ids.filter((_, node) => judged.idle(node))),
    revisions: judged.revisions,
    revised: judged.revised.map(node => ids[node]!),
  };
}

const bySeniority = (left: { device: UserDevice; level: Level }, right: { device: UserDevice; level: Level }) =>
  seniority(left.level, right.level) || (left.device.key < right.device.key ? -1 : 1);

export function resolveUser(log: string, entries: Iterable<LogEntry<UserAction>>): UserLogState {
  return judgeUser(log, entries).state;
}

export interface PersonSuccessor {
  founding: UserFounding;
  settings: Record<string, Json>;
}

export function personSuccessor(state: UserLogState, options: { signer: string; recovery: string; nonce: string; devices?: readonly string[] }): PersonSuccessor {
  if (state.successors?.length) throw new Error("This person's log was handed over already");
  if (state.heads.length > logLimits.seen) throw new Error("The person's log has too many open ends to hand over: sign an operation that names them first");
  const chosen = options.devices ? new Set(options.devices) : undefined;
  const waiting = state.awaiting ?? [];
  const listed = [...state.devices.filter(device => device.kind !== "browser"), ...waiting.filter(device => device.kind !== "browser"),
    ...state.devices.filter(device => device.kind === "browser"), ...waiting.filter(device => device.kind === "browser")];
  const devices = listed.filter(device => !chosen || chosen.has(device.key));
  if (chosen && devices.length !== chosen.size) throw new Error("Only the person's devices are carried over");
  if (!devices.some(device => device.key === options.signer && device.kind !== "browser" && state.devices.includes(device))) throw new Error("A person's log is handed over by one of their hosts or apps, which is carried over");
  if (!state.recovery && state.devices[0] && !devices.some(device => device.key === state.devices[0]!.key)) throw new Error("A log with no recovery key carries its first device over");
  if (!deviceKey(options.recovery) || options.recovery === state.recovery || devices.some(device => device.key === options.recovery)) throw new Error("A successor has a new recovery key of its own");
  if (devices.length > userLogLimits.foundingDevices) throw new Error(`A person's log is handed over with at most ${userLogLimits.foundingDevices} devices: remove some first`);
  const hexes = new Set(devices.flatMap(device => { try { return [deviceHex(device.key)]; } catch { return []; } }));
  const owned = (prefix: string, key: string) => !key.startsWith(prefix) || hexes.has(key.slice(prefix.length));
  const trusting = (key: string) => key.startsWith(TRUSTED_SETTING) || key.startsWith(SERVED_SETTING);
  const settings: Record<string, Json> = {};
  for (const [key, value] of Object.entries(state.settings)) {
    if (key !== SUCCESSOR_SETTING && !trusting(key) && owned(DEVICE_NAME_SETTING, key) && owned(DEVICE_DESCRIPTION_SETTING, key)) settings[key] = value;
  }
  for (const [key, writes] of Object.entries(state.trustWrites ?? {})) {
    const honoured = writes.filter(write => !write.by.browser).at(-1)?.value;
    if (owned(TRUSTED_SETTING, key) && honoured !== undefined && honoured !== null) settings[key] = honoured;
  }
  const ordered = Object.keys(settings).sort();
  const founded = Object.fromEntries(ordered.slice(0, settingLimits.founding).map(key => [key, settings[key]!]));
  const rest = Object.fromEntries(ordered.slice(settingLimits.founding).map(key => [key, settings[key]!]));
  return {
    founding: {
      type: "found", kind: "user", rules: SUCCESSOR_USER_RULES, nonce: options.nonce, recovery: options.recovery,
      predecessor: { log: state.log, heads: state.heads },
      devices: devices.map(device => ({ key: device.key, kind: device.kind, name: device.name, ...(device.until === undefined ? {} : { until: device.until }) })),
      ...(ordered.length ? { settings: founded } : {}),
    },
    settings: rest,
  };
}

export function deviceHolder(listed: readonly DeviceListing[]): string | undefined {
  if (listed.length === 1) return listed[0]!.person;
  const signed = listed.filter(item => item.signed);
  return signed.length === 1 ? signed[0]!.person : undefined;
}

export function vouchFor(state: UserLogState | undefined, device: string, log: string): Vouch {
  if (!state) return "unknown";
  const enrolled = state.devices.find(item => item.key === device);
  if (enrolled) return enrolled.kind === "browser" ? "browser" : "device";
  const removed = state.removed[device];
  return removed ? { kept: removed[log] ?? [], ...(state.removedBrowsers.includes(device) ? { browser: true } : {}) } : "unknown";
}

export interface ChainedLog {
  log: string;
  first: string;
  founding: UserFounding;
  state?: UserLogState;
}

export interface PersonChain {
  person: string;
  logs: string[];
  current?: string;
  contested?: string[];
  missing?: string[];
  unknown?: string[];
}

export interface FollowedPerson {
  chain: PersonChain;
  state: UserLogState;
}

function foundingPredecessor(founding: UserFounding): string | undefined {
  const log = record(founding.predecessor)?.log;
  return typeof log === "string" ? log : undefined;
}

export async function followPerson(person: string, read: (log: string) => Promise<ChainedLog | null | undefined>): Promise<FollowedPerson | undefined> {
  const start = await read(person);
  if (!start?.state) return undefined;
  const logs: string[] = [];
  const states: UserLogState[] = [];
  let at: ChainedLog & { state: UserLogState } = start as ChainedLog & { state: UserLogState };
  for (;;) {
    logs.push(at.state.log);
    states.push(at.state);
    const named = (at.state.successors ?? []).filter(log => !logs.includes(log));
    const found: ChainedLog[] = [];
    const missing: string[] = [];
    for (const log of named) {
      const next = await read(log);
      if (next === null) continue;
      if (!next) { missing.push(log); continue; }
      if (foundingPredecessor(next.founding) !== at.state.log) continue;
      if (next.state && !at.state.recovery && !next.founding.devices?.some(device => device.key === at.first)) continue;
      found.push(next);
    }
    const chain: PersonChain = { person, logs: [...logs] };
    if (missing.length) chain.missing = missing.sort();
    else if (found.length > 1) chain.contested = found.map(item => item.log).sort();
    else if (found.length === 1 && !found[0]!.state) chain.unknown = [found[0]!.log];
    else if (found.length === 0) chain.current = at.state.log;
    if (found.length !== 1 || missing.length || !found[0]!.state) return { chain, state: chainState(chain, states) };
    at = found[0] as ChainedLog & { state: UserLogState };
  }
}

export function chainState(chain: PersonChain, states: readonly UserLogState[]): UserLogState {
  const last = states.at(-1)!;
  if (states.length === 1 && chain.current) return last;
  const devices = chain.current ? last.devices : [];
  const listed = new Set(devices.map(device => device.key));
  const kept = new Map<string, Map<string, Set<string>>>();
  for (const state of states) {
    for (const [key, logs] of Object.entries(state.removed)) {
      if (listed.has(key)) continue;
      const all = kept.get(key) ?? new Map<string, Set<string>>();
      for (const [log, heads] of Object.entries(logs)) {
        const named = all.get(log) ?? new Set<string>();
        for (const head of heads) named.add(head);
        all.set(log, named);
      }
      kept.set(key, all);
    }
  }
  const browser = (key: string): boolean => {
    for (const state of [...states].reverse()) {
      const device = [...state.devices, ...state.awaiting ?? []].find(item => item.key === key);
      if (device) return device.kind === "browser";
      if (state.removed[key]) return state.removedBrowsers.includes(key);
    }
    return false;
  };
  const sorted = <T>(entries: [string, T][]) => entries.sort(([left], [right]) => (left < right ? -1 : 1));
  const removed = Object.fromEntries(sorted([...kept]).map(([key, logs]) => [key, Object.fromEntries(sorted([...logs]).map(([log, heads]) => [log, [...heads].sort()]))]));
  const removedBrowsers = Object.keys(removed).filter(browser).sort();
  if (chain.current) return { ...last, removed, removedBrowsers };
  return {
    log: last.log, rules: last.rules,
    ...(last.recovery ? { recovery: last.recovery } : {}),
    devices,
    ...(last.awaiting ? { awaiting: [] } : {}),
    ...(last.successors ? { successors: last.successors } : {}),
    ...(last.predecessor ? { predecessor: last.predecessor } : {}),
    leaving: [], removed, removedBrowsers,
    settings: {},
    heads: last.heads, waiting: last.waiting, refused: last.refused,
  };
}

export function vouching(people: (person: string) => UserLogState | undefined, log: string): Vouching {
  return (person, device) => vouchFor(people(person), device, log);
}
