import type { AccessMode, EntryView, Permission, SessionActivity, SessionRecord, ThinkingLevel } from "./types.js";
import { type GpuVendor, type PlacementRequirements } from "./hardware.js";

export const sessionsToolActions = ["list", "read", "search", "ask", "send", "wait", "create", "stop", "archive"] as const;
export type SessionsToolAction = (typeof sessionsToolActions)[number];
export type SessionsBrokerAction = Exclude<SessionsToolAction, "wait">;
export const sessionsWriteActions: readonly SessionsToolAction[] = ["send", "create", "stop", "archive"];

export const crossSessionLimits = {
  maxHops: 3,
  children: 20,
  readEntries: 50,
  defaultEntries: 20,
  entryChars: 2000,
  replyChars: 16000,
  notifyHours: 24,
  waitSeconds: 1800,
  defaultWaitSeconds: 300,
  queryChars: 200,
  searchedSessions: 30,
  searchParallel: 4,
  searchSeconds: 10,
  matchesPerSession: 5,
  defaultMatches: 20,
  snippetChars: 400,
} as const;

export interface ChildSessionSettings {
  childModels: boolean;
}

export interface CrossSessionSummary {
  id: string;
  title: string;
  ownerId: string;
  status: SessionRecord["status"];
  activity?: SessionActivity;
  permissions: Permission[];
  parentSessionId?: string;
  self?: true;
  createdAt: string;
}

export interface PlacementHostSummary {
  id: string;
  name: string;
  owner: string;
  yours?: true;
  online: boolean;
  agentMayStart: boolean;
  sandbox: "sandbox" | "unsandboxed" | "unverified";
  gpu: boolean;
  activeSessions: number;
  load: number;
  hardware?: {
    platform: string; arch: string; wsl?: true; cpus: number; cpuModel?: string; memoryGb: number; freeMemoryGb?: number; freeDiskGb?: number; load1?: number;
    gpus: { vendor: GpuVendor; name?: string; memoryGb?: number }[]; reportedAt: string;
  };
}

export interface PlacementResult {
  host: { id: string; name: string };
  conditions: string;
  load: number;
  activeSessions: number;
  qualified: number;
  considered: number;
}

export interface CrossSessionMessage {
  id: string;
  kind: "ask" | "send" | "create" | "notify";
  originSessionId: string;
  targetSessionId: string;
  actorId: string;
  submissionId: string;
  conversationId: string;
  hops: number;
  access?: AccessMode;
  notify?: "pending" | "delivered" | "failed" | "expired";
  notifyError?: string;
  replyTo?: string;
  createdAt: string;
}

export interface SessionConnections {
  parent?: CrossSessionSummary;
  children: CrossSessionSummary[];
  messages: (CrossSessionMessage & { otherTitle: string })[];
}

export interface CrossSessionOutcome {
  status: string;
  done: boolean;
  waiting?: true;
  failed?: true;
  reply?: string;
}

export interface SessionsToolRequest {
  sessionId: string;
  actorId: string;
  admissionId: string;
  callId: string;
  action: SessionsBrokerAction;
  targetSessionId?: string;
  message?: string;
  access?: AccessMode;
  notify?: boolean;
  title?: string;
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
  placement?: PlacementRequirements;
  hostEnvironment?: boolean;
  messageId?: string;
  limit?: number;
  query?: string;
}

export interface SessionSearchMatch {
  entryId: string;
  role: EntryView["role"];
  text: string;
}

export interface SessionSearchResult {
  session: CrossSessionSummary;
  titleMatch?: true;
  matches: SessionSearchMatch[];
}

export interface SessionSearchSkipped {
  id: string;
  title: string;
  reason: "audience" | "unavailable";
}

export type SessionsToolResult =
  | { query: string; searched: number; results: SessionSearchResult[]; skipped?: SessionSearchSkipped[]; more?: number }
  | { sessions: CrossSessionSummary[]; models: { id: string; name: string; provider: string; modelId: string; thinkingLevels?: ThinkingLevel[]; host?: string }[];
    hosts?: PlacementHostSummary[]; childModels: boolean }
  | { session: CrossSessionSummary; busy: boolean; entries: Pick<EntryView, "id" | "role" | "kind" | "actorId" | "text" | "error">[];
    message?: CrossSessionMessage; outcome?: CrossSessionOutcome }
  | { message: CrossSessionMessage }
  | { session: CrossSessionSummary; model?: { id: string; provider: string; modelId: string; thinkingLevel?: ThinkingLevel }; placement?: PlacementResult;
    hostEnvironment?: true; message?: CrossSessionMessage }
  | { stopped: number }
  | { archived: string }
  | { consent: "audience"; target: string; reason: string };

export function audienceTarget(target: { id: string; title: string }): string {
  return `exchange content with session ${target.id} ("${oneLine(target.title)}"), which not all the same people can read`;
}

function oneLine(value: string): string {
  return value.replace(/[\r\n\u2028\u2029]+/g, " ").replace(/[[\]]/g, "").slice(0, 120);
}

export function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}\n… ${value.length - max} more characters`;
}
