import { fromBase64url } from "./identity.js";
import { DEVICE_KEY } from "./mesh-log.js";
import type { WorkspaceLogState, WorkspaceOffer } from "./workspace-log.js";
import {
  memoryNoteResolutions, workspaceMemoryLimits, type MemoryNoteStatus, type WorkspaceMemory, type WorkspaceMemoryNote, type WorkspaceMemoryPrompt, type WorkspaceMemoryView,
} from "./workspace-memory.js";

export const DATABASE_HOME_SETTING = "database.home";
export const databaseLimits = Object.freeze({ resolvedNotes: 200, schedules: 200, copies: 7, bytes: 4 * 1024 * 1024 });

export const meshDatabaseActions = ["memory", "memory-note", "memory-update", "memory-resolve", "schedules", "schedule-put", "schedule-remove", "schedule-ran", "copy", "keep"] as const;
export type MeshDatabaseAction = (typeof meshDatabaseActions)[number];

export interface WorkspaceScheduleRow {
  id: string;
  name: string;
  owner: string;
  host: string;
  model: { provider: string; modelId: string };
  cron: string;
  timezone: string;
  message: string;
  paused?: string;
  lastRunAt?: string;
  lastResult?: string;
  lastSession?: string;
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

export function parsedSchedule(value: unknown): WorkspaceScheduleRow | undefined {
  const input = value as Record<string, unknown> | null;
  const model = input?.model as Record<string, unknown> | undefined;
  if (!input || typeof input !== "object" || !text(input.id, 64) || !NOTE_ID.test(input.id) || !text(input.name, 100) || !NAME.test(input.name) || !text(input.owner, 64)
    || typeof input.host !== "string" || !DEVICE_KEY.test(input.host) || !model || typeof model.provider !== "string" || typeof model.modelId !== "string"
    || !text(input.cron, 100) || !text(input.timezone, 64) || !text(input.message, 20_000) || !input.message.trim() || !text(input.createdAt, 40) || !text(input.updatedAt, 40)) return undefined;
  return {
    id: input.id, name: input.name, owner: input.owner, host: input.host, model: { provider: model.provider.slice(0, 100), modelId: model.modelId.slice(0, 200) },
    cron: input.cron, timezone: input.timezone, message: input.message, ...(text(input.paused, 300) ? { paused: input.paused } : {}),
    ...(text(input.lastRunAt, 40) ? { lastRunAt: input.lastRunAt } : {}), ...(text(input.lastResult, 300) ? { lastResult: input.lastResult } : {}),
    ...(text(input.lastSession, 300) ? { lastSession: input.lastSession } : {}), createdAt: input.createdAt, updatedAt: input.updatedAt,
  };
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
