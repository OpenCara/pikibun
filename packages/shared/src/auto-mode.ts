import type { LocalModelSummary } from "./connector.js";
import type { ThinkingLevel } from "./types.js";

export const AUTO_MODE_SOURCE = "piki:auto-mode";
export const AUTO_TASK_LIMIT = 32_000;

export const AUTO_MODE_MODELS_SETTING = "models";
export const AUTO_MODE_MODELS_LIMIT = 50;

export function parseAutoModels(setting: unknown): string[] | undefined {
  if (typeof setting !== "string") return undefined;
  const entries = setting.split(/[,|\n]+/).map(item => item.trim()).filter(Boolean);
  if (!entries.length) return undefined;
  return [...new Set(entries.filter(item => item.length <= 200 && !/[\x00-\x1f\x7f]/.test(item)))].slice(0, AUTO_MODE_MODELS_LIMIT);
}

export function autoModeModels(extensions: readonly { source: string; enabled: boolean; settings?: Readonly<Record<string, unknown>> }[]): string[] | undefined {
  return parseAutoModels(extensions.find(item => item.source === AUTO_MODE_SOURCE)?.settings?.[AUTO_MODE_MODELS_SETTING]);
}

function globMatches(pattern: string, value: string): boolean {
  if (!/[*?]/.test(pattern)) return pattern.toLowerCase() === value.toLowerCase();
  const expression = pattern.split("").map(char => char === "*" ? ".*" : char === "?" ? "." : char.replace(/[\\^$.|+()[\]{}]/g, "\\$&")).join("");
  return new RegExp(`^${expression}$`, "i").test(value);
}

export function autoModelPatternMatches(pattern: string, model: { provider: string; modelId: string }): boolean {
  return pattern.includes("/") ? globMatches(pattern, `${model.provider}/${model.modelId}`) : globMatches(pattern, model.modelId);
}

export function autoModelsText(patterns: readonly string[]): string {
  return patterns.length ? patterns.join(", ") : "none it can read";
}

export function autoModelAllowed(patterns: readonly string[] | undefined, model: { provider: string; modelId: string }): boolean {
  return patterns === undefined || patterns.some(pattern => autoModelPatternMatches(pattern, model));
}

export interface MemberAutoModels {
  selected: string[] | null;
  workspace: string[] | null;
}

export function autoModelKey(model: { provider: string; modelId: string }): string {
  return `${model.provider}/${model.modelId}`;
}

export const taskComplexities = ["simple", "moderate", "complex"] as const;
export type TaskComplexity = (typeof taskComplexities)[number];

export interface TaskAssessment {
  complexity: TaskComplexity;
  score: number;
  signals: string[];
  gpu: boolean;
}

interface Term { pattern: RegExp; weight: number; signal: string }

const terms: readonly Term[] = [
  { pattern: /\barchitect/i, weight: 2, signal: "architecture" },
  { pattern: /\b(re)?design(s|ing)?\b/i, weight: 2, signal: "design" },
  { pattern: /\brefactor/i, weight: 2, signal: "a refactor" },
  { pattern: /\bmigrat/i, weight: 2, signal: "a migration" },
  { pattern: /\brewrit/i, weight: 2, signal: "a rewrite" },
  { pattern: /\bfrom scratch\b/i, weight: 2, signal: "from scratch" },
  { pattern: /\bimplement/i, weight: 1, signal: "an implementation" },
  { pattern: /\b(concurren|race condition|deadlock|thread[- ]safe)/i, weight: 2, signal: "concurrency" },
  { pattern: /\b(security|vulnerab|exploit|authenticat|authoriz|encrypt)/i, weight: 2, signal: "security" },
  { pattern: /\b(performance|optimi[sz]|latency|memory leak|profil)/i, weight: 2, signal: "performance" },
  { pattern: /\b(debug|investigat|root cause|diagnos)/i, weight: 2, signal: "an investigation" },
  { pattern: /\b(distributed|scalab|scaling|cluster)/i, weight: 2, signal: "scale" },
  { pattern: /\b(algorithm|protocol|compiler|parser)/i, weight: 2, signal: "algorithms" },
  { pattern: /\b(end[- ]to[- ]end|integrat)/i, weight: 1, signal: "integration" },
  { pattern: /\b(across|throughout|entire|whole)\b[^.\n]{0,200}\b(codebase|repo|repository|repositories|project|files|modules|services)\b/i, weight: 2, signal: "the whole codebase" },
  { pattern: /\b(multiple|several|many)\b/i, weight: 1, signal: "several parts" },
  { pattern: /\b(complex|hard|difficult|large|big|major|deep|thorough|comprehensive|carefully)\b/i, weight: 2, signal: "asks for depth" },
  { pattern: /\b(add|create|build|support|feature|endpoint|extension|plugin)\b/i, weight: 1, signal: "a feature" },
  { pattern: /\b(dropdown|button|screen|form|page|ui|component|dialog)\b/i, weight: 1, signal: "interface work" },
  { pattern: /\b(fix|bug|error|fails?|failing|broken|crash)/i, weight: 1, signal: "a fix" },
  { pattern: /\b(tests?|testing|spec)\b/i, weight: 1, signal: "tests" },
  { pattern: /\b(typo|spelling|grammar)/i, weight: -2, signal: "a typo" },
  { pattern: /\brename\b/i, weight: -1, signal: "a rename" },
  { pattern: /\b(explain|summari[sz]e|describe|list|show me|tell me|look up|translate)\b/i, weight: -2, signal: "a question" },
  { pattern: /\b(readme|changelog|comment|bump)\b/i, weight: -1, signal: "docs" },
  { pattern: /\b(quick|small|simple|tiny|minor|trivial|one[- ]line)\b/i, weight: -2, signal: "says it is small" },
];

