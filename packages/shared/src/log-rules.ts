import { canonicalJson } from "./identity.js";
import type { LogGraph } from "./mesh-log.js";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type Refusal = "unauthorised" | "overridden" | "founder" | "malformed" | "unsettled" | "device" | "browser" | "quota";

export type Vouch = "device" | "browser" | "unknown" | { kept: readonly string[]; browser?: boolean };
export type Vouching = (person: string, device: string) => Vouch;

export class UnknownRules extends Error {
  constructor(readonly rules: number, readonly kind: "workspace" | "person" = "workspace") {
    super(`This ${kind === "workspace" ? "workspace" : "person's log"} follows version ${rules} of the rules, which this Pikibun doesn't know`);
  }
}

export type Tier = 0 | 1 | 2 | 3;
export type Level = { kind: 0; height: number; tie: string } | { kind: 1 | 2 | 3 };

export const MANAGER: Level = { kind: 1 };
export const BELOW: Level = { kind: 2 };
export const OUT: Level = { kind: 3 };

export const settingLimits = {
  key: 100,
  valueBytes: 16 * 1024,
  depth: 16,
  founding: 256,
} as const;

export const RESERVED_SETTING = "reserved.";

const encoder = new TextEncoder();
const SETTING_KEY = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*$/;
const REVISIONS = 3;

export function seniority(left: Level, right: Level): number {
  if (left.kind !== right.kind) return left.kind - right.kind;
  if (left.kind !== 0 || right.kind !== 0) return 0;
  return left.height - right.height || (left.tie < right.tie ? -1 : left.tie > right.tie ? 1 : 0);
}

export const foundingSlot = (place: number): Level => ({ kind: 0, height: 0, tie: String(place).padStart(6, "0") });

function json(value: unknown, depth: number): value is Json {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || depth >= settingLimits.depth) return false;
  if (Array.isArray(value)) return value.every(item => json(item, depth + 1));
  const prototype: unknown = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) && Object.values(value as Record<string, unknown>).every(item => json(item, depth + 1));
}

export const jsonValue = (value: unknown): value is Json => json(value, 0);

export function settingKey(value: unknown): value is string {
  return typeof value === "string" && value.length <= settingLimits.key && SETTING_KEY.test(value);
}

export function settingValue(value: unknown): value is Json {
  return json(value, 0) && encoder.encode(canonicalJson(value)).length <= settingLimits.valueBytes;
}

export function parseSettings(value: unknown): Record<string, Json> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > settingLimits.founding || entries.some(([key, item]) => !settingKey(key) || item === null || !settingValue(item))) return undefined;
  return Object.fromEntries(entries) as Record<string, Json>;
}

export const settingAllowed = (key: string, level: Level, lowest: Tier): boolean => key.startsWith(RESERVED_SETTING) ? level.kind === 0 : level.kind <= lowest;

export interface Change { subject: string; role: string }

export interface RankRules {
  founder: string;
  tiers: Readonly<Record<string, Tier>>;
  ranks: Readonly<Record<string, number>>;
  out: string;
  start: ReadonlyMap<string, { role: string; level: Level }>;
  actors: readonly string[];
  changes: readonly (Change | undefined)[];
  refused: readonly (Refusal | undefined)[];
  limited?: readonly boolean[];
  permits(node: number, level: Level): boolean;
}

export interface Standing { role: string; level: Level; granted: string; by: number }

export interface RankJudgement {
  counts(node: number): boolean;
  idle(node: number): boolean;
  reasons: Map<number, Refusal>;
  revisions: number;
  revised: number[];
  subjects: string[];
  acting(subject: string): Standing;
  standing(node: number): { own: Level; level: Level };
  changesTo(subject: string): number[];
  replay(nodes: number[]): number[];
}

interface Verdict { counted: boolean; level: Level; reason?: Refusal }

