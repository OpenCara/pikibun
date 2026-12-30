import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { LocalModelSummary } from "../../../../packages/shared/src/connector.js";
import {
  applyHostDefaults, hostSettingGroup, isProfileHostSetting, newHostBuiltinExtensions, parseHostConfigChange, readHostConfig, type GpuKind, type HostConfig, type HostDefaults,
  type HostProfileSettings,
} from "../../../../packages/shared/src/host-config.js";
import type { HostDirectoryListing } from "../../../../packages/shared/src/host-directory.js";
import type { HostHardware } from "../../../../packages/shared/src/hardware.js";
import type { HostExtensionsReport } from "../../../../packages/shared/src/host-extensions.js";
import { writePrivate } from "../private-file.js";
import { RunnerError } from "../protocol.js";

const FILE = "host.json";
const BYTES = 256 * 1024;
const DISABLED = 1000;
const GRANTS = 256;
const LOG_ID = /^[A-Za-z0-9_-]{43}$/;

export interface HostGrant {
  workspace: string;
  person?: string;
  hostSessions?: true;
  expiresAt?: string;
  createdAt: string;
}

function hostGrant(value: unknown): HostGrant | undefined {
  const input = value as Record<string, unknown> | null;
  if (!input || typeof input !== "object" || Array.isArray(input) || typeof input.workspace !== "string" || !LOG_ID.test(input.workspace)
    || (input.person !== undefined && (typeof input.person !== "string" || !LOG_ID.test(input.person)))
    || (input.hostSessions !== undefined && input.hostSessions !== true)
    || (input.expiresAt !== undefined && (typeof input.expiresAt !== "string" || input.expiresAt.length > 40 || !Number.isFinite(Date.parse(input.expiresAt))))
    || typeof input.createdAt !== "string" || input.createdAt.length > 40 || !Number.isFinite(Date.parse(input.createdAt))) return undefined;
  return { workspace: input.workspace, ...(input.person ? { person: input.person as string } : {}), ...(input.hostSessions ? { hostSessions: true as const } : {}),
    ...(input.expiresAt ? { expiresAt: new Date(input.expiresAt as string).toISOString() } : {}), createdAt: input.createdAt };
}

export const modelKey = (provider: string, modelId: string): string => JSON.stringify([provider, modelId]);

export interface HostDescription {
  config: HostConfig;
  models: LocalModelSummary[];
  disabledModels: LocalModelSummary[];
  platform: string;
  sandbox: boolean;
  unsandboxed: boolean;
  gpu?: GpuKind;
  version?: string;
  hardware?: HostHardware;
  grants: HostGrant[];
  profile?: HostProfileSettings;
  extensions?: HostExtensionsReport;
  extensionModels?: true;
  modelCalls?: true;
  extensionFileWorkspaces?: true;
}

export interface HostFacet {
  readonly unsandboxed: boolean;
  readonly version?: string;
  describe(): Promise<HostDescription>;
  hardware?(): Promise<{ hardware: HostHardware; gpu: boolean } | undefined>;
  config?(): Promise<HostConfig>;
  configure(change: unknown): Promise<HostConfig>;
  model(provider: string, modelId: string, enabled: boolean): Promise<void>;
  directories(path: string): Promise<HostDirectoryListing>;
  grant(input: unknown): Promise<HostGrant[]>;
  revoke(input: unknown): Promise<HostGrant[]>;
  extension?(action: "install" | "remove", source: string): Promise<HostExtensionsReport>;
  granted(workspaces: readonly string[], person: string): Promise<{ commands: boolean; sessions: boolean }>;
}

interface Kept { config: Record<string, unknown>; disabledModels: [string, string][]; grants: HostGrant[] }

const NOTHING: Kept = { config: {}, disabledModels: [], grants: [] };

function kept(value: unknown): Kept {
  const input = value as { version?: unknown; config?: unknown; disabledModels?: unknown } | null;
  if (!input || typeof input !== "object" || Array.isArray(input) || input.version !== 1) return { ...NOTHING };
  const config = input.config && typeof input.config === "object" && !Array.isArray(input.config) ? input.config as Record<string, unknown> : {};
  const disabledModels = Array.isArray(input.disabledModels)
    ? input.disabledModels.filter((item): item is [string, string] => Array.isArray(item) && item.length === 2 && item.every(part => typeof part === "string" && part.length > 0 && part.length <= 200)).slice(0, DISABLED)
    : [];
  const grants = (Array.isArray((input as { grants?: unknown }).grants) ? (input as { grants: unknown[] }).grants : []).flatMap(item => hostGrant(item) ?? []).slice(0, GRANTS);
  return { config, disabledModels, grants };
}

export class HostSettings {
  readonly #path: string;
  #turn: Promise<unknown> = Promise.resolve();
  readonly #listeners = new Set<(config: HostConfig) => void>();
  #defaults: () => Promise<HostDefaults> = () => Promise.resolve({});

  constructor(directory: string) {
    this.#path = join(directory, FILE);
  }

  async #read(): Promise<Kept> {
    let text: string;
    try { text = await readFile(this.#path, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...NOTHING };
      throw error;
    }
    if (text.length > BYTES) return { ...NOTHING };
    try { return kept(JSON.parse(text)); }
    catch { return { ...NOTHING }; }
  }

  async #write(next: Kept): Promise<void> {
    const { grants, ...rest } = next;
    await writePrivate(this.#path, `${JSON.stringify({ version: 1, ...rest, ...(grants.length ? { grants } : {}) }, null, 2)}\n`, "replace");
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(work, work);
    this.#turn = done.catch(() => {});
    return done;
  }

