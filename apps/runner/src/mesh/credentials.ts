import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gitProviderHosts, gitProviders, validGitHost, type GitProvider } from "../../../../packages/shared/src/repositories.js";
import { credentialedApiProviders, type CredentialedApiProvider } from "../../../../packages/shared/src/network.js";
import { writePrivate } from "../private-file.js";
import { StateSeal } from "./sealed.js";

export const CREDENTIALS_DIRECTORY = "credentials";

export const credentialLimits = { credentials: 200, token: 4096, account: 100, patterns: 50, fileBytes: 64 * 1024, removed: 2000, removedDays: 365 } as const;

const REMOVED_FILE = "removed.json";
const DEVICE = /^[A-Za-z0-9_-]{43}$/;

const ID = /^[0-9a-f]{16}$/;
const TOKEN = /^[\x21-\x7e]+$/;
const ACCOUNT = /^[^\x00-\x1f\x7f]{1,100}$/;
const USERNAME = /^[\x21-\x39\x3b-\x7e]{1,200}$/;
const PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}(\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}){0,19}(\/\*)?$/;
const FORGES: Readonly<Record<string, GitProvider>> = { "github.com": "github", "gitlab.com": "gitlab", "bitbucket.org": "bitbucket", "dev.azure.com": "azure-devops" };

export interface HostCredential {
  id: string;
  provider: GitProvider;
  host: string;
  account: string;
  token: string;
  username?: string;
  repositories?: string[];
  createdAt: string;
  origin?: string;
}

export type CredentialSummary = Omit<HostCredential, "token">;

export type RemovedCredentials = Record<string, string>;

export interface NewCredential {
  host: string;
  token: string;
  provider?: string;
  account?: string;
  username?: string;
  repositories?: readonly string[];
}

export class CredentialRefused extends Error {}

export const credentialSummary = ({ token: _token, ...summary }: HostCredential): CredentialSummary => summary;

export function replacedBySignIn(credentials: readonly HostCredential[], login: string): HostCredential[] {
  return credentials.filter(item => item.provider === "github" && item.account.toLowerCase() === login.toLowerCase() && !item.repositories);
}

function parsed(id: string, value: unknown): HostCredential | undefined {
  if (!ID.test(id) || !value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const provider = input.provider as GitProvider;
  if (input.version !== 1 || input.id !== id || !(gitProviders as readonly unknown[]).includes(provider) || !validGitHost(input.host)
    || (gitProviderHosts[provider].fixed !== null && gitProviderHosts[provider].fixed !== input.host)
    || typeof input.account !== "string" || !ACCOUNT.test(input.account) || typeof input.token !== "string" || input.token.length > credentialLimits.token || !TOKEN.test(input.token)
    || (input.username !== undefined && (typeof input.username !== "string" || !USERNAME.test(input.username)))
    || typeof input.createdAt !== "string" || !Number.isFinite(Date.parse(input.createdAt))
    || (input.origin !== undefined && (typeof input.origin !== "string" || !DEVICE.test(input.origin)))) return undefined;
  const patterns = input.repositories;
  if (patterns !== undefined && (!Array.isArray(patterns) || !patterns.length || patterns.length > credentialLimits.patterns || patterns.some(item => typeof item !== "string" || !PATTERN.test(item)))) return undefined;
  return {
    id, provider, host: input.host, account: input.account, token: input.token, ...(input.username !== undefined ? { username: input.username as string } : {}),
    ...(patterns ? { repositories: [...patterns as string[]] } : {}), createdAt: input.createdAt, ...(input.origin !== undefined ? { origin: input.origin as string } : {}),
  };
}

export function parseCredentials(value: unknown): HostCredential[] | undefined {
  if (!Array.isArray(value) || value.length > credentialLimits.credentials) return undefined;
  const found = value.map(item => parsed(typeof (item as { id?: unknown } | null)?.id === "string" ? (item as { id: string }).id : "", { version: 1, ...(item as object) }));
  return found.every(item => item !== undefined) ? found as HostCredential[] : undefined;
}

export function parseRemoved(value: unknown): RemovedCredentials | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > credentialLimits.removed || entries.some(([id, at]) => !ID.test(id) || typeof at !== "string" || at.length > 40 || !Number.isFinite(Date.parse(at)))) return undefined;
  return Object.fromEntries(entries) as RemovedCredentials;
}

