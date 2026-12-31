import { meshDatabaseActions, type MeshDatabaseAction } from "./workspace-database.js";
import { base64url, canonicalJson, fromBase64url, IDENTITY_KEY } from "./identity.js";
import { proofNonce, proofSignature } from "./mesh-proof.js";
import { validHostDirectory } from "./host-directory.js";
import { sessionActivities, thinkingLevels, type SessionActivity, type StartClone, type ThinkingLevel } from "./types.js";
import { parseNamedAgent, validAgentName, type NamedAgent } from "./workspace-agents.js";
import { meshRoomActions, type MeshRoomAction } from "./workspace-room.js";
import { validVersion } from "./version.js";

export const MESH_ALPN = "pikibun/mesh/1";

export const meshLimits = {
  wants: 32,
  messageBytes: 64 * 1024,
  answerBytes: 1024 * 1024,
  logs: 256,
  logIds: 1024,
  logOperations: 256,
  addressBytes: 2048,
  relayUrl: 300,
  relayVouched: 1024,
  directAddresses: 16,
  connections: 64,
  streams: 16,
  bodyBytes: 1024 * 1024,
  sessionAnswerBytes: 24 * 1024 * 1024,
  chunkBytes: 64 * 1024,
  watches: 8,
  sessions: 500,
  models: 200,
  pipes: 8,
  pipedHeaders: 32,
} as const;

export interface MeshAddress {
  device: string;
  relay?: string;
  direct?: string[];
}

export const logKinds = ["user", "workspace"] as const;
export type LogKindName = (typeof logKinds)[number];
export const enrolledKinds = ["host", "app", "browser"] as const;
export const invitedRoles = ["admin", "collaborator", "member", "viewer"] as const;
export const joinedRoles = ["owner", ...invitedRoles] as const;
export const joinAskStates = ["waiting", "admitted", "refused"] as const;
export type JoinAskState = (typeof joinAskStates)[number];

export interface JoinRequest {
  person: string;
  device: string;
  name?: string;
  at: string;
}

export interface NetworkLink {
  workspace: string;
  hosts: MeshAddress[];
}

export const networkLinkLimits = { hosts: 4 } as const;

export interface LogSummary { kind: LogKindName; count: number; digest: string }

export const meshSessionActions = [
  "view", "entries", "artifacts", "resources", "ask", "withdraw", "submit", "stop", "files", "changes", "revert", "upload", "image", "restart", "grants", "grant",
  "rename", "output", "archive", "unarchive", "pack", "sudo", "tunnel", "activity", "connections", "schedules", "schedule", "handover", "backup", "export", "pull-request", "link", "translate",
] as const;
export type MeshSessionAction = (typeof meshSessionActions)[number];

export const meshThroughActions = ["check", "github-read", "github-comment", "github-merge", "github-issue"] as const;
export type MeshThroughAction = (typeof meshThroughActions)[number];
export const meshGitServices = ["info-refs", "upload-pack", "receive-refs", "receive-pack", "lfs-batch", "lfs-object"] as const;
export type MeshGitService = (typeof meshGitServices)[number];

export interface MeshThrough {
  person: string;
  workspace: string;
  session: string;
  owner: string;
  repository: string;
}

export interface MeshParcelSource { host: string; parcel: string; sha256: string; size: number }

export const meshLentActions = ["mcp-tools", "mcp-call", "source-read"] as const;
export type MeshLentAction = (typeof meshLentActions)[number];

export const meshBetweenActions = ["list", "read", "search", "ask", "send", "stop", "archive", "create", "notify", "schedule-run"] as const;
export type MeshBetweenAction = (typeof meshBetweenActions)[number];

export interface MeshPiped {
  status: number;
  headers: Record<string, string>;
}

export interface MeshBody {
  read(): Promise<Uint8Array | undefined>;
  cancel(): void;
}

export const meshOwnActions = ["credentials", "credential-add", "credential-remove", "credential-repositories", "credentials-sync",
  "model-keys", "model-key-add", "model-key-remove", "model-keys-sync", "host", "host-config", "host-model", "host-directories", "host-grant", "host-grant-remove", "host-extension", "bundle-put",
  "library", "library-add", "library-remove", "library-sync", "library-bundle",
  "templates", "template-save", "template-get", "template-remove", "templates-sync",
  "backups", "backup-take", "backup-hand", "backup-remove", "backup-keys", "backup-keys-sync", "host-storage", "claim-github", "claims-check", "github-device", "github-device-check",
  "mcp", "mcp-add", "mcp-remove", "mcp-discover", "mcp-read-only", "mcp-use", "mcp-sign-in", "mcp-sign-in-finish",
  "sources", "source-connect", "source-remove", "source-resolve", "source-sign-in", "source-sign-in-finish",
  "notify-config", "notify-preferences", "notify-subscribe", "notify-unsubscribe", "notify-test", "preferences", "account", "account-backup", "former-sessions", "former-bring",
  "agent-activity"] as const;
export type MeshOwnAction = (typeof meshOwnActions)[number];

export const browserOwnActions: Readonly<Record<MeshOwnAction, boolean>> = Object.freeze({
  "credentials": false, "credential-add": false, "credential-remove": false, "credential-repositories": false, "credentials-sync": false,
  "model-keys": false, "model-key-add": false, "model-key-remove": false, "model-keys-sync": false,
  "host": true, "host-config": false, "host-model": false, "host-directories": true, "host-grant": false, "host-grant-remove": false, "host-extension": false, "bundle-put": false,
  "library": false, "library-add": false, "library-remove": false, "library-sync": false, "library-bundle": false,
  "templates": false, "template-save": false, "template-get": false, "template-remove": false, "templates-sync": false,
  "backups": true, "backup-take": true, "backup-hand": true, "backup-remove": true, "backup-keys": false, "backup-keys-sync": false, "host-storage": false, "claim-github": false, "claims-check": false, "github-device": false, "github-device-check": false,
  "mcp": false, "mcp-add": false, "mcp-remove": false, "mcp-discover": false, "mcp-read-only": false, "mcp-use": false, "mcp-sign-in": false, "mcp-sign-in-finish": false,
  "sources": false, "source-connect": false, "source-remove": false, "source-resolve": false, "source-sign-in": false, "source-sign-in-finish": false,
  "notify-config": true, "notify-preferences": true, "notify-subscribe": true, "notify-unsubscribe": true, "notify-test": true, "preferences": true,
  "account": false, "account-backup": false, "former-sessions": false, "former-bring": false, "agent-activity": false,
});

export const browserMayAsk = (action: MeshOwnAction): boolean => browserOwnActions[action] === true;

export const meshNotificationActions = ["feed", "handled", "push"] as const;
export type MeshNotificationAction = (typeof meshNotificationActions)[number];

