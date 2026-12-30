import { matching } from "../shared";
import type { IconName } from "../icons";
import { machinesTabs, youTabs, type MachinesTab, type YouTab } from "./own-tabs";
import type { PageRoute } from "./page";
import { hostsHere } from "./this-computer";
import { partLabel, type WorkspaceAt } from "./workspace-tabs";

export interface FoundSetting {
  key: string;
  title: string;
  hint: string;
  icon: IconName;
  route: PageRoute;
}

const settings: WorkspaceAt = { tab: "settings" };
const people: WorkspaceAt = { tab: "people" };
const network: WorkspaceAt = { tab: "network" };
const agents = (part: "agents" | "schedules" | "memory"): WorkspaceAt => ({ tab: "agents", part });
const tools = (part: "sources" | "mcp" | "extensions" | "access"): WorkspaceAt => ({ tab: "tools", part });

const ofWorkspaces: readonly { title: string; at: WorkspaceAt }[] = [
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
  { title: "Host descriptions", at: network },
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

const ofYou: Record<YouTab, readonly string[]> = {
  profile: ["Display name", "Commit as", "Commit email", "Person"],
  devices: ["Enrol a device", "Enrol a browser", "Recovery code", "Backup"],
  accounts: ["Connected accounts", "Git accounts", "Document accounts", "Remote MCP servers", "MCP servers in my own sessions", "Hosts that keep your tokens"],
  sessions: ["Environment variables", "Instructions", "Your skills", "Workspace templates"],
  preferences: ["Theme", "Dark mode", "Light mode", "Display language", "Translation", "Translation model", "Notifications", "Notifications on this device", "Notify me when", "App updates", "Platform"],
};

const ofMachines: Record<MachinesTab, readonly string[]> = {
  machines: ["Add a machine", "Pair a host", "Shared with you", "Trust with my account", "Host sharing", "Host configuration", "Host models", "Host extensions", "Host admins", "Host command access", "Compaction", "Revoke host", "Models you can use now"],
  network: ["Your network", "Your devices' reach", "Relays in use", "Pikibun's public relay", "relay.pikibun.com", "iroh's public relays", "Private relay", "Who talks to whom"],
  defaults: ["Your hosts' defaults", "Command time limit", "Service lifetime", "Preview size limit", "Prompt cache warming", "Built-in tools"],
  here: ["Local hosts", "Add a host", "Pair this computer", "Sandbox", "WSL", "Models offered", "Sign Pi in to a provider", "Pikibun's command", "Command updates"],
};

export const MAX_SETTINGS_FOUND = 8;

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

type Entry = FoundSetting & { text: string };

export function searchSettings(query: string, workspaces: readonly { id: string; name: string }[], you: string, machines: string): FoundSetting[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const entries: Entry[] = [
    ...youTabs.flatMap(tab => ofYou[tab.value].map((title): Entry => ({ key: `you-${tab.value}-${slug(title)}`, title, hint: `${you} · ${tab.label}`, icon: "user", route: { name: "you", tab: tab.value }, text: title }))),
    ...machinesTabs.filter(tab => tab.value !== "here" || hostsHere).flatMap(tab => ofMachines[tab.value].map((title): Entry => ({
      key: `machines-${tab.value}-${slug(title)}`, title, hint: tab.value === "machines" ? machines : `${machines} · ${tab.label}`, icon: "server", route: { name: "machines", tab: tab.value }, text: title,
    }))),
    ...workspaces.map((workspace): Entry => ({ key: `workspace-${workspace.id}`, title: workspace.name, hint: "Workspace", icon: "users", route: { name: "workspace", workspaceId: workspace.id }, text: workspace.name })),
    ...ofWorkspaces.flatMap(setting => workspaces.map((workspace): Entry => ({
      key: `workspace-${workspace.id}-${slug(setting.title)}`, title: setting.title, hint: `${workspace.name} · ${partLabel(setting.at)}`, icon: "users",
      route: { name: "workspace", workspaceId: workspace.id, ...setting.at }, text: `${setting.title} ${workspace.name}`,
    }))),
  ];
  const named = entries.filter(entry => words.some(word => entry.title.toLowerCase().includes(word)));
  return matching(query, named, entry => entry.text).slice(0, MAX_SETTINGS_FOUND).map(({ text: _text, ...found }) => found);
}
