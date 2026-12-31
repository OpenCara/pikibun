import { handOnRefusal, handsOn } from "../../../../packages/shared/src/workspace-agents.js";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { CronError, isTimeZone, nextCronTime, parseCron } from "../../../../packages/shared/src/cron.js";
import { hasPermission } from "../../../../packages/shared/src/policy.js";
import {
  accessModes, scheduleRunIns, scheduleToolActions, thinkingLevels,
  type AccessMode, type Schedule, type ScheduleModelChoice, type ScheduleRunIn, type ScheduleToolRequest, type ScheduleToolResult, type ThinkingLevel,
} from "../../../../packages/shared/src/types.js";
import type { WorkspaceScheduleRow } from "../../../../packages/shared/src/workspace-database.js";
import { writePrivate } from "../private-file.js";
import { RunnerError } from "../protocol.js";
import type { BetweenHost } from "./between.js";
import type { HostedSession } from "./runtime.js";

const FILE = "schedules.json";
const BYTES = 8 * 1024 * 1024;
const KEPT = 2000;
const SWEEP_MS = 30_000;
const DUE_AT_ONCE = 20;
const OWN_RUNS = 2000;
const ADMISSION = /^[A-Za-z0-9_-]{43}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const FINAL = new Set(["settled", "interrupted", "stopped", "images lost", "refused", "command"]);

export const MAX_SCHEDULES_PER_SESSION = 20;
export const MAX_SCHEDULES_PER_OWNER = 50;
export const MAX_SCHEDULED_SESSIONS = 20;

interface Kept {
  id: string;
  workspace: string;
  session: string | null;
  origin?: string;
  owner: string;
  createdBy: string;
  ownWords?: true;
  name: string;
  cron: string;
  timeZone: string;
  content: string;
  access: "read" | "auto";
  oneShot: boolean;
  model?: string;
  thinkingLevel?: ThinkingLevel;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastSubmissionId: string | null;
  lastSessionId: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

interface Started { session: string; schedule: string; owner: string; workspace: string; submission: string; oneShot: boolean }

interface Store { schedules: Kept[]; started: Started[]; ownRuns: string[] }

export type ScheduleFields = Partial<Record<"name" | "cron" | "timeZone" | "content" | "access" | "runIn" | "oneShot" | "modelId" | "thinkingLevel" | "enabled", unknown>>;
export const scheduleFieldNames: readonly (keyof ScheduleFields)[] = ["name", "cron", "timeZone", "content", "access", "runIn", "oneShot", "modelId", "thinkingLevel", "enabled"];

export type ScheduleWords = "saved" | "asked" | "relayed";

export interface ScheduleListing { schedules: Schedule[]; canManage: boolean; canCreate: boolean; models: ScheduleModelChoice[]; childModels: boolean }

const stamp = (value: unknown): value is string => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
const stampOrNull = (value: unknown): string | null => (stamp(value) ? value : null);

function kept(value: unknown): Kept | undefined {
  const input = value as Record<string, unknown> | null;
  if (!input || typeof input !== "object" || Array.isArray(input) || typeof input.id !== "string" || !ID.test(input.id) || typeof input.workspace !== "string" || input.workspace.length > 64
    || (input.session !== null && (typeof input.session !== "string" || !SESSION.test(input.session))) || (input.origin !== undefined && (typeof input.origin !== "string" || !SESSION.test(input.origin)))
    || typeof input.owner !== "string" || !input.owner || input.owner.length > 200 || typeof input.createdBy !== "string" || input.createdBy.length > 200
    || typeof input.name !== "string" || !input.name || input.name.length > 100 || typeof input.cron !== "string" || input.cron.length > 120 || !isTimeZone(input.timeZone)
    || typeof input.content !== "string" || !input.content || input.content.length > 60_000 || (input.access !== "read" && input.access !== "auto") || typeof input.oneShot !== "boolean"
    || (input.model !== undefined && (typeof input.model !== "string" || input.model.length > 300)) || (input.thinkingLevel !== undefined && !thinkingLevels.includes(input.thinkingLevel as ThinkingLevel))
    || typeof input.enabled !== "boolean" || !stamp(input.createdAt) || !stamp(input.updatedAt)) return undefined;
  try { parseCron(input.cron); } catch { return undefined; }
  return {
    id: input.id, workspace: input.workspace, session: input.session as string | null, ...(input.origin ? { origin: input.origin as string } : {}), owner: input.owner, createdBy: input.createdBy,
    ...(input.ownWords === true ? { ownWords: true as const } : {}), name: input.name, cron: input.cron, timeZone: input.timeZone, content: input.content, access: input.access, oneShot: input.oneShot,
    ...(input.model ? { model: input.model as string } : {}), ...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel as ThinkingLevel } : {}), enabled: input.enabled,
    nextRunAt: input.enabled ? stampOrNull(input.nextRunAt) : null, lastRunAt: stampOrNull(input.lastRunAt),
    lastSubmissionId: typeof input.lastSubmissionId === "string" ? input.lastSubmissionId.slice(0, 200) : null,
    lastSessionId: typeof input.lastSessionId === "string" && SESSION.test(input.lastSessionId) ? input.lastSessionId : null,
    lastError: typeof input.lastError === "string" ? input.lastError.slice(0, 300) : null, createdAt: input.createdAt, updatedAt: input.updatedAt,
  };
}