export interface MeshModel { provider: string; modelId: string; name: string; thinkingLevels?: ThinkingLevel[]; thinkingLevel?: ThinkingLevel }

export interface MeshSessionSummary {
  id: string;
  workspace: string;
  owner: string;
  title: string;
  createdAt: string;
  model: { provider: string; modelId: string };
  archived?: true;
  packed?: true;
  brief?: true;
  pull?: MeshSessionPull;
  parent?: string;
  scheduled?: string;
  activity?: SessionActivity;
  activityAt?: string;
  agent?: string;
}

export const meshPullStates = ["draft", "open", "merged", "closed"] as const;
export interface MeshSessionPull { url: string; number: number; state: (typeof meshPullStates)[number] }

const PULL_URL = /^https:\/\/[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[1-9][0-9]{0,4})?(?:\/[A-Za-z0-9._~%-]{1,200}){1,8}\/(?:-\/merge_requests|pull|pulls|pull-requests|pullrequest)\/([1-9][0-9]{0,9})$/;

export function parseMeshSessionPull(value: unknown): MeshSessionPull | null {
  const input = record(value);
  if (!input || !only(input, ["url", "number", "state"]) || typeof input.url !== "string" || input.url.length > 300 || !Number.isSafeInteger(input.number)
    || PULL_URL.exec(input.url)?.[1] !== String(input.number) || !(meshPullStates as readonly unknown[]).includes(input.state)) return null;
  return { url: input.url, number: input.number as number, state: input.state as MeshSessionPull["state"] };
}

export const meshSessionMarks = ["archived", "packed", "brief"] as const;

export type MeshRequest =
  | { type: "ping"; nonce: string }
  | { type: "challenge" }
  | { type: "device"; device: string; signature: string }
  | { type: "logs"; logs: string[] }
  | { type: "log-ids"; log: string; after?: string }
  | { type: "log-ops"; log: string; ids: string[] }
  | { type: "log-changed"; logs: string[]; address: MeshAddress }
  | { type: "kept" }
  | { type: "enrol"; secret: string; kind: (typeof enrolledKinds)[number]; name: string }
  | { type: "join"; secret: string; person: string; address: MeshAddress }
  | { type: "adopt"; secret: string; code: string }
  | { type: "host-token"; proof: string }
  | { type: "join-ask"; workspace: string; person: string; address: MeshAddress }
  | { type: "join-asks"; workspace: string }
  | { type: "join-refuse"; workspace: string; person: string }
  | { type: "relay-vouch"; relay: string; devices: string[] }
  | { type: "sessions"; person: string; workspace: string; active?: true; agents?: true; times?: true; version?: true; wants?: readonly string[] }
  | { type: "sessions-changed"; workspace: string }
  | { type: "room-changed"; workspace: string }
  | { type: "session-create"; person: string; workspace: string; session: string; title: string; model: { provider: string; modelId: string }; onHost?: true; directory?: string; name?: true; fork?: { session: string; entry: string };
    from?: MeshParcelSource; repositories?: { id: string; ref?: string }[]; agent?: NamedAgent }
  | { type: "parcel"; person: string; id: string; done?: true; session?: string }
  | { type: "lent"; person: string; workspace: string; offer: string; action: MeshLentAction; session?: string; owner?: string; body?: true }
  | { type: "between"; person: string; workspace: string; action: MeshBetweenAction; body: true }
  | { type: "database"; person: string; workspace: string; action: MeshDatabaseAction; body?: true }
  | { type: "room"; person: string; workspace: string; action: MeshRoomAction; body?: true }
  | { type: "share"; session: string; secret: string; action: "session" | "view" }
  | { type: "session"; person: string; session: string; action: MeshSessionAction; body?: true }
  | { type: "session-watch"; person: string; session: string; since?: string; brief?: true }
  | { type: "own"; person: string; action: MeshOwnAction; body?: true }
  | { type: "notifications"; person: string; action: MeshNotificationAction; body?: true }
  | { type: "bundle"; person: string; workspace: string; digest: string }
  | ({ type: "through"; action: MeshThroughAction; writes?: true; body?: true } & MeshThrough)
  | ({ type: "relay"; service: MeshGitService; branch?: string; userAgent?: string; gitProtocol?: string; contentType?: string; contentEncoding?: string;
    command?: { old: string; new: string; ref: string } } & MeshThrough);

export const meshSessionWants = ["active", "agents", "times", "version"] as const;
export type MeshSessionWant = (typeof meshSessionWants)[number];
export const meshSessionRequestTypes = ["sessions", "session-create", "session", "session-watch"] as const;
export type MeshSessionRequest = Extract<MeshRequest, { type: (typeof meshSessionRequestTypes)[number] }>;
export const meshEndpointRequestTypes = ["ping", "challenge", "device"] as const;
export type MeshEndpointRequest = Extract<MeshRequest, { type: (typeof meshEndpointRequestTypes)[number] }>;
export type MeshHandledRequest = Exclude<MeshRequest, MeshEndpointRequest>;
export type MeshOwnRequest = Extract<MeshRequest, { type: "own" }>;
export type MeshNotificationRequest = Extract<MeshRequest, { type: "notifications" }>;
export type MeshThroughRequest = Extract<MeshRequest, { type: "through" }>;
export type MeshRelayRequest = Extract<MeshRequest, { type: "relay" }>;
export type MeshBundleRequest = Extract<MeshRequest, { type: "bundle" }>;
export type MeshParcelRequest = Extract<MeshRequest, { type: "parcel" }>;
export type MeshLentRequest = Extract<MeshRequest, { type: "lent" }>;
export type MeshBetweenRequest = Extract<MeshRequest, { type: "between" }>;
export type MeshDatabaseRequest = Extract<MeshRequest, { type: "database" }>;
export type MeshRoomRequest = Extract<MeshRequest, { type: "room" }>;
export type MeshRoomChangedRequest = Extract<MeshRequest, { type: "room-changed" }>;
export type MeshShareRequest = Extract<MeshRequest, { type: "share" }>;
export type MeshSessionsChangedRequest = Extract<MeshRequest, { type: "sessions-changed" }>;
export type MeshRelayVouchRequest = Extract<MeshRequest, { type: "relay-vouch" }>;
export type MeshLogRequest = Exclude<MeshHandledRequest, MeshSessionRequest | MeshOwnRequest | MeshNotificationRequest | MeshThroughRequest | MeshRelayRequest | MeshBundleRequest | MeshParcelRequest | MeshLentRequest
  | MeshBetweenRequest | MeshDatabaseRequest | MeshShareRequest | MeshSessionsChangedRequest | MeshRelayVouchRequest | MeshRoomRequest | MeshRoomChangedRequest>;

