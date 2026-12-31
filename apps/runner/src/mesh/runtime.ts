import { sessionCacheWarmingMode } from "../../../../packages/shared/src/cache-warming.js";
import type { HostConfig } from "../../../../packages/shared/src/host-config.js";
import { modelKey } from "./host-settings.js";
import type { RelayRequest } from "../egress.js";
import type { SessionCacheWarming } from "../../../../packages/shared/src/cache-warming.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { LocalModelSummary } from "../../../../packages/shared/src/connector.js";
import type { SessionsToolRequest, SessionsToolResult } from "../../../../packages/shared/src/cross-session.js";
import type { WorkspaceExtensionsAnswer } from "../../../../packages/shared/src/host-extensions.js";
import { IDENTITY_KEY } from "../../../../packages/shared/src/identity.js";
import { sessionBranchName } from "../../../../packages/shared/src/git-push.js";
import { meshLimits, type MeshModel } from "../../../../packages/shared/src/mesh.js";
import type { ApiAccessKind, ApiCredentialGrant, ApiReach, EgressGrant, GitDirectGrant, GitDirectRequest } from "../../../../packages/shared/src/network.js";
import { OPERATION_ID } from "../../../../packages/shared/src/mesh-log.js";
import {
  retiredToolNames, toolNames, type GitHubCommentRequest, type GitHubIssueRequest, type GitHubIssueResult, type GitHubIssueView, type GitHubMergeRequest, type GitHubMergeResult, type GitHubReadRequest,
  type PushCompleteRequest, type PushCompletionResult, type PushCredential, type PushCredentialRequest,
  type AuthorizationRequest, type AuthorizationResult, type RunnerAction, type StartClone, type RunnerBinding, type RunnerTicket, type ScheduleToolRequest, type ScheduleToolResult, type SessionActivity, type SessionView,
} from "../../../../packages/shared/src/types.js";
import type { LogLine } from "../failure-log.js";
import { RunnerError } from "../protocol.js";
import { runsSandboxed } from "../sandbox-record.js";
import { actOnSession, RunnerService, type SessionAction } from "../server.js";
import type { RunnerConfig } from "../session.js";
import { createModels, type Models } from "@earendil-works/pi-ai/models";
import { parseKeyedProvider } from "../../../../packages/shared/src/model-keys.js";
import type { ModelDefinition } from "../../../../packages/shared/src/types.js";
import { keyedModel, keyedThinkingLevel, withModelKeys, type HostModelKey } from "./model-keys.js";
import { parseSessionAgent, type SessionAgent } from "../../../../packages/shared/src/workspace-agents.js";

const AGENT = "mesh";
const SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const BINDING_BYTES = 4 * 1024 * 1024;

export const meshRunnerDirectory = (mesh: string): string => join(mesh, "runner");

export interface ServerSessions {
  directory: string;
  hold?(session: string): Promise<void>;
  free?(session: string): Promise<void>;
}

export interface ServerMade {
  id: string;
  directory: string;
  home: string;
  binding: RunnerBinding;
}

export interface HostedSession {
  id: string;
  workspace: string;
  owner: string;
  title: string;
  createdAt: string;
  model: { provider: string; modelId: string };
  branch?: string;
  agent?: SessionAgent;
}

