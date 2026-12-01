import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { LocalModelSummary } from "../../../../packages/shared/src/connector.js";
import { newHostBuiltinExtensions, parseHostConfigChange, readHostConfig, type HostConfig } from "../../../../packages/shared/src/host-config.js";
import type { HostDirectoryListing } from "../../../../packages/shared/src/host-directory.js";
import type { HostHardware } from "../../../../packages/shared/src/hardware.js";
import { writePrivate } from "../private-file.js";
import { RunnerError } from "../protocol.js";

const FILE = "host.json";
const BYTES = 256 * 1024;
const DISABLED = 1000;

export const modelKey = (provider: string, modelId: string): string => JSON.stringify([provider, modelId]);

export interface HostDescription {
  config: HostConfig;
  models: LocalModelSummary[];
  disabledModels: LocalModelSummary[];
  platform: string;
  sandbox: boolean;
  unsandboxed: boolean;
  version?: string;
  hardware?: HostHardware;
}

export interface HostFacet {
  readonly unsandboxed: boolean;
  describe(): Promise<HostDescription>;
  configure(change: unknown): Promise<HostConfig>;
  model(provider: string, modelId: string, enabled: boolean): Promise<void>;
  directories(path: string): Promise<HostDirectoryListing>;
}

interface Kept { config: Record<string, unknown>; disabledModels: [string, string][] }

function kept(value: unknown): Kept {
  const input = value as { version?: unknown; config?: unknown; disabledModels?: unknown } | null;
  if (!input || typeof input !== "object" || Array.isArray(input) || input.version !== 1) return { config: {}, disabledModels: [] };
  const config = input.config && typeof input.config === "object" && !Array.isArray(input.config) ? input.config as Record<string, unknown> : {};
  const disabledModels = Array.isArray(input.disabledModels)
    ? input.disabledModels.filter((item): item is [string, string] => Array.isArray(item) && item.length === 2 && item.every(part => typeof part === "string" && part.length > 0 && part.length <= 200)).slice(0, DISABLED)
    : [];
  return { config, disabledModels };
}

export class HostSettings {
  readonly #path: string;
  #turn: Promise<unknown> = Promise.resolve();
  readonly #listeners = new Set<(config: HostConfig) => void>();

  constructor(directory: string) {
    this.#path = join(directory, FILE);
  }

  async #read(): Promise<Kept> {
    let text: string;
    try { text = await readFile(this.#path, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { config: {}, disabledModels: [] };
      throw error;
    }
    if (text.length > BYTES) return { config: {}, disabledModels: [] };
    try { return kept(JSON.parse(text)); }
    catch { return { config: {}, disabledModels: [] }; }
  }

  async #write(next: Kept): Promise<void> {
    await writePrivate(this.#path, `${JSON.stringify({ version: 1, ...next }, null, 2)}\n`, "replace");
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(work, work);
    this.#turn = done.catch(() => {});
    return done;
  }

  async config(): Promise<HostConfig> {
    const { config } = await this.#read();
    try { return readHostConfig({ builtinExtensions: [...newHostBuiltinExtensions], ...config }); }
    catch { return readHostConfig({ builtinExtensions: [...newHostBuiltinExtensions] }); }
  }

  change(input: unknown): Promise<HostConfig> {
    return this.#serial(async () => {
      let change: Partial<HostConfig>;
      try { change = parseHostConfigChange(input); }
      catch (error) { throw new RunnerError(400, error instanceof Error ? error.message : "Invalid host configuration"); }
      const before = await this.#read();
      await this.#write({ ...before, config: { ...before.config, ...change } });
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

  onChange(listener: (config: HostConfig) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }
}