function started(value: unknown): Started | undefined {
  const input = value as Record<string, unknown> | null;
  if (!input || typeof input !== "object" || typeof input.session !== "string" || !SESSION.test(input.session) || typeof input.schedule !== "string" || !ID.test(input.schedule)
    || typeof input.owner !== "string" || typeof input.workspace !== "string" || typeof input.submission !== "string" || typeof input.oneShot !== "boolean") return undefined;
  return { session: input.session, schedule: input.schedule, owner: input.owner, workspace: input.workspace, submission: input.submission, oneShot: input.oneShot };
}

function runLabel(at: number, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(at)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export class HostSchedules {
  readonly #path: string;
  #store?: Store;
  #turn: Promise<unknown> = Promise.resolve();
  #sweep?: NodeJS.Timeout;
  #sweeping = false;
  #closed = false;

  constructor(directory: string, private readonly host: BetweenHost) {
    this.#path = join(directory, FILE);
  }

  async #read(): Promise<Store> {
    if (this.#store) return this.#store;
    let text = "";
    try { text = await readFile(this.#path, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    let value: { version?: unknown; schedules?: unknown; started?: unknown; ownRuns?: unknown } = {};
    if (text && text.length <= BYTES) { try { value = JSON.parse(text) as typeof value; } catch { value = {}; } }
    const listed = value?.version === 1 && Array.isArray(value.schedules) ? value.schedules : [];
    this.#store = { schedules: listed.flatMap(item => kept(item) ?? []).slice(0, KEPT), started: (Array.isArray(value?.started) ? value.started : []).flatMap(item => started(item) ?? []).slice(-KEPT),
      ownRuns: (Array.isArray(value?.ownRuns) ? value.ownRuns as unknown[] : []).filter((item): item is string => typeof item === "string" && ADMISSION.test(item)).slice(-OWN_RUNS) };
    return this.#store;
  }

  #serial<T>(work: (store: Store) => Promise<T>): Promise<T> {
    const done = this.#turn.then(async () => work(await this.#read()), async () => work(await this.#read()));
    this.#turn = done.catch(() => {});
    return done;
  }

  async #write(store: Store): Promise<void> {
    await writePrivate(this.#path, JSON.stringify({ version: 1, schedules: store.schedules, started: store.started, ownRuns: store.ownRuns }), "replace");
    this.#store = store;
  }

  async start(): Promise<void> {
    await this.#read();
    if (this.#sweep || this.#closed) return;
    this.#sweep = setInterval(() => { void this.runDue().catch(error => this.host.report("Running the schedules that were due failed", error)); }, SWEEP_MS);
    this.#sweep.unref();
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#sweep) clearInterval(this.#sweep);
    this.#sweep = undefined;
    await this.#turn;
  }

  #next(cron: string, timeZone: string, at: number): string | null {
    const next = nextCronTime(cron, timeZone, at);
    return next === null ? null : new Date(next).toISOString();
  }

  async #record(schedule: Kept, person?: string): Promise<Schedule> {
    const origin = schedule.origin ? await this.host.session(schedule.origin) : undefined;
    const name = await this.host.name(schedule.owner);
    return {
      id: schedule.id, workspaceId: schedule.workspace, sessionId: schedule.session, ...(schedule.origin ? { originSessionId: schedule.origin } : {}), ...(origin ? { originOwnerId: origin.owner } : {}),
      ownerId: schedule.owner, ...(name ? { ownerName: name } : {}), name: schedule.name, cron: schedule.cron, timeZone: schedule.timeZone, content: schedule.content, access: schedule.access,
      runIn: schedule.session === null ? "child" : "session", oneShot: schedule.oneShot, ...(schedule.model ? { modelId: schedule.model } : {}),
      ...(schedule.thinkingLevel ? { thinkingLevel: schedule.thinkingLevel } : {}), enabled: schedule.enabled, nextRunAt: schedule.nextRunAt, lastRunAt: schedule.lastRunAt,
      lastSubmissionId: schedule.lastSubmissionId, lastSessionId: schedule.lastSessionId, lastError: schedule.lastError, createdBy: schedule.createdBy, createdAt: schedule.createdAt,
      updatedAt: schedule.updatedAt, ...(person === undefined ? {} : { canManage: schedule.owner === person }),
    };
  }

  async nextFor(session: string): Promise<string | undefined> {
    const times = (await this.#read()).schedules.filter(item => item.session === session && item.enabled && item.nextRunAt).map(item => item.nextRunAt!).sort();
    return times[0];
  }

  async #models(): Promise<ScheduleModelChoice[]> {
    return (await this.host.models()).map(model => ({ id: `${model.provider}/${model.modelId}`, name: model.name, provider: model.provider, modelId: model.modelId,
      ...(model.thinkingLevels ? { thinkingLevels: [...model.thinkingLevels] } : {}), host: this.host.device }));
  }

  async #validModel(session: HostedSession, model: string | undefined, thinkingLevel: ThinkingLevel | undefined, gated: boolean): Promise<void> {
    if (model === undefined && thinkingLevel === undefined) return;
    if (gated && !await this.host.childModels(session)) {
      throw new RunnerError(403, "This workspace runs the sessions agents start on their parent's model and reasoning level. Leave out model and thinking.");
    }
    if (model !== undefined && !(await this.#models()).some(item => item.id === model)) throw new RunnerError(404, "This session's host offers no such model: a schedule's runs start on its host.");
  }

  #fields(input: ScheduleFields): { name?: string; cron?: string; timeZone?: string; content?: string; access?: "read" | "auto"; runIn?: ScheduleRunIn; oneShot?: boolean; model?: string | null;
    thinkingLevel?: ThinkingLevel | null; enabled?: boolean } {
    const refuse = (said: string): never => { throw new RunnerError(400, said); };
    if (Object.keys(input).some(key => !(scheduleFieldNames as readonly string[]).includes(key))) refuse("Unknown schedule field.");
    const text = (value: unknown, name: string, max: number): string => (typeof value === "string" && value.trim() && value.length <= max && !value.includes("\0") ? value : refuse(`${name} is text of at most ${max} characters.`));
    let cron: string | undefined;
    if (input.cron !== undefined) {
      cron = text(input.cron, "cron", 120).trim().replace(/\s+/g, " ");
      try { parseCron(cron); } catch (error) { if (error instanceof CronError) refuse(error.message); throw error; }
    }
    if (input.timeZone !== undefined && !isTimeZone(input.timeZone)) refuse("Choose a time zone such as UTC or Europe/Berlin.");
    if (input.access !== undefined && !accessModes.includes(input.access as AccessMode)) refuse("Access is read or auto.");
    if (input.runIn !== undefined && !scheduleRunIns.includes(input.runIn as ScheduleRunIn)) refuse("Run in is session or child.");
    for (const key of ["oneShot", "enabled"] as const) if (input[key] !== undefined && typeof input[key] !== "boolean") refuse(`${key} is true or false.`);
    if (input.modelId !== undefined && input.modelId !== null && (typeof input.modelId !== "string" || !input.modelId || input.modelId.length > 300)) refuse("modelId is a model's ID, or null.");
    if (input.thinkingLevel !== undefined && input.thinkingLevel !== null && !thinkingLevels.includes(input.thinkingLevel as ThinkingLevel)) refuse(`Thinking is ${thinkingLevels.join(", ")}, or null.`);
    return {
      ...(input.name !== undefined && input.name !== "" ? { name: text(input.name, "name", 100) } : {}), ...(cron !== undefined ? { cron } : {}),
      ...(input.timeZone !== undefined ? { timeZone: input.timeZone as string } : {}), ...(input.content !== undefined ? { content: text(input.content, "content", 60_000) } : {}),
      ...(input.access !== undefined ? { access: input.access === "read" ? "read" as const : "auto" as const } : {}), ...(input.runIn !== undefined ? { runIn: input.runIn as ScheduleRunIn } : {}),
      ...(input.oneShot !== undefined ? { oneShot: input.oneShot as boolean } : {}), ...(input.modelId !== undefined ? { model: input.modelId as string | null } : {}),
      ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel as ThinkingLevel | null } : {}), ...(input.enabled !== undefined ? { enabled: input.enabled as boolean } : {}),
    };
  }

  async #open(session: HostedSession, person: string): Promise<{ workspace: string; owner: boolean; manages: boolean; reads: boolean }> {
    const workspace = await this.host.workspace(session);
    const permissions = await this.host.permissions(person, session);
    const archived = (await this.host.kept(session)).archived;
    return { workspace: workspace ?? "", reads: Boolean(workspace) && hasPermission(permissions, "read"), owner: !archived && session.owner === person && hasPermission(permissions, "write"),
      manages: !archived && hasPermission(permissions, "manage") };
  }

  async listing(session: HostedSession, person: string): Promise<ScheduleListing> {
    const open = await this.#open(session, person);
    if (!open.reads) throw new RunnerError(404, "This host has no such session for you");
    const found = (await this.#read()).schedules.filter(item => item.session === session.id || item.origin === session.id);
    const schedules = await Promise.all(found.map(async item => ({ ...await this.#record(item), canManage: open.manages || (item.owner === person && open.owner) })));
    return { schedules, canManage: open.manages || open.owner, canCreate: open.owner, models: open.owner ? await this.#models() : [], childModels: await this.host.childModels(session) };
  }

  async ownRun(admission: string): Promise<boolean> {
    return (await this.#read()).ownRuns.includes(admission);
  }

  async #submit(schedule: Kept, session: HostedSession, own: boolean, input: Parameters<BetweenHost["submit"]>[3]): Promise<string> {
    if (own && schedule.ownWords) {
      const run = this.host.admission(session.id, schedule.owner, input.requestId);
      await this.#serial(async store => this.#write({ ...store, ownRuns: [...store.ownRuns.filter(item => item !== run), run].slice(-OWN_RUNS) }));
    }
    return (await this.host.submit(session, schedule.owner, "submit", input)).submissionId;
  }

  async create(session: HostedSession, person: string, input: ScheduleFields, gated: boolean, words: ScheduleWords): Promise<Schedule> {
    const open = await this.#open(session, person);
    if (!open.owner) throw new RunnerError(403, "Only the session's owner schedules prompts in it, while it isn't archived.");
    const fields = this.#fields(input);
    if (fields.cron === undefined || fields.content === undefined) throw new RunnerError(400, "A schedule takes a cron expression and the message each run sends.");
    const child = fields.runIn === "child";
    const model = fields.model ?? undefined;
    const thinkingLevel = fields.thinkingLevel ?? undefined;
    if (!child && (model !== undefined || thinkingLevel !== undefined)) {
      throw new RunnerError(400, "A model and reasoning level choose what each run in a new session starts on: run it in a new session, or leave them out.");
    }
    if (child) await this.#validModel(session, model, thinkingLevel, gated);
    const now = this.host.now();
    const at = new Date(now).toISOString();
    const timeZone = fields.timeZone ?? "UTC";
    const enabled = fields.enabled ?? true;
    const made: Kept = {
      id: randomBytes(12).toString("base64url"), workspace: open.workspace, session: child ? null : session.id, ...(child ? { origin: session.id } : {}), owner: person, createdBy: person, ...(words === "relayed" ? {} : { ownWords: true as const }),
      name: fields.name ?? (fields.content.trim().split("\n")[0]!.slice(0, 80) || "Scheduled prompt"), cron: fields.cron, timeZone, content: fields.content, access: fields.access ?? "auto",
      oneShot: fields.oneShot ?? true, ...(model ? { model } : {}), ...(thinkingLevel ? { thinkingLevel } : {}), enabled, nextRunAt: enabled ? this.#next(fields.cron, timeZone, now) : null,
      lastRunAt: null, lastSubmissionId: null, lastSessionId: null, lastError: null, createdAt: at, updatedAt: at,
    };
    if (enabled && made.nextRunAt === null) throw new RunnerError(400, "This schedule never comes round.");
    await this.#serial(async store => {
      if (!child && store.schedules.filter(item => item.session === session.id).length >= MAX_SCHEDULES_PER_SESSION) throw new RunnerError(409, `A session keeps at most ${MAX_SCHEDULES_PER_SESSION} schedules.`);
      if (child && store.schedules.filter(item => item.session === null && item.owner === person && item.workspace === open.workspace).length >= MAX_SCHEDULES_PER_OWNER) {
        throw new RunnerError(409, `Each person keeps at most ${MAX_SCHEDULES_PER_OWNER} schedules that start new sessions in a workspace, on one host.`);
      }
      if (store.schedules.length >= KEPT) throw new RunnerError(409, "This host keeps no more schedules.");
      await this.#write({ ...store, schedules: [...store.schedules, made] });
    });
    return this.#record(made, person);
  }

  async #managed(session: HostedSession, person: string, id: string, changes: boolean): Promise<Kept> {
    const open = await this.#open(session, person);
    const found = ID.test(id) ? (await this.#read()).schedules.find(item => item.id === id && (item.session === session.id || item.origin === session.id)) : undefined;
    if (!open.reads || !found) throw new RunnerError(404, "This session has no such schedule.");
    const owns = found.owner === person && open.owner;
    if (!owns && !(open.manages && !changes)) {
      throw new RunnerError(403, changes ? "Only a schedule's owner changes what it sends and when: an owner or admin of the workspace pauses, resumes or deletes it."
        : "Only a schedule's owner, or an owner or admin of the workspace, does that.");
    }
    return found;
  }

  async update(session: HostedSession, person: string, id: string, input: ScheduleFields, gated: boolean, words: ScheduleWords): Promise<Schedule> {
    const fields = this.#fields(input);
    if (!Object.keys(fields).length) throw new RunnerError(400, "An update changes at least one field.");
    const current = await this.#managed(session, person, id, Object.keys(fields).some(key => key !== "enabled"));
    const next: Kept = { ...current, ...(fields.name !== undefined ? { name: fields.name } : {}), ...(fields.cron !== undefined ? { cron: fields.cron } : {}),
      ...(fields.timeZone !== undefined ? { timeZone: fields.timeZone } : {}), ...(fields.content !== undefined ? { content: fields.content } : {}),
      ...(fields.access !== undefined ? { access: fields.access } : {}), ...(fields.oneShot !== undefined ? { oneShot: fields.oneShot } : {}),
      ...(fields.enabled !== undefined ? { enabled: fields.enabled } : {}), updatedAt: new Date(this.host.now()).toISOString() };
    if (fields.model !== undefined) { if (fields.model === null) delete next.model; else next.model = fields.model; }
    if (fields.thinkingLevel !== undefined) { if (fields.thinkingLevel === null) delete next.thinkingLevel; else next.thinkingLevel = fields.thinkingLevel; }
    const runIn = fields.runIn ?? (current.session === null ? "child" : "session");
    if (runIn === "child" && current.session !== null) { next.origin = current.session; next.session = null; }
    if (runIn === "session" && current.session === null) {
      if (current.origin !== session.id) throw new RunnerError(400, "Only a schedule made in this session can run in it.");
      next.session = session.id;
      delete next.origin;
    }
    const reworded = next.content !== current.content;
    if (words === "relayed") {
      if (reworded || next.access !== current.access || next.session !== current.session) delete next.ownWords;
    } else if (reworded || (words === "saved" && fields.content !== undefined)) next.ownWords = true;
    if (next.session !== null) {
      if ((fields.model !== undefined && fields.model !== null) || (fields.thinkingLevel !== undefined && fields.thinkingLevel !== null)) {
        throw new RunnerError(400, "A model and reasoning level choose what each run in a new session starts on: run it in a new session, or leave them out.");
      }
      delete next.model;
      delete next.thinkingLevel;
    } else if (fields.model !== undefined || fields.thinkingLevel !== undefined || current.session !== null) {
      await this.#validModel(session, next.model, next.thinkingLevel, gated);
    }
    const timing = next.cron !== current.cron || next.timeZone !== current.timeZone || next.enabled !== current.enabled;
    if (timing) next.nextRunAt = next.enabled ? this.#next(next.cron, next.timeZone, this.host.now()) : null;
    if (next.enabled && next.nextRunAt === null) throw new RunnerError(400, "This schedule never comes round.");
    if (timing && next.enabled) next.lastError = null;
    await this.#serial(async store => {
      const held = store.schedules.find(item => item.id === id);
      if (!held || held.updatedAt !== current.updatedAt || held.nextRunAt !== current.nextRunAt) throw new RunnerError(409, "This schedule ran or changed meanwhile. Reload it and try again.");
      if (next.session !== null && current.session === null && store.schedules.filter(item => item.session === next.session).length >= MAX_SCHEDULES_PER_SESSION) {
        throw new RunnerError(409, `A session keeps at most ${MAX_SCHEDULES_PER_SESSION} schedules.`);
      }
      await this.#write({ ...store, schedules: store.schedules.map(item => (item.id === id ? next : item)) });
    });
    return this.#record(next, person);
  }

  async remove(session: HostedSession, person: string, id: string): Promise<string> {
    const current = await this.#managed(session, person, id, false);
    await this.#serial(async store => this.#write({ ...store, schedules: store.schedules.filter(item => item.id !== current.id) }));
    return current.id;
  }

  async runNow(session: HostedSession, person: string, id: string): Promise<{ submissionId: string; startedSessionId?: string }> {
    const current = await this.#managed(session, person, id, false);
    const at = this.host.now();
    const sent = await this.#send(current, at, person === current.owner);
    await this.#serial(async store => this.#write({
      ...store,
      schedules: store.schedules.map(item => (item.id === current.id ? { ...item, lastRunAt: new Date(at).toISOString(), lastSubmissionId: sent.submissionId, lastSessionId: sent.startedSessionId ?? null, lastError: sent.fallback ?? null } : item)),
      started: sent.startedSessionId ? [...store.started, { session: sent.startedSessionId, schedule: current.id, owner: current.owner, workspace: current.workspace, submission: sent.submissionId, oneShot: current.oneShot }] : store.started,
    }));
    return { submissionId: sent.submissionId, ...(sent.startedSessionId ? { startedSessionId: sent.startedSessionId } : {}) };
  }

  async tool(session: HostedSession, request: ScheduleToolRequest): Promise<ScheduleToolResult> {
    if (request.sessionId !== session.id || !scheduleToolActions.includes(request.action)) throw new RunnerError(400, "Invalid schedule request");
    const person = request.actorId;
    const open = await this.#open(session, person);
    if (!open.owner) throw new RunnerError(403, session.owner === person ? "The requester can no longer write to this session." : "Only the session owner's messages schedule prompts.");
    const { action, scheduleId } = request;
    if ((action === "update" || action === "delete") !== (scheduleId !== undefined)) throw new RunnerError(400, scheduleId === undefined ? `Name the schedule to ${action} by its id.` : `A ${action} names no schedule.`);
    const inWorkspace = request.runIn === "workspace";
    const fields: ScheduleFields = Object.fromEntries(scheduleFieldNames.filter(key => request[key] !== undefined && !(key === "runIn" && inWorkspace)).map(key => [key, request[key]]));
    if ((action === "list" || action === "delete") && Object.keys(fields).length) throw new RunnerError(400, `A ${action} takes no schedule fields.`);
    if (action === "list") {
      const found = (await this.#read()).schedules.filter(item => item.workspace === open.workspace && (item.session === session.id || item.origin === session.id || (item.session === null && item.owner === person)));
      const schedules = await Promise.all(found.map(item => this.#record(item, person)));
      if (!this.host.database) return { schedules };
      try {
        const kept = await this.host.database(session, person, "schedules", {}) as { schedules?: WorkspaceScheduleRow[] };
        return { schedules, workspaceSchedules: (kept.schedules ?? []).filter(item => item.owner === person) };
      } catch (error) {
        if (!(error instanceof RunnerError)) throw error;
        return { schedules, workspaceSchedulesError: error.message.slice(0, 300) };
      }
    }
    if (inWorkspace) return this.#workspaceTool(session, person, action, scheduleId, fields);
    const words: ScheduleWords = request.unattended === true || await this.host.unattended(request.admissionId) ? "relayed" : "asked";
    if (action === "create") return { schedule: await this.create(session, person, fields, true, words) };
    const here = (await this.#read()).schedules.some(item => item.id === scheduleId && item.workspace === open.workspace
      && (item.session === session.id || item.origin === session.id || (item.session === null && item.owner === person)));
    if (!here && this.host.database && fields.runIn === undefined) {
      try { return await this.#workspaceTool(session, person, action, scheduleId, fields); }
      catch (error) {
        if (error instanceof RunnerError && error.status === 404 && !/model/.test(error.message)) throw new RunnerError(404, "Neither this session nor the workspace's Schedules have such a schedule.");
        throw error;
      }
    }
    const own = (await this.#read()).schedules.find(item => item.id === scheduleId && item.workspace === open.workspace && item.session === null && item.owner === person);
    const home = own?.origin && own.origin !== session.id ? await this.host.session(own.origin) ?? session : session;
    if (action === "delete") return { deleted: await this.remove(home, person, scheduleId!) };
    const agent = handsOn(session.agent);
    if (agent && home.id !== session.id) throw new RunnerError(403, handOnRefusal(agent, "it changes no schedule another session made, whose runs may have other tools"));
    return { schedule: await this.update(home, person, scheduleId!, fields, true, words) };
  }

  async #workspaceTool(session: HostedSession, person: string, action: "create" | "update" | "delete", scheduleId: string | undefined, input: ScheduleFields): Promise<ScheduleToolResult> {
    const database = this.host.database?.bind(this.host);
    if (!database) throw new RunnerError(501, "This host keeps no workspace schedules: leave out run_in workspace.");
    if (action === "delete") return { deleted: ((await database(session, person, "schedule-remove", { id: scheduleId })) as { deleted: string }).deleted };
    const agent = handsOn(session.agent);
    if (agent) throw new RunnerError(403, handOnRefusal(agent, "it makes and changes no schedule of the workspace, whose runs aren't held to them: run_in session or child keeps to them"));
    const fields = this.#fields(input);
    if (fields.runIn !== undefined) throw new RunnerError(400, "A workspace schedule always runs in a new session of its own: leave out run_in, or make it anew in this session.");
    const change: Record<string, unknown> = {};
    if (fields.name !== undefined) change.name = fields.name;
    else if (action === "create" && fields.content !== undefined) change.name = fields.content.trim().split("\n")[0]!.slice(0, 80).trim() || "Scheduled prompt";
    for (const key of ["cron", "timeZone", "content", "access", "oneShot", "enabled"] as const) if (fields[key] !== undefined) change[key] = fields[key];
    if (action === "create" && (fields.cron === undefined || fields.content === undefined)) throw new RunnerError(400, "A schedule takes a cron expression and the message each run sends.");
    const chooses = (fields.model !== undefined && fields.model !== null) || (fields.thinkingLevel !== undefined && fields.thinkingLevel !== null);
    if (chooses && !await this.host.childModels(session)) {
      throw new RunnerError(403, "This workspace runs the sessions agents start on their parent's model and reasoning level. Leave out model and thinking.");
    }
    const current = action === "create" || fields.model === null || fields.thinkingLevel === null ? (await this.host.view(session, true).catch(() => undefined))?.agent : undefined;
    if (action === "create" || fields.model !== undefined) {
      const offered = await this.#models();
      const model = typeof fields.model === "string" ? offered.find(item => item.id === fields.model)
        : current ? offered.find(item => item.provider === current.provider && item.modelId === current.modelId) : undefined;
      if (!model) {
        throw new RunnerError(404, typeof fields.model === "string" ? "This session's host offers no such model: a workspace schedule the agent makes runs on this session's host."
          : "This host no longer offers this session's model: choose a model for the schedule.");
      }
      change.host = this.host.device;
      change.model = { provider: model.provider, modelId: model.modelId };
    }
    if (fields.thinkingLevel !== undefined) change.thinkingLevel = fields.thinkingLevel ?? current?.thinkingLevel ?? null;
    else if (action === "create" && typeof fields.model !== "string" && current?.thinkingLevel) change.thinkingLevel = current.thinkingLevel;
    if (!Object.keys(change).length) throw new RunnerError(400, "An update changes at least one field.");
    const put = await database(session, person, "schedule-put", { ...(action === "update" ? { id: scheduleId } : {}), change }) as { schedule: WorkspaceScheduleRow };
    return { workspaceSchedule: put.schedule };
  }

  async #send(schedule: Kept, at: number, own: boolean): Promise<{ submissionId: string; startedSessionId?: string; fallback?: string }> {
    const options = schedule.access === "read" ? { access: "read" as const } : {};
    const requestId = `schedule:${schedule.id}:${at}`;
    if (schedule.session !== null) {
      const target = await this.host.session(schedule.session);
      if (!target || (await this.host.kept(target)).archived) throw new RunnerError(410, "its session is gone or archived");
      if (!hasPermission(await this.host.permissions(schedule.owner, target), "write")) throw new RunnerError(403, "its owner can no longer write to the session");
      if ((await this.host.view(target, false)).busy) throw new RunnerError(409, "session_busy");
      return { submissionId: await this.#submit(schedule, target, own, { content: schedule.content, requestId, ...(Object.keys(options).length ? { options } : {}) }) };
    }
    const origin = schedule.origin ? await this.host.session(schedule.origin) : undefined;
    if (!origin) throw new RunnerError(410, "the session it was made in is gone from this host");
    const store = await this.#read();
    let open = 0;
    for (const item of store.started) {
      if (item.owner !== schedule.owner || item.workspace !== schedule.workspace) continue;
      const session = await this.host.session(item.session);
      if (session && !(await this.host.kept(session)).archived) open++;
    }
    if (open >= MAX_SCHEDULED_SESSIONS) throw new RunnerError(409, `its owner's schedules in this workspace keep at most ${MAX_SCHEDULED_SESSIONS} sessions open here: archive some of the sessions they started`);
    const offered = await this.#models();
    const current = (await this.host.view(origin, true).catch(() => undefined))?.agent;
    const inherited = current && offered.find(model => model.provider === current.provider && model.modelId === current.modelId) ? { provider: current.provider, modelId: current.modelId } : origin.model;
    const gated = !await this.host.childModels(origin);
    const chosen = schedule.model && !gated ? offered.find(model => model.id === schedule.model) : undefined;
    const fallback = schedule.model && !chosen ? (gated ? "child_models_disabled" : "model_unavailable") : undefined;
    const model = chosen ?? inherited;
    if (!offered.some(item => item.provider === model.provider && item.modelId === model.modelId)) throw new RunnerError(409, "this host no longer offers the model its runs start on");
    const thinkingLevel = gated ? current?.thinkingLevel : schedule.thinkingLevel ?? (chosen ? undefined : current?.thinkingLevel);
    const child = await this.host.start(origin, schedule.owner, { title: `${schedule.name} · ${runLabel(at, schedule.timeZone)}`.slice(0, 200), model: { provider: model.provider, modelId: model.modelId } });
    try {
      const submissionId = await this.#submit(schedule, child, own, { content: schedule.content, requestId, ...(Object.keys(options).length || thinkingLevel ? { options: { ...options, ...(thinkingLevel ? { thinkingLevel } : {}) } } : {}) });
      return { submissionId, startedSessionId: child.id, ...(fallback ? { fallback } : {}) };
    } catch (error) {
      await this.host.archive(child, schedule.owner).catch(() => undefined);
      throw error;
    }
  }

  async runDue(): Promise<{ ran: number; archived: number }> {
    if (this.#sweeping || this.#closed) return { ran: 0, archived: 0 };
    this.#sweeping = true;
    let ran = 0;
    let archived = 0;
    try {
      const now = this.host.now();
      const due = (await this.#read()).schedules.filter(item => item.enabled && item.nextRunAt !== null && Date.parse(item.nextRunAt) <= now)
        .sort((left, right) => (left.nextRunAt! < right.nextRunAt! ? -1 : 1)).slice(0, DUE_AT_ONCE);
      for (const schedule of due) {
        if (this.#closed) break;
        const claimed = await this.#serial(async store => {
          const held = store.schedules.find(item => item.id === schedule.id);
          if (!held || !held.enabled || held.nextRunAt !== schedule.nextRunAt) return false;
          await this.#write({ ...store, schedules: store.schedules.map(item => (item.id === schedule.id ? { ...item, nextRunAt: this.#next(item.cron, item.timeZone, now), lastRunAt: new Date(now).toISOString() } : item)) });
          return true;
        });
        if (!claimed) continue;
        let outcome: { submissionId?: string; startedSessionId?: string; error?: string; pause?: boolean };
        try {
          const sent = await this.#send(schedule, now, true);
          outcome = { submissionId: sent.submissionId, ...(sent.startedSessionId ? { startedSessionId: sent.startedSessionId } : {}), ...(sent.fallback ? { error: sent.fallback } : {}) };
          ran++;
        } catch (error) {
          const refused = error instanceof RunnerError;
          if (!refused) this.host.report(`Schedule ${schedule.id}: its run failed`, error);
          outcome = { error: (error instanceof Error ? error.message : String(error)).slice(0, 300), pause: refused && (error.status === 403 || error.status === 410) };
        }
        await this.#serial(async store => this.#write({
          ...store,
          schedules: store.schedules.map(item => (item.id === schedule.id ? { ...item, lastSubmissionId: outcome.submissionId ?? null, lastSessionId: outcome.startedSessionId ?? null,
            lastError: outcome.error ?? null, ...(outcome.pause ? { enabled: false, nextRunAt: null } : {}) } : item)),
          started: outcome.startedSessionId && outcome.submissionId
            ? [...store.started, { session: outcome.startedSessionId, schedule: schedule.id, owner: schedule.owner, workspace: schedule.workspace, submission: outcome.submissionId, oneShot: schedule.oneShot }].slice(-KEPT)
            : store.started,
        }));
      }
      for (const item of (await this.#read()).started.filter(entry => entry.oneShot).slice(0, 50)) {
        if (this.#closed) break;
        const session = await this.host.session(item.session);
        const settled = session && !(await this.host.kept(session)).archived ? await this.host.view(session, false).then(view => !view.busy
          && !(view.queue ?? []).some(queued => queued.submissionId === item.submission && !FINAL.has(queued.status)), () => false) : true;
        if (!settled) continue;
        if (session && !(await this.host.kept(session)).archived) { await this.host.archive(session, item.owner).catch(error => this.host.report(`Session ${item.session}: archiving it after its scheduled run failed`, error)); archived++; }
        await this.#serial(async store => this.#write({ ...store, started: store.started.map(entry => (entry.session === item.session ? { ...entry, oneShot: false } : entry)) }));
      }
    } finally { this.#sweeping = false; }
    return { ran, archived };
  }
}
