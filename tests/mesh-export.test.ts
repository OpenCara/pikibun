import { importedSettings } from "../packages/shared/src/mesh-import.js";
import { workspaceExtensions as loggedExtensions } from "../packages/shared/src/mesh-offers.js";
import { workspaceNetwork, workspaceRepositories } from "../packages/shared/src/mesh-workspace.js";
import { parseNetworkPolicy } from "../packages/shared/src/network.js";
import { meshLogStore } from "../apps/runner/src/mesh/host.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { workspaceExtensions } from "../apps/server/src/authority/index.js";
import { exportWorkspace } from "../apps/server/src/data-export.js";
import { InstanceLockedError, lockInstance, openDatabase, type Database, type SqlValue } from "../apps/server/src/db/index.js";
import { localMeshExport, serveMain } from "../apps/server/src/local/cli.js";
import { loadLocalState, openLocalState } from "../apps/server/src/local/state.js";
import {
  exportOrigin, exportWorkspacesForMesh, MeshExportError, meshExportReport, meshExportRequest, workspaceExport, workspaceExportFile, workspaceExportText,
} from "../apps/server/src/mesh-export.js";
import type { Env } from "../apps/server/src/types.js";
import { dumpWorkspaceId, DumpImportError, importFromDump } from "../apps/server/src/workspace-databases/import.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { ConnectorSetupError } from "../apps/runner/src/protocol.js";
import { fileUploadLimits } from "../packages/shared/src/file-uploads.js";
import { parseHttpApiDefinition } from "../packages/shared/src/http-apis.js";
import { parseWorkspaceExport, WORKSPACE_EXPORT_FORMAT, workspaceExportLimits, type WorkspaceExport } from "../packages/shared/src/workspace-export.js";
import { workspaceExportSections, type WorkspaceExportSections } from "../packages/shared/src/workspace-export-sections.js";
import { testDatabase } from "./helpers/control-plane.js";
import { postgresDatabase, postgresServer } from "./helpers/postgres.js";

const origin = "https://pikibun.example.com";
const exportedAt = "2026-06-01T12:00:00.000Z";
const day = (n: number) => `2026-01-${String(n).padStart(2, "0")}T00:00:00.000Z`;
const secret = (name: string) => `SECRET-${name}`;
const tokenHash = (name: string) => secret(name).padEnd(43, "x");
const linearUrl = `https://mcp.linear.app/mcp?api_key=${secret("mcp-url-query")}&team=core`;
const httpDefinition = { tools: [{ name: "text_to_model", description: "Make a model", method: "POST", path: "/openapi/task",
  inputSchema: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] } }] };
const integrity = `sha512-${"A".repeat(86)}==`;
const longName = `Team\n${"n".repeat(150)}`;
const sessionTitle = "A SESSION'S TITLE STAYS ON ITS HOST";
const postgres = postgresDatabase("mesh_export");

async function insert(db: Database, table: string, ...rows: Record<string, SqlValue>[]): Promise<void> {
  for (const row of rows) {
    const columns = Object.keys(row);
    await db.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).bind(...Object.values(row)).run();
  }
}

