import type { SourceReadAs } from "./workspace-connections.js";
export const sourceKinds = ["git", "notion", "google-drive", "feishu", "dropbox", "onedrive", "tencent-docs"] as const;
export type SourceKind = (typeof sourceKinds)[number];
export const documentKinds = ["notion", "google-drive", "feishu", "dropbox", "onedrive", "tencent-docs"] as const;
export type DocumentKind = (typeof documentKinds)[number];
export function documentKind(value: unknown): value is DocumentKind {
  return typeof value === "string" && (documentKinds as readonly string[]).includes(value);
}
export const documentKindNames: Record<DocumentKind, string> = {
  notion: "Notion", "google-drive": "Google Drive", feishu: "Feishu / Lark", dropbox: "Dropbox", onedrive: "OneDrive / SharePoint", "tencent-docs": "Tencent Docs",
};
export const secretKinds: readonly DocumentKind[] = ["notion", "google-drive", "feishu"];

export const sourceLimits = {
  documents: 20,
  title: 300,
} as const;

export interface SourceAccount {
  provider: DocumentKind;
  method: "secret" | "oauth";
  name: string;
  createdAt: string;
}
export interface SourceAccountList {
  accounts: SourceAccount[];
  oauth: DocumentKind[];
}
export const feishuDomains = ["feishu", "lark"] as const;
export type FeishuDomain = (typeof feishuDomains)[number];
export type SourceAccountInput =
  | { provider: "notion"; token: string }
  | { provider: "google-drive"; key: string }
  | { provider: "feishu"; appId: string; appSecret: string; domain: FeishuDomain };

export const documentItemTypes = ["page", "database", "folder", "document", "spreadsheet", "presentation", "file", "wiki"] as const;
export type DocumentItemType = (typeof documentItemTypes)[number];

export interface WorkspaceDocumentSource {
  id: string;
  workspaceId: string;
  kind: DocumentKind;
  itemId: string;
  itemType: DocumentItemType;
  title: string;
  url: string;
  createdAt: string;
  readAs: SourceReadAs;
}
export interface WorkspaceSourceList {
  sources: WorkspaceDocumentSource[];
}

export interface GrantSource { id: string; kind: DocumentKind; type: DocumentItemType; title: string }

export interface SourceReadRequest {
  sessionId: string;
  actorId: string;
  admissionId: string;
  callId: string;
  source: string;
  item?: string;
}

export function notionId(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  const text = value.trim();
  let candidate = text;
  let url = false;
  if (/^https:\/\//i.test(text)) {
    let parsed: URL;
    try { parsed = new URL(text); } catch { return null; }
    if (parsed.hostname !== "notion.so" && parsed.hostname !== "www.notion.so" && !parsed.hostname.endsWith(".notion.site")) return null;
    candidate = parsed.searchParams.get("p") ?? parsed.pathname.split("/").at(-1) ?? "";
    url = true;
  }
  const pattern = /([0-9a-f]{8})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{12})$/i;
  const match = candidate.match(pattern);
  if (!match || (!url && match[0] !== candidate) || (url && match.index! > 0 && candidate[match.index! - 1] !== "-")) return null;
  return match.slice(1).join("-").toLowerCase();
}
