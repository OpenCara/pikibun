import type { HostFacet } from "./host-settings.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, readFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { WorkspaceExtensionsAnswer, WorkspaceSkill, WorkspaceSkills } from "../../../../packages/shared/src/host-extensions.js";
import { BUNDLE_FORMAT, bundledSkills, bundleKinds, BundleRefused, parseBundle, type Bundle, type BundleFile, type BundleKind } from "../../../../packages/shared/src/mesh-bundles.js";
import { HostBundles } from "./bundles.js";
import { HostClaims } from "./claims.js";
import { HostMcp, mcpSummary } from "./mcp/store.js";
import { PersonalMcp } from "./mcp/own.js";
import { publicHttpsTransport } from "./mcp/transport.js";
import { documentAdapter, hostDocumentKinds, HostSources } from "./sources/store.js";
import type { BoundItem } from "./sources/document-http.js";
import { documentKinds, validSourceItem, type GrantSource } from "../../../../packages/shared/src/sources.js";
import { ownMcpRoute, remoteMcpRoutePrefix, remoteMcpSessionTools, remoteMcpToolList, type RemoteMcpSessionServer, type RemoteMcpTransport } from "../../../../packages/shared/src/remote-mcp.js";
import { backupDigest, HostBackups, HostParcels } from "./backups.js";
import { IDENTITY_KEY } from "../../../../packages/shared/src/identity.js";
import type { RunnerBinding, StartClone } from "../../../../packages/shared/src/types.js";
import { validVersion } from "../../../../packages/shared/src/version.js";
import { isPersonal, PERSONAL_BROWSER, PERSONAL_MOVE, personalAllows, personalState } from "../../../../packages/shared/src/mesh-personal.js";
import {
  importedMember, meshLimits, parseMeshSessionPull,
  type ImportSource, type MeshSessionPull, type MeshAddress, type MeshBetweenAction, type MeshBetweenRequest, type MeshDatabaseRequest, type MeshRoomRequest, type MeshModel, type MeshShareRequest, type MeshBundleRequest, type MeshFrame, type MeshLentRequest, type MeshOwnAction, type MeshParcelRequest, type MeshParcelSource, type MeshRelayRequest, type MeshResponse, type MeshSessionAction, type MeshSessionRequest, type MeshSessionSummary, type MeshThrough,
  type MeshThroughAction, type MeshThroughRequest,
} from "../../../../packages/shared/src/mesh.js";
import { askSession, listSessions, startSession, watchSession, type SessionListing, type SessionStart, type SessionWatch, type WatchedFrame } from "../../../../packages/shared/src/mesh-asks.js";
import { MeshError, PROVE_AGAIN, type MeshAsked, type MeshEnd, type MeshEndpoint } from "../../../../packages/shared/src/mesh-endpoint.js";
import { OPERATION_ID } from "../../../../packages/shared/src/mesh-log.js";
import type { MeshLogs } from "../../../../packages/shared/src/mesh-logs.js";
import { gitIdentity, memberTools,
  archivedSessionRefuses, decideSession, deviceStanding, grantRefusal, isSessionRole, managerSessionActions, memberSessionPermissions, memberToolGroups, ownerSessionActions, sessionActionPermissions,
  startsSessions, type SessionDecision, type SessionStanding,
} from "../../../../packages/shared/src/mesh-sessions.js";
import { parseSudoAnswer } from "../../../../packages/shared/src/sudo.js";
import { hasPermission } from "../../../../packages/shared/src/policy.js";
import {
  permissions, sessionActivities, type AuthorizationRequest, type AuthorizationResult, type Permission, type SessionActivity, type SessionRole, type SessionView,
} from "../../../../packages/shared/src/types.js";
import { isRevision } from "../../../../packages/shared/src/view-patch.js";
import type { WorkspaceLogState } from "../../../../packages/shared/src/workspace-log.js";
import { FailureLog, type LogLine } from "../failure-log.js";
import { cleanTitle, namesSession, sessionTitleRequest } from "../../../../packages/shared/src/session-titles.js";
import type { SessionsToolRequest, SessionsToolResult } from "../../../../packages/shared/src/cross-session.js";
import { recordingUnattended, SessionsBetween, UnattendedRuns, type AwayHost, type BetweenHost } from "./between.js";
import { HostDatabase } from "./database.js";
import { managesSession } from "../../../../packages/shared/src/policy.js";
import { forgeApi, livePull, type BranchPull, type ForgePullSummary } from "./forges.js";
import { refChecks, startingFolders } from "./remote-refs.js";
import { redactSecrets } from "../../../../packages/shared/src/redaction.js";
import { EXCERPT_ENTRY, EXCERPT_ID, excerptEntries, excerptLimits, excerptRequest } from "../../../../packages/shared/src/sharing.js";
import { githubReachOn } from "../../../../packages/shared/src/github-reach.js";
import { AUTO_MODE_SOURCE, autoModelAllowed, autoModeModels } from "../../../../packages/shared/src/auto-mode.js";
import { memberAutoModels } from "../../../../packages/shared/src/auto-choice.js";
import { extensionSwitchOn } from "../../../../packages/shared/src/piki-extensions.js";
import {
  addNote, databaseHome, DatabaseRefusal, memoryView, nextScheduleRun, parseDatabase, putSchedule, type ScheduleChange, type WorkspaceScheduleRow, noteIds, resolveNotes, saveMemory, type MeshDatabaseAction, type WorkspaceDatabaseDocument,
} from "../../../../packages/shared/src/workspace-database.js";
import { memoryFilePath, memoryNoteResolutions, memoryToolActions, repositoryMemoryFiles, type WorkspaceMemoryPrompt } from "../../../../packages/shared/src/workspace-memory.js";
import { RepositoryMemoryReader } from "./repository-memory.js";
import { HostSchedules, type ScheduleFields } from "./schedules.js";
import { writePrivate } from "../private-file.js";
import { importOrigin } from "../imported-members.js";
import { RunnerError } from "../protocol.js";
import { AllowedLedger, askingTitle, REACHED, STARTED, type Allowance, type Allowed, type AllowedMarks, type HostEnvironment, type Refused, type RefusingChange, type Verdict } from "./allowed.js";
import { shapedAnswer } from "./answers.js";
import {
  admission, adoptedBinding, meshRunnerDirectory, movedBinding, serverMadeSessions, type HostedSession, type RuntimeAction, type ServerMade, type ServerSessions, type SessionAuthority, type SessionRuntime,
  type SessionStart as RuntimeStart,
} from "./runtime.js";
import { environment } from "../../../../packages/shared/src/mesh-preferences.js";
import {
  hostShared, lentBy, lentModelKeys, mcpOfferName, mcpPrefix, namesBundle, sourceOfferId, sourceOffers, workspaceBundles, workspaceExtensions, workspaceMcp, workspaceSources,
  type BundleOffer, type LentSource, type OfferedBundle,
} from "../../../../packages/shared/src/mesh-offers.js";
import {
  egressRepositories, keptElsewhere, memoryPlace, memoryRepositoryName, meshRepositoryRemote, workspaceMemoryStore, workspaceNetwork, workspaceRepositories, workspaceSessionSetting, type MeshRepository, type WorkspaceMemoryStore,
} from "../../../../packages/shared/src/mesh-workspace.js";
import type { SessionCacheWarming } from "../../../../packages/shared/src/cache-warming.js";
import { formatBytes } from "../../../../packages/shared/src/file-uploads.js";
import { automaticPackingDays } from "../../../../packages/shared/src/packing.js";
import {
  API_CREDENTIAL_CACHE_SECONDS, credentialedApiHosts, credentialedApiProviders, GIT_DIRECT_CACHE_SECONDS,
  type ApiAccessKind, type ApiCredentialGrant, type ApiReach, type EgressApi, type EgressGrant, type GitDirectGrant, type GitDirectRequest,
} from "../../../../packages/shared/src/network.js";
import { forgeWriteTools } from "../../../../packages/shared/src/tool-groups.js";
import { agentRunsOn, agentSessionRefusal, agentToolGroup, handOnRefusal, handsOn, mayStartAgent, namedWorkspaceAgent, passesOn, sessionAgent, workspaceAgents, type ListedWorkspaceAgent, type NamedAgent, type SessionAgent } from "../../../../packages/shared/src/workspace-agents.js";
import { apiAuthorization, apiHostOf, credentialLimits, forgeAuthorization, gitAuthorization, HostCredentials, type HostCredential } from "./credentials.js";
import { HostCredentialError, hostGitCredential } from "../git-credentials.js";
import { HostModelKeys, keyCatalog, keyedModels, type HostModelKey } from "./model-keys.js";
import { modelKeyKind, parseKeyedProvider } from "../../../../packages/shared/src/model-keys.js";
import { GitHubApi, tagWorkflowRuns } from "./github.js";
import type {
  GitHubCommentRequest, GitHubIssueRequest, GitHubIssueResult, GitHubIssueView, GitHubMergeRequest, GitHubMergeResult, GitHubReadRequest, GitPushOperation,
  PushCompleteRequest, PushCompletionResult, PushCredential, PushCredentialRequest, SubmitResult,
} from "../../../../packages/shared/src/types.js";
import { PushRequestError, readPushCommands, sessionBranch, sessionBranchRefusal, validSessionBranch } from "../../../../packages/shared/src/git-push.js";
import { repositoryPath } from "../../../../packages/shared/src/repositories.js";
import { OwnRequests } from "./own.js";
import { OWN_LIBRARY, PersonalLibrary } from "./personal-library.js";
import { OWN_TEMPLATES, PersonalTemplates } from "./personal-templates.js";
import { HostNotifications, type PushSend } from "./notifications.js";
import { meshBody, pipedHeaders, webBody } from "./through.js";
import { DirectGit } from "../git-direct.js";
import type { RelayRequest } from "../egress.js";
import { servesOn, trustsHost } from "../../../../packages/shared/src/mesh-trust.js";
import { PEER_OFF } from "../../../../packages/shared/src/mesh-peers.js";
import { heldOn, workspaceHostOf, workspaceKeys } from "../../../../packages/shared/src/mesh-holders.js";
import type { UserDevice } from "../../../../packages/shared/src/user-log.js";
import { MeshViews } from "./views.js";
import { SessionListings } from "./session-listings.js";
import { HostRooms } from "./rooms.js";
import { runWorkspaceTool, type MessageSource } from "./workspace-tool.js";
import { parseRoomMessage, parseRoomPage, roomHome, RoomRefusal, type MeshRoomAction, type RoomMessage } from "../../../../packages/shared/src/workspace-room.js";
import { ROOM_EXTENSION, roomToolAsk, roomToolLimits, roomToolMessage, type RoomToolMessage } from "../../../../packages/shared/src/room-tool.js";
import { sessionExport, type SessionExport } from "../../../../packages/shared/src/mesh-exports.js";
import { FORMER_LISTED, parseFormerChoice, type FormerBrought, type FormerSession, type FormerSessions } from "../../../../packages/shared/src/mesh-former.js";
import { agentActivityLimits, type AgentActivity, type AgentRecord } from "../../../../packages/shared/src/mesh-agent-activity.js";
import { WORK_MARKER } from "../session.js";

const ALLOWED_FILE = "allowed.json";
const SESSIONS_DIRECTORY = "sessions";
const WORKING_MS = 500;
const IDLE_MS = 1_500;
const PING_MS = 15_000;
const RAW_VIEW_MS = 400;
const FOLLOWED_MS = 2_000;
const ENTRIES_MOST = 200;
const NO_SESSION = "This host has no such session for you";
const NO_WORKSPACE = "This host keeps no such workspace for you";
const AGENT_HOST_SESSIONS_OFF = (inherited: boolean) => `This host's owner turned off agents starting sessions directly on it, outside the sandbox (its setting agentHostSessions)${inherited ? ", and this session runs there, so a session it starts would too" : ""}. `
  + "Start it in the sandbox with host_environment false, or tell the person what you would start there, so the host's owner turns the setting back on or starts it themselves.";
const HOST_SESSIONS_GRANTED = "A session runs directly on a host's computer for the host's own person, and for a member that person granted sessions on the host: another member's runs in its sandbox";
const WATCHED = "watch";
const LISTED = "sessions";
const ACTED = "act:";
const reachedPermissions: Readonly<Record<string, Permission>> = { read: "read", ask: "ask", send: "write", stop: "write", archive: "manage" };
const GIVEN_AT_ONCE = 50;
const EVENTS_KEPT = 200;
const EVENT_ACTION = /^[a-z][a-z_.]{0,63}$/;
const EVENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const ARCHIVED = "This session is archived: unarchive it first";
const PACK_SWEEP_MS = 3_600_000;
const THROUGH_MS = 5 * 60_000;
const THROUGH_TIMEOUT = 20_000;
const HOST_GIT_MS = 60_000;
const noCredential = (host: string): string => `This host holds no credential for ${host}: its person adds one with "pikibun mesh credential" (or You → Accounts), or turns on its Git credentials (Machines → this host → Configuration) to use the ones Git on it has, such as after gh auth setup-git`;
const NOT_THROUGH_HERE = "This host uses no credential of its person's for that";
const PACKED_AT_ONCE = 10;
const DAY_MS = 86_400_000;
const BUNDLE_TIMEOUT = 20_000;
const PARCEL_TIMEOUT = 4 * 60_000;
const LENT_LISTED_MS = 10 * 60_000;
const LENT_RETRY_MS = 60_000;
const LENT_CALL_TIMEOUT = 75_000;
const ACROSS_MS = 60_000;
const MEMORY_MS = 30_000;
const WORKSPACE_SCHEDULES_MS = 30_000;
const DATABASE_MS = 20_000;
const ROOM_MS = 8_000;
const COPY_MS = 24 * 3_600_000;
const SCHEDULE_RETRY_MS = 5 * 60_000;
const SCHEDULE_RETRY_FOR_MS = 60 * 60_000;
const NO_DATABASE = "This workspace keeps no database yet: a member offers one of their hosts to keep it (Workspaces → the workspace → Agents → Memory → Database), and an owner or admin chooses it";
const ACROSS_LIST_MS = 15_000;
const ACROSS_CREATE_MS = 120_000;
const ACTS_FOR_NOBODY = "This host acts for you on other hosts only once you let it: on one of your devices, trust it with your own account (Machines, or pikibun mesh serve on one of your hosts). It reaches your sessions on itself only until then";
const OWN_BACKUPS: readonly MeshOwnAction[] = ["backups", "backup-take", "backup-hand", "backup-remove", "backup-keys", "host-storage"];
const OWN_MCP: readonly MeshOwnAction[] = ["mcp", "mcp-add", "mcp-remove", "mcp-discover", "mcp-read-only", "mcp-use", "mcp-sign-in", "mcp-sign-in-finish"];
const OWN_SOURCES: readonly MeshOwnAction[] = ["sources", "source-connect", "source-remove", "source-resolve", "source-sign-in", "source-sign-in-finish"];
const OWN_FORMER: readonly MeshOwnAction[] = ["former-sessions", "former-bring"];
const NOT_RUNNING_TO_GIVE = "This host gives sessions while it runs (\"pikibun connect\", or the app's host)";
const boundItem = (source: LentSource): BoundItem => ({ id: source.item, type: source.type, title: source.title, url: source.url });
const NO_PARCEL = "That host has set nothing aside for this one under that name, or it waited longer than fifteen minutes";
const BUNDLE_RETRY_MS = 60_000;
const BUNDLE_WAIT_MS = 1_500;
const BUNDLE_PEERS = 12;
const WORKSPACE_SKILLS = "workspace:workspace";
const SKILLS_A_SOURCE = 20;

export interface SessionEvent {
  id: string;
  actor: string;
  action: string;
  detail?: Record<string, unknown>;
  at: string;
}

interface KeptSession {
  grants: Record<string, SessionRole>;
  title?: string;
  naming?: true;
  parent?: string;
  pull?: KeptPull;
  brief?: true;
  archivedAt?: string;
  packedAt?: string;
  activity?: SessionActivity;
  activityAt?: string;
  share?: { secret: string; createdAt: string };
  excerpts?: KeptExcerpt[];
  events: SessionEvent[];
}

interface KeptExcerpt { id: string; secret: string; createdAt: string; entries: string[] }

function keptExcerpts(value: unknown): KeptExcerpt[] {
  const kept: KeptExcerpt[] = [];
  for (const item of Array.isArray(value) ? value.slice(-excerptLimits.links) : []) {
    const input = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : undefined;
    const entries = Array.isArray(input?.entries) ? input.entries.filter((entry): entry is string => typeof entry === "string" && EXCERPT_ENTRY.test(entry)).slice(0, excerptLimits.messages) : [];
    if (!input || typeof input.id !== "string" || !EXCERPT_ID.test(input.id) || typeof input.secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(input.secret)
      || typeof input.createdAt !== "string" || input.createdAt.length > 40 || !entries.length || kept.some(other => other.id === input.id)) continue;
    kept.push({ id: input.id, secret: input.secret, createdAt: input.createdAt, entries });
  }
  return kept;
}

function sharedOf(view: SessionView): SessionView["entries"] {
  const shared = new Set(view.conversations.filter(conversation => conversation.mode === "write").map(conversation => conversation.id));
  return view.entries.filter(entry => entry.conversationId === undefined || shared.has(entry.conversationId));
}

function sameSecret(held: string, given: Buffer): boolean {
  const bytes = Buffer.from(held);
  return bytes.length === given.length && timingSafeEqual(bytes, given);
}

interface KeptPull extends MeshSessionPull { repository: string; checkedAt: string }

function listedPart(kept: KeptSession | undefined): string {
  if (!kept) return "";
  return JSON.stringify([kept.title, kept.archivedAt, kept.packedAt, kept.brief, kept.pull?.url, kept.pull?.state, kept.parent, kept.archivedAt ? undefined : [kept.activity, kept.activityAt]]);
}

const PULL_CHECK_MS = 5 * 60_000;
const PULL_SEARCH_MS = 7 * 24 * 60 * 60_000;
const PULL_IDLE_MS = 24 * 60 * 60_000;

export function pullOfRepository(url: string, repository: string): boolean {
  const wanted = repository.toLowerCase().split("/").filter(Boolean);
  let path: string[];
  try { path = new URL(url).pathname.split("/").filter(Boolean).map(part => decodeURIComponent(part).toLowerCase()); } catch { return false; }
  let at = 0;
  for (const part of path) if (at < wanted.length && part === wanted[at]) at++;
  return wanted.length > 0 && at === wanted.length && path[0] === wanted[0];
}

function pullFollows(kept: KeptPull | undefined, repository: string, pull: BranchPull): boolean {
  if (!kept || livePull(pull)) return true;
  if (pull.url === kept.url) return pull.state !== kept.state;
  return repository.toLowerCase() === kept.repository.toLowerCase() && pull.number > kept.number;
}

function keptPull(value: unknown): KeptPull | undefined {
  const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const pull = input ? parseMeshSessionPull({ url: input.url, number: input.number, state: input.state }) : null;
  if (!input || !pull || typeof input.repository !== "string" || input.repository.length > 300 || !pullOfRepository(pull.url, input.repository)
    || typeof input.checkedAt !== "string" || input.checkedAt.length > 40 || !Number.isFinite(Date.parse(input.checkedAt))) return undefined;
  return { ...pull, repository: input.repository, checkedAt: input.checkedAt };
}

function sessionTitle(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 200 || /[\x00-\x1f\x7f]/.test(value)) return undefined;
  return value.trim() || undefined;
}

function keptSession(value: unknown): KeptSession {
  const kept: KeptSession = { grants: {}, events: [] };
  const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  if (input?.version !== 1) return kept;
  const given = input.grants && typeof input.grants === "object" && !Array.isArray(input.grants) ? input.grants as Record<string, unknown> : {};
  for (const [person, role] of Object.entries(given)) if (OPERATION_ID.test(person) && isSessionRole(role)) kept.grants[person] = role;
  const title = sessionTitle(input.title);
  if (title) kept.title = title;
  if (input.naming === true && !title) kept.naming = true;
  const pull = keptPull(input.pull);
  if (pull) kept.pull = pull;
  if (typeof input.parent === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}(?:\.[A-Za-z0-9_-]{43})?$/.test(input.parent)) kept.parent = input.parent;
  if (input.brief === true) kept.brief = true;
  const share = input.share && typeof input.share === "object" && !Array.isArray(input.share) ? input.share as Record<string, unknown> : undefined;
  if (share && typeof share.secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(share.secret) && typeof share.createdAt === "string" && share.createdAt.length <= 40) kept.share = { secret: share.secret, createdAt: share.createdAt };
  const excerpts = keptExcerpts(input.excerpts);
  if (excerpts.length) kept.excerpts = excerpts;
  if ((sessionActivities as readonly unknown[]).includes(input.activity)) kept.activity = input.activity as SessionActivity;
  for (const key of ["archivedAt", "packedAt", "activityAt"] as const) {
    const at = input[key];
    if (typeof at === "string" && at.length <= 40 && Number.isFinite(Date.parse(at))) kept[key] = at;
  }
  if (!kept.archivedAt) delete kept.packedAt;
  for (const item of Array.isArray(input.events) ? input.events.slice(-EVENTS_KEPT) : []) {
    const event = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : undefined;
    if (!event || typeof event.id !== "string" || !EVENT_ID.test(event.id) || typeof event.actor !== "string" || !OPERATION_ID.test(event.actor)
      || typeof event.action !== "string" || !EVENT_ACTION.test(event.action) || typeof event.at !== "string" || event.at.length > 40 || !Number.isFinite(Date.parse(event.at))) continue;
    const detail = event.detail && typeof event.detail === "object" && !Array.isArray(event.detail) ? event.detail as Record<string, unknown> : undefined;
    kept.events.push({ id: event.id, actor: event.actor, action: event.action, ...(detail ? { detail } : {}), at: event.at });
  }
  return kept;
}

export interface MeshSessionsOptions {
  log?: LogLine;
  now?: () => number;
  served?: ServerSessions;
  host?: HostFacet;
  mcp?: RemoteMcpTransport;
  push?: PushSend;
}

export interface AdoptedSession {
  session: string;
  title: string;
  createdAt: string;
  member: string;
  person?: string;
  name?: string;
  outcome: "given" | "gives" | "stays";
  reason?: string;
}

export interface Adoption {
  workspace: string;
  name: string;
  importer: { person: string; name?: string };
  source: ImportSource;
  given: boolean;
  sessions: AdoptedSession[];
}

export interface ServerMadeWorkspace {
  workspace: string;
  sessions: number;
  imported: { id: string; name: string }[];
}

interface Asker {
  person: string;
  device?: string;
  proven?(): boolean;
}

const UNPROVEN = "A browser's key is answered only on a connection that proved it";
const MISPROVEN = "This connection proved a key that isn't a browser's: only a browser connects with a key it proves";

interface Followed {
  id: string;
  state: WorkspaceLogState;
}

function pullRepository(followed: Followed, pull: KeptPull): MeshRepository | undefined {
  const named = workspaceRepositories(followed.state.settings).filter(item => item.fullName.toLowerCase() === pull.repository.toLowerCase());
  let host = "";
  try { host = new URL(pull.url).host.toLowerCase(); } catch { host = ""; }
  const forgeHost = (item: MeshRepository) => (item.provider === "azure-devops" ? "dev.azure.com" : item.provider === "bitbucket" ? "bitbucket.org" : item.host.toLowerCase());
  return named.find(item => forgeHost(item) === host) ?? named[0];
}

function forgePullView(repository: string, pull: KeptPull, summary: ForgePullSummary): GitHubIssueView {
  return {
    repository, number: pull.number, url: pull.url, title: summary.title, state: summary.state === "merged" || summary.state === "closed" ? "closed" : "open",
    author: summary.author, createdAt: summary.createdAt, body: summary.body.slice(0, 65_536), labels: [], comments: [],
    pullRequest: { draft: summary.state === "draft", merged: summary.state === "merged", mergeable: null, mergeableState: "unknown",
      head: { ref: summary.head, sha: "", repository: null }, base: { ref: summary.base, sha: "" }, reviews: [], reviewComments: [], checks: [] },
  };
}

interface Judged {
  decision: SessionDecision;
  workspace: Followed | undefined;
  standing: SessionStanding;
}

function titled(title: string): Pick<Allowed, "title"> {
  const line = askingTitle(title);
  return line ? { title: line } : {};
}

function asking(session: string, title: string | undefined): Pick<AllowedMarks, "fromSession" | "fromTitle"> {
  const line = title === undefined ? "" : askingTitle(title);
  return session ? { fromSession: session, ...(line ? { fromTitle: line } : {}) } : {};
}

function plain(value: unknown, most: number, fallback: string): string {
  const text = typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, most).trim() : "";
  return text || fallback;
}

function formerItem(made: ServerMade): Omit<FormerSession, "outcome" | "reason"> {
  const { session, model } = made.binding;
  return {
    session: made.id, title: plain(session.title, 200, "Untitled session"), createdAt: plain(session.createdAt, 40, new Date(0).toISOString()), workspace: plain(session.workspaceId, 128, "unknown"),
    member: plain(session.ownerId, 128, "unknown"), model: { provider: plain(model.provider, 100, "unknown"), modelId: plain(model.modelId, 200, "unknown") },
    ...(session.hostEnvironment === true ? { onHost: true as const } : {}),
  };
}

function refusalText(decision: SessionDecision, action: string): string {
  if (decision.refusal === "device") return "This host's copy of that person's log no longer lists this device";
  if (decision.refusal === "expired") return "This browser's key has expired: enrol it again from one of your devices";
  if (decision.refusal === "unproven") return UNPROVEN;
  if (decision.refusal === "off") return PEER_OFF;
  if (decision.refusal === "owner-left") return "This session's owner is no longer a member of its workspace, so it answers nobody";
  if (decision.refusal === "owner") return `Only a session's owner may ${action} it`;
  if (decision.refusal === "manager") return `Only a session's owner, or an owner or admin of its workspace, may ${action} it`;
  return `Your role in this session's workspace (${decision.role ?? "none"}) doesn't let you ${action} it`;
}

export function startingRepositories(chosen: readonly { repository: MeshRepository; ref?: string }[]): string {
  const folders = startingFolders(chosen.map(item => item.repository));
  const lines = chosen.map(({ repository, ref }, index) => {
    const remote = meshRepositoryRemote(repository);
    const folder = folders[index]!;
    return `- ${repository.host}/${repository.fullName}${ref ? ` at ${ref}` : ""}: git clone ${remote} ${folder}${ref ? ` && git -C ${folder} checkout ${ref}` : ""}`;
  });
  return "This session was started with repositories of its workspace that its person chose. Its host clones each into the worktree before the first message, "
    + "in the folder named here, at what is named. Where a folder is missing (a session that runs directly on its host's computer clones them itself), "
    + `clone it first, then work from there:\n${lines.join("\n")}`;
}

export function startingClones(chosen: readonly { repository: MeshRepository; ref?: string }[]): StartClone[] {
  const folders = startingFolders(chosen.map(item => item.repository));
  return chosen.map(({ repository, ref }, index) => ({ path: folders[index]!, url: meshRepositoryRemote(repository), ref: ref ?? null }));
}

