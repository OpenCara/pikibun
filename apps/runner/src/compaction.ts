import { DEFAULT_COMPACTION_POLICY, type CompactionSettings } from "@earendil-works/pi-durable";
import type { CompactionFailure } from "../../../packages/shared/src/types.js";
import type { HostCompaction } from "../../../packages/shared/src/host-config.js";

const compactionFailures: ReadonlyMap<string, CompactionFailure> = new Map([
  ["Compaction failed: Summarization hit the token limit; the summary is incomplete", "token_limit"],
  ["Compaction failed: Summarization attempted to call a tool", "tool_call"],
  ["Compaction failed: Summarization produced no text", "no_text"],
  ["Compaction was aborted", "aborted"],
]);

export function compactionFailure(detail: unknown): CompactionFailure | undefined {
  return typeof detail === "string" ? compactionFailures.get(detail) : undefined;
}

export const PI_RESERVE_TOKENS = DEFAULT_COMPACTION_POLICY.reserveTokens;
export const PI_BACKGROUND_TOKENS = DEFAULT_COMPACTION_POLICY.backgroundTokens;
export const REASONING_RESERVE_TOKENS = 65_536;

export function reasoningReserveTokens(model: { reasoning?: boolean; contextWindow?: number }): number | undefined {
  if (!model.reasoning || !Number.isSafeInteger(model.contextWindow) || model.contextWindow! <= 0) return undefined;
  const reserve = Math.min(REASONING_RESERVE_TOKENS, Math.floor(model.contextWindow! / 10));
  return reserve > PI_RESERVE_TOKENS ? reserve : undefined;
}

export function hostCompaction(host: CompactionSettings | undefined, models: Iterable<{ provider: string; id: string; reasoning?: boolean; contextWindow?: number }>): CompactionSettings | undefined {
  if (host?.reserveTokens !== undefined) return host;
  const overrides: Record<string, Partial<Omit<CompactionSettings, "modelOverrides">>> = {};
  for (const model of models) {
    const key = `${model.provider}/${model.id}`;
    const reserveTokens = reasoningReserveTokens(model);
    if (reserveTokens !== undefined && host?.modelOverrides?.[key]?.reserveTokens === undefined) overrides[key] = { reserveTokens };
  }
  if (!Object.keys(overrides).length) return host;
  const modelOverrides: Record<string, Partial<Omit<CompactionSettings, "modelOverrides">>> = { ...overrides };
  for (const [key, override] of Object.entries(host?.modelOverrides ?? {})) modelOverrides[key] = { ...overrides[key], ...override };
  return { ...host, modelOverrides };
}

export function compactionThreshold(settings: CompactionSettings | undefined, model: { provider: string; modelId: string }, contextWindow: number | undefined): number | undefined {
  if (!Number.isSafeInteger(contextWindow) || contextWindow! <= 0) return undefined;
  const override = settings?.modelOverrides?.[`${model.provider}/${model.modelId}`];
  if ((override?.enabled ?? settings?.enabled) === false) return undefined;
  const reserve = override?.reserveTokens ?? settings?.reserveTokens ?? PI_RESERVE_TOKENS;
  const background = override?.backgroundTokens ?? settings?.backgroundTokens ?? PI_BACKGROUND_TOKENS;
  return Math.max(0, contextWindow! - reserve - Math.max(0, background));
}

export function modelCompactsAt(settings: CompactionSettings | undefined, model: { provider: string; modelId: string; contextWindow?: number }, reasoning: boolean | undefined): number | undefined {
  if (model.contextWindow === undefined) return undefined;
  const effective = hostCompaction(settings, [{ provider: model.provider, id: model.modelId, reasoning, contextWindow: model.contextWindow }]);
  return compactionThreshold(effective, model, model.contextWindow);
}

export function configuredCompaction(pi: CompactionSettings | undefined, configured: HostCompaction | undefined): CompactionSettings | undefined {
  if (!configured || (configured.reserveTokens === undefined && configured.keepRecentTokens === undefined && !configured.modelOverrides)) return pi;
  const { modelOverrides: overrides, ...overall } = configured;
  const merged: Record<string, Partial<Omit<CompactionSettings, "modelOverrides">>> = { ...pi?.modelOverrides };
  for (const [model, tokens] of Object.entries(overrides ?? {})) merged[model] = { ...merged[model], ...tokens };
  return { ...pi, ...overall, ...(Object.keys(merged).length ? { modelOverrides: merged } : {}) };
}
