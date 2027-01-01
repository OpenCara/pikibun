import {
  chooseAgentRun, handOnRefusal, handsOn, heldWithin, mayStartAgent, parseNamedAgent, passesOn, validAgentName, workspaceAgentNameRule, type AgentHost, type ListedWorkspaceAgent, type NamedAgent,
} from "../../../../packages/shared/src/workspace-agents.js";
import { randomBytes } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  crossSessionHeader, crossSessionLimits, cut, matchesTerms, messageOutcome, placementRefusals, searchSnippet, searchTerms, sessionsToolActions, sessionsWriteActions,
  type CrossSessionMessage, type CrossSessionSummary, type PlacementHostSummary, type SessionConnections, type SessionSearchResult, type SessionSearchSkipped, type SessionsToolRequest,
  type SessionsToolResult, type SessionsWorkspace,
} from "../../../../packages/shared/src/cross-session.js";
import {
  describedHardware, modelPatternMatches, parsePlacement, placementConditions, placementShortfalls, placementTarget, readDescribedHardware, type HostHardware, type PlacementCandidate,
  type PlacementRequirements,
} from "../../../../packages/shared/src/hardware.js";
import { chooseHost, roomEnough, type RoomHost } from "../../../../packages/shared/src/host-room.js";
import type { MeshBetweenAction, MeshModel } from "../../../../packages/shared/src/mesh.js";
import type { MeshDatabaseAction } from "../../../../packages/shared/src/workspace-database.js";
import { hasPermission } from "../../../../packages/shared/src/policy.js";
import { accessModes, thinkingLevels, type AccessMode, type Permission, type SessionActivity, type SessionView, type SubmitResult, type ThinkingLevel } from "../../../../packages/shared/src/types.js";
import { appendPrivate, writePrivate } from "../private-file.js";
import { RunnerError } from "../protocol.js";
import type { HostedSession } from "./runtime.js";
import { autoPick } from "../../../../packages/shared/src/auto-choice.js";

const FILE = "messages.json";
const UNATTENDED_FILE = "unattended-runs.log";
const UNATTENDED_KEPT = 100_000;
const UNATTENDED_DAYS_MS = 7 * 24 * 3600_000;
const ADMISSION = /^[A-Za-z0-9_-]{43}$/;
const ARCHIVING_FILE = "scheduled-archiving.json";
const ARCHIVING_KEPT = 500;
const STARTED_AWAY_FILE = "started-away.json";
const STARTED_AWAY_KEPT = 10_000;
const BYTES = 8 * 1024 * 1024;
const KEPT = 2000;
const LISTED = 200;
const SWEEP_MS = 3000;
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}(?:\.[A-Za-z0-9_-]{43})?$/;
const BARE_SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const DEVICE = /^[A-Za-z0-9_-]{43}$/;
const MESSAGE = /^[A-Za-z0-9_-]{1,120}$/;
const WORKSPACE = /^[A-Za-z0-9_-]{1,64}$/;
const AWAY_HOSTS = 16;
const BALANCE_WAIT_MS = 5_000;
const BALANCE_LISTED_MS = 30_000;
const PLACED_MS = 60_000;

type ListResult = Extract<SessionsToolResult, { models: unknown }>;
type ListedModel = ListResult["models"][number];

const modelMatches = (pattern: string, model: { provider: string; modelId: string }): boolean =>
  model.modelId === pattern || modelPatternMatches(pattern, { id: `${model.provider}/${model.modelId}`, provider: model.provider, modelId: model.modelId });

function checkedPlacement(value: unknown): PlacementRequirements {
  const given = value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([key, item]) => !(["hosts", "avoid", "models"].includes(key) && Array.isArray(item) && !item.length))) : value;
  try { return parsePlacement(given); }
  catch (error) { throw new RunnerError(400, error instanceof Error ? error.message : "placement is an object of conditions"); }
}

const chooses = (placement: PlacementRequirements | undefined): placement is PlacementRequirements => placement !== undefined && !placement.hosts?.length;

const balances = ({ avoid, ...conditions }: PlacementRequirements, self: string): boolean => !avoid?.includes(self) && Object.values(conditions).every(value => value === undefined);

function inTime<T>(work: Promise<T>, ms: number | undefined): Promise<T> {
  if (ms === undefined) return work;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new RunnerError(504, "It didn't answer soon enough to be chosen")); }, ms);
    work.then(resolve, reject).finally(() => { clearTimeout(timer); });
  });
}

function candidate(host: { gpu?: unknown; hardware?: unknown }): PlacementCandidate {
  const hardware = readDescribedHardware(host.hardware);
  return hardware && typeof host.gpu === "boolean" ? { gpu: host.gpu, hardware } : {};
}

function fairly<T>(groups: T[][][], limit: number): T[] {
  const taken: T[] = [];
  for (const lists of groups) {
    const queues = lists.map(items => [...items]);
    while (taken.length < limit && queues.some(queue => queue.length)) {
      for (const queue of queues) if (queue.length && taken.length < limit) taken.push(queue.shift()!);
    }
  }
  return taken;
}

interface Kept extends CrossSessionMessage {
  workspace: string;
  chain: string[];
  call?: string;
  readOnly?: true;
  from?: string;
  away?: string;
  sentIn?: string;
}

export function splitSession(id: string): { session: string; host?: string } {
  const at = id.lastIndexOf(".");
  return at > 0 && DEVICE.test(id.slice(at + 1)) ? { session: id.slice(0, at), host: id.slice(at + 1) } : { session: id };
}

const globalId = (id: string, host: string): string => (splitSession(id).host ? id : `${id}.${host}`);

function localId(id: string, self: string): string {
  const split = splitSession(id);
  return split.host === self ? split.session : id;
}

type ChosenModel = { provider: string; modelId: string; thinkingLevel?: ThinkingLevel };

interface Origin {
  id: string;
  title: string;
  workspace: string;
  local?: HostedSession;
  host?: string;
  model?: ChosenModel;
  sandboxed: boolean;
  admission?: string;
  fromWorkspace?: string;
}

interface Chain { hops: number; sessions: string[]; person: boolean; readOnly: boolean; toParent?: true }

export interface AwayHost { device: string; name: string }

export interface AskingSession { workspace: string; session: string; title: string }

export interface BetweenAcross {
  reach(workspace: string, person: string): Promise<{ hosts: AwayHost[]; refusal?: string }>;
  ask(device: string, person: string, workspace: string, action: MeshBetweenAction, body: Record<string, unknown>): Promise<unknown>;
}

const carried = ["targetSessionId", "message", "access", "notify", "title", "agent", "agentDigest", "modelId", "thinkingLevel", "placement", "hostEnvironment", "messageId", "limit", "query"] as const;

export interface BetweenSession {
  title: string;
  archived: boolean;
  parent?: string;
  activity?: SessionActivity;
}

export interface BetweenHost {
  readonly device: string;
  now(): number;
  listed(workspace: string): Promise<HostedSession[]>;
  all(): Promise<HostedSession[]>;
  workspaces(person: string): Promise<{ id: string; name: string }[]>;
  reads?(person: string): Promise<{ id: string; name: string }[]>;
  session(id: string): Promise<HostedSession | undefined>;
  workspace(session: HostedSession): Promise<string | undefined>;
  permissions(person: string, session: HostedSession): Promise<Permission[]>;
  kept(session: HostedSession): Promise<BetweenSession>;
  view(session: HostedSession, writes: boolean): Promise<SessionView>;
  submit(session: HostedSession, person: string, mode: "ask" | "submit", input: { content: string; requestId: string; options?: { access?: AccessMode; thinkingLevel?: ThinkingLevel }; unattended?: true }): Promise<SubmitResult>;
  stop(session: HostedSession, person: string): Promise<number>;
  archive(session: HostedSession, person: string): Promise<void>;
  start(origin: { id: string; workspace: string; title?: string }, person: string,
    input: { title: string; model: { provider: string; modelId: string }; agent?: NamedAgent; regular?: true; sandboxed?: true; onHost?: "asked" | "inherited"; fromWorkspace?: string }): Promise<HostedSession>;
  reached?(person: string, workspace: string, action: string, from: AskingSession, session?: HostedSession): Promise<void>;
  sandboxed(session: HostedSession | null): Promise<boolean | undefined>;
  unattended(admission: string): Promise<boolean>;
  models(): Promise<MeshModel[]>;
  childModels(session: { workspace: string }): Promise<boolean>;
  agents?(workspace: string): Promise<ListedWorkspaceAgent[]>;
  takes(workspace: string, person: string): Promise<boolean>;
  autoModels?(workspace: string, person: string): Promise<MeshModel[] | undefined>;
  name(person: string): Promise<string | undefined>;
  admission(session: string, person: string, requestId: string): string;
  host(): Promise<{ name: string; owner: string; sandboxed: boolean; hardware?: HostHardware; gpu?: boolean }>;
  descriptions?(workspace: string): Promise<ReadonlyMap<string, string>>;
  ownHosts?(person: string): Promise<ReadonlySet<string>>;
  report(context: string, error: unknown): void;
  across?: BetweenAcross;
  database?(session: HostedSession, person: string, action: MeshDatabaseAction, body: Record<string, unknown>): Promise<unknown>;
}

function kept(value: unknown): Kept | undefined {
  const input = value as Record<string, unknown> | null;
  const text = (item: unknown, pattern: RegExp) => typeof item === "string" && pattern.test(item);
  if (!input || typeof input !== "object" || Array.isArray(input) || !text(input.id, MESSAGE) || !["ask", "send", "create", "notify"].includes(input.kind as string)
    || !text(input.originSessionId, SESSION) || !text(input.targetSessionId, SESSION) || typeof input.actorId !== "string" || !input.actorId || input.actorId.length > 200
    || typeof input.submissionId !== "string" || input.submissionId.length > 200 || typeof input.conversationId !== "string" || input.conversationId.length > 200
    || !Number.isSafeInteger(input.hops) || (input.hops as number) < 1 || (input.hops as number) > 16 || typeof input.workspace !== "string" || input.workspace.length > 64
    || !Array.isArray(input.chain) || input.chain.length > 16 || input.chain.some(item => !text(item, SESSION))
    || typeof input.createdAt !== "string" || input.createdAt.length > 40 || !Number.isFinite(Date.parse(input.createdAt))) return undefined;
  return {
    id: input.id as string, kind: input.kind as Kept["kind"], originSessionId: input.originSessionId as string, targetSessionId: input.targetSessionId as string, actorId: input.actorId,
    submissionId: input.submissionId, conversationId: input.conversationId, hops: input.hops as number, workspace: input.workspace, chain: input.chain as string[], createdAt: input.createdAt,
    ...(input.access === "read" || input.access === "auto" ? { access: input.access } : {}),
    ...(["pending", "delivered", "failed", "expired"].includes(input.notify as string) ? { notify: input.notify as NonNullable<Kept["notify"]> } : {}),
    ...(typeof input.notifyError === "string" ? { notifyError: input.notifyError.slice(0, 300) } : {}), ...(text(input.replyTo, MESSAGE) ? { replyTo: input.replyTo as string } : {}),
    ...(typeof input.call === "string" && input.call.length <= 200 ? { call: input.call } : {}), ...(input.readOnly === true ? { readOnly: true as const } : {}),
    ...(text(input.from, DEVICE) ? { from: input.from as string } : {}), ...(text(input.away, DEVICE) ? { away: input.away as string } : {}),
    ...(text(input.sentIn, ADMISSION) ? { sentIn: input.sentIn as string } : {}),
  };
}

