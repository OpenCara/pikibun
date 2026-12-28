import { signal } from "nsh";

export interface TabInfo<T extends string = string> {
  value: T;
  label: string;
  hint: string;
}

export type WorkspaceTab = "overview" | "sources" | "agents" | "tools" | "sessions" | "network";

export const workspaceTabs: readonly TabInfo<WorkspaceTab>[] = [
  { value: "overview", label: "Overview", hint: "Its name, its people and its data" },
  { value: "sources", label: "Sources", hint: "What sessions work on, and how they push" },
  { value: "agents", label: "Agents", hint: "The workspace's own agents, and what every agent may reach and remember: the network, GitHub, sub-tasks, memory and models" },
  { value: "tools", label: "Tools", hint: "What sessions can call: extensions, remote MCP servers, HTTP APIs and tool groups" },
  { value: "sessions", label: "Sessions", hint: "How sessions run and are kept: schedules, transcripts, caches and storage" },
  { value: "network", label: "Network", hint: "The workspace as a network: its members' devices, requests to join and the relays they use" },
];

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

export type SettingsTab = WorkspaceTab | ProfileTab | HostTab;

interface TabSet { tabs: readonly TabInfo[]; withId: boolean }

const tabSets: Record<string, TabSet> = {
  workspaces: { tabs: workspaceTabs, withId: true },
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
