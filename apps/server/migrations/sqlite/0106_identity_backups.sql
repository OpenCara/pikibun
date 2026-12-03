-- A person's backup kept by their account (authority/backups.ts, docs/design/mesh-account-backup.md): the file a device
-- sealed with a passphrase the service never sees, one for each account, replaced as a whole. The service reads only
-- its header, and knows its size and when it was saved.
CREATE TABLE identity_backups (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sealed TEXT NOT NULL,
  size INTEGER NOT NULL,
  saved_at TEXT NOT NULL
);
