import type { HostCommandLevel, RunnerBinding, RunnerTicket, ThinkingLevel } from "./types.js";
import type { GpuKind, HostConfig, HostProfileSettings } from "./host-config.js";
import type { ReportedHardware } from "./hardware.js";

export interface LocalModelSummary {
  provider: string;
  modelId: string;
  name: string;
  thinkingLevels?: ThinkingLevel[];
  thinkingLevel?: ThinkingLevel;
  /** The model's context window in tokens, as the host's model catalog gives it. */
  contextWindow?: number;
  /** About how many tokens a conversation holds when Pi starts compacting it on this host, by the host's compaction settings; absent where compaction is off. */
  compactsAt?: number;
}

/** Below this many tokens of context window, a model leaves little room for a session's instructions, tools and work. */
export const SMALL_CONTEXT_WINDOW = 64_000;

export interface ConnectorCapabilities {
  platform: string;
  sandbox: boolean;
  productionShell: boolean;
  unsandboxed?: boolean;
  chatOptions?: boolean;
  chatImages?: boolean;
  autoModel?: boolean;
  sessionTitles?: boolean;
  gitProviders?: boolean;
  gitPush?: boolean;
  gitServers?: boolean;
  gitCredentials?: boolean;
  github?: boolean;
  githubIssues?: boolean;
  schedules?: boolean;
  crossSessions?: boolean;
  sources?: boolean;
  repositoryCache?: boolean;
  hostMigration?: boolean;
  plainGit?: boolean;
  cloneBackups?: boolean;
  sessionBranches?: boolean;
  conversationBackups?: boolean;
  sessionPacking?: boolean;
  packIgnoredFiles?: boolean;
  approvalFree?: boolean;
  hostGrants?: boolean;
  hostSessionGrants?: boolean;
  ownerHostSessions?: boolean;
  hostDirectories?: boolean;
  hostDirectoryBrowser?: boolean;
  unboundedShellGrants?: boolean;
  fileBrowser?: boolean;
  fileUploads?: boolean;
  mediaFiles?: boolean;
  web?: boolean;
  extensions?: boolean;
  builtinExtensions?: boolean;
  requiredExtensions?: boolean;
  gitSubdirectories?: boolean;
  modelCalls?: boolean;
  fakeIpTunnels?: boolean;
  hostConfig?: boolean;
  compactionConfig?: boolean;
  portableSessions?: boolean;
  privateSessions?: number;
  artifacts?: boolean;
  sessionResources?: boolean;
  buildCaches?: boolean;
  extensionModels?: boolean;
  extensionFileWorkspaces?: boolean;
  allRemoteTools?: boolean;
  gpu?: GpuKind;
}

export interface ConnectorAdmin {
  userId: string;
  name: string;
  createdAt: string;
}

export interface HostCommandGrant {
  workspaceId: string;
  userId: string | null;
  userName?: string;
  level: HostCommandLevel;
  hostSessions?: true;
  expiresAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface ConnectorInfo {
  id: string;
  ownerId: string;
  ownerName: string;
  name: string;
  createdAt: string;
  revokedAt: string | null;
  online: boolean;
  version?: string;
  hardware?: ReportedHardware;
  models: LocalModelSummary[];
  workspaceIds: string[];
  connectedWorkspaceIds?: string[];
  capabilities: ConnectorCapabilities;
  role?: "owner" | "admin";
  admins?: ConnectorAdmin[];
  hostGrants?: HostCommandGrant[];
  config?: HostConfig;
  profileSettings?: HostProfileSettings;
  hostSessions?: true;
  disabledModels?: LocalModelSummary[];
  hostCommandAccess?: "owner" | HostCommandLevel;
}

export interface ConnectorRpcRequest {
  type: "request";
  id: string;
  method: "GET" | "POST";
  path: string;
  body: string;
  ticket: RunnerTicket;
}

export interface ConnectorRpcResponse {
  type: "response";
  id: string;
  status: number;
  body: string;
}

export interface ConnectorWelcome {
  type: "welcome";
  connectorId: string;
  connectionToken: string;
}

export type ConnectorMessage = ConnectorRpcRequest | ConnectorRpcResponse | ConnectorWelcome;

export const connectorLimits = {
  requestBytes: 1024 * 1024,
  responseBytes: 24 * 1024 * 1024,
  frameBytes: 30 * 1024 * 1024,
  bufferedBytes: 32 * 1024 * 1024,
  pendingRequests: 32,
  models: 200,
} as const;

export interface RestoreDescriptor {
  id: string;
  sourceSessionId: string;
  backupId: string;
  sha256: string;
  size: number;
  downloadToken: string;
  migration?: true;
}

export interface RestoreInput {
  binding: RunnerBinding;
  restore: RestoreDescriptor;
}
