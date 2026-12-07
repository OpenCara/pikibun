import { cacheWarmingModes, defaultCacheWarmingMode, isCacheWarmingMode, type CacheWarmingMode } from "./cache-warming.js";
import { fileUploadLimits } from "./file-uploads.js";
import type { Json } from "./log-rules.js";
import { defaultNetworkPolicy, parseNetworkPolicy, type EgressRepository, type NetworkPolicy } from "./network.js";
import { bindingRemote, gitProviderHosts, gitProviders, repositoryFullName, repositoryUrlHost, validGitHost, validRepositoryName, type GitProvider } from "./repositories.js";

export const NETWORK_SETTING = "network";
export const REPOSITORY_SETTING = "repository.";

export const SESSION_SETTING = "sessions.";

export const meshWorkspaceLimits = { repositories: 100, ref: 255 } as const;

export const sessionSettingNames = ["transcripts", "child-sessions", "cache-warming", "packing", "attachments"] as const;
export type SessionSettingName = (typeof sessionSettingNames)[number];

export interface SessionSettings {
  transcripts: { paging: true; toolOutput: "full" | "brief" };
  "child-sessions": { childModels: boolean };
  "cache-warming": { mode: CacheWarmingMode };
  packing: { automatic: boolean };
  attachments: { maxFileBytes: number };
}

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
