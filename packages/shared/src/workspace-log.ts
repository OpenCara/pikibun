import { IDENTITY_KEY } from "./identity.js";
import { buildLogGraph, logLimits, OPERATION_ID, type LogEntry } from "./mesh-log.js";
import type { WorkspaceRole } from "./types.js";

export const WORKSPACE_RULES = 1;

export const workspaceLogLimits = {
  name: 100,
  foundingOwners: 64,
  foundingMembers: 5000,
} as const;

export type MemberRole = WorkspaceRole | "none";
export type AppointedRole = Exclude<WorkspaceRole, "owner">;

export interface WorkspaceFounding {
  type: "found";
  kind: "workspace";
  rules: number;
  nonce: string;
  name: string;
  founder: string;
  owners?: string[];
  roles?: Record<string, AppointedRole>;
  predecessor?: { log: string; heads: string[] };
}

export type WorkspaceAction =
  | WorkspaceFounding
  | { type: "role"; member: string; role: MemberRole }
  | { type: "name"; name: string }
  | { type: "succeed"; successor: string };

export type Refusal = "unauthorised" | "overridden" | "founder" | "malformed" | "unsettled";

export interface WorkspaceLogState {
  log: string;
  rules: number;
  name: string;
  founder: string;
  owners: string[];
  roles: Record<string, WorkspaceRole>;
  unconfirmed: Record<string, WorkspaceRole>;
  grants: Record<string, string>;
  successors: string[];
  predecessor?: { log: string; heads: string[] };
  heads: string[];
  waiting: string[];
  refused: { id: string; reason: Refusal }[];
}

export interface WorkspaceJudgement {
  state: WorkspaceLogState;
  counted: Set<string>;
  revisions: number;
  revised: string[];
}

export class UnknownRules extends Error {
  constructor(readonly rules: number) { super(`This workspace follows version ${rules} of the rules, which this Pikibun doesn't know`); }
}

const ROLES: readonly string[] = ["owner", "admin", "collaborator", "member", "viewer", "none"];
const APPOINTED: readonly string[] = ["admin", "collaborator", "member", "viewer"];
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const RANK: Record<MemberRole, number> = { owner: 5, admin: 4, collaborator: 3, member: 2, viewer: 1, none: 0 };
const REVISIONS = 3;

function malformed(): never { throw new Error("Invalid workspace operation"); }

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function exact(input: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  return required.every(key => key in input) && Object.keys(input).every(key => required.includes(key) || optional.includes(key));
}

const identity = (value: unknown): value is string => typeof value === "string" && IDENTITY_KEY.test(value);
const operation = (value: unknown): value is string => typeof value === "string" && OPERATION_ID.test(value);

function workspaceName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= workspaceLogLimits.name && !/[\x00-\x1f\x7f]/.test(value);
}

function parseFounding(input: Record<string, unknown>): WorkspaceFounding {
  if (!exact(input, ["type", "kind", "rules", "nonce", "name", "founder"], ["owners", "roles", "predecessor"]) || input.kind !== "workspace"
    || !Number.isSafeInteger(input.rules) || (input.rules as number) < 1 || typeof input.nonce !== "string" || !NONCE.test(input.nonce)
    || !workspaceName(input.name) || !identity(input.founder)) malformed();
  const founding: WorkspaceFounding = { type: "found", kind: "workspace", rules: input.rules as number, nonce: input.nonce, name: input.name, founder: input.founder };
  const named = new Set([founding.founder]);
  if (input.owners !== undefined) {
    if (!Array.isArray(input.owners) || input.owners.length > workspaceLogLimits.foundingOwners) malformed();
    for (const owner of input.owners as unknown[]) {
      if (!identity(owner) || named.has(owner)) malformed();
      named.add(owner);
    }
    founding.owners = [...input.owners as string[]];
  }
  if (input.roles !== undefined) {
    const roles = record(input.roles);
    if (!roles || Object.keys(roles).length > workspaceLogLimits.foundingMembers) malformed();
    founding.roles = {};
    for (const [member, role] of Object.entries(roles)) {
      if (!identity(member) || named.has(member) || typeof role !== "string" || !APPOINTED.includes(role)) malformed();
      founding.roles[member] = role as AppointedRole;
    }
  }
  if (input.predecessor !== undefined) {
    const predecessor = record(input.predecessor);
    if (!predecessor || !exact(predecessor, ["log", "heads"]) || !operation(predecessor.log) || !Array.isArray(predecessor.heads)
      || predecessor.heads.length < 1 || predecessor.heads.length > logLimits.seen) malformed();
    const heads = predecessor.heads as unknown[];
    if (heads.some((head, index) => !operation(head) || (index > 0 && !((heads[index - 1] as string) < head)))) malformed();
    founding.predecessor = { log: predecessor.log, heads: [...heads as string[]] };
  }
  return founding;
}

