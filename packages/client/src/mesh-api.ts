import { entryImageRequest } from "../../shared/src/entry-images";
import { decodeMeshCode, invitedRoles, meshLimits, parseMeshResponse, type MeshAddress, type MeshParcelSource, type MeshSessionAction, type MeshSessionSummary } from "../../shared/src/mesh";
import { peerStates, type PeerState } from "../../shared/src/mesh-peers";
import { askNotifications, listSessions, newSessionId, type SessionListing } from "../../shared/src/mesh-asks";
import {
  defaultNotificationPreferences, heardPreferences, MAX_HANDLED_NOTIFICATIONS, notificationKinds, notificationText, notificationWanted, parseNotificationPreferences, sentPreferences,
  type FeedNotification, type NotificationDevice, type NotificationKind, type NotificationPreferences,
} from "../../shared/src/notifications";
import { meshLink, meshNetworkNames, type MeshLink, type MeshNetwork } from "../../shared/src/mesh-network";
import { MeshError, type MeshEnd } from "../../shared/src/mesh-endpoint";
import { GIT_EMAIL_SETTING, GIT_NAME_SETTING, gitIdentity, memberSessionPermissions, startsSessions, parseToolGroupSetting, TOOL_GROUP_SETTING, toolGroupKey, toolMemberKey } from "../../shared/src/mesh-sessions";
import { sessionRoleOf, sessionRolePermissions, validateUserEnv } from "../../shared/src/policy";
import { canonicalGroupTools, groupTools, roleTools, type ToolGroupSettings } from "../../shared/src/tool-groups";
import { permissions, workspaceRoles, type ModelDefinition, type Permission, type Schedule, type ScheduleModelChoice, type SessionRecord, type SessionRole, type SessionView, type UserProfile, type WorkspaceRole } from "../../shared/src/types";
import type { WorkspaceLogState } from "../../shared/src/workspace-log";
import { offeredDatabase, type WorkspaceScheduleRow } from "../../shared/src/workspace-database";
import { parseStartRepositories } from "../../shared/src/mesh";
import { decodeShareToken, shareUrl } from "../../shared/src/share-link";
import { excerptLimits, excerptRequest } from "../../shared/src/sharing";
import { AUTO_MODE_SOURCE, autoModeModels } from "../../shared/src/auto-mode";
import { extensionSwitchOn } from "../../shared/src/piki-extensions";
import { workspaceExtensions } from "../../shared/src/mesh-offers";
import type { LentMcpServer } from "../../shared/src/remote-mcp";
import { isPersonal, PERSONAL_NAME, personalState } from "../../shared/src/mesh-personal";
import { ApiError, type Api, type RequestOptions } from "./api";
import { createRoomDoor, lastReply } from "./mesh-room";
import { suggestedReplies } from "./message-actions";
import { createWaitingDoor } from "./mesh-waiting";
import { JOIN_REQUESTS_SETTING } from "../../shared/src/mesh-logs";
import { roomHome, validRoomMessageId } from "../../shared/src/workspace-room";
import type { FollowedView, HostSessions, MeshClient, MeshIdentity, WorkspaceHost } from "./mesh-client";
import { takesSessions } from "./mesh-client";
import { findMeshRow, meshRefusal } from "./mesh-map";
import { mediaStore, type MediaStore } from "./media-store";
import { askAvailable, ownAvailable, type OwnFeature } from "./own-availability";
import { meshSessionName, parseMeshSessionName, shortId, type MeshDeviceRow, type MeshHost, type MeshHostState, type MeshMember, type MeshOffer, type MeshWorkspace } from "./mesh-names";
import {
  bundleOffers, extensionOfferName, managesOffers, mcpOffers, mcpPrefix, offeredBundle, offeredCredential, offeredExtension, offeredHost, offeredMcp, offeredSource, sourceOffers, workspaceMcp, workspaceSources,
  modelKeyOffers, type LentSource, type OfferedBundle,
} from "../../shared/src/mesh-offers";
import { modelKeyProvider, modelKeyProviderName, modelKeyProviders, parseModelKeySummary, type ModelKeySummary } from "../../shared/src/model-keys";
import { documentKind } from "../../shared/src/sources";
import { fileUploadLimits } from "../../shared/src/file-uploads";
import { keptElsewhere, memoryPlace, repositoryFromAddress, sessionSettingNames, workspaceMemoryStore, type MeshRepository } from "../../shared/src/mesh-workspace";
import { packageRegistryDomains } from "../../shared/src/network";
import { gitProviderHosts, gitProviderNames, gitProviders, repositoryFullName, type GitAccount, type GitProvider, type WorkspaceRepository } from "../../shared/src/repositories";
import type { WorkspaceConnection } from "../../shared/src/workspace-connections";
import type { OwnHost } from "./mesh-client";
import type { LocalModelSummary } from "../../shared/src/connector";
import { gpuKinds, parseHostProfileSettings, type GpuKind, type HostConfig } from "../../shared/src/host-config";
import { extensionAvailability, hostRunsExtension, parseHostExtensionsReport, personalInstructionsLimit, type ExtensionAvailability, type HostExtensionsReport } from "../../shared/src/host-extensions";
import { checkArtifact, checkArtifactList } from "../../shared/src/artifacts";
import { checkMediaRange, downloadLinkType, mediaLimits, mediaLinkType, type MediaRange } from "../../shared/src/media";
import type { CrossSessionSummary, SessionConnections } from "../../shared/src/cross-session";
import type { HostHardware } from "../../shared/src/hardware";
import { hostDirectoryRule, validHostDirectory } from "../../shared/src/host-directory";
import { checkSessionExport, sessionExportName, workspaceExport, workspaceExportName, type ExportedHost } from "../../shared/src/mesh-exports";
import { parseTemplate, TEMPLATE_ID, templateLimits, templateName, type WorkspaceTemplate } from "../../shared/src/mesh-templates";
import { environment, preferenceLimits, preferenceNames } from "../../shared/src/mesh-preferences";
import { backupKeyIdOf, backupLimits, parseBackupKeys, parseKeyHolders, type BackupKey } from "../../shared/src/mesh-backup";
import { parseFormerChoice, parseFormerSession, type FormerSession } from "../../shared/src/mesh-former";
import { parseAgentActivities } from "../../shared/src/mesh-agent-activity";
import { WORKSPACE_RELAYS_SETTING, workspaceRelaysProblem, workspaceRelaysValue } from "../../shared/src/mesh-relays";
import {
  agentSettingKey, namedWorkspaceAgent, validAgentName, workspaceAgentChange, workspaceAgentLimits, workspaceAgentNameRule, workspaceAgents, type ListedWorkspaceAgent, type NamedAgent, type WorkspaceAgentList,
} from "../../shared/src/workspace-agents";

export * from "./mesh-names";

const CODE_MINUTES = 15;
const SHARED_PREFERENCES_MS = 60_000;
const LISTED_MS = 2_000;
const ASK_MS = 8_000;
const QUICK_MS = 2_000;
const TOLD_AFTER_MS = 100;
const AWAY_MS = 20_000;
const NETWORK_SETTLE_MS = 30_000;
const DESCRIBED_MS = 5_000;
const DESCRIBE_MS = 4_000;
const GITHUB_SIGN_IN_MS = 40_000;
const ACCOUNT_MS = 20_000;
const ACCOUNT_SAVE_MS = 90_000;
const MOVE_MS = 5 * 60_000;
const INSTALL_MS = 5 * 60_000;
const CLAIMS_MS = 10 * 60_000;
const PREFERENCES_MS = 60_000;
const NOTED_MOST = 500;
const FEED_HOSTS = 64;
const ARCHIVE_CHILDREN_LIMIT = 200;
const ARCHIVE_CHILDREN_AT_ONCE = 6;
const LISTS_ALL_MS = 10 * 60_000;
const AGENT_HEARD_MS = 1_000;
const SEEN_FILE = "seen-hosts.json";
const SEEN_VERSION = 2;
const DAY_MS = 24 * 60 * 60_000;
const SEEN_MS = 30 * DAY_MS;
const SEEN_AFTER_MS = 1_000;
const SEEN_CHARACTERS = 1_000_000;
const SEEN_ANSWER = /^[A-Za-z0-9_-]{1,128} [A-Za-z0-9_-]{43}$/;
const SEEN_DEVICE = /^[A-Za-z0-9_-]{43}$/;
const MEDIA_ENTRY_LENGTH = 256;

const answerName = (workspace: string, device: string, active: boolean) => `${workspace} ${device}${active ? "" : " all"}`;
const MODEL_NAME = /^([A-Za-z0-9_-]{43})\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})\/(.+)$/;

export interface MeshDoorOptions {
  client: MeshClient;
  askMs?: number;
  quickMs?: number;
  now?: () => number;
  media?: MediaStore;
}

export interface MeshDoor {
  api: Api;
  onSessions(listener: () => void): () => void;
  onRoom(listener: () => void): () => void;
  networkChanged(): Promise<void>;
  forget(): Promise<void>;
  follow(session: string, shown: (followed: FollowedView) => void, options?: { from?: FollowedView; brief?: boolean; signal?: AbortSignal }): Promise<MeshEnd>;
}

interface Asked {
  params: Record<string, string>;
  query: URLSearchParams;
  body: Record<string, unknown>;
}

interface HeldAnswer {
  asked: number;
  at: number;
  pending: boolean;
  away: boolean;
  reached: boolean;
  late: boolean;
  found: Promise<HostSessions>;
}

interface Located {
  session: string;
  host: WorkspaceHost;
  address: MeshAddress;
}

type SettledAnswer = Omit<HostSessions, "host"> & { host?: WorkspaceHost };

interface Settled {
  asked: number;
  at: number;
  answer: SettledAnswer;
}

function seenEntries(value: unknown, named: RegExp, oldest: number): [string, Record<string, unknown> & { at: number }][] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([name, item]): [string, Record<string, unknown> & { at: number }][] => {
    const entry = item as { at?: unknown } | null;
    return named.test(name) && entry && typeof entry === "object" && typeof entry.at === "number" && entry.at >= oldest ? [[name, entry as Record<string, unknown> & { at: number }]] : [];
  });
}

function seenError(value: unknown): { status: number; message: string } | undefined {
  const given = value as { status?: unknown; message?: unknown } | null | undefined;
  return given && typeof given === "object" && Number.isInteger(given.status) && typeof given.message === "string" && given.message.length <= 1000
    ? { status: given.status as number, message: given.message } : undefined;
}

function seenAnswer(value: unknown): SettledAnswer | undefined {
  if (!value || typeof value !== "object") return undefined;
  const given = value as Record<string, unknown>;
  if (given.state === "listed") {
    const listing = parseMeshResponse({ type: "sessions", workspace: given.workspace, sessions: given.sessions, creates: given.creates, models: given.models,
      ...(given.archived === undefined ? {} : { archived: given.archived }), ...(given.agents === undefined ? {} : { agents: given.agents }), ...(given.version === undefined ? {} : { version: given.version }) });
    if (listing?.type !== "sessions") return undefined;
    return { state: "listed", workspace: listing.workspace, sessions: listing.sessions, creates: listing.creates, models: listing.models,
      ...(listing.archived === undefined ? {} : { archived: listing.archived }), ...(listing.agents ? { agents: true as const } : {}), ...(listing.version ? { version: listing.version } : {}) };
  }
  if (given.state !== "refused" && given.state !== "unreachable" && given.state !== "unaddressed") return undefined;
  const error = seenError(given.error);
  return { state: given.state, sessions: [], creates: false, models: [], ...(error ? { error } : {}) };
}

function seenLink(value: unknown): MeshLink | undefined {
  const given = value as Partial<Record<keyof MeshLink, unknown>> | null | undefined;
  if (!given || typeof given !== "object" || (given.method !== "direct" && given.method !== "relay" && given.method !== "unknown")) return undefined;
  if (given.network !== undefined && (typeof given.network !== "string" || !Object.hasOwn(meshNetworkNames, given.network))) return undefined;
  if (given.address !== undefined && (typeof given.address !== "string" || given.address.length > 300)) return undefined;
  return { method: given.method, ...(typeof given.network === "string" ? { network: given.network as MeshNetwork } : {}), ...(typeof given.address === "string" ? { address: given.address } : {}) };
}

const dayOf = (at: number): number => at - (at % DAY_MS);

function lasting(answer: SettledAnswer): SettledAnswer {
  const { host: _host, ...rest } = answer;
  return { ...rest, sessions: rest.sessions.map(({ activity: _activity, activityAt: _activityAt, ...session }) => session) };
}

function refused(error: unknown): unknown {
  if (!(error instanceof MeshError)) return error;
  const code = error.status === 502 || error.status === 504 ? "host_unreachable" : "refused";
  return new ApiError(error.status, code, error.message);
}

function repositoryRow(workspace: string, repository: MeshRepository): WorkspaceRepository {
  return {
    id: repository.id, workspaceId: workspace, provider: repository.provider, host: repository.host, repositoryId: "", fullName: repository.fullName, ref: repository.ref ?? "HEAD",
    private: false, createdAt: "", forbidDefaultBranchPush: repository.forbidDefaultBranchPush === true, lfs: repository.lfs === true, readAs: "members",
  };
}

function formerSessions(value: unknown): FormerSession[] {
  return Array.isArray(value) ? value.map(parseFormerSession).filter((item): item is FormerSession => item !== undefined) : [];
}

function invalid(message: string): ApiError {
  return new ApiError(400, "invalid_input", message);
}

function text(value: unknown, what: string, most = 1000): string {
  if (typeof value !== "string" || !value.trim() || value.length > most) throw invalid(`${what} is missing`);
  return value;
}

function key(value: unknown, what: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw invalid(`${what} is named by an ID of 43 letters and digits.`);
  return value;
}