export interface SessionAuthority {
  authorize(request: AuthorizationRequest): Promise<AuthorizationResult>;
  crossSessions(session: HostedSession, request: SessionsToolRequest): Promise<SessionsToolResult>;
  schedules(session: HostedSession, request: ScheduleToolRequest): Promise<ScheduleToolResult>;
  brokered(session: HostedSession, route: string, request: Record<string, unknown>): Promise<unknown>;
  ownWords(admission: string, unattended: boolean): Promise<boolean>;
  workspace(log: string): Promise<WorkspaceExtensionsAnswer>;
  egress(session: HostedSession): Promise<EgressGrant>;
  cacheWarming(session: HostedSession): Promise<SessionCacheWarming>;
  gitRelay(session: HostedSession, request: RelayRequest): Promise<Response>;
  gitDirect(session: HostedSession, request: Omit<GitDirectRequest, "sessionId">): Promise<GitDirectGrant>;
  apiCredential(session: HostedSession, host: string, access: ApiAccessKind, reach?: ApiReach): Promise<ApiCredentialGrant>;
  githubRead(session: HostedSession, request: GitHubReadRequest): Promise<GitHubIssueView>;
  githubComment(session: HostedSession, request: GitHubCommentRequest): Promise<{ id: number; url: string }>;
  githubMerge(session: HostedSession, request: GitHubMergeRequest): Promise<GitHubMergeResult>;
  githubIssue(session: HostedSession, request: GitHubIssueRequest): Promise<GitHubIssueResult>;
  pushCredential(session: HostedSession, request: PushCredentialRequest): Promise<PushCredential>;
  pushComplete(session: HostedSession, request: PushCompleteRequest): Promise<PushCompletionResult>;
  activity?(session: HostedSession, activity: SessionActivity): void;
  modelKey?(session: HostedSession, provider: string, modelId: string): Promise<HostModelKey>;
}

export interface SessionStart {
  id: string;
  workspace: string;
  title: string;
  model: { provider: string; modelId: string };
  owner: { person: string; name: string; email: string; gitName?: string; env?: Readonly<Record<string, string>> };
  host: { device: string; person: string };
  onHost?: true;
  directory?: string;
  instructions?: string;
  clones?: StartClone[];
  agent?: SessionAgent;
}

export type RuntimeAction = Extract<SessionAction, "ask" | "submit" | "stop" | "withdraw" | "files" | "changes" | "revert" | "upload" | "image" | "artifacts" | "resources" | "restart" | "sudo" | "tunnel" | "title" | "translate" | "fork" | "backup">
  | "pack" | "unpack";

export interface SessionRuntime {
  sessions(): Promise<HostedSession[]>;
  session(id: string): Promise<HostedSession | undefined>;
  models(): Promise<MeshModel[]>;
  start(start: SessionStart): Promise<HostedSession>;
  act(session: string, action: RuntimeAction, person: string, body: unknown): Promise<unknown>;
  view(session: string): Promise<SessionView>;
  adopt?(made: ServerMade, binding: RunnerBinding): Promise<HostedSession>;
  readonly sandboxes?: boolean;
  sandboxed?(session: string): Promise<boolean | undefined>;
  readonly restores?: boolean;
  restore?(binding: RunnerBinding, source: { session: string; sha256: string; size: number; migration: boolean }, bytes: Uint8Array): Promise<HostedSession>;
  resume?(): Promise<void>;
  close(): Promise<void>;
}

export interface RunnerRuntimeOptions {
  directory: string;
  device: string;
  models: { manifest(): Promise<LocalModelSummary[]>; resolve: NonNullable<RunnerConfig["resolveModels"]>; compaction?: RunnerConfig["compaction"]; catalog?: Models };
  runner?: Pick<RunnerConfig, "allowFaux" | "allowTestShell" | "resources" | "unsandboxed" | "sessionsLeaveSandbox" | "privateEnvironment" | "sandboxBackend" | "browser" | "browserStatus">;
  tunnels?: RunnerConfig["tunnels"];
  host?: { config(): Promise<HostConfig>; disabled(): Promise<ReadonlySet<string>> };
  repositoryCache?: RunnerConfig["repositoryCache"];
  extensions?: Omit<NonNullable<RunnerConfig["extensions"]>, "workspace"> & { cached?(workspace: string, fetch: () => Promise<WorkspaceExtensionsAnswer>): Promise<WorkspaceExtensionsAnswer> };
  log?: LogLine;
}