export function parseWorkspaceAction(value: unknown, founding: boolean): WorkspaceAction {
  const input = record(value);
  if (!input || (input.type === "found") !== founding) malformed();
  if (input.type === "found") return parseFounding(input);
  if (input.type === "role" && exact(input, ["type", "member", "role"]) && identity(input.member) && typeof input.role === "string" && ROLES.includes(input.role)) {
    return { type: "role", member: input.member, role: input.role as MemberRole };
  }
  if (input.type === "name" && exact(input, ["type", "name"]) && workspaceName(input.name)) return { type: "name", name: input.name };
  if (input.type === "succeed" && exact(input, ["type", "successor"]) && operation(input.successor)) return { type: "succeed", successor: input.successor };
  return malformed();
}

type Level = { kind: 0; height: number; tie: string } | { kind: 1 | 2 | 3 };

const ADMIN: Level = { kind: 1 };
const BELOW: Level = { kind: 2 };
const OUT: Level = { kind: 3 };

function seniority(left: Level, right: Level): number {
  if (left.kind !== right.kind) return left.kind - right.kind;
  if (left.kind !== 0 || right.kind !== 0) return 0;
  return left.height - right.height || (left.tie < right.tie ? -1 : left.tie > right.tie ? 1 : 0);
}

const foundingSlot = (place: number): Level => ({ kind: 0, height: 0, tie: String(place).padStart(6, "0") });

interface Verdict { counted: boolean; level: Level; reason?: Refusal }

