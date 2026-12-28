export const translationLimits = { text: 24_000, reply: 96_000, provider: 128, modelId: 256, language: 35, atOnce: 4 } as const;

export interface TranslationModel { provider: string; modelId: string }

export interface TranslationPreference {
  model?: TranslationModel;
  language?: string;
}

export interface TranslationRequest extends TranslationModel {
  text: string;
  language: string;
}

export const translationLanguages = [
  { value: "en", label: "English", name: "English" },
  { value: "zh", label: "简体中文", name: "Simplified Chinese" },
  { value: "zh-Hant", label: "繁體中文", name: "Traditional Chinese" },
  { value: "ja", label: "日本語", name: "Japanese" },
  { value: "ko", label: "한국어", name: "Korean" },
  { value: "es", label: "Español", name: "Spanish" },
  { value: "fr", label: "Français", name: "French" },
  { value: "de", label: "Deutsch", name: "German" },
  { value: "pt", label: "Português", name: "Portuguese" },
  { value: "it", label: "Italiano", name: "Italian" },
  { value: "ru", label: "Русский", name: "Russian" },
  { value: "uk", label: "Українська", name: "Ukrainian" },
  { value: "pl", label: "Polski", name: "Polish" },
  { value: "tr", label: "Türkçe", name: "Turkish" },
  { value: "ar", label: "العربية", name: "Arabic" },
  { value: "hi", label: "हिन्दी", name: "Hindi" },
  { value: "id", label: "Bahasa Indonesia", name: "Indonesian" },
  { value: "vi", label: "Tiếng Việt", name: "Vietnamese" },
  { value: "th", label: "ไทย", name: "Thai" },
] as const;

const TRADITIONAL = /^zh-(?:hant|tw|hk|mo)(?:-|$)/i;

export function translationLanguageName(value: string): string | undefined {
  return translationLanguages.find(language => language.value === value)?.name;
}

export function closestTranslationLanguage(locale: string): string {
  if (TRADITIONAL.test(locale)) return "zh-Hant";
  const base = locale.split("-")[0]!.toLowerCase();
  return translationLanguages.find(language => language.value === base)?.value ?? "en";
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const named = (value: unknown, most: number): value is string => typeof value === "string" && value.length > 0 && value.length <= most && !/[\u0000-\u001f\u007f]/.test(value);

function onlyKeys(input: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(input).every(key => keys.includes(key));
}

export function parseTranslationPreference(value: unknown): TranslationPreference | undefined {
  const input = record(value);
  if (!input || !onlyKeys(input, ["model", "language"])) return undefined;
  const parsed: TranslationPreference = {};
  if (input.model !== undefined) {
    const model = record(input.model);
    if (!model || !onlyKeys(model, ["provider", "modelId"]) || !named(model.provider, translationLimits.provider) || !named(model.modelId, translationLimits.modelId)) return undefined;
    parsed.model = { provider: model.provider, modelId: model.modelId };
  }
  if (input.language !== undefined) {
    if (typeof input.language !== "string" || input.language.length > translationLimits.language || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(input.language)) return undefined;
    parsed.language = input.language;
  }
  return Object.keys(parsed).length ? parsed : undefined;
}

export function parseTranslationRequest(value: unknown): TranslationRequest | undefined {
  const input = record(value);
  if (!input || !onlyKeys(input, ["text", "language", "provider", "modelId"])) return undefined;
  const { text, language, provider, modelId } = input;
  if (typeof text !== "string" || !text.trim() || text.length > translationLimits.text || typeof language !== "string" || !translationLanguageName(language)
    || !named(provider, translationLimits.provider) || !named(modelId, translationLimits.modelId)) return undefined;
  return { text, language, provider, modelId };
}

export interface ProseWithoutCode { text: string; marker: string; blocks: string[] }

const FENCED = /^[ \t]*(`{3,}|~{3,})[^\n]*\n(?:[^\n]*\n)*?[ \t]*\1[`~]*[ \t]*$/gm;

export function withoutCodeBlocks(markdown: string): ProseWithoutCode {
  let marker = "CODE";
  while (markdown.includes(`[[${marker}_`)) marker += "X";
  const blocks: string[] = [];
  const text = markdown.replace(FENCED, block => `[[${marker}_${blocks.push(block)}]]`);
  return { text, marker, blocks };
}

export function withCodeBlocks(translated: string, { marker, blocks }: Pick<ProseWithoutCode, "marker" | "blocks">): string | undefined {
  const found: number[] = [];
  const text = translated.replace(new RegExp(`\\[\\[${marker}_(\\d+)\\]\\]`, "g"), (whole, digits: string) => {
    const index = Number(digits);
    found.push(index);
    return blocks[index - 1] ?? whole;
  });
  return found.length === blocks.length && new Set(found).size === blocks.length && found.every(index => index >= 1 && index <= blocks.length) ? text : undefined;
}

export function translatable(markdown: string): boolean {
  const { text, marker } = withoutCodeBlocks(markdown);
  return /\p{L}/u.test(text.replace(new RegExp(`\\[\\[${marker}_\\d+\\]\\]`, "g"), ""));
}
