export type WorkspaceTab = "room" | "agents" | "tools" | "people" | "network" | "settings";
export type WorkspacePart = "agents" | "schedules" | "memory" | "sources" | "mcp" | "extensions" | "access";
export type WorkspacePageId = Exclude<WorkspaceTab, "agents" | "tools"> | WorkspacePart;

export interface WorkspaceAt { tab: WorkspaceTab; part?: WorkspacePart }

interface PartInfo { value: WorkspacePart; label: string; hint: string }

export const workspaceTabs: readonly { value: WorkspaceTab; label: string; hint?: string; parts?: readonly PartInfo[] }[] = [
  { value: "room", label: "Room" },
  { value: "agents", label: "Agents", parts: [
    { value: "agents", label: "Agents", hint: "The workspace's own agents, whom its room and new sessions name, and the models Auto may pick for you" },
    { value: "schedules", label: "Schedules", hint: "What starts by itself, when, and as whom" },
    { value: "memory", label: "Memory", hint: "What every session here is told, and which host keeps it" },
  ] },
  { value: "tools", label: "Tools", parts: [
    { value: "sources", label: "Repositories and documents", hint: "What sessions work on, whose accounts read it, and how they push" },
    { value: "mcp", label: "MCP servers", hint: "Tools of other services, lent by a member and called with their account" },
    { value: "extensions", label: "Extensions", hint: "Code that adds tools to the hosts whose owners install it" },
    { value: "access", label: "Who can use what", hint: "Which tools each member's sessions have" },
  ] },
  { value: "people", label: "People", hint: "Who is in the workspace, and what each may do" },
  { value: "network", label: "Network", hint: "The members' devices and how they reach one another, who asks to join, and where sessions may connect" },
  { value: "settings", label: "Settings", hint: "Its name, its room's host, how its sessions are kept, and leaving it" },
];

const infoOf = (tab: WorkspaceTab) => workspaceTabs.find(item => item.value === tab)!;

export function placeAt(tab: string | undefined, part?: string): WorkspaceAt {
  const found = workspaceTabs.find(item => item.value === tab);
  if (!found) return { tab: "room" };
  return found.parts ? { tab: found.value, part: (found.parts.find(item => item.value === part) ?? found.parts[0]!).value } : { tab: found.value };
}

export const pageAt = (at: WorkspaceAt): WorkspacePageId => at.part ?? at.tab as WorkspacePageId;

export const partLabel = (at: WorkspaceAt): string => (at.part ? infoOf(at.tab).parts!.find(item => item.value === at.part)!.label : infoOf(at.tab).label);

export const partHint = (at: WorkspaceAt): string | undefined => (at.part ? infoOf(at.tab).parts!.find(item => item.value === at.part)!.hint : infoOf(at.tab).hint);

const former: Record<string, WorkspaceAt> = {
  overview: { tab: "settings" }, sources: { tab: "tools", part: "sources" }, agents: { tab: "agents", part: "agents" }, tools: { tab: "tools", part: "extensions" }, sessions: { tab: "settings" }, network: { tab: "network" },
};
export const formerPlace = (tab: string | undefined): WorkspaceAt => (tab && Object.hasOwn(former, tab) ? former[tab]! : { tab: "settings" });
