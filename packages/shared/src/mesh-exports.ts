import { settingKey, settingLimits, settingValue, type Json } from "./log-rules.js";
import { IMPORT_SOURCE_SETTING, IMPORTED_MEMBER_SETTING, meshLimits, type MeshAddress, type MeshSessionPull, type MeshSessionSummary } from "./mesh.js";
import { MeshError } from "./mesh-endpoint.js";
import { OPERATION_ID } from "./mesh-log.js";
import type { MeshLogs } from "./mesh-logs.js";
import { workspaceExtensions, type OfferedExtension } from "./mesh-offers.js";
import { workspaceRoles, type EntryView, type SessionView, type WorkspaceRole } from "./types.js";
import type { WorkspaceOffer } from "./workspace-log.js";

export const SESSION_EXPORT = "pikibun-mesh-session-export";
export const WORKSPACE_EXPORT = "pikibun-mesh-workspace-export";

export const exportLimits = {
  sessionBytes: meshLimits.sessionAnswerBytes - 64 * 1024,
  workspaceBytes: 64 * 1024 * 1024,
} as const;

const encoder = new TextEncoder();
const NAME = /^[^\x00-\x1f\x7f]{1,100}$/;

function bytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export interface ExportedConversation {
  id: string;
  mode: "write" | "ask";
  actorId?: string;
  entries: number;
  left?: number;
}

