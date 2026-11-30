import type { Json } from "./log-rules.js";
import { defaultNetworkPolicy, parseNetworkPolicy, type EgressRepository, type NetworkPolicy } from "./network.js";
import { bindingRemote, gitProviderHosts, gitProviders, repositoryFullName, repositoryUrlHost, validGitHost, validRepositoryName, type GitProvider } from "./repositories.js";

export const NETWORK_SETTING = "network";
export const REPOSITORY_SETTING = "repository.";

export const meshWorkspaceLimits = { repositories: 100, ref: 255 } as const;

const REPOSITORY_ID = /^[0-9a-f]{16}$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export interface MeshRepository {
  id: string;
  provider: GitProvider;
  host: string;
  fullName: string;
  ref?: string;
  lfs?: true;
}

export const validRepositoryId = (value: unknown): value is string => typeof value === "string" && REPOSITORY_ID.test(value);

export const repositorySettingKey = (id: string): string => `${REPOSITORY_SETTING}${id}`;

export function validRepositoryRef(value: unknown): value is string {
  return typeof value === "string" && value.length <= meshWorkspaceLimits.ref && REF.test(value) && !value.includes("..") && !value.endsWith("/") && !value.endsWith(".lock") && !value.includes("//");
}

export function parseMeshRepository(id: string, value: unknown): MeshRepository | undefined {
  if (!validRepositoryId(id) || !value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !["provider", "host", "fullName", "ref", "lfs"].includes(key))) return undefined;
  const provider = input.provider as GitProvider;
  if (!(gitProviders as readonly unknown[]).includes(provider) || !validGitHost(input.host) || !validRepositoryName(provider, input.fullName)) return undefined;
  const fixed = gitProviderHosts[provider].fixed;
  if (fixed !== null && input.host !== fixed) return undefined;
  if (input.ref !== undefined && !validRepositoryRef(input.ref)) return undefined;
  if (input.lfs !== undefined && input.lfs !== true) return undefined;
  return { id, provider, host: input.host, fullName: input.fullName, ...(input.ref !== undefined ? { ref: input.ref } : {}), ...(input.lfs ? { lfs: true as const } : {}) };
}

export function meshRepositoryValue(repository: Omit<MeshRepository, "id">): Json {
  return { provider: repository.provider, host: repository.host, fullName: repository.fullName, ...(repository.ref !== undefined ? { ref: repository.ref } : {}), ...(repository.lfs ? { lfs: true } : {}) };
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
