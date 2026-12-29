import { host, platform, signal, untracked, type Accessor } from "nsh";
import { tabbedWithoutId } from "./settings-tabs";
import { formerPlace, placeAt, type WorkspaceAt } from "./workspace-tabs";

export type PageRoute =
  | { name: "home"; workspaceId?: string }
  | { name: "workspaces" }
  | { name: "session"; sessionId: string }
  | { name: "new"; workspaceId: string }
  | ({ name: "workspace"; workspaceId: string } & Partial<WorkspaceAt>)
  | { name: "settings"; section?: string; id?: string; tab?: string }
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
  if (head === "settings") {
    const section = decode(first);
    const alone = tabbedWithoutId(section);
    const id = alone ? undefined : decode(second);
    const tab = alone ? decode(second) : id ? decode(third) : undefined;
    return { name: "settings", ...(section ? { section } : {}), ...(id ? { id } : {}), ...(tab ? { tab } : {}) };
  }
  return { name: "home" };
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
    case "settings": return `#/settings${route.section ? `/${encodeURIComponent(route.section)}` : ""}${settingsTail(route)}`;
    case "shared": return `#/shared/${encodeURIComponent(route.token)}`;
    case "enrol": return "#/";
    case "join": return `#/join/${encodeURIComponent(route.token)}`;
  }
}

function settingsTail(route: { section?: string; id?: string; tab?: string }): string {
  if (!route.section) return "";
  if (tabbedWithoutId(route.section)) return route.tab ? `/${encodeURIComponent(route.tab)}` : "";
  return route.id ? `/${encodeURIComponent(route.id)}${route.tab ? `/${encodeURIComponent(route.tab)}` : ""}` : "";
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