  follow(defaults: () => Promise<HostDefaults>): void {
    this.#defaults = defaults;
  }

  async #profile(): Promise<HostDefaults> {
    try { return await this.#defaults(); }
    catch { return {}; }
  }

  async config(): Promise<HostConfig> {
    const { config } = await this.#read();
    const applied = applyHostDefaults(config, await this.#profile()).config;
    for (const given of [applied, config, {}]) {
      try { return readHostConfig({ builtinExtensions: [...newHostBuiltinExtensions], ...given }); }
      catch { continue; }
    }
    return readHostConfig({});
  }

  async profile(): Promise<HostProfileSettings | undefined> {
    return applyHostDefaults((await this.#read()).config, await this.#profile()).profile;
  }

  change(input: unknown): Promise<HostConfig> {
    return this.#serial(async () => {
      const given = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : undefined;
      const followed = given ? Object.keys(given).filter(key => given[key] === null) : [];
      if (followed.some(key => !isProfileHostSetting(key))) throw new RunnerError(400, "Only the settings a person's profile sets go back to following it");
      const rest = given ? Object.fromEntries(Object.entries(given).filter(([, value]) => value !== null)) : input;
      let change: Partial<HostConfig> = {};
      if (!given || !followed.length || Object.keys(rest as object).length) {
        try { change = parseHostConfigChange(rest); }
        catch (error) { throw new RunnerError(400, error instanceof Error ? error.message : "Invalid host configuration"); }
      }
      const before = await this.#read();
      const dropped = new Set<string>(followed.flatMap(key => isProfileHostSetting(key) ? hostSettingGroup(key) : []));
      const kept = Object.fromEntries(Object.entries(before.config).filter(([key]) => !dropped.has(key)));
      await this.#write({ ...before, config: { ...kept, ...change } });
      const config = await this.config();
      for (const listener of this.#listeners) listener(config);
      return config;
    });
  }

  async disabled(): Promise<Set<string>> {
    return new Set((await this.#read()).disabledModels.map(([provider, modelId]) => modelKey(provider, modelId)));
  }

  setModel(provider: string, modelId: string, enabled: boolean): Promise<void> {
    return this.#serial(async () => {
      const before = await this.#read();
      const others = before.disabledModels.filter(item => item[0] !== provider || item[1] !== modelId);
      if (!enabled && others.length >= DISABLED) throw new RunnerError(400, `A host turns off at most ${DISABLED} models`);
      await this.#write({ ...before, disabledModels: enabled ? others : [...others, [provider, modelId]] });
    });
  }

  async grants(now: number = Date.now()): Promise<HostGrant[]> {
    return (await this.#read()).grants.filter(grant => !grant.expiresAt || Date.parse(grant.expiresAt) > now);
  }

  grant(input: unknown, now: number = Date.now()): Promise<HostGrant[]> {
    return this.#serial(async () => {
      const given = input as Record<string, unknown> | null;
      const made = given && typeof given === "object" && !Array.isArray(given) && Object.keys(given).every(key => ["workspace", "person", "hostSessions", "expiresAt"].includes(key))
        && (given.hostSessions === undefined || typeof given.hostSessions === "boolean")
        ? hostGrant({ workspace: given.workspace, ...(given.person === undefined ? {} : { person: given.person }), ...(given.hostSessions === true ? { hostSessions: true } : {}),
          ...(given.expiresAt === undefined ? {} : { expiresAt: given.expiresAt }), createdAt: new Date(now).toISOString() })
        : undefined;
      if (!made) throw new RunnerError(400, "A grant names a workspace and, where it is for one member, that person; it may let them start sessions on the host, and may end at a time");
      if (made.expiresAt && Date.parse(made.expiresAt) <= now) throw new RunnerError(400, "A grant ends at a time that is still to come");
      const before = await this.#read();
      const others = before.grants.filter(grant => (!grant.expiresAt || Date.parse(grant.expiresAt) > now) && (grant.workspace !== made.workspace || grant.person !== made.person));
      if (others.length >= GRANTS) throw new RunnerError(400, `A host keeps at most ${GRANTS} grants`);
      await this.#write({ ...before, grants: [...others, made] });
      return [...others, made];
    });
  }

  revoke(input: unknown, now: number = Date.now()): Promise<HostGrant[]> {
    return this.#serial(async () => {
      const given = input as Record<string, unknown> | null;
      if (!given || typeof given !== "object" || Array.isArray(given) || Object.keys(given).some(key => key !== "workspace" && key !== "person") || typeof given.workspace !== "string"
        || (given.person !== undefined && typeof given.person !== "string")) throw new RunnerError(400, "Name the grant by its workspace and, where it is one member's, that person");
      const before = await this.#read();
      const left = before.grants.filter(grant => (!grant.expiresAt || Date.parse(grant.expiresAt) > now) && (grant.workspace !== given.workspace || grant.person !== given.person));
      await this.#write({ ...before, grants: left });
      return left;
    });
  }

  async granted(workspaces: readonly string[], person: string, now: number = Date.now()): Promise<{ commands: boolean; sessions: boolean }> {
    const found = (await this.grants(now)).filter(grant => workspaces.includes(grant.workspace) && (grant.person === undefined || grant.person === person));
    return { commands: found.length > 0, sessions: found.some(grant => grant.hostSessions === true) && (await this.config()).hostSessions };
  }

  onChange(listener: (config: HostConfig) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }
}
