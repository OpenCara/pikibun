import { buildLogGraph, logLimits, OPERATION_ID, type LogEntry, type LogKind } from "./mesh-log.js";
import {
  BELOW, foundingSlot, judgeRanks, latestSettings, MANAGER, settingWrites, parseSettings, seniority, settingAllowed, settingKey, settingValue, UnknownRules,
  type Json, type Level, type Refusal, type Tier, type Vouching,
} from "./log-rules.js";

export { UnknownRules };
export type { Refusal };
import type { WorkspaceRole } from "./types.js";

export const WORKSPACE_RULES = 1;
export const KNOWN_WORKSPACE_RULES: readonly number[] = [1, 2];

export const workspaceQuota = { offers: 512, ownRoles: 32 } as const;

export const PEER_SETTING = "peers.";

export interface SettingAuthor {
  person: string;
  browser?: true;
}

export interface SettingWrite {
  value: Json;
  by: SettingAuthor;
}

export const workspaceLogLimits = {
  name: 100,
  foundingOwners: 64,
  foundingMembers: 5000,
  foundingOffers: 256,
} as const;

export const offerAnswers = ["accepted", "disabled", "disallowed"] as const;
export type OfferAnswer = (typeof offerAnswers)[number];

export interface WorkspaceOffer {
  id: string;
  member: string;
  name: string;
  value: Json;
  answer?: OfferAnswer;
  by?: string;
}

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
  settings?: Record<string, Json>;
  offers?: WorkspaceOffer[];
  predecessor?: { log: string; heads: string[] };
}

export type WorkspaceAction =
  | WorkspaceFounding
  | { type: "role"; member: string; role: MemberRole }
  | { type: "name"; name: string }
  | { type: "setting"; key: string; value: Json }
  | { type: "offer"; name: string; value: Json }
  | { type: "answer"; offer: string; value: OfferAnswer | null }
  | { type: "succeed"; successor: string };

export interface WorkspaceLogState {
  log: string;
  rules: number;
  name: string;
  founder: string;
  owners: string[];
  roles: Record<string, WorkspaceRole>;
  unconfirmed: Record<string, WorkspaceRole>;
  grants: Record<string, string>;
  settings: Record<string, Json>;
  peerWrites?: Record<string, SettingWrite[]>;
  offers: WorkspaceOffer[];
  successors: string[];
  predecessor?: { log: string; heads: string[] };
  heads: string[];
  waiting: string[];
  refused: { id: string; reason: Refusal }[];
}

export interface WorkspaceJudgement {
  state: WorkspaceLogState;
  counted: Set<string>;
  idle: Set<string>;
  revisions: number;
  revised: string[];
}

const ROLES: readonly string[] = ["owner", "admin", "collaborator", "member", "viewer", "none"];
const APPOINTED: readonly string[] = ["admin", "collaborator", "member", "viewer"];
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const RANK: Record<MemberRole, number> = { owner: 5, admin: 4, collaborator: 3, member: 2, viewer: 1, none: 0 };
const TIER: Record<MemberRole, Tier> = { owner: 0, admin: 1, collaborator: 2, member: 2, viewer: 2, none: 3 };

function malformed(): never { throw new Error("Invalid workspace operation"); }

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function exact(input: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  return required.every(key => key in input) && Object.keys(input).every(key => required.includes(key) || optional.includes(key));
}

const identity = (value: unknown): value is string => typeof value === "string" && OPERATION_ID.test(value);
const operation = (value: unknown): value is string => typeof value === "string" && OPERATION_ID.test(value);

function workspaceName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= workspaceLogLimits.name && !/[\x00-\x1f\x7f]/.test(value);
}

const answer = (value: unknown): value is OfferAnswer => typeof value === "string" && (offerAnswers as readonly string[]).includes(value);

function parseOffers(value: unknown): WorkspaceOffer[] | undefined {
  if (!Array.isArray(value) || value.length > workspaceLogLimits.foundingOffers) return undefined;
  const offers: WorkspaceOffer[] = [];
  const named = new Set<string>();
  const ids = new Set<string>();
  for (const item of value as unknown[]) {
    const offer = record(item);
    if (!offer || !exact(offer, ["id", "member", "name", "value"], ["answer", "by"]) || !operation(offer.id) || !identity(offer.member) || !settingKey(offer.name)
      || offer.value === null || !settingValue(offer.value) || (offer.answer !== undefined && !answer(offer.answer))
      || (offer.by !== undefined && (!identity(offer.by) || offer.answer === undefined))) return undefined;
    const key = `${offer.member}\n${offer.name}`;
    if (named.has(key) || ids.has(offer.id)) return undefined;
    named.add(key);
    ids.add(offer.id);
    offers.push({ id: offer.id, member: offer.member, name: offer.name, value: offer.value, ...(offer.answer ? { answer: offer.answer } : {}), ...(offer.by ? { by: offer.by } : {}) });
  }
  return offers;
}