export function admission(session: string, person: string, requestId: unknown): string {
  return typeof requestId === "string" && requestId ? createHash("sha256").update(`pikibun mesh admission\n${session}\n${person}\n${requestId}`).digest("base64url") : randomBytes(32).toString("base64url");
}

const NOT_IN_THE_MESH = "A session of the mesh has no Pikibun server to ask for that, and nothing else gives it yet";

const refuse = async (): Promise<never> => { throw new RunnerError(503, NOT_IN_THE_MESH); };

export function hostedSession(value: unknown, id: string): HostedSession | undefined {
  const binding = value as Partial<RunnerBinding> | null;
  const session = binding?.session;
  const model = binding?.model;
  if (!session || session.id !== id || typeof session.workspaceId !== "string" || !OPERATION_ID.test(session.workspaceId)
    || typeof session.ownerId !== "string" || !OPERATION_ID.test(session.ownerId) || typeof session.title !== "string" || typeof session.createdAt !== "string"
    || !model || typeof model.provider !== "string" || typeof model.modelId !== "string") return undefined;
  const agent = binding.workspaceAgent === undefined ? undefined : parseSessionAgent(binding.workspaceAgent);
  if (binding.workspaceAgent !== undefined && !agent) return undefined;
  return {
    id, workspace: session.workspaceId, owner: session.ownerId, title: session.title, createdAt: session.createdAt, model: { provider: model.provider, modelId: model.modelId },
    ...(typeof session.branch === "string" && session.branch ? { branch: session.branch } : {}), ...(agent ? { agent } : {}),
  };
}

export function meshBinding(start: SessionStart, createdAt: string): RunnerBinding {
  const model = `${start.model.provider}/${start.model.modelId}`;
  return {
    session: {
      id: start.id, workspaceId: start.workspace, ownerId: start.owner.person, ownerName: start.owner.name, agentVersionId: AGENT, title: start.title, policyVersion: 1,
      status: "ready", createdAt, connectorId: start.host.device, connectorOwnerId: start.host.person, repositoryMode: "clone",
      branch: sessionBranchName(start.title, start.id),
      ...(start.onHost ? { hostEnvironment: true as const } : {}), ...(start.onHost && start.directory ? { hostDirectory: start.directory } : {}),
      ...(start.clones?.length ? { startClones: start.clones } : {}),
    },
    owner: { id: start.owner.person, githubId: null, githubLogin: null, displayName: start.owner.name, gitName: start.owner.gitName ?? start.owner.name, gitEmail: start.owner.email, env: { ...start.owner.env }, githubConnected: false },
    agent: {
      id: AGENT, agentId: AGENT, authorId: start.owner.person, workspaceId: start.workspace, version: 1, name: start.title, description: "", instructions: start.instructions ?? "",
      tools: toolNames.filter(tool => !(retiredToolNames as readonly string[]).includes(tool)), modelId: model, createdAt,
    },
    model: { id: model, workspaceId: start.workspace, name: model.slice(0, 200), provider: start.model.provider, modelId: start.model.modelId, connectorId: start.host.device, connectorOwnerId: start.host.person },
    ...(start.agent ? { workspaceAgent: start.agent } : {}),
  };
}

export function movedBinding(source: RunnerBinding, to: Pick<SessionStart, "id" | "title" | "model" | "owner" | "host"> & { same: boolean }, createdAt: string): RunnerBinding {
  const branch = sessionBranchName(to.title, to.id);
  if (to.same) return { ...source, session: { ...source.session, id: to.id, title: to.title, createdAt, status: "ready", branch } };
  const binding = meshBinding({ id: to.id, workspace: source.session.workspaceId, title: to.title, model: to.model, owner: to.owner, host: to.host }, createdAt);
  const { repositories, repositoryMode } = source.session;
  return {
    ...binding,
    session: { ...binding.session, ...(repositories?.length ? { repositories } : {}), ...(repositoryMode ? { repositoryMode } : {}) },
    agent: { ...binding.agent, instructions: source.agent.instructions },
    ...(source.workspaceAgent ? { workspaceAgent: source.workspaceAgent } : {}),
  };
}