export function judgeWorkspace(log: string, given: Iterable<LogEntry<WorkspaceAction>>): WorkspaceJudgement {
  const graph = buildLogGraph(log, given);
  const count = graph.entries.length;
  const ids = graph.entries.map(entry => entry.id);
  const actors = graph.entries.map(entry => entry.operation.actor);
  const actions = graph.entries.map(entry => entry.operation.action);
  const founding = actions[0]!;
  if (founding.type !== "found") throw new Error("The log's founding operation is missing");
  if (founding.rules !== WORKSPACE_RULES) throw new UnknownRules(founding.rules);
  const founder = founding.founder;

  const start = new Map<string, { role: WorkspaceRole; level: Level }>([[founder, { role: "owner", level: foundingSlot(0) }]]);
  (founding.owners ?? []).forEach((owner, place) => start.set(owner, { role: "owner", level: foundingSlot(place + 1) }));
  for (const [member, role] of Object.entries(founding.roles ?? {})) start.set(member, { role, level: role === "admin" ? ADMIN : BELOW });

  const changes = new Map<string, number[]>();
  const lowerings = new Map<string, number[]>();
  const names: number[] = [];
  const counted = new Int8Array(count);
  const authority = new Array<Level | undefined>(count);
  const reasons = new Map<number, Refusal>();
  const judged: number[] = [];
  counted[0] = 1;
  authority[0] = foundingSlot(0);

  const refuse = (node: number, reason: Refusal) => { counted[node] = -1; reasons.set(node, reason); };
  const roleOf = (node: number): MemberRole => (actions[node] as { role: MemberRole }).role;
  const levelFor = (role: MemberRole, node: number): Level => role === "owner" ? { kind: 0, height: graph.heights[node]!, tie: ids[node]! }
    : role === "admin" ? ADMIN : role === "none" ? OUT : BELOW;

  const listed = (lists: Map<string, number[]>, member: string, node: number) => {
    const list = lists.get(member);
    if (list) list.push(node); else lists.set(member, [node]);
  };
  for (let node = 1; node < count; node++) {
    const action = actions[node]!;
    if (action.type === "found") { refuse(node, "malformed"); continue; }
    if (action.type === "name") names.push(node);
    if (action.type !== "role" || action.member !== actors[node]) {
      if (action.type === "role") listed(changes, action.member, node);
      judged.push(node);
    } else if (action.member === founder) refuse(node, "founder");
    else if (action.role === "owner") refuse(node, "unauthorised");
    else {
      counted[node] = 1;
      listed(lowerings, action.member, node);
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
  const changesTo = (member: string): number[] => {
    let order = orders.get(member);
    if (!order) {
      order = replay((changes.get(member) ?? []).filter(node => counted[node] === 1), node => RANK[roleOf(node)]);
      orders.set(member, order);
    }
    return order;
  };

  function granted(member: string, within: (node: number) => boolean): { role: MemberRole; level: Level; by: number } {
    const order = changesTo(member);
    for (let place = order.length - 1; place >= 0; place--) {
      const last = order[place]!;
      if (within(last)) return { role: roleOf(last), level: levelFor(roleOf(last), last), by: last };
    }
    return { ...(start.get(member) ?? { role: "none", level: OUT }), by: 0 };
  }

  function acting(member: string, within: (node: number) => boolean): { role: MemberRole; level: Level; granted: MemberRole; by: number } {
    const given = granted(member, within);
    let { role, level } = given;
    for (const node of lowerings.get(member) ?? []) {
      if (counted[node] !== 1 || !within(node) || RANK[roleOf(node)] >= RANK[role] || graph.ancestor(node, given.by)) continue;
      role = roleOf(node);
      level = levelFor(role, node);
    }
    return { role, level, granted: given.role, by: given.by };
  }

  function standing(node: number): { own: Level; level: Level } {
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
    const action = actions[node]!;
    if (action.type === "name") return level.kind <= 1;
    if (action.type === "succeed") return actors[node] === founder;
    if (action.type !== "role" || level.kind > 1 || seniority(level, levelFor(action.role, node)) >= 0) return false;
    return seniority(level, granted(action.member, other => graph.ancestor(other, node)).level) < 0;
  }

  function judge(node: number): Verdict {
    const action = actions[node]!;
    if (action.type === "role" && action.member === founder) return { counted: false, level: OUT, reason: "founder" };
    const { own, level } = standing(node);
    if (allowed(node, level)) return { counted: true, level };
    return { counted: false, level, reason: seniority(own, level) !== 0 && allowed(node, own) ? "overridden" : "unauthorised" };
  }

  const settle = (node: number, verdict: Verdict) => {
    const action = actions[node]!;
    if (action.type === "role") orders.delete(action.member);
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
  const roles: Record<string, WorkspaceRole> = {};
  const unconfirmed: Record<string, WorkspaceRole> = {};
  const grants: Record<string, string> = {};
  const owners: { member: string; level: Level }[] = [];
  for (const member of [...new Set([...start.keys(), ...changes.keys()])].sort()) {
    const now = acting(member, everywhere);
    if (now.role !== "none") roles[member] = now.role;
    if (now.granted !== "none" && RANK[now.granted] > RANK[now.role]) unconfirmed[member] = now.granted;
    if (now.granted !== "none" || now.by !== 0) grants[member] = ids[now.by]!;
    if (now.role === "owner") owners.push({ member, level: now.level });
  }
  const renamed = replay(names.filter(node => counted[node] === 1), () => 0).at(-1);
  const successors = new Set<string>();
  actions.forEach((action, node) => { if (action.type === "succeed" && counted[node] === 1) successors.add(action.successor); });

  return {
    state: {
      log, rules: founding.rules, founder,
      name: renamed === undefined ? founding.name : (actions[renamed] as { name: string }).name,
      owners: owners.sort((left, right) => seniority(left.level, right.level)).map(owner => owner.member),
      roles, unconfirmed, grants,
      successors: [...successors].sort(),
      ...(founding.predecessor ? { predecessor: founding.predecessor } : {}),
      heads: graph.heads, waiting: graph.waiting,
      refused: [...reasons.keys()].sort((left, right) => left - right).map(node => ({ id: ids[node]!, reason: reasons.get(node)! })),
    },
    counted: new Set(ids.filter((_, node) => counted[node] === 1)),
    revisions,
    revised: [...revised].sort((left, right) => left - right).map(node => ids[node]!),
  };
}

export function resolveWorkspace(log: string, entries: Iterable<LogEntry<WorkspaceAction>>): WorkspaceLogState {
  return judgeWorkspace(log, entries).state;
}

export function successorFounding(state: WorkspaceLogState, options: { founder: string; nonce: string; former?: MemberRole }): WorkspaceFounding {
  if (!state.roles[options.founder]) throw new Error("A workspace is handed to one of its members");
  if (state.heads.length > logLimits.seen) throw new Error("The workspace's log has too many open ends to hand over: sign an operation that names them first");
  const handed = options.founder !== state.founder;
  const former = options.former ?? "admin";
  const owners = state.owners.filter(owner => owner !== options.founder && owner !== state.founder);
  if (handed && former === "owner") owners.unshift(state.founder);
  const roles: Record<string, AppointedRole> = {};
  for (const [member, role] of Object.entries(state.roles)) if (role !== "owner" && member !== options.founder) roles[member] = role;
  if (handed && former !== "owner" && former !== "none") roles[state.founder] = former;
  return {
    type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce: options.nonce, name: state.name, founder: options.founder,
    ...(owners.length ? { owners } : {}), ...(Object.keys(roles).length ? { roles } : {}),
    predecessor: { log: state.log, heads: state.heads },
  };
}