async function seed(db: Database): Promise<void> {
  const user = (id: string, displayName: string, kind: string, more: Record<string, SqlValue> = {}) => ({
    id, display_name: displayName, git_name: displayName || id, git_email: `${id.replace(":", ".")}@example.test`, auth_kind: kind,
    env_json: JSON.stringify({ APP_TOKEN: secret(`env-${id}`) }), created_at: day(1), ...more,
  });
  await insert(db, "users",
    user("github:1", "Ada Owner", "github", { github_id: "1", github_login: "ada-gh", username: "ada" }),
    user("password:bob", "Bob", "password", { username: "bob" }),
    user("github:3", "Cy", "github", { github_id: "3", github_login: "cy-gh" }),
    user("password:dee", "Dee\tTab", "password", { username: "dee", suspended_at: day(20) }),
    user("test:eve", "", "test"),
    user("github:8", "Left Author", "github", { github_id: "8", github_login: "left-author" }),
    user("github:9", "Former Member", "github", { github_id: "9", github_login: "former-member" }),
    user("password:solo", "Solo", "password", { username: "solo" }));
  await insert(db, "github_tokens", { user_id: "github:1", ciphertext: secret("github-token"), updated_at: day(1) });
  await insert(db, "password_credentials", { user_id: "password:bob", password_hash: secret("password-hash"), created_at: day(1), updated_at: day(1) });
  await insert(db, "auth_sessions", { token_hash: secret("auth-session"), user_id: "github:1", csrf_token: secret("csrf-token"), expires_at: 4070908800, created_at: day(1) });
  await insert(db, "server_keys", { name: "web-push", value: secret("server-key"), created_at: day(1) });
  await insert(db, "git_credentials", { id: "git-bob", user_id: "password:bob", provider: "gitlab", host: "gitlab.example.com", organization: "", login: "bob",
    ciphertext: secret("git-credential"), created_at: day(1), updated_at: day(1) });
  await insert(db, "source_accounts", { id: "source-bob", user_id: "password:bob", provider: "notion", ciphertext: secret("source-account"), account_name: "Bob's Notion",
    created_at: day(1) });

  await insert(db, "workspaces",
    { id: "team", name: longName, owner_id: "github:1", created_at: day(1) },
    { id: "other", name: "Other", owner_id: "password:solo", created_at: day(2) },
    { id: "private-ada", name: "Private", owner_id: "github:1", created_at: day(3) },
    { id: "gone", name: "Gone", owner_id: "github:1", created_at: day(4) });
  await insert(db, "workspace_members",
    { workspace_id: "team", user_id: "password:bob", role: "admin", created_at: day(2) },
    { workspace_id: "team", user_id: "github:3", role: "collaborator", created_at: day(3) },
    { workspace_id: "team", user_id: "password:dee", role: "member", created_at: day(4) },
    { workspace_id: "team", user_id: "test:eve", role: "viewer", created_at: day(5) },
    { workspace_id: "team", user_id: "github:1", role: "owner", created_at: day(9) },
    { workspace_id: "other", user_id: "password:solo", role: "owner", created_at: day(2) },
    { workspace_id: "private-ada", user_id: "github:1", role: "owner", created_at: day(3) });
  await insert(db, "personal_workspaces", { user_id: "github:1", workspace_id: "private-ada", created_at: day(3) });
  await insert(db, "deleted_workspaces", { workspace_id: "gone", deleted_by: "github:1", deleted_at: day(10) });
  await insert(db, "deleted_workspace_members",
    { workspace_id: "gone", user_id: "github:1", role: "owner", created_at: day(4) },
    { workspace_id: "gone", user_id: "password:bob", role: "member", created_at: day(5) });
  await insert(db, "workspace_invite_links", { workspace_id: "team", token_hash: tokenHash("invite-hash"), token_ciphertext: secret("invite-token"), created_by: "github:1",
    created_at: day(1) });
  await insert(db, "workspace_join_requests", { workspace_id: "team", user_id: "github:9", created_at: day(6) });

  const connector = (id: string, owner: string, name: string, at: string, more: Record<string, SqlValue> = {}) => ({
    id, owner_id: owner, name, credential_hash: secret(`credential-${id}`), connection_hash: secret(`connection-${id}`), created_at: at, ...more });
  await insert(db, "connectors",
    connector("host-ada", "github:1", "Ada's laptop", day(11)),
    connector("host-bob", "password:bob", "Bob's box", day(12)),
    connector("host-former", "github:9", "Former's host", day(13)),
    connector("host-revoked", "github:1", "Revoked host", day(14), { revoked_at: day(15) }));
  await insert(db, "connector_pairings", { id: "pairing", owner_id: "github:1", name: "New host", code_hash: secret("pairing-code"), expires_at: 4070908800, created_at: day(1),
    workspace_id: "team" });
  await insert(db, "connector_workspaces", ...["host-ada", "host-bob", "host-former", "host-revoked"].map(id => ({ connector_id: id, workspace_id: "team", created_at: day(11) })));
  await insert(db, "connector_shares", { connector_id: "host-ada", workspace_id: "team", created_at: day(11) });
  const grant = (userId: string, more: Record<string, SqlValue> = {}) => ({
    connector_id: "host-ada", workspace_id: "team", user_id: userId, level: "auto", created_by: "github:1", created_at: day(11), ...more });
  await insert(db, "connector_host_grants", grant(""), grant("password:bob", { level: "approve", host_sessions: 1, expires_at: 4070908800 }),
    grant("github:3", { expires_at: 1000 }), grant("github:9"));
  await insert(db, "models",
    { id: "model-a", workspace_id: "team", name: "Model A", provider: "anthropic", model_id: "claude-x", created_at: day(11), connector_id: "host-ada", connector_owner_id: "github:1" },
    { id: "model-b", workspace_id: "team", name: "Model B", provider: "openai", model_id: "gpt-x", created_at: day(12), connector_id: "host-bob",
      connector_owner_id: "password:bob", available: 0 },
    { id: "model-former", workspace_id: "team", name: "Model F", provider: "openai", model_id: "gpt-y", created_at: day(13), connector_id: "host-former",
      connector_owner_id: "github:9" },
    { id: "model-plain", workspace_id: "team", name: "Model P", provider: "openai", model_id: "gpt-z", created_at: day(14) });
  await insert(db, "agents", { id: "agent", author_id: "github:1", created_at: day(11) });
  await insert(db, "agent_versions", { id: "version", agent_id: "agent", author_id: "github:1", version: 1, name: "Agent", description: "", instructions: "",
    tools_json: "[]", model_id: "model-a", created_at: day(11) });
  await insert(db, "sessions", { id: "session-1", workspace_id: "team", owner_id: "github:1", agent_version_id: "version", title: sessionTitle, status: "ready",
    created_at: day(12) });
  await insert(db, "session_links", { session_id: "session-1", token_hash: tokenHash("share-hash"), token_ciphertext: secret("share-token"), created_at: day(12) });
  await insert(db, "audit", { id: "audit-1", workspace_id: "team", actor_id: "github:1", action: "workspace.AUDITED", detail_json: "{}", created_at: day(12) });

  await insert(db, "workspace_repositories",
    { id: "repo-1", workspace_id: "team", provider: "github", host: "github.com", repository_id: "123", full_name: "Owner/Project", ref: "main", private: 1, created_at: day(11) },
    { id: "repo-2", workspace_id: "team", provider: "gitlab", host: "gitlab.example.com", repository_id: "g1", full_name: "group/sub/project", ref: "trunk", private: 0,
      created_at: day(12) });
  await insert(db, "repository_push_policies", { binding_id: "repo-1", workspace_id: "team", forbid_default_branch: 1, updated_by: "github:1", updated_at: day(12) });
  await insert(db, "repository_lfs_settings", { binding_id: "repo-2", workspace_id: "team", enabled: 1, updated_by: "github:1", updated_at: day(12) });
  await insert(db, "source_read_settings", { source_id: "repo-2", workspace_id: "team", read_as: "workspace", updated_by: "github:1", updated_at: day(12) });
  await insert(db, "workspace_sources", { id: "doc-1", workspace_id: "team", kind: "notion", created_at: day(13) });
  await insert(db, "document_sources", { source_id: "doc-1", workspace_id: "team", kind: "notion", item_id: "abc", item_type: "page", title: "Roadmap",
    url: "https://www.notion.so/Roadmap-abc", created_by: "github:8" });
  const connection = (id: string, more: Record<string, SqlValue>) => ({
    id, workspace_id: "team", ciphertext: secret(`connection-${id}`), created_by: "github:1", created_at: day(13), updated_at: day(13), ...more });
  await insert(db, "workspace_connections",
    connection("conn-git", { family: "git", provider: "gitlab", host: "gitlab.example.com", organization: "", username: "USERNAME-NOT-EXPORTED", name: "ci-bot" }),
    connection("conn-doc", { family: "document", provider: "notion", name: "Acme Notion", created_at: day(14) }));
  await insert(db, "push_identities", { id: "identity-1", workspace_id: "team", provider: "github", host: "github.com", scope: "", kind: "github-app",
    config_json: JSON.stringify({ appId: "42", slug: "team-app" }), secret_ciphertext: secret("push-identity"), status: "ready", created_by: "github:1", created_at: day(13),
    updated_at: day(13) });
  await insert(db, "workspace_databases", { id: "database-1", workspace_id: "team", host: "db.example.com", port: 5432, database_name: "pikibun", username: "pikibun_app",
    tls: "verify-full", password_ciphertext: secret("database-password"), created_by: "github:1", created_at: day(13), updated_at: day(13), automatic_backup_minutes: 60 });
  await insert(db, "workspace_database_consents",
    { database_id: "database-1", workspace_id: "team", user_id: "password:bob", created_at: day(13) },
    { database_id: "database-1", workspace_id: "team", user_id: "github:9", created_at: day(13) },
    { database_id: "earlier-database", workspace_id: "team", user_id: "password:dee", created_at: day(13) });

  const by = { updated_by: "github:1", updated_at: day(14) };
  await insert(db, "workspace_network_policies", { workspace_id: "team", mode: "allowlist", domains_json: JSON.stringify(["example.com"]), package_registries: 1, ...by });
  await insert(db, "member_github_reach",
    { workspace_id: "team", user_id: "github:1", any_repository: 1, updated_at: day(14) },
    { workspace_id: "team", user_id: "password:bob", any_repository: 0, updated_at: day(14) });
  await insert(db, "workspace_extensions",
    { workspace_id: "team", package_key: "npm:pi-web-access", source: "npm:pi-web-access@1.2.3", position: 1, enabled: 1, tools_mode: "automatic",
      settings_json: JSON.stringify({ provider: "exa", safe: true }), integrity, ...by },
    { workspace_id: "team", package_key: "piki:git", source: "piki:git", position: 2, enabled: 0, tools_mode: "automatic", settings_json: "{}", ...by });
  await insert(db, "workspace_tool_groups", { id: "group-1", workspace_id: "team", name: "Reviewers", tools_json: JSON.stringify(["read_file", "search", "git", "bash"]),
    created_by: "github:1", created_at: day(14), ...by });
  await insert(db, "workspace_member_tool_groups",
    { workspace_id: "team", user_id: "password:dee", group_id: "group-1", assigned_by: "github:1", assigned_at: day(14) },
    { workspace_id: "team", user_id: "github:9", group_id: "group-1", assigned_by: "github:1", assigned_at: day(14) });

  const mcpConnection = (id: string, userId: string, name: string, url: string, at: string, more: Record<string, SqlValue> = {}) => ({
    id, user_id: userId, name, url, header_names_json: "[]", created_at: at, updated_at: at, ...more });
  await insert(db, "mcp_connections",
    mcpConnection("mconn-bob", "password:bob", "My Linear", linearUrl, day(15), { headers_ciphertext: secret("mconn-headers"), header_names_json: JSON.stringify(["Authorization"]) }),
    mcpConnection("mconn-cy", "github:3", "Cy tools", "https://mcp.example.com/mcp", day(16), { oauth_ciphertext: secret("mconn-oauth"), oauth_at: day(16) }),
    mcpConnection("mconn-former", "github:9", "Former's Linear", linearUrl, day(17)),
    mcpConnection("mconn-elsewhere", "password:bob", "Elsewhere", "https://mcp.elsewhere.example/mcp", day(18)),
    mcpConnection("mconn-dee", "password:dee", "Dee's plain", "https://mcp.plain.example/mcp", day(19)));
  const server = (id: string, prefix: string, name: string, url: string, at: string, more: Record<string, SqlValue> = {}) => ({
    id, workspace_id: "team", prefix, name, url, created_by: "github:1", updated_by: "github:1", created_at: at, updated_at: at, ...more });
  await insert(db, "workspace_mcp_servers",
    server("mcp-1", "linear", "Linear", linearUrl, day(15), { headers_ciphertext: secret("mcp-headers"), header_names_json: JSON.stringify(["Authorization"]),
      read_only_tools_json: JSON.stringify(["list_issues"]), off_tools_json: JSON.stringify(["delete_issue"]),
      tools_json: JSON.stringify([{ name: "list_issues", description: "A DISCOVERED TOOL IS LISTED AGAIN", inputSchema: { type: "object" } }]),
      sign_in_as: "members-then-workspace", oauth_ciphertext: secret("mcp-oauth"), oauth_by: "password:bob", oauth_at: day(15) }),
    server("mcp-http", "tripo", "Tripo", "https://api.tripo3d.ai/v2", day(16), { kind: "http", definition_json: JSON.stringify(httpDefinition),
      header_names_json: JSON.stringify(["Authorization"]), headers_ciphertext: secret("http-api-key"), enabled: 0 }),
    server("mcp-shared", "cy", "Cy tools", "https://mcp.example.com/mcp", day(17), { shared_connection_id: "mconn-cy", share_status: "accepted", accepted_by: "github:1",
      accepted_at: day(17) }),
    server("mcp-plain", "plain", "Plain", "https://mcp.plain.example/mcp", day(18)));
  await insert(db, "mcp_connection_workspaces",
    { connection_id: "mconn-bob", workspace_id: "team", created_at: day(18) },
    { connection_id: "mconn-former", workspace_id: "team", created_at: day(18) },
    { connection_id: "mconn-dee", workspace_id: "team", created_at: day(20) });
  await insert(db, "mcp_oauth_states", { state_hash: secret("mcp-state"), server_id: "mcp-1", user_id: "github:1", url: linearUrl, verifier: secret("mcp-verifier"),
    client_ciphertext: secret("mcp-client"), expires_at: 4070908800, created_at: day(15) });
  await insert(db, "mcp_device_sign_ins", { id: "device-sign-in", user_id: "github:1", server_id: "mcp-1", url: linearUrl, device_ciphertext: secret("mcp-device"),
    interval_ms: 5000, next_poll_at: 1, expires_at: 4070908800, created_at: day(15) });

  const schedule = (id: string, more: Record<string, SqlValue>) => ({
    id, workspace_id: "team", cron: "0 3 * * *", time_zone: "Europe/Paris", next_run_at: day(30), last_run_at: day(29), last_error: "A RUN'S STATE STAYS", updated_at: day(19),
    ...more });
  await insert(db, "schedules",
    schedule("schedule-1", { origin_session_id: "session-1", owner_id: "github:1", created_by: "github:1", name: "Nightly", content: "Run the tests", access: "approval",
      one_shot: 1, model_id: "model-a", thinking_level: "high", enabled: 1, created_at: day(19) }),
    schedule("schedule-2", { session_id: "session-1", owner_id: "password:bob", created_by: "github:1", name: "Wake up", content: "Read the news", access: "read",
      one_shot: 0, enabled: 0, created_at: day(20) }));
  await insert(db, "workspace_memory", { workspace_id: "team", instructions: "Be kind", memory: "We deploy on Fridays", revision: 3, ...by });
  await insert(db, "workspace_memory_notes",
    { id: "note-1", workspace_id: "team", session_id: "session-1", author_id: "password:dee", text: "Remember the staging host", status: "pending", created_at: day(21) },
    { id: "note-2", workspace_id: "team", author_id: "password:dee", text: "A SETTLED NOTE IS HISTORY", status: "accepted", created_at: day(22), resolved_by: "github:1",
      resolved_at: day(23) });
  await insert(db, "workspace_build_caches", { workspace_id: "team", name: "ccache", env: "CCACHE_DIR", writer_groups_json: JSON.stringify(["group-1"]), created_by: "github:1",
    created_at: day(14), ...by });
  await insert(db, "member_auto_models",
    { workspace_id: "team", user_id: "password:bob", models_json: JSON.stringify(["anthropic/claude-x"]), updated_at: day(14) },
    { workspace_id: "team", user_id: "github:9", models_json: JSON.stringify(["openai/gpt-y"]), updated_at: day(14) });
  await insert(db, "workspace_transcript_settings", { workspace_id: "team", paging: 1, tool_output: "brief", ...by });
  await insert(db, "workspace_attachment_settings", { workspace_id: "team", max_file_bytes: 2097152, ...by });
  await insert(db, "workspace_child_session_settings", { workspace_id: "team", child_models: 0, ...by });
  await insert(db, "workspace_packing_settings", { workspace_id: "team", automatic: 0, ...by });
  await insert(db, "workspace_cache_warming_settings", { workspace_id: "team", mode: "off", ...by });
}

