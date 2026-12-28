import { computed, effect, signal, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import type { Preferences } from "../../../../packages/shared/src/mesh-preferences";
import { translationLanguages, type TranslationPreference } from "../../../../packages/shared/src/translations";
import { Select } from "../form";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { createAction, inBackground } from "../lib/resource";
import { translationModelKey, translationPreference } from "../lib/translation";
import { segment, type ModelDefinition } from "../shared";
import { CardBody, Feedback, Row, Section, Small } from "../ui";

const ASK_AGAIN_MS = 3_000;

interface Offered { models: ModelDefinition[]; settled: boolean }

function createOfferedModels() {
  const data = useAppData();
  const workspaces = computed(() => data.workspaces().map(item => item.id).join("\n"));
  const found = signal<ReadonlyMap<string, Offered>>(new Map());
  effect(() => {
    const ids = workspaces().split("\n").filter(Boolean);
    const { api } = untracked(session);
    const controller = new AbortController();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    found.set(new Map());
    const ask = async (id: string) => {
      const answer = await api<{ models: ModelDefinition[]; asking?: string[] }>(`/api/workspaces/${segment(id)}/models`, { signal: controller.signal }).catch(() => undefined);
      if (controller.signal.aborted) return;
      const settled = answer !== undefined && !answer.asking?.length;
      found.update(before => new Map(before).set(id, { models: answer?.models ?? before.get(id)?.models ?? [], settled }));
      if (!settled) again(id);
    };
    const again = (id: string) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (inBackground()) again(id);
        else void ask(id);
      }, ASK_AGAIN_MS);
      timers.add(timer);
    };
    for (const id of ids) void ask(id);
    return () => { controller.abort(); for (const timer of timers) clearTimeout(timer); };
  });
  const models = computed(() => {
    const seen = new Map<string, ModelDefinition>();
    for (const { models } of found().values()) for (const model of models) if (!seen.has(translationModelKey(model))) seen.set(translationModelKey(model), model);
    return [...seen].map(([key, model]) => ({ key, model })).sort((a, b) => a.model.name.localeCompare(b.model.name) || a.key.localeCompare(b.key));
  });
  const settled = () => { const ids = workspaces().split("\n").filter(Boolean); return ids.length > 0 && ids.every(id => found().get(id)?.settled); };
  return { models, settled };
}

export function TranslationSettings() {
  const offered = createOfferedModels();
  const action = createAction();
  const model = () => translationPreference()?.model;
  const chosen = () => { const current = model(); return current ? translationModelKey(current) : ""; };
  const listed = () => offered.models().some(item => item.key === chosen());
  const save = (change: { [K in keyof TranslationPreference]: TranslationPreference[K] | undefined }) => void action.run(async () => {
    const next = Object.fromEntries(Object.entries({ ...untracked(translationPreference), ...change }).filter(([, value]) => value !== undefined));
    const { preferences } = await session().api<{ preferences: Preferences }>("/api/me/preferences", { method: "PUT", body: { translation: Object.keys(next).length ? next : null } });
    translationPreference.set(preferences.translation ?? null);
  });
  const chooseModel = (key: string) => {
    const found = untracked(offered.models).find(item => item.key === key)?.model;
    if (found) save({ model: { provider: found.provider, modelId: found.modelId } });
    else if (!key) save({ model: undefined });
  };
  return (
    <Section title={t("appearance.translation")} testID="appearance-translation">
      <Row title={t("appearance.translation_model")} hint={t("appearance.translation_model_hint")}
        trailing={<View style={{ width: 200 }}>
          <Select<string> testID="translation-model" compact label={t("appearance.translation_model")} value={chosen()} disabled={action.busy()} onChange={chooseModel}
            options={[
              { value: "", label: t("appearance.translation_no_model") },
              ...(chosen() && !listed() ? [{ value: chosen(), label: chosen() }] : []),
              ...offered.models().map(item => ({ value: item.key, label: item.model.name, hint: item.key })),
            ]} />
        </View>} />
      <Row title={t("appearance.translation_language")} hint={t("appearance.translation_language_hint")}
        trailing={<View style={{ width: 200 }}>
          <Select<string> testID="translation-language" compact label={t("appearance.translation_language")} value={translationPreference()?.language ?? ""} disabled={action.busy()}
            onChange={value => save({ language: value || undefined })}
            options={[{ value: "", label: t("appearance.display_language") }, ...translationLanguages.map(language => ({ value: language.value, label: language.label }))]} />
        </View>} />
      <If when={chosen() && offered.settled() && !listed()}>
        <CardBody><Small testID="translation-model-missing" tone="warning">{t("appearance.translation_model_missing", { model: chosen() })}</Small></CardBody>
      </If>
      <If when={action.error()}><CardBody><Feedback error={action.error()} /></CardBody></If>
    </Section>
  );
}
