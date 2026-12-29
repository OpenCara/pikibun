import { canonicalJson, IDENTITY_KEY } from "./identity.js";
import { MeshError } from "./mesh-endpoint.js";
import { OPERATION_ID } from "./mesh-log.js";
import type { MeshKeep } from "./mesh-storage.js";
import { validateUserEnv } from "./policy.js";
import { personalInstructionsLimit } from "./host-extensions.js";
import { parseHostDefaults, type HostDefaults } from "./host-config.js";
import { parseTranslationPreference, type TranslationPreference } from "./translations.js";
import { thinkingLevels, type ThinkingLevel } from "./types.js";

export const PREFERENCES_FILE = "preferences.json";
export const preferenceNames = ["theme", "language", "workspaceOrder", "hiddenWorkspaces", "environment", "instructions", "chat", "hostDefaults", "translation", "aside"] as const;
export type PreferenceName = (typeof preferenceNames)[number];
export const themes = ["light", "dark", "pikibun"] as const;
export type Theme = (typeof themes)[number];

export interface Preferences {
  theme?: Theme | null;
  language?: string | null;
  workspaceOrder?: string[] | null;
  hiddenWorkspaces?: string[] | null;
  environment?: Record<string, string> | null;
  instructions?: string | null;
  chat?: ChatDefault | null;
  hostDefaults?: HostDefaults | null;
  translation?: TranslationPreference | null;
  aside?: Record<string, string> | null;
}

export interface ChatDefault {
  connectorId: string;
  provider: string;
  modelId: string;
  thinkingLevel?: ThinkingLevel;
}

export type PreferenceValue = Theme | string | string[] | Record<string, string> | ChatDefault | HostDefaults | TranslationPreference;

export interface KeptPreference {
  value: PreferenceValue | null;
  at: string;
  by: string;
}

export type KeptPreferences = Partial<Record<PreferenceName, KeptPreference>>;

export const preferenceLimits = { workspaces: 512, language: 35, chatName: 256, aside: 200, aheadMs: 5 * 60_000 } as const;

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const LATEST = Date.parse("9999-12-31T23:59:59.999Z");
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;
const EPOCH = "1970-01-01T00:00:00.000Z";
const LEGACY_DEVICE = "A".repeat(43);

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function workspaceList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > preferenceLimits.workspaces) return undefined;
  if (!value.every(item => typeof item === "string" && OPERATION_ID.test(item)) || new Set(value).size !== value.length) return undefined;
  return [...value] as string[];
}

export function environment(value: unknown): Record<string, string> | undefined {
  let checked: Record<string, string>;
  try { checked = validateUserEnv(value); } catch { return undefined; }
  return Object.fromEntries(Object.entries(checked).sort(([left], [right]) => (left < right ? -1 : 1)));
}

export function chatDefault(value: unknown): ChatDefault | undefined {
  const input = record(value);
  if (!input) return undefined;
  const keys = Object.keys(input);
  if (!keys.every(key => ["connectorId", "provider", "modelId", "thinkingLevel"].includes(key))) return undefined;
  const name = (item: unknown) => typeof item === "string" && item.length > 0 && item.length <= preferenceLimits.chatName && !/[\u0000-\u001f]/.test(item);
  if (!name(input.connectorId) || !name(input.provider) || !name(input.modelId)) return undefined;
  if (input.thinkingLevel !== undefined && !(thinkingLevels as readonly unknown[]).includes(input.thinkingLevel)) return undefined;
  return { connectorId: input.connectorId as string, provider: input.provider as string, modelId: input.modelId as string,
    ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel as ThinkingLevel } : {}) };
}

export const EVERYTHING_ASIDE = "all";
const ASIDE_NAME = /^[A-Za-z0-9._-]{1,120}$/;

