import { assessTask, autoModelKey, modelTier, parseAutoModels, type TaskComplexity } from "./auto-mode.js";
import type { UserLogState } from "./user-log.js";

export const AUTO_MODELS_SETTING = "auto.models";

export function memberAutoModels(user: Pick<UserLogState, "settings"> | undefined, workspace: string): string[] | null {
  const value = user?.settings[AUTO_MODELS_SETTING];
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const chosen = (value as Record<string, unknown>)[workspace];
  if (!Array.isArray(chosen)) return null;
  return parseAutoModels(chosen.filter(item => typeof item === "string").join(",")) ?? null;
}

export function withMemberAutoModels(user: Pick<UserLogState, "settings"> | undefined, workspace: string, models: readonly string[] | null): Record<string, string[]> {
  const value = user?.settings[AUTO_MODELS_SETTING];
  const kept = value && typeof value === "object" && !Array.isArray(value) ? { ...value as Record<string, string[]> } : {};
  if (models === null) delete kept[workspace];
  else kept[workspace] = parseAutoModels(models.join(",")) ?? [];
  return kept;
}

const wantedTier: Record<TaskComplexity, 1 | 2 | 3> = { simple: 1, moderate: 2, complex: 3 };

export function autoPick<T extends { provider: string; modelId: string; name: string }>(task: string, candidates: readonly T[]): { model: T; complexity: TaskComplexity; reasons: string[] } | undefined {
  if (!candidates.length) return undefined;
  const assessed = assessTask(task);
  const want = wantedTier[assessed.complexity];
  const ranked = [...candidates].sort((left, right) => Math.abs(modelTier(left) - want) - Math.abs(modelTier(right) - want)
    || modelTier(right) - modelTier(left) || autoModelKey(left).localeCompare(autoModelKey(right)));
  return { model: ranked[0]!, complexity: assessed.complexity, reasons: assessed.signals.slice(0, 5) };
}
