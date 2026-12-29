import { signal } from "nsh";

export interface TabInfo<T extends string = string> {
  value: T;
  label: string;
  hint: string;
}

export type ProfileTab = "profile" | "accounts" | "devices" | "network";

export const profileTabs: readonly TabInfo<ProfileTab>[] = [
  { value: "profile", label: "Profile", hint: "Your name, and the IDs that name you and this device" },
  { value: "accounts", label: "Accounts", hint: "The accounts your sessions use, and the workspaces you share them with" },
  { value: "devices", label: "Devices", hint: "Your devices, and how to get them back: the recovery code and backups" },
  { value: "network", label: "Network", hint: "Your devices as a network: which of them this device reaches, how, and through which relays" },
];

export type HostTab = "overview" | "models" | "access" | "setup";

export const hostTabs: readonly TabInfo<HostTab>[] = [
  { value: "overview", label: "Overview", hint: "Its status, its connection and what it is" },
  { value: "models", label: "Models", hint: "The models it offers" },
  { value: "access", label: "Access", hint: "Who uses it: the workspaces it is shared with, host command access, its admins and your tokens" },
  { value: "setup", label: "Setup", hint: "How it runs sessions: its configuration, compaction and extensions" },
];

export type SettingsTab = ProfileTab | HostTab;

interface TabSet { tabs: readonly TabInfo[]; withId: boolean }

const tabSets: Record<string, TabSet> = {
  hosts: { tabs: hostTabs, withId: true },
  profile: { tabs: profileTabs, withId: false },
};

export function tabsOf(section: string | undefined, id?: string): readonly TabInfo[] | undefined {
  const set = section ? tabSets[section] : undefined;
  return set && set.withId === Boolean(id) ? set.tabs : undefined;
}

export const tabbedWithoutId = (section: string | undefined): boolean => Boolean(section && tabSets[section] && !tabSets[section]!.withId);

export function isTabOf(section: string | undefined, id: string | undefined, tab: unknown): tab is SettingsTab {
  return Boolean(tabsOf(section, id)?.some(item => item.value === tab));
}

export const firstTab = (section: string | undefined, id?: string): string | undefined => tabsOf(section, id)?.[0]?.value;

export interface ShownTab { section: string; id?: string; tab: string }

export const shownTab = signal<ShownTab | null>(null);

const WANTED_FOR_MS = 10_000;

const wanted = signal<(ShownTab & { at: number }) | null>(null);

const samePage = (one: { section: string; id?: string }, other: { section: string; id?: string }) => one.section === other.section && (one.id ?? "") === (other.id ?? "");

export function showTab(section: string, id: string | undefined, tab: string): void {
  wanted.set({ section, ...(id ? { id } : {}), tab, at: Date.now() });
}

export function forgetTab(section: string): void {
  if (wanted()?.section === section) wanted.set(null);
}

export function takeTab(section: string, id?: string): string | null {
  const request = wanted();
  if (!request) return null;
  const fresh = Date.now() - request.at <= WANTED_FOR_MS;
  if (fresh && !samePage(request, { section, id })) return null;
  wanted.set(null);
  return fresh ? request.tab : null;
}

const revealed = signal<{ setting: string; at: number } | null>(null);

export function revealSetting(setting: string | undefined): void {
  revealed.set(setting ? { setting, at: Date.now() } : null);
}

export function takeRevealed(settings: readonly string[]): boolean {
  const request = revealed();
  if (!request) return false;
  const fresh = Date.now() - request.at <= WANTED_FOR_MS;
  if (fresh && !settings.includes(request.setting)) return false;
  revealed.set(null);
  return fresh;
}