export class MeshSessions {
  readonly #failures: FailureLog;
  readonly #ledger: AllowedLedger;
  readonly #views = new MeshViews();
  readonly #listings: SessionListings;
  readonly #roomReaders: SessionListings;
  readonly #rooms: HostRooms;
  readonly #records = new Map<string, KeptSession>();
  readonly #raw = new Map<string, { at: number; view: Promise<SessionView> }>();
  readonly #followed = new Map<string, { at: number; version: number; log: string }>();
  readonly #starting = new Map<string, HostedSession>();
  readonly #changing = new Map<string, Promise<void>>();
  readonly #stopping = new AbortController();
  readonly #namings = new Set<Promise<void>>();
  readonly #pullChecks = new Set<string>();
  readonly #pullSearches = new Map<string, number>();
  readonly #between: SessionsBetween;
  readonly #schedules: HostSchedules;
  readonly #unattended: UnattendedRuns;
  readonly #now: () => number;
  readonly #served: ServerSessions;
  #adopting: Promise<unknown> = Promise.resolve();
  #runtime?: SessionRuntime;
  #reviewed = -1;
  #reviewing?: Promise<void>;

  readonly #unpackable = new Set<string>();
  readonly #through = new Map<string, { at: number; address: MeshAddress | null }>();
  readonly #hostGit = new Map<string, { at: number; credential?: HostCredential }>();
  #sweeping?: ReturnType<typeof setInterval>;
  #scheduling?: ReturnType<typeof setInterval>;

  readonly credentials: HostCredentials;
  readonly modelKeys: HostModelKeys;
  readonly bundles: HostBundles;
  readonly library: PersonalLibrary;
  readonly templates: PersonalTemplates;
  readonly backups: HostBackups;
  readonly claims: HostClaims;
  readonly mcp: HostMcp;
  readonly #ownServers: PersonalMcp;
  readonly databases: HostDatabase;
  readonly #memories = new Map<string, { at: number; prompt?: WorkspaceMemoryPrompt }>();
  memoryReader = new RepositoryMemoryReader();
  readonly #copied = new Map<string, number>();
  readonly sources: HostSources;
  readonly #lentTools = new Map<string, { at: number; listed?: Pick<RemoteMcpSessionServer, "tools" | "readOnlyTools"> }>();
  readonly #lentFetches = new Map<string, Promise<Pick<RemoteMcpSessionServer, "tools" | "readOnlyTools"> | undefined>>();
  readonly #parcels: HostParcels;
  readonly #bundleMisses = new Map<string, number>();
  readonly #bundleFetches = new Map<string, Promise<Bundle | undefined>>();
  readonly own: OwnRequests;
  readonly notifications: HostNotifications;
  readonly host: HostFacet | undefined;
  readonly #pushes = new Map<string, { session: string; approval: string; repository: MeshRepository; operation: GitPushOperation; at: number }>();

