export const notificationKinds = ["approval", "finished", "failed", "test"] as const;
export type NotificationKind = (typeof notificationKinds)[number];

export interface NotificationPreferences {
  approvals: boolean;
  finished: boolean;
  failed: boolean;
  details: boolean;
}

export interface PikibunNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  sessionId?: string;
  createdAt: string;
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
}

export interface FeedNotification extends PikibunNotification {
  pushed?: true;
}

export interface NotificationFeed {
  notifications: FeedNotification[];
  cursor: string;
}
export const NOTIFICATION_FEED_POLL_MS = 20_000;

export function notificationPath(notification: Pick<PikibunNotification, "sessionId">): string {
  return notification.sessionId ? `/#/s/${encodeURIComponent(notification.sessionId)}` : "/#/settings/notifications";
}