function temporary(t: TestContext, label: string): string {
  const directory = mkdtempSync(join(tmpdir(), `pikibun-${label}-`));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function read(directory: string, workspaceId: string): { text: string; document: WorkspaceExport; settings: WorkspaceExportSections } {
  const text = readFileSync(join(directory, workspaceExportFile(workspaceId)), "utf8");
  const document = parseWorkspaceExport(JSON.parse(text));
  return { text, document, settings: document.settings as unknown as WorkspaceExportSections };
}

const fails = (message: RegExp) => (error: unknown) => error instanceof MeshExportError && message.test(error.message);

test("the command line names the directory to write into, and one workspace at most", () => {
  assert.equal(meshExportRequest(["--migrate-only"]), null);
  assert.deepEqual(meshExportRequest(["--mesh-export", "out"]), { directory: "out" });
  assert.deepEqual(meshExportRequest(["--workspace=team", "--mesh-export=/var/out"]), { directory: "/var/out", workspaceId: "team" });
  for (const argv of [["--mesh-export"], ["--mesh-export", "--workspace", "team"], ["--mesh-export", "a", "--mesh-export", "b"], ["--mesh-export", "a", "--workspace"],
    ["--mesh-export", "a", "--workspace", "../etc"], ["--mesh-export", "a", "--workspace", "one", "--workspace", "two"], ["--workspace", "team"]]) {
    assert.throws(() => meshExportRequest(argv), MeshExportError, argv.join(" "));
  }
  assert.equal(exportOrigin("https://pikibun.example.com"), "https://pikibun.example.com");
  assert.equal(exportOrigin("http://127.0.0.1:7878"), "http://127.0.0.1:7878");
  for (const value of [undefined, "", "pikibun.example.com", "https://pikibun.example.com/", "https://pikibun.example.com/app", "ftp://pikibun.example.com"]) {
    assert.throws(() => exportOrigin(value), fails(/APP_ORIGIN must be this Pikibun server's origin/));
  }
});

test("every workspace gets a file the mesh reads, with its owner first, its members' roles and its settings by section", async t => {
  const { db } = await testDatabase();
  t.after(() => db.close());
  await seed(db);
  const directory = join(temporary(t, "mesh-export"), "nested", "out");
  const outcome = await exportWorkspacesForMesh(db, origin, { directory }, exportedAt);

  assert.deepEqual(readdirSync(directory).sort(), ["workspace-other.json", "workspace-private-ada.json", "workspace-team.json"]);
  assert.deepEqual(outcome.written.map(item => [item.id, item.members, item.file]), [["team", 5, join(directory, "workspace-team.json")],
    ["other", 1, join(directory, "workspace-other.json")], ["private-ada", 1, join(directory, "workspace-private-ada.json")]]);
  assert.deepEqual(outcome.skipped, [{ id: "gone", name: "Gone" }]);
  assert.deepEqual(outcome.failed, []);
  assert.equal(statSync(directory).mode & 0o777, 0o700);
  assert.equal(statSync(join(directory, "workspace-team.json")).mode & 0o777, 0o600);
  const report = meshExportReport(outcome);
  assert.equal(report.ok, true);
  assert.match(report.text, /^pikibun: wrote 3 workspaces to /);
  assert.match(report.text, /its name is written as "Team n+": a name in a file is one line of at most 100 characters/);
  assert.match(report.text, /pikibun: left out 1 deleted workspace; --mesh-export with --workspace writes one as it was when it was deleted\n {2}gone: Gone\n/);

  const team = read(directory, "team");
  assert.ok(team.text.endsWith("}\n"));
  assert.deepEqual(Object.keys(team.document), ["format", "exportedAt", "server", "workspace", "members", "settings"]);
  assert.equal(team.document.format, WORKSPACE_EXPORT_FORMAT);
  assert.equal(team.document.exportedAt, exportedAt);
  assert.equal(team.document.server, origin);
  assert.deepEqual(team.document.workspace, { id: "team", name: `Team ${"n".repeat(95)}` });
  assert.deepEqual(team.document.members, [
    { id: "github:1", name: "Ada Owner", login: "ada-gh", role: "owner" },
    { id: "password:bob", name: "Bob", login: "bob", role: "admin" },
    { id: "github:3", name: "Cy", login: "cy-gh", role: "collaborator" },
    { id: "password:dee", name: "Dee Tab", login: "dee", role: "member" },
    { id: "test:eve", name: "test:eve", role: "viewer" },
  ]);
  assert.deepEqual(Object.keys(team.settings), [...workspaceExportSections]);

  const s = team.settings;
  assert.deepEqual(s.workspace, { createdAt: day(1), personal: false });
  assert.deepEqual(s.accounts, [
    { userId: "github:1", kind: "github", username: "ada", githubLogin: "ada-gh", joinedAt: day(9) },
    { userId: "password:bob", kind: "password", username: "bob", joinedAt: day(2) },
    { userId: "github:3", kind: "github", githubLogin: "cy-gh", joinedAt: day(3) },
    { userId: "password:dee", kind: "password", username: "dee", joinedAt: day(4), suspendedAt: day(20) },
    { userId: "test:eve", kind: "test", joinedAt: day(5) },
  ]);
  assert.deepEqual(s.hosts, [
    { id: "host-ada", name: "Ada's laptop", ownerId: "github:1", shared: true, grants: [
      { userId: null, hostSessions: false, expiresAt: null, createdBy: "github:1" },
      { userId: "password:bob", hostSessions: true, expiresAt: "2099-01-01T00:00:00.000Z", createdBy: "github:1" },
    ] },
    { id: "host-bob", name: "Bob's box", ownerId: "password:bob", shared: false, grants: [] },
  ]);
  assert.deepEqual(s.models, [
    { id: "model-a", name: "Model A", provider: "anthropic", modelId: "claude-x", hostId: "host-ada", available: true },
    { id: "model-b", name: "Model B", provider: "openai", modelId: "gpt-x", hostId: "host-bob", available: false },
    { id: "model-plain", name: "Model P", provider: "openai", modelId: "gpt-z", hostId: null, available: true },
  ]);
  assert.deepEqual(s.repositories, [
    { id: "repo-1", provider: "github", host: "github.com", repositoryId: "123", fullName: "Owner/Project", ref: "main", private: true, forbidDefaultBranchPush: true, lfs: false,
      readAs: "members", createdAt: day(11) },
    { id: "repo-2", provider: "gitlab", host: "gitlab.example.com", repositoryId: "g1", fullName: "group/sub/project", ref: "trunk", private: false,
      forbidDefaultBranchPush: false, lfs: true, readAs: "workspace", createdAt: day(12) },
  ]);
  assert.deepEqual(s.documents, [{ id: "doc-1", kind: "notion", itemId: "abc", itemType: "page", title: "Roadmap", url: "https://www.notion.so/Roadmap-abc", readAs: "members",
    createdBy: "github:8", createdAt: day(13) }]);
  assert.deepEqual(s.connections, [
    { id: "conn-git", family: "git", provider: "gitlab", host: "gitlab.example.com", organization: "", name: "ci-bot", createdBy: "github:1", createdAt: day(13) },
    { id: "conn-doc", family: "document", provider: "notion", host: "", organization: "", name: "Acme Notion", createdBy: "github:1", createdAt: day(14) },
  ]);
  assert.deepEqual(s["push-identities"], [{ id: "identity-1", provider: "github", host: "github.com", scope: "", kind: "github-app", config: { appId: "42", slug: "team-app" },
    status: "ready", createdBy: "github:1", createdAt: day(13) }]);
  assert.deepEqual(s.database, { id: "database-1", host: "db.example.com", port: 5432, database: "pikibun", user: "pikibun_app", tls: "verify-full", caCertificate: null,
    automaticBackupMinutes: 60, connectedBy: "github:1", consents: ["password:bob"], createdAt: day(13) });
  assert.deepEqual(s.network, { mode: "allowlist", domains: ["example.com"], packageRegistries: true });
  assert.deepEqual(s["github-reach"], [{ userId: "github:1", anyRepository: true }, { userId: "password:bob", anyRepository: false }, { userId: "github:3", anyRepository: true },
    { userId: "password:dee", anyRepository: true }, { userId: "test:eve", anyRepository: true }]);
  assert.deepEqual(s.extensions.slice(0, 2), [
    { source: "npm:pi-web-access@1.2.3", enabled: true, settings: { provider: "exa", safe: true }, integrity },
    { source: "piki:git", enabled: false, settings: {} },
  ]);
  assert.deepEqual(s.extensions, (await workspaceExtensions({ DB: db } as Env, "team")).map(({ tools: _tools, ...extension }) => extension));
  assert.deepEqual(s["tool-groups"], { groups: [{ id: "group-1", name: "Reviewers", tools: ["read", "grep", "git"] }], members: [{ userId: "password:dee", groupId: "group-1" }] });
  assert.deepEqual(s["mcp-servers"], [
    { id: "mcp-1", kind: "mcp", name: "Linear", prefix: "linear", url: "https://mcp.linear.app/mcp", queryNames: ["api_key", "team"], enabled: true,
      signInAs: "members-then-workspace", headerNames: ["Authorization"], oauth: { by: "password:bob", at: day(15) }, readOnlyTools: ["list_issues"], offTools: ["delete_issue"],
      createdBy: "github:1", createdAt: day(15) },
    { id: "mcp-http", kind: "http", name: "Tripo", prefix: "tripo", url: "https://api.tripo3d.ai/v2", enabled: false, signInAs: "workspace", headerNames: ["Authorization"],
      readOnlyTools: [], offTools: [], definition: parseHttpApiDefinition(httpDefinition), createdBy: "github:1", createdAt: day(16) },
    { id: "mcp-shared", kind: "mcp", name: "Cy tools", prefix: "cy", url: "https://mcp.example.com/mcp", enabled: true, signInAs: "workspace", headerNames: [], readOnlyTools: [],
      offTools: [], shared: { connectionId: "mconn-cy", userId: "github:3", status: "accepted", acceptedBy: "github:1", acceptedAt: day(17) }, createdBy: "github:1",
      createdAt: day(17) },
    { id: "mcp-plain", kind: "mcp", name: "Plain", prefix: "plain", url: "https://mcp.plain.example/mcp", enabled: true, signInAs: "workspace", headerNames: [],
      readOnlyTools: [], offTools: [], createdBy: "github:1", createdAt: day(18) },
  ]);
  assert.deepEqual(s["mcp-connections"], [
    { id: "mconn-bob", userId: "password:bob", name: "My Linear", url: "https://mcp.linear.app/mcp", queryNames: ["api_key", "team"], headerNames: ["Authorization"], oauth: false,
      serverIds: ["mcp-1"], broughtAt: day(18), createdAt: day(15) },
    { id: "mconn-cy", userId: "github:3", name: "Cy tools", url: "https://mcp.example.com/mcp", headerNames: [], oauth: true, serverIds: ["mcp-shared"], broughtAt: null,
      createdAt: day(16) },
    { id: "mconn-dee", userId: "password:dee", name: "Dee's plain", url: "https://mcp.plain.example/mcp", headerNames: [], oauth: false, serverIds: [], broughtAt: day(20),
      createdAt: day(19) },
  ]);
  assert.equal(s["mcp-servers"][3]!.signInAs, "workspace", "a server that signs in as the workspace calls with no member's connection, brought there or not");
  assert.deepEqual(s.schedules, [
    { id: "schedule-1", name: "Nightly", cron: "0 3 * * *", timeZone: "Europe/Paris", content: "Run the tests", readOnly: false, oneShot: true, enabled: true,
      ownerId: "github:1", createdBy: "github:1", sessionId: null, originSessionId: "session-1", modelId: "model-a", thinkingLevel: "high", createdAt: day(19) },
    { id: "schedule-2", name: "Wake up", cron: "0 3 * * *", timeZone: "Europe/Paris", content: "Read the news", readOnly: true, oneShot: false, enabled: false,
      ownerId: "password:bob", createdBy: "github:1", sessionId: "session-1", originSessionId: null, modelId: null, thinkingLevel: null, createdAt: day(20) },
  ]);
  assert.deepEqual(s.memory, { instructions: "Be kind", memory: "We deploy on Fridays",
    notes: [{ id: "note-1", authorId: "password:dee", sessionId: "session-1", text: "Remember the staging host", createdAt: day(21) }] });
  assert.deepEqual(s["build-caches"], [{ name: "ccache", env: "CCACHE_DIR", writerGroups: ["group-1"] }]);
  assert.deepEqual(s["auto-models"], [{ userId: "password:bob", models: ["anthropic/claude-x"] }]);
  assert.deepEqual(s.transcript, { paging: true, toolOutput: "brief" });
  assert.deepEqual(s.attachments, { maxFileBytes: 2097152 });
  assert.deepEqual(s["child-sessions"], { childModels: false });
  assert.deepEqual(s.packing, { automatic: false });
  assert.deepEqual(s["cache-warming"], { mode: "off" });

  for (const absent of ["github:9", "host-former", "host-revoked", "model-former", "mconn-former", "mconn-elsewhere", sessionTitle, "workspace.AUDITED", "A RUN'S STATE STAYS",
    "A SETTLED NOTE IS HISTORY", "A DISCOVERED TOOL IS LISTED AGAIN", "USERNAME-NOT-EXPORTED", "earlier-database", "example.test"]) {
    assert.ok(!team.text.includes(absent), `the team's file must not hold ${absent}`);
  }

  const other = read(directory, "other");
  assert.deepEqual(other.document.members, [{ id: "password:solo", name: "Solo", login: "solo", role: "owner" }]);
  assert.deepEqual(Object.keys(other.settings), [...workspaceExportSections]);
  const { extensions: otherExtensions, ...unset } = other.settings;
  assert.deepEqual(otherExtensions, (await workspaceExtensions({ DB: db } as Env, "other")).map(({ tools: _tools, ...extension }) => extension));
  assert.deepEqual(unset, {
    workspace: { createdAt: day(2), personal: false }, accounts: [{ userId: "password:solo", kind: "password", username: "solo", joinedAt: day(2) }], hosts: [], models: [],
    repositories: [], documents: [], connections: [], "push-identities": [], database: null, network: { mode: "open", domains: [], packageRegistries: true },
    "github-reach": [{ userId: "password:solo", anyRepository: true }], "tool-groups": { groups: [], members: [] }, "mcp-servers": [], "mcp-connections": [], schedules: [],
    memory: { instructions: "", memory: "", notes: [] }, "build-caches": [], "auto-models": [], transcript: { paging: false, toolOutput: "full" },
    attachments: { maxFileBytes: fileUploadLimits.defaultBytes }, "child-sessions": { childModels: true }, packing: { automatic: true }, "cache-warming": { mode: "idle" },
  });

  const personal = read(directory, "private-ada");
  assert.deepEqual(personal.document.workspace, { id: "private-ada", name: "Private" });
  assert.deepEqual(personal.document.members, [{ id: "github:1", name: "Ada Owner", login: "ada-gh", role: "owner" }]);
  assert.deepEqual(personal.settings.workspace, { createdAt: day(3), personal: true });
  assert.deepEqual(personal.settings.extensions, (await workspaceExtensions({ DB: db } as Env, "private-ada")).map(({ tools: _tools, ...extension }) => extension));
  assert.ok(personal.settings.extensions.some(extension => extension.source === "piki:git" && extension.enabled), "a private workspace's own tools are on, as its sessions have them");

  writeFileSync(join(directory, "workspace-team.json"), "stale");
  await exportWorkspacesForMesh(db, origin, { directory, workspaceId: "team" }, exportedAt);
  assert.equal(readFileSync(join(directory, "workspace-team.json"), "utf8"), team.text, "a second export writes the file again, whole");
  assert.deepEqual(readdirSync(directory).filter(name => name.startsWith(".")), [], "and leaves no temporary file behind");
});

test("pikibun mesh import founds a workspace from a file the Pikibun server wrote, and lists whom to invite", async t => {
  const { db } = await testDatabase();
  t.after(() => db.close());
  await seed(db);
  const root = temporary(t, "mesh-import");
  const [directory, state] = [join(root, "out"), join(root, "state")];
  mkdirSync(state, { mode: 0o700 });
  await exportWorkspacesForMesh(db, origin, { directory }, exportedAt);
  let output = "";
  await meshMain(["import", join(directory, workspaceExportFile("team")), "--state-dir", state], text => { output += text; });
  const { text: written, document: team } = read(directory, "team");
  assert.ok(output.startsWith(`Founded workspace ${team.workspace.name} from ${origin}, with you as its first owner.\n`), output);
  assert.match(output, /\nIts 4 other members join by a code each, with the role they had/);
  const listed = output.split("\n").filter(line => /^ {2}(admin|collaborator|member|viewer) /.test(line));
  assert.deepEqual(listed, team.members.slice(1).map(member => `  ${member.role.padEnd(12)} ${member.name}${member.login ? ` (${member.login})` : ""}`));
  const kept = readdirSync(join(state, "mesh", "imports"));
  assert.equal(kept.length, 1);
  assert.equal(readFileSync(join(state, "mesh", "imports", kept[0]!), "utf8"), written, "the file is kept beside the host's logs for the steps that will read its settings");

  const taken = importedSettings(team.settings as never);
  assert.match(output, new RegExp(`\\nCarried into its log: ${taken.carried.join(", ")}\\.\\nNot carried, and kept beside this host's logs as the file had them: ${taken.left.join(", ")}\\.\\n`));
  for (const section of ["network", "repositories", "extensions"]) assert.ok(taken.carried.includes(section), `${section} is carried: ${taken.carried.join(", ")}`);
  for (const section of ["connections", "push-identities", "mcp-servers", "schedules", "memory", "database"]) assert.ok(taken.left.includes(section), `${section} is named as left: ${taken.left.join(", ")}`);
  const founded = (await meshLogStore(state).workspace(kept[0]!.replace(/\.json$/, "")))!;
  assert.deepEqual(workspaceNetwork(founded.settings), parseNetworkPolicy(team.settings.network), "its network policy is the one it had");
  assert.deepEqual(workspaceRepositories(founded.settings).map(item => [item.provider, item.host, item.fullName, item.ref, item.lfs === true]).sort(),
    (team.settings.repositories as { provider: string; host: string; fullName: string; ref: string; lfs: boolean }[]).map(item => [item.provider, item.host, item.fullName, item.ref || undefined, item.lfs]).sort(), "its repositories are the ones it had");
  assert.deepEqual(loggedExtensions(founded).map(item => [item.source, item.enabled, item.settings]).sort(),
    (team.settings.extensions as { source: string; enabled: boolean; settings: unknown }[]).map(item => [item.source, item.enabled, item.settings]).sort(), "and its extensions, on or off as they were");
  assert.ok(!JSON.stringify(founded).includes("ghp_"), "nothing of a secret is in the log");
});

test("no secret reaches a file: no column that holds one is read, and none of their values is written", async t => {
  const { db, sqlite, setBeforeQuery } = await testDatabase();
  t.after(() => db.close());
  await seed(db);
  const statements: string[] = [];
  setBeforeQuery(sql => { statements.push(sql); });
  const directory = temporary(t, "mesh-export-secrets");
  await exportWorkspacesForMesh(db, origin, { directory }, exportedAt);
  await exportWorkspacesForMesh(db, origin, { directory, workspaceId: "gone" }, exportedAt);
  setBeforeQuery();
  const files = readdirSync(directory).map(name => readFileSync(join(directory, name), "utf8"));
  assert.equal(files.length, 4);

  const holdsSecret = /ciphertext|hash|secret|token|verifier|password|signature|challenge|credential|env_json|binding_json|p256dh|^auth$|^value$|^endpoint$/;
  assert.ok(statements.length > 50);
  for (const sql of statements) assert.doesNotMatch(sql, /ciphertext|_hash|secret|token|verifier|password|signature|challenge|credential|env_json|binding_json|p256dh/i);

  const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map(row => row.name);
  const kept = new Map<string, string[]>();
  for (const table of tables) {
    for (const column of sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]) {
      if (!holdsSecret.test(column.name)) continue;
      const values = (sqlite.prepare(`SELECT ${column.name} AS value FROM ${table} WHERE ${column.name} IS NOT NULL`).all() as { value: unknown }[])
        .map(row => String(row.value)).filter(value => value.length >= 8);
      kept.set(`${table}.${column.name}`, values);
      for (const value of values) for (const text of files) assert.ok(!text.includes(value), `${table}.${column.name} must not reach a file`);
    }
  }
  for (const column of ["users.env_json", "github_tokens.ciphertext", "password_credentials.password_hash", "auth_sessions.token_hash", "auth_sessions.csrf_token",
    "server_keys.value", "git_credentials.ciphertext", "source_accounts.ciphertext", "workspace_invite_links.token_hash", "workspace_invite_links.token_ciphertext",
    "connectors.credential_hash", "connectors.connection_hash", "connector_pairings.code_hash", "session_links.token_hash", "session_links.token_ciphertext",
    "workspace_connections.ciphertext", "push_identities.secret_ciphertext", "workspace_databases.password_ciphertext", "workspace_mcp_servers.headers_ciphertext",
    "workspace_mcp_servers.oauth_ciphertext", "mcp_connections.headers_ciphertext", "mcp_connections.oauth_ciphertext", "mcp_oauth_states.state_hash",
    "mcp_oauth_states.verifier", "mcp_oauth_states.client_ciphertext", "mcp_device_sign_ins.device_ciphertext"]) {
    assert.ok(kept.get(column)?.length, `the fixture keeps a secret in ${column}`);
  }
  for (const text of files) {
    assert.ok(!text.includes("SECRET-"), "nothing the fixture marks as a secret reaches a file, an address's query string included");
    parseWorkspaceExport(JSON.parse(text));
  }
});

test("a deleted workspace is left out of the lot, and written as it was when it is named", async t => {
  const { db } = await testDatabase();
  t.after(() => db.close());
  await seed(db);
  const directory = temporary(t, "mesh-export-deleted");
  const outcome = await exportWorkspacesForMesh(db, origin, { directory, workspaceId: "gone" }, exportedAt);
  assert.deepEqual(outcome.skipped, []);
  assert.deepEqual(readdirSync(directory), ["workspace-gone.json"]);
  const gone = read(directory, "gone");
  assert.deepEqual(gone.document.members, [{ id: "github:1", name: "Ada Owner", login: "ada-gh", role: "owner" }, { id: "password:bob", name: "Bob", login: "bob", role: "member" }]);
  assert.deepEqual(gone.settings.workspace, { createdAt: day(4), personal: false, deleted: { at: day(10), by: "github:1" } });

  const missing = await exportWorkspacesForMesh(db, origin, { directory: join(directory, "never-made"), workspaceId: "nowhere" }, exportedAt);
  assert.deepEqual(meshExportReport(missing), { text: "pikibun: workspace nowhere not found\n", ok: false });
  assert.deepEqual(readdirSync(directory), ["workspace-gone.json"], "a workspace that isn't there makes no directory");
  assert.equal(await workspaceExport(db, origin, "nowhere", exportedAt), null);
});

test("a workspace whose file the mesh would refuse is not written, and the others are", async t => {
  const { db, sqlite } = await testDatabase();
  t.after(() => db.close());
  await seed(db);
  const longId = `test:${"e".repeat(128)}`;
  sqlite.prepare("INSERT INTO users (id, display_name, git_name, git_email, auth_kind, created_at) VALUES (?, 'Long', 'Long', 'long@example.test', 'test', ?)").run(longId, day(1));
  sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES ('other', ?, 'member', ?)").run(longId, day(3));
  sqlite.prepare("UPDATE workspace_members SET role = 'owner' WHERE workspace_id = 'team' AND user_id = 'password:bob'").run();
  const directory = temporary(t, "mesh-export-refused");
  const outcome = await exportWorkspacesForMesh(db, origin, { directory }, exportedAt);
  assert.deepEqual(outcome.written.map(item => item.id), ["private-ada"]);
  assert.deepEqual(outcome.failed, [
    { id: "team", name: `Team ${"n".repeat(95)}`, reason: "its members don't hold exactly one owner, the workspace's own" },
    { id: "other", name: "Other", reason: `its member ${JSON.stringify(longId)} has an ID a file can't hold (at most 128 characters on one line)` },
  ]);
  assert.deepEqual(readdirSync(directory), ["workspace-private-ada.json"]);
  const report = meshExportReport(outcome);
  assert.equal(report.ok, false);
  assert.match(report.text, /pikibun: 2 workspaces could not be written\n {2}team: Team n+: its members don't hold exactly one owner/);

  const exported = await workspaceExport(db, origin, "private-ada", exportedAt);
  assert.ok(exported);
  const large = { ...exported.document, settings: { ...exported.document.settings, memory: { instructions: "", memory: "m".repeat(workspaceExportLimits.bytes), notes: [] } } };
  assert.throws(() => workspaceExportText(large), fails(/its file would be 17 MiB, and a file holds at most 16 MiB \(its largest section is memory\)/));
  assert.throws(() => workspaceExportText({ ...exported.document, members: [] }), fails(/wouldn't be read as a workspace's export/));
});

test("a workspace whose rows can't be read is reported, and the others are written", async t => {
  const { db, sqlite } = await testDatabase();
  t.after(() => db.close());
  await seed(db);
  sqlite.prepare("UPDATE workspace_network_policies SET domains_json = '{' WHERE workspace_id = 'team'").run();
  const directory = temporary(t, "mesh-export-unreadable");
  const outcome = await exportWorkspacesForMesh(db, origin, { directory }, exportedAt);
  assert.deepEqual(outcome.written.map(item => item.id), ["other", "private-ada"]);
  assert.deepEqual(outcome.failed.map(item => item.id), ["team"]);
  assert.match(outcome.failed[0]!.reason, /^what the Pikibun server keeps for it couldn't be read \(.*JSON.*\)$/);
  assert.equal(meshExportReport(outcome).ok, false);
  assert.deepEqual(readdirSync(directory).sort(), ["workspace-other.json", "workspace-private-ada.json"]);
});

test("Postgres writes the same files as SQLite", { skip: postgresServer ? false : "TEST_DATABASE_URL is not set; skipping the export from Postgres" }, async t => {
  const sqlite = await openDatabase("sqlite::memory:");
  t.after(() => sqlite.close());
  const pg = await openDatabase(await postgres());
  t.after(() => pg.close());
  const written: Record<string, string>[] = [];
  for (const db of [sqlite, pg]) {
    await db.migrate();
    await seed(db);
    const directory = temporary(t, `mesh-export-${db.provider}`);
    const outcome = await exportWorkspacesForMesh(db, origin, { directory }, exportedAt);
    assert.deepEqual(outcome.failed, []);
    await exportWorkspacesForMesh(db, origin, { directory, workspaceId: "gone" }, exportedAt);
    written.push(Object.fromEntries(readdirSync(directory).sort().map(name => [name, readFileSync(join(directory, name), "utf8")])));
  }
  assert.equal(pg.provider, "postgres");
  assert.deepEqual(Object.keys(written[1]!), ["workspace-gone.json", "workspace-other.json", "workspace-private-ada.json", "workspace-team.json"]);
  assert.deepEqual(written[1], written[0]);
});

test("the Pikibun server's entry point writes the files with its own settings, and refuses what it can't do", async t => {
  const directory = temporary(t, "mesh-export-cli");
  const url = `sqlite:${join(directory, "control-plane.sqlite")}`;
  const db = await openDatabase(url);
  t.after(() => db.close());
  await db.migrate();
  await seed(db);
  const serving = await lockInstance(db);
  t.after(() => serving.release());
  await assert.rejects(lockInstance(db), InstanceLockedError, "the files are written beside a Pikibun server that serves the database");
  const main = fileURLToPath(new URL("../apps/server/src/main.ts", import.meta.url));
  const run = (args: string[], env: Record<string, string> = { APP_ORIGIN: origin }) => {
    const { APP_ORIGIN: _origin, ...inherited } = process.env;
    return spawnSync(process.execPath, ["--import", "tsx", main, ...args], { encoding: "utf8", env: { ...inherited, DATABASE_URL: url, ...env }, timeout: 120_000 });
  };
  const out = join(directory, "out");

  const all = run(["--mesh-export", out]);
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /^pikibun: wrote 3 workspaces to /);
  assert.match(all.stdout, /pikibun: left out 1 deleted workspace/);
  assert.deepEqual(readdirSync(out).sort(), ["workspace-other.json", "workspace-private-ada.json", "workspace-team.json"]);
  const team = read(out, "team");
  assert.equal(team.document.server, origin);
  assert.equal(team.document.members[0]!.role, "owner");
  assert.ok(!team.text.includes("SECRET-"));

  const one = run([`--mesh-export=${join(directory, "one")}`, "--workspace", "gone"]);
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /^pikibun: wrote 1 workspace to /);
  assert.deepEqual(readdirSync(join(directory, "one")), ["workspace-gone.json"]);

  const missing = run(["--mesh-export", join(directory, "none"), "--workspace", "nowhere"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /pikibun: workspace nowhere not found/);
  const unnamed = run(["--mesh-export", join(directory, "none")], {});
  assert.equal(unnamed.status, 1);
  assert.match(unnamed.stderr, /pikibun: APP_ORIGIN must be this Pikibun server's origin/);
  const usage = run(["--mesh-export"]);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /--mesh-export DIRECTORY writes every workspace's file there/);
  const both = run(["--mesh-export", join(directory, "none"), "--dump-workspace", "team"]);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /one at a time/);
  assert.ok(!readdirSync(directory).includes("none"), "a refused export makes no directory");
});

test("pikibun serve --mesh-export writes the files of the Pikibun on this computer, without starting it", async t => {
  const root = temporary(t, "mesh-export-local");
  const stateDir = join(root, "server");
  const out = join(root, "out");
  await assert.rejects(localMeshExport(stateDir, ["--mesh-export", out]), (error: unknown) => error instanceof ConnectorSetupError && /No Pikibun keeps its data in /.test(error.message));
  assert.deepEqual(readdirSync(root), [], "asking about a state directory that isn't there doesn't make it");

  const state = await loadLocalState(stateDir, { port: 7979 });
  const db = await openDatabase(`sqlite://${join(stateDir, "pikibun.sqlite")}`);
  await db.migrate();
  await seed(db);
  await db.close();

  const running = await openLocalState(stateDir);
  const report = await localMeshExport(stateDir, ["--mesh-export", out, "--workspace", "team"]);
  await running.release();
  assert.equal(report.ok, true);
  assert.match(report.text, /^Wrote 1 workspace to /);
  assert.equal(read(out, "team").document.server, `http://127.0.0.1:${state.port}`);

  await loadLocalState(stateDir, { shared: { origin: "https://shared.example.com", trustProxy: false, signup: "invite", passwordAuth: true, admins: ["password:ada"] } });
  await serveMain(["--mesh-export", out, "--state-dir", stateDir]);
  assert.deepEqual(readdirSync(out).sort(), ["workspace-other.json", "workspace-private-ada.json", "workspace-team.json"]);
  assert.equal(read(out, "other").document.server, "https://shared.example.com", "a Pikibun that was shared is named by the address it was shared at");
  assert.equal(read(out, "team").document.server, "https://shared.example.com");

  const refused = (message: RegExp) => (error: unknown) => error instanceof ConnectorSetupError && message.test(error.message);
  await assert.rejects(serveMain(["--mesh-export", out, "--state-dir", stateDir, "--no-host"]), refused(/it takes only --workspace and --state-dir, not --no-host/));
  await assert.rejects(serveMain(["--workspace", "team", "--state-dir", stateDir]), refused(/--workspace goes with --mesh-export/));
  await assert.rejects(serveMain(["--mesh-export", out, "--state-dir", stateDir, "--workspace", "nowhere"]), refused(/^Workspace nowhere not found$/));
});

test("pikibun serve --mesh-export updates a stopped Pikibun's data to read it, and never a running one's", async t => {
  const root = temporary(t, "mesh-export-older");
  const stateDir = join(root, "server");
  const out = join(root, "out");
  await loadLocalState(stateDir);
  const released = fileURLToPath(new URL("../apps/server/migrations/sqlite/", import.meta.url));
  const files = readdirSync(released).filter(name => name.endsWith(".sql")).sort();
  mkdirSync(join(root, "earlier", "sqlite"), { recursive: true });
  for (const name of files.slice(0, -1)) copyFileSync(join(released, name), join(root, "earlier", "sqlite", name));
  const url = `sqlite://${join(stateDir, "pikibun.sqlite")}`;
  const configured = process.env.MIGRATIONS_DIR;
  process.env.MIGRATIONS_DIR = join(root, "earlier");
  try {
    const earlier = await openDatabase(url);
    await earlier.migrate();
    await insert(earlier, "users", { id: "password:ada", display_name: "Ada", git_name: "Ada", git_email: "ada@example.test", auth_kind: "password", created_at: day(1),
      username: "ada" });
    await insert(earlier, "workspaces", { id: "mine", name: "Private", owner_id: "password:ada", created_at: day(1) });
    await insert(earlier, "workspace_members", { workspace_id: "mine", user_id: "password:ada", role: "owner", created_at: day(1) });
    await earlier.close();
  } finally {
    if (configured === undefined) delete process.env.MIGRATIONS_DIR; else process.env.MIGRATIONS_DIR = configured;
  }
  const applied = async () => {
    const db = await openDatabase(url);
    try { return Number(await db.query<{ n: number }>("SELECT COUNT(*) AS n FROM schema_migrations").first("n")); } finally { await db.close(); }
  };
  assert.equal(await applied(), files.length - 1);

  const running = await openLocalState(stateDir);
  await assert.rejects(localMeshExport(stateDir, ["--mesh-export", out]),
    (error: unknown) => error instanceof ConnectorSetupError && /is an older release, whose data this one would update to read it: stop it or update it, then export/.test(error.message));
  assert.equal(await applied(), files.length - 1, "a running Pikibun's data is left as its release keeps it");
  assert.deepEqual(readdirSync(root).sort(), ["earlier", "server"]);
  await running.release();

  const report = await localMeshExport(stateDir, ["--mesh-export", out]);
  assert.equal(report.ok, true);
  assert.equal(await applied(), files.length);
  assert.deepEqual(read(out, "mine").document.members, [{ id: "password:ada", name: "Ada", login: "ada", role: "owner" }]);
  await (await openLocalState(stateDir)).release();
});

test("a workspace's export for the mesh and a dump of its sessions, which name one format, are not taken for each other", async t => {
  const { db } = await testDatabase();
  t.after(() => db.close());
  await seed(db);
  const exported = await workspaceExport(db, origin, "team", exportedAt);
  assert.ok(exported);
  const notADump = (error: unknown) => error instanceof DumpImportError && /export for the mesh \(--mesh-export\), not a dump/.test(error.message);
  const file = JSON.parse(workspaceExportText(exported.document)) as unknown;
  assert.throws(() => dumpWorkspaceId(file), notADump, "the command line's import finds its workspace this way");
  assert.throws(() => importFromDump(file, { id: "team", name: "Team", ownerId: "github:1" }), notADump, "and so does a workspace's Import dump");
  const dump = await exportWorkspace(db, "team", null);
  assert.ok(dump);
  assert.equal(dump.format, WORKSPACE_EXPORT_FORMAT);
  assert.equal(dumpWorkspaceId(JSON.parse(JSON.stringify(dump))), "team");
  assert.throws(() => parseWorkspaceExport(JSON.parse(JSON.stringify(dump))), /That isn't a workspace a Pikibun server exported/);
});
