import { matching } from "../shared";
import type { IconName } from "../icons";
import { profileTabs, type ProfileTab, type SettingsTab } from "../lib/settings-tabs";
import { partLabel, type WorkspaceAt } from "../lib/workspace-tabs";

export interface SettingsTarget {
  section: string;
  id?: string;
  tab?: SettingsTab;
  setting?: string;
  at?: WorkspaceAt;
}

export interface SearchableSection {
  id: string;
  label: string;
  icon: IconName;
  keywords?: readonly string[];
}

export interface SettingsResult {
  key: string;
  title: string;
  hint: string;
  icon: IconName;
  target: SettingsTarget;
  workspace?: { id: string; name: string };
}

const settings: WorkspaceAt = { tab: "settings" };
const people: WorkspaceAt = { tab: "people" };
const network: WorkspaceAt = { tab: "network" };
const agents = (part: "agents" | "schedules" | "memory"): WorkspaceAt => ({ tab: "agents", part });
const tools = (part: "sources" | "mcp" | "extensions" | "access"): WorkspaceAt => ({ tab: "tools", part });

export const workspaceSettings: readonly { title: string; at: WorkspaceAt }[] = [
  { title: "Rename workspace", at: settings },
  { title: "Presets", at: settings },
  { title: "Setup", at: settings },
  { title: "Room", at: settings },
  { title: "Members", at: people },
  { title: "Invite", at: people },
  { title: "Data export", at: settings },
  { title: "Leave workspace", at: settings },
  { title: "Repositories", at: tools("sources") },
  { title: "Document sources", at: tools("sources") },
  { title: "Connections", at: tools("sources") },
  { title: "Push access", at: tools("sources") },
  { title: "Agents", at: agents("agents") },
  { title: "Your Auto models", at: agents("agents") },
  { title: "Sub-task sessions", at: agents("agents") },
  { title: "Schedules", at: agents("schedules") },
  { title: "Workspace memory", at: agents("memory") },
  { title: "Database", at: agents("memory") },
  { title: "Network access", at: network },
  { title: "Network", at: network },
  { title: "Requests to join", at: network },
  { title: "Relays", at: network },
  { title: "Extensions", at: tools("extensions") },
  { title: "Remote MCP servers", at: tools("mcp") },
  { title: "Lend one of my MCP servers", at: tools("mcp") },
  { title: "Tool groups", at: tools("access") },
  { title: "Your GitHub reach", at: tools("access") },
  { title: "Transcripts", at: settings },
  { title: "Attachments", at: settings },
  { title: "Prompt cache", at: settings },
  { title: "Build caches", at: settings },
  { title: "Archived sessions", at: settings },
];

export const profileSettings: readonly { title: string; tab: ProfileTab }[] = [
  { title: "Your hosts' defaults", tab: "profile" },
  { title: "Connected accounts", tab: "accounts" },
  { title: "Git accounts", tab: "accounts" },
  { title: "Document accounts", tab: "accounts" },
  { title: "Remote MCP servers", tab: "accounts" },
  { title: "MCP servers in my own sessions", tab: "accounts" },
  { title: "Devices", tab: "devices" },
  { title: "Enrol a device", tab: "devices" },
  { title: "Recovery code", tab: "devices" },
  { title: "Backup", tab: "devices" },
  { title: "Your network", tab: "network" },
  { title: "Your devices' reach", tab: "network" },
  { title: "Relays", tab: "network" },
  { title: "Relays in use", tab: "network" },
  { title: "Pikibun's public relay", tab: "network" },
  { title: "relay.pikibun.com", tab: "network" },
  { title: "iroh's public relays", tab: "network" },
  { title: "Private relay", tab: "network" },
  { title: "Who talks to whom", tab: "network" },
];

export const MAX_SETTINGS_RESULTS = 40;

const profileTabLabel = (tab: ProfileTab) => profileTabs.find(item => item.value === tab)?.label ?? tab;

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

type Entry = SettingsResult & { text: string };

export function searchSettings(
  query: string, sections: readonly SearchableSection[], workspaces: readonly { id: string; name: string }[], scopeOf: (section: SearchableSection) => string,
): SettingsResult[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const entries: Entry[] = [
    ...sections.map((section): Entry => ({ key: `section-${section.id}`, title: section.label, hint: scopeOf(section), icon: section.icon, target: { section: section.id },
      text: section.label })),
    ...workspaces.map((workspace): Entry => ({ key: `workspace-${workspace.id}`, title: workspace.name, hint: "Workspace", icon: "users",
      target: { section: "workspaces", id: workspace.id }, workspace, text: workspace.name })),
    ...sections.flatMap(section => (section.keywords ?? []).map((keyword): Entry => ({ key: `setting-${section.id}-${slug(keyword)}`, title: keyword, hint: section.label,
      icon: section.icon, target: { section: section.id, setting: keyword }, text: keyword }))),
    ...sections.filter(section => section.id === "profile").flatMap(section => profileSettings.map((setting): Entry => ({
      key: `profile-setting-${slug(setting.title)}`, title: setting.title, hint: `${section.label} · ${profileTabLabel(setting.tab)}`, icon: section.icon,
      target: { section: section.id, tab: setting.tab, setting: setting.title }, text: setting.title,
    }))),
    ...workspaceSettings.flatMap(setting => workspaces.map((workspace): Entry => ({
      key: `workspace-setting-${workspace.id}-${slug(setting.title)}`, title: setting.title, hint: `${workspace.name} · ${partLabel(setting.at)}`, icon: "users",
      target: { section: "workspaces", id: workspace.id, at: setting.at, setting: setting.title }, workspace, text: `${setting.title} ${workspace.name}`,
    }))),
  ];
  const named = entries.filter(entry => words.some(word => entry.title.toLowerCase().includes(word)));
  return matching(query, named, entry => entry.text).slice(0, MAX_SETTINGS_RESULTS).map(({ text: _text, ...result }) => result);
}