export function asideValue(value: unknown): Record<string, string> | undefined {
  const input = record(value);
  if (!input) return undefined;
  const entries = Object.entries(input);
  if (entries.length > preferenceLimits.aside || !entries.every(([name, at]) => ASIDE_NAME.test(name) && typeof at === "string" && ISO_TIME.test(at))) return undefined;
  return Object.fromEntries(entries.sort(([left], [right]) => (left < right ? -1 : 1))) as Record<string, string>;
}

export function putAside(kept: Readonly<Record<string, string>>, name: string, at: string): Record<string, string> {
  if (name === EVERYTHING_ASIDE) return { [EVERYTHING_ASIDE]: at };
  const { [EVERYTHING_ASIDE]: every, ...others } = { ...kept, [name]: at };
  const newest = Object.entries(others).sort(([, left], [, right]) => (left > right ? -1 : left < right ? 1 : 0));
  const most = preferenceLimits.aside - 1;
  const before = [every, newest[most]?.[1]].filter(item => item !== undefined).sort().at(-1);
  return { ...Object.fromEntries(newest.slice(0, most)), ...(before ? { [EVERYTHING_ASIDE]: before } : {}) };
}

export const isAside = (kept: Readonly<Record<string, string>>, name: string, at: string): boolean => at <= (kept[name] ?? "") || at <= (kept[EVERYTHING_ASIDE] ?? "");

export function preferenceValue(name: PreferenceName, value: unknown): PreferenceValue | null | undefined {
  if (value === null) return null;
  if (name === "theme") return (themes as readonly unknown[]).includes(value) ? value as Theme : undefined;
  if (name === "language") return typeof value === "string" && value.length <= preferenceLimits.language && LANGUAGE.test(value) ? value : undefined;
  if (name === "environment") return environment(value);
  if (name === "instructions") return typeof value === "string" && value.trim() && value.length <= personalInstructionsLimit && !value.includes("\0") ? value : undefined;
  if (name === "chat") return chatDefault(value);
  if (name === "hostDefaults") return parseHostDefaults(value);
  if (name === "translation") return parseTranslationPreference(value);
  if (name === "aside") return asideValue(value);
  return workspaceList(value);
}

const isName = (value: string): value is PreferenceName => (preferenceNames as readonly string[]).includes(value);

export function parseKeptPreferences(value: unknown): KeptPreferences | undefined {
  const input = record(value);
  if (!input) return undefined;
  const kept: KeptPreferences = {};
  for (const [name, item] of Object.entries(input)) {
    const entry = record(item);
    if (!entry) return undefined;
    if (!isName(name)) continue;
    const keys = Object.keys(entry).sort();
    if (keys.join() !== "at,by,value" || typeof entry.at !== "string" || !ISO_TIME.test(entry.at) || typeof entry.by !== "string" || !IDENTITY_KEY.test(entry.by)) return undefined;
    const parsed = preferenceValue(name, entry.value);
    if (parsed === undefined) return undefined;
    kept[name] = { value: parsed, at: entry.at, by: entry.by };
  }
  return kept;
}

function beats(left: KeptPreference, right: KeptPreference | undefined): boolean {
  if (!right) return true;
  return left.at > right.at || (left.at === right.at && left.by > right.by);
}

const same = (left: KeptPreference | undefined, right: KeptPreference | undefined) => canonicalJson(left ?? null) === canonicalJson(right ?? null);

const isoTime = (ms: number): string => new Date(Math.min(Math.max(ms, 0), LATEST)).toISOString();

const aheadOf = (now: number): string => isoTime(now + preferenceLimits.aheadMs);

export function mergePreferences(mine: KeptPreferences, theirs: KeptPreferences, now: number): { kept: KeptPreferences; changed: boolean } {
  const bound = aheadOf(now);
  const kept: KeptPreferences = { ...mine };
  let changed = false;
  for (const name of preferenceNames) {
    const their = theirs[name];
    if (!their || their.at > bound) continue;
    const ours = kept[name];
    if (!beats(their, ours && ours.at <= bound ? ours : undefined) || same(their, ours)) continue;
    kept[name] = their;
    changed = true;
  }
  return { kept, changed };
}

