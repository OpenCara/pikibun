import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { InMemoryCredentialStore, type Api, type AssistantMessageEventStream, type Model } from "@earendil-works/pi-ai";
import { lazyStream } from "@earendil-works/pi-ai/api/lazy";
import { clampThinkingLevel, getSupportedThinkingLevels, type Models } from "@earendil-works/pi-ai/models";
import { builtinModels, getBuiltinModel, getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import type { LocalModelSummary } from "../../../../packages/shared/src/connector.js";
import {
  keyedProvider, MODEL_KEY_ID, modelKeyHint, modelKeyKind, modelKeyLimits, modelKeyProvider, modelKeyProviderName, modelKeyProviders, modelMatches, parseKeyedProvider, validModelKey, validModelKeyName,
  validModelPatterns, type ModelKeySummary,
} from "../../../../packages/shared/src/model-keys.js";
import { labelledName, modelSummary } from "../local-pi.js";
import { writePrivate } from "../private-file.js";
import { parseRemoved, type RemovedCredentials } from "./credentials.js";
import { StateSeal } from "./sealed.js";

export const MODEL_KEYS_DIRECTORY = "model-keys";

const REMOVED_FILE = "removed.json";
const DEVICE = /^[A-Za-z0-9_-]{43}$/;
const DEFAULT_LEVEL = "medium";

export interface HostModelKey {
  id: string;
  provider: string;
  name: string;
  key: string;
  models?: string[];
  createdAt: string;
  origin?: string;
}

export interface NewModelKey {
  provider: string;
  key: string;
  name?: string;
  models?: readonly string[];
}

export class ModelKeyRefused extends Error {}

export const modelKeySummary = (kept: HostModelKey): ModelKeySummary => ({
  id: kept.id, provider: kept.provider, name: kept.name, kind: modelKeyKind(kept.provider, kept.key), hint: modelKeyHint(kept.key),
  ...(kept.models ? { models: [...kept.models] } : {}), createdAt: kept.createdAt,
});

function parsed(id: string, value: unknown): HostModelKey | undefined {
  if (!MODEL_KEY_ID.test(id) || !value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (input.version !== 1 || input.id !== id || !modelKeyProvider(input.provider) || !validModelKeyName(input.name) || !validModelKey(input.key)
    || (input.models !== undefined && !validModelPatterns(input.models)) || typeof input.createdAt !== "string" || !Number.isFinite(Date.parse(input.createdAt))
    || (input.origin !== undefined && (typeof input.origin !== "string" || !DEVICE.test(input.origin)))) return undefined;
  return {
    id, provider: input.provider, name: input.name, key: input.key, ...(input.models !== undefined ? { models: [...input.models as string[]] } : {}),
    createdAt: input.createdAt, ...(input.origin !== undefined ? { origin: input.origin as string } : {}),
  };
}

export function parseModelKeys(value: unknown): HostModelKey[] | undefined {
  if (!Array.isArray(value) || value.length > modelKeyLimits.keys) return undefined;
  const found = value.map(item => parsed(typeof (item as { id?: unknown } | null)?.id === "string" ? (item as { id: string }).id : "", { version: 1, ...(item as object) }));
  return found.every(item => item !== undefined) ? found as HostModelKey[] : undefined;
}

export function keyCatalog(provider: string, patterns?: readonly string[]): Model<Api>[] {
  if (!modelKeyProvider(provider)) return [];
  return (getBuiltinModels(provider as never) as unknown as Model<Api>[]).filter(model => modelMatches(patterns, model.id))
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

export function keyedModels(key: Pick<HostModelKey, "id" | "provider" | "name" | "models">): LocalModelSummary[] {
  const found: LocalModelSummary[] = [];
  for (const model of keyCatalog(key.provider, key.models).slice(0, modelKeyLimits.models)) {
    try {
      found.push(modelSummary({ provider: keyedProvider(key.provider, key.id), modelId: model.id, name: labelledName(model.name, key.name),
        thinkingLevels: getSupportedThinkingLevels(model), thinkingLevel: clampThinkingLevel(model, DEFAULT_LEVEL) }));
    } catch { }
  }
  return found;
}

export function keyedModel(provider: string, modelId: string): Model<Api> | undefined {
  const keyed = parseKeyedProvider(provider);
  const model = keyed ? getBuiltinModel(keyed.provider as never, modelId as never) as unknown as Model<Api> | undefined : undefined;
  return model ? { ...model, provider } : undefined;
}

export function keyedThinkingLevel(provider: string, modelId: string): LocalModelSummary["thinkingLevel"] {
  const model = keyedModel(provider, modelId);
  return model ? clampThinkingLevel(model, DEFAULT_LEVEL) : undefined;
}

export type ModelKeyAccess = (provider: string, modelId: string) => Promise<HostModelKey>;

let builtin: Models | undefined;
const builtinCatalog = (): Models => (builtin ??= builtinModels({ credentials: new InMemoryCredentialStore() }));

export function withModelKeys(base: Models | undefined, access: ModelKeyAccess, keyed: () => Models = builtinCatalog): Models {
  const real = <T extends Model<Api>>(model: T): { model: T; provider: string } | undefined => {
    const found = parseKeyedProvider(model.provider);
    return found ? { model: { ...model, provider: found.provider }, provider: found.provider } : undefined;
  };
  const missing = (): never => { throw new Error("This session's host offers no models of its own, only those of its person's keys"); };
  const target = base ?? new Proxy({} as Models, { get: () => missing });
  const streamed = (kind: "stream" | "streamSimple") => (model: Model<Api>, context: Parameters<Models["streamSimple"]>[1], options?: Parameters<Models["streamSimple"]>[2]): AssistantMessageEventStream => {
    const found = real(model);
    if (!found) return (target[kind] as Models["streamSimple"])(model, context, options);
    return lazyStream(model, async () => {
      const kept = await access(model.provider, model.id);
      return (keyed()[kind] as Models["streamSimple"])(found.model, context, { ...options, apiKey: kept.key });
    }, undefined, options?.signal);
  };
  const stream = streamed("stream");
  const streamSimple = streamed("streamSimple");
  const own: Partial<Models> = {
    getModel: (provider, id) => (parseKeyedProvider(provider) ? keyedModel(provider, id) : base?.getModel(provider, id)),
    getModels: provider => (provider !== undefined && parseKeyedProvider(provider) ? keyCatalog(parseKeyedProvider(provider)!.provider).map(model => ({ ...model, provider }))
      : base?.getModels(provider) ?? []),
    stream: stream as Models["stream"],
    complete: ((model: Model<Api>, context: Parameters<Models["streamSimple"]>[1], options?: Parameters<Models["streamSimple"]>[2]) => stream(model, context, options).result()) as Models["complete"],
    streamSimple,
    completeSimple: (model, context, options) => streamSimple(model, context, options).result(),
  };
  return new Proxy(target, {
    get: (object, key) => {
      if (Object.hasOwn(own, key)) return own[key as keyof Models];
      const value: unknown = Reflect.get(object, key, object);
      return typeof value === "function" ? value.bind(object) : value;
    },
  });
}

export class HostModelKeys {
  readonly directory: string;
  readonly #seal: StateSeal;
  #changing: Promise<unknown> = Promise.resolve();

  constructor(mesh: string) {
    this.directory = join(mesh, MODEL_KEYS_DIRECTORY);
    this.#seal = StateSeal.for(dirname(mesh));
  }

  #serial<T>(change: () => Promise<T>): Promise<T> {
    const done = this.#changing.then(change, change);
    this.#changing = done.catch(() => undefined);
    return done;
  }

  async list(): Promise<HostModelKey[]> {
    let names: string[];
    try { names = await readdir(this.directory); } catch { return []; }
    const found: HostModelKey[] = [];
    for (const name of names.sort()) {
      const id = /^([0-9a-f]{16})\.json$/.exec(name)?.[1];
      if (!id) continue;
      try {
        const path = join(this.directory, name);
        const stat = await lstat(path);
        if (!stat.isFile() || stat.size > modelKeyLimits.fileBytes) continue;
        const kept = parsed(id, JSON.parse(await this.#seal.read(path)));
        if (kept) found.push(kept);
      } catch { }
    }
    return found.sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : left.id < right.id ? -1 : 1));
  }

  async get(id: string): Promise<HostModelKey | undefined> {
    return MODEL_KEY_ID.test(id) ? (await this.list()).find(item => item.id === id) : undefined;
  }

  async removed(now: () => number = Date.now): Promise<RemovedCredentials> {
    let kept: RemovedCredentials = {};
    try { kept = parseRemoved((JSON.parse(await readFile(join(this.directory, REMOVED_FILE), "utf8")) as { removed?: unknown } | null)?.removed) ?? {}; } catch { }
    const oldest = now() - modelKeyLimits.removedDays * 86_400_000;
    return Object.fromEntries(Object.entries(kept).filter(([, at]) => Date.parse(at) > oldest));
  }

  async #forget(ids: RemovedCredentials, now: () => number): Promise<void> {
    if (!Object.keys(ids).length) return;
    const all = Object.entries({ ...ids, ...await this.removed(now) }).sort(([, left], [, right]) => (left < right ? 1 : -1)).slice(0, modelKeyLimits.removed);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writePrivate(join(this.directory, REMOVED_FILE), JSON.stringify({ version: 1, removed: Object.fromEntries(all) }), "replace");
  }

  merge(theirs: readonly HostModelKey[], removed: RemovedCredentials, now: () => number = Date.now): Promise<{ added: string[]; removed: string[] }> {
    return this.#serial(() => this.#merge(theirs, removed, now));
  }

  async #merge(theirs: readonly HostModelKey[], removed: RemovedCredentials, now: () => number): Promise<{ added: string[]; removed: string[] }> {
    const gone = { ...await this.removed(now), ...removed };
    const mine = await this.list();
    const dropped: string[] = [];
    for (const kept of mine) {
      if (gone[kept.id] === undefined) continue;
      await unlink(join(this.directory, `${kept.id}.json`)).catch(() => {});
      dropped.push(kept.id);
    }
    await this.#forget(removed, now);
    const added: string[] = [];
    let count = mine.length - dropped.length;
    for (const kept of theirs) {
      if (gone[kept.id] !== undefined || mine.some(item => item.id === kept.id) || count >= modelKeyLimits.keys) continue;
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await this.#seal.write(join(this.directory, `${kept.id}.json`), JSON.stringify({ version: 1, ...kept }), "replace");
      added.push(kept.id);
      count++;
    }
    return { added, removed: dropped };
  }

  keepOnly(origin: string): Promise<string[]> {
    return this.#serial(() => this.#keepOnly(origin));
  }

  async #keepOnly(origin: string): Promise<string[]> {
    const dropped: string[] = [];
    for (const kept of await this.list()) {
      if (kept.origin === undefined || kept.origin === origin) continue;
      await unlink(join(this.directory, `${kept.id}.json`)).catch(() => {});
      dropped.push(kept.id);
    }
    return dropped;
  }

  add(given: NewModelKey, now: () => number = Date.now, origin?: string): Promise<HostModelKey> {
    return this.#serial(() => this.#add(given, now, origin));
  }

  async #add(given: NewModelKey, now: () => number, origin?: string): Promise<HostModelKey> {
    const provider = typeof given.provider === "string" ? given.provider.trim().toLowerCase() : "";
    if (!modelKeyProvider(provider)) throw new ModelKeyRefused(`A model key is for one of ${Object.keys(modelKeyProviders).join(", ")}`);
    const key = typeof given.key === "string" ? given.key.trim() : "";
    if (!key || !validModelKey(key)) throw new ModelKeyRefused(`A key is printable characters with no space, at most ${modelKeyLimits.key.toLocaleString("en-US")} of them`);
    const name = (typeof given.name === "string" ? given.name.replace(/\s+/g, " ").trim() : "") || modelKeyProviderName(provider);
    if (!validModelKeyName(name)) throw new ModelKeyRefused(`A key's name is at most ${modelKeyLimits.name} characters`);
    const patterns = given.models?.map(item => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
    const models = patterns?.length ? [...new Set(patterns)] : undefined;
    if (models && !validModelPatterns(models)) {
      throw new ModelKeyRefused(`A key is limited to models by their IDs, or a beginning and *, at most ${modelKeyLimits.patterns} of them`);
    }
    const catalog = keyCatalog(provider, models);
    const whole = keyCatalog(provider).length;
    if (!catalog.length) throw new ModelKeyRefused(models ? `None of ${modelKeyProviderName(provider)}'s models matches those` : `This host's Pi knows no model of ${modelKeyProviderName(provider)}`);
    if (catalog.length > modelKeyLimits.models) {
      throw new ModelKeyRefused(`${modelKeyProviderName(provider)} has ${whole} models${models ? `, and those match ${catalog.length}` : ""}: name at most ${modelKeyLimits.models} of them to use with this key`);
    }
    if ((await this.list()).length >= modelKeyLimits.keys) throw new ModelKeyRefused(`A host keeps at most ${modelKeyLimits.keys} model keys`);
    const kept: HostModelKey = {
      id: randomBytes(8).toString("hex"), provider, name, key, ...(models ? { models } : {}), createdAt: new Date(now()).toISOString(), ...(origin !== undefined ? { origin } : {}),
    };
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.#seal.write(join(this.directory, `${kept.id}.json`), JSON.stringify({ version: 1, ...kept }), "create");
    return kept;
  }

  remove(id: string, now: () => number = Date.now): Promise<boolean> {
    return this.#serial(() => this.#remove(id, now));
  }

  async #remove(id: string, now: () => number): Promise<boolean> {
    if (!MODEL_KEY_ID.test(id)) return false;
    const path = join(this.directory, `${id}.json`);
    try {
      if (!(await lstat(path)).isFile()) return false;
    } catch {
      return false;
    }
    await this.#forget({ [id]: new Date(now()).toISOString() }, now);
    try {
      await unlink(path);
    } catch {
      return false;
    }
    return true;
  }
}
