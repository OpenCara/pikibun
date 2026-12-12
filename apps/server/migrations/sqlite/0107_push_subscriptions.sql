-- The push gateway's subscriptions (push/gateway.ts, docs/design/mesh-hub.md#the-push-gateway-for-the-phone-apps): a phone's APNs
-- or FCM token, and the VAPID key of the host that may push to it, behind an address of 32 random bytes. The gateway
-- forwards each push's ciphertext and reads none of it. A subscription the provider says is gone is deleted, and so is
-- one that neither its phone nor a push renewed (seen_at) in 30 days.
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('apns', 'fcm')),
  token TEXT NOT NULL,
  vapid_key TEXT NOT NULL,
  sandbox INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  pushed_at TEXT
);
CREATE UNIQUE INDEX push_subscriptions_target ON push_subscriptions(platform, token, vapid_key);
CREATE INDEX push_subscriptions_seen ON push_subscriptions(seen_at);