export function judgeRanks(graph: LogGraph<unknown>, rules: RankRules): RankJudgement {
  const count = graph.entries.length;
  const ids = graph.entries.map(entry => entry.id);
  const { actors, founder, start } = rules;
  const changes = new Map<string, number[]>();
  const lowerings = new Map<string, number[]>();
  const counted = new Int8Array(count);
  const authority = new Array<Level | undefined>(count);
  const reasons = new Map<number, Refusal>();
  const judged: number[] = [];
  counted[0] = 1;
  authority[0] = foundingSlot(0);

  const refuse = (node: number, reason: Refusal) => { counted[node] = -1; reasons.set(node, reason); };
  const limited = (node: number): boolean => rules.limited?.[node] === true;
  const capped = (node: number, level: Level): Level => limited(node) && seniority(level, MANAGER) < 0 ? MANAGER : level;
  const roleOf = (node: number): string => rules.changes[node]!.role;
  const rank = (role: string): number => rules.ranks[role] ?? 0;
  const levelFor = (role: string, node: number): Level => {
    const tier = rules.tiers[role] ?? 3;
    return tier === 0 ? { kind: 0, height: graph.heights[node]!, tie: ids[node]! } : tier === 1 ? MANAGER : tier === 3 ? OUT : BELOW;
  };
  const listed = (lists: Map<string, number[]>, subject: string, node: number) => {
    const list = lists.get(subject);
    if (list) list.push(node); else lists.set(subject, [node]);
  };

  for (let node = 1; node < count; node++) {
    const upfront = rules.refused[node];
    if (upfront) { refuse(node, upfront); continue; }
    const change = rules.changes[node];
    if (!change || change.subject !== actors[node]) {
      if (change) listed(changes, change.subject, node);
      judged.push(node);
    } else if (change.subject === founder) refuse(node, "founder");
    else if ((rules.tiers[change.role] ?? 3) === 0) refuse(node, "unauthorised");
    else {
      counted[node] = 1;
      listed(lowerings, change.subject, node);
    }
  }

  function replay(nodes: number[], weight: (node: number) => number): number[] {
    const blockers = nodes.map((node, place) => {
      let blocking = 0;
      for (let earlier = 0; earlier < place; earlier++) if (graph.ancestor(nodes[earlier]!, node)) blocking++;
      return blocking;
    });
    const applied = nodes.map(() => false);
    const order: number[] = [];
    const first = (left: number, right: number) => {
      const byAuthority = seniority(authority[left]!, authority[right]!);
      if (byAuthority !== 0) return byAuthority > 0;
      const byWeight = weight(left) - weight(right);
      return byWeight !== 0 ? byWeight > 0 : ids[left]! < ids[right]!;
    };
    for (let step = 0; step < nodes.length; step++) {
      let pick = -1;
      for (let place = 0; place < nodes.length; place++) {
        if (!applied[place] && blockers[place] === 0 && (pick < 0 || first(nodes[place]!, nodes[pick]!))) pick = place;
      }
      applied[pick] = true;
      order.push(nodes[pick]!);
      for (let later = pick + 1; later < nodes.length; later++) if (!applied[later] && graph.ancestor(nodes[pick]!, nodes[later]!)) blockers[later]!--;
    }
    return order;
  }

  const orders = new Map<string, number[]>();
  const changesTo = (subject: string): number[] => {
    let order = orders.get(subject);
    if (!order) {
      order = replay((changes.get(subject) ?? []).filter(node => counted[node] === 1), node => rank(roleOf(node)));
      orders.set(subject, order);
    }
    return order;
  };

  function granted(subject: string, within: (node: number) => boolean): { role: string; level: Level; by: number } {
    const order = changesTo(subject);
    for (let place = order.length - 1; place >= 0; place--) {
      const last = order[place]!;
      if (within(last)) return { role: roleOf(last), level: levelFor(roleOf(last), last), by: last };
    }
    return { ...(start.get(subject) ?? { role: rules.out, level: OUT }), by: 0 };
  }

  function acting(subject: string, within: (node: number) => boolean): Standing {
    const given = granted(subject, within);
    let { role, level } = given;
    for (const node of lowerings.get(subject) ?? []) {
      if (counted[node] !== 1 || !within(node) || rank(roleOf(node)) >= rank(role) || graph.ancestor(node, given.by) || (limited(node) && given.level.kind <= 1)) continue;
      role = roleOf(node);
      level = levelFor(role, node);
    }
    return { role, level, granted: given.role, by: given.by };
  }

  function standing(node: number): { own: Level; level: Level } {
    const full = uncapped(node);
    return { own: capped(node, full.own), level: capped(node, full.level) };
  }

  function uncapped(node: number): { own: Level; level: Level } {
    const actor = actors[node]!;
    const seen = (other: number) => graph.ancestor(other, node);
    const own = acting(actor, seen).level;
    const order = changesTo(actor).filter(other => !graph.ancestor(node, other));
    let unseen = 0;
    order.forEach((other, place) => { if (seen(other)) unseen = place + 1; });
    let level = own;
    for (const other of order.slice(unseen)) {
      const set = levelFor(roleOf(other), other);
      if (seniority(set, level) > 0) level = set;
    }
    return { own, level };
  }

  function allowed(node: number, level: Level): boolean {
    const change = rules.changes[node];
    if (!change) return rules.permits(node, level);
    if (level.kind > 1 || seniority(level, levelFor(change.role, node)) >= 0) return false;
    return seniority(level, granted(change.subject, other => graph.ancestor(other, node)).level) < 0;
  }

  function judge(node: number): Verdict {
    if (rules.changes[node]?.subject === founder) return { counted: false, level: OUT, reason: "founder" };
    const { own, level } = standing(node);
    if (allowed(node, level)) return { counted: true, level };
    if (limited(node) && allowed(node, uncapped(node).level)) return { counted: false, level, reason: "browser" };
    return { counted: false, level, reason: seniority(own, level) !== 0 && allowed(node, own) ? "overridden" : "unauthorised" };
  }

  const settle = (node: number, verdict: Verdict) => {
    const change = rules.changes[node];
    if (change) orders.delete(change.subject);
    counted[node] = verdict.counted ? 1 : -1;
    authority[node] = verdict.level;
    if (verdict.reason) reasons.set(node, verdict.reason); else reasons.delete(node);
  };

  let pending = [...judged];
  while (pending.length) {
    const levels = pending.map(node => standing(node).level);
    const top = levels.reduce((senior, level) => seniority(level, senior) < 0 ? level : senior);
    const stage = pending.filter((_, place) => seniority(levels[place]!, top) === 0);
    const verdicts = stage.map(judge);
    stage.forEach((node, place) => settle(node, verdicts[place]!));
    pending = pending.filter((_, place) => seniority(levels[place]!, top) !== 0);
  }

  let revisions = 0;
  const revised = new Set<number>();
  for (;;) {
    const differing = judged.flatMap(node => {
      const verdict = judge(node);
      const same = verdict.counted === (counted[node] === 1) && (!verdict.counted || seniority(verdict.level, authority[node]!) === 0);
      return same ? [] : [{ node, verdict }];
    });
    if (!differing.length) break;
    revisions++;
    for (const { node } of differing) revised.add(node);
    if (revisions > REVISIONS) {
      for (const { node } of differing) settle(node, { counted: false, level: OUT, reason: "unsettled" });
      break;
    }
    for (const { node, verdict } of differing) settle(node, verdict);
  }

  const everywhere = () => true;
  return {
    counts: node => counted[node] === 1,
    idle: node => {
      const change = rules.changes[node];
      return change !== undefined && change.subject === actors[node] && counted[node] === 1
        && standing(node).own.kind === 3 && granted(change.subject, everywhere).role === rules.out;
    },
    reasons,
    revisions,
    revised: [...revised].sort((left, right) => left - right),
    subjects: [...new Set([...start.keys(), ...changes.keys()])].sort(),
    acting: subject => acting(subject, everywhere),
    standing,
    changesTo: subject => [...changesTo(subject)],
    replay: nodes => replay(nodes.filter(node => counted[node] === 1 && authority[node] !== undefined), () => 0),
  };
}