function shown(message: Kept): CrossSessionMessage {
  const { workspace: _workspace, chain: _chain, call: _call, readOnly: _readOnly, from: _from, away: _away, sentIn: _sentIn, ...rest } = message;
  return rest;
}

function notificationText(message: Pick<Kept, "kind">, outcome: { status: string; failed?: boolean; reply?: string }): string {
  return `Its ${message.kind === "ask" ? "side ask" : "message"} ended: ${outcome.status}${outcome.failed ? " (its model request failed)" : ""}.`
    + (outcome.reply ? `\n\nIts reply:\n\n${outcome.reply}` : "\n\nIt left no reply.");
}

function qualified(result: unknown, away: string, self: string): SessionsToolResult {
  const id = (value: unknown) => (typeof value === "string" ? localId(globalId(value, away), self) : value);
  const summary = (value: unknown) => {
    if (!value || typeof value !== "object") return value;
    const { self: _self, ...rest } = value as CrossSessionSummary;
    return { ...rest, id: id(rest.id), ...(rest.parentSessionId ? { parentSessionId: id(rest.parentSessionId) } : {}), host: away };
  };
  const message = (value: unknown) => (value && typeof value === "object"
    ? { ...value as CrossSessionMessage, originSessionId: id((value as CrossSessionMessage).originSessionId), targetSessionId: id((value as CrossSessionMessage).targetSessionId) } : value);
  const input = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...input };
  if (Array.isArray(input.sessions)) out.sessions = input.sessions.map(summary);
  if (input.session) out.session = summary(input.session);
  if (input.message) out.message = message(input.message);
  if (Array.isArray(input.results)) out.results = input.results.map(item => ({ ...(item as object), session: summary((item as { session?: unknown }).session) }));
  if (Array.isArray(input.skipped)) out.skipped = input.skipped.map(item => ({ ...(item as object), id: id((item as { id?: unknown }).id) }));
  if (typeof input.archived === "string") out.archived = id(input.archived);
  if (input.models !== undefined) out.models = Array.isArray(input.models) ? input.models.map(item => ({ ...(item as object), host: away })) : [];
  if (input.hosts !== undefined) out.hosts = Array.isArray(input.hosts) ? input.hosts.filter(item => (item as { id?: unknown } | null)?.id === away).slice(0, 1) : [];
  return out as SessionsToolResult;
}

function inWorkspace(result: SessionsToolResult, workspace: string, home: string): SessionsToolResult {
  const input = result as Record<string, unknown>;
  const tag = (value: unknown) => (value && typeof value === "object" ? { ...value as CrossSessionSummary, workspace } : value);
  const out: Record<string, unknown> = { ...input };
  if (Array.isArray(input.workspaces)) {
    out.workspaces = (input.workspaces as SessionsWorkspace[]).map(({ current: _current, ...item }) => ({ ...item, ...(item.id === home ? { current: true as const } : {}) }));
  }
  if (Array.isArray(input.sessions)) out.sessions = input.sessions.map(tag);
  if (input.session) out.session = tag(input.session);
  if (Array.isArray(input.results)) out.results = input.results.map(item => ({ ...(item as object), session: tag((item as { session?: unknown }).session) }));
  return out as SessionsToolResult;
}

type UnattendedState = { runs: Map<string, number>; lines: number; lostUntil?: number };

export class UnattendedRuns {
  readonly #path: string;
  readonly #now: () => number;
  readonly #report: (context: string, error: unknown) => void;
  #state?: Promise<UnattendedState>;
  #turn: Promise<unknown> = Promise.resolve();

  constructor(directory: string, now: () => number = Date.now, report: (context: string, error: unknown) => void = () => {}) {
    this.#path = join(directory, UNATTENDED_FILE);
    this.#now = now;
    this.#report = report;
  }

