-- Postgres translation of sqlite/0106_identity_backups.sql.
CREATE TABLE identity_backups (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sealed TEXT NOT NULL,
  size BIGINT NOT NULL,
  saved_at TEXT NOT NULL
);