function parseFounding(input: Record<string, unknown>): WorkspaceFounding {
  if (!exact(input, ["type", "kind", "rules", "nonce", "name", "founder"], ["owners", "roles", "settings", "offers", "predecessor"]) || input.kind !== "workspace"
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
  if (input.settings !== undefined) {
    const settings = parseSettings(input.settings);
    if (!settings) malformed();
    founding.settings = settings;
  }
  if (input.offers !== undefined) {
    const offers = parseOffers(input.offers);
    if (!offers) malformed();
    founding.offers = offers;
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
  if (input.type === "setting" && exact(input, ["type", "key", "value"]) && settingKey(input.key) && settingValue(input.value)) return { type: "setting", key: input.key, value: input.value };
  if (input.type === "offer" && exact(input, ["type", "name", "value"]) && settingKey(input.name) && settingValue(input.value)) return { type: "offer", name: input.name, value: input.value };
  if (input.type === "answer" && exact(input, ["type", "offer", "value"]) && operation(input.offer) && (input.value === null || answer(input.value))) {
    return { type: "answer", offer: input.offer, value: input.value };
  }
  if (input.type === "succeed" && exact(input, ["type", "successor"]) && operation(input.successor)) return { type: "succeed", successor: input.successor };
  return malformed();
}

export const workspaceLog: LogKind<WorkspaceAction> = { actor: true, action: parseWorkspaceAction };

export function judgeWorkspace(log: string, given: Iterable<LogEntry<WorkspaceAction>>, vouch: Vouching): WorkspaceJudgement {
  const graph = buildLogGraph(log, given);
  const ids = graph.entries.map(entry => entry.id);
  const actors = graph.entries.map(entry => entry.operation.actor ?? "");
  const actions = graph.entries.map(entry => entry.operation.action);
  const founding = actions[0]!;
  if (founding.type !== "found") throw new Error("The log's founding operation is missing");
  if (!KNOWN_WORKSPACE_RULES.includes(founding.rules)) throw new UnknownRules(founding.rules);
  const founder = founding.founder;

  const start = new Map<string, { role: string; level: Level }>([[founder, { role: "owner", level: foundingSlot(0) }]]);
  (founding.owners ?? []).forEach((owner, place) => start.set(owner, { role: "owner", level: foundingSlot(place + 1) }));
  for (const [member, role] of Object.entries(founding.roles ?? {})) start.set(member, { role, level: role === "admin" ? MANAGER : BELOW });

  const vouches = graph.entries.map((entry, node) => node === 0 ? "device" as const : vouch(actors[node]!, entry.operation.device));
  const vouched = (node: number): boolean => {
    const answer = vouches[node]!;
    if (typeof answer === "string") return answer !== "unknown";
    return answer.kept.some(head => {
      const kept = graph.index(head);
      return kept !== undefined && (kept === node || graph.ancestor(node, kept));
    });
  };
  const limited = vouches.map(answer => answer === "browser" || (typeof answer === "object" && answer.browser === true));
  const upfront = actions.map((action, node): Refusal | undefined => node === 0 ? undefined : action.type === "found" ? "malformed" : !vouched(node) ? "device"
    : limited[node] && action.type === "succeed" ? "browser" : undefined);
  if (founding.rules >= 2) for (const node of overQuota(actors, actions, upfront)) upfront[node] = "quota";

  const judged = judgeRanks(graph, {
    founder, start, actors, out: "none", tiers: TIER, ranks: RANK,
    changes: actions.map(action => action.type === "role" ? { subject: action.member, role: action.role } : undefined),
    refused: upfront,
    limited,
    permits: (node, level) => {
      const action = actions[node]!;
      if (action.type === "name" || action.type === "answer") return level.kind <= 1;
      if (action.type === "offer") return level.kind <= 2;
      if (action.type === "setting") return settingAllowed(action.key, level, 1);
      return action.type === "succeed" && actors[node] === founder;
    },
  });

  const roles: Record<string, WorkspaceRole> = {};
  const unconfirmed: Record<string, WorkspaceRole> = {};
  const grants: Record<string, string> = {};
  const owners: { member: string; level: Level }[] = [];
  for (const member of judged.subjects) {
    const now = judged.acting(member);
    if (now.role !== "none") roles[member] = now.role as WorkspaceRole;
    if (now.granted !== "none" && RANK[now.granted as MemberRole] > RANK[now.role as MemberRole]) unconfirmed[member] = now.granted as WorkspaceRole;
    if (now.granted !== "none" || now.by !== 0) grants[member] = ids[now.by]!;
    if (now.role === "owner") owners.push({ member, level: now.level });
  }
  const names: number[] = [];
  const successors = new Set<string>();
  actions.forEach((action, node) => {
    if (action.type === "name") names.push(node);
    if (action.type === "succeed" && judged.counts(node)) successors.add(action.successor);
  });
  const renamed = judged.replay(names).at(-1);
  const settingOf = (node: number) => {
    const action = actions[node]!;
    return action.type === "setting" ? action : undefined;
  };
  const peerWrites = settingWrites(graph, judged, settingOf, key => key.startsWith(PEER_SETTING),
    (node): SettingAuthor => ({ person: actors[node]!, ...(limited[node] ? { browser: true as const } : {}) }));
  for (const [key, value] of Object.entries(founding.settings ?? {})) {
    if (key.startsWith(PEER_SETTING)) peerWrites[key] = [{ value, by: { person: founder } }, ...peerWrites[key] ?? []];
  }

  const offered = new Map<string, number[]>();
  const answered = new Map<string, number[]>();
  const listed = (lists: Map<string, number[]>, key: string, node: number) => {
    const list = lists.get(key);
    if (list) list.push(node); else lists.set(key, [node]);
  };
  actions.forEach((action, node) => {
    if (!judged.counts(node)) return;
    if (action.type === "offer") listed(offered, `${actors[node]}\n${action.name}`, node);
    if (action.type === "answer") listed(answered, action.offer, node);
  });
  const standing = new Map<string, WorkspaceOffer>();
  for (const offer of founding.offers ?? []) standing.set(`${offer.member}\n${offer.name}`, offer);
  for (const [key, nodes] of offered) {
    const last = judged.replay(nodes).at(-1);
    if (last === undefined) continue;
    const action = actions[last] as { name: string; value: Json };
    if (action.value === null) standing.delete(key);
    else standing.set(key, { id: ids[last]!, member: actors[last]!, name: action.name, value: action.value });
  }
  const offers: WorkspaceOffer[] = [];
  for (const offer of standing.values()) {
    if (!roles[offer.member]) continue;
    const decided = judged.replay(answered.get(offer.id) ?? []).at(-1);
    if (decided === undefined) { offers.push(offer); continue; }
    const value = (actions[decided] as { value: OfferAnswer | null }).value;
    offers.push({ id: offer.id, member: offer.member, name: offer.name, value: offer.value, ...(value ? { answer: value, by: actors[decided]! } : {}) });
  }
  offers.sort((left, right) => (left.member < right.member ? -1 : left.member > right.member ? 1 : left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

  return {
    state: {
      log, rules: founding.rules, founder,
      name: renamed === undefined ? founding.name : (actions[renamed] as { name: string }).name,
      owners: owners.sort((left, right) => seniority(left.level, right.level)).map(owner => owner.member),
      roles, unconfirmed, grants,
      settings: latestSettings(graph, judged, founding.settings, settingOf),
      ...(Object.keys(peerWrites).length ? { peerWrites: Object.fromEntries(Object.entries(peerWrites).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) } : {}),
      offers,
      successors: [...successors].sort(),
      ...(founding.predecessor ? { predecessor: founding.predecessor } : {}),
      heads: graph.heads, waiting: graph.waiting,
      refused: [...judged.reasons.keys()].sort((left, right) => left - right).map(node => ({ id: ids[node]!, reason: judged.reasons.get(node)! })),
    },
    counted: new Set(ids.filter((_, node) => judged.counts(node))),
    idle: new Set(ids.filter((_, node) => judged.idle(node))),
    revisions: judged.revisions,
    revised: judged.revised.map(node => ids[node]!),
  };
}

function overQuota(actors: readonly string[], actions: readonly WorkspaceAction[], upfront: readonly (Refusal | undefined)[]): number[] {
  const used = new Map<string, { offers: number; ownRoles: number }>();
  const over: number[] = [];
  actions.forEach((action, node) => {
    if (node === 0 || upfront[node]) return;
    const actor = actors[node]!;
    const kind = action.type === "offer" ? "offers" : action.type === "role" && action.member === actor ? "ownRoles" : undefined;
    if (!kind) return;
    const counts = used.get(actor) ?? { offers: 0, ownRoles: 0 };
    used.set(actor, counts);
    counts[kind]++;
    if (counts[kind] > workspaceQuota[kind]) over.push(node);
  });
  return over;
}

export function resolveWorkspace(log: string, entries: Iterable<LogEntry<WorkspaceAction>>, vouch: Vouching): WorkspaceLogState {
  return judgeWorkspace(log, entries, vouch).state;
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
  const members = new Set([options.founder, ...owners, ...Object.keys(roles)]);
  const carried = state.offers.filter(offer => members.has(offer.member));
  if (carried.length > workspaceLogLimits.foundingOffers) throw new Error(`A workspace is handed over with at most ${workspaceLogLimits.foundingOffers} offers: withdraw or disallow some first`);
  return {
    type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce: options.nonce, name: state.name, founder: options.founder,
    ...(owners.length ? { owners } : {}), ...(Object.keys(roles).length ? { roles } : {}),
    ...(Object.keys(state.settings).length ? { settings: state.settings } : {}),
    ...(carried.length ? { offers: carried } : {}),
    predecessor: { log: state.log, heads: state.heads },
  };
}
