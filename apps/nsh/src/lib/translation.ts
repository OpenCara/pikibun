import { cleanup, effect, locale, signal, untracked } from "nsh";
import { t } from "nsh/i18n";
import {
  closestTranslationLanguage, translatable, translationLimits, withCodeBlocks, withoutCodeBlocks, type TranslationModel, type TranslationPreference,
} from "../../../../packages/shared/src/translations";
import { ApiError, choosableEntry, copyText, errorMessage, resendText, segment, type EntryView } from "../shared";
import { session } from "./auth";

export const translationPreference = signal<TranslationPreference | null>(null);

export const translationLanguage = () => translationPreference()?.language ?? closestTranslationLanguage(locale());

export const translationModelKey = (model: TranslationModel) => `${model.provider}/${model.modelId}`;

export type EntryTranslation =
  | { status: "working" }
  | { status: "shown"; text: string; model: string }
  | { status: "unchosen" }
  | { status: "unavailable"; model: string }
  | { status: "failed"; reason: string };

export interface Translations {
  offered: (entry: EntryView) => boolean;
  of: (entry: EntryView) => EntryTranslation | undefined;
  toggle: (entry: EntryView) => void;
  openSettings: () => void;
}

const KEPT = 200;
const kept = new Map<string, string>();

function keep(key: string, text: string) {
  kept.delete(key);
  kept.set(key, text);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
}

const translatedText = (entry: EntryView) => (entry.role === "user" ? resendText(entry) : copyText(entry));

export function createTranslations(options: {
  sessionId: string;
  allowed: () => boolean;
  models: () => readonly (TranslationModel & { name: string })[];
  openSettings: () => void;
}): Translations {
  const states = signal<ReadonlyMap<string, EntryTranslation>>(new Map());
  const { api, user } = untracked(session);
  let open = true;
  cleanup(() => { open = false; });
  const put = (id: string, state: EntryTranslation | undefined) => {
    if (!open) return;
    states.update(before => {
      const next = new Map(before);
      if (state) next.set(id, state);
      else next.delete(id);
      return next;
    });
  };
  effect(() => {
    translationPreference();
    untracked(() => {
      const left = [...states()].filter(([, state]) => state.status === "working" || state.status === "shown");
      if (left.length !== states().size) states.set(new Map(left));
    });
  });

  async function start(entry: EntryView) {
    const model = translationPreference()?.model;
    if (!model) { put(entry.id, { status: "unchosen" }); return; }
    const offered = options.models();
    const found = offered.find(item => item.provider === model.provider && item.modelId === model.modelId);
    if (offered.length && !found) { put(entry.id, { status: "unavailable", model: translationModelKey(model) }); return; }
    const name = found?.name ?? model.modelId;
    const language = translationLanguage();
    const source = translatedText(entry);
    const key = JSON.stringify([user.id, options.sessionId, model.provider, model.modelId, language, source]);
    const known = kept.get(key);
    if (known !== undefined) { put(entry.id, { status: "shown", text: known, model: name }); return; }
    const prose = withoutCodeBlocks(source);
    if (prose.text.length > translationLimits.text) { put(entry.id, { status: "failed", reason: t("message.translation_too_long") }); return; }
    put(entry.id, { status: "working" });
    try {
      const answer = await api<{ text: string }>(`/api/sessions/${segment(options.sessionId)}/translate`, { method: "POST", body: { text: prose.text, language, ...model } });
      const text = withCodeBlocks(answer.text, prose);
      if (text === undefined) { put(entry.id, { status: "failed", reason: t("message.translation_lost_code") }); return; }
      keep(key, text);
      put(entry.id, { status: "shown", text, model: name });
    } catch (error) {
      put(entry.id, error instanceof ApiError && error.status === 422 ? { status: "unavailable", model: translationModelKey(model) } : { status: "failed", reason: errorMessage(error) });
    }
  }

  return {
    offered: entry => options.allowed() && choosableEntry(entry) && translatable(translatedText(entry)),
    of: entry => states().get(entry.id),
    toggle: entry => untracked(() => {
      const state = states().get(entry.id);
      if (state?.status === "working") return;
      if (state?.status === "shown") put(entry.id, undefined);
      else void start(entry);
    }),
    openSettings: options.openSettings,
  };
}
