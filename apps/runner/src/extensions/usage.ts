import type { Usage } from "@earendil-works/pi-ai";

export const usageLimits = Object.freeze({ perHour: 600, name: 256, note: 256, tokens: 1e12, cost: 1e6 });

export interface ExtensionUsage {
  kind: string;
  provider: string;
  model: string;
  usage: Usage;
  note?: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function name(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value) ? value : undefined;
}

function amount(value: unknown, max: number): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max ? value : undefined;
}

const TOKENS = ["input", "output", "cacheRead", "cacheWrite"] as const;
const PARTS = ["cacheWrite1h", "reasoning", "imageOutput"] as const;
const COSTS = ["input", "output", "cacheRead", "cacheWrite"] as const;

function usageOf(value: unknown): Usage | string {
  if (!isObject(value)) return "its usage is an object of token counts and a cost";
  const tokens = {} as Record<(typeof TOKENS)[number], number>;
  for (const field of TOKENS) {
    const count = amount(value[field], usageLimits.tokens);
    if (count === undefined) return `its usage.${field} is a token count`;
    tokens[field] = count;
  }
  const parts: Partial<Record<(typeof PARTS)[number], number>> = {};
  for (const field of PARTS) {
    if (value[field] === undefined) continue;
    const count = amount(value[field], usageLimits.tokens);
    if (count === undefined) return `its usage.${field} is a token count`;
    parts[field] = count;
  }
  const sum = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  const totalTokens = value.totalTokens === undefined ? sum : amount(value.totalTokens, usageLimits.tokens);
  if (totalTokens === undefined) return "its usage.totalTokens is a token count";
  if (!isObject(value.cost)) return "its usage.cost is an object of amounts";
  const cost = {} as Usage["cost"];
  for (const field of COSTS) {
    const spent = amount(value.cost[field], usageLimits.cost);
    if (spent === undefined) return `its usage.cost.${field} is an amount`;
    cost[field] = spent;
  }
  const parted = cost.input + cost.output + cost.cacheRead + cost.cacheWrite;
  const total = value.cost.total === undefined ? parted : amount(value.cost.total, usageLimits.cost);
  if (total === undefined) return "its usage.cost.total is an amount";
  return { ...tokens, ...parts, totalTokens, cost: { ...cost, total } };
}

export function extensionUsage(value: unknown): ExtensionUsage | string {
  if (!isObject(value)) return "a usage record is an object";
  const kind = name(value.kind, usageLimits.name);
  if (!kind) return "its kind names where the usage comes from, such as \"subagent\"";
  const provider = name(value.provider, usageLimits.name);
  if (!provider) return "its provider names the model's provider";
  const model = name(value.model, usageLimits.name);
  if (!model) return "its model names the model";
  if (value.note !== undefined && !name(value.note, usageLimits.note)) return `its note is text of at most ${usageLimits.note} characters`;
  const usage = usageOf(value.usage);
  if (typeof usage === "string") return usage;
  return { kind, provider, model, usage, ...(value.note !== undefined ? { note: value.note as string } : {}) };
}
