import type { CacheWarmingMode } from "./cache-warming.js";
import type { ExtensionSettings } from "./host-extensions.js";
import type { HttpApiDefinition } from "./http-apis.js";
import type { NetworkMode } from "./network.js";
import type { RemoteMcpSignInAs } from "./remote-mcp.js";
import type { GitProvider } from "./repositories.js";
import type { DocumentItemType, DocumentKind } from "./sources.js";
import type { GroupTool } from "./tool-groups.js";
import type { ToolOutput } from "./transcript-display.js";
import type { PushIdentityKind, ThinkingLevel, WorkspaceDatabaseTls } from "./types.js";
import type { SourceReadAs, WorkspaceConnectionFamily } from "./workspace-connections.js";

export interface ExportedAccount {
  userId: string;
  kind: "github" | "password" | "test";
  username?: string;
  githubLogin?: string;
  joinedAt: string;
  suspendedAt?: string;
}

export interface ExportedHostGrant {
  userId: string | null;
  hostSessions: boolean;
  expiresAt: string | null;
  createdBy: string;
}

export interface ExportedHost {
  id: string;
  name: string;
  ownerId: string;
  shared: boolean;
  grants: ExportedHostGrant[];
}

export interface ExportedModel {
  id: string;
  name: string;
  provider: string;
  modelId: string;
  hostId: string | null;
  available: boolean;
}

export interface ExportedRepository {
  id: string;
  provider: GitProvider;
  host: string;
  repositoryId: string;
  fullName: string;
  ref: string;
  private: boolean;
  forbidDefaultBranchPush: boolean;
  lfs: boolean;
  readAs: SourceReadAs;
  createdAt: string;
}

export interface ExportedDocument {
  id: string;
  kind: DocumentKind;
  itemId: string;
  itemType: DocumentItemType;
  title: string;
  url: string;
  readAs: SourceReadAs;
  createdBy: string;
  createdAt: string;
}

export interface ExportedConnection {
  id: string;
  family: WorkspaceConnectionFamily;
  provider: string;
  host: string;
  organization: string;
  name: string;
  createdBy: string;
  createdAt: string;
}

export interface ExportedPushIdentity {
  id: string;
  provider: GitProvider;
  host: string;
  scope: string;
  kind: PushIdentityKind;
  config: Record<string, string>;
  status: "ready" | "authorization_required";
  createdBy: string;
  createdAt: string;
}

export interface ExportedDatabase {
  id: string;
  host: string;
  port: number;
  database: string;
  user: string;
  tls: WorkspaceDatabaseTls;
  caCertificate: string | null;
  automaticBackupMinutes: number | null;
  connectedBy: string;
  consents: string[];
  createdAt: string;
}

export interface ExportedExtension {
  source: string;
  enabled: boolean;
  settings: ExtensionSettings;
  integrity?: string;
}

export interface ExportedToolGroups {
  groups: { id: string; name: string; tools: GroupTool[] }[];
  members: { userId: string; groupId: string }[];
}

export interface ExportedMcpServer {
  id: string;
  kind: "mcp" | "http";
  name: string;
  prefix: string;
  url: string;
  queryNames?: string[];
  enabled: boolean;
  signInAs: RemoteMcpSignInAs;
  headerNames: string[];
  oauth?: { by: string | null; at: string };
  readOnlyTools: string[];
  offTools: string[];
  definition?: HttpApiDefinition;
  shared?: { connectionId: string; userId: string | null; status: "pending" | "accepted"; acceptedBy?: string; acceptedAt?: string };
  createdBy: string;
  createdAt: string;
}

export interface ExportedMcpConnection {
  id: string;
  userId: string;
  name: string;
  url: string;
  queryNames?: string[];
  headerNames: string[];
  oauth: boolean;
  serverIds: string[];
  broughtAt: string | null;
  createdAt: string;
}

export interface ExportedSchedule {
  id: string;
  name: string;
  cron: string;
  timeZone: string;
  content: string;
  readOnly: boolean;
  oneShot: boolean;
  enabled: boolean;
  ownerId: string;
  createdBy: string;
  sessionId: string | null;
  originSessionId: string | null;
  modelId: string | null;
  thinkingLevel: ThinkingLevel | null;
  createdAt: string;
}

export interface ExportedMemory {
  instructions: string;
  memory: string;
  notes: { id: string; authorId: string; sessionId: string | null; text: string; createdAt: string }[];
}

export interface WorkspaceExportSections {
  workspace: { createdAt: string; personal: boolean; deleted?: { at: string; by: string } };
  accounts: ExportedAccount[];
  hosts: ExportedHost[];
  models: ExportedModel[];
  repositories: ExportedRepository[];
  documents: ExportedDocument[];
  connections: ExportedConnection[];
  "push-identities": ExportedPushIdentity[];
  database: ExportedDatabase | null;
  network: { mode: NetworkMode; domains: string[]; packageRegistries: boolean };
  "github-reach": { userId: string; anyRepository: boolean }[];
  extensions: ExportedExtension[];
  "tool-groups": ExportedToolGroups;
  "mcp-servers": ExportedMcpServer[];
  "mcp-connections": ExportedMcpConnection[];
  schedules: ExportedSchedule[];
  memory: ExportedMemory;
  "build-caches": { name: string; env: string; writerGroups: string[] }[];
  "auto-models": { userId: string; models: string[] }[];
  transcript: { paging: boolean; toolOutput: ToolOutput };
  attachments: { maxFileBytes: number };
  "child-sessions": { childModels: boolean };
  packing: { automatic: boolean };
  "cache-warming": { mode: CacheWarmingMode };
}

export const workspaceExportSections = [
  "workspace", "accounts", "hosts", "models", "repositories", "documents", "connections", "push-identities", "database", "network", "github-reach",
  "extensions", "tool-groups", "mcp-servers", "mcp-connections", "schedules", "memory", "build-caches", "auto-models", "transcript", "attachments",
  "child-sessions", "packing", "cache-warming",
] as const satisfies readonly (keyof WorkspaceExportSections)[];
