-- Postgres translation of sqlite/0104_http_apis.sql.

-- HTTP APIs as workspace tools (docs/design/http-apis.md): a workspace server is a remote MCP server (kind 'mcp', every
-- server before this) or an HTTP API (kind 'http'), whose tools come from definition_json, the definition its owners and
-- admins saved (methods, paths and input schemas, never a secret), rather than from the server's own list. Everything
-- else, its encrypted headers included, is the same row as a remote MCP server's.
ALTER TABLE workspace_mcp_servers ADD COLUMN kind TEXT NOT NULL DEFAULT 'mcp' CHECK (kind IN ('mcp', 'http'));
ALTER TABLE workspace_mcp_servers ADD COLUMN definition_json TEXT;