export const meshRequestTypes: readonly MeshRequest["type"][] = [...meshEndpointRequestTypes, "logs", "log-ids", "log-ops", "log-changed", "kept", "enrol", "join", "adopt", "host-token", "join-ask", "join-asks", "join-refuse", "relay-vouch", ...meshSessionRequestTypes, "sessions-changed", "own", "notifications", "through", "relay", "bundle", "parcel", "lent", "between", "database", "share", "room", "room-changed"];

export const meshLargeAnswerTypes: readonly MeshRequest["type"][] = ["session", "session-create", "bundle", "parcel", "lent", "between", "database", "share", "room"];

export const meshPipeRequestTypes: readonly MeshRequest["type"][] = ["relay"];

export function meshSlowRequest(request: MeshRequest): boolean {
  if (request.type === "parcel" || request.type === "adopt") return true;
  if (request.type === "lent") return request.action === "mcp-call" || request.action === "source-read";
  if (request.type === "between") return request.action === "search" || request.action === "create" || request.action === "list";
  if (request.type === "session-create") return request.from !== undefined;
  if (request.type === "session") return request.action === "handover" || request.action === "backup";
  return request.type === "own" && (request.action === "backup-take" || request.action === "backup-hand" || request.action === "former-bring" || request.action === "host-extension");
}

export const carriesBody = (request: MeshRequest): boolean => (request.type === "session" || request.type === "own" || request.type === "notifications" || request.type === "through" || request.type === "lent" || request.type === "between" || request.type === "database" || request.type === "room") && request.body === true;

export const meshStreamRequestTypes: readonly MeshRequest["type"][] = ["session-watch"];

export function isMeshSessionRequest(request: MeshRequest): request is MeshSessionRequest {
  return (meshSessionRequestTypes as readonly string[]).includes(request.type);
}

export type MeshResponse =
  | { type: "pong"; nonce: string }
  | { type: "challenge"; nonce: string }
  | { type: "logs"; summaries: Record<string, LogSummary> }
  | { type: "log-ids"; ids: string[]; more: boolean }
  | { type: "log-ops"; entries: unknown[] }
  | { type: "ok" }
  | { type: "kept"; logs: string[] }
  | { type: "enrolled"; person: string }
  | { type: "host-token"; proof: string }
  | { type: "joined"; workspace: string; role: (typeof invitedRoles)[number] }
  | { type: "join-asked"; workspace: string; state: JoinAskState; role?: (typeof joinedRoles)[number] }
  | { type: "join-asks"; workspace: string; requests: JoinRequest[] }
  | { type: "sessions"; workspace: string; sessions: MeshSessionSummary[]; creates: boolean; models: MeshModel[]; archived?: number; agents?: true; version?: string }
  | { type: "session"; status: number; body: unknown }
  | { type: "error"; status: number; error: string };

export type MeshFrame =
  | { type: "view"; revision: string; view: Record<string, unknown> }
  | { type: "patch"; patch: Record<string, unknown> }
  | { type: "ping" }
  | { type: "end"; status: number; reason: string };

const ADDRESS_PREFIX = "mesh1.";
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const LOG_ID = /^[A-Za-z0-9_-]{43}$/;
const DIGEST = /^[A-Za-z0-9_-]{43}$/;
const WANT = /^[a-z][a-z0-9-]{0,31}$/;
const DEVICE_NAME = /^[^\x00-\x1f\x7f]{1,100}$/;
const ERROR_TEXT = /^[\x20-\x7e\u00a0-\uffff]{1,300}$/;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{21,127}$/;
const HOSTED_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const QUALIFIED_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}(?:\.[A-Za-z0-9_-]{43})?$/;
const REPOSITORY_ID = /^[0-9a-f]{16}$/;
const PARCEL_ID = /^[A-Za-z0-9_-]{22}$/;
const HEADER_VALUE = /^[\x20-\x7e]{1,2000}$/;
const OBJECT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const GIT_REF = /^refs\/[\x21-\x7e]{1,300}$/;
const SESSION_TITLE = /^[^\x00-\x1f\x7f]{1,200}$/;
const MODEL_PROVIDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MODEL_ID = /^[^\x00-\x1f\x7f]{1,200}$/;
const REVISION = /^[0-9a-f]{32}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/;
const IPV6 = /^\[([0-9A-Fa-f:]{2,39}|[0-9A-Fa-f:]{2,30}:(?:\d{1,3}\.){3}\d{1,3})\]:(\d{1,5})$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function only(input: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  return required.every(key => key in input) && Object.keys(input).every(key => required.includes(key) || optional.includes(key));
}

function port(text: string): boolean {
  const value = Number(text);
  return value >= 1 && value <= 65535 && String(value) === text;
}

export function validDirectAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false;
  const v4 = IPV4.exec(value);
  if (v4) return v4.slice(1, 5).every(part => Number(part) <= 255 && String(Number(part)) === part) && port(v4[5]!);
  const v6 = IPV6.exec(value);
  return v6 !== null && v6[1]!.includes(":") && port(v6[2]!);
}