export interface ExportedEvent {
  id: string;
  actorId: string;
  action: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface ExportedSession {
  id: string;
  title: string;
  owner: string;
  createdAt: string;
  model: { provider: string; modelId: string };
  archivedAt?: string;
  packedAt?: string;
  brief?: true;
  pull?: MeshSessionPull;
  parent?: string;
}

export interface SessionExport {
  format: typeof SESSION_EXPORT;
  version: 1;
  exportedAt: string;
  exportedBy: string;
  host: { device: string; name: string; person: string };
  workspace: { id: string; name: string };
  session: ExportedSession;
  people: Record<string, string>;
  agent?: SessionView["agent"];
  usage?: SessionView["usage"];
  conversations: ExportedConversation[];
  entries: EntryView[];
  left: number;
  roles?: { member: string; role: string }[];
  activity: ExportedEvent[];
  connections: unknown;
  schedules: unknown[];
  incomplete?: string[];
}

export type SessionExportParts = Omit<SessionExport, "format" | "version" | "conversations" | "entries" | "left"> & { view: Pick<SessionView, "entries" | "conversations"> };

export function sessionExport(parts: SessionExportParts, most: number = exportLimits.sessionBytes): SessionExport {
  const { view, ...rest } = parts;
  const shell = { format: SESSION_EXPORT as typeof SESSION_EXPORT, version: 1 as const, ...rest };
  const widest = view.conversations.map(item => ({ id: item.id, mode: item.mode, ...(item.actorId ? { actorId: item.actorId } : {}), entries: Number.MAX_SAFE_INTEGER, left: Number.MAX_SAFE_INTEGER }));
  const base = bytes({ ...shell, conversations: widest, entries: [], left: Number.MAX_SAFE_INTEGER });
  if (base > most) throw new MeshError(413, "This session's record is too large to export, even without its conversation");
  const sizes = view.entries.map(entry => bytes(entry) + 1);
  let total = sizes.reduce((sum, size) => sum + size, base);
  let from = 0;
  while (total > most && from < sizes.length) total -= sizes[from++]!;
  const entries = view.entries.slice(from);
  const counted = (list: readonly EntryView[]) => {
    const counts = new Map<string, number>();
    for (const entry of list) if (entry.conversationId !== undefined) counts.set(entry.conversationId, (counts.get(entry.conversationId) ?? 0) + 1);
    return counts;
  };
  const kept = counted(entries);
  const dropped = counted(view.entries.slice(0, from));
  const conversations = view.conversations.map(item => ({
    id: item.id, mode: item.mode, ...(item.actorId ? { actorId: item.actorId } : {}), entries: kept.get(item.id) ?? 0, ...(dropped.get(item.id) ? { left: dropped.get(item.id)! } : {}),
  }));
  return { ...shell, conversations, entries, left: from };
}

export function checkSessionExport(value: unknown, session: string): SessionExport | undefined {
  const input = record(value);
  const about = record(input?.session);
  if (!input || input.format !== SESSION_EXPORT || input.version !== 1 || about?.id !== session || typeof input.exportedAt !== "string"
    || !Array.isArray(input.entries) || !Array.isArray(input.conversations) || !Number.isSafeInteger(input.left)) return undefined;
  return input as unknown as SessionExport;
}

export function sessionExportName(session: string): string {
  return `pikibun-session-${session.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 80)}.json`;
}

export type ExportedHostState = "listed" | "refused" | "unreachable" | "unaddressed" | "stopped";

export interface ExportedHost {
  device: string;
  name: string;
  person: string;
  state: ExportedHostState;
  said?: string;
  sessions: MeshSessionSummary[];
}

export interface ExportedMember {
  person: string;
  name?: string;
  role: WorkspaceRole;
  unconfirmed?: WorkspaceRole;
  devices: { key: string; kind: string; name: string }[];
}

export interface ExportedOperation {
  id: string;
  at: string;
  actor?: string;
  device: string;
  counted: boolean;
  action: Json;
}

export interface WorkspaceExport {
  format: typeof WORKSPACE_EXPORT;
  version: 1;
  exportedAt: string;
  exportedBy: { person: string; device: string };
  workspace: { id: string; name: string; founder: string; owners: string[]; rules: number; predecessor?: string; successors: string[] };
  members: ExportedMember[];
  settings: Record<string, Json>;
  offers: WorkspaceOffer[];
  history: ExportedOperation[];
  hosts: ExportedHost[];
}

export interface WorkspaceHostRef {
  device: string;
  name: string;
  person: string;
  address?: MeshAddress;
}

export async function workspaceHosts(logs: MeshLogs, workspace: string): Promise<WorkspaceHostRef[]> {
  const state = await logs.store.workspace(await logs.current(workspace));
  if (!state) throw new MeshError(404, "This device doesn't keep that workspace");
  const hosts: WorkspaceHostRef[] = [];
  for (const member of Object.keys(state.roles).sort()) {
    for (const device of (await logs.store.user(member))?.devices ?? []) {
      if (device.kind === "host") hosts.push({ device: device.key, name: device.name, person: member, ...(device.address ? { address: device.address } : {}) });
    }
  }
  return hosts;
}

export async function workspaceExport(logs: MeshLogs, workspace: string, hosts: readonly ExportedHost[], now: number = Date.now()): Promise<WorkspaceExport> {
  const { person } = await logs.me();
  const id = await logs.current(workspace);
  const state = await logs.store.workspace(id);
  if (!state) throw new MeshError(404, "This device doesn't keep that workspace");
  if (!state.roles[person]) throw new MeshError(403, "Only a member of a workspace exports it");
  const members: ExportedMember[] = [];
  for (const member of await logs.members(id)) {
    const devices = ((await logs.store.user(member.person))?.devices ?? []).map(device => ({ key: device.key, kind: device.kind, name: device.name }));
    members.push({ person: member.person, ...(member.name ? { name: member.name } : {}), role: member.role, ...(member.unconfirmed ? { unconfirmed: member.unconfirmed } : {}), devices });
  }
  const counted = await logs.store.counted(id);
  const history = (await logs.store.entries(id)).map(entry => ({
    id: entry.id, at: entry.operation.at, ...(entry.operation.actor ? { actor: entry.operation.actor } : {}), device: entry.operation.device, counted: counted.has(entry.id),
    action: entry.operation.action as unknown as Json,
  })).sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const made: WorkspaceExport = {
    format: WORKSPACE_EXPORT, version: 1, exportedAt: new Date(now).toISOString(), exportedBy: { person, device: logs.device },
    workspace: { id, name: state.name, founder: state.founder, owners: [...state.owners], rules: state.rules, ...(state.predecessor ? { predecessor: state.predecessor.log } : {}), successors: [...state.successors] },
    members, settings: { ...state.settings }, offers: state.offers.map(offer => ({ ...offer })), history, hosts: [...hosts],
  };
  if (bytes(made) > exportLimits.workspaceBytes) throw new MeshError(413, "This workspace's export would be larger than 64 MiB");
  return made;
}

export function workspaceExportName(name: string, workspace: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return `pikibun-workspace-${slug ? `${slug}-` : ""}${workspace.slice(0, 8).replace(/[^A-Za-z0-9_-]/g, "")}.json`;
}

export interface CopiedWorkspace {
  name: string;
  from: string;
  exportedAt: string;
  settings: Record<string, Json>;
  extensions: (OfferedExtension & { enabled: boolean })[];
  members: { person: string; name?: string; role: WorkspaceRole }[];
  left: string[];
}

export function isWorkspaceExport(value: unknown): boolean {
  return record(value)?.format === WORKSPACE_EXPORT;
}

export function copiedWorkspace(value: unknown): CopiedWorkspace {
  const input = record(value);
  if (!input || input.format !== WORKSPACE_EXPORT) throw new MeshError(400, "That isn't a workspace's export");
  if (typeof input.version === "number" && input.version > 1) throw new MeshError(400, "That export was made by a newer Pikibun than this one: update it, then import");
  const about = record(input.workspace);
  if (input.version !== 1 || !about || typeof about.name !== "string" || !NAME.test(about.name) || !about.name.trim() || typeof about.id !== "string" || !OPERATION_ID.test(about.id)
    || typeof input.exportedAt !== "string" || !record(input.settings) || !Array.isArray(input.offers) || !Array.isArray(input.members)) throw new MeshError(400, "That workspace's export can't be read");
  const settings: Record<string, Json> = {};
  const left: string[] = [];
  for (const [key, setting] of Object.entries(record(input.settings)!)) {
    if (key === IMPORT_SOURCE_SETTING || key.startsWith(IMPORTED_MEMBER_SETTING)) continue;
    if (settingKey(key) && setting !== null && settingValue(setting)) settings[key] = setting;
    else left.push(key);
  }
  const members: CopiedWorkspace["members"] = [];
  for (const item of input.members) {
    const member = record(item);
    if (!member || typeof member.person !== "string" || !OPERATION_ID.test(member.person) || !(workspaceRoles as readonly unknown[]).includes(member.role)) continue;
    members.push({ person: member.person, ...(typeof member.name === "string" && NAME.test(member.name) ? { name: member.name } : {}), role: member.role as WorkspaceRole });
  }
  const offers: WorkspaceOffer[] = input.offers.flatMap(item => {
    const offer = record(item);
    if (!offer || typeof offer.id !== "string" || typeof offer.member !== "string" || typeof offer.name !== "string") return [];
    return [{ id: offer.id, member: offer.member, name: offer.name, value: offer.value as Json, ...(offer.answer === "accepted" || offer.answer === "disabled" ? { answer: offer.answer } : {}) }];
  });
  const roles = Object.fromEntries(members.map(member => [member.person, member.role]));
  const extensions = workspaceExtensions({ offers, roles }).map(({ source, tools, settings, integrity, enabled }) => ({ source, tools, settings, ...(integrity ? { integrity } : {}), enabled }));
  return { name: about.name, from: about.id, exportedAt: input.exportedAt, settings, extensions, members, left: left.sort() };
}

export function copiedSettings(settings: Readonly<Record<string, Json>>): { founding: Record<string, Json>; later: [string, Json][] } {
  const entries = Object.entries(settings).filter(([key, value]) => settingKey(key) && value !== null && settingValue(value));
  return { founding: Object.fromEntries(entries.slice(0, settingLimits.founding)), later: entries.slice(settingLimits.founding) };
}
