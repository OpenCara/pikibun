import { matching } from "../shared";
import type { IconName } from "../icons";
import { profileTabs, workspaceTabs, type ProfileTab, type SettingsTab, type WorkspaceTab } from "../lib/settings-tabs";

export interface SettingsTarget {
  section: string;
  id?: string;
  tab?: SettingsTab;
  setting?: string;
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

export const workspaceSettings: readonly { title: string; tab: WorkspaceTab }[] = [
  { title: "Rename workspace", tab: "overview" },
  { title: "Presets", tab: "overview" },
  { title: "Setup", tab: "overview" },
  { title: "Room", tab: "overview" },
  { title: "Members", tab: "overview" },
  { title: "Invite link", tab: "overview" },
  { title: "Pending members", tab: "overview" },
  { title: "Data export", tab: "overview" },
  { title: "Delete workspace", tab: "overview" },
  { title: "Repositories", tab: "sources" },
  { title: "Document sources", tab: "sources" },
  { title: "Connections", tab: "sources" },
  { title: "Push access", tab: "sources" },
  { title: "Agents", tab: "agents" },
  { title: "Network access", tab: "agents" },
  { title: "Your GitHub reach", tab: "agents" },
  { title: "Sub-task sessions", tab: "agents" },
  { title: "Workspace memory", tab: "agents" },
  { title: "Your Auto models", tab: "agents" },
  { title: "Extensions", tab: "tools" },
  { title: "Remote MCP servers", tab: "tools" },
  { title: "HTTP APIs", tab: "tools" },
  { title: "Share one of my MCP servers", tab: "tools" },
  { title: "Tool groups", tab: "tools" },
  { title: "Schedules", tab: "sessions" },
  { title: "Transcripts", tab: "sessions" },
  { title: "Attachments", tab: "sessions" },
  { title: "Prompt cache", tab: "sessions" },
  { title: "Build caches", tab: "sessions" },
  { title: "Archived sessions", tab: "sessions" },
  { title: "Session database", tab: "sessions" },
  { title: "Network", tab: "network" },
  { title: "Requests to join", tab: "network" },
  { title: "Relays", tab: "network" },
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

const tabLabel = (tab: WorkspaceTab) => workspaceTabs.find(item => item.value === tab)?.label ?? tab;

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
      key: `workspace-setting-${workspace.id}-${slug(setting.title)}`, title: setting.title, hint: `${workspace.name} · ${tabLabel(setting.tab)}`, icon: "users",
      target: { section: "workspaces", id: workspace.id, tab: setting.tab, setting: setting.title }, workspace, text: `${setting.title} ${workspace.name}`,
    }))),
  ];
  const named = entries.filter(entry => words.some(word => entry.title.toLowerCase().includes(word)));
  return matching(query, named, entry => entry.text).slice(0, MAX_SETTINGS_RESULTS).map(({ text: _text, ...result }) => result);
}
