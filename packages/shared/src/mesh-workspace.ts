import { cacheWarmingModes, defaultCacheWarmingMode, isCacheWarmingMode, type CacheWarmingMode } from "./cache-warming.js";
import { fileUploadLimits } from "./file-uploads.js";
import type { Json } from "./log-rules.js";
import { defaultNetworkPolicy, parseNetworkPolicy, type EgressRepository, type NetworkPolicy } from "./network.js";
import { bindingRemote, gitProviderHosts, gitProviders, repositoryFullName, repositoryUrlHost, validGitHost, validRepositoryName, type GitProvider } from "./repositories.js";
import { DEFAULT_MEMORY_FOLDER, memoryFilePath, repositoryMemoryFiles, validMemoryFolder, type RepositoryMemoryPlace } from "./workspace-memory.js";

export const NETWORK_SETTING = "network";
export const REPOSITORY_SETTING = "repository.";

export const SESSION_SETTING = "sessions.";

export const meshWorkspaceLimits = { repositories: 100, ref: 255 } as const;

export const sessionSettingNames = ["transcripts", "child-sessions", "cache-warming", "packing", "attachments", "memory-store"] as const;
export type SessionSettingName = (typeof sessionSettingNames)[number];

export interface SessionSettings {
  transcripts: { paging: true; toolOutput: "full" | "brief" };
  "child-sessions": { childModels: boolean };
  "cache-warming": { mode: CacheWarmingMode };
  packing: { automatic: boolean };
  attachments: { maxFileBytes: number };
  "memory-store": MemoryStoreSetting;
}

export interface MemoryStoreSetting {
  repository: string | null;
  branch: string | null;
  folder: string;
}

const memoryStoreDefault = (): MemoryStoreSetting => ({ repository: null, branch: null, folder: DEFAULT_MEMORY_FOLDER });

export const sessionSettingKey = (name: SessionSettingName): string => `${SESSION_SETTING}${name}`;

const ALWAYS_PAGED = "A session of the mesh is always sent with its latest entries first: a whole transcript may not fit an answer";

function fields(value: unknown, known: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.keys(value).every(key => known.includes(key)) ? value as Record<string, unknown> : undefined;
}

const uploadBytes = (value: unknown): number | undefined =>
  (Number.isSafeInteger(value) && (value as number) >= fileUploadLimits.minBytes && (value as number) <= fileUploadLimits.maxBytes ? value as number : undefined);

export function workspaceSessionSetting<Name extends SessionSettingName>(settings: Readonly<Record<string, Json>>, name: Name): SessionSettings[Name];
export function workspaceSessionSetting(settings: Readonly<Record<string, Json>>, name: SessionSettingName): SessionSettings[SessionSettingName] {
  const set = settings[sessionSettingKey(name)];
  if (name === "transcripts") return { paging: true, toolOutput: fields(set, ["toolOutput"])?.toolOutput === "brief" ? "brief" : "full" };
  if (name === "child-sessions") return { childModels: fields(set, ["childModels"])?.childModels !== false };
  if (name === "cache-warming") {
    const mode = fields(set, ["mode"])?.mode;
    return { mode: isCacheWarmingMode(mode) ? mode : defaultCacheWarmingMode };
  }
  if (name === "packing") return { automatic: fields(set, ["automatic"])?.automatic !== false };
  if (name === "memory-store") {
    const input = fields(set, ["repository", "branch", "folder"]);
    if (!input || !validRepositoryId(input.repository)) return memoryStoreDefault();
    return { repository: input.repository, branch: validRepositoryRef(input.branch) ? input.branch : null, folder: validMemoryFolder(input.folder) ? input.folder : DEFAULT_MEMORY_FOLDER };
  }
  return { maxFileBytes: uploadBytes(fields(set, ["maxFileBytes"])?.maxFileBytes) ?? fileUploadLimits.defaultBytes };
}