  #read(): Promise<UnattendedState> {
    const reading = this.#state ??= this.#load();
    reading.catch(() => { if (this.#state === reading) this.#state = undefined; });
    return reading;
  }

  async #load(): Promise<UnattendedState> {
    let text: string;
    try { text = await readFile(this.#path, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { runs: new Map(), lines: 0 };
    }
    const parsed = unattendedLog(text);
    if (parsed && text.length && !text.endsWith("\n")) await this.#compact(parsed);
    if (parsed) return parsed;
    const now = this.#now();
    const aside = `${this.#path}.unreadable-${now}`;
    await rename(this.#path, aside).catch(() => {});
    const lost: UnattendedState = { runs: new Map(), lines: 1, lostUntil: now + UNATTENDED_DAYS_MS };
    await writePrivate(this.#path, `lost ${lost.lostUntil}\n`, "replace");
    this.#report("The record of the runs this host submitted itself couldn't be read, so for a week every run counts as one no person sent", new Error(`Moved aside to ${aside}`));
    return lost;
  }

  add(admission: string): Promise<void> {
    const done = this.#turn.then(() => this.#add(admission), () => this.#add(admission));
    this.#turn = done.catch(() => {});
    return done;
  }

  async #add(admission: string): Promise<void> {
    const state = await this.#read();
    if (state.runs.has(admission)) return;
    const now = this.#now();
    let lines = `${now} ${admission}\n`;
    state.runs.set(admission, now);
    for (const [old, at] of state.runs) {
      if (now - at < UNATTENDED_DAYS_MS && state.runs.size <= UNATTENDED_KEPT) break;
      state.runs.delete(old);
      if (now - at < UNATTENDED_DAYS_MS) {
        state.lostUntil = Math.max(state.lostUntil ?? 0, at + UNATTENDED_DAYS_MS);
        lines += `lost ${state.lostUntil}\n`;
      }
    }
    try {
      if (state.lines + 2 > 2 * state.runs.size + 1000) return await this.#compact(state);
      await appendPrivate(this.#path, lines);
      state.lines += lines.split("\n").length - 1;
    } catch (error) {
      state.runs.delete(admission);
      throw error;
    }
  }

  async #compact(state: UnattendedState): Promise<void> {
    const lost = state.lostUntil !== undefined && state.lostUntil > this.#now() ? `lost ${state.lostUntil}\n` : "";
    await writePrivate(this.#path, `${lost}${[...state.runs].map(([run, at]) => `${at} ${run}\n`).join("")}`, "replace");
    state.lines = state.runs.size + (lost ? 1 : 0);
  }

  async has(admission: string): Promise<boolean> {
    const state = await this.#read();
    return state.runs.has(admission) || (state.lostUntil !== undefined && this.#now() < state.lostUntil);
  }
}

function unattendedLog(text: string): UnattendedState | undefined {
  const lines = text.split("\n");
  lines.pop();
  const state: UnattendedState = { runs: new Map(), lines: lines.length };
  for (const line of lines) {
    const run = /^(\d{1,15}) ([A-Za-z0-9_-]{43})$/.exec(line);
    if (run) { state.runs.delete(run[2]!); state.runs.set(run[2]!, Number(run[1])); continue; }
    const lost = /^lost (\d{1,15})$/.exec(line);
    if (!lost) return undefined;
    state.lostUntil = Math.max(state.lostUntil ?? 0, Number(lost[1]));
  }
  return state;
}

export function recordingUnattended(host: Omit<BetweenHost, "unattended">, runs: UnattendedRuns): BetweenHost {
  return {
    ...host,
    unattended: admission => runs.has(admission),
    submit: async (session, person, mode, input) => {
      if (mode !== "submit") return host.submit(session, person, mode, input);
      await runs.add(host.admission(session.id, person, input.requestId));
      return host.submit(session, person, mode, { ...input, unattended: true });
    },
  };
}

const SANDBOX_REQUIRED = (action: "ask" | "send") => "This session runs in a sandbox, and that session runs without one (directly on its host, or on a host that runs sessions without one), "
  + `so its agent doesn't ${action === "ask" ? "ask" : "message"} that session from a message that came from another session or a scheduled run, unless this session started it. `
  + "Only a message a person sent in this session reaches it: tell the person what you would send, so they ask for it in a message of their own or send it themselves, or work with a session that runs in a sandbox.";

export class SessionsBetween {
  readonly #path: string;
  readonly #sending = new Map<string, number>();
  #messages?: Kept[];
  #turn: Promise<unknown> = Promise.resolve();
  #sweep?: NodeJS.Timeout;
  #sweeping = false;
  #closed = false;

  constructor(directory: string, private readonly host: BetweenHost) {
    this.#path = join(directory, FILE);
  }

  async #read(): Promise<Kept[]> {
    if (this.#messages) return this.#messages;
    let text = "";
    try { text = await readFile(this.#path, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    let listed: unknown[] = [];
    if (text && text.length <= BYTES) {
      try {
        const value = JSON.parse(text) as { version?: unknown; messages?: unknown };
        if (value?.version === 1 && Array.isArray(value.messages)) listed = value.messages;
      } catch { listed = []; }
    }
    this.#messages = listed.flatMap(item => kept(item) ?? []).slice(-KEPT);
    return this.#messages;
  }

  #serial<T>(work: (messages: Kept[]) => Promise<T>): Promise<T> {
    const done = this.#turn.then(async () => work(await this.#read()), async () => work(await this.#read()));
    this.#turn = done.catch(() => {});
    return done;
  }

  async #write(messages: Kept[]): Promise<void> {
    const pending = messages.filter(item => item.notify === "pending");
    const rest = messages.filter(item => item.notify !== "pending").slice(-Math.max(0, KEPT - pending.length));
    const kept = [...rest, ...pending].sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0));
    await writePrivate(this.#path, JSON.stringify({ version: 1, messages: kept }), "replace");
    this.#messages = kept;
  }

  async start(): Promise<void> {
    for (const key of [...await this.#archivingNow()]) {
      const [id, person] = key.split("\0") as [string, string];
      const session = await this.host.session(id).catch(() => null);
      if (session === null) continue;
      const view = session ? await this.host.view(session, false).catch(() => undefined) : undefined;
      if (session && (!view || view.busy || view.entries.some(entry => entry.role === "assistant"))) continue;
      await this.#keepArchiving(held => held.delete(key));
      if (session) await this.host.archive(session, person).catch(error => this.host.report("Archiving a scheduled session whose message wasn't taken before a restart failed", error));
    }
    if ((await this.#read()).some(item => item.notify === "pending") || (await this.#archivingNow()).size) this.#watch();
  }

  #watch(): void {
    if (this.#sweep || this.#closed) return;
    this.#sweep = setInterval(() => { void this.notifications().catch(error => this.host.report("Messages between sessions: telling a session of an answer failed", error)); }, SWEEP_MS);
    this.#sweep.unref();
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#sweep) clearInterval(this.#sweep);
    this.#sweep = undefined;
    await this.#turn;
  }

  async #summary(session: HostedSession, permissions: Permission[], self?: string): Promise<CrossSessionSummary> {
    const record = await this.host.kept(session);
    return {
      id: session.id, title: record.title, ownerId: session.owner, status: record.archived ? "archived" : "ready", permissions,
      ...(record.activity && !record.archived ? { activity: record.activity } : {}),
      ...(record.parent ? { parentSessionId: record.parent } : {}), ...(session.id === self ? { self: true as const } : {}), createdAt: session.createdAt,
    };
  }

  async #readable(workspace: string, person: string): Promise<{ session: HostedSession; permissions: Permission[] }[]> {
    const found: { session: HostedSession; permissions: Permission[] }[] = [];
    for (const session of (await this.host.listed(workspace)).sort((left, right) => (left.createdAt < right.createdAt ? 1 : -1))) {
      const permissions = await this.host.permissions(person, session);
      if (hasPermission(permissions, "read")) found.push({ session, permissions });
    }
    return found;
  }

  async #other(origin: Origin, workspace: string, person: string, id: string, permission: Permission, attended: boolean, named?: string): Promise<{ session: HostedSession; permissions: Permission[]; elsewhere?: string }> {
    if (id === origin.id) throw new RunnerError(409, "That is this session itself.");
    const session = BARE_SESSION.test(id) ? await this.host.session(id) : undefined;
    const there = session ? await this.host.workspace(session) : undefined;
    const reached = session !== undefined && (there === workspace || (this.#owners(origin, person) && (attended || (await this.host.kept(session)).parent === origin.id)));
    if (!session || !there || !reached || (named !== undefined && named !== there)) {
      throw new RunnerError(404, "That host has no such session of this workspace. list shows the sessions of every host it reaches, a session on another host with its host after a dot: name it as list does"
        + " (and, for one of another workspace of the session's owner on another host, its workspace too).");
    }
    const permissions = await this.host.permissions(person, session);
    if (!hasPermission(permissions, "read")) throw new RunnerError(404, "This session's host has no such session of this workspace.");
    if (!hasPermission(permissions, permission)) throw new RunnerError(403, `Session ${permission} permission is required there.`);
    return { session, permissions, ...(there !== workspace && there ? { elsewhere: there } : {}) };
  }

  #owners(origin: Origin, person: string): boolean {
    return origin.local !== undefined && person === origin.local.owner;
  }

  async #readsIn(person: string): Promise<{ id: string; name: string }[]> {
    return this.host.reads ? this.host.reads(person) : this.host.workspaces(person);
  }

  async #scope(origin: Origin, workspace: string, request: SessionsToolRequest, chain: Chain): Promise<string> {
    const named = request.workspace;
    if (named === undefined || named === workspace || request.action === "create") return workspace;
    if (!this.#owners(origin, request.actorId)) {
      throw new RunnerError(403, "Only the session's owner has its agent reach sessions of another workspace, and this message is someone else's: work with this workspace's sessions, or ask the owner.");
    }
    const follows = ["read", "ask", "send", "stop", "archive"].includes(request.action);
    const target = !follows || request.targetSessionId === undefined ? undefined : splitSession(request.targetSessionId);
    if (!chain.person && !(target?.host && await this.#startedThere(origin, target.session, target.host))) {
      throw new RunnerError(403, "Sessions of another workspace are reached only from a message the session's owner sent themselves, not one from another session or a scheduled run "
        + "(but for the sessions this one started there, by their ids). Tell the person what you would look for there, so they ask for it in a message of their own.");
    }
    const found = (await this.#readsIn(request.actorId)).find(item => item.id === named);
    if (!found) throw new RunnerError(404, "This host follows no workspace of yours with that ID: list names the ones it does under workspaces.");
    return found.id;
  }

  async #home(origin: Origin, workspace: string, request: SessionsToolRequest, chain: Chain): Promise<string> {
    const named = request.workspace;
    if (named === undefined || named === workspace) return workspace;
    if (!origin.local || request.actorId !== origin.local.owner) {
      throw new RunnerError(403, "Only the session's owner has its agent start a session in another workspace, and this message is someone else's: start it in this workspace, or ask the owner.");
    }
    if (!chain.person) {
      throw new RunnerError(403, "A session in another workspace starts only from a message the session's owner sent themselves, not one from another session or a scheduled run. "
        + "Tell the person what you would start there, so they ask for it in a message of their own.");
    }
    const hosts = request.placement?.hosts;
    const away = Boolean(hosts?.length) && !hosts!.includes(this.host.device);
    const found = (await (away ? this.#readsIn(request.actorId) : this.host.workspaces(request.actorId))).find(item => item.id === named);
    if (!found) {
      throw new RunnerError(404, away ? "This host follows no workspace of yours with that ID: list names the ones it does under workspaces."
        : "This host starts no session of yours in that workspace: list names the ones it does under workspaces. Another host may: list with that workspace names its hosts, and placement hosts names the one to start it on.");
    }
    return found.id;
  }

  async #chain(origin: HostedSession, request: SessionsToolRequest): Promise<Chain> {
    for (const message of await this.#read()) {
      if (message.targetSessionId !== origin.id || message.actorId !== request.actorId) continue;
      if (this.host.admission(origin.id, request.actorId, `xs:${message.id}`) === request.admissionId) return { hops: message.hops, sessions: message.chain, person: false, readOnly: message.readOnly === true };
    }
    return { hops: 0, sessions: [], person: request.unattended !== true && !await this.host.unattended(request.admissionId), readOnly: false };
  }

  async #keptInSandbox(origin: Origin, chain: Chain, action: "ask" | "send", target: HostedSession): Promise<void> {
    if (chain.person || !origin.sandboxed) return;
    if (await this.host.sandboxed(target) === true) return;
    if ((await this.host.kept(target)).parent === origin.id) return;
    throw new RunnerError(403, SANDBOX_REQUIRED(action));
  }

  async #counted<T>(origin: Origin, send: () => Promise<T>): Promise<T> {
    if (!origin.admission) return send();
    const key = `${origin.id}\n${origin.admission}`;
    const read = await this.#read();
    const sent = (this.#messages ?? read).filter(item => item.originSessionId === origin.id && item.sentIn === origin.admission).length;
    const sending = this.#sending.get(key) ?? 0;
    if (sent + sending >= crossSessionLimits.messagesPerMessage) {
      throw new RunnerError(429, `One message sends at most ${crossSessionLimits.messagesPerMessage} messages to other sessions, and this one has sent them. Reply in this session, or ask a person to continue.`);
    }
    this.#sending.set(key, sending + 1);
    try { return await send(); }
    finally {
      const left = (this.#sending.get(key) ?? 1) - 1;
      if (left > 0) this.#sending.set(key, left); else this.#sending.delete(key);
    }
  }

  async ask(origin: HostedSession, request: SessionsToolRequest): Promise<SessionsToolResult> {
    if (request.sessionId !== origin.id || !(sessionsToolActions as readonly string[]).includes(request.action) || (request.action as string) === "wait") throw new RunnerError(400, "Invalid sessions request");
    const workspace = await this.host.workspace(origin);
    const held = await this.host.permissions(request.actorId, origin);
    const record = await this.host.kept(origin);
    if (!workspace || record.archived || !hasPermission(held, "write")) throw new RunnerError(403, "The requester can no longer write to this session.");
    if (request.agentDigest !== undefined) throw new RunnerError(400, "Invalid sessions request");
    request = this.#checked(request);
    const toParent = (request.action === "ask" || request.action === "send") && record.parent !== undefined
      && localId(request.targetSessionId!, this.host.device) === localId(record.parent, this.host.device);
    const chain: Chain = { ...await this.#chain(origin, request), ...(toParent ? { toParent } : {}) };
    if (sessionsWriteActions.includes(request.action) && chain.readOnly) throw new RunnerError(403, "A Read-only message changes no other session: ask in a message that may act.");
    const from: Origin = { id: origin.id, title: record.title, workspace: origin.workspace, local: origin, sandboxed: await this.host.sandboxed(origin) !== false,
      ...(ADMISSION.test(request.admissionId) ? { admission: request.admissionId } : {}) };
    const self = this.host.device;
    const scope = await this.#scope(from, workspace, request, chain);
    const away = request.targetSessionId === undefined ? undefined : splitSession(request.targetSessionId);
    if (away?.host && away.host !== self) {
      const sent = await this.#away(away.host, from, scope, { ...request, targetSessionId: away.session }, chain);
      if (scope === workspace) return sent;
      await this.#reached(from, request.actorId, scope, request.action, workspace);
      return inWorkspace(sent, scope, workspace);
    }
    const local = away ? { ...request, targetSessionId: away.session } : request;
    const home = request.action === "create" ? await this.#home(from, workspace, request, chain) : workspace;
    const hosts = request.placement?.hosts;
    if (request.action === "create" && request.hostEnvironment === true) {
      if (hosts?.length !== 1) throw new RunnerError(400, "A session directly on a host names that one host in placement hosts, as list returns it.");
    }
    if (request.action === "create" && request.agent !== undefined) return this.#asAgent(from, workspace, home, local, chain, request.agent);
    if (request.action === "create" && chooses(request.placement)) return this.#placed(from, workspace, home, local, chain);
    if (request.action === "create" && hosts?.length && !hosts.includes(self)) {
      if (hosts.length > 1) throw new RunnerError(400, "Name one host in placement hosts for a session on another host, as list returns it.");
      const { hosts: _hosts, avoid: _avoid, ...rest } = request.placement!;
      const forwarded = { ...request, placement: rest };
      if (home === workspace) return this.#away(hosts[0]!, from, workspace, forwarded, chain);
      const agent = handsOn(origin.agent);
      if (agent) throw new RunnerError(403, handOnRefusal(agent, "it starts sessions of another workspace on this host only, where they are held to the same ones: name no other host"));
      return inWorkspace(await this.#away(hosts[0]!, { ...from, fromWorkspace: workspace }, home, forwarded, chain), home, workspace);
    }
    if (request.action === "list" || request.action === "search") {
      const found = await this.#everywhere(request.action, from, scope, local, chain, await this.#perform(from, scope, local, chain));
      if (scope === workspace) return found;
      await this.#reached(from, request.actorId, scope, request.action, workspace);
      return inWorkspace(found, scope, workspace);
    }
    return this.#perform(from, workspace, local, chain, home);
  }

  async #reached(origin: Origin, person: string, there: string | undefined, action: string, workspace: string, session?: HostedSession): Promise<void> {
    if (there !== undefined && there !== workspace) await this.host.reached?.(person, there, action, { workspace, session: origin.id, title: origin.title }, session);
  }

  #checked(request: SessionsToolRequest): SessionsToolRequest {
    const { action } = request;
    const target = request.targetSessionId;
    if (["read", "ask", "send", "stop", "archive"].includes(action) && target === undefined) throw new RunnerError(400, `A ${action} names the other session.`);
    if (target !== undefined && (typeof target !== "string" || !SESSION.test(target))) throw new RunnerError(404, "There is no such session: name it as list does.");
    if (request.workspace !== undefined && (typeof request.workspace !== "string" || !WORKSPACE.test(request.workspace))) {
      throw new RunnerError(404, "There is no such workspace: name it as list does under workspaces.");
    }
    const message = request.message;
    if ((action === "ask" || action === "send") && message === undefined) throw new RunnerError(400, `A ${action} carries a message.`);
    if (message !== undefined && (typeof message !== "string" || !message.trim() || message.length > 50_000)) throw new RunnerError(400, "The message is empty, or longer than 50,000 characters.");
    if (request.access !== undefined && !accessModes.includes(request.access)) throw new RunnerError(400, "Access is read or auto.");
    if (request.notify === true && message === undefined) throw new RunnerError(400, "Only a message is notified about.");
    if (request.agent !== undefined && !validAgentName(request.agent)) throw new RunnerError(400, `An agent's name is ${workspaceAgentNameRule}: name one as list does under agents.`);
    if (request.hostEnvironment !== undefined && typeof request.hostEnvironment !== "boolean") throw new RunnerError(400, "host_environment is true or false.");
    if (request.thinkingLevel !== undefined && (!thinkingLevels.includes(request.thinkingLevel) || message === undefined)) throw new RunnerError(400, "A reasoning level goes with the opening message: send one, or leave thinking out.");
    if (action === "search" && (typeof request.query !== "string" || !searchTerms(request.query).length || request.query.length > crossSessionLimits.queryChars)) {
      throw new RunnerError(400, "A search takes a query: the words to look for.");
    }
    return request.placement === undefined ? request : { ...request, placement: checkedPlacement(request.placement) };
  }

  async #originModel(origin: Origin): Promise<ChosenModel | undefined> {
    if (!origin.local) return origin.model;
    const current = (await this.host.view(origin.local, true).catch(() => undefined))?.agent;
    return current ? { provider: current.provider, modelId: current.modelId, ...(current.thinkingLevel ? { thinkingLevel: current.thinkingLevel } : {}) } : origin.local.model;
  }

  async #away(device: string, origin: Origin, workspace: string, request: SessionsToolRequest, chain: Chain): Promise<SessionsToolResult> {
    const across = this.host.across;
    if (!across) throw new RunnerError(404, "This host reaches no other host's sessions.");
    const agent = handsOn(origin.local?.agent);
    if (passesOn(agent) && request.action === "create" && request.agentDigest === undefined) throw new RunnerError(403, handOnRefusal(agent!, "it starts sessions on this host only, where they are held to the same ones: name no other host"));
    if (agent && request.action === "send" && request.access !== "read" && !await this.#startedThere(origin, request.targetSessionId!, device)) throw new RunnerError(403, handOnRefusal(agent, "it sends a session on another host only what changes nothing: ask it, or send with access read"));
    const reach = await across.reach(workspace, request.actorId);
    if (reach.refusal) throw new RunnerError(403, reach.refusal);
    if (!reach.hosts.some(host => host.device === device)) throw new RunnerError(404, "That isn't a host of this workspace that this host reaches: list names the ones it does.");
    const counted = request.action === "ask" || request.action === "send" || (request.action === "create" && request.message !== undefined);
    return counted ? this.#counted(origin, () => this.#sentAway(device, origin, workspace, request, chain)) : this.#sentAway(device, origin, workspace, request, chain);
  }

  async #startedThere(origin: Origin, target: string, device: string): Promise<boolean> {
    return (await this.#startedAwayNow()).includes(`${origin.id}\0${target}.${device}`);
  }

  #startedAway?: string[];

  async #startedAwayNow(): Promise<string[]> {
    if (this.#startedAway) return this.#startedAway;
    let listed: unknown = [];
    try { listed = (JSON.parse(await readFile(join(dirname(this.#path), STARTED_AWAY_FILE), "utf8")) as { sessions?: unknown }).sessions; }
    catch { listed = []; }
    return this.#startedAway ??= Array.isArray(listed) ? listed.filter((item): item is string => typeof item === "string" && item.length <= 400 && item.includes("\0")).slice(-STARTED_AWAY_KEPT) : [];
  }

  async #keepStartedAway(origin: Origin, session: string): Promise<void> {
    await this.#serial(async () => {
      const sessions = [...await this.#startedAwayNow(), `${origin.id}\0${session}`].slice(-STARTED_AWAY_KEPT);
      this.#startedAway = sessions;
      await writePrivate(join(dirname(this.#path), STARTED_AWAY_FILE), JSON.stringify({ version: 1, sessions }), "replace");
    });
  }

  async #sentAway(device: string, origin: Origin, workspace: string, request: SessionsToolRequest, chain: Chain): Promise<SessionsToolResult> {
    const across = this.host.across!;
    const result = await across.ask(device, request.actorId, workspace, request.action, await this.#carried(origin, request, chain));
    const shown = qualified(result, device, this.host.device);
    const made = request.action === "create" && (origin.fromWorkspace !== undefined || handsOn(origin.local?.agent)) ? (shown as { session?: CrossSessionSummary }).session?.id : undefined;
    if (made !== undefined && SESSION.test(made) && splitSession(made).host === device) {
      await this.#keepStartedAway(origin, made).catch(error => this.host.report("Keeping which session an agent started on another host failed", error));
    }
    const sent = (shown as { message?: CrossSessionMessage }).message;
    if (sent && ["ask", "send", "create"].includes(request.action) && MESSAGE.test(sent.id) && SESSION.test(sent.targetSessionId)) {
      const kept: Kept = {
        ...sent, originSessionId: origin.id, actorId: request.actorId, hops: chain.hops + 1, workspace, chain: [...chain.sessions, origin.id], away: device,
        ...(request.callId ? { call: request.callId } : {}), ...(request.action === "ask" || request.access === "read" ? { readOnly: true as const } : {}),
        ...(origin.admission ? { sentIn: origin.admission } : {}),
      };
      await this.#serial(async messages => this.#write([...messages.filter(item => item.id !== kept.id), kept]));
      if (kept.notify === "pending") this.#watch();
    }
    return shown;
  }

  async #carried(origin: Origin, request: SessionsToolRequest, chain: Chain): Promise<Record<string, unknown>> {
    const self = this.host.device;
    const model = request.action === "create" ? await this.#originModel(origin) : undefined;
    const fields = Object.fromEntries(carried.flatMap(name => (request[name] === undefined ? [] : [[name, request[name]]])));
    return {
      origin: { session: origin.id, title: origin.title, ...(model ? { model } : {}), ...(origin.fromWorkspace ? { workspace: origin.fromWorkspace } : {}) }, hops: chain.hops, chain: chain.sessions.map(id => globalId(id, self)),
      ...(chain.readOnly ? { readOnly: true } : {}), sandboxed: origin.sandboxed, ...(chain.person ? { person: true } : {}),
      ...(chain.toParent ? { toParent: true } : {}), call: request.callId, request: fields,
    };
  }

  async #everywhere(action: "list" | "search", origin: Origin, workspace: string, request: SessionsToolRequest, chain: Chain, here: SessionsToolResult, asAgent = false, withinMs?: number): Promise<SessionsToolResult> {
    const across = this.host.across;
    if (!across) return here;
    const held = handsOn(origin.local?.agent);
    const leaves = asAgent || !held || Boolean(held.starts?.length);
    const reach = await across.reach(workspace, request.actorId);
    if (!reach.hosts.length) return here;
    if (reach.refusal) return { ...here, unreached: reach.hosts.map(host => ({ host: host.device, name: host.name, reason: reach.refusal! })) };
    const body = await this.#carried(origin, request, chain);
    const answers = await Promise.all(reach.hosts.slice(0, AWAY_HOSTS).map(host => inTime(across.ask(host.device, request.actorId, workspace, action, body), withinMs)
      .then(result => ({ host, result: qualified(result, host.device, this.host.device) }), (error: unknown) => ({ host, error: error instanceof Error ? error.message : String(error) }))));
    const unreached = [
      ...answers.flatMap(answer => ("error" in answer ? [{ host: answer.host.device, name: answer.host.name, reason: answer.error.slice(0, 300) }] : [])),
      ...reach.hosts.slice(AWAY_HOSTS).map(host => ({ host: host.device, name: host.name, reason: `Not asked: an agent asks at most ${AWAY_HOSTS} other hosts at once` })),
    ];
    const reached = answers.flatMap(answer => ("result" in answer ? [answer.result] : []));
    if (action === "list") {
      const list = here as Extract<SessionsToolResult, { models: unknown }>;
      const others = reached as Extract<SessionsToolResult, { models: unknown }>[];
      const descriptions = await this.host.descriptions?.(workspace);
      const all = [list.sessions, ...others.map(item => item.sessions ?? [])];
      const merged = fairly([all.map(sessions => sessions.filter(item => item.status !== "archived")), all.map(sessions => sessions.filter(item => item.status === "archived"))], LISTED);
      const more = all.reduce((sum, sessions) => sum + sessions.length, 0) - merged.length + (list.more ?? 0) + others.reduce((sum, item) => sum + (item.more ?? 0), 0);
      return {
        ...list,
        sessions: merged,
        ...(more > 0 ? { more } : {}),
        models: [...list.models, ...others.flatMap(item => item.models ?? [])],
        hosts: [...list.hosts ?? [], ...others.flatMap(item => (item.hosts ?? []).map(host => {
          const { load: _load, description: _said, gpu, ...rest } = host as PlacementHostSummary & { load?: unknown };
          const description = descriptions?.get(rest.id);
          return { ...rest, ...(description ? { description } : {}), ...(rest.hardware !== undefined && typeof gpu === "boolean" ? { gpu } : {}), agentMayStart: host.agentMayStart && !reach.refusal && leaves };
        }))],
        ...(unreached.length ? { unreached } : {}),
      };
    }
    const search = here as Extract<SessionsToolResult, { results: unknown }>;
    const others = reached as Extract<SessionsToolResult, { results: unknown }>[];
    const limit = request.limit ?? crossSessionLimits.defaultMatches;
    const results = [...search.results, ...others.flatMap(item => item.results ?? [])];
    const skipped = [...search.skipped ?? [], ...others.flatMap(item => item.skipped ?? [])];
    const more = (search.more ?? 0) + others.reduce((sum, item) => sum + (item.more ?? 0), 0) + Math.max(0, results.length - limit);
    return {
      query: search.query, searched: search.searched + others.reduce((sum, item) => sum + (item.searched ?? 0), 0), results: results.slice(0, limit),
      ...(skipped.length ? { skipped } : {}), ...(more > 0 ? { more } : {}), ...(unreached.length ? { unreached } : {}),
    };
  }

  async across(peer: string, person: string, workspace: string, action: MeshBetweenAction, body: unknown): Promise<unknown> {
    if (action === "notify") return this.#notified(peer, person, body);
    if (action === "schedule-run") return this.runScheduled(person, workspace, body);
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const said = input.origin && typeof input.origin === "object" && !Array.isArray(input.origin) ? input.origin as Record<string, unknown> : {};
    const chainOf = Array.isArray(input.chain) ? input.chain : [];
    if (typeof said.session !== "string" || !BARE_SESSION.test(said.session) || typeof said.title !== "string" || !said.title.trim() || said.title.length > 200
      || !Number.isSafeInteger(input.hops) || (input.hops as number) < 0 || (input.hops as number) > 16 || chainOf.length > 16 || chainOf.some(item => typeof item !== "string" || !SESSION.test(item))
      || (input.call !== undefined && (typeof input.call !== "string" || input.call.length > 200)) || !input.request || typeof input.request !== "object" || Array.isArray(input.request)
      || (input.sandboxed !== undefined && typeof input.sandboxed !== "boolean") || (input.person !== undefined && input.person !== true)
      || (input.toParent !== undefined && input.toParent !== true)
      || (said.workspace !== undefined && (typeof said.workspace !== "string" || !WORKSPACE.test(said.workspace)))) {
      throw new RunnerError(400, "That request from another host isn't one this host takes");
    }
    const sentModel = said.model as Record<string, unknown> | undefined;
    const model = sentModel && typeof sentModel === "object" && typeof sentModel.provider === "string" && typeof sentModel.modelId === "string" && sentModel.provider.length <= 100 && sentModel.modelId.length <= 200
      ? { provider: sentModel.provider, modelId: sentModel.modelId, ...(thinkingLevels.includes(sentModel.thinkingLevel as ThinkingLevel) ? { thinkingLevel: sentModel.thinkingLevel as ThinkingLevel } : {}) } : undefined;
    const origin: Origin = { id: `${said.session}.${peer}`, title: said.title.split("\n")[0]!.slice(0, 200), workspace, host: peer, sandboxed: input.sandboxed !== false, ...(model ? { model } : {}),
      ...(typeof said.workspace === "string" && said.workspace !== workspace ? { fromWorkspace: said.workspace } : {}) };
    const self = this.host.device;
    const chain: Chain = { hops: input.hops as number, sessions: (chainOf as string[]).map(id => localId(id, self)), person: input.person === true, readOnly: input.readOnly === true,
      ...(input.toParent === true && (action === "ask" || action === "send") ? { toParent: true as const } : {}) };
    const fields = input.request as Record<string, unknown>;
    const request = this.#checked({ sessionId: origin.id, actorId: person, admissionId: "", callId: typeof input.call === "string" ? input.call : "", action,
      ...Object.fromEntries(carried.flatMap(name => (fields[name] === undefined ? [] : [[name, fields[name]]]))) } as SessionsToolRequest);
    if ((request.agent !== undefined || request.agentDigest !== undefined) && !parseNamedAgent({ name: request.agent, digest: request.agentDigest })) {
      throw new RunnerError(400, "That request from another host names no agent as this host takes one");
    }
    if (request.targetSessionId !== undefined) {
      const target = splitSession(request.targetSessionId);
      if (target.host && target.host !== self) throw new RunnerError(404, "That session is on another host: ask that host.");
      request.targetSessionId = target.session;
    }
    if (request.placement?.hosts?.some(host => host !== self)) throw new RunnerError(400, "A host starts a session for another host's agent on itself only.");
    if (sessionsWriteActions.includes(action) && chain.readOnly) throw new RunnerError(403, "A Read-only message changes no other session: ask in a message that may act.");
    return this.#perform(origin, workspace, request, chain);
  }

  async #notified(peer: string, person: string, body: unknown): Promise<unknown> {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const target = input.target && typeof input.target === "object" && !Array.isArray(input.target) ? input.target as Record<string, unknown> : {};
    if (typeof input.message !== "string" || !MESSAGE.test(input.message) || typeof target.session !== "string" || !BARE_SESSION.test(target.session) || typeof target.title !== "string"
      || typeof input.status !== "string" || input.status.length > 64 || (input.reply !== undefined && (typeof input.reply !== "string" || input.reply.length > crossSessionLimits.replyChars + 100))) {
      throw new RunnerError(400, "That notification isn't one this host takes");
    }
    const sent = (await this.#read()).find(item => item.id === input.message && item.away === peer && item.actorId === person);
    if (!sent || sent.targetSessionId !== `${target.session}.${peer}`) throw new RunnerError(404, "This host sent that host no such message");
    if (sent.notify !== "pending") return { delivered: false };
    const origin = await this.host.session(sent.originSessionId);
    if (!origin) throw new RunnerError(404, "The session that sent it is no longer on this host");
    if (!hasPermission(await this.host.permissions(person, origin), "write") || (await this.host.kept(origin)).archived) throw new RunnerError(403, "The sender can no longer write to the session that asked");
    if ((await this.host.view(origin, false)).busy) throw new RunnerError(409, "The session that asked is working: try again shortly");
    const id = `${sent.id}-n`;
    const header = crossSessionHeader({ id, kind: "notify", hops: sent.hops + 1 }, { id: sent.targetSessionId, title: target.title.split("\n")[0]!.slice(0, 200) },
      { id: person, login: await this.host.name(person) }, { id: sent.id });
    const outcome = { status: input.status, ...(input.failed === true ? { failed: true } : {}), ...(typeof input.reply === "string" ? { reply: input.reply } : {}) };
    const submitted = await this.host.submit(origin, person, "submit", { content: `${header}\n\n${notificationText(sent, outcome)}`, requestId: `xs:${id}` });
    const told: Kept = {
      id, kind: "notify", originSessionId: sent.targetSessionId, targetSessionId: origin.id, actorId: person, submissionId: submitted.submissionId, conversationId: submitted.conversationId,
      hops: sent.hops + 1, workspace: sent.workspace, chain: sent.chain, replyTo: sent.id, createdAt: new Date(this.host.now()).toISOString(),
    };
    await this.#serial(async messages => this.#write([...messages.map(item => (item.id === sent.id && item.notify === "pending" ? { ...item, notify: "delivered" as const } : item)), told]));
    return { delivered: true };
  }

  #archiving?: Set<string>;

  async #archivingNow(): Promise<Set<string>> {
    if (this.#archiving) return this.#archiving;
    let listed: unknown = [];
    try { listed = (JSON.parse(await readFile(join(dirname(this.#path), ARCHIVING_FILE), "utf8")) as { sessions?: unknown }).sessions; }
    catch { listed = []; }
    this.#archiving = new Set(Array.isArray(listed) ? listed.filter((item): item is string => typeof item === "string" && item.length <= 300 && item.includes("\0")).slice(-ARCHIVING_KEPT) : []);
    return this.#archiving;
  }

  async #keepArchiving(change: (held: Set<string>) => void): Promise<void> {
    const held = await this.#archivingNow();
    change(held);
    await writePrivate(join(dirname(this.#path), ARCHIVING_FILE), JSON.stringify({ version: 1, sessions: [...held].slice(-ARCHIVING_KEPT) }), "replace");
  }

  async runScheduled(person: string, workspace: string, body: unknown): Promise<{ session: string }> {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const schedule = input.schedule && typeof input.schedule === "object" && !Array.isArray(input.schedule) ? input.schedule as Record<string, unknown> : {};
    const model = schedule.model as { provider?: unknown; modelId?: unknown } | undefined;
    if (typeof schedule.id !== "string" || !MESSAGE.test(schedule.id) || typeof schedule.name !== "string" || typeof schedule.content !== "string" || !schedule.content.trim()
      || schedule.content.length > 20_000 || !model || typeof model.provider !== "string" || typeof model.modelId !== "string") {
      throw new RunnerError(400, "That schedule's run isn't one this host takes");
    }
    if (!await this.host.takes(workspace, person)) throw new RunnerError(403, "This host takes no session of the schedule's owner in this workspace: its person hasn't shared it with the workspace");
    if (!(await this.host.models()).some(item => item.provider === model.provider && item.modelId === model.modelId)) throw new RunnerError(404, "This host no longer offers the schedule's model");
    const at = new Date(this.host.now());
    const title = `${schedule.name.split("\n")[0]!.slice(0, 150)} · ${at.toISOString().slice(0, 16).replace("T", " ")}`;
    const started = await this.host.start({ id: "", workspace }, person, { title, model: { provider: model.provider as string, modelId: model.modelId as string } });
    const thinkingLevel = thinkingLevels.includes(schedule.thinkingLevel as ThinkingLevel) ? schedule.thinkingLevel as ThinkingLevel : undefined;
    const options = { ...(schedule.access === "read" ? { access: "read" as const } : {}), ...(thinkingLevel ? { thinkingLevel } : {}) };
    const key = `${started.id}\0${person}`;
    if (schedule.oneShot !== false) await this.#keepArchiving(held => held.add(key));
    try {
      await this.host.submit(started, person, "submit", { content: schedule.content, requestId: `ws:${schedule.id}:${at.getTime()}`, ...(Object.keys(options).length ? { options } : {}) });
    } catch (error) {
      await this.#keepArchiving(held => held.delete(key));
      await this.host.archive(started, person).catch(failed => this.host.report("Archiving a scheduled session whose message wasn't taken failed", failed));
      throw error;
    }
    if (schedule.oneShot !== false) this.#watch();
    return { session: started.id };
  }

  async #archiveDone(): Promise<void> {
    for (const key of [...await this.#archivingNow()]) {
      const [id, person] = key.split("\0") as [string, string];
      const session = await this.host.session(id);
      if (!session) { await this.#keepArchiving(held => held.delete(key)); continue; }
      const view = await this.host.view(session, false).catch(() => undefined);
      if (!view || view.busy || !view.entries.some(entry => entry.role === "assistant")) continue;
      await this.#keepArchiving(held => held.delete(key));
      await this.host.archive(session, person).catch(error => this.host.report("Archiving a scheduled session once its run ended failed", error));
    }
  }

  async #perform(origin: Origin, workspace: string, request: SessionsToolRequest, chain: Chain, home = workspace): Promise<SessionsToolResult> {
    const { action } = request;
    const target = request.targetSessionId;
    const message = request.message;
    if (action === "list") return this.#list(origin, workspace, request.actorId);
    if (action === "read") return this.#readOther(origin, workspace, request.actorId, target!, request.messageId, request.limit ?? crossSessionLimits.defaultEntries, chain.person, request.workspace);
    if (action === "search") return this.#search(origin, workspace, request.actorId, request.query!, request.limit ?? crossSessionLimits.defaultMatches);
    if (action === "ask" || action === "send") {
      const other = await this.#other(origin, workspace, request.actorId, target!, action === "ask" ? "ask" : "write", chain.person, request.workspace);
      await this.#keptInSandbox(origin, chain, action, other.session);
      if (action === "send" && request.access !== "read" && !heldWithin(origin.local?.agent, other.session.agent)
        && !(mayStartAgent(origin.local?.agent, other.session.agent) && (await this.host.kept(other.session)).parent === origin.id)) {
        throw new RunnerError(403, handOnRefusal(origin.local!.agent!, "it has no session with other tools act for it: ask that session, or send with access read"));
      }
      const sent = await this.#counted(origin, () => this.#deliver(origin, other.elsewhere ?? workspace, request, chain, other.session, action, message!, request.access, request.notify === true));
      await this.#reached(origin, request.actorId, other.elsewhere, action, workspace, other.session);
      const record = action === "send" && !chain.toParent ? await this.host.kept(other.session) : undefined;
      return { message: sent, ...(record && record.parent !== origin.id ? { existing: { title: record.title } } : {}) };
    }
    if (action === "create") return this.#create(origin, workspace, request, chain, home);
    const other = await this.#other(origin, workspace, request.actorId, target!, action === "stop" ? "write" : "manage", chain.person, request.workspace);
    if (action === "stop") {
      const stopped = await this.host.stop(other.session, request.actorId);
      await this.#reached(origin, request.actorId, other.elsewhere, action, workspace, other.session);
      return { stopped };
    }
    await this.host.archive(other.session, request.actorId);
    await this.#reached(origin, request.actorId, other.elsewhere, action, workspace, other.session);
    return { archived: other.session.id };
  }

  async #list(origin: Origin, workspace: string, person: string): Promise<SessionsToolResult> {
    const readable = (await this.#readable(workspace, person)).slice(0, LISTED);
    const sessions = await Promise.all(readable.map(item => this.#summary(item.session, item.permissions, origin.id)));
    const models = await this.#models();
    let workspaces: SessionsWorkspace[] = [];
    if (this.#owners(origin, person)) {
      const starting = await this.host.workspaces(person);
      const starts = new Set(starting.map(item => item.id));
      const reads = await this.#readsIn(person);
      workspaces = [...reads, ...starting.filter(item => !reads.some(read => read.id === item.id))]
        .map(item => ({ ...item, ...(item.id === workspace ? { current: true as const } : {}), ...(starts.has(item.id) ? {} : { create: false as const }) }));
    }
    const childModels = await this.host.childModels(origin);
    const held = handsOn(origin.local?.agent);
    const own = held && await this.host.workspace(origin.local!) === workspace;
    const agents = childModels && !origin.host ? (await this.host.agents?.(workspace) ?? []).map(agent => ({ name: agent.name, ...(agent.description ? { description: agent.description } : {}),
      ...(!held || (own && mayStartAgent(held, agent)) ? {} : { create: false as const }) })) : [];
    return {
      sessions, models, childModels, ...(agents.length ? { agents } : {}), ...(held ? { withoutAgent: own && !passesOn(held) ? "regular" as const : "inherited" as const } : {}), ...(workspaces.some(item => !item.current) ? { workspaces } : {}),
      hosts: [await this.#hostEntry(origin, workspace, person)],
    };
  }

  async #models(): Promise<ListedModel[]> {
    return (await this.host.models()).map(model => ({ id: `${model.provider}/${model.modelId}`, name: model.name, provider: model.provider, modelId: model.modelId,
      ...(model.thinkingLevels ? { thinkingLevels: [...model.thinkingLevels] } : {}), host: this.host.device }));
  }

  async #hostEntry(origin: Origin, workspace: string, person: string): Promise<PlacementHostSummary> {
    const host = await this.host.host();
    const kept = await Promise.all((await this.host.all()).map(session => this.host.kept(session)));
    const activeSessions = kept.filter(item => !item.archived && (item.activity === "working" || item.activity === "waiting")).length;
    const description = (await this.host.descriptions?.(workspace))?.get(this.host.device);
    return { id: this.host.device, name: host.name, ...(description ? { description } : {}), owner: host.owner, ...(host.owner === person ? { yours: true as const } : {}), online: true,
      agentMayStart: !origin.host || await this.host.takes(workspace, person), sandbox: host.sandboxed ? "sandbox" : "unsandboxed", activeSessions, ...(this.host.agents ? { agents: true as const } : {}),
      ...(host.hardware ? { gpu: host.gpu === true, hardware: describedHardware(host.hardware) } : {}) };
  }

  async #childModelsAllowed(origin: Origin, request: SessionsToolRequest, workspace: string, home: string): Promise<void> {
    const elsewhere = home !== workspace;
    if ((request.agent !== undefined || request.modelId !== undefined || request.thinkingLevel !== undefined || request.placement?.models?.length) && !await this.host.childModels(elsewhere ? { workspace: home } : origin)) {
      throw new RunnerError(403, placementRefusals.childModels(elsewhere));
    }
  }

  async #hosts(origin: Origin, workspace: string, everywhere: boolean, request: SessionsToolRequest, chain: Chain, asAgent = false, withinMs?: number): Promise<ListResult> {
    const here: ListResult = { sessions: [], models: await this.#models(), childModels: false, hosts: [await this.#hostEntry(origin, workspace, request.actorId)] };
    const asked: SessionsToolRequest = { sessionId: request.sessionId, actorId: request.actorId, admissionId: request.admissionId, callId: request.callId, action: "list" };
    return (everywhere ? await this.#everywhere("list", origin, workspace, asked, chain, here, asAgent, withinMs) : here) as ListResult;
  }

  async #asAgent(origin: Origin, workspace: string, home: string, request: SessionsToolRequest, chain: Chain, name: string): Promise<SessionsToolResult> {
    if (request.modelId !== undefined || request.thinkingLevel !== undefined || request.placement?.models?.length) {
      throw new RunnerError(400, "An agent brings its own model and reasoning level: name the agent and leave out model, thinking and placement models.");
    }
    await this.#childModelsAllowed(origin, request, workspace, home);
    const held = handsOn(origin.local?.agent);
    if (held && home !== workspace) throw new RunnerError(403, handOnRefusal(held, "it starts no agent of another workspace"));
    const agent = (await this.host.agents?.(home) ?? []).find(item => item.name === name);
    if (!agent) throw new RunnerError(404, `${home === workspace ? "This" : "That"} workspace has no agent @${name}, or this host hasn't heard of it yet: list names this workspace's under agents.`);
    if (!mayStartAgent(held, agent)) throw new RunnerError(403, handOnRefusal(held!, `it starts @${name} only once an owner or admin lists @${name} among the agents @${held!.name} may start`));
    const self = this.host.device;
    const { hosts: asked = [], avoid = [], models: _models, ...conditions } = request.placement ?? {};
    const only = asked.includes(self) ? self : asked[0];
    if (only !== undefined && only !== self) {
      if (home !== workspace) throw new RunnerError(400, "An agent of another workspace starts on this session's host only: leave placement hosts out, or leave agent out to start a session on that host.");
      if (asked.length > 1) throw new RunnerError(400, "Name one host in placement hosts for a session on another host, as list returns it.");
    }
    const listed = await this.#hosts(origin, workspace, home === workspace && only !== self, request, chain, true);
    const byName = (left: PlacementHostSummary, right: PlacementHostSummary) => Number(right.id === self) - Number(left.id === self) || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
    const known: (AgentHost & { summary?: PlacementHostSummary })[] = [
      ...[...listed.hosts ?? []].sort(byName).map(host => {
        const short = placementShortfalls(candidate(host), conditions).filter(item => only === undefined || !item.unreported);
        const lacks = only === undefined && avoid.includes(host.id) ? placementRefusals.hostLacks.avoided : only === undefined && origin.sandboxed && host.sandbox !== "sandbox" ? placementRefusals.hostLacks.sandbox
          : short.length ? `doesn't meet placement (${short.map(item => item.text).join(", ")})` : undefined;
        return { device: host.id, name: host.name, state: !host.agentMayStart ? "refuses" as const : host.agents !== true ? "older" as const : "ready" as const,
          models: listed.models.filter(model => model.host === host.id), active: Number.isFinite(host.activeSessions) ? host.activeSessions : Number.POSITIVE_INFINITY, ...(lacks ? { lacks } : {}), summary: host };
      }),
      ...(listed.unreached ?? []).map(host => ({ device: host.host, name: host.name, state: "away" as const, models: [], active: 0 })),
    ];
    const hosts = only === undefined ? known : known.filter(host => host.device === only);
    if (!hosts.length) throw new RunnerError(404, "That isn't a host of this workspace that this host reaches: list names the ones it does.");
    const runs = only === undefined ? agent.runs : agent.runs.filter(run => run.host === undefined || run.host === only);
    const choice = chooseAgentRun({ runs }, hosts);
    if (!("host" in choice)) {
      const lacks = runs.length ? choice.lacks : [`${hosts[0]!.name} isn't among the hosts it runs on`];
      throw new RunnerError(409, `@${name} can't run now: ${lacks.join("; ")}. Its choices are under Workspaces → the workspace → Agents.`);
    }
    const { agent: _agent, placement: _placement, ...rest } = request;
    const forwarded: SessionsToolRequest = { ...rest, agent: name, agentDigest: agent.digest, modelId: `${choice.provider}/${choice.modelId}`,
      ...(choice.thinkingLevel && request.message !== undefined ? { thinkingLevel: choice.thinkingLevel } : {}), ...(Object.keys(conditions).length ? { placement: conditions } : {}) };
    const started = choice.host === self ? await this.#perform(origin, workspace, forwarded, chain, home) : await this.#away(choice.host, origin, workspace, forwarded, chain);
    if (only !== undefined) return started;
    const chosen = hosts.find(host => host.device === choice.host)!;
    const ready = hosts.filter(host => host.state === "ready" && !host.lacks && host.models.some(model => model.provider === choice.provider && model.modelId === choice.modelId));
    return { ...started, placement: { host: { id: chosen.device, name: chosen.name }, conditions: [`agent @${name}`, ...(Object.keys(conditions).length ? [placementTarget(conditions)] : [])].join(", "), activeSessions: chosen.summary!.activeSessions,
      qualified: ready.length, considered: hosts.length } } as SessionsToolResult;
  }

  readonly #listedLately = new Map<string, { at: number; listed: ListResult }>();
  #placedLately: { device: string; at: number; session?: string }[] = [];

  async #candidates(origin: Origin, workspace: string, everywhere: boolean, request: SessionsToolRequest, chain: Chain, balancing: boolean): Promise<ListResult> {
    if (!everywhere) return this.#hosts(origin, workspace, false, request, chain);
    const key = `${workspace}\0${request.actorId}`;
    const held = this.#listedLately.get(key);
    if (balancing && held && this.host.now() - held.at < BALANCE_LISTED_MS) {
      const self = this.host.device;
      const here = await this.#hosts(origin, workspace, false, request, chain);
      return { ...held.listed, models: [...here.models, ...held.listed.models.filter(model => model.host !== self)], hosts: [...here.hosts!, ...held.listed.hosts!.filter(host => host.id !== self)] };
    }
    const listed = await this.#hosts(origin, workspace, true, request, chain, false, balancing ? BALANCE_WAIT_MS : undefined);
    if (!handsOn(origin.local?.agent)) {
      if (this.#listedLately.size >= 64) this.#listedLately.clear();
      this.#listedLately.set(key, { at: this.host.now(), listed });
    }
    return listed;
  }

  async #withPlaced(hosts: readonly PlacementHostSummary[], sessions: readonly CrossSessionSummary[]): Promise<(PlacementHostSummary & RoomHost)[]> {
    const since = this.host.now() - PLACED_MS;
    this.#placedLately = this.#placedLately.filter(item => item.at > since);
    const atWork = new Set(sessions.filter(item => item.activity === "working" || item.activity === "waiting").map(item => item.id));
    for (const item of this.#placedLately) {
      if (item.device !== this.host.device || item.session === undefined) continue;
      const session = await this.host.session(item.session);
      const activity = session && (await this.host.kept(session)).activity;
      if (activity === "working" || activity === "waiting") atWork.add(item.session);
    }
    return hosts.map(host => {
      const hardware = readDescribedHardware(host.hardware);
      const { hardware: _hardware, ...rest } = host;
      return { ...rest, ...(hardware ? { hardware } : {}), activeSessions: (Number.isFinite(host.activeSessions) ? host.activeSessions : 0)
        + this.#placedLately.filter(item => item.device === host.id && (item.session === undefined || !atWork.has(item.session))).length };
    });
  }

  #choosing: Promise<unknown> = Promise.resolve();

  #inTurn<T>(choose: () => Promise<T>): Promise<T> {
    const chosen = this.#choosing.then(choose, choose);
    this.#choosing = chosen.catch(() => undefined);
    return chosen;
  }

  async #placed(origin: Origin, workspace: string, home: string, request: SessionsToolRequest, chain: Chain, asksOthers = false): Promise<SessionsToolResult> {
    const { hosts: _hosts, avoid = [], ...placement } = request.placement!;
    await this.#childModelsAllowed(origin, request, workspace, home);
    const self = this.host.device;
    const balancing = balances(request.placement!, self);
    const offers = request.modelId === undefined || request.modelId === "auto" || (await this.#models()).some(model => `${model.provider}/${model.modelId}` === request.modelId || model.modelId === request.modelId);
    const held = passesOn(origin.local?.agent) !== undefined;
    const stays = balancing && offers && !asksOthers && (held || await (async () => {
      const here = await this.#hosts(origin, workspace, false, request, chain);
      return roomEnough((await this.#withPlaced(here.hosts!, []))[0]!);
    })());
    const listed = await this.#candidates(origin, workspace, home === workspace && !stays, request, chain, balancing);
    const hosts = listed.hosts ?? [];
    const patterns = placement.models;
    const named = request.modelId !== undefined && request.modelId !== "auto" ? request.modelId : undefined;
    const parent = patterns || request.modelId !== undefined ? undefined : await this.#originModel(origin);
    const own: ReadonlySet<string> = parent && await this.host.childModels(home === workspace ? origin : { workspace: home }) ? await this.host.ownHosts?.(request.actorId) ?? new Set() : new Set();
    const exactly = (model: ListedModel) => !parent || (model.provider === parent.provider && model.modelId === parent.modelId);
    const fits = (model: ListedModel) => (patterns ? patterns.some(pattern => modelMatches(pattern, model))
      : named !== undefined ? `${model.provider}/${model.modelId}` === named || model.modelId === named
      : exactly(model) || (model.host !== undefined && own.has(model.host) && model.modelId === parent!.modelId));
    const offered = (host: PlacementHostSummary) => listed.models.filter(model => model.host === host.id);
    const wanted = patterns ? placementRefusals.hostLacks.models : named !== undefined ? placementRefusals.hostLacks.model(named)
      : parent ? placementRefusals.hostLacks.model(`this session's model, ${parent.provider}/${parent.modelId}`) : undefined;
    const unoffered = (host: PlacementHostSummary) => (wanted === undefined || (host.id === self && !patterns && named === undefined) || offered(host).some(fits) ? [] : [wanted]);
    const judged = hosts.map(host => {
      const shortfalls = placementShortfalls(candidate(host), placement);
      const lacks = host.id !== self && passesOn(origin.local?.agent) ? [placementRefusals.hostLacks.held]
        : !host.agentMayStart ? [placementRefusals.hostLacks.sessions]
        : avoid.includes(host.id) ? [placementRefusals.hostLacks.avoided]
        : origin.sandboxed && host.sandbox !== "sandbox" ? [placementRefusals.hostLacks.sandbox]
        : [...unoffered(host), ...shortfalls.map(item => item.text)];
      return { host, shortfalls, lacks };
    });
    const mark = (device: string) => {
      const made: { device: string; at: number; session?: string } = { device, at: this.host.now() };
      this.#placedLately.push(made);
      return made;
    };
    const { qualified, choice, first } = await this.#inTurn(async () => {
      const counted = await this.#withPlaced(hosts, listed.sessions);
      const qualified = counted.filter((_host, index) => !judged[index]!.lacks.length);
      const choice = stays && !held && home === workspace && (!roomEnough(counted[0]!) || judged[0]!.lacks.length) ? "ask" as const : chooseHost(qualified, self, counted);
      return { qualified, choice, first: choice && choice !== "ask" ? mark(choice.host.id) : undefined };
    });
    if (choice === "ask") return this.#placed(origin, workspace, home, request, chain, true);
    if (!choice && balancing) return this.#perform(origin, workspace, { ...request, placement }, chain, home);
    if (!choice) {
      const conditions = placementTarget(request.placement!);
      const unreported = placementConditions.filter(key => placement[key] !== undefined && judged.every(item => item.shortfalls.some(short => short.condition === key && short.unreported)));
      if (unreported.length) {
        const what = [...new Set(judged.flatMap(item => item.shortfalls.filter(short => unreported.includes(short.condition)).map(short => short.unreported!)))];
        throw new RunnerError(409, placementRefusals.unreported(what, placementTarget(Object.fromEntries(unreported.map(key => [key, placement[key]])) as PlacementRequirements)));
      }
      throw new RunnerError(409, placementRefusals.noHost(conditions, judged.map(item => ({ name: item.host.name, lacks: item.lacks })), listed.unreached?.length ?? 0));
    }
    const startOn = async (chosen: PlacementHostSummary, reason: string, placed: { session?: string }): Promise<SessionsToolResult> => {
      const model = patterns?.flatMap(pattern => offered(chosen).filter(item => modelMatches(pattern, item)))[0];
      const alike = parent && chosen.id !== self && !offered(chosen).some(exactly) ? offered(chosen).find(fits) : undefined;
      const thinkingLevel = request.thinkingLevel ?? (alike && request.message !== undefined && parent!.thinkingLevel && alike.thinkingLevels?.includes(parent!.thinkingLevel) ? parent!.thinkingLevel : undefined);
      const forwarded: SessionsToolRequest = { ...request, ...(alike ? { modelId: `${alike.provider}/${alike.modelId}` } : {}), ...(thinkingLevel ? { thinkingLevel } : {}),
        placement: { ...placement, ...(model ? { models: [`${model.provider}/${model.modelId}`] } : {}) } };
      try {
        const started = chosen.id === self ? await this.#perform(origin, workspace, forwarded, chain, home) : await this.#away(chosen.id, origin, workspace, forwarded, chain);
        placed.session = (started as { session?: CrossSessionSummary }).session?.id;
        return { ...started, placement: { host: { id: chosen.id, name: chosen.name }, conditions: placementTarget(request.placement!), activeSessions: hosts.find(host => host.id === chosen.id)!.activeSessions, qualified: qualified.length,
          considered: hosts.length, reason: `${reason}${alike ? `; it runs this session's model as ${alike.provider}/${alike.modelId}` : ""}` } } as SessionsToolResult;
      } catch (error) {
        this.#placedLately = this.#placedLately.filter(item => item !== placed);
        if (chosen.id !== self) this.#listedLately.delete(`${workspace}\0${request.actorId}`);
        throw error;
      }
    };
    const here = qualified.find(host => host.id === self);
    try { return await startOn(choice.host, choice.reason, first!); }
    catch (error) {
      if (!balancing || !here || choice.host.id === self || !(error instanceof RunnerError) || ![403, 404, 409].includes(error.status)) throw error;
      return startOn(here, `${choice.host.name} refused it, so it stays on this session's host`, mark(self));
    }
  }

  #shared(view: SessionView): SessionView["entries"] {
    const shared = new Set(view.conversations.filter(conversation => conversation.mode === "write").map(conversation => conversation.id));
    return view.entries.filter(entry => entry.conversationId === undefined || shared.has(entry.conversationId));
  }

  async #readOther(origin: Origin, workspace: string, person: string, target: string, messageId: string | undefined, limit: number, attended: boolean, named?: string): Promise<SessionsToolResult> {
    const other = await this.#other(origin, workspace, person, target, "read", attended, named);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > crossSessionLimits.readEntries) throw new RunnerError(400, `The limit is 1 to ${crossSessionLimits.readEntries}.`);
    const message = messageId === undefined ? undefined : (await this.#read()).find(item => item.id === messageId && item.originSessionId === origin.id && item.targetSessionId === other.session.id && item.submissionId);
    if (messageId !== undefined && !message) throw new RunnerError(404, "This session sent that session no such message.");
    const view = await this.host.view(other.session, hasPermission(other.permissions, "write"));
    const entries = this.#shared(view).slice(-limit).map(entry => ({
      id: entry.id, role: entry.role, kind: entry.kind, ...(entry.actorId ? { actorId: entry.actorId } : {}), text: cut(entry.text, crossSessionLimits.entryChars), ...(entry.error ? { error: entry.error } : {}),
    }));
    const summary = await this.#summary(other.session, other.permissions);
    await this.#reached(origin, person, other.elsewhere, "read", workspace, other.session);
    return { session: { ...summary, ...(other.elsewhere ? { workspace: other.elsewhere } : {}) }, busy: view.busy, entries,
      ...(message ? { message: shown(message), outcome: messageOutcome(view, message) } : {}) };
  }

  async #search(origin: Origin, workspace: string, person: string, query: string, limit: number): Promise<SessionsToolResult> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > crossSessionLimits.readEntries) throw new RunnerError(400, `The limit is 1 to ${crossSessionLimits.readEntries}.`);
    const terms = searchTerms(query);
    const readable = (await this.#readable(workspace, person)).filter(item => item.session.id !== origin.id);
    const candidates = readable.slice(0, crossSessionLimits.searchedSessions);
    const results: SessionSearchResult[] = [];
    const skipped: SessionSearchSkipped[] = [];
    for (const item of candidates) {
      const summary = await this.#summary(item.session, item.permissions);
      const titleMatch = matchesTerms(summary.title, terms);
      try {
        const view = await this.host.view(item.session, hasPermission(item.permissions, "write"));
        const matches = this.#shared(view).filter(entry => (entry.role === "user" || entry.role === "assistant") && matchesTerms(entry.text, terms))
          .slice(-crossSessionLimits.matchesPerSession).map(entry => ({ entryId: entry.id, role: entry.role, text: searchSnippet(entry.text, terms) }));
        if (matches.length || titleMatch) results.push({ session: summary, ...(titleMatch ? { titleMatch: true as const } : {}), matches });
      } catch {
        if (titleMatch) results.push({ session: summary, titleMatch: true, matches: [] });
        else skipped.push({ id: summary.id, title: summary.title, reason: "unavailable" });
      }
    }
    for (const item of readable.slice(crossSessionLimits.searchedSessions)) {
      const summary = await this.#summary(item.session, item.permissions);
      if (matchesTerms(summary.title, terms)) results.push({ session: summary, titleMatch: true, matches: [] });
    }
    let left = limit;
    const listed: SessionSearchResult[] = [];
    for (const result of results) {
      if (left <= 0) break;
      const matches = result.matches.slice(-left);
      left -= Math.max(1, matches.length);
      listed.push({ ...result, matches });
    }
    const more = results.length - listed.length;
    return { query, searched: candidates.length, results: listed, ...(skipped.length ? { skipped } : {}), ...(more > 0 ? { more } : {}) };
  }

  #sendable(origin: Origin, chain: Pick<Chain, "hops" | "sessions" | "toParent">, target: string | null): void {
    if (chain.hops >= (chain.toParent ? crossSessionLimits.maxParentHops : crossSessionLimits.maxHops)) {
      throw new RunnerError(403, `This message came through ${chain.hops} sessions already, so it sends nothing further. Reply in this session, or ask a person to continue.`);
    }
    if (target !== null && (target === origin.id || (!chain.toParent && chain.sessions.includes(target)))) {
      throw new RunnerError(409, "This message came from that session, directly or through others, so nothing is sent back to it: give your answer as your reply in this session, "
        + "which that session reads, or is notified of where it asked to be.");
    }
  }

  async #deliver(origin: Origin, workspace: string, request: SessionsToolRequest, chain: Pick<Chain, "hops" | "sessions" | "toParent">, target: HostedSession, kind: "ask" | "send" | "create",
    message: string, chosen: AccessMode | undefined, notify: boolean, thinkingLevel?: ThinkingLevel): Promise<CrossSessionMessage> {
    this.#sendable(origin, chain, target.id);
    if ((await this.host.kept(target)).archived) throw new RunnerError(409, "That session is archived: its owner or an admin unarchives it first.");
    const access = chosen === "read" ? "read" as const : undefined;
    const id = randomBytes(12).toString("base64url");
    const hops = chain.hops + 1;
    const content = `${crossSessionHeader({ id, kind, hops }, { id: origin.id, title: origin.title }, { id: request.actorId, login: await this.host.name(request.actorId) })}\n\n${message}`;
    if (kind !== "ask" && (await this.host.view(target, false)).busy) throw new RunnerError(409, "That session is working or waiting on an approval. Read it, or try again once it is done.");
    const options = { ...(access ? { access } : {}), ...(thinkingLevel ? { thinkingLevel } : {}) };
    const result = await this.host.submit(target, request.actorId, kind === "ask" ? "ask" : "submit", { content, requestId: `xs:${id}`, ...(Object.keys(options).length ? { options } : {}) });
    const made: Kept = {
      id, kind, originSessionId: origin.id, targetSessionId: target.id, actorId: request.actorId, submissionId: result.submissionId, conversationId: result.conversationId, hops,
      workspace, chain: [...chain.sessions, origin.id], ...(kind === "ask" ? {} : { access: access ?? "auto" as const }), ...(notify ? { notify: "pending" as const } : {}),
      call: request.callId, ...(access === "read" || kind === "ask" ? { readOnly: true as const } : {}), ...(origin.host ? { from: origin.host } : {}),
      ...(origin.admission ? { sentIn: origin.admission } : {}), createdAt: new Date(this.host.now()).toISOString(),
    };
    await this.#serial(async messages => this.#write([...messages, made]));
    if (notify) this.#watch();
    return shown(made);
  }

  async #create(origin: Origin, workspace: string, request: SessionsToolRequest, chain: Chain, home: string): Promise<SessionsToolResult> {
    const placement = request.placement;
    if (placement?.hosts?.length && !placement.hosts.includes(this.host.device)) {
      throw new RunnerError(403, "Name one host in placement hosts, as list returns it.");
    }
    if (placement?.models?.length && request.modelId !== undefined) throw new RunnerError(400, "Name a model, or models in placement, not both.");
    if (placement && placementConditions.some(key => placement[key] !== undefined)) {
      const host = await this.host.host();
      const lacks = placementShortfalls(host.hardware ? { gpu: host.gpu === true, hardware: describedHardware(host.hardware) } : {}, placement).filter(item => !item.unreported);
      if (lacks.length) throw new RunnerError(409, placementRefusals.noHost(placementTarget(placement), [{ name: host.name, lacks: lacks.map(item => item.text) }]));
    }
    const children = (await Promise.all((await this.host.all()).map(async session => (await this.host.kept(session)).parent === origin.id))).filter(Boolean).length;
    if (children >= crossSessionLimits.children) throw new RunnerError(429, `A session starts at most ${crossSessionLimits.children} sessions.`);
    if (request.message === undefined) return this.#started(origin, workspace, request, chain, home);
    this.#sendable(origin, chain, null);
    return this.#counted(origin, () => this.#started(origin, workspace, request, chain, home));
  }

  async #started(origin: Origin, workspace: string, request: SessionsToolRequest, chain: Chain, home: string): Promise<SessionsToolResult> {
    const placement = request.placement;
    const offered = await this.host.models();
    const elsewhere = home !== workspace;
    const place = elsewhere ? home : origin.local?.workspace ?? workspace;
    const fromWorkspace = elsewhere ? workspace : origin.fromWorkspace;
    let auto: ReturnType<typeof autoPick<MeshModel>> | undefined;
    if (request.modelId === "auto") {
      const pool = this.host.autoModels ? await this.host.autoModels(place, request.actorId) : undefined;
      if (!pool) throw new RunnerError(403, "Auto mode is turned off in this workspace (piki:auto-mode): name a model, as list shows them.");
      auto = autoPick(request.message ?? request.title ?? origin.title, pool);
      if (!auto) throw new RunnerError(409, "None of this host's models is one Auto may choose here: name a model.");
    }
    const matched = placement?.models?.flatMap(pattern => offered.filter(model => modelMatches(pattern, model)))[0];
    const named = auto ? `${auto.model.provider}/${auto.model.modelId}` : request.modelId ?? (matched ? `${matched.provider}/${matched.modelId}` : undefined);
    await this.#childModelsAllowed(origin, request, workspace, home);
    if (placement?.models?.length && request.modelId === undefined && !matched) {
      throw new RunnerError(409, placementRefusals.noHost(placementTarget(placement), [{ name: (await this.host.host()).name, lacks: [placementRefusals.hostLacks.models] }]));
    }
    const current = await this.#originModel(origin);
    const inherited = current && offered.find(model => model.provider === current.provider && model.modelId === current.modelId) ? { provider: current.provider, modelId: current.modelId } : origin.local?.model;
    const model = named === undefined ? inherited : offered.find(item => `${item.provider}/${item.modelId}` === named || item.modelId === named);
    if (!model || !offered.some(item => item.provider === model.provider && item.modelId === model.modelId)) {
      throw new RunnerError(404, named === undefined && origin.host ? "That host doesn't offer this session's model: name one of its models, as list shows them with the host each runs on." : "This host offers no such model. list shows the ones create can use.");
    }
    const title = (request.title ?? cut(`${origin.title} · sub-task`, 190).split("\n")[0]!).trim();
    if (!title || title.length > 200 || /[\x00-\x1f\x7f]/.test(title)) throw new RunnerError(400, "The title is one non-empty line.");
    const thinkingLevel = request.thinkingLevel ?? (request.message !== undefined && named === undefined ? current?.thinkingLevel : undefined);
    const where = request.hostEnvironment === true ? { onHost: "asked" as const }
      : request.hostEnvironment === false || origin.sandboxed ? { sandboxed: true as const }
      : origin.local && chain.person ? { onHost: "inherited" as const } : {};
    const agent = request.agent !== undefined && request.agentDigest !== undefined ? { name: request.agent, digest: request.agentDigest } : undefined;
    const held = agent ? undefined : handsOn(origin.local?.agent);
    const inheritedAgent = elsewhere ? held : passesOn(held);
    const regular = held !== undefined && inheritedAgent === undefined;
    const started = await this.host.start({ id: origin.id, workspace: place, title: origin.title }, request.actorId,
      { title, model: { provider: model.provider, modelId: model.modelId }, ...(agent ? { agent } : {}), ...(regular ? { regular: true as const } : {}), ...where, ...(fromWorkspace ? { fromWorkspace } : {}) });
    const onHost = await this.host.sandboxed(started) === false;
    const permissions = await this.host.permissions(request.actorId, started);
    const sent = request.message === undefined ? undefined
      : await this.#deliver(origin, home, request, chain, started, "create", request.message, request.access, request.notify === true, thinkingLevel);
    return {
      session: { ...await this.#summary(started, permissions), ...(elsewhere ? { workspace: home } : {}) }, model: { id: `${model.provider}/${model.modelId}`, provider: model.provider, modelId: model.modelId, ...(thinkingLevel ? { thinkingLevel } : {}),
        ...(auto ? { auto: { complexity: auto.complexity, reasons: auto.reasons } } : {}) },
      ...(agent ? { agent: { name: agent.name } } : inheritedAgent ? { agent: { name: inheritedAgent.name, inherited: true as const } } : {}),
      ...(onHost ? { hostEnvironment: true as const } : {}), ...(sent ? { message: sent } : {}),
    };
  }

  async notifications(): Promise<number> {
    if (this.#sweeping || this.#closed) return 0;
    this.#sweeping = true;
    let delivered = 0;
    try {
      await this.#archiveDone();
      const pending = (await this.#read()).filter(item => item.notify === "pending").slice(0, 20);
      for (const message of pending) {
        if (this.#closed) break;
        const settle = (notify: NonNullable<Kept["notify"]>, more: Partial<Kept> = {}, extra: Kept[] = []) => this.#serial(async messages =>
          this.#write([...messages.map(item => (item.id === message.id && item.notify === "pending" ? { ...item, notify, ...more } : item)), ...extra]));
        if (this.host.now() - Date.parse(message.createdAt) > crossSessionLimits.notifyHours * 3600_000) { await settle("expired"); continue; }
        if (message.away) continue;
        try {
          const told = await this.#notify(message);
          if (!told) continue;
          await settle("delivered", {}, told === true ? [] : [told]);
          delivered++;
        } catch (error) {
          if (error instanceof RunnerError && (error.status === 409 || error.status >= 500)) continue;
          await settle("failed", { notifyError: (error instanceof Error ? error.message : String(error)).slice(0, 300) });
        }
      }
      if (!(await this.#read()).some(item => item.notify === "pending") && !(await this.#archivingNow()).size && this.#sweep) { clearInterval(this.#sweep); this.#sweep = undefined; }
    } finally { this.#sweeping = false; }
    return delivered;
  }

  async #notify(message: Kept): Promise<Kept | true | undefined> {
    const target = await this.host.session(message.targetSessionId);
    const origin = message.from ? undefined : await this.host.session(message.originSessionId);
    if (!target || (!origin && !message.from)) throw new RunnerError(404, "One of the two sessions is no longer on this host");
    if (!hasPermission(await this.host.permissions(message.actorId, target), "read")) throw new RunnerError(403, "The sender can no longer read that session");
    const outcome = messageOutcome(await this.host.view(target, false), message);
    if (!outcome.done) return undefined;
    if (message.from) {
      if (!this.host.across) throw new RunnerError(404, "This host reaches no other host");
      await this.host.across.ask(message.from, message.actorId, message.workspace, "notify", {
        message: message.id, target: { session: target.id, title: (await this.host.kept(target)).title }, status: outcome.status, ...(outcome.failed ? { failed: true } : {}),
        ...(outcome.reply !== undefined ? { reply: outcome.reply } : {}),
      });
      return true;
    }
    if (!origin) return undefined;
    if (!hasPermission(await this.host.permissions(message.actorId, origin), "write") || (await this.host.kept(origin)).archived) throw new RunnerError(403, "The sender can no longer write to the session that asked");
    if ((await this.host.view(origin, false)).busy) return undefined;
    const id = `${message.id}-n`;
    const header = crossSessionHeader({ id, kind: "notify", hops: message.hops + 1 }, { id: target.id, title: (await this.host.kept(target)).title },
      { id: message.actorId, login: await this.host.name(message.actorId) }, { id: message.id });
    const body = notificationText(message, outcome);
    const submitted = await this.host.submit(origin, message.actorId, "submit", { content: `${header}\n\n${body}`, requestId: `xs:${id}` });
    return {
      id, kind: "notify", originSessionId: target.id, targetSessionId: origin.id, actorId: message.actorId, submissionId: submitted.submissionId, conversationId: submitted.conversationId,
      hops: message.hops + 1, workspace: message.workspace, chain: message.chain, replyTo: message.id, createdAt: new Date(this.host.now()).toISOString(),
    };
  }

  async connections(session: HostedSession, person: string): Promise<SessionConnections> {
    const workspace = await this.host.workspace(session);
    const record = await this.host.kept(session);
    const summaries = new Map<string, CrossSessionSummary | null>();
    const open = async (id: string): Promise<CrossSessionSummary | null> => {
      const away = /^(.+)\.([A-Za-z0-9_-]{43})$/.exec(id);
      if (away && away[2] !== this.host.device) return { id, title: "A session on another host", ownerId: "", status: "ready", permissions: [], createdAt: "" };
      if (away) id = away[1]!;
      if (!summaries.has(id)) {
        const other = await this.host.session(id);
        const there = other ? await this.host.workspace(other) : undefined;
        const permissions = other && there ? await this.host.permissions(person, other) : [];
        summaries.set(id, other && hasPermission(permissions, "read") ? { ...await this.#summary(other, permissions), ...(there !== workspace ? { workspace: there } : {}) } : null);
      }
      return summaries.get(id) ?? null;
    };
    const parent = record.parent ? await open(record.parent) : null;
    const children: CrossSessionSummary[] = [];
    if (workspace) {
      for (const other of (await this.host.all()).sort((left, right) => (left.createdAt < right.createdAt ? 1 : -1))) {
        if (children.length >= 100) break;
        if ((await this.host.kept(other)).parent !== session.id) continue;
        const summary = await open(other.id);
        if (summary) children.push(summary);
      }
    }
    const messages: SessionConnections["messages"] = [];
    for (const message of [...await this.#read()].reverse()) {
      if (messages.length >= 50) break;
      if (message.originSessionId !== session.id && message.targetSessionId !== session.id) continue;
      const other = await open(message.originSessionId === session.id ? message.targetSessionId : message.originSessionId);
      if (other) messages.push({ ...shown(message), otherTitle: other.title });
    }
    return { ...(parent ? { parent } : {}), children, messages };
  }
}