export function serverMade(value: unknown, id: string): RunnerBinding | undefined {
  const binding = value as Partial<RunnerBinding> | null;
  const text = (field: unknown, most: number): field is string => typeof field === "string" && field.length > 0 && field.length <= most && !/[\x00-\x1f\x7f]/.test(field);
  if (!binding || hostedSession(binding, id) || binding.session?.id !== id || !text(binding.session.workspaceId, 128) || !text(binding.session.ownerId, 128)
    || binding.owner?.id !== binding.session.ownerId || typeof binding.session.title !== "string" || typeof binding.session.createdAt !== "string"
    || !binding.agent || !Array.isArray(binding.agent.tools) || typeof binding.agent.instructions !== "string"
    || !binding.model || !text(binding.model.provider, 100) || !text(binding.model.modelId, 200)) return undefined;
  return binding as RunnerBinding;
}

export async function serverMadeSessions(served: string, runner: string): Promise<ServerMade[]> {
  const found = new Map<string, ServerMade>();
  for (const folder of [join(runner, "sessions"), join(served, "sessions")]) {
    let names: string[];
    try { names = await readdir(folder); } catch { continue; }
    for (const name of names.sort()) {
      if (!SESSION_NAME.test(name) || found.has(name)) continue;
      try {
        const path = join(folder, name, "binding.json");
        const stat = await lstat(path);
        const binding = stat.isFile() && stat.size <= BINDING_BYTES ? serverMade(JSON.parse(await readFile(path, "utf8")), name) : undefined;
        if (binding) found.set(name, { id: name, directory: join(folder, name), home: join(served, "sessions", name), binding });
      } catch { }
    }
  }
  return [...found.values()].sort((left, right) => (left.binding.session.createdAt < right.binding.session.createdAt ? 1 : left.binding.session.createdAt > right.binding.session.createdAt ? -1 : left.id < right.id ? -1 : 1));
}

export function adoptedBinding(server: RunnerBinding, to: Pick<SessionStart, "workspace" | "owner" | "host">): RunnerBinding {
  const made = Date.parse(server.session.createdAt);
  const title = server.session.title.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 200).trim() || "Untitled session";
  const binding = meshBinding({ id: server.session.id, title, model: { provider: server.model.provider, modelId: server.model.modelId }, ...to },
    new Date(Number.isFinite(made) ? made : 0).toISOString());
  const { repositories, repositoryMode, branch, hostEnvironment, hostDirectory } = server.session;
  const { repositoryMode: _mode, branch: _branch, ...session } = binding.session;
  return {
    ...binding,
    session: {
      ...session, ...(repositories?.length ? { repositories } : {}), ...(repositoryMode ? { repositoryMode } : {}), ...(branch ? { branch } : {}),
      ...(hostEnvironment ? { hostEnvironment } : {}), ...(hostDirectory ? { hostDirectory } : {}),
    },
    agent: {
      ...binding.agent, instructions: server.agent.instructions,
      tools: server.agent.tools.filter(tool => typeof tool === "string"),
    },
  };
}

export class RunnerRuntime implements SessionRuntime {
  readonly #service: RunnerService;
  readonly #hosted = new Map<string, HostedSession>();
  readonly #restoring = new Map<string, Uint8Array>();
  #ready?: Promise<void>;

