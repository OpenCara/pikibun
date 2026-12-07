import { signal } from "nsh";

export type WorkspaceTab = "overview" | "sources" | "agents" | "sessions" | "network";

export const workspaceTabs: readonly { value: WorkspaceTab; label: string; hint: string }[] = [
  { value: "overview", label: "Overview", hint: "Its name, its people and its data" },
  { value: "sources", label: "Sources", hint: "What sessions work on, and how they push" },
  { value: "agents", label: "Agents", hint: "What agents can use and reach: extensions, tools, the network and GitHub" },
  { value: "sessions", label: "Sessions", hint: "How sessions run and are kept: schedules, transcripts, caches and storage" },
  { value: "network", label: "Network", hint: "The workspace as a network: its members' devices, requests to join and the relays they use" },
];

export function isWorkspaceTab(value: unknown): value is WorkspaceTab {
  return workspaceTabs.some(item => item.value === value);
}

export const shownWorkspaceTab = signal<{ workspaceId: string; tab: WorkspaceTab } | null>(null);

const WANTED_FOR_MS = 10_000;

const wanted = signal<{ workspaceId: string; tab: WorkspaceTab; at: number } | null>(null);

export function showWorkspaceTab(workspaceId: string, tab: WorkspaceTab): void {
  wanted.set({ workspaceId, tab, at: Date.now() });
}

export function forgetWorkspaceTab(): void {
  wanted.set(null);
}

export function takeWorkspaceTab(workspaceId: string): WorkspaceTab | null {
  const request = wanted();
  if (!request) return null;
  const fresh = Date.now() - request.at <= WANTED_FOR_MS;
  if (fresh && request.workspaceId !== workspaceId) return null;
  wanted.set(null);
  return fresh ? request.tab : null;
}
