import { host, platform, signal, untracked, type Accessor } from "nsh";
import { hostTabs, machinesTabs, tabNamed, youTabs, type HostTab, type MachinesTab, type YouTab } from "./own-tabs";
import { formerPlace, placeAt, type WorkspaceAt } from "./workspace-tabs";

export type PageRoute =
  | { name: "home"; workspaceId?: string }
  | { name: "workspaces" }
  | { name: "session"; sessionId: string }
  | { name: "new"; workspaceId: string }
  | ({ name: "workspace"; workspaceId: string } & Partial<WorkspaceAt>)
  | { name: "machines"; tab?: MachinesTab; id?: string }
  | { name: "machine"; id: string; tab?: HostTab }
  | { name: "you"; tab?: YouTab }
  | { name: "shared"; token: string }
  | { name: "enrol"; code: string }
  | { name: "join"; token: string };

function decode(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try { return decodeURIComponent(value); } catch { return undefined; }
}

export function parseRoute(hash: string): PageRoute {
  const [head, first, second, third] = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (head === "s" && decode(first)) return { name: "session", sessionId: decode(first)! };
  if (head === "workspaces" || head === "sessions") return { name: "workspaces" };
  if (head === "shared" && decode(first)) return { name: "shared", token: decode(first)! };
  if (head === "join" && decode(first)) return { name: "join", token: decode(first)! };
  if (head === "enrol" && decode(first)) return { name: "enrol", code: decode(first)! };
  if (head === "w" && decode(first) && second === "new") return { name: "new", workspaceId: decode(first)! };
  if (head === "w" && decode(first)) return { name: "workspace", workspaceId: decode(first)!, ...placeAt(decode(second), decode(third)) };
  if (head === "settings" && first === "workspaces") return decode(second) ? { name: "workspace", workspaceId: decode(second)!, ...formerPlace(decode(third)) } : { name: "workspaces" };
  if (head === "settings") return formerSettings(decode(first), decode(second), decode(third));
  if (head === "you") return youAt(decode(first));
  if (head === "machines") return machinesAt(decode(first), decode(second));
  return { name: "home" };
}

function youAt(tab: string | undefined): PageRoute {
  const found = tabNamed(youTabs, tab);
  return { name: "you", ...(found ? { tab: found } : {}) };
}

function machineAt(id: string, tab: string | undefined): PageRoute {
  const found = tabNamed(hostTabs, tab);
  return { name: "machine", id, ...(found ? { tab: found } : {}) };
}

function machinesAt(first: string | undefined, second: string | undefined): PageRoute {
  const tab = tabNamed(machinesTabs, first);
  if (first && !tab) return machineAt(first, second);
  return { name: "machines", ...(tab ? { tab } : {}), ...(tab === "here" && second ? { id: second } : {}) };
}

function formerSettings(section: string | undefined, second: string | undefined, third: string | undefined): PageRoute {
  switch (section) {
    case "hosts": return second ? machineAt(second, third) : { name: "machines", tab: "machines" };
    case "desktop": return machinesAt("here", second);
    case "relays": return { name: "machines", tab: "network" };
    case "mcp-sharing": return { name: "you", tab: "accounts" };
    case "notifications": case "appearance": return { name: "you", tab: "preferences" };
    case "profile": return second === "network" ? { name: "machines", tab: "network" } : { name: "you", tab: tabNamed(youTabs, second) ?? "profile" };
    default: return { name: "you" };
  }
}

const SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.[A-Za-z0-9_-]{43}$/;

export function sessionIdIn(text: string): string | null {
  const value = text.trim();
  if (!value || /\s/.test(value)) return null;
  const hash = value.indexOf("#/");
  if (hash >= 0) {
    const route = parseRoute(value.slice(hash));
    return route.name === "session" ? route.sessionId : null;
  }
  return SESSION_NAME.test(value) ? value : null;
}

export function routeHash(route: PageRoute): string {
  switch (route.name) {
    case "home": return "#/";
    case "workspaces": return "#/workspaces";
    case "session": return `#/s/${encodeURIComponent(route.sessionId)}`;
    case "new": return `#/w/${encodeURIComponent(route.workspaceId)}/new`;
    case "workspace": return `#/w/${encodeURIComponent(route.workspaceId)}/${route.tab ?? "room"}${route.part && route.part !== placeAt(route.tab).part ? `/${route.part}` : ""}`;
    case "you": return `#/you/${route.tab ?? "profile"}`;
    case "machines": return `#/machines${route.tab && route.tab !== "machines" ? `/${route.tab}` : ""}${route.tab === "here" && route.id ? `/${encodeURIComponent(route.id)}` : ""}`;
    case "machine": return `#/machines/${encodeURIComponent(route.id)}/${route.tab ?? "overview"}`;
    case "shared": return `#/shared/${encodeURIComponent(route.token)}`;
    case "enrol": return "#/";
    case "join": return `#/join/${encodeURIComponent(route.token)}`;
  }
}

const hasPage = () => platform.os === "web" && host.available();

export const pageAvailable = hasPage;

export const pageRoute = signal<PageRoute>({ name: "home" });
export const pageRead = signal(false);

export function startPage(): void {
  if (!hasPage()) {
    pageRead.set(true);
    return;
  }
  host.call<string>("page.route").then(hash => pageRoute.set(parseRoute(hash ?? "")), () => undefined).finally(() => pageRead.set(true));
  void pageOrigin();
  host.on<string>("page.route", hash => pageRoute.set(parseRoute(hash ?? "")));
}

export function showRoute(route: PageRoute): void {
  shown.set(route);
  if (!hasPage()) return;
  host.call("page.setRoute", { hash: routeHash(route) }).catch(() => undefined);
}

const shown = signal<PageRoute>({ name: "home" });
export const shownPage: Accessor<PageRoute> = shown;
export const shownRoute = (): PageRoute => untracked(shown);

export const pageBase = signal("");

export async function pageOrigin(): Promise<string | undefined> {
  if (!hasPage()) return undefined;
  try {
    const base = (await host.call<string>("page.base")) || "";
    pageBase.set(base);
    return base || undefined;
  } catch {
    return undefined;
  }
}

export interface PageFile {
  name: string;
  type: string;
  size: number;
  data?: string;
}

export async function pickFilesInPage(options: { accept?: string; maxBytes: number }): Promise<PageFile[]> {
  return (await host.call<PageFile[]>("page.pickFiles", { multiple: true, ...options }, { timeout: 0 })) ?? [];
}

export type PageImageType = "image/png" | "image/jpeg" | "image/webp";

export async function encodeImageInPage(options: { data: string; maxEdge: number; budget: number }): Promise<{ mimeType: PageImageType; data: string }> {
  const result = await host.call<{ mimeType: PageImageType; data: string }>("page.encodeImage", options, { timeout: 60_000 });
  if (!result || typeof result.data !== "string") throw new Error("An attached image is too large to send, even scaled down.");
  return result;
}