export function sessionSettingChange(settings: Readonly<Record<string, Json>>, name: SessionSettingName, change: unknown): { value: Json; settings: SessionSettings[SessionSettingName] } {
  const input = change && typeof change === "object" && !Array.isArray(change) ? change as Record<string, unknown> : {};
  const keys = Object.keys(input);
  const only = (...known: string[]) => keys.length > 0 && keys.every(key => known.includes(key));
  if (name === "transcripts") {
    if (!only("paging", "toolOutput") || (input.paging !== undefined && typeof input.paging !== "boolean") || (input.toolOutput !== undefined && input.toolOutput !== "full" && input.toolOutput !== "brief")) {
      throw new Error("Set paging to true or false, toolOutput to full or brief, or both.");
    }
    if (input.paging === false) throw new Error(`${ALWAYS_PAGED}.`);
    const toolOutput = (input.toolOutput as "full" | "brief" | undefined) ?? workspaceSessionSetting(settings, name).toolOutput;
    return { value: { toolOutput }, settings: { paging: true, toolOutput } };
  }
  if (name === "child-sessions") {
    if (!only("childModels") || typeof input.childModels !== "boolean") throw new Error("Set childModels to true or false.");
    return { value: { childModels: input.childModels }, settings: { childModels: input.childModels } };
  }
  if (name === "cache-warming") {
    if (!only("mode") || !isCacheWarmingMode(input.mode)) throw new Error(`Set mode to ${cacheWarmingModes.slice(0, -1).join(", ")} or ${cacheWarmingModes.at(-1)}.`);
    return { value: { mode: input.mode }, settings: { mode: input.mode } };
  }
  if (name === "packing") {
    if (!only("automatic") || typeof input.automatic !== "boolean") throw new Error("Set automatic to true or false.");
    return { value: { automatic: input.automatic }, settings: { automatic: input.automatic } };
  }
  if (name === "memory-store") {
    if (!only("repository", "branch", "folder") || !("repository" in input)) {
      throw new Error("Set repository to the id of one of the workspace's repositories, with a branch and a folder if you like, or to null for the workspace's database.");
    }
    if (input.repository === null) return { value: { repository: null }, settings: memoryStoreDefault() };
    if (!validRepositoryId(input.repository) || !workspaceRepositories(settings).some(item => item.id === input.repository)) {
      throw new Error("Set repository to the id of one of this workspace's repositories, or to null for the workspace's database.");
    }
    if (input.branch !== undefined && input.branch !== null && input.branch !== "" && !validRepositoryRef(input.branch)) throw new Error("Set branch to a branch or tag, or to null for the repository's own.");
    if (input.folder !== undefined && !validMemoryFolder(input.folder)) throw new Error("Set folder to a folder of the repository, such as .pikibun, or to an empty one for its top.");
    const branch = typeof input.branch === "string" && input.branch ? input.branch : null;
    const folder = (input.folder as string | undefined) ?? DEFAULT_MEMORY_FOLDER;
    return { value: { repository: input.repository, ...(branch ? { branch } : {}), folder }, settings: { repository: input.repository, branch, folder } };
  }
  const maxFileBytes = only("maxFileBytes") ? uploadBytes(input.maxFileBytes) : undefined;
  if (maxFileBytes === undefined) throw new Error(`Set maxFileBytes to a whole number of bytes from ${fileUploadLimits.minBytes} to ${fileUploadLimits.maxBytes}.`);
  return { value: { maxFileBytes }, settings: { maxFileBytes } };
}

const REPOSITORY_ID = /^[0-9a-f]{16}$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export interface MeshRepository {
  id: string;
  provider: GitProvider;
  host: string;
  fullName: string;
  ref?: string;
  lfs?: true;
  forbidDefaultBranchPush?: true;
}

export const validRepositoryId = (value: unknown): value is string => typeof value === "string" && REPOSITORY_ID.test(value);

export const repositorySettingKey = (id: string): string => `${REPOSITORY_SETTING}${id}`;

export function validRepositoryRef(value: unknown): value is string {
  return typeof value === "string" && value.length <= meshWorkspaceLimits.ref && REF.test(value) && !value.includes("..") && !value.endsWith("/") && !value.endsWith(".lock") && !value.includes("//");
}

export function parseMeshRepository(id: string, value: unknown): MeshRepository | undefined {
  if (!validRepositoryId(id) || !value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !["provider", "host", "fullName", "ref", "lfs", "forbidDefaultBranch"].includes(key))) return undefined;
  const provider = input.provider as GitProvider;
  if (!(gitProviders as readonly unknown[]).includes(provider) || !validGitHost(input.host) || !validRepositoryName(provider, input.fullName)) return undefined;
  const fixed = gitProviderHosts[provider].fixed;
  if (fixed !== null && input.host !== fixed) return undefined;
  if (input.ref !== undefined && !validRepositoryRef(input.ref)) return undefined;
  if (input.lfs !== undefined && input.lfs !== true) return undefined;
  if (input.forbidDefaultBranch !== undefined && input.forbidDefaultBranch !== true) return undefined;
  return { id, provider, host: input.host, fullName: input.fullName, ...(input.ref !== undefined ? { ref: input.ref } : {}), ...(input.lfs ? { lfs: true as const } : {}),
    ...(input.forbidDefaultBranch ? { forbidDefaultBranchPush: true as const } : {}) };
}