const QUESTION = /^\s*(what|why|how|where|who|when|which|is|are|does|do|can|could|should)\b[^\n]*\?\s*$/i;
const LIST_ITEM = /^\s*([-*•]|\d+[.)])\s+/;
const FILE_NAME = /^[\w./-]{0,200}\.(ts|tsx|js|jsx|mjs|py|rs|go|java|kt|swift|cs|cpp|cc|c|h|rb|php|sql|ya?ml|json|toml|md)$/i;
const TOKEN_EDGES = /^[^\w./-]+|[^\w./-]+$/g;

function fileNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const word of text.split(/\s+/)) {
    if (word.length > 256) continue;
    const token = word.replace(TOKEN_EDGES, "").replace(/[.]+$/, "");
    if (FILE_NAME.test(token)) names.add(token.toLowerCase());
  }
  return names;
}
const GPU = /\b(gpus?|cuda|nvidia|rocm|tpu|pytorch|tensorflow|jax|fine[- ]?tun\w*|train(ing)?\s+(a\s+|the\s+)?models?|inference)\b/i;

export function assessTask(task: string): TaskAssessment {
  const text = task.slice(0, AUTO_TASK_LIMIT).trim();
  if (!text) return { complexity: "moderate", score: 2, signals: ["no task yet"], gpu: false };
  const signals: string[] = [];
  let score = 1;
  const words = text.split(/\s+/).filter(Boolean).length;
  const length = words > 200 ? 3 : words > 80 ? 2 : words > 35 ? 1 : 0;
  if (length) { score += length; signals.push(words > 80 ? "a long description" : "a detailed description"); }
  const items = text.split("\n").filter(line => LIST_ITEM.test(line)).length;
  if (items >= 3) { score += items >= 8 ? 2 : 1; signals.push(`${items} listed points`); }
  const ands = text.match(/\band\b/gi)?.length ?? 0;
  if (ands >= 3) { score += 1; signals.push("several requirements"); }
  if (text.includes("```")) { score += 1; signals.push("code"); }
  const files = fileNames(text);
  if (files.size >= 3) { score += 1; signals.push(`${files.size} files`); }
  if (QUESTION.test(text) && words <= 30) { score -= 1; signals.push("a short question"); }
  for (const term of terms) {
    if (!term.pattern.test(text)) continue;
    score += term.weight;
    signals.push(term.signal);
  }
  const complexity: TaskComplexity = score <= 0 ? "simple" : score >= 5 ? "complex" : "moderate";
  return { complexity, score, signals, gpu: GPU.test(text) };
}

export type ModelTier = 1 | 2 | 3;

const LIGHT = /\b(mini|nano|haiku|lite|small|tiny|micro|instant|flash-lite)\b/;
const FRONTIER = /\b(opus|pro|ultra|o1|o3|o4|gpt-5|grok-4|r1|reasoner|large|max|deep-?think)\b/;
const PARAMETERS = /\b(\d+(?:\.\d+)?)b\b/;

export function modelTier(model: Pick<LocalModelSummary, "modelId" | "name">): ModelTier {
  const text = `${model.modelId} ${model.name}`.toLowerCase();
  if (LIGHT.test(text)) return 1;
  const parameters = PARAMETERS.exec(text);
  if (parameters) {
    const billions = Number(parameters[1]);
    if (billions <= 14) return 1;
    if (billions >= 100) return 3;
  }
  return FRONTIER.test(text) ? 3 : 2;
}

export function modelVersion(model: Pick<LocalModelSummary, "modelId">): number {
  const match = /(\d+(?:\.\d+)?)/.exec(model.modelId);
  return match ? Math.min(Number(match[1]), 100) : 0;
}

export interface AutoChoice {
  connectorId: string;
  provider: string;
  modelId: string;
  thinkingLevel?: ThinkingLevel;
  complexity: TaskComplexity;
  reasons: string[];
}

export interface AutoChoiceRequest {
  task: string;
  connectorId?: string;
  model?: { provider: string; modelId: string };
}

export interface AutoChoiceAnswer extends AutoChoice {
  id?: string;
}
