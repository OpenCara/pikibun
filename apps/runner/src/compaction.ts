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

export function compactionThreshold(settings: CompactionSettings | undefined, model: { provider: string; modelId: string }, contextWindow: number | undefined): number | undefined {
  if (!Number.isSafeInteger(contextWindow) || contextWindow! <= 0) return undefined;
  const override = settings?.modelOverrides?.[`${model.provider}/${model.modelId}`];
  if ((override?.enabled ?? settings?.enabled) === false) return undefined;
  const reserve = override?.reserveTokens ?? settings?.reserveTokens ?? PI_RESERVE_TOKENS;
  const background = override?.backgroundTokens ?? settings?.backgroundTokens ?? PI_BACKGROUND_TOKENS;
  return Math.max(0, contextWindow! - reserve - Math.max(0, background));
}

export function configuredCompaction(pi: CompactionSettings | undefined, configured: HostCompaction | undefined): CompactionSettings | undefined {
  if (!configured || (configured.reserveTokens === undefined && configured.keepRecentTokens === undefined && !configured.modelOverrides)) return pi;
  const { modelOverrides: overrides, ...overall } = configured;
  const merged: Record<string, Partial<Omit<CompactionSettings, "modelOverrides">>> = { ...pi?.modelOverrides };
  for (const [model, tokens] of Object.entries(overrides ?? {})) merged[model] = { ...merged[model], ...tokens };
  return { ...pi, ...overall, ...(Object.keys(merged).length ? { modelOverrides: merged } : {}) };
}