export function meshRepositoryValue(repository: Omit<MeshRepository, "id">): Json {
  return { provider: repository.provider, host: repository.host, fullName: repository.fullName, ...(repository.ref !== undefined ? { ref: repository.ref } : {}), ...(repository.lfs ? { lfs: true } : {}),
    ...(repository.forbidDefaultBranchPush ? { forbidDefaultBranch: true } : {}) };
}

export const sameRepository = (left: Pick<MeshRepository, "host" | "fullName">, right: Pick<MeshRepository, "host" | "fullName">): boolean =>
  left.host === right.host && left.fullName.toLowerCase() === right.fullName.toLowerCase();

export function workspaceRepositories(settings: Readonly<Record<string, Json>>): MeshRepository[] {
  const found: MeshRepository[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(REPOSITORY_SETTING)) continue;
    const repository = parseMeshRepository(key.slice(REPOSITORY_SETTING.length), value);
    if (repository && !found.some(other => sameRepository(other, repository))) found.push(repository);
  }
  return found.sort((left, right) => (left.host < right.host ? -1 : left.host > right.host ? 1 : left.fullName < right.fullName ? -1 : left.fullName > right.fullName ? 1 : 0)).slice(0, meshWorkspaceLimits.repositories);
}

export function workspaceNetwork(settings: Readonly<Record<string, Json>>): NetworkPolicy {
  const set = settings[NETWORK_SETTING];
  if (set === undefined) return { ...defaultNetworkPolicy, domains: [] };
  try { return parseNetworkPolicy(set); }
  catch { return { mode: "off", domains: [], packageRegistries: false }; }
}

export function networkSettingValue(policy: NetworkPolicy): Json {
  return { mode: policy.mode, domains: [...policy.domains], packageRegistries: policy.packageRegistries };
}

export function egressRepositories(repositories: readonly MeshRepository[]): EgressRepository[] {
  return repositories.map(repository => ({ bindingId: repository.id, provider: repository.provider, host: repository.host, fullName: repository.fullName, ...(repository.lfs ? { lfs: true } : {}) }));
}

export const meshRepositoryRemote = (repository: Pick<MeshRepository, "provider" | "host" | "fullName">): string => bindingRemote(repository);

export type WorkspaceMemoryStore =
  | { kind: "database" }
  | { kind: "repository"; repository: MeshRepository; ref: string | null; folder: string }
  | { kind: "removed"; folder: string; ref: string | null };

export function workspaceMemoryStore(settings: Readonly<Record<string, Json>>): WorkspaceMemoryStore {
  const set = workspaceSessionSetting(settings, "memory-store");
  if (!set.repository) return { kind: "database" };
  const repository = workspaceRepositories(settings).find(item => item.id === set.repository);
  if (!repository) return { kind: "removed", folder: set.folder, ref: set.branch };
  return { kind: "repository", repository, ref: set.branch ?? repository.ref ?? null, folder: set.folder };
}

export const memoryRepositoryName = (repository: Pick<MeshRepository, "host" | "fullName">): string => `${repository.host}/${repository.fullName}`;

export function memoryPlace(store: Exclude<WorkspaceMemoryStore, { kind: "database" }>): RepositoryMemoryPlace {
  return { name: store.kind === "repository" ? memoryRepositoryName(store.repository) : null, ref: store.ref, folder: store.folder };
}

export function keptElsewhere(store: Exclude<WorkspaceMemoryStore, { kind: "database" }>): string {
  if (store.kind === "removed") {
    return "This workspace keeps its memory in a repository it no longer has, so it has none: its owners and admins choose where it is kept under Settings → Workspaces → Agents → Workspace memory. Nothing changed.";
  }
  const name = memoryRepositoryName(store.repository);
  const file = memoryFilePath(store.folder, repositoryMemoryFiles.memory);
  return `This workspace keeps its memory in ${name} (${store.ref ? `branch ${store.ref}` : "its default branch"}), in ${file} and ${memoryFilePath(store.folder, repositoryMemoryFiles.instructions)}, `
    + `not in Pikibun, so there are no notes to propose or keep: change it with a pull request that edits ${file}, and leave its merge to the people who review that repository. Nothing changed.`;
}

const FORGES: Readonly<Record<string, GitProvider>> = { "github.com": "github", "gitlab.com": "gitlab", "bitbucket.org": "bitbucket", "dev.azure.com": "azure-devops" };

export function repositoryFromAddress(address: string, provider?: GitProvider): Omit<MeshRepository, "id"> | undefined {
  const host = repositoryUrlHost(address);
  if (!host || !validGitHost(host)) return undefined;
  const kind = provider ?? FORGES[host] ?? "git";
  const fixed = gitProviderHosts[kind].fixed;
  if (fixed !== null && fixed !== host) return undefined;
  const fullName = repositoryFullName(kind, host, address);
  return fullName ? { provider: kind, host, fullName } : undefined;
}
