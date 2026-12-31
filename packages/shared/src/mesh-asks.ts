import {
  parseMeshSessionSummary, type MeshAddress, type MeshFrame, type MeshNotificationAction, type MeshOwnAction, type MeshParcelSource, type MeshResponse, type MeshSessionAction, type MeshSessionSummary, type MeshSessionWant,
} from "./mesh.js";
import { MeshError, type MeshEnd, type MeshEndpoint } from "./mesh-endpoint.js";
import { randomBytes } from "./mesh-keys.js";
import type { NamedAgent } from "./workspace-agents.js";

const SESSION_TIMEOUT = 60_000;
const MOVED_TIMEOUT = 5 * 60_000;

export interface SessionStart {
  workspace: string;
  session: string;
  title: string;
  model: { provider: string; modelId: string };
  onHost?: true;
  directory?: string;
  name?: true;
  fork?: { session: string; entry: string };
  from?: MeshParcelSource;
  repositories?: { id: string; ref?: string }[];
  agent?: NamedAgent;
}

export interface SessionWatch {
  session: string;
  since?: string;
  brief?: true;
}

export type SessionListing = Extract<MeshResponse, { type: "sessions" }>;
export type WatchedFrame = Exclude<MeshFrame, MeshEnd>;

export function newSessionId(): string {
  return `s${Array.from(randomBytes(16), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function listSessions(endpoint: MeshEndpoint, person: string, host: MeshAddress, workspace: string, options: { timeoutMs?: number; active?: boolean; agents?: boolean; times?: boolean; version?: boolean; wants?: readonly MeshSessionWant[] } = {}): Promise<SessionListing> {
  const { active, agents, times, version, wants, ...asking } = options;
  return endpoint.ask(host, { type: "sessions", person, workspace, ...(active ? { active: true as const } : {}), ...(agents ? { agents: true as const } : {}), ...(times ? { times: true as const } : {}),
    ...(version ? { version: true as const } : {}), ...(wants ? { wants } : {}) }, "sessions", asking);
}

export async function startSession(endpoint: MeshEndpoint, person: string, host: MeshAddress, start: SessionStart, options: { timeoutMs?: number } = {}): Promise<MeshSessionSummary> {
  const answer = await endpoint.ask(host, { type: "session-create", person, ...start }, "session", { timeoutMs: start.from ? MOVED_TIMEOUT : SESSION_TIMEOUT, ...options });
  const session = parseMeshSessionSummary((answer.body as { session?: unknown } | null)?.session);
  if (!session) throw new MeshError(502, "The peer's answer wasn't understood");
  return session;
}

export async function askSession(endpoint: MeshEndpoint, person: string, host: MeshAddress, session: string, action: MeshSessionAction, body?: unknown,
  options: { timeoutMs?: number } = {}): Promise<{ status: number; body: unknown }> {
  const answer = await endpoint.ask(host, { type: "session", person, session, action, ...(body === undefined ? {} : { body: true as const }) }, "session",
    { timeoutMs: SESSION_TIMEOUT, ...options, ...(body === undefined ? {} : { body }) });
  return { status: answer.status, body: answer.body };
}

export function watchSession(endpoint: MeshEndpoint, person: string, host: MeshAddress, watch: SessionWatch, frame: (frame: WatchedFrame) => void | Promise<void>,
  options: { timeoutMs?: number; idleMs?: number; signal?: AbortSignal } = {}): Promise<MeshEnd> {
  return endpoint.watch(host, { type: "session-watch", person, ...watch }, frame, options);
}

export async function askNotifications(endpoint: MeshEndpoint, person: string, host: MeshAddress, action: MeshNotificationAction, body?: unknown,
  options: { timeoutMs?: number } = {}): Promise<{ status: number; body: unknown }> {
  const answer = await endpoint.ask(host, { type: "notifications", person, action, ...(body === undefined ? {} : { body: true as const }) }, "session",
    { timeoutMs: SESSION_TIMEOUT, ...options, ...(body === undefined ? {} : { body }) });
  return { status: answer.status, body: answer.body };
}

export async function askOwn(endpoint: MeshEndpoint, person: string, host: MeshAddress, action: MeshOwnAction, body?: unknown, options: { timeoutMs?: number } = {}): Promise<{ status: number; body: unknown }> {
  const answer = await endpoint.ask(host, { type: "own", person, action, ...(body === undefined ? {} : { body: true as const }) }, "session",
    { timeoutMs: SESSION_TIMEOUT, ...options, ...(body === undefined ? {} : { body }) });
  return { status: answer.status, body: answer.body };
}