export function preferencesSetBy(kept: KeptPreferences, device: string): KeptPreferences {
  return Object.fromEntries(Object.entries(kept).filter(([, entry]) => entry.by === device)) as KeptPreferences;
}

function later(at: string, than: string | undefined): string {
  if (!than || at > than) return at;
  return isoTime(Date.parse(than) + 1);
}

export function changePreferences(kept: KeptPreferences, change: Record<string, unknown>, by: string, now: number): { kept: KeptPreferences; changed: boolean } {
  if (!IDENTITY_KEY.test(by)) throw new MeshError(400, "A preference is changed by a device");
  const next: KeptPreferences = { ...kept };
  const bound = aheadOf(now);
  let changed = false;
  for (const [name, value] of Object.entries(change)) {
    if (value === undefined) continue;
    if (!isName(name)) throw new MeshError(400, `A person's private preferences are ${preferenceNames.join(", ")}: ${name} isn't one`);
    const parsed = preferenceValue(name, value);
    if (parsed === undefined) throw new MeshError(400, `That isn't a value for the preference ${name}`);
    const before = kept[name];
    if (before && canonicalJson(before.value) === canonicalJson(parsed)) continue;
    next[name] = { value: parsed, at: later(isoTime(now), before && before.at <= bound ? before.at : undefined), by };
    changed = true;
  }
  return { kept: next, changed };
}

export function preferenceValues(kept: KeptPreferences): Preferences {
  const values: Record<string, unknown> = {};
  for (const name of preferenceNames) if (kept[name]) values[name] = kept[name]!.value;
  return values as Preferences;
}

function legacy(value: Record<string, unknown>): KeptPreferences {
  const kept: KeptPreferences = {};
  const order = workspaceList(Array.isArray(value.order) ? value.order.slice(0, preferenceLimits.workspaces) : undefined);
  const hidden = workspaceList(Array.isArray(value.hidden) ? value.hidden.slice(0, preferenceLimits.workspaces) : undefined);
  if (order?.length) kept.workspaceOrder = { value: order, at: EPOCH, by: LEGACY_DEVICE };
  if (hidden?.length) kept.hiddenWorkspaces = { value: hidden, at: EPOCH, by: LEGACY_DEVICE };
  return kept;
}

export class MeshPreferences {
  #turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly keep: Pick<MeshKeep, "read" | "write">, private readonly now: () => number = Date.now) {}

  #take<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#turn.then(work, work);
    this.#turn = mine.catch(() => undefined);
    return mine;
  }

  async #read(person: string): Promise<KeptPreferences> {
    let value: Record<string, unknown> | undefined;
    try { value = record(JSON.parse(await this.keep.read(PREFERENCES_FILE) ?? "null")); } catch { return {}; }
    if (!value) return {};
    if (value.version === undefined) return legacy(value);
    if (value.version !== 1 || value.person !== person) return {};
    return parseKeptPreferences(value.preferences) ?? {};
  }

  async #write(person: string, kept: KeptPreferences): Promise<void> {
    await this.keep.write(PREFERENCES_FILE, JSON.stringify({ version: 1, person, preferences: kept }));
  }

  kept(person: string): Promise<KeptPreferences> {
    return this.#take(() => this.#read(person));
  }

  change(person: string, change: Record<string, unknown>, by: string, now: number): Promise<{ kept: KeptPreferences; changed: boolean }> {
    return this.#take(async () => {
      const made = changePreferences(await this.#read(person), change, by, now);
      if (made.changed) await this.#write(person, made.kept);
      return made;
    });
  }

  merge(person: string, theirs: KeptPreferences): Promise<{ kept: KeptPreferences; changed: boolean }> {
    return this.#take(async () => {
      const merged = mergePreferences(await this.#read(person), theirs, this.now());
      if (merged.changed) await this.#write(person, merged.kept);
      return merged;
    });
  }
}