export function latestSettings(graph: LogGraph<unknown>, judgement: RankJudgement, founding: Record<string, Json> | undefined, setting: (node: number) => { key: string; value: Json } | undefined): Record<string, Json> {
  const written = new Map<string, number[]>();
  graph.entries.forEach((_, node) => {
    const set = setting(node);
    if (!set || !judgement.counts(node)) return;
    const nodes = written.get(set.key);
    if (nodes) nodes.push(node); else written.set(set.key, [node]);
  });
  const settings: Record<string, Json> = { ...founding };
  for (const [key, nodes] of written) {
    const last = judgement.replay(nodes).at(-1);
    if (last === undefined) continue;
    const { value } = setting(last)!;
    if (value === null) delete settings[key]; else settings[key] = value;
  }
  return Object.fromEntries(Object.entries(settings).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));
}

export function settingWrites<T>(graph: LogGraph<unknown>, judgement: RankJudgement, setting: (node: number) => { key: string; value: Json } | undefined, wanted: (key: string) => boolean,
  author: (node: number) => T): Record<string, { value: Json; by: T }[]> {
  const written = new Map<string, number[]>();
  graph.entries.forEach((_, node) => {
    const set = setting(node);
    if (!set || !wanted(set.key) || !judgement.counts(node)) return;
    const nodes = written.get(set.key);
    if (nodes) nodes.push(node); else written.set(set.key, [node]);
  });
  const writes: Record<string, { value: Json; by: T }[]> = {};
  for (const key of [...written.keys()].sort()) {
    const replayed = judgement.replay(written.get(key)!);
    if (replayed.length) writes[key] = replayed.map(node => ({ value: setting(node)!.value, by: author(node) }));
  }
  return writes;
}
