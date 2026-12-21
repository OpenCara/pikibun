import { fromBase64url } from "./identity.js";
import { parseMeshAddress, type MeshAddress } from "./mesh.js";
import { buildLogGraph, DEVICE_KEY, logLimits, OPERATION_ID, type LogEntry, type LogKind } from "./mesh-log.js";
import {
  foundingSlot, judgeRanks, latestSettings, parseSettings, seniority, settingAllowed, settingKey, settingValue, settingWrites, UnknownRules,
  type Json, type Level, type Refusal, type Tier, type Vouch, type Vouching,
} from "./log-rules.js";

export const USER_RULES = 1;

export const userLogLimits = {
  name: 100,
  keptLogs: 256,
} as const;

export const deviceKinds = ["host", "app", "browser"] as const;
export type DeviceKind = (typeof deviceKinds)[number];
export type FullDeviceKind = Exclude<DeviceKind, "browser">;

export interface UserFounding {
  type: "found";
  kind: "user";
  rules: number;
  nonce: string;
  device: { kind: FullDeviceKind; name: string };
  recovery?: string;
  settings?: Record<string, Json>;
}

export type UserAction =
  | UserFounding
  | { type: "enrol"; device: string; kind: DeviceKind; name: string; until?: string }
  | { type: "remove"; device: string; kept: Record<string, string[]> }
  | { type: "address"; relay?: string; direct?: string[] }
  | { type: "setting"; key: string; value: Json };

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

export function deviceNameKey(device: string): string {
  return `${DEVICE_NAME_SETTING}${Array.from(fromBase64url(device), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export const validDeviceName = (value: unknown): value is string => deviceName(value);

function parseFounding(input: Record<string, unknown>): UserFounding {
  const device = record(input.device);
  if (!exact(input, ["type", "kind", "rules", "nonce", "device"], ["recovery", "settings"]) || input.kind !== "user"
    || !Number.isSafeInteger(input.rules) || (input.rules as number) < 1 || typeof input.nonce !== "string" || !NONCE.test(input.nonce)
    || !device || !exact(device, ["kind", "name"]) || (device.kind !== "host" && device.kind !== "app") || !deviceName(device.name)) malformed();
  const founding: UserFounding = { type: "found", kind: "user", rules: input.rules as number, nonce: input.nonce, device: { kind: device.kind, name: device.name } };
  if (input.recovery !== undefined) {
    if (!deviceKey(input.recovery)) malformed();
    founding.recovery = input.recovery;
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
    if (input.until === undefined ? kind === "browser" : typeof input.until !== "string" || !TIMESTAMP.test(input.until)) malformed();
    return { type: "enrol", device: input.device, kind, name: input.name, ...(input.until === undefined ? {} : { until: input.until as string }) };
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
  if (founding.rules !== USER_RULES) throw new UnknownRules(founding.rules, "person");
  const first = actors[0]!;
  const recovery = founding.recovery !== undefined && founding.recovery !== first ? founding.recovery : undefined;
  const founder = recovery ?? first;

  const start = new Map<string, { role: string; level: Level }>([[founder, { role: "device", level: foundingSlot(0) }]]);
  if (recovery) start.set(first, { role: "device", level: foundingSlot(1) });

  const left = new Map<string, number[]>();
  const addressed = new Map<string, number[]>();
  actions.forEach((action, node) => {
    const own = action.type === "address" ? addressed : action.type === "remove" && action.device === actors[node] ? left : undefined;
    if (!own) return;
    const nodes = own.get(actors[node]!);
    if (nodes) nodes.push(node); else own.set(actors[node]!, [node]);
  });
  const upfront = (action: UserAction, node: number): Refusal | undefined =>
    node > 0 && (action.type === "found" || (action.type === "enrol" && action.device === actors[node])) ? "malformed" : undefined;

  const judged = judgeRanks(graph, {
    founder, start, actors, out: "none", tiers: TIER, ranks: RANK,
    changes: actions.map(action => action.type === "enrol" ? { subject: action.device, role: action.kind === "browser" ? "browser" : "device" }
      : action.type === "remove" ? { subject: action.device, role: "none" } : undefined),
    refused: actions.map(upfront),
    permits: (node, level) => {
      const action = actions[node]!;
      return action.type === "address" ? level.kind <= 2 : action.type === "setting" && settingAllowed(action.key, level, 2);
    },
  });

  const signers = new Set(actors.filter((_, node) => judged.counts(node)));
  const enrolled: { device: UserDevice; level: Level }[] = [];
  const leaving: string[] = [];
  const removed: Record<string, Record<string, string[]>> = {};
  const removedBrowsers: string[] = [];
  for (const key of judged.subjects) {
    if (key === recovery) continue;
    const now = judged.acting(key);
    const changes = judged.changesTo(key);
    if (now.role !== "none") {
      const by = actions[now.by]!;
      const device: UserDevice = by.type === "enrol" ? { key, kind: by.kind, name: by.name, ...(by.until === undefined ? {} : { until: by.until }), enrolled: ids[now.by]! }
        : { key, ...founding.device, enrolled: log };
      const reached = judged.replay(addressed.get(key) ?? []).at(-1);
      const address = reached === undefined ? undefined : actions[reached]!;
      if (device.kind === "host" && address?.type === "address" && (address.relay !== undefined || address.direct !== undefined)) {
        device.address = { device: key, ...(address.relay === undefined ? {} : { relay: address.relay }), ...(address.direct === undefined ? {} : { direct: address.direct }) };
      }
      if (signers.has(key)) device.signed = true;
      enrolled.push({ device, level: now.level });
      continue;
    }
    if (!start.has(key) && !changes.some(node => actions[node]!.type === "enrol")) continue;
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
  if (Object.keys(settings).some(key => key.startsWith(DEVICE_NAME_SETTING))) {
    for (const { device } of enrolled) {
      let renamed: Json | undefined;
      try { renamed = settings[deviceNameKey(device.key)]; } catch { continue; }
      if (deviceName(renamed)) device.name = renamed;
    }
  }

  return {
    state: {
      log, rules: founding.rules,
      ...(recovery ? { recovery } : {}),
      devices: enrolled.sort((left, right) => seniority(left.level, right.level) || (left.device.key < right.device.key ? -1 : 1)).map(item => item.device),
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

export function resolveUser(log: string, entries: Iterable<LogEntry<UserAction>>): UserLogState {
  return judgeUser(log, entries).state;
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

export function vouching(people: (person: string) => UserLogState | undefined, log: string): Vouching {
  return (person, device) => vouchFor(people(person), device, log);
}
