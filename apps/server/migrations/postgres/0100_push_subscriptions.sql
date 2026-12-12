-- Postgres translation of sqlite/0107_push_subscriptions.sql.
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