function mediaBytes(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

function worktreePath(value: string | null): string {
  const path = (value ?? "").replace(/^\.\/+/, "").replace(/\/+$/, "") || ".";
  if (path.length > 1024 || path.startsWith("/") || path.includes("\\") || /[\x00-\x1f\x7f]/.test(path)
    || (path !== "." && path.split("/").some(part => part === "" || part === "." || part === ".."))) throw invalid("Expected a path relative to the session worktree.");
  return path;
}

const WORKSPACE_ONLY = /^\/api\/workspaces\/:workspace\/(network|network\/requests|network\/link|relays|export)$/;

function parameters(pattern: string, path: string): Record<string, string> {
  const wanted = pattern.split("/");
  const given = path.split("/");
  const found: Record<string, string> = {};
  wanted.forEach((part, index) => {
    if (!part.startsWith(":")) return;
    try { found[part.slice(1)] = decodeURIComponent(given[index] ?? ""); } catch { found[part.slice(1)] = given[index] ?? ""; }
  });
  return found;
}

export function createMeshDoor(options: MeshDoorOptions): MeshDoor {
  const { client } = options;
  const now = options.now ?? Date.now;
  const askMs = options.askMs ?? ASK_MS;
  const quickMs = Math.min(options.quickMs ?? QUICK_MS, askMs);
  const answers = new Map<string, HeldAnswer>();
  const settled = new Map<string, Settled>();
  const links = new Map<string, { at: number; link: MeshLink }>();
  const sessionListeners = new Set<() => void>();
  const roomListeners = new Set<() => void>();
  let telling: ReturnType<typeof setTimeout> | undefined;
  let asks = 0;
  let networkAt = -Infinity;
  let networkAsks = 0;
  let holder: string | undefined;
  let forgotten = 0;
  let restoring: { person: string; done: Promise<void> } | undefined;
  let keeping: ReturnType<typeof setTimeout> | undefined;
  let kept: string | undefined;
  let seenTurn: Promise<unknown> = Promise.resolve();

  function inSeenTurn(work: () => Promise<void>): Promise<void> {
    const next = seenTurn.then(work, work);
    seenTurn = next.catch(() => undefined);
    return next;
  }

  function forgetSeen(): Promise<void> {
    forgotten++;
    answers.clear();
    settled.clear();
    links.clear();
    restoring = undefined;
    kept = undefined;
    if (keeping) { clearTimeout(keeping); keeping = undefined; }
    return inSeenTurn(async () => { await client.logs.keep.remove(SEEN_FILE); });
  }

  function holdFor(person: string | undefined): void {
    if (person === holder) return;
    if (holder !== undefined) void forgetSeen().catch(() => undefined);
    holder = person;
  }

  function restoreSeen(person: string): Promise<void> {
    if (restoring?.person === person) return restoring.done;
    const from = forgotten;
    const current = () => from === forgotten && holder === person;
    const done = inSeenTurn(async () => {
      if (!current()) return;
      let saved: { version?: unknown; person?: unknown; answers?: unknown; links?: unknown } | null;
      try { saved = JSON.parse(await client.logs.keep.read(SEEN_FILE) ?? "null") as typeof saved; } catch { return; }
      if (!saved || typeof saved !== "object" || !current()) return;
      if (saved.version !== SEEN_VERSION || saved.person !== person) {
        await client.logs.keep.remove(SEEN_FILE);
        return;
      }
      const oldest = now() - SEEN_MS;
      for (const [name, item] of seenEntries(saved.answers, SEEN_ANSWER, oldest)) {
        const answer = seenAnswer(item.answer);
        if (answer && !settled.has(name)) settled.set(name, { asked: 0, at: item.at, answer });
      }
      for (const [device, item] of seenEntries(saved.links, SEEN_DEVICE, oldest)) {
        const link = seenLink(item.link);
        if (link && !links.has(device)) links.set(device, { at: item.at, link });
      }
    }).catch(() => undefined);
    restoring = { person, done };
    return done;
  }

  async function seenPerson(): Promise<string | undefined> {
    let person: string | undefined;
    try { person = (await client.identity())?.person; } catch { return undefined; }
    holdFor(person);
    if (person) await restoreSeen(person);
    return person;
  }

  function keepSeen(): void {
    if (keeping) return;
    keeping = setTimeout(() => { keeping = undefined; void writeSeen().catch(() => undefined); }, SEEN_AFTER_MS);
    (keeping as { unref?: () => void }).unref?.();
  }

  async function writeSeen(): Promise<void> {
    const person = await seenPerson();
    if (!person) return;
    const from = forgotten;
    await inSeenTurn(async () => {
      if (from !== forgotten || holder !== person) return;
      const oldest = now() - SEEN_MS;
      const answers: Record<string, { at: number; answer: SettledAnswer }> = {};
      let size = 0;
      const newest = [...settled].filter(([name, item]) => SEEN_ANSWER.test(name) && item.at >= oldest && item.answer.state !== "asking").sort(([, left], [, right]) => right.at - left.at);
      for (const [name, item] of newest) {
        const answer = lasting(item.answer);
        size += name.length + JSON.stringify(answer).length;
        if (size > SEEN_CHARACTERS) break;
        answers[name] = { at: dayOf(item.at), answer };
      }
      const seen = [...links].filter(([, item]) => item.at >= oldest).map(([device, item]) => [device, { at: dayOf(item.at), link: item.link }]);
      const text = JSON.stringify({ version: SEEN_VERSION, person, answers, links: Object.fromEntries(seen) });
      if (text === kept) return;
      await client.logs.keep.write(SEEN_FILE, text);
      if (from === forgotten) kept = text;
    });
  }

  function rememberLink(person: string, device: string, link: MeshLink): void {
    if (person !== holder) return;
    const { rttMs: _rtt, ...shown } = link;
    const known = links.get(device);
    links.set(device, { at: now(), link: shown });
    if (!known || dayOf(known.at) !== dayOf(now()) || JSON.stringify(known.link) !== JSON.stringify(shown)) keepSeen();
  }

  function sessionsChanged(): void {
    if (telling || !sessionListeners.size) return;
    telling = setTimeout(() => {
      telling = undefined;
      for (const listener of [...sessionListeners]) {
        try { listener(); } catch { }
      }
    }, TOLD_AFTER_MS);
  }

  function roomChanged(): void {
    for (const listener of [...roomListeners]) {
      try { listener(); } catch { }
    }
  }

  client.onRoomChanged((host, workspace) => {
    if (!rooms.keptBy(host, workspace)) return;
    waitingDoor.forget("room", workspace);
    roomChanged();
  });
  client.onSessionsChanged((host, workspace) => {
    const names = [answerName(workspace, host, true), answerName(workspace, host, false)];
    if (!names.some(name => answers.has(name) || settled.has(name))) return;
    for (const name of names) answers.delete(name);
    sessionsChanged();
  });
  client.onChange(() => {
    let dropped = false;
    for (const [name, entry] of answers) {
      if (entry.pending || !entry.away) continue;
      answers.delete(name);
      dropped = true;
    }
    if (dropped) sessionsChanged();
  });
  const listsAll = new Map<string, number>();
  const listsAgents = new Map<string, number>();
  const listsTimes = new Map<string, number>();
  const listsVersions = new Map<string, number>();
  const records = new Map<string, SessionRecord>();
  const reached = new Map<string, MeshHostState>();
  const media = options.media ?? mediaStore();

  async function mediaFile(session: string, path: string, mimeType: string): Promise<Blob> {
    const chunk = mediaLimits.chunkBytes;
    const part = async (offset: number): Promise<MediaRange> => {
      const said = await act(session, "files", { path, offset, length: chunk });
      const range = checkMediaRange(said.range, { offset, length: chunk });
      if (!range) throw new ApiError(502, "invalid_answer", "The session's host answered with something that isn't the part of the file asked for.");
      return range;
    };
    const first = await part(0);
    const size = first.size;
    if (size > mediaLimits.fileBytes) {
      throw new ApiError(413, "too_large", `This file is ${megabytes(size)}: the app plays and shows files up to ${megabytes(mediaLimits.fileBytes)} from a session's worktree.`);
    }
    const parts: Uint8Array<ArrayBuffer>[] = [mediaBytes(first.data)];
    const offsets: number[] = [];
    for (let offset = chunk; offset < size; offset += chunk) offsets.push(offset);
    let next = 0;
    let failed = false;
    await Promise.all(Array.from({ length: Math.min(mediaLimits.parts, offsets.length) }, async () => {
      while (!failed && next < offsets.length) {
        const index = next++;
        try {
          const range = await part(offsets[index]!);
          if (range.size !== size) throw new ApiError(409, "changed", "The file changed while it was read: try again.");
          parts[index + 1] = mediaBytes(range.data);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }));
    return new Blob(parts, { type: mimeType });
  }

  async function identity(): Promise<MeshIdentity> {
    const found = await client.identity();
    holdFor(found?.person);
    if (!found) throw new ApiError(401, "nobody", "This device is nobody's yet: enrol it by a code from one of your devices, or start as a new person.");
    return found;
  }

  async function profile(found: MeshIdentity): Promise<UserProfile> {
    const name = found.name ?? "";
    const kept = await client.preferences();
    const env = kept.environment ?? {};
    return { id: found.person, username: null, githubId: found.github ? String(found.github.id) : null, githubLogin: found.github?.login ?? null, displayName: name, gitName: found.git.name ?? name, gitEmail: found.git.email ?? `${found.person}@person.pikibun.invalid`, env,
      ...(kept.instructions ? { instructions: kept.instructions } : {}), githubConnected: false };
  }

  async function preferences(): Promise<{ order: string[]; hidden: string[] }> {
    const saved = await client.preferences();
    return { order: saved.workspaceOrder ?? [], hidden: saved.hiddenWorkspaces ?? [] };
  }

  let sharedAt = -Infinity;

  function workspaceIds(value: unknown): string[] {
    const ids = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && /^[A-Za-z0-9_-]{43}$/.test(item)) : [];
    return [...new Set(ids)].slice(0, preferenceLimits.workspaces);
  }

  async function state(workspace: string): Promise<{ id: string; state: WorkspaceLogState }> {
    const me = await client.logs.known();
    if (me && isPersonal(workspace, me)) return { id: me, state: personalState(me) };
    const id = await client.logs.current(workspace);
    const found = await client.logs.store.workspace(id);
    if (!found) throw new ApiError(404, "not_found", "This device doesn't keep that workspace.");
    return { id, state: found };
  }

  async function workspaces(): Promise<MeshWorkspace[]> {
    const { person } = await identity();
    const kept = await client.workspaces();
    const chosen = await preferences();
    const personal: MeshWorkspace = { id: person, name: PERSONAL_NAME, ownerId: person, role: client.logs.kind === "browser" ? "viewer" : "owner", members: 1, first: true, personal: true };
    const shown: MeshWorkspace[] = [];
    for (const item of kept) {
      if (!item.role || item.continued) continue;
      const found = await client.logs.store.workspace(item.id);
      if (!found) continue;
      shown.push({
        id: item.id, name: item.name, ownerId: found.founder, role: item.role, members: item.members, first: found.founder === person,
        ...(chosen.hidden.includes(item.id) ? { hidden: true } : {}), ...(roomHome(found.settings) ? { room: true as const } : {}), ...(item.continues ? { continues: item.continues } : {}), ...(item.choose ? { successors: item.choose } : {}),
      });
    }
    const place = (id: string) => { const at = chosen.order.indexOf(id); return at < 0 ? chosen.order.length : at; };
    return [personal, ...shown.sort((left, right) => place(left.id) - place(right.id) || left.name.localeCompare(right.name) || (left.id < right.id ? -1 : 1))];
  }

  const claims = new Map<string, { at: number; login: string | null }>();
  let claiming: Promise<void> | undefined;

  function checkClaims(people: readonly string[]): void {
    const due = people.filter(person => { const known = claims.get(person); return !known || now() - known.at > CLAIMS_MS; });
    if (!due.length || claiming || ownAvailable(client.logs.kind, "githubNames") !== true) return;
    claiming = (async () => {
      const claimed = await client.claimedGithub(due);
      for (const person of due) if (!claimed.includes(person)) claims.set(person, { at: now(), login: null });
      const host = claimed.length ? (await client.ownHosts()).find(item => item.address) : undefined;
      if (!host) return;
      const said = (await ownAsk(host, "claims-check", { people: claimed }, DESCRIBE_MS)).claims as Record<string, { login?: unknown; verified?: unknown } | null> | undefined;
      for (const person of claimed) {
        const found = said?.[person];
        claims.set(person, { at: now(), login: found && found.verified === true && typeof found.login === "string" ? found.login : null });
      }
    })().catch(() => undefined).finally(() => { claiming = undefined; });
  }

  async function members(workspace: string): Promise<MeshMember[]> {
    const found = await client.members((await state(workspace)).id);
    checkClaims(found.map(member => member.person));
    return found.map(member => ({
      userId: member.person, role: member.role, displayName: member.name ?? shortId(member.person), ...(member.name ? { name: member.name } : {}), username: null, githubLogin: claims.get(member.person)?.login ?? null,
      devices: member.devices, you: member.you, ...(member.unconfirmed ? { unconfirmed: member.unconfirmed } : {}),
    }));
  }

  async function listingOf(person: string, address: MeshAddress, device: string, workspace: string, active: boolean): Promise<SessionListing> {
    const asks = async (refusals: Map<string, number>, wanted: { active?: boolean; agents?: boolean; times?: boolean; version?: boolean }): Promise<SessionListing | undefined> => {
      const refusedAt = refusals.get(device);
      if (refusedAt !== undefined && now() - refusedAt <= LISTS_ALL_MS) return undefined;
      try {
        const answer = await listSessions(client.endpoint, person, address, workspace, { timeoutMs: askMs, ...wanted });
        refusals.delete(device);
        return answer;
      } catch (error) {
        if (!(error instanceof MeshError) || error.status !== 400) throw error;
        refusals.set(device, now());
        return undefined;
      }
    };
    const known = await asks(listsVersions, { active, agents: true, times: true, version: true }) ?? await asks(listsTimes, { active, agents: true, times: true }) ?? await asks(listsAgents, { active, agents: true }) ?? (active ? await asks(listsAll, { active: true }) : undefined);
    if (known) return known;
    const answer = await listSessions(client.endpoint, person, address, workspace, { timeoutMs: askMs });
    if (!active) return answer;
    const sessions = answer.sessions.filter(item => !item.archived);
    return { ...answer, sessions, archived: answer.sessions.length - sessions.length };
  }

  function reachedSince(entry: HeldAnswer, device: string): boolean {
    return !entry.reached && client.endpoint.reaches(device);
  }

  function askedOf(person: string, host: WorkspaceHost, workspace: string, active: boolean): HeldAnswer {
    const name = answerName(workspace, host.device, active);
    const held = answers.get(name);
    if (held && (held.pending || now() - held.at < (held.away && !reachedSince(held, host.device) ? AWAY_MS : LISTED_MS))) return held;
    const none = { host, sessions: [], creates: false, models: [] };
    const asking = ++asks;
    let shaken = false;
    const found = (async (): Promise<HostSessions> => {
      if (!host.address) return { ...none, state: "unaddressed" };
      try {
        const answer = await listingOf(person, host.address, host.device, workspace, active);
        const creates = answer.creates && takesSessions(host);
        return { host, state: "listed", workspace: answer.workspace, sessions: answer.sessions, creates, models: creates ? answer.models : [],
          ...(answer.archived === undefined ? {} : { archived: answer.archived }), ...(answer.agents ? { agents: true as const } : {}), ...(answer.version ? { version: answer.version } : {}) };
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
        const unreachable = error.status === 502 || error.status === 504;
        const last = holder === person ? settled.get(name) : undefined;
        if (unreachable && last?.answer.state === "listed" && (asking <= networkAsks || now() - networkAt < NETWORK_SETTLE_MS)) {
          shaken = true;
          return { ...last.answer, host };
        }
        return { ...none, state: unreachable ? "unreachable" : "refused", error: { status: error.status, message: error.message } };
      }
    })();
    const entry: HeldAnswer = { asked: asking, at: now(), pending: true, away: false, reached: client.endpoint.reaches(host.device), late: false, found };
    answers.set(name, entry);
    void found.then(answer => {
      entry.at = now();
      entry.pending = false;
      entry.away = answer.state === "unreachable";
      const last = holder === person ? settled.get(name) : undefined;
      if (!shaken && holder === person && (!last || last.asked < entry.asked)) {
        settled.set(name, { asked: entry.asked, at: now(), answer });
        if (active) keepSeen();
      }
      const back = answer.state === "listed" && last !== undefined && last.asked < entry.asked && last.answer.state !== "listed";
      if (entry.late || back) sessionsChanged();
    }, () => { if (answers.get(name) === entry) answers.delete(name); });
    return entry;
  }

  async function asked(workspace: string, active: boolean): Promise<HostSessions[]> {
    const { person } = await identity();
    return Promise.all((await client.hosts(workspace)).map(host => askedOf(person, host, workspace, active).found));
  }

  async function askedQuickly(workspace: string, options: { active: boolean; asking?: boolean }): Promise<HostSessions[]> {
    const { person } = await identity();
    await restoreSeen(person);
    const hosts = await client.hosts(workspace);
    const entries = hosts.map(host => askedOf(person, host, workspace, options.active));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<"waited">(done => { timer = setTimeout(() => done("waited"), quickMs); });
    try {
      const answered = await Promise.all(entries.map(entry => Promise.race([entry.found.catch(() => "failed" as const), waited])));
      return answered.flatMap((answer, index): HostSessions[] => {
        const host = hosts[index]!;
        if (answer !== "waited" && answer !== "failed") return [{ ...answer, host }];
        const entry = entries[index]!;
        if (answer === "waited" && entry.pending) entry.late = true;
        const last = holder === person ? settled.get(answerName(workspace, host.device, options.active)) : undefined;
        if (last) return [{ ...last.answer, host }];
        return options.asking && answer === "waited" ? [{ host, state: "asking", sessions: [], creates: false, models: [] }] : [];
      });
    } finally {
      clearTimeout(timer);
    }
  }

  function forget(workspace?: string): void {
    for (const name of [...answers.keys()]) if (workspace === undefined || name.startsWith(`${workspace} `)) answers.delete(name);
  }

  function hostRow(found: HostSessions, workspace: string): MeshHost {
    const mesh: MeshHostState = { state: found.state, creates: found.creates, ...(found.error ? { said: found.error.message } : {}), ...(found.host.offer ? { offers: { [workspace]: found.host.offer } } : {}),
      ...(found.host.description ? { descriptions: { [workspace]: found.host.description } } : {}) };
    reached.set(found.host.device, mesh);
    return {
      id: found.host.device, ownerId: found.host.person, ownerName: found.host.owner ?? shortId(found.host.person), name: found.host.name, createdAt: "", revokedAt: null,
      online: found.state === "listed", models: found.models.map(model => ({ provider: model.provider, modelId: model.modelId, name: model.name,
        ...(model.thinkingLevels ? { thinkingLevels: [...model.thinkingLevels] } : {}), ...(model.thinkingLevel ? { thinkingLevel: model.thinkingLevel } : {}) })),
      workspaceIds: found.host.offer === "accepted" ? [workspace] : [], connectedWorkspaceIds: [workspace],
      capabilities: { platform: "", sandbox: false, productionShell: false, chatOptions: true, chatImages: true, fileUploads: true, fileBrowser: true, artifacts: true, sessionResources: true, hostMigration: true, ...(found.agents ? { workspaceAgents: true } : {}) },
      ...(found.host.yours ? { role: "owner" as const } : {}), ...(found.version ? { version: found.version } : {}), mesh,
    };
  }

  function record(summary: MeshSessionSummary, found: HostSessions, held: WorkspaceLogState, person: string, names: Map<string, string>): SessionRecord {
    const name = meshSessionName(summary.id, found.host.device);
    const made: SessionRecord = {
      id: name, workspaceId: summary.workspace, ownerId: summary.owner, ...(names.get(summary.owner) ? { ownerName: names.get(summary.owner)! } : {}), agentVersionId: "mesh", title: summary.title,
      policyVersion: 1, status: summary.archived ? "archived" : "ready", createdAt: summary.createdAt, permissions: memberSessionPermissions(held, person, { owner: summary.owner, grants: {} }),
      connectorId: found.host.device, connectorOwnerId: found.host.person, visibility: "workspace", viewable: true,
      ...(summary.packed ? { packed: true as const } : {}), ...(summary.brief ? { toolOutput: "brief" as const } : {}), ...(summary.pull ? { pullRequest: summary.pull } : {}),
      ...(summary.parent ? { parentSessionId: parseMeshSessionName(summary.parent) ? summary.parent : meshSessionName(summary.parent, found.host.device) } : {}), ...(summary.scheduled ? { nextScheduledAt: summary.scheduled } : {}),
      ...(summary.activity ? { activity: summary.activity } : {}), ...(summary.activityAt ? { activityAt: summary.activityAt } : {}), ...(summary.agent ? { agent: summary.agent } : {}),
    };
    records.set(name, made);
    return made;
  }

  async function sessionsOf(workspace: string, all: boolean): Promise<{ sessions: SessionRecord[]; archived: number; unlisted: number }> {
    const { person } = await identity();
    const held = await state(workspace);
    const names = new Map((await client.members(held.id)).flatMap(member => (member.name ? [[member.person, member.name] as const] : [])));
    const made: SessionRecord[] = [];
    let archived = 0;
    const listed = new Set<string>();
    for (const found of await askedQuickly(held.id, { active: !all })) {
      hostRow(found, held.id);
      if (found.state !== "listed") continue;
      listed.add(found.host.device);
      archived += found.archived ?? found.sessions.filter(item => item.archived).length;
      for (const [name, known] of records) {
        if (known.connectorId === found.host.device && known.workspaceId === held.id && (all || known.status !== "archived")
          && !found.sessions.some(item => meshSessionName(item.id, found.host.device) === name)) records.delete(name);
      }
      for (const summary of found.sessions) made.push(record(summary, found, held.state, person, names));
    }
    const unlisted = (await client.hosts(held.id)).filter(host => !listed.has(host.device)).length;
    return { sessions: made, archived, unlisted };
  }

  async function locate(name: string): Promise<Located> {
    const parsed = parseMeshSessionName(name);
    if (!parsed) throw new ApiError(404, "not_found", "That isn't a session of the mesh: its name is its ID and its host's key.");
    for (const workspace of await workspaces()) {
      const host = (await client.hosts(workspace.id)).find(item => item.device === parsed.host);
      if (!host) continue;
      if (!host.address) throw new ApiError(502, "host_unreachable", `${host.name} hasn't said where it is reached.`);
      return { session: parsed.session, host, address: host.address };
    }
    throw new ApiError(404, "not_found", "No host of your workspaces has that key, so this device can't reach the session.");
  }

  async function act(name: string, action: MeshSessionAction, body?: unknown): Promise<Record<string, unknown>> {
    const at = await locate(name);
    const answer = await client.act(at.address, at.session, action, body);
    const said = answer.body && typeof answer.body === "object" && !Array.isArray(answer.body) ? answer.body as Record<string, unknown> : {};
    if (answer.status >= 400) throw new ApiError(answer.status, "refused", typeof said.error === "string" ? said.error : "The session's host refused that.");
    return said;
  }

  async function listed(name: string): Promise<{ at: Located; summary: MeshSessionSummary; workspace: string }> {
    const at = await locate(name);
    const { person } = await identity();
    for (const workspace of await workspaces()) {
      if (!(await client.hosts(workspace.id)).some(item => item.device === at.host.device)) continue;
      const answer = await listingOf(person, at.address, at.host.device, workspace.id, false).catch((error: unknown) => {
        if (error instanceof MeshError && error.status === 404) return undefined;
        throw error;
      });
      const summary = answer?.sessions.find(item => item.id === at.session);
      if (answer && summary) return { at, summary, workspace: answer.workspace };
    }
    throw new ApiError(404, "not_found", "This host has no such session for you.");
  }

  async function slowly(at: Located, action: MeshSessionAction, body: unknown): Promise<Record<string, unknown>> {
    const answer = await client.act(at.address, at.session, action, body, { timeoutMs: MOVE_MS });
    const said = answer.body && typeof answer.body === "object" && !Array.isArray(answer.body) ? answer.body as Record<string, unknown> : {};
    if (answer.status >= 400) throw new ApiError(answer.status, "refused", typeof said.error === "string" ? said.error : "The session's host refused that.");
    return said;
  }

  function parcelOf(said: Record<string, unknown>): MeshParcelSource {
    if (typeof said.host !== "string" || typeof said.parcel !== "string" || typeof said.sha256 !== "string" || !Number.isSafeInteger(said.size)) throw new ApiError(502, "invalid_answer", "The host's answer wasn't understood.");
    return { host: said.host, parcel: said.parcel, sha256: said.sha256, size: said.size as number };
  }

  const titled = (value: unknown): string => (typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 200) : "");

  const startedAs = (summary: MeshSessionSummary, agent: string | undefined): MeshSessionSummary => (agent && !summary.agent ? { ...summary, agent } : summary);

  async function made(summary: MeshSessionSummary, host: WorkspaceHost, held: { id: string; state: WorkspaceLogState }): Promise<SessionRecord> {
    forget(held.id);
    const { person } = await identity();
    const names = new Map((await client.members(held.id)).flatMap(member => (member.name ? [[member.person, member.name] as const] : [])));
    return record(summary, { host, state: "listed", sessions: [summary], creates: true, models: [] }, held.state, person, names);
  }

  interface KeptDocuments { provider: string; method: "secret" | "oauth"; name: string; createdAt: string }

  function refusedInBrowser(feature: OwnFeature): void {
    const available = ownAvailable(client.logs.kind, feature);
    if (available !== true) throw new ApiError(403, "browser", available.reason);
  }

  async function keptDocuments(): Promise<{ found: { host: OwnHost; account: KeptDocuments }[]; signIn: Map<string, OwnHost[]> }> {
    refusedInBrowser("documents");
    const found: { host: OwnHost; account: KeptDocuments }[] = [];
    const signIn = new Map<string, OwnHost[]>();
    await Promise.all((await client.ownHosts()).filter(host => host.address).map(async host => {
      let said: Record<string, unknown>;
      try { said = await ownAsk(host, "sources"); }
      catch (error) {
        if (!(error instanceof ApiError)) throw error;
        return;
      }
      for (const item of Array.isArray(said.accounts) ? said.accounts as Partial<KeptDocuments>[] : []) {
        if (item && documentKind(item.provider) && typeof item.name === "string" && typeof item.createdAt === "string") found.push({ host, account: { provider: item.provider, method: item.method === "oauth" ? "oauth" : "secret", name: item.name, createdAt: item.createdAt } });
      }
      for (const kind of Array.isArray(said.oauth) ? said.oauth : []) if (documentKind(kind)) signIn.set(kind, [...signIn.get(kind) ?? [], host]);
    }));
    return { signIn, found: found.sort((left, right) => (left.account.provider < right.account.provider ? -1 : left.account.provider > right.account.provider ? 1 : 0)) };
  }

  interface KeptServer { id: string; name: string; url: string }

  async function keptServers(): Promise<{ found: { host: OwnHost; server: KeptServer }[]; hosts: OwnHost[]; reached: string[] }> {
    refusedInBrowser("mcp");
    const hosts = await client.ownHosts();
    const found: { host: OwnHost; server: KeptServer }[] = [];
    const reached: string[] = [];
    await Promise.all(hosts.filter(host => host.address).map(async host => {
      let said: Record<string, unknown>;
      try { said = await ownAsk(host, "mcp"); }
      catch (error) {
        if (!(error instanceof ApiError)) throw error;
        return;
      }
      reached.push(host.device);
      for (const item of Array.isArray(said.servers) ? said.servers as Partial<KeptServer>[] : []) {
        if (item && typeof item.id === "string" && typeof item.name === "string" && typeof item.url === "string") found.push({ host, server: item as KeptServer });
      }
    }));
    return { found: found.sort((left, right) => (left.server.name < right.server.name ? -1 : 1)), hosts, reached };
  }

  async function keptServer(id: string): Promise<{ host: OwnHost; server: KeptServer }> {
    const kept = (await keptServers()).found.find(item => item.server.id === id);
    if (!kept) throw new ApiError(404, "not_found", "None of your hosts that are up keeps that MCP server.");
    return kept;
  }

  interface KeptBackup { id: string; sessionId: string; size: number; sha256: string; createdAt: string; from: string; conversationOnly?: true }

  function keptBackup(value: unknown, host: string): KeptBackup {
    const item = value as Partial<KeptBackup> | null;
    if (!item || typeof item.id !== "string" || typeof item.sessionId !== "string" || !Number.isSafeInteger(item.size) || typeof item.sha256 !== "string" || typeof item.createdAt !== "string" || typeof item.from !== "string") {
      throw new ApiError(502, "invalid_answer", `${host}'s answer wasn't understood.`);
    }
    return { id: item.id, sessionId: item.sessionId, size: item.size as number, sha256: item.sha256, createdAt: item.createdAt, from: item.from, ...(item.conversationOnly === true ? { conversationOnly: true as const } : {}) };
  }

  const backupRow = (backup: KeptBackup, session: string, host: OwnHost) => ({
    id: backup.id, sessionId: session, size: backup.size, sha256: backup.sha256, createdAt: backup.createdAt, ...(backup.conversationOnly ? { conversationOnly: true as const } : {}), connectorId: host.device, connectorName: host.name,
  });

  async function keptBackups(): Promise<{ found: { host: OwnHost; backup: KeptBackup }[]; reached: number }> {
    const found: { host: OwnHost; backup: KeptBackup }[] = [];
    let reached = 0;
    await Promise.all((await client.ownHosts()).filter(host => host.address).map(async host => {
      let said: Record<string, unknown>;
      try { said = await ownAsk(host, "backups"); }
      catch (error) {
        if (!(error instanceof ApiError)) throw error;
        return;
      }
      reached++;
      for (const item of Array.isArray(said.backups) ? said.backups : []) {
        try { found.push({ host, backup: keptBackup(item, host.name) }); } catch { }
      }
    }));
    return { found, reached };
  }

  async function hostBackupKeys(): Promise<{ keys: BackupKey[]; unanswered: OwnHost[]; leftOut: OwnHost[]; unclaimed: number }> {
    if (ownAvailable(client.logs.kind, "backupKeys") !== true) return { keys: [], unanswered: [], leftOut: [], unclaimed: 0 };
    const keys = new Map<string, BackupKey>();
    const told = new Map<string, string | null>();
    const hosts = await client.ownHosts();
    const answered = new Set<string>();
    await Promise.all(hosts.filter(host => host.address).map(async host => {
      let said: Record<string, unknown>;
      try { said = await ownAsk(host, "backup-keys"); }
      catch (error) {
        if (!(error instanceof ApiError)) throw error;
        return;
      }
      answered.add(host.device);
      for (const item of parseBackupKeys(said.keys) ?? []) if (!keys.has(item.key)) keys.set(item.key, item);
      for (const [device, id] of Object.entries(parseKeyHolders(said.hosts) ?? {})) {
        if (!told.has(device) || (told.get(device) === null && id !== null)) told.set(device, id);
      }
    }));
    const kept = [...keys.values()].slice(0, backupLimits.keys);
    const named = await Promise.all(kept.map(backupKeyIdOf));
    const ids = new Set(named);
    const unanswered = hosts.filter(host => !answered.has(host.device));
    const leftOut = unanswered.filter(host => {
      const id = told.get(host.device);
      return id === undefined || (id !== null && !ids.has(id));
    });
    const claimed = new Set(told.values());
    return { keys: kept, unanswered, leftOut, unclaimed: leftOut.length ? named.filter(id => !claimed.has(id)).length : 0 };
  }

  async function found(name: string): Promise<SessionRecord> {
    const at = await locate(name);
    const { person } = await identity();
    for (const workspace of await workspaces()) {
      if (!(await client.hosts(workspace.id)).some(item => item.device === at.host.device)) continue;
      let answer;
      try { answer = await listingOf(person, at.address, at.host.device, workspace.id, false); }
      catch (error) {
        if (error instanceof MeshError && error.status === 404) continue;
        const known = records.get(name);
        if (known && error instanceof MeshError && (error.status === 502 || error.status === 504)) return { ...known, viewable: false };
        throw error;
      }
      const summary = answer.sessions.find(item => item.id === at.session);
      if (!summary) continue;
      const held = await state(answer.workspace);
      const names = new Map((await client.members(held.id)).flatMap(member => (member.name ? [[member.person, member.name] as const] : [])));
      return record(summary, { host: at.host, state: "listed", sessions: answer.sessions, creates: answer.creates, models: answer.models }, held.state, person, names);
    }
    records.delete(name);
    throw new ApiError(404, "not_found", "This host has no such session for you.");
  }

  async function openDescendantsOf(name: string): Promise<{ sessions: SessionRecord[]; truncated: boolean; unreached: number }> {
    const current = await found(name);
    const { sessions, unlisted } = await sessionsOf(current.workspaceId, true);
    const byParent = new Map<string, SessionRecord[]>();
    for (const item of sessions) if (item.parentSessionId) byParent.set(item.parentSessionId, [...(byParent.get(item.parentSessionId) ?? []), item]);
    const open: SessionRecord[] = [];
    const seen = new Set([name]);
    const queue = [name];
    while (queue.length) {
      for (const child of byParent.get(queue.shift()!) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        queue.push(child.id);
        if (child.status !== "archived") open.push(child);
      }
    }
    return { sessions: open.slice(0, ARCHIVE_CHILDREN_LIMIT), truncated: open.length > ARCHIVE_CHILDREN_LIMIT, unreached: unlisted };
  }

  async function archiveDescendants(found: { sessions: SessionRecord[]; truncated: boolean; unreached: number }): Promise<{ archived: string[]; skipped: number; truncated?: true; unreached?: number }> {
    const archived: string[] = [];
    let skipped = 0;
    for (let from = 0; from < found.sessions.length; from += ARCHIVE_CHILDREN_AT_ONCE) {
      const batch = found.sessions.slice(from, from + ARCHIVE_CHILDREN_AT_ONCE);
      const done = await Promise.all(batch.map(async child => {
        if (!child.permissions?.includes("manage")) return false;
        try { await act(child.id, "archive", {}); return true; }
        catch { return false; }
      }));
      batch.forEach((child, index) => { if (done[index]) archived.push(child.id); else skipped++; });
    }
    return { archived, skipped, ...(found.truncated ? { truncated: true as const } : {}), ...(found.unreached ? { unreached: found.unreached } : {}) };
  }

  async function grants(name: string): Promise<{ grants: { userId: string; permissions: Permission[]; sessionRole: SessionRole | null; workspaceRole?: WorkspaceRole }[] }> {
    const said = await act(name, "grants") as { owner?: string; grants?: { member: string; role: SessionRole }[] };
    const known = records.get(name) ?? await found(name);
    const held = (await state(known.workspaceId)).state;
    const role = (person: string) => (held.roles[person] ? { workspaceRole: held.roles[person] } : {});
    return { grants: [
      { userId: said.owner ?? known.ownerId, permissions: [...permissions], sessionRole: sessionRoleOf(permissions), ...role(said.owner ?? known.ownerId) },
      ...(said.grants ?? []).map(grant => ({ userId: grant.member, permissions: [...sessionRolePermissions[grant.role]], sessionRole: grant.role, ...role(grant.member) })),
    ] };
  }

  const SENIOR = "reserved.";
  const seniorKey = (key: string) => key.startsWith(SENIOR);
  const slugOf = (key: string) => key.slice((seniorKey(key) ? SENIOR.length : 0) + TOOL_GROUP_SETTING.length);

  async function toolGroups(workspace: string): Promise<ToolGroupSettings & { owner: boolean; seniorGroups: string[] }> {
    const { person } = await identity();
    const held = await state(workspace);
    const groups = Object.entries(held.state.settings).flatMap(([key, value]) => {
      if (!key.startsWith(TOOL_GROUP_SETTING) && !key.startsWith(SENIOR + TOOL_GROUP_SETTING)) return [];
      const group = parseToolGroupSetting(value);
      return group ? [{ id: key, name: group.name, tools: [...group.tools] as string[], createdAt: "", updatedAt: "" }] : [];
    });
    const listed = (await members(held.id)).map(member => {
      const senior = member.role === "owner" || member.role === "admin";
      const chosen = held.state.settings[toolMemberKey(member.userId, senior)];
      const id = typeof chosen === "string" ? groups.find(group => seniorKey(group.id) === senior && slugOf(group.id) === chosen)?.id ?? null : null;
      return { userId: member.userId, displayName: member.displayName, username: null, githubLogin: null, role: member.role, groupId: id };
    });
    const mine = held.state.roles[person];
    return {
      groups, members: listed, roles: Object.fromEntries(workspaceRoles.map(role => [role, [...roleTools[role]]])) as Record<WorkspaceRole, string[]>, tools: [...groupTools],
      admin: mine === "owner" || mine === "admin", owner: mine === "owner", seniorGroups: groups.filter(group => seniorKey(group.id)).map(group => group.id),
    };
  }

  function groupSetting(body: Record<string, unknown>): { name: string; tools: string[] } {
    const name = text(body.name, "A tool group's name", 80).trim();
    if (!Array.isArray(body.tools)) throw invalid("A tool group lists its tools.");
    let tools: string[];
    try { tools = canonicalGroupTools(body.tools); } catch { throw invalid("A tool group lists tools a group may hold."); }
    return { name, tools };
  }

  function groupSlug(name: string): string {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
    if (!slug) throw invalid("A tool group's name needs a letter or a digit.");
    return slug;
  }

  async function agentList(workspace: string): Promise<WorkspaceAgentList> {
    const { person } = await identity();
    const held = await state(workspace);
    const role = held.state.roles[person];
    const agents = await Promise.all(workspaceAgents(held.state.settings).map(agent => namedWorkspaceAgent(held.state.settings, agent.name)));
    return { agents: agents.filter((agent): agent is ListedWorkspaceAgent => agent !== undefined), admin: role === "owner" || role === "admin" };
  }

  function agentSetting(name: string, body: Record<string, unknown>): ReturnType<typeof workspaceAgentChange> {
    try { return workspaceAgentChange(name, body); } catch (error) { throw invalid(error instanceof Error ? error.message : "That isn't an agent."); }
  }

  async function agentTaken(held: { id: string; state: WorkspaceLogState }, host: WorkspaceHost, agent: string): Promise<void> {
    const { person } = await identity();
    const found = await askedOf(person, host, held.id, true).found;
    if (found.state === "listed" && !found.agents) {
      throw new ApiError(409, "connector_update_required", `${host.name}'s connector is older than the workspace's agents: it would run @${agent} without its instructions and tools. Update it (npx pikibun@latest connect), or choose another host.`);
    }
  }

  const rooms = createRoomDoor({
    client, askMs, person: async () => (await identity()).person, takesAgents: agentTaken, forget, changed: () => { waitingDoor.forget("room"); roomChanged(); },
    name: async person => (await client.logs.store.user(person).then(found => found?.settings.name, () => undefined) as string | undefined) || shortId(person),
    async sessions(workspace) {
      const { sessions } = await sessionsOf(workspace, true);
      const listed = new Set((await askedQuickly(workspace, { active: false })).filter(found => found.state === "listed").map(found => found.host.device));
      return { sessions, listed };
    },
  });

  const waitingDoor = createWaitingDoor({
    client, quickMs, now, person: async () => (await identity()).person, arrived: roomChanged,
    name: async person => (await client.logs.store.user(person).then(found => found?.settings.name, () => undefined) as string | undefined) || shortId(person),
    messages: async held => (await rooms.messages(held, null)).messages,
    takesRequests: held => held.state.settings[JOIN_REQUESTS_SETTING] === "on",
  });

  function roomMessage(value: string | undefined): string {
    if (!validRoomMessageId(value)) throw new ApiError(404, "not_found", "This room has no such message.");
    return value;
  }

  const safeOfferName = (source: string): string => {
    try { return extensionOfferName(source); } catch { throw invalid("That isn't an extension's source: npm:<package>@<version>, git:<https URL>@<commit>, or one of Pikibun's own."); }
  };

  interface KeptAccount extends GitAccount { repositories?: string[]; username?: string; hosts: string[] }

  async function ownAsk(host: OwnHost, action: Parameters<MeshClient["askOwn"]>[1], body?: unknown, timeoutMs = askMs): Promise<Record<string, unknown>> {
    const available = askAvailable(client.logs.kind, action);
    if (available !== true) throw new ApiError(403, "browser", available.reason);
    let answer;
    try { answer = await client.askOwn(host.device, action, body, { timeoutMs }); }
    catch (error) {
      if (error instanceof MeshError) throw new ApiError(error.status, error.status === 502 || error.status === 504 ? "host_unreachable" : "refused", error.message);
      throw error;
    }
    const said = answer.body && typeof answer.body === "object" && !Array.isArray(answer.body) ? answer.body as Record<string, unknown> : {};
    if (answer.status >= 400) throw new ApiError(answer.status, "refused", typeof said.error === "string" ? said.error : `${host.name} refused that.`);
    return said;
  }

  function scheduleChange(body: Record<string, unknown>): Record<string, unknown> {
    const change: Record<string, unknown> = {};
    for (const name of ["name", "cron", "timeZone", "content", "access", "oneShot", "enabled", "thinkingLevel"]) if (body[name] !== undefined) change[name] = body[name];
    if (body.modelId !== undefined) {
      const model = typeof body.modelId === "string" ? MODEL_NAME.exec(body.modelId) : null;
      if (!model) throw invalid("A workspace's schedule runs on a model of one of its hosts, as the list of models names it.");
      change.host = model[1];
      change.model = { provider: model[2], modelId: model[3] };
    }
    return change;
  }

  async function shareAsk(text: string | null, action: "session" | "view"): Promise<Record<string, unknown>> {
    const token = decodeShareToken(text);
    if (!token) throw new ApiError(404, "not_found", "This link doesn't open a session.");
    let answer;
    try { answer = await client.askShare(token.address, token.session, token.secret, action); }
    catch (error) {
      if (error instanceof MeshError) throw new ApiError(error.status, error.status === 404 ? "not_found" : "host_unreachable", error.message);
      throw error;
    }
    const said = answer.body && typeof answer.body === "object" && !Array.isArray(answer.body) ? answer.body as Record<string, unknown> : {};
    if (answer.status >= 400) throw new ApiError(answer.status, answer.status === 404 ? "not_found" : "refused", typeof said.error === "string" ? said.error : "The session's host refused that.");
    return said;
  }

  async function manages(held: WorkspaceLogState): Promise<boolean> {
    const role = held.roles[(await identity()).person];
    return role === "owner" || role === "admin";
  }

  async function databaseAsk(workspace: string, action: Parameters<MeshClient["askDatabase"]>[1], body?: unknown): Promise<Record<string, unknown>> {
    let answer;
    try { answer = await client.askDatabase(workspace, action, body, { timeoutMs: Math.max(askMs, 5_000) }); }
    catch (error) {
      if (error instanceof MeshError) throw new ApiError(error.status, error.status === 502 || error.status === 504 ? "host_unreachable" : "refused", error.message);
      throw error;
    }
    const said = answer.body && typeof answer.body === "object" && !Array.isArray(answer.body) ? answer.body as Record<string, unknown> : {};
    if (answer.status >= 400) throw new ApiError(answer.status, "refused", typeof said.error === "string" ? said.error : "The host that keeps the workspace's database refused that.");
    return said;
  }

  const described = new Map<string, { at: number; found: Promise<Record<string, unknown> | undefined> }>();
  const lastDescribed = new Map<string, Record<string, unknown>>();

  function describedHost(host: OwnHost): Promise<Record<string, unknown> | undefined> {
    const known = described.get(host.device);
    if (known && now() - known.at < DESCRIBED_MS) return known.found;
    const found = !host.address ? Promise.resolve(undefined) : client.askOwn(host.device, "host", undefined, { timeoutMs: Math.min(askMs, DESCRIBE_MS) })
      .then(answer => (answer.status === 200 && answer.body && typeof answer.body === "object" && !Array.isArray(answer.body) ? answer.body as Record<string, unknown> : undefined), () => undefined);
    const entry = { at: now(), found };
    described.set(host.device, entry);
    void found.then(said => {
      if (described.get(host.device) !== entry) return;
      if (said) lastDescribed.set(host.device, said); else lastDescribed.delete(host.device);
    });
    return found;
  }

  async function describedQuickly(host: OwnHost): Promise<Record<string, unknown> | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<"waited">(done => { timer = setTimeout(() => done("waited"), quickMs); });
    try {
      const said = await Promise.race([describedHost(host), waited]);
      return said === "waited" ? lastDescribed.get(host.device) : said;
    } finally {
      clearTimeout(timer);
    }
  }

  function describeOwnHosts(): void {
    void client.ownHosts().then(hosts => { for (const host of hosts) void describedHost(host); }, () => undefined);
  }

  function hostReport(said: Record<string, unknown> | undefined): HostExtensionsReport | undefined {
    if (!said || said.extensions === undefined) return undefined;
    try { return parseHostExtensionsReport(said.extensions); } catch { return undefined; }
  }

  function namedSchedule(schedule: Schedule, device: string): Schedule {
    const named = (id: string) => meshSessionName(id, device);
    return {
      ...schedule, sessionId: schedule.sessionId === null ? null : named(schedule.sessionId), ...(schedule.originSessionId ? { originSessionId: named(schedule.originSessionId) } : {}),
      ...(schedule.lastSessionId ? { lastSessionId: named(schedule.lastSessionId) } : {}), ...(schedule.modelId ? { modelId: `${device}/${schedule.modelId}` } : {}),
    };
  }

  function scheduleFields(body: Record<string, unknown>, device: string): Record<string, unknown> {
    const { trustedConnectorId: _trusted, ...fields } = body;
    if (typeof fields.modelId !== "string") return fields;
    if (!fields.modelId.startsWith(`${device}/`)) throw invalid("A schedule's runs start on its session's host: choose one of that host's models.");
    return { ...fields, modelId: fields.modelId.slice(device.length + 1) };
  }

  async function withLink(row: MeshHost, person: string | undefined): Promise<MeshHost> {
    if (!row.online) return row;
    const path = await client.endpoint.path(row.id).catch(() => undefined);
    if (path) {
      const link = meshLink(path);
      if (person) rememberLink(person, row.id, link);
      return { ...row, mesh: { ...row.mesh, link } };
    }
    const seen = person !== undefined && holder === person ? links.get(row.id)?.link : undefined;
    return seen ? { ...row, mesh: { ...row.mesh, link: seen } } : row;
  }

  async function withSettings(rows: MeshHost[], models: boolean): Promise<MeshHost[]> {
    const person = await seenPerson();
    return Promise.all((await withDescriptions(rows, models)).map(row => withLink(row, person)));
  }

  function withWindows(models: LocalModelSummary[], described: LocalModelSummary[]): LocalModelSummary[] {
    const windows = new Map(described.flatMap(model => (model && typeof model === "object" && Number.isSafeInteger(model.contextWindow) && model.contextWindow! > 0
      ? [[JSON.stringify([model.provider, model.modelId]), model] as const] : [])));
    return models.map(model => {
      const found = windows.get(JSON.stringify([model.provider, model.modelId]));
      if (!found) return model;
      const compactsAt = Number.isSafeInteger(found.compactsAt) && found.compactsAt! >= 0 && found.compactsAt! <= found.contextWindow! ? found.compactsAt : undefined;
      return { ...model, contextWindow: found.contextWindow!, ...(compactsAt !== undefined ? { compactsAt } : {}) };
    });
  }

  async function withDescriptions(rows: MeshHost[], models: boolean): Promise<MeshHost[]> {
    const own = new Map((await client.ownHosts()).map(host => [host.device, host]));
    return Promise.all(rows.map(async row => {
      const host = own.get(row.id);
      const said = host ? await describedQuickly(host) : undefined;
      if (!said) return row;
      const sandboxed = said.sandbox === true && said.unsandboxed !== true;
      const profile = parseHostProfileSettings(said.profile);
      return {
        ...row, online: true, ...(said.config && typeof said.config === "object" ? { config: said.config as HostConfig } : {}),
        ...(profile ? { profileSettings: profile } : {}),
        ...(Array.isArray(said.disabledModels) ? { disabledModels: said.disabledModels as LocalModelSummary[] } : {}),
        ...(Array.isArray(said.models) ? { models: models ? said.models as LocalModelSummary[] : withWindows(row.models, said.models as LocalModelSummary[]) } : {}),
        ...(typeof said.version === "string" ? { version: said.version } : {}),
        ...(said.hardware && typeof said.hardware === "object" ? { hardware: { ...(said.hardware as HostHardware), reportedAt: new Date(now()).toISOString() } } : {}),
        ...(sandboxed ? { hostSessions: true as const, hostCommandAccess: "owner" as const } : {}),
        hostGrants: (Array.isArray(said.grants) ? said.grants as { workspace?: unknown; person?: unknown; hostSessions?: unknown; expiresAt?: unknown; createdAt?: unknown }[] : [])
          .flatMap(grant => (typeof grant?.workspace === "string" && typeof grant.createdAt === "string" ? [{
            workspaceId: grant.workspace, userId: typeof grant.person === "string" ? grant.person : null, level: "auto" as const, ...(grant.hostSessions === true ? { hostSessions: true as const } : {}),
            expiresAt: typeof grant.expiresAt === "string" ? grant.expiresAt : null, createdBy: row.ownerId, createdAt: grant.createdAt,
          }] : [])),
        capabilities: { ...row.capabilities, platform: typeof said.platform === "string" ? said.platform : row.capabilities.platform, sandbox: said.sandbox === true,
          ...(said.unsandboxed === true ? { unsandboxed: true } : {}), ...(sandboxed && gpuKinds.includes(said.gpu as GpuKind) ? { gpu: said.gpu as GpuKind } : {}), hostConfig: true, compactionConfig: true, hostDirectories: true, hostDirectoryBrowser: true,
          hostCommands: true, hostGrants: true, hostSessionGrants: true, unboundedShellGrants: true, fakeIpTunnels: true, ...(sandboxed ? { ownerHostSessions: true } : {}),
          builtinExtensions: true, ...(said.extensions && typeof said.extensions === "object" ? { extensions: true, requiredExtensions: true } : {}),
          ...(said.extensionModels === true ? { extensionModels: true } : {}), ...(said.modelCalls === true ? { modelCalls: true } : {}),
          ...(said.extensionFileWorkspaces === true ? { extensionFileWorkspaces: true } : {}),
          hostMigration: sandboxed && said.platform === "linux" },
      };
    }));
  }

  async function keptTemplate(id: string): Promise<WorkspaceTemplate> {
    const hosts = (await client.ownHosts()).filter(item => item.address);
    for (const host of hosts) {
      const said = await ownAsk(host, "template-get", { id }).catch(() => undefined);
      const template = parseTemplate(said?.template);
      if (template && template.id === id) return template;
    }
    throw new ApiError(hosts.length ? 404 : 409, hosts.length ? "not_found" : "no_host",
      hosts.length ? "None of your hosts that answered keeps that template." : "Your workspace templates are kept by your hosts, and none of them has said where it is reached.");
  }

  async function ownHost(device: string | undefined): Promise<OwnHost> {
    const host = (await client.ownHosts()).find(item => item.device === device);
    if (!host) throw new ApiError(403, "refused", "A host's settings are its own person's: it answers them for that person's devices alone.");
    return host;
  }

  const tokenHost = (host: OwnHost, unreachable: readonly string[]) => ({
    id: host.device, name: host.name, trusted: host.trusted, reached: Boolean(host.address) && !unreachable.includes(host.name), ...(host.browserOnly ? { browserOnly: true as const } : {}),
  });

  async function keptAccounts(): Promise<{ accounts: KeptAccount[]; hosts: OwnHost[]; unreachable: string[] }> {
    refusedInBrowser("gitAccounts");
    const hosts = await client.ownHosts();
    const accounts = new Map<string, KeptAccount>();
    const unreachable: string[] = [];
    await Promise.all(hosts.map(async host => {
      if (!host.address) { unreachable.push(host.name); return; }
      let said: Record<string, unknown>;
      try { said = await ownAsk(host, "credentials"); }
      catch (error) {
        if (!(error instanceof ApiError)) throw error;
        unreachable.push(host.name);
        return;
      }
      for (const item of Array.isArray(said.credentials) ? said.credentials as Record<string, unknown>[] : []) {
        if (!item || typeof item.id !== "string" || !/^[0-9a-f]{16}$/.test(item.id) || typeof item.host !== "string" || typeof item.account !== "string"
          || !(gitProviders as readonly unknown[]).includes(item.provider)) continue;
        const known = accounts.get(item.id);
        if (known) { known.hosts.push(host.device); continue; }
        accounts.set(item.id, {
          id: item.id, provider: item.provider as GitProvider, host: item.host, organization: "", login: item.account, createdAt: typeof item.createdAt === "string" ? item.createdAt : null,
          ...(Array.isArray(item.repositories) ? { repositories: item.repositories.filter((name): name is string => typeof name === "string") } : {}),
          ...(typeof item.username === "string" ? { username: item.username } : {}), hosts: [host.device],
        });
      }
    }));
    const listed = [...accounts.values()].sort((left, right) => (left.host < right.host ? -1 : left.host > right.host ? 1 : left.id < right.id ? -1 : 1));
    return { accounts: listed, hosts, unreachable: unreachable.sort() };
  }

  async function keepAccount(body: Record<string, unknown>): Promise<KeptAccount> {
    const provider = body.provider === undefined ? undefined : body.provider as GitProvider;
    if (provider !== undefined && !(gitProviders as readonly unknown[]).includes(provider)) throw invalid(`A provider is one of ${gitProviders.join(", ")}.`);
    const fixed = provider ? gitProviderHosts[provider].fixed : null;
    const host = typeof body.host === "string" && body.host.trim() ? body.host.trim() : fixed;
    if (!host || typeof body.token !== "string" || !body.token.trim()) throw invalid("A Git account is a host and a token made there.");
    const hosts = (await client.ownHosts()).filter(item => item.address);
    const chosen = typeof body.connectorId === "string" ? hosts.find(item => item.device === body.connectorId) : hosts.find(item => item.trusted) ?? hosts[0];
    if (!chosen) throw new ApiError(409, "no_host", "A token is kept by one of your hosts, and none of them has said where it is reached. Start one, or enrol one with pikibun mesh enrol.");
    const organization = typeof body.organization === "string" ? body.organization.trim() : "";
    const username = typeof body.username === "string" && body.username.trim() ? body.username.trim() : undefined;
    const said = await ownAsk(chosen, "credential-add", {
      host, token: body.token, ...(provider ? { provider } : {}), ...(username ? { username } : {}),
      ...(typeof body.account === "string" && body.account.trim() ? { account: body.account.trim() } : organization ? { account: organization } : username ? { account: username } : {}),
      ...(organization ? { repositories: [`${organization}/*`] } : Array.isArray(body.repositories) ? { repositories: body.repositories } : {}),
    });
    const made = said.credential as Record<string, unknown> | undefined;
    if (!made || typeof made.id !== "string") throw new ApiError(502, "invalid_answer", `${chosen.name}'s answer wasn't understood.`);
    return { id: made.id, provider: made.provider as GitProvider, host: String(made.host), organization: "", login: String(made.account), createdAt: typeof made.createdAt === "string" ? made.createdAt : null, hosts: [chosen.device] };
  }

  async function forgetAccount(id: string): Promise<number> {
    const { accounts, hosts } = await keptAccounts();
    const kept = accounts.find(account => account.id === id);
    if (!kept) throw new ApiError(404, "not_found", "None of your hosts that are up keeps that account.");
    let removed = 0;
    for (const device of kept.hosts) {
      await ownAsk(hosts.find(host => host.device === device)!, "credential-remove", { id });
      removed++;
    }
    return removed;
  }

  async function keptModelKeys(): Promise<{ keys: (ModelKeySummary & { hosts: string[] })[]; hosts: OwnHost[]; unreachable: string[] }> {
    refusedInBrowser("modelKeys");
    const hosts = await client.ownHosts();
    const keys = new Map<string, ModelKeySummary & { hosts: string[] }>();
    const unreachable: string[] = [];
    await Promise.all(hosts.map(async host => {
      if (!host.address) { unreachable.push(host.name); return; }
      let said: Record<string, unknown>;
      try { said = await ownAsk(host, "model-keys"); }
      catch (error) {
        if (!(error instanceof ApiError)) throw error;
        unreachable.push(host.name);
        return;
      }
      for (const item of Array.isArray(said.keys) ? said.keys : []) {
        const summary = parseModelKeySummary(item);
        if (!summary) continue;
        const known = keys.get(summary.id);
        if (known) known.hosts.push(host.device);
        else keys.set(summary.id, { ...summary, hosts: [host.device] });
      }
    }));
    const listed = [...keys.values()].sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : left.id < right.id ? -1 : 1));
    return { keys: listed, hosts, unreachable: unreachable.sort() };
  }

  async function keptModelKey(id: string): Promise<{ key: ModelKeySummary & { hosts: string[] }; hosts: OwnHost[] }> {
    const { keys, hosts } = await keptModelKeys();
    const key = keys.find(item => item.id === id);
    if (!key) throw new ApiError(404, "not_found", "None of your hosts that are up keeps that model key.");
    return { key, hosts };
  }

  async function accountRepositories(id: string, path?: string | null): Promise<Record<string, unknown>> {
    const { accounts, hosts } = await keptAccounts();
    const kept = accounts.find(account => account.id === id);
    if (!kept) throw new ApiError(404, "not_found", "None of your hosts that are up keeps that account.");
    const host = hosts.find(item => item.device === kept.hosts[0])!;
    if (!path?.trim()) return ownAsk(host, "credential-repositories", { id });
    const provider = kept.provider;
    const forge = provider === "github" ? "GitHub" : provider === "git" ? kept.host : gitProviderNames[provider];
    const fullName = repositoryFullName(provider, kept.host, path);
    if (!fullName) {
      const name = provider === "azure-devops" ? "organization/project/name" : provider === "gitlab" ? "group/project" : provider === "git" ? "path" : "owner/name";
      throw invalid(`That isn't the address or ${name} of a repository on ${kept.host}.`);
    }
    const answer = await ownAsk(host, "credential-repositories", { id, fullName }).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404 && /keeps no credential/.test(error.message)) return ownAsk(host, "credential-repositories", { id });
      if (provider !== "github" && provider !== "git" && error instanceof ApiError && (error.status === 400 || error.status === 501)) {
        throw new ApiError(501, "waits", `${host.name} looks up repositories on github.com alone: update Pikibun on it to look up one on ${forge}.`);
      }
      throw error;
    });
    const listed = Array.isArray(answer.repositories) ? answer.repositories as { fullName?: unknown }[] : [];
    const repositories = listed.filter(item => typeof item?.fullName === "string" && item.fullName.toLowerCase() === fullName.toLowerCase());
    if (!repositories.length) throw new ApiError(404, "not_found", `${forge} has no repository ${fullName}, or this account can't read it.`);
    return { repositories, truncated: false };
  }

  interface NotifyConfig { host: OwnHost; said: Record<string, unknown> }
  let notifyPreferences: { at: number; preferences: NotificationPreferences } | undefined;
  const noted = new Map<string, string>();

  async function pushHost(): Promise<OwnHost | undefined> {
    const hosts = await client.ownHosts();
    return hosts.find(host => host.trusted) ?? hosts[0];
  }

  async function notifyConfigs(): Promise<NotifyConfig[]> {
    const found: NotifyConfig[] = [];
    await Promise.all((await client.ownHosts()).filter(host => host.address).map(async host => {
      try { found.push({ host, said: await ownAsk(host, "notify-config") }); }
      catch (error) { if (!(error instanceof ApiError)) throw error; }
    }));
    return found;
  }

  async function givePreferences(host: OwnHost, preferences: NotificationPreferences, at: string, mentions = true): Promise<void> {
    const sent = sentPreferences(preferences);
    try { await ownAsk(host, "notify-preferences", mentions ? { ...sent, at } : { preferences: sent.preferences, at }); }
    catch (error) {
      if (!mentions || !(error instanceof ApiError) || error.status !== 400) throw error;
      await ownAsk(host, "notify-preferences", { preferences: sent.preferences, at });
    }
  }

  function newestPreferences(found: readonly NotifyConfig[]): NotificationPreferences {
    let newest: { at: number; preferences: NotificationPreferences } | undefined;
    let mentions: { at: number; on: boolean } | undefined;
    for (const item of found) {
      const preferences = heardPreferences(item.said);
      const at = typeof item.said.preferencesAt === "string" ? Date.parse(item.said.preferencesAt) : NaN;
      if (!preferences || !Number.isFinite(at)) continue;
      if (!newest || at > newest.at) newest = { at, preferences };
      if (item.said.mentions !== undefined && (!mentions || at > mentions.at)) mentions = { at, on: preferences.mentions };
    }
    const preferences = { ...(newest?.preferences ?? defaultNotificationPreferences), ...(mentions ? { mentions: mentions.on } : {}) };
    notifyPreferences = { at: now(), preferences };
    if (newest) {
      const at = new Date(newest.at).toISOString();
      for (const item of found) {
        if (item.said.preferencesAt === at) continue;
        void givePreferences(item.host, preferences, at, mentions !== undefined).catch(() => undefined);
      }
    }
    return preferences;
  }

  async function heldPreferences(): Promise<NotificationPreferences> {
    if (notifyPreferences && now() - notifyPreferences.at < PREFERENCES_MS) return notifyPreferences.preferences;
    return newestPreferences(await notifyConfigs());
  }

  function notifyDevices(found: readonly NotifyConfig[]): (NotificationDevice & { host: string })[] {
    return found.flatMap(item => (Array.isArray(item.said.devices) ? item.said.devices as Record<string, unknown>[] : []).flatMap(device => (
      device && typeof device.id === "string" && typeof device.createdAt === "string"
        ? [{ id: device.id, kind: "web" as const, name: typeof device.name === "string" ? device.name : null, createdAt: device.createdAt, current: device.device === client.device, host: item.host.device }]
        : [])))
      .sort((left, right) => (left.createdAt < right.createdAt ? 1 : left.createdAt > right.createdAt ? -1 : left.id < right.id ? -1 : 1));
  }

  async function feedHosts(): Promise<{ device: string; address: MeshAddress }[]> {
    const found = new Map<string, MeshAddress>();
    for (const host of await client.ownHosts()) if (host.address) found.set(host.device, host.address);
    const others: WorkspaceHost[] = [];
    for (const workspace of await workspaces()) {
      const home = workspace.room ? roomHome((await client.logs.store.workspace(workspace.id))?.settings ?? {})?.host : undefined;
      const hosts = await client.hosts(workspace.id).catch(() => [] as WorkspaceHost[]);
      others.unshift(...hosts.filter(host => host.device === home));
      others.push(...hosts.filter(host => host.device !== home));
    }
    for (const host of others) if (host.address && !found.has(host.device)) found.set(host.device, host.address);
    return [...found].slice(0, FEED_HOSTS).map(([device, address]) => ({ device, address }));
  }

  function feedCursor(text: string | null): Record<string, string> | undefined {
    if (text === null) return undefined;
    try {
      const parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0)))) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.values(parsed).some(value => typeof value !== "string")) throw invalid("That isn't a cursor of the notifications' feed.");
      return parsed as Record<string, string>;
    } catch {
      throw invalid("That isn't a cursor of the notifications' feed.");
    }
  }

  const encodedCursor = (cursors: Record<string, string>) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(cursors)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  async function askFeed(person: string, host: { device: string; address: MeshAddress }, action: "feed" | "handled", body: unknown): Promise<Record<string, unknown> | undefined> {
    try {
      const answer = await askNotifications(client.endpoint, person, host.address, action, body, { timeoutMs: askMs });
      return answer.status === 200 && answer.body && typeof answer.body === "object" && !Array.isArray(answer.body) ? answer.body as Record<string, unknown> : undefined;
    } catch (error) {
      if (error instanceof MeshError) return undefined;
      throw error;
    }
  }

  const handlers: Record<string, (request: Asked) => Promise<unknown>> = {
    "GET /api/notifications/config": async () => {
      const found = await notifyConfigs();
      const chosen = await pushHost();
      const pushing = chosen && found.find(item => item.host.device === chosen.device);
      return {
        preferences: newestPreferences(found), webPushKey: typeof pushing?.said.webPushKey === "string" ? pushing.said.webPushKey : null,
        devices: notifyDevices(found).map(({ host: _host, ...device }) => device), pushesToPhones: false,
      };
    },
    "PUT /api/notifications/preferences": async ({ body }) => {
      if (!Object.keys(body).length) throw invalid("Say which preference changes.");
      const found = await notifyConfigs();
      const preferences = parseNotificationPreferences(body, newestPreferences(found));
      if (!preferences) throw invalid("A preference is approvals, finished, failed, mentions or details, each true or false.");
      if (!found.length) throw new ApiError(409, "refused", "Your notification preferences are kept by your hosts, and none of them is reached now.");
      const at = new Date(now()).toISOString();
      for (const item of found) await givePreferences(item.host, preferences, at).catch((error: unknown) => { if (!(error instanceof ApiError)) throw error; });
      notifyPreferences = { at: now(), preferences };
      return { preferences };
    },
    "POST /api/notifications/devices": async ({ body }) => {
      if (body.kind === "expo") {
        throw new ApiError(501, "refused", "Nothing pushes to the iPhone and iPad app on the mesh: Apple's push service takes only the project's own key, which no host holds. The app shows notifications while it is open.");
      }
      if (body.kind !== "web" || typeof body.endpoint !== "string") throw invalid("A browser is told of notifications through its push subscription: its endpoint and keys.");
      const chosen = await pushHost();
      if (!chosen?.address) throw new ApiError(409, "refused", "A browser's notifications are pushed by one of your hosts, and none of them has said where it is reached.");
      const said = await ownAsk(chosen, "notify-subscribe", { endpoint: body.endpoint, keys: body.keys, ...(typeof body.name === "string" ? { name: body.name } : {}) });
      const device = said.device as Record<string, unknown> | undefined;
      if (!device || typeof device.id !== "string" || typeof device.createdAt !== "string") throw new ApiError(502, "invalid_answer", `${chosen.name}'s answer wasn't understood.`);
      return { device: { id: device.id, kind: "web", name: typeof device.name === "string" ? device.name : null, createdAt: device.createdAt, current: true } };
    },
    "DELETE /api/notifications/devices/:device": async ({ params }) => {
      const found = await notifyConfigs();
      const kept = notifyDevices(found).filter(device => device.id === params.device);
      if (!kept.length) throw new ApiError(404, "not_found", "None of your hosts that are up pushes to such a browser.");
      for (const device of kept) await ownAsk(found.find(item => item.host.device === device.host)!.host, "notify-unsubscribe", { id: device.id });
      return { ok: true };
    },
    "POST /api/notifications/test": async () => {
      const chosen = await pushHost();
      const hosts = (await client.ownHosts()).filter(host => host.address);
      let web = 0;
      let reached = 0;
      let notification: Record<string, unknown> | undefined;
      for (const host of hosts) {
        let said: Record<string, unknown>;
        try { said = await ownAsk(host, "notify-test", { feed: host.device === chosen?.device }); }
        catch (error) { if (!(error instanceof ApiError)) throw error; continue; }
        reached++;
        if (typeof said.web === "number") web += said.web;
        if (said.notification && typeof said.notification === "object") notification = said.notification as Record<string, unknown>;
      }
      if (!reached) throw new ApiError(409, "refused", "Notifications are sent by your hosts, and none of them is reached now.");
      return { notification: { id: notification?.id ?? "", kind: "test", ...notificationText("test", true), createdAt: notification?.createdAt ?? new Date(now()).toISOString() }, delivered: { web, expo: 0 } };
    },
    "GET /api/notifications/feed": async ({ query }) => {
      const { person } = await identity();
      const before = feedCursor(query.get("after"));
      const preferences = before ? await heldPreferences() : defaultNotificationPreferences;
      const cursors: Record<string, string> = {};
      const notifications: FeedNotification[] = [];
      await Promise.all((await feedHosts()).map(async host => {
        const after = before?.[host.device];
        const said = await askFeed(person, host, "feed", after ? { after } : {});
        if (typeof said?.cursor !== "string") {
          if (after) cursors[host.device] = after;
          return;
        }
        cursors[host.device] = said.cursor;
        if (!after) return;
        for (const item of Array.isArray(said.notifications) ? said.notifications as Record<string, unknown>[] : []) {
          const kind = item?.kind as NotificationKind;
          if (typeof item?.id !== "string" || !(notificationKinds as readonly unknown[]).includes(kind) || typeof item.createdAt !== "string" || !notificationWanted(kind, preferences)) continue;
          const session = typeof item.session === "string" ? meshSessionName(item.session, host.device) : undefined;
          const room = kind === "mention" && typeof item.room === "string" && /^[A-Za-z0-9_-]{43}$/.test(item.room) ? item.room : undefined;
          if (kind === "mention" && !room) continue;
          const text = notificationText(kind, preferences.details, session || room ? { ...(typeof item.text === "string" ? { text: item.text } : {}), title: typeof item.title === "string" ? item.title : "", workspace: typeof item.workspace === "string" ? item.workspace : "" } : undefined);
          notifications.push({ id: item.id, kind, ...text, ...(session ? { sessionId: session } : {}), ...(room ? { workspaceId: room } : {}), createdAt: item.createdAt });
          noted.delete(item.id);
          noted.set(item.id, host.device);
          if (noted.size > NOTED_MOST) noted.delete(noted.keys().next().value!);
        }
      }));
      return { notifications: notifications.sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : left.id < right.id ? -1 : 1)), cursor: encodedCursor(cursors) };
    },
    "POST /api/notifications/handled": async ({ body }) => {
      const ids = body.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > MAX_HANDLED_NOTIFICATIONS || ids.some(id => typeof id !== "string")) throw invalid("Name the notifications this device took by their IDs.");
      const { person } = await identity();
      const hosts = new Map((await feedHosts()).map(host => [host.device, host]));
      const byHost = new Map<string, string[]>();
      for (const id of ids as string[]) {
        const device = noted.get(id);
        if (device && hosts.has(device)) byHost.set(device, [...(byHost.get(device) ?? []), id]);
      }
      const handled: string[] = [];
      await Promise.all([...byHost].map(async ([device, taken]) => {
        const said = await askFeed(person, hosts.get(device)!, "handled", { ids: taken });
        for (const id of Array.isArray(said?.handled) ? said.handled : []) if (typeof id === "string") handled.push(id);
      }));
      return { handled };
    },
    "GET /api/git/accounts": async () => {
      const kept = await keptAccounts();
      return { accounts: kept.accounts, hosts: kept.hosts.map(host => tokenHost(host, kept.unreachable)) };
    },
    "POST /api/git/accounts": async ({ body }) => ({ account: await keepAccount(body) }),
    "PUT /api/git/accounts/github": async ({ body }) => ({ account: await keepAccount({ ...body, provider: "github" }) }),
    "DELETE /api/git/accounts/github": async () => {
      let removed = 0;
      for (const account of (await keptAccounts()).accounts) if (account.provider === "github") removed += await forgetAccount(account.id);
      return { ok: true, removed };
    },
    "POST /api/git/accounts/github/device": async ({ body }) => {
      const hosts = (await client.ownHosts()).filter(item => item.address);
      const chosen = typeof body.connectorId === "string" ? hosts.find(item => item.device === body.connectorId) : hosts.find(item => item.trusted) ?? hosts[0];
      if (!chosen) throw new ApiError(409, "refused", "Signing in to GitHub keeps its token on one of your hosts, and none of them has said where it is reached. Start one, or enrol one with pikibun mesh enrol.");
      const said = (await ownAsk(chosen, "github-device", {}, GITHUB_SIGN_IN_MS)).signIn as Record<string, unknown> | undefined;
      if (!said || typeof said.id !== "string" || typeof said.userCode !== "string" || typeof said.verificationUri !== "string" || !said.verificationUri.startsWith("https://github.com/")
        || typeof said.expiresAt !== "string" || typeof said.interval !== "number") throw new ApiError(502, "invalid_answer", `${chosen.name}'s answer wasn't understood.`);
      return { signIn: { id: `${chosen.device}.${said.id}`, userCode: said.userCode, verificationUri: said.verificationUri, expiresAt: said.expiresAt, interval: said.interval } };
    },
    "POST /api/git/accounts/github/device/:code": async ({ params }) => {
      const [device, id] = (params.code ?? "").split(".");
      if (!device || !id || !/^[0-9a-f]{32}$/.test(id)) throw new ApiError(404, "not_found", "This GitHub sign-in has expired or was replaced. Start it again.");
      const host = (await client.ownHosts()).find(item => item.device === device && item.address);
      if (!host) throw new ApiError(404, "not_found", "The host this GitHub sign-in started on isn't reached now. Start it again.");
      const said = await ownAsk(host, "github-device-check", { id }, GITHUB_SIGN_IN_MS);
      if (said.status === "pending") return { status: "pending", interval: typeof said.interval === "number" ? said.interval : 5 };
      const made = said.credential as Record<string, unknown> | undefined;
      if (said.status !== "connected" || !made || typeof made.id !== "string") throw new ApiError(502, "invalid_answer", `${host.name}'s answer wasn't understood.`);
      return { status: "connected", account: { id: made.id, provider: "github", host: "github.com", organization: "", login: String(made.account), createdAt: typeof made.createdAt === "string" ? made.createdAt : null } };
    },
    "DELETE /api/git/accounts/:account": async ({ params }) => ({ ok: true, removed: await forgetAccount(params.account!) }),
    "GET /api/me/library": async () => {
      refusedInBrowser("library");
      const hosts = (await client.ownHosts()).filter(item => item.address);
      for (const host of hosts) {
        const said = await ownAsk(host, "library").catch(() => undefined);
        if (said && Array.isArray(said.items)) return { items: said.items, host: host.name };
      }
      if (!hosts.length) return { items: [], host: null };
      throw new ApiError(502, "host_unreachable", "None of your hosts answered: your library is kept on them. Start one, or try again in a moment.");
    },
    "POST /api/me/library": async ({ body }) => {
      const kind = body.kind === "plugin" ? "plugin" : body.kind === "skill" || body.kind === undefined ? "skill" : undefined;
      if (!kind) throw invalid("Your library holds skills and plugins.");
      const files = typeof body.text === "string" && body.files === undefined ? [{ path: "SKILL.md", text: body.text }] : body.files;
      if (!Array.isArray(files) || !files.length) throw invalid("A skill is its SKILL.md: paste it, or add a folder with pikibun mesh library add on a host.");
      const named = typeof body.name === "string" && body.name.trim() ? body.name.trim() : kind === "skill" ? "skill" : "";
      if (!named) throw invalid("A plugin needs a name.");
      const hosts = (await client.ownHosts()).filter(item => item.address);
      const chosen = hosts.find(item => item.trusted) ?? hosts[0];
      if (!chosen) throw new ApiError(409, "no_host", "Your library is kept by your hosts, and none of them has said where it is reached. Start one, or enrol one with pikibun mesh enrol.");
      const said = await ownAsk(chosen, "library-add", { kind, name: named, files });
      return { item: said.item };
    },
    "DELETE /api/me/library/:item": async ({ params }) => {
      if (!/^[0-9a-f]{16}$/.test(params.item!)) throw invalid("A skill or a plugin leaves your library by its ID.");
      let removed = 0;
      for (const host of (await client.ownHosts()).filter(item => item.address)) {
        const gone = await ownAsk(host, "library-remove", { id: params.item }).then(() => true, (error: unknown) => {
          if (error instanceof ApiError && (error.status === 404 || error.code === "host_unreachable")) return false;
          throw error;
        });
        if (gone) removed++;
      }
      if (!removed) throw new ApiError(404, "not_found", "None of your hosts that answered keeps that skill or plugin.");
      return { ok: true, removed };
    },
    "GET /api/me/templates": async () => {
      refusedInBrowser("templates");
      const hosts = (await client.ownHosts()).filter(item => item.address);
      for (const host of hosts) {
        const said = await ownAsk(host, "templates").catch(() => undefined);
        if (said && Array.isArray(said.templates)) return { templates: said.templates, host: host.name };
      }
      if (!hosts.length) return { templates: [], host: null };
      throw new ApiError(502, "host_unreachable", "None of your hosts answered: your workspace templates are kept on them. Start one, or try again in a moment.");
    },
    "POST /api/me/templates": async ({ body }) => {
      const name = templateName(body.name);
      if (!name) throw invalid(`A template's name is 1 to ${templateLimits.name} characters.`);
      const held = await state(text(body.workspace, "A workspace", 200));
      const hosts = (await client.ownHosts()).filter(item => item.address);
      if (!hosts.length) throw new ApiError(409, "no_host", "Your workspace templates are kept by your hosts, and none of them has said where it is reached. Start one, or enrol one with pikibun mesh enrol.");
      let last: unknown;
      for (const host of [...hosts.filter(item => item.trusted), ...hosts.filter(item => !item.trusted)]) {
        try { return { template: (await ownAsk(host, "template-save", { workspace: held.id, name })).template }; }
        catch (error) {
          if (!(error instanceof ApiError) || (error.status !== 404 && error.code !== "host_unreachable")) throw error;
          last = error;
        }
      }
      throw last;
    },
    "DELETE /api/me/templates/:template": async ({ params }) => {
      if (!TEMPLATE_ID.test(params.template!)) throw invalid("A template is removed by its ID.");
      let removed = 0;
      for (const host of (await client.ownHosts()).filter(item => item.address)) {
        const gone = await ownAsk(host, "template-remove", { id: params.template }).then(() => true, (error: unknown) => {
          if (error instanceof ApiError && (error.status === 404 || error.code === "host_unreachable")) return false;
          throw error;
        });
        if (gone) removed++;
      }
      if (!removed) throw new ApiError(404, "not_found", "None of your hosts that answered keeps that template.");
      return { ok: true, removed };
    },
    "GET /api/me/model-keys": async () => {
      const kept = await keptModelKeys();
      const { person } = await identity();
      const lending = await Promise.all((await workspaces()).filter(item => !item.personal && item.role !== "viewer")
        .map(async item => ({ item, held: await state(item.id).catch(() => undefined) })));
      const lent = (id: string) => lending.map(({ item, held }) => {
        const found = held ? modelKeyOffers(held.state).find(offer => offer.offer.member === person && offer.key.id === id) : undefined;
        return { id: item.id, name: item.name, state: found ? found.offer.answer ?? "offered" : "none" };
      });
      return {
        keys: kept.keys.map(key => ({ ...key, workspaces: lent(key.id) })), providers: Object.entries(modelKeyProviders).map(([id, name]) => ({ id, name })),
        hosts: kept.hosts.map(host => tokenHost(host, kept.unreachable)),
      };
    },
    "POST /api/me/model-keys": async ({ body }) => {
      if (!modelKeyProvider(body.provider)) throw invalid(`A model key is for one of ${Object.values(modelKeyProviders).join(", ")}.`);
      if (typeof body.key !== "string" || !body.key.trim()) throw invalid("A model key is a provider and the key it gave you.");
      if (body.name !== undefined && typeof body.name !== "string") throw invalid("A key's name is text.");
      const models = Array.isArray(body.models) ? body.models.filter((item): item is string => typeof item === "string" && item.trim() !== "").map(item => item.trim()) : [];
      const hosts = (await client.ownHosts()).filter(item => item.address);
      const chosen = typeof body.connectorId === "string" ? hosts.find(item => item.device === body.connectorId) : hosts.find(item => item.trusted) ?? hosts[0];
      if (!chosen) throw new ApiError(409, "no_host", "A model key is kept by one of your hosts, and none of them has said where it is reached. Start one, or enrol one with pikibun mesh enrol.");
      const said = await ownAsk(chosen, "model-key-add", {
        provider: body.provider, key: body.key, ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}), ...(models.length ? { models } : {}),
      });
      const made = parseModelKeySummary(said.key);
      if (!made) throw new ApiError(502, "invalid_answer", `${chosen.name}'s answer wasn't understood.`);
      return { key: { ...made, hosts: [chosen.device] }, ...(chosen.trusted ? {} : { untrusted: true }) };
    },
    "DELETE /api/me/model-keys/:key": async ({ params }) => {
      const { key, hosts } = await keptModelKey(params.key!);
      let removed = 0;
      for (const device of key.hosts) {
        const gone = await ownAsk(hosts.find(host => host.device === device)!, "model-key-remove", { id: key.id }).then(() => true, (error: unknown) => {
          if (error instanceof ApiError && error.status === 404 && /keeps no model key/.test(error.message)) return false;
          throw error;
        });
        if (gone) removed++;
      }
      return { ok: true, removed };
    },
    "GET /api/git/accounts/:account/repositories": async ({ params, query }) => accountRepositories(params.account!, query.get("path")),
    "GET /api/served-hosts": async () => {
      const browserOnly = await client.servedFromBrowserOnly();
      return { hosts: (await client.servedHosts()).map(device => ({ connectorId: device })), ...(browserOnly.length ? { browserOnly: browserOnly.map(device => ({ connectorId: device })) } : {}) };
    },
    "PUT /api/served-hosts/:host": async ({ params }) => {
      await client.serveOn(key(params.host, "A host"), true);
      return { ok: true };
    },
    "DELETE /api/served-hosts/:host": async ({ params }) => {
      await client.serveOn(key(params.host, "A host"), false);
      return { ok: true };
    },
    "PUT /api/me/claims/github": async ({ body }) => {
      if (Object.keys(body).some(key => key !== "gist" && key !== "connectorId") || (body.gist !== undefined && typeof body.gist !== "string")) throw invalid("A claim is made with a token one of your hosts keeps for github.com, or with a gist's ID.");
      const hosts = (await client.ownHosts()).filter(item => item.address);
      const chosen = typeof body.connectorId === "string" ? hosts.find(item => item.device === body.connectorId) : hosts.find(item => item.trusted) ?? hosts[0];
      if (!chosen) throw new ApiError(409, "refused", "A claim is published and checked by one of your hosts, and none of them has said where it is reached. Start one, or enrol one with pikibun mesh enrol.");
      const said = await ownAsk(chosen, "claim-github", body.gist === undefined ? {} : { gist: body.gist }, DESCRIBE_MS * 6);
      await client.sync().catch(() => undefined);
      claims.clear();
      return { claim: said.claim ?? null, proof: said.proof };
    },
    "DELETE /api/me/claims/github": async () => {
      await client.removeGithubClaim();
      claims.clear();
      return { ok: true };
    },
    "GET /api/trusted-hosts": async () => {
      const hosts = await client.ownHosts();
      const browserOnly = hosts.filter(host => host.browserOnly).map(host => ({ connectorId: host.device }));
      return { hosts: hosts.filter(host => host.trusted).map(host => ({ connectorId: host.device, trustedAt: "" })), ...(browserOnly.length ? { browserOnly } : {}) };
    },
    "PUT /api/trusted-hosts/:host": async ({ params }) => {
      await client.trustHost(key(params.host, "A host"), true);
      return { ok: true };
    },
    "DELETE /api/trusted-hosts/:host": async ({ params }) => {
      await client.trustHost(key(params.host, "A host"), false);
      return { ok: true };
    },
    "GET /api/workspaces/:workspace/extensions": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const extensions = await client.extensions(held.id);
      const own = new Map((await client.ownHosts()).map(host => [host.device, host]));
      const hosts = await Promise.all((await client.hosts(held.id)).map(async host => {
        const row = { id: host.device, name: host.name, ownerId: host.person, ownerName: host.owner ?? shortId(host.person) };
        const mine = own.get(host.device);
        const report = hostReport(mine ? await describedHost(mine) : undefined);
        if (!report) return row;
        const availability: Record<string, ExtensionAvailability> = Object.fromEntries(extensions.filter(extension => hostRunsExtension(extension.source)).map(extension => [extension.source,
          extensionAvailability(extension.source, report.installed, { ...(extension.integrity ? { integrity: extension.integrity } : {}), autoCache: report.autoCache === true })]));
        return { ...row, report, reportedAt: new Date(now()).toISOString(), availability };
      }));
      const offered = held.state.offers.flatMap(offer => {
        const extension = offeredExtension(offer);
        return extension ? [{ id: offer.id, source: extension.source, memberId: offer.member, state: offer.answer ?? "offered", mine: offer.member === person }] : [];
      });
      return { extensions, hosts, admin: managesOffers(held.state, person), offered };
    },
    "PUT /api/workspaces/:workspace/extensions": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const { enabled, ...extension } = body;
      const source = typeof extension.source === "string" ? extension.source : "";
      const before = held.state.offers.filter(offer => offeredExtension(offer)?.source === source || (offeredExtension(offer) && offer.name === safeOfferName(source)));
      const offered = await client.offerExtension(held.id, extension);
      if (managesOffers(held.state, person)) {
        const after = await state(held.id);
        const mine = after.state.offers.find(offer => offer.member === person && offer.name === safeOfferName(source));
        if (mine && enabled === false) await client.answerOffer(held.id, mine.id, "disabled");
        for (const other of before) if (other.member !== person && other.answer !== "disallowed" && mine) await client.answerOffer(held.id, other.id, "disallowed");
      }
      forget(held.id);
      return { extensions: await client.extensions(held.id), offered };
    },
    "DELETE /api/workspaces/:workspace/extensions": async ({ params, query }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const name = safeOfferName(query.get("source") ?? "");
      const standing = held.state.offers.filter(offer => offer.name === name && offeredExtension(offer));
      if (!standing.length) throw new ApiError(404, "not_found", "That workspace has no such extension.");
      for (const offer of standing) {
        if (offer.member === person) await client.offerExtension(held.id, offeredExtension(offer), false);
        else if (managesOffers(held.state, person)) await client.answerOffer(held.id, offer.id, "disallowed");
        else throw new ApiError(403, "refused", "Only whoever offered an extension withdraws it. An owner or admin disables or disallows it.");
      }
      forget(held.id);
      return { extensions: await client.extensions(held.id) };
    },
    "GET /api/source-accounts": async () => {
      const kept = await keptDocuments();
      return { accounts: kept.found.map(item => ({ ...item.account, connectorId: item.host.device, connectorName: item.host.name })), oauth: [...kept.signIn.keys()].sort() };
    },
    "POST /api/source-accounts/:provider/sign-in": async ({ params, body }) => {
      const hosts = (await keptDocuments()).signIn.get(params.provider ?? "") ?? [];
      const chosen = typeof body.connectorId === "string" ? hosts.find(item => item.device === body.connectorId) : hosts.find(item => item.trusted) ?? hosts[0];
      if (!chosen) throw new ApiError(409, "refused", "None of your hosts that are up signs in to that provider: a host signs in to Notion, Google Drive, Dropbox and OneDrive where its build carries the provider's client, or its person set one.");
      const said = (await ownAsk(chosen, "source-sign-in", { provider: params.provider }, DESCRIBE_MS * 6)).signIn as Record<string, unknown>;
      return { signIn: { ...said, connectorId: chosen.device, connectorName: chosen.name } };
    },
    "POST /api/source-accounts/sign-in/finish": async ({ body }) => {
      const chosen = (await client.ownHosts()).find(item => item.address && item.device === body.connectorId);
      if (!chosen) throw new ApiError(404, "not_found", "That host isn't one of yours that is up.");
      return { account: (await ownAsk(chosen, "source-sign-in-finish", { address: body.address }, DESCRIBE_MS * 6)).account };
    },
    "PUT /api/source-accounts/:provider": async ({ params, body }) => {
      if (!documentKind(params.provider)) throw invalid("That isn't a kind of document account.");
      const hosts = (await client.ownHosts()).filter(item => item.address);
      const chosen = typeof body.connectorId === "string" ? hosts.find(item => item.device === body.connectorId) : hosts.find(item => item.trusted) ?? hosts[0];
      if (!chosen) throw new ApiError(409, "no_host", "A document account is kept by one of your hosts, which reads with it, and none of them has said where it is reached. Start one, or enrol one with pikibun mesh enrol.");
      const { connectorId: _host, ...input } = body;
      return (await ownAsk(chosen, "source-connect", { ...input, provider: params.provider }, DESCRIBE_MS * 6)).account;
    },
    "DELETE /api/source-accounts/:provider": async ({ params }) => {
      const kept = (await keptDocuments()).found.filter(item => item.account.provider === params.provider);
      if (!kept.length) throw new ApiError(404, "not_found", "None of your hosts that are up keeps such an account.");
      for (const item of kept) await ownAsk(item.host, "source-remove", { provider: params.provider });
      return { ok: true };
    },
    "GET /api/workspaces/:workspace/sources": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const named = new Map((await client.members(held.id)).map(member => [member.person, member.name ?? shortId(member.person)]));
      const read = new Set(workspaceSources(held.state).map(item => item.offer.id));
      return { sources: sourceOffers(held.state).map(({ offer, source }) => ({
        id: source.id, workspaceId: held.id, kind: source.provider, itemId: source.item, itemType: source.type, title: source.title, url: source.url, createdAt: "", readAs: "workspace" as const,
        offerId: offer.id, memberId: offer.member, memberName: named.get(offer.member) ?? shortId(offer.member), state: offer.answer ?? "offered", mine: offer.member === person, read: read.has(offer.id),
      })).sort((left, right) => (left.title < right.title ? -1 : left.title > right.title ? 1 : left.offerId < right.offerId ? -1 : 1)), answers: managesOffers(held.state, person) };
    },
    "POST /api/workspaces/:workspace/sources": async ({ params, body }) => {
      const held = await state(params.workspace!);
      if (Object.keys(body).some(key => !["kind", "target", "connectorId"].includes(key)) || !documentKind(body.kind)) throw invalid("A source is a document: say what kind it is, and give its link.");
      const kept = (await keptDocuments()).found.filter(item => item.account.provider === body.kind && (typeof body.connectorId !== "string" || item.host.device === body.connectorId))[0];
      if (!kept) throw new ApiError(409, "refused", "None of your hosts that are up keeps an account of that kind: keep one first, under your profile or with pikibun mesh source.");
      const source = (await ownAsk(kept.host, "source-resolve", { provider: body.kind, target: body.target }, DESCRIBE_MS * 6)).source as LentSource | undefined;
      if (!source || typeof source.id !== "string") throw new ApiError(502, "invalid_answer", `${kept.host.name}'s answer wasn't understood.`);
      const lent = await client.lendSource(held.id, source, true);
      forget(held.id);
      return { source: { id: source.id, workspaceId: held.id, kind: source.provider, itemId: source.item, itemType: source.type, title: source.title, url: source.url, createdAt: "", readAs: "workspace" as const }, lent };
    },
    "DELETE /api/workspaces/:workspace/sources/:source": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const found = sourceOffers(held.state).filter(item => item.source.id === params.source || item.offer.id === params.source);
      if (!found.length) throw new ApiError(404, "not_found", "That workspace was lent no such document.");
      for (const item of found) {
        if (item.offer.member === person) await client.lendSource(held.id, { id: item.source.id }, false);
        else if (managesOffers(held.state, person)) await client.answerOffer(held.id, item.offer.id, "disallowed");
        else throw new ApiError(403, "refused", "Only whoever lent a document takes it back. An owner or admin disables or disallows it.");
      }
      forget(held.id);
      return { ok: true };
    },
    "GET /api/mcp-connections": async () => {
      const kept = await keptServers();
      return { connections: kept.found.map(item => ({ ...item.server, connectorId: item.host.device, connectorName: item.host.name })), hosts: kept.hosts.map(host => ({ id: host.device, name: host.name, reached: kept.reached.includes(host.device) })) };
    },
    "POST /api/mcp-connections": async ({ body }) => {
      text(body.name, "An MCP server's name", 64);
      text(body.url, "An MCP server's address", 2048);
      const hosts = (await client.ownHosts()).filter(item => item.address);
      const chosen = typeof body.connectorId === "string" ? hosts.find(item => item.device === body.connectorId) : hosts.find(item => item.trusted) ?? hosts[0];
      if (!chosen) throw new ApiError(409, "no_host", "An MCP server's sign-in is kept by one of your hosts, which calls it, and none of them has said where it is reached. Start one, or enrol one with pikibun mesh enrol.");
      const said = await ownAsk(chosen, "mcp-add", { name: body.name, url: body.url, ...(body.signIn === undefined ? {} : { signIn: body.signIn }), ...(body.readOnlyTools === undefined ? {} : { readOnlyTools: body.readOnlyTools }), ...(body.ownSessions === undefined ? {} : { ownSessions: body.ownSessions }) }, DESCRIBE_MS * 6);
      return { connection: { ...(said.server as object), connectorId: chosen.device, connectorName: chosen.name } };
    },
    "DELETE /api/mcp-connections/:connection": async ({ params }) => {
      const kept = await keptServer(params.connection!);
      return ownAsk(kept.host, "mcp-remove", { id: kept.server.id });
    },
    "POST /api/mcp-connections/:connection/discover": async ({ params }) => {
      const kept = await keptServer(params.connection!);
      return { connection: (await ownAsk(kept.host, "mcp-discover", { id: kept.server.id }, DESCRIBE_MS * 6)).server };
    },
    "PUT /api/mcp-connections/:connection/read-only": async ({ params, body }) => {
      const kept = await keptServer(params.connection!);
      return { connection: (await ownAsk(kept.host, "mcp-read-only", { id: kept.server.id, tools: body.tools })).server };
    },
    "PUT /api/mcp-connections/:connection/own-sessions": async ({ params, body }) => {
      if (typeof body.on !== "boolean") throw invalid("Say whether your own sessions use that MCP server.");
      const kept = await keptServer(params.connection!);
      return { connection: (await ownAsk(kept.host, "mcp-use", { id: kept.server.id, on: body.on })).server };
    },
    "POST /api/mcp-connections/:connection/sign-in": async ({ params }) => {
      const kept = await keptServer(params.connection!);
      return ownAsk(kept.host, "mcp-sign-in", { id: kept.server.id }, DESCRIBE_MS * 6);
    },
    "POST /api/mcp-connections/:connection/sign-in/finish": async ({ params, body }) => {
      const kept = await keptServer(params.connection!);
      return { connection: (await ownAsk(kept.host, "mcp-sign-in-finish", { id: kept.server.id, address: body.address }, DESCRIBE_MS * 6)).server };
    },
    "GET /api/workspaces/:workspace/mcp-servers": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const named = new Map((await client.members(held.id)).map(member => [member.person, member.name ?? shortId(member.person)]));
      const used = new Set(workspaceMcp(held.state).map(item => item.offer.id));
      const servers = mcpOffers(held.state).map(({ offer, mcp }): LentMcpServer => ({
        id: offer.id, connectionId: mcp.id, name: mcp.name, prefix: mcp.prefix, origin: mcp.origin, memberId: offer.member, memberName: named.get(offer.member) ?? shortId(offer.member),
        state: offer.answer ?? "offered", ...(offer.by ? { byName: named.get(offer.by) ?? shortId(offer.by) } : {}), mine: offer.member === person, used: used.has(offer.id),
      })).sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : left.id < right.id ? -1 : 1));
      return { servers, answers: managesOffers(held.state, person) };
    },
    "PUT /api/workspaces/:workspace/mcp-servers/:connection": async ({ params }) => {
      const held = await state(params.workspace!);
      const kept = await keptServer(params.connection!);
      const prefix = mcpPrefix(kept.server.name);
      if (!prefix) throw invalid("That MCP server's name has no letter to name its tools by: keep it under another name.");
      const lent = await client.lendMcp(held.id, { id: kept.server.id, name: kept.server.name, prefix, origin: new URL(kept.server.url).origin }, true);
      forget(held.id);
      return { lent, prefix };
    },
    "DELETE /api/workspaces/:workspace/mcp-servers/:connection": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const found = mcpOffers(held.state).find(item => item.mcp.id === params.connection || item.offer.id === params.connection);
      if (!found) throw new ApiError(404, "not_found", "That workspace was lent no such MCP server.");
      if (found.offer.member === person) await client.lendMcp(held.id, { id: found.mcp.id }, false);
      else if (managesOffers(held.state, person)) await client.answerOffer(held.id, found.offer.id, "disallowed");
      else throw new ApiError(403, "refused", "Only whoever lent an MCP server takes it back. An owner or admin disables or disallows it.");
      forget(held.id);
      return { ok: true };
    },
    "GET /api/workspaces/:workspace/skills": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const named = new Map((await client.members(held.id)).map(member => [member.person, member.name ?? shortId(member.person)]));
      const skills = bundleOffers(held.state).map(({ offer, bundle }) => ({
        id: offer.id, kind: bundle.kind, name: bundle.name, description: bundle.description, digest: bundle.digest, bytes: bundle.bytes, skills: bundle.skills,
        memberId: offer.member, memberName: named.get(offer.member) ?? shortId(offer.member), state: offer.answer ?? "offered",
        ...(offer.by ? { byName: named.get(offer.by) ?? shortId(offer.by) } : {}), mine: offer.member === person,
      })).sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : left.id < right.id ? -1 : 1));
      return { skills, answers: managesOffers(held.state, person) };
    },
    "POST /api/workspaces/:workspace/skills": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const kind = body.kind === undefined ? "skill" : body.kind;
      if (kind !== "skill" && kind !== "plugin") throw invalid("That is a skill or a plugin.");
      const name = text(body.name, "A skill's name", 64);
      if (!Array.isArray(body.files) || !body.files.length) throw invalid("A skill is offered with its files: each a path and its text.");
      const hosts = (await client.ownHosts()).filter(item => item.address);
      const chosen = typeof body.connectorId === "string" ? hosts.find(item => item.device === body.connectorId) : hosts[0];
      if (!chosen) throw new ApiError(409, "no_host", "A skill's files are kept by one of your hosts, which gives them to the other members' hosts, and none of yours has said where it is reached. Start one, or enrol one with pikibun mesh enrol.");
      const said = await ownAsk(chosen, "bundle-put", { kind, name, files: body.files, ...(typeof body.description === "string" ? { description: body.description } : {}) });
      const bundle = said.bundle as OfferedBundle | undefined;
      if (!bundle || typeof bundle.digest !== "string") throw new ApiError(502, "invalid_answer", `${chosen.name}'s answer wasn't understood.`);
      const offered = await client.offerBundle(held.id, bundle);
      forget(held.id);
      return { offered, skill: bundle, host: chosen.device };
    },
    "DELETE /api/workspaces/:workspace/skills/:offer": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const found = bundleOffers(held.state).find(item => item.offer.id === params.offer);
      if (!found) throw new ApiError(404, "not_found", "That workspace has no such skill or plugin.");
      if (found.offer.member === person) await client.offerBundle(held.id, { kind: found.bundle.kind, name: found.bundle.name }, false);
      else if (managesOffers(held.state, person)) await client.answerOffer(held.id, found.offer.id, "disallowed");
      else throw new ApiError(403, "refused", "Only whoever offered a skill withdraws it. An owner or admin disables or disallows it.");
      forget(held.id);
      return { ok: true };
    },
    "GET /api/workspaces/:workspace/model-keys": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const named = new Map((await client.members(held.id)).map(member => [member.person, member.name ?? shortId(member.person)]));
      const keys = modelKeyOffers(held.state).map(({ offer, key }) => ({
        id: offer.id, keyId: key.id, provider: key.provider, providerName: modelKeyProviderName(key.provider), name: key.name, ...(key.models ? { models: key.models } : {}),
        memberId: offer.member, memberName: named.get(offer.member) ?? shortId(offer.member), state: offer.answer ?? "offered",
        ...(offer.by ? { byName: named.get(offer.by) ?? shortId(offer.by) } : {}), mine: offer.member === person,
      })).sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : left.id < right.id ? -1 : 1));
      return { keys, answers: managesOffers(held.state, person) };
    },
    "PUT /api/workspaces/:workspace/model-keys/:key": async ({ params }) => {
      const held = await state(params.workspace!);
      const { key } = await keptModelKey(params.key!);
      if (key.kind === "subscription") throw new ApiError(403, "refused", `${key.name} is a subscription, which serves your own sessions alone: it isn't lent to a workspace.`);
      const lent = await client.lendModelKey(held.id, { id: key.id, provider: key.provider, name: key.name, ...(key.models ? { models: key.models } : {}) }, true);
      forget(held.id);
      return { lent };
    },
    "DELETE /api/workspaces/:workspace/model-keys/:key": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const found = modelKeyOffers(held.state).find(item => item.key.id === params.key || item.offer.id === params.key);
      if (!found) throw new ApiError(404, "not_found", "That workspace was lent no such model key.");
      if (found.offer.member === person) await client.lendModelKey(held.id, { id: found.key.id }, false);
      else if (managesOffers(held.state, person)) await client.answerOffer(held.id, found.offer.id, "disallowed");
      else throw new ApiError(403, "refused", "Only whoever lent a model key takes it back. An owner or admin disables or disallows it.");
      forget(held.id);
      return { ok: true };
    },
    "GET /api/workspaces/:workspace/connections": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const connections: (WorkspaceConnection & { state: string; writes: boolean; mine: boolean })[] = [];
      for (const offer of held.state.offers) {
        const lent = offeredCredential(offer);
        if (!lent) continue;
        connections.push({
          id: offer.id, workspaceId: held.id, family: "git", provider: lent.provider as WorkspaceConnection["provider"], host: lent.host, organization: "", name: lent.account,
          createdBy: offer.member, createdAt: "", updatedAt: "", sources: 0, state: offer.answer ?? "offered", writes: lent.writes, mine: offer.member === person,
        });
      }
      return { connections };
    },
    "POST /api/workspaces/:workspace/connections": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const kept = typeof body.accountId === "string" ? (await keptAccounts()).accounts.find(account => account.id === body.accountId) : await keepAccount(body);
      if (!kept) throw new ApiError(404, "not_found", "None of your hosts that are up keeps that account.");
      const lent = await client.lendCredential(held.id, {
        id: kept.id, provider: kept.provider, host: kept.host, account: kept.login, ...(kept.repositories?.length ? { repositories: kept.repositories } : {}), writes: body.readOnly === false,
      }, true);
      forget(held.id);
      return { lent };
    },
    "DELETE /api/workspaces/:workspace/connections/:connection": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const offer = held.state.offers.find(item => item.id === params.connection);
      const lent = offer && offeredCredential(offer);
      if (!offer || !lent) throw new ApiError(404, "not_found", "That workspace was lent no such account.");
      if (offer.member !== person) throw new ApiError(403, "refused", "Only whoever lent an account takes it back. An owner or admin disables or disallows it.");
      const withdrawn = await client.lendCredential(held.id, { id: lent.id }, false);
      forget(held.id);
      return { withdrawn };
    },
    "GET /api/workspaces/:workspace/connections/:connection/repositories": async ({ params, query }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const offer = held.state.offers.find(item => item.id === params.connection);
      const lent = offer && offeredCredential(offer);
      if (!offer || !lent) throw new ApiError(404, "not_found", "That workspace was lent no such account.");
      if (offer.member !== person) throw new ApiError(403, "refused", "Only its lender's hosts read with a lent account, so only its lender lists what it reaches.");
      return accountRepositories(lent.id, query.get("path"));
    },
    "GET /api/me": async () => ({ user: await profile(await identity()) }),
    "PATCH /api/me": async ({ body }) => {
      const before = await profile(await identity());
      for (const field of Object.keys(body)) {
        if (field !== "displayName" && field !== "gitName" && field !== "gitEmail" && field !== "env" && field !== "instructions")
          throw invalid("A person's profile is their name, the name and address their commits are made with, and their sessions' environment and instructions.");
      }
      let instructions: string | null | undefined;
      if (body.instructions !== undefined) {
        if (body.instructions !== null && typeof body.instructions !== "string") throw invalid("Instructions are text.");
        const given = (body.instructions ?? "").replace(/\r\n/g, "\n").trim();
        if (given.length > personalInstructionsLimit) throw invalid(`Instructions are at most ${personalInstructionsLimit} characters.`);
        if (given.includes("\0")) throw invalid("Instructions are text.");
        if (given !== (before.instructions ?? "").replace(/\r\n/g, "\n").trim()) instructions = given || null;
      }
      let env: Record<string, string> | undefined;
      if (body.env !== undefined) {
        try { validateUserEnv(body.env); } catch (error) { throw invalid(`${error instanceof Error ? error.message : "That isn't an environment"}.`); }
        const given = environment(body.env) ?? {};
        if (JSON.stringify(given) !== JSON.stringify(environment(before.env) ?? {})) env = given;
      }
      const display = typeof body.displayName === "string" ? text(body.displayName, "A name", 100).trim() : before.displayName;
      const git: { name?: string | null; email?: string | null } = {};
      if (body.gitName !== undefined && body.gitName !== before.gitName) {
        const name = typeof body.gitName === "string" ? body.gitName.trim() : "";
        if (name && !gitIdentity({ [GIT_NAME_SETTING]: name }).name) throw invalid("The name commits are made with is one line of at most 100 characters, without < or >.");
        git.name = name && name !== display ? name : null;
      }
      if (body.gitEmail !== undefined && body.gitEmail !== before.gitEmail) {
        const email = typeof body.gitEmail === "string" ? body.gitEmail.trim() : "";
        if (email && !gitIdentity({ [GIT_EMAIL_SETTING]: email }).email) throw invalid("The address commits are made with is an email address.");
        git.email = email || null;
      }
      if (typeof body.displayName === "string") await client.setName(display);
      if (Object.keys(git).length) await client.setGitIdentity(git);
      if (env || instructions !== undefined) await client.setPreferences({ ...(env ? { environment: Object.keys(env).length ? env : null } : {}), ...(instructions !== undefined ? { instructions } : {}) });
      return { user: await profile(await identity()) };
    },
    "GET /api/me/devices": async () => {
      const mine = await identity();
      const own = mine.devices.findIndex(device => device.you);
      const full = own >= 0 && mine.devices[own]!.kind !== "browser";
      const devices: MeshDeviceRow[] = mine.devices.map((device, place) => ({
        id: device.key, name: device.name, kind: device.kind, you: device.you, reached: device.kind !== "host" || device.address !== undefined,
        removable: device.you || (full && (place > own || device.kind === "browser")), ...(device.until ? { expiresAt: device.until } : {}),
      }));
      return { devices, enrolled: mine.enrolled, enrols: full && mine.enrolled, recovery: mine.recovery, leaving: mine.leaving };
    },
    "DELETE /api/me/devices/:device": async ({ params, body }) => ({ told: await client.removeDevice(key(params.device, "A device"), typeof body.recoveryCode === "string" ? body.recoveryCode : undefined) }),
    "POST /api/me/devices/codes": async ({ body }) => ({ code: await client.enrolCode(body.enrols === "browser" ? "browser" : "device"), expiresAt: new Date(now() + CODE_MINUTES * 60_000).toISOString() }),
    "POST /api/codes/open": async ({ body }) => ({ open: await client.codeOpen(text(body.code, "A code", 8192)) }),
    "GET /api/me/recovery": async ({ query }) => {
      const mine = await identity();
      const code = query.get("show") === "1" ? await client.recoveryCode() : undefined;
      return { made: mine.recovery, kept: mine.recoverySaved, ...(code ? { code } : {}) };
    },
    "DELETE /api/me/recovery": async () => ({ forgotten: await client.forgetRecoveryCode() }),
    "GET /api/me/backup": async () => {
      const mine = await identity();
      const workspaces = (await client.workspaces()).filter(item => item.role && !item.continued).length;
      return { recovery: mine.recovery, kept: mine.recoverySaved, workspaces, preferences: Object.keys(await client.preferences()).length > 0 };
    },
    "POST /api/me/backup": async ({ body }) => {
      if (Object.keys(body).some(field => field !== "passphrase" && field !== "recoveryCode")) throw invalid("A backup is made with a passphrase, and the recovery code where this device keeps none.");
      if (typeof body.passphrase !== "string") throw invalid("A backup is sealed with a passphrase.");
      if (body.recoveryCode !== undefined && (typeof body.recoveryCode !== "string" || body.recoveryCode.length > 200)) throw invalid("A recovery code is 32 letters and digits, in groups of four.");
      const recoveryCode = typeof body.recoveryCode === "string" && body.recoveryCode.trim() ? body.recoveryCode : undefined;
      const gathered = await hostBackupKeys();
      const { sealed, backup } = await client.sealedBackup(body.passphrase, recoveryCode, gathered.keys);
      const workspaces = backup.logs.filter(log => log.kind === "workspace").length;
      const people = backup.logs.filter(log => log.kind === "user").length - 1;
      return {
        backup: sealed, name: `pikibun-backup-${backup.madeAt.slice(0, 10)}.json`, madeAt: backup.madeAt, bytes: new TextEncoder().encode(sealed).length,
        holds: { workspaces, people, preferences: backup.preferences !== undefined, ...(backup.backupKeys ? { backupKeys: backup.backupKeys.length } : {}) },
        unanswered: gathered.unanswered.map(host => host.name), leftOut: gathered.leftOut.map(host => host.name), unclaimed: gathered.unclaimed,
      };
    },
    "GET /api/me/backup/keys": async () => {
      await identity();
      const gathered = await hostBackupKeys();
      const named = (hosts: readonly OwnHost[]) => hosts.map(host => ({ device: host.device, name: host.name }));
      return { keys: gathered.keys.length, unanswered: named(gathered.unanswered), leftOut: named(gathered.leftOut), unclaimed: gathered.unclaimed };
    },
    "GET /api/me/backup/account": async () => {
      await identity();
      refusedInBrowser("accountBackup");
      const hosts = (await client.ownHosts()).filter(host => host.address);
      const answers = await Promise.all(hosts.map(async host => ({ host, said: await ownAsk(host, "account", undefined, Math.max(askMs, ACCOUNT_MS)).catch(() => undefined) })));
      const signed = answers.find(answer => answer.said?.signedIn === true);
      const said = signed?.said;
      const backup = said?.backup && typeof said.backup === "object" ? said.backup as { size?: unknown; savedAt?: unknown } : undefined;
      return {
        account: signed && said && typeof said.origin === "string" ? {
          host: signed.host.device, hostName: signed.host.name, origin: said.origin, expiresAt: typeof said.expiresAt === "string" ? said.expiresAt : null,
          user: said.user && typeof said.user === "object" ? said.user : null,
          backup: backup && typeof backup.savedAt === "string" ? { size: Number(backup.size), savedAt: backup.savedAt } : null,
          ...(typeof said.backupError === "string" ? { backupError: said.backupError } : {}),
        } : null,
        hosts: hosts.length, unreachable: answers.filter(answer => !answer.said).map(answer => answer.host.name),
      };
    },
    "POST /api/me/backup/account": async ({ body }) => {
      if (Object.keys(body).some(field => !["host", "passphrase", "recoveryCode", "replace", "leaveOut"].includes(field))) {
        throw invalid("A backup is kept in an account through one of your hosts, with a passphrase, the recovery code where this device keeps none, whether it replaces the one kept, and the hosts whose backup keys it may leave out.");
      }
      if (body.leaveOut !== undefined && (!Array.isArray(body.leaveOut) || body.leaveOut.length > 256 || body.leaveOut.some(item => typeof item !== "string"))) {
        throw invalid("leaveOut names the hosts, by their device keys, whose backup keys the new backup may leave out.");
      }
      if (typeof body.host !== "string" || typeof body.passphrase !== "string") throw invalid("Name the host that is signed in to the account, and the passphrase.");
      if (body.recoveryCode !== undefined && (typeof body.recoveryCode !== "string" || body.recoveryCode.length > 200)) throw invalid("A recovery code is 32 letters and digits, in groups of four.");
      if (body.replace !== undefined && typeof body.replace !== "boolean") throw invalid("replace is true or false.");
      const host = await ownHost(body.host);
      const recoveryCode = typeof body.recoveryCode === "string" && body.recoveryCode.trim() ? body.recoveryCode : undefined;
      const gathered = await hostBackupKeys();
      const confirmed = new Set(Array.isArray(body.leaveOut) ? body.leaveOut as string[] : []);
      const unconfirmed = body.replace === true ? gathered.leftOut.filter(item => !confirmed.has(item.device)) : [];
      if (unconfirmed.length) {
        throw new ApiError(409, "keys_left_out", `This backup may hold no backup key of ${unconfirmed.map(item => item.name).join(", ")}, which didn't answer and none of your hosts that did says it holds the key of: `
          + "if the backup it replaces holds one, the session backups that host saved in a folder or a bucket can't be brought back once it is lost. Start it and try again, or confirm leaving it out."
          + (gathered.unclaimed ? ` It holds ${gathered.unclaimed} backup key${gathered.unclaimed === 1 ? "" : "s"} whose host your hosts weren't told, which may be theirs: a host that is gone for good is removed from your devices, and is then named no more.` : ""));
      }
      const { sealed } = await client.sealedBackup(body.passphrase, recoveryCode, gathered.keys);
      if (new TextEncoder().encode(sealed).length > meshLimits.bodyBytes - 4096) {
        throw new ApiError(413, "too_large", `That backup is larger than a host takes from this app (${meshLimits.bodyBytes / 1024 / 1024} MiB): save it as a file, or keep it in the account from the host with "pikibun mesh account backup".`);
      }
      const saved = await ownAsk(host, "account-backup", { sealed, ...(body.replace === true ? { replace: true } : {}) }, Math.max(askMs, ACCOUNT_SAVE_MS));
      return { origin: saved.origin, size: saved.size, savedAt: saved.savedAt };
    },
    "GET /api/me/preferences": async () => {
      await identity();
      if (now() - sharedAt > SHARED_PREFERENCES_MS) {
        sharedAt = now();
        void client.sharePreferences().catch(() => undefined);
      }
      return { preferences: await client.preferences() };
    },
    "PUT /api/me/preferences": async ({ body }) => {
      await identity();
      for (const field of Object.keys(body)) if (!(preferenceNames as readonly string[]).includes(field)) throw invalid(`A person's private preferences are ${preferenceNames.join(", ")}.`);
      return { preferences: await client.setPreferences(body) };
    },
    "POST /api/sync": async () => {
      forget();
      return client.sync();
    },
    "GET /api/waiting": async () => waitingDoor.waiting(await Promise.all((await workspaces()).filter(item => !item.personal).map(item => state(item.id)))),
    "GET /api/workspaces": async () => ({ workspaces: await workspaces() }),
    "POST /api/workspaces": async ({ body }) => {
      const name = text(body.name, "A workspace's name", 100).trim();
      if (body.template === undefined || body.template === null) {
        const id = await client.foundWorkspace(name);
        return { workspace: (await workspaces()).find(item => item.id === id) };
      }
      if (typeof body.template !== "string" || !TEMPLATE_ID.test(body.template)) throw invalid("A workspace starts from one of your templates, named by its ID.");
      const template = await keptTemplate(body.template);
      const made = await client.foundCopy(name, template);
      return { workspace: (await workspaces()).find(item => item.id === made.workspace), template: { name: template.name, settings: made.settings, extensions: made.extensions } };
    },
    "POST /api/workspaces/join": async ({ body }) => {
      const code = text(body.code, "An invitation's code", 8192).trim();
      if (decodeMeshCode(code)?.kind === "enrol") throw invalid("That code enrols a device. An invitation to a workspace is another code, which an owner or admin of it shows.");
      const joined = await client.join(code);
      return { ...joined, workspaceId: joined.workspace };
    },
    "PATCH /api/workspaces/:workspace": async ({ params, body }) => {
      const held = await state(params.workspace!);
      await client.rename(held.id, text(body.name, "A workspace's name", 100).trim());
      return { workspace: (await workspaces()).find(item => item.id === held.id) };
    },
    "GET /api/workspaces/:workspace/members": async ({ params }) => ({ members: await members(params.workspace!) }),
    "PATCH /api/workspaces/:workspace/members/:person": async ({ params, body }) => {
      if (!(workspaceRoles as readonly unknown[]).includes(body.role)) throw invalid("A role is one of owner, admin, collaborator, member and viewer.");
      return { told: await client.setRole((await state(params.workspace!)).id, key(params.person, "A member"), body.role as WorkspaceRole) };
    },
    "DELETE /api/workspaces/:workspace/members/:person": async ({ params }) => ({ told: await client.setRole((await state(params.workspace!)).id, key(params.person, "A member"), "none") }),
    "POST /api/workspaces/:workspace/invitations": async ({ params, body }) => {
      const role = typeof body.role === "string" ? body.role as WorkspaceRole : "member";
      return { code: await client.invite((await state(params.workspace!)).id, role), role, expiresAt: new Date(now() + CODE_MINUTES * 60_000).toISOString() };
    },
    "GET /api/workspaces/:workspace/network": async ({ params }) => ({ network: await client.networkView((await state(params.workspace!)).id) }),
    "PUT /api/workspaces/:workspace/network/devices/:device": async ({ params, body }) => {
      if (body.state !== null && !(peerStates as readonly unknown[]).includes(body.state)) throw invalid("A device is turned off (inactive), deleted, or on again (null).");
      return { told: await client.setPeer((await state(params.workspace!)).id, key(params.device, "A device"), body.state as PeerState | null) };
    },
    "PUT /api/workspaces/:workspace/network/requests": async ({ params, body }) => {
      if (typeof body.on !== "boolean") throw invalid("Say whether the workspace takes requests to join, as on: true or false.");
      return { told: await client.takeJoinRequests((await state(params.workspace!)).id, body.on) };
    },
    "GET /api/workspaces/:workspace/network/requests": async ({ params }) => client.joinRequests((await state(params.workspace!)).id),
    "POST /api/workspaces/:workspace/network/requests/:person": async ({ params, body }) => {
      const role = body.role ?? "member";
      if (!(invitedRoles as readonly unknown[]).includes(role)) throw invalid(`Someone who asked is admitted as one of ${invitedRoles.join(", ")}.`);
      const { id } = await state(params.workspace!);
      const told = await client.admitRequest(id, key(params.person, "Who asked"), role as (typeof invitedRoles)[number]);
      waitingDoor.forget("requests", id);
      return { told };
    },
    "DELETE /api/workspaces/:workspace/network/requests/:person": async ({ params }) => {
      const { id } = await state(params.workspace!);
      const refused = await client.refuseRequest(id, key(params.person, "Who asked"));
      waitingDoor.forget("requests", id);
      return refused;
    },
    "GET /api/workspaces/:workspace/network/link": async ({ params }) => ({ link: await client.networkLink((await state(params.workspace!)).id) }),
    "GET /api/workspaces/:workspace/relays": async ({ params }) => client.workspaceRelays((await state(params.workspace!)).id),
    "PUT /api/workspaces/:workspace/relays": async ({ params, body }) => {
      const held = await state(params.workspace!);
      if (Object.keys(body).some(name => name !== "relays") || (body.relays !== null && (!Array.isArray(body.relays) || body.relays.some(item => typeof item !== "string")))) {
        throw invalid("A workspace's relays are a list of relays' addresses (empty for none, so that its members' devices use iroh's public relays), or null for the default, relay.pikibun.com.");
      }
      const given = body.relays as string[] | null;
      if (given !== null) {
        const problem = workspaceRelaysProblem(given);
        if (problem) throw invalid(`${problem}.`.replace(/\.\.$/, "."));
      }
      await client.setSetting(held.id, WORKSPACE_RELAYS_SETTING, given === null ? null : workspaceRelaysValue(given));
      void client.followRelays();
      return client.workspaceRelays(held.id);
    },
    "GET /api/relays/workspaces": async () => ({ policy: await client.relayPolicy() ?? null, inUse: client.relays() }),
    "POST /api/workspaces/ask": async ({ body }) => {
      const asked = await client.askToJoin(text(body.link, "A network's link", 16384).trim());
      return { ...asked, workspaceId: asked.workspace };
    },
    "POST /api/workspaces/:workspace/hand-over": async ({ params, body }) => client.handOver((await state(params.workspace!)).id, key(body.member, "The member to hand it to"),
      (workspaceRoles as readonly unknown[]).includes(body.former) || body.former === "none" ? body.former as WorkspaceRole | "none" : "admin"),
    "PUT /api/workspaces/:workspace/follow": async ({ params, body }) => {
      await client.follow(key(params.workspace, "A workspace"), key(body.successor, "The successor to follow"));
      return { workspaces: await workspaces() };
    },
    "GET /api/workspaces/:workspace/tool-groups": async ({ params }) => toolGroups(params.workspace!),
    "POST /api/workspaces/:workspace/tool-groups": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const group = groupSetting(body);
      const key = toolGroupKey(groupSlug(group.name), body.senior === true);
      if (held.state.settings[key] !== undefined) throw new ApiError(409, "refused", "This workspace has a tool group with that name already.");
      await client.setSetting(held.id, key, group);
      return toolGroups(held.id);
    },
    "PATCH /api/workspaces/:workspace/tool-groups/:group": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const before = parseToolGroupSetting(held.state.settings[params.group!]);
      if (!before) throw new ApiError(404, "not_found", "This workspace has no such tool group.");
      await client.setSetting(held.id, params.group!, groupSetting({ name: before.name, tools: before.tools, ...body }));
      return toolGroups(held.id);
    },
    "DELETE /api/workspaces/:workspace/tool-groups/:group": async ({ params }) => {
      const held = await state(params.workspace!);
      if (!parseToolGroupSetting(held.state.settings[params.group!])) throw new ApiError(404, "not_found", "This workspace has no such tool group.");
      await client.setSetting(held.id, params.group!, null);
      return toolGroups(held.id);
    },
    "GET /api/workspaces/:workspace/room": async ({ params }) => rooms.info(await state(params.workspace!)),
    "PUT /api/workspaces/:workspace/room": async ({ params, body }) => {
      const held = await state(params.workspace!);
      await rooms.choose(held, body.host === null ? null : key(body.host, "A host"));
      return rooms.info(await state(held.id));
    },
    "GET /api/workspaces/:workspace/room/storage": async ({ params }) => rooms.storage(await state(params.workspace!)),
    "PUT /api/workspaces/:workspace/room/storage": async ({ params, body }) => rooms.storage(await state(params.workspace!), body.encrypted ?? null),
    "GET /api/workspaces/:workspace/room/messages": async ({ params, query }) => rooms.messages(await state(params.workspace!), query.get("before") === null ? null : roomMessage(query.get("before")!)),
    "POST /api/workspaces/:workspace/room/messages": async ({ params, body }) => rooms.post(await state(params.workspace!), body),
    "PATCH /api/workspaces/:workspace/room/messages/:message": async ({ params, body }) => rooms.edit(await state(params.workspace!), roomMessage(params.message), body.text),
    "DELETE /api/workspaces/:workspace/room/messages/:message": async ({ params }) => rooms.remove(await state(params.workspace!), roomMessage(params.message)),
    "POST /api/workspaces/:workspace/room/messages/:message/threads/:agent": async ({ params, body }) => rooms.start(await state(params.workspace!), roomMessage(params.message), params.agent!, body),
    "GET /api/sessions/:session/reply": async ({ params, query }) => {
      const said = await act(params.session!, "view", { brief: true });
      const view = said.view as SessionView | undefined;
      if (!view || !Array.isArray(view.entries) || !Array.isArray(view.conversations)) throw new ApiError(502, "invalid_answer", "The session's host answered with something that isn't its view.");
      return { text: lastReply(view, query.get("full") === "1"), replies: suggestedReplies(view) };
    },
    "GET /api/workspaces/:workspace/agents": async ({ params }) => agentList(params.workspace!),
    "POST /api/workspaces/:workspace/agents": async ({ params, body }) => {
      const held = await state(params.workspace!);
      if (!validAgentName(body.name)) throw invalid(`An agent's name is ${workspaceAgentNameRule}.`);
      const key = agentSettingKey(body.name);
      const value = agentSetting(body.name, body);
      if (held.state.settings[key] !== undefined) throw new ApiError(409, "refused", `This workspace has an agent @${body.name} already.`);
      if (workspaceAgents(held.state.settings).length >= workspaceAgentLimits.agents) throw new ApiError(409, "refused", `A workspace has at most ${workspaceAgentLimits.agents} agents.`);
      await client.setSetting(held.id, key, value);
      return agentList(held.id);
    },
    "PUT /api/workspaces/:workspace/agents/:agent": async ({ params, body }) => {
      const held = await state(params.workspace!);
      if (!validAgentName(params.agent) || held.state.settings[agentSettingKey(params.agent)] === undefined) throw new ApiError(404, "not_found", "This workspace has no such agent.");
      const { name = params.agent, ...change } = body;
      if (!validAgentName(name)) throw invalid(`An agent's name is ${workspaceAgentNameRule}.`);
      const value = agentSetting(name, change);
      if (name !== params.agent && held.state.settings[agentSettingKey(name)] !== undefined) throw new ApiError(409, "refused", `This workspace has an agent @${name} already.`);
      await client.setSetting(held.id, agentSettingKey(name), value);
      if (name !== params.agent) await client.setSetting(held.id, agentSettingKey(params.agent), null);
      return agentList(held.id);
    },
    "DELETE /api/workspaces/:workspace/agents/:agent": async ({ params }) => {
      const held = await state(params.workspace!);
      if (!validAgentName(params.agent) || held.state.settings[agentSettingKey(params.agent)] === undefined) throw new ApiError(404, "not_found", "This workspace has no such agent.");
      await client.setSetting(held.id, agentSettingKey(params.agent), null);
      return agentList(held.id);
    },
    "PUT /api/workspaces/:workspace/members/:person/tool-group": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const role = held.state.roles[params.person!];
      if (!role) throw new ApiError(404, "not_found", "That person isn't a member of this workspace.");
      const senior = role === "owner" || role === "admin";
      const id = typeof body.groupId === "string" && body.groupId ? body.groupId : undefined;
      if (id !== undefined && !parseToolGroupSetting(held.state.settings[id])) throw new ApiError(404, "not_found", "This workspace has no such tool group.");
      if (id !== undefined && seniorKey(id) !== senior) {
        throw invalid(senior ? "An owner or an admin is put only in a group an owner made for owners and admins." : "A group for owners and admins holds no other member.");
      }
      await client.setSetting(held.id, toolMemberKey(params.person!, senior), id === undefined ? null : slugOf(id));
      return toolGroups(held.id);
    },
    "GET /api/connectors": async () => {
      describeOwnHosts();
      const mine = await identity();
      const hosts = new Map<string, MeshHost>();
      const listed = await workspaces();
      const answered = await Promise.all(listed.map(workspace => askedQuickly(workspace.id, { active: true, asking: true }).catch(() => [] as HostSessions[])));
      for (const [index, workspace] of listed.entries()) {
        for (const found of answered[index]!) {
          const row = hostRow(found, workspace.id);
          const known = hosts.get(row.id);
          if (known) hosts.set(row.id, { ...known, online: known.online || row.online, models: known.models.length ? known.models : row.models, ...(known.version ?? row.version ? { version: known.version ?? row.version } : {}),
            workspaceIds: [...known.workspaceIds, ...row.workspaceIds], connectedWorkspaceIds: [...(known.connectedWorkspaceIds ?? []), workspace.id],
            mesh: { ...(known.mesh.state === "listed" || row.mesh.state === "asking" ? known.mesh : row.mesh), ...(known.mesh.offers || row.mesh.offers ? { offers: { ...known.mesh.offers, ...row.mesh.offers } } : {}),
              ...(known.mesh.descriptions || row.mesh.descriptions ? { descriptions: { ...known.mesh.descriptions, ...row.mesh.descriptions } } : {}) } });
          else hosts.set(row.id, row);
        }
      }
      for (const device of mine.devices) {
        if (device.kind !== "host" || hosts.has(device.key)) continue;
        hosts.set(device.key, {
          id: device.key, ownerId: mine.person, ownerName: mine.name ?? shortId(mine.person), name: device.name, createdAt: "", revokedAt: null, online: false, models: [], workspaceIds: [], connectedWorkspaceIds: [],
          capabilities: { platform: "", sandbox: false, productionShell: false }, role: "owner", mesh: { state: device.address ? "unasked" : "unaddressed", creates: false },
        });
      }
      return { connectors: await withSettings([...hosts.values()], true) };
    },
    "GET /api/connectors/:host/extensions": async ({ params }) => {
      const host = await ownHost(params.host);
      const report = hostReport(await describedHost(host));
      const found = await Promise.all((await workspaces()).map(async workspace => {
        const listed = workspace.personal ? undefined : (await client.hosts(workspace.id).catch(() => [])).find(item => item.device === host.device);
        if (!workspace.personal && !listed) return undefined;
        const held = await state(workspace.id).catch(() => undefined);
        if (!held) return undefined;
        const extensions = workspaceExtensions(held.state).filter(item => item.enabled && hostRunsExtension(item.source)).map(item => ({
          source: item.source,
          availability: extensionAvailability(item.source, report?.installed ?? [], { ...(item.integrity ? { integrity: item.integrity } : {}), autoCache: report?.autoCache === true }),
        }));
        return { id: workspace.id, name: workspace.name, shared: listed?.offer === "accepted", extensions: report ? extensions : [] };
      }));
      return {
        role: "owner", automaticTools: false, requests: [], fixed: true, workspaces: found.filter(item => item !== undefined),
        ...(report ? { report, reportedAt: new Date(now()).toISOString(), autoCache: report.autoCache === true, ...(report.autoCacheRefused ? { hostAutoCacheRefused: true } : {}) } : {}),
      };
    },
    "POST /api/connectors/:host/extensions/requests": async ({ params, body }) => {
      const host = await ownHost(params.host);
      if ((body.action !== "install" && body.action !== "remove") || typeof body.source !== "string" || !body.source || body.source.length > 1000) {
        throw invalid("An extension is installed or removed by its source.");
      }
      const said = await ownAsk(host, "host-extension", { action: body.action, source: body.source }, INSTALL_MS);
      described.delete(host.device);
      const report = hostReport(said);
      return { done: true, ...(report ? { report } : {}) };
    },
    "PATCH /api/connectors/:host/config": async ({ params, body }) => {
      const host = await ownHost(params.host);
      const said = await ownAsk(host, "host-config", body);
      described.delete(host.device);
      return { config: said.config };
    },
    "PATCH /api/connectors/:host/models": async ({ params, body }) => {
      const host = await ownHost(params.host);
      const said = await ownAsk(host, "host-model", body);
      described.delete(host.device);
      return { models: said.models, disabledModels: said.disabledModels };
    },
    "PUT /api/connectors/:host/host-grants/:workspace": async ({ params, body }) => {
      if (Object.keys(body).some(name => !["userId", "level", "hostSessions", "expiresAt"].includes(name)) || (body.level !== undefined && body.level !== "auto")) throw invalid("A grant takes a member, whether it lets them start sessions on the host, and when it ends.");
      const host = await ownHost(params.host);
      const held = await state(params.workspace!);
      const said = await ownAsk(host, "host-grant", { workspace: held.id, ...(body.userId === undefined || body.userId === null ? {} : { person: body.userId }),
        ...(body.hostSessions === true ? { hostSessions: true } : {}), ...(body.expiresAt === undefined || body.expiresAt === null ? {} : { expiresAt: body.expiresAt }) });
      described.delete(host.device);
      return { grants: said.grants };
    },
    "DELETE /api/connectors/:host/host-grants/:workspace": async ({ params, query }) => {
      const host = await ownHost(params.host);
      const held = await state(params.workspace!);
      const said = await ownAsk(host, "host-grant-remove", { workspace: held.id, ...(query.get("userId") ? { person: query.get("userId") } : {}) });
      described.delete(host.device);
      return { grants: said.grants };
    },
    "GET /api/connectors/:host/directories": async ({ params, query }) => ({ directories: (await ownAsk(await ownHost(params.host), "host-directories", { path: query.get("path") || "~" })).listing }),
    "GET /api/connectors/:host/former-sessions": async ({ params }) => {
      const said = await ownAsk(await ownHost(params.host), "former-sessions", undefined, Math.max(askMs, DESCRIBE_MS * 6));
      return { sessions: formerSessions(said.sessions), more: typeof said.more === "number" && Number.isSafeInteger(said.more) && said.more > 0 ? said.more : 0,
        directory: typeof said.directory === "string" ? said.directory : "" };
    },
    "GET /api/connectors/:host/agent-activity": async ({ params }) => {
      const host = await ownHost(params.host);
      const said = await ownAsk(host, "agent-activity").catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 400 && error.message === "Invalid mesh request") {
          throw new ApiError(409, "connector_update_required", `${host.name} runs a connector that doesn't list what agents did there yet: update it with npx pikibun@latest connect.`);
        }
        throw error;
      });
      return { activity: parseAgentActivities(said.activity) };
    },
    "POST /api/connectors/:host/former-sessions": async ({ params, body }) => {
      const host = await ownHost(params.host);
      const choice = parseFormerChoice({ workspace: (await state(text(body.workspaceId, "A workspace", 128))).id, sessions: body.sessionIds });
      if (!choice) throw invalid("Choose a workspace, and 1 to 50 sessions to bring into it.");
      const said = await ownAsk(host, "former-bring", choice, MOVE_MS);
      return { workspaceId: typeof said.workspace === "string" ? said.workspace : choice.workspace, name: typeof said.name === "string" ? said.name : "", sessions: formerSessions(said.sessions) };
    },
    "PATCH /api/connectors/:host": async ({ params, body }) => {
      const mine = await identity();
      if (!mine.devices.some(device => device.key === params.host && device.kind === "host")) throw new ApiError(403, "refused", "A host is renamed and described by its own person: it is one of their devices.");
      if (!Object.keys(body).length || Object.keys(body).some(item => item !== "name" && item !== "description")) throw invalid("Only a host's name and description are changed here.");
      const { description } = body;
      if (description !== undefined && description !== null && typeof description !== "string") throw invalid("A host's description is text, or null for none.");
      const name = body.name === undefined ? undefined : text(body.name, "A name", 120).replace(/[\x00-\x1f\x7f]+/g, " ").trim();
      if (name !== undefined && name.length > 100) throw invalid("A host's name is at most 100 characters.");
      if (description !== undefined) await client.describeHost(key(params.host, "A host"), description);
      if (name !== undefined) await client.nameDevice(key(params.host, "A host"), name);
      return { ok: true };
    },
    "DELETE /api/connectors/:host": async ({ params }) => {
      const mine = await identity();
      if (!mine.devices.some(device => device.key === params.host && device.kind === "host")) throw new ApiError(403, "refused", "A host is removed by its own person: it is one of their devices.");
      return { told: await client.removeDevice(key(params.host, "A host")) };
    },
    "PUT /api/connectors/:host/shares/:workspace": async ({ params }) => {
      const held = await state(params.workspace!);
      const shared = await client.shareHost(held.id, key(params.host, "A host"), true);
      forget(held.id);
      return { shared: { offered: shared.offered, accepted: shared.accepted } };
    },
    "DELETE /api/connectors/:host/shares/:workspace": async ({ params }) => {
      const held = await state(params.workspace!);
      await client.shareHost(held.id, key(params.host, "A host"), false);
      forget(held.id);
      return { shared: { offered: false, accepted: false } };
    },
    "GET /api/workspaces/:workspace/repositories": async ({ params }) => {
      const held = await state(params.workspace!);
      const repositories = (await client.repositories(held.id)).map(repository => repositoryRow(held.id, repository));
      return { repositories, required: false, sources: repositories.length };
    },
    "POST /api/workspaces/:workspace/repositories": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const provider = body.provider === undefined ? undefined : body.provider;
      if (provider !== undefined && !(gitProviders as readonly unknown[]).includes(provider)) throw invalid(`A provider is one of ${gitProviders.join(", ")}.`);
      const named = typeof body.address === "string" ? repositoryFromAddress(body.address, provider as GitProvider | undefined)
        : typeof body.host === "string" && typeof body.fullName === "string" && provider !== undefined ? { provider: provider as GitProvider, host: body.host, fullName: body.fullName } : undefined;
      if (!named) throw invalid("A repository is added by its HTTPS address, such as https://github.com/owner/name.");
      if (body.ref !== undefined && typeof body.ref !== "string") throw invalid("A repository is read at a branch or a tag.");
      const added = await client.addRepository(held.id, { ...named, ...(typeof body.ref === "string" && body.ref ? { ref: body.ref } : {}), ...(body.lfs === true ? { lfs: true as const } : {}) });
      return { repository: repositoryRow(held.id, added.repository), told: { peers: added.peers, reached: added.reached } };
    },
    "DELETE /api/workspaces/:workspace/repositories/:repository": async ({ params }) => {
      const held = await state(params.workspace!);
      return { told: await client.removeRepository(held.id, params.repository!) };
    },
    "PUT /api/workspaces/:workspace/repositories/:repository/lfs": async ({ params, body }) => {
      const held = await state(params.workspace!);
      if (typeof body.enabled !== "boolean") throw invalid("Git LFS is on or off.");
      const changed = await client.changeRepository(held.id, params.repository!, { lfs: body.enabled });
      return { repository: repositoryRow(held.id, changed.repository) };
    },
    "PUT /api/workspaces/:workspace/repositories/:repository/push-policy": async ({ params, body }) => {
      const held = await state(params.workspace!);
      if (typeof body.forbidDefaultBranch !== "boolean") throw invalid("Pushes to the default branch are allowed or forbidden.");
      const changed = await client.changeRepository(held.id, params.repository!, { forbidDefaultBranch: body.forbidDefaultBranch });
      return { repository: repositoryRow(held.id, changed.repository) };
    },
    "GET /api/workspaces/:workspace/github-reach": async ({ params }) => {
      const held = await state(params.workspace!);
      return { settings: { anyRepository: await client.githubReach(held.id) } };
    },
    "PUT /api/workspaces/:workspace/github-reach": async ({ params, body }) => {
      const held = await state(params.workspace!);
      if (typeof body.anyRepository !== "boolean") throw invalid("Your GitHub reach is on or off.");
      await client.setGithubReach(held.id, body.anyRepository);
      return { settings: { anyRepository: await client.githubReach(held.id) } };
    },
    "GET /api/sessions/:session/pull-request": async ({ params }) => act(params.session!, "pull-request"),
    ...Object.fromEntries((["GET", "PUT", "DELETE"] as const).map(method => [`${method} /api/sessions/:session/link`, async ({ params }: { params: Record<string, string | undefined> }) => {
      const at = await locate(params.session!);
      const said = await act(params.session!, "link", { op: method === "GET" ? "get" : method === "PUT" ? "create" : "revoke" }) as { link?: { secret: string; createdAt: string } | null; excerpts?: unknown };
      const link = said.link ? { url: shareUrl({ address: at.address, session: at.session, secret: said.link.secret }), createdAt: said.link.createdAt } : null;
      if (method !== "GET") return { link };
      const excerpts = (Array.isArray(said.excerpts) ? said.excerpts as { id?: unknown; secret?: unknown; createdAt?: unknown; messages?: unknown }[] : [])
        .filter(item => typeof item.id === "string" && typeof item.secret === "string" && typeof item.createdAt === "string" && typeof item.messages === "number")
        .map(item => ({ id: item.id as string, url: shareUrl({ address: at.address, session: at.session, secret: item.secret as string }), createdAt: item.createdAt as string, messages: item.messages as number }));
      return { link, excerpts };
    }])),
    "POST /api/sessions/:session/link/excerpts": async ({ params, body }) => {
      const entries = excerptRequest(body.entries);
      if (!entries) throw invalid(`Choose from 1 to ${excerptLimits.messages} messages to share, each once.`);
      const at = await locate(params.session!);
      const said = await act(params.session!, "link", { op: "excerpt", entries }) as { excerpt?: { id: string; secret: string; createdAt: string; messages: number } };
      if (!said.excerpt) throw new ApiError(502, "host_unreachable", "The session's host gave no link.");
      const { secret, ...excerpt } = said.excerpt;
      return { excerpt: { ...excerpt, url: shareUrl({ address: at.address, session: at.session, secret }) } };
    },
    "DELETE /api/sessions/:session/link/excerpts/:excerpt": async ({ params }) => act(params.session!, "link", { op: "unexcerpt", id: params.excerpt! }),
    "GET /api/shared": async ({ query }) => shareAsk(query.get("token"), "session"),
    "GET /api/shared/view": async ({ query }) => shareAsk(query.get("token"), "view"),
    "GET /api/workspaces/:workspace/memory": async ({ params }) => {
      const held = await state(params.workspace!);
      const store = workspaceMemoryStore(held.state.settings);
      if (store.kind !== "database") {
        return { memory: { instructions: "", memory: "", revision: 0, updatedBy: null, updatedAt: null }, notes: [], pendingNotes: 0,
          enabled: extensionSwitchOn("piki:memory", workspaceExtensions(held.state)), admin: await manages(held.state), repository: memoryPlace(store) };
      }
      if (!await client.databaseHome(held.id)) {
        return { memory: { instructions: "", memory: "", revision: 0, updatedBy: null, updatedAt: null }, notes: [], pendingNotes: 0, enabled: false,
          admin: await manages(held.state), database: false };
      }
      return databaseAsk(held.id, "memory");
    },
    "PUT /api/workspaces/:workspace/memory": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const store = workspaceMemoryStore(held.state.settings);
      if (store.kind !== "database") throw new ApiError(409, "refused", keptElsewhere(store));
      return (await databaseAsk(held.id, "memory-update", body)).view;
    },
    "POST /api/workspaces/:workspace/memory/notes": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const store = workspaceMemoryStore(held.state.settings);
      if (store.kind !== "database") throw new ApiError(409, "refused", keptElsewhere(store));
      return (await databaseAsk(held.id, "memory-resolve", body)).view;
    },
    "GET /api/workspaces/:workspace/auto-mode": async ({ params }) => {
      const held = await state(params.workspace!);
      return { enabled: extensionSwitchOn(AUTO_MODE_SOURCE, workspaceExtensions(held.state)) };
    },
    "GET /api/workspaces/:workspace/auto-mode/models": async ({ params }) => {
      const held = await state(params.workspace!);
      return { settings: { selected: await client.autoModels(held.id), workspace: autoModeModels(workspaceExtensions(held.state)) ?? null } };
    },
    "PUT /api/workspaces/:workspace/auto-mode/models": async ({ params, body }) => {
      const held = await state(params.workspace!);
      if (body.models !== null && (!Array.isArray(body.models) || body.models.some(item => typeof item !== "string"))) throw invalid("Auto's models are a list of models, or null for every model.");
      await client.setAutoModels(held.id, body.models as string[] | null);
      return { settings: { selected: await client.autoModels(held.id), workspace: autoModeModels(workspaceExtensions(held.state)) ?? null } };
    },
    "GET /api/workspaces/:workspace/schedules": async ({ params }) => {
      const held = await state(params.workspace!);
      const person = (await identity()).person;
      const admin = await manages(held.state);
      const models: ScheduleModelChoice[] = [];
      for (const found of await asked(held.id, true).catch(() => [])) {
        if (!found.creates) continue;
        for (const model of found.models) {
          models.push({ id: `${found.host.device}/${model.provider}/${model.modelId}`, name: model.name, provider: model.provider, modelId: model.modelId,
            ...(model.thinkingLevels ? { thinkingLevels: [...model.thinkingLevels] } : {}), host: found.host.device, ...(found.host.yours ? {} : { foreignHost: true }) });
        }
      }
      const home = await client.databaseHome(held.id);
      const rows = home ? ((await databaseAsk(held.id, "schedules")).schedules as WorkspaceScheduleRow[] | undefined) ?? [] : [];
      const names = new Map((await client.members(held.id).catch(() => [])).map(member => [member.person, member.name]));
      const schedules: Schedule[] = rows.map(row => ({
        id: row.id, workspaceId: held.id, sessionId: null, ownerId: row.owner, ...(names.get(row.owner) ? { ownerName: names.get(row.owner)! } : {}), name: row.name, cron: row.cron,
        timeZone: row.timeZone, content: row.content, access: row.access, runIn: "child", oneShot: row.oneShot, modelId: `${row.host}/${row.model.provider}/${row.model.modelId}`,
        ...(row.thinkingLevel ? { thinkingLevel: row.thinkingLevel } : {}), enabled: row.enabled, nextRunAt: row.nextRunAt, lastRunAt: row.lastRunAt, lastSubmissionId: null,
        lastSessionId: row.lastSessionId, lastError: row.lastError, createdBy: row.owner, createdAt: row.createdAt, updatedAt: row.updatedAt, canManage: admin || row.owner === person,
      }));
      return { schedules, canCreate: Boolean(home) && startsSessions(held.state, person), admin, models };
    },
    "POST /api/workspaces/:workspace/schedules": async ({ params, body }) => {
      const held = await state(params.workspace!);
      return { schedule: (await databaseAsk(held.id, "schedule-put", { change: scheduleChange(body) })).schedule };
    },
    "PATCH /api/workspaces/:workspace/schedules/:schedule": async ({ params, body }) => {
      const held = await state(params.workspace!);
      return { schedule: (await databaseAsk(held.id, "schedule-put", { id: params.schedule, change: scheduleChange(body) })).schedule };
    },
    "DELETE /api/workspaces/:workspace/schedules/:schedule": async ({ params }) => {
      const held = await state(params.workspace!);
      return databaseAsk(held.id, "schedule-remove", { id: params.schedule });
    },
    "POST /api/workspaces/:workspace/schedules/:schedule/run": async ({ params }) => {
      const held = await state(params.workspace!);
      const ran = (await databaseAsk(held.id, "schedule-run", { id: params.schedule })).schedule as WorkspaceScheduleRow | undefined;
      if (ran?.lastError) throw new ApiError(502, "refused", ran.lastError);
      return { submissionId: "", ...(ran?.lastSessionId ? { startedSessionId: ran.lastSessionId } : {}) };
    },
    "GET /api/workspaces/:workspace/database-home": async ({ params }) => {
      const held = await state(params.workspace!);
      const home = await client.databaseHome(held.id);
      const hosts = await client.hosts(held.id);
      const offers = (await client.offers(held.id)).flatMap(offer => {
        const device = offeredDatabase(offer);
        return device ? [{ device, offer }] : [];
      });
      const row = (device: string) => {
        const found = hosts.find(host => host.device === device);
        const offer = offers.find(item => item.device === device);
        return { device, name: found?.name ?? device.slice(0, 8), owner: found?.owner ?? "A member", offered: offer !== undefined, ...(offer?.offer.answer === "accepted" ? { accepted: true } : {}) };
      };
      return {
        home: home ? { device: home.device, name: row(home.device).name, owner: row(home.device).owner } : null,
        offered: offers.map(item => row(item.device)), mine: hosts.filter(host => host.yours).map(host => row(host.device)),
        admin: await manages(held.state),
      };
    },
    "PUT /api/workspaces/:workspace/database-home": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const offer = body.offer as { device?: unknown; offered?: unknown } | undefined;
      if (offer) {
        if (typeof offer.device !== "string" || typeof offer.offered !== "boolean") throw invalid("An offer names one of your hosts, and whether it is offered.");
        await client.offerDatabase(held.id, key(offer.device, "A host"), offer.offered);
      } else if (body.home === null || typeof body.home === "string") {
        if (!await manages(held.state)) throw new ApiError(403, "refused", "Only the workspace's owners and admins choose which host keeps its database.");
        await client.chooseDatabaseHome(held.id, body.home === null ? null : key(body.home as string, "A host"));
      } else throw invalid("Offer a host, or choose the one that keeps the database.");
      forget(held.id);
      return { ok: true };
    },
    "GET /api/workspaces/:workspace/network-policy": async ({ params }) => {
      const held = await state(params.workspace!);
      return { policy: await client.network(held.id), packageRegistryDomains };
    },
    "PUT /api/workspaces/:workspace/network-policy": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const set = await client.setNetwork(held.id, body);
      return { policy: set.policy, packageRegistryDomains };
    },
    ...Object.fromEntries(sessionSettingNames.flatMap(name => {
      const limits = name === "attachments" ? { limits: { min: fileUploadLimits.minBytes, max: fileUploadLimits.maxBytes } } : {};
      return [
        [`GET /api/workspaces/:workspace/${name}`, async ({ params }: Asked) => ({ settings: await client.sessionSetting((await state(params.workspace!)).id, name), ...limits })],
        [`PUT /api/workspaces/:workspace/${name}`, async ({ params, body }: Asked) => ({ settings: (await client.setSessionSetting((await state(params.workspace!)).id, name, body)).settings, ...limits })],
      ];
    })),
    "GET /api/workspaces/:workspace/offers": async ({ params }) => {
      const held = await state(params.workspace!);
      const { person } = await identity();
      const named = new Map((await client.members(held.id)).map(member => [member.person, member.name ?? shortId(member.person)]));
      const hosts = new Map((await client.hosts(held.id)).map(host => [host.device, host]));
      const offers: MeshOffer[] = held.state.offers.filter(offer => !offeredExtension(offer) && !offeredBundle(offer) && !offeredMcp(offer) && !offeredSource(offer)).map(offer => {
        const device = offeredHost(offer);
        const host = device ? hosts.get(device) : undefined;
        const lent = offeredCredential(offer);
        return {
          id: offer.id, name: offer.name, kind: device ? "host" : lent ? "credential" : "other", memberId: offer.member, memberName: named.get(offer.member) ?? shortId(offer.member), state: offer.answer ?? "offered",
          ...(offer.by ? { byName: named.get(offer.by) ?? shortId(offer.by) } : {}), mine: offer.member === person,
          ...(device ? { host: { id: device, name: host?.person === offer.member ? host.name : shortId(device) } } : {}),
          ...(lent ? { credential: { host: lent.host, account: lent.account, writes: lent.writes, ...(lent.repositories ? { repositories: lent.repositories } : {}) } } : {}), value: offer.value,
        };
      });
      return { offers, answers: managesOffers(held.state, person) };
    },
    "PUT /api/workspaces/:workspace/offers/:offer": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const answer = body.answer;
      if (answer !== null && answer !== "accepted" && answer !== "disabled" && answer !== "disallowed") throw invalid("An offer is accepted, disabled or disallowed.");
      const told = await client.answerOffer(held.id, key(params.offer, "An offer"), answer);
      forget(held.id);
      return { told };
    },
    "GET /api/workspaces/:workspace/connectors": async ({ params }) => {
      describeOwnHosts();
      const held = await state(params.workspace!);
      return { connectors: await withSettings((await askedQuickly(held.id, { active: true, asking: true })).map(found => hostRow(found, held.id)), false) };
    },
    "PUT /api/workspaces/:workspace/connectors/:host/description": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const fields = Object.keys(body);
      if (fields.length !== 1 || (typeof body.accept !== "string" && typeof body.text !== "string")) throw invalid("Accept the owner's description as it reads, or give the workspace's own.");
      return { told: await client.answerDescription(held.id, key(params.host, "A host"), typeof body.accept === "string" ? { accept: body.accept } : { text: body.text as string }) };
    },
    "DELETE /api/workspaces/:workspace/connectors/:host/description": async ({ params }) => {
      const held = await state(params.workspace!);
      return { told: await client.answerDescription(held.id, key(params.host, "A host"), null) };
    },
    "GET /api/workspaces/:workspace/models": async ({ params }) => {
      const held = await state(params.workspace!);
      const models: ModelDefinition[] = [];
      const asking: string[] = [];
      for (const found of await askedQuickly(held.id, { active: true, asking: true })) {
        if (found.state === "asking") asking.push(found.host.device);
        if (!found.creates) continue;
        for (const model of found.models) {
          models.push({ id: `${found.host.device}/${model.provider}/${model.modelId}`, workspaceId: held.id, name: model.name, provider: model.provider, modelId: model.modelId,
            connectorId: found.host.device, connectorOwnerId: found.host.person });
        }
      }
      return { models, ...(asking.length ? { asking } : {}) };
    },
    "GET /api/sessions": async ({ query }) => {
      const asked = (query.get("archived") ?? "").split(",").filter(Boolean);
      const listed = await workspaces();
      const all = await Promise.all(listed.map(workspace => sessionsOf(workspace.id, asked.includes("all") || asked.includes(workspace.id))
        .catch(() => ({ sessions: [] as SessionRecord[], archived: 0 }))));
      return { sessions: all.flatMap(found => found.sessions), archived: Object.fromEntries(listed.map((workspace, index) => [workspace.id, all[index]!.archived])) };
    },
    "POST /api/sessions": async ({ body }) => {
      const held = await state(text(body.workspaceId, "The workspace", 64));
      const model = MODEL_NAME.exec(text(body.modelId, "The model", 400));
      if (!model) throw invalid("A model is named by its host, its provider and its ID.");
      const repositories = body.repositories === undefined ? [] : parseStartRepositories(body.repositories);
      if (!repositories) throw invalid("A new session's repositories are the workspace's, each named by its ID, with a branch, tag or commit where one is wanted.");
      if (body.parentSessionId !== undefined) throw new ApiError(501, "waits", "A session of the mesh has no session it was started under: nothing starts one for another yet.");
      const onHost = body.hostEnvironment === true;
      if (body.hostDirectory !== undefined && (!onHost || typeof body.hostDirectory !== "string" || !validHostDirectory(body.hostDirectory))) throw invalid(`A session's folder is ${hostDirectoryRule}, of a session that runs directly on its host.`);
      const host = (await client.hosts(held.id)).find(item => item.device === model[1]);
      if (!host?.address) throw new ApiError(502, "host_unreachable", "That host hasn't said where it is reached.");
      const title = (typeof body.title === "string" ? body.title.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 200) : "") || "New session";
      let agent: NamedAgent | undefined;
      if (body.agent !== undefined) {
        const found = typeof body.agent === "string" ? await namedWorkspaceAgent(held.state.settings, body.agent) : undefined;
        if (!found) throw new ApiError(404, "not_found", "This workspace has no such agent.");
        agent = { name: found.name, digest: found.digest };
        await agentTaken(held, host, agent.name);
      }
      const address = host.address;
      const session = newSessionId();
      const start = () => client.start(address, { workspace: held.id, session, title, model: { provider: model[2]!, modelId: model[3]! },
        ...(onHost ? { onHost: true as const } : {}), ...(onHost && typeof body.hostDirectory === "string" ? { directory: body.hostDirectory } : {}),
        ...(body.generateTitle === true ? { name: true as const } : {}), ...(repositories.length ? { repositories } : {}), ...(agent ? { agent } : {}) });
      const summary = await start().catch(async (error: unknown) => {
        if (!agent || !(error instanceof MeshError) || error.status !== 409) throw error;
        await client.logs.announce([held.id]);
        await new Promise(resolve => { setTimeout(resolve, AGENT_HEARD_MS); });
        return start();
      });
      forget(held.id);
      const { person } = await identity();
      const names = new Map((await client.members(held.id)).flatMap(member => (member.name ? [[member.person, member.name] as const] : [])));
      return { session: record(summary, { host, state: "listed", sessions: [summary], creates: true, models: [] }, held.state, person, names) };
    },
    "POST /api/sessions/:session/fork": async ({ params, body }) => {
      if (Object.keys(body).some(key => key !== "entryId" && key !== "title")) throw invalid("A fork takes the entry it is made at and, with it, a title.");
      const entry = text(body.entryId, "The entry", 64);
      const at = await locate(params.session!);
      const { person } = await identity();
      for (const workspace of await workspaces()) {
        if (!(await client.hosts(workspace.id)).some(item => item.device === at.host.device)) continue;
        const answer = await listingOf(person, at.address, at.host.device, workspace.id, false).catch((error: unknown) => {
          if (error instanceof MeshError && error.status === 404) return undefined;
          throw error;
        });
        const source = answer?.sessions.find(item => item.id === at.session);
        if (!answer || !source) continue;
        const title = (typeof body.title === "string" ? body.title.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 200) : "") || source.title;
        const summary = await client.start(at.address, { workspace: answer.workspace, title, model: source.model, fork: { session: at.session, entry } });
        forget(answer.workspace);
        const held = await state(answer.workspace);
        const names = new Map((await client.members(held.id)).flatMap(member => (member.name ? [[member.person, member.name] as const] : [])));
        return { session: record(startedAs(summary, source.agent), { host: at.host, state: "listed", sessions: [summary], creates: true, models: [] }, held.state, person, names) };
      }
      throw new ApiError(404, "not_found", "This host has no such session for you to fork.");
    },
    "POST /api/sessions/:session/migrate": async ({ params, body }) => {
      const model = MODEL_NAME.exec(text(body.modelId, "The model", 400));
      if (!model) throw invalid("A model is named by its host, its provider and its ID.");
      const source = await listed(params.session!);
      const held = await state(source.workspace);
      const target = (await client.hosts(held.id)).find(item => item.device === model[1]);
      if (!target?.address) throw new ApiError(502, "host_unreachable", "That host hasn't said where it is reached.");
      if (target.device === source.at.host.device) throw invalid("That session is on that host already.");
      if (source.summary.agent) await agentTaken(held, target, source.summary.agent);
      const from = parcelOf(await slowly(source.at, "handover", { to: target.device, ...(body.conversationOnly === true ? { conversationOnly: true } : {}) }));
      const summary = await client.start(target.address, { workspace: held.id, title: titled(body.title) || source.summary.title, model: { provider: model[2]!, modelId: model[3]! }, from }, { timeoutMs: MOVE_MS });
      const session = await made(startedAs(summary, source.summary.agent), target, held);
      return { session, migration: { id: from.parcel, status: "completed", sourceSessionId: params.session, targetSessionId: session.id, sourceConnectorId: source.at.host.device, targetConnectorId: target.device } };
    },
    "GET /api/sessions/:session/migrations": async ({ params }) => {
      await locate(params.session!);
      return { migrations: [] };
    },
    "GET /api/sessions/:session/backups": async ({ params }) => {
      const at = await locate(params.session!);
      const kept = await keptBackups();
      const backups = kept.found.filter(item => item.backup.sessionId === at.session && item.backup.from === at.host.device).map(item => backupRow(item.backup, params.session!, item.host))
        .sort((left, right) => (left.createdAt < right.createdAt ? 1 : left.createdAt > right.createdAt ? -1 : 0));
      return { backups, enabled: kept.reached > 0, conversationOnlySupported: true };
    },
    "POST /api/sessions/:session/backup": async ({ params, body }) => {
      if (Object.keys(body).some(key => key !== "conversationOnly") || (body.conversationOnly !== undefined && typeof body.conversationOnly !== "boolean")) throw invalid("A backup is whole, or of the conversation only.");
      const at = await locate(params.session!);
      const only = body.conversationOnly === true ? { conversationOnly: true } : {};
      const hosts = (await client.ownHosts()).filter(item => item.address);
      const here = hosts.find(item => item.device === at.host.device);
      if (here) return { backup: backupRow(keptBackup((await slowly(at, "backup", only)).backup, here.name), params.session!, here) };
      const chosen = hosts.find(item => item.trusted) ?? hosts[0];
      if (!chosen) throw new ApiError(409, "no_host", "A backup is kept by one of your own hosts, and none of them has said where it is reached. Start one, or enrol one with pikibun mesh enrol.");
      const from = parcelOf(await slowly(at, "backup", { to: chosen.device, ...only }));
      return { backup: backupRow(keptBackup((await ownAsk(chosen, "backup-take", from, MOVE_MS)).backup, chosen.name), params.session!, chosen) };
    },
    "POST /api/sessions/:session/backups/:backup/restore": async ({ params, body }) => {
      const source = await listed(params.session!);
      const kept = (await keptBackups()).found.find(item => item.backup.id === params.backup);
      if (!kept) throw new ApiError(404, "not_found", "None of your hosts that are up keeps that backup.");
      const held = await state(source.workspace);
      const model = body.modelId === undefined ? undefined : MODEL_NAME.exec(text(body.modelId, "The model", 400));
      if (body.modelId !== undefined && !model) throw invalid("A model is named by its host, its provider and its ID.");
      const target = model ? (await client.hosts(held.id)).find(item => item.device === model[1]) : source.at.host;
      if (!target?.address) throw new ApiError(502, "host_unreachable", "That host hasn't said where it is reached.");
      if (source.summary.agent) await agentTaken(held, target, source.summary.agent);
      const from = parcelOf(await ownAsk(kept.host, "backup-hand", { id: kept.backup.id, to: target.device }, MOVE_MS));
      const summary = await client.start(target.address, { workspace: held.id, title: titled(body.title) || source.summary.title, model: model ? { provider: model[2]!, modelId: model[3]! } : source.summary.model, from },
        { timeoutMs: MOVE_MS });
      const session = await made(startedAs(summary, source.summary.agent), target, held);
      return { session, restore: { status: "completed", sourceSessionId: params.session, backupId: kept.backup.id, targetSessionId: session.id } };
    },
    "GET /api/sessions/:session/export": async ({ params }) => {
      const at = await locate(params.session!);
      const made = checkSessionExport(await slowly(at, "export", undefined), at.session);
      if (!made) throw new ApiError(502, "invalid_answer", "The session's host answered with something that isn't its export.");
      return { export: made, name: sessionExportName(at.session) };
    },
    "GET /api/workspaces/:workspace/export": async ({ params }) => {
      const held = await state(params.workspace!);
      const hosts: ExportedHost[] = (await asked(held.id, false)).map(found => ({
        device: found.host.device, name: found.host.name, person: found.host.person, state: found.state === "asking" ? "unreachable" : found.state, ...(found.error ? { said: found.error.message } : {}), sessions: found.sessions,
      }));
      const made = await workspaceExport(client.logs, held.id, hosts, now());
      return { export: made, name: workspaceExportName(made.workspace.name, held.id) };
    },
    "GET /api/sessions/:session/schedules": async ({ params }) => {
      const at = await locate(params.session!);
      const said = await act(params.session!, "schedules");
      return {
        schedules: (Array.isArray(said.schedules) ? said.schedules as Schedule[] : []).map(schedule => namedSchedule(schedule, at.host.device)), canManage: said.canManage === true, canCreate: said.canCreate === true,
        models: (Array.isArray(said.models) ? said.models as ScheduleModelChoice[] : []).map(model => ({ ...model, id: `${at.host.device}/${model.id}`, host: at.host.device })), childModels: said.childModels === true,
      };
    },
    "POST /api/sessions/:session/schedules": async ({ params, body }) => {
      const at = await locate(params.session!);
      return { schedule: namedSchedule((await act(params.session!, "schedule", { op: "create", fields: scheduleFields(body, at.host.device) })).schedule as Schedule, at.host.device) };
    },
    "PATCH /api/sessions/:session/schedules/:schedule": async ({ params, body }) => {
      const at = await locate(params.session!);
      return { schedule: namedSchedule((await act(params.session!, "schedule", { op: "update", id: params.schedule, fields: scheduleFields(body, at.host.device) })).schedule as Schedule, at.host.device) };
    },
    "DELETE /api/sessions/:session/schedules/:schedule": async ({ params }) => ({ deleted: (await act(params.session!, "schedule", { op: "delete", id: params.schedule })).deleted }),
    "POST /api/sessions/:session/schedules/:schedule/run": async ({ params }) => {
      const at = await locate(params.session!);
      const said = await act(params.session!, "schedule", { op: "run", id: params.schedule });
      forget();
      return { submissionId: said.submissionId, ...(typeof said.startedSessionId === "string" ? { startedSessionId: meshSessionName(said.startedSessionId, at.host.device) } : {}) };
    },
    "GET /api/sessions/:session/connections": async ({ params }) => {
      const at = await locate(params.session!);
      const said = await act(params.session!, "connections") as unknown as SessionConnections;
      const named = (id: string) => (parseMeshSessionName(id) ? id : meshSessionName(id, at.host.device));
      const summary = (item: CrossSessionSummary): CrossSessionSummary => ({ ...item, id: named(item.id), ...(item.parentSessionId ? { parentSessionId: named(item.parentSessionId) } : {}) });
      return {
        ...(said.parent ? { parent: summary(said.parent) } : {}), children: (Array.isArray(said.children) ? said.children : []).map(summary),
        messages: (Array.isArray(said.messages) ? said.messages : []).map(message => ({ ...message, originSessionId: named(message.originSessionId), targetSessionId: named(message.targetSessionId) })),
      };
    },
    "GET /api/sessions/:session": async ({ params }) => ({ session: await found(params.session!) }),
    "GET /api/sessions/:session/view": async ({ params, query }) => act(params.session!, "view", { ...(query.get("since") ? { since: query.get("since") } : {}), ...(query.get("brief") === "1" ? { brief: true } : {}) }),
    "GET /api/sessions/:session/entries": async ({ params, query }) => act(params.session!, "entries", {
      conversation: query.get("conversation") ?? "", before: query.get("before") ?? "", limit: Number(query.get("limit") ?? 50), ...(query.get("brief") === "1" ? { brief: true } : {}),
    }),
    "POST /api/sessions/:session/submit": async ({ params, body }) => act(params.session!, "submit", body),
    "POST /api/sessions/:session/ask": async ({ params, body }) => act(params.session!, "ask", body),
    "POST /api/sessions/:session/stop": async ({ params }) => ({ stopped: await act(params.session!, "stop", {}) }),
    "POST /api/sessions/:session/withdraw": async ({ params, body }) => act(params.session!, "withdraw", { submissionId: body.submissionId }),
    "POST /api/sessions/:session/revert": async ({ params, body }) => act(params.session!, "revert", { entryId: body.entryId }),
    "POST /api/sessions/:session/restart": async ({ params }) => act(params.session!, "restart", {}),
    "GET /api/sessions/:session/files": async ({ params, query }) => act(params.session!, "files", { path: worktreePath(query.get("path")) }),
    "POST /api/sessions/:session/media": async ({ params, body }) => {
      const path = typeof body.path === "string" ? worktreePath(body.path) : ".";
      if (body.download !== undefined && typeof body.download !== "boolean") throw invalid("Expected whether to read the file for a download.");
      if (body.download === true && path === ".") throw invalid("Expected the path of a file in the session worktree.");
      if (body.download === true && body.entry !== undefined) throw invalid("A download reads the file as it is now, not as a transcript entry showed it.");
      const type = path === "." ? undefined : body.download === true ? downloadLinkType(path) : mediaLinkType(path);
      if (!type) throw invalid("Expected the path of an image, a video, a sound or a 3D model (or a file a model names) in the session worktree.");
      if (body.entry !== undefined && (typeof body.entry !== "string" || !body.entry || body.entry.length > MEDIA_ENTRY_LENGTH)) throw invalid("Expected the ID of the transcript entry that shows the file.");
      if (body.fresh !== undefined && typeof body.fresh !== "boolean") throw invalid("Expected whether to read the file again.");
      const key = typeof body.entry === "string" ? `${params.session}\n${body.entry}\n${path}` : undefined;
      const url = await media.take(key, body.fresh === true, () => mediaFile(params.session!, path, type.mimeType));
      return { media: { url, path, kind: type.kind, mimeType: type.mimeType } };
    },
    "POST /api/sessions/:session/media/release": async ({ body }) => {
      if (typeof body.url !== "string" || !body.url) throw invalid("Expected the URL of a file the app holds.");
      media.release(body.url);
      return { ok: true };
    },
    "GET /api/sessions/:session/changes": async ({ params, query }) => act(params.session!, "changes", {
      ...(query.get("directory") !== null ? { directory: query.get("directory") } : {}), ...(query.get("commit") !== null ? { commit: query.get("commit") } : {}),
    }),
    "GET /api/sessions/:session/images": async ({ params, query }) => {
      const index = query.get("index") ?? "";
      const request = entryImageRequest({ entryId: query.get("entry") ?? undefined, index: /^\d{1,3}$/.test(index) ? Number(index) : -1, size: query.get("size") ?? "thumbnail" });
      if (!request) throw invalid("Expected a transcript entry, the index of one of its images, and a size (thumbnail or full).");
      return act(params.session!, "image", request);
    },
    "GET /api/sessions/:session/artifacts": async ({ params, query }) => {
      const version = query.get("version");
      if ((query.get("name") === null) !== (version === null) || (version !== null && !/^\d{1,4}$/.test(version))) throw invalid("Expected an artifact's name and version, or neither to list them.");
      const answer = await act(params.session!, "artifacts", version === null ? {} : { name: query.get("name"), version: Number(version) });
      if (version === null) {
        const artifacts = checkArtifactList(answer.artifacts);
        if (!artifacts) throw new ApiError(502, "invalid_answer", "The session's host answered with something that isn't a list of artifacts.");
        return { artifacts };
      }
      const artifact = checkArtifact(answer.artifact, { name: query.get("name")!, version: Number(version) });
      if (!artifact) throw new ApiError(502, "invalid_answer", "The session's host answered with something that isn't the artifact asked for.");
      return { artifact };
    },
    "GET /api/sessions/:session/resources": async ({ params }) => act(params.session!, "resources", {}),
    "POST /api/sessions/:session/uploads": async ({ params, body }) => act(params.session!, "upload", body),
    "PATCH /api/sessions/:session": async ({ params, body }) => {
      const keys = Object.keys(body);
      if (keys.length !== 1 || (keys[0] !== "title" && keys[0] !== "toolOutput")) throw invalid("Change the session title or its tool output, one at a time.");
      await act(params.session!, keys[0] === "title" ? "rename" : "output", body);
      forget();
      return { session: await found(params.session!) };
    },
    "POST /api/sessions/:session/archive": async ({ params, body }) => {
      if (body.children !== undefined && typeof body.children !== "boolean") throw invalid("Expected children to be true or false.");
      const name = params.session!;
      const descendants = body.children === true ? await openDescendantsOf(name) : undefined;
      await act(name, "archive", {});
      forget();
      if (!descendants) return { session: await found(name) };
      const children = await archiveDescendants(descendants);
      forget();
      return { session: await found(name), children };
    },
    "POST /api/sessions/:session/unarchive": async ({ params }) => {
      await act(params.session!, "unarchive", {});
      forget();
      return { session: await found(params.session!) };
    },
    "POST /api/sessions/:session/pack": async ({ params }) => {
      await act(params.session!, "pack", {});
      forget();
      return { session: await found(params.session!) };
    },
    "POST /api/sessions/:session/sudo": async ({ params, body }) => act(params.session!, "sudo", body),
    "POST /api/sessions/:session/translate": async ({ params, body }) => {
      const answer = await act(params.session!, "translate", body);
      if (typeof answer.text !== "string" || !answer.text) throw new ApiError(502, "invalid_answer", "The session's host answered with something that isn't a translation.");
      return { text: answer.text };
    },
    "POST /api/sessions/:session/tunnel/stop": async ({ params }) => act(params.session!, "tunnel", { action: "stop" }),
    "GET /api/sessions/:session/audit": async ({ params }) => act(params.session!, "activity", {}),
    "GET /api/sessions/:session/grants": async ({ params }) => grants(params.session!),
    "POST /api/sessions/:session/grants": async ({ params, body }) => {
      const member = key(body.userId, "A member");
      await act(params.session!, "grant", { member, role: body.role });
      return { grant: (await grants(params.session!)).grants.find(grant => grant.userId === member) };
    },
    "DELETE /api/sessions/:session/grants/:person": async ({ params }) => {
      await act(params.session!, "grant", { member: key(params.person, "A member"), role: null });
      return { ok: true };
    },
    "PUT /api/workspaces/order": async ({ body }) => {
      await client.setPreferences({ workspaceOrder: workspaceIds(body.workspaceIds) });
      return { workspaces: await workspaces() };
    },
    "PUT /api/workspaces/:workspace/hidden": async ({ params, body }) => {
      const held = await state(params.workspace!);
      const saved = await preferences();
      const hidden = saved.hidden.filter(id => id !== held.id && id !== params.workspace);
      if (body.hidden === true) hidden.push(held.id);
      await client.setPreferences({ hiddenWorkspaces: workspaceIds(hidden) });
      return { workspaces: await workspaces() };
    },
  };

  const api: Api = async function api<T>(path: string, request: RequestOptions = {}): Promise<T> {
    const method = request.method ?? "GET";
    const at = path.indexOf("?");
    const plain = at < 0 ? path : path.slice(0, at);
    const row = findMeshRow(method, plain);
    if (!row) throw new ApiError(404, "unmapped", `The app asked for something its map of the mesh doesn't have (${method} ${plain}).`);
    if (row.fate === "gone") throw new ApiError(410, "gone", meshRefusal(row));
    if (row.fate === "waits") throw new ApiError(501, "waits", meshRefusal(row));
    const handler = handlers[`${method} ${row.path}`];
    if (!handler) throw new ApiError(501, "unbuilt", `${row.what}: the app doesn't ask the mesh for this yet.`);
    if (request.signal?.aborted) throw new DOMException("The request was given up", "AbortError");
    const body = request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {};
    const params = parameters(row.path, plain);
    if (params.workspace !== undefined && row.path.startsWith("/api/workspaces/:workspace") && (method !== "GET" || WORKSPACE_ONLY.test(row.path))) {
      const me = await client.logs.known();
      if (me && isPersonal(params.workspace, me)) throw new ApiError(409, "personal", "Your personal sessions are in no workspace: there is nothing of a workspace to change. They run on your own hosts, as you, with each host's own settings.");
    }
    try {
      return await handler({ params, query: new URLSearchParams(at < 0 ? "" : path.slice(at + 1)), body }) as T;
    } catch (error) {
      throw refused(error);
    }
  };

  return {
    api,
    onSessions(listener) {
      sessionListeners.add(listener);
      return () => { sessionListeners.delete(listener); };
    },
    onRoom(listener) {
      roomListeners.add(listener);
      return () => { roomListeners.delete(listener); };
    },
    async networkChanged() {
      networkAt = now();
      try { await client.endpoint.networkChanged(); }
      finally {
        networkAt = now();
        networkAsks = asks;
        answers.clear();
        sessionsChanged();
      }
    },
    forget() {
      holder = undefined;
      return forgetSeen();
    },
    async follow(session, shown, followOptions = {}) {
      let at: Located;
      try { at = await locate(session); } catch (error) { throw refused(error); }
      return client.view(at.address, at.session, shown, { ...followOptions, timeoutMs: askMs });
    },
  };
}
