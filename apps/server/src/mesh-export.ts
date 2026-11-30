import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { defaultGitHubReach } from '../../../packages/shared/src/github-reach.js';
import { parseHttpApiDefinition } from '../../../packages/shared/src/http-apis.js';
import { remoteMcpSignInAsValues, type RemoteMcpSignInAs } from '../../../packages/shared/src/remote-mcp.js';
import { canonicalGroupTools } from '../../../packages/shared/src/tool-groups.js';
import { thinkingLevels, type ThinkingLevel, type WorkspaceRole } from '../../../packages/shared/src/types.js';
import {
  parseWorkspaceExport, WORKSPACE_EXPORT_FORMAT, workspaceExportLimits, type WorkspaceExport, type WorkspaceExportMember,
} from '../../../packages/shared/src/workspace-export.js';
import type {
  ExportedAccount, ExportedConnection, ExportedDatabase, ExportedDocument, ExportedHost, ExportedHostGrant, ExportedMcpConnection, ExportedMcpServer, ExportedModel,
  ExportedPushIdentity, ExportedRepository, ExportedSchedule, WorkspaceExportSections,
} from '../../../packages/shared/src/workspace-export-sections.js';
import { workspaceExtensions, workspaceNetworkPolicy } from './authority/index.js';
import { workspacePackingSettings } from './automatic-packing.js';
import { workspaceBuildCaches } from './build-caches.js';
import { workspaceCacheWarming } from './cache-warming-settings.js';
import { workspaceChildSessionSettings } from './child-session-settings.js';
import type { Database, SqlValue } from './db/types.js';
import { workspaceAttachmentSettings } from './file-uploads.js';
import { workspaceTranscriptSettings } from './transcript-settings.js';
import type { Env } from './types.js';

export class MeshExportError extends Error {}

export interface MeshExportRequest { directory: string; workspaceId?: string }

const MESH_EXPORT = '--mesh-export';
const WORKSPACE = '--workspace';
const FILE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const usage = `${MESH_EXPORT} DIRECTORY writes every workspace's file there; add ${WORKSPACE} WORKSPACE_ID for one alone`;

function flagValues(argv: readonly string[], flag: string): (string | undefined)[] {
  return argv.flatMap((argument, index) => argument === flag ? [argv[index + 1]] : argument.startsWith(`${flag}=`) ? [argument.slice(flag.length + 1)] : []);
}

export function meshExportRequest(argv: readonly string[]): MeshExportRequest | null {
  const directories = flagValues(argv, MESH_EXPORT);
  const workspaces = flagValues(argv, WORKSPACE);
  if (!directories.length) {
    if (workspaces.length) throw new MeshExportError(`${WORKSPACE} goes with ${MESH_EXPORT}: ${usage}`);
    return null;
  }
  const [directory] = directories;
  const [workspaceId] = workspaces;
  if (directories.length > 1 || !directory || directory.startsWith('--') || workspaces.length > 1
    || (workspaces.length === 1 && (!workspaceId || !FILE_ID.test(workspaceId)))) {
    throw new MeshExportError(usage);
  }
  return { directory, ...(workspaceId ? { workspaceId } : {}) };
}

export function exportOrigin(value: string | undefined): string {
  let origin: string | undefined;
  try {
    const url = new URL(value ?? '');
    if (url.origin === value && (url.protocol === 'https:' || url.protocol === 'http:')) origin = url.origin;
  } catch { origin = undefined; }
  if (!origin || origin.length > 300) {
    throw new MeshExportError('APP_ORIGIN must be this Pikibun server\'s origin, such as https://pikibun.example.com (no path or trailing slash): each file names the Pikibun server it came from');
  }
  return origin;
}

const CONTROL = /[\x00-\x1f\x7f]/;
const CONTROLS = /[\x00-\x1f\x7f]+/g;

function oneLine(value: string | null | undefined, most: number): string {
  const cleaned = (value ?? '').replace(CONTROLS, ' ').trim();
  if (cleaned.length <= most) return cleaned;
  const cut = cleaned.slice(0, most);
  return (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).trimEnd();
}

function parsed(json: string | null | undefined): unknown {
  if (!json) return null;
  try { return JSON.parse(json); } catch { return null; }
}