  constructor(private readonly options: RunnerRuntimeOptions, authority: SessionAuthority) {
    if (!IDENTITY_KEY.test(options.device)) throw new Error("A mesh runtime is its host's device");
    const config: RunnerConfig = {
      dataDir: options.directory, connectorId: options.device, allowFaux: options.runner?.allowFaux === true,
      ...(options.runner?.allowTestShell ? { allowTestShell: true } : {}),
      ...(options.runner?.resources ? { resources: options.runner.resources } : {}),
      ...(options.runner?.unsandboxed ? { unsandboxed: true } : {}),
      ...(options.runner?.unsandboxed && options.runner.sessionsLeaveSandbox ? { sessionsLeaveSandbox: true } : {}),
      ...(options.runner?.privateEnvironment?.length ? { privateEnvironment: options.runner.privateEnvironment } : {}),
      ...(options.runner?.sandboxBackend && !options.runner.unsandboxed ? { sandboxBackend: options.runner.sandboxBackend } : {}),
      ...(options.runner?.browser !== undefined ? { browser: options.runner.browser } : {}),
      ...(options.runner?.browserStatus ? { browserStatus: options.runner.browserStatus } : {}),
      ...(options.tunnels ? { tunnels: options.tunnels } : {}),
      resolveModels: (model, session) => this.#resolve(model, authority, session),
      ...(options.models.compaction ? { compaction: options.models.compaction } : {}),
      authorize: request => authority.authorize(request),
      extensions: { installed: () => [], ...options.extensions, workspace: log => (options.extensions?.cached ? options.extensions.cached(log, () => authority.workspace(log)) : authority.workspace(log)) },
      ...(options.host ? { hostConfig: () => options.host!.config() } : {}),
      ...(options.repositoryCache ? { repositoryCache: options.repositoryCache } : {}),
      requiredExtensions: async () => (await options.host?.config())?.requiredExtensions ?? [],
      egressGrant: async session => authority.egress(await this.#hostedBy(session)),
      cacheWarming: async session => {
        const answer = await authority.cacheWarming(await this.#hostedBy(session));
        const host = await options.host?.config();
        return host ? { ...answer, mode: sessionCacheWarmingMode(answer.mode, host) } : answer;
      },
      gitDirect: async (session, request) => authority.gitDirect(await this.#hostedBy(session), request),
      gitRelay: async (session, request) => authority.gitRelay(await this.#hostedBy(session), request),
      apiCredential: async (session, host, access, reach) => authority.apiCredential(await this.#hostedBy(session), host, access, reach),
      readBackup: async restore => this.#restoring.get(restore.id) ?? refuse(),
      pushCredential: async request => authority.pushCredential(await this.#hostedBy(request.sessionId), request),
      pushComplete: async request => authority.pushComplete(await this.#hostedBy(request.sessionId), request),
      githubRead: async request => authority.githubRead(await this.#hostedBy(request.sessionId), request),
      githubComment: async request => authority.githubComment(await this.#hostedBy(request.sessionId), request),
      githubMerge: async request => authority.githubMerge(await this.#hostedBy(request.sessionId), request),
      githubIssue: async request => authority.githubIssue(await this.#hostedBy(request.sessionId), request),
      schedules: async request => authority.schedules(await this.#hostedBy(request.sessionId), request), crossSessions: async request => authority.crossSessions(await this.#hostedBy(request.sessionId), request),
      brokered: async (route, request) => authority.brokered(await this.#hostedBy(String(request.sessionId)), route, request),
      ownWords: (_session, admissionId, unattended) => authority.ownWords(admissionId, unattended),
      ...(authority.activity ? { activityChanged: (session: string, activity: SessionActivity) => { void this.#hostedBy(session).then(hosted => authority.activity?.(hosted, activity), () => {}); } } : {}),
    };
    this.#service = new RunnerService(config, options.log);
  }

  #started(): Promise<void> {
    this.#ready ??= this.#service.initialize().then(() => this.#service.resume());
    return this.#ready;
  }

  async #resolve(model: ModelDefinition, authority: SessionAuthority, session?: Parameters<NonNullable<RunnerConfig["resolveModels"]>>[1]): ReturnType<NonNullable<RunnerConfig["resolveModels"]>> {
    const hosted = session ? hostedSession(session.binding, session.binding.session.id) : undefined;
    const access = hosted && authority.modelKey ? (provider: string, modelId: string) => authority.modelKey!(hosted, provider, modelId) : undefined;
    const reopens = session?.use === "reopen";
    if (session?.use === "fallback" && (await this.options.host?.disabled())?.has(modelKey(model.provider, model.modelId))) throw new RunnerError(409, "That model is turned off on this host");
    if (!parseKeyedProvider(model.provider)) {
      const offered = !reopens || (await this.options.models.manifest()).some(item => item.provider === model.provider && item.modelId === model.modelId);
      const resolved = offered ? await this.options.models.resolve(model)
        : { models: this.options.models.catalog ?? createModels(), provider: model.provider, modelId: model.modelId, unavailable: true as const };
      return access ? { ...resolved, models: withModelKeys(resolved.models, access) } : resolved;
    }
    if (!access) throw new RunnerError(404, "This host runs no model on a person's key for this session");
    if (!keyedModel(model.provider, model.modelId)) {
      if (!reopens) throw new RunnerError(404, "That key's provider has no such model");
      return { models: withModelKeys(this.options.models.catalog, access), provider: model.provider, modelId: model.modelId, unavailable: true };
    }
    if (session?.use === "choose" || session?.use === "fallback") await access(model.provider, model.modelId);
    const thinkingLevel = keyedThinkingLevel(model.provider, model.modelId);
    return { models: withModelKeys(this.options.models.catalog, access), provider: model.provider, modelId: model.modelId, ...(thinkingLevel ? { thinkingLevel } : {}) };
  }

  async #hostedBy(id: string): Promise<HostedSession> {
    const session = await this.#read(id);
    if (!session) throw new RunnerError(404, "Session not found");
    return session;
  }

  async #read(id: string): Promise<HostedSession | undefined> {
    const known = this.#hosted.get(id);
    if (known) return known;
    try {
      const found = hostedSession(JSON.parse(await readFile(join(this.options.directory, "sessions", id, "binding.json"), "utf8")), id);
      if (found) this.#hosted.set(id, found);
      return found;
    } catch {
      return undefined;
    }
  }

  async sessions(): Promise<HostedSession[]> {
    await this.#started();
    let names: string[];
    try { names = await readdir(join(this.options.directory, "sessions")); } catch { return []; }
    const found: HostedSession[] = [];
    for (const name of names) {
      const session = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(name) ? await this.#read(name) : undefined;
      if (session) found.push(session);
    }
    return found.sort((left, right) => (left.createdAt < right.createdAt ? 1 : left.createdAt > right.createdAt ? -1 : left.id < right.id ? -1 : 1));
  }

  async session(id: string): Promise<HostedSession | undefined> {
    await this.#started();
    return this.#read(id);
  }

  async models(): Promise<MeshModel[]> {
    const off = await this.options.host?.disabled() ?? new Set<string>();
    const models = (await this.options.models.manifest()).filter(model => !off.has(modelKey(model.provider, model.modelId)));
    return models.filter(model => model.provider !== "faux" || this.options.runner?.allowFaux === true).slice(0, meshLimits.models)
      .map(model => ({ provider: model.provider, modelId: model.modelId, name: model.name, ...(model.thinkingLevels?.length ? { thinkingLevels: [...new Set(model.thinkingLevels)] } : {}),
        ...(model.thinkingLevel && model.thinkingLevels?.includes(model.thinkingLevel) ? { thinkingLevel: model.thinkingLevel } : {}) }));
  }

  #ticket(session: HostedSession, action: RunnerAction, person: string): RunnerTicket {
    const now = Math.floor(Date.now() / 1000);
    return { aud: "runner", sessionId: session.id, actorId: person, ownerId: session.owner, action, policyVersion: 1, iat: now, exp: now + 60, jti: randomUUID(), bodyHash: "", connectorId: this.options.device };
  }

  async start(start: SessionStart): Promise<HostedSession> {
    await this.#started();
    if ((await this.options.host?.disabled())?.has(modelKey(start.model.provider, start.model.modelId))) throw new RunnerError(409, "That model is turned off on this host");
    const binding = meshBinding(start, new Date().toISOString());
    const hosted = hostedSession(binding, start.id);
    if (!hosted) throw new RunnerError(400, "Invalid session");
    this.#hosted.set(start.id, hosted);
    try {
      const session = await this.#service.provision(binding, this.#ticket(hosted, "create", start.owner.person));
      const made = hostedSession(session.binding, start.id);
      if (!made) throw new RunnerError(500, "The session's record couldn't be read back");
      this.#hosted.set(start.id, made);
      void session.prefetchExtensions().catch(() => {});
      return made;
    } catch (error) {
      this.#hosted.delete(start.id);
      throw error;
    }
  }

  async act(id: string, action: RuntimeAction, person: string, body: unknown): Promise<unknown> {
    await this.#started();
    const hosted = await this.#read(id);
    if (!hosted) throw new RunnerError(404, "Session not found");
    if (action === "pack") return this.#service.pack(id, this.#ticket(hosted, action, person));
    if (action === "unpack") return this.#service.unpack(id, this.#ticket(hosted, action, person));
    const session = await this.#service.get(id);
    const input = action === "submit" && body && typeof body === "object" && !Array.isArray(body) ? { ...body, admissionId: admission(id, person, (body as { requestId?: unknown }).requestId) } : body;
    return actOnSession(this.#service, session, action, this.#ticket(hosted, action, person), () => input);
  }

  async view(id: string): Promise<SessionView> {
    await this.#started();
    if (!await this.#read(id)) throw new RunnerError(404, "Session not found");
    return (await this.#service.get(id)).view();
  }

  async adopt(made: ServerMade, binding: RunnerBinding): Promise<HostedSession> {
    await this.#started();
    const planned = hostedSession(binding, made.id);
    if (!planned) throw new RunnerError(400, "Invalid session");
    await this.#service.adopt(made.directory, made.home, binding);
    this.#hosted.set(made.id, planned);
    return planned;
  }

  get sandboxes(): boolean {
    return this.options.runner?.unsandboxed !== true;
  }

  async sandboxed(id: string): Promise<boolean | undefined> {
    if (!SESSION_NAME.test(id)) return undefined;
    try {
      const binding = JSON.parse(await readFile(join(this.options.directory, "sessions", id, "binding.json"), "utf8")) as Partial<RunnerBinding> | null;
      if (!binding?.session || typeof binding.session !== "object") return undefined;
      return runsSandboxed({ session: binding.session }, { unsandboxed: this.options.runner?.unsandboxed === true });
    } catch {
      return undefined;
    }
  }

  get restores(): boolean {
    return process.platform === "linux" && this.options.runner?.unsandboxed !== true;
  }

  async restore(binding: RunnerBinding, source: { session: string; sha256: string; size: number; migration: boolean }, bytes: Uint8Array): Promise<HostedSession> {
    await this.#started();
    const planned = hostedSession(binding, binding.session.id);
    if (!planned) throw new RunnerError(400, "Invalid session");
    const id = randomBytes(16).toString("hex");
    this.#restoring.set(id, bytes);
    try {
      await this.#service.restore({ binding, restore: { id, sourceSessionId: source.session, backupId: randomBytes(16).toString("hex"), sha256: source.sha256, size: source.size, downloadToken: "mesh",
        ...(source.migration ? { migration: true as const } : {}) } }, this.#ticket(planned, "restore", binding.owner.id));
    } finally {
      this.#restoring.delete(id);
    }
    this.#hosted.set(planned.id, planned);
    return planned;
  }

  resume(): Promise<void> {
    return this.#started();
  }

  close(): Promise<void> {
    return this.#service.close();
  }
}
