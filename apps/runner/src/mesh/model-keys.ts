import { randomBytes } from "node:crypto";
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
import { RecordsFull, SealedRecords, validOrigin, type RemovedRecords } from "./personal-records.js";

export const MODEL_KEYS_DIRECTORY = "model-keys";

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
    || (input.origin !== undefined && !validOrigin(input.origin))) return undefined;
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
  readonly #records: SealedRecords<HostModelKey>;

  constructor(mesh: string) {
    this.#records = new SealedRecords(mesh, MODEL_KEYS_DIRECTORY, {
      id: MODEL_KEY_ID, limits: { records: modelKeyLimits.keys, fileBytes: modelKeyLimits.fileBytes, removed: modelKeyLimits.removed, removedDays: modelKeyLimits.removedDays },
      parse: parsed, order: (left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : left.id < right.id ? -1 : 1),
    });
  }

  get directory(): string {
    return this.#records.directory;
  }

  list(): Promise<HostModelKey[]> {
    return this.#records.list();
  }

  get(id: string): Promise<HostModelKey | undefined> {
    return this.#records.get(id);
  }

  removed(now: () => number = Date.now): Promise<RemovedRecords> {
    return this.#records.removed(now);
  }

  async merge(theirs: readonly HostModelKey[], removed: RemovedRecords, now: () => number = Date.now, admits?: () => Promise<boolean>): Promise<{ added: string[]; removed: string[] }> {
    const merged = await this.#records.merge(theirs, removed, now, undefined, admits);
    return { added: merged.added, removed: merged.removed };
  }

  keepOnly(origin: string): Promise<string[]> {
    return this.#records.keepOnly(origin);
  }

  async add(given: NewModelKey, now: () => number = Date.now, origin?: string): Promise<HostModelKey> {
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
    const kept: HostModelKey = {
      id: randomBytes(8).toString("hex"), provider, name, key, ...(models ? { models } : {}), createdAt: new Date(now()).toISOString(), ...(origin !== undefined ? { origin } : {}),
    };
    try {
      return await this.#records.insert(kept);
    } catch (error) {
      if (error instanceof RecordsFull) throw new ModelKeyRefused(`A host keeps at most ${modelKeyLimits.keys} model keys`);
      throw error;
    }
  }

  remove(id: string, now: () => number = Date.now): Promise<boolean> {
    return this.#records.remove(id, now);
  }
}
