import type { SessionActivity } from "./types.js";

export const notificationKinds = ["approval", "finished", "failed", "mention", "test"] as const;
export type NotificationKind = (typeof notificationKinds)[number];

export interface NotificationPreferences {
  approvals: boolean;
  finished: boolean;
  failed: boolean;
  mentions: boolean;
  details: boolean;
}

export const defaultNotificationPreferences: NotificationPreferences = { approvals: true, finished: true, failed: true, mentions: true, details: true };

export interface PikibunNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  sessionId?: string;
  workspaceId?: string;
  createdAt: string;
}

export interface NotificationPayload extends PikibunNotification {
  path: string;
}

export const notificationDeviceKinds = ["web", "expo"] as const;
export type NotificationDeviceKind = (typeof notificationDeviceKinds)[number];

export interface NotificationDevice {
  id: string;
  kind: NotificationDeviceKind;
  name: string | null;
  createdAt: string;
  current: boolean;
}

export interface NotificationConfig {
  preferences: NotificationPreferences;
  webPushKey: string | null;
  devices: NotificationDevice[];
  pushesToPhones?: boolean;
}

export interface FeedNotification extends PikibunNotification {
  pushed?: true;
}

export interface NotificationFeed {
  notifications: FeedNotification[];
  cursor: string;
}

export interface NotificationDelivery {
  web: number;
  expo: number;
}

export const NOTIFICATION_FEED_POLL_MS = 20_000;
export const NOTIFICATION_FEED_RETENTION_MS = 24 * 60 * 60 * 1000;
export const MAX_HANDLED_NOTIFICATIONS = 50;

export function notificationPath(notification: Pick<PikibunNotification, "sessionId" | "workspaceId">): string {
  if (notification.workspaceId) return `/#/w/${encodeURIComponent(notification.workspaceId)}/room`;
  return notification.sessionId ? `/#/s/${encodeURIComponent(notification.sessionId)}` : "/#/settings/notifications";
}

export function activityNotification(previous: SessionActivity | null | undefined, next: SessionActivity): Exclude<NotificationKind, "mention" | "test"> | null {
  if (previous === next) return null;
  if (next === "waiting") return "approval";
  if (previous !== "working" && previous !== "waiting") return null;
  if (next === "done") return "finished";
  if (next === "failed") return "failed";
  return null;
}

export const notificationPreference: Record<Exclude<NotificationKind, "test">, keyof NotificationPreferences> = { approval: "approvals", finished: "finished", failed: "failed", mention: "mentions" };

export function notificationWanted(kind: NotificationKind, preferences: NotificationPreferences): boolean {
  return kind === "test" || preferences[notificationPreference[kind]];
}

const oneLine = (value: string, most: number) => {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
};

export function notificationText(kind: NotificationKind, details: boolean, session?: { title: string; workspace: string; text?: string }): { title: string; body: string } {
  if (kind === "test") return { title: "Pikibun", body: "Notifications work on this device." };
  if (kind === "mention") {
    if (!details || !session) return { title: "Pikibun", body: "Someone mentioned you in a workspace's room." };
    const said = oneLine(session.text ?? "", 160);
    return { title: `${oneLine(session.title, 80) || "Someone"} mentioned you`, body: `${oneLine(session.workspace, 80)}${said ? ` · ${said}` : ""}` };
  }
  const event = { approval: "Waiting for you", finished: "Finished", failed: "Stopped on an error" }[kind];
  if (!details || !session) {
    return { title: "Pikibun", body: { approval: "A session is waiting for you.", finished: "A session finished.", failed: "A session stopped on an error." }[kind] };
  }
  return { title: oneLine(session.title, 120) || "Untitled session", body: `${event} · ${oneLine(session.workspace, 80)}` };
}

export function sentPreferences({ mentions, ...preferences }: NotificationPreferences): { preferences: Omit<NotificationPreferences, "mentions">; mentions: boolean } {
  return { preferences, mentions };
}

export function heardPreferences(said: { preferences?: unknown; mentions?: unknown }, current?: NotificationPreferences): NotificationPreferences | null {
  const preferences = parseNotificationPreferences(said.preferences, current);
  return preferences && (said.mentions === undefined || typeof said.mentions === "boolean") ? { ...preferences, ...(said.mentions === undefined ? {} : { mentions: said.mentions }) } : null;
}

export function parseNotificationPreferences(value: unknown, current: NotificationPreferences = defaultNotificationPreferences): NotificationPreferences | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const keys = Object.keys(defaultNotificationPreferences) as (keyof NotificationPreferences)[];
  if (Object.keys(input).some(key => !(keys as string[]).includes(key))) return null;
  const next = { ...current };
  for (const key of keys) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "boolean") return null;
    next[key] = input[key];
  }
  return next;
}
