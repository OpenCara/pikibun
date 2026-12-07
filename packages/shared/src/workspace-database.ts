import { CronError, isTimeZone, nextCronTime, parseCron } from "./cron.js";
import { fromBase64url } from "./identity.js";
import { thinkingLevels, type AccessMode, type ThinkingLevel } from "./types.js";
import { DEVICE_KEY } from "./mesh-log.js";
import type { WorkspaceLogState, WorkspaceOffer } from "./workspace-log.js";
import {
  memoryNoteResolutions, workspaceMemoryLimits, type MemoryNoteStatus, type WorkspaceMemory, type WorkspaceMemoryNote, type WorkspaceMemoryPrompt, type WorkspaceMemoryView,
} from "./workspace-memory.js";

export const DATABASE_HOME_SETTING = "database.home";
export const databaseLimits = Object.freeze({ resolvedNotes: 200, schedules: 200, copies: 7, bytes: 4 * 1024 * 1024 });

export const meshDatabaseActions = ["memory", "memory-note", "memory-update", "memory-resolve", "schedules", "schedule-put", "schedule-remove", "schedule-run", "copy", "keep"] as const;
export type MeshDatabaseAction = (typeof meshDatabaseActions)[number];

export interface WorkspaceScheduleRow {
  id: string;
  name: string;
  owner: string;
  host: string;
  model: { provider: string; modelId: string };
  thinkingLevel?: ThinkingLevel;
  cron: string;
  timeZone: string;
  content: string;
  access: AccessMode;
  oneShot: boolean;
  enabled: boolean;
  nextRunAt: string | null;
  retryingSince?: string;
  lastRunAt: string | null;
  lastError: string | null;
  lastSessionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceDatabaseDocument {
  version: 1;
  workspace: string;
  memory: WorkspaceMemory;
  notes: WorkspaceMemoryNote[];
  schedules: WorkspaceScheduleRow[];
  savedAt: string;
}

export class DatabaseRefusal extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const NOTE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const NAME = /^[^\x00-\x1f\x7f]{1,100}$/;

export function emptyDatabase(workspace: string, at: string): WorkspaceDatabaseDocument {
  return { version: 1, workspace, memory: { instructions: "", memory: "", revision: 0, updatedBy: null, updatedAt: null }, notes: [], schedules: [], savedAt: at };
}

const text = (value: unknown, limit: number): value is string => typeof value === "string" && value.length <= limit && !value.includes("\0");

function parsedNote(value: unknown): WorkspaceMemoryNote | undefined {
  const input = value as Record<string, unknown> | null;
  if (!input || typeof input !== "object" || !text(input.id, 64) || !NOTE_ID.test(input.id) || !text(input.authorId, 64) || !text(input.text, workspaceMemoryLimits.noteChars)
    || !["pending", "accepted", "dismissed"].includes(input.status as string) || !text(input.createdAt, 40)) return undefined;
  return {
    id: input.id, sessionId: text(input.sessionId, 200) ? input.sessionId : null, ...(text(input.sessionTitle, 200) ? { sessionTitle: input.sessionTitle } : {}),
    authorId: input.authorId, text: input.text, status: input.status as MemoryNoteStatus, createdAt: input.createdAt,
    ...(text(input.resolvedBy, 64) ? { resolvedBy: input.resolvedBy } : {}), ...(text(input.resolvedAt, 40) ? { resolvedAt: input.resolvedAt } : {}),
  };
}

const stamp = (value: unknown): string | null => (typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : null);

export function parsedSchedule(value: unknown): WorkspaceScheduleRow | undefined {
  const input = value as Record<string, unknown> | null;
  const model = input?.model as Record<string, unknown> | undefined;
  if (!input || typeof input !== "object" || !text(input.id, 64) || !NOTE_ID.test(input.id) || !text(input.name, 100) || !NAME.test(input.name) || !text(input.owner, 64)
    || typeof input.host !== "string" || !DEVICE_KEY.test(input.host) || !model || typeof model.provider !== "string" || typeof model.modelId !== "string"
    || !text(input.cron, 100) || !isTimeZone(input.timeZone) || !text(input.content, scheduleLimits.content) || !input.content.trim() || !stamp(input.createdAt) || !stamp(input.updatedAt)) return undefined;
  try { parseCron(input.cron); } catch { return undefined; }
  return {
    id: input.id, name: input.name, owner: input.owner, host: input.host, model: { provider: model.provider.slice(0, 100), modelId: model.modelId.slice(0, 200) },
    ...(thinkingLevels.includes(input.thinkingLevel as ThinkingLevel) ? { thinkingLevel: input.thinkingLevel as ThinkingLevel } : {}),
    cron: input.cron, timeZone: input.timeZone, content: input.content, access: input.access === "read" ? "read" : "auto", oneShot: input.oneShot !== false, enabled: input.enabled === true,
    nextRunAt: input.enabled === true ? stamp(input.nextRunAt) : null, ...(input.enabled === true && stamp(input.retryingSince) ? { retryingSince: input.retryingSince as string } : {}), lastRunAt: stamp(input.lastRunAt), lastError: text(input.lastError, 300) ? input.lastError : null,
    lastSessionId: text(input.lastSessionId, 300) ? input.lastSessionId : null, createdAt: input.createdAt as string, updatedAt: input.updatedAt as string,
  };
}

export const scheduleLimits = Object.freeze({ content: 20_000, perOwner: 50 });

export function nextScheduleRun(cron: string, timeZone: string, after: number): string | null {
  const next = nextCronTime(parseCron(cron), timeZone, after);
  return next === null ? null : new Date(next).toISOString();
}

export interface ScheduleChange {
  name?: unknown; cron?: unknown; timeZone?: unknown; content?: unknown; access?: unknown; oneShot?: unknown; enabled?: unknown;
  host?: unknown; model?: unknown; thinkingLevel?: unknown;
}

export function putSchedule(doc: WorkspaceDatabaseDocument, actor: string, id: string | null, change: ScheduleChange, at: number, newId: string)
  : { doc: WorkspaceDatabaseDocument; schedule: WorkspaceScheduleRow } {
  const refuse = (message: string): never => { throw new DatabaseRefusal(400, message); };
  const existing = id === null ? undefined : doc.schedules.find(item => item.id === id);
  if (id !== null && !existing) throw new DatabaseRefusal(404, "This workspace has no such schedule");
  const name = change.name === undefined ? existing?.name : change.name;
  if (typeof name !== "string" || !NAME.test(name.trim())) refuse("A schedule has a name of one line, at most 100 characters.");
  const cron = change.cron === undefined ? existing?.cron : change.cron;
  if (typeof cron !== "string") refuse("A schedule has a cron expression of five fields.");
  try { parseCron(cron as string); } catch (error) { if (error instanceof CronError) refuse(error.message); throw error; }
  const timeZone = change.timeZone === undefined ? existing?.timeZone ?? "UTC" : change.timeZone;
  if (!isTimeZone(timeZone)) refuse("Unknown time zone.");
  const content = change.content === undefined ? existing?.content : change.content;
  if (typeof content !== "string" || !content.trim() || content.length > scheduleLimits.content) refuse(`A schedule sends a message of 1 to ${scheduleLimits.content} characters.`);
  const host = change.host === undefined ? existing?.host : change.host;
  if (typeof host !== "string" || !DEVICE_KEY.test(host)) refuse("A schedule runs on a host, named by its key.");
  const model = (change.model === undefined ? existing?.model : change.model) as { provider?: unknown; modelId?: unknown } | undefined;
  if (!model || typeof model.provider !== "string" || typeof model.modelId !== "string" || !model.provider || !model.modelId) refuse("A schedule runs on a model of its host.");
  const thinkingLevel = change.thinkingLevel === undefined ? existing?.thinkingLevel : change.thinkingLevel === null ? undefined : change.thinkingLevel;
  if (thinkingLevel !== undefined && !thinkingLevels.includes(thinkingLevel as ThinkingLevel)) refuse("thinkingLevel is a reasoning level, or null.");
  const enabled = change.enabled === undefined ? existing?.enabled ?? true : change.enabled === true;
  const timing = !existing || change.cron !== undefined || change.timeZone !== undefined || change.enabled !== undefined;
  const nextRunAt = enabled ? (timing ? nextScheduleRun(cron as string, timeZone as string, at) : existing!.nextRunAt) : null;
  if (enabled && nextRunAt === null) refuse("This schedule never comes round.");
  const owner = existing && actor !== existing.owner && (change.content !== undefined || change.model !== undefined || change.host !== undefined || change.access !== undefined) ? actor : existing?.owner ?? actor;
  if (!existing && doc.schedules.filter(item => item.owner === actor).length >= scheduleLimits.perOwner) throw new DatabaseRefusal(429, `A member keeps at most ${scheduleLimits.perOwner} schedules in a workspace.`);
  if (!existing && doc.schedules.length >= databaseLimits.schedules) throw new DatabaseRefusal(429, `A workspace keeps at most ${databaseLimits.schedules} schedules.`);
  const stampAt = new Date(at).toISOString();
  const schedule: WorkspaceScheduleRow = {
    id: existing?.id ?? newId, name: (name as string).trim(), owner, host: host as string, model: { provider: model!.provider as string, modelId: model!.modelId as string },
    ...(thinkingLevel ? { thinkingLevel: thinkingLevel as ThinkingLevel } : {}), cron: cron as string, timeZone: timeZone as string, content: content as string,
    access: (change.access === undefined ? existing?.access : change.access) === "read" ? "read" : "auto", oneShot: (change.oneShot === undefined ? existing?.oneShot : change.oneShot) !== false,
    enabled, nextRunAt, lastRunAt: existing?.lastRunAt ?? null, lastError: enabled ? null : existing?.lastError ?? null, lastSessionId: existing?.lastSessionId ?? null,
    createdAt: existing?.createdAt ?? stampAt, updatedAt: stampAt,
  };
  return { doc: { ...doc, schedules: existing ? doc.schedules.map(item => (item.id === schedule.id ? schedule : item)) : [...doc.schedules, schedule], savedAt: stampAt }, schedule };
}

export function parseDatabase(value: unknown, workspace: string): WorkspaceDatabaseDocument | undefined {
  const input = value as Record<string, unknown> | null;
  if (!input || typeof input !== "object" || input.version !== 1) return undefined;
  const memory = input.memory as Record<string, unknown> | undefined;
  if (!memory || !text(memory.instructions, workspaceMemoryLimits.instructionsChars) || !text(memory.memory, workspaceMemoryLimits.memoryChars)
    || !Number.isSafeInteger(memory.revision) || (memory.revision as number) < 0) return undefined;
  return {
    version: 1, workspace,
    memory: { instructions: memory.instructions, memory: memory.memory, revision: memory.revision as number,
      updatedBy: text(memory.updatedBy, 64) ? memory.updatedBy : null, updatedAt: text(memory.updatedAt, 40) ? memory.updatedAt : null },
    notes: (Array.isArray(input.notes) ? input.notes : []).flatMap(item => parsedNote(item) ?? []),
    schedules: (Array.isArray(input.schedules) ? input.schedules : []).flatMap(item => parsedSchedule(item) ?? []).slice(0, databaseLimits.schedules),
    savedAt: text(input.savedAt, 40) ? input.savedAt : new Date(0).toISOString(),
  };
}

export const pendingNotes = (doc: WorkspaceDatabaseDocument): WorkspaceMemoryNote[] => doc.notes.filter(note => note.status === "pending");

function kept(notes: WorkspaceMemoryNote[]): WorkspaceMemoryNote[] {
  const resolved = notes.filter(note => note.status !== "pending");
  return [...notes.filter(note => note.status === "pending"), ...resolved.slice(-databaseLimits.resolvedNotes)];
}

export function addNote(doc: WorkspaceDatabaseDocument, input: { id: string; author: string; session: string | null; sessionTitle?: string; text: string; at: string }): { doc: WorkspaceDatabaseDocument; note: WorkspaceMemoryNote } {
  const trimmed = input.text.trim();
  if (!trimmed) throw new DatabaseRefusal(400, "The note is empty.");
  if (trimmed.length > workspaceMemoryLimits.noteChars || trimmed.includes("\0")) throw new DatabaseRefusal(413, `A note is at most ${workspaceMemoryLimits.noteChars} characters.`);
  if (pendingNotes(doc).length >= workspaceMemoryLimits.pendingNotes) {
    throw new DatabaseRefusal(429, `${workspaceMemoryLimits.pendingNotes} notes already wait for this workspace's owners and admins. Tell the person, who can ask them to go through the notes.`);
  }
  const note: WorkspaceMemoryNote = { id: input.id, sessionId: input.session, ...(input.sessionTitle ? { sessionTitle: input.sessionTitle.slice(0, 200) } : {}), authorId: input.author,
    text: trimmed, status: "pending", createdAt: input.at };
  return { doc: { ...doc, notes: kept([...doc.notes, note]), savedAt: input.at }, note };
}

export function noteIds(value: string | readonly string[]): string[] {
  const ids = typeof value === "string" ? value.split(",").map(item => item.trim()).filter(Boolean) : [...value];
  if (!ids.length || ids.length > workspaceMemoryLimits.resolvedAtOnce || ids.some(item => typeof item !== "string" || !NOTE_ID.test(item))) {
    throw new DatabaseRefusal(400, `Name 1 to ${workspaceMemoryLimits.resolvedAtOnce} note ids, as the notes list gives them.`);
  }
  return [...new Set(ids)];
}

export function resolveNotes(doc: WorkspaceDatabaseDocument, actor: string, ids: readonly string[], status: (typeof memoryNoteResolutions)[number], at: string): { doc: WorkspaceDatabaseDocument; resolved: number } {
  if (!memoryNoteResolutions.includes(status)) throw new DatabaseRefusal(400, `status is one of ${memoryNoteResolutions.join(", ")}.`);
  let resolved = 0;
  const notes = doc.notes.map(note => {
    if (note.status !== "pending" || !ids.includes(note.id)) return note;
    resolved++;
    return { ...note, status, resolvedBy: actor, resolvedAt: at };
  });
  return { doc: { ...doc, notes: kept(notes), savedAt: at }, resolved };
}

export function saveMemory(doc: WorkspaceDatabaseDocument, actor: string, change: { instructions?: unknown; memory?: unknown }, revision: unknown, accept: readonly string[], at: string)
  : { doc: WorkspaceDatabaseDocument; accepted: number } {
  if (!Number.isSafeInteger(revision) || (revision as number) < 0) throw new DatabaseRefusal(400, "revision is the revision you read.");
  if (change.instructions !== undefined && !text(change.instructions, workspaceMemoryLimits.instructionsChars)) {
    throw new DatabaseRefusal(413, `The instructions are at most ${workspaceMemoryLimits.instructionsChars} characters.`);
  }
  if (change.memory !== undefined && !text(change.memory, workspaceMemoryLimits.memoryChars)) {
    throw new DatabaseRefusal(413, `The memory is at most ${workspaceMemoryLimits.memoryChars} characters: keep what still matters, and drop or shorten the rest.`);
  }
  const changes = change.instructions !== undefined || change.memory !== undefined;
  if (!changes && !accept.length) throw new DatabaseRefusal(400, "Give memory, instructions or notes to accept.");
  let next = doc;
  if (changes) {
    if (revision !== doc.memory.revision) {
      throw new DatabaseRefusal(409, `The memory changed since revision ${revision as number}: it is at revision ${doc.memory.revision}. Read it again, merge your change into it, and save as of revision ${doc.memory.revision}.`);
    }
    next = { ...doc, memory: { instructions: (change.instructions as string | undefined) ?? doc.memory.instructions, memory: (change.memory as string | undefined) ?? doc.memory.memory,
      revision: doc.memory.revision + 1, updatedBy: actor, updatedAt: at }, savedAt: at };
  }
  if (!accept.length) return { doc: next, accepted: 0 };
  const done = resolveNotes(next, actor, accept, "accepted", at);
  return { doc: done.doc, accepted: done.resolved };
}

export function memoryView(doc: WorkspaceDatabaseDocument, enabled: boolean, admin: boolean): WorkspaceMemoryView {
  const pending = pendingNotes(doc);
  return { memory: { ...doc.memory }, notes: pending.slice(0, workspaceMemoryLimits.listedNotes), pendingNotes: pending.length, enabled, admin };
}

export function memoryPrompt(doc: WorkspaceDatabaseDocument): WorkspaceMemoryPrompt {
  return { instructions: doc.memory.instructions, memory: doc.memory.memory, revision: doc.memory.revision, pendingNotes: pendingNotes(doc).length };
}

export function databaseOfferName(device: string): string {
  if (!DEVICE_KEY.test(device)) throw new Error("A host is offered by its device key");
  return `database.${[...fromBase64url(device).subarray(0, 12)].map(byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function offeredDatabase(offer: WorkspaceOffer): string | undefined {
  const value = offer.value;
  if (!value || typeof value !== "object" || Array.isArray(value) || value.kind !== "database" || typeof value.device !== "string" || !DEVICE_KEY.test(value.device)) return undefined;
  return offer.name === databaseOfferName(value.device) ? value.device : undefined;
}

export interface DatabaseOffer { offer: WorkspaceOffer; device: string }

export function databaseOffers(state: Pick<WorkspaceLogState, "offers" | "roles">): DatabaseOffer[] {
  return state.offers.flatMap(offer => {
    const device = offeredDatabase(offer);
    return device && state.roles[offer.member] ? [{ offer, device }] : [];
  });
}

export function databaseHome(state: Pick<WorkspaceLogState, "offers" | "roles" | "settings">): { device: string; member: string } | undefined {
  const named = state.settings[DATABASE_HOME_SETTING];
  if (typeof named !== "string" || !DEVICE_KEY.test(named)) return undefined;
  const offered = databaseOffers(state).find(item => item.device === named && item.offer.answer === "accepted");
  return offered ? { device: offered.device, member: offered.offer.member } : undefined;
}
