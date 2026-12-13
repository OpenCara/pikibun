export const modelKeyProviders: Readonly<Record<string, string>> = Object.freeze({
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google Gemini",
  openrouter: "OpenRouter",
  xai: "xAI",
  groq: "Groq",
  mistral: "Mistral",
  deepseek: "DeepSeek",
  cerebras: "Cerebras",
  fireworks: "Fireworks",
  together: "Together AI",
  huggingface: "Hugging Face",
  moonshotai: "Moonshot AI",
  zai: "Z.ai",
  minimax: "MiniMax",
  nvidia: "NVIDIA",
  "vercel-ai-gateway": "Vercel AI Gateway",
  opencode: "OpenCode Zen",
});

export const modelKeyLimits = { keys: 50, key: 4096, name: 60, patterns: 50, pattern: 200, models: 100, removed: 2000, removedDays: 365, fileBytes: 64 * 1024 } as const;

export const modelKeyKinds = ["api", "subscription"] as const;
export type ModelKeyKind = (typeof modelKeyKinds)[number];

export interface ModelKeySummary {
  id: string;
  provider: string;
  name: string;
  kind: ModelKeyKind;
  hint: string;
  models?: string[];
  createdAt: string;
}

export const MODEL_KEY_ID = /^[0-9a-f]{16}$/;
const KEY = /^[\x21-\x7e]+$/;
const NAME = /^[^\x00-\x1f\x7f]+$/;
const PATTERN = /^[A-Za-z0-9~][A-Za-z0-9._:/@+~-]*\*?$/;
const KEYED = /^([a-z0-9-]{1,40})\.key-([0-9a-f]{16})$/;

export const modelKeyProvider = (value: unknown): value is string => typeof value === "string" && Object.hasOwn(modelKeyProviders, value);

export const modelKeyProviderName = (provider: string): string => (modelKeyProvider(provider) ? modelKeyProviders[provider]! : provider);

export const validModelKey = (value: unknown): value is string => typeof value === "string" && value.length <= modelKeyLimits.key && KEY.test(value);

export const validModelKeyName = (value: unknown): value is string => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= modelKeyLimits.name && NAME.test(value);

export const validModelPattern = (value: unknown): value is string => typeof value === "string" && value.length <= modelKeyLimits.pattern && PATTERN.test(value);

export function validModelPatterns(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= modelKeyLimits.patterns && value.every(validModelPattern) && new Set(value).size === value.length;
}

export function modelKeyKind(provider: string, key: string): ModelKeyKind {
  return provider === "anthropic" && key.startsWith("sk-ant-oat") ? "subscription" : "api";
}

export const modelKeyHint = (key: string): string => (key.length >= 12 ? key.slice(-4) : "");

export function modelMatches(patterns: readonly string[] | undefined, modelId: string): boolean {
  if (!patterns) return true;
  return patterns.some(pattern => (pattern.endsWith("*") ? modelId.startsWith(pattern.slice(0, -1)) : modelId === pattern));
}

export const keyedProvider = (provider: string, id: string): string => `${provider}.key-${id}`;

export function parseKeyedProvider(value: unknown): { provider: string; id: string } | undefined {
  const found = typeof value === "string" ? KEYED.exec(value) : null;
  return found && modelKeyProvider(found[1]) ? { provider: found[1]!, id: found[2]! } : undefined;
}

export function parseModelKeySummary(value: unknown): ModelKeySummary | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (typeof input.id !== "string" || !MODEL_KEY_ID.test(input.id) || !modelKeyProvider(input.provider) || !validModelKeyName(input.name)
    || !(modelKeyKinds as readonly unknown[]).includes(input.kind) || typeof input.hint !== "string" || input.hint.length > 4 || !KEY.test(input.hint || "x")
    || (input.models !== undefined && !validModelPatterns(input.models)) || typeof input.createdAt !== "string" || !Number.isFinite(Date.parse(input.createdAt))) return undefined;
  return {
    id: input.id, provider: input.provider, name: input.name, kind: input.kind as ModelKeyKind, hint: input.hint,
    ...(input.models ? { models: [...input.models as string[]] } : {}), createdAt: input.createdAt,
  };
}