function strings(json: string | null | undefined): string[] {
  const value = parsed(json);
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

const on = (value: number | string | null | undefined): boolean => Number(value ?? 0) === 1;

function address(value: string): { url: string; queryNames?: string[] } {
  try {
    const url = new URL(value);
    const queryNames = [...new Set(url.searchParams.keys())];
    url.search = '';
    url.hash = '';
    return { url: url.href, ...(queryNames.length ? { queryNames } : {}) };
  } catch {
    return { url: value.split(/[?#]/)[0]! };
  }
}

interface ListedWorkspace {
  id: string; name: string; owner_id: string; created_at: string; personal: number | string; deleted_at: string | null; deleted_by: string | null;
}

interface MemberRow {
  user_id: string; role: WorkspaceRole; created_at: string; display_name: string; github_login: string | null; username: string | null;
  auth_kind: ExportedAccount['kind']; suspended_at: string | null;
}

const workspaceSelect = `SELECT w.id, w.name, w.owner_id, w.created_at, d.deleted_at, d.deleted_by,
    CASE WHEN EXISTS (SELECT 1 FROM personal_workspaces p WHERE p.workspace_id = w.id) THEN 1 ELSE 0 END AS personal
  FROM workspaces w LEFT JOIN deleted_workspaces d ON d.workspace_id = w.id`;

const memberSelect = (table: 'workspace_members' | 'deleted_workspace_members') => `SELECT m.user_id, m.role, m.created_at, u.display_name, u.github_login, u.username,
    u.auth_kind, u.suspended_at
  FROM ${table} m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at, m.user_id`;

export interface WorkspaceExportResult { document: WorkspaceExport; notes: string[] }

async function exportOf(db: Database, server: string, workspace: ListedWorkspace, exportedAt: string): Promise<WorkspaceExportResult> {
  const all = <T>(sql: string, ...values: SqlValue[]) => db.query<T>(sql).bind(...values).all();
  const first = <T>(sql: string, ...values: SqlValue[]) => db.query<T>(sql).bind(...values).first();
  const id = workspace.id;
  const notes: string[] = [];

  const name = oneLine(workspace.name, workspaceExportLimits.name) || id;
  if (name !== workspace.name) notes.push(`its name is written as "${name}": a name in a file is one line of at most ${workspaceExportLimits.name} characters`);

  const memberRows = await all<MemberRow>(memberSelect(workspace.deleted_at === null ? 'workspace_members' : 'deleted_workspace_members'), id);
  const owners = memberRows.filter(row => row.role === 'owner');
  if (owners.length !== 1 || owners[0]!.user_id !== workspace.owner_id) throw new MeshExportError('its members don\'t hold exactly one owner, the workspace\'s own');
  if (memberRows.length > workspaceExportLimits.members) {
    throw new MeshExportError(`it has ${memberRows.length} members, and a file holds at most ${workspaceExportLimits.members}`);
  }
  const unnamed = memberRows.find(row => !row.user_id.trim() || row.user_id.length > 128 || CONTROL.test(row.user_id));
  if (unnamed) throw new MeshExportError(`its member ${JSON.stringify(unnamed.user_id)} has an ID a file can't hold (at most 128 characters on one line)`);
  const ordered = [owners[0]!, ...memberRows.filter(row => row.role !== 'owner')];
  const members = ordered.map((row): WorkspaceExportMember => {
    const login = oneLine(row.github_login ?? row.username, 200);
    return { id: row.user_id, name: oneLine(row.display_name, 200) || login || row.user_id, ...(login ? { login } : {}), role: row.role };
  });
  const member = new Set(members.map(item => item.id));
  const accounts = ordered.map((row): ExportedAccount => ({
    userId: row.user_id, kind: row.auth_kind, ...(row.username ? { username: row.username } : {}), ...(row.github_login ? { githubLogin: row.github_login } : {}),
    joinedAt: row.created_at, ...(row.suspended_at ? { suspendedAt: row.suspended_at } : {}),
  }));

  const hostRows = await all<{ id: string; name: string; owner_id: string; shared: number | string }>(`SELECT c.id, c.name, c.owner_id,
      CASE WHEN EXISTS (SELECT 1 FROM connector_shares sh WHERE sh.connector_id = c.id AND sh.workspace_id = cw.workspace_id) THEN 1 ELSE 0 END AS shared
    FROM connectors c JOIN connector_workspaces cw ON cw.connector_id = c.id
    WHERE cw.workspace_id = ? AND c.revoked_at IS NULL AND c.removed_at IS NULL ORDER BY c.created_at, c.id`, id);
  const grantRows = await all<{ connector_id: string; user_id: string; host_sessions: number | string; expires_at: number | string | null; created_by: string }>(
    `SELECT g.connector_id, g.user_id, g.host_sessions, g.expires_at, g.created_by FROM connector_host_grants g
      WHERE g.workspace_id = ? AND (g.expires_at IS NULL OR g.expires_at > ?) ORDER BY g.connector_id, g.user_id`, id, Math.floor(Date.parse(exportedAt) / 1000));
  const hosts = hostRows.filter(row => member.has(row.owner_id)).map((row): ExportedHost => ({
    id: row.id, name: row.name, ownerId: row.owner_id, shared: on(row.shared),
    grants: grantRows.filter(grant => grant.connector_id === row.id && (grant.user_id === '' || member.has(grant.user_id))).map((grant): ExportedHostGrant => ({
      userId: grant.user_id || null, hostSessions: on(grant.host_sessions),
      expiresAt: grant.expires_at === null ? null : new Date(Number(grant.expires_at) * 1000).toISOString(), createdBy: grant.created_by,
    })),
  }));
  const host = new Set(hosts.map(item => item.id));

  const modelRows = await all<{ id: string; name: string; provider: string; model_id: string; connector_id: string | null; available: number | string }>(
    'SELECT id, name, provider, model_id, connector_id, available FROM models WHERE workspace_id = ? ORDER BY created_at, id', id);
  const models = modelRows.filter(row => row.connector_id === null || host.has(row.connector_id)).map((row): ExportedModel => ({
    id: row.id, name: row.name, provider: row.provider, modelId: row.model_id, hostId: row.connector_id, available: on(row.available),
  }));

  const readAs = (value: string | null) => value === 'workspace' ? 'workspace' as const : 'members' as const;
  const repositoryRows = await all<{
    id: string; provider: ExportedRepository['provider']; host: string; repository_id: string; full_name: string; ref: string; private: number | string; created_at: string;
    forbid_default_branch: number | string | null; lfs_enabled: number | string | null; read_as: string | null;
  }>(`SELECT r.id, r.provider, r.host, r.repository_id, r.full_name, r.ref, r.private, r.created_at, p.forbid_default_branch, l.enabled AS lfs_enabled, s.read_as
    FROM workspace_repositories r
    LEFT JOIN repository_push_policies p ON p.binding_id = r.id AND p.workspace_id = r.workspace_id
    LEFT JOIN repository_lfs_settings l ON l.binding_id = r.id AND l.workspace_id = r.workspace_id
    LEFT JOIN source_read_settings s ON s.source_id = r.id AND s.workspace_id = r.workspace_id
    WHERE r.workspace_id = ? ORDER BY r.created_at, r.id`, id);
  const repositories = repositoryRows.map((row): ExportedRepository => ({
    id: row.id, provider: row.provider, host: row.host, repositoryId: row.repository_id, fullName: row.full_name, ref: row.ref, private: on(row.private),
    forbidDefaultBranchPush: on(row.forbid_default_branch), lfs: on(row.lfs_enabled), readAs: readAs(row.read_as), createdAt: row.created_at,
  }));

  const documentRows = await all<{
    source_id: string; kind: ExportedDocument['kind']; item_id: string; item_type: ExportedDocument['itemType']; title: string; url: string; created_by: string;
    created_at: string; read_as: string | null;
  }>(`SELECT d.source_id, d.kind, d.item_id, d.item_type, d.title, d.url, d.created_by, s.created_at, r.read_as
    FROM document_sources d JOIN workspace_sources s ON s.id = d.source_id AND s.kind = d.kind
    LEFT JOIN source_read_settings r ON r.source_id = d.source_id AND r.workspace_id = d.workspace_id
    WHERE d.workspace_id = ? ORDER BY s.created_at, d.source_id`, id);
  const documents = documentRows.map((row): ExportedDocument => ({
    id: row.source_id, kind: row.kind, itemId: row.item_id, itemType: row.item_type, title: row.title, url: row.url, readAs: readAs(row.read_as),
    createdBy: row.created_by, createdAt: row.created_at,
  }));

  const connectionRows = await all<{
    id: string; family: ExportedConnection['family']; provider: string; host: string; organization: string; name: string; created_by: string; created_at: string;
  }>('SELECT id, family, provider, host, organization, name, created_by, created_at FROM workspace_connections WHERE workspace_id = ? ORDER BY created_at, id', id);
  const connections = connectionRows.map((row): ExportedConnection => ({
    id: row.id, family: row.family, provider: row.provider, host: row.host, organization: row.organization, name: row.name, createdBy: row.created_by,
    createdAt: row.created_at,
  }));

  const identityRows = await all<{
    id: string; provider: ExportedPushIdentity['provider']; host: string; scope: string; kind: ExportedPushIdentity['kind']; config_json: string;
    status: ExportedPushIdentity['status']; created_by: string; created_at: string;
  }>('SELECT id, provider, host, scope, kind, config_json, status, created_by, created_at FROM push_identities WHERE workspace_id = ? ORDER BY provider, host, scope, id', id);
  const pushIdentities = identityRows.map((row): ExportedPushIdentity => {
    const config = parsed(row.config_json);
    return {
      id: row.id, provider: row.provider, host: row.host, scope: row.scope, kind: row.kind,
      config: Object.fromEntries(Object.entries(config && typeof config === 'object' && !Array.isArray(config) ? config : {})
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
      status: row.status, createdBy: row.created_by, createdAt: row.created_at,
    };
  });

  const databaseRow = await first<{
    id: string; host: string; port: number | string; database_name: string; username: string; tls: ExportedDatabase['tls']; ca_certificate: string | null;
    automatic_backup_minutes: number | string | null; created_by: string; created_at: string;
  }>(`SELECT id, host, port, database_name, username, tls, ca_certificate, automatic_backup_minutes, created_by, created_at
    FROM workspace_databases WHERE workspace_id = ?`, id);
  const consents = databaseRow ? await all<{ user_id: string }>(
    'SELECT user_id FROM workspace_database_consents WHERE workspace_id = ? AND database_id = ? ORDER BY user_id', id, databaseRow.id) : [];
  const database: ExportedDatabase | null = databaseRow ? {
    id: databaseRow.id, host: databaseRow.host, port: Number(databaseRow.port), database: databaseRow.database_name, user: databaseRow.username, tls: databaseRow.tls,
    caCertificate: databaseRow.ca_certificate, automaticBackupMinutes: databaseRow.automatic_backup_minutes === null ? null : Number(databaseRow.automatic_backup_minutes),
    connectedBy: databaseRow.created_by, consents: consents.map(row => row.user_id).filter(userId => member.has(userId)), createdAt: databaseRow.created_at,
  } : null;

  const network = await workspaceNetworkPolicy(db, id);
  const transcript = await workspaceTranscriptSettings(db, id);
  const attachments = await workspaceAttachmentSettings(db, id);
  const childSessions = await workspaceChildSessionSettings(db, id);
  const packing = await workspacePackingSettings(db, id);
  const cacheWarming = await workspaceCacheWarming(db, id);
  const reachRows = await all<{ user_id: string; any_repository: number | string }>('SELECT user_id, any_repository FROM member_github_reach WHERE workspace_id = ?', id);
  const reach = new Map(reachRows.map(row => [row.user_id, on(row.any_repository)]));
  const extensions = await workspaceExtensions({ DB: db } as Env, id);

  const groupRows = await all<{ id: string; name: string; tools_json: string }>(
    'SELECT id, name, tools_json FROM workspace_tool_groups WHERE workspace_id = ? ORDER BY created_at, id', id);
  const groups = groupRows.map(row => {
    const tools = parsed(row.tools_json);
    return { id: row.id, name: row.name, tools: canonicalGroupTools(Array.isArray(tools) ? tools : []) };
  });
  const group = new Set(groups.map(item => item.id));
  const groupMembers = await all<{ user_id: string; group_id: string }>(
    'SELECT user_id, group_id FROM workspace_member_tool_groups WHERE workspace_id = ? ORDER BY user_id', id);

  const serverRows = await all<{
    id: string; kind: string | null; name: string; prefix: string; url: string; header_names_json: string; read_only_tools_json: string; off_tools_json: string | null;
    enabled: number | string; sign_in_as: string | null; definition_json: string | null; oauth_by: string | null; oauth_at: string | null;
    shared_connection_id: string | null; share_status: string | null; accepted_by: string | null; accepted_at: string | null; created_by: string; created_at: string;
  }>(`SELECT id, kind, name, prefix, url, header_names_json, read_only_tools_json, off_tools_json, enabled, sign_in_as, definition_json, oauth_by, oauth_at,
      shared_connection_id, share_status, accepted_by, accepted_at, created_by, created_at
    FROM workspace_mcp_servers WHERE workspace_id = ? ORDER BY created_at, id`, id);
  const mcpConnectionRows = await all<{
    id: string; user_id: string; name: string; url: string; header_names_json: string; oauth_at: string | null; created_at: string; brought_at: string | null;
  }>(`SELECT c.id, c.user_id, c.name, c.url, c.header_names_json, c.oauth_at, c.created_at, w.created_at AS brought_at
    FROM mcp_connections c LEFT JOIN mcp_connection_workspaces w ON w.connection_id = c.id AND w.workspace_id = ?
    WHERE w.workspace_id IS NOT NULL
      OR EXISTS (SELECT 1 FROM workspace_mcp_servers s WHERE s.workspace_id = ? AND s.shared_connection_id = c.id)
    ORDER BY c.created_at, c.id`, id, id);
  const sharer = new Map(mcpConnectionRows.map(row => [row.id, row.user_id]));
  const signInAs = (row: { sign_in_as: string | null }): RemoteMcpSignInAs =>
    (remoteMcpSignInAsValues as readonly string[]).includes(row.sign_in_as ?? '') ? row.sign_in_as as RemoteMcpSignInAs : 'workspace';
  const mcpServers = serverRows.map((row): ExportedMcpServer => {
    let definition: ExportedMcpServer['definition'];
    if (row.kind === 'http' && row.definition_json) {
      try { definition = parseHttpApiDefinition(JSON.parse(row.definition_json)); } catch { definition = undefined; }
    }
    return {
      id: row.id, kind: row.kind === 'http' ? 'http' : 'mcp', name: row.name, prefix: row.prefix, ...address(row.url), enabled: on(row.enabled), signInAs: signInAs(row),
      headerNames: strings(row.header_names_json), ...(row.oauth_at ? { oauth: { by: row.oauth_by, at: row.oauth_at } } : {}),
      readOnlyTools: strings(row.read_only_tools_json), offTools: strings(row.off_tools_json), ...(definition ? { definition } : {}),
      ...(row.shared_connection_id ? { shared: {
        connectionId: row.shared_connection_id, userId: sharer.get(row.shared_connection_id) ?? null, status: row.share_status === 'pending' ? 'pending' as const : 'accepted' as const,
        ...(row.accepted_by ? { acceptedBy: row.accepted_by } : {}), ...(row.accepted_at ? { acceptedAt: row.accepted_at } : {}),
      } } : {}),
      createdBy: row.created_by, createdAt: row.created_at,
    };
  });
  const mcpConnections = mcpConnectionRows.filter(row => member.has(row.user_id)).map((row): ExportedMcpConnection => ({
    id: row.id, userId: row.user_id, name: row.name, ...address(row.url), headerNames: strings(row.header_names_json), oauth: row.oauth_at !== null,
    serverIds: serverRows.filter(item => item.shared_connection_id === row.id
      || (row.brought_at !== null && item.shared_connection_id === null && item.url === row.url && signInAs(item) !== 'workspace')).map(item => item.id),
    broughtAt: row.brought_at, createdAt: row.created_at,
  }));

  const scheduleRows = await all<{
    id: string; session_id: string | null; origin_session_id: string | null; owner_id: string; created_by: string; name: string; cron: string; time_zone: string;
    content: string; access: string; one_shot: number | string | null; model_id: string | null; thinking_level: string | null; enabled: number | string; created_at: string;
  }>(`SELECT id, session_id, origin_session_id, owner_id, created_by, name, cron, time_zone, content, access, one_shot, model_id, thinking_level, enabled, created_at
    FROM schedules WHERE workspace_id = ? ORDER BY created_at, id`, id);
  const schedules = scheduleRows.map((row): ExportedSchedule => ({
    id: row.id, name: row.name, cron: row.cron, timeZone: row.time_zone, content: row.content, readOnly: row.access === 'read', oneShot: on(row.one_shot ?? 1),
    enabled: on(row.enabled), ownerId: row.owner_id, createdBy: row.created_by, sessionId: row.session_id, originSessionId: row.origin_session_id, modelId: row.model_id,
    thinkingLevel: (thinkingLevels as readonly string[]).includes(row.thinking_level ?? '') ? row.thinking_level as ThinkingLevel : null, createdAt: row.created_at,
  }));

  const memory = await first<{ instructions: string; memory: string }>('SELECT instructions, memory FROM workspace_memory WHERE workspace_id = ?', id);
  const noteRows = await all<{ id: string; author_id: string; session_id: string | null; text: string; created_at: string }>(
    `SELECT id, author_id, session_id, text, created_at FROM workspace_memory_notes WHERE workspace_id = ? AND status = 'pending' ORDER BY created_at, id`, id);

  const autoRows = await all<{ user_id: string; models_json: string }>('SELECT user_id, models_json FROM member_auto_models WHERE workspace_id = ? ORDER BY user_id', id);

  const settings: WorkspaceExportSections = {
    workspace: {
      createdAt: workspace.created_at, personal: on(workspace.personal),
      ...(workspace.deleted_at !== null ? { deleted: { at: workspace.deleted_at, by: workspace.deleted_by ?? workspace.owner_id } } : {}),
    },
    accounts, hosts, models, repositories, documents, connections,
    'push-identities': pushIdentities,
    database,
    network: { mode: network.mode, domains: network.domains.filter(domain => typeof domain === 'string'), packageRegistries: network.packageRegistries },
    'github-reach': members.map(item => ({ userId: item.id, anyRepository: reach.get(item.id) ?? defaultGitHubReach.anyRepository })),
    extensions: extensions.map(extension => ({
      source: extension.source, enabled: extension.enabled, settings: extension.settings, ...(extension.integrity ? { integrity: extension.integrity } : {}),
    })),
    'tool-groups': {
      groups,
      members: groupMembers.filter(row => member.has(row.user_id) && group.has(row.group_id)).map(row => ({ userId: row.user_id, groupId: row.group_id })),
    },
    'mcp-servers': mcpServers,
    'mcp-connections': mcpConnections,
    schedules,
    memory: {
      instructions: memory?.instructions ?? '', memory: memory?.memory ?? '',
      notes: noteRows.map(row => ({ id: row.id, authorId: row.author_id, sessionId: row.session_id, text: row.text, createdAt: row.created_at })),
    },
    'build-caches': (await workspaceBuildCaches(db, id)).map(cache => ({ name: cache.name, env: cache.env, writerGroups: cache.writerGroups })),
    'auto-models': autoRows.flatMap(row => {
      const chosen = strings(row.models_json);
      return member.has(row.user_id) && chosen.length ? [{ userId: row.user_id, models: chosen }] : [];
    }),
    transcript: { paging: transcript.paging, toolOutput: transcript.toolOutput },
    attachments: { maxFileBytes: attachments.maxFileBytes },
    'child-sessions': { childModels: childSessions.childModels },
    packing: { automatic: packing.automatic },
    'cache-warming': { mode: cacheWarming.mode },
  };

  const document: WorkspaceExport = { format: WORKSPACE_EXPORT_FORMAT, exportedAt, server, workspace: { id, name }, members, settings: { ...settings } };
  return { document, notes };
}

async function listedWorkspace(db: Database, workspaceId: string): Promise<ListedWorkspace | null> {
  return db.query<ListedWorkspace>(`${workspaceSelect} WHERE w.id = ?`).bind(workspaceId).first();
}

export async function workspaceExport(db: Database, server: string, workspaceId: string, exportedAt: string = new Date().toISOString()): Promise<WorkspaceExportResult | null> {
  const workspace = await listedWorkspace(db, workspaceId);
  return workspace ? exportOf(db, server, workspace, exportedAt) : null;
}

export function workspaceExportText(document: WorkspaceExport): string {
  const text = `${JSON.stringify(document, null, 2)}\n`;
  const bytes = Buffer.byteLength(text);
  if (bytes > workspaceExportLimits.bytes) {
    const [largest] = Object.entries(document.settings).map(([section, value]) => [section, Buffer.byteLength(JSON.stringify(value) ?? '')] as const)
      .sort((a, b) => b[1] - a[1]);
    throw new MeshExportError(`its file would be ${Math.ceil(bytes / 1024 / 1024)} MiB, and a file holds at most ${workspaceExportLimits.bytes / 1024 / 1024} MiB`
      + (largest ? ` (its largest section is ${largest[0]})` : ''));
  }
  try { parseWorkspaceExport(JSON.parse(text)); }
  catch { throw new MeshExportError('its file wouldn\'t be read as a workspace\'s export'); }
  return text;
}

export const workspaceExportFile = (workspaceId: string): string => `workspace-${workspaceId}.json`;

async function writeWhole(directory: string, name: string, text: string): Promise<string> {
  const path = join(directory, name);
  const temporary = join(directory, `.${name}.${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(text);
    await file.sync();
  } catch (error) {
    await file.close();
    await unlink(temporary).catch(() => {});
    throw error;
  }
  await file.close();
  try { await rename(temporary, path); } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
  return path;
}

export interface MeshExportOutcome {
  directory: string;
  written: { id: string; name: string; members: number; file: string; notes: string[] }[];
  skipped: { id: string; name: string }[];
  failed: { id: string; name: string; reason: string }[];
  missing?: string;
}

export async function exportWorkspacesForMesh(db: Database, server: string, request: MeshExportRequest, exportedAt: string = new Date().toISOString()): Promise<MeshExportOutcome> {
  const directory = resolve(request.directory);
  const outcome: MeshExportOutcome = { directory, written: [], skipped: [], failed: [] };
  let workspaces: ListedWorkspace[];
  if (request.workspaceId !== undefined) {
    const one = await listedWorkspace(db, request.workspaceId);
    if (!one) return { ...outcome, missing: request.workspaceId };
    workspaces = [one];
  } else {
    workspaces = await db.query<ListedWorkspace>(`${workspaceSelect} ORDER BY w.created_at, w.id`).all();
  }
  try { await mkdir(directory, { recursive: true, mode: 0o700 }); }
  catch (error) { throw new MeshExportError(`${directory} can't be made a directory to write into (${(error as NodeJS.ErrnoException).code ?? 'error'})`); }
  for (const workspace of workspaces) {
    const label = { id: workspace.id, name: oneLine(workspace.name, workspaceExportLimits.name) || workspace.id };
    if (workspace.deleted_at !== null && request.workspaceId === undefined) {
      outcome.skipped.push(label);
      continue;
    }
    try {
      if (!FILE_ID.test(workspace.id)) throw new MeshExportError('its ID can\'t name a file');
      const { document, notes } = await exportOf(db, server, workspace, exportedAt);
      const text = workspaceExportText(document);
      let file: string;
      try { file = await writeWhole(directory, workspaceExportFile(workspace.id), text); }
      catch (error) { throw new MeshExportError(`its file couldn't be written in ${directory} (${(error as NodeJS.ErrnoException).code ?? 'error'})`); }
      outcome.written.push({ ...label, name: document.workspace.name, members: document.members.length, file, notes });
    } catch (error) {
      outcome.failed.push({ ...label, reason: error instanceof MeshExportError ? error.message
        : `what the Pikibun server keeps for it couldn't be read (${oneLine(error instanceof Error ? error.message : String(error), 300)})` });
    }
  }
  return outcome;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function meshExportReport(outcome: MeshExportOutcome, prefix = 'pikibun: '): { text: string; ok: boolean } {
  const head = (line: string) => prefix ? `${prefix}${line}` : line.replace(/^./, first => first.toUpperCase());
  if (outcome.missing !== undefined) return { text: `${head(`workspace ${outcome.missing} not found`)}\n`, ok: false };
  const lines = [head(`wrote ${count(outcome.written.length, 'workspace')} to ${outcome.directory}`)];
  for (const item of outcome.written) {
    lines.push(`  ${item.file}: ${item.name}, ${count(item.members, 'member')}`);
    for (const note of item.notes) lines.push(`    ${note}`);
  }
  if (outcome.skipped.length) {
    lines.push(head(`left out ${count(outcome.skipped.length, 'deleted workspace')}; ${MESH_EXPORT} with ${WORKSPACE} writes one as it was when it was deleted`));
    for (const item of outcome.skipped) lines.push(`  ${item.id}: ${item.name}`);
  }
  if (outcome.failed.length) {
    lines.push(head(`${count(outcome.failed.length, 'workspace')} could not be written`));
    for (const item of outcome.failed) lines.push(`  ${item.id}: ${item.name}: ${item.reason}`);
  }
  return { text: `${lines.join('\n')}\n`, ok: outcome.failed.length === 0 };
}
