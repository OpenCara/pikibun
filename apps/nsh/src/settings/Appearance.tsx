import { platform, setColorScheme, Storage, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import { Select } from "../form";
import { chooseLanguage, isLanguage, languagePreference, languages, type LanguagePreference } from "../lib/language";
import { sharePreference, type PreferenceAppliers } from "../lib/preferences";
import { inTerminal } from "../lib/terminal";
import { themePreference, type ThemePreference } from "../theme";
import { AppUpdateRows } from "../components/AppUpdate";
import { Note, Row, Section, Segmented } from "../ui";
import { SectionPage, type SectionProps } from "./parts";
import { TranslationSettings } from "./translation";

const KEY = "pikibun.appearance";

const isPreference = (value: unknown): value is Exclude<ThemePreference, "system"> => value === "light" || value === "dark" || value === "pikibun";

function show(value: ThemePreference) {
  themePreference.set(value);
  setColorScheme(value === "pikibun" ? "dark" : value);
}

export async function applyStoredAppearance(): Promise<void> {
  const stored = await Storage.getItem(KEY).catch(() => null);
  if (isPreference(stored)) show(stored);
}

export function chooseTheme(value: ThemePreference, shared = true): void {
  show(value);
  (value === "system" ? Storage.removeItem(KEY) : Storage.setItem(KEY, value)).catch(() => undefined);
  if (shared) sharePreference({ theme: value === "system" ? null : value });
}

export const appearanceAppliers: PreferenceAppliers = {
  current: {
    theme: () => { const value = untracked(themePreference); return value === "system" ? null : value; },
    language: () => { const value = untracked(languagePreference); return value === "system" ? null : value; },
  },
  apply: {
    theme: value => chooseTheme(isPreference(value) ? value : "system", false),
    language: value => { if (value === null || value === undefined || isLanguage(value)) chooseLanguage(value ?? "system", false); },
  },
};

export function Appearance(_props: SectionProps) {
  const languageOptions = (): { value: LanguagePreference; label: string }[] => [
    { value: "system", label: t("appearance.system") },
    ...languages.map(language => ({ value: language.value, label: language.label })),
  ];
  return (
    <SectionPage testID="settings-appearance">
      <Section title={t("appearance.theme")}>
        <Row title={t("appearance.color_theme")} hint={t("appearance.color_theme_hint")}
          trailing={<Segmented testID="appearance-scheme" value={themePreference()} onChange={value => chooseTheme(value)}
            options={[{ value: "system", label: t("appearance.system") }, { value: "light", label: t("appearance.light") },
              { value: "dark", label: t("appearance.dark") }, { value: "pikibun", label: "Pikibun" }]} />} />
      </Section>
      <Section title={t("appearance.language")}>
        <Row title={t("appearance.display_language")} hint={t("appearance.display_language_hint")}
          trailing={<View style={{ width: 160 }}>
            <Select<LanguagePreference> testID="appearance-language" compact label={t("appearance.display_language")}
              value={languagePreference()} options={languageOptions()} onChange={value => chooseLanguage(value)} />
          </View>} />
      </Section>
      <TranslationSettings />
      <Note testID="appearance-shared">The theme, the language and how messages are translated are your private preferences: they go to your other devices through your own hosts, and into your backup, and nobody else sees them.</Note>
      <Section title="This app" testID="appearance-this-app">
        <AppUpdateRows />
        <Row testID="app-platform" title="Platform" trailing={`${platform.os} ${platform.version} · ${inTerminal ? "terminal" : platform.desktop ? "desktop" : platform.idiom}`} />
      </Section>
    </SectionPage>
  );
}