export function validRelayUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > meshLimits.relayUrl || /[\s\\\x00-\x1f\x7f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export function parseMeshAddress(value: unknown): MeshAddress | null {
  const input = record(value);
  if (!input || !only(input, ["device"], ["relay", "direct"]) || typeof input.device !== "string" || !IDENTITY_KEY.test(input.device)) return null;
  const address: MeshAddress = { device: input.device };
  if (input.relay !== undefined) {
    if (!validRelayUrl(input.relay)) return null;
    address.relay = input.relay;
  }
  if (input.direct !== undefined) {
    if (!Array.isArray(input.direct) || input.direct.length > meshLimits.directAddresses || !input.direct.every(validDirectAddress)
      || new Set(input.direct).size !== input.direct.length) return null;
    if (input.direct.length) address.direct = [...input.direct];
  }
  return address;
}

export function encodeMeshAddress(address: MeshAddress): string {
  const checked = parseMeshAddress(address);
  if (!checked) throw new Error("Invalid mesh address");
  return `${ADDRESS_PREFIX}${base64url(encoder.encode(canonicalJson(checked)))}`;
}

export function decodeMeshAddress(text: unknown): MeshAddress | null {
  if (typeof text !== "string" || !text.startsWith(ADDRESS_PREFIX) || text.length > ADDRESS_PREFIX.length + Math.ceil(meshLimits.addressBytes * 4 / 3)) return null;
  try {
    const bytes = fromBase64url(text.slice(ADDRESS_PREFIX.length));
    return bytes.length > meshLimits.addressBytes ? null : parseMeshAddress(JSON.parse(decoder.decode(bytes)));
  } catch {
    return null;
  }
}

export type MeshCode =
  | { kind: "enrol"; address: MeshAddress; secret: string; person: string }
  | { kind: "join"; address: MeshAddress; secret: string; workspace: string };

const CODE_PREFIX = { enrol: "mesh-enrol1.", join: "mesh-join1." } as const;
const CODE_LENGTH = CODE_PREFIX.enrol.length + Math.ceil((meshLimits.addressBytes + 256) * 4 / 3);

export function encodeMeshCode(code: MeshCode): string {
  const address = parseMeshAddress(code.address);
  const log = code.kind === "enrol" ? code.person : code.workspace;
  if (!address || !NONCE.test(code.secret) || !LOG_ID.test(log)) throw new Error("Invalid mesh code");
  return `${CODE_PREFIX[code.kind]}${base64url(encoder.encode(canonicalJson({ address, log, secret: code.secret })))}`;
}

export function decodeMeshCode(text: unknown): MeshCode | null {
  if (typeof text !== "string") return null;
  const kind = text.startsWith(CODE_PREFIX.enrol) ? "enrol" : text.startsWith(CODE_PREFIX.join) ? "join" : undefined;
  if (!kind || text.length > CODE_PREFIX[kind].length + Math.ceil((meshLimits.addressBytes + 256) * 4 / 3)) return null;
  try {
    const input = record(JSON.parse(decoder.decode(fromBase64url(text.slice(CODE_PREFIX[kind].length)))));
    if (!input || !only(input, ["address", "log", "secret"]) || typeof input.secret !== "string" || !NONCE.test(input.secret) || typeof input.log !== "string" || !LOG_ID.test(input.log)) return null;
    const address = parseMeshAddress(input.address);
    if (!address) return null;
    return kind === "enrol" ? { kind, address, secret: input.secret, person: input.log } : { kind, address, secret: input.secret, workspace: input.log };
  } catch {
    return null;
  }
}

export function sameMeshAddress(left: MeshAddress | undefined, right: MeshAddress | undefined): boolean {
  if (!left || !right) return left === right;
  return left.device === right.device && left.relay === right.relay
    && [...(left.direct ?? [])].sort().join() === [...(right.direct ?? [])].sort().join();
}

export function meshRequestType(value: unknown): string | null {
  const type = record(value)?.type;
  return typeof type === "string" && /^[a-z][a-z-]{0,31}$/.test(type) ? type : null;
}

function logIds(value: unknown, most: number, sorted = false): value is string[] {
  return Array.isArray(value) && value.length <= most && value.every((id, index) => typeof id === "string" && LOG_ID.test(id) && (!sorted || index === 0 || (value[index - 1] as string) < id))
    && new Set(value).size === value.length;
}

export const START_REF = /^(?![-/])(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;
const START_FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export function startClone(value: unknown): value is StartClone {
  const input = record(value);
  return !!input && only(input, ["path", "url", "ref"]) && typeof input.path === "string" && START_FOLDER.test(input.path) && input.path.toLowerCase() !== ".git"
    && typeof input.url === "string" && /^https:\/\/[\x21-\x7e]{1,2040}$/.test(input.url) && (input.ref === null || (typeof input.ref === "string" && START_REF.test(input.ref)));
}

export function startClones(value: unknown): value is StartClone[] {
  return Array.isArray(value) && value.length <= 20 && value.every(startClone) && new Set(value.map(item => (item as StartClone).path.toLowerCase())).size === value.length;
}

export function parseStartRepositories(value: unknown): { id: string; ref?: string }[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const found: { id: string; ref?: string }[] = [];
  for (const item of value) {
    const input = record(item);
    if (!input || !only(input, ["id"], ["ref"]) || typeof input.id !== "string" || !REPOSITORY_ID.test(input.id) || found.some(other => other.id === input.id)) return null;
    if (input.ref !== undefined && (typeof input.ref !== "string" || !START_REF.test(input.ref))) return null;
    found.push({ id: input.id, ...(typeof input.ref === "string" ? { ref: input.ref } : {}) });
  }
  return found;
}

export function parseMeshRequest(value: unknown): MeshRequest | null {
  const input = record(value);
  if (!input) return null;
  const text = (field: unknown, pattern: RegExp): field is string => typeof field === "string" && pattern.test(field);
  if (input.type === "ping" && only(input, ["type", "nonce"]) && text(input.nonce, NONCE)) return { type: "ping", nonce: input.nonce };
  if (input.type === "challenge" && only(input, ["type"])) return { type: "challenge" };
  if (input.type === "device" && only(input, ["type", "device", "signature"]) && text(input.device, IDENTITY_KEY) && proofSignature(input.signature)) {
    return { type: "device", device: input.device, signature: input.signature };
  }
  if (input.type === "logs" && only(input, ["type", "logs"]) && logIds(input.logs, meshLimits.logs) && input.logs.length) return { type: "logs", logs: [...input.logs] };
  if (input.type === "log-ids" && only(input, ["type", "log"], ["after"]) && text(input.log, LOG_ID) && (input.after === undefined || text(input.after, LOG_ID))) {
    return { type: "log-ids", log: input.log, ...(input.after === undefined ? {} : { after: input.after }) };
  }
  if (input.type === "log-ops" && only(input, ["type", "log", "ids"]) && text(input.log, LOG_ID) && logIds(input.ids, meshLimits.logOperations) && input.ids.length) {
    return { type: "log-ops", log: input.log, ids: [...input.ids] };
  }
  if (input.type === "log-changed" && only(input, ["type", "logs", "address"]) && logIds(input.logs, meshLimits.logs) && input.logs.length) {
    const address = parseMeshAddress(input.address);
    if (address) return { type: "log-changed", logs: [...input.logs], address };
  }
  if (input.type === "kept" && only(input, ["type"])) return { type: "kept" };
  if (input.type === "enrol" && only(input, ["type", "secret", "kind", "name"]) && text(input.secret, NONCE) && (enrolledKinds as readonly unknown[]).includes(input.kind)
    && text(input.name, DEVICE_NAME) && input.name.trim().length > 0) return { type: "enrol", secret: input.secret, kind: input.kind as (typeof enrolledKinds)[number], name: input.name };
  if (input.type === "join" && only(input, ["type", "secret", "person", "address"]) && text(input.secret, NONCE) && text(input.person, LOG_ID)) {
    const address = parseMeshAddress(input.address);
    if (address) return { type: "join", secret: input.secret, person: input.person, address };
  }
  if (input.type === "adopt" && only(input, ["type", "secret", "code"]) && text(input.secret, NONCE) && typeof input.code === "string" && input.code.length <= CODE_LENGTH
    && decodeMeshCode(input.code)?.kind === "enrol") return { type: "adopt", secret: input.secret, code: input.code };
  if (input.type === "host-token" && only(input, ["type", "proof"]) && text(input.proof, DIGEST)) return { type: "host-token", proof: input.proof };
  if (input.type === "join-ask" && only(input, ["type", "workspace", "person", "address"]) && text(input.workspace, LOG_ID) && text(input.person, LOG_ID)) {
    const address = parseMeshAddress(input.address);
    if (address) return { type: "join-ask", workspace: input.workspace, person: input.person, address };
  }
  if (input.type === "join-asks" && only(input, ["type", "workspace"]) && text(input.workspace, LOG_ID)) return { type: "join-asks", workspace: input.workspace };
  if (input.type === "join-refuse" && only(input, ["type", "workspace", "person"]) && text(input.workspace, LOG_ID) && text(input.person, LOG_ID)) {
    return { type: "join-refuse", workspace: input.workspace, person: input.person };
  }
  if (input.type === "relay-vouch" && only(input, ["type", "relay", "devices"]) && validRelayUrl(input.relay) && Array.isArray(input.devices) && input.devices.length <= meshLimits.relayVouched
    && input.devices.every(device => text(device, IDENTITY_KEY))) {
    return { type: "relay-vouch", relay: input.relay, devices: [...new Set(input.devices as string[])] };
  }
  if (input.type === "sessions" && only(input, ["type", "person", "workspace", "wants"]) && text(input.person, LOG_ID) && text(input.workspace, LOG_ID)
    && Array.isArray(input.wants) && input.wants.length <= meshLimits.wants && input.wants.every(want => text(want, WANT))) {
    const wants: readonly string[] = input.wants;
    return { type: "sessions", person: input.person, workspace: input.workspace, ...Object.fromEntries(meshSessionWants.filter(want => wants.includes(want)).map(want => [want, true as const])) };
  }
  if (input.type === "sessions" && only(input, ["type", "person", "workspace"], ["active", "agents", "times", "version"]) && text(input.person, LOG_ID) && text(input.workspace, LOG_ID)
    && (input.active === undefined || input.active === true) && (input.agents === undefined || input.agents === true) && (input.times === undefined || input.times === true)
    && (input.version === undefined || input.version === true)) {
    return { type: "sessions", person: input.person, workspace: input.workspace, ...(input.active === true ? { active: true as const } : {}), ...(input.agents === true ? { agents: true as const } : {}),
      ...(input.times === true ? { times: true as const } : {}), ...(input.version === true ? { version: true as const } : {}) };
  }
  if (input.type === "sessions-changed" && only(input, ["type", "workspace"]) && text(input.workspace, LOG_ID)) return { type: "sessions-changed", workspace: input.workspace };
  if (input.type === "lent" && only(input, ["type", "person", "workspace", "offer", "action"], ["session", "owner", "body"]) && text(input.person, LOG_ID) && text(input.workspace, LOG_ID)
    && text(input.offer, REPOSITORY_ID) && (meshLentActions as readonly unknown[]).includes(input.action) && (input.session === undefined || text(input.session, HOSTED_SESSION_ID))
    && (input.owner === undefined || text(input.owner, LOG_ID)) && (input.body === undefined || input.body === true)) {
    return {
      type: "lent", person: input.person, workspace: input.workspace, offer: input.offer, action: input.action as MeshLentAction,
      ...(typeof input.session === "string" ? { session: input.session } : {}), ...(typeof input.owner === "string" ? { owner: input.owner } : {}), ...(input.body === true ? { body: true as const } : {}),
    };
  }
  if (input.type === "between" && only(input, ["type", "person", "workspace", "action", "body"]) && text(input.person, LOG_ID) && text(input.workspace, LOG_ID)
    && (meshBetweenActions as readonly unknown[]).includes(input.action) && input.body === true) {
    return { type: "between", person: input.person, workspace: input.workspace, action: input.action as MeshBetweenAction, body: true };
  }
  if (input.type === "share" && only(input, ["type", "session", "secret", "action"]) && text(input.session, HOSTED_SESSION_ID) && typeof input.secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(input.secret)
    && (input.action === "session" || input.action === "view")) return { type: "share", session: input.session, secret: input.secret, action: input.action };
  if (input.type === "database" && only(input, ["type", "person", "workspace", "action"], ["body"]) && text(input.person, LOG_ID) && text(input.workspace, LOG_ID)
    && (meshDatabaseActions as readonly unknown[]).includes(input.action) && (input.body === undefined || input.body === true)) {
    return { type: "database", person: input.person, workspace: input.workspace, action: input.action as MeshDatabaseAction, ...(input.body === true ? { body: true as const } : {}) };
  }
  if (input.type === "room" && only(input, ["type", "person", "workspace", "action"], ["body"]) && text(input.person, LOG_ID) && text(input.workspace, LOG_ID)
    && (meshRoomActions as readonly unknown[]).includes(input.action) && (input.body === undefined || input.body === true)) {
    return { type: "room", person: input.person, workspace: input.workspace, action: input.action as MeshRoomAction, ...(input.body === true ? { body: true as const } : {}) };
  }
  if (input.type === "room-changed" && only(input, ["type", "workspace"]) && text(input.workspace, LOG_ID)) return { type: "room-changed", workspace: input.workspace };
  if (input.type === "parcel" && only(input, ["type", "person", "id"], ["done", "session"]) && text(input.person, LOG_ID) && text(input.id, PARCEL_ID) && (input.done === undefined || input.done === true)
    && (input.session === undefined || (input.done === true && text(input.session, HOSTED_SESSION_ID)))) {
    return { type: "parcel", person: input.person, id: input.id, ...(input.done === true ? { done: true as const } : {}), ...(typeof input.session === "string" ? { session: input.session } : {}) };
  }
  if (input.type === "session-create" && only(input, ["type", "person", "workspace", "session", "title", "model"], ["onHost", "directory", "name", "fork", "from", "repositories", "agent"]) && text(input.person, LOG_ID) && text(input.workspace, LOG_ID)
    && text(input.session, SESSION_ID) && text(input.title, SESSION_TITLE) && input.title.trim().length > 0 && (input.onHost === undefined || input.onHost === true) && (input.name === undefined || input.name === true)
    && (input.directory === undefined || (input.onHost === true && validHostDirectory(input.directory)))) {
    const model = parseModelChoice(input.model);
    const from = input.fork === undefined ? undefined : record(input.fork);
    const fork = from && only(from, ["session", "entry"]) && text(from.session, HOSTED_SESSION_ID) && typeof from.entry === "string" && /^[^\x00-\x1f\x7f]{1,64}$/.test(from.entry)
      ? { session: from.session, entry: from.entry } : undefined;
    const sent = input.from === undefined ? undefined : record(input.from);
    const source = sent && only(sent, ["host", "parcel", "sha256", "size"]) && text(sent.host, IDENTITY_KEY) && text(sent.parcel, PARCEL_ID) && text(sent.sha256, DIGEST)
      && Number.isSafeInteger(sent.size) && (sent.size as number) > 0 && (sent.size as number) <= meshLimits.sessionAnswerBytes
      ? { host: sent.host, parcel: sent.parcel, sha256: sent.sha256, size: sent.size as number } : undefined;
    const repositories = input.repositories === undefined ? undefined : parseStartRepositories(input.repositories);
    const agent = input.agent === undefined ? undefined : parseNamedAgent(input.agent);
    if ((input.agent === undefined || (agent && input.fork === undefined && input.from === undefined)) && model && (input.fork === undefined || fork) && (input.from === undefined || (source && !fork && input.onHost === undefined)) && (input.repositories === undefined || repositories)) {
      return { type: "session-create", person: input.person, workspace: input.workspace, session: input.session, title: input.title, model, ...(fork ? { fork } : {}), ...(source ? { from: source } : {}),
        ...(repositories?.length ? { repositories } : {}), ...(agent ? { agent } : {}),
        ...(input.onHost === true ? { onHost: true as const } : {}), ...(typeof input.directory === "string" ? { directory: input.directory } : {}),
        ...(input.name === true ? { name: true as const } : {}) };
    }
  }
  if (input.type === "session" && only(input, ["type", "person", "session", "action"], ["body"]) && text(input.person, LOG_ID) && text(input.session, HOSTED_SESSION_ID)
    && (meshSessionActions as readonly unknown[]).includes(input.action) && (input.body === undefined || input.body === true)) {
    return { type: "session", person: input.person, session: input.session, action: input.action as MeshSessionAction, ...(input.body === true ? { body: true as const } : {}) };
  }
  const through = ["person", "workspace", "session", "owner", "repository"] as const;
  if ((input.type === "through" || input.type === "relay") && text(input.person, LOG_ID) && text(input.workspace, LOG_ID) && text(input.session, HOSTED_SESSION_ID) && text(input.owner, LOG_ID)
    && text(input.repository, REPOSITORY_ID)) {
    const named: MeshThrough = { person: input.person, workspace: input.workspace, session: input.session, owner: input.owner, repository: input.repository };
    if (input.type === "through" && only(input, ["type", "action", ...through], ["writes", "body"]) && (meshThroughActions as readonly unknown[]).includes(input.action)
      && (input.writes === undefined || input.writes === true) && (input.body === undefined || input.body === true)) {
      return { type: "through", action: input.action as MeshThroughAction, ...named, ...(input.writes === true ? { writes: true as const } : {}), ...(input.body === true ? { body: true as const } : {}) };
    }
    const headers = ["branch", "userAgent", "gitProtocol", "contentType", "contentEncoding"] as const;
    const command = input.command === undefined ? undefined : record(input.command);
    if (input.type === "relay" && only(input, ["type", "service", ...through], [...headers, "command"]) && (meshGitServices as readonly unknown[]).includes(input.service)
      && headers.every(name => input[name] === undefined || text(input[name], HEADER_VALUE))
      && (input.command === undefined || (command !== null && command !== undefined && only(command, ["old", "new", "ref"]) && text(command.old, OBJECT_ID) && text(command.new, OBJECT_ID) && text(command.ref, GIT_REF)))) {
      return {
        type: "relay", service: input.service as MeshGitService, ...named, ...Object.fromEntries(headers.flatMap(name => (input[name] === undefined ? [] : [[name, input[name] as string]]))),
        ...(command ? { command: { old: command.old as string, new: command.new as string, ref: command.ref as string } } : {}),
      };
    }
    return null;
  }
  if (input.type === "bundle" && only(input, ["type", "person", "workspace", "digest"]) && text(input.person, LOG_ID) && text(input.workspace, LOG_ID) && text(input.digest, DIGEST)) {
    return { type: "bundle", person: input.person, workspace: input.workspace, digest: input.digest };
  }
  if (input.type === "own" && only(input, ["type", "person", "action"], ["body"]) && text(input.person, LOG_ID) && (meshOwnActions as readonly unknown[]).includes(input.action)
    && (input.body === undefined || input.body === true)) {
    return { type: "own", person: input.person, action: input.action as MeshOwnAction, ...(input.body === true ? { body: true as const } : {}) };
  }
  if (input.type === "notifications" && only(input, ["type", "person", "action"], ["body"]) && text(input.person, LOG_ID) && (meshNotificationActions as readonly unknown[]).includes(input.action)
    && (input.body === undefined || input.body === true)) {
    return { type: "notifications", person: input.person, action: input.action as MeshNotificationAction, ...(input.body === true ? { body: true as const } : {}) };
  }
  if (input.type === "session-watch" && only(input, ["type", "person", "session"], ["since", "brief"]) && text(input.person, LOG_ID) && text(input.session, HOSTED_SESSION_ID)
    && (input.since === undefined || text(input.since, REVISION)) && (input.brief === undefined || input.brief === true)) {
    return { type: "session-watch", person: input.person, session: input.session, ...(input.since === undefined ? {} : { since: input.since }), ...(input.brief === true ? { brief: true as const } : {}) };
  }
  return null;
}

const isThinkingLevel = (value: unknown): value is ThinkingLevel => (thinkingLevels as readonly unknown[]).includes(value);

export function parseMeshModel(value: unknown): MeshModel | null {
  const model = record(value);
  if (!model || !only(model, ["provider", "modelId", "name"], ["thinkingLevels", "thinkingLevel"])) return null;
  const choice = parseModelChoice({ provider: model.provider, modelId: model.modelId });
  if (!choice || typeof model.name !== "string" || !MODEL_ID.test(model.name)) return null;
  const levels = model.thinkingLevels;
  if (levels !== undefined && (!Array.isArray(levels) || !levels.length || levels.length > thinkingLevels.length || !levels.every(isThinkingLevel) || new Set(levels).size !== levels.length)) return null;
  const level = model.thinkingLevel;
  if (level !== undefined && (!isThinkingLevel(level) || (levels !== undefined && !levels.includes(level)))) return null;
  return { ...choice, name: model.name, ...(levels ? { thinkingLevels: [...levels] as ThinkingLevel[] } : {}), ...(level ? { thinkingLevel: level } : {}) };
}

function parseModelChoice(value: unknown): { provider: string; modelId: string } | null {
  const model = record(value);
  if (!model || !only(model, ["provider", "modelId"]) || typeof model.provider !== "string" || !MODEL_PROVIDER.test(model.provider)
    || typeof model.modelId !== "string" || !MODEL_ID.test(model.modelId)) return null;
  return { provider: model.provider, modelId: model.modelId };
}

export function parseMeshSessionSummary(value: unknown): MeshSessionSummary | null {
  const input = record(value);
  if (!input || !only(input, ["id", "workspace", "owner", "title", "createdAt", "model"], [...meshSessionMarks, "pull", "parent", "scheduled", "activity", "activityAt", "agent"]) || meshSessionMarks.some(mark => input[mark] !== undefined && input[mark] !== true)
    || (input.activity !== undefined && !(sessionActivities as readonly unknown[]).includes(input.activity))
    || (input.activityAt !== undefined && (input.activity === undefined || typeof input.activityAt !== "string" || !TIMESTAMP.test(input.activityAt)))
    || (input.parent !== undefined && (typeof input.parent !== "string" || !QUALIFIED_SESSION_ID.test(input.parent))) || (input.agent !== undefined && !validAgentName(input.agent))
    || (input.scheduled !== undefined && (typeof input.scheduled !== "string" || !TIMESTAMP.test(input.scheduled)))
    || typeof input.id !== "string" || !HOSTED_SESSION_ID.test(input.id)
    || typeof input.workspace !== "string" || !LOG_ID.test(input.workspace) || typeof input.owner !== "string" || !LOG_ID.test(input.owner)
    || typeof input.title !== "string" || !SESSION_TITLE.test(input.title) || typeof input.createdAt !== "string" || !TIMESTAMP.test(input.createdAt)) return null;
  const model = parseModelChoice(input.model);
  const pull = input.pull === undefined ? undefined : parseMeshSessionPull(input.pull);
  if (!model || pull === null) return null;
  return {
    id: input.id, workspace: input.workspace, owner: input.owner, title: input.title, createdAt: input.createdAt, model,
    ...Object.fromEntries(meshSessionMarks.filter(mark => input[mark] === true).map(mark => [mark, true as const])), ...(pull ? { pull } : {}),
    ...(typeof input.parent === "string" ? { parent: input.parent } : {}), ...(typeof input.scheduled === "string" ? { scheduled: input.scheduled } : {}),
    ...(input.activity !== undefined ? { activity: input.activity as SessionActivity } : {}), ...(typeof input.activityAt === "string" ? { activityAt: input.activityAt } : {}), ...(input.agent !== undefined ? { agent: input.agent as string } : {}),
  };
}

export function parseMeshPiped(value: unknown): MeshPiped | null {
  const input = record(value);
  const headers = input ? record(input.headers) : null;
  if (!input || !headers || !only(input, ["type", "status", "headers"]) || input.type !== "piped" || !Number.isSafeInteger(input.status) || (input.status as number) < 100 || (input.status as number) > 599) return null;
  const entries = Object.entries(headers);
  if (entries.length > meshLimits.pipedHeaders || entries.some(([name, value]) => !/^[a-z0-9-]{1,64}$/.test(name) || typeof value !== "string" || !HEADER_VALUE.test(value))) return null;
  return { status: input.status as number, headers: Object.fromEntries(entries) as Record<string, string> };
}

export function parseMeshFrame(value: unknown): MeshFrame | null {
  const input = record(value);
  if (!input) return null;
  if (input.type === "ping" && only(input, ["type"])) return { type: "ping" };
  if (input.type === "view" && only(input, ["type", "revision", "view"]) && typeof input.revision === "string" && REVISION.test(input.revision)) {
    const view = record(input.view);
    if (view) return { type: "view", revision: input.revision, view };
  }
  if (input.type === "patch" && only(input, ["type", "patch"])) {
    const patch = record(input.patch);
    if (patch) return { type: "patch", patch };
  }
  if (input.type === "end" && only(input, ["type", "status", "reason"]) && Number.isInteger(input.status) && (input.status as number) >= 200 && (input.status as number) <= 599
    && typeof input.reason === "string" && ERROR_TEXT.test(input.reason)) return { type: "end", status: input.status as number, reason: input.reason };
  return null;
}

export function parseMeshResponse(value: unknown): MeshResponse | null {
  const input = record(value);
  if (!input) return null;
  if (input.type === "pong" && only(input, ["type", "nonce"]) && typeof input.nonce === "string" && NONCE.test(input.nonce)) return { type: "pong", nonce: input.nonce };
  if (input.type === "challenge" && only(input, ["type", "nonce"]) && proofNonce(input.nonce)) return { type: "challenge", nonce: input.nonce };
  if (input.type === "ok" && only(input, ["type"])) return { type: "ok" };
  if (input.type === "kept" && only(input, ["type", "logs"]) && logIds(input.logs, meshLimits.logs, true)) return { type: "kept", logs: [...input.logs] };
  if (input.type === "logs" && only(input, ["type", "summaries"])) {
    const given = record(input.summaries);
    if (!given || Object.keys(given).length > meshLimits.logs) return null;
    const summaries: Record<string, LogSummary> = {};
    for (const [log, item] of Object.entries(given)) {
      const summary = record(item);
      if (!LOG_ID.test(log) || !summary || !only(summary, ["kind", "count", "digest"]) || !(logKinds as readonly unknown[]).includes(summary.kind)
        || !Number.isSafeInteger(summary.count) || (summary.count as number) < 1 || typeof summary.digest !== "string" || !DIGEST.test(summary.digest)) return null;
      summaries[log] = { kind: summary.kind as LogKindName, count: summary.count as number, digest: summary.digest };
    }
    return { type: "logs", summaries };
  }
  if (input.type === "log-ids" && only(input, ["type", "ids", "more"]) && logIds(input.ids, meshLimits.logIds, true) && typeof input.more === "boolean") return { type: "log-ids", ids: [...input.ids], more: input.more };
  if (input.type === "log-ops" && only(input, ["type", "entries"]) && Array.isArray(input.entries) && input.entries.length <= meshLimits.logOperations && input.entries.every(entry => record(entry) !== null)) {
    return { type: "log-ops", entries: [...input.entries] as unknown[] };
  }
  if (input.type === "enrolled" && only(input, ["type", "person"]) && typeof input.person === "string" && LOG_ID.test(input.person)) return { type: "enrolled", person: input.person };
  if (input.type === "host-token" && only(input, ["type", "proof"]) && typeof input.proof === "string" && DIGEST.test(input.proof)) return { type: "host-token", proof: input.proof };
  if (input.type === "joined" && only(input, ["type", "workspace", "role"]) && typeof input.workspace === "string" && LOG_ID.test(input.workspace) && (invitedRoles as readonly unknown[]).includes(input.role)) {
    return { type: "joined", workspace: input.workspace, role: input.role as (typeof invitedRoles)[number] };
  }
  if (input.type === "join-asked" && only(input, ["type", "workspace", "state"], ["role"]) && typeof input.workspace === "string" && LOG_ID.test(input.workspace)
    && (joinAskStates as readonly unknown[]).includes(input.state) && (input.role === undefined || (input.state === "admitted" && (joinedRoles as readonly unknown[]).includes(input.role)))) {
    return { type: "join-asked", workspace: input.workspace, state: input.state as JoinAskState, ...(input.role === undefined ? {} : { role: input.role as (typeof joinedRoles)[number] }) };
  }
  if (input.type === "join-asks" && only(input, ["type", "workspace", "requests"]) && typeof input.workspace === "string" && LOG_ID.test(input.workspace)
    && Array.isArray(input.requests) && input.requests.length <= JOIN_REQUESTS) {
    const requests = input.requests.map(parseJoinRequest);
    if (requests.every(item => item !== null)) return { type: "join-asks", workspace: input.workspace, requests: requests as JoinRequest[] };
  }
  if (input.type === "error" && only(input, ["type", "status", "error"]) && Number.isInteger(input.status) && (input.status as number) >= 400 && (input.status as number) <= 599
    && typeof input.error === "string" && ERROR_TEXT.test(input.error)) return { type: "error", status: input.status as number, error: input.error };
  if (input.type === "session" && only(input, ["type", "status", "body"]) && Number.isInteger(input.status) && (input.status as number) >= 200 && (input.status as number) <= 599) {
    return { type: "session", status: input.status as number, body: input.body };
  }
  if (input.type === "sessions" && only(input, ["type", "workspace", "sessions", "creates", "models"], ["archived", "agents", "version"]) && (input.agents === undefined || input.agents === true) && typeof input.workspace === "string" && LOG_ID.test(input.workspace)
    && (input.version === undefined || (typeof input.version === "string" && validVersion(input.version) === input.version))
    && Array.isArray(input.sessions) && input.sessions.length <= meshLimits.sessions && typeof input.creates === "boolean"
    && Array.isArray(input.models) && input.models.length <= meshLimits.models
    && (input.archived === undefined || (Number.isSafeInteger(input.archived) && (input.archived as number) >= 0))) {
    const sessions = input.sessions.map(parseMeshSessionSummary);
    const models = input.models.map(parseMeshModel);
    if (sessions.every(item => item !== null) && models.every(item => item !== null)) {
      return { type: "sessions", workspace: input.workspace, sessions: sessions as MeshSessionSummary[], creates: input.creates, models: models as MeshModel[],
        ...(input.archived === undefined ? {} : { archived: input.archived as number }), ...(input.agents === true ? { agents: true as const } : {}),
        ...(typeof input.version === "string" ? { version: input.version } : {}) };
    }
  }
  return null;
}

export const JOIN_REQUESTS = 64;

export function parseJoinRequest(value: unknown): JoinRequest | null {
  const input = record(value);
  if (!input || !only(input, ["person", "device", "at"], ["name"]) || typeof input.person !== "string" || !LOG_ID.test(input.person)
    || typeof input.device !== "string" || !IDENTITY_KEY.test(input.device) || typeof input.at !== "string" || !TIMESTAMP.test(input.at)
    || (input.name !== undefined && (typeof input.name !== "string" || !DEVICE_NAME.test(input.name)))) return null;
  return { person: input.person, device: input.device, at: input.at, ...(typeof input.name === "string" ? { name: input.name } : {}) };
}

const LINK_PREFIX = "mesh-network1.";
const LINK_BYTES = (meshLimits.addressBytes + 16) * networkLinkLimits.hosts + 128;

export function encodeNetworkLink(link: NetworkLink): string {
  const hosts = link.hosts.map(parseMeshAddress);
  if (!LOG_ID.test(link.workspace) || !hosts.length || hosts.length > networkLinkLimits.hosts || hosts.some(host => !host)) throw new Error("Invalid network link");
  return `${LINK_PREFIX}${base64url(encoder.encode(canonicalJson({ hosts, log: link.workspace })))}`;
}

export function decodeNetworkLink(text: unknown): NetworkLink | null {
  if (typeof text !== "string" || !text.startsWith(LINK_PREFIX) || text.length > LINK_PREFIX.length + Math.ceil(LINK_BYTES * 4 / 3)) return null;
  try {
    const input = record(JSON.parse(decoder.decode(fromBase64url(text.slice(LINK_PREFIX.length)))));
    if (!input || !only(input, ["hosts", "log"]) || typeof input.log !== "string" || !LOG_ID.test(input.log) || !Array.isArray(input.hosts)
      || !input.hosts.length || input.hosts.length > networkLinkLimits.hosts) return null;
    const hosts = input.hosts.map(parseMeshAddress);
    if (hosts.some(host => !host) || new Set(hosts.map(host => host!.device)).size !== hosts.length) return null;
    return { workspace: input.log, hosts: hosts as MeshAddress[] };
  } catch {
    return null;
  }
}

export async function logDigest(ids: Iterable<string>): Promise<string> {
  const bytes = encoder.encode([...ids].sort().join("\n"));
  const copy = new Uint8Array(new ArrayBuffer(bytes.length));
  copy.set(bytes);
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", copy)));
}

export const IMPORT_SOURCE_SETTING = "import.source";
export const IMPORTED_MEMBER_SETTING = "reserved.import.member.";

export interface ImportSource { server: string; workspace: string; exportedAt: string }
export interface ImportedMember { member: string; person: string }

const SERVER_ID = /^[^\x00-\x1f\x7f]{1,128}$/;

export function parseImportSource(value: unknown): ImportSource | undefined {
  const input = record(value);
  if (!input || !only(input, ["server", "workspace", "exportedAt"]) || typeof input.server !== "string" || !input.server || input.server.length > 300
    || typeof input.workspace !== "string" || !SERVER_ID.test(input.workspace) || typeof input.exportedAt !== "string" || !TIMESTAMP.test(input.exportedAt)) return undefined;
  return { server: input.server, workspace: input.workspace, exportedAt: input.exportedAt };
}

export async function importedMemberKey(member: string): Promise<string> {
  if (!SERVER_ID.test(member)) throw new Error("A member of a Pikibun server is named by an ID of 1 to 128 characters");
  const bytes = encoder.encode(member);
  const copy = new Uint8Array(new ArrayBuffer(bytes.length));
  copy.set(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy));
  return `${IMPORTED_MEMBER_SETTING}${Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function parseImportedMember(value: unknown): ImportedMember | undefined {
  const input = record(value);
  if (!input || !only(input, ["member", "person"]) || typeof input.member !== "string" || !SERVER_ID.test(input.member)
    || typeof input.person !== "string" || !LOG_ID.test(input.person)) return undefined;
  return { member: input.member, person: input.person };
}

export async function importedMember(settings: Readonly<Record<string, unknown>>, member: string): Promise<string | undefined> {
  if (!SERVER_ID.test(member)) return undefined;
  const found = parseImportedMember(settings[await importedMemberKey(member)]);
  return found?.member === member ? found.person : undefined;
}

export async function importedMembers(settings: Readonly<Record<string, unknown>>): Promise<ImportedMember[]> {
  const found: ImportedMember[] = [];
  for (const [key, value] of Object.entries(settings)) {
    const item = key.startsWith(IMPORTED_MEMBER_SETTING) ? parseImportedMember(value) : undefined;
    if (item && await importedMemberKey(item.member) === key) found.push(item);
  }
  return found.sort((left, right) => (left.member < right.member ? -1 : left.member > right.member ? 1 : 0));
}