  constructor(private readonly directory: string, private readonly logs: MeshLogs, private readonly endpoint: MeshEndpoint | undefined, options: MeshSessionsOptions = {}) {
    this.#failures = new FailureLog(options.log);
    this.#listings = new SessionListings(endpoint, (context, error) => this.#failures.report(context, error));
    this.#roomReaders = new SessionListings(endpoint, (context, error) => this.#failures.report(context, error), "room-changed");
    this.#now = options.now ?? Date.now;
    this.#ledger = new AllowedLedger(join(directory, ALLOWED_FILE), this.#now);
    this.#served = options.served ?? { directory: join(dirname(directory), "runner") };
    this.credentials = new HostCredentials(directory);
    this.modelKeys = new HostModelKeys(directory);
    this.bundles = new HostBundles(directory);
    this.library = new PersonalLibrary({ directory, logs, ...(endpoint ? { endpoint } : {}), bundles: this.bundles, now: this.#now, failures: this.#failures,
      describe: (kind, name, files, description) => this.describeBundle(kind, name, files, description) });
    this.templates = new PersonalTemplates({ directory, logs, ...(endpoint ? { endpoint } : {}), now: this.#now, failures: this.#failures });
    this.backups = new HostBackups(directory);
    this.#parcels = new HostParcels(directory, this.#now);
    this.claims = new HostClaims(logs, this.credentials, this.#now);
    const host = options.host;
    this.mcp = new HostMcp(directory, this.#now, options.mcp ?? publicHttpsTransport(undefined, {
      fakeIp: async () => (host ? (host.config ? await host.config() : (await host.describe()).config).fakeIpTunnels : false),
    }));
    this.#ownServers = new PersonalMcp({ store: this.mcp, logs, ...(endpoint ? { endpoint } : {}), now: this.#now, failures: this.#failures,
      patience: () => delay(BUNDLE_WAIT_MS, undefined, { signal: this.#stopping.signal, ref: false }).catch(() => undefined) });
    this.sources = new HostSources(directory, this.#now);
    this.databases = new HostDatabase(directory, this.#now);
    this.#rooms = new HostRooms(directory, this.#now);
    this.host = options.host;
    this.notifications = new HostNotifications(directory, logs, endpoint, this.#now, this.#failures, {
      reads: async (person, session) => {
        const judged = await this.#judge({ person }, session, "read");
        return Boolean(judged.workspace) && judged.decision.allowed;
      },
      described: async session => {
        const followed = await this.#workspace(session.workspace);
        if (!followed) return undefined;
        const kept = await this.#record(session.id);
        return { title: plain(kept.title ?? session.title, 200, "Untitled session"), workspace: plain(followed.state.name, 100, "A workspace"), log: followed.id };
      },
      shares: async (person, workspace) => {
        const followed = await this.#workspace(workspace);
        const { person: mine } = await this.logs.me();
        return followed && followed.state.roles[person] && followed.state.roles[mine] ? plain(followed.state.name, 100, "A workspace") : undefined;
      },
      off: async (person, device, log) => this.logs.deviceOff((await this.#workspace(log).catch(() => undefined))?.state, person, device),
    }, options.push);
    this.own = new OwnRequests(logs, endpoint, this.credentials, this.#now, this.#failures, options.host, this.bundles, {
      handles: action => OWN_BACKUPS.includes(action) || OWN_MCP.includes(action) || OWN_SOURCES.includes(action) || OWN_FORMER.includes(action) || OWN_LIBRARY.includes(action) || OWN_TEMPLATES.includes(action)
        || action === "agent-activity" || this.notifications.handles(action),
      share: () => Promise.all([this.library.share(), this.templates.share()]).then(() => undefined),
      perform: (action, body, peer) => (this.notifications.handles(action) ? this.notifications.perform(action, body, peer) : OWN_MCP.includes(action) ? this.ownMcp(action, body)
        : OWN_LIBRARY.includes(action) ? this.library.perform(action, body, peer)
        : OWN_TEMPLATES.includes(action) ? this.templates.perform(action, body, peer)
        : OWN_SOURCES.includes(action) ? this.ownSources(action, body) : OWN_FORMER.includes(action) ? this.#ownFormer(action, body, peer)
        : action === "agent-activity" ? this.agentActivity().then(record => ({ ...record })) : this.#ownBackups(action as "backups", body)),
    }, this.claims, undefined, this.modelKeys, this.backups);
    const hosting = this.#betweenHost();
    this.#unattended = new UnattendedRuns(directory, () => hosting.now(), (context, error) => hosting.report(context, error));
    const between = recordingUnattended(hosting, this.#unattended);
    this.#between = new SessionsBetween(directory, between);
    this.#schedules = new HostSchedules(directory, between);
  }

  #betweenHost(): Omit<BetweenHost, "unattended"> {
    return {
      device: this.logs.device,
      now: () => this.#now(),
      listed: async workspace => {
        const listed: HostedSession[] = [];
        for (const hosted of await this.#serving().sessions()) if (await this.#current(hosted.workspace) === workspace) listed.push(hosted);
        return listed;
      },
      all: () => this.#serving().sessions(),
      workspaces: person => this.#startsFor(person),
      reads: person => this.#readsFor(person),
      session: id => this.#serving().session(id),
      workspace: async session => (await this.#workspace(session.workspace))?.id,
      permissions: async (person, session) => {
        const judged = await this.#judge({ person }, session, "read");
        return judged.workspace && judged.decision.allowed ? [...judged.decision.permissions] : [];
      },
      kept: async session => {
        const kept = await this.#record(session.id);
        return { title: plain(kept.title ?? session.title, 200, "Untitled session"), archived: Boolean(kept.archivedAt), ...(kept.parent ? { parent: kept.parent } : {}),
          ...(kept.activity ? { activity: kept.activity } : {}) };
      },
      view: async (session, writes) => this.#views.whole(await this.#rawView(session.id), { brief: false, writes }),
      submit: async (session, person, mode, input) => {
        if ((await this.#record(session.id)).archivedAt) throw new RunnerError(409, ARCHIVED);
        const answer = await this.#serving().act(session.id, mode, person, input) as SubmitResult;
        this.#raw.delete(session.id);
        if (mode === "submit") this.notifications.sent(session.id, person);
        return answer;
      },
      stop: async (session, person) => {
        const answer = await this.#serving().act(session.id, "stop", person, {}) as { stopped?: unknown } | null;
        this.#raw.delete(session.id);
        return typeof answer?.stopped === "number" ? answer.stopped : 0;
      },
      archive: (session, person) => this.#oneAtATime(session.id, async () => {
        const kept = await this.#record(session.id);
        if (kept.archivedAt) return;
        await this.#serving().act(session.id, "stop", person, {}).catch(() => undefined);
        await this.#serving().act(session.id, "tunnel", person, { action: "stop", reason: "archived" }).catch(() => undefined);
        await this.#saveRecord(session.id, this.#noted({ ...kept, archivedAt: new Date(this.#now()).toISOString() }, person, "session.archived", { by: "a session" }));
      }),
      start: (origin, person, input) => this.#startChild(origin, person, input),
      reached: async (person, workspace, action, from, session) => {
        const standing = session ? { owner: session.owner, grants: await this.#sessionGrants(session.id) } : undefined;
        this.#allow({ person }, workspace, `${REACHED}${action}`, session, standing, true, { fromWorkspace: from.workspace, ...asking(from.session, from.title),
          ...(session ? titled((await this.#record(session.id)).title ?? session.title) : {}) });
      },
      sandboxed: async session => {
        const runtime = this.#serving();
        return session ? runtime.sandboxed?.(session.id) : runtime.sandboxes;
      },
      models: () => this.#serving().models(),
      childModels: async session => {
        const followed = await this.#workspace(session.workspace);
        return followed ? workspaceSessionSetting(followed.state.settings, "child-sessions").childModels : false;
      },
      agents: async workspace => {
        const settings = (await this.#workspace(workspace))?.state.settings ?? {};
        const agents = await Promise.all(workspaceAgents(settings).map(agent => namedWorkspaceAgent(settings, agent.name)));
        return agents.filter((agent): agent is ListedWorkspaceAgent => agent !== undefined);
      },
      autoModels: async (workspace, person) => {
        const followed = await this.#workspace(workspace);
        return followed && extensionSwitchOn(AUTO_MODE_SOURCE, workspaceExtensions(followed.state)) ? this.autoModels(followed, person) : undefined;
      },
      takes: async (workspace, person) => {
        const followed = await this.#workspace(workspace);
        return Boolean(followed && await this.#takes(person, followed));
      },
      across: {
        reach: (workspace, person) => this.#reachAcross(workspace, person),
        ask: (device, person, workspace, action, body) => this.#askAcross(device, person, workspace, action, body),
      },
      database: async (session, person, action, body) => {
        const followed = await this.#workspace(session.workspace);
        if (!followed) throw new RunnerError(404, "This host doesn't follow the session's workspace");
        return this.#databaseCall(followed, person, action, body);
      },
      name: async person => plain((await this.logs.store.user(person))?.settings.name, 60, "").replace(/[[\]]/g, "") || undefined,
      admission: (session, person, requestId) => admission(session, person, requestId),
      host: async () => {
        const me = await this.logs.me();
        const described = await this.host?.hardware?.().catch(() => undefined);
        return { name: plain(me.state.devices.find(device => device.key === this.logs.device)?.name, 100, "This host"), owner: me.person, sandboxed: this.host?.unsandboxed === false,
          ...(described ? { hardware: described.hardware, gpu: described.gpu } : {}) };
      },
      descriptions: async workspace => {
        const followed = await this.#workspace(workspace);
        return new Map((followed ? await this.logs.describedHosts(followed.state) : []).flatMap(host => (host.description.text ? [[host.device, host.description.text] as const] : [])));
      },
      ownHosts: async person => new Set((await this.logs.store.user(person))?.devices.filter(device => device.kind === "host").map(device => device.key) ?? []),
      report: (context, error) => this.#failures.report(context, error),
    };
  }

  async #owner(person: string, settings: Readonly<Record<string, unknown>> | undefined): Promise<RuntimeStart["owner"]> {
    const git = gitIdentity(settings);
    const mine = person === (await this.logs.me()).person;
    const env = mine ? environment((await this.logs.preferences.kept(person)).environment?.value) : undefined;
    return { person, name: plain(settings?.name, 100, "Pikibun member"), email: git.email ?? `${person}@person.pikibun.invalid`, ...(git.name ? { gitName: git.name } : {}),
      ...(env && Object.keys(env).length ? { env } : {}) };
  }

  async #startChild(origin: { id: string; workspace: string; title?: string }, person: string,
    input: { title: string; model: { provider: string; modelId: string }; agent?: NamedAgent; regular?: true; sandboxed?: true; onHost?: Exclude<HostEnvironment, "unsandboxed">; fromWorkspace?: string }): Promise<HostedSession> {
    const runtime = this.#serving();
    const workspace = await this.#workspace(origin.workspace);
    if (!workspace || !await this.#takes(person, workspace)) throw new RunnerError(403, "This host takes no session of yours in this workspace: its person hasn't shared it with the workspace, or you start none there");
    const user = await this.logs.store.user(person);
    const host = await this.logs.me();
    const sandboxes = this.host?.unsandboxed === false;
    const mayOnHost = input.onHost !== undefined && sandboxes
      && (person === host.person || (input.onHost === "asked" && (await this.#granted(workspace, person)).sessions));
    if (input.onHost === "asked" && !mayOnHost) {
      if (sandboxes) throw new RunnerError(403, HOST_SESSIONS_GRANTED);
      if (!this.host) throw new RunnerError(409, "This host runs no session directly on its computer");
    }
    if (mayOnHost && this.host && !(this.host.config ? await this.host.config() : (await this.host.describe()).config).agentHostSessions) {
      throw new RunnerError(403, AGENT_HOST_SESSIONS_OFF(input.onHost === "inherited"));
    }
    const onHost = mayOnHost || (isPersonal(workspace.id, person) && sandboxes && input.sandboxed !== true);
    const held = origin.id && !origin.id.includes(".") ? handsOn((await runtime.session(origin.id))?.agent) : undefined;
    const named = input.agent && await this.#agentNamed(workspace, input.agent, input.model).catch(error => { throw error instanceof MeshError ? new RunnerError(error.status, error.message) : error; });
    if (held && named && (input.fromWorkspace !== undefined || !mayStartAgent(held, named))) throw new RunnerError(403, handOnRefusal(held, `it doesn't start @${named.name}`));
    const agent = named ?? (input.regular && input.fromWorkspace === undefined ? passesOn(held) : held);
    const hosted = await runtime.start({
      id: `s${randomBytes(16).toString("hex")}`, workspace: workspace.id, title: input.title, model: input.model,
      owner: await this.#owner(person, user?.settings), host: { device: this.logs.device, person: host.person },
      ...(onHost ? { onHost: true as const } : {}), ...(agent ? { agent } : {}),
    });
    const hostEnvironment: HostEnvironment | undefined = mayOnHost && input.onHost ? input.onHost : this.host?.unsandboxed === true ? "unsandboxed" : undefined;
    const asker = asking(origin.id, origin.title);
    const marks: AllowedMarks = { ...(hostEnvironment ? { hostEnvironment } : {}), ...(input.fromWorkspace ? { fromWorkspace: input.fromWorkspace } : {}), ...(asker.fromTitle ? { fromTitle: asker.fromTitle } : {}) };
    this.#allow({ person }, workspace.id, STARTED, hosted, undefined, true, { ...marks, ...asker, ...(hostEnvironment || input.fromWorkspace ? titled(hosted.title) : {}) });
    const brief = workspaceSessionSetting(workspace.state.settings, "transcripts").toolOutput === "brief";
    await this.#oneAtATime(hosted.id, async () => this.#saveRecord(hosted.id, this.#noted({ ...await this.#record(hosted.id), ...(origin.id ? { parent: origin.id } : {}), ...(brief ? { brief: true as const } : {}) },
      person, "session.created", { ...(origin.id ? { parent: origin.id } : { by: "a workspace schedule" }), ...(agent ? { agent: `@${agent.name}` } : {}), ...marks })));
    this.#listings.changed(workspace.id);
    return hosted;
  }

  crossSessions(session: HostedSession, request: SessionsToolRequest): Promise<SessionsToolResult> {
    return this.#between.ask(session, request);
  }

  async database(request: MeshDatabaseRequest, peer: string, asked: MeshAsked): Promise<MeshResponse> {
    await this.review();
    const followed = await this.#reached(request.workspace, request.person, peer);
    if (!followed || !followed.state.roles[request.person]) throw new MeshError(404, NO_WORKSPACE);
    const user = await this.logs.store.user(request.person);
    const standing = deviceStanding(user, peer, this.#now(), asked.proven());
    const host = standing === "enrolled" ? undefined : await this.#hostOf(followed.state, peer);
    if (standing !== "enrolled" && !(host && servesOn(user, peer))) throw new MeshError(403, "That person hasn't let the asking device act for them");
    const body = request.body ? await asked.body() : {};
    try { return { type: "session", status: 200, body: await this.#databaseAct(followed, request.person, request.action, body, peer) }; }
    catch (error) {
      if (error instanceof DatabaseRefusal || error instanceof RunnerError) return { type: "session", status: error.status, body: { error: plain(error.message, 1000, "The workspace's database refused that") } };
      throw error;
    }
  }

  #admin(state: WorkspaceLogState, person: string): boolean {
    return state.roles[person] === "owner" || state.roles[person] === "admin";
  }

  async #databaseAct(followed: Followed, person: string, action: MeshDatabaseAction, body: unknown, peer?: string): Promise<unknown> {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const home = databaseHome(followed.state);
    if (action === "copy") return { copy: await this.databases.latestCopy(followed.id) ?? null };
    if (action === "keep") {
      if (!home || home.device !== peer) throw new DatabaseRefusal(403, "Only the host that keeps this workspace's database sends copies of it");
      return { kept: await this.databases.keepCopy(followed.id, input.copy) };
    }
    if (!home) throw new DatabaseRefusal(404, NO_DATABASE);
    if (home.device !== this.logs.device) throw new DatabaseRefusal(409, "This host doesn't keep this workspace's database: another host does");
    await this.#bootstrap(followed);
    const at = new Date(this.#now()).toISOString();
    const enabled = extensionSwitchOn("piki:memory", workspaceExtensions(followed.state));
    const admin = this.#admin(followed.state, person);
    const store = workspaceMemoryStore(followed.state.settings);
    if (store.kind !== "database" && (action === "memory-note" || action === "memory-update" || action === "memory-resolve")) throw new DatabaseRefusal(409, keptElsewhere(store));
    if (action === "memory") {
      const view = memoryView(await this.databases.read(followed.id), enabled, admin);
      return store.kind === "database" ? view : { ...view, notes: [], pendingNotes: 0, repository: memoryPlace(store) };
    }
    if (action === "memory-note") {
      if (!startsSessions(followed.state, person)) throw new DatabaseRefusal(403, "A viewer proposes no notes for the workspace's memory");
      const session = typeof input.session === "string" && input.session.length <= 200 ? input.session : null;
      return this.databases.change(followed.id, doc => {
        const made = addNote(doc, { id: randomBytes(12).toString("base64url"), author: person, session, ...(typeof input.sessionTitle === "string" ? { sessionTitle: input.sessionTitle } : {}),
          text: typeof input.text === "string" ? input.text : "", at });
        return { doc: made.doc, answer: { note: made.note, view: memoryView(made.doc, enabled, admin) } };
      });
    }
    if (action === "memory-update" || action === "memory-resolve") {
      if (!admin) {
        throw new DatabaseRefusal(403, action === "memory-update" ? "Only the workspace's owners and admins change its memory and instructions: propose a note instead"
          : "Only the workspace's owners and admins accept or dismiss notes");
      }
      return this.databases.change<unknown>(followed.id, doc => {
        if (action === "memory-update") {
          const accept = input.accept === undefined ? [] : noteIds(input.accept as string | string[]);
          const saved = saveMemory(doc, person, { instructions: input.instructions, memory: input.memory }, input.revision, accept, at);
          return { doc: saved.doc, answer: { accepted: saved.accepted, view: memoryView(saved.doc, enabled, admin) } };
        }
        const status = input.status as (typeof memoryNoteResolutions)[number];
        const done = resolveNotes(doc, person, noteIds(input.notes as string | string[]), status, at);
        return { doc: done.doc, answer: { resolved: done.resolved, view: memoryView(done.doc, enabled, admin) } };
      });
    }
    return this.#scheduleAct(followed, person, action, input, at);
  }

  async #scheduleAct(followed: Followed, person: string, action: MeshDatabaseAction, input: Record<string, unknown>, _at: string): Promise<unknown> {
    const admin = this.#admin(followed.state, person);
    if (action === "schedules") return { schedules: (await this.databases.read(followed.id)).schedules };
    const id = typeof input.id === "string" ? input.id : null;
    if (action === "schedule-put") {
      if (!startsSessions(followed.state, person)) throw new DatabaseRefusal(403, "A viewer makes no schedules");
      const change = input.change && typeof input.change === "object" && !Array.isArray(input.change) ? input.change as ScheduleChange : {};
      return this.databases.change<unknown>(followed.id, doc => {
        const existing = id === null ? undefined : doc.schedules.find(item => item.id === id);
        if (existing && existing.owner !== person && !admin) throw new DatabaseRefusal(403, "Only a schedule's owner, or an owner or admin of the workspace, changes it");
        const put = putSchedule(doc, person, id, change, this.#now(), randomBytes(12).toString("base64url"));
        return { doc: put.doc, answer: { schedule: put.schedule } };
      });
    }
    const schedule = (await this.databases.read(followed.id)).schedules.find(item => item.id === id);
    if (!schedule) throw new DatabaseRefusal(404, "This workspace has no such schedule");
    if (schedule.owner !== person && !admin) throw new DatabaseRefusal(403, "Only a schedule's owner, or an owner or admin of the workspace, deletes or runs it");
    if (action === "schedule-remove") {
      return this.databases.change<unknown>(followed.id, doc => ({ doc: { ...doc, schedules: doc.schedules.filter(item => item.id !== schedule.id) }, answer: { deleted: schedule.id } }));
    }
    if (action === "schedule-run") return { schedule: await this.#runWorkspaceSchedule(followed, schedule) };
    throw new DatabaseRefusal(400, "That isn't something a workspace's database does");
  }

  async #runWorkspaceSchedule(followed: Followed, schedule: WorkspaceScheduleRow, due = false): Promise<WorkspaceScheduleRow | undefined> {
    let session: string | undefined;
    let error: RunnerError | undefined;
    const body = { schedule: { id: schedule.id, name: schedule.name, content: schedule.content, access: schedule.access, oneShot: schedule.oneShot, model: schedule.model,
      ...(schedule.thinkingLevel ? { thinkingLevel: schedule.thinkingLevel } : {}) } };
    try {
      if (schedule.host === this.logs.device) session = (await this.#between.runScheduled(schedule.owner, followed.id, body)).session;
      else {
        const me = await this.logs.me();
        const owner = await this.logs.store.user(schedule.owner);
        if (schedule.owner !== me.person && !servesOn(owner, this.logs.device)) {
          throw new RunnerError(403, "The host that keeps this workspace's database acts for the schedule's owner only once they let it: they trust it with their own account");
        }
        session = ((await this.#askAcross(schedule.host, schedule.owner, followed.id, "schedule-run", body)) as { session?: string }).session;
      }
    } catch (failed) {
      if (!(failed instanceof RunnerError)) throw failed;
      error = failed;
    }
    const pause = error !== undefined && (error.status === 403 || error.status === 404 || error.status === 410);
    const now = this.#now();
    return this.databases.change(followed.id, doc => {
      let changed: WorkspaceScheduleRow | undefined;
      const schedules = doc.schedules.map(item => {
        if (item.id !== schedule.id) return item;
        const { retryingSince, ...rest } = item;
        let timing: Partial<WorkspaceScheduleRow> = {};
        let said = error ? plain(error.message, 300, "The run failed") : null;
        if (pause) timing = { enabled: false, nextRunAt: null };
        else if (due && error && retryingSince && now - Date.parse(retryingSince) < SCHEDULE_RETRY_FOR_MS) timing = { nextRunAt: new Date(now + SCHEDULE_RETRY_MS).toISOString(), retryingSince };
        else if (due) {
          timing = { nextRunAt: item.enabled ? nextScheduleRun(item.cron, item.timeZone, now) : null };
          if (error) said = plain(`Missed: its host didn't take the run for an hour (${error.message})`, 300, "Missed");
        }
        changed = { ...(due || pause ? rest : item), ...timing, lastRunAt: new Date(now).toISOString(), lastError: said,
          lastSessionId: session ? `${session}.${schedule.host}` : item.lastSessionId };
        return changed;
      });
      return { doc: { ...doc, schedules, savedAt: new Date(this.#now()).toISOString() }, answer: changed };
    });
  }

  async runWorkspaceSchedules(): Promise<number> {
    let ran = 0;
    for (const workspace of await this.logs.workspaces()) {
      if (workspace.continued) continue;
      const followed = await this.#workspace(workspace.id);
      if (!followed || databaseHome(followed.state)?.device !== this.logs.device || !await this.databases.has(followed.id)) continue;
      const now = this.#now();
      const due = await this.databases.change(followed.id, doc => {
        const taken = doc.schedules.filter(item => item.enabled && item.nextRunAt !== null && Date.parse(item.nextRunAt) <= now).slice(0, 10);
        if (!taken.length) return { answer: [] as WorkspaceScheduleRow[] };
        const schedules = doc.schedules.map(item => (taken.some(due => due.id === item.id)
          ? { ...item, nextRunAt: new Date(now + SCHEDULE_RETRY_MS).toISOString(), retryingSince: item.retryingSince ?? new Date(now).toISOString(), lastRunAt: new Date(now).toISOString() } : item));
        return { doc: { ...doc, schedules, savedAt: new Date(now).toISOString() }, answer: taken };
      });
      for (const schedule of due) {
        if (!followed.state.roles[schedule.owner] || !startsSessions(followed.state, schedule.owner)) {
          await this.databases.change(followed.id, doc => ({ doc: { ...doc, schedules: doc.schedules.map(item => (item.id === schedule.id
            ? { ...item, enabled: false, nextRunAt: null, lastError: "Paused: its owner may no longer start sessions in this workspace" } : item)) }, answer: undefined }));
          continue;
        }
        const taken = { ...schedule, retryingSince: schedule.retryingSince ?? new Date(now).toISOString() };
        await this.#runWorkspaceSchedule(followed, taken, true).catch(error => this.#failures.report("Running a workspace's schedule failed", error));
        ran++;
      }
    }
    return ran;
  }

  async #bootstrap(followed: Followed): Promise<void> {
    if (await this.databases.has(followed.id)) return;
    const newer = (found: WorkspaceDatabaseDocument, than: WorkspaceDatabaseDocument | undefined) => !than || found.memory.revision > than.memory.revision
      || (found.memory.revision === than.memory.revision && found.savedAt > than.savedAt);
    let best = await this.databases.latestCopy(followed.id);
    if (this.endpoint) {
      const me = await this.logs.me();
      for (const address of (await this.logs.peers([followed.id])).slice(0, 16)) {
        try {
          const answer = await this.endpoint.ask(address, { type: "database", person: me.person, workspace: followed.id, action: "copy" }, "session", { timeoutMs: 5_000 });
          const copy = answer.status === 200 ? (answer.body as { copy?: unknown } | null)?.copy : undefined;
          const parsed = copy ? parseDatabase(copy, followed.id) : undefined;
          if (parsed && newer(parsed, best)) best = parsed;
        } catch { }
      }
    }
    if (best) await this.databases.adopt(followed.id, best);
  }

  async #databaseCall(followed: Followed, person: string, action: MeshDatabaseAction, body: Record<string, unknown>): Promise<unknown> {
    const home = databaseHome(followed.state);
    if (!home) throw new RunnerError(404, NO_DATABASE);
    if (home.device === this.logs.device) {
      try { return await this.#databaseAct(followed, person, action, body, this.logs.device); }
      catch (error) { if (error instanceof DatabaseRefusal) throw new RunnerError(error.status, error.message); throw error; }
    }
    const address = await this.#addressOf(home.device);
    if (!address || !this.endpoint) throw new RunnerError(502, "The host that keeps this workspace's database can't be reached from here");
    let answer;
    try { answer = await this.endpoint.ask(address, { type: "database", person, workspace: followed.id, action, body: true }, "session", { timeoutMs: DATABASE_MS, body }); }
    catch (error) {
      if (error instanceof MeshError) throw new RunnerError(error.status === 403 || error.status === 404 ? error.status : 502, `The host that keeps this workspace's database: ${plain(error.message, 300, "it couldn't be reached")}`);
      throw error;
    }
    if (answer.status !== 200) throw new RunnerError(answer.status, plain((answer.body as { error?: unknown } | null)?.error, 600, "The workspace's database refused that"));
    return answer.body;
  }

  #memoryKey(followed: Followed, store: WorkspaceMemoryStore, own: boolean): string {
    return store.kind === "repository" ? `${followed.id}\0${own ? "own" : "members"}\0${store.repository.id}\0${store.ref ?? ""}\0${store.folder}` : followed.id;
  }

  async #repositoryMemory(store: Extract<WorkspaceMemoryStore, { kind: "repository" }>, credential: HostCredential | undefined): Promise<WorkspaceMemoryPrompt> {
    const read = await this.memoryReader.read({
      remote: meshRepositoryRemote(store.repository), ...(credential ? { authorization: gitAuthorization(credential) } : {}), ref: store.ref, folder: store.folder,
    });
    return { instructions: read.instructions, memory: read.memory, revision: 0, pendingNotes: 0,
      repository: { name: memoryRepositoryName(store.repository), ref: store.ref, folder: store.folder, commit: read.commit } };
  }

  async #memoryAnswer(followed: Followed, person: string, own: boolean): Promise<WorkspaceMemoryPrompt | undefined> {
    if (!extensionSwitchOn("piki:memory", workspaceExtensions(followed.state))) return undefined;
    const store = workspaceMemoryStore(followed.state.settings);
    if (store.kind === "removed" || (store.kind === "database" && !databaseHome(followed.state))) return undefined;
    const key = this.#memoryKey(followed, store, own);
    const held = this.#memories.get(key);
    if (held && this.#now() - held.at < MEMORY_MS) return held.prompt;
    let prompt = held?.prompt;
    let quiet = false;
    try {
      if (store.kind === "repository") {
        const credential = await this.#credentialServing(own, person, followed.state, store.repository, false);
        quiet = !own && !credential;
        prompt = await this.#repositoryMemory(store, credential);
      } else {
        const view = await this.#databaseCall(followed, person, "memory", {}) as { memory?: { instructions: string; memory: string; revision: number }; pendingNotes?: number };
        if (view.memory) prompt = { instructions: view.memory.instructions, memory: view.memory.memory, revision: view.memory.revision, pendingNotes: view.pendingNotes ?? 0 };
      }
    } catch (error) {
      if (quiet) prompt = undefined;
      else {
        this.#failures.report(store.kind === "repository" ? "Reading the workspace's memory from the repository that keeps it failed; sessions use what was read last"
          : "Reading the workspace's memory from the host that keeps it failed; sessions use what was read last", error);
      }
    }
    if (this.#memories.size > 1000) this.#memories.clear();
    this.#memories.set(key, { at: this.#now(), ...(prompt ? { prompt } : {}) });
    return prompt;
  }

  async #memoryTool(session: HostedSession, followed: Followed, request: Record<string, unknown>): Promise<unknown> {
    if (!extensionSwitchOn("piki:memory", workspaceExtensions(followed.state))) {
      throw new RunnerError(403, "Workspace memory is turned off in this workspace (piki:memory). Its owners and admins add it under Workspaces → the workspace → Tools → Extensions.");
    }
    const action = request.action as (typeof memoryToolActions)[number];
    const actor = typeof request.actorId === "string" ? request.actorId : "";
    if (!memoryToolActions.includes(action) || !actor) throw new RunnerError(400, `action is one of ${memoryToolActions.join(", ")}`);
    const store = workspaceMemoryStore(followed.state.settings);
    for (const own of [true, false]) this.#memories.delete(this.#memoryKey(followed, store, own));
    if (store.kind !== "database") {
      if (store.kind === "removed" || action !== "read") throw new RunnerError(409, keptElsewhere(store));
      const read = await this.#repositoryMemory(store, await this.#credentialFor(session, followed.state, store.repository, false));
      const source = read.repository!;
      return { action, memory: { instructions: read.instructions, memory: read.memory, repository: source.name, ref: source.ref, commit: source.commit,
        files: { instructions: memoryFilePath(source.folder, repositoryMemoryFiles.instructions), memory: memoryFilePath(source.folder, repositoryMemoryFiles.memory) } }, pendingNotes: 0 };
    }
    const kept = await this.#record(session.id);
    if (action === "read" || action === "notes") {
      const view = await this.#databaseCall(followed, actor, "memory", {}) as { memory: unknown; notes: unknown; pendingNotes: number };
      return action === "read" ? { action, memory: view.memory, pendingNotes: view.pendingNotes } : { action, notes: view.notes, pendingNotes: view.pendingNotes };
    }
    if (action === "note") {
      const made = await this.#databaseCall(followed, actor, "memory-note", { text: request.text, session: session.id, sessionTitle: plain(kept.title ?? session.title, 200, "") }) as { note: unknown; view: { pendingNotes: number } };
      return { action, note: made.note, pendingNotes: made.view.pendingNotes };
    }
    if (action === "update") {
      const saved = await this.#databaseCall(followed, actor, "memory-update", { revision: request.revision, ...(request.memory !== undefined ? { memory: request.memory } : {}),
        ...(request.instructions !== undefined ? { instructions: request.instructions } : {}), ...(request.accept !== undefined ? { accept: request.accept } : {}) }) as { accepted: number; view: { memory: { revision: number; updatedAt: string | null }; pendingNotes: number } };
      return { action, memory: { revision: saved.view.memory.revision, updatedAt: saved.view.memory.updatedAt }, accepted: saved.accepted, pendingNotes: saved.view.pendingNotes };
    }
    const done = await this.#databaseCall(followed, actor, "memory-resolve", { notes: request.notes, status: request.status }) as { resolved: number; view: { pendingNotes: number } };
    return { action, status: request.status, resolved: done.resolved, pendingNotes: done.view.pendingNotes };
  }

  async #roomTool(followed: Followed, request: Record<string, unknown>): Promise<unknown> {
    const home = roomHome(followed.state.settings);
    if (!home) throw new RunnerError(404, "This workspace has no room now. Nothing was read");
    if (!extensionSwitchOn(ROOM_EXTENSION, workspaceExtensions(followed.state))) throw new RunnerError(403, "Reading the room is turned off in this workspace (piki:room). Its owners and admins turn it on under Workspaces → the workspace → Tools → Extensions.");
    if (typeof request.actorId !== "string" || !followed.state.roles[request.actorId]) throw new RunnerError(403, "Only a member's message reads a workspace's room");
    const ask = roomToolAsk(request);
    if (typeof ask === "string") throw new RunnerError(400, ask);
    const me = await this.logs.me();
    let answer: { status: number; body?: unknown };
    if (home.host === this.logs.device) answer = await this.#roomAct(followed, me.person, ask.action, ask.body);
    else {
      const address = await this.#addressOf(home.host);
      if (!address || !this.endpoint) throw new RunnerError(502, "The host that keeps this workspace's room can't be reached from here. The room can be read only while it is on");
      try { answer = await this.endpoint.ask(address, { type: "room", person: me.person, workspace: followed.id, action: ask.action, body: true }, "session", { timeoutMs: ROOM_MS, body: ask.body }); }
      catch (error) {
        if (error instanceof MeshError) throw new RunnerError(error.status === 403 || error.status === 404 ? error.status : 502, `The host that keeps this workspace's room: ${plain(error.message, 300, "it couldn't be reached")}`);
        throw error;
      }
    }
    if (answer.status !== 200) throw new RunnerError(answer.status, plain((answer.body as { error?: unknown } | null)?.error, 600, "The room's host refused that"));
    const names = new Map<string, string>();
    const shown = async (message: RoomMessage, whole = false) => {
      if (!names.has(message.author)) names.set(message.author, plain((await this.logs.store.user(message.author))?.settings.name, 60, "A member"));
      return roomToolMessage(message, names.get(message.author)!, whole);
    };
    const all = async (list: readonly RoomMessage[]) => { const done: RoomToolMessage[] = []; for (const message of list) done.push(await shown(message)); return done; };
    if (ask.action === "message") {
      const said = answer.body as { message?: unknown; quoted?: unknown } | null;
      const message = parseRoomMessage(said?.message);
      if (!message) throw new RunnerError(502, "The room's host answered with something that isn't a message");
      const answered = (Array.isArray(said?.quoted) ? said.quoted : []).flatMap(item => parseRoomMessage(item) ?? []);
      return { message: await shown(message, true), ...(answered.length ? { answered: await all(answered) } : {}) };
    }
    const page = parseRoomPage(answer.body);
    if (!page) throw new RunnerError(502, "The room's host answered with something that isn't a page of messages");
    const list = ask.action === "view" || ask.action === "entries" ? page.messages.slice(-roomToolLimits.messages) : page.messages;
    const here = new Set(list.map(message => message.id));
    const answered = [...page.quoted, ...page.messages].filter(message => !here.has(message.id) && list.some(item => item.replyTo === message.id));
    return { messages: await all(list), ...(answered.length ? { answered: await all(answered) } : {}), earlier: page.more || list.length < page.messages.length };
  }

  async copyDatabases(): Promise<number> {
    if (!this.endpoint) return 0;
    let sent = 0;
    const me = await this.logs.me();
    for (const workspace of await this.logs.workspaces()) {
      if (workspace.continued) continue;
      const followed = await this.#workspace(workspace.id);
      if (!followed || databaseHome(followed.state)?.device !== this.logs.device || !await this.databases.has(followed.id)) continue;
      if (this.#now() - (this.#copied.get(followed.id) ?? 0) < COPY_MS) continue;
      const copy = await this.databases.read(followed.id);
      let stored = 0;
      const keys = await workspaceKeys(followed.state, member => this.logs.store.user(member));
      for (const [member, role] of Object.entries(followed.state.roles)) {
        if (role !== "owner") continue;
        for (const device of (await this.logs.store.user(member))?.devices ?? []) {
          if (device.kind !== "host" || !device.address || device.key === this.logs.device || !heldOn(keys, member, device.key)) continue;
          try {
            const answer = await this.endpoint.ask(device.address, { type: "database", person: me.person, workspace: followed.id, action: "keep", body: true }, "session", { timeoutMs: DATABASE_MS, body: { copy } });
            sent++;
            if (answer.status === 200 && (answer.body as { kept?: unknown } | null)?.kept === true) stored++;
          } catch (error) { this.#failures.report("Sending a copy of a workspace's database to an owner's host failed", error); }
        }
      }
      if (stored > 0) this.#copied.set(followed.id, this.#now());
    }
    return sent;
  }

  async #reachAcross(workspace: string, person: string): Promise<{ hosts: AwayHost[]; refusal?: string }> {
    const followed = await this.#workspace(workspace);
    if (!followed || !this.endpoint) return { hosts: [] };
    const me = await this.logs.me();
    const hosts: AwayHost[] = [];
    const keys = await workspaceKeys(followed.state, member => this.logs.store.user(member));
    for (const member of Object.keys(followed.state.roles).sort()) {
      const user = await this.logs.store.user(member);
      const owner = plain(user?.settings.name, 60, member.slice(0, 8));
      for (const device of user?.devices ?? []) {
        if (device.kind !== "host" || !device.address || device.key === this.logs.device || !heldOn(keys, member, device.key)) continue;
        hosts.push({ device: device.key, name: `${plain(device.name, 60, "A host")}, ${owner}'s` });
      }
    }
    const acts = person === me.person || servesOn(await this.logs.store.user(person), this.logs.device);
    return { hosts, ...(acts ? {} : { refusal: ACTS_FOR_NOBODY }) };
  }

  async #askAcross(device: string, person: string, workspace: string, action: MeshBetweenAction, body: Record<string, unknown>): Promise<unknown> {
    const address = await this.#addressOf(device);
    if (!address || !this.endpoint) throw new RunnerError(404, "This host doesn't know where that host is reached");
    const timeoutMs = action === "create" ? ACROSS_CREATE_MS : action === "list" || action === "search" ? ACROSS_LIST_MS : ACROSS_MS;
    let answer;
    try { answer = await this.endpoint.ask(address, { type: "between", person, workspace, action, body: true }, "session", { timeoutMs, body }); }
    catch (error) {
      if (error instanceof MeshError) throw new RunnerError(error.status === 404 || error.status === 403 ? error.status : 502, `That host: ${plain(error.message, 300, "it couldn't be reached")}`);
      throw error;
    }
    if (answer.status !== 200) throw new RunnerError(answer.status, `That host: ${plain((answer.body as { error?: unknown } | null)?.error, 600, "it refused")}`);
    return answer.body;
  }

  async between(request: MeshBetweenRequest, peer: string, asked: MeshAsked): Promise<MeshResponse> {
    await this.review();
    this.#serving();
    const workspace = await this.#reached(request.workspace, request.person, peer);
    const host = workspace && await this.#hostOf(workspace.state, peer);
    if (!workspace || !host || !workspace.state.roles[request.person]) throw new MeshError(404, NO_WORKSPACE);
    if (request.action !== "notify") {
      const user = await this.logs.store.user(request.person);
      const own = user?.devices.some(device => device.key === peer && device.kind === "host") === true;
      if (!own && !servesOn(user, peer)) throw new MeshError(403, "That person hasn't let the asking host act for them, so it reaches none of their sessions here");
    }
    this.#allow({ person: request.person }, workspace.id, `between:${request.action}`, undefined, undefined, request.action !== "list" && request.action !== "search" && request.action !== "read");
    const body = await asked.body();
    try { return { type: "session", status: 200, body: await this.#between.across(peer, request.person, workspace.id, request.action, body) }; }
    catch (error) {
      if (!(error instanceof RunnerError)) throw error;
      return { type: "session", status: error.status, body: { error: plain(error.message, 1000, "That host refused it") } };
    }
  }

  async serve(runtime: SessionRuntime): Promise<void> {
    await this.#ledger.load();
    this.#runtime = runtime;
    this.#sweeping = setInterval(() => {
      void this.packDue().catch(error => this.#failures.report("Packing the sessions archived a week ago failed", error));
      void this.copyDatabases().catch(error => this.#failures.report("Copying the workspaces' databases to their owners' hosts failed", error));
      void this.own.sync();
    }, PACK_SWEEP_MS);
    this.#sweeping.unref();
    this.#scheduling = setInterval(() => { void this.runWorkspaceSchedules().catch(error => this.#failures.report("Running the workspaces' schedules failed", error)); }, WORKSPACE_SCHEDULES_MS);
    this.#scheduling.unref();
    await this.#between.start();
    await this.#schedules.start();
  }

  get serving(): boolean { return this.#runtime !== undefined; }

  #reach(): MeshEndpoint {
    if (!this.endpoint) throw new MeshError(503, "This needs the host's endpoint, which isn't open");
    return this.endpoint;
  }

  async listAt(host: MeshAddress, workspace: string, options: { timeoutMs?: number } = {}): Promise<SessionListing> {
    return listSessions(this.#reach(), (await this.logs.me()).person, host, workspace, options);
  }

  async startAt(host: MeshAddress, start: SessionStart, options: { timeoutMs?: number } = {}): Promise<MeshSessionSummary> {
    return startSession(this.#reach(), (await this.logs.me()).person, host, start, options);
  }

  async actAt(host: MeshAddress, session: string, action: MeshSessionAction, body?: unknown, options: { timeoutMs?: number } = {}): Promise<{ status: number; body: unknown }> {
    return askSession(this.#reach(), (await this.logs.me()).person, host, session, action, body, options);
  }

  async watchAt(host: MeshAddress, watch: SessionWatch, frame: (frame: WatchedFrame) => void | Promise<void>,
    options: { timeoutMs?: number; idleMs?: number; signal?: AbortSignal } = {}): Promise<MeshEnd> {
    return watchSession(this.#reach(), (await this.logs.me()).person, host, watch, frame, options);
  }

  authority(): SessionAuthority {
    return { authorize: request => this.authorize(request), crossSessions: (session, request) => this.crossSessions(session, request), schedules: (session, request) => this.#schedules.tool(session, request),
      brokered: (session, route, request) => this.brokered(session, route, request), ownWords: (admissionId, unattended) => this.#ownWords({ admissionId, unattended }),
      workspace: log => this.workspace(log), egress: session => this.egress(session), gitDirect: (session, request) => this.gitDirect(session, request),
      cacheWarming: session => this.cacheWarming(session), gitRelay: (session, request) => this.gitRelay(session, request),
      apiCredential: (session, host, access, reach) => this.apiCredential(session, host, access, reach), modelKey: (session, provider, modelId) => this.modelKey(session, provider, modelId),
      githubRead: (session, request) => this.githubRead(session, request), githubComment: (session, request) => this.githubComment(session, request),
      githubMerge: (session, request) => this.githubMerge(session, request), githubIssue: (session, request) => this.githubIssue(session, request),
      pushCredential: (session, request) => this.pushCredential(session, request), pushComplete: (session, request) => this.pushComplete(session, request),
      activity: (session, activity) => { this.notifications.activity(session, activity); this.#keepActivity(session, activity); } };
  }

  #keepActivity(session: HostedSession, activity: SessionActivity): void {
    void this.#oneAtATime(session.id, async () => {
      const now = await this.#record(session.id);
      if (now.activity !== activity) await this.#saveRecord(session.id, { ...now, activity, activityAt: new Date(this.#now()).toISOString() });
    }).catch(error => this.#failures.report(`Session ${session.id}: keeping its activity failed`, error));
  }

  #serving(): SessionRuntime {
    if (!this.#runtime) throw new MeshError(404, "This host doesn't answer that request");
    return this.#runtime;
  }

  async #current(log: string): Promise<string> {
    const version = this.logs.store.version;
    const held = this.#followed.get(log);
    const now = this.#now();
    if (held && held.version === version && now - held.at < FOLLOWED_MS) return held.log;
    const followed = await this.logs.current(log);
    this.#followed.set(log, { at: now, version: this.logs.store.version, log: followed });
    if (this.#followed.size > 4096) this.#followed.clear();
    return followed;
  }

  async #reached(log: string, person: string, peer: string): Promise<Followed | undefined> {
    const followed = await this.#workspace(log);
    if (followed && await this.logs.deviceOff(followed.state, person, peer)) throw new MeshError(403, PEER_OFF);
    return followed;
  }

  async #workspace(log: string): Promise<Followed | undefined> {
    const { person } = await this.logs.me();
    if (isPersonal(log, person)) return { id: person, state: personalState(person) };
    const id = await this.#current(log);
    const state = await this.logs.store.workspace(id).catch(() => undefined);
    return state ? { id, state } : undefined;
  }

  async #record(session: string): Promise<KeptSession> {
    const held = this.#records.get(session);
    if (held) return held;
    let kept: KeptSession = { grants: {}, events: [] };
    try { kept = keptSession(JSON.parse(await readFile(join(this.directory, SESSIONS_DIRECTORY, `${session}.json`), "utf8"))); } catch { }
    this.#records.set(session, kept);
    return kept;
  }

  async #sessionGrants(session: string): Promise<Record<string, SessionRole>> {
    return (await this.#record(session)).grants;
  }

  async #saveRecord(session: string, kept: KeptSession): Promise<void> {
    const folder = join(this.directory, SESSIONS_DIRECTORY);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, `${session}.json`);
    const { grants, events, ...marks } = kept;
    const before = listedPart(this.#records.get(session));
    if (Object.keys(grants).length || events.length || Object.keys(marks).length) await writePrivate(path, JSON.stringify({ version: 1, grants, ...marks, events }), "replace");
    else await unlink(path).catch(() => {});
    this.#records.set(session, kept);
    if (before !== listedPart(kept)) this.#sessionChanged(session);
  }

  #sessionChanged(session: string): void {
    void (async () => {
      const hosted = this.#starting.get(session) ?? await this.#runtime?.session(session);
      if (hosted) this.#listings.changed(await this.#current(hosted.workspace));
    })().catch(error => this.#failures.report(`Session ${session}: telling the devices that list it that it changed failed`, error));
  }

  #noted(kept: KeptSession, actor: string, action: string, detail: Record<string, unknown> = {}): KeptSession {
    const event: SessionEvent = { id: randomBytes(12).toString("base64url"), actor, action, ...(Object.keys(detail).length ? { detail } : {}), at: new Date(this.#now()).toISOString() };
    return { ...kept, events: [...kept.events, event].slice(-EVENTS_KEPT) };
  }

  #oneAtATime<T>(session: string, work: () => Promise<T>): Promise<T> {
    const done = (this.#changing.get(session) ?? Promise.resolve()).then(work, work);
    const settled = done.then(() => {}, () => {});
    this.#changing.set(session, settled);
    void settled.then(() => { if (this.#changing.get(session) === settled) this.#changing.delete(session); });
    return done;
  }

  async #judge(asker: Asker, hosted: HostedSession, permission: Permission, ownerOnly = false, managerOnly = false): Promise<Judged> {
    const standing: SessionStanding = { owner: hosted.owner, grants: await this.#sessionGrants(hosted.id) };
    const workspace = await this.#workspace(hosted.workspace);
    if (!workspace) return { decision: { allowed: false, refusal: "member", permissions: [] }, workspace, standing };
    const standingOf = asker.device === undefined ? undefined : deviceStanding(await this.logs.store.user(asker.person), asker.device, this.#now(), asker.proven?.());
    const device = standingOf === "enrolled" && await this.logs.deviceOff(workspace.state, asker.person, asker.device!) ? "off" as const : standingOf;
    return { decision: decideSession({ workspace: workspace.state, person: asker.person, session: standing, permission, ownerOnly, managerOnly, ...(device ? { device } : {}) }), workspace, standing };
  }

  #allow(asker: Asker, workspace: string, action: string, session?: HostedSession, standing?: SessionStanding, counted = true, marks: AllowedMarks & Pick<Allowed, "title"> = {}): void {
    const grant = standing?.grants[asker.person];
    const item: Allowed = {
      workspace, person: asker.person, ...(asker.device ? { device: asker.device } : {}), ...(session ? { session: session.id } : {}), action, ...(grant ? { grant } : {}), ...marks,
    };
    this.#ledger.record(item, counted);
  }

  async #takes(person: string, workspace: Followed): Promise<boolean> {
    if (!startsSessions(workspace.state, person)) return false;
    const mine = (await this.logs.me()).person;
    return person === mine || hostShared(workspace.state, mine, this.logs.device);
  }

  async #startsFor(person: string): Promise<{ id: string; name: string }[]> {
    const { person: mine } = await this.logs.me();
    const logs = [...(person === mine ? [person] : []), ...(await this.logs.workspaces()).filter(item => !item.continued).map(item => item.id)];
    const found: { id: string; name: string }[] = [];
    for (const log of logs) {
      const followed = await this.#workspace(log);
      if (!followed || !await this.#takes(person, followed) || await this.logs.deviceOff(followed.state, mine, this.logs.device)) continue;
      found.push({ id: followed.id, name: plain(followed.state.name, 100, "A workspace") });
    }
    return found;
  }

  async #readsFor(person: string): Promise<{ id: string; name: string }[]> {
    const { person: mine } = await this.logs.me();
    const found = [...(person === mine ? [{ id: person, state: personalState(person) }] : []), ...await this.#workspacesOf(person)];
    return found.map(({ id, state }) => ({ id, name: plain(state.name, 100, "A workspace") }));
  }

  async #workspacesOf(person: string): Promise<Followed[]> {
    const found: Followed[] = [];
    for (const { id, continued } of await this.logs.workspaces()) {
      const followed = continued ? undefined : await this.#workspace(id);
      if (followed?.state.roles[person] && !found.some(item => item.id === followed.id)) found.push(followed);
    }
    return found;
  }

  async shared(): Promise<string[]> {
    const { person } = await this.logs.me();
    const shared: string[] = [];
    for (const workspace of await this.logs.workspaces()) {
      if (workspace.continued) continue;
      const state = await this.logs.store.workspace(workspace.id).catch(() => undefined);
      if (state && hostShared(state, person, this.logs.device)) shared.push(workspace.id);
    }
    return shared.sort();
  }

  async share(workspace: string, shared: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    const followed = await this.#workspace(workspace);
    if (!followed) throw new MeshError(404, "This host keeps no such workspace, or you have no role in it");
    return this.logs.shareHost(followed.id, this.logs.device, shared);
  }

  async #ownerInstructions(): Promise<{ ownerInstructions?: string; ownerSkills?: WorkspaceSkills[] }> {
    const { person } = await this.logs.me();
    const kept = (await this.logs.preferences.kept(person)).instructions?.value;
    const skills = await this.library.skills().catch(error => { this.#failures.report("Reading this host's person's library of skills failed", error); return []; });
    return { ...(typeof kept === "string" && kept.trim() ? { ownerInstructions: kept } : {}), ...(skills.length ? { ownerSkills: skills } : {}) };
  }

  async workspace(log: string): Promise<WorkspaceExtensionsAnswer> {
    const followed = await this.#workspace(log);
    if (!followed) return { extensions: [], automaticTools: false, toolGroups: {}, ...await this.#ownerInstructions() };
    const skills = await this.#skills(followed);
    const servers = await this.#mcpServers(followed);
    const read = new Set(workspaceSources(followed.state).map(item => item.source.provider));
    const unread = documentKinds.filter(kind => !read.has(kind)).map(kind => ({ source: `piki:${kind}`, enabled: false, tools: "automatic" as const, settings: {} }));
    if (!roomHome(followed.state.settings)) unread.push({ source: ROOM_EXTENSION, enabled: false, tools: "automatic", settings: {} });
    const own = await this.#ownMcpServers(followed);
    const members = Object.keys(followed.state.roles);
    const { person } = await this.logs.me();
    const alone = members.length === 1 && members[0] === person;
    const memory = await this.#memoryAnswer(followed, person, true);
    const membersMemory = hostShared(followed.state, person, this.logs.device) ? await this.#memoryAnswer(followed, person, false) : undefined;
    return {
      ...(alone ? { ownerPrivate: true as const } : {}),
      extensions: [...workspaceExtensions(followed.state).filter(extension => !unread.some(item => item.source === extension.source)), ...unread], automaticTools: false,
      toolGroups: memberToolGroups(followed.state), ...(skills.length ? { skills } : {}), ...(memory ? { memory } : {}), ...(membersMemory ? { membersMemory } : {}),
      ...(servers.length ? { remoteTools: remoteMcpSessionTools(servers).definitions, remoteServers: servers.map(server => ({ prefix: server.prefix, name: server.name })) } : {}),
      ...(own.length ? { ownerTools: remoteMcpSessionTools(own).definitions, ownerServers: own.map(server => ({ prefix: server.prefix, name: server.name, own: true as const })) } : {}),
      ...await this.#ownerInstructions(),
    };
  }

  async #mcpServers(followed: Followed): Promise<RemoteMcpSessionServer[]> {
    const lent = workspaceMcp(followed.state);
    if (!lent.length) return [];
    const me = (await this.logs.me()).person;
    const servers: RemoteMcpSessionServer[] = [];
    for (const item of lent) {
      const kept = item.offer.member === me ? await this.mcp.get(item.mcp.id) : undefined;
      const listed = kept ? { tools: kept.tools, readOnlyTools: kept.readOnlyTools } : await this.#lentListing(followed, item.offer.id, item.offer.member, item.mcp.id);
      if (listed?.tools.length) servers.push({ name: item.mcp.name, prefix: item.mcp.prefix, ...listed });
    }
    return servers;
  }

  async #ownMcpServers(followed: Followed): Promise<RemoteMcpSessionServer[]> {
    const me = (await this.logs.me()).person;
    const taken = new Set(workspaceMcp(followed.state).map(item => item.mcp.prefix));
    const found = await Promise.all((await this.#ownServers.servers()).filter(server => !taken.has(server.prefix)).map(async server => {
      const kept = await this.mcp.get(server.id);
      const listed = kept ? { tools: kept.tools, readOnlyTools: kept.readOnlyTools } : await this.#lentListing(followed, `own.${server.id}`, me, server.id);
      return listed?.tools.length ? [{ name: server.name, prefix: server.prefix, ownId: server.id, ...listed }] : [];
    }));
    return found.flat();
  }

  async #lentListing(followed: Followed, offer: string, member: string, id: string): Promise<Pick<RemoteMcpSessionServer, "tools" | "readOnlyTools"> | undefined> {
    const key = `${followed.id}\0${offer}`;
    const known = this.#lentTools.get(key);
    if (known && this.#now() - known.at < (known.listed ? LENT_LISTED_MS : LENT_RETRY_MS)) return known.listed;
    if (!this.endpoint) return known?.listed;
    let fetching = this.#lentFetches.get(key);
    if (!fetching) {
      fetching = (async () => {
        const me = await this.logs.me();
        for (const device of (await this.#hostsOf(member, followed)).slice(0, BUNDLE_PEERS)) {
          try {
            const answer = await this.endpoint!.ask(device.address!, { type: "lent", person: me.person, workspace: followed.id, offer: id, action: "mcp-tools" }, "session", { timeoutMs: BUNDLE_TIMEOUT });
            const said = answer.status === 200 ? answer.body as { tools?: unknown; readOnlyTools?: unknown } | null : null;
            if (!said) continue;
            const tools = remoteMcpToolList(said.tools).tools;
            const names = new Set(tools.map(tool => tool.name));
            return { tools, readOnlyTools: (Array.isArray(said.readOnlyTools) ? said.readOnlyTools : []).filter((name): name is string => typeof name === "string" && names.has(name)) };
          } catch (error) {
            if (!(error instanceof MeshError) && !(error instanceof Error && /tools\/list/.test(error.message))) throw error;
          }
        }
        return undefined;
      })().catch(error => { this.#failures.report("Asking a member's host for the tools of an MCP server it lends failed", error); return undefined; })
        .then(listed => {
          if (this.#lentTools.size > 2000) this.#lentTools.clear();
          this.#lentTools.set(key, { at: this.#now(), ...(listed ?? known?.listed ? { listed: listed ?? known!.listed! } : {}) });
          return listed ?? known?.listed;
        }).finally(() => { this.#lentFetches.delete(key); });
      this.#lentFetches.set(key, fetching);
    }
    return Promise.race([fetching, delay(BUNDLE_WAIT_MS, undefined, { signal: this.#stopping.signal, ref: false }).then(() => known?.listed, () => known?.listed)]);
  }

  async #throughLender(lent: { member: string; id: string; name: string }, followed: Followed, session: HostedSession, action: "mcp-call" | "source-read", body: unknown): Promise<unknown> {
    if (!this.endpoint) throw new RunnerError(502, `This host can't reach the host that keeps ${lent.name}. Nothing ran`);
    const me = await this.logs.me();
    for (const device of (await this.#hostsOf(lent.member, followed)).slice(0, BUNDLE_PEERS)) {
      let answer;
      try {
        answer = await this.endpoint.ask(device.address!, { type: "lent", person: me.person, workspace: followed.id, offer: lent.id, action, session: session.id, owner: session.owner, body: true },
          "session", { timeoutMs: LENT_CALL_TIMEOUT, body });
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
        if (error.status === 502 || error.status === 504 || error.status === 404) continue;
        throw new RunnerError(error.status, error.message);
      }
      if (answer.status === 200) return answer.body;
      throw new RunnerError(answer.status, plain((answer.body as { error?: unknown } | null)?.error, 1000, `${lent.name} couldn't be reached through its lender's host`));
    }
    throw new RunnerError(502, lent.member === me.person ? `None of your other hosts that keeps ${lent.name} could be reached, and what it signs in with is on none other. Nothing ran`
      : `No host of the member who lends ${lent.name} could be reached, and what it signs in with is on none other. Nothing ran`);
  }

  async #ownWords(message: MessageSource): Promise<boolean> {
    const admission = message.admissionId;
    if (typeof admission !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(admission)) return false;
    const unattended = message.unattended === true || await this.#unattended.has(admission);
    return !unattended || this.#schedules.ownRun(admission);
  }

  async brokered(session: HostedSession, route: string, request: Record<string, unknown>): Promise<unknown> {
    const followed = await this.#workspace(session.workspace);
    if (!followed) throw new RunnerError(404, "This host no longer keeps that session's workspace");
    const me = await this.logs.me();
    if (route === "sources/read") {
      if (typeof request.source !== "string" || (request.item !== undefined && !validSourceItem(request.item))) throw new RunnerError(400, "A source is read by its ID, and an item under it by an ID or link of one line");
      const lent = workspaceSources(followed.state).find(item => item.source.id === request.source);
      if (!lent) throw new RunnerError(404, "This workspace has no such source, or it is a repository (clone those with Git)");
      const item = request.item === undefined ? null : (request.item as string).trim();
      if (lent.offer.member === me.person && await this.sources.has(lent.source.provider)) return this.sources.read(lent.source.provider, boundItem(lent.source), item);
      return this.#throughLender({ member: lent.offer.member, id: lent.source.id, name: lent.source.title }, followed, session, "source-read", item === null ? {} : { item });
    }
    if (route === "memory") return this.#memoryTool(session, followed, request);
    if (route === "room") return this.#roomTool(followed, request);
    if (route === "workspace") {
      return runWorkspaceTool({
        logs: this.logs, now: this.#now, models: async () => await this.#runtime?.models() ?? [], followed: () => this.#workspace(session.workspace), ownWords: message => this.#ownWords(message),
        workspaces: () => this.#workspacesOf(me.person),
        sharePreferences: () => { void this.own.sharePreferences(); },
        noted: (action, named) => this.#oneAtATime(session.id, async () => this.#saveRecord(session.id, this.#noted(await this.#record(session.id), me.person, "session.settings.changed", { change: action, ...named })))
          .catch(error => this.#failures.report(`Session ${session.id}: noting a change its agent made to the settings failed`, error)),
      }, session, request);
    }
    const args = request.arguments && typeof request.arguments === "object" && !Array.isArray(request.arguments) ? request.arguments as Record<string, unknown> : {};
    const own = ownMcpRoute(route);
    if (own) {
      if (session.owner !== me.person || request.actorId !== session.owner) throw new RunnerError(403, "A person's own MCP servers run only for their own messages, in their own sessions. Nothing ran");
      if (!await this.#ownWords(request)) {
        throw new RunnerError(403, "This MCP server is the session owner's own and isn't lent to this workspace, so it runs only for messages they send and for schedules of a session whose prompt they wrote: "
          + "not for a message from another session, a workspace's schedule, or a schedule an agent wrote on such a message or someone else ran. They can ask for it in a message of their own once this work is done, save the session's schedule again themselves, or lend the server to the workspace. Nothing ran");
      }
      const here = await this.mcp.get(own.id);
      if (here && !here.ownSessions) throw new RunnerError(403, `Your sessions no longer use ${here.name}. Nothing ran`);
      if (here) return this.mcp.call(own.id, own.key, args);
      const name = (await this.#ownServers.servers()).find(server => server.id === own.id)?.name;
      if (!name) throw new RunnerError(403, "Your sessions no longer use that MCP server. Nothing ran");
      return this.#throughLender({ member: me.person, id: own.id, name }, followed, session, "mcp-call", { tool: own.key, arguments: args });
    }
    const prefix = remoteMcpRoutePrefix(route);
    if (!prefix) throw new RunnerError(503, "A session of the mesh has no Pikibun server to ask for that, and nothing else gives it yet");
    const lent = workspaceMcp(followed.state).find(item => item.mcp.prefix === prefix);
    if (!lent) throw new RunnerError(403, "That MCP server is no longer lent to this workspace. Nothing ran");
    const key = route.split("/")[2]!;
    if (lent.offer.member === me.person && await this.mcp.get(lent.mcp.id)) return this.mcp.call(lent.mcp.id, key, args);
    return this.#throughLender({ member: lent.offer.member, id: lent.mcp.id, name: lent.mcp.name }, followed, session, "mcp-call", { tool: key, arguments: args });
  }

  async lent(request: MeshLentRequest, peer: string, asked: MeshAsked): Promise<MeshResponse> {
    await this.review();
    const workspace = await this.#reached(request.workspace, request.person, peer);
    const host = workspace && await this.#hostOf(workspace.state, peer);
    if (!workspace || !host || request.person !== host) throw new MeshError(404, NO_WORKSPACE);
    const me = await this.logs.me();
    const mcp = request.action === "source-read" ? undefined : workspaceMcp(workspace.state).find(item => item.mcp.id === request.offer && item.offer.member === me.person);
    const connection = request.action !== "source-read" && (mcp || host === me.person) ? await this.mcp.get(request.offer) : undefined;
    const kept = mcp || connection?.ownSessions ? connection : undefined;
    const source = request.action === "source-read" ? workspaceSources(workspace.state).find(item => item.source.id === request.offer && item.offer.member === me.person) : undefined;
    if (request.action === "source-read" ? !source || !await this.sources.has(source.source.provider) : !kept) {
      throw new MeshError(404, request.action === "source-read" ? "This host lends that workspace no such document" : "This host lends that workspace no such MCP server");
    }
    this.#allow({ person: host, device: peer }, workspace.id, `lent:${request.action}`, undefined, undefined, request.action !== "mcp-tools");
    if (request.action === "mcp-tools") return { type: "session", status: 200, body: { tools: kept!.tools, readOnlyTools: kept!.readOnlyTools } };
    if (!request.owner || !startsSessions(workspace.state, request.owner)) throw new MeshError(403, "That session's owner starts no sessions in this workspace");
    if (kept && !mcp && request.owner !== me.person) throw new MeshError(403, "A person's own MCP servers run only in their own sessions");
    if (request.owner !== host && !hostShared(workspace.state, host, peer)) throw new MeshError(403, "That host takes sessions in this workspace from its own person only, so it runs none of another member's");
    const body = request.body ? await asked.body() as { tool?: unknown; arguments?: unknown; item?: unknown } | null : null;
    try {
      if (source) {
        if (body?.item !== undefined && !validSourceItem(body.item)) throw new MeshError(400, "An item is named by an ID or link of one line");
        return { type: "session", status: 200, body: await this.sources.read(source.source.provider, boundItem(source.source), body?.item === undefined ? null : (body.item as string).trim()) };
      }
      if (!body || typeof body.tool !== "string" || !/^[0-9a-f]{16}$/.test(body.tool) || !body.arguments || typeof body.arguments !== "object" || Array.isArray(body.arguments)) throw new MeshError(400, "A call names a tool and its arguments");
      return { type: "session", status: 200, body: await this.mcp.call(kept!.id, body.tool, body.arguments as Record<string, unknown>) };
    } catch (error) {
      if (!(error instanceof RunnerError)) throw error;
      return { type: "session", status: error.status, body: { error: plain(error.message, 1000, "That couldn't be done with what this host keeps") } };
    }
  }

  async lendSource(workspace: string, provider: string, target: string, lent: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean; source?: LentSource }> {
    const followed = await this.#workspace(workspace);
    if (!followed) throw new MeshError(404, "This host keeps no such workspace, or you have no role in it");
    if (!lent) {
      const me = (await this.logs.me()).person;
      const found = sourceOffers(followed.state).filter(item => item.offer.member === me && item.source.provider === provider
        && (item.source.id === target || item.source.item === target || item.source.url === target || item.source.title.toLowerCase() === target.toLowerCase()));
      if (found.length !== 1) throw new MeshError(404, found.length ? "More than one document you lent matches: give its ID" : "You lent that workspace no such document");
      return this.logs.lendSource(followed.id, { id: found[0]!.source.id }, false);
    }
    let source: LentSource;
    try { source = await this.#resolvedSource(provider, target); }
    catch (error) {
      if (error instanceof RunnerError) throw new MeshError(error.status, error.message);
      throw error;
    }
    return { ...await this.logs.lendSource(followed.id, source, true), source };
  }

  async #resolvedSource(provider: unknown, target: unknown): Promise<LentSource> {
    const { kind } = documentAdapter(provider);
    const item = await this.sources.resolve(kind, target);
    return { id: sourceOfferId(kind, item.id), provider: kind, item: item.id, type: item.type, title: item.title.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 300) || "Untitled", url: item.url };
  }

  async #withdrawSources(provider: string): Promise<number> {
    const { person } = await this.logs.me();
    let withdrawn = 0;
    for (const workspace of await this.logs.workspaces()) {
      const state = workspace.continued ? undefined : await this.logs.store.workspace(workspace.id).catch(() => undefined);
      for (const item of state ? sourceOffers(state) : []) {
        if (item.offer.member !== person || item.source.provider !== provider) continue;
        await this.logs.lendSource(workspace.id, { id: item.source.id }, false).then(() => { withdrawn++; }, error => this.#failures.report(`Withdrawing a document of a forgotten account from workspace ${workspace.id} failed`, error));
      }
    }
    return withdrawn;
  }

  async ownSources(action: MeshOwnAction, body: unknown): Promise<unknown> {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    if (action === "sources") return { accounts: await this.sources.list(), kinds: hostDocumentKinds, oauth: this.sources.oauth.offered() };
    if (action === "source-connect") return { account: await this.sources.connect(input.provider, input) };
    if (action === "source-sign-in") return { signIn: await this.sources.signIn(input.provider) };
    if (action === "source-sign-in-finish") return { account: await this.sources.finishSignIn(input.address) };
    if (action === "source-remove") {
      if (!await this.sources.remove(input.provider)) throw new RunnerError(404, "This host keeps no such account");
      return { removed: true, withdrawn: await this.#withdrawSources(String(input.provider)) };
    }
    return { source: await this.#resolvedSource(input.provider, input.target) };
  }

  async lendMcp(workspace: string, named: string, lent: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean; name?: string; prefix?: string }> {
    const followed = await this.#workspace(workspace);
    if (!followed) throw new MeshError(404, "This host keeps no such workspace, or you have no role in it");
    const kept = (await this.mcp.list()).filter(item => item.id === named || item.name.toLowerCase() === named.toLowerCase());
    if (!lent) {
      const id = kept[0]?.id ?? (/^[0-9a-f]{16}$/.test(named) ? named : undefined);
      if (!id) throw new MeshError(404, "This host keeps no MCP server by that name");
      return this.logs.lendMcp(followed.id, { id }, false);
    }
    if (kept.length !== 1) throw new MeshError(404, "This host keeps no MCP server by that name");
    const connection = kept[0]!;
    const prefix = mcpPrefix(connection.name);
    if (!prefix) throw new MeshError(400, "That MCP server's name has no letter to name its tools by: keep it under another name");
    return { ...await this.logs.lendMcp(followed.id, { id: connection.id, name: connection.name, prefix, origin: new URL(connection.url).origin }, true), name: connection.name, prefix };
  }

  async #withdrawMcp(id: string): Promise<number> {
    const { person } = await this.logs.me();
    let withdrawn = 0;
    for (const workspace of await this.logs.workspaces()) {
      const state = workspace.continued ? undefined : await this.logs.store.workspace(workspace.id).catch(() => undefined);
      if (!state?.offers.some(offer => offer.member === person && offer.name === mcpOfferName(id))) continue;
      await this.logs.lendMcp(workspace.id, { id }, false).then(() => { withdrawn++; }, error => this.#failures.report(`Withdrawing a removed MCP server from workspace ${workspace.id} failed`, error));
    }
    return withdrawn;
  }

  async ownMcp(action: MeshOwnAction, body: unknown): Promise<unknown> {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    if (action === "mcp") return { servers: (await this.mcp.list()).map(mcpSummary) };
    if (action === "mcp-add") return { server: mcpSummary(await this.mcp.add(input)) };
    const id = typeof input.id === "string" ? input.id : "";
    if (action === "mcp-remove") {
      if (!await this.mcp.remove(id)) throw new RunnerError(404, "This host keeps no MCP server with that ID");
      return { removed: true, withdrawn: await this.#withdrawMcp(id) };
    }
    if (action === "mcp-discover") return { server: mcpSummary(await this.mcp.discover(id)) };
    if (action === "mcp-read-only") return { server: mcpSummary(await this.mcp.readOnly(id, input.tools)) };
    if (action === "mcp-use") return { server: mcpSummary(await this.mcp.use(id, input.on)) };
    if (action === "mcp-sign-in") return this.mcp.signIn(id);
    return { server: mcpSummary(await this.mcp.finishSignIn(id, input.address)) };
  }

  async #skills(followed: Followed): Promise<WorkspaceSkills[]> {
    const loose: WorkspaceSkill[] = [];
    const found: WorkspaceSkills[] = [];
    for (const item of workspaceBundles(followed.state)) {
      const bundle = await this.#bundleOf(followed, item);
      if (!bundle) continue;
      const skills = bundledSkills(item.bundle.kind, bundle, item.bundle.name);
      if (item.bundle.kind === "plugin") { if (skills.length) found.push({ source: `plugin:${item.bundle.name}`, skills }); }
      else for (const skill of skills) if (!loose.some(other => other.name === skill.name)) loose.push(skill);
    }
    for (let at = 0; at < loose.length; at += SKILLS_A_SOURCE) {
      found.push({ source: at ? `${WORKSPACE_SKILLS}-${at / SKILLS_A_SOURCE + 1}` : WORKSPACE_SKILLS, skills: loose.slice(at, at + SKILLS_A_SOURCE) });
    }
    return found;
  }

  async #bundleOf(followed: Followed, item: BundleOffer): Promise<Bundle | undefined> {
    const digest = item.bundle.digest;
    const kept = await this.bundles.get(digest);
    if (kept || !this.endpoint) return kept;
    const missed = this.#bundleMisses.get(digest);
    if (missed !== undefined && this.#now() - missed < BUNDLE_RETRY_MS) return undefined;
    let fetching = this.#bundleFetches.get(digest);
    if (!fetching) {
      fetching = this.#fetchBundle(followed, item).catch(error => { this.#failures.report("Fetching a workspace's skill from its members' hosts failed", error); return undefined; })
        .finally(() => { this.#bundleFetches.delete(digest); });
      this.#bundleFetches.set(digest, fetching);
    }
    return Promise.race([fetching, delay(BUNDLE_WAIT_MS, undefined, { signal: this.#stopping.signal, ref: false }).then(() => undefined, () => undefined)]);
  }

  async #fetchBundle(followed: Followed, item: BundleOffer): Promise<Bundle | undefined> {
    const me = await this.logs.me();
    const asked = new Set<string>([this.logs.device]);
    const candidates: MeshAddress[] = [];
    const add = (address: MeshAddress | undefined) => { if (address && !asked.has(address.device)) { asked.add(address.device); candidates.push(address); } };
    for (const device of await this.#hostsOf(item.offer.member, followed)) add(device.address);
    for (const address of await this.logs.peers([followed.id]).catch(() => [])) add(address);
    for (const address of candidates.slice(0, BUNDLE_PEERS)) {
      if (this.#stopping.signal.aborted) return undefined;
      try {
        const answer = await this.endpoint!.ask(address, { type: "bundle", person: me.person, workspace: followed.id, digest: item.bundle.digest }, "session", { timeoutMs: BUNDLE_TIMEOUT });
        const bundle = answer.status === 200 ? parseBundle(answer.body) : undefined;
        const kept = bundle ? await this.bundles.put(bundle.files, item.bundle.digest) : undefined;
        if (kept) return kept.bundle;
      } catch (error) {
        if (!(error instanceof MeshError) && !(error instanceof BundleRefused)) throw error;
      }
    }
    if (this.#bundleMisses.size > 2000) this.#bundleMisses.clear();
    this.#bundleMisses.set(item.bundle.digest, this.#now());
    return undefined;
  }

  async bundle(request: MeshBundleRequest, peer: string, asked: MeshAsked): Promise<MeshResponse> {
    await this.review();
    const proven = asked.proven();
    const standing = deviceStanding(await this.logs.store.user(request.person), peer, this.#now(), proven);
    if (standing === "unknown") throw new MeshError(403, "This host's copy of that person's log doesn't list this device. If it was enrolled a moment ago, try again shortly");
    if (standing === "unproven") throw new MeshError(403, proven ? MISPROVEN : UNPROVEN);
    if (standing === "expired") throw new MeshError(403, "This browser's key has expired: enrol it again from one of your devices");
    const followed = await this.#reached(request.workspace, request.person, peer);
    if (!followed?.state.roles[request.person]) throw new MeshError(404, NO_WORKSPACE);
    if (!namesBundle(followed.state, request.digest)) throw new MeshError(404, "No offer of that workspace names those files");
    const bundle = await this.bundles.get(request.digest);
    if (!bundle) throw new MeshError(404, "This host doesn't keep those files");
    this.#allow({ person: request.person, device: peer }, followed.id, "bundle", undefined, undefined, false);
    return { type: "session", status: 200, body: { format: BUNDLE_FORMAT, files: bundle.files } };
  }

  async describeBundle(kind: BundleKind, name: string, files: readonly BundleFile[], description?: string): Promise<OfferedBundle> {
    if (!(bundleKinds as readonly unknown[]).includes(kind)) throw new MeshError(400, "That is a skill or a plugin");
    let kept;
    try { kept = await this.bundles.put(files); }
    catch (error) {
      if (error instanceof BundleRefused) throw new MeshError(400, error.message);
      throw error;
    }
    const skills = bundledSkills(kind, kept!.bundle, name);
    if (!skills.length) {
      throw new MeshError(400, kind === "skill" ? "A skill is a folder with a SKILL.md, which starts with its name and its description between two lines of ---"
        : "A plugin is a folder with skills/<name>/SKILL.md files, each starting with its name and its description between two lines of ---");
    }
    const said = typeof description === "string" && description.trim() ? description.trim() : kind === "skill" ? skills[0]!.description : `${skills.length} skill${skills.length === 1 ? "" : "s"}: ${skills.map(skill => skill.name).join(", ")}`;
    return {
      kind, name: kind === "skill" ? skills[0]!.name : name, description: said, digest: kept!.digest, bytes: kept!.bytes,
      skills: skills.map(skill => ({ name: skill.name, description: skill.description })),
    };
  }

  async offerBundle(workspace: string, kind: BundleKind, name: string, files: readonly BundleFile[] | undefined, offered: boolean, description?: string): Promise<{ workspace: string; offered: boolean; accepted: boolean; bundle?: OfferedBundle }> {
    const followed = await this.#workspace(workspace);
    if (!followed) throw new MeshError(404, "This host keeps no such workspace, or you have no role in it");
    if (!offered || !files) return this.logs.offerBundle(followed.id, { kind, name }, false);
    return this.logs.offerBundle(followed.id, await this.describeBundle(kind, name, files, description), true);
  }

  async #credentialFor(session: HostedSession, state: WorkspaceLogState, repository: MeshRepository, writes: boolean): Promise<HostCredential | undefined> {
    const { person } = await this.logs.me();
    return this.#credentialServing(session.owner === person, person, state, repository, writes);
  }

  async #credentialServing(own: boolean, person: string, state: WorkspaceLogState, repository: MeshRepository, writes: boolean): Promise<HostCredential | undefined> {
    if (own) return await this.credentials.for(repository) ?? await this.#hostGitCredential(repository);
    const lent = lentBy(state, person, writes);
    return lent.length ? this.credentials.for(repository, new Set(lent.map(credential => credential.id))) : undefined;
  }

  async #hostGitCredential(repository: MeshRepository): Promise<HostCredential | undefined> {
    const host = this.host;
    if (!host) return undefined;
    const config = host.config ? await host.config() : (await host.describe()).config;
    if (!config.gitCredentials) return undefined;
    const remote = meshRepositoryRemote(repository);
    const now = this.#now();
    const known = this.#hostGit.get(remote);
    if (known && now - known.at < HOST_GIT_MS) return known.credential;
    let credential: HostCredential | undefined;
    try {
      const { username, password } = await hostGitCredential(remote);
      if (password.length <= credentialLimits.token && /^[\x21-\x7e]+$/.test(password)) {
        credential = { id: `host-git-${repository.host}`, provider: repository.provider, host: repository.host, account: plain(username, 100, repository.host), token: password, username, createdAt: new Date(now).toISOString() };
      }
    } catch (error) {
      if (!(error instanceof HostCredentialError)) throw error;
    }
    if (this.#hostGit.size > 200) this.#hostGit.clear();
    this.#hostGit.set(remote, { at: now, ...(credential ? { credential } : {}) });
    return credential;
  }

  #hostOf(state: WorkspaceLogState, device: string): Promise<string | undefined> {
    return workspaceHostOf(state, person => this.logs.store.user(person), device);
  }

  async #lends(peer: string, asked: MeshThrough, writes: boolean): Promise<{ workspace: Followed; repository: MeshRepository; credential: HostCredential; host: string }> {
    const workspace = await this.#reached(asked.workspace, asked.person, peer);
    const host = workspace && await this.#hostOf(workspace.state, peer);
    if (!workspace || !host || asked.person !== host) throw new MeshError(404, NO_WORKSPACE);
    if (!startsSessions(workspace.state, asked.owner)) throw new MeshError(403, "That session's owner starts no sessions in this workspace");
    if (asked.owner !== host && !hostShared(workspace.state, host, peer)) throw new MeshError(403, "That host takes sessions in this workspace from its own person only, so it runs none of another member's");
    const repository = workspaceRepositories(workspace.state.settings).find(item => item.id === asked.repository);
    if (!repository) throw new MeshError(404, "That repository is not one of this workspace's");
    const me = await this.logs.me();
    const lent = lentBy(workspace.state, me.person, writes);
    const credential = (lent.length ? await this.credentials.for(repository, new Set(lent.map(item => item.id))) : undefined)
      ?? (asked.owner === me.person && servesOn(me.state, peer) ? await this.credentials.for(repository) : undefined);
    if (!credential) throw new MeshError(403, NOT_THROUGH_HERE);
    return { workspace, repository, credential, host };
  }

  async through(request: MeshThroughRequest, peer: string, asked: MeshAsked): Promise<MeshResponse> {
    await this.review();
    const writes = request.writes === true || request.action === "github-comment" || request.action === "github-merge" || request.action === "github-issue";
    const lent = await this.#lends(peer, request, writes);
    this.#allow({ person: lent.host, device: peer }, lent.workspace.id, `through:${request.action}`);
    if (request.action === "check") return { type: "session", status: 200, body: { serves: true } };
    if (lent.repository.provider !== "github") throw new MeshError(422, "The GitHub tools reach github.com repositories");
    const body = request.body ? await asked.body() : {};
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const api = new GitHubApi(lent.credential.token);
    const name = lent.repository.fullName;
    const whole = (value: unknown): number => (Number.isSafeInteger(value) && (value as number) > 0 ? value as number : Number.NaN);
    try {
      if (request.action === "github-read") return { type: "session", status: 200, body: await api.readIssue(name, whole(input.issue)) };
      if (request.action === "github-comment") return { type: "session", status: 200, body: await api.comment(name, whole(input.issue), String(input.body ?? "")) };
      if (request.action === "github-merge") return { type: "session", status: 200, body: await api.merge(name, whole(input.pull), String(input.sha ?? ""), String(input.method ?? "")) };
      return { type: "session", status: 200, body: await api.openIssue(name, String(input.title ?? ""), String(input.body ?? ""), this.#now) };
    } catch (error) {
      if (!(error instanceof RunnerError)) throw error;
      return { type: "session", status: error.status, body: { error: plain(error.message, 1000, "GitHub refused that") } };
    }
  }

  async relay(request: MeshRelayRequest, peer: string, asked: MeshAsked): Promise<MeshResponse | void> {
    await this.review();
    const push = request.service === "receive-refs" || request.service === "receive-pack";
    const lent = await this.#lends(peer, request, push);
    if ((request.service === "lfs-batch" || request.service === "lfs-object") && !lent.repository.lfs) throw new MeshError(403, "Git LFS is off for that repository in this workspace");
    const carried = asked.raw();
    let body = request.service === "info-refs" || request.service === "receive-refs" ? undefined : webBody(carried);
    if (push) {
      const branch = request.branch ?? "";
      const ownBranch = "Through another host's credential, a session pushes its own branch only";
      const refuse = (status: number, message: string): never => { carried.cancel(); throw new MeshError(status, message); };
      if (!validSessionBranch(branch, request.session) && branch !== `pikibun/${request.session}`) refuse(403, ownBranch);
      if (request.service === "receive-pack") {
        if (!request.command || request.command.ref !== `refs/heads/${branch}`) refuse(403, ownBranch);
        let parsed: Awaited<ReturnType<typeof readPushCommands>> | undefined;
        try { parsed = await readPushCommands(body!); }
        catch (error) {
          if (error instanceof PushRequestError) refuse(400, error.message);
          throw error;
        }
        const commands = parsed!.commands;
        const refusal = commands.length ? sessionBranchRefusal(commands, branch) : ownBranch;
        if (refusal) refuse(403, refusal);
        const [first] = commands;
        if (first!.old !== request.command!.old || first!.new !== request.command!.new) refuse(403, ownBranch);
        body = parsed!.body;
      }
    }
    this.#allow({ person: lent.host, device: peer }, lent.workspace.id, `through:${request.service}`);
    const expiresAt = new Date(this.#now() + 60 * 60_000).toISOString();
    const direct = new DirectGit({ grant: () => Promise.resolve({ direct: true, remote: meshRepositoryRemote(lent.repository), authorization: gitAuthorization(lent.credential), kind: "owner-account", expiresAt, cacheSeconds: 0 }) });
    const forwarded: RelayRequest = {
      bindingId: lent.repository.id, service: request.service, ...(request.userAgent ? { userAgent: request.userAgent } : {}), ...(request.gitProtocol ? { gitProtocol: request.gitProtocol } : {}),
      ...(request.contentType ? { contentType: request.contentType } : {}), ...(request.contentEncoding ? { contentEncoding: request.contentEncoding } : {}),
      ...(request.command ? { command: request.command } : {}),
      ...(body ? { body } : {}),
    };
    let response: Response | undefined;
    try { response = await direct.forward(forwarded); }
    catch (error) {
      carried.cancel();
      if (error instanceof RunnerError) throw new MeshError(error.status, plain(error.message, 300, "The transfer failed"));
      throw error;
    }
    if (!response) throw new MeshError(502, "That repository's host couldn't be reached with the credential this host keeps for it");
    await asked.pipe({ status: response.status, headers: pipedHeaders(response.headers) }, meshBody(response.body));
  }

  async #hostsOf(person: string, followed: Followed): Promise<UserDevice[]> {
    const keys = await workspaceKeys(followed.state, member => this.logs.store.user(member));
    return ((await this.logs.store.user(person))?.devices ?? []).filter(device => device.kind === "host" && device.address && device.key !== this.logs.device
      && heldOn(keys, person, device.key));
  }

  async #via(session: HostedSession, followed: Followed, repository: MeshRepository, writes: boolean): Promise<MeshAddress | undefined> {
    if (!this.endpoint) return undefined;
    const me = await this.logs.me();
    const key = `${this.logs.store.version}\0${followed.id}\0${repository.id}\0${session.owner}\0${writes ? 1 : 0}`;
    const known = this.#through.get(key);
    if (known && this.#now() - known.at < THROUGH_MS) return known.address ?? undefined;
    const asked = new Set<string>();
    const candidates: UserDevice[] = [];
    const add = (devices: readonly UserDevice[]) => { for (const device of devices) if (!asked.has(device.key)) { asked.add(device.key); candidates.push(device); } };
    if (session.owner !== me.person && servesOn(await this.logs.store.user(session.owner), this.logs.device)) add(await this.#hostsOf(session.owner, followed));
    for (const member of Object.keys(followed.state.roles)) {
      if (member !== me.person && lentBy(followed.state, member, writes).some(item => item.host === repository.host)) add(await this.#hostsOf(member, followed));
    }
    let found: MeshAddress | null = null;
    for (const device of candidates.slice(0, 16)) {
      try {
        const answer = await this.endpoint.ask(device.address!, {
          type: "through", action: "check", person: me.person, workspace: followed.id, session: session.id, owner: session.owner, repository: repository.id, ...(writes ? { writes: true as const } : {}),
        }, "session", { timeoutMs: THROUGH_TIMEOUT });
        if (answer.status === 200) { found = device.address!; break; }
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
      }
    }
    if (this.#through.size > 2000) this.#through.clear();
    this.#through.set(key, { at: this.#now(), address: found });
    return found ?? undefined;
  }

  async gitRelay(session: HostedSession, request: RelayRequest): Promise<Response> {
    const followed = await this.#workspace(session.workspace);
    const repository = followed ? workspaceRepositories(followed.state.settings).find(item => item.id === request.bindingId) : undefined;
    if (!followed || !repository) throw new RunnerError(403, "That repository is not one of this workspace's");
    const push = request.service === "receive-refs" || request.service === "receive-pack";
    const address = await this.#via(session, followed, repository, push);
    const me = await this.logs.me();
    if (!address || !this.endpoint) {
      const advice = session.owner !== me.person ? "" : trustsHost(me.state, this.logs.device)
        ? `. This host keeps none for it, and no other host you trust has passed it one: trust the host that keeps one too (You → Accounts, or pikibun mesh trust HOST), or give this one a token (pikibun mesh credential ${repository.host})`
        : `. This host keeps none for it, and your other hosts pass theirs only to hosts you trust with your tokens: trust this one (You → Accounts, or pikibun mesh trust), or give it one (pikibun mesh credential ${repository.host})`;
      throw new RunnerError(403, `No host that is up keeps a credential this session may use for ${repository.host}${advice}`);
    }
    const body = request.body instanceof Uint8Array ? request.body : meshBody(request.body);
    try {
      const answer = await this.endpoint.pipe(address, {
        type: "relay", service: request.service, person: me.person, workspace: followed.id, session: session.id, owner: session.owner, repository: repository.id,
        ...(push ? { branch: sessionBranch(session) } : {}), ...(request.userAgent ? { userAgent: request.userAgent } : {}), ...(request.gitProtocol ? { gitProtocol: request.gitProtocol } : {}),
        ...(request.contentType ? { contentType: request.contentType } : {}), ...(request.contentEncoding ? { contentEncoding: request.contentEncoding } : {}),
        ...(request.command ? { command: request.command } : {}),
      }, body, { timeoutMs: THROUGH_TIMEOUT });
      return new Response(answer.status === 204 || answer.status === 304 ? null : webBody(answer.body), { status: answer.status, headers: answer.headers });
    } catch (error) {
      if (!(error instanceof MeshError)) throw error;
      if (error.status === 502 || error.status === 504) this.#through.clear();
      throw new RunnerError(error.status === 404 ? 403 : error.status, plain(error.message, 300, "The transfer through another host failed"));
    }
  }

  async #githubThrough<T>(session: HostedSession, followed: Followed, repository: MeshRepository, action: Exclude<MeshThroughAction, "check">, body: Record<string, unknown>): Promise<T | undefined> {
    const writes = action !== "github-read";
    const address = await this.#via(session, followed, repository, writes);
    if (!address || !this.endpoint) return undefined;
    const me = await this.logs.me();
    let answer;
    try {
      answer = await this.endpoint.ask(address, { type: "through", action, person: me.person, workspace: followed.id, session: session.id, owner: session.owner, repository: repository.id, body: true },
        "session", { timeoutMs: 60_000, body });
    } catch (error) {
      if (!(error instanceof MeshError)) throw error;
      throw new RunnerError(error.status === 404 ? 403 : error.status, plain(error.message, 300, "The call through another host failed"));
    }
    if (answer.status !== 200) throw new RunnerError(answer.status, plain((answer.body as { error?: unknown } | null)?.error, 1000, "GitHub refused that"));
    return answer.body as T;
  }

  async cacheWarming(session: HostedSession): Promise<SessionCacheWarming> {
    const workspace = await this.#workspace(session.workspace);
    return { mode: workspace ? workspaceSessionSetting(workspace.state.settings, "cache-warming").mode : "off", child: false };
  }

  async packDue(): Promise<string[]> {
    const runtime = this.#runtime;
    if (!runtime) return [];
    const packed: string[] = [];
    const before = this.#now() - automaticPackingDays * DAY_MS;
    for (const hosted of await runtime.sessions()) {
      if (packed.length >= PACKED_AT_ONCE || this.#stopping.signal.aborted) break;
      const kept = await this.#record(hosted.id);
      if (!kept.archivedAt || kept.packedAt || this.#unpackable.has(hosted.id) || Date.parse(kept.archivedAt) > before) continue;
      const workspace = await this.#workspace(hosted.workspace);
      if (!workspace?.state.roles[hosted.owner] || !workspaceSessionSetting(workspace.state.settings, "packing").automatic) continue;
      await this.#oneAtATime(hosted.id, async () => {
        const now = await this.#record(hosted.id);
        if (!now.archivedAt || now.packedAt) return;
        try {
          const answer = await runtime.act(hosted.id, "pack", hosted.owner, {}) as { packed?: unknown; files?: unknown; clones?: unknown; bytes?: unknown } | null;
          if (answer?.packed !== true) throw new RunnerError(502, "The session gave an invalid pack result");
          const counted = Object.fromEntries((["files", "clones", "bytes"] as const).flatMap(key => (Number.isSafeInteger(answer[key]) && (answer[key] as number) >= 0 ? [[key, answer[key]]] : [])));
          this.#raw.delete(hosted.id);
          await this.#saveRecord(hosted.id, this.#noted({ ...now, packedAt: new Date(this.#now()).toISOString() }, hosted.owner, "session.packed", { ...counted, automatic: true }));
          packed.push(hosted.id);
        } catch (error) {
          this.#unpackable.add(hosted.id);
          if (!(error instanceof RunnerError) || error.status >= 500) this.#failures.report(`Session ${hosted.id}: packing it a week after it was archived failed`, error);
        }
      });
    }
    return packed;
  }

  async egress(session: HostedSession): Promise<EgressGrant> {
    const followed = await this.#workspace(session.workspace);
    if (!followed) return { policy: { mode: "off", domains: [], packageRegistries: false }, repositories: [] };
    const repositories = workspaceRepositories(followed.state.settings);
    const apis: EgressApi[] = [];
    for (const host of credentialedApiHosts) {
      for (const repository of repositories) {
        if (apiHostOf(repository) !== host || !await this.#credentialFor(session, followed.state, repository, false)) continue;
        apis.push({ host, provider: credentialedApiProviders[host]! });
        break;
      }
    }
    const sources: GrantSource[] = workspaceSources(followed.state).map(item => ({ id: item.source.id, kind: item.source.provider, type: item.source.type, title: item.source.title }));
    return { policy: workspaceNetwork(followed.state.settings), repositories: egressRepositories(repositories), ...(apis.length ? { apis } : {}), ...(sources.length ? { sources } : {}) };
  }

  async gitDirect(session: HostedSession, request: Omit<GitDirectRequest, "sessionId">): Promise<GitDirectGrant> {
    const followed = await this.#workspace(session.workspace);
    const repository = followed ? workspaceRepositories(followed.state.settings).find(item => item.id === request.bindingId) : undefined;
    if (!repository) return { direct: false, reason: "That repository is not one of this workspace's", cacheSeconds: 0 };
    if (request.access === "lfs" && !repository.lfs) return { direct: false, reason: "Git LFS is off for that repository in this workspace", cacheSeconds: GIT_DIRECT_CACHE_SECONDS };
    const credential = await this.#credentialFor(session, followed!.state, repository, request.access === "push");
    const expiresAt = new Date(this.#now() + 60 * 60_000).toISOString();
    const remote = meshRepositoryRemote(repository);
    if (request.access === "push") {
      if (!credential) return { direct: false, reason: "This host holds no credential that pushes to that repository", cacheSeconds: 0 };
      return { direct: true, remote, authorization: gitAuthorization(credential), kind: "owner-account", expiresAt, cacheSeconds: 0 };
    }
    if (credential) return { direct: true, remote, authorization: gitAuthorization(credential), kind: "owner-account", expiresAt, cacheSeconds: GIT_DIRECT_CACHE_SECONDS };
    if (await this.#via(session, followed!, repository, false)) return { direct: false, reason: "A host that keeps a credential for it carries this", cacheSeconds: GIT_DIRECT_CACHE_SECONDS };
    return { direct: true, remote, authorization: null, kind: "public", expiresAt, cacheSeconds: GIT_DIRECT_CACHE_SECONDS };
  }

  async apiCredential(session: HostedSession, host: string, access: ApiAccessKind, _reach?: ApiReach): Promise<ApiCredentialGrant> {
    const unavailable = (reason: string): ApiCredentialGrant => ({ available: false, reason, cacheSeconds: API_CREDENTIAL_CACHE_SECONDS });
    const provider = credentialedApiProviders[host];
    const followed = await this.#workspace(session.workspace);
    if (!provider || !followed) return unavailable("Not an API this workspace's sessions reach with a credential");
    const served = workspaceRepositories(followed.state.settings).filter(repository => apiHostOf(repository) === host);
    if (!served.length) return unavailable(`This workspace has no repositories on ${host === "api.github.com" ? "github.com" : host}`);
    if (access === "write") {
      const group = memberTools(followed.state, session.owner);
      const missing = forgeWriteTools.filter(tool => !group?.tools.includes(tool));
      const agent = agentToolGroup(session.agent);
      if (agent && forgeWriteTools.some(tool => agent.off.includes(tool))) return unavailable(`Writes through the API can do what ${forgeWriteTools.join(", ")} do, and ${agent.name}, the agent this session was started as, doesn't have them all`);
      if (missing.length) return unavailable(`Writes through the API can do what ${forgeWriteTools.join(", ")} do, and the session owner's tool group${group ? ` (${group.name})` : ""} leaves out ${missing.join(", ")}`);
    }
    const expiresAt = new Date(this.#now() + 60 * 60_000).toISOString();
    const found = new Map<string, { credential: HostCredential; repositories: MeshRepository[] }>();
    for (const repository of served.slice(0, 100)) {
      const credential = await this.#credentialFor(session, followed.state, repository, access === "write");
      if (!credential) continue;
      const held = found.get(credential.id);
      if (held) held.repositories.push(repository); else found.set(credential.id, { credential, repositories: [repository] });
    }
    if (!found.size) {
      return unavailable(session.owner === (await this.logs.me()).person ? noCredential(host === "api.github.com" ? "github.com" : host)
        : `This host's person lent this workspace no credential for ${host === "api.github.com" ? "github.com" : host}${access === "write" ? " that writes" : ""}, and this session is another member's`);
    }
    const credentials = [...found.values()].map(({ credential, repositories }) => ({
      account: provider === "github" ? "session-owner" : provider === "gitlab" ? "gitlab.com" : repositories[0]!.fullName.split("/")[0]!.toLowerCase(),
      authorization: apiAuthorization(credential, provider), repositories: provider === "github" ? repositories.map(repository => repository.fullName) : [], expiresAt,
    }));
    return { available: true, credentials, cacheSeconds: API_CREDENTIAL_CACHE_SECONDS };
  }

  async #github<T>(session: HostedSession, name: string, action: Exclude<MeshThroughAction, "check">, body: Record<string, unknown>, here: (api: GitHubApi, fullName: string) => Promise<T>, actor?: string): Promise<T> {
    const writes = action !== "github-read";
    const followed = await this.#workspace(session.workspace);
    const repository = followed ? workspaceRepositories(followed.state.settings).find(item => item.provider === "github" && item.fullName.toLowerCase() === name.toLowerCase()) : undefined;
    if (followed && !repository && actor === session.owner && /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(name)) {
      const me = await this.logs.me();
      if (session.owner === me.person && githubReachOn(me.state, followed.id)) {
        const own = await this.credentials.for({ provider: "github", host: "github.com", fullName: name });
        if (own) return here(new GitHubApi(own.token), name);
      }
    }
    if (!followed || !repository) throw new RunnerError(403, `${name.slice(0, 200)} is not a github.com repository of this workspace: an owner or admin adds it first, or its owner lets their own messages reach any repository (Your GitHub reach)`);
    const credential = await this.#credentialFor(session, followed.state, repository, writes);
    if (credential) return here(new GitHubApi(credential.token), repository.fullName);
    const elsewhere = await this.#githubThrough<T>(session, followed, repository, action, body);
    if (elsewhere !== undefined) return elsewhere;
    throw new RunnerError(409, session.owner === (await this.logs.me()).person ? noCredential("github.com")
      : `Neither this host nor a host that is up keeps a credential for github.com${writes ? " that writes" : ""} that this session may use`);
  }

  async githubRead(session: HostedSession, request: GitHubReadRequest): Promise<GitHubIssueView> {
    return this.#github(session, request.repository, "github-read", { issue: request.issue }, (api, fullName) => api.readIssue(fullName, request.issue), request.actorId);
  }

  async githubComment(session: HostedSession, request: GitHubCommentRequest): Promise<{ id: number; url: string }> {
    return this.#github(session, request.repository, "github-comment", { issue: request.issue, body: request.body }, (api, fullName) => api.comment(fullName, request.issue, request.body), request.actorId);
  }

  async githubMerge(session: HostedSession, request: GitHubMergeRequest): Promise<GitHubMergeResult> {
    return this.#github(session, request.repository, "github-merge", { pull: request.pull, sha: request.sha, method: request.method }, (api, fullName) => api.merge(fullName, request.pull, request.sha, request.method), request.actorId);
  }

  async githubIssue(session: HostedSession, request: GitHubIssueRequest): Promise<GitHubIssueResult> {
    return this.#github(session, request.repository, "github-issue", { title: request.title, body: request.body }, (api, fullName) => api.openIssue(fullName, request.title, request.body, this.#now), request.actorId);
  }

  async pushCredential(session: HostedSession, request: PushCredentialRequest): Promise<PushCredential> {
    const operation = request.operation;
    const followed = await this.#workspace(session.workspace);
    const repository = followed ? workspaceRepositories(followed.state.settings).find(item => repositoryPath(item) === operation.repository) : undefined;
    if (!followed || !repository || operation.directory === undefined) throw new RunnerError(403, "The push does not name a repository of this workspace");
    const credential = await this.#credentialFor(session, followed.state, repository, true);
    const own = session.owner === (await this.logs.me()).person;
    if (!credential) {
      throw new RunnerError(409, own ? noCredential(repository.host)
        : `This host's person lent this workspace no credential for ${repository.host} that writes, and this session is another member's`);
    }
    if (!own && (operation.tag !== undefined || operation.branch !== sessionBranch(session))) {
      throw new RunnerError(403, `With a credential lent to the workspace, a session pushes its own branch only: ${sessionBranch(session)}`);
    }
    const pull = operation.pullRequest;
    if (pull && operation.tag !== undefined) throw new RunnerError(400, "A tag push opens no pull request");
    const forge = repository.provider === "github" ? undefined : forgeApi(repository, forgeAuthorization(repository, credential));
    const defaultBranch = repository.provider === "github" ? () => new GitHubApi(credential.token).defaultBranch(repository.fullName) : forge ? () => forge.defaultBranch() : undefined;
    if (pull && !defaultBranch) throw new RunnerError(422, `A host of the mesh opens pull requests on GitHub, GitLab, Gitea, Forgejo, Bitbucket and Azure DevOps; ${repository.host} is none of them, so push the branch without one`);
    if (repository.forbidDefaultBranchPush && operation.tag === undefined && operation.branch !== sessionBranch(session)) {
      const forbidden = `This workspace forbids pushes to ${repository.fullName}'s default branch`;
      if (!defaultBranch) throw new RunnerError(403, `${forbidden}, and ${repository.host} has no API that says which branch that is: push the session's own branch, ${sessionBranch(session)}`);
      const known = await defaultBranch().catch(() => undefined);
      if (known === undefined) throw new RunnerError(403, `${forbidden}, and ${repository.host} didn't say which branch that is: push the session's own branch, ${sessionBranch(session)}, or try again`);
      if (operation.branch === known) throw new RunnerError(403, `${forbidden}: push another branch, and open a pull request`);
    }
    if (pull && (pull.base ?? await defaultBranch!()) === operation.branch) throw new RunnerError(400, "The pull request base must differ from the pushed branch");
    const now = this.#now();
    for (const [id, held] of this.#pushes) if (now - held.at > 2 * 60 * 60_000) this.#pushes.delete(id);
    if (this.#pushes.size >= 1000) throw new RunnerError(429, "This host has too many pushes it hasn't heard the end of");
    const credentialId = randomBytes(16).toString("hex");
    this.#pushes.set(credentialId, { session: session.id, approval: request.approvalId, repository, operation, at: now });
    return { credentialId, remote: meshRepositoryRemote(repository), authorization: gitAuthorization(credential), expiresAt: new Date(now + 60 * 60_000).toISOString() };
  }

  async pushComplete(session: HostedSession, request: PushCompleteRequest): Promise<PushCompletionResult> {
    const held = this.#pushes.get(request.credentialId);
    if (!held || held.session !== session.id || held.approval !== request.approvalId) throw new RunnerError(403, "This completion does not match a push this host gave a credential for");
    this.#pushes.delete(request.credentialId);
    const { repository, operation } = held;
    if ((request.outcome !== "pushed" && request.outcome !== "up-to-date") || !request.tip) return {};
    if (operation.tag !== undefined) return repository.provider === "github" ? this.#tagRuns(session, repository, operation.tag, request.tip, request.outcome === "pushed") : {};
    if (repository.provider !== "github") {
      const pull = operation.pullRequest;
      if (!pull) return {};
      const followedHere = await this.#workspace(session.workspace);
      const writer = followedHere && await this.#credentialFor(session, followedHere.state, repository, true);
      const forge = writer && forgeApi(repository, forgeAuthorization(repository, writer));
      if (!forge) throw new RunnerError(409, "This host no longer holds a credential that writes to that repository; the pull request was not opened");
      const opened = await forge.openPullRequest({ head: operation.branch, ...(pull.base === undefined ? {} : { base: pull.base }), title: pull.title, body: pull.body, ...(pull.draft === undefined ? {} : { draft: pull.draft }) });
      await this.#keepPull(session, repository.fullName, opened, opened.created);
      return { pullRequest: { url: opened.url, number: opened.number, created: opened.created, ...(opened.draft === undefined ? {} : { draft: opened.draft }) } };
    }
    const followed = await this.#workspace(session.workspace);
    if (!followed || !workspaceRepositories(followed.state.settings).some(item => item.id === repository.id)) throw new RunnerError(403, "That repository is no longer one of this workspace's; the pull request was not opened");
    const credential = await this.#credentialFor(session, followed.state, repository, true);
    if (!credential) throw new RunnerError(409, "This host no longer holds a credential that writes to that repository; the pull request was not opened");
    const api = new GitHubApi(credential.token);
    const pull = operation.pullRequest;
    if (!pull) {
      const linked = await api.openBranchPullRequest(repository.fullName, operation.branch).catch(() => null);
      if (linked && operation.branch === sessionBranch(session)) await this.#keepPull(session, repository.fullName, linked, false);
      return linked ? { pullRequest: { url: linked.url, number: linked.number, created: false } } : {};
    }
    if (await api.branchTip(repository.fullName, operation.branch) !== request.tip) throw new RunnerError(409, "The pushed branch moved; the pull request was not opened");
    if (pull.base === operation.branch) throw new RunnerError(400, "The pull request base must differ from the pushed branch");
    const opened = await api.openPullRequest(repository.fullName, { head: operation.branch, ...(pull.base === undefined ? {} : { base: pull.base }), title: pull.title, body: pull.body, ...(pull.draft === undefined ? {} : { draft: pull.draft }) });
    await this.#keepPull(session, repository.fullName, opened, opened.created);
    return { pullRequest: { url: opened.url, number: opened.number, created: opened.created, ...(pull.draft === undefined ? {} : { draft: opened.draft }) } };
  }

  async #tagRuns(session: HostedSession, repository: MeshRepository, tag: string, tip: string, pushed: boolean): Promise<PushCompletionResult> {
    const followed = await this.#workspace(session.workspace);
    const credential = followed && await this.#credentialFor(session, followed.state, repository, true);
    if (!credential) return { workflowRuns: { runs: [], waitedSeconds: 0, error: "this host no longer holds a credential for that repository" } };
    return { workflowRuns: await tagWorkflowRuns(new GitHubApi(credential.token), repository.fullName, tag, tip, pushed ? {} : { waitMs: 0 }) };
  }

  async authorize(request: AuthorizationRequest): Promise<AuthorizationResult> {
    await this.review();
    const hosted = this.#starting.get(request.sessionId) ?? await this.#serving().session(request.sessionId);
    const refused: AuthorizationResult = { allowed: false, policyVersion: 1, ownerId: hosted?.owner ?? "" };
    if (!hosted || hosted.owner !== request.ownerId || !(permissions as readonly string[]).includes(request.permission)) return refused;
    if (request.archived && !(await this.#record(hosted.id)).archivedAt) return refused;
    const judged = await this.#judge({ person: request.actorId }, hosted, request.permission);
    if (!judged.decision.allowed || !judged.workspace) return refused;
    this.#allow({ person: request.actorId }, judged.workspace.id, `${ACTED}${request.permission}`, hosted, judged.standing);
    const own = request.actorId === (await this.logs.me()).person;
    const granted = request.host === true && !own ? await this.#granted(judged.workspace, request.actorId, hosted.workspace) : undefined;
    const commands = request.host === true && (own || granted?.commands === true);
    return { allowed: true, policyVersion: 1, ownerId: hosted.owner, ...(commands ? { hostCommands: "auto" as const } : {}),
      ...(commands && request.hostSessions && (own || granted?.sessions === true) ? { hostSessions: true as const } : {}) };
  }

  async #granted(workspace: Followed, person: string, started?: string): Promise<{ commands: boolean; sessions: boolean }> {
    const none = { commands: false, sessions: false };
    if (!this.host || !startsSessions(workspace.state, person) || !hostShared(workspace.state, (await this.logs.me()).person, this.logs.device)) return none;
    return this.host.granted([...new Set([workspace.id, ...(started ? [started] : [])])], person);
  }

  async #enrolled(person: string, peer: string, asked: MeshAsked): Promise<void> {
    const proven = asked.proven();
    const standing = deviceStanding(await this.logs.store.user(person), peer, this.#now(), proven);
    if (standing === "unknown") throw new MeshError(403, "This host's copy of that person's log doesn't list this device. If it was enrolled a moment ago, try again shortly");
    if (standing === "unproven") throw new MeshError(403, proven ? MISPROVEN : UNPROVEN);
    if (standing === "expired") throw new MeshError(403, "This browser's key has expired: enrol it again from one of your devices");
  }

  async room(request: MeshRoomRequest, peer: string, asked: MeshAsked): Promise<MeshResponse> {
    await this.review();
    await this.#enrolled(request.person, peer, asked);
    const followed = await this.#reached(request.workspace, request.person, peer);
    if (!followed?.state.roles[request.person]) throw new MeshError(404, NO_WORKSPACE);
    const body = request.body ? await asked.body() : {};
    const answer = await this.#roomAct(followed, request.person, request.action, body, () => this.#roomReaders.listed(asked.connection, peer, followed.id));
    return { type: "session", ...answer };
  }

  async #roomAct(followed: Followed, person: string, action: MeshRoomAction, body: unknown, reading?: () => void): Promise<{ status: number; body: unknown }> {
    const { state } = followed;
    const { person: mine } = await this.logs.me();
    try {
      const home = roomHome(state.settings);
      if (!home) throw new RoomRefusal(404, "This workspace has no room: an owner or admin starts one");
      if (home.host !== this.logs.device) throw new RoomRefusal(409, "This host doesn't keep this workspace's room: another host does");
      if (!hostShared(state, mine, this.logs.device) && !this.#admin(state, mine)) throw new RoomRefusal(403, "This host keeps a room only where its person shares it with the workspace, or is an owner or admin of it");
      reading?.();
      const earlier: string[] = [];
      for (const log of (await this.#rooms.kept()).sort()) if (log !== followed.id && await this.#current(log) === followed.id) earlier.push(log);
      const done = await this.#rooms.act(followed.id, action, body, { person, posts: startsSessions(state, person), manages: this.#admin(state, person), member: other => state.roles[other] !== undefined }, earlier);
      if (done.changed) this.#roomReaders.changed(followed.id);
      if (done.changed && action === "post") {
        const { message } = done.answer as { message: RoomMessage };
        void this.notifications.mentioned({ people: message.people ?? [], author: person, text: message.text, workspace: plain(state.name, 100, "A workspace"), log: followed.id })
          .catch(error => this.#failures.report(`The room of workspace ${followed.id}: telling the members a message mentions failed`, error));
      }
      return { status: 200, body: done.answer };
    } catch (error) {
      if (error instanceof RoomRefusal) return { status: error.status, body: { error: error.message } };
      this.#failures.report(`The room of workspace ${followed.id}: ${action} failed`, error);
      return { status: 500, body: { error: "The host couldn't read or write the room. Its log says why" } };
    }
  }

  async answer(request: MeshSessionRequest, peer: string, asked: MeshAsked): Promise<MeshResponse | void> {
    this.#serving();
    await this.review();
    await this.#enrolled(request.person, peer, asked);
    const asker = { person: request.person, device: peer, proven: () => asked.proven() };
    if (request.type === "sessions") return this.#list(asker, request.workspace, asked, { active: request.active === true, agents: request.agents === true, times: request.times === true, version: request.version === true });
    if (request.type === "session-create") return this.#start(asker, request);
    if (request.type === "session") return this.#act(asker, request, asked);
    return this.#watch(asker, request, asked);
  }

  async #summary(hosted: HostedSession, workspace: string, { agents = false, times = false }: { agents?: boolean; times?: boolean } = {}): Promise<MeshSessionSummary> {
    const kept = await this.#record(hosted.id);
    const scheduled = kept.archivedAt ? undefined : await this.#schedules.nextFor(hosted.id);
    return {
      id: hosted.id, workspace, owner: hosted.owner, title: plain(kept.title ?? hosted.title, 200, "Untitled session"), createdAt: hosted.createdAt, model: hosted.model,
      ...(kept.archivedAt ? { archived: true as const } : {}), ...(kept.packedAt ? { packed: true as const } : {}), ...(kept.brief ? { brief: true as const } : {}),
      ...(kept.pull ? { pull: { url: kept.pull.url, number: kept.pull.number, state: kept.pull.state } } : {}), ...(kept.parent ? { parent: kept.parent } : {}),
      ...(scheduled ? { scheduled } : {}), ...(kept.activity && !kept.archivedAt ? { activity: kept.activity, ...(times && kept.activityAt ? { activityAt: kept.activityAt } : {}) } : {}), ...(agents && hosted.agent ? { agent: hosted.agent.name } : {}),
    };
  }

  runSchedules(): Promise<{ ran: number; archived: number }> {
    return this.#schedules.runDue();
  }

  async #keepPull(session: HostedSession, repository: string, pull: { url: string; number: number; draft?: boolean }, opened: boolean): Promise<void> {
    await this.#oneAtATime(session.id, async () => {
      const now = await this.#record(session.id);
      await this.#savePull(session, now, repository, { url: pull.url, number: pull.number, state: pull.draft ? "draft" : "open" }, opened);
    }).catch(error => this.#failures.report(`Session ${session.id}: keeping its pull request failed`, error));
  }

  async #savePull(session: HostedSession, now: KeptSession, repository: string, pull: BranchPull, opened: boolean): Promise<void> {
    const next: KeptPull = { url: pull.url, number: pull.number, state: pull.state, repository, checkedAt: new Date(this.#now()).toISOString() };
    if (!parseMeshSessionPull({ url: next.url, number: next.number, state: next.state })) return;
    if (now.pull?.url === next.url && now.pull.state === next.state) return;
    const became = opened ? "opened" : now.pull?.url === next.url ? next.state : "linked";
    await this.#saveRecord(session.id, this.#noted({ ...now, pull: next }, session.owner, `session.pull_request.${became}`, { url: next.url }));
  }

  #searchDue(session: string, kept: KeptSession): boolean {
    if (kept.archivedAt || !kept.activityAt) return false;
    const now = this.#now();
    const active = Date.parse(kept.activityAt);
    const last = this.#pullSearches.get(session);
    if (last === undefined) return kept.activity === "working" || now - active < PULL_SEARCH_MS;
    if (active > last) return true;
    if (kept.activity === "working") return now - last >= PULL_CHECK_MS;
    return now - active < PULL_IDLE_MS && now - last >= Math.max(PULL_CHECK_MS, last - active);
  }

  #searchPull(session: HostedSession, followed: Followed, kept: KeptSession): void {
    if (this.#pullChecks.has(session.id) || !this.#searchDue(session.id, kept)) return;
    this.#pullChecks.add(session.id);
    this.#pullSearches.set(session.id, this.#now());
    void (async () => {
      const branch = sessionBranch(session);
      let found: { repository: string; pull: BranchPull } | undefined;
      for (const repository of workspaceRepositories(followed.state.settings)) {
        const credential = await this.#credentialFor(session, followed.state, repository, false);
        if (!credential) continue;
        const looking = repository.provider === "github" ? new GitHubApi(credential.token).branchPull(repository.fullName, branch)
          : forgeApi(repository, forgeAuthorization(repository, credential))?.branchPull(branch);
        const pull = await looking?.catch(() => null);
        if (!pull || !pullFollows(kept.pull, repository.fullName, pull)) continue;
        if (!found || livePull(pull)) found = { repository: repository.fullName, pull };
        if (livePull(pull)) break;
      }
      if (!found) return;
      const { repository, pull } = found;
      await this.#oneAtATime(session.id, async () => {
        const now = await this.#record(session.id);
        if (now.pull?.url !== kept.pull?.url || !pullFollows(now.pull, repository, pull)) return;
        await this.#savePull(session, now, repository, pull, false);
      });
    })().catch(error => this.#failures.report(`Session ${session.id}: looking for its branch's pull request failed`, error)).finally(() => { this.#pullChecks.delete(session.id); });
  }

  #lookAtPull(session: HostedSession, followed: Followed, kept: KeptSession): void {
    const pull = kept.pull;
    if (!pull || !livePull(pull)) return this.#searchPull(session, followed, kept);
    if (this.#pullChecks.has(session.id) || this.#now() - Date.parse(pull.checkedAt) < PULL_CHECK_MS) return;
    this.#pullChecks.add(session.id);
    void (async () => {
      const repository = pullRepository(followed, pull);
      const credential = repository && await this.#credentialFor(session, followed.state, repository, false);
      const forge = repository && credential && repository.provider !== "github" ? forgeApi(repository, forgeAuthorization(repository, credential)) : undefined;
      const state = !credential ? undefined : forge ? await forge.pullSummary(pull.number).then(found => found.state, () => undefined)
        : await new GitHubApi(credential.token).pullState(pull.repository, pull.number).catch(() => undefined);
      await this.#oneAtATime(session.id, async () => {
        const now = await this.#record(session.id);
        if (now.pull?.url !== pull.url) return;
        const next = { ...now, pull: { ...now.pull, ...(state ? { state } : {}), checkedAt: new Date(this.#now()).toISOString() } };
        await this.#saveRecord(session.id, state && state !== now.pull.state ? this.#noted(next, session.owner, `session.pull_request.${state}`, { url: pull.url }) : next);
      });
    })().catch(error => this.#failures.report(`Session ${session.id}: looking at its pull request failed`, error)).finally(() => { this.#pullChecks.delete(session.id); });
  }

  async hosted(workspace: string): Promise<MeshSessionSummary[]> {
    return (await this.#hosted(workspace, { active: false })).sessions;
  }

  async #hosted(workspace: string, { active, ...shown }: { active: boolean; agents?: boolean; times?: boolean }): Promise<{ id: string; sessions: MeshSessionSummary[]; archived: number }> {
    const followed = await this.#workspace(workspace);
    if (!followed) throw new MeshError(404, NO_WORKSPACE);
    const sessions: MeshSessionSummary[] = [];
    let archived = 0;
    for (const hosted of await this.#serving().sessions()) {
      if (await this.#current(hosted.workspace) !== followed.id) continue;
      const kept = await this.#record(hosted.id);
      if (active && kept.archivedAt) { archived++; continue; }
      if (sessions.length >= meshLimits.sessions) continue;
      sessions.push(await this.#summary(hosted, followed.id, shown));
      this.#lookAtPull(hosted, followed, kept);
    }
    return { id: followed.id, sessions, archived };
  }

  async serverMade(): Promise<{ directory: string; workspaces: ServerMadeWorkspace[] }> {
    const counts = new Map<string, number>();
    for (const made of await serverMadeSessions(this.#served.directory, meshRunnerDirectory(this.directory))) {
      counts.set(made.binding.session.workspaceId, (counts.get(made.binding.session.workspaceId) ?? 0) + 1);
    }
    const imported = new Map<string, { id: string; name: string }[]>();
    for (const kept of await this.logs.workspaces()) {
      if (kept.continued) continue;
      const source = (await importOrigin(this.logs, kept.id))?.source;
      if (source && counts.has(source.workspace)) imported.set(source.workspace, [...imported.get(source.workspace) ?? [], { id: kept.id, name: kept.name }]);
    }
    return {
      directory: this.#served.directory,
      workspaces: [...counts].sort(([left], [right]) => (left < right ? -1 : 1)).map(([workspace, sessions]) => ({ workspace, sessions, imported: imported.get(workspace) ?? [] })),
    };
  }

  #oneGiving<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#adopting.then(work);
    this.#adopting = done.catch(() => {});
    return done;
  }

  adoption(named: string, give = false): Promise<Adoption> {
    return this.#oneGiving(() => this.#adoption(named, give));
  }

  formerSessions(): Promise<FormerSessions> {
    return this.#oneGiving(async () => {
      const models = await this.#runtime?.models();
      const made = await serverMadeSessions(this.#served.directory, meshRunnerDirectory(this.directory));
      const brings: FormerSession[] = [];
      const stays: FormerSession[] = [];
      for (const item of made) {
        const reason = await this.#formerRefusal(item, models).catch(() => "it couldn't be read: this host's log says why");
        if (reason) stays.push({ ...formerItem(item), outcome: "stays", reason });
        else brings.push({ ...formerItem(item), outcome: "brings" });
      }
      const sessions = [...brings, ...stays].slice(0, FORMER_LISTED);
      return { directory: this.#served.directory, sessions, more: brings.length + stays.length - sessions.length };
    });
  }

  bringFormer(named: string, chosen: readonly string[], device?: string): Promise<FormerBrought> {
    return this.#oneGiving(async () => {
      const followed = await this.#workspace(named);
      const host = (await this.logs.me()).person;
      if (!followed?.state.roles[host]) throw new MeshError(404, "This host keeps no such workspace, or you have no role in it");
      if (!startsSessions(followed.state, host)) throw new MeshError(403, "A viewer of a workspace starts no sessions in it, and is brought none");
      if (device && await this.logs.deviceOff(followed.state, host, device)) throw new MeshError(403, PEER_OFF);
      if (!this.#runtime?.adopt) throw new MeshError(409, NOT_RUNNING_TO_GIVE);
      const models = await this.#runtime.models();
      const user = await this.logs.store.user(host);
      const name = plain(user?.settings.name, 100, "");
      const made = new Map((await serverMadeSessions(this.#served.directory, meshRunnerDirectory(this.directory))).map(item => [item.id, item]));
      const sessions: FormerSession[] = [];
      const unknown = (id: string, reason: string): FormerSession => ({ session: id, title: "Unknown session", createdAt: new Date(0).toISOString(), workspace: "unknown", member: "unknown",
        model: { provider: "unknown", modelId: "unknown" }, outcome: "stays", reason });
      for (const id of new Set(chosen)) {
        const item = made.get(id);
        try {
          if (!item) {
            const mesh = await this.#runtime.session(id);
            sessions.push(mesh && mesh.owner === host && await this.#current(mesh.workspace) === followed.id
              ? { session: id, title: plain(mesh.title, 200, "Untitled session"), createdAt: mesh.createdAt, workspace: followed.id, member: host, model: mesh.model, outcome: "brought" }
              : unknown(id, "this host keeps no session with that ID that a Pikibun server made"));
            continue;
          }
          const reason = await this.#formerRefusal(item, models)
            ?? await this.#give(item, followed, { person: host, name }, host);
          sessions.push(reason ? { ...formerItem(item), outcome: "stays", reason } : { ...formerItem(item), outcome: "brought" });
        } catch (error) {
          this.#failures.report(`Session ${id}: bringing it into a workspace failed`, error);
          sessions.push(item ? { ...formerItem(item), outcome: "stays", reason: "it couldn't be brought: this host's log says why" } : unknown(id, "it couldn't be read: this host's log says why"));
        }
      }
      return { workspace: followed.id, name: followed.state.name, sessions };
    });
  }

  async #formerRefusal(made: ServerMade, models: readonly { provider: string; modelId: string }[] | undefined): Promise<string | undefined> {
    const { session, model } = made.binding;
    if (session.ownerId !== session.connectorOwnerId) {
      return `it was another member's on that Pikibun server, owned there by ${plain(session.ownerId, 128, "someone")}: "pikibun mesh adopt" gives it to the person they became, once its workspace is imported`;
    }
    if (session.portable === true) return "it is a portable session, which another connection of this computer may have open";
    if (models && !models.some(offered => offered.provider === model.provider && offered.modelId === model.modelId)) return `this host doesn't offer its model now (${plain(`${model.provider}/${model.modelId}`, 120, "unknown")})`;
    if (made.directory === made.home && await this.#runtime?.session(made.id)) return "this host keeps another session with that ID";
    if (await lstat(join(made.directory, WORK_MARKER)).then(() => true, () => false)) return "it is working, or was when the previous version stopped: let it finish there first";
    return undefined;
  }

  async #give(made: ServerMade, workspace: Followed, owner: { person: string; name: string }, host: string): Promise<string | undefined> {
    const binding = adoptedBinding(made.binding, {
      workspace: workspace.id, owner: { person: owner.person, name: owner.name || "Pikibun member", email: `${owner.person}@person.pikibun.invalid` }, host: { device: this.logs.device, person: host },
    });
    try {
      await this.#served.hold?.(made.id);
      try { await this.#serving().adopt!(made, binding); }
      finally { await this.#served.free?.(made.id); }
    } catch (error) {
      if (error instanceof RunnerError && error.status < 500) return plain(error.message, 300, "it couldn't be given").replace(/^This session /, "it ").replace(/\.$/, "");
      this.#failures.report(`Session ${made.id}: giving it to its workspace failed`, error);
      return "it couldn't be given: this host's log says why";
    }
    await unlink(join(this.directory, SESSIONS_DIRECTORY, `${made.id}.json`)).catch(() => {});
    this.#records.delete(made.id);
    this.#raw.delete(made.id);
    return undefined;
  }

  async #ownFormer(action: MeshOwnAction, body: unknown, peer: string): Promise<unknown> {
    try {
      if (action === "former-sessions") return await this.formerSessions();
      const choice = parseFormerChoice(body);
      if (!choice) throw new RunnerError(400, "Name a workspace, and the sessions to bring into it, 50 at most at a time");
      return await this.bringFormer(choice.workspace, choice.sessions, peer);
    } catch (error) {
      if (error instanceof MeshError) throw new RunnerError(error.status, error.message);
      throw error;
    }
  }

  async #adoption(named: string, give: boolean): Promise<Adoption> {
    const followed = await this.#workspace(named);
    const host = (await this.logs.me()).person;
    if (!followed?.state.roles[host]) throw new MeshError(404, "This host keeps no such workspace, or you have no role in it");
    const origin = await importOrigin(this.logs, followed.id);
    if (!origin) throw new MeshError(409, "That workspace wasn't imported from a Pikibun server, so no session a Pikibun server made is its");
    const { source } = origin;
    if (give && !this.#runtime?.adopt) throw new MeshError(409, NOT_RUNNING_TO_GIVE);
    const models = await this.#runtime?.models();
    const sessions: AdoptedSession[] = [];
    let given = 0;
    for (const made of await serverMadeSessions(this.#served.directory, meshRunnerDirectory(this.directory))) {
      if (made.binding.session.workspaceId !== source.workspace) continue;
      const item = await this.#adopted(made, followed, host, models, give && given < GIVEN_AT_ONCE);
      if (item.outcome === "given") given++;
      sessions.push(item);
    }
    const importer = plain((await this.logs.store.user(origin.importer))?.settings.name, 100, "");
    return { workspace: followed.id, name: followed.state.name, importer: { person: origin.importer, ...(importer ? { name: importer } : {}) }, source, given: give, sessions };
  }

  async #adopted(made: ServerMade, workspace: Followed, host: string, models: readonly { provider: string; modelId: string }[] | undefined, give: boolean): Promise<AdoptedSession> {
    const { session, model } = made.binding;
    const item = { session: made.id, title: plain(session.title, 200, "Untitled session"), createdAt: session.createdAt, member: session.ownerId };
    const person = await importedMember(workspace.state.settings, session.ownerId);
    if (!person) return { ...item, outcome: "stays", reason: "nobody is recorded as who its owner there became" };
    const user = await this.logs.store.user(person);
    const name = typeof user?.settings.name === "string" ? plain(user.settings.name, 100, "") : "";
    const whose = { ...item, person, ...(name ? { name } : {}) };
    const stays = (reason: string): AdoptedSession => ({ ...whose, outcome: "stays", reason });
    if (!workspace.state.roles[person]) return stays("the person its owner there became has no role in the workspace now");
    if (!user) return stays("this host doesn't hold the log of the person its owner there became yet (\"pikibun mesh sync\" fetches it)");
    if (session.portable === true) return stays("it is a portable session, which another connection of this computer may have open");
    if (session.hostEnvironment === true && person !== host) return stays("it runs directly on this computer, which only its host's own person's sessions do");
    if (models && !models.some(offered => offered.provider === model.provider && offered.modelId === model.modelId)) return stays(`this host doesn't offer its model now (${plain(`${model.provider}/${model.modelId}`, 120, "unknown")})`);
    if (made.directory === made.home && await this.#runtime?.session(made.id)) return stays("this host keeps another session with that ID");
    if (!give) return { ...whose, outcome: "gives" };
    const refused = await this.#give(made, workspace, { person, name }, host);
    return refused ? stays(refused) : { ...whose, outcome: "given" };
  }

  async #list(asker: Asker & { device: string }, named: string, asked: MeshAsked, wanted: { active: boolean; agents: boolean; times: boolean; version: boolean }): Promise<MeshResponse> {
    const workspace = await this.#reached(named, asker.person, asker.device);
    if (!workspace?.state.roles[asker.person]) throw new MeshError(404, NO_WORKSPACE);
    const { sessions, archived } = await this.#hosted(workspace.id, wanted);
    const creates = await this.#takes(asker.person, workspace);
    this.#allow(asker, workspace.id, LISTED);
    this.#listings.listed(asked.connection, asker.device, workspace.id);
    return { type: "sessions", workspace: workspace.id, sessions, creates, models: creates ? await this.#modelsFor(asker.person, workspace) : [], ...(wanted.active ? { archived } : {}),
      ...(wanted.agents ? { agents: true as const } : {}), ...(wanted.version && this.#admin(workspace.state, asker.person) && validVersion(this.host?.version) ? { version: this.host!.version! } : {}) };
  }

  async #agentNamed(workspace: Followed, named: NamedAgent, model: { provider: string; modelId: string }): Promise<SessionAgent> {
    const agent = await namedWorkspaceAgent(workspace.state.settings, named.name);
    if (agent?.digest !== named.digest) {
      throw new MeshError(409, agent ? `@${named.name} was changed, or this host hasn't heard of the change yet: try again in a moment` : `This host knows no agent @${named.name} of this workspace: it was removed, or this host hasn't heard of it yet`);
    }
    if (!agentRunsOn(agent, this.logs.device, model)) throw new MeshError(400, `@${named.name} doesn't run on ${model.provider}/${model.modelId} on this host: its choices are under Workspaces → the workspace → Agents`);
    return sessionAgent(agent);
  }

  async #keyedModels(person: string, workspace: Followed): Promise<MeshModel[]> {
    const { person: mine } = await this.logs.me();
    const lent = person === mine ? undefined : new Set(lentModelKeys(workspace.state, mine).map(item => item.id));
    const keys = (await this.modelKeys.list()).filter(kept => !lent || (lent.has(kept.id) && modelKeyKind(kept.provider, kept.key) === "api"));
    return keys.flatMap(keyedModels).map(model => ({ provider: model.provider, modelId: model.modelId, name: model.name,
      ...(model.thinkingLevels?.length ? { thinkingLevels: [...model.thinkingLevels] } : {}), ...(model.thinkingLevel ? { thinkingLevel: model.thinkingLevel } : {}) }));
  }

  async #modelsFor(person: string, workspace: Followed): Promise<MeshModel[]> {
    return [...await this.#serving().models(), ...await this.#keyedModels(person, workspace)].slice(0, meshLimits.models);
  }

  async lendModelKey(workspace: string, id: string, lent: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean; name?: string }> {
    if (!lent) return this.logs.lendModelKey(workspace, { id }, false);
    const kept = await this.modelKeys.get(id);
    if (!kept) throw new RunnerError(404, "This host keeps no model key with that ID");
    if (modelKeyKind(kept.provider, kept.key) === "subscription") throw new RunnerError(403, `${kept.name} is a subscription, which serves its own person's sessions alone: it isn't lent to a workspace`);
    const lending = await this.logs.lendModelKey(workspace, { id: kept.id, provider: kept.provider, name: kept.name, ...(kept.models ? { models: kept.models } : {}) }, true);
    return { ...lending, name: kept.name };
  }

  async modelKey(session: HostedSession, provider: string, modelId: string): Promise<HostModelKey> {
    const keyed = parseKeyedProvider(provider);
    if (!keyed) throw new RunnerError(400, "That model doesn't run on a person's key");
    const kept = await this.modelKeys.get(keyed.id);
    if (!kept || kept.provider !== keyed.provider) throw new RunnerError(404, "This model ran on a key this host no longer keeps: choose another model");
    if (!keyCatalog(kept.provider, kept.models).some(model => model.id === modelId)) throw new RunnerError(404, `${kept.name} isn't kept for that model`);
    const { person } = await this.logs.me();
    if (session.owner === person) return kept;
    if (modelKeyKind(kept.provider, kept.key) === "subscription") throw new RunnerError(403, `${kept.name} is a subscription, which serves its own person's sessions alone`);
    const followed = await this.#workspace(session.workspace);
    if (!followed || !lentModelKeys(followed.state, person).some(item => item.id === kept.id)) {
      throw new RunnerError(403, `${kept.name} isn't lent to this session's workspace, or its owners and admins haven't accepted it: choose another model`);
    }
    return kept;
  }

  async #start(asker: Asker & { device: string }, request: Extract<MeshSessionRequest, { type: "session-create" }>): Promise<MeshResponse> {
    const runtime = this.#serving();
    const workspace = await this.#reached(request.workspace, asker.person, asker.device);
    if (!workspace?.state.roles[asker.person]) throw new MeshError(404, NO_WORKSPACE);
    if (!startsSessions(workspace.state, asker.person)) throw new MeshError(403, "A viewer of a workspace starts no sessions in it");
    const personal = isPersonal(workspace.id, asker.person);
    if (personal && !personalAllows("start", asker.proven?.() === true)) throw new MeshError(403, PERSONAL_BROWSER);
    if (!await this.#takes(asker.person, workspace)) {
      throw new MeshError(403, "This host takes sessions in this workspace from its own person only: its person hasn't offered it to the workspace (\"pikibun mesh share\"), or no owner or admin accepted that");
    }
    const existing = this.#starting.get(request.session) ?? await runtime.session(request.session);
    if (existing) {
      if (existing.owner !== asker.person || await this.#current(existing.workspace) !== workspace.id) throw new MeshError(409, "This host has a session with that ID already");
      if (request.agent && (existing.agent?.name !== request.agent.name || existing.agent.digest !== request.agent.digest)) {
        throw new MeshError(409, agentSessionRefusal(request.agent.name, existing.agent?.name === request.agent.name));
      }
      return { type: "session", status: 200, body: { session: await this.#summary(existing, workspace.id, { agents: request.agent !== undefined }) } };
    }
    if (await lstat(join(this.#served.directory, "sessions", request.session)).then(() => true, () => false)) throw new MeshError(409, "This host has a session with that ID already");
    if (!(await this.#modelsFor(asker.person, workspace)).some(model => model.provider === request.model.provider && model.modelId === request.model.modelId)) throw new MeshError(400, "This host offers no such model");
    const named = request.agent ? await this.#agentNamed(workspace, request.agent, request.model) : undefined;
    const user = await this.logs.store.user(asker.person);
    const host = await this.logs.me();
    if (request.onHost && asker.person !== host.person && !(await this.#granted(workspace, asker.person)).sessions) {
      throw new MeshError(403, HOST_SESSIONS_GRANTED);
    }
    if (request.onHost && this.host?.unsandboxed !== false) {
      throw new MeshError(409, this.host ? "This host has no sandbox, so every session on it already runs directly on its computer, each in a folder of its own" : "This host runs no session directly on its computer");
    }
    const onHost = request.onHost === true || (personal && this.host?.unsandboxed === false);
    const source = request.fork ? await runtime.session(request.fork.session) : undefined;
    if (request.fork) {
      const judged = source && await this.#judge(asker, source, "read", false, false);
      if (!source || !judged?.workspace || judged.workspace.id !== workspace.id || !judged.decision.allowed) throw new MeshError(404, "This host has no such session of this workspace to fork, or you may not read it");
      if ((await this.#record(source.id)).packedAt) throw new MeshError(409, "That session's files are packed. Unarchive it to fork it");
    }
    const agent = named ?? source?.agent;
    const chosen = (request.repositories ?? []).map(item => {
      const repository = workspaceRepositories(workspace.state.settings).find(found => found.id === item.id);
      if (!repository) throw new MeshError(404, "That repository is not one of this workspace's");
      return { repository, ...(item.ref ? { ref: item.ref } : {}) };
    });
    if (request.from && !(runtime.restore && runtime.restores)) throw new MeshError(409, "This host makes no session from another's files: that takes a Linux host with the sandbox");
    const received = request.from ? await this.#fetched(request.from) : undefined;
    if (received && received.binding.owner.id !== asker.person) throw new MeshError(403, "Only a session's owner moves it to another host, or starts one from its backup");
    if (received && await this.#current(received.binding.session.workspaceId).catch(() => "") !== workspace.id) throw new MeshError(409, "That session is another workspace's");
    if (received && personal && received.binding.session.connectorId !== this.logs.device) throw new MeshError(409, PERSONAL_MOVE);
    const planned: HostedSession = { id: request.session, workspace: workspace.id, owner: asker.person, title: request.title, createdAt: new Date(this.#now()).toISOString(), model: request.model, ...(agent ? { agent } : {}) };
    await Promise.all(chosen.filter(item => item.ref).map(async ({ repository, ref }) => {
      const credential = await this.#credentialFor(planned, workspace.state, repository, false);
      let answer;
      try { answer = await refChecks.remoteRef(meshRepositoryRemote(repository), credential ? gitAuthorization(credential) : undefined, ref!); }
      catch (error) { throw error instanceof RunnerError ? new MeshError(error.status, error.message) : error; }
      if (answer === "missing") throw new MeshError(404, `${repository.host}/${repository.fullName} has no branch or tag ${ref}: name one it has, or a commit`);
    }));
    this.#starting.set(request.session, planned);
    try {
      const same = received?.binding.session.connectorId === this.logs.device;
      const hosted = received
        ? await runtime.restore!(movedBinding(received.binding, { id: request.session, title: request.title, model: request.model, owner: await this.#owner(asker.person, user?.settings),
          host: { device: this.logs.device, person: host.person }, same }, planned.createdAt),
        { session: received.binding.session.id, sha256: request.from!.sha256, size: request.from!.size, migration: !same }, received.bytes).catch(error => {
          throw error instanceof RunnerError ? new MeshError(error.status, plain(error.message, 300, "The session couldn't be made from what the other host sent")) : error;
        })
        : await runtime.start({
          id: request.session, workspace: workspace.id, title: request.title, model: request.model,
          owner: await this.#owner(asker.person, user?.settings),
          host: { device: this.logs.device, person: host.person },
          ...(onHost ? { onHost: true as const } : {}), ...(request.directory ? { directory: request.directory } : {}),
          ...(chosen.length ? { instructions: startingRepositories(chosen), clones: startingClones(chosen) } : {}), ...(agent ? { agent } : {}),
        });
      this.#allow(asker, workspace.id, STARTED, hosted);
      if (received) await received.done(hosted.id);
      if (request.fork) {
        try { await runtime.act(hosted.id, "fork", asker.person, { sourceSessionId: request.fork.session, entryId: request.fork.entry }); }
        catch (error) {
          await this.#oneAtATime(hosted.id, async () => this.#saveRecord(hosted.id, this.#noted({ ...await this.#record(hosted.id), archivedAt: new Date(this.#now()).toISOString() }, asker.person, "session.fork.failed")));
          throw error;
        }
      }
      const brief = workspaceSessionSetting(workspace.state.settings, "transcripts").toolOutput === "brief";
      await this.#oneAtATime(hosted.id, async () => this.#saveRecord(hosted.id, this.#noted({ ...await this.#record(hosted.id), ...(brief ? { brief: true as const } : {}),
        ...(request.name ? { naming: true as const } : {}) }, asker.person, received ? "session.received" : request.fork ? "session.forked" : "session.created",
      received ? { from: request.from!.host, session: received.binding.session.id } : { ...(request.fork ? { from: request.fork.session } : {}), ...(agent ? { agent: `@${agent.name}` } : {}) })));
      this.#listings.changed(workspace.id);
      return { type: "session", status: 201, body: { session: await this.#summary(hosted, workspace.id, { agents: request.agent !== undefined }) } };
    } catch (error) {
      if (error instanceof RunnerError && error.status < 500) throw new MeshError(error.status, plain(error.message, 300, "The session couldn't be started"));
      throw error;
    } finally {
      this.#starting.delete(request.session);
    }
  }

  async #act(asker: Asker, request: Extract<MeshSessionRequest, { type: "session" }>, asked: MeshAsked): Promise<MeshResponse> {
    const hosted = await this.#serving().session(request.session);
    const judged = hosted && await this.#judge(asker, hosted, sessionActionPermissions[request.action], ownerSessionActions.includes(request.action), managerSessionActions.includes(request.action));
    if (!hosted || !judged?.workspace || judged.decision.refusal === "member") throw new MeshError(404, NO_SESSION);
    if (!judged.decision.allowed) throw new MeshError(403, refusalText(judged.decision, request.action));
    if (isPersonal(judged.workspace.id, asker.person) && !personalAllows(request.action, asker.proven?.() === true)) throw new MeshError(403, PERSONAL_BROWSER);
    this.#allow(asker, judged.workspace.id, request.action, hosted, judged.standing);
    const body = request.body ? await asked.body() : {};
    try {
      return { type: "session", status: 200, body: await this.#perform(asker, hosted, judged, request.action, body) };
    } catch (error) {
      if (!(error instanceof RunnerError)) throw error;
      if (error.status >= 500) this.#failures.report(`Session ${hosted.id}: ${request.action} failed`, error);
      return { type: "session", status: error.status, body: { error: plain(error.message, 1000, "The session couldn't do that") } };
    }
  }

  #rawView(session: string): Promise<SessionView> {
    const now = this.#now();
    const held = this.#raw.get(session);
    if (held && now - held.at < RAW_VIEW_MS) return held.view;
    const view = this.#serving().view(session);
    this.#raw.set(session, { at: now, view });
    void view.catch(() => { if (this.#raw.get(session)?.view === view) this.#raw.delete(session); });
    if (this.#raw.size > 1024) for (const [id, item] of this.#raw) if (now - item.at > RAW_VIEW_MS) this.#raw.delete(id);
    return view;
  }

  async #perform(asker: Asker, hosted: HostedSession, judged: Judged, action: MeshSessionAction, body: unknown): Promise<unknown> {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : undefined;
    const only = (...keys: string[]) => input !== undefined && Object.keys(input).every(key => keys.includes(key));
    const writes = hasPermission(judged.decision.permissions, "write");
    const kept = await this.#record(hosted.id);
    if (kept.archivedAt && archivedSessionRefuses.includes(action)) throw new RunnerError(409, ARCHIVED);
    if (action === "view") {
      if (!input || !only("since", "brief") || (input.since !== undefined && !isRevision(input.since)) || (input.brief !== undefined && typeof input.brief !== "boolean")) throw new RunnerError(400, "Invalid view request");
      return this.#views.view(hosted.id, await this.#rawView(hosted.id), input.since as string | undefined, { brief: input.brief === true || kept.brief === true, writes, sudo: this.#answersSudo(asker, hosted, (await this.logs.me()).person) }, this.#now());
    }
    if (action === "entries") {
      if (!input || !only("conversation", "before", "limit", "brief") || typeof input.conversation !== "string" || input.conversation.length > 128 || typeof input.before !== "string" || input.before.length > 128
        || !Number.isSafeInteger(input.limit) || (input.limit as number) < 1 || (input.limit as number) > ENTRIES_MOST || (input.brief !== undefined && typeof input.brief !== "boolean")) throw new RunnerError(400, "Invalid entries request");
      const page = this.#views.entries(await this.#rawView(hosted.id), { conversation: input.conversation, before: input.before, limit: input.limit as number }, { brief: input.brief === true || kept.brief === true, writes });
      if (!page) throw new RunnerError(404, "This session has no such entry to read before");
      return page;
    }
    if (action === "grants" || action === "grant") {
      if (action === "grant" && (!input || !only("member", "role") || typeof input.member !== "string" || !OPERATION_ID.test(input.member) || (input.role !== null && !isSessionRole(input.role)))) {
        throw new RunnerError(400, "Invalid session role");
      }
      return this.#oneAtATime(hosted.id, async () => {
        const now = await this.#record(hosted.id);
        const grants = { ...now.grants };
        if (action === "grant") {
          const { member, role } = input as { member: string; role: SessionRole | null };
          if (role === null) delete grants[member];
          else {
            const refusal = grantRefusal(judged.workspace!.state, { owner: hosted.owner, grants }, asker.person, member, role);
            if (refusal) throw new RunnerError(403, refusal);
            grants[member] = role;
          }
          if (grants[member] !== now.grants[member]) {
            await this.#saveRecord(hosted.id, this.#noted({ ...now, grants }, asker.person, role === null ? "session.role.removed" : "session.role.given", { member, ...(role ? { role } : {}) }));
          }
        }
        return { owner: hosted.owner, grants: Object.entries(grants).sort(([left], [right]) => (left < right ? -1 : 1)).map(([member, role]) => ({ member, role })) };
      });
    }
    if (action === "handover" || action === "backup") {
      if (!input || !only("to", "conversationOnly") || (input.conversationOnly !== undefined && typeof input.conversationOnly !== "boolean")
        || (input.to !== undefined && (typeof input.to !== "string" || !IDENTITY_KEY.test(input.to)))) throw new RunnerError(400, "A session is sent to a host named by its device key, whole or its conversation only");
      return this.#send(asker, hosted, judged, action, input.to as string | undefined, input.conversationOnly === true);
    }
    if (action === "connections") return this.#between.connections(hosted, asker.person);
    if (action === "export") {
      if (input && !only()) throw new RunnerError(400, "A session's export takes nothing");
      return this.#exported(asker.person, hosted, judged);
    }
    if (action === "schedules") return this.#schedules.listing(hosted, asker.person);
    if (action === "schedule") {
      const op = input?.op;
      const fields = input?.fields && typeof input.fields === "object" && !Array.isArray(input.fields) ? input.fields as ScheduleFields : {};
      if (!input || !only("op", "id", "fields") || (op !== "create" && (typeof input.id !== "string" || input.id.length > 64))) throw new RunnerError(400, "Invalid schedule request");
      if (op === "create") return { schedule: await this.#schedules.create(hosted, asker.person, fields, false, "saved") };
      if (op === "update") return { schedule: await this.#schedules.update(hosted, asker.person, input.id as string, fields, false, "saved") };
      if (op === "delete") return { deleted: await this.#schedules.remove(hosted, asker.person, input.id as string) };
      if (op === "run") return this.#schedules.runNow(hosted, asker.person, input.id as string);
      throw new RunnerError(400, "Invalid schedule request");
    }
    if (action === "pull-request") return this.#pullReview(hosted, kept, judged.workspace!);
    if (action === "link") {
      const op = input?.op ?? "get";
      const owner = asker.person === hosted.owner;
      if (op === "get") {
        return { link: owner && kept.share ? { secret: kept.share.secret, createdAt: kept.share.createdAt } : null, shared: Boolean(kept.share),
          excerpts: (kept.excerpts ?? []).map(excerpt => ({ id: excerpt.id, ...(owner ? { secret: excerpt.secret } : {}), createdAt: excerpt.createdAt, messages: excerpt.entries.length })) };
      }
      if (op === "excerpt") {
        if (!owner) throw new RunnerError(403, "Only a session's owner shares its messages by link");
        if (kept.archivedAt) throw new RunnerError(409, "An archived session gets no new share link");
        const chosen = input && only("op", "entries") ? excerptRequest(input.entries) : null;
        if (!chosen) throw new RunnerError(400, `A share link of messages names from 1 to ${excerptLimits.messages} of the session's messages, each once`);
        const shared = new Set((await this.#sharedEntries(hosted.id, kept)).map(entry => entry.id));
        if (chosen.some(id => !shared.has(id))) throw new RunnerError(409, "Only messages of the shared conversation are shared by link: side asks and messages gone back from aren't");
        return this.#oneAtATime(hosted.id, async () => {
          const now = await this.#record(hosted.id);
          if (now.archivedAt) throw new RunnerError(409, "An archived session gets no new share link");
          const excerpts = now.excerpts ?? [];
          if (excerpts.length >= excerptLimits.links) throw new RunnerError(409, `A session has at most ${excerptLimits.links} share links of messages: turn one off first`);
          const excerpt: KeptExcerpt = { id: randomBytes(9).toString("base64url"), secret: randomBytes(32).toString("base64url"), createdAt: new Date(this.#now()).toISOString(), entries: chosen };
          await this.#saveRecord(hosted.id, this.#noted({ ...now, excerpts: [...excerpts, excerpt] }, asker.person, "session.excerpt.shared", { excerpt: excerpt.id, messages: chosen.length }));
          return { excerpt: { id: excerpt.id, secret: excerpt.secret, createdAt: excerpt.createdAt, messages: chosen.length } };
        });
      }
      if (op === "unexcerpt") {
        if (!owner && !managesSession(asker.person, hosted.owner, judged.decision.role)) throw new RunnerError(403, "Only a session's owner, or an owner or admin of its workspace, turns its links off");
        if (!input || !only("op", "id") || typeof input.id !== "string" || !EXCERPT_ID.test(input.id)) throw new RunnerError(400, "A share link of messages is named by its ID");
        const id = input.id;
        return this.#oneAtATime(hosted.id, async () => {
          const { excerpts = [], ...rest } = await this.#record(hosted.id);
          const left = excerpts.filter(excerpt => excerpt.id !== id);
          if (left.length !== excerpts.length) await this.#saveRecord(hosted.id, this.#noted({ ...rest, ...(left.length ? { excerpts: left } : {}) }, asker.person, "session.excerpt.unshared", { excerpt: id }));
          return { removed: left.length !== excerpts.length };
        });
      }
      if (op === "create") {
        if (!owner) throw new RunnerError(403, "Only a session's owner shares it by link");
        if (kept.archivedAt) throw new RunnerError(409, "An archived session gets no new share link");
        return this.#oneAtATime(hosted.id, async () => {
          const now = await this.#record(hosted.id);
          if (now.archivedAt) throw new RunnerError(409, "An archived session gets no new share link");
          const share = now.share ?? { secret: randomBytes(32).toString("base64url"), createdAt: new Date(this.#now()).toISOString() };
          if (!now.share) await this.#saveRecord(hosted.id, this.#noted({ ...now, share }, asker.person, "session.link.shared"));
          return { link: share };
        });
      }
      if (op === "revoke") {
        if (!owner && !managesSession(asker.person, hosted.owner, judged.decision.role)) throw new RunnerError(403, "Only a session's owner, or an owner or admin of its workspace, turns its link off");
        return this.#oneAtATime(hosted.id, async () => {
          const { share: _share, ...rest } = await this.#record(hosted.id);
          if (_share) await this.#saveRecord(hosted.id, this.#noted({ ...rest }, asker.person, "session.link.unshared"));
          return { link: null };
        });
      }
      throw new RunnerError(400, "A share link, of the session or of some of its messages, is read, made or turned off");
    }
    if (action === "activity") {
      return { events: [...kept.events].reverse().map(event => ({ id: event.id, actorId: event.actor, action: event.action, detail: event.detail ?? {}, createdAt: event.at })) };
    }
    if (action === "rename" || action === "output" || action === "archive" || action === "unarchive" || action === "pack") {
      return this.#oneAtATime(hosted.id, () => this.#changeRecord(asker, hosted, judged, action, input));
    }
    if (action === "sudo") return this.#sudo(asker, hosted, judged, body);
    if (action === "upload") {
      const most = workspaceSessionSetting(judged.workspace!.state.settings, "attachments").maxFileBytes;
      if (typeof input?.size === "number" && input.size > most) throw new RunnerError(413, `A file may be at most ${formatBytes(most)} in this workspace`);
    }
    if (action === "tunnel") {
      if (!input || !only("action") || (input.action !== undefined && input.action !== "stop")) throw new RunnerError(400, "A session's tunnel is only stopped from here");
      const answer = await this.#serving().act(hosted.id, "tunnel", asker.person, { action: "stop" }) as { stopped?: unknown } | null;
      if (typeof answer?.stopped !== "boolean") throw new RunnerError(502, "The session gave an invalid tunnel result");
      if (answer.stopped) await this.#oneAtATime(hosted.id, async () => this.#saveRecord(hosted.id, this.#noted(await this.#record(hosted.id), asker.person, "session.tunnel.stopped")));
      return { stopped: answer.stopped };
    }
    const answer = await this.#serving().act(hosted.id, action as RuntimeAction, asker.person, await this.#autoCandidates(judged.workspace!, asker.person, action, body));
    if (action === "submit") this.notifications.sent(hosted.id, asker.person);
    if ((action === "submit" || action === "ask") && kept.naming && typeof input?.content === "string" && namesSession(input.content)) this.#nameLater(hosted, input.content);
    return shapedAnswer(action, answer);
  }

  async autoModels(workspace: Followed, person: string): Promise<MeshModel[]> {
    const allowed = autoModeModels(workspaceExtensions(workspace.state));
    const selected = memberAutoModels(await this.logs.store.user(person), workspace.id);
    return (await this.#serving().models()).filter(model => autoModelAllowed(allowed, model) && autoModelAllowed(selected ?? undefined, model));
  }

  async #autoCandidates(workspace: Followed, person: string, action: string, body: unknown): Promise<unknown> {
    if (action !== "submit" && action !== "ask") return body;
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : undefined;
    const options = input?.options && typeof input.options === "object" && !Array.isArray(input.options) ? input.options as Record<string, unknown> : undefined;
    if (options?.auto !== true) return body;
    if (!extensionSwitchOn(AUTO_MODE_SOURCE, workspaceExtensions(workspace.state))) throw new RunnerError(403, "Auto mode is turned off in this workspace (piki:auto-mode): choose a model");
    const candidates = await this.autoModels(workspace, person);
    if (!candidates.length) throw new RunnerError(409, "None of this host's models is one Auto may choose here: choose a model, or let Auto choose among more under Your Auto models");
    const { auto: _auto, ...rest } = options;
    return { ...input, options: { ...rest, auto: { candidates: candidates.map(model => ({ provider: model.provider, modelId: model.modelId, name: model.name,
      ...(model.thinkingLevels ? { thinkingLevels: [...model.thinkingLevels] } : {}), ...(model.thinkingLevel ? { thinkingLevel: model.thinkingLevel } : {}) })) } } };
  }

  async #pullReview(hosted: HostedSession, kept: KeptSession, followed: Followed): Promise<unknown> {
    const pull = kept.pull;
    if (!pull) throw new RunnerError(404, "This session has opened no pull request");
    const repository = pullRepository(followed, pull);
    const credential = repository && await this.#credentialFor(hosted, followed.state, repository, false);
    const forge = repository && credential && forgeApi(repository, forgeAuthorization(repository, credential));
    if (!repository || !credential || !forge) throw new RunnerError(409, "This host holds no credential that reads that pull request's repository");
    const view = repository.provider === "github" ? await new GitHubApi(credential.token).readIssue(repository.fullName, pull.number) : forgePullView(repository.fullName, pull, await forge.pullSummary(pull.number));
    const listed = await forge.pullFiles(pull.number);
    const files = listed.files.map(file => ({ path: file.path, status: (["added", "removed", "renamed", "copied"].includes(file.status) ? file.status : "modified") as "added" | "modified" | "removed" | "renamed" | "copied",
      additions: file.additions ?? 0, deletions: file.deletions ?? 0, ...(file.patch ? { patch: redactSecrets(file.patch) } : {}) }));
    return { review: { pull: view, additions: files.reduce((sum, file) => sum + file.additions, 0), deletions: files.reduce((sum, file) => sum + file.deletions, 0), changedFiles: files.length,
      commits: listed.commits.map(commit => ({ sha: commit.sha, message: commit.message, author: commit.author ?? null, date: commit.date ?? "" })), files } };
  }

  async shareLink(request: MeshShareRequest): Promise<MeshResponse> {
    const hosted = await this.#serving().session(request.session);
    const kept = hosted ? await this.#record(hosted.id) : undefined;
    const given = Buffer.from(request.secret);
    const whole = kept?.share ? sameSecret(kept.share.secret, given) : false;
    const excerpt = kept?.excerpts?.find(item => sameSecret(item.secret, given));
    if (!hosted || !kept || (!whole && !excerpt)) throw new MeshError(404, "This link doesn't open a session on this host: its owner may have turned it off");
    const followed = await this.#workspace(hosted.workspace);
    if (!followed || !followed.state.roles[hosted.owner]) throw new MeshError(404, "This link doesn't open a session on this host: its owner may have turned it off");
    if (request.action === "session") {
      const owner = plain((await this.logs.store.user(hosted.owner))?.settings.name, 60, "A Pikibun member");
      return { type: "session", status: 200, body: { session: { title: plain(kept.title ?? hosted.title, 200, "Untitled session"), ownerName: owner, status: kept.archivedAt ? "archived" : "ready", createdAt: hosted.createdAt,
        ...(excerpt && !whole ? { excerpt: { messages: excerpt.entries.length, createdAt: excerpt.createdAt } } : {}) } } };
    }
    const view = this.#views.whole(await this.#rawView(hosted.id), { brief: kept.brief === true, writes: false });
    const entries = sharedOf(view).map(({ actorId: _actor, ...entry }) => entry);
    if (excerpt && !whole) return { type: "session", status: 200, body: { view: { busy: false, entries: excerptEntries(entries, new Set(excerpt.entries)) } } };
    const holding = (view.queue ?? []).filter(item => ["queued", "running", "admitting", "command", "stopping"].includes(item.status));
    const busy = holding.some(item => item.mode === "write") || (view.busy && !holding.some(item => item.mode === "ask"));
    return { type: "session", status: 200, body: { view: { busy, entries } } };
  }

  async #sharedEntries(session: string, kept: KeptSession): Promise<SessionView["entries"]> {
    return sharedOf(this.#views.whole(await this.#rawView(session), { brief: kept.brief === true, writes: false }));
  }

  async exportSession(person: string, session: string): Promise<SessionExport> {
    const hosted = await this.#serving().session(session);
    const judged = hosted && await this.#judge({ person }, hosted, sessionActionPermissions.export);
    if (!hosted || !judged?.workspace || judged.decision.refusal === "member") throw new MeshError(404, NO_SESSION);
    if (!judged.decision.allowed) throw new MeshError(403, refusalText(judged.decision, "export"));
    return this.#exported(person, hosted, judged);
  }

  async #exported(person: string, hosted: HostedSession, judged: Judged): Promise<SessionExport> {
    const kept = await this.#record(hosted.id);
    const view = this.#views.whole(await this.#rawView(hosted.id), { brief: kept.brief === true, writes: hasPermission(judged.decision.permissions, "write") });
    const me = await this.logs.me();
    const roles = hasPermission(judged.decision.permissions, "manage")
      ? Object.entries(kept.grants).sort(([left], [right]) => (left < right ? -1 : 1)).map(([member, role]) => ({ member, role })) : undefined;
    const incomplete: string[] = [];
    const connections = await this.#between.connections(hosted, person).catch(() => { incomplete.push("connections"); return { children: [], messages: [] }; });
    const listing = await this.#schedules.listing(hosted, person).catch(() => { incomplete.push("schedules"); return undefined; });
    const schedules = (listing?.schedules ?? []).map(({ canManage: _manage, ...schedule }) => schedule);
    const activity = kept.events.map(event => ({ id: event.id, actorId: event.actor, action: event.action, detail: event.detail ?? {}, createdAt: event.at }));
    const named = new Set<string>([hosted.owner, person, me.person, ...activity.map(event => event.actorId), ...(roles ?? []).map(role => role.member)]);
    for (const entry of view.entries) if (typeof entry.actorId === "string") named.add(entry.actorId);
    for (const conversation of view.conversations) if (conversation.actorId) named.add(conversation.actorId);
    const people: Record<string, string> = {};
    for (const id of [...named].sort()) {
      const name = OPERATION_ID.test(id) ? plain((await this.logs.store.user(id))?.settings.name, 100, "") : "";
      if (name) people[id] = name;
    }
    return sessionExport({
      exportedAt: new Date(this.#now()).toISOString(), exportedBy: person,
      host: { device: this.logs.device, name: plain(me.state.devices.find(device => device.key === this.logs.device)?.name, 100, "This host"), person: me.person },
      workspace: { id: judged.workspace!.id, name: judged.workspace!.state.name },
      session: {
        id: hosted.id, title: plain(kept.title ?? hosted.title, 200, "Untitled session"), owner: hosted.owner, createdAt: hosted.createdAt, model: hosted.model,
        ...(kept.archivedAt ? { archivedAt: kept.archivedAt } : {}), ...(kept.packedAt ? { packedAt: kept.packedAt } : {}), ...(kept.brief ? { brief: true as const } : {}),
        ...(kept.pull ? { pull: { url: kept.pull.url, number: kept.pull.number, state: kept.pull.state } } : {}), ...(kept.parent ? { parent: kept.parent } : {}),
      },
      people, ...(view.agent ? { agent: view.agent } : {}), ...(view.usage ? { usage: view.usage } : {}), view,
      ...(roles ? { roles } : {}), activity, connections, schedules, ...(incomplete.length ? { incomplete } : {}),
    });
  }

  async #send(asker: Asker, hosted: HostedSession, judged: Judged, action: "handover" | "backup", to: string | undefined, conversationOnly: boolean): Promise<unknown> {
    const me = await this.logs.me();
    const here = to === undefined || to === this.logs.device;
    if (action === "handover") {
      if (isPersonal(judged.workspace!.id, hosted.owner)) throw new RunnerError(409, PERSONAL_MOVE);
      if (here) throw new RunnerError(400, to ? "This session is on that host already" : "A session is handed to a host, named by its device key");
      if (!await this.#hostOf(judged.workspace!.state, to!)) throw new RunnerError(404, "That isn't a host of a member of this session's workspace");
    } else if (here) {
      if (hosted.owner !== me.person) throw new RunnerError(403, "A host keeps backups for its own person: name one of your own hosts to send this session's to");
    } else if (!(await this.logs.store.user(hosted.owner))?.devices.some(device => device.key === to && device.kind === "host")) {
      throw new RunnerError(403, "A session's backup goes to a host of its owner's, and to no other");
    }
    const made = await this.#serving().act(hosted.id, "backup", asker.person, conversationOnly ? { conversationOnly: true } : {}) as { conversationOnly?: unknown } | null;
    if (!made || typeof made !== "object") throw new RunnerError(502, "The session gave an invalid backup");
    const bytes = Buffer.from(JSON.stringify(made));
    const only = made.conversationOnly === true;
    const title = (await this.#record(hosted.id)).title ?? hosted.title;
    if (action === "backup" && here) {
      const backup = await this.backups.put({ sessionId: hosted.id, workspace: judged.workspace!.id, owner: hosted.owner, title, createdAt: new Date(this.#now()).toISOString(), from: this.logs.device,
        ...(only ? { conversationOnly: true as const } : {}) }, bytes);
      await this.#oneAtATime(hosted.id, async () => this.#saveRecord(hosted.id, this.#noted(await this.#record(hosted.id), asker.person, "session.backup.created", { backup: backup.id, ...(only ? { conversationOnly: true } : {}) })));
      return { backup };
    }
    const parcel = await this.#parcels.make({ to: to!, kind: action === "handover" ? "move" : "backup", session: hosted.id, workspace: judged.workspace!.id, owner: hosted.owner, title, conversationOnly: only }, bytes);
    return { parcel: parcel.id, sha256: parcel.sha256, size: parcel.size, host: this.logs.device };
  }

  async parcel(request: MeshParcelRequest, peer: string, asked: MeshAsked): Promise<MeshResponse> {
    const standing = deviceStanding(await this.logs.store.user(request.person), peer, this.#now(), asked.proven());
    if (standing !== "enrolled") throw new MeshError(403, "This host's copy of that person's log doesn't list this device as one it answers");
    const parcel = this.#parcels.get(request.id, peer);
    if (!parcel) throw new MeshError(404, NO_PARCEL);
    await this.#reached(parcel.workspace, request.person, peer);
    if (!request.done) {
      const bytes = await this.#parcels.bytes(parcel);
      this.#allow({ person: request.person, device: peer }, parcel.workspace, `parcel:${parcel.kind}`, undefined, undefined, false);
      return { type: "session", status: 200, body: JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown };
    }
    await this.#parcels.drop(parcel.id);
    const hosted = parcel.kind === "move" ? await this.#runtime?.session(parcel.session) : undefined;
    if (hosted) {
      await this.#runtime!.act(hosted.id, "stop", hosted.owner, {}).catch(() => undefined);
      await this.#oneAtATime(hosted.id, async () => {
        const kept = await this.#record(hosted.id);
        await this.#saveRecord(hosted.id, this.#noted({ ...kept, archivedAt: kept.archivedAt ?? new Date(this.#now()).toISOString() }, hosted.owner, "session.moved", { to: peer, ...(request.session ? { session: request.session } : {}) }));
      });
    }
    return { type: "ok" };
  }

  async #addressOf(device: string): Promise<MeshAddress | undefined> {
    const mine = (await this.logs.me()).state.devices.find(item => item.key === device && item.kind === "host");
    if (mine?.address) return mine.address;
    for (const workspace of await this.logs.workspaces()) {
      const found = (await this.logs.peers([workspace.id]).catch(() => [])).find(address => address.device === device);
      if (found) return found;
    }
    return undefined;
  }

  async #fetched(from: MeshParcelSource): Promise<{ bytes: Uint8Array; binding: RunnerBinding; conversationOnly: boolean; done(session?: string): Promise<void> }> {
    let bytes: Uint8Array;
    let done: (session?: string) => Promise<void>;
    if (from.host === this.logs.device) {
      const parcel = this.#parcels.get(from.parcel, this.logs.device);
      if (!parcel) throw new MeshError(404, NO_PARCEL);
      bytes = await this.#parcels.bytes(parcel);
      done = () => this.#parcels.drop(parcel.id);
    } else {
      const address = await this.#addressOf(from.host);
      if (!address || !this.endpoint) throw new MeshError(404, "That isn't a host this one knows where to reach: it is none of your own, and no host of a member of a workspace this host keeps");
      const person = (await this.logs.me()).person;
      const endpoint = this.endpoint;
      const answer = await endpoint.ask(address, { type: "parcel", person, id: from.parcel }, "session", { timeoutMs: PARCEL_TIMEOUT });
      if (answer.status !== 200) throw new MeshError(502, "The other host didn't give what it had set aside");
      bytes = Buffer.from(JSON.stringify(answer.body));
      done = async session => {
        await endpoint.ask(address, { type: "parcel", person, id: from.parcel, done: true, ...(session ? { session } : {}) }, "ok", { timeoutMs: BUNDLE_TIMEOUT })
          .then(() => undefined, error => this.#failures.report("Telling a host that what it sent arrived failed", error));
      };
    }
    if (bytes.length !== from.size || backupDigest(bytes) !== from.sha256) throw new MeshError(502, "What the other host sent isn't what it said it had set aside");
    const value = JSON.parse(Buffer.from(bytes).toString("utf8")) as { binding?: RunnerBinding; conversationOnly?: unknown } | null;
    const binding = value?.binding;
    if (!binding?.session || typeof binding.session.id !== "string" || typeof binding.session.workspaceId !== "string" || typeof binding.owner?.id !== "string" || typeof binding.session.title !== "string") {
      throw new MeshError(502, "What the other host sent isn't a session");
    }
    return { bytes, binding, conversationOnly: value?.conversationOnly === true, done };
  }

  async #ownBackups(action: "backups" | "backup-take" | "backup-hand" | "backup-remove" | "backup-keys" | "host-storage", body: unknown): Promise<unknown> {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const me = await this.logs.me();
    if (action === "backup-keys") return this.backups.held(this.logs.device, true);
    if (action === "host-storage") return { storage: "storage" in input ? await this.backups.setStorage(input.storage) : await this.backups.storage() };
    if (action === "backups") return { backups: (await this.backups.list()).filter(backup => backup.owner === me.person), storage: await this.backups.storage() };
    if (action === "backup-remove") {
      if (typeof input.id !== "string") throw new RunnerError(400, "A backup is removed by its ID");
      if (!await this.backups.remove(input.id)) throw new RunnerError(404, "This host keeps no backup with that ID");
      return { removed: true };
    }
    if (action === "backup-hand") {
      if (typeof input.id !== "string" || typeof input.to !== "string" || !IDENTITY_KEY.test(input.to)) throw new RunnerError(400, "A backup is handed to a host, named by its device key");
      if (input.to !== this.logs.device && !await this.#addressOf(input.to)) throw new RunnerError(404, "That isn't a host this one knows: it is none of your own, and no host of a member of a workspace this host keeps");
      const found = await this.backups.read(input.id);
      if (!found || found.backup.owner !== me.person) throw new RunnerError(404, "This host keeps no backup with that ID");
      const parcel = await this.#parcels.make({ to: input.to, kind: "restore", session: found.backup.sessionId, workspace: found.backup.workspace, owner: found.backup.owner, title: found.backup.title,
        conversationOnly: found.backup.conversationOnly === true }, found.bytes);
      return { parcel: parcel.id, sha256: parcel.sha256, size: parcel.size, host: this.logs.device, session: found.backup.sessionId, title: found.backup.title };
    }
    const from = { host: input.host, parcel: input.parcel, sha256: input.sha256, size: input.size } as MeshParcelSource;
    if (typeof from.host !== "string" || !IDENTITY_KEY.test(from.host) || typeof from.parcel !== "string" || typeof from.sha256 !== "string" || !Number.isSafeInteger(from.size)) {
      throw new RunnerError(400, "A backup is taken from the host that made it, by the name that host gave it");
    }
    let fetched;
    try { fetched = await this.#fetched(from); }
    catch (error) {
      if (error instanceof MeshError) throw new RunnerError(error.status, error.message);
      throw error;
    }
    if (fetched.binding.owner.id !== me.person) throw new RunnerError(403, "A host keeps backups of its own person's sessions");
    const workspace = await this.#current(fetched.binding.session.workspaceId).catch(() => fetched.binding.session.workspaceId);
    const backup = await this.backups.put({ sessionId: fetched.binding.session.id, workspace, owner: me.person, title: fetched.binding.session.title.slice(0, 200), createdAt: new Date(this.#now()).toISOString(), from: from.host,
      ...(fetched.conversationOnly ? { conversationOnly: true as const } : {}) }, fetched.bytes);
    await fetched.done();
    return { backup };
  }

  #nameLater(hosted: HostedSession, content: string): void {
    const naming: Promise<void> = this.#name(hosted, content)
      .catch(error => { if (!(error instanceof RunnerError && error.status < 500)) this.#failures.report(`Session ${hosted.id}: naming it failed`, error); })
      .finally(() => { this.#namings.delete(naming); });
    this.#namings.add(naming);
  }

  async #name(hosted: HostedSession, content: string): Promise<void> {
    const claimed = await this.#oneAtATime(hosted.id, async () => {
      const { naming, ...rest } = await this.#record(hosted.id);
      if (naming) await this.#saveRecord(hosted.id, rest);
      return naming === true && rest.title === undefined && !rest.archivedAt;
    });
    if (!claimed || this.#stopping.signal.aborted) return;
    const reply = await this.#serving().act(hosted.id, "title", hosted.owner, sessionTitleRequest(content)) as { text?: unknown } | null;
    const title = typeof reply?.text === "string" ? sessionTitle(cleanTitle(reply.text)) : undefined;
    if (!title || title === hosted.title) return;
    await this.#oneAtATime(hosted.id, async () => {
      const now = await this.#record(hosted.id);
      if (now.title === undefined && !now.archivedAt) await this.#saveRecord(hosted.id, this.#noted({ ...now, title }, hosted.owner, "session.titled"));
    });
  }

  async namings(): Promise<void> {
    while (this.#namings.size) await Promise.all([...this.#namings]);
  }

  async #changeRecord(asker: Asker, hosted: HostedSession, judged: Judged, action: "rename" | "output" | "archive" | "unarchive" | "pack", input: Record<string, unknown> | undefined): Promise<unknown> {
    const runtime = this.#serving();
    const kept = await this.#record(hosted.id);
    const done = async (next: KeptSession): Promise<unknown> => {
      await this.#saveRecord(hosted.id, next);
      return { session: await this.#summary(hosted, judged.workspace!.id) };
    };
    const keys = input ? Object.keys(input) : [];
    if (action === "rename") {
      const title = keys.length === 1 && keys[0] === "title" ? sessionTitle(input!.title) : undefined;
      if (!title) throw new RunnerError(400, "The title must be a single non-empty line of at most 200 characters");
      return title === (kept.title ?? hosted.title) ? done(kept) : done(this.#noted({ ...kept, title }, asker.person, "session.renamed"));
    }
    if (action === "output") {
      if (keys.length !== 1 || keys[0] !== "toolOutput" || (input!.toolOutput !== "full" && input!.toolOutput !== "brief")) throw new RunnerError(400, "Tool output is either full or brief");
      const brief = input!.toolOutput === "brief";
      if (brief === (kept.brief === true)) return done(kept);
      const { brief: _was, ...rest } = kept;
      return done(this.#noted({ ...rest, ...(brief ? { brief: true as const } : {}) }, asker.person, "session.tool_output.updated", { toolOutput: input!.toolOutput }));
    }
    if (keys.length) throw new RunnerError(400, `A session is ${action === "pack" ? "packed" : `${action}d`} as it is: the request takes nothing`);
    if (action === "archive") {
      if (kept.archivedAt) return done(kept);
      await runtime.act(hosted.id, "stop", asker.person, {}).catch(() => undefined);
      await runtime.act(hosted.id, "tunnel", asker.person, { action: "stop", reason: "archived" }).catch(() => undefined);
      return done(this.#noted({ ...kept, archivedAt: new Date(this.#now()).toISOString() }, asker.person, "session.archived"));
    }
    if (action === "unarchive") {
      if (!kept.archivedAt) throw new RunnerError(409, "This session isn't archived");
      const { archivedAt: _archived, packedAt, ...rest } = kept;
      if (packedAt) {
        const answer = await runtime.act(hosted.id, "unpack", hosted.owner, {}) as { unpacked?: unknown } | null;
        if (typeof answer?.unpacked !== "boolean") throw new RunnerError(502, "The session gave an invalid unpack result");
      }
      const answer = await done(this.#noted(packedAt ? this.#noted(rest, asker.person, "session.unpacked") : rest, asker.person, "session.unarchived"));
      if (packedAt) await runtime.act(hosted.id, "restart", hosted.owner, {}).catch(() => undefined);
      this.#raw.delete(hosted.id);
      return answer;
    }
    if (!kept.archivedAt) throw new RunnerError(409, "Archive the session before packing its files");
    if (kept.packedAt) return done(kept);
    const answer = await runtime.act(hosted.id, "pack", asker.person, {}) as { packed?: unknown; files?: unknown; clones?: unknown; bytes?: unknown } | null;
    if (answer?.packed !== true) throw new RunnerError(502, "The session gave an invalid pack result");
    const counted = Object.fromEntries((["files", "clones", "bytes"] as const).flatMap(key => (Number.isSafeInteger(answer[key]) && (answer[key] as number) >= 0 ? [[key, answer[key]]] : [])));
    this.#raw.delete(hosted.id);
    return done(this.#noted({ ...kept, packedAt: new Date(this.#now()).toISOString() }, asker.person, "session.packed", counted));
  }

  #answersSudo(asker: Asker, hosted: HostedSession, hostPerson: string): boolean {
    return asker.person === hostPerson && hosted.owner === hostPerson;
  }

  async #sudo(asker: Asker, hosted: HostedSession, judged: Judged, body: unknown): Promise<unknown> {
    if (asker.person !== (await this.logs.me()).person) throw new RunnerError(403, "Only the host's own person answers sudo on it, in their own sessions");
    let answer;
    try { answer = parseSudoAnswer(body); }
    catch (error) { throw new RunnerError(400, error instanceof Error ? error.message : "Invalid sudo answer"); }
    const password = answer.password ?? answer.sealed;
    if (password !== undefined && Object.keys(judged.workspace!.state.roles).some(person => person !== asker.person)) {
      throw new RunnerError(403, "sudo takes a password only in sessions of a workspace you are alone in: every other member who writes to the session would act with it");
    }
    const relayed = { id: answer.id, ...(answer.sealed ? { sealed: answer.sealed } : answer.password !== undefined ? { password: answer.password } : { decline: true }), nonce: randomBytes(16).toString("hex") };
    const result = await this.#serving().act(hosted.id, "sudo", asker.person, relayed) as { answered?: unknown } | null;
    if (typeof result?.answered !== "boolean") throw new RunnerError(502, "The session gave an invalid sudo result");
    this.#raw.delete(hosted.id);
    await this.#oneAtATime(hosted.id, async () => this.#saveRecord(hosted.id, this.#noted(await this.#record(hosted.id), asker.person,
      password !== undefined ? "session.sudo.answered" : "session.sudo.declined", { promptId: answer.id, answered: result.answered })));
    return { answered: result.answered };
  }

  async #watch(asker: Asker, request: Extract<MeshSessionRequest, { type: "session-watch" }>, asked: MeshAsked): Promise<void> {
    const gone = AbortSignal.any([asked.signal, this.#stopping.signal]);
    const end = (status: number, reason: string): Promise<void> => asked.send({ type: "end", status, reason }).catch(() => {});
    let revision = request.since;
    let sent = 0;
    const proven = asked.proven();
    const hostPerson = (await this.logs.me()).person;
    for (let round = 0; !gone.aborted; round++) {
      if (proven && !asked.proven()) return end(401, PROVE_AGAIN);
      const hosted = await this.#serving().session(request.session);
      const judged = hosted && await this.#judge(asker, hosted, "read");
      if (!hosted || !judged?.workspace || judged.decision.refusal === "member") return end(404, NO_SESSION);
      if (!judged.decision.allowed) return end(403, refusalText(judged.decision, "watch"));
      this.#allow(asker, judged.workspace.id, WATCHED, hosted, judged.standing, round === 0);
      let raw: SessionView;
      try { raw = await this.#rawView(hosted.id); }
      catch (error) {
        if (!(error instanceof RunnerError)) this.#failures.report(`Session ${hosted.id}: reading it for a watch failed`, error);
        return end(error instanceof RunnerError ? error.status : 500, error instanceof RunnerError ? plain(error.message, 300, "The session couldn't be read") : "The session couldn't be read");
      }
      const brief = request.brief === true || (await this.#record(hosted.id)).brief === true;
      const shaped = this.#views.view(hosted.id, raw, revision, { brief, writes: hasPermission(judged.decision.permissions, "write"), sudo: this.#answersSudo(asker, hosted, hostPerson) }, this.#now());
      let frame: MeshFrame | undefined;
      if ("view" in shaped) frame = { type: "view", revision: shaped.revision, view: shaped.view as unknown as Record<string, unknown> };
      else if (shaped.patch.revision !== revision) frame = { type: "patch", patch: shaped.patch as unknown as Record<string, unknown> };
      else if (this.#now() - sent >= PING_MS) frame = { type: "ping" };
      if (frame) {
        try { await asked.send(frame); } catch { return; }
        sent = this.#now();
        revision = "view" in shaped ? shaped.revision : shaped.patch.revision;
      }
      await delay(raw.busy ? WORKING_MS : IDLE_MS, undefined, { signal: gone }).catch(() => {});
    }
    if (this.#stopping.signal.aborted) await end(503, "This host is stopping");
  }

  review(): Promise<void> {
    if (this.#reviewed === this.logs.store.version || !this.#runtime) return Promise.resolve();
    this.#reviewing ??= (async () => {
      try {
        for (let version = this.logs.store.version; this.#reviewed !== version; version = this.logs.store.version) {
          const listed = await this.#ledger.review(item => this.#verdict(item));
          if (listed) this.#failures.report("Mesh sessions", `this host's logs now refuse ${listed} thing${listed === 1 ? "" : "s"} it had allowed: "pikibun mesh allowed" lists them`);
          this.#reviewed = version;
        }
      } catch (error) {
        this.#failures.report("Reviewing what this host allowed failed", error);
      } finally {
        this.#reviewing = undefined;
      }
    })();
    return this.#reviewing;
  }

  async #changeOf(log: string, id: string | undefined): Promise<RefusingChange | undefined> {
    const entry = id === undefined ? undefined : (await this.logs.store.entries(log, [id]))[0];
    return entry ? { log, id: entry.id, ...(entry.operation.actor ? { actor: entry.operation.actor } : {}), device: entry.operation.device, at: entry.operation.at } : undefined;
  }

  async #removalOf(person: string, device: string): Promise<RefusingChange | undefined> {
    for (const log of [...(await this.logs.store.chain(person).catch(() => undefined))?.logs ?? [person]].reverse()) {
      const counted = await this.logs.store.counted(log);
      const removals = (await this.logs.store.entries(log)).filter(entry => counted.has(entry.id) && entry.operation.action.type === "remove" && entry.operation.action.device === device)
        .sort((left, right) => (left.operation.at < right.operation.at ? -1 : left.operation.at > right.operation.at ? 1 : left.id < right.id ? -1 : 1));
      if (removals[0]) return { log, id: removals[0].id, device: removals[0].operation.device, at: removals[0].operation.at };
    }
    return undefined;
  }

  async #verdict(item: Allowance): Promise<Verdict> {
    const hosted = item.session === undefined ? undefined : await this.#serving().session(item.session);
    if (item.session !== undefined && !hosted) return "gone";
    const workspace = await this.#workspace(hosted?.workspace ?? item.workspace);
    if (!workspace) return "gone";
    if (item.device !== undefined) {
      const standing = deviceStanding(await this.logs.store.user(item.person), item.device, this.#now());
      if (standing === "expired") return "gone";
      if (standing === "unknown") return { reason: "device", ...this.#with(await this.#removalOf(item.person, item.device)) };
    }
    const handed = workspace.id === item.workspace ? undefined : await this.#changeOf(workspace.id, workspace.id);
    const decided = async (person: string) => this.#with(handed ?? await this.#changeOf(workspace.id, workspace.state.grants[person]));
    if (!workspace.state.roles[item.person]) return { reason: "member", ...await decided(item.person) };
    if (item.action === LISTED || (item.action.startsWith(REACHED) && item.session === undefined)) return "allowed";
    if (item.action === STARTED) return startsSessions(workspace.state, item.person) ? "allowed" : { reason: "role", ...await decided(item.person) };
    if (!hosted) return "gone";
    if (!workspace.state.roles[hosted.owner]) return { reason: "owner-left", ...await decided(hosted.owner) };
    const permission = item.action === WATCHED ? "read" : item.action.startsWith(ACTED) ? item.action.slice(ACTED.length)
      : item.action.startsWith(REACHED) ? reachedPermissions[item.action.slice(REACHED.length)] : sessionActionPermissions[item.action as MeshSessionAction];
    if (!(permissions as readonly unknown[]).includes(permission)) return "gone";
    const held = memberSessionPermissions(workspace.state, item.person, { owner: hosted.owner, grants: item.grant ? { [item.person]: item.grant } : {} });
    return hasPermission(held, permission as Permission) ? "allowed" : { reason: "role", ...await decided(item.person) };
  }

  #with(change: RefusingChange | undefined): { change?: RefusingChange } {
    return change ? { change } : {};
  }

  async allowed(): Promise<Refused[]> {
    await this.review();
    return this.#ledger.listed();
  }

  async keptAllowed(): Promise<Allowance[]> {
    await this.review();
    return this.#ledger.kept();
  }

  async agentActivity(): Promise<AgentRecord> {
    const { entries, dropped } = await this.#ledger.agents();
    const agents = entries.slice(0, agentActivityLimits.listed);
    const workspaces = new Map<string, Promise<string | undefined>>();
    const people = new Map<string, Promise<string | undefined>>();
    const titles = new Map<string, Promise<string | undefined>>();
    const once = <T>(held: Map<string, Promise<T>>, key: string, find: () => Promise<T>): Promise<T> => {
      if (!held.has(key)) held.set(key, find().catch(() => undefined as T));
      return held.get(key)!;
    };
    const workspaceName = (id: string) => once(workspaces, id, async () => plain((await this.#workspace(id))?.state.name, agentActivityLimits.nameChars, "") || undefined);
    const personName = (id: string) => once(people, id, async () => plain((await this.logs.store.user(id))?.settings.name, agentActivityLimits.nameChars, "") || undefined);
    const title = (id: string) => once(titles, id, async () => {
      const hosted = await this.#runtime?.session(id);
      if (!hosted) return undefined;
      return plain((await this.#record(id)).title ?? hosted.title, agentActivityLimits.titleChars, "") || undefined;
    });
    const named = async <K extends string>(key: K, value: Promise<string | undefined>): Promise<Partial<Record<K, string>>> => {
      const found = await value;
      return found ? { [key]: found } as Record<K, string> : {};
    };
    const activity = await Promise.all(agents.map(async item => ({
      action: (item.action === STARTED ? "create" : item.action.slice(REACHED.length)) as AgentActivity["action"],
      person: item.person, ...await named("personName", personName(item.person)),
      workspace: item.workspace, ...await named("workspaceName", workspaceName(item.workspace)),
      ...(item.session ? { session: item.session, ...await named("sessionTitle", title(item.session).then(found => found ?? item.title)) } : {}),
      ...(item.hostEnvironment ? { hostEnvironment: item.hostEnvironment } : {}),
      ...(item.fromWorkspace ? { fromWorkspace: item.fromWorkspace, ...await named("fromWorkspaceName", workspaceName(item.fromWorkspace)) } : {}),
      ...(item.fromSession ? { fromSession: item.fromSession } : {}), ...(item.fromTitle ? { fromTitle: item.fromTitle } : {}),
      count: item.count, first: item.first, last: item.last,
    })));
    return { activity, total: entries.length, ...(dropped ? { dropped } : {}) };
  }

  async forgetAllowed(): Promise<number> {
    const count = await this.#ledger.clear();
    await this.#ledger.flush();
    return count;
  }

  async close(): Promise<void> {
    this.#stopping.abort();
    this.#listings.close();
    this.#roomReaders.close();
    await this.#rooms.close();
    if (this.#sweeping) clearInterval(this.#sweeping);
    if (this.#scheduling) clearInterval(this.#scheduling);
    await this.namings();
    await this.#between.close();
    await this.#schedules.close();
    await this.#parcels.close();
    await this.mcp.close();
    await this.#ledger.flush();
  }
}
