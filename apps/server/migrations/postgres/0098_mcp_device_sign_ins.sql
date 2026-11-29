-- Postgres translation of sqlite/0105_mcp_device_sign_ins.sql.

-- An OAuth sign-in with a code under way (the device authorization grant, RFC 8628), to a workspace's remote MCP server
-- (server_id) or to a member's own connection (connection_id), for an authorization server that lets no client register
-- itself but signs in a client its makers registered with a code entered on its own page. device_ciphertext (context
-- mcp-device-sign-in:<id>, VAULT_KEY) holds the client and the device code, never shown; the member who started it polls
-- it by id, no sooner than next_poll_at, until the authorization server answers, the code expires (at most 15 minutes) or
-- they start another for the same server or connection.
CREATE TABLE mcp_device_sign_ins (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  server_id TEXT REFERENCES workspace_mcp_servers(id) ON DELETE CASCADE,
  connection_id TEXT REFERENCES mcp_connections(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  device_ciphertext TEXT NOT NULL,
  interval_ms BIGINT NOT NULL,
  next_poll_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK ((server_id IS NULL) <> (connection_id IS NULL))
);
CREATE INDEX mcp_device_sign_ins_user ON mcp_device_sign_ins (user_id);