function specificity(credential: HostCredential, fullName: string): number {
  if (!credential.repositories) return 1;
  const name = fullName.toLowerCase();
  let best = 0;
  for (const pattern of credential.repositories) {
    const wanted = pattern.toLowerCase();
    if (wanted === name) best = Math.max(best, 1_000_000);
    else if (wanted.endsWith("/*") && name.startsWith(wanted.slice(0, -1))) best = Math.max(best, 1_000 + wanted.length);
  }
  return best;
}

const basic = (username: string, password: string): string => `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;

export function gitAuthorization(credential: HostCredential): string {
  if (credential.username !== undefined) return basic(credential.username, credential.token);
  switch (credential.provider) {
    case "github": case "github-enterprise": return basic("x-access-token", credential.token);
    case "gitlab": case "gitea": return basic("oauth2", credential.token);
    case "bitbucket": return basic("x-token-auth", credential.token);
    case "azure-devops": return basic("", credential.token);
    case "git": return basic("git", credential.token);
  }
}

export function apiAuthorization(credential: HostCredential, provider: CredentialedApiProvider): string {
  return provider === "azure-devops" ? basic("", credential.token) : `Bearer ${credential.token}`;
}

export function forgeAuthorization(repository: { provider: GitProvider }, credential: HostCredential): string {
  return repository.provider === "github" || repository.provider === "github-enterprise" ? `Bearer ${credential.token}` : apiAuthorization(credential, repository.provider as never);
}

export const apiHostOf = (repository: { provider: GitProvider; host: string }): string | undefined =>
  Object.keys(credentialedApiProviders).find(host => {
    const provider = credentialedApiProviders[host]!;
    return provider === "github" ? repository.provider === "github" : provider === "gitlab" ? repository.provider === "gitlab" && repository.host === "gitlab.com"
      : repository.provider === "azure-devops" && repository.host === "dev.azure.com";
  });

export class HostCredentials {
  readonly directory: string;
  readonly #seal: StateSeal;

  constructor(mesh: string) {
    this.directory = join(mesh, CREDENTIALS_DIRECTORY);
    this.#seal = StateSeal.for(dirname(mesh));
  }

  async list(): Promise<HostCredential[]> {
    let names: string[];
    try { names = await readdir(this.directory); } catch { return []; }
    const found: HostCredential[] = [];
    for (const name of names.sort()) {
      const id = /^([0-9a-f]{16})\.json$/.exec(name)?.[1];
      if (!id) continue;
      try {
        const path = join(this.directory, name);
        const stat = await lstat(path);
        if (!stat.isFile() || stat.size > credentialLimits.fileBytes) continue;
        const credential = parsed(id, JSON.parse(await this.#seal.read(path)));
        if (credential) found.push(credential);
      } catch { }
    }
    return found.sort((left, right) => (left.host < right.host ? -1 : left.host > right.host ? 1 : left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : left.id < right.id ? -1 : 1));
  }

  async removed(now: () => number = Date.now): Promise<RemovedCredentials> {
    let kept: RemovedCredentials = {};
    try { kept = parseRemoved((JSON.parse(await readFile(join(this.directory, REMOVED_FILE), "utf8")) as { removed?: unknown } | null)?.removed) ?? {}; } catch { }
    const oldest = now() - credentialLimits.removedDays * 86_400_000;
    return Object.fromEntries(Object.entries(kept).filter(([, at]) => Date.parse(at) > oldest));
  }

  async #forget(ids: RemovedCredentials, now: () => number): Promise<void> {
    if (!Object.keys(ids).length) return;
    const all = Object.entries({ ...ids, ...await this.removed(now) }).sort(([, left], [, right]) => (left < right ? 1 : -1)).slice(0, credentialLimits.removed);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writePrivate(join(this.directory, REMOVED_FILE), JSON.stringify({ version: 1, removed: Object.fromEntries(all) }), "replace");
  }

  async merge(theirs: readonly HostCredential[], removed: RemovedCredentials, now: () => number = Date.now): Promise<{ added: string[]; removed: string[] }> {
    const gone = { ...await this.removed(now), ...removed };
    const mine = await this.list();
    const dropped: string[] = [];
    for (const credential of mine) {
      if (gone[credential.id] === undefined) continue;
      await unlink(join(this.directory, `${credential.id}.json`)).catch(() => {});
      dropped.push(credential.id);
    }
    await this.#forget(removed, now);
    const added: string[] = [];
    let count = mine.length - dropped.length;
    for (const credential of theirs) {
      if (gone[credential.id] !== undefined || mine.some(item => item.id === credential.id) || count >= credentialLimits.credentials) continue;
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await this.#seal.write(join(this.directory, `${credential.id}.json`), JSON.stringify({ version: 1, ...credential }), "replace");
      added.push(credential.id);
      count++;
    }
    return { added, removed: dropped };
  }

  async keepOnly(origin: string): Promise<string[]> {
    const dropped: string[] = [];
    for (const credential of await this.list()) {
      if (credential.origin === undefined || credential.origin === origin) continue;
      await unlink(join(this.directory, `${credential.id}.json`)).catch(() => {});
      dropped.push(credential.id);
    }
    return dropped;
  }

  async add(given: NewCredential, now: () => number = Date.now, origin?: string): Promise<HostCredential> {
    const host = given.host.trim().toLowerCase();
    if (!validGitHost(host)) throw new CredentialRefused("A credential is for a host, such as github.com");
    if (given.provider !== undefined && !(gitProviders as readonly string[]).includes(given.provider)) throw new CredentialRefused(`A provider is one of ${gitProviders.join(", ")}`);
    const provider = (given.provider as GitProvider | undefined) ?? FORGES[host] ?? "git";
    const fixed = gitProviderHosts[provider].fixed;
    if (fixed !== null && fixed !== host) throw new CredentialRefused(`${provider} is on ${fixed}`);
    const token = given.token.trim();
    if (!token || token.length > credentialLimits.token || !TOKEN.test(token)) throw new CredentialRefused("A token is printable characters with no space, at most 4,096 of them");
    const account = (given.account ?? "").trim() || host;
    if (!ACCOUNT.test(account)) throw new CredentialRefused("An account's name is at most 100 characters");
    if (given.username !== undefined && !USERNAME.test(given.username)) throw new CredentialRefused("A user name has no space and no colon");
    const patterns = given.repositories?.map(item => item.trim()).filter(Boolean);
    if (patterns?.length && (patterns.length > credentialLimits.patterns || patterns.some(item => !PATTERN.test(item)))) {
      throw new CredentialRefused("A credential is limited to repositories by their names, such as owner/name, or owner/* for all of an owner's");
    }
    if ((await this.list()).length >= credentialLimits.credentials) throw new CredentialRefused(`A host keeps at most ${credentialLimits.credentials} credentials`);
    const credential: HostCredential = {
      id: randomBytes(8).toString("hex"), provider, host, account, token, ...(given.username !== undefined ? { username: given.username } : {}),
      ...(patterns?.length ? { repositories: patterns } : {}), createdAt: new Date(now()).toISOString(), ...(origin !== undefined ? { origin } : {}),
    };
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.#seal.write(join(this.directory, `${credential.id}.json`), JSON.stringify({ version: 1, ...credential }), "create");
    return credential;
  }

  async remove(id: string, now: () => number = Date.now): Promise<boolean> {
    if (!ID.test(id)) return false;
    try {
      await unlink(join(this.directory, `${id}.json`));
    } catch {
      return false;
    }
    await this.#forget({ [id]: new Date(now()).toISOString() }, now);
    return true;
  }

  async for(repository: { provider: GitProvider; host: string; fullName: string }, among?: ReadonlySet<string>): Promise<HostCredential | undefined> {
    let best: HostCredential | undefined;
    let score = 0;
    for (const credential of await this.list()) {
      if (credential.host !== repository.host || (among && !among.has(credential.id))) continue;
      const found = specificity(credential, repository.fullName);
      if (found > score) { best = credential; score = found; }
    }
    return best;
  }
}
