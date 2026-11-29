import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { HTTPException } from 'hono/http-exception';
import { app } from '../apps/server/src/index.js';
import { authenticateConnectorSocket } from '../apps/server/src/authority/hosts.js';
import { type ConnectorRelayEnvelope } from '../apps/server/src/connector-transport.js';
import type { Env } from '../apps/server/src/types.js';
import { decryptToken, encryptToken } from '../apps/server/src/authority/vault.js';
import { runScheduledPrompts } from '../apps/server/src/scheduled-prompts.js';
import { runAutomaticPacking } from '../apps/server/src/automatic-packing.js';
import { sideAskPreview } from '../apps/server/src/side-asks.js';
import { archiveDescendantsLimit } from '../apps/server/src/sessions.js';
import { fakeHub, seedAgentVersion, seedSavedAgentSession, testDatabase, type FakeHub } from './helpers/control-plane.js';
import type { ConnectorCredentials, ConnectorInfo, ConnectorPairing, HostCommandGrant, HostModelSettings } from '../packages/shared/src/connector.js';
import type { AgentVersion, GitHubIssueView, ModelDefinition, Operation, PullRequestReview, RunnerBinding, SessionRecord, SessionView } from '../packages/shared/src/types.js';
import { retiredToolNames, toolNames } from '../packages/shared/src/types.js';
import { MINIMUM_CONNECTOR_VERSION } from '../packages/shared/src/version.js';
import type { LocalChanges } from '../packages/shared/src/local-changes.js';
import { sha256 } from '../packages/shared/src/crypto.js';
import { fileUploadLimits } from '../packages/shared/src/file-uploads.js';
import { mediaLimits } from '../packages/shared/src/media.js';
import { diffView } from '../packages/shared/src/view-patch.js';
import type { SourceReadView, WorkspaceDocumentSource } from '../packages/shared/src/sources.js';
import { bundledToolDefinitions, parseToolDefinitions } from '../packages/shared/src/tool-definitions.js';
import { bundledCliDefinitions, parseCliDefinitions, withoutCliHints } from '../packages/shared/src/cli-definitions.js';
import type { WorkspaceConnection } from '../packages/shared/src/workspace-connections.js';
import { groupTools, type ToolGroupSettings } from '../packages/shared/src/tool-groups.js';
import { parseWorkspaceExtensionsAnswer } from '../packages/shared/src/host-extensions.js';
import type { McpConnection, McpDeviceSignIn, RemoteMcpHttpRequest, RemoteMcpHttpResponse, WorkspaceMcpServer } from '../packages/shared/src/remote-mcp.js';
import { remoteMcpLimits, remoteMcpToolKey } from '../packages/shared/src/remote-mcp.js';
import { broughtConnection } from '../apps/server/src/authority/remote-mcp/connections.js';
import { httpApiPreset } from '../packages/shared/src/http-api-presets.js';
import { publicLookup, RemoteMcpRefused } from '../apps/server/src/authority/remote-mcp/transport.js';
import { authorizationUrl, coversResource, discoverOAuth, registerClient } from '../apps/server/src/authority/remote-mcp/oauth.js';
import { answersId, eventStreamMessages, RemoteMcpSession } from '../apps/server/src/authority/remote-mcp/client.js';

const origin = 'http://localhost:8787';
const testSecret = 'connectors-test-secret-not-for-deployment';
const internalSecret = 'connectors-internal-secret-not-for-deployment';
const githubToken = 'github-vault-secret-never-in-connector-metadata';
const manifest = {
  models: [{ provider: 'local-native', modelId: 'local/model-v1', name: 'Local model' }],
  capabilities: { platform: 'linux', sandbox: true, productionShell: false, approvalFree: true, plainGit: true },
};
const token = () => Buffer.from(randomBytes(32)).toString('base64url');
const kept = ({ approvalFree: _approvalFree, ...capabilities }: Record<string, unknown>) => capabilities;
const changedToken = (value: string) => `${value[0] === 'A' ? 'B' : 'A'}${value.slice(1)}`;

type ApiRequest = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Response | Promise<Response>;
interface Client {
  user: { id: string };
  cookie: string;
  csrf: string;
  request: ApiRequest;
}
interface Fixture {
  sqlite: DatabaseSync;
  env: Env;
  request: ApiRequest;
  client(name: string): Promise<Client>;
  githubClient(): Promise<Client>;
  queryCount(): number;
  setBeforeQuery(hook?: (sql: string) => void): void;
}
type Connected = ConnectorCredentials & { connectionToken: string; pairing: ConnectorPairing };

async function json<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body as T;
}

async function denied(response: Response, status: number, code: string) {
  const body = await json<{ code: string }>(response, status);
  assert.equal(body.code, code);
}

async function fixture(t: TestContext): Promise<Fixture> {
  const { db, sqlite, queryCount, setBeforeQuery } = await testDatabase();
  t.after(() => db.close());
  const env: Env = { DB: db, APP_ORIGIN: origin, TEST_AUTH_ENABLED: 'true',
    TEST_AUTH_SECRET: testSecret, TEST_AUTH_EXPIRES_AT: new Date(Date.now() + 3600000).toISOString(),
    RUNNER_SHARED_SECRET: internalSecret, VAULT_KEY: Buffer.alloc(32, 7).toString('base64url') };
  function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    return app.request(path, { method, headers: { Origin: origin,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body) }, env);
  }
  async function browser(user: { id: string }, cookie: string): Promise<Client> {
    const { csrfToken } = await json<{ csrfToken: string }>(await request('GET', '/api/auth/csrf', undefined, { Cookie: cookie }));
    return { user, cookie, csrf: csrfToken,
      request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
        return request(method, path, body, { Cookie: cookie, 'X-CSRF-Token': csrfToken, ...headers });
      } };
  }
  async function client(name: string) {
    const response = await request('POST', '/api/auth/test', { id: name, displayName: name, gitName: name,
      gitEmail: `${name}@example.test` }, { Authorization: `Bearer ${testSecret}` });
    const { user } = await json<{ user: { id: string } }>(response);
    return browser(user, response.headers.get('set-cookie')!.split(';')[0]);
  }
  async function githubClient() {
    const id = 'github:7'; const createdAt = new Date().toISOString(); const cookieToken = token();
    sqlite.prepare('INSERT INTO users (id,github_id,github_login,display_name,git_name,git_email,auth_kind,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, '7', 'creator', 'Creator', 'Creator', 'creator@example.test', 'github', createdAt);
    sqlite.prepare('INSERT INTO auth_sessions (token_hash,user_id,csrf_token,expires_at,created_at) VALUES (?,?,?,?,?)')
      .run(await sha256(cookieToken), id, token(), Date.now() + 3600000, createdAt);
    sqlite.prepare('INSERT INTO github_tokens (user_id,ciphertext,updated_at) VALUES (?,?,?)')
      .run(id, await encryptToken(env, id, githubToken), createdAt);
    return browser({ id }, `test-auth=${cookieToken}`);
  }
  return { sqlite, env, request, client, githubClient, queryCount, setBeforeQuery };
}

async function pairing(owner: Client, name = 'Local Pi', workspaceId?: string) {
  return (await json<{ pairing: ConnectorPairing }>(await owner.request('POST', '/api/connectors/pairings', { name, workspaceId }), 201)).pairing;
}

function claim(f: Fixture, pending: ConnectorPairing, body: unknown = { code: pending.code, ...manifest }, headers: Record<string, string> = {}) {
  return f.request('POST', `/api/connectors/pairings/${pending.id}/claim`, body, headers);
}

async function connect(f: Fixture, owner: Client, workspaceId?: string): Promise<Connected> {
  const pending = await pairing(owner, 'Local Pi', workspaceId);
  const { credentials } = await json<{ credentials: ConnectorCredentials }>(await claim(f, pending), 201);
  const connectionToken = token();
  f.sqlite.prepare('UPDATE connectors SET connection_hash = ? WHERE id = ?').run(await sha256(connectionToken), credentials.connectorId);
  return { ...credentials, connectionToken, pairing: pending };
}

function self(f: Fixture, connector: Connected, path: string, body: unknown, connection: string | null = connector.connectionToken) {
  return f.request('POST', `/api/connectors/self/${path}`, body, { Authorization: `Bearer ${connector.token}`, 'X-Pikibun-Version': MINIMUM_CONNECTOR_VERSION,
    ...(connection === null ? {} : { 'X-Connection-Token': connection }) });
}

async function workspace(owner: Client) {
  return (await json<{ workspace: { id: string } }>(await owner.request('POST', '/api/workspaces', { name: 'Team' }), 201)).workspace;
}

async function addMember(admin: Client, workspaceId: string, member: Client) {
  await json(await admin.request('POST', `/api/workspaces/${workspaceId}/members`, { userId: member.user.id, role: 'member' }));
}

async function allTools(admin: Client, workspaceId: string, ...members: Client[]) {
  const created = await json<ToolGroupSettings>(await admin.request('POST', `/api/workspaces/${workspaceId}/tool-groups`, { name: 'All tools', tools: groupTools }), 201);
  const group = created.groups.find(item => item.name === 'All tools')!;
  for (const member of members) await json(await admin.request('PUT', `/api/workspaces/${workspaceId}/members/${member.user.id}/tool-group`, { groupId: group.id }));
}

async function inGroup(admin: Client, workspaceId: string, member: Client, name: string, tools: string[] = []) {
  let settings = await json<ToolGroupSettings>(await admin.request('GET', `/api/workspaces/${workspaceId}/tool-groups`));
  if (!settings.groups.some(group => group.name === name)) {
    settings = await json<ToolGroupSettings>(await admin.request('POST', `/api/workspaces/${workspaceId}/tool-groups`, { name, tools }), 201);
  }
  const group = settings.groups.find(item => item.name === name)!;
  await json(await admin.request('PUT', `/api/workspaces/${workspaceId}/members/${member.user.id}/tool-group`, { groupId: group.id }));
}

function provisionHub(f: Fixture) {
  const requests: ConnectorRelayEnvelope[] = [];
  const unexpected: string[] = [];
  f.env.CONNECTOR_HUB = fakeHub({ rpc(connectorId, envelope) {
    requests.push(envelope);
    if (envelope.connectorId === connectorId && envelope.request.ticket.action === 'create') return Response.json({ ok: true }, { status: 201 });
    unexpected.push(`rpc ${connectorId} ${envelope.request.ticket.action}`);
    return Response.json({ error: 'Unsupported test relay request' }, { status: 503 });
  } });
  return { requests, unexpected };
}

function rpcHub(f: Fixture, connector: Connected, respond: (envelope: ConnectorRelayEnvelope) => Response | Promise<Response>) {
  const requests: ConnectorRelayEnvelope[] = [];
  f.env.CONNECTOR_HUB = fakeHub({ async rpc(connectorId, envelope) {
    assert.equal(connectorId, connector.connectorId);
    requests.push(envelope);
    assert.equal(envelope.connectorId, connector.connectorId);
    assert.equal(envelope.connectionHash, await sha256(connector.connectionToken));
    return respond(envelope);
  } });
  return requests;
}

async function sharedHost(f: Fixture) {
  const admin = await f.client('admin'); const host = await f.client('host'); const creator = await f.githubClient();
  const team = await workspace(admin);
  await addMember(admin, team.id, host); await addMember(admin, team.id, creator);
  await allTools(admin, team.id, host, creator);
  f.sqlite.prepare(`INSERT INTO workspace_repositories
    (id, workspace_id, repository_id, full_name, ref, private, created_at) VALUES (?,?,?,?,?,?,?)`)
    .run('shared-repository', team.id, '7', 'owner/repo', 'main', 1, new Date().toISOString());
  const creatorRequest = creator.request;
  creator.request = async (method, path, body, headers) => {
    if (method !== 'POST' || path !== '/api/sessions') return creatorRequest(method, path, body, headers);
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== 'https://api.github.com/repos/owner/repo' &&
          url !== 'https://api.github.com/repos/owner/repo/commits/main') return previousFetch(input, init);
      assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${githubToken}`);
      assert.equal(init?.redirect, 'manual');
      assert.equal(init?.method ?? 'GET', 'GET');
      return Response.json(url.endsWith('/commits/main') ? { sha: 'a'.repeat(40) } :
        { id: 7, full_name: 'owner/repo', default_branch: 'main', private: true });
    };
    try { return await creatorRequest(method, path, body, headers); }
    finally { globalThis.fetch = previousFetch; }
  };
  const connector = await connect(f, host);
  await json(await host.request('PUT', `/api/connectors/${connector.connectorId}/shares/${team.id}`));
  const { models } = await json<{ models: ModelDefinition[] }>(await creator.request('GET', `/api/workspaces/${team.id}/models`));
  assert.equal(models.length, 1);
  const model = models[0];
  const hub = provisionHub(f);
  const input = { workspaceId: team.id, modelId: model.id, title: 'Creator session' };
  return { admin, host, creator, team, connector, model, hub, input };
}

async function sharedSession(f: Fixture, tools: AgentVersion['tools'] = ['identity', 'github_comment']) {
  const setup = await sharedHost(f);
  const { session: started } = await json<{ session: SessionRecord }>(await setup.creator.request('POST', '/api/sessions', {
    ...setup.input, trustedConnectorId: setup.connector.connectorId,
  }), 201);
  assert.equal(started.status, 'ready');
  assert.deepEqual(started.repositories, []);
  assert.equal(started.repositoryMode, 'clone');
  assert.equal(setup.hub.requests.length, 1);
  assert.deepEqual(setup.hub.unexpected, []);
  const agent = seedAgentVersion(f.sqlite, { authorId: setup.host.user.id, workspaceId: setup.team.id, modelId: setup.model.id, tools,
    name: 'Published local agent' });
  const session: SessionRecord = { ...started, id: seedSavedAgentSession(f.sqlite, started.id, agent), agentVersionId: agent.id };
  return { ...setup, agent, session };
}

async function privateWorkspace(f: Fixture) {
  const owner = await f.client('private-owner'); const member = await f.client('private-member');
  const outsider = await f.client('private-outsider'); const team = await workspace(owner);
  await addMember(owner, team.id, member);
  const connector = await connect(f, owner, team.id);
  const { models } = await json<{ models: ModelDefinition[] }>(await owner.request('GET', `/api/workspaces/${team.id}/models`));
  assert.equal(models.length, 1);
  const model = models[0];
  const hub = provisionHub(f);
  const input = { workspaceId: team.id, modelId: model.id, title: 'Workspace-readable own session' };
  return { owner, member, outsider, team, connector, model, hub, input };
}

async function privateHostSession(f: Fixture) {
  const setup = await privateWorkspace(f);
  const { session } = await json<{ session: SessionRecord }>(await setup.owner.request('POST', '/api/sessions', setup.input), 201);
  assert.equal(session.status, 'ready');
  const view: SessionView = {
    sessionId: session.id,
    owner: { id: setup.owner.user.id, displayName: 'Owner', gitName: 'Owner', gitEmail: 'owner@example.test', githubLogin: null },
    entries: [], approvals: [], conversations: [], busy: false,
  };
  return { ...setup, session, view };
}

function authorization(session: SessionRecord, actorId = session.ownerId) {
  return { sessionId: session.id, actorId, ownerId: session.ownerId, permission: 'write' };
}

async function approvedOperation(f: Fixture, session: SessionRecord, _operation: Operation, _actorId: string, requestedBy: string) {
  const admissionId = admit(f, session.id, requestedBy);
  return { sessionId: session.id, actorId: requestedBy, approvalId: `tool-${token().slice(0, 32)}`, admissionId };
}

async function brokerPayload(f: Fixture, session: SessionRecord, actorId = session.ownerId, requestedBy = session.ownerId) {
  const operation = { kind: 'github.comment' as const, repository: 'owner/repo', issue: 3, body: 'Exactly approved text' };
  return { ...await approvedOperation(f, session, operation, actorId, requestedBy), repository: operation.repository, issue: operation.issue, body: operation.body };
}

const headSha = 'c'.repeat(40);
const mergedSha = 'd'.repeat(40);

async function mergePayload(f: Fixture, session: SessionRecord, repository = 'owner/repo') {
  const operation = { kind: 'github.merge' as const, repository, pull: 5, sha: headSha, method: 'squash' as const };
  return { ...await approvedOperation(f, session, operation, session.ownerId, session.ownerId),
    repository, pull: operation.pull, sha: operation.sha, method: operation.method };
}

function mergeFetch(t: TestContext, merge: () => Response, pull: () => Response = () => new Response('unavailable', { status: 503 })) {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${githubToken}`);
    if (url === 'https://api.github.com/repos/owner/repo') {
      assert.equal(init?.method ?? 'GET', 'GET');
      return Response.json({ id: 7, full_name: 'owner/repo', default_branch: 'main', private: true });
    }
    if (url === 'https://api.github.com/repos/owner/repo/pulls/5') {
      assert.equal(init?.method ?? 'GET', 'GET');
      return pull();
    }
    assert.equal(url, 'https://api.github.com/repos/owner/repo/pulls/5/merge');
    assert.equal(init?.method, 'PUT');
    assert.deepEqual(JSON.parse(String(init?.body)), { sha: headSha, merge_method: 'squash' });
    return merge();
  });
  return calls;
}

async function issuePayload(f: Fixture, session: SessionRecord, repository = 'owner/repo') {
  const operation = { kind: 'github.issue' as const, repository, title: 'Sandbox has no CA certificates', body: 'Exactly approved **text**' };
  return { ...await approvedOperation(f, session, operation, session.ownerId, session.ownerId),
    repository, title: operation.title, body: operation.body };
}

function issueFetch(t: TestContext, open: () => Response, listed: () => unknown[] = () => []) {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url.replace(/\?.*$/, '?…')}`);
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${githubToken}`);
    if (url === 'https://api.github.com/repos/owner/repo') {
      assert.equal(init?.method ?? 'GET', 'GET');
      return Response.json({ id: 7, full_name: 'owner/repo', default_branch: 'main', private: true });
    }
    if (url.startsWith('https://api.github.com/repos/owner/repo/issues?')) {
      assert.equal(init?.method ?? 'GET', 'GET');
      const query = new URL(url).searchParams;
      assert.equal(query.get('state'), 'open');
      assert.ok(Date.parse(query.get('since')!) > Date.now() - 16 * 60_000, 'only recent issues are listed');
      return Response.json(listed());
    }
    assert.equal(url, 'https://api.github.com/repos/owner/repo/issues');
    assert.equal(init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(init?.body)), { title: 'Sandbox has no CA certificates', body: 'Exactly approved **text**' });
    return open();
  });
  return calls;
}

function admit(f: Fixture, sessionId: string, actorId: string, options: { expiresAt?: number; mode?: 'write' | 'ask' } = {}) {
  const id = token();
  f.sqlite.prepare(`INSERT INTO run_admissions (id,session_id,actor_id,mode,request_id,content_hash,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(id, sessionId, actorId, options.mode ?? 'write', `request-${id}`, 'h'.repeat(43),
      options.expiresAt ?? Math.floor(Date.now() / 1000) + 3600, new Date().toISOString());
  return id;
}

function githubFetch(t: TestContext) {
  let posted = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${githubToken}`);
    if (String(input) === 'https://api.github.com/repos/owner/repo') {
      assert.equal(init?.method ?? 'GET', 'GET');
      return Response.json({ id: 7, full_name: 'owner/repo', default_branch: 'main', private: true });
    }
    assert.equal(String(input), 'https://api.github.com/repos/owner/repo/issues/3/comments');
    assert.equal(init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(init?.body)), { body: 'Exactly approved text' });
    posted++;
    return Response.json({ id: 99, html_url: 'https://github.com/owner/repo/issues/3#issuecomment-99', secret: githubToken });
  });
  return { mock: { callCount: () => posted } };
}

for (const revoked of [false, true]) {
  test(`permanent host removal preserves history and fences access (revoked=${revoked})`, async t => {
    const f = await fixture(t);
    const s = await privateHostSession(f);
    const path = `/api/connectors/${s.connector.connectorId}/permanent`;
    await denied(await s.member.request('DELETE', path), 404, 'not_found');
    await denied(await f.request('DELETE', path, undefined, { Cookie: s.owner.cookie }), 403, 'invalid_csrf');
    await json(await s.owner.request('PUT', `/api/connectors/${s.connector.connectorId}/shares/${s.team.id}`));
    if (revoked) assert.equal((await s.owner.request('DELETE', `/api/connectors/${s.connector.connectorId}`)).status, 204);
    delete f.env.CONNECTOR_HUB;
    assert.equal((await s.owner.request('DELETE', path)).status, 204);
    assert.deepEqual(await json(await s.owner.request('GET', '/api/connectors')), { connectors: [] });
    assert.deepEqual(await json(await s.member.request('GET', `/api/workspaces/${s.team.id}/connectors`)), { connectors: [] });
    const row = f.sqlite.prepare('SELECT * FROM connectors WHERE id = ?').get(s.connector.connectorId)!;
    assert.ok(row.removed_at);
    assert.ok(row.revoked_at);
    assert.equal(row.connection_hash, null);
    assert.notEqual(row.credential_hash, await sha256(s.connector.token));
    assert.equal(f.sqlite.prepare('SELECT connector_id FROM sessions WHERE id = ?').get(s.session.id)!.connector_id, s.connector.connectorId);
    assert.equal(f.sqlite.prepare('SELECT available FROM models WHERE id = ?').get(s.model.id)!.available, 0);
    for (const table of ['connector_shares', 'connector_workspaces']) {
      assert.equal(f.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE connector_id = ?`).get(s.connector.connectorId)!.n, 0);
    }
    assert.deepEqual(f.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
    await denied(await self(f, s.connector, 'manifest', manifest), 401, 'connector_authentication_required');
    await denied(await s.owner.request('DELETE', path), 404, 'not_found');
    await denied(await s.owner.request('PUT', `/api/connectors/${s.connector.connectorId}/shares/${s.team.id}`), 404, 'not_found');
  });
}

test('a host\'s owner renames it, and only its owner', async t => {
  const f = await fixture(t);
  const s = await privateHostSession(f);
  const path = `/api/connectors/${s.connector.connectorId}`;
  await denied(await s.member.request('PATCH', path, { name: 'Taken over' }), 404, 'not_found');
  await denied(await f.request('PATCH', path, { name: 'No token' }, { Cookie: s.owner.cookie }), 403, 'invalid_csrf');
  for (const name of ['', '   ', 'a'.repeat(121), 'Tab\there', 7]) await denied(await s.owner.request('PATCH', path, { name }), 400, 'invalid_input');
  await denied(await s.owner.request('PATCH', path, { name: 'Studio Mac', models: [] }), 400, 'invalid_input');
  const renamed = await json<{ connector: ConnectorInfo }>(await s.owner.request('PATCH', path, { name: '  Studio Mac ' }));
  assert.equal(renamed.connector.name, 'Studio Mac');
  const listed = (await json<{ connectors: ConnectorInfo[] }>(await s.owner.request('GET', '/api/connectors'))).connectors;
  assert.deepEqual(listed.map(connector => connector.name), ['Studio Mac']);
  assert.equal(f.sqlite.prepare('SELECT name FROM connectors WHERE id = ?').get(s.connector.connectorId)!.name, 'Studio Mac');
});

test('pairings require a CSRF-protected cookie, retain its owner, are single-use, and hash secrets at rest', async t => {
  const f = await fixture(t); const alice = await f.client('alice'); const bob = await f.client('bob');
  await denied(await f.request('POST', '/api/connectors/pairings', { name: 'Pi' }), 401, 'unauthorized');
  await denied(await f.request('POST', '/api/connectors/pairings', { name: 'Pi' }, { Cookie: alice.cookie }), 403, 'invalid_csrf');
  await denied(await alice.request('POST', '/api/connectors/pairings', { name: 'Pi' }, { Origin: 'https://hostile.invalid' }), 403, 'invalid_origin');
  await denied(await alice.request('POST', '/api/connectors/pairings', { name: 'Pi', ownerId: bob.user.id }), 400, 'invalid_metadata');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_pairings').get()!.n, 0);
  const pending = await pairing(alice);
  const row = f.sqlite.prepare('SELECT * FROM connector_pairings WHERE id = ?').get(pending.id)!;
  assert.equal(row.owner_id, alice.user.id);
  assert.equal(row.code_hash, await sha256(pending.code));
  assert.equal(row.claimed_at, null);
  assert.equal(row.expires_at, Date.parse(pending.expiresAt) / 1000);
  assert.ok(Date.parse(pending.expiresAt) > Date.now());
  assert.ok(Date.parse(pending.expiresAt) <= Date.now() + 600000);
  assert.ok(!JSON.stringify(row).includes(pending.code));
  await denied(await claim(f, pending, { code: changedToken(pending.code), ...manifest }), 403, 'invalid_pairing');
  await denied(await claim(f, { ...pending, id: 'unknown-pairing' }), 403, 'invalid_pairing');
  await denied(await claim(f, pending, undefined, { Origin: 'https://hostile.invalid' }), 403, 'invalid_origin');
  assert.equal(f.sqlite.prepare('SELECT claimed_at FROM connector_pairings WHERE id = ?').get(pending.id)!.claimed_at, null);
  const { credentials } = await json<{ credentials: ConnectorCredentials }>(await claim(f, pending, undefined, { Cookie: bob.cookie }), 201);
  assert.match(credentials.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(credentials.controlPlaneUrl, origin);
  const connector = f.sqlite.prepare('SELECT * FROM connectors WHERE id = ?').get(credentials.connectorId)!;
  assert.equal(connector.owner_id, alice.user.id);
  assert.equal(connector.credential_hash, await sha256(credentials.token));
  assert.ok(!JSON.stringify(connector).includes(credentials.token));
  assert.ok(f.sqlite.prepare('SELECT claimed_at FROM connector_pairings WHERE id = ?').get(pending.id)!.claimed_at);
  await denied(await claim(f, pending), 403, 'invalid_pairing');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connectors').get()!.n, 1);
  const listed = await json<{ connectors: ConnectorInfo[] }>(await alice.request('GET', '/api/connectors'));
  assert.equal(listed.connectors[0].ownerId, alice.user.id);
  assert.ok(!JSON.stringify(listed).includes(credentials.token));
  assert.ok(!JSON.stringify(listed).includes(String(connector.credential_hash)));
  assert.deepEqual(await json(await bob.request('GET', '/api/connectors')), { connectors: [] });
});

test('pairing expiry is enforced at claim time and the ten-minute per-owner bound includes claimed pairings', async t => {
  const f = await fixture(t); const alice = await f.client('alice'); const bob = await f.client('bob');
  const pending: ConnectorPairing[] = [];
  for (let i = 0; i < 5; i++) pending.push(await pairing(alice));
  await denied(await alice.request('POST', '/api/connectors/pairings', { name: 'Sixth' }), 429, 'pairing_limit');
  await pairing(bob);
  f.sqlite.prepare('UPDATE connector_pairings SET expires_at = ? WHERE id = ?')
    .run(Math.floor(Date.now() / 1000) - 1, pending[0].id);
  await denied(await claim(f, pending[0]), 403, 'invalid_pairing');
  assert.equal(f.sqlite.prepare('SELECT claimed_at FROM connector_pairings WHERE id = ?').get(pending[0].id)!.claimed_at, null);
  await pairing(alice);
  assert.equal(f.sqlite.prepare('SELECT id FROM connector_pairings WHERE id = ?').get(pending[0].id), undefined);
  await json(await claim(f, pending[1]), 201);
  await denied(await alice.request('POST', '/api/connectors/pairings', { name: 'Claimed still counts' }), 429, 'pairing_limit');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_pairings WHERE owner_id = ?').get(alice.user.id)!.n, 5);
  f.sqlite.prepare('UPDATE connector_pairings SET expires_at = ? WHERE id = ?')
    .run(Math.floor(Date.now() / 1000) - 1, pending[1].id);
  await pairing(alice);
  assert.equal(f.sqlite.prepare('SELECT id FROM connector_pairings WHERE id = ?').get(pending[1].id), undefined);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_pairings WHERE owner_id = ?').get(alice.user.id)!.n, 5);
});

test('the active connector bound is checked again at claim and revocation releases capacity', async t => {
  const f = await fixture(t); const owner = await f.client('owner');
  const insert = f.sqlite.prepare('INSERT INTO connectors (id,owner_id,name,credential_hash,created_at) VALUES (?,?,?,?,?)');
  for (let i = 0; i < 19; i++) insert.run(`existing-${i}`, owner.user.id, 'Existing', await sha256(token()), new Date().toISOString());
  const first = await pairing(owner); const second = await pairing(owner);
  const { credentials } = await json<{ credentials: ConnectorCredentials }>(await claim(f, first), 201);
  await denied(await claim(f, second), 403, 'invalid_pairing');
  assert.equal(f.sqlite.prepare('SELECT claimed_at FROM connector_pairings WHERE id = ?').get(second.id)!.claimed_at, null);
  await denied(await owner.request('POST', '/api/connectors/pairings', { name: 'Over limit' }), 429, 'pairing_limit');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connectors WHERE revoked_at IS NULL').get()!.n, 20);
  assert.equal((await owner.request('DELETE', `/api/connectors/${credentials.connectorId}`)).status, 204);
  await json(await claim(f, second), 201);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connectors WHERE revoked_at IS NULL').get()!.n, 20);
});

test('claim and manifest updates reject malformed metadata and secret-bearing fields without storing them', async t => {
  const f = await fixture(t); const owner = await f.client('owner'); const connector = await connect(f, owner);
  const pending = await pairing(owner); const secret = 'provider-credential-must-never-be-persisted';
  const invalid: { name: string; value: object; code: string }[] = [
    ...['apiKey', 'token', 'env', 'auth'].map(field => ({ name: `top-level ${field}`, value: { ...manifest, [field]: secret }, code: 'invalid_metadata' })),
    ...['apiKey', 'headers', 'baseUrl', 'credentials'].map(field => ({ name: `model ${field}`,
      value: { ...manifest, models: [{ ...manifest.models[0], [field]: secret }] }, code: 'invalid_metadata' })),
    ...['env', 'token'].map(field => ({ name: `capability ${field}`,
      value: { ...manifest, capabilities: { ...manifest.capabilities, [field]: secret } }, code: 'invalid_metadata' })),
    { name: 'duplicate models', value: { ...manifest, models: [manifest.models[0], manifest.models[0]] }, code: 'invalid_manifest' },
    { name: 'too many models', value: { ...manifest, models: Array.from({ length: 201 }, (_, i) => ({ ...manifest.models[0], modelId: `model-${i}` })) }, code: 'invalid_manifest' },
    { name: 'non-array models', value: { ...manifest, models: {} }, code: 'invalid_manifest' },
    { name: 'null model', value: { ...manifest, models: [null] }, code: 'invalid_manifest' },
    { name: 'provider syntax', value: { ...manifest, models: [{ ...manifest.models[0], provider: 'https://provider.invalid' }] }, code: 'invalid_manifest' },
    { name: 'control characters', value: { ...manifest, models: [{ ...manifest.models[0], name: 'model\nsecret' }] }, code: 'invalid_manifest' },
    { name: 'missing capabilities', value: { models: manifest.models }, code: 'invalid_manifest' },
    { name: 'platform syntax', value: { ...manifest, capabilities: { ...manifest.capabilities, platform: 'linux/secret' } }, code: 'invalid_manifest' },
    { name: 'non-boolean capability', value: { ...manifest, capabilities: { ...manifest.capabilities, sandbox: 'true' } }, code: 'invalid_manifest' },
    { name: 'unsandboxed production shell', value: { ...manifest, capabilities: { ...manifest.capabilities, sandbox: false, productionShell: true } }, code: 'invalid_manifest' },
    { name: 'sandboxed host claiming no sandbox', value: { ...manifest, capabilities: { ...manifest.capabilities, sandbox: true, unsandboxed: true } }, code: 'invalid_manifest' },
    { name: 'non-boolean unsandboxed', value: { ...manifest, capabilities: { ...manifest.capabilities, sandbox: false, unsandboxed: 'yes' } }, code: 'invalid_manifest' },
    { name: 'unknown thinking level', value: { ...manifest, models: [{ ...manifest.models[0], thinkingLevels: ['off', 'extreme'] }] }, code: 'invalid_manifest' },
    { name: 'duplicate thinking level', value: { ...manifest, models: [{ ...manifest.models[0], thinkingLevels: ['off', 'off'] }] }, code: 'invalid_manifest' },
    { name: 'empty thinking levels', value: { ...manifest, models: [{ ...manifest.models[0], thinkingLevels: [] }] }, code: 'invalid_manifest' },
    { name: 'starting level the model lacks', value: { ...manifest, models: [{ ...manifest.models[0], thinkingLevels: ['low', 'high'], thinkingLevel: 'medium' }] }, code: 'invalid_manifest' },
    { name: 'unknown starting level', value: { ...manifest, models: [{ ...manifest.models[0], thinkingLevel: 'extreme' }] }, code: 'invalid_manifest' },
    { name: 'non-boolean chat options', value: { ...manifest, capabilities: { ...manifest.capabilities, chatOptions: 'true' } }, code: 'invalid_manifest' },
    { name: 'non-boolean chat images', value: { ...manifest, capabilities: { ...manifest.capabilities, chatImages: 'true' } }, code: 'invalid_manifest' },
    { name: 'non-boolean git providers', value: { ...manifest, capabilities: { ...manifest.capabilities, gitProviders: 1 } }, code: 'invalid_manifest' },
    { name: 'git credentials without pushes', value: { ...manifest, capabilities: { ...manifest.capabilities, gitCredentials: true } }, code: 'invalid_manifest' },
    { name: 'non-boolean session branches', value: { ...manifest, capabilities: { ...manifest.capabilities, sessionBranches: 'true' } }, code: 'invalid_manifest' },
    { name: 'session branches without plain Git', value: { ...manifest, capabilities: { ...manifest.capabilities, plainGit: false, sessionBranches: true } }, code: 'invalid_manifest' },
    { name: 'non-boolean host configuration', value: { ...manifest, capabilities: { ...manifest.capabilities, hostConfig: 'true' } }, code: 'invalid_manifest' },
    { name: 'unknown GPU device', value: { ...manifest, capabilities: { ...manifest.capabilities, gpu: 'cuda' } }, code: 'invalid_manifest' },
    { name: 'GPU lent by an unsandboxed host', value: { ...manifest, capabilities: { platform: 'darwin', sandbox: false, productionShell: false, unsandboxed: true, gpu: 'render' } }, code: 'invalid_manifest' },
    { name: 'unbounded shell grants without host grants', value: { ...manifest, capabilities: { ...manifest.capabilities, hostCommands: true, unboundedShellGrants: true } }, code: 'invalid_manifest' },
    { name: 'non-boolean unbounded shell grants', value: { ...manifest, capabilities: { ...manifest.capabilities, hostCommands: true, hostGrants: true, unboundedShellGrants: 'yes' } }, code: 'invalid_manifest' },
    { name: 'non-boolean owner host sessions', value: { ...manifest, capabilities: { ...manifest.capabilities, hostConfig: true, ownerHostSessions: 'yes' } }, code: 'invalid_manifest' },
  ];
  const before = f.sqlite.prepare('SELECT * FROM connectors WHERE id = ?').get(connector.connectorId);
  for (const entry of invalid) {
    await t.test(entry.name, async () => {
      await denied(await claim(f, pending, { code: pending.code, ...entry.value }), 400, entry.code);
      await denied(await self(f, connector, 'manifest', entry.value), 400, entry.code);
      assert.equal(f.sqlite.prepare('SELECT claimed_at FROM connector_pairings WHERE id = ?').get(pending.id)!.claimed_at, null);
      assert.deepEqual(f.sqlite.prepare('SELECT * FROM connectors WHERE id = ?').get(connector.connectorId), before);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connectors').get()!.n, 1);
    });
  }
  await json(await claim(f, pending), 201);
  await json(await self(f, connector, 'manifest', manifest));
  const unsandboxed = { platform: 'darwin', sandbox: false, productionShell: false, unsandboxed: true, gitPush: true, gitCredentials: true };
  await json(await self(f, connector, 'manifest', { ...manifest, capabilities: unsandboxed }));
  assert.deepEqual(JSON.parse(String(f.sqlite.prepare('SELECT capabilities_json FROM connectors WHERE id = ?').get(connector.connectorId)!.capabilities_json)), unsandboxed,
    'an owner-disabled sandbox and owner-offered Git credentials must stay disclosed in stored host metadata');
  const named = { ...manifest.capabilities, sessionBranches: true };
  await json(await self(f, connector, 'manifest', { ...manifest, capabilities: named }));
  assert.equal(JSON.parse(String(f.sqlite.prepare('SELECT capabilities_json FROM connectors WHERE id = ?').get(connector.connectorId)!.capabilities_json)).sessionBranches, true);
  const configured = { ...manifest.capabilities, hostConfig: true, gpu: 'dxg' };
  await json(await self(f, connector, 'manifest', { ...manifest, capabilities: configured }));
  assert.deepEqual(JSON.parse(String(f.sqlite.prepare('SELECT capabilities_json FROM connectors WHERE id = ?').get(connector.connectorId)!.capabilities_json)), kept(configured),
    'approvalFree, which every connector the server admits sends for older servers, is not kept');
  for (const table of ['connectors', 'connector_pairings', 'models', 'audit']) {
    assert.ok(!JSON.stringify(f.sqlite.prepare(`SELECT * FROM ${table}`).all()).includes(secret));
  }
});

test('connector bearer credentials cannot authenticate browser or internal APIs, and self routes require the current connection', async t => {
  const f = await fixture(t); const owner = await f.client('owner'); const connector = await connect(f, owner);
  const headers = { Authorization: `Bearer ${connector.token}`, 'X-Connection-Token': connector.connectionToken };
  await denied(await f.request('GET', '/api/me', undefined, headers), 401, 'unauthorized');
  await denied(await f.request('POST', '/api/connectors/pairings', { name: 'Bearer only' }, headers), 401, 'unauthorized');
  for (const path of ['/api/internal/authorize', '/api/internal/github/comment', '/api/internal/github/read', '/api/internal/github/merge', '/api/internal/github/issue',
    '/api/internal/restores/unknown/download', '/api/internal/git/direct']) {
    await denied(await f.request('POST', path, {}, headers), 401, 'unauthorized');
  }
  for (const path of ['manifest', 'authorize', 'activity', 'github/comment', 'github/read', 'github/merge', 'github/issue', 'restores/unknown/download', 'git/direct', 'tools']) {
    await denied(await owner.request('POST', `/api/connectors/self/${path}`, {}), 401, 'connector_authentication_required');
    await denied(await self(f, connector, path, {}, null), 401, 'stale_connection');
    await denied(await self(f, connector, path, {}, 'malformed'), 401, 'stale_connection');
    await denied(await self(f, connector, path, {}, changedToken(connector.connectionToken)), 401, 'stale_connection');
    await denied(await f.request('POST', `/api/connectors/self/${path}`, {}, { ...headers, Authorization: `Bearer ${internalSecret}` }), 401, 'connector_authentication_required');
  }
  await json(await self(f, connector, 'manifest', manifest));
  const oldConnection = connector.connectionToken;
  connector.connectionToken = token();
  f.sqlite.prepare('UPDATE connectors SET connection_hash = ? WHERE id = ?').run(await sha256(connector.connectionToken), connector.connectorId);
  for (const path of ['manifest', 'authorize', 'activity', 'github/comment', 'github/read', 'github/merge', 'github/issue', 'restores/unknown/download', 'git/direct', 'tools']) {
    await denied(await self(f, connector, path, {}, oldConnection), 401, 'stale_connection');
  }
  await json(await self(f, connector, 'manifest', manifest));
  const stored = f.sqlite.prepare('SELECT * FROM connectors WHERE id = ?').get(connector.connectorId)!;
  assert.equal(stored.connection_hash, await sha256(connector.connectionToken));
  assert.ok(!JSON.stringify(stored).includes(connector.connectionToken));
});

test('sharing is connector-owner-only with live workspace membership and imports only safe catalog metadata', async t => {
  const f = await fixture(t); const admin = await f.client('admin'); const host = await f.client('host'); const outsider = await f.client('outsider');
  const team = await workspace(admin); const connector = await connect(f, host);
  const path = `/api/connectors/${connector.connectorId}/shares/${team.id}`;
  await denied(await admin.request('PUT', path), 404, 'not_found');
  await denied(await admin.request('DELETE', path), 404, 'not_found');
  await denied(await admin.request('DELETE', `/api/connectors/${connector.connectorId}`), 404, 'not_found');
  await denied(await host.request('PUT', path), 404, 'not_found');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_shares').get()!.n, 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM models').get()!.n, 0);
  await addMember(admin, team.id, host);
  const shared = await json<{ connector: ConnectorInfo }>(await host.request('PUT', path));
  assert.deepEqual(Object.keys(shared.connector).sort(), ['id', 'ownerId', 'ownerName', 'name', 'createdAt', 'revokedAt', 'online', 'models', 'workspaceIds', 'connectedWorkspaceIds', 'capabilities'].sort());
  assert.deepEqual(shared.connector.models, manifest.models);
  assert.deepEqual(shared.connector.capabilities, kept(manifest.capabilities));
  assert.deepEqual(shared.connector.workspaceIds, [team.id]);
  assert.deepEqual(shared.connector.connectedWorkspaceIds, [team.id]);
  await json(await host.request('PUT', path));
  const catalog = await json<{ models: ModelDefinition[] }>(await admin.request('GET', `/api/workspaces/${team.id}/models`));
  assert.equal(catalog.models.length, 1);
  const model = catalog.models[0];
  assert.deepEqual(model, { id: model.id, workspaceId: team.id, ...manifest.models[0], connectorId: connector.connectorId, connectorOwnerId: host.user.id });
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM models').get()!.n, 1);
  await denied(await outsider.request('GET', `/api/workspaces/${team.id}/connectors`), 404, 'not_found');
  await denied(await outsider.request('GET', `/api/workspaces/${team.id}/models`), 404, 'not_found');
  await denied(await admin.request('POST', `/api/workspaces/${team.id}/models`, {
    name: 'Forged', provider: 'openai', modelId: 'model', connectorId: connector.connectorId, connectorOwnerId: host.user.id,
  }), 400, 'invalid_input');
  const listed = await json<{ connectors: ConnectorInfo[] }>(await admin.request('GET', `/api/workspaces/${team.id}/connectors`));
  assert.deepEqual(listed.connectors, [shared.connector]);
  const visible = JSON.stringify({ shared, catalog, listed });
  for (const secret of [connector.token, connector.connectionToken, connector.pairing.code, await sha256(connector.token), await sha256(connector.connectionToken)]) {
    assert.ok(!visible.includes(secret));
  }
  await json(await self(f, connector, 'manifest', { ...manifest, models: [] }));
  assert.deepEqual(await json(await admin.request('GET', `/api/workspaces/${team.id}/models`)), { models: [] });
  assert.equal(f.sqlite.prepare('SELECT available FROM models WHERE id = ?').get(model.id)!.available, 0);
  await json(await self(f, connector, 'manifest', { ...manifest, models: [{ ...manifest.models[0], name: 'Renamed' }] }));
  const refreshed = await json<{ models: ModelDefinition[] }>(await admin.request('GET', `/api/workspaces/${team.id}/models`));
  assert.deepEqual(refreshed.models, [{ ...model, name: 'Renamed' }]);
  assert.equal((await admin.request('DELETE', `/api/workspaces/${team.id}/members/${encodeURIComponent(host.user.id)}`)).status, 204);
  await denied(await host.request('PUT', path), 404, 'not_found');
  assert.deepEqual(await json(await admin.request('GET', `/api/workspaces/${team.id}/connectors`)), { connectors: [] });
  assert.deepEqual(await json(await admin.request('GET', `/api/workspaces/${team.id}/models`)), { models: [] });
});

test('foreign-host sessions require exact trust and retain the creator identity in storage and the provisioning envelope', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  for (const trustedConnectorId of [undefined, 'another-connector', s.host.user.id]) {
    await denied(await s.creator.request('POST', '/api/sessions', { ...s.input, trustedConnectorId }), 400, 'connector_trust_required');
  }
  await denied(await s.creator.request('POST', '/api/sessions', {
    ...s.input, trustedConnectorId: s.connector.connectorId, ownerId: s.host.user.id,
  }), 400, 'server_owned_identity');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n, 0);
  assert.equal(s.hub.requests.length, 0);
  const { session } = await json<{ session: SessionRecord }>(await s.creator.request('POST', '/api/sessions', {
    ...s.input, trustedConnectorId: s.connector.connectorId,
  }), 201);
  assert.equal(session.status, 'ready');
  assert.equal(session.ownerId, s.creator.user.id);
  assert.equal(session.connectorId, s.connector.connectorId);
  assert.equal(session.connectorOwnerId, s.host.user.id);
  const stored = f.sqlite.prepare('SELECT * FROM sessions WHERE id = ?').get(session.id)!;
  assert.equal(stored.owner_id, s.creator.user.id);
  assert.equal(stored.agent_version_id, session.agentVersionId);
  assert.equal(stored.connector_id, s.connector.connectorId);
  assert.equal(stored.connector_owner_id, s.host.user.id);
  assert.equal(s.hub.requests.length, 1);
  const envelope = s.hub.requests[0]; const request = envelope.request;
  assert.equal(envelope.connectorId, s.connector.connectorId);
  assert.equal(envelope.credentialHash, await sha256(s.connector.token));
  assert.equal(envelope.connectionHash, await sha256(s.connector.connectionToken));
  assert.equal(request.type, 'request');
  assert.equal(request.method, 'POST');
  assert.equal(request.path, '/v1/sessions');
  assert.equal(request.id, request.ticket.jti);
  assert.equal(request.ticket.action, 'create');
  assert.equal(request.ticket.actorId, s.creator.user.id);
  assert.equal(request.ticket.ownerId, s.creator.user.id);
  assert.equal(request.ticket.connectorId, s.connector.connectorId);
  assert.equal(request.ticket.sessionId, session.id);
  assert.equal(request.ticket.policyVersion, session.policyVersion);
  assert.equal(request.ticket.bodyHash, await sha256(request.body));
  const binding = JSON.parse(request.body) as RunnerBinding;
  assert.equal(binding.owner.id, s.creator.user.id);
  assert.equal(binding.owner.gitEmail, 'creator@example.test');
  assert.equal(binding.session.ownerId, s.creator.user.id);
  assert.equal(binding.agent.authorId, s.creator.user.id);
  assert.equal(binding.agent.id, session.agentVersionId);
  assert.deepEqual(binding.model, s.model);
  for (const secret of [s.connector.token, s.connector.connectionToken, s.connector.pairing.code, githubToken]) assert.ok(!JSON.stringify(envelope).includes(secret));
  assert.deepEqual((await json<{ session: SessionRecord }>(await s.host.request('GET', `/api/sessions/${session.id}`))).session.permissions, ['read'],
    'the host\'s owner reads the session as every member does, and no more');
  assert.equal((await s.creator.request('GET', `/api/sessions/${session.id}`)).status, 200);
  const own = await json<{ session: SessionRecord }>(await s.host.request('POST', '/api/sessions', s.input), 201);
  assert.equal(own.session.ownerId, s.host.user.id);
  assert.deepEqual(own.session.repositories, []);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n, 2);
  assert.equal(s.hub.requests.length, 2);
  assert.deepEqual(s.hub.unexpected, []);
});

test('API-created model and session routing bindings cannot be rewritten through the database', async t => {
  const f = await fixture(t); const s = await sharedSession(f); const other = await connect(f, s.host);
  const modelBefore = f.sqlite.prepare('SELECT * FROM models WHERE id = ?').get(s.model.id);
  for (const [column, value] of [
    ['workspace_id', 'different-workspace'], ['provider', 'different-provider'], ['model_id', 'different-model'],
    ['connector_id', other.connectorId], ['connector_owner_id', s.creator.user.id], ['connector_id', null], ['connector_owner_id', null],
  ] as const) {
    assert.throws(() => f.sqlite.prepare(`UPDATE models SET ${column} = ? WHERE id = ?`).run(value, s.model.id), /model identity is immutable/);
  }
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM models WHERE id = ?').get(s.model.id), modelBefore);
  const sessionBefore = f.sqlite.prepare('SELECT * FROM sessions WHERE id = ?').get(s.session.id);
  for (const [column, value] of [
    ['owner_id', s.host.user.id], ['workspace_id', 'different-workspace'], ['agent_version_id', 'different-version'],
    ['connector_id', other.connectorId], ['connector_owner_id', s.creator.user.id], ['connector_id', null], ['connector_owner_id', null],
  ] as const) {
    assert.throws(() => f.sqlite.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, s.session.id), /immutable/);
  }
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM sessions WHERE id = ?').get(s.session.id), sessionBefore);
  assert.throws(() => f.sqlite.prepare('UPDATE agent_versions SET model_id = ? WHERE id = ?').run('another-model', s.agent.id), /immutable/);
  assert.deepEqual(f.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', authorization(s.session)))).allowed, true);
});

test('callbacks are scoped to the exact session connector, not merely its owner or a shared workspace', async t => {
  const f = await fixture(t); const s = await sharedSession(f); const fetch = githubFetch(t);
  const sameHost = await connect(f, s.host); const otherHost = await connect(f, s.admin);
  const payload = await brokerPayload(f, s.session);
  for (const [connector, owner] of [[sameHost, s.host], [otherHost, s.admin]] as const) {
    await json(await owner.request('PUT', `/api/connectors/${connector.connectorId}/shares/${s.team.id}`));
    await denied(await self(f, connector, 'authorize', authorization(s.session)), 403, 'connector_binding_mismatch');
    await denied(await self(f, connector, 'github/comment', payload), 403, 'connector_binding_mismatch');
  }
  for (const [path, body] of [['authorize', authorization(s.session)], ['github/comment', payload]] as const) {
    await denied(await f.request('POST', `/api/internal/${path}`, body, { Authorization: `Bearer ${internalSecret}` }), 403, 'connector_scope_required');
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', authorization(s.session)))).allowed, true);
  assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', { ...authorization(s.session), ownerId: s.host.user.id }))).allowed, false);
  assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', authorization(s.session, s.host.user.id)))).allowed, false);
  assert.equal((await self(f, s.connector, 'github/comment', payload)).status, 200);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(s.hub.unexpected, []);
});

for (const mutation of ['revoke', 'unshare', 'remove-host', 'remove-owner', 'remove-requester'] as const) {
  test(`${mutation} immediately denies existing connector callbacks and the brokered effects of messages already admitted`, async t => {
    const f = await fixture(t); const s = await sharedSession(f); const fetch = githubFetch(t);
    const collaborator = await f.client('collaborator');
    await addMember(s.admin, s.team.id, collaborator);
    await inGroup(s.admin, s.team.id, collaborator, 'All tools');
    await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: collaborator.user.id, permissions: ['write', 'approve'] }));
    const actorId = s.creator.user.id;
    const requestedBy = mutation === 'remove-requester' ? collaborator.user.id : s.creator.user.id;
    const auth = authorization(s.session, mutation === 'remove-requester' ? collaborator.user.id : actorId);
    assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', auth))).allowed, true);
    const first = await brokerPayload(f, s.session, actorId, requestedBy);
    assert.equal((await self(f, s.connector, 'github/comment', first)).status, 200);
    assert.equal(fetch.mock.callCount(), 1);
    const pending = await brokerPayload(f, s.session, actorId, requestedBy);
    const versionBefore = Number(f.sqlite.prepare('SELECT policy_version FROM sessions WHERE id = ?').get(s.session.id)!.policy_version);
    delete f.env.CONNECTOR_HUB;
    if (mutation === 'revoke') {
      assert.equal((await s.host.request('DELETE', `/api/connectors/${s.connector.connectorId}`)).status, 204);
      const row = f.sqlite.prepare('SELECT revoked_at,connection_hash FROM connectors WHERE id = ?').get(s.connector.connectorId)!;
      assert.ok(row.revoked_at); assert.equal(row.connection_hash, null);
    } else if (mutation === 'unshare') {
      assert.equal((await s.host.request('DELETE', `/api/connectors/${s.connector.connectorId}/shares/${s.team.id}`)).status, 204);
    } else {
      const removed = mutation === 'remove-host' ? s.host : mutation === 'remove-owner' ? s.creator : collaborator;
      assert.equal((await s.admin.request('DELETE', `/api/workspaces/${s.team.id}/members/${encodeURIComponent(removed.user.id)}`)).status, 204);
    }
    const stored = f.sqlite.prepare('SELECT * FROM sessions WHERE id = ?').get(s.session.id)!;
    assert.equal(stored.owner_id, s.creator.user.id);
    assert.equal(stored.connector_id, s.connector.connectorId);
    assert.equal(stored.connector_owner_id, s.host.user.id);
    assert.equal(stored.policy_version, versionBefore + 1);
    if (mutation === 'revoke') {
      await denied(await self(f, s.connector, 'authorize', auth), 401, 'connector_authentication_required');
      await denied(await self(f, s.connector, 'github/comment', pending), 401, 'connector_authentication_required');
      await denied(await self(f, s.connector, 'manifest', manifest), 401, 'connector_authentication_required');
    } else if (mutation === 'unshare' || mutation === 'remove-host') {
      await denied(await self(f, s.connector, 'authorize', auth), 403, 'connector_unavailable');
      await denied(await self(f, s.connector, 'github/comment', pending), 403, 'connector_unavailable');
    } else {
      assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', auth))).allowed, false);
      await denied(await self(f, s.connector, 'github/comment', pending), 403, 'permission_revoked');
    }
    assert.equal(fetch.mock.callCount(), 1, 'Denied callbacks must not perform another external effect');
    if (mutation === 'revoke' || mutation === 'unshare' || mutation === 'remove-host') {
      assert.deepEqual(await json(await s.admin.request('GET', `/api/workspaces/${s.team.id}/connectors`)), { connectors: [] });
      assert.deepEqual(await json(await s.admin.request('GET', `/api/workspaces/${s.team.id}/models`)), { models: [] });
    }
    assert.deepEqual(s.hub.unexpected, []);
  });
}

test('broker authentication needs the internal secret, a writer\'s live admission and a tool call, before any fetch', async t => {
  const f = await fixture(t); const s = await sharedSession(f); const fetch = githubFetch(t);
  const payload = await brokerPayload(f, s.session);
  for (const secret of [internalSecret.slice(1), `${internalSecret}-suffix`, changedToken(internalSecret)]) {
    await denied(await f.request('POST', '/api/internal/github/comment', payload, { Authorization: `Bearer ${secret}` }), 401, 'unauthorized');
  }
  await denied(await self(f, s.connector, 'github/comment', { ...payload, capability: token() }), 410, 'approvals_removed');
  await denied(await self(f, s.connector, 'github/comment', { ...payload, approvalId: 'another-approval' }), 400, 'invalid_input');
  assert.equal(fetch.mock.callCount(), 0);
  const result = await json(await self(f, s.connector, 'github/comment', payload));
  assert.deepEqual(result, { id: 99, url: 'https://github.com/owner/repo/issues/3#issuecomment-99' });
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal((await self(f, s.connector, 'github/comment', payload)).status, 409, 'a tool call posts once');
  assert.equal(fetch.mock.callCount(), 1);
});

test('connector shares are bounded at fifty, idempotent at the limit, and unsharing releases a slot', async t => {
  const f = await fixture(t); const owner = await f.client('owner'); const connector = await connect(f, owner);
  const createdAt = new Date().toISOString();
  for (let i = 0; i < 51; i++) {
    const workspaceId = `workspace-${i}`;
    f.sqlite.prepare('INSERT INTO workspaces (id,name,owner_id,created_at) VALUES (?,?,?,?)')
      .run(workspaceId, 'Team', owner.user.id, createdAt);
    f.sqlite.prepare('INSERT INTO workspace_members (workspace_id,user_id,role,created_at) VALUES (?,?,?,?)')
      .run(workspaceId, owner.user.id, 'owner', createdAt);
    if (i < 49) f.sqlite.prepare('INSERT INTO connector_shares (connector_id,workspace_id,created_at) VALUES (?,?,?)')
      .run(connector.connectorId, workspaceId, createdAt);
  }
  const base = `/api/connectors/${connector.connectorId}/shares`;
  await json(await owner.request('PUT', `${base}/workspace-49`));
  await json(await owner.request('PUT', `${base}/workspace-49`));
  await denied(await owner.request('PUT', `${base}/workspace-50`), 429, 'share_limit');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_shares WHERE connector_id = ?').get(connector.connectorId)!.n, 50);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM models WHERE workspace_id = ?').get('workspace-50')!.n, 0);
  assert.equal((await owner.request('DELETE', `${base}/workspace-0`)).status, 204);
  await json(await owner.request('PUT', `${base}/workspace-50`));
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_shares WHERE connector_id = ?').get(connector.connectorId)!.n, 50);
  const { models } = await json<{ models: ModelDefinition[] }>(await owner.request('GET', '/api/workspaces/workspace-50/models'));
  assert.equal(models.length, 1);
  assert.equal(models[0].connectorId, connector.connectorId);
});

test('callbacks require both an available imported model and its exact provider/model in the live manifest', async t => {
  const f = await fixture(t); const s = await sharedSession(f); const fetch = githubFetch(t);
  const payload = await brokerPayload(f, s.session);
  assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', authorization(s.session)))).allowed, true);
  await json(await self(f, s.connector, 'manifest', { ...manifest, models: [] }));
  assert.equal(f.sqlite.prepare('SELECT available FROM models WHERE id = ?').get(s.model.id)!.available, 0);
  await denied(await self(f, s.connector, 'authorize', authorization(s.session)), 403, 'connector_unavailable');
  await denied(await self(f, s.connector, 'github/comment', payload), 403, 'connector_unavailable');
  for (const models of [[], [{ ...manifest.models[0], provider: 'other-provider' }], [{ ...manifest.models[0], modelId: 'other-model' }]]) {
    f.sqlite.prepare('UPDATE connectors SET models_json = ? WHERE id = ?').run(JSON.stringify(models), s.connector.connectorId);
    f.sqlite.prepare('UPDATE models SET available = 1 WHERE id = ?').run(s.model.id);
    await denied(await self(f, s.connector, 'authorize', authorization(s.session)), 403, 'connector_unavailable');
    await denied(await self(f, s.connector, 'github/comment', payload), 403, 'connector_unavailable');
  }
  f.sqlite.prepare('UPDATE connectors SET models_json = ? WHERE id = ?').run(JSON.stringify(manifest.models), s.connector.connectorId);
  f.sqlite.prepare('UPDATE models SET available = 0 WHERE id = ?').run(s.model.id);
  await denied(await self(f, s.connector, 'authorize', authorization(s.session)), 403, 'connector_unavailable');
  await denied(await self(f, s.connector, 'github/comment', payload), 403, 'connector_unavailable');
  assert.equal(fetch.mock.callCount(), 0);
  await json(await self(f, s.connector, 'manifest', manifest));
  const restored = await json<{ models: ModelDefinition[] }>(await s.creator.request('GET', `/api/workspaces/${s.team.id}/models`));
  assert.deepEqual(restored.models, [s.model], 'Reimport must retain the model identity pinned by the existing session');
  assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', authorization(s.session)))).allowed, true);
  assert.equal((await self(f, s.connector, 'github/comment', payload)).status, 200);
  assert.equal(fetch.mock.callCount(), 1);
});

test('claim, socket, and self routes require TLS except for explicitly enabled loopback tests', async t => {
  const f = await fixture(t); const owner = await f.githubClient(); const team = await workspace(owner);
  f.sqlite.prepare(`INSERT INTO workspace_repositories
    (id, workspace_id, repository_id, full_name, ref, private, created_at) VALUES (?,?,?,?,?,?,?)`)
    .run('tls-repository', team.id, '7', 'owner/repo', 'main', 1, new Date().toISOString());
  const connector = await connect(f, owner, team.id);
  const pending = await pairing(owner, 'Local Pi', team.id);
  const claimBody = { code: pending.code, ...manifest };
  const headers = { Authorization: `Bearer ${connector.token}`, 'X-Connection-Token': connector.connectionToken };
  const routes = [
    { method: 'POST', path: `/api/connectors/pairings/${pending.id}/claim`, body: claimBody },
    { method: 'POST', path: '/api/connectors/self/manifest', body: manifest },
  ];
  const socketHeaders = new Headers({ 'Sec-WebSocket-Protocol': `opencara-pi-v1, bearer.${connector.token}` });
  f.env.CONNECTOR_HUB = fakeHub();
  for (const route of routes) {
    await denied(await f.request(route.method, `http://remote.invalid${route.path}`, route.body, headers), 400, 'secure_transport_required');
  }
  await socketDenied(f, socketHeaders, new URL('http://remote.invalid/api/connectors/socket'), 400, 'secure_transport_required');
  await json(await self(f, connector, 'manifest', manifest));
  assert.deepEqual(await authenticateConnectorSocket(f.env, socketHeaders, new URL(`${origin}/api/connectors/socket`)),
    { connectorId: connector.connectorId, credentialHash: await sha256(connector.token) });
  f.env.TEST_AUTH_ENABLED = 'false';
  f.env.APP_ORIGIN = 'https://workspace.example.test';
  for (const route of routes) {
    await denied(await f.request(route.method, `${origin}${route.path}`, route.body, headers), 400, 'secure_transport_required');
  }
  await socketDenied(f, socketHeaders, new URL(`${origin}/api/connectors/socket`), 400, 'secure_transport_required');
  const secureHeaders = { ...headers, Origin: f.env.APP_ORIGIN };
  await json(await f.request('POST', `${f.env.APP_ORIGIN}/api/connectors/pairings/${pending.id}/claim`, claimBody, secureHeaders), 201);
  await json(await f.request('POST', `${f.env.APP_ORIGIN}/api/connectors/self/manifest`, manifest, { ...secureHeaders, 'X-Pikibun-Version': MINIMUM_CONNECTOR_VERSION }));
  assert.deepEqual(await authenticateConnectorSocket(f.env, socketHeaders, new URL(`${f.env.APP_ORIGIN}/api/connectors/socket`)),
    { connectorId: connector.connectorId, credentialHash: await sha256(connector.token) });
});

test('a connector names its version in its manifest, which its host lists, and the server names its own in /api/health', async t => {
  const f = await fixture(t); const owner = await f.client('owner'); const connector = await connect(f, owner);
  const report = (version?: string) => f.request('POST', '/api/connectors/self/manifest', manifest, { Authorization: `Bearer ${connector.token}`,
    'X-Connection-Token': connector.connectionToken, ...(version === undefined ? {} : { 'X-Pikibun-Version': version }) });
  const listed = async () => (await json<{ connectors: ConnectorInfo[] }>(await owner.request('GET', '/api/connectors'))).connectors[0]!.version;
  assert.equal(await listed(), undefined);
  await json(await report('0.33.0'));
  assert.equal(await listed(), '0.33.0');
  await json(await report('desktop 0.9.0'));
  assert.equal(await listed(), 'desktop 0.9.0');
  await json(await report('dev'));
  assert.equal(await listed(), 'dev');
  for (const [version, why] of [['0.32.0', 'a release before the minimum'], ['0.24.0', 'the first release that named its version'],
    [undefined, 'none named: a connector from before 0.24.0'], ['<script>', 'none that can be read']] as const) {
    await denied(await report(version), 409, 'connector_update_required');
    assert.equal(await listed(), 'dev', `${why}: refused, and the host keeps what it last reported`);
  }

  const health = async () => (await json<{ version: string | null }>(await f.request('GET', '/api/health'))).version;
  assert.equal(await health(), null);
  f.env.PIKIBUN_VERSION = '0.24.0';
  assert.equal(await health(), '0.24.0');
});

test('a connector reports its hardware on its own callback, which its host shows until it is revoked', async t => {
  const f = await fixture(t); const owner = await f.client('owner'); const connector = await connect(f, owner);
  const hardware = { platform: 'linux', release: '6.8.0', arch: 'x64', cpuModel: 'Fixture CPU', cpus: 8, memoryBytes: 32 * 1024 ** 3, freeMemoryBytes: 16 * 1024 ** 3,
    load: [1, 0.5, 0.25], gpus: [{ vendor: 'nvidia', name: 'Fixture GPU', memoryBytes: 24 * 1024 ** 3 }] };
  const report = (body: unknown, token = connector.connectionToken) => f.request('POST', '/api/connectors/self/hardware', body,
    { Authorization: `Bearer ${connector.token}`, 'X-Connection-Token': token });
  const listed = async () => (await json<{ connectors: ConnectorInfo[] }>(await owner.request('GET', '/api/connectors'))).connectors[0]!.hardware;
  assert.equal(await listed(), undefined);
  await json(await report({ hardware }));
  const shown = await listed();
  assert.deepEqual({ ...shown, reportedAt: undefined }, { ...hardware, reportedAt: undefined });
  assert.ok(Date.parse(shown!.reportedAt) > Date.now() - 60_000);
  for (const body of [{ hardware: { ...hardware, token: 'secret' } }, { hardware, extra: 1 }, { hardware: { ...hardware, cpus: 0 } }, {}]) {
    await denied(await report(body), 400, Object.hasOwn(body, 'extra') || !Object.hasOwn(body, 'hardware') ? 'invalid_hardware' : 'invalid_input');
  }
  await denied(await report({ hardware }, 'stale_connection_token_0123456789abcdef_000'), 401, 'stale_connection');
  assert.equal((await listed())!.cpus, 8, 'a refused report leaves the last one');
  assert.equal((await owner.request('DELETE', `/api/connectors/${connector.connectorId}`)).status, 204);
  assert.equal(f.sqlite.prepare('SELECT hardware_json FROM connectors WHERE id = ?').get(connector.connectorId)!.hardware_json, null);
});

async function socketDenied(f: Fixture, headers: Headers, url: URL, status: number, code: string) {
  let response: Response | undefined;
  await assert.rejects(authenticateConnectorSocket(f.env, headers, url), (error: unknown) => {
    assert.ok(error instanceof HTTPException);
    response = error.getResponse();
    return true;
  });
  assert.ok(response);
  await denied(response, status, code);
}

test('socket upgrades are authenticated outside Hono with the connector credential subprotocol', async t => {
  const f = await fixture(t); const owner = await f.client('owner'); const connector = await connect(f, owner);
  const url = new URL(`${origin}/api/connectors/socket`);
  const valid = () => new Headers({ 'Sec-WebSocket-Protocol': `opencara-pi-v1, bearer.${connector.token}` });
  await denied(await f.request('GET', '/api/connectors/socket', undefined, { Upgrade: 'websocket' }), 426, 'upgrade_required');
  await socketDenied(f, valid(), url, 503, 'connector_unavailable');
  f.env.CONNECTOR_HUB = fakeHub();
  assert.deepEqual(await authenticateConnectorSocket(f.env, valid(), url), { connectorId: connector.connectorId, credentialHash: await sha256(connector.token) });
  const hostile = valid(); hostile.set('Origin', 'https://evil.example.test');
  await socketDenied(f, hostile, url, 403, 'invalid_origin');
  const crossSite = valid(); crossSite.set('Sec-Fetch-Site', 'cross-site');
  await socketDenied(f, crossSite, url, 403, 'invalid_origin');
  const browser = valid(); browser.set('Cookie', 'test-auth=abc');
  await socketDenied(f, browser, url, 401, 'connector_authentication_required');
  await socketDenied(f, new Headers({ 'Sec-WebSocket-Protocol': `bearer.${connector.token}` }), url, 401, 'connector_authentication_required');
  await socketDenied(f, new Headers({ 'Sec-WebSocket-Protocol': `opencara-pi-v1, bearer.${connector.token}, extra` }), url, 401, 'connector_authentication_required');
  await socketDenied(f, new Headers({ 'Sec-WebSocket-Protocol': `opencara-pi-v1, bearer.${'x'.repeat(43)}` }), url, 401, 'connector_authentication_required');
  await socketDenied(f, new Headers({ 'Sec-WebSocket-Protocol': 'opencara-pi-v1, chat' }), url, 401, 'connector_authentication_required');
  assert.equal((await owner.request('DELETE', `/api/connectors/${connector.connectorId}`)).status, 204);
  assert.deepEqual((f.env.CONNECTOR_HUB as FakeHub).revoked, [connector.connectorId]);
  await socketDenied(f, valid(), url, 401, 'connector_authentication_required');
});

test('production session creation rejects a legacy non-connector model even for an authenticated GitHub owner', async t => {
  const f = await fixture(t); const owner = await f.githubClient(); const team = await workspace(owner);
  const { model } = await json<{ model: ModelDefinition }>(await owner.request('POST', `/api/workspaces/${team.id}/models`, {
    name: 'Legacy model', provider: 'openai', modelId: 'legacy-model',
  }), 201);
  assert.equal(f.sqlite.prepare('SELECT connector_id FROM models WHERE id = ?').get(model.id)!.connector_id, null);
  f.env.TEST_AUTH_ENABLED = 'false';
  f.env.APP_ORIGIN = 'https://workspace.example.test';
  const headers = { Cookie: owner.cookie.replace(/^test-auth=/, '__Host-auth='), Origin: f.env.APP_ORIGIN, 'X-CSRF-Token': owner.csrf };
  const profile = await json<{ user: { id: string } }>(await f.request('GET', `${f.env.APP_ORIGIN}/api/me`, undefined, headers));
  assert.equal(profile.user.id, owner.user.id);
  await denied(await f.request('POST', `${f.env.APP_ORIGIN}/api/sessions`, {
    workspaceId: team.id, modelId: model.id, title: 'No legacy provisioning in production',
  }, headers), 400, 'connector_required');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n, 0);
});

test('connected SSE emits only two authoritative snapshots within the fifty-query budget', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.admin.user.id, permissions: ['read'] }));
  const view: SessionView = {
    sessionId: s.session.id,
    owner: { id: s.creator.user.id, displayName: 'Creator', gitName: 'Creator', gitEmail: 'creator@example.test', githubLogin: 'creator' },
    entries: [], approvals: [], conversations: [], busy: false,
  };
  const requests = rpcHub(f, s.connector, envelope => {
    assert.equal(envelope.request.ticket.action, 'view');
    assert.equal(envelope.request.ticket.actorId, s.admin.user.id);
    assert.equal(envelope.request.method, 'GET');
    assert.equal(envelope.request.path, `/v1/sessions/${s.session.id}/view`);
    return Response.json({ view });
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const before = f.queryCount();
  const response = await s.admin.request('GET', `/api/sessions/${s.session.id}/events`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  const reader = response.body!.getReader();
  t.after(() => reader.cancel());
  let body = '';
  for (let snapshot = 0; snapshot < 2; snapshot++) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    body += new TextDecoder().decode(chunk.value);
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(1000);
  }
  assert.equal((await reader.read()).done, true);
  assert.equal(requests.length, 2);
  assert.equal((body.match(/event: view/g) ?? []).length, 2);
  const data = body.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  assert.deepEqual(data, [{ view }, { view }]);
  const queries = f.queryCount() - before;
  assert.ok(queries > 0, 'Count the real control-plane authorization queries, not only relay calls');
  assert.ok(queries + requests.length <= 50, `Connected polling used ${queries} database queries plus ${requests.length} relay calls`);
});

test('a host is asked for what changed only on the connection that reported the revision', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const view: SessionView = {
    sessionId: s.session.id,
    owner: { id: s.creator.user.id, displayName: 'Creator', gitName: 'Creator', gitEmail: 'creator@example.test', githubLogin: 'creator' },
    entries: [{ id: '0:1', kind: 'message', role: 'user', text: 'hello' }], approvals: [], conversations: [], busy: false,
  };
  const busy: SessionView = { ...view, busy: true };
  const [first, second] = ['a'.repeat(32), 'b'.repeat(32)];
  const seen: { path: string; connection: string }[] = [];
  f.env.CONNECTOR_HUB = fakeHub({ async rpc(_connectorId, envelope) {
    seen.push({ path: envelope.request.path, connection: envelope.connectionHash });
    if (envelope.request.path.endsWith(`/view/${first}`)) return Response.json({ patch: diffView(view, busy, first, second) });
    return Response.json({ view, revision: first });
  } });
  const read = async () => (await json<{ view: SessionView }>(await s.creator.request('GET', `/api/sessions/${s.session.id}/view`))).view;
  assert.deepEqual(await read(), view);
  assert.deepEqual(await read(), busy);
  const base = `/v1/sessions/${s.session.id}/view`;
  assert.deepEqual(seen.map(item => item.path), [base, `${base}/${first}`]);
  f.sqlite.prepare('UPDATE connectors SET connection_hash = ? WHERE id = ?').run(await sha256(token()), s.connector.connectorId);
  assert.deepEqual(await read(), view);
  assert.equal(seen[2]!.path, base);
  assert.notEqual(seen[2]!.connection, seen[1]!.connection);
});

test('per-message chat options are checked against the session host, mode and owner before reaching the runtime', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.admin.user.id, permissions: ['read', 'ask', 'write'] }));
  const receipt = { submissionId: 'submission', conversationId: 'conversation', status: 'queued' };
  const requests = rpcHub(f, s.connector, () => Response.json(receipt, { status: 202 }));
  const path = `/api/sessions/${s.session.id}`;
  const model = { provider: manifest.models[0].provider, modelId: manifest.models[0].modelId };
  await denied(await s.creator.request('POST', `${path}/submit`, { content: 'Hi', requestId: 'outdated', options: { access: 'read' } }), 409, 'connector_update_required');
  await json(await s.creator.request('POST', `${path}/submit`, { content: 'Hi', requestId: 'empty', options: {} }), 202);
  assert.equal(Object.hasOwn(JSON.parse(requests.at(-1)!.request.body), 'options'), false);
  await json(await self(f, s.connector, 'manifest', {
    models: [{ ...manifest.models[0], thinkingLevels: ['off', 'high'] }], capabilities: { ...manifest.capabilities, chatOptions: true },
  }));
  const before = requests.length;
  await denied(await s.creator.request('POST', `${path}/submit`, { content: 'Hi', requestId: 'foreign', options: { model: { provider: 'local-native', modelId: 'not-on-host' } } }), 403, 'model_not_on_host');
  await denied(await s.creator.request('POST', `${path}/submit`, { content: 'Hi', requestId: 'level', options: { model, thinkingLevel: 'xhigh' } }), 400, 'invalid_options');
  await denied(await s.creator.request('POST', `${path}/ask`, { content: 'Hi', requestId: 'ask-access', options: { access: 'read' } }), 400, 'invalid_options');
  assert.equal(requests.length, before, 'rejected choices never reach the host');
  await json(await s.admin.request('POST', `${path}/submit`, { content: 'Hi', requestId: 'writer-read', options: { access: 'read' } }), 202);
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body).options, { access: 'read' });
  const options = { model, thinkingLevel: 'high' };
  await json(await s.creator.request('POST', `${path}/submit`, { content: 'Hi', requestId: 'owner-auto', options: { ...options, access: 'auto' } }), 202);
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body).options, options, 'a message that acts names no access: only Read only does');
  await json(await s.admin.request('POST', `${path}/submit`, { content: 'Hi', requestId: 'writer-auto', options: { access: 'auto' } }), 202);
  assert.equal(Object.hasOwn(JSON.parse(requests.at(-1)!.request.body), 'options'), false);
  await json(await s.creator.request('POST', `${path}/ask`, { content: 'Hi', requestId: 'ask-model', options: { model, thinkingLevel: 'off' } }), 202);
  assert.equal(requests.at(-1)!.request.ticket.action, 'ask');
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body).options, { model, thinkingLevel: 'off' });
});

test('a message sent with Auto gives the runner the host\'s usable models to choose among, or an older connector the rules\' choice', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const receipt = { submissionId: 'submission', conversationId: 'conversation', status: 'queued' };
  const view: SessionView = {
    sessionId: s.session.id,
    owner: { id: s.creator.user.id, displayName: 'Creator', gitName: 'Creator', gitEmail: 'creator@example.test', githubLogin: 'creator' },
    entries: [{ id: '0:1', kind: 'message', role: 'user', text: 'Rewrite the scheduler' }], approvals: [], conversations: [], busy: false,
    agent: { provider: 'anthropic', modelId: 'claude-opus-4-1', thinkingLevel: 'high' },
  };
  const requests = rpcHub(f, s.connector, envelope => envelope.request.path.includes('/view')
    ? Response.json({ view, revision: 'c'.repeat(32) }) : Response.json(receipt, { status: 202 }));
  const path = `/api/sessions/${s.session.id}`;
  const levels = ['off', 'low', 'medium', 'high'];
  const haiku = { provider: 'anthropic', modelId: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', thinkingLevels: levels };
  const sonnet = { provider: 'anthropic', modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', thinkingLevels: levels };
  const opus = { provider: 'anthropic', modelId: 'claude-opus-4-1', name: 'Claude Opus 4.1', thinkingLevels: levels };
  const models = [...manifest.models, haiku, sonnet, opus];
  await json(await self(f, s.connector, 'manifest', { models, capabilities: { ...manifest.capabilities, chatOptions: true } }));
  const send = (requestId: string, options: unknown, content = 'Fix the failing login test') =>
    s.creator.request('POST', `${path}/submit`, { content, requestId, options });
  await denied(await send('off', { auto: true }), 409, 'auto_mode_off');
  await json(await s.admin.request('PUT', `/api/workspaces/${s.team.id}/extensions`, { source: 'piki:auto-mode' }));
  const before = requests.length;
  await denied(await send('with-model', { auto: true, model: { provider: haiku.provider, modelId: haiku.modelId } }), 400, 'invalid_options');
  await denied(await send('with-level', { auto: true, thinkingLevel: 'high' }), 400, 'invalid_options');
  await denied(await send('not-true', { auto: 'yes' }), 400, 'invalid_options');
  await denied(await send('runner-shaped', { auto: { candidates: [haiku] } }), 400, 'invalid_options');
  assert.equal(requests.length, before, 'rejected choices never reach the host');

  await json(await send('rules', { auto: true }), 202);
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body).options, { model: { provider: 'anthropic', modelId: sonnet.modelId }, thinkingLevel: 'medium' },
    'a connector that can\'t evaluate gets the rules\' choice: well-scoped coding starts on the Sonnet class');
  await json(await send('follow-up', { auto: true }, 'go ahead'), 202);
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body).options, { model: { provider: 'anthropic', modelId: opus.modelId }, thinkingLevel: 'high' },
    'a follow-up keeps the conversation\'s model there too');

  await json(await self(f, s.connector, 'manifest', { models, capabilities: { ...manifest.capabilities, chatOptions: true, autoModel: true } }));
  await json(await s.host.request('PATCH', `/api/connectors/${s.connector.connectorId}/models`, { provider: opus.provider, modelId: opus.modelId, enabled: false }));
  await json(await send('evaluator', { auto: true, access: 'read' }), 202);
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body).options, { access: 'read', auto: { candidates: [manifest.models[0], haiku, sonnet] } },
    'the runner chooses among the models the host offers and hasn\'t disabled');
  const audit = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'session.submit' ORDER BY created_at DESC, rowid DESC LIMIT 1").get() as { detail_json: string };
  assert.deepEqual(JSON.parse(audit.detail_json).options, { access: 'read', auto: true }, 'the audit keeps the choice, not the list');

  await json(await s.admin.request('PUT', `/api/workspaces/${s.team.id}/extensions`, { source: 'piki:auto-mode', settings: { models: 'anthropic/claude-haiku-*' } }));
  await json(await send('limited', { auto: true }), 202);
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body).options, { auto: { candidates: [haiku] } }, 'only the models auto mode\'s models setting allows');
  const own = `/api/workspaces/${s.team.id}/auto-mode/models`;
  await json(await s.creator.request('PUT', own, { models: ['anthropic/claude-sonnet-4-5'] }));
  const before3 = requests.length;
  const narrowed = await json<{ code: string; error: string }>(await send('own-none', { auto: true }), 409);
  assert.equal(narrowed.code, 'auto_mode_unavailable');
  assert.match(narrowed.error, /none of the models you chose for Auto in this workspace \(anthropic\/claude-sonnet-4-5\)/);
  assert.equal(requests.length, before3);
  await json(await s.admin.request('PUT', `/api/workspaces/${s.team.id}/extensions`, { source: 'piki:auto-mode', settings: {} }));
  await json(await send('own', { auto: true }), 202);
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body).options, { auto: { candidates: [sonnet] } }, 'only the models the sender chose for Auto');
  await json(await s.creator.request('PUT', own, { models: null }));
  await json(await s.admin.request('PUT', `/api/workspaces/${s.team.id}/extensions`, { source: 'piki:auto-mode', settings: { models: 'anthropic/claude-haiku-*' } }));
  await json(await s.host.request('PATCH', `/api/connectors/${s.connector.connectorId}/models`, { provider: opus.provider, modelId: opus.modelId, enabled: true }));
  await json(await s.admin.request('PUT', `/api/workspaces/${s.team.id}/extensions`, { source: 'piki:auto-mode', settings: { models: 'openai/*' } }));
  const before2 = requests.length;
  await denied(await send('none-allowed', { auto: true }), 409, 'auto_mode_unavailable');
  assert.equal(requests.length, before2, 'a message Auto can\'t place never reaches the host');
  await json(await self(f, s.connector, 'manifest', { models, capabilities: { ...manifest.capabilities, chatOptions: true } }));
  await json(await s.admin.request('PUT', `/api/workspaces/${s.team.id}/extensions`, { source: 'piki:auto-mode', settings: { models: 'claude-sonnet-4-5, claude-haiku-4-5' } }));
  await json(await send('limited-rules', { auto: true }, 'Rewrite the scheduler across the whole codebase: a major refactor of several modules'), 202);
  assert.equal(JSON.parse(requests.at(-1)!.request.body).options.model.modelId === opus.modelId, false, 'the rules choose among the allowed models too');
});

test('pasted images are checked and go only to a host whose connector gives them to the model', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const receipt = { submissionId: 'submission', conversationId: 'conversation', status: 'queued' };
  const requests = rpcHub(f, s.connector, () => Response.json(receipt, { status: 202 }));
  const path = `/api/sessions/${s.session.id}`;
  const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' };
  await denied(await s.creator.request('POST', `${path}/submit`, { content: 'Look', requestId: 'outdated', images: [image] }), 409, 'connector_update_required');
  await json(await s.creator.request('POST', `${path}/submit`, { content: 'Hi', requestId: 'none', images: [] }), 202);
  assert.equal(Object.hasOwn(JSON.parse(requests.at(-1)!.request.body), 'images'), false);
  await json(await self(f, s.connector, 'manifest', { models: manifest.models, capabilities: { ...manifest.capabilities, chatImages: true } }));
  const before = requests.length;
  await denied(await s.creator.request('POST', `${path}/submit`, { content: 'Look', requestId: 'svg', images: [{ ...image, mimeType: 'image/svg+xml' }] }), 400, 'invalid_images');
  await denied(await s.creator.request('POST', `${path}/submit`, { content: 'Look', requestId: 'many', images: Array(5).fill(image) }), 400, 'invalid_images');
  await denied(await s.creator.request('POST', `${path}/submit`, { content: 'Look', requestId: 'large', images: [{ ...image, data: 'A'.repeat(512 * 1024 + 4) }] }), 400, 'invalid_images');
  await denied(await s.creator.request('POST', `${path}/submit`, { content: '', requestId: 'empty' }), 400, 'invalid_input');
  const third = 'A'.repeat(240 * 1024);
  await denied(await s.creator.request('POST', `${path}/submit`, { content: '\u0001'.repeat(60000), requestId: 'too-large',
    images: [{ ...image, data: third }, { ...image, data: third }, { ...image, data: third }] }), 413, 'message_too_large');
  assert.equal(requests.length, before, 'refused images never reach the host');
  await json(await s.creator.request('POST', `${path}/submit`, { content: '', requestId: 'alone', images: [image] }), 202);
  const sent = JSON.parse(requests.at(-1)!.request.body);
  assert.equal(sent.content, '');
  assert.deepEqual(sent.images, [image]);
  assert.match(sent.admissionId, /^[A-Za-z0-9_-]{43}$/);
  await json(await s.creator.request('POST', `${path}/ask`, { content: 'What is this?', requestId: 'ask', images: [image, image] }), 202);
  assert.equal(requests.at(-1)!.request.ticket.action, 'ask');
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body).images, [image, image]);
  await json(await s.creator.request('POST', `${path}/submit`, { content: 'Same', requestId: 'same', images: [image] }), 202);
  await json(await s.creator.request('POST', `${path}/submit`, { content: 'Same', requestId: 'same', images: [image] }), 202);
  await denied(await s.creator.request('POST', `${path}/submit`, { content: 'Same', requestId: 'same', images: [{ ...image, data: 'AAAA' }] }), 409, 'admission_conflict');
  await denied(await s.creator.request('POST', `${path}/submit`, { content: 'Same', requestId: 'same' }), 409, 'admission_conflict');
  const audit = f.sqlite.prepare(`SELECT detail_json FROM audit WHERE session_id = ? AND action = 'session.submit'`).all(s.session.id) as { detail_json: string }[];
  assert.deepEqual(audit.map(row => JSON.parse(row.detail_json).images ?? 0).sort(), [0, 1, 1, 1]);
});

test('broker callbacks need github_comment among the tools of the session owner\'s group, whatever the message', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']); const fetch = githubFetch(t);
  assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', authorization(s.session)))).allowed, true);
  await inGroup(s.admin, s.team.id, s.creator, 'Readers', ['identity', 'read_file']);
  const payload = await brokerPayload(f, s.session);
  await denied(await self(f, s.connector, 'github/comment', payload), 403, 'tool_not_in_group');
  assert.equal(fetch.mock.callCount(), 0);
});

test('broker callbacks also need the tool among the tools of the message\'s sender: nobody borrows the owner\'s tools', async t => {
  const f = await fixture(t); const s = await sharedSession(f); const fetch = githubFetch(t);
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'collaborator' }));
  await inGroup(s.admin, s.team.id, s.host, 'Readers', ['identity', 'read_file']);
  const refused = await json<{ code: string; error: string }>(await self(f, s.connector, 'github/comment', await brokerPayload(f, s.session, s.host.user.id, s.host.user.id)), 403);
  assert.equal(refused.code, 'tool_not_in_group');
  assert.match(refused.error, /isn't among the tools of the person who sent this message \(Readers\)/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('github merges need a pinned repository, run once per tool call, and tell GitHub refusals apart from unknown outcomes', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'github_merge']);
  let answer = () => Response.json({ merged: true, sha: mergedSha, message: 'Pull Request successfully merged' });
  let pull = () => new Response('unavailable', { status: 503 });
  const calls = mergeFetch(t, () => answer(), () => pull());
  const consumed = (approvalId: string) => f.sqlite.prepare('SELECT created_at FROM automatic_github_effects WHERE approval_id = ?').get(approvalId)?.created_at ?? null;
  const audits = (action: string) => Number(f.sqlite.prepare('SELECT COUNT(*) AS n FROM audit WHERE action = ?').get(action)!.n);

  await json(await s.creator.request('PUT', `/api/workspaces/${s.team.id}/github-reach`, { anyRepository: false }));
  const unpinned = await mergePayload(f, s.session, 'owner/other');
  await denied(await self(f, s.connector, 'github/merge', unpinned), 403, 'repository_not_pinned');
  assert.deepEqual(calls, []);
  assert.equal(consumed(unpinned.approvalId), null);

  const payload = await mergePayload(f, s.session);
  assert.deepEqual(await json(await self(f, s.connector, 'github/merge', payload)), { sha: mergedSha, url: 'https://github.com/owner/repo/pull/5' });
  assert.deepEqual(calls, ['GET https://api.github.com/repos/owner/repo', 'PUT https://api.github.com/repos/owner/repo/pulls/5/merge']);
  assert.ok(consumed(payload.approvalId));
  assert.equal(audits('github.merge.attempted'), 1);
  assert.equal(audits('github.merge.completed'), 1);
  await denied(await self(f, s.connector, 'github/merge', payload), 409, 'capability_consumed');
  assert.equal(calls.length, 2);

  answer = () => Response.json({ message: 'Pull Request is not mergeable' }, { status: 405 });
  const refused = await mergePayload(f, s.session);
  const refusal = await json<{ code: string; error: string }>(await self(f, s.connector, 'github/merge', refused), 422);
  assert.equal(refusal.code, 'github_merge_refused');
  assert.ok(refusal.error.includes('Pull Request is not mergeable'), refusal.error);
  assert.ok(refusal.error.includes('owner/repo#5'), refusal.error);
  assert.ok(consumed(refused.approvalId));
  assert.equal(audits('github.merge.failed'), 1);
  assert.equal(calls.length, 4);

  answer = () => Response.json({ message: 'Server Error' }, { status: 502 });
  const unknown = await mergePayload(f, s.session);
  await denied(await self(f, s.connector, 'github/merge', unknown), 502, 'github_outcome_unknown');
  assert.ok(consumed(unknown.approvalId));
  assert.equal(audits('github.merge.ambiguous'), 1);
  assert.deepEqual(calls.slice(4), ['GET https://api.github.com/repos/owner/repo', 'PUT https://api.github.com/repos/owner/repo/pulls/5/merge',
    'GET https://api.github.com/repos/owner/repo/pulls/5'], 'an unclear outcome reads the pull request again before saying it is unknown');

  pull = () => Response.json({ state: 'closed', merged: true, merge_commit_sha: 'e'.repeat(40), head: { sha: headSha } });
  const settled = await mergePayload(f, s.session);
  assert.deepEqual(await json(await self(f, s.connector, 'github/merge', settled)), { sha: 'e'.repeat(40), url: 'https://github.com/owner/repo/pull/5' },
    'reading it again shows it merged');
  assert.equal(audits('github.merge.completed'), 2);

  pull = () => Response.json({ state: 'closed', merged: true, merge_commit_sha: 'f'.repeat(40), head: { sha: 'a'.repeat(40) } });
  const others = await mergePayload(f, s.session);
  await denied(await self(f, s.connector, 'github/merge', others), 502, 'github_outcome_unknown');
  assert.equal(audits('github.merge.completed'), 2, 'a merge of another head is not this call\'s');

  pull = () => Response.json({ state: 'open', merged: false, merge_commit_sha: null, head: { sha: headSha } });
  const open = await mergePayload(f, s.session);
  const notMerged = await json<{ code: string; error: string }>(await self(f, s.connector, 'github/merge', open), 422);
  assert.equal(notMerged.code, 'github_merge_refused');
  assert.match(notMerged.error, /didn't confirm the merge of owner\/repo#5, and reading it again shows it isn't merged: it is still open at c{12}\./);
  assert.equal(audits('github.merge.ambiguous'), 2);
  assert.equal(calls.length, 16);
  assert.ok(!JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all()).includes(githubToken));
});

test('github issues need a workspace repository, run once per tool call, and tell GitHub refusals apart from unknown outcomes', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'github_issue']);
  let answer = () => Response.json({ number: 63, html_url: 'https://github.com/owner/repo/issues/63', title: 'Sandbox has no CA certificates' }, { status: 201 });
  const calls = issueFetch(t, () => answer());
  const consumed = (approvalId: string) => f.sqlite.prepare('SELECT created_at FROM automatic_github_effects WHERE approval_id = ?').get(approvalId)?.created_at ?? null;
  const audits = (action: string) => Number(f.sqlite.prepare('SELECT COUNT(*) AS n FROM audit WHERE action = ?').get(action)!.n);

  await json(await s.creator.request('PUT', `/api/workspaces/${s.team.id}/github-reach`, { anyRepository: false }));
  const outside = await issuePayload(f, s.session, 'owner/other');
  await denied(await self(f, s.connector, 'github/issue', outside), 403, 'repository_not_pinned');
  assert.deepEqual(calls, []);
  assert.equal(consumed(outside.approvalId), null);
  const altered = await issuePayload(f, s.session);
  await denied(await self(f, s.connector, 'github/issue', { ...altered, title: 'Two\nlines' }), 400, 'invalid_operation');
  await denied(await self(f, s.connector, 'github/issue', { ...altered, labels: ['bug'] }), 400, 'invalid_input');
  assert.deepEqual(calls, []);

  const payload = await issuePayload(f, s.session);
  assert.deepEqual(await json(await self(f, s.connector, 'github/issue', payload)), { number: 63, url: 'https://github.com/owner/repo/issues/63' });
  assert.deepEqual(calls, ['GET https://api.github.com/repos/owner/repo', 'GET https://api.github.com/repos/owner/repo/issues?…', 'POST https://api.github.com/repos/owner/repo/issues']);
  assert.ok(consumed(payload.approvalId));
  assert.equal(audits('github.issue.attempted'), 1);
  assert.equal(audits('github.issue.completed'), 1);
  await denied(await self(f, s.connector, 'github/issue', payload), 409, 'capability_consumed');
  assert.equal(calls.length, 3);

  answer = () => Response.json({ message: 'Issues are disabled for this repo' }, { status: 410 });
  const refused = await issuePayload(f, s.session);
  const refusal = await json<{ code: string; error: string }>(await self(f, s.connector, 'github/issue', refused), 422);
  assert.equal(refusal.code, 'github_issue_refused');
  assert.ok(refusal.error.includes('Issues are disabled for this repo'), refusal.error);
  assert.ok(refusal.error.includes('owner/repo'), refusal.error);
  assert.ok(consumed(refused.approvalId));
  assert.equal(audits('github.issue.failed'), 1);
  assert.equal(calls.length, 6);

  for (const unclear of [() => Response.json({ message: 'Server Error' }, { status: 502 }), () => Response.json({}, { status: 201 })]) {
    answer = unclear;
    const unknown = await issuePayload(f, s.session);
    await denied(await self(f, s.connector, 'github/issue', unknown), 502, 'github_outcome_unknown');
    assert.ok(consumed(unknown.approvalId));
  }
  assert.equal(audits('github.issue.ambiguous'), 2);
  assert.equal(calls.length, 14, "an unclear outcome looks for the owner's new issue before saying it is unknown");
  assert.ok(!JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all()).includes(githubToken));
});

test('a github issue whose outcome was unclear is found by its title, and one the owner just opened with the same title is not opened again', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'github_issue']);
  const title = 'Sandbox has no CA certificates';
  const issue = (number: number, overrides: Record<string, unknown> = {}) => ({ number, title, user: { id: 7, login: 'creator' }, state: 'open',
    created_at: new Date().toISOString(), ...overrides });
  let listing: unknown[] = [];
  const calls = issueFetch(t, () => { listing = [issue(64)]; return Response.json({ message: 'Server Error' }, { status: 502 }); }, () => listing);
  const consumed = (approvalId: string) => f.sqlite.prepare('SELECT created_at FROM automatic_github_effects WHERE approval_id = ?').get(approvalId)?.created_at ?? null;

  listing = [issue(60, { user: { id: 8 } }), issue(61, { title: 'Another' }), issue(62, { pull_request: {} }), issue(59, { created_at: '2020-01-01T00:00:00Z' })];
  const settled = await issuePayload(f, s.session);
  assert.deepEqual(await json(await self(f, s.connector, 'github/issue', settled)), { number: 64, url: 'https://github.com/owner/repo/issues/64' },
    "others' issues, other titles, pull requests and old issues aren't it; the owner's new one is");
  assert.deepEqual(calls.slice(-2), ['POST https://api.github.com/repos/owner/repo/issues', 'GET https://api.github.com/repos/owner/repo/issues?…']);

  const again = await issuePayload(f, s.session);
  const refusal = await json<{ code: string; error: string }>(await self(f, s.connector, 'github/issue', again), 422);
  assert.equal(refusal.code, 'github_issue_duplicate', 'a definite refusal, which the runner reports as failed with its reason');
  assert.match(refusal.error, /opened owner\/repo#64 with this exact title 1 minute ago: https:\/\/github\.com\/owner\/repo\/issues\/64\. Nothing was opened/);
  assert.equal(consumed(again.approvalId), null, 'a refused duplicate leaves the tool call unspent');
  assert.equal(calls.filter(call => call.startsWith('POST')).length, 1);
  assert.ok(!JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all()).includes(githubToken));
});

test('github comments keep to the workspace\'s repositories and record where they went; only the owner\'s own message, with their GitHub reach on, posts elsewhere', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'github_comment']);
  const calls: string[] = [];
  let answer: (() => Response) | undefined;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${githubToken}`);
    if (url === 'https://api.github.com/repos/owner/repo') return Response.json({ id: 7, full_name: 'owner/repo', default_branch: 'main', private: true });
    if (url === 'https://api.github.com/repos/Other/Place') return Response.json({ id: 99, full_name: 'other/place', default_branch: 'main', private: true });
    const posted = /^https:\/\/api\.github\.com\/repos\/(owner\/repo|other\/place)\/issues\/3\/comments$/.exec(url);
    if (posted && method === 'POST') return answer ? answer() : Response.json({ id: 99, html_url: `https://github.com/${posted[1]}/issues/3#issuecomment-99` });
    return Response.json({ message: `unexpected ${method} ${url}` }, { status: 500 });
  });
  const owner = s.session.ownerId;
  const comment = (repository: string, actorId = owner) => ({ sessionId: s.session.id, actorId, approvalId: `tool-${token().slice(0, 32)}`,
    admissionId: admit(f, s.session.id, actorId), repository, issue: 3, body: 'Exactly approved text' });
  const consumed = (approvalId: string) => f.sqlite.prepare('SELECT created_at FROM automatic_github_effects WHERE approval_id = ?').get(approvalId)?.created_at ?? null;
  const audited = (action: string) => (f.sqlite.prepare('SELECT detail_json FROM audit WHERE action = ? ORDER BY rowid').all(action) as { detail_json: string }[])
    .map(row => JSON.parse(row.detail_json)).map(detail => [detail.repository, detail.issue, detail.outsideWorkspace ?? false]);

  await json(await s.creator.request('PUT', `/api/workspaces/${s.team.id}/github-reach`, { anyRepository: false }));
  const outside = comment('Other/Place');
  const refused = await json<{ code: string; error: string }>(await self(f, s.connector, 'github/comment', outside), 403);
  assert.equal(refused.code, 'repository_not_pinned');
  assert.match(refused.error, /and only while they leave that on \(Settings → Workspaces → Agents → Your GitHub reach\); otherwise add it to the workspace\.$/);
  assert.deepEqual(calls, [], 'refused before GitHub is asked anything');
  assert.equal(consumed(outside.approvalId), null, 'a refused repository leaves the tool call unspent');

  assert.deepEqual(await json(await self(f, s.connector, 'github/comment', comment('Owner/Repo'))), { id: 99, url: 'https://github.com/owner/repo/issues/3#issuecomment-99' });
  assert.deepEqual(calls, ['GET https://api.github.com/repos/owner/repo', 'POST https://api.github.com/repos/owner/repo/issues/3/comments'],
    'the workspace\'s repository is checked with GitHub and posted to under its own name');
  assert.deepEqual(audited('github.comment.completed'), [['owner/repo', 3, false]]);

  answer = () => Response.json({ message: 'Not Found' }, { status: 404 });
  await denied(await self(f, s.connector, 'github/comment', comment('owner/repo')), 502, 'github_rejected');
  assert.deepEqual(audited('github.comment.failed'), [['owner/repo', 3, false]]);
  answer = undefined;

  await json(await s.creator.request('PUT', `/api/workspaces/${s.team.id}/github-reach`, { anyRepository: true }));
  const before = calls.length;
  assert.deepEqual(await json(await self(f, s.connector, 'github/comment', comment('Other/Place'))), { id: 99, url: 'https://github.com/other/place/issues/3#issuecomment-99' });
  assert.deepEqual(calls.slice(before), ['GET https://api.github.com/repos/Other/Place', 'POST https://api.github.com/repos/other/place/issues/3/comments'],
    'GitHub\'s canonical name is the one posted to');
  assert.deepEqual(audited('github.comment.completed'), [['owner/repo', 3, false], ['other/place', 3, true]]);

  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'collaborator' }));
  const after = calls.length;
  const borrowed = comment('Other/Place', s.host.user.id);
  await denied(await self(f, s.connector, 'github/comment', borrowed), 403, 'repository_not_pinned');
  assert.equal(calls.length, after, 'a collaborator\'s message never posts beyond the workspace, whatever the owner chose');
  assert.equal(consumed(borrowed.approvalId), null);
  await json(await self(f, s.connector, 'github/comment', comment('owner/repo', s.host.user.id)));
  assert.equal(calls.at(-1), 'POST https://api.github.com/repos/owner/repo/issues/3/comments', 'and still posts in the workspace\'s repositories');

  await json(await s.creator.request('PUT', `/api/workspaces/${s.team.id}/github-reach`, { anyRepository: false }));
  await denied(await self(f, s.connector, 'github/comment', comment('Other/Place')), 403, 'repository_not_pinned');
  assert.ok(!JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all()).includes(githubToken));
});

test('github reads need the requester\'s live write admission, github_read among the owner\'s tools, and a pinned repository before any GitHub call', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  await json(await s.creator.request('PUT', `/api/workspaces/${s.team.id}/github-reach`, { anyRepository: false }));
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('GitHub must not be called'); });
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.admin.user.id, permissions: ['write'] }));
  const owner = s.session.ownerId;
  const read = (admissionId: string, body: Record<string, unknown> = {}) => self(f, s.connector, 'github/read', {
    sessionId: s.session.id, actorId: owner, admissionId, callId: 'call-1', repository: 'owner/other', issue: 5, ...body,
  });
  for (const admissionId of [
    token(), admit(f, s.session.id, owner, { expiresAt: Math.floor(Date.now() / 1000) - 1 }),
    admit(f, s.session.id, owner, { mode: 'ask' }), admit(f, s.session.id, s.admin.user.id),
  ]) {
    await denied(await read(admissionId), 403, 'github_read_not_admitted');
  }
  const admissionId = admit(f, s.session.id, owner);
  await inGroup(s.admin, s.team.id, s.creator, 'Readers', ['identity', 'read_file']);
  await denied(await read(admissionId), 403, 'tool_not_in_group');
  await inGroup(s.admin, s.team.id, s.creator, 'All tools', [...groupTools]);
  await denied(await read(admissionId), 403, 'repository_not_pinned');
  await denied(await read(admissionId, { callId: 'call-3', issue: 6 }), 403, 'repository_not_pinned');
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'github.read'").get()!.n, 0);
});

test('with their GitHub reach on, as it is until they turn it off, the session owner\'s own messages open issues, merge and read in any repository they can access; nobody else\'s do', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'github_issue', 'github_merge', 'github_read']);
  const outside = 'https://api.github.com/repos/other/place';
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url.replace(/\?.*$/, '?…')}`);
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${githubToken}`);
    if (url === 'https://api.github.com/repos/Other/Place') return Response.json({ id: 99, full_name: 'other/place', default_branch: 'main', private: true });
    if (url.startsWith(`${outside}/issues?`)) return Response.json([]);
    if (url === `${outside}/issues` && method === 'POST') return Response.json({ number: 12 }, { status: 201 });
    if (url === `${outside}/pulls/5/merge`) return Response.json({ merged: true, sha: mergedSha });
    if (url === `${outside}/issues/7`) return Response.json({ html_url: 'https://github.com/other/place/issues/7', title: 'Upstream bug', state: 'open',
      user: { login: 'author' }, created_at: '2026-10-01T00:00:00Z', body: 'b', labels: [] });
    if (url.startsWith(`${outside}/issues/7/comments`)) return Response.json([]);
    return Response.json({ message: `unexpected ${method} ${url}` }, { status: 500 });
  });
  const reach = `/api/workspaces/${s.team.id}/github-reach`;
  assert.deepEqual(await json(await s.creator.request('GET', reach)), { settings: { anyRepository: true } }, 'on until a member turns theirs off');
  assert.deepEqual(await json(await s.creator.request('PUT', reach, { anyRepository: false })), { settings: { anyRepository: false } });
  const owner = s.session.ownerId;
  const read = (actorId = owner) => self(f, s.connector, 'github/read', { sessionId: s.session.id, actorId, admissionId: admit(f, s.session.id, actorId),
    callId: 'call-outside', repository: 'Other/Place', issue: 7 });

  const off = await json<{ code: string; error: string }>(await self(f, s.connector, 'github/issue', await issuePayload(f, s.session, 'Other/Place')), 403);
  assert.equal(off.code, 'repository_not_pinned');
  assert.match(off.error, /Only the session owner's own messages act on other GitHub repositories they can access, and only while they leave that on \(Settings → Workspaces → Agents → Your GitHub reach\); otherwise add it to the workspace\.$/);
  await denied(await read(), 403, 'repository_not_pinned');
  assert.equal(calls.length, 0, 'refused before GitHub is asked anything');

  assert.deepEqual(await json(await s.creator.request('PUT', reach, { anyRepository: true })), { settings: { anyRepository: true } });
  assert.deepEqual(await json(await s.host.request('PUT', reach, { anyRepository: false })), { settings: { anyRepository: false } });
  assert.deepEqual(await json(await s.creator.request('GET', reach)), { settings: { anyRepository: true } }, 'each member\'s reach is their own');
  await denied(await s.creator.request('PUT', reach, { anyRepository: 'yes' }), 400, 'invalid_input');
  await denied(await (await f.client('outsider')).request('PUT', reach, { anyRepository: true }), 404, 'not_found');

  assert.deepEqual(await json(await self(f, s.connector, 'github/issue', await issuePayload(f, s.session, 'Other/Place'))),
    { number: 12, url: 'https://github.com/other/place/issues/12' }, 'GitHub\'s canonical name is the one acted on');
  assert.deepEqual(await json(await self(f, s.connector, 'github/merge', await mergePayload(f, s.session, 'Other/Place'))),
    { sha: mergedSha, url: 'https://github.com/other/place/pull/5' });
  assert.equal((await json<{ title: string }>(await read())).title, 'Upstream bug');
  assert.deepEqual(calls.filter(call => !call.startsWith('GET https://api.github.com/repos/Other/Place')), [
    `GET ${outside}/issues?…`, `POST ${outside}/issues`, `PUT ${outside}/pulls/5/merge`, `GET ${outside}/issues/7`, `GET ${outside}/issues/7/comments?…`]);
  const details = (f.sqlite.prepare("SELECT action, detail_json FROM audit WHERE action IN ('github.issue.completed', 'github.merge.completed', 'github.read')").all() as
    { action: string; detail_json: string }[]).map(row => [row.action, JSON.parse(row.detail_json).repository, JSON.parse(row.detail_json).outsideWorkspace]);
  assert.deepEqual(details.sort(), [['github.issue.completed', 'other/place', true], ['github.merge.completed', 'other/place', true], ['github.read', 'other/place', true]]);

  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'collaborator' }));
  const before = calls.length;
  const collaborator = await approvedOperation(f, s.session, { kind: 'github.issue', repository: 'Other/Place', title: 'From a collaborator', body: '' }, s.host.user.id, s.host.user.id);
  await denied(await self(f, s.connector, 'github/issue', { ...collaborator, repository: 'Other/Place', title: 'From a collaborator', body: '' }), 403, 'repository_not_pinned');
  await denied(await read(s.host.user.id), 403, 'repository_not_pinned');
  assert.equal(calls.length, before, 'another sender\'s message never reaches beyond the workspace, whatever the owner chose');

  assert.deepEqual(await json(await s.creator.request('PUT', reach, { anyRepository: false })), { settings: { anyRepository: false } });
  await denied(await self(f, s.connector, 'github/issue', await issuePayload(f, s.session, 'Other/Place')), 403, 'repository_not_pinned');
  assert.equal(calls.length, before);
  assert.ok(!JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all()).includes(githubToken));
});

test('a github read returns the owner\'s view of a pull request with its reviews, review comments and checks, bounded and audited', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'github_read']);
  const api = 'https://api.github.com/repos/owner/repo';
  const createdAt = '2026-10-01T00:00:00Z';
  const hunk = `${'h'.repeat(10)}${'line\n'.repeat(300)}`;
  const comments = (from: number, count: number) => Array.from({ length: count }, (_, index) => ({
    id: from + index, user: { login: 'commenter' }, created_at: createdAt, body: `comment ${from + index}`, html_url: `https://github.com/owner/repo/pull/5#issuecomment-${from + index}`,
  }));
  const routes: Record<string, () => Response> = {
    [api]: () => Response.json({ id: 7, full_name: 'owner/repo', default_branch: 'main', private: true }),
    [`${api}/issues/5`]: () => Response.json({ html_url: 'https://github.com/owner/repo/pull/5', title: 'Fix it', state: 'open', user: { login: 'author' },
      created_at: createdAt, body: 'b'.repeat(16005), labels: [{ name: 'bug' }, 'plain'], pull_request: { url: `${api}/pulls/5` } }),
    [`${api}/issues/5/comments?per_page=100&page=1`]: () => Response.json(comments(1, 100), { headers: {
      Link: `<https://api.github.com/repositories/7/issues/5/comments?per_page=100&page=2>; rel="next", <https://api.github.com/repositories/7/issues/5/comments?per_page=100&page=3>; rel="last"`,
    } }),
    [`${api}/issues/5/comments?per_page=100&page=2`]: () => Response.json(comments(101, 100)),
    [`${api}/issues/5/comments?per_page=100&page=3`]: () => Response.json(comments(201, 30)),
    [`${api}/pulls/5`]: () => Response.json({ draft: false, merged: false, mergeable: true, mergeable_state: 'clean',
      head: { ref: 'feature', sha: headSha, repo: { full_name: 'owner/repo' } }, base: { ref: 'main', sha: 'a'.repeat(40) } }),
    [`${api}/pulls/5/reviews?per_page=100&page=1`]: () => Response.json([{ id: 11, user: { login: 'reviewer' }, state: 'CHANGES_REQUESTED',
      submitted_at: createdAt, commit_id: headSha, body: 'Please fix', html_url: 'https://github.com/owner/repo/pull/5#pullrequestreview-11' }]),
    [`${api}/pulls/5/comments?per_page=100&page=1`]: () => Response.json([{ id: 21, user: { login: 'reviewer' }, created_at: createdAt,
      path: 'src/a.ts', line: 12, original_line: 10, commit_id: headSha, body: 'Off by one', diff_hunk: hunk,
      html_url: 'https://github.com/owner/repo/pull/5#discussion_r21' }]),
    [`${api}/commits/${headSha}/check-runs?per_page=100&page=1`]: () => Response.json({ total_count: 101,
      check_runs: Array.from({ length: 100 }, (_, index) => ({ name: `run-${index + 1}`, status: 'completed', conclusion: 'success' })) }),
    [`${api}/commits/${headSha}/check-runs?per_page=100&page=2`]: () => Response.json({ total_count: 101,
      check_runs: [{ name: 'test', status: 'completed', conclusion: 'failure' }] }),
    [`${api}/commits/${headSha}/status?per_page=100&page=1`]: () => Response.json({ state: 'pending', total_count: 2, statuses: [
      { context: 'ci/legacy', state: 'pending' }, { context: 'ci/lint', state: 'success' },
    ] }),
    [`${api}/issues/6`]: () => Response.json({ message: 'Not Found' }, { status: 404 }),
    [`${api}/issues/8`]: () => Response.json({ html_url: 'https://github.com/owner/repo/issues/8', title: 'Long thread', state: 'open', user: { login: 'author' },
      created_at: createdAt, body: '€'.repeat(16000), labels: [] }),
    [`${api}/issues/8/comments?per_page=100&page=1`]: () => Response.json(comments(1, 100).map(item => ({ ...item, body: 'é'.repeat(1000) }))),
    [`${api}/issues/9`]: () => Response.json({ html_url: 'https://github.com/owner/repo/issues/9', title: '\u0001'.repeat(1000), state: 'open', user: { login: 'author' },
      created_at: createdAt, body: '\u0001'.repeat(16000), labels: [] }),
    [`${api}/issues/9/comments?per_page=100&page=1`]: () => Response.json([]),
  };
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    assert.equal(init?.method ?? 'GET', 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${githubToken}`);
    const route = routes[url];
    assert.ok(route, `unexpected GitHub call ${url}`);
    return route();
  });
  const audits = () => f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'github.read'").all().map(row => JSON.parse(String(row.detail_json)));
  const admissionId = admit(f, s.session.id, s.session.ownerId);
  const read = (issue: number) => self(f, s.connector, 'github/read', {
    sessionId: s.session.id, actorId: s.session.ownerId, admissionId, callId: 'call-1', repository: 'OWNER/Repo', issue,
  });

  const view = await json<GitHubIssueView>(await read(5));
  assert.deepEqual([view.repository, view.number, view.url, view.title, view.state, view.author, view.createdAt, view.labels],
    ['owner/repo', 5, 'https://github.com/owner/repo/pull/5', 'Fix it', 'open', 'author', createdAt, ['bug', 'plain']]);
  assert.equal(view.body, `${'b'.repeat(16000)}\n… 5 more characters`);
  assert.equal(view.comments.length, 100);
  assert.deepEqual([view.comments[0].id, view.comments.at(-1)!.id], [131, 230]);
  assert.deepEqual(view.comments[0], { id: 131, author: 'commenter', createdAt, body: 'comment 131', url: 'https://github.com/owner/repo/pull/5#issuecomment-131' });
  assert.deepEqual(view.omitted, { comments: 130, checks: 3 });
  assert.deepEqual(view.pullRequest, {
    draft: false, merged: false, mergeable: true, mergeableState: 'clean',
    head: { ref: 'feature', sha: headSha, repository: 'owner/repo' }, base: { ref: 'main', sha: 'a'.repeat(40) },
    reviews: [{ id: 11, author: 'reviewer', state: 'CHANGES_REQUESTED', submittedAt: createdAt, commit: headSha, body: 'Please fix',
      url: 'https://github.com/owner/repo/pull/5#pullrequestreview-11' }],
    reviewComments: [{ id: 21, inReplyTo: null, author: 'reviewer', createdAt, path: 'src/a.ts', line: 12, originalLine: 10, commit: headSha,
      body: 'Off by one', diffHunk: `… 10 earlier characters\n${hunk.slice(-1500)}`, url: 'https://github.com/owner/repo/pull/5#discussion_r21' }],
    checks: [
      { name: 'test', status: 'completed', conclusion: 'failure' }, { name: 'ci/legacy', status: 'pending', conclusion: null },
      ...Array.from({ length: 98 }, (_, index) => ({ name: `run-${index + 1}`, status: 'completed', conclusion: 'success' })),
    ],
  });
  assert.equal(calls[0], api, 'the pin identity is checked before any read');
  const pullRoutes = Object.keys(routes).filter(url => !/\/issues\/[689]/.test(url));
  assert.deepEqual(calls.toSorted(), pullRoutes.toSorted());
  assert.ok(!JSON.stringify(view).includes(githubToken));
  assert.deepEqual(audits(), [{ repository: 'owner/repo', issue: 5, actingAs: s.session.ownerId }]);

  await denied(await read(6), 404, 'github_not_found');
  assert.equal(audits().length, 1);

  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const thread = await json<GitHubIssueView>(await read(8));
  assert.ok(bytes(thread) <= 96 * 1024, String(bytes(thread)));
  assert.equal(thread.body, '€'.repeat(16000));
  assert.equal(thread.omitted!.comments! + thread.comments.length, 100);
  assert.ok(thread.comments.length > 0 && thread.comments.at(-1)!.id === 100);
  const escaped = await json<GitHubIssueView>(await read(9));
  assert.ok(bytes(escaped) <= 96 * 1024, String(bytes(escaped)));
  assert.equal(escaped.body, `${'\u0001'.repeat(8000)}\n… cut to fit the read limit`);
});

test('write admission quota follows an actor across sessions without blocking another owner or losing ambiguous receipts', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const cloneSession = f.sqlite.prepare(`INSERT INTO sessions
    (id,workspace_id,owner_id,agent_version_id,title,policy_version,status,created_at,connector_id,connector_owner_id)
    SELECT ?,workspace_id,?,agent_version_id,title,policy_version,status,created_at,connector_id,connector_owner_id
    FROM sessions WHERE id = ?`);
  const sessionIds = [s.session.id];
  for (let index = 1; index < 10; index++) {
    const sessionId = `actor-budget-session-${index}`;
    cloneSession.run(sessionId, s.creator.user.id, s.session.id);
    sessionIds.push(sessionId);
  }
  cloneSession.run('unrelated-owner-session', s.admin.user.id, s.session.id);
  const content = 'Quota-bound write';
  const contentHash = await sha256(content);
  const createdAt = new Date().toISOString();
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const seed = f.sqlite.prepare(`INSERT INTO run_admissions
    (id,session_id,actor_id,mode,request_id,content_hash,expires_at,created_at) VALUES (?,?,?,'write',?,?,?,?)`);
  for (let index = 0; index < 999; index++) {
    seed.run(`actor-budget-${index}`.padEnd(43, '_'), sessionIds[index % sessionIds.length], s.creator.user.id,
      `seed-${index}`, contentHash, expiresAt, createdAt);
  }
  let failDispatch = true;
  const requests = rpcHub(f, s.connector, envelope => {
    assert.equal(envelope.request.ticket.action, 'submit');
    if (failDispatch) return Response.json({ error: 'Ambiguous dispatch' }, { status: 503 });
    return Response.json({ submissionId: 'quota-submission', conversationId: 'quota-conversation', status: 'queued' }, { status: 202 });
  });
  const path = `/api/sessions/${s.session.id}/submit`;
  const input = { content, requestId: 'last-actor-slot' };
  await denied(await s.creator.request('POST', path, input), 503, 'runner_error');
  const stored = f.sqlite.prepare('SELECT * FROM run_admissions WHERE session_id = ? AND actor_id = ? AND request_id = ?')
    .get(s.session.id, s.creator.user.id, input.requestId)!;
  assert.ok(stored, 'An ambiguous dispatch must retain its admission');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM run_admissions WHERE actor_id = ?').get(s.creator.user.id)!.n, 1000);
  await denied(await s.creator.request('POST', `/api/sessions/${sessionIds[1]}/submit`, {
    content, requestId: 'cannot-escape-through-another-session',
  }), 409, 'admission_unavailable');
  assert.equal(requests.length, 1, 'Quota denial must happen before relay dispatch');
  failDispatch = false;
  await json(await s.creator.request('POST', path, input), 202);
  assert.equal(JSON.parse(requests[1].request.body).admissionId, stored.id, 'A full quota must not replace an existing receipt');
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM run_admissions WHERE id = ?').get(stored.id as string), stored);
  await denied(await s.creator.request('POST', path, { ...input, content: 'Changed retry' }), 409, 'admission_conflict');
  assert.equal(requests.length, 2);
  await json(await s.admin.request('POST', '/api/sessions/unrelated-owner-session/submit', {
    content, requestId: 'unrelated-owner-write',
  }), 202);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM run_admissions').get()!.n, 1001);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM run_admissions WHERE actor_id = ?').get(s.admin.user.id)!.n, 1);
});

test('owner admission budgets aggregate collaborators but do not impose a cross-tenant global gate', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const createdAt = new Date().toISOString();
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const content = 'Owner-budget write';
  const contentHash = await sha256(content);
  const cloneSession = f.sqlite.prepare(`INSERT INTO sessions
    (id,workspace_id,owner_id,agent_version_id,title,policy_version,status,created_at,connector_id,connector_owner_id)
    SELECT ?,workspace_id,?,agent_version_id,title,policy_version,status,created_at,connector_id,connector_owner_id
    FROM sessions WHERE id = ?`);
  const seed = f.sqlite.prepare(`INSERT INTO run_admissions
    (id,session_id,actor_id,mode,request_id,content_hash,expires_at,created_at) VALUES (?,?,?,'write',?,?,?,?)`);
  const grant = f.sqlite.prepare('INSERT INTO session_grants (session_id,user_id,permissions_json,created_at) VALUES (?,?,?,?)');
  const tenants: { owner: Client; sessionIds: string[]; actors: Client[] }[] = [];
  for (const [tenant, owner] of [s.creator, s.admin].entries()) {
    const sessionIds: string[] = [];
    const actors: Client[] = [];
    for (let index = 0; index < 10; index++) {
      const sessionId = `owner-budget-${tenant}-${index}`;
      cloneSession.run(sessionId, owner.user.id, s.session.id);
      sessionIds.push(sessionId);
    }
    for (let index = 0; index < 5; index++) {
      const actor = await f.client(`quota-writer-${tenant}-${index}`);
      await addMember(s.admin, s.team.id, actor);
      actors.push(actor);
      for (const sessionId of sessionIds) grant.run(sessionId, actor.user.id, '["write"]', createdAt);
    }
    tenants.push({ owner, sessionIds, actors });
    const count = tenant === 0 ? 4999 : 5000;
    for (let index = 0; index < count; index++) {
      seed.run(`owner-budget-${tenant}-${index}`.padEnd(43, '_'), sessionIds[index % sessionIds.length],
        actors[index % actors.length].user.id, `seed-${index}`, contentHash, expiresAt, createdAt);
    }
  }
  const requests = rpcHub(f, s.connector, envelope => {
    assert.equal(envelope.request.ticket.action, 'submit');
    return Response.json({ submissionId: 'owner-quota-submission', conversationId: 'owner-quota-conversation', status: 'queued' }, { status: 202 });
  });
  const target = tenants[0].sessionIds[0];
  const path = `/api/sessions/${target}/submit`;
  const input = { content, requestId: 'last-owner-slot' };
  await json(await s.creator.request('POST', path, input), 202);
  const admitted = f.sqlite.prepare('SELECT * FROM run_admissions WHERE session_id = ? AND actor_id = ? AND request_id = ?')
    .get(target, s.creator.user.id, input.requestId)!;
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM run_admissions').get()!.n, 10000);
  await denied(await s.creator.request('POST', `/api/sessions/${tenants[0].sessionIds[1]}/submit`, {
    content, requestId: 'cannot-escape-owner-budget',
  }), 409, 'admission_unavailable');
  assert.equal(requests.length, 1);
  await json(await s.creator.request('POST', path, input), 202);
  assert.equal(JSON.parse(requests[1].request.body).admissionId, admitted.id);
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM run_admissions WHERE id = ?').get(admitted.id as string), admitted);
  cloneSession.run('third-owner-session', s.host.user.id, s.session.id);
  await json(await s.host.request('POST', '/api/sessions/third-owner-session/submit', {
    content, requestId: 'third-owner-is-independent',
  }), 202);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM run_admissions').get()!.n, 10001);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM run_admissions WHERE actor_id = ?').get(s.host.user.id)!.n, 1);
});

test('workspace pairing imports a private connector catalog without granting teammates discovery or guessed model access', async t => {
  const f = await fixture(t); const s = await privateWorkspace(f);
  const associations = f.sqlite.prepare('SELECT workspace_id FROM connector_workspaces WHERE connector_id = ?').all(s.connector.connectorId);
  assert.deepEqual(associations.map(row => row.workspace_id), [s.team.id]);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_shares').get()!.n, 0);
  assert.equal(f.sqlite.prepare('SELECT available FROM models WHERE id = ?').get(s.model.id)!.available, 1);
  const own = await json<{ connectors: ConnectorInfo[] }>(await s.owner.request('GET', `/api/workspaces/${s.team.id}/connectors`));
  assert.equal(own.connectors.length, 1);
  assert.equal(own.connectors[0].id, s.connector.connectorId);
  assert.deepEqual(own.connectors[0].workspaceIds, []);
  assert.deepEqual(own.connectors[0].connectedWorkspaceIds, [s.team.id]);
  assert.deepEqual(await json(await s.member.request('GET', `/api/workspaces/${s.team.id}/connectors`)), { connectors: [] });
  assert.deepEqual(await json(await s.member.request('GET', `/api/workspaces/${s.team.id}/models`)), { models: [] });
  assert.deepEqual(await json(await s.member.request('GET', '/api/connectors')), { connectors: [] });
  await denied(await s.member.request('POST', '/api/sessions', { ...s.input, trustedConnectorId: s.connector.connectorId }), 404, 'not_found');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM agents').get()!.n, 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM agent_versions').get()!.n, 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n, 0);
  assert.equal(s.hub.requests.length, 0);
  await denied(await s.outsider.request('GET', `/api/workspaces/${s.team.id}/connectors`), 404, 'not_found');
  await denied(await s.outsider.request('GET', `/api/workspaces/${s.team.id}/models`), 404, 'not_found');
  await json(await self(f, s.connector, 'manifest', { ...manifest, models: [{ ...manifest.models[0], name: 'Private renamed model' }] }));
  const updated = await json<{ models: ModelDefinition[] }>(await s.owner.request('GET', `/api/workspaces/${s.team.id}/models`));
  assert.deepEqual(updated.models, [{ ...s.model, name: 'Private renamed model' }]);
  assert.deepEqual(await json(await s.member.request('GET', `/api/workspaces/${s.team.id}/models`)), { models: [] });
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_shares').get()!.n, 0);
});

test('owner runs a session on an unshared host and the default session is listed and readable only as read by members', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  assert.equal(s.session.visibility, 'workspace');
  assert.equal(f.sqlite.prepare('SELECT visibility FROM sessions WHERE id = ?').get(s.session.id)!.visibility, 'workspace');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM session_grants').get()!.n, 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_shares').get()!.n, 0);
  assert.deepEqual(s.session.permissions, ['read', 'ask', 'write', 'approve', 'manage']);
  assert.equal(s.hub.requests.length, 1);
  const binding = JSON.parse(s.hub.requests[0].request.body) as RunnerBinding;
  assert.equal(binding.owner.id, s.owner.user.id);
  assert.equal(binding.agent.id, s.session.agentVersionId);
  assert.equal(binding.agent.authorId, s.owner.user.id);
  assert.equal(binding.agent.workspaceId, null);
  assert.equal(binding.model.id, s.model.id);
  assert.equal(binding.session.visibility, undefined);
  assert.equal(binding.session.permissions, undefined);
  assert.equal((binding.session as { ownerName?: string }).ownerName, undefined);
  assert.equal(s.hub.requests[0].request.ticket.actorId, s.owner.user.id);
  const { session } = await json<{ session: SessionRecord }>(await s.member.request('GET', `/api/sessions/${s.session.id}`));
  assert.deepEqual(session.permissions, ['read']);
  assert.equal(session.ownerName, 'private-owner', 'a member sees who owns the session');
  assert.equal(session.visibility, 'workspace');
  assert.equal(session.cloneUnavailable, undefined);
  const { viewable, ...record } = session;
  assert.equal(viewable, true);
  const listed = await json<{ sessions: SessionRecord[] }>(await s.member.request('GET', '/api/sessions'));
  assert.deepEqual(listed.sessions, [record]);
  const requests = rpcHub(f, s.connector, envelope => {
    assert.equal(envelope.request.ticket.action, 'view');
    assert.equal(envelope.request.ticket.actorId, s.member.user.id);
    assert.equal(envelope.request.ticket.ownerId, s.owner.user.id);
    return Response.json({ view: s.view });
  });
  assert.deepEqual((await json<{ view: SessionView }>(await s.member.request('GET', `/api/sessions/${s.session.id}/view`))).view, s.view);
  assert.equal(requests.length, 1);
  await denied(await s.outsider.request('GET', `/api/sessions/${s.session.id}`), 404, 'not_found');
  await denied(await s.outsider.request('GET', `/api/sessions/${s.session.id}/view`), 404, 'not_found');
  assert.deepEqual(await json(await s.outsider.request('GET', '/api/sessions')), { sessions: [] });
  assert.equal(requests.length, 1);
});

test('a session starts from a model and gets its own chat agent with every tool its host carries', async t => {
  const f = await fixture(t); const s = await privateWorkspace(f);
  const start = (client: Client, body: Record<string, unknown>) => client.request('POST', '/api/sessions', { workspaceId: s.team.id, ...body });
  const offered: string[] = [...toolNames.filter(tool => !retiredToolNames.includes(tool)), 'workspace', 'memory'];
  const startedAgent = () => (JSON.parse(s.hub.requests.at(-1)!.request.body) as RunnerBinding).agent;

  await denied(await start(s.owner, {}), 400, 'invalid_input');
  const saved = seedAgentVersion(f.sqlite, { authorId: s.owner.user.id, modelId: s.model.id, tools: ['identity'] });
  for (const body of [{ agentVersionId: saved.id }, { agentVersionId: saved.id, modelId: s.model.id }]) {
    await denied(await start(s.owner, body), 400, 'invalid_input');
  }
  await denied(await start(s.member, { modelId: s.model.id, trustedConnectorId: s.connector.connectorId }), 404, 'not_found');
  assert.equal(s.hub.requests.length, 0);

  const { session } = await json<{ session: SessionRecord }>(await start(s.owner, { modelId: s.model.id }), 201);
  assert.equal(session.status, 'ready');
  const agent = startedAgent();
  assert.equal(agent.id, session.agentVersionId);
  assert.deepEqual(agent.tools, offered.filter(tool => !['git_push', 'github_read', 'github_merge', 'host_bash', 'github_issue', 'schedule', 'sessions', 'source_read'].includes(tool)),
    'the file tools go by their names alone: every connector the server admits knows them');
  assert.ok(!agent.tools.some(tool => ['read_file', 'write_file', 'edit_file', 'list_files', 'search'].includes(tool)));
  assert.deepEqual([agent.name, agent.instructions, agent.workspaceId, agent.authorId, agent.modelId], [s.model.name, '', null, s.owner.user.id, s.model.id]);

  await denied(await s.owner.request('GET', '/api/agents'), 404, 'not_found');
  await denied(await s.owner.request('POST', `/api/agents/${agent.agentId}/versions`, { tools: ['identity'], modelId: s.model.id }), 404, 'not_found');
  await denied(await s.owner.request('POST', `/api/agents/${agent.agentId}/publish`, { workspaceId: s.team.id }), 404, 'not_found');

  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, gitPush: true } }));
  const { session: second } = await json<{ session: SessionRecord }>(await start(s.owner, { modelId: s.model.id }), 201);
  assert.notEqual(second.agentVersionId, session.agentVersionId);
  assert.deepEqual(startedAgent().tools, offered.filter(tool => !['github_read', 'github_merge', 'host_bash', 'github_issue', 'schedule', 'sessions', 'source_read'].includes(tool)));

  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, gitPush: true, github: true, hostCommands: true } }));
  const { session: third } = await json<{ session: SessionRecord }>(await start(s.owner, { modelId: s.model.id }), 201);
  assert.notEqual(third.agentVersionId, second.agentVersionId);
  assert.deepEqual(startedAgent().tools, offered.filter(tool => !['github_issue', 'schedule', 'sessions', 'source_read'].includes(tool)));

  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, gitPush: true, github: true, githubIssues: true, schedules: true, crossSessions: true, sources: true, hostCommands: true, web: true } }));
  const { session: fourth } = await json<{ session: SessionRecord }>(await start(s.owner, { modelId: s.model.id }), 201);
  assert.notEqual(fourth.agentVersionId, third.agentVersionId);
  assert.deepEqual(startedAgent().tools, offered);
  assert.ok(offered.includes('github_issue') && offered.includes('schedule') && offered.includes('sessions'));
  assert.ok(!offered.includes('web_fetch') && !offered.includes('web_search'));
});

test('workspace read does not grant mutations, connector credentials, personal environment or backup access', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const path = `/api/sessions/${s.session.id}`;
  const personalValue = 'owner-personal-environment-not-for-teammates';
  await json(await s.owner.request('PATCH', '/api/me', { env: { APP_CONTEXT: personalValue } }));
  const ciphertext = await encryptToken(f.env, s.owner.user.id, githubToken);
  f.sqlite.prepare('INSERT INTO github_tokens (user_id,ciphertext,updated_at) VALUES (?,?,?)')
    .run(s.owner.user.id, ciphertext, new Date().toISOString());
  f.sqlite.prepare('INSERT INTO backups (id,session_id,owner_id,object_key,sha256,size,created_at) VALUES (?,?,?,?,?,?,?)')
    .run('private-backup', s.session.id, s.owner.user.id, 'private-object-key', 'private-digest', 1, new Date().toISOString());
  const requests = rpcHub(f, s.connector, () => Response.json({ view: s.view }));
  let storageCalls = 0;
  f.env.BUCKET = { provider: 'filesystem', async get() { storageCalls++; throw new Error('Unauthorized backup read'); },
    async put() { storageCalls++; throw new Error('Unauthorized backup write'); }, async delete() { storageCalls++; } };
  for (const [method, suffix, body] of [
    ['POST', '/ask', { content: 'Question', requestId: 'read-only-ask' }],
    ['POST', '/submit', { content: 'Write', requestId: 'read-only-write' }],
    ['POST', '/restart', {}],
    ['POST', '/stop', {}],
    ['POST', '/backup', {}],
    ['GET', '/backups', undefined],
    ['GET', '/backups/private-backup/download', undefined],
    ['GET', '/grants', undefined],
    ['POST', '/grants', { userId: s.member.user.id, permissions: ['manage'] }],
    ['DELETE', `/grants/${encodeURIComponent(s.owner.user.id)}`, undefined],
  ] as const) {
    await denied(await s.member.request(method, `${path}${suffix}`, body), 403, 'forbidden');
  }
  await denied(await s.member.request('PUT', `/api/connectors/${s.connector.connectorId}/shares/${s.team.id}`), 404, 'not_found');
  await denied(await s.member.request('DELETE', `/api/connectors/${s.connector.connectorId}`), 404, 'not_found');
  assert.equal(requests.length, 0);
  assert.equal(storageCalls, 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM run_admissions').get()!.n, 0);
  const visible = [];
  for (const route of [path, `${path}/view`, `${path}/audit`, '/api/sessions', '/api/me',
    `/api/workspaces/${s.team.id}/members`, `/api/workspaces/${s.team.id}/connectors`, `/api/workspaces/${s.team.id}/models`]) {
    visible.push(await json(await s.member.request('GET', route)));
  }
  const serialized = JSON.stringify(visible);
  for (const secret of [personalValue, githubToken, ciphertext, s.connector.token, s.connector.connectionToken,
    s.connector.pairing.code, await sha256(s.connector.token), await sha256(s.connector.connectionToken), 'private-object-key', 'private-digest']) {
    assert.ok(!serialized.includes(secret), 'Read-only metadata must not contain credentials, environment or backup storage details');
  }
  assert.equal(storageCalls, 0);
  assert.equal(f.sqlite.prepare('SELECT ciphertext FROM github_tokens WHERE user_id = ?').get(s.owner.user.id)!.ciphertext, ciphertext);
});

test('a session\'s visibility can\'t be changed: every member sees it, and a session role only adds to what their workspace role gives', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const path = `/api/sessions/${s.session.id}`;
  const rowBefore = f.sqlite.prepare('SELECT * FROM sessions WHERE id = ?').get(s.session.id)!;
  assert.equal(rowBefore.visibility, 'workspace');
  assert.equal((await s.owner.request('PATCH', path, { visibility: 'private' }, { 'X-CSRF-Token': '' })).status, 403);
  for (const visibility of ['private', 'workspace', 'public']) await denied(await s.owner.request('PATCH', path, { visibility }), 400, 'visibility_removed');
  await denied(await s.owner.request('PATCH', path, {}), 400, 'invalid_input');
  await denied(await s.member.request('PATCH', path, { visibility: 'private' }), 403, 'forbidden');
  await denied(await s.outsider.request('PATCH', path, { visibility: 'private' }), 404, 'not_found');
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM sessions WHERE id = ?').get(s.session.id), rowBefore);

  const held = async () => (await json<{ session: SessionRecord }>(await s.member.request('GET', path))).session.permissions;
  assert.deepEqual(await held(), ['read']);
  assert.deepEqual((await json<{ sessions: SessionRecord[] }>(await s.member.request('GET', '/api/sessions'))).sessions.map(session => session.id), [s.session.id]);
  await json(await s.owner.request('POST', `${path}/grants`, { userId: s.member.user.id, permissions: ['ask', 'manage'] }));
  assert.deepEqual(await held(), ['read', 'ask', 'manage']);
  await json(await s.owner.request('DELETE', `${path}/grants/${encodeURIComponent(s.member.user.id)}`));
  assert.deepEqual(await held(), ['read'], 'removing the session role leaves what the workspace role gives');
  await json(await s.owner.request('POST', `/api/workspaces/${s.team.id}/members`, { userId: s.member.user.id, role: 'collaborator' }));
  assert.deepEqual(await held(), ['read', 'ask', 'write']);
  await json(await s.owner.request('POST', `/api/workspaces/${s.team.id}/members`, { userId: s.member.user.id, role: 'admin' }));
  assert.deepEqual(await held(), ['read', 'ask', 'write', 'manage']);
  await denied(await s.member.request('PATCH', path, { visibility: 'private' }), 400, 'visibility_removed');
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'session.visibility.updated'").get()!.n, 0);
  assert.equal(s.hub.requests.length, 1);
});

test('owners rename and archive sessions; archived sessions are read-only and unarchive to their exact status', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const path = `/api/sessions/${s.session.id}`;
  await json(await s.owner.request('POST', `${path}/grants`, { userId: s.member.user.id, permissions: ['manage'] }));
  const { policy_version: granted } = f.sqlite.prepare('SELECT policy_version FROM sessions WHERE id = ?').get(s.session.id) as { policy_version: number };
  await denied(await s.member.request('PATCH', path, { title: 'Hijacked' }), 403, 'owner_required');
  for (const title of ['', '   ', 'two\nlines', 'x'.repeat(201), 1, null]) {
    assert.equal((await s.owner.request('PATCH', path, { title })).status, 400, JSON.stringify(title));
  }
  assert.equal((await s.owner.request('PATCH', path, { title: 'Renamed', visibility: 'private' })).status, 400);
  const renamed = await json<{ session: SessionRecord }>(await s.owner.request('PATCH', path, { title: '  Renamed session  ' }));
  assert.equal(renamed.session.title, 'Renamed session');
  assert.equal(renamed.session.policyVersion, granted);

  await denied(await s.member.request('POST', `${path}/archive`), 403, 'owner_required');
  const archived = await json<{ session: SessionRecord }>(await s.owner.request('POST', `${path}/archive`));
  assert.equal(archived.session.status, 'archived');
  assert.equal(archived.session.policyVersion, granted + 1);
  assert.equal(f.sqlite.prepare('SELECT archived_status FROM sessions WHERE id = ?').get(s.session.id)!.archived_status, 'ready');
  await denied(await s.owner.request('POST', `${path}/archive`), 409, 'session_archived');
  await denied(await s.owner.request('PATCH', path, { title: 'While archived' }), 409, 'session_archived');
  await denied(await s.owner.request('PATCH', path, { visibility: 'private' }), 409, 'session_archived');
  await denied(await s.owner.request('POST', `${path}/submit`, { content: 'hi', requestId: 'archived-request' }), 409, 'session_archived');
  assert.equal((await json<{ session: SessionRecord }>(await s.owner.request('GET', path))).session.status, 'archived');

  await denied(await s.member.request('POST', `${path}/unarchive`), 403, 'owner_required');
  const restored = await json<{ session: SessionRecord }>(await s.owner.request('POST', `${path}/unarchive`));
  assert.equal(restored.session.status, 'ready');
  assert.equal(restored.session.policyVersion, granted + 2);
  assert.equal(f.sqlite.prepare('SELECT archived_status FROM sessions WHERE id = ?').get(s.session.id)!.archived_status, null);
  await denied(await s.owner.request('POST', `${path}/unarchive`), 409, 'session_not_archived');
  f.sqlite.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(s.session.id);
  await json(await s.owner.request('POST', `${path}/archive`));
  assert.equal((await json<{ session: SessionRecord }>(await s.owner.request('POST', `${path}/unarchive`))).session.status, 'error');
  const actions = (f.sqlite.prepare('SELECT action FROM audit WHERE session_id = ? ORDER BY created_at, rowid').all(s.session.id) as { action: string }[]).map(row => row.action);
  for (const action of ['session.renamed', 'session.archived', 'session.unarchived']) assert.ok(actions.includes(action), action);
  assert.equal(s.hub.requests.length, 1, 'Renaming and archiving must not contact the host');
});

test('an archive takes the sessions a session started along when asked, as far as the archiver manages them, and leaves them open otherwise', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const create = async () => (await json<{ session: SessionRecord }>(await s.owner.request('POST', '/api/sessions', s.input), 201)).session;
  const [child, grandchild, done, other] = [await create(), await create(), await create(), await create()];
  const parentOf = f.sqlite.prepare('UPDATE sessions SET parent_session_id = ? WHERE id = ?');
  parentOf.run(s.session.id, child.id); parentOf.run(child.id, grandchild.id); parentOf.run(s.session.id, done.id);
  f.sqlite.prepare("UPDATE sessions SET status = 'archived', archived_status = 'ready' WHERE id = ?").run(done.id);
  const status = (id: string) => f.sqlite.prepare('SELECT status FROM sessions WHERE id = ?').get(id)!.status;
  const path = `/api/sessions/${s.session.id}`;

  for (const body of [{ children: 'yes' }, { children: true, more: 1 }]) assert.equal((await s.owner.request('POST', `${path}/archive`, body)).status, 400);
  assert.equal(status(s.session.id), 'ready');

  const alone = await json<{ session: SessionRecord; children?: unknown }>(await s.owner.request('POST', `${path}/archive`, { children: false }));
  assert.equal(alone.session.status, 'archived');
  assert.equal(alone.children, undefined);
  assert.deepEqual([child.id, grandchild.id, other.id].map(status), ['ready', 'ready', 'ready']);
  await json(await s.owner.request('POST', `${path}/unarchive`));

  const theirs = { id: 'member-session' };
  f.sqlite.prepare(`INSERT INTO sessions (id,workspace_id,owner_id,agent_version_id,title,status,created_at,visibility)
    SELECT ?, workspace_id, ?, agent_version_id, 'Theirs', 'ready', created_at, visibility FROM sessions WHERE id = ?`).run(theirs.id, s.member.user.id, s.session.id);
  parentOf.run(theirs.id, child.id);
  const refused = await json<{ children: { archived: string[]; skipped: number } }>(await s.member.request('POST', `/api/sessions/${theirs.id}/archive`, { children: true }));
  assert.deepEqual(refused.children, { archived: [], skipped: 2 });
  assert.deepEqual([theirs.id, child.id, grandchild.id].map(status), ['archived', 'ready', 'ready']);
  parentOf.run(s.session.id, child.id);

  const all = await json<{ session: SessionRecord; children: { archived: string[]; skipped: number } }>(await s.owner.request('POST', `${path}/archive`, { children: true }));
  assert.equal(all.session.status, 'archived');
  assert.deepEqual(all.children, { archived: [child.id, grandchild.id], skipped: 0 });
  assert.deepEqual([child.id, grandchild.id, other.id].map(status), ['archived', 'archived', 'ready']);
  const audit = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'session.archived' AND session_id = ?").get(grandchild.id) as { detail_json: string };
  assert.equal(JSON.parse(audit.detail_json).withParent, s.session.id);

  f.sqlite.prepare("UPDATE sessions SET status = 'ready', archived_status = NULL WHERE id IN (?, ?)").run(child.id, grandchild.id);
  const retried = await json<{ session: SessionRecord; children: { archived: string[]; skipped: number } }>(await s.owner.request('POST', `${path}/archive`, { children: true }));
  assert.deepEqual([retried.session.status, retried.children], ['archived', { archived: [child.id, grandchild.id], skipped: 0 }], 'Archive all goes on under a parent already archived');
  await denied(await s.owner.request('POST', `${path}/archive`), 409, 'session_archived');
  await denied(await s.member.request('POST', `${path}/archive`, { children: true }), 403, 'owner_required');
});

test('archiving the sessions a session started stops at its limit and says so, and Archive all again goes on from there', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const insert = f.sqlite.prepare(`INSERT INTO sessions (id,workspace_id,owner_id,agent_version_id,title,status,created_at,visibility,parent_session_id)
    SELECT ?, workspace_id, owner_id, agent_version_id, 'Child', 'ready', created_at, visibility, ? FROM sessions WHERE id = ?`);
  const ids = Array.from({ length: archiveDescendantsLimit + 1 }, (_, index) => `child-${String(index).padStart(3, '0')}`);
  for (const id of ids) insert.run(id, s.session.id, s.session.id);
  const path = `/api/sessions/${s.session.id}/archive`;
  type Answer = { children: { archived: string[]; skipped: number; truncated?: boolean } };
  const capped = await json<Answer>(await s.owner.request('POST', path, { children: true }));
  assert.deepEqual(capped.children, { archived: ids.slice(0, archiveDescendantsLimit), skipped: 0, truncated: true });
  const rest = await json<Answer>(await s.owner.request('POST', path, { children: true }));
  assert.deepEqual(rest.children, { archived: ids.slice(archiveDescendantsLimit), skipped: 0 });
});

test('owners pack an archived session\'s files on its host, and unarchiving unpacks them first, as its owner, whoever of those who manage it unarchives it', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const path = `/api/sessions/${s.session.id}`;
  const actions: string[] = [];
  let packReply = () => Response.json({ packed: true, files: 3, clones: 1, bytes: 2048 });
  let unpackReply = () => Response.json({ unpacked: true });
  const requests = rpcHub(f, s.connector, envelope => {
    const { action } = envelope.request.ticket;
    actions.push(action);
    assert.equal(envelope.request.body, '{}');
    assert.equal(envelope.request.ticket.actorId, s.owner.user.id);
    if (action === 'pack') return packReply();
    if (action === 'unpack') return unpackReply();
    if (action === 'restart') return Response.json({ ok: true, sessionId: s.session.id });
    return Response.json({ error: 'Unexpected test relay request' }, { status: 503 });
  });
  const packedAt = () => (f.sqlite.prepare('SELECT packed_at FROM sessions WHERE id = ?').get(s.session.id) as { packed_at: string | null }).packed_at;
  const capabilities = (f.sqlite.prepare('SELECT capabilities_json FROM connectors WHERE id = ?').get(s.connector.connectorId) as { capabilities_json: string }).capabilities_json;
  await json(await s.owner.request('POST', `${path}/grants`, { userId: s.member.user.id, permissions: ['manage'] }));
  f.sqlite.prepare("UPDATE workspace_members SET role = 'admin' WHERE workspace_id = ? AND user_id = ?").run(s.team.id, s.member.user.id);

  await denied(await s.owner.request('POST', `${path}/pack`), 409, 'session_not_archived');
  await json(await s.owner.request('POST', `${path}/archive`));
  await denied(await s.owner.request('POST', `${path}/pack`), 409, 'connector_outdated');
  f.sqlite.prepare('UPDATE connectors SET capabilities_json = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(capabilities), sessionPacking: true }), s.connector.connectorId);
  await denied(await s.member.request('POST', `${path}/pack`), 403, 'owner_required');
  assert.deepEqual(actions, []);
  assert.equal(packedAt(), null);

  const packed = await json<{ session: SessionRecord }>(await s.owner.request('POST', `${path}/pack`));
  assert.equal(packed.session.packed, true);
  assert.equal(packed.session.status, 'archived');
  assert.deepEqual(actions, ['pack']);
  assert.equal(requests[0]!.request.path, `/v1/sessions/${s.session.id}/pack`);
  assert.ok(packedAt());
  const audit = f.sqlite.prepare("SELECT detail_json FROM audit WHERE session_id = ? AND action = 'session.packed'").get(s.session.id) as { detail_json: string };
  assert.deepEqual(JSON.parse(audit.detail_json), { files: 3, clones: 1, bytes: 2048 });
  assert.equal((await json<{ session: SessionRecord }>(await s.owner.request('GET', path))).session.packed, true);
  await denied(await s.owner.request('POST', `${path}/submit`, { content: 'hi', requestId: 'packed-request' }), 409, 'session_archived');

  const restored = await json<{ session: SessionRecord }>(await s.member.request('POST', `${path}/unarchive`));
  assert.equal(restored.session.status, 'ready');
  assert.equal(restored.session.packed, undefined);
  assert.deepEqual(actions, ['pack', 'unpack', 'restart']);
  assert.equal(requests[1]!.request.path, `/v1/sessions/${s.session.id}/unpack`);
  assert.equal(packedAt(), null);
  const recorded = (f.sqlite.prepare('SELECT action FROM audit WHERE session_id = ? ORDER BY created_at, rowid').all(s.session.id) as { action: string }[]).map(row => row.action);
  for (const action of ['session.packed', 'session.unpacked', 'session.unarchived']) assert.ok(recorded.includes(action), action);

  await json(await s.owner.request('POST', `${path}/archive`));
  packReply = () => Response.json({ error: 'This session\'s files are too large to pack: a pack holds at most 24 MiB' }, { status: 422 });
  const refused = await s.owner.request('POST', `${path}/pack`);
  const reason = await json<{ code: string; error: string }>(refused, 422);
  assert.equal(reason.code, 'runner_error');
  assert.match(reason.error, /too large to pack/);
  assert.equal(packedAt(), null);
  packReply = () => Response.json({ error: 'Runner operation failed' }, { status: 500 });
  const logged: string[] = [];
  f.env.LOG = line => { logged.push(line); };
  const failed = await json<{ code: string }>(await s.owner.request('POST', `${path}/pack`), 500);
  assert.equal(failed.code, 'runner_error', 'a 500 Cloudflare passes through, with its JSON');
  assert.ok(logged.some(line => line.includes(`answered 500 to pack for session ${s.session.id}: Runner operation failed`)), logged.join('\n'));
  assert.ok(logged.some(line => /^POST \/api\/sessions\/:id\/pack 500 runner_error \d+ms session=/.test(line)), logged.join('\n'));
  delete f.env.LOG;
  assert.ok(packedAt());
  unpackReply = () => Response.json({ error: 'Unavailable' }, { status: 503 });
  assert.equal((await s.owner.request('POST', `${path}/unarchive`)).status, 503);
  assert.equal((await json<{ session: SessionRecord }>(await s.owner.request('GET', path))).session.status, 'archived', 'never unarchived without its files');
  unpackReply = () => Response.json({ unpacked: false });
  assert.equal((await json<{ session: SessionRecord }>(await s.owner.request('POST', `${path}/unarchive`))).session.status, 'ready');
  assert.equal(packedAt(), null);
  assert.deepEqual(actions, ['pack', 'unpack', 'restart', 'pack', 'pack', 'unpack', 'unpack', 'restart']);
  await json(await s.owner.request('POST', `${path}/archive`));
  await json(await s.owner.request('POST', `${path}/unarchive`));
  assert.equal(actions.length, 8);
});

test('archived sessions are packed a week on, where their host is online and keeps ignored files, as their owners would, unless their workspace turned it off', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const path = `/api/sessions/${s.session.id}`;
  const settings = `/api/workspaces/${s.team.id}/packing`;
  const actions: string[] = [];
  let packReply = () => Response.json({ packed: true, files: 3, clones: 1, bytes: 2048 });
  rpcHub(f, s.connector, envelope => {
    const { action } = envelope.request.ticket;
    actions.push(action);
    assert.equal(envelope.request.ticket.actorId, s.owner.user.id);
    if (action === 'pack') return packReply();
    if (action === 'unpack') return Response.json({ unpacked: true });
    if (action === 'restart') return Response.json({ ok: true, sessionId: s.session.id });
    return Response.json({ error: 'Unexpected test relay request' }, { status: 503 });
  });
  const row = () => ({ ...f.sqlite.prepare('SELECT pack_due_at, packed_at FROM sessions WHERE id = ?').get(s.session.id) as { pack_due_at: string | null; packed_at: string | null } });
  const capabilities = JSON.parse((f.sqlite.prepare('SELECT capabilities_json FROM connectors WHERE id = ?').get(s.connector.connectorId) as { capabilities_json: string }).capabilities_json);
  const host = (extra: Record<string, unknown>) => f.sqlite.prepare('UPDATE connectors SET capabilities_json = ? WHERE id = ?')
    .run(JSON.stringify({ ...capabilities, ...extra }), s.connector.connectorId);
  const audits = (action: string) => (f.sqlite.prepare('SELECT detail_json FROM audit WHERE session_id = ? AND action = ? ORDER BY created_at, rowid')
    .all(s.session.id, action) as { detail_json: string }[]).map(entry => JSON.parse(entry.detail_json));
  const week = 7 * 24 * 3600_000; const hour = 3600_000;
  const id = s.session.id;

  const before = Date.now();
  await json(await s.owner.request('POST', `${path}/archive`));
  const due = Date.parse(row().pack_due_at!);
  assert.ok(due >= before + week && due <= Date.now() + week, 'a week after archiving');
  await json(await s.owner.request('POST', `${path}/unarchive`));
  assert.equal(row().pack_due_at, null, 'unarchiving calls it off');
  await json(await s.owner.request('POST', `${path}/archive`));
  let at = Date.parse(row().pack_due_at!);
  assert.deepEqual(await runAutomaticPacking(f.env, at - 1000), [], 'not before its week is out');

  assert.deepEqual(await runAutomaticPacking(f.env, at), [{ sessionId: id, deferred: 'connector_outdated' }], 'a host that can\'t pack yet');
  at += 24 * hour;
  host({ sessionPacking: true });
  assert.deepEqual(await runAutomaticPacking(f.env, at), [{ sessionId: id, deferred: 'connector_outdated' }], 'an older host would drop ignored files');
  assert.equal(row().pack_due_at, new Date(at + 24 * hour).toISOString());
  host({ sessionPacking: true, packIgnoredFiles: true });
  at += 24 * hour;

  assert.deepEqual(await json<{ settings: { automatic: boolean } }>(await s.member.request('GET', settings)), { settings: { automatic: true } });
  await denied(await s.member.request('PUT', settings, { automatic: false }), 403, 'forbidden');
  assert.equal((await s.owner.request('PUT', settings, { automatic: 'no' })).status, 400);
  assert.deepEqual(await json(await s.owner.request('PUT', settings, { automatic: false })), { settings: { automatic: false } });
  assert.deepEqual(await runAutomaticPacking(f.env, at), [], 'turned off for the workspace');
  await json(await s.owner.request('PUT', settings, { automatic: true }));

  const connection = (f.sqlite.prepare('SELECT connection_hash FROM connectors WHERE id = ?').get(s.connector.connectorId) as { connection_hash: string }).connection_hash;
  f.sqlite.prepare('UPDATE connectors SET connection_hash = NULL WHERE id = ?').run(s.connector.connectorId);
  assert.deepEqual(await runAutomaticPacking(f.env, at), [], 'its host is offline');
  assert.equal(row().packed_at, null, 'never marked packed while its host is away');
  f.sqlite.prepare('UPDATE connectors SET connection_hash = ? WHERE id = ?').run(connection, s.connector.connectorId);

  packReply = () => Response.json({ error: 'Packing requires an idle session including queued work' }, { status: 409 });
  assert.deepEqual(await runAutomaticPacking(f.env, at), [{ sessionId: id, deferred: 'runner_error' }]);
  assert.deepEqual(row(), { pack_due_at: new Date(at + hour).toISOString(), packed_at: null }, 'tried again an hour on');
  assert.deepEqual(await runAutomaticPacking(f.env, at + hour - 1000), []);
  packReply = () => Response.json({ error: 'Runner operation failed' }, { status: 500 });
  assert.deepEqual(await runAutomaticPacking(f.env, at + hour), [{ sessionId: id, deferred: 'runner_error' }]);
  assert.equal(row().pack_due_at, new Date(at + 2 * hour).toISOString(), 'an unclear outcome is asked about again an hour on');
  assert.ok(row().packed_at, 'meanwhile it counts as packed, so unarchiving unpacks whatever the host packed');
  packReply = () => Response.json({ packed: true, files: 3, clones: 1, bytes: 2048 });
  assert.deepEqual(await runAutomaticPacking(f.env, at + 2 * hour), [{ sessionId: id, packed: true }]);
  assert.equal(row().pack_due_at, null);
  assert.ok(row().packed_at);
  assert.deepEqual(audits('session.packed'), [{ files: 3, clones: 1, bytes: 2048, automatic: true }]);
  assert.equal((await json<{ session: SessionRecord }>(await s.owner.request('GET', path))).session.packed, true);
  assert.deepEqual(await runAutomaticPacking(f.env, at + 30 * week), []);

  await json(await s.owner.request('POST', `${path}/unarchive`));
  await json(await s.owner.request('POST', `${path}/archive`));
  at = Date.parse(row().pack_due_at!);
  packReply = () => Response.json({ error: 'One of this session\'s clones has stashed changes (git stash), which a pack can\'t keep. Unarchive it to apply or drop them, or leave it unpacked' }, { status: 422 });
  assert.deepEqual(await runAutomaticPacking(f.env, at), [{ sessionId: id, refused: 'runner_error' }]);
  assert.deepEqual(row(), { pack_due_at: null, packed_at: null }, 'a refusal is final: its files stay as they are');
  assert.deepEqual(audits('session.pack_refused'), [{ automatic: true, code: 'runner_error',
    reason: 'One of this session\'s clones has stashed changes (git stash), which a pack can\'t keep. Unarchive it to apply or drop them, or leave it unpacked' }]);
  assert.deepEqual(await runAutomaticPacking(f.env, at + week), []);
  assert.deepEqual(actions, ['pack', 'pack', 'pack', 'unpack', 'restart', 'pack'], 'each made as the owner');
});

test('the host\'s authorization callback admits reads of an archived session, packing and unpacking it, and nothing else of it', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const manage = { ...authorization(s.session), permission: 'manage' };
  const allowed = async (body: unknown) => (await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', body))).allowed;
  assert.equal(await allowed(manage), true);
  assert.equal(await allowed({ ...manage, archived: true }), false, 'only while archived');
  await json(await s.owner.request('POST', `/api/sessions/${s.session.id}/archive`));
  assert.equal(await allowed(manage), false);
  assert.equal(await allowed(authorization(s.session)), false);
  const read = { ...authorization(s.session), permission: 'read' };
  assert.equal(await allowed(read), true);
  assert.equal(await allowed({ ...read, host: true }), false);
  assert.equal(await allowed({ ...read, permission: 'ask' }), false);
  assert.equal(await allowed({ ...manage, archived: true }), true);
  assert.equal(await allowed({ ...manage, archived: true, actorId: s.member.user.id }), false);
  for (const body of [{ ...manage, archived: false }, { ...manage, permission: 'write', archived: true }, { ...manage, archived: true, host: true }]) {
    await denied(await self(f, s.connector, 'authorize', body), 400, 'invalid_authorization');
  }
});

test('the workspace\'s owner and admins manage every session there, but nothing that is its owner\'s alone', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const { session } = await json<{ session: SessionRecord }>(await s.creator.request('POST', '/api/sessions', {
    ...s.input, trustedConnectorId: s.connector.connectorId,
  }), 201);
  const path = `/api/sessions/${session.id}`;
  const workspaceAdmin = await f.client('workspace-admin');
  await json(await s.admin.request('POST', `/api/workspaces/${s.team.id}/members`, { userId: workspaceAdmin.user.id, role: 'admin' }));
  const managed = ['read', 'ask', 'write', 'manage'];
  const held = async (client: Client) => (await json<{ session: SessionRecord }>(await client.request('GET', path))).session.permissions;

  assert.deepEqual(await held(s.host), ['read']);
  for (const manager of [s.admin, workspaceAdmin]) {
    assert.deepEqual(await held(manager), managed);
    const { sessions } = await json<{ sessions: SessionRecord[] }>(await manager.request('GET', '/api/sessions'));
    assert.deepEqual(sessions.find(item => item.id === session.id)?.permissions, managed);
  }

  const renamed = await json<{ session: SessionRecord }>(await workspaceAdmin.request('PATCH', path, { title: '  Tidied up  ' }));
  assert.equal(renamed.session.title, 'Tidied up');
  assert.deepEqual(renamed.session.permissions, managed);
  assert.equal((await json<{ session: SessionRecord }>(await s.admin.request('PATCH', path, { toolOutput: 'brief' }))).session.toolOutput, 'brief');

  await denied(await workspaceAdmin.request('POST', `${path}/grants`, { userId: s.host.user.id, role: 'admin' }), 403, 'grant_escalation');
  await json(await workspaceAdmin.request('POST', `${path}/grants`, { userId: s.host.user.id, role: 'collaborator' }));
  assert.deepEqual(await held(s.host), ['read', 'ask', 'write']);
  await json(await s.creator.request('POST', `${path}/grants`, { userId: s.host.user.id, role: 'admin' }));
  for (const [method, suffix, body] of [['PATCH', '', { title: 'Hijacked' }], ['PATCH', '', { toolOutput: 'full' }],
    ['POST', '/archive', undefined]] as const) {
    await denied(await s.host.request(method, `${path}${suffix}`, body), 403, 'owner_required');
  }
  await json(await s.admin.request('DELETE', `${path}/grants/${encodeURIComponent(s.host.user.id)}`));
  assert.deepEqual(await held(s.host), ['read']);

  for (const [method, suffix, body] of [['POST', '/backup', {}], ['GET', '/backups', undefined], ['POST', '/restart', {}], ['GET', '/export', undefined],
    ['GET', '/link', undefined], ['PUT', '/link', undefined], ['POST', '/schedules', { message: 'Nightly', cron: '0 3 * * *' }],
    ['POST', '/migrate', { requestId: 'manager-move', modelId: s.model.id }]] as const) {
    await denied(await workspaceAdmin.request(method, `${path}${suffix}`, body), 403, 'owner_required');
  }

  const archived = await json<{ session: SessionRecord }>(await workspaceAdmin.request('POST', `${path}/archive`));
  assert.equal(archived.session.status, 'archived');
  assert.deepEqual(archived.session.permissions, managed);
  const restored = await json<{ session: SessionRecord }>(await s.admin.request('POST', `${path}/unarchive`));
  assert.equal(restored.session.status, 'ready');
  const actors = Object.fromEntries((f.sqlite.prepare(`SELECT action, actor_id FROM audit WHERE session_id = ?
    AND action IN ('session.renamed', 'session.tool_output.updated', 'session.archived', 'session.unarchived')`).all(session.id) as { action: string; actor_id: string }[])
    .map(row => [row.action, row.actor_id]));
  assert.deepEqual(actors, { 'session.renamed': workspaceAdmin.user.id, 'session.tool_output.updated': s.admin.user.id,
    'session.archived': workspaceAdmin.user.id, 'session.unarchived': s.admin.user.id });

  await json(await s.admin.request('PATCH', `/api/workspaces/${s.team.id}/members/${encodeURIComponent(workspaceAdmin.user.id)}`, { role: 'collaborator' }));
  assert.deepEqual(await held(workspaceAdmin), ['read', 'ask', 'write'], 'a collaborator messages the session but no longer manages it');
  await denied(await workspaceAdmin.request('POST', `${path}/archive`), 403, 'forbidden');
  assert.equal(s.hub.requests.length, 1, 'Managing a session never contacts its host');
  assert.deepEqual(s.hub.unexpected, []);
});

test('hosts report what the agent of each session they serve is doing; lists show it and the runner binding never carries it', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const path = `/api/sessions/${s.session.id}`;
  const report = (activity: unknown, sessionId: unknown = s.session.id, connector = s.connector) => self(f, connector, 'activity', { sessionId, activity });
  const listed = async (client = s.owner) => (await json<{ sessions: SessionRecord[] }>(await client.request('GET', '/api/sessions'))).sessions
    .find(session => session.id === s.session.id)!;
  const audits = () => f.sqlite.prepare('SELECT COUNT(*) AS n FROM audit WHERE session_id = ?').get(s.session.id)!.n;
  const audited = audits();
  assert.equal((await listed()).activity, undefined, 'unknown until the host reports it');
  const changedAt = () => (f.sqlite.prepare('SELECT changed_at FROM automatic_backups WHERE session_id = ?').get(s.session.id) as
    { changed_at: string | null } | undefined)?.changed_at ?? null;
  assert.equal(changedAt(), null);
  assert.deepEqual(await json(await report('working')), { ok: true });
  assert.equal((await listed()).activity, 'working');
  const firstChange = changedAt();
  assert.ok(firstChange);
  assert.equal((await listed(s.member)).activity, 'working', 'readers see what the owner sees');
  assert.equal((await json<{ session: SessionRecord }>(await s.owner.request('GET', path))).session.activity, 'working');
  for (const activity of ['busy', '', null, 3, ['done']]) await denied(await report(activity), 400, 'invalid_activity');
  await denied(await self(f, s.connector, 'activity', { sessionId: s.session.id, activity: 'done', status: 'ready' }), 400, 'invalid_activity');
  await denied(await report('done', 'missing-session'), 404, 'not_found');
  const other = await connect(f, s.owner, s.team.id);
  await denied(await report('done', s.session.id, other), 403, 'connector_binding_mismatch');
  assert.equal((await listed()).activity, 'working');

  await json(await report('failed'));
  await json(await report('working'));
  assert.equal(changedAt(), firstChange);
  await json(await report('failed'));
  assert.deepEqual({ ...f.sqlite.prepare('SELECT activity, policy_version FROM sessions WHERE id = ?').get(s.session.id) },
    { activity: 'failed', policy_version: s.session.policyVersion });
  assert.equal(audits(), audited);
  f.sqlite.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(s.session.id);
  await json(await s.owner.request('POST', `${path}/restart`));
  const binding = JSON.parse(s.hub.requests.at(-1)!.request.body) as RunnerBinding;
  assert.equal(binding.session.id, s.session.id);
  assert.equal('activity' in binding.session, false);
  assert.equal((await listed()).activity, 'failed', 'restarting leaves the activity to the host to report');
  assert.deepEqual(s.hub.unexpected, []);
});

test('writers stop a session\'s work through its host, audited; archived sessions refuse', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const path = `/api/sessions/${s.session.id}`;
  let stopped: unknown = 2;
  const requests = rpcHub(f, s.connector, () => Response.json({ stopped }));
  assert.deepEqual(await json(await s.owner.request('POST', `${path}/stop`, {})), { stopped: 2 });
  assert.equal(requests.length, 1);
  const { request } = requests[0]!;
  assert.deepEqual([request.method, request.path, request.body, request.ticket.action, request.ticket.actorId],
    ['POST', `/v1/sessions/${s.session.id}/stop`, '{}', 'stop', s.owner.user.id]);
  const audit = f.sqlite.prepare("SELECT actor_id, detail_json FROM audit WHERE session_id = ? AND action = 'session.stopped'").all(s.session.id);
  assert.deepEqual(audit.map(row => ({ ...row })), [{ actor_id: s.owner.user.id, detail_json: JSON.stringify({ stopped: 2 }) }]);
  stopped = 'all';
  await denied(await s.owner.request('POST', `${path}/stop`, {}), 502, 'invalid_runner_response');
  await json(await s.owner.request('POST', `${path}/archive`));
  await denied(await s.owner.request('POST', `${path}/stop`, {}), 409, 'session_archived');
  assert.equal(requests.length, 2);
});

test('a sender takes a queued message back through its host, audited; readers, bad replies and archived sessions refuse', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const path = `/api/sessions/${s.session.id}`;
  const submissionId = 'a'.repeat(43);
  const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' };
  let answer: unknown = { content: 'Fix the tests', mode: 'write', images: [image] };
  const requests = rpcHub(f, s.connector, () => Response.json(answer));
  assert.deepEqual(await json(await s.owner.request('POST', `${path}/withdraw`, { submissionId })), { content: 'Fix the tests', mode: 'write', images: [image] });
  const { request } = requests[0]!;
  assert.deepEqual([request.method, request.path, request.body, request.ticket.action, request.ticket.actorId],
    ['POST', `/v1/sessions/${s.session.id}/withdraw`, JSON.stringify({ submissionId }), 'withdraw', s.owner.user.id]);
  const audit = f.sqlite.prepare("SELECT actor_id, detail_json FROM audit WHERE session_id = ? AND action = 'session.withdrawn'").all(s.session.id);
  assert.deepEqual(audit.map(row => ({ ...row })), [{ actor_id: s.owner.user.id, detail_json: JSON.stringify({ submissionId }) }]);
  answer = { content: 'Lost', mode: 'ask', imagesLost: true };
  assert.deepEqual(await json(await s.owner.request('POST', `${path}/withdraw`, { submissionId })), { content: 'Lost', mode: 'ask', imagesLost: true });
  for (const body of [{}, { submissionId: 'short' }, { submissionId: `${submissionId}!` }, { submissionId, extra: true }]) {
    await denied(await s.owner.request('POST', `${path}/withdraw`, body), 400, 'invalid_input');
  }
  await denied(await s.member.request('POST', `${path}/withdraw`, { submissionId }), 403, 'forbidden');
  for (const bad of [{}, { content: 'x', mode: 'manage' }, { content: 'x', mode: 'write', images: [{ mimeType: 'text/html', data: 'AAAA' }] }]) {
    answer = bad;
    await denied(await s.owner.request('POST', `${path}/withdraw`, { submissionId }), 502, 'invalid_runner_response');
  }
  await json(await s.owner.request('POST', `${path}/archive`));
  await denied(await s.owner.request('POST', `${path}/withdraw`, { submissionId }), 409, 'session_archived');
  assert.equal(requests.length, 5);
});

test('writers take the shared conversation back to a message through its host, audited; readers and archived sessions refuse', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const path = `/api/sessions/${s.session.id}`;
  let answer: unknown = { conversationId: '7' };
  const requests = rpcHub(f, s.connector, () => Response.json(answer));
  assert.deepEqual(await json(await s.owner.request('POST', `${path}/revert`, { entryId: '1:12' })), { conversationId: '7' });
  const { request } = requests[0]!;
  assert.deepEqual([request.method, request.path, request.body, request.ticket.action, request.ticket.actorId],
    ['POST', `/v1/sessions/${s.session.id}/revert`, JSON.stringify({ entryId: '1:12' }), 'revert', s.owner.user.id]);
  const audit = f.sqlite.prepare("SELECT actor_id, detail_json FROM audit WHERE session_id = ? AND action = 'session.reverted'").all(s.session.id);
  assert.deepEqual(audit.map(row => ({ ...row })), [{ actor_id: s.owner.user.id, detail_json: JSON.stringify({ entryId: '1:12' }) }]);
  for (const body of [{}, { entryId: 12 }, { entryId: '12' }, { entryId: '1:12', extra: true }]) {
    await denied(await s.owner.request('POST', `${path}/revert`, body), 400, 'invalid_input');
  }
  await denied(await s.member.request('POST', `${path}/revert`, { entryId: '1:12' }), 403, 'forbidden');
  answer = {};
  await denied(await s.owner.request('POST', `${path}/revert`, { entryId: '1:12' }), 502, 'invalid_runner_response');
  await json(await s.owner.request('POST', `${path}/archive`));
  await denied(await s.owner.request('POST', `${path}/revert`, { entryId: '1:12' }), 409, 'session_archived');
  assert.equal(requests.length, 2);
});

test('its owner forks a session from a message into a new one on the same host and current model, which the host fills; a failed fork is archived', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const path = `/api/sessions/${s.session.id}`;
  const columns = (f.sqlite.prepare('PRAGMA table_info(models)').all() as { name: string }[]).map(column => column.name);
  f.sqlite.prepare(`INSERT INTO models (${columns.join(',')}) SELECT ${columns.map(column => column === 'id' ? "'second-model'" : column === 'model_id' ? "'second'" : column).join(',')} FROM models WHERE id = ?`).run(s.model.id);
  const advertised = JSON.parse((f.sqlite.prepare('SELECT models_json FROM connectors WHERE id = ?').get(s.connector.connectorId) as { models_json: string }).models_json) as { modelId: string }[];
  f.sqlite.prepare('UPDATE connectors SET models_json = ? WHERE id = ?').run(JSON.stringify([...advertised, { ...advertised[0]!, modelId: 'second' }]), s.connector.connectorId);
  let agent: SessionView['agent'] = { provider: s.model.provider, modelId: 'second', thinkingLevel: 'high' };
  let forkAnswer: () => Response = () => Response.json({ conversationId: '1', entries: 4 });
  let memberForks = false;
  const requests = rpcHub(f, s.connector, envelope => envelope.request.ticket.action === 'fork' ? forkAnswer()
    : envelope.request.ticket.action === 'view' ? Response.json({ view: { ...s.view, ...(agent ? { agent } : {}), ...(memberForks ? { memberForks: true } : {}) } })
    : Response.json({ session: {} }, { status: 201 }));
  const { session } = await json<{ session: SessionRecord }>(await s.owner.request('POST', `${path}/fork`, { entryId: '1:12' }), 201);
  assert.notEqual(session.id, s.session.id);
  assert.deepEqual([session.title, session.visibility, session.status, session.connectorId, session.ownerId],
    [`Fork: ${s.session.title}`, s.session.visibility, 'ready', s.session.connectorId, s.owner.user.id]);
  assert.deepEqual(requests.map(({ request }) => [request.path, request.ticket.action, request.ticket.sessionId]), [
    [`/v1/sessions/${s.session.id}/view`, 'view', s.session.id],
    ['/v1/sessions', 'create', session.id],
    [`/v1/sessions/${session.id}/fork`, 'fork', session.id],
  ]);
  assert.deepEqual(JSON.parse(requests[2]!.request.body), { sourceSessionId: s.session.id, entryId: '1:12' });
  const model = (id: string) => (f.sqlite.prepare('SELECT a.model_id FROM sessions s JOIN agent_versions a ON a.id = s.agent_version_id WHERE s.id = ?').get(id) as { model_id: string }).model_id;
  assert.equal(model(session.id), 'second-model', 'the model the conversation uses now');
  assert.equal(model(s.session.id), s.model.id);
  const audit = f.sqlite.prepare("SELECT actor_id, detail_json FROM audit WHERE session_id = ? AND action = 'session.forked'").all(session.id);
  assert.deepEqual(audit.map(row => ({ ...row })), [{ actor_id: s.owner.user.id, detail_json: JSON.stringify({ sourceSessionId: s.session.id, entryId: '1:12' }) }]);

  const fallsBack = async () => {
    const { session: fallback } = await json<{ session: SessionRecord }>(await s.owner.request('POST', `${path}/fork`, { entryId: '1:12' }), 201);
    assert.equal(model(fallback.id), s.model.id);
  };
  for (const current of [undefined, { provider: s.model.provider, modelId: 'gone', thinkingLevel: 'high' as const }]) {
    agent = current;
    await fallsBack();
  }
  agent = { provider: s.model.provider, modelId: 'second', thinkingLevel: 'high' };
  f.sqlite.prepare('UPDATE models SET available = 0 WHERE id = ?').run('second-model');
  await fallsBack();
  f.sqlite.prepare('UPDATE models SET available = 1 WHERE id = ?').run('second-model');
  f.sqlite.prepare('INSERT INTO connector_disabled_models (connector_id, provider, model_id, disabled_by, disabled_at) VALUES (?,?,?,?,?)')
    .run(s.connector.connectorId, s.model.provider, 'second', s.owner.user.id, new Date().toISOString());
  await fallsBack();
  f.sqlite.prepare('DELETE FROM connector_disabled_models WHERE model_id = ?').run('second');
  const { session: titled } = await json<{ session: SessionRecord }>(await s.owner.request('POST', `${path}/fork`, { entryId: '1:12', title: 'Try another way' }), 201);
  assert.equal(titled.title, 'Try another way');
  for (const body of [{}, { entryId: '1:12', visibility: 'private' }, { entryId: 'x' }]) await denied(await s.owner.request('POST', `${path}/fork`, body), 400, 'invalid_input');
  await denied(await s.member.request('POST', `${path}/fork`, { entryId: '1:12' }), 403, 'forbidden');
  await json(await s.owner.request('POST', `${path}/grants`, { userId: s.member.user.id, permissions: ['read', 'ask', 'write'] }));
  const sessions = () => (f.sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n;
  const count = sessions();
  await denied(await s.member.request('POST', `${path}/fork`, { entryId: '1:12' }), 409, 'connector_update_required');
  memberForks = true;
  await denied(await s.member.request('POST', `${path}/fork`, { entryId: '1:12' }), 404, 'not_found');
  assert.equal(sessions(), count, 'a refused fork starts no session');
  await json(await s.owner.request('PUT', `/api/connectors/${s.connector.connectorId}/shares/${s.team.id}`));
  const { session: theirs } = await json<{ session: SessionRecord }>(await s.member.request('POST', `${path}/fork`, { entryId: '1:12' }), 201);
  assert.deepEqual([theirs.title, theirs.visibility, theirs.status, theirs.connectorId, theirs.ownerId],
    [`Fork: ${s.session.title}`, s.session.visibility, 'ready', s.session.connectorId, s.member.user.id]);
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body), { sourceSessionId: s.session.id, entryId: '1:12' });
  assert.equal(requests.at(-1)!.request.ticket.actorId, s.member.user.id);
  assert.equal(model(theirs.id), 'second-model', 'the model the conversation uses now, which they may use too');
  assert.deepEqual(f.sqlite.prepare("SELECT actor_id, detail_json FROM audit WHERE session_id = ? AND action = 'session.forked'").all(theirs.id).map(row => ({ ...row })),
    [{ actor_id: s.member.user.id, detail_json: JSON.stringify({ sourceSessionId: s.session.id, entryId: '1:12', sourceOwnerId: s.owner.user.id }) }]);
  await json(await s.owner.request('POST', `${path}/grants`, { userId: s.member.user.id, permissions: ['read', 'ask'] }));
  await denied(await s.member.request('POST', `${path}/fork`, { entryId: '1:12' }), 403, 'forbidden');
  memberForks = false;

  const before = requests.length;
  forkAnswer = () => Response.json({ error: 'That message is no longer in the shared conversation; reload it' }, { status: 409 });
  await denied(await s.owner.request('POST', `${path}/fork`, { entryId: '1:12' }), 409, 'runner_error');
  const failed = requests.at(-1)!.request.ticket.sessionId;
  assert.equal(requests.length, before + 3);
  assert.equal((f.sqlite.prepare('SELECT status FROM sessions WHERE id = ?').get(failed) as { status: string }).status, 'archived');
});

test('a fork from a side ask starts a child of the session, titled for the side ask, only on a host that forks side asks', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const path = `/api/sessions/${s.session.id}`;
  let askForks = false;
  const requests = rpcHub(f, s.connector, envelope => envelope.request.ticket.action === 'fork' ? Response.json({ conversationId: '1', entries: 4 })
    : envelope.request.ticket.action === 'view' ? Response.json({ view: { ...s.view, conversations: [{ id: '1', mode: 'write' }, { id: '7', mode: 'ask', actorId: s.owner.user.id }],
      ...(askForks ? { askForks: true } : {}) } })
    : Response.json({ session: {} }, { status: 201 }));
  const sessions = () => (f.sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n;
  const count = sessions();
  await denied(await s.owner.request('POST', `${path}/fork`, { entryId: '7:15' }), 409, 'connector_update_required');
  assert.equal(sessions(), count, 'an older host starts no session for it');
  askForks = true;
  const { session } = await json<{ session: SessionRecord }>(await s.owner.request('POST', `${path}/fork`, { entryId: '7:15' }), 201);
  assert.deepEqual([session.title, session.parentSessionId, session.ownerId], [`Side ask: ${s.session.title}`, s.session.id, s.owner.user.id]);
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body), { sourceSessionId: s.session.id, entryId: '7:15' });
  assert.deepEqual(f.sqlite.prepare("SELECT detail_json FROM audit WHERE session_id = ? AND action = 'session.forked'").all(session.id).map(row => ({ ...row })),
    [{ detail_json: JSON.stringify({ sourceSessionId: s.session.id, entryId: '7:15', sideAsk: true }) }]);
  const { session: padded } = await json<{ session: SessionRecord }>(await s.owner.request('POST', `${path}/fork`, { entryId: '07:15' }), 201);
  assert.equal(padded.parentSessionId, s.session.id, 'the conversation is told by its number, as the host reads it');
  const { session: shared } = await json<{ session: SessionRecord }>(await s.owner.request('POST', `${path}/fork`, { entryId: '1:12' }), 201);
  assert.deepEqual([shared.title, shared.parentSessionId], [`Fork: ${s.session.title}`, undefined], 'a fork of the shared conversation stays on its own');
});

test('a shared workspace refuses a private session, and removing a member takes away every session of the workspace with their grants', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const count = () => f.sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n;
  const before = count();
  await denied(await s.owner.request('POST', '/api/sessions', { ...s.input, visibility: 'private' }), 400, 'private_session_unavailable');
  assert.equal(count(), before, 'nothing is made, rather than a session every member sees');
  const { session: other } = await json<{ session: SessionRecord }>(await s.owner.request('POST', '/api/sessions', {
    ...s.input, visibility: 'workspace',
  }), 201);
  assert.equal(other.visibility, 'workspace');
  assert.equal(f.sqlite.prepare('SELECT visibility FROM sessions WHERE id = ?').get(other.id)!.visibility, 'workspace');
  await denied(await s.owner.request('POST', '/api/sessions', { ...s.input, visibility: 'public' }), 400, 'invalid_visibility');
  assert.deepEqual((await json<{ session: SessionRecord }>(await s.member.request('GET', `/api/sessions/${other.id}`))).session.permissions, ['read']);
  let listed = await json<{ sessions: SessionRecord[] }>(await s.member.request('GET', '/api/sessions'));
  assert.deepEqual(listed.sessions.map(session => session.id).sort(), [s.session.id, other.id].sort());
  await json(await s.owner.request('POST', `/api/sessions/${other.id}/grants`, { userId: s.member.user.id, permissions: ['ask'] }));
  assert.equal((await s.owner.request('DELETE', `/api/workspaces/${s.team.id}/members/${encodeURIComponent(s.member.user.id)}`)).status, 204);
  for (const session of [s.session, other]) {
    await denied(await s.member.request('GET', `/api/sessions/${session.id}`), 404, 'not_found');
    await denied(await s.member.request('GET', `/api/sessions/${session.id}/view`), 404, 'not_found');
  }
  assert.deepEqual(await json(await s.member.request('GET', '/api/sessions')), { sessions: [] });
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM session_grants WHERE user_id = ?').get(s.member.user.id)!.n, 0);
  await addMember(s.owner, s.team.id, s.member);
  listed = await json<{ sessions: SessionRecord[] }>(await s.member.request('GET', '/api/sessions'));
  assert.deepEqual(listed.sessions.map(session => [session.id, session.permissions]).sort(), [[s.session.id, ['read']], [other.id, ['read']]].sort());
});

for (const transport of ['view', 'events'] as const) {
  test(`membership revocation suppresses an in-flight workspace ${transport} response`, async t => {
    const f = await fixture(t); const s = await privateHostSession(f);
    const began = Promise.withResolvers<void>(); const release = Promise.withResolvers<void>();
    t.after(() => release.resolve());
    if (transport === 'events') t.mock.timers.enable({ apis: ['setTimeout'] });
    let polls = 0;
    const requests = rpcHub(f, s.connector, async envelope => {
      assert.equal(envelope.request.ticket.action, 'view');
      if (transport === 'events' && ++polls === 1) {
        return Response.json({ view: { ...s.view, entries: [{ id: 'first', kind: 'message', role: 'assistant', text: 'authorized-before-revocation' }] } });
      }
      began.resolve();
      await release.promise;
      return Response.json({ view: { ...s.view, entries: [{ id: 'late', kind: 'message', role: 'assistant', text: 'revoked-must-not-leak' }] } });
    });
    const pending = Promise.resolve(s.member.request('GET', `/api/sessions/${s.session.id}/${transport}`));
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let body = '';
    if (transport === 'events') {
      const response = await pending;
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
      reader = response.body!.getReader();
      t.after(() => reader!.cancel());
      const first = await reader.read();
      assert.equal(first.done, false);
      body = new TextDecoder().decode(first.value);
      assert.ok(body.includes('authorized-before-revocation'));
      await new Promise<void>(resolve => setImmediate(resolve));
      t.mock.timers.tick(1000);
    }
    await began.promise;
    assert.equal((await s.owner.request('DELETE', `/api/workspaces/${s.team.id}/members/${encodeURIComponent(s.member.user.id)}`)).status, 204);
    release.resolve();
    const response = await pending;
    if (transport === 'view') {
      assert.ok(!(await response.clone().text()).includes('revoked-must-not-leak'));
      await denied(response, 403, 'permission_revoked');
    } else {
      while (true) {
        const chunk = await reader!.read();
        if (chunk.done) break;
        body += new TextDecoder().decode(chunk.value);
      }
      assert.equal((body.match(/event: view/g) ?? []).length, 1);
      assert.ok(!body.includes('revoked-must-not-leak'));
      assert.ok(!body.includes('error'));
    }
    assert.equal(requests.length, transport === 'events' ? 2 : 1);
    await denied(await s.member.request('GET', `/api/sessions/${s.session.id}`), 404, 'not_found');
    assert.deepEqual(await json(await s.member.request('GET', '/api/sessions')), { sessions: [] });
  });
}

test('opt-in sharing admits a teammate runtime; unshare blocks foreign sessions but preserves workspace views of the owner session; revoke blocks all runtimes', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const input = { workspaceId: s.team.id, modelId: s.model.id, trustedConnectorId: s.connector.connectorId };
  await denied(await s.member.request('POST', '/api/sessions', input), 404, 'not_found');
  assert.equal(s.hub.requests.length, 1);
  const sharePath = `/api/connectors/${s.connector.connectorId}/shares/${s.team.id}`;
  await json(await s.owner.request('PUT', sharePath));
  assert.deepEqual((await json<{ models: ModelDefinition[] }>(await s.member.request('GET', `/api/workspaces/${s.team.id}/models`))).models, [s.model]);
  const { session: foreign } = await json<{ session: SessionRecord }>(await s.member.request('POST', '/api/sessions', input), 201);
  assert.equal(foreign.status, 'ready');
  assert.equal(foreign.ownerId, s.member.user.id);
  assert.equal(foreign.connectorOwnerId, s.owner.user.id);
  const foreignBinding = JSON.parse(s.hub.requests[1].request.body) as RunnerBinding;
  assert.equal(foreignBinding.owner.id, s.member.user.id);
  const requests = rpcHub(f, s.connector, envelope => {
    const own = envelope.request.ticket.sessionId === s.session.id;
    return Response.json({ view: own ? s.view : { ...s.view, sessionId: foreign.id, owner: { ...s.view.owner, id: s.member.user.id } } });
  });
  await json(await s.member.request('GET', `/api/sessions/${foreign.id}/view`));
  await json(await s.member.request('GET', `/api/sessions/${s.session.id}/view`));
  const viewable = async (id: string) => (await json<{ session: SessionRecord }>(await s.member.request('GET', `/api/sessions/${id}`))).session.viewable;
  assert.equal(await viewable(foreign.id), true);
  assert.equal((await s.owner.request('DELETE', sharePath)).status, 204);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_shares').get()!.n, 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_workspaces WHERE connector_id = ? AND workspace_id = ?').get(s.connector.connectorId, s.team.id)!.n, 1);
  assert.equal(f.sqlite.prepare('SELECT available FROM models WHERE id = ?').get(s.model.id)!.available, 1);
  assert.deepEqual(await json(await s.member.request('GET', `/api/workspaces/${s.team.id}/models`)), { models: [] });
  assert.deepEqual(await json(await s.member.request('GET', `/api/workspaces/${s.team.id}/connectors`)), { connectors: [] });
  assert.deepEqual((await json<{ models: ModelDefinition[] }>(await s.owner.request('GET', `/api/workspaces/${s.team.id}/models`))).models, [s.model]);
  const beforeDenied = requests.length;
  await denied(await s.member.request('GET', `/api/sessions/${foreign.id}/view`), 403, 'connector_unavailable');
  assert.equal(await viewable(foreign.id), false);
  assert.equal(await viewable(s.session.id), true);
  await denied(await self(f, s.connector, 'authorize', authorization(foreign)), 403, 'connector_unavailable');
  await denied(await s.member.request('POST', '/api/sessions', input), 404, 'not_found');
  assert.equal(requests.length, beforeDenied);
  assert.deepEqual((await json<{ view: SessionView }>(await s.member.request('GET', `/api/sessions/${s.session.id}/view`))).view, s.view);
  assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', authorization(s.session)))).allowed, true);
  assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', { ...authorization(s.session, s.member.user.id), permission: 'read' }))).allowed, true);
  assert.equal((await json<{ allowed: boolean }>(await self(f, s.connector, 'authorize', authorization(s.session, s.member.user.id)))).allowed, false);
  delete f.env.CONNECTOR_HUB;
  assert.equal((await s.owner.request('DELETE', `/api/connectors/${s.connector.connectorId}`)).status, 204);
  rpcHub(f, s.connector, () => { assert.fail('Revoked connector must not receive a runtime request'); });
  for (const session of [s.session, foreign]) {
    for (const actor of [s.owner, s.member]) {
      await denied(await actor.request('GET', `/api/sessions/${session.id}/view`), 403, 'connector_unavailable');
    }
    await denied(await self(f, s.connector, 'authorize', authorization(session)), 401, 'connector_authentication_required');
  }
  await denied(await s.owner.request('POST', '/api/sessions', s.input), 404, 'not_found');
  assert.deepEqual(await json(await s.owner.request('GET', `/api/workspaces/${s.team.id}/models`)), { models: [] });
  assert.deepEqual(await json(await s.owner.request('GET', `/api/workspaces/${s.team.id}/connectors`)), { connectors: [] });
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n, 2);
});

test('workspace session listing stays query-bounded with sixty implicit readers and still filters owner-membership policy', async t => {
  const f = await fixture(t); const s = await privateHostSession(f);
  const clone = f.sqlite.prepare(`INSERT INTO sessions
    (id,workspace_id,owner_id,agent_version_id,title,policy_version,status,created_at,connector_id,connector_owner_id,repositories_json,visibility)
    SELECT ?,workspace_id,?,agent_version_id,title,policy_version,status,created_at,connector_id,connector_owner_id,repositories_json,?
    FROM sessions WHERE id = ?`);
  const workspaceIds = [s.session.id];
  for (let index = 1; index < 60; index++) {
    const id = `workspace-listed-${index}`;
    clone.run(id, s.owner.user.id, 'workspace', s.session.id);
    workspaceIds.push(id);
  }
  clone.run('granted', s.owner.user.id, 'workspace', s.session.id);
  clone.run('removed-owner', s.outsider.user.id, 'workspace', s.session.id);
  await json(await s.owner.request('POST', '/api/sessions/granted/grants', {
    userId: s.member.user.id, permissions: ['ask'],
  }));
  const before = f.queryCount();
  const { sessions } = await json<{ sessions: SessionRecord[] }>(await s.member.request('GET', '/api/sessions'));
  const queries = f.queryCount() - before;
  assert.ok(queries > 0 && queries <= 4, `Listing sixty workspace sessions must not perform per-session authorization queries (one more lists the private sessions computers forward); used ${queries}`);
  assert.deepEqual(sessions.map(session => session.id).sort(), [...workspaceIds, 'granted'].sort());
  for (const session of sessions) {
    assert.deepEqual(session.permissions, session.id === 'granted' ? ['read', 'ask'] : ['read']);
  }
  assert.equal(s.hub.requests.length, 1, 'Listing must not dispatch runtime work');
});

for (const mutation of ['demoted', 'suspended'] as const) {
  test(`a workspace admin's changes to another member's session are refused once they are ${mutation} after admission`, async t => {
    const f = await fixture(t); const s = await sharedSession(f);
    const path = `/api/sessions/${s.session.id}`;
    const manager = await f.client(`manager-${mutation}`);
    const operations = [
      { name: 'archive', sql: 'UPDATE sessions SET archived_status = status', action: 'session.archived', send: () => manager.request('POST', `${path}/archive`) },
      { name: 'unarchive', sql: 'UPDATE sessions SET status = COALESCE', action: 'session.unarchived', send: () => manager.request('POST', `${path}/unarchive`) },
      { name: 'rename', sql: 'UPDATE sessions SET title =', action: 'session.renamed', send: () => manager.request('PATCH', path, { title: 'Renamed' }) },
      { name: 'tool output', sql: 'UPDATE sessions SET tool_output =', action: 'session.tool_output.updated', send: () => manager.request('PATCH', path, { toolOutput: 'brief' }) },
    ];
    for (const operation of operations) {
      f.sqlite.prepare("UPDATE users SET suspended_at = NULL WHERE id = ?").run(manager.user.id);
      await json(await s.admin.request('POST', `/api/workspaces/${s.team.id}/members`, { userId: manager.user.id, role: 'admin' }));
      if (operation.name === 'unarchive') await json(await s.creator.request('POST', `${path}/archive`));
      const before = f.sqlite.prepare('SELECT * FROM sessions WHERE id = ?').get(s.session.id)!;
      let changed = false;
      f.setBeforeQuery(sql => {
        if (changed || !sql.startsWith(operation.sql)) return;
        changed = true;
        if (mutation === 'demoted') f.sqlite.prepare("UPDATE workspace_members SET role = 'member' WHERE workspace_id = ? AND user_id = ?").run(s.team.id, manager.user.id);
        else f.sqlite.prepare('UPDATE users SET suspended_at = ? WHERE id = ?').run(new Date().toISOString(), manager.user.id);
      });
      await denied(await operation.send(), 409, 'policy_changed');
      f.setBeforeQuery();
      assert.equal(changed, true, `The ${mutation} change must land after admission and before the conditional ${operation.name}`);
      assert.deepEqual({ ...f.sqlite.prepare('SELECT * FROM sessions WHERE id = ?').get(s.session.id)! }, { ...before }, operation.name);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM audit WHERE session_id = ? AND action = ? AND actor_id = ?')
        .get(s.session.id, operation.action, manager.user.id)!.n, 0, operation.name);
      if (operation.name === 'unarchive') await json(await s.creator.request('POST', `${path}/unarchive`));
    }
    assert.equal(s.hub.requests.length, 1);
  });
}

test('the session list shows each person their own latest three side asks under the session, previewed with secrets hidden', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const collaborator = await f.client('collaborator');
  await json(await s.admin.request('POST', `/api/workspaces/${s.team.id}/members`, { userId: collaborator.user.id, role: 'collaborator' }));
  let next = 10;
  const conversations = new Map<string, string>();
  rpcHub(f, s.connector, envelope => {
    const { requestId } = JSON.parse(envelope.request.body) as { requestId: string };
    if (!conversations.has(requestId)) conversations.set(requestId, String(envelope.request.ticket.action === 'ask' ? next++ : 0));
    return Response.json({ submissionId: `submission-${requestId}`, conversationId: conversations.get(requestId), status: 'queued' }, { status: 202 });
  });
  const path = `/api/sessions/${s.session.id}`;
  const listed = async (client: typeof collaborator) => (await json<{ sessions: SessionRecord[] }>(await client.request('GET', '/api/sessions'))).sessions
    .find(item => item.id === s.session.id)?.sideAsks;
  assert.equal(await listed(s.creator), undefined, 'nothing asked, nothing listed');
  const token = `ghp_${'A1b2C3d4'.repeat(5).slice(0, 36)}`;
  const asks = ['\n\n  Why does   the login test fail?\nDetails follow.', `Try with ${token} please`, 'x'.repeat(300), 'The latest one'];
  for (const [index, content] of asks.entries()) {
    await json(await s.creator.request('POST', `${path}/ask`, { content, requestId: `ask-${index}` }), 202);
    f.sqlite.prepare('UPDATE side_asks SET created_at = ? WHERE conversation_id = ?').run(`2026-01-01T00:00:0${index}Z`, String(10 + index));
  }
  await json(await s.creator.request('POST', `${path}/submit`, { content: 'A shared message', requestId: 'shared' }), 202);
  const mine = await listed(s.creator);
  assert.deepEqual(mine?.map(ask => ask.conversationId), ['13', '12', '11'], 'the latest three, newest first; shared messages are no side asks');
  assert.equal(mine![0]!.preview, 'The latest one');
  assert.equal(mine![1]!.preview, `${'x'.repeat(119)}\u2026`);
  assert.ok(!mine![2]!.preview.includes(token) && mine![2]!.preview.startsWith('Try with '), mine![2]!.preview);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM side_asks WHERE session_id = ?').get(s.session.id)!.n, 3, 'only what is listed is kept');
  await json(await s.creator.request('POST', `${path}/ask`, { content: 'The latest one', requestId: 'ask-3' }), 202);
  assert.deepEqual((await listed(s.creator))?.map(ask => [ask.conversationId, ask.createdAt]),
    [['13', '2026-01-01T00:00:03Z'], ['12', '2026-01-01T00:00:02Z'], ['11', '2026-01-01T00:00:01Z']], 'a retried side ask is listed once, as it was');

  const insert = f.sqlite.prepare('INSERT INTO side_asks (session_id, actor_id, conversation_id, preview, created_at) VALUES (?,?,?,?,?)');
  const other = f.sqlite.prepare('SELECT id FROM sessions WHERE id <> ? LIMIT 1').get(s.session.id) as { id: string } | undefined;
  assert.ok(other, 'the fixture has another session to ask in');
  for (let index = 0; index < 1100; index++) insert.run(other!.id, s.creator.user.id, `other-${index}`, 'Elsewhere', '2027-01-01T00:00:00Z');
  assert.deepEqual((await listed(s.creator))?.map(ask => ask.conversationId), ['13', '12', '11'], 'newer side asks elsewhere never crowd these out');

  assert.equal(await listed(collaborator), undefined, "someone else's side asks aren't listed for them");
  await json(await collaborator.request('POST', `${path}/ask`, { content: 'Mine', requestId: 'collaborator-ask' }), 202);
  assert.deepEqual((await listed(collaborator))?.map(ask => ask.preview), ['Mine']);
  assert.equal((await s.admin.request('DELETE', `/api/workspaces/${s.team.id}/members/${encodeURIComponent(collaborator.user.id)}`)).status, 204);
  assert.equal(await listed(collaborator), undefined, 'a session they may no longer see lists nothing');
});

test('a side ask is previewed by its first line, cut to 120 characters, or by its images', () => {
  assert.equal(sideAskPreview('  first   line \nsecond', 0), 'first line');
  assert.equal(sideAskPreview('', 2), '2 images');
  assert.equal(sideAskPreview('\n', 1), 'An image');
  assert.equal(sideAskPreview(undefined, 0), 'Side ask');
  assert.equal(sideAskPreview('y'.repeat(120), 0), 'y'.repeat(120));
  assert.equal(sideAskPreview(`${'z'.repeat(118)}\u{1F600}\u{1F600}\u{1F600}`, 0), `${'z'.repeat(118)}\u{1F600}\u2026`, 'cut by character, never inside one');
});

test('a collaborator sends a message to a workspace-visible session it does not own; a viewer cannot, whatever its grant', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const collaborator = await f.client('collaborator'); const viewer = await f.client('viewer');
  for (const [client, role] of [[collaborator, 'collaborator'], [viewer, 'viewer']] as const) {
    await json(await s.admin.request('POST', `/api/workspaces/${s.team.id}/members`, { userId: client.user.id, role }));
  }
  const receipt = { submissionId: 'submission', conversationId: 'conversation', status: 'queued' };
  const requests = rpcHub(f, s.connector, envelope => {
    assert.ok(['submit', 'ask'].includes(envelope.request.ticket.action));
    assert.equal(envelope.request.ticket.actorId, collaborator.user.id);
    return Response.json(receipt, { status: 202 });
  });
  const path = `/api/sessions/${s.session.id}`;
  const { session } = await json<{ session: SessionRecord }>(await collaborator.request('GET', path));
  assert.deepEqual(session.permissions, ['read', 'ask', 'write']);
  assert.deepEqual(await json(await collaborator.request('POST', `${path}/submit`, { content: 'From a collaborator', requestId: 'collaborator-write' }), 202), receipt);
  const admission = f.sqlite.prepare('SELECT * FROM run_admissions WHERE session_id = ? AND actor_id = ?').get(s.session.id, collaborator.user.id)!;
  assert.equal(admission.mode, 'write');
  assert.equal(admission.request_id, 'collaborator-write');
  assert.deepEqual(await json(await collaborator.request('POST', `${path}/ask`, { content: 'A side question', requestId: 'collaborator-ask' }), 202), receipt);
  assert.equal(requests.length, 2);

  f.sqlite.prepare('INSERT INTO session_grants (session_id,user_id,permissions_json,created_at) VALUES (?,?,?,?)')
    .run(s.session.id, viewer.user.id, JSON.stringify(['read', 'ask', 'write']), new Date().toISOString());
  assert.deepEqual((await json<{ session: SessionRecord }>(await viewer.request('GET', path))).session.permissions, ['read']);
  const { grants } = await json<{ grants: { userId: string; permissions: string[] }[] }>(await s.creator.request('GET', `${path}/grants`));
  assert.deepEqual(grants.find(grant => grant.userId === viewer.user.id)?.permissions, ['read']);
  for (const mode of ['submit', 'ask']) {
    await denied(await viewer.request('POST', `${path}/${mode}`, { content: 'From a viewer', requestId: `viewer-${mode}` }), 403, 'forbidden');
  }
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM run_admissions WHERE actor_id = ?').get(viewer.user.id)!.n, 0);
  assert.equal(requests.length, 2);

  await json(await s.admin.request('POST', `/api/workspaces/${s.team.id}/members`, { userId: collaborator.user.id, role: 'member' }));
  await denied(await collaborator.request('POST', `${path}/submit`, { content: 'After demotion', requestId: 'demoted-write' }), 403, 'forbidden');
  assert.equal(requests.length, 2);
});

function autoAdmission(f: Fixture, sessionId: string, actorId: string, access: string | null = 'auto', autoMerge = false, expiresAt = Math.floor(Date.now() / 1000) + 600) {
  const id = token();
  f.sqlite.prepare(`INSERT INTO run_admissions (id,session_id,actor_id,mode,request_id,content_hash,expires_at,created_at,access,auto_merge) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(id, sessionId, actorId, 'write', `request-${id}`, 'h'.repeat(43), expiresAt, new Date().toISOString(), access, autoMerge ? 1 : 0);
  return id;
}

test('a merge runs for any message that may act, whatever its app asks, and never for a Read-only one', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'github_merge']);
  const receipt = { submissionId: 'submission', conversationId: 'conversation', status: 'queued' };
  const requests = rpcHub(f, s.connector, () => Response.json(receipt, { status: 202 }));
  const path = `/api/sessions/${s.session.id}`;
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, chatOptions: true } }));
  const send = async (requestId: string, options: Record<string, unknown>) => {
    await json(await s.creator.request('POST', `${path}/submit`, { content: 'Hi', requestId, options }), 202);
    return String(f.sqlite.prepare('SELECT id FROM run_admissions WHERE request_id = ?').get(requestId)!.id);
  };
  const acting = await send('acting', { access: 'auto', autoMerge: true });
  assert.equal(Object.hasOwn(JSON.parse(requests.at(-1)!.request.body), 'options'), false, 'auto-merge is no longer a choice');
  const reading = await send('reading', { access: 'read' });
  await denied(await s.creator.request('POST', `${path}/submit`, { content: 'Hi', requestId: 'not-boolean', options: { autoMerge: 'yes' } }), 400, 'invalid_options');

  const calls = mergeFetch(t, () => Response.json({ merged: true, sha: mergedSha }));
  const merge = (approvalId: string, admissionId: string) => ({ sessionId: s.session.id, actorId: s.creator.user.id, approvalId, admissionId,
    repository: 'owner/repo', pull: 5, sha: headSha, method: 'squash' });
  await denied(await self(f, s.connector, 'github/merge', merge('tool-read', reading)), 403, 'automatic_github_not_admitted');
  assert.deepEqual(calls, []);
  assert.deepEqual(await json(await self(f, s.connector, 'github/merge', merge('tool-merge', acting))), { sha: mergedSha, url: 'https://github.com/owner/repo/pull/5' });
  assert.deepEqual(calls, ['GET https://api.github.com/repos/owner/repo', 'PUT https://api.github.com/repos/owner/repo/pulls/5/merge']);
});

test('a message that may act posts GitHub comments, once per tool call and only for its own sender', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'github_comment']); const fetch = githubFetch(t);
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.admin.user.id, permissions: ['write', 'approve'] }));
  const owner = s.creator.user.id;
  const comment = (approvalId: string, admissionId: string, actorId = owner) => ({ sessionId: s.session.id, actorId, approvalId, admissionId,
    repository: 'owner/repo', issue: 3, body: 'Exactly approved text' });
  const auto = autoAdmission(f, s.session.id, owner);
  await denied(await self(f, s.connector, 'github/comment', comment('manual-id', auto)), 400, 'invalid_input');
  await denied(await self(f, s.connector, 'github/comment', { ...comment('tool-both', auto), capability: token() }), 410, 'approvals_removed');
  await denied(await self(f, s.connector, 'github/comment', comment('tool-reading', autoAdmission(f, s.session.id, owner, 'read'))), 403, 'automatic_github_not_admitted');
  await denied(await self(f, s.connector, 'github/comment', comment('tool-expired', autoAdmission(f, s.session.id, owner, 'auto', false, Math.floor(Date.now() / 1000) - 1))), 403, 'automatic_github_not_admitted');
  await denied(await self(f, s.connector, 'github/comment', comment('tool-borrowed', auto, s.admin.user.id)), 403, 'automatic_github_not_admitted');
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM automatic_github_effects').get()!.n, 0);

  assert.deepEqual(await json(await self(f, s.connector, 'github/comment', comment('tool-comment', auto))), { id: 99, url: 'https://github.com/owner/repo/issues/3#issuecomment-99' });
  assert.equal(fetch.mock.callCount(), 1);
  await denied(await self(f, s.connector, 'github/comment', comment('tool-comment', auto)), 409, 'capability_consumed');
  assert.equal(fetch.mock.callCount(), 1);
  const attempt = f.sqlite.prepare(`SELECT detail_json FROM audit WHERE action = 'github.comment.attempted'`).get()!;
  assert.equal(JSON.parse(String(attempt.detail_json)).automatic, true);
  assert.ok(!String(attempt.detail_json).includes(auto), 'the admission is never audited');

  for (let index = 0; index < 19; index++) await json(await self(f, s.connector, 'github/comment', comment(`tool-more-${index}`, auto)));
  await denied(await self(f, s.connector, 'github/comment', comment('tool-over', auto)), 429, 'automatic_github_limit');
  assert.equal(fetch.mock.callCount(), 20);
  await json(await self(f, s.connector, 'github/comment', comment('tool-teammate', autoAdmission(f, s.session.id, s.admin.user.id), s.admin.user.id)));
  assert.equal(fetch.mock.callCount(), 21, 'another member who may write posts for their own message, as the owner');
});

test('past its hour, a message acts on GitHub while its run is still going, and stops once it ends, a later message comes, a side ask runs after it or 8 hours pass', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'github_comment']); const fetch = githubFetch(t);
  const owner = s.creator.user.id; const nowSeconds = Math.floor(Date.now() / 1000);
  const comment = (approvalId: string, admissionId: string) => ({ sessionId: s.session.id, actorId: owner, approvalId, admissionId,
    repository: 'owner/repo', issue: 3, body: 'Exactly approved text' });
  const activity = async (value: string) => json(await self(f, s.connector, 'activity', { sessionId: s.session.id, activity: value }));
  const seed = (sentAgo: number, createdAt: string) => {
    const id = token();
    f.sqlite.prepare(`INSERT INTO run_admissions (id,session_id,actor_id,mode,request_id,content_hash,expires_at,created_at,access,auto_merge) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(id, s.session.id, owner, 'write', `request-${id}`, 'h'.repeat(43), nowSeconds - sentAgo + 3600, createdAt, 'auto', 0);
    return id;
  };
  const long = seed(90 * 60, new Date(Date.now() - 90 * 60_000).toISOString());

  await denied(await self(f, s.connector, 'github/comment', comment('tool-unreported', long)), 403, 'automatic_github_not_admitted');
  await activity('working');
  await json(await self(f, s.connector, 'github/comment', comment('tool-working', long)));
  await activity('waiting');
  await json(await self(f, s.connector, 'github/comment', comment('tool-waiting', long)));
  assert.equal(fetch.mock.callCount(), 2);

  const ancient = seed(9 * 3600, new Date(Date.now() - 60_000).toISOString());
  await denied(await self(f, s.connector, 'github/comment', comment('tool-ancient', ancient)), 403, 'automatic_github_not_admitted');

  const renewed = seed(90 * 60, new Date(Date.now() - 30_000).toISOString());
  await json(await self(f, s.connector, 'github/comment', comment('tool-renewed', renewed)));
  const sameInstant = new Date(Date.now() - 20_000).toISOString();
  const [first, second] = [seed(90 * 60, sameInstant), seed(90 * 60, sameInstant)].sort();
  await denied(await self(f, s.connector, 'github/comment', comment('tool-superseded', renewed)), 403, 'automatic_github_not_admitted');
  await denied(await self(f, s.connector, 'github/comment', comment('tool-tied', first)), 403, 'automatic_github_not_admitted');
  await json(await self(f, s.connector, 'github/comment', comment('tool-latest', second)));
  assert.equal(fetch.mock.callCount(), 4);

  await activity('done');
  await denied(await self(f, s.connector, 'github/comment', comment('tool-done', second)), 403, 'automatic_github_not_admitted');
  await activity('working');
  await denied(await self(f, s.connector, 'github/comment', comment('tool-side-ask', second)), 403, 'automatic_github_not_admitted');
  assert.equal(fetch.mock.callCount(), 4);

  const next = seed(61 * 60, new Date(Date.now() + 1000).toISOString());
  await json(await self(f, s.connector, 'github/comment', comment('tool-next-run', next)));
  assert.equal(fetch.mock.callCount(), 5);
});


test('host owners add admins who manage sharing and host command grants, and grants decide host command authority', async t => {
  const f = await fixture(t); const s = await sharedSession(f); const outsider = await f.client('outsider');
  const host = s.host; const creator = s.creator; const id = s.connector.connectorId;
  const admins = `/api/connectors/${id}/admins`; const grants = `/api/connectors/${id}/host-grants/${s.team.id}`;
  for (const userId of [host.user.id, s.admin.user.id]) {
    await json(await creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId, permissions: ['read', 'approve'] }));
  }
  const authority = async (actorId: string) => {
    const result = await json<{ allowed: boolean; hostCommands?: string }>(await self(f, s.connector, 'authorize', { ...authorization(s.session, actorId), permission: 'read', host: true }));
    assert.equal(result.allowed, true);
    return result.hostCommands;
  };
  assert.equal(await authority(creator.user.id), undefined);
  assert.equal(await authority(host.user.id), 'auto');
  assert.equal(Object.hasOwn(await json(await self(f, s.connector, 'authorize', authorization(s.session))), 'hostCommands'), false);

  await denied(await creator.request('PUT', `${admins}/${creator.user.id}`), 404, 'not_found');
  await denied(await host.request('PUT', `${admins}/${outsider.user.id}`), 409, 'admin_unavailable');
  await denied(await host.request('PUT', `${admins}/${host.user.id}`), 400, 'invalid_admin');
  const viewer = await f.client('viewer');
  await json(await s.admin.request('POST', `/api/workspaces/${s.team.id}/members`, { userId: viewer.user.id, role: 'viewer' }));
  await denied(await host.request('PUT', `${admins}/${viewer.user.id}`), 409, 'admin_unavailable');
  const added = await json<{ admins: { userId: string }[] }>(await host.request('PUT', `${admins}/${creator.user.id}`));
  assert.deepEqual(added.admins.map(admin => admin.userId), [creator.user.id]);
  const listed = (await json<{ connectors: ConnectorInfo[] }>(await creator.request('GET', '/api/connectors'))).connectors;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].role, 'admin');
  assert.deepEqual(listed[0].admins?.map(admin => admin.userId), [creator.user.id]);
  await denied(await creator.request('PUT', `${admins}/${s.admin.user.id}`), 403, 'host_owner_required');
  await denied(await creator.request('DELETE', `/api/connectors/${id}`), 404, 'not_found');
  await denied(await creator.request('DELETE', `/api/connectors/${id}/permanent`), 404, 'not_found');

  for (const level of ['root', 'approve']) await denied(await creator.request('PUT', grants, { level }), 400, 'invalid_grant');
  await denied(await creator.request('PUT', grants, { level: 'auto', userId: host.user.id }), 400, 'invalid_grant');
  await denied(await creator.request('PUT', grants, { level: 'auto', expiresAt: new Date(Date.now() - 1000).toISOString() }), 400, 'invalid_expiry');
  await denied(await outsider.request('PUT', grants, { level: 'auto' }), 404, 'not_found');
  await json(await creator.request('PUT', grants, { level: 'auto', userId: creator.user.id }));
  await json(await host.request('PUT', grants, { level: 'auto' }));
  assert.equal(await authority(creator.user.id), 'auto');
  assert.equal(await authority(s.admin.user.id), 'auto');
  const own = (await json<{ connectors: ConnectorInfo[] }>(await creator.request('GET', `/api/workspaces/${s.team.id}/connectors`))).connectors;
  assert.equal(own[0].hostCommandAccess, 'auto');
  const audits = f.sqlite.prepare(`SELECT action FROM audit WHERE action LIKE 'host.grant.%' OR action LIKE 'connector.admin.%' ORDER BY created_at, rowid`).all().map(row => row.action);
  assert.deepEqual(audits, ['connector.admin.added', 'host.grant.set', 'host.grant.set']);

  const other = await workspace(host);
  f.sqlite.prepare(`INSERT INTO workspace_repositories (id, workspace_id, repository_id, full_name, ref, private, created_at) VALUES (?,?,?,?,?,?,?)`)
    .run('other-repository', other.id, '8', 'owner/other', 'main', 1, new Date().toISOString());
  await json(await host.request('PUT', `/api/connectors/${id}/shares/${other.id}`));
  await json(await host.request('PUT', `/api/connectors/${id}/host-grants/${other.id}`, { level: 'auto' }));
  await denied(await creator.request('DELETE', `/api/connectors/${id}/shares/${other.id}`), 404, 'not_found');
  await denied(await creator.request('DELETE', `/api/connectors/${id}/host-grants/${other.id}`), 404, 'not_found');
  await denied(await creator.request('PUT', `/api/connectors/${id}/host-grants/${other.id}`, { level: 'auto' }), 404, 'not_found');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_shares WHERE workspace_id = ?').get(other.id)!.n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_host_grants WHERE workspace_id = ?').get(other.id)!.n, 1);
  const shown = await json<{ hostGrants: { workspaceId: string }[] }>(await creator.request('PUT', grants, { level: 'auto', userId: creator.user.id }));
  assert.deepEqual([...new Set(shown.hostGrants.map(grant => grant.workspaceId))], [s.team.id], 'an admin sees only grants of their own workspaces');
  const asAdmin = (await json<{ connectors: ConnectorInfo[] }>(await creator.request('GET', '/api/connectors'))).connectors[0];
  assert.ok(!asAdmin.workspaceIds.includes(other.id) && !asAdmin.hostGrants?.some(grant => grant.workspaceId === other.id));
  const asOwner = (await json<{ connectors: ConnectorInfo[] }>(await host.request('GET', '/api/connectors'))).connectors[0];
  assert.ok(asOwner.workspaceIds.includes(other.id) && asOwner.hostGrants?.some(grant => grant.workspaceId === other.id));

  f.sqlite.prepare('UPDATE connector_host_grants SET expires_at = ? WHERE user_id = ?').run(Math.floor(Date.now() / 1000) - 1, creator.user.id);
  assert.equal(await authority(creator.user.id), 'auto');
  assert.equal((await creator.request('DELETE', grants)).status, 204);
  assert.equal(await authority(s.admin.user.id), undefined);

  await json(await creator.request('PUT', grants, { level: 'auto', userId: s.admin.user.id }));
  assert.equal((await creator.request('DELETE', `/api/connectors/${id}/shares/${s.team.id}`)).status, 204);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_host_grants WHERE workspace_id = ?').get(s.team.id)!.n, 0);
  await denied(await creator.request('PUT', grants, { level: 'auto' }), 409, 'grant_unavailable');
  assert.equal((await creator.request('DELETE', `${admins}/${creator.user.id}`)).status, 204);
  await denied(await creator.request('PUT', `/api/connectors/${id}/shares/${s.team.id}`), 404, 'not_found');
});

test('host owners and admins configure how the host runs sessions, and only the owner decides whose credentials it uses', async t => {
  const f = await fixture(t); const s = await sharedHost(f); const outsider = await f.client('outsider');
  const { host, creator } = s; const id = s.connector.connectorId; const path = `/api/connectors/${id}/config`;
  const defaults = { commandTimeoutSeconds: 3600, gpu: false, gitCredentials: false, repositoryCache: 'off', hostSessions: false, compaction: {}, builtinExtensions: ['pi:tool-search'], requiredExtensions: [], browser: { source: 'auto' }, serviceLifetimeSeconds: 14400, tunnel: { source: 'auto' }, fakeIpTunnels: false, buildCaches: 'off', buildCacheGiB: 20, commandTimeoutUnlimited: false, modelExtensions: [], cacheWarming: true, extensionFiles: [], ownerForgeAccess: false };
  const listed = async (client: Client) => (await json<{ connectors: ConnectorInfo[] }>(await client.request('GET', '/api/connectors'))).connectors
    .find(item => item.id === id)?.config;
  assert.deepEqual(await listed(host), defaults);
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: defaults });
  const shared = (await json<{ connectors: ConnectorInfo[] }>(await creator.request('GET', `/api/workspaces/${s.team.id}/connectors`))).connectors;
  assert.equal(shared.find(item => item.id === id)?.config, undefined);
  await denied(await creator.request('PATCH', path, defaults), 404, 'not_found');
  await denied(await outsider.request('PATCH', path, defaults), 404, 'not_found');

  for (const invalid of [{ commandTimeoutSeconds: 29 }, { commandTimeoutSeconds: 3601 }, { ...defaults, commandTimeoutSeconds: 60.5 },
    { commandTimeoutSeconds: '60' }, { gpu: 'yes' }, { ...defaults, gitCredentials: 1 }, { repositoryCache: 'shared' },
    { hostSessions: 1 }, { fakeIpTunnels: 'yes' }, { ...defaults, unknown: true }, { unknown: true }, {}, []]) {
    await denied(await host.request('PATCH', path, invalid), 400, 'invalid_host_config');
  }
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_configs').get()!.n, 0);
  const owned = { commandTimeoutSeconds: 600, gpu: true, gitCredentials: true, repositoryCache: 'owner', hostSessions: true, compaction: {}, builtinExtensions: [], requiredExtensions: [], browser: { source: 'auto' }, serviceLifetimeSeconds: 14400, tunnel: { source: 'auto' }, fakeIpTunnels: false, buildCaches: 'off', buildCacheGiB: 20, commandTimeoutUnlimited: false, modelExtensions: [], cacheWarming: true, extensionFiles: [], ownerForgeAccess: false };
  assert.deepEqual(await json(await host.request('PATCH', path, owned)), { config: owned });
  assert.deepEqual(await listed(host), owned);
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: owned });
  await denied(await self(f, s.connector, 'config', {}, null), 401, 'stale_connection');

  await json(await host.request('PUT', `/api/connectors/${id}/admins/${creator.user.id}`));
  assert.deepEqual(await listed(creator), owned);
  await denied(await creator.request('PATCH', path, { gitCredentials: false }), 403, 'host_owner_required');
  await denied(await creator.request('PATCH', path, { ...owned, repositoryCache: 'host' }), 403, 'host_owner_required');
  await denied(await creator.request('PATCH', path, { commandTimeoutSeconds: 60, hostSessions: false }), 403, 'host_owner_required');
  const tuned = { ...owned, commandTimeoutSeconds: 3600, gpu: false };
  assert.deepEqual(await json(await creator.request('PATCH', path, { commandTimeoutSeconds: 3600, gpu: false })), { config: tuned });
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: tuned });
  const audits = f.sqlite.prepare(`SELECT actor_id, detail_json FROM audit WHERE action = 'host.config.updated' ORDER BY created_at, rowid`).all()
    .map(row => ({ actor: row.actor_id, detail: JSON.parse(String(row.detail_json)) }));
  assert.deepEqual(audits, [{ actor: host.user.id, detail: { connectorId: id, ...owned } }, { actor: creator.user.id, detail: { connectorId: id, ...tuned } }]);

  const unlimited = { ...tuned, commandTimeoutUnlimited: true };
  await denied(await creator.request('PATCH', path, { commandTimeoutUnlimited: 'yes' }), 400, 'invalid_host_config');
  assert.deepEqual(await json(await creator.request('PATCH', path, { commandTimeoutUnlimited: true })), { config: unlimited }, 'an admin lifts the time limit too');
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: unlimited }, 'the seconds stay for connectors from before No limit');
  assert.deepEqual(await json(await creator.request('PATCH', path, { commandTimeoutSeconds: 600, commandTimeoutUnlimited: false })),
    { config: { ...tuned, commandTimeoutSeconds: 600 } });

  assert.equal((await host.request('DELETE', `/api/connectors/${id}`)).status, 204);
  await denied(await host.request('PATCH', path, defaults), 409, 'connector_revoked');
});

test('a save changes only the settings it names, so what someone else saved meanwhile stays', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const { host, creator } = s; const id = s.connector.connectorId; const path = `/api/connectors/${id}/config`;
  const audits = () => f.sqlite.prepare(`SELECT COUNT(*) AS n FROM audit WHERE action = 'host.config.updated'`).get()!.n;
  await json(await host.request('PUT', `/api/connectors/${id}/admins/${creator.user.id}`));
  await json(await host.request('PATCH', path, { gitCredentials: true, repositoryCache: 'host' }));
  const both = { commandTimeoutSeconds: 120, gpu: false, gitCredentials: true, repositoryCache: 'host', hostSessions: false, compaction: {}, builtinExtensions: ['pi:tool-search'], requiredExtensions: [], browser: { source: 'auto' }, serviceLifetimeSeconds: 14400, tunnel: { source: 'auto' }, fakeIpTunnels: false, buildCaches: 'off', buildCacheGiB: 20, commandTimeoutUnlimited: false, modelExtensions: [], cacheWarming: true, extensionFiles: [], ownerForgeAccess: false };
  assert.deepEqual(await json(await creator.request('PATCH', path, { commandTimeoutSeconds: 120 })), { config: both });
  assert.deepEqual(await json(await host.request('PATCH', path, { gpu: true })), { config: { ...both, gpu: true } });
  const saved = audits();
  assert.deepEqual(await json(await creator.request('PATCH', path, { gitCredentials: true })), { config: { ...both, gpu: true } });
  assert.equal(audits(), saved);
  await denied(await creator.request('PATCH', path, { gpu: false, gitCredentials: false }), 403, 'host_owner_required');
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: { ...both, gpu: true } }, 'a refused save changes nothing');
});

test('only a host\'s owner chooses where its browser comes from; its connector reads it, and a saved one no longer valid looks for one', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const { host, creator } = s; const id = s.connector.connectorId; const path = `/api/connectors/${id}/config`;
  type Config = { config: { browser: unknown } };
  assert.deepEqual((await json<Config>(await self(f, s.connector, 'config', {}))).config.browser, { source: 'auto' }, 'found on the host by default');
  await json(await host.request('PUT', `/api/connectors/${id}/admins/${creator.user.id}`));
  const chosen = { source: 'path', path: '/usr/lib/chromium/chromium' };
  assert.deepEqual((await json<Config>(await host.request('PATCH', path, { browser: chosen }))).config.browser, chosen);
  assert.deepEqual((await json<Config>(await self(f, s.connector, 'config', {}))).config.browser, chosen);
  await denied(await creator.request('PATCH', path, { browser: { source: 'download' } }), 403, 'host_owner_required');
  assert.deepEqual((await json<Config>(await creator.request('PATCH', path, { browser: chosen, gpu: true }))).config.browser, chosen, 'naming it as it is changes nothing');
  for (const invalid of [{ source: 'path' }, { source: 'path', path: 'chromium' }, { source: 'web' }, { source: 'off', path: '/opt/chrome/chrome' }, 'download']) {
    await denied(await host.request('PATCH', path, { browser: invalid }), 400, 'invalid_host_config');
  }
  assert.deepEqual((await json<Config>(await host.request('PATCH', path, { browser: { source: 'download' } }))).config.browser, { source: 'download' });
  f.sqlite.prepare('UPDATE connector_configs SET browser_json = ? WHERE connector_id = ?').run('{"source":"somewhere"}', id);
  assert.deepEqual((await json<Config>(await self(f, s.connector, 'config', {}))).config.browser, { source: 'auto' });
});

test('only a host\'s owner trusts its local fake-IP proxy for every host, which its connector reads with the rest of its configuration', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const { host, creator } = s; const id = s.connector.connectorId; const path = `/api/connectors/${id}/config`;
  type Config = { config: { fakeIpTunnels: boolean } };
  assert.equal((await json<Config>(await self(f, s.connector, 'config', {}))).config.fakeIpTunnels, false, 'off by default');
  await json(await host.request('PUT', `/api/connectors/${id}/admins/${creator.user.id}`));
  await denied(await creator.request('PATCH', path, { fakeIpTunnels: true, buildCaches: 'off', buildCacheGiB: 20, commandTimeoutUnlimited: false }), 403, 'host_owner_required');
  assert.equal((await json<Config>(await self(f, s.connector, 'config', {}))).config.fakeIpTunnels, false, 'a refused save changes nothing');
  assert.equal((await json<Config>(await host.request('PATCH', path, { fakeIpTunnels: true, buildCaches: 'off', buildCacheGiB: 20, commandTimeoutUnlimited: false }))).config.fakeIpTunnels, true);
  assert.equal((await json<Config>(await self(f, s.connector, 'config', {}))).config.fakeIpTunnels, true);
  assert.equal(f.sqlite.prepare('SELECT fake_ip_tunnels FROM connector_configs WHERE connector_id = ?').get(id)!.fake_ip_tunnels, 1);
  assert.equal((await json<Config>(await creator.request('PATCH', path, { fakeIpTunnels: true, gpu: true }))).config.fakeIpTunnels, true, 'naming it as it is changes nothing');
  await denied(await creator.request('PATCH', path, { fakeIpTunnels: false, buildCaches: 'off', buildCacheGiB: 20, commandTimeoutUnlimited: false }), 403, 'host_owner_required');
  assert.equal((await json<Config>(await host.request('PATCH', path, { fakeIpTunnels: false, buildCaches: 'off', buildCacheGiB: 20, commandTimeoutUnlimited: false }))).config.fakeIpTunnels, false);
  assert.throws(() => f.sqlite.prepare('UPDATE connector_configs SET fake_ip_tunnels = 2 WHERE connector_id = ?').run(id), /CHECK constraint/);
});

test('an admin\'s first configuration of a host leaves the owner\'s settings at their defaults', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const id = s.connector.connectorId; const path = `/api/connectors/${id}/config`;
  await json(await s.host.request('PUT', `/api/connectors/${id}/admins/${s.creator.user.id}`));
  const config = { commandTimeoutSeconds: 120, gpu: true, gitCredentials: false, repositoryCache: 'off', hostSessions: false, compaction: {}, builtinExtensions: [], requiredExtensions: [], browser: { source: 'auto' }, serviceLifetimeSeconds: 14400, tunnel: { source: 'auto' }, fakeIpTunnels: false, buildCaches: 'off', buildCacheGiB: 20, commandTimeoutUnlimited: false, modelExtensions: [], cacheWarming: true, extensionFiles: [], ownerForgeAccess: false };
  assert.deepEqual(await json(await s.creator.request('PATCH', path, config)), { config });
  assert.deepEqual({ ...f.sqlite.prepare('SELECT git_credentials, repository_cache, host_sessions, updated_by FROM connector_configs WHERE connector_id = ?').get(id) },
    { git_credentials: 0, repository_cache: 'off', host_sessions: 0, updated_by: s.creator.user.id });
});

test('a host\'s owner and admins set its compaction token counts, which its connector reads with the rest of its configuration', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const { host, creator } = s; const id = s.connector.connectorId; const path = `/api/connectors/${id}/config`;
  const defaults = { commandTimeoutSeconds: 3600, gpu: false, gitCredentials: false, repositoryCache: 'off', hostSessions: false, builtinExtensions: ['pi:tool-search'], requiredExtensions: [], browser: { source: 'auto' }, serviceLifetimeSeconds: 14400, tunnel: { source: 'auto' }, fakeIpTunnels: false, buildCaches: 'off', buildCacheGiB: 20, commandTimeoutUnlimited: false, modelExtensions: [], cacheWarming: true, extensionFiles: [], ownerForgeAccess: false };
  for (const invalid of [{ compaction: null }, { compaction: [] }, { compaction: { reserveTokens: -1 } }, { compaction: { reserveTokens: 1.5 } },
    { compaction: { reserveTokens: 10_000_001 } }, { compaction: { enabled: false } }, { compaction: { modelOverrides: { model: { reserveTokens: 1 } } } },
    { compaction: { modelOverrides: { 'anthropic/opus': { keepRecentTokens: '1' } } } }]) {
    await denied(await host.request('PATCH', path, invalid), 400, 'invalid_host_config');
  }
  const compaction = { reserveTokens: 32_768, modelOverrides: { 'openai/gpt-5': { keepRecentTokens: 4000 }, 'anthropic/opus': { reserveTokens: 65_536, keepRecentTokens: 20_000 }, 'faux/none': {} } };
  const kept = { reserveTokens: 32_768, modelOverrides: { 'anthropic/opus': { reserveTokens: 65_536, keepRecentTokens: 20_000 }, 'openai/gpt-5': { keepRecentTokens: 4000 } } };
  assert.deepEqual(await json(await host.request('PATCH', path, { compaction })), { config: { ...defaults, compaction: kept } });
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: { ...defaults, compaction: kept } });
  assert.equal(f.sqlite.prepare('SELECT compaction_json FROM connector_configs WHERE connector_id = ?').get(id)!.compaction_json, JSON.stringify(kept));
  assert.deepEqual(await json(await host.request('PATCH', path, { commandTimeoutSeconds: 120 })), { config: { ...defaults, commandTimeoutSeconds: 120, compaction: kept } });
  await json(await host.request('PUT', `/api/connectors/${id}/admins/${creator.user.id}`));
  const many = { modelOverrides: Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`${String(index).padStart(80, 'p')}/${'m'.repeat(200)}`, { reserveTokens: 1_000_000 + index, keepRecentTokens: 9_999_999 }])) };
  const saved = await json<{ config: { compaction: { modelOverrides: Record<string, unknown> } } }>(await creator.request('PATCH', path, { compaction: many }));
  assert.equal(Object.keys(saved.config.compaction.modelOverrides).length, 200);
  assert.deepEqual(await json(await creator.request('PATCH', path, { compaction: {} })), { config: { ...defaults, commandTimeoutSeconds: 120, compaction: {} } });
  f.sqlite.prepare('UPDATE connector_configs SET compaction_json = ? WHERE connector_id = ?').run('{"reserveTokens":"lots"}', id);
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: { ...defaults, commandTimeoutSeconds: 120, compaction: {} } });
});

test('a host\'s owner and admins turn on Pi\'s built-in extensions for its sessions, which its connector reads with the rest of its configuration', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const { host, creator } = s; const id = s.connector.connectorId; const path = `/api/connectors/${id}/config`;
  const defaults = { commandTimeoutSeconds: 3600, gpu: false, gitCredentials: false, repositoryCache: 'off', hostSessions: false, compaction: {}, requiredExtensions: [], browser: { source: 'auto' }, serviceLifetimeSeconds: 14400, tunnel: { source: 'auto' }, fakeIpTunnels: false, buildCaches: 'off', buildCacheGiB: 20, commandTimeoutUnlimited: false, modelExtensions: [], cacheWarming: true, extensionFiles: [], ownerForgeAccess: false };
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: { ...defaults, builtinExtensions: ['pi:tool-search'] } }, 'tool search is on by default');
  for (const invalid of [{ builtinExtensions: null }, { builtinExtensions: 'codemode' }, { builtinExtensions: ['mcp'] }, { builtinExtensions: ['pi:codemode', 'codemode'] }, { builtinExtensions: ['piki:gh'] }]) {
    await denied(await host.request('PATCH', path, invalid), 400, 'invalid_host_config');
  }
  assert.deepEqual(await json(await host.request('PATCH', path, { builtinExtensions: ['codemode'] })), { config: { ...defaults, builtinExtensions: ['pi:codemode'] } }, 'a bare name is Pi\'s');
  assert.deepEqual(await json(await host.request('PATCH', path, { builtinExtensions: ['pi:codemode'] })), { config: { ...defaults, builtinExtensions: ['pi:codemode'] } });
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: { ...defaults, builtinExtensions: ['pi:codemode'] } });
  assert.equal(f.sqlite.prepare('SELECT builtin_extensions_json FROM connector_configs WHERE connector_id = ?').get(id)!.builtin_extensions_json, '["pi:codemode"]');
  assert.deepEqual(await json(await host.request('PATCH', path, { commandTimeoutSeconds: 120 })), { config: { ...defaults, commandTimeoutSeconds: 120, builtinExtensions: ['pi:codemode'] } });
  await denied(await creator.request('PATCH', path, { builtinExtensions: [] }), 404, 'not_found');
  await json(await host.request('PUT', `/api/connectors/${id}/admins/${creator.user.id}`));
  assert.deepEqual(await json(await creator.request('PATCH', path, { builtinExtensions: [] })), { config: { ...defaults, commandTimeoutSeconds: 120, builtinExtensions: [] } });
  f.sqlite.prepare('UPDATE connector_configs SET builtin_extensions_json = ? WHERE connector_id = ?').run('["retired","codemode"]', id);
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: { ...defaults, commandTimeoutSeconds: 120, builtinExtensions: ['pi:codemode'] } });
  f.sqlite.prepare('UPDATE connector_configs SET builtin_extensions_json = ? WHERE connector_id = ?').run('{', id);
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: { ...defaults, commandTimeoutSeconds: 120, builtinExtensions: [] } });
});

test('only a host\'s owner requires extensions of every session on it, which its connector reads with the rest of its configuration', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const { host, creator } = s; const id = s.connector.connectorId; const path = `/api/connectors/${id}/config`;
  const defaults = { commandTimeoutSeconds: 3600, gpu: false, gitCredentials: false, repositoryCache: 'off', hostSessions: false, compaction: {}, builtinExtensions: ['pi:tool-search'], browser: { source: 'auto' }, serviceLifetimeSeconds: 14400, tunnel: { source: 'auto' }, fakeIpTunnels: false, buildCaches: 'off', buildCacheGiB: 20, commandTimeoutUnlimited: false, modelExtensions: [], cacheWarming: true, extensionFiles: [], ownerForgeAccess: false };
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: { ...defaults, requiredExtensions: [] } });
  for (const invalid of [{ requiredExtensions: null }, { requiredExtensions: ['piki:prompt-audit'] }, { requiredExtensions: [{ source: 'npm:cc-safety-net' }] },
    { requiredExtensions: [{ source: './guard.ts' }] }, { requiredExtensions: [{ source: 'piki:prompt-audit', settings: { policy: 5 } }] },
    { requiredExtensions: [{ source: 'piki:no-such-extension' }] }, { requiredExtensions: [{ source: 'piki:schedule' }] }]) {
    await denied(await host.request('PATCH', path, invalid), 400, 'invalid_host_config');
  }
  const required = [{ source: 'piki:prompt-audit', settings: { model: 'anthropic/haiku', policy: 'Never read ~/clients.' } }, { source: 'npm:cc-safety-net@2.7.2', settings: {} }];
  assert.deepEqual(await json(await host.request('PATCH', path, { requiredExtensions: required })), { config: { ...defaults, requiredExtensions: required } });
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: { ...defaults, requiredExtensions: required } });
  await json(await host.request('PUT', `/api/connectors/${id}/admins/${creator.user.id}`));
  assert.deepEqual(await json(await creator.request('PATCH', path, { requiredExtensions: required, commandTimeoutSeconds: 120 })),
    { config: { ...defaults, commandTimeoutSeconds: 120, requiredExtensions: required } });
  await denied(await creator.request('PATCH', path, { requiredExtensions: [], browser: { source: 'auto' } }), 403, 'host_owner_required');
  f.sqlite.prepare('UPDATE connector_configs SET required_extensions_json = ? WHERE connector_id = ?').run(JSON.stringify([{ source: 'npm:broken' }, required[0]]), id);
  assert.deepEqual(await json(await self(f, s.connector, 'config', {})), { config: { ...defaults, commandTimeoutSeconds: 120, requiredExtensions: [required[0]] } });

  const calling = [required[0]!, { source: 'npm:cc-safety-net@2.7.2', settings: {}, allowModelCalls: true }];
  await denied(await host.request('PATCH', path, { requiredExtensions: [{ ...calling[1], allowModelCalls: 'yes' }] }), 400, 'invalid_host_config');
  await denied(await creator.request('PATCH', path, { requiredExtensions: calling }), 403, 'host_owner_required');
  assert.deepEqual((await json<{ config: { requiredExtensions: unknown[] } }>(await host.request('PATCH', path, { requiredExtensions: calling }))).config.requiredExtensions, calling);
  assert.deepEqual((await json<{ config: { requiredExtensions: unknown[] } }>(await self(f, s.connector, 'config', {}))).config.requiredExtensions,
    [required[0], { source: 'npm:cc-safety-net@2.7.2', settings: {} }], 'a connector that predates model calls never sees the key it would refuse');
  f.sqlite.prepare("UPDATE connectors SET capabilities_json = json_set(capabilities_json, '$.modelCalls', json('true')) WHERE id = ?").run(id);
  assert.deepEqual((await json<{ config: { requiredExtensions: unknown[] } }>(await self(f, s.connector, 'config', {}))).config.requiredExtensions, calling);
});

test('only a host\'s owner marks the extensions that provide its models, which no workspace setting reaches', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const { host, creator, admin } = s; const id = s.connector.connectorId; const path = `/api/connectors/${id}/config`;
  const marked = async () => (await json<{ config: { modelExtensions: string[] } }>(await self(f, s.connector, 'config', {}))).config.modelExtensions;
  const commit = '0123456789abcdef0123456789abcdef01234567';
  assert.deepEqual(await marked(), []);
  for (const invalid of [{ modelExtensions: null }, { modelExtensions: ['piki:gh'] }, { modelExtensions: ['npm:pi-provider'] }, { modelExtensions: ['local:/home/owner/provider.ts'] },
    { modelExtensions: [{ source: 'npm:pi-provider@1.0.0' }] }, { modelExtensions: ['npm:pi-provider@1.0.0', 'npm:pi-provider@1.1.0'] },
    { modelExtensions: Array.from({ length: 17 }, (_, index) => `npm:pi-provider-${index}@1.0.0`) }]) {
    await denied(await host.request('PATCH', path, invalid), 400, 'invalid_host_config');
  }
  await denied(await admin.request('PATCH', path, { modelExtensions: ['npm:pi-provider@1.0.0'] }), 404, 'not_found');
  await json(await host.request('PUT', `/api/connectors/${id}/admins/${creator.user.id}`));
  await denied(await creator.request('PATCH', path, { modelExtensions: ['npm:pi-provider@1.0.0'] }), 403, 'host_owner_required');
  await denied(await admin.request('PUT', `/api/workspaces/${s.team.id}/extensions`, { source: 'npm:pi-provider@1.0.0', modelExtensions: true }), 400, 'invalid_extension');
  await denied(await admin.request('PUT', `/api/workspaces/${s.team.id}/extensions`, { source: 'npm:pi-provider@1.0.0', provideModels: true }), 400, 'invalid_extension');
  await json(await admin.request('PUT', `/api/workspaces/${s.team.id}/extensions`, { source: 'npm:pi-provider@1.0.0', settings: { modelExtensions: 'true', 'provide-models': true } }));
  assert.deepEqual(await marked(), [], 'a workspace that uses the extension, with any settings, marks nothing');

  const chosen = ['npm:pi-provider@1.0.0', `git:https://github.com/acme/provider@${commit}`];
  assert.deepEqual((await json<{ config: { modelExtensions: string[] } }>(await host.request('PATCH', path, { modelExtensions: ['npm:pi-provider@1.0.0', `git:github.com/acme/provider.git@${commit}`] }))).config.modelExtensions, chosen);
  assert.deepEqual(await marked(), chosen);
  assert.deepEqual(JSON.parse(String(f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'host.config.updated' ORDER BY created_at DESC, rowid DESC LIMIT 1").get()!.detail_json)).modelExtensions, chosen);
  assert.deepEqual((await json<{ config: { modelExtensions: string[]; commandTimeoutSeconds: number } }>(await creator.request('PATCH', path, { modelExtensions: chosen, commandTimeoutSeconds: 90 }))).config,
    { ...(await json<{ config: Record<string, unknown> }>(await self(f, s.connector, 'config', {}))).config, commandTimeoutSeconds: 90, modelExtensions: chosen }, 'an admin may send the list back unchanged with what they may set');
  f.sqlite.prepare('UPDATE connector_configs SET model_extensions_json = ? WHERE connector_id = ?').run(JSON.stringify(['piki:gh']), id);
  assert.deepEqual(await marked(), [], 'a stored list that is no longer valid marks nothing');

  const capable = { ...manifest, capabilities: { ...manifest.capabilities, extensionModels: true } };
  await json(await self(f, s.connector, 'manifest', capable));
  const listed = await json<{ connectors: { id: string; capabilities: { extensionModels?: boolean } }[] }>(await host.request('GET', '/api/connectors'));
  assert.equal(listed.connectors.find(item => item.id === id)?.capabilities.extensionModels, true);
  await denied(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, extensionModels: 'yes' } }), 400, 'invalid_manifest');
});

test('only a host\'s owner shares its files with extensions, named by path and never by their contents', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const { host, creator } = s; const id = s.connector.connectorId; const path = `/api/connectors/${id}/config`;
  const shared = async () => (await json<{ config: { extensionFiles: unknown[] } }>(await self(f, s.connector, 'config', {}))).config.extensionFiles;
  const file = { extension: 'npm:pi-web-access@0.46.0', path: '~/.pi/agent/web-search.json', target: '.config/pi/web-search.json' };
  assert.deepEqual(await shared(), []);
  for (const invalid of [{ extensionFiles: null }, { extensionFiles: [{ ...file, extension: 'piki:gh' }] }, { extensionFiles: [{ ...file, path: 'web-search.json' }] },
    { extensionFiles: [{ ...file, path: '~/../etc/shadow' }] }, { extensionFiles: [{ ...file, target: '/etc/web-search.json' }] }, { extensionFiles: [{ ...file, target: '../web-search.json' }] },
    { extensionFiles: [{ ...file, target: '.gitconfig' }] }, { extensionFiles: [{ ...file, contents: '{}' }] }, { extensionFiles: [file, { ...file, extension: 'npm:other@1.0.0' }] },
    { extensionFiles: Array.from({ length: 33 }, (_, index) => ({ ...file, target: `f${index}.json` })) }]) {
    await denied(await host.request('PATCH', path, invalid), 400, 'invalid_host_config');
  }
  await json(await host.request('PUT', `/api/connectors/${id}/admins/${creator.user.id}`));
  await denied(await creator.request('PATCH', path, { extensionFiles: [file] }), 403, 'host_owner_required');
  const saved = [{ ...file, extension: 'npm:pi-web-access' }];
  assert.deepEqual((await json<{ config: { extensionFiles: unknown[] } }>(await host.request('PATCH', path, { extensionFiles: [file] }))).config.extensionFiles, saved,
    'it is kept for the package, so it outlasts an update');
  assert.deepEqual(await shared(), saved);
  assert.deepEqual(JSON.parse(String(f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'host.config.updated' ORDER BY created_at DESC, rowid DESC LIMIT 1").get()!.detail_json)).extensionFiles, saved);
  assert.equal((await json<{ config: { commandTimeoutSeconds: number } }>(await creator.request('PATCH', path, { extensionFiles: saved, commandTimeoutSeconds: 90 }))).config.commandTimeoutSeconds, 90,
    'an admin may send the list back unchanged with what they may set');
  f.sqlite.prepare('UPDATE connector_configs SET extension_files_json = ? WHERE connector_id = ?').run(JSON.stringify([{ ...file, target: '/etc/x' }, ...saved, saved[0]]), id);
  assert.deepEqual(await shared(), saved, 'a stored entry that is no longer valid, or goes where another does, is left out');
});

test('a host\'s owner and admins disable its models for everyone: a disabled model is neither listed, started from nor chosen', async t => {
  const f = await fixture(t); const s = await sharedSession(f); const outsider = await f.client('outsider');
  const host = s.host; const creator = s.creator; const id = s.connector.connectorId;
  const settings = `/api/connectors/${id}/models`;
  const keys = (models?: { provider: string; modelId: string }[]) => (models ?? []).map(model => `${model.provider}/${model.modelId}`);
  const first = { provider: manifest.models[0].provider, modelId: manifest.models[0].modelId };
  const second = { provider: 'local-native', modelId: 'local/model-v2' };
  const receipt = { submissionId: 'submission', conversationId: 'conversation', status: 'queued' };
  const requests = rpcHub(f, s.connector, () => Response.json(receipt, { status: 202 }));
  const message = (client: Client, requestId: string, options?: unknown, mode = 'submit') =>
    client.request('POST', `/api/sessions/${s.session.id}/${mode}`, { content: 'Hi', requestId, ...(options === undefined ? {} : { options }) });
  const modelAudits = () => f.sqlite.prepare(`SELECT action, detail_json FROM audit WHERE action LIKE 'connector.model.%' ORDER BY created_at, rowid`).all()
    .map(row => [row.action, JSON.parse(String(row.detail_json)).modelId]);

  await denied(await f.request('PATCH', settings, { ...first, enabled: false }, { Cookie: host.cookie }), 403, 'invalid_csrf');
  await denied(await creator.request('PATCH', settings, { ...first, enabled: false }), 404, 'not_found');
  await denied(await outsider.request('PATCH', settings, { ...first, enabled: false }), 404, 'not_found');
  await denied(await host.request('PATCH', settings, first), 400, 'invalid_model_setting');
  await denied(await host.request('PATCH', settings, { ...first, enabled: 'no' }), 400, 'invalid_model_setting');
  await denied(await host.request('PATCH', settings, { ...first, enabled: false, name: 'Renamed' }), 400, 'invalid_model_setting');
  await denied(await host.request('PATCH', settings, { provider: first.provider, modelId: 'not-on-host', enabled: false }), 404, 'model_not_on_host');

  assert.deepEqual(keys((await json<HostModelSettings>(await host.request('PATCH', settings, { ...first, enabled: false }))).models), []);
  await denied(await message(creator, 'own-model-disabled'), 409, 'model_disabled');
  assert.equal(requests.length, 0);
  await json(await host.request('PATCH', settings, { ...first, enabled: true }));
  await json(await message(creator, 'own-model-enabled'), 202);

  await json(await self(f, s.connector, 'manifest', { models: [...manifest.models, { ...second, name: 'Second model' }],
    capabilities: { ...manifest.capabilities, chatOptions: true } }));
  const secondRow = f.sqlite.prepare('SELECT id FROM models WHERE workspace_id = ? AND connector_id = ? AND model_id = ?').get(s.team.id, id, second.modelId)!.id;
  const disabledSecond = await json<HostModelSettings>(await host.request('PATCH', settings, { ...second, enabled: false }));
  assert.deepEqual([keys(disabledSecond.models), keys(disabledSecond.disabledModels)], [keys([first]), keys([second])]);
  await json(await host.request('PATCH', settings, { ...second, enabled: false }));
  assert.deepEqual(modelAudits(), [['connector.model.disabled', first.modelId], ['connector.model.enabled', first.modelId], ['connector.model.disabled', second.modelId]]);

  const { models } = await json<{ models: ModelDefinition[] }>(await creator.request('GET', `/api/workspaces/${s.team.id}/models`));
  assert.deepEqual(models.map(model => model.id), [s.model.id]);
  const shared = (await json<{ connectors: ConnectorInfo[] }>(await creator.request('GET', `/api/workspaces/${s.team.id}/connectors`))).connectors[0];
  assert.deepEqual(keys(shared.models), keys([first]));
  assert.equal(Object.hasOwn(shared, 'disabledModels'), false);
  const managed = (await json<{ connectors: ConnectorInfo[] }>(await host.request('GET', '/api/connectors'))).connectors[0];
  assert.deepEqual([keys(managed.models), keys(managed.disabledModels)], [keys([first]), keys([second])]);
  const own = await workspace(host);
  assert.deepEqual(keys((await json<{ models: ModelDefinition[] }>(await host.request('GET', `/api/workspaces/${own.id}/models`))).models), keys([first]));

  await denied(await creator.request('POST', '/api/sessions', { ...s.input, modelId: secondRow, trustedConnectorId: id }), 403, 'model_disabled');
  const before = requests.length;
  await denied(await message(creator, 'disabled-model', { model: second }), 403, 'model_disabled');
  await denied(await message(creator, 'no-model'), 409, 'model_required');
  await denied(await message(creator, 'access-only', { access: 'read' }), 409, 'model_required');
  await denied(await message(creator, 'ask-no-model', undefined, 'ask'), 409, 'model_required');
  assert.equal(requests.length, before, 'refused messages never reach the host');
  await json(await message(creator, 'enabled-model', { model: first }), 202);
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body).options, { model: first });

  await json(await host.request('PUT', `/api/connectors/${id}/admins/${creator.user.id}`));
  const enabled = await json<HostModelSettings>(await creator.request('PATCH', settings, { ...second, enabled: true }));
  assert.deepEqual([keys(enabled.models), keys(enabled.disabledModels)], [keys([first, second]), []]);
  await json(await creator.request('PATCH', settings, { ...second, enabled: true }));
  await json(await creator.request('PATCH', settings, { ...first, enabled: false }));
  assert.deepEqual(modelAudits().slice(3), [['connector.model.enabled', second.modelId], ['connector.model.disabled', first.modelId]]);
  await json(await message(creator, 'switched-model', { model: second }), 202);
  await denied(await message(creator, 'current-model'), 409, 'model_required');

  await json(await self(f, s.connector, 'manifest', { models: [{ ...second, name: 'Second model' }], capabilities: { ...manifest.capabilities, chatOptions: true } }));
  const narrowed = (await json<{ connectors: ConnectorInfo[] }>(await host.request('GET', '/api/connectors'))).connectors[0];
  assert.deepEqual([keys(narrowed.models), keys(narrowed.disabledModels)], [keys([second]), []]);
  await json(await self(f, s.connector, 'manifest', { models: [...manifest.models, { ...second, name: 'Second model' }], capabilities: { ...manifest.capabilities, chatOptions: true } }));
  const restored = (await json<{ connectors: ConnectorInfo[] }>(await host.request('GET', '/api/connectors'))).connectors[0];
  assert.deepEqual([keys(restored.models), keys(restored.disabledModels)], [keys([second]), keys([first])]);

  assert.equal((await host.request('DELETE', `/api/connectors/${id}/shares/${s.team.id}`)).status, 204);
  await denied(await creator.request('POST', '/api/sessions', { ...s.input, trustedConnectorId: id }), 404, 'not_found');

  assert.equal((await host.request('DELETE', `/api/connectors/${id}`)).status, 204);
  await denied(await host.request('PATCH', settings, { ...first, enabled: true }), 409, 'connector_revoked');
  assert.equal((await host.request('DELETE', `/api/connectors/${id}/permanent`)).status, 204);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_disabled_models WHERE connector_id = ?').get(id)!.n, 0);
});

test('messages the server writes itself name the conversation\'s current model while its host has a disabled model', async t => {
  const f = await fixture(t); const s = await sharedSession(f); const id = s.connector.connectorId;
  const settings = `/api/connectors/${id}/models`;
  const first = { provider: manifest.models[0].provider, modelId: manifest.models[0].modelId };
  const second = { provider: 'local-native', modelId: 'local/model-v2' };
  const third = { provider: 'local-native', modelId: 'local/model-v3' };
  await json(await self(f, s.connector, 'manifest', { models: [...manifest.models, { ...second, name: 'Second model' }, { ...third, name: 'Third model' }],
    capabilities: { ...manifest.capabilities, chatOptions: true } }));
  let agent: SessionView['agent'];
  const submitted: Record<string, unknown>[] = [];
  rpcHub(f, s.connector, envelope => {
    if (envelope.request.ticket.action === 'view') {
      return Response.json({ view: { sessionId: s.session.id, owner: { id: s.creator.user.id, displayName: 'Creator', gitName: 'Creator', gitEmail: 'creator@example.test', githubLogin: 'creator' },
        entries: [], approvals: [], conversations: [], busy: false, ...(agent ? { agent } : {}) } satisfies SessionView });
    }
    submitted.push(JSON.parse(envelope.request.body));
    return Response.json({ submissionId: `submission-${submitted.length}`, conversationId: 'conversation', status: 'queued' }, { status: 202 });
  });
  let run = 0;
  const schedule = async () => {
    const at = Date.parse('2030-01-01T00:00:00Z') + ++run * 3600_000;
    const due = new Date(at - 1000).toISOString();
    f.sqlite.prepare(`INSERT INTO schedules (id, workspace_id, session_id, owner_id, created_by, name, cron, time_zone, content, access, enabled, next_run_at, created_at, updated_at)
      SELECT ?, workspace_id, id, owner_id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM sessions WHERE id = ?`).run(`schedule-${run}`, s.creator.user.id, 'Nightly', '0 0 * * *', 'UTC', 'Check it', 'approval', 1, due, due, due, s.session.id);
    const outcomes = await runScheduledPrompts(f.env, at);
    assert.deepEqual(outcomes.map(outcome => 'error' in outcome ? outcome.error : 'sent'), ['sent']);
    f.sqlite.prepare('DELETE FROM schedules').run();
    return submitted.at(-1)!.options;
  };

  assert.equal(await schedule(), undefined);
  await json(await s.host.request('PATCH', settings, { ...third, enabled: false }));
  agent = { ...second, thinkingLevel: 'high' };
  assert.deepEqual(await schedule(), { model: second, thinkingLevel: 'high' });
  agent = undefined;
  assert.deepEqual(await schedule(), { model: first });
  agent = { ...third, thinkingLevel: 'high' };
  const before = submitted.length;
  f.sqlite.prepare(`INSERT INTO schedules (id, workspace_id, session_id, owner_id, created_by, name, cron, time_zone, content, access, enabled, next_run_at, created_at, updated_at)
    SELECT ?, workspace_id, id, owner_id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM sessions WHERE id = ?`).run('schedule-disabled', s.creator.user.id, 'Nightly', '0 0 * * *', 'UTC', 'Check it', 'approval', 1,
    '2031-01-01T00:00:00Z', '2031-01-01T00:00:00Z', '2031-01-01T00:00:00Z', s.session.id);
  assert.deepEqual((await runScheduledPrompts(f.env, Date.parse('2031-01-01T00:00:01Z'))).map(outcome => 'error' in outcome && outcome.error), ['model_disabled']);
  assert.equal(submitted.length, before);
});

test('the sessions tool sends another session a message on the conversation\'s current model while its host has a disabled model', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'sessions']); const id = s.connector.connectorId;
  const { session: target } = await json<{ session: SessionRecord }>(await s.creator.request('POST', '/api/sessions', {
    ...s.input, title: 'Worker', trustedConnectorId: id }), 201);
  const first = { provider: manifest.models[0].provider, modelId: manifest.models[0].modelId };
  const second = { provider: 'local-native', modelId: 'local/model-v2' };
  await json(await self(f, s.connector, 'manifest', { models: [...manifest.models, { ...second, name: 'Second model' }],
    capabilities: { ...manifest.capabilities, chatOptions: true } }));
  await json(await s.host.request('PATCH', `/api/connectors/${id}/models`, { ...second, enabled: false }));
  const submitted: { path: string; body: Record<string, unknown> }[] = [];
  rpcHub(f, s.connector, envelope => {
    if (envelope.request.ticket.action === 'view') {
      return Response.json({ view: { sessionId: target.id, owner: { id: s.creator.user.id, displayName: 'Creator', gitName: 'Creator', gitEmail: 'creator@example.test', githubLogin: 'creator' },
        entries: [], approvals: [], conversations: [], busy: false, agent: { ...first, thinkingLevel: 'low' } } satisfies SessionView });
    }
    submitted.push({ path: envelope.request.path, body: JSON.parse(envelope.request.body) });
    return Response.json({ submissionId: 'submission', conversationId: 'conversation', status: 'queued' }, { status: 202 });
  });
  const admissionId = admit(f, s.session.id, s.creator.user.id);
  const sent = await self(f, s.connector, 'sessions', { sessionId: s.session.id, actorId: s.creator.user.id, admissionId, callId: 'call-send',
    action: 'send', targetSessionId: target.id, message: 'The brief' });
  await json(sent, 202);
  assert.deepEqual(submitted.map(item => [item.path, item.body.options]), [[`/v1/sessions/${target.id}/submit`, { model: first, thinkingLevel: 'low' }]]);
  assert.match(String(submitted[0]!.body.content), /The brief$/);
});

for (const enabled of [false, true]) {
  test(`a host model setting checks again as it writes that its author still manages the host (enabled=${enabled})`, async t => {
    const f = await fixture(t); const s = await sharedSession(f); const id = s.connector.connectorId;
    const settings = `/api/connectors/${id}/models`;
    const model = { provider: manifest.models[0].provider, modelId: manifest.models[0].modelId };
    await json(await s.host.request('PUT', `/api/connectors/${id}/admins/${s.creator.user.id}`));
    if (enabled) await json(await s.host.request('PATCH', settings, { ...model, enabled: false }));
    let removed = false;
    f.setBeforeQuery(sql => {
      if (removed || !/^(INSERT INTO|DELETE FROM) connector_disabled_models\b/.test(sql)) return;
      removed = true;
      f.sqlite.prepare('DELETE FROM connector_admins WHERE connector_id = ? AND user_id = ?').run(id, s.creator.user.id);
    });
    await denied(await s.creator.request('PATCH', settings, { ...model, enabled }), 404, 'not_found');
    f.setBeforeQuery();
    assert.equal(removed, true, 'The admin must lose the host after the route read it and before its write');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM connector_disabled_models WHERE connector_id = ?').get(id)!.n, enabled ? 1 : 0);
    assert.equal(f.sqlite.prepare(`SELECT COUNT(*) AS n FROM audit WHERE actor_id = ? AND action LIKE 'connector.model.%'`).get(s.creator.user.id)!.n, 0);
  });
}

test('the Review tab reads the session\'s pull request from GitHub as its owner, for collaborators, with patches bounded and secrets hidden', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const review = (client = s.creator) => client.request('GET', `/api/sessions/${s.session.id}/pull-request`);
  const api = 'https://api.github.com/repos/owner/repo';
  const createdAt = '2026-10-01T00:00:00Z';
  const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ';
  const patch = '@@ -1,2 +1,2 @@\n const a = 1;\n-const b = 2;\n+const b = 3;';
  const keyLine = 'MIIEowIBAAKCAQEAx123abcDEFghiJKLmnoPQRstuVWXyz0123456789abcDEFghiJKL';
  const longMessage = `${'m'.repeat(3985)} ${secret}`;
  const longBody = `${'b'.repeat(15985)} ${secret}`;
  const routes: Record<string, () => Response> = {
    [api]: () => Response.json({ id: 7, full_name: 'owner/repo', default_branch: 'main', private: true }),
    [`${api}/issues/5`]: () => Response.json({ html_url: 'https://github.com/owner/repo/pull/5', title: 'Fix it', state: 'open', user: { login: 'author' },
      created_at: createdAt, body: longBody, labels: [], pull_request: { url: `${api}/pulls/5` } }),
    [`${api}/issues/5/comments?per_page=100&page=1`]: () => Response.json([]),
    [`${api}/pulls/5`]: () => Response.json({ draft: false, merged: false, mergeable: true, mergeable_state: 'clean', additions: 12, deletions: 3, changed_files: 7, commits: 2,
      head: { ref: 'feature', sha: headSha, repo: { full_name: 'owner/repo' } }, base: { ref: 'main', sha: 'a'.repeat(40) } }),
    [`${api}/pulls/5/reviews?per_page=100&page=1`]: () => Response.json([]),
    [`${api}/pulls/5/comments?per_page=100&page=1`]: () => Response.json([{ id: 21, user: { login: 'reviewer' }, created_at: createdAt, path: 'deploy.pem', line: null, original_line: 2,
      commit_id: headSha, body: 'Rotate this key', diff_hunk: `@@ -1,4 +0,0 @@\n------BEGIN RSA PRIVATE KEY-----\n-${keyLine}`, html_url: 'https://github.com/owner/repo/pull/5#discussion_r21' }]),
    [`${api}/commits/${headSha}/check-runs?per_page=100&page=1`]: () => Response.json({ total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] }),
    [`${api}/commits/${headSha}/status?per_page=100&page=1`]: () => Response.json({ state: 'success', total_count: 0, statuses: [] }),
    [`${api}/pulls/5/files?per_page=30&page=1`]: () => Response.json([
      { filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch },
      { filename: 'deploy.pem', status: 'removed', additions: 0, deletions: 4, patch: `@@ -1,4 +0,0 @@\n------BEGIN RSA PRIVATE KEY-----\n-${keyLine}\n-${keyLine}\n------END RSA PRIVATE KEY-----` },
      { filename: 'src/new.ts', previous_filename: 'src/old.ts', status: 'renamed', additions: 0, deletions: 0 },
      { filename: '.env', status: 'added', additions: 1, deletions: 0, patch: `@@ -0,0 +1 @@\n+API_KEY=${secret}` },
      { filename: 'big.txt', status: 'changed', additions: 9, deletions: 0, patch: `@@ -0,0 +1 @@\n+${'x'.repeat(256 * 1024)}` },
      { filename: 'logo.png', status: 'removed', additions: 0, deletions: 0 },
    ]),
    [`${api}/pulls/5/commits?per_page=100&page=1`]: () => Response.json([
      { sha: 'e'.repeat(40), author: { login: 'author' }, commit: { message: 'First\n\nBody', author: { name: 'Author', date: createdAt } } },
      { sha: headSha, author: null, commit: { message: longMessage, author: { name: 'Someone', date: createdAt } } },
      { sha: 'short', commit: { message: 'Dropped' } },
    ]),
  };
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    assert.equal(init?.method ?? 'GET', 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${githubToken}`);
    const route = routes[url];
    assert.ok(route, `unexpected GitHub call ${url}`);
    return route();
  });

  await denied(await review(), 404, 'no_pull_request');
  const found = new Date().toISOString();
  f.sqlite.prepare('INSERT INTO session_branches (session_id, repository, branch, reported_at, pull_request_url, pull_request_found_at) VALUES (?,?,?,?,?,?)')
    .run(s.session.id, 'owner/repo', 'feature', found, 'https://github.com/owner/repo/pulls', found);
  await denied(await review(), 409, 'pull_request_unsupported');
  f.sqlite.prepare('UPDATE session_branches SET pull_request_url = ? WHERE session_id = ?').run('https://github.com/owner/other/pull/5', s.session.id);
  await denied(await review(), 403, 'repository_not_pinned');
  assert.equal(calls.length, 0);
  f.sqlite.prepare('UPDATE session_branches SET pull_request_url = ? WHERE session_id = ?').run('https://github.com/owner/repo/pull/5', s.session.id);

  const { review: view } = await json<{ review: PullRequestReview }>(await review());
  assert.equal(calls[0], api, 'the repository\'s identity is checked before any read');
  assert.deepEqual(calls.toSorted(), Object.keys(routes).toSorted());
  assert.deepEqual([view.pull.repository, view.pull.number, view.pull.title, view.pull.pullRequest?.head.ref, view.pull.pullRequest?.base.ref],
    ['owner/repo', 5, 'Fix it', 'feature', 'main']);
  assert.deepEqual([view.additions, view.deletions, view.changedFiles, view.omitted], [12, 3, 7, { files: 1 }]);
  assert.deepEqual(view.commits, [
    { sha: 'e'.repeat(40), message: 'First\n\nBody', author: 'author', date: createdAt },
    { sha: headSha, message: view.commits[1]!.message, author: 'Someone', date: createdAt },
  ]);
  assert.ok(view.commits[1]!.message.length <= 4000 && view.commits[1]!.message.startsWith('m'.repeat(3985)));
  assert.ok(view.pull.body.startsWith('b'.repeat(15985)));
  assert.ok(!JSON.stringify(view).includes('sk-ant-api03-a'), 'a token across a cut leaves no first half');
  assert.deepEqual(view.pull.pullRequest?.reviewComments.map(item => [item.path, item.body, item.diffHunk]), [['deploy.pem', 'Rotate this key', '']]);
  assert.deepEqual(view.files.map(file => [file.path, file.status]),
    [['src/a.ts', 'modified'], ['deploy.pem', 'removed'], ['src/new.ts', 'renamed'], ['.env', 'added'], ['big.txt', 'modified'], ['logo.png', 'removed']]);
  assert.deepEqual(view.files[0], { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch });
  assert.deepEqual(view.files[1], { path: 'deploy.pem', status: 'removed', additions: 0, deletions: 4, redacted: true,
    patch: '@@ -1,4 +0,0 @@\n------BEGIN RSA PRIVATE KEY-----\n-[redacted]\n-[redacted]\n-[redacted]' });
  assert.ok(!JSON.stringify(view).includes(keyLine));
  assert.deepEqual(view.files[2], { path: 'src/new.ts', previousPath: 'src/old.ts', status: 'renamed', additions: 0, deletions: 0 });
  assert.equal(view.files[3]!.redacted, true);
  assert.deepEqual(view.files[4], { path: 'big.txt', status: 'modified', additions: 9, deletions: 0, truncated: true });
  assert.ok(!JSON.stringify(view).includes(secret));
  assert.ok(!JSON.stringify(view).includes(githubToken));

  const before = calls.length;
  await denied(await review(s.host), 403, 'forbidden');
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'viewer' }));
  await denied(await review(s.host), 403, 'forbidden');
  assert.equal(calls.length, before);
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'collaborator' }));
  assert.equal((await json<{ review: PullRequestReview }>(await review(s.host))).review.files.length, 6);

  routes[`${api}/pulls/5/files?per_page=30&page=1`] = () => Response.json({ message: 'Not Found' }, { status: 404 });
  await denied(await review(), 404, 'github_not_found');
});

test('the Review tab reads an Azure DevOps pull request of the workspace with the owner\'s Azure DevOps account, checking the repository first', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const review = (client = s.creator) => client.request('GET', `/api/sessions/${s.session.id}/pull-request`);
  const repositoryId = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';
  const createdAt = new Date().toISOString();
  const azureToken = 'azure-devops-pat-never-shown';
  const found = new Date().toISOString();
  f.sqlite.prepare('INSERT INTO session_branches (session_id, repository, branch, reported_at, pull_request_url, pull_request_found_at) VALUES (?,?,?,?,?,?)')
    .run(s.session.id, 'contoso/Project/app', 'feature', found, 'https://dev.azure.com/contoso/Project/_git/app/pullrequest/7', found);
  await denied(await review(), 403, 'repository_not_pinned');
  f.sqlite.prepare(`INSERT INTO workspace_repositories (id, workspace_id, provider, host, repository_id, full_name, ref, private, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('azure-repository', s.team.id, 'azure-devops', 'dev.azure.com', repositoryId, 'contoso/Project/app', 'main', 1, createdAt);
  await denied(await review(), 409, 'git_account_required');
  f.sqlite.prepare(`INSERT INTO git_credentials (id,user_id,provider,host,organization,username,login,ciphertext,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run('azure-account', s.session.ownerId, 'azure-devops', 'dev.azure.com', 'contoso', null, 'owner', await encryptToken(f.env, s.session.ownerId, azureToken), createdAt, createdAt);

  const repository = `https://dev.azure.com/contoso/Project/_apis/git/repositories/${repositoryId}`;
  let identity = { id: repositoryId, name: 'app', defaultBranch: 'refs/heads/main', project: { id: 'p', name: 'Project', visibility: 'private' } };
  const routes: Record<string, () => Response> = {
    [`https://dev.azure.com/contoso/_apis/git/repositories/${repositoryId}?api-version=7.1`]: () => Response.json(identity),
    [`${repository}/pullrequests/7?api-version=7.1`]: () => Response.json({ pullRequestId: 7, status: 'active', title: 'Fix it', description: 'Details',
      sourceRefName: 'refs/heads/feature', targetRefName: 'refs/heads/main', repository: { id: repositoryId }, reviewers: [] }),
    [`${repository}/pullRequests/7/statuses?api-version=7.1`]: () => Response.json({ value: [] }),
    [`${repository}/pullRequests/7/commits?$top=100&api-version=7.1`]: () => Response.json({ value: [] }),
    [`${repository}/pullRequests/7/iterations?api-version=7.1`]: () => Response.json({ value: [] }),
    [`${repository}/pullRequests/7/threads?api-version=7.1`]: () => Response.json({ value: [] }),
  };
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    assert.equal(new Headers(init?.headers).get('authorization'), `Basic ${Buffer.from(`:${azureToken}`).toString('base64')}`);
    const route = routes[url];
    assert.ok(route, `unexpected Azure DevOps call ${url}`);
    return route();
  });
  const { review: view } = await json<{ review: PullRequestReview }>(await review());
  assert.equal(calls[0], `https://dev.azure.com/contoso/_apis/git/repositories/${repositoryId}?api-version=7.1`, 'the repository\'s identity is checked before any read');
  assert.deepEqual([view.pull.repository, view.pull.number, view.pull.title, view.pull.pullRequest?.head.ref, view.pull.pullRequest?.base.ref, view.files],
    ['contoso/Project/app', 7, 'Fix it', 'feature', 'main', []]);
  assert.ok(!JSON.stringify(view).includes(azureToken));
  await denied(await review(s.host), 403, 'forbidden');

  identity = { ...identity, id: 'replaced-repository' };
  const before = calls.length;
  await denied(await review(), 409, 'repository_identity_changed');
  assert.equal(calls.length, before + 1, 'nothing is read from a replaced repository');
});

test('the Changes tab reads a clone\'s Git changes through its host, for collaborators, checked and with secrets hidden', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const changes = (query = '', client = s.creator) => client.request('GET', `/api/sessions/${s.session.id}/changes${query}`);
  const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ';
  const sha = 'a'.repeat(40);
  const answer = { repositories: [{ directory: 'app', branch: 'work', head: sha }], directory: 'app', commit: null as string | null, additions: 1, deletions: 0,
    files: [{ path: '.env', status: 'added', additions: 1, deletions: 0, patch: `@@ -0,0 +1 @@\n+API_KEY=${secret}` }],
    commits: [{ sha, message: 'First', author: 'Tester', date: '2026-01-01T00:00:00Z', unpushed: true }] };
  let reply: unknown = answer;
  const requests = rpcHub(f, s.connector, () => Response.json({ changes: reply }));
  await denied(await changes(), 409, 'changes_unsupported');
  assert.equal(requests.length, 0);
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, localChanges: true } }));

  const shown = await json<{ changes: LocalChanges }>(await changes());
  const request = requests.at(-1)!.request;
  assert.deepEqual([request.method, request.path, request.ticket.action, JSON.parse(request.body)], ['POST', `/v1/sessions/${s.session.id}/changes`, 'changes', {}]);
  assert.equal(shown.changes.files[0]!.redacted, true);
  assert.ok(!JSON.stringify(shown).includes(secret));
  assert.deepEqual(shown.changes.commits, answer.commits);

  reply = { ...answer, commit: sha };
  await json(await changes(`?directory=app&commit=${sha}`));
  assert.deepEqual(JSON.parse(requests.at(-1)!.request.body), { directory: 'app', commit: sha });
  await denied(await changes('?directory=other'), 502, 'invalid_runner_response');
  reply = answer;
  await denied(await changes(`?directory=app&commit=${sha}`), 502, 'invalid_runner_response');
  reply = { ...answer, files: [{ ...answer.files[0], patch: 'not hunks' }] };
  await denied(await changes(), 502, 'invalid_runner_response');
  reply = answer;

  const before = requests.length;
  for (const query of ['?directory=../x', '?directory=/etc', `?commit=${sha}`, '?directory=app&commit=HEAD']) await denied(await changes(query), 400, 'invalid_changes');
  await denied(await changes('', s.host), 403, 'forbidden');
  assert.equal(requests.length, before);
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'collaborator' }));
  await json(await changes('', s.host));
  assert.equal(requests.at(-1)!.request.ticket.actorId, s.host.user.id);
});

test('the Files tab reads the session worktree through its host, for collaborators, with secrets hidden', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const files = (path: string, client = s.creator) => client.request('GET', `/api/sessions/${s.session.id}/files?path=${encodeURIComponent(path)}`);
  const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ';
  const requests = rpcHub(f, s.connector, envelope => {
    const { path } = JSON.parse(envelope.request.body) as { path: string };
    if (path === 'huge') return Response.json({ files: { path, type: 'file', size: 300000, truncated: true, text: 'x'.repeat(300000) } });
    if (path === 'other') return Response.json({ files: { path: 'elsewhere', type: 'file', size: 1, truncated: false, text: 'x' } });
    return Response.json({ files: path === '.'
      ? { path, type: 'directory', entries: [{ name: 'src', type: 'directory' }, { name: '.env', type: 'file', size: 60 }], total: 2, truncated: false }
      : { path, type: 'file', size: 60, truncated: false, text: `API_KEY=${secret}\n` } });
  });
  await denied(await files('.'), 409, 'files_unsupported');
  assert.equal(requests.length, 0);
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, fileBrowser: true } }));

  const listing = await json<{ files: { type: string; entries: unknown[] } }>(await files('.'));
  assert.deepEqual(listing.files, { path: '.', type: 'directory', entries: [{ name: 'src', type: 'directory' }, { name: '.env', type: 'file', size: 60 }], total: 2, truncated: false });
  const request = requests.at(-1)!.request;
  assert.equal(request.method, 'POST');
  assert.equal(request.path, `/v1/sessions/${s.session.id}/files`);
  assert.equal(request.ticket.action, 'files');
  assert.deepEqual(JSON.parse(request.body), { path: '.' });

  const preview = await json<{ files: { text: string; redacted?: boolean } }>(await files('./.env'));
  assert.equal(JSON.parse(requests.at(-1)!.request.body).path, '.env');
  assert.equal(preview.files.redacted, true);
  assert.ok(!preview.files.text.includes(secret));

  await denied(await files('huge'), 502, 'invalid_runner_response');
  await denied(await files('other'), 502, 'invalid_runner_response');

  const before = requests.length;
  for (const path of ['/etc/passwd', '../outside', 'src/../../outside', 'a//b']) await denied(await files(path), 400, 'invalid_path');
  assert.equal(requests.length, before);

  await denied(await files('.', s.host), 403, 'forbidden');
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'viewer' }));
  await denied(await files('.', s.host), 403, 'forbidden');
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'collaborator' }));
  await json(await files('.', s.host));
  assert.equal(requests.at(-1)!.request.ticket.actorId, s.host.user.id);
  assert.equal(requests.length, before + 1);
});

test('transcript images come from the session host, as thumbnails or whole, for collaborators only', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const image = (query: string, client = s.creator) => client.request('GET', `/api/sessions/${s.session.id}/images?${query}`);
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const requests = rpcHub(f, s.connector, envelope => {
    const { entryId, size } = JSON.parse(envelope.request.body) as { entryId: string; size: string };
    if (entryId === '0:9') return Response.json({ image: { mimeType: 'image/png', data: 'A'.repeat(64 * 1024 + 4) } });
    if (entryId === '0:8') return Response.json({ image: { mimeType: 'image/svg+xml', data: png } });
    return Response.json({ image: { mimeType: 'image/png', data: png, ...(size === 'full' ? { extra: 1 } : {}) } });
  });

  assert.deepEqual(await json(await image('entry=0:3&index=1&size=thumbnail')), { image: { mimeType: 'image/png', data: png } });
  const request = requests.at(-1)!.request;
  assert.equal(request.method, 'POST');
  assert.equal(request.path, `/v1/sessions/${s.session.id}/image`);
  assert.equal(request.ticket.action, 'image');
  assert.deepEqual(JSON.parse(request.body), { entryId: '0:3', index: 1, size: 'thumbnail' });
  await json(await image('entry=0:3&index=0'));
  assert.equal(JSON.parse(requests.at(-1)!.request.body).size, 'thumbnail');
  assert.deepEqual(await json(await image('entry=0:3&index=0&size=full')), { image: { mimeType: 'image/png', data: png } });

  const before = requests.length;
  for (const query of ['entry=stopped:1&index=0', 'entry=0:3&index=-1', 'entry=0:3&index=64', 'entry=0:3&index=x', 'entry=0:3&index=0&size=huge', 'index=0']) {
    await denied(await image(query), 400, 'invalid_image');
  }
  assert.equal(requests.length, before);
  await denied(await image('entry=0:9&index=0'), 502, 'invalid_runner_response');
  await denied(await image('entry=0:8&index=0'), 502, 'invalid_runner_response');

  await denied(await image('entry=0:3&index=0', s.host), 403, 'forbidden');
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'viewer' }));
  await denied(await image('entry=0:3&index=0', s.host), 403, 'forbidden');
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'collaborator' }));
  await json(await image('entry=0:3&index=0', s.host));
  assert.equal(requests.at(-1)!.request.ticket.actorId, s.host.user.id);
});

test('media in the chat: a signed link to a worktree file, served in parts from the session host while the holder may still write', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  f.env.SESSION_SECRET = 'm'.repeat(40);
  const file = Buffer.alloc(mediaLimits.chunkBytes + 10);
  for (let index = 0; index < file.length; index++) file[index] = index % 251;
  const issue = (path: unknown, client = s.creator) => client.request('POST', `/api/sessions/${s.session.id}/media`, { path });
  const requests = rpcHub(f, s.connector, envelope => {
    const { path, offset, length } = JSON.parse(envelope.request.body) as { path: string; offset: number; length: number };
    if (path === 'out/missing.mp4') return Response.json({ error: 'That path is not in the worktree' }, { status: 422 });
    if (path === 'out/short.mp4') return Response.json({ range: { size: 100, data: Buffer.from('x').toString('base64') } });
    return Response.json({ range: { size: file.length, data: file.subarray(offset, offset + length).toString('base64') } });
  });
  await denied(await issue('out/demo.mp4'), 409, 'media_unsupported');
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, mediaFiles: true } }));

  for (const [path, code] of [['../x.mp4', 'invalid_path'], ['/etc/x.mp4', 'invalid_path'], ['notes.txt', 'invalid_media'], ['out/demo', 'invalid_media'], ['.', 'invalid_media'], [7, 'invalid_input']] as const) {
    await denied(await issue(path), 400, code);
  }
  await denied(await issue('out/demo.mp4', s.host), 403, 'forbidden');
  assert.equal(requests.length, 0);

  const { media } = await json<{ media: { url: string; path: string; kind: string; mimeType: string; expiresAt: number } }>(await issue('./out/demo.mp4'));
  assert.deepEqual([media.path, media.kind, media.mimeType], ['out/demo.mp4', 'video', 'video/mp4']);
  assert.match(media.url, /^\/api\/media\/[\w-]+\.[\w-]+\.[\w-]+$/);
  assert.ok(media.expiresAt > Date.now() + 50 * 60 * 1000 && media.expiresAt <= Date.now() + 60 * 60 * 1000);
  const model = (await json<{ media: { path: string; kind: string; mimeType: string } }>(await issue('out/robot.glb'))).media;
  assert.deepEqual([model.path, model.kind, model.mimeType], ['out/robot.glb', 'model', 'model/gltf-binary']);
  const buffer = (await json<{ media: { url: string; kind: string; mimeType: string } }>(await issue('out/helmet/helmet.bin'))).media;
  assert.deepEqual([buffer.kind, buffer.mimeType], ['companion', 'application/octet-stream'], 'a file a model loads, linked for the viewer');
  await denied(await issue('out/helmet/notes.js'), 400, 'invalid_media');
  assert.equal(requests.length, 0, 'issuing a link reads nothing');
  const companion = await f.request('GET', buffer.url);
  assert.deepEqual([companion.status, companion.headers.get('content-type')], [200, 'application/octet-stream']);
  assert.ok(Buffer.from(await companion.arrayBuffer()).equals(file));
  assert.ok(requests.every(envelope => JSON.parse(envelope.request.body).path === 'out/helmet/helmet.bin'));
  requests.length = 0;

  const whole = await f.request('GET', media.url);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-type'), 'video/mp4');
  assert.equal(whole.headers.get('content-length'), String(file.length));
  assert.equal(whole.headers.get('accept-ranges'), 'bytes');
  assert.ok(Buffer.from(await whole.arrayBuffer()).equals(file));
  const read = requests.map(envelope => JSON.parse(envelope.request.body));
  assert.deepEqual(read, [{ path: 'out/demo.mp4', offset: 0, length: mediaLimits.chunkBytes }, { path: 'out/demo.mp4', offset: mediaLimits.chunkBytes, length: 10 }]);
  assert.ok(requests.every(envelope => envelope.request.ticket.action === 'files' && envelope.request.ticket.actorId === s.creator.user.id));

  const beforeSeek = requests.length;
  const part = await f.request('GET', media.url, undefined, { Range: `bytes=${mediaLimits.chunkBytes + 2}-` });
  assert.equal(part.status, 206);
  assert.deepEqual(requests.slice(beforeSeek).map(envelope => JSON.parse(envelope.request.body)), [{ path: 'out/demo.mp4', offset: mediaLimits.chunkBytes + 2, length: mediaLimits.chunkBytes }],
    'a seek reads only the part it asks for');
  const beforeHead = requests.length;
  const head = await f.request('HEAD', media.url);
  assert.deepEqual([head.status, head.headers.get('content-length')], [200, String(file.length)]);
  assert.deepEqual(requests.slice(beforeHead).map(envelope => JSON.parse(envelope.request.body).length), [1], 'HEAD reads one byte for the size');
  const ignored = await f.request('GET', media.url, undefined, { Range: 'bytes=9-2' });
  assert.equal(ignored.status, 200, 'an invalid range is ignored');
  assert.ok(Buffer.from(await ignored.arrayBuffer()).equals(file));
  assert.equal(part.headers.get('content-range'), `bytes ${mediaLimits.chunkBytes + 2}-${file.length - 1}/${file.length}`);
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(file.subarray(mediaLimits.chunkBytes + 2)));
  const start = await f.request('GET', media.url, undefined, { Range: 'bytes=0-' });
  assert.equal(start.status, 206);
  assert.equal(start.headers.get('content-range'), `bytes 0-${mediaLimits.chunkBytes - 1}/${file.length}`);
  assert.equal((await start.arrayBuffer()).byteLength, mediaLimits.chunkBytes);
  const tail = await f.request('GET', media.url, undefined, { Range: 'bytes=-4' });
  assert.ok(Buffer.from(await tail.arrayBuffer()).equals(file.subarray(file.length - 4)));
  const beyond = await f.request('GET', media.url, undefined, { Range: `bytes=${file.length}-` });
  assert.equal(beyond.status, 416);
  assert.equal(beyond.headers.get('content-range'), `bytes */${file.length}`);

  const [header, payload, signature] = media.url.slice('/api/media/'.length).split('.');
  const forged = JSON.parse(Buffer.from(payload!, 'base64url').toString());
  forged.path = 'out/other.mp4';
  await denied(await f.request('GET', `/api/media/${header}.${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${signature}`), 404, 'not_found');
  await denied(await f.request('GET', '/api/media/not-a-token'), 404, 'not_found');

  const { media: missing } = await json<{ media: { url: string } }>(await issue('out/missing.mp4'));
  await denied(await f.request('GET', missing.url), 422, 'runner_error');
  const { media: short } = await json<{ media: { url: string } }>(await issue('out/short.mp4'));
  await denied(await f.request('GET', short.url), 502, 'invalid_runner_response');

  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'collaborator' }));
  const { media: granted } = await json<{ media: { url: string } }>(await issue('out/demo.mp4', s.host));
  assert.equal((await f.request('GET', granted.url, undefined, { Range: 'bytes=0-3' })).status, 206);
  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'viewer' }));
  await denied(await f.request('GET', granted.url, undefined, { Range: 'bytes=0-3' }), 403, 'forbidden');
});

test('files attached to messages go to the session host in chunks, within the workspace limit its admins set', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  const upload = (chunk: Record<string, unknown>, client = s.creator) => client.request('POST', `/api/sessions/${s.session.id}/uploads`, chunk);
  const chunk = (data: Buffer, offset: number, size: number, name = 'notes.txt') => ({ uploadId: 'upload-0001', name, size, offset, data: data.toString('base64') });
  const requests = rpcHub(f, s.connector, envelope => {
    const body = JSON.parse(envelope.request.body) as { offset: number; size: number; data: string; name: string };
    const received = body.offset + Buffer.from(body.data, 'base64').length;
    if (body.name === 'elsewhere.txt') return Response.json({ received, path: '../elsewhere.txt' });
    return Response.json(received === body.size ? { received, path: `attachments/${body.name}` } : { received });
  });
  await denied(await upload(chunk(Buffer.from('hi'), 0, 2)), 409, 'uploads_unsupported');
  assert.equal(requests.length, 0);
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, fileUploads: true } }));

  const first = Buffer.alloc(fileUploadLimits.chunkBytes, 1); const rest = Buffer.from('tail');
  assert.deepEqual(await json(await upload(chunk(first, 0, first.length + rest.length))), { received: first.length });
  const request = requests.at(-1)!.request;
  assert.equal(request.path, `/v1/sessions/${s.session.id}/upload`);
  assert.equal(request.ticket.action, 'upload');
  assert.equal(request.ticket.actorId, s.creator.user.id);
  assert.deepEqual(await json(await upload(chunk(rest, first.length, first.length + rest.length))),
    { received: first.length + rest.length, path: 'attachments/notes.txt' });
  await denied(await upload(chunk(Buffer.from('x'), 0, 1, 'elsewhere.txt')), 502, 'invalid_runner_response');

  const before = requests.length;
  await denied(await upload(chunk(Buffer.alloc(fileUploadLimits.chunkBytes + 3), 0, fileUploadLimits.chunkBytes + 3)), 400, 'invalid_upload');
  await denied(await upload(chunk(Buffer.from('x'), 0, 1, '../x')), 400, 'invalid_upload');
  await denied(await upload(chunk(Buffer.from('xy'), 0, 1)), 400, 'invalid_upload');
  await denied(await upload({ ...chunk(Buffer.from('x'), 0, 1), extra: true }), 400, 'invalid_upload');
  await denied(await upload(chunk(Buffer.from('x'), 0, fileUploadLimits.defaultBytes + 1)), 413, 'file_too_large');
  assert.equal(requests.length, before);

  const settings = `/api/workspaces/${s.team.id}/attachments`;
  assert.deepEqual((await json<{ settings: unknown }>(await s.creator.request('GET', settings))).settings, { maxFileBytes: fileUploadLimits.defaultBytes });
  await denied(await s.creator.request('PUT', settings, { maxFileBytes: 20 * 1024 * 1024 }), 403, 'forbidden');
  await denied(await s.admin.request('PUT', settings, { maxFileBytes: fileUploadLimits.maxBytes + 1 }), 400, 'invalid_input');
  await denied(await s.admin.request('PUT', settings, { maxFileBytes: 1024 }), 400, 'invalid_input');
  assert.deepEqual((await json<{ settings: unknown }>(await s.admin.request('PUT', settings, { maxFileBytes: 20 * 1024 * 1024 }))).settings, { maxFileBytes: 20 * 1024 * 1024 });
  assert.deepEqual(await json(await upload(chunk(Buffer.from('x'), 0, 15 * 1024 * 1024))), { received: 1 });
  await denied(await upload(chunk(Buffer.from('x'), 0, 20 * 1024 * 1024 + 1)), 413, 'file_too_large');

  await json(await s.creator.request('POST', `/api/sessions/${s.session.id}/grants`, { userId: s.host.user.id, role: 'viewer' }));
  await denied(await upload(chunk(Buffer.from('x'), 0, 1), s.host), 403, 'forbidden');
});

test('direct uploads are gone: an older connector that still offers them pairs as before, and no grant is made or checked', async t => {
  const f = await fixture(t); const s = await sharedSession(f);
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, fileUploads: true, directUploads: true } }));
  const stored = f.sqlite.prepare('SELECT capabilities_json FROM connectors WHERE id = ?').get(s.connector.connectorId) as { capabilities_json: string } | undefined;
  assert.ok(stored && !('directUploads' in JSON.parse(stored.capabilities_json)), stored?.capabilities_json);
  assert.equal((await s.creator.request('POST', `/api/sessions/${s.session.id}/uploads/direct`, { bodyHash: 'h'.repeat(43), size: 2 })).status, 404);
  const verify = await self(f, s.connector, 'uploads/verify', { grant: 'grant' });
  assert.ok([401, 404].includes(verify.status), `the verify route is gone: ${verify.status}`);
});

test('a host\'s owner starts a session directly on the host, without its configuration accepting that once its connector allows it, and its binding says so', async t => {
  const f = await fixture(t); const s = await privateWorkspace(f);
  const id = s.connector.connectorId; const config = `/api/connectors/${id}/config`;
  const accept = (hostSessions: boolean) => s.owner.request('PATCH', config, { hostSessions });
  const start = (body: Record<string, unknown>) => s.owner.request('POST', '/api/sessions', { ...s.input, ...body });
  const listed = async () => (await json<{ connectors: ConnectorInfo[] }>(await s.owner.request('GET', `/api/workspaces/${s.team.id}/connectors`))).connectors.find(item => item.id === id);

  await denied(await start({ hostEnvironment: 'yes' }), 400, 'invalid_input');
  await json(await accept(true));
  await denied(await start({ hostEnvironment: true }), 409, 'connector_update_required');
  assert.equal((await listed())?.hostSessions, undefined);
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, hostConfig: true } }));
  assert.equal((await listed())?.hostSessions, true);
  const memberView = (await json<{ connectors: ConnectorInfo[] }>(await s.member.request('GET', `/api/workspaces/${s.team.id}/connectors`))).connectors;
  assert.equal(memberView.find(item => item.id === id)?.hostSessions, undefined);
  const before = s.hub.requests.length;
  const { session } = await json<{ session: SessionRecord }>(await start({ hostEnvironment: true }), 201);
  assert.equal(session.hostEnvironment, true);
  const binding = JSON.parse(s.hub.requests[before]!.request.body) as RunnerBinding;
  assert.equal(binding.session.hostEnvironment, true, 'the host learns it from the immutable binding');
  assert.equal(f.sqlite.prepare('SELECT host_environment FROM sessions WHERE id = ?').get(session.id)!.host_environment, 1);
  const read = (await json<{ session: SessionRecord }>(await s.owner.request('GET', `/api/sessions/${session.id}`))).session;
  assert.equal(read.hostEnvironment, true);
  assert.equal(read.hostUnsandboxed, true, 'everyone who reads it learns it runs without isolation');
  const audit = f.sqlite.prepare(`SELECT detail_json FROM audit WHERE action = 'session.created' AND session_id = ?`).get(session.id)!;
  assert.equal(JSON.parse(String(audit.detail_json)).hostEnvironment, true);
  for (const body of [{}, { hostEnvironment: false }]) {
    const sandboxed = (await json<{ session: SessionRecord }>(await start(body), 201)).session;
    assert.equal(sandboxed.hostEnvironment, undefined);
    assert.equal(JSON.parse(s.hub.requests.at(-1)!.request.body).session.hostEnvironment, undefined);
  }
  await json(await accept(false));
  await denied(await start({ hostEnvironment: true }), 409, 'host_sessions_off');
  assert.equal((await listed())?.hostSessions, undefined);
  assert.equal((await json<{ session: SessionRecord }>(await s.owner.request('GET', `/api/sessions/${session.id}`))).session.hostEnvironment, true);
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, hostConfig: true, ownerHostSessions: true } }));
  assert.equal((await listed())?.hostSessions, true, 'its owner is offered sessions on the host whatever the host accepts from members');
  const own = (await json<{ session: SessionRecord }>(await start({ hostEnvironment: true }), 201)).session;
  assert.equal(own.hostEnvironment, true);
  assert.equal((JSON.parse(s.hub.requests.at(-1)!.request.body) as RunnerBinding).session.hostEnvironment, true);
  assert.equal((await json<{ connectors: ConnectorInfo[] }>(await s.member.request('GET', `/api/workspaces/${s.team.id}/connectors`))).connectors
    .find(item => item.id === id)?.hostSessions, undefined);
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { platform: 'darwin', sandbox: false, productionShell: false, unsandboxed: true, plainGit: true, hostConfig: true } }));
  await json(await accept(true));
  await denied(await start({ hostEnvironment: true }), 400, 'host_unsandboxed');
});

test('a session directly on its host works in the directory of the host its owner chose, which its binding carries', async t => {
  const f = await fixture(t); const s = await privateWorkspace(f);
  const start = (body: Record<string, unknown>) => s.owner.request('POST', '/api/sessions', { ...s.input, ...body });
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, hostConfig: true, ownerHostSessions: true } }));
  await denied(await start({ hostEnvironment: true, hostDirectory: '~/projects/app' }), 409, 'connector_update_required');
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...manifest.capabilities, hostConfig: true, ownerHostSessions: true, hostDirectories: true } }));
  for (const hostDirectory of ['projects/app', '', ' /srv/app', '/srv/\napp', 7, 'x'.repeat(1025)]) {
    await denied(await start({ hostEnvironment: true, hostDirectory }), 400, 'invalid_input');
  }
  await denied(await start({ hostDirectory: '/srv/app' }), 400, 'invalid_input');
  await denied(await start({ hostEnvironment: false, hostDirectory: '/srv/app' }), 400, 'invalid_input');
  const before = s.hub.requests.length;
  const { session } = await json<{ session: SessionRecord }>(await start({ hostEnvironment: true, hostDirectory: '~/projects/app' }), 201);
  assert.equal(session.hostDirectory, '~/projects/app');
  assert.equal((JSON.parse(s.hub.requests[before]!.request.body) as RunnerBinding).session.hostDirectory, '~/projects/app', 'the host learns it from the immutable binding');
  assert.equal((await json<{ session: SessionRecord }>(await s.owner.request('GET', `/api/sessions/${session.id}`))).session.hostDirectory, '~/projects/app');
  const audit = f.sqlite.prepare(`SELECT detail_json FROM audit WHERE action = 'session.created' AND session_id = ?`).get(session.id)!;
  assert.equal(JSON.parse(String(audit.detail_json)).hostDirectory, '~/projects/app');
  const own = (await json<{ session: SessionRecord }>(await start({ hostEnvironment: true }), 201)).session;
  assert.equal(own.hostDirectory, undefined, 'left out, the session works in its own worktree');
  assert.equal((JSON.parse(s.hub.requests.at(-1)!.request.body) as RunnerBinding).session.hostDirectory, undefined);
});

test('a host\'s folders are listed for choosing a session\'s directory only to its owner and members granted sessions on it, through a host-level ticket', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const id = s.connector.connectorId; const path = `/api/connectors/${id}/directories`;
  const listing = { path: '/home/host', parent: '/home', home: '/home/host', entries: [{ name: 'app', path: '/home/host/app' }], truncated: false, usable: true };
  let reply: unknown = { directories: listing };
  const relayed = rpcHub(f, s.connector, () => Response.json(reply));
  const capabilities = { ...manifest.capabilities, hostConfig: true, hostCommands: true, hostGrants: true, hostSessionGrants: true, ownerHostSessions: true, hostDirectories: true };
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities }));
  await denied(await s.host.request('GET', path), 409, 'connector_update_required');
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...capabilities, hostDirectoryBrowser: true } }));

  assert.deepEqual(await json(await s.host.request('GET', path)), { directories: listing });
  const envelope = relayed.at(-1)!;
  assert.equal(envelope.request.path, '/v1/directories');
  assert.equal(envelope.request.method, 'POST');
  assert.deepEqual(JSON.parse(envelope.request.body), { path: '~' }, 'it starts in the home of the host\'s user');
  assert.equal(envelope.request.ticket.action, 'directories');
  assert.equal(envelope.request.ticket.sessionId, 'directories');
  assert.equal(envelope.request.ticket.actorId, s.host.user.id);
  assert.equal(envelope.request.ticket.ownerId, s.host.user.id);
  await json(await s.host.request('GET', `${path}?path=${encodeURIComponent('/srv/app')}`));
  assert.deepEqual(JSON.parse(relayed.at(-1)!.request.body), { path: '/srv/app' });
  for (const refused of ['relative/path', ' /srv', '/srv/\napp', 'x'.repeat(1025)]) {
    await denied(await s.host.request('GET', `${path}?path=${encodeURIComponent(refused)}`), 400, 'invalid_path');
  }
  const asked = relayed.length;

  await denied(await s.creator.request('GET', path), 403, 'host_owner_required');
  await denied(await s.admin.request('GET', path), 403, 'host_owner_required');
  const grants = `/api/connectors/${id}/host-grants/${s.team.id}`;
  await json(await s.host.request('PUT', grants, { level: 'auto', userId: s.creator.user.id }));
  await denied(await s.creator.request('GET', path), 403, 'host_owner_required');
  await json(await s.host.request('PUT', grants, { level: 'auto', userId: s.creator.user.id, hostSessions: true }));
  await denied(await s.creator.request('GET', path), 409, 'host_sessions_off');
  assert.equal(relayed.length, asked, 'the host never hears of a request the server refused');
  await json(await s.host.request('PATCH', `/api/connectors/${id}/config`, { hostSessions: true }));
  assert.deepEqual(await json(await s.creator.request('GET', path)), { directories: listing });
  assert.equal(relayed.at(-1)!.request.ticket.actorId, s.creator.user.id);
  assert.equal(relayed.at(-1)!.request.ticket.ownerId, s.host.user.id);

  reply = { directories: { ...listing, path: 'relative' } };
  await denied(await s.creator.request('GET', path), 502, 'invalid_runner_response');
  reply = { directories: { path: '/nope', parent: '/', home: '/home/host', problem: 'missing' } };
  assert.deepEqual(await json(await s.creator.request('GET', path)), reply);

  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...capabilities, hostDirectoryBrowser: true, hostSessionGrants: false } }));
  await denied(await s.creator.request('GET', path), 409, 'host_sessions_unavailable');
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...capabilities, hostDirectoryBrowser: true } }));
  const removed = await s.host.request('DELETE', `${grants}?userId=${s.creator.user.id}`);
  assert.equal(removed.status, 204);
  await denied(await s.creator.request('GET', path), 403, 'host_owner_required');
  await denied(await s.creator.request('GET', '/api/connectors/missing-host/directories'), 403, 'permission_revoked');
});

test('a member it is shared with starts sessions directly on a host only with a grant from its owner that includes them', async t => {
  const f = await fixture(t); const s = await sharedHost(f);
  const id = s.connector.connectorId; const grants = `/api/connectors/${id}/host-grants/${s.team.id}`;
  const capabilities = { ...manifest.capabilities, hostConfig: true, hostCommands: true, hostGrants: true };
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities }));
  await json(await s.host.request('PATCH', `/api/connectors/${id}/config`, { hostSessions: true }));
  const start = () => s.creator.request('POST', '/api/sessions', { ...s.input, trustedConnectorId: id, hostEnvironment: true });
  const offered = async () => (await json<{ connectors: ConnectorInfo[] }>(await s.creator.request('GET', `/api/workspaces/${s.team.id}/connectors`))).connectors
    .find(item => item.id === id)?.hostSessions;
  const onHost = () => f.sqlite.prepare('SELECT COUNT(*) AS n FROM sessions WHERE host_environment = 1').get()!.n;

  assert.equal(await offered(), undefined);
  await denied(await start(), 403, 'host_owner_required');
  await json(await s.host.request('PUT', grants, { level: 'auto', userId: s.creator.user.id }));
  assert.equal(await offered(), undefined);
  await denied(await start(), 403, 'host_owner_required');
  await denied(await s.host.request('PUT', grants, { level: 'auto', userId: s.creator.user.id, hostSessions: 'yes' }), 400, 'invalid_grant');

  await json(await s.host.request('PUT', `/api/connectors/${id}/admins/${s.admin.user.id}`));
  await denied(await s.admin.request('PUT', grants, { level: 'auto', userId: s.creator.user.id, hostSessions: true }), 403, 'host_owner_required');
  const given = await json<{ hostGrants: HostCommandGrant[] }>(await s.host.request('PUT', grants, { level: 'auto', userId: s.creator.user.id, hostSessions: true }));
  assert.equal(given.hostGrants.find(grant => grant.userId === s.creator.user.id)?.hostSessions, true);
  const kept = await json<{ hostGrants: HostCommandGrant[] }>(await s.admin.request('PUT', grants, { level: 'auto', userId: s.creator.user.id }));
  assert.equal(kept.hostGrants.find(grant => grant.userId === s.creator.user.id)?.hostSessions, true, 'an admin changing its level keeps them');
  const audit = f.sqlite.prepare(`SELECT detail_json FROM audit WHERE action = 'host.grant.set' ORDER BY created_at DESC, rowid DESC LIMIT 1`).get()!;
  assert.equal(JSON.parse(String(audit.detail_json)).hostSessions, true);

  assert.equal(await offered(), undefined);
  await denied(await start(), 409, 'connector_update_required');
  assert.equal(onHost(), 0);
  await json(await self(f, s.connector, 'manifest', { ...manifest, capabilities: { ...capabilities, hostSessionGrants: true, ownerHostSessions: true } }));
  assert.equal(await offered(), true);
  const { session } = await json<{ session: SessionRecord }>(await start(), 201);
  assert.equal(session.hostEnvironment, true);
  assert.equal(session.ownerId, s.creator.user.id);
  assert.equal((JSON.parse(s.hub.requests.at(-1)!.request.body) as RunnerBinding).session.hostEnvironment, true);

  const asked = (body: Record<string, unknown>) => self(f, s.connector, 'authorize', { ...authorization(session), permission: 'write', ...body });
  const reply = await json<{ hostCommands?: string; hostSessions?: true }>(await asked({ host: true, hostSessions: true }));
  assert.deepEqual([reply.hostCommands, reply.hostSessions], ['auto', true]);
  assert.equal(Object.hasOwn(await json(await asked({ host: true })), 'hostSessions'), false);
  await denied(await asked({ hostSessions: true }), 400, 'invalid_authorization');

  await json(await s.admin.request('PUT', grants, { level: 'auto', userId: s.creator.user.id, hostSessions: false }));
  assert.equal(Object.hasOwn(await json(await asked({ host: true, hostSessions: true })), 'hostSessions'), false);
  assert.equal(await offered(), undefined);
  await denied(await start(), 403, 'host_owner_required');
  await json(await s.host.request('PUT', grants, { level: 'auto', hostSessions: true }));
  assert.equal(await offered(), true, 'a workspace-wide grant counts too');
  await json(await s.host.request('PATCH', `/api/connectors/${id}/config`, { hostSessions: false }));
  assert.equal(await offered(), undefined);
  await denied(await start(), 409, 'host_sessions_off');
  assert.equal(onHost(), 1);
});

test('the web tools are retired: hosts that still carry them are never offered them, and their searches are refused', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('No search provider is called'); });
  const owner = s.session.ownerId;
  await denied(await self(f, s.connector, 'web/search', { sessionId: s.session.id, actorId: owner, admissionId: admit(f, s.session.id, owner),
    callId: 'call-1', query: 'pikibun' }), 410, 'web_search_retired');
  assert.equal(fetch.mock.callCount(), 0);
});

function notionFake(t: TestContext, tokens: Record<string, string>) {
  const ids = { root: '11111111-1111-4111-8111-111111111111', child: '22222222-2222-4222-8222-222222222222', block: '33333333-3333-4333-8333-333333333333',
    nested: '44444444-4444-4444-8444-444444444444', database: '55555555-5555-4555-8555-555555555555', row: '66666666-6666-4666-8666-666666666666',
    outside: '77777777-7777-4777-8777-777777777777' };
  const page = (id: string, title: string, parent: Record<string, unknown>) => ({ object: 'page', id, url: `https://www.notion.so/${title}-${id.replace(/-/g, '')}`,
    last_edited_time: '2026-10-01T00:00:00.000Z', parent, properties: { Name: { type: 'title', title: [{ plain_text: title }] } } });
  const text = (content: string, annotations: Record<string, boolean> = {}) => [{ plain_text: content, annotations, href: null }];
  const routes: Record<string, () => Response> = {
    'GET /users/me': () => Response.json({ object: 'user', id: 'bot', type: 'bot', name: 'Pikibun', bot: { workspace_name: 'Acme' } }),
    [`GET /pages/${ids.root}`]: () => Response.json(page(ids.root, 'Specs', { type: 'workspace', workspace: true })),
    [`GET /pages/${ids.child}`]: () => Response.json(page(ids.child, 'Design', { type: 'page_id', page_id: ids.root })),
    [`GET /blocks/${ids.block}`]: () => Response.json({ object: 'block', id: ids.block, type: 'toggle', parent: { type: 'page_id', page_id: ids.child } }),
    [`GET /pages/${ids.nested}`]: () => Response.json(page(ids.nested, 'Nested', { type: 'block_id', block_id: ids.block })),
    [`GET /pages/${ids.outside}`]: () => Response.json(page(ids.outside, 'Payroll', { type: 'workspace', workspace: true })),
    [`GET /pages/${ids.database}`]: () => Response.json({ object: 'error', status: 400, code: 'validation_error' }, { status: 400 }),
    [`GET /databases/${ids.database}`]: () => Response.json({ object: 'database', id: ids.database, url: `https://www.notion.so/${ids.database.replace(/-/g, '')}`,
      title: [{ plain_text: 'Tasks' }], last_edited_time: '2026-10-02T00:00:00.000Z', parent: { type: 'page_id', page_id: ids.root } }),
    [`POST /databases/${ids.database}/query`]: () => Response.json({ results: [page(ids.row, 'Write the spec', { type: 'database_id', database_id: ids.database })], has_more: false, next_cursor: null }),
    [`GET /blocks/${ids.root}/children?page_size=100`]: () => Response.json({ has_more: false, next_cursor: null, results: [
      { object: 'block', id: 'b1', type: 'heading_1', has_children: false, heading_1: { rich_text: text('Goals') } },
      { object: 'block', id: 'b2', type: 'paragraph', has_children: false, paragraph: { rich_text: text('Ship it', { bold: true }) } },
      { object: 'block', id: 'b3', type: 'bulleted_list_item', has_children: true, bulleted_list_item: { rich_text: text('First') } },
      { object: 'block', id: ids.child, type: 'child_page', has_children: true, child_page: { title: 'Design' } },
      { object: 'block', id: ids.database, type: 'child_database', has_children: false, child_database: { title: 'Tasks' } },
      { object: 'block', id: 'b4', type: 'code', has_children: false, code: { language: 'typescript', rich_text: text('const a = 1;') } },
    ] }),
    'GET /blocks/b3/children?page_size=100': () => Response.json({ has_more: false, next_cursor: null, results: [
      { object: 'block', id: 'b5', type: 'to_do', has_children: false, to_do: { checked: true, rich_text: text('Nested item') } },
    ] }),
    [`GET /blocks/${ids.nested}/children?page_size=100`]: () => Response.json({ has_more: false, next_cursor: null, results: [
      { object: 'block', id: 'b6', type: 'paragraph', has_children: false, paragraph: { rich_text: text('Deep down') } },
    ] }),
  };
  const calls: { route: string; token: string | null }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    assert.ok(url.startsWith('https://api.notion.com/v1/'), `unexpected call ${url}`);
    assert.equal(init?.redirect, 'manual');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('notion-version'), '2022-06-28');
    const token = headers.get('authorization')?.replace(/^Bearer /, '') ?? null;
    const route = `${init?.method ?? 'GET'} ${url.slice('https://api.notion.com/v1'.length)}`;
    calls.push({ route, token });
    if (!token || !Object.values(tokens).includes(token)) return Response.json({ object: 'error', code: 'unauthorized' }, { status: 401 });
    const answer = routes[route];
    return answer ? answer() : Response.json({ object: 'error', code: 'object_not_found' }, { status: 404 });
  });
  return { ids, calls };
}

test('owners and admins bind Notion pages as workspace sources; sessions read them, and only them, with their owner\'s own Notion account', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'source_read']);
  const tokens = { admin: 'ntn_admin_secret_0123456789abcdef', creator: 'ntn_creator_secret_0123456789abcdef' };
  const notion = notionFake(t, tokens);
  const owner = s.session.ownerId;
  await denied(await s.admin.request('PUT', '/api/source-accounts/notion', { token: 'short' }), 400, 'invalid_source_account');
  await denied(await s.admin.request('PUT', '/api/source-accounts/notion', { token: 'ntn_wrong_secret_0123456789abcdef' }), 403, 'source_account_rejected');
  await denied(await s.admin.request('POST', `/api/workspaces/${s.team.id}/sources`, { kind: 'notion', target: notion.ids.root }), 409, 'source_account_required');
  const connected = await json<{ provider: string; name: string }>(await s.admin.request('PUT', '/api/source-accounts/notion', { token: tokens.admin }));
  assert.deepEqual([connected.provider, connected.name], ['notion', 'Acme']);
  assert.equal((await json<{ accounts: unknown[] }>(await s.admin.request('GET', '/api/source-accounts'))).accounts.length, 1);
  assert.equal((await json<{ accounts: unknown[] }>(await s.creator.request('GET', '/api/source-accounts'))).accounts.length, 0);

  await denied(await s.host.request('POST', `/api/workspaces/${s.team.id}/sources`, { kind: 'notion', target: notion.ids.root }), 403, 'forbidden');
  await denied(await s.admin.request('POST', `/api/workspaces/${s.team.id}/sources`, { kind: 'notion', target: 'https://example.com/page' }), 400, 'invalid_source');
  await denied(await s.admin.request('POST', `/api/workspaces/${s.team.id}/sources`, { kind: 'drive', target: notion.ids.root }), 400, 'invalid_source');
  const { source, extensions: added } = await json<{ source: WorkspaceDocumentSource; extensions?: string[] }>(await s.admin.request('POST', `/api/workspaces/${s.team.id}/sources`,
    { kind: 'notion', target: `https://www.notion.so/acme/Specs-${notion.ids.root.replace(/-/g, '')}?pvs=4` }), 201);
  assert.deepEqual([source.kind, source.itemId, source.itemType, source.title], ['notion', notion.ids.root, 'page', 'Specs']);
  assert.deepEqual(added, ['piki:notion'], 'the workspace\'s first Notion source brings the extension that reads it');
  await denied(await s.admin.request('POST', `/api/workspaces/${s.team.id}/sources`, { kind: 'notion', target: notion.ids.root }), 409, 'source_exists');
  assert.deepEqual((await json<{ sources: WorkspaceDocumentSource[] }>(await s.creator.request('GET', `/api/workspaces/${s.team.id}/sources`))).sources.map(item => item.id), [source.id]);
  assert.equal((await json<{ sources: number }>(await s.creator.request('GET', `/api/workspaces/${s.team.id}/repositories`))).sources, 2);
  const grant = await json<{ sources: unknown[] }>(await self(f, s.connector, 'network', { sessionId: s.session.id }));
  assert.deepEqual(grant.sources, [{ id: source.id, kind: 'notion', type: 'page', title: 'Specs' }]);

  const admissionId = admit(f, s.session.id, owner);
  const read = (body: Record<string, unknown> = {}, admission = admissionId) => self(f, s.connector, 'sources/read', {
    sessionId: s.session.id, actorId: owner, admissionId: admission, callId: 'call-1', source: source.id, ...body,
  });
  await denied(await read({}, admit(f, s.session.id, owner, { mode: 'ask' })), 403, 'source_read_not_admitted');
  await denied(await read(), 409, 'source_account_required');
  await json(await s.creator.request('PUT', '/api/source-accounts/notion', { token: tokens.creator }));
  const before = notion.calls.length;
  const root = await json<SourceReadView>(await read());
  assert.ok(notion.calls.slice(before).every(call => call.token === tokens.creator));
  assert.deepEqual([root.title, root.type, root.truncated], ['Specs', 'page', false]);
  assert.equal(root.content, `# Goals\n**Ship it**\n- First\n  - [x] Nested item\n[Page: Design] (id ${notion.ids.child})\n[Database: Tasks] (id ${notion.ids.database})\n\`\`\`typescript\nconst a = 1;\n\`\`\``);
  assert.deepEqual(root.entries, [{ id: notion.ids.child, type: 'page', title: 'Design' }, { id: notion.ids.database, type: 'database', title: 'Tasks' }]);
  const tasks = await json<SourceReadView>(await read({ item: notion.ids.database }));
  assert.deepEqual(tasks.entries?.map(row => row.title), ['Write the spec']);
  const nested = await json<SourceReadView>(await read({ item: `https://www.notion.so/Nested-${notion.ids.nested.replace(/-/g, '')}` }));
  assert.equal(nested.content, 'Deep down');
  await denied(await read({ item: notion.ids.outside }), 403, 'source_outside');
  await denied(await read({ item: 'not a page' }), 400, 'invalid_input');
  await denied(await read({ source: 'shared-repository' }), 404, 'source_not_found');
  const audits = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'source.read'").all().map(row => JSON.parse(String(row.detail_json)));
  assert.deepEqual(audits.map(item => item.item), [notion.ids.root, notion.ids.database, notion.ids.nested]);
  const everything = JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all()) + JSON.stringify(f.sqlite.prepare('SELECT * FROM source_accounts').all());
  assert.ok(!everything.includes(tokens.admin) && !everything.includes(tokens.creator), 'Tokens are stored only encrypted and never audited');

  await denied(await s.admin.request('DELETE', `/api/workspaces/${s.team.id}/sources/shared-repository`), 409, 'invalid_source');
  await denied(await s.host.request('DELETE', `/api/workspaces/${s.team.id}/sources/${source.id}`), 403, 'forbidden');
  await json(await s.admin.request('DELETE', `/api/workspaces/${s.team.id}/sources/${source.id}`));
  await denied(await read(), 404, 'source_not_found');
  assert.deepEqual((await json<{ sources: unknown[] }>(await self(f, s.connector, 'network', { sessionId: s.session.id }))).sources, []);
  await json(await s.creator.request('DELETE', '/api/source-accounts/notion'));
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM source_accounts WHERE user_id = ?').get(s.creator.user.id)!.n, 0);
});

test('a source an admin sets to read as the workspace reads with the workspace\'s Notion connection, and only then', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'source_read']);
  const tokens = { bot: 'ntn_workspace_bot_0123456789abcdef', creator: 'ntn_creator_secret_0123456789abcdef' };
  const notion = notionFake(t, tokens);
  const path = `/api/workspaces/${s.team.id}/connections`;
  await denied(await s.creator.request('POST', path, { family: 'document', provider: 'notion', token: tokens.bot }), 403, 'forbidden');
  await denied(await s.admin.request('POST', path, { family: 'document', provider: 'notion', token: 'ntn_wrong_secret_0123456789abcdef' }), 403, 'source_account_rejected');
  await denied(await s.admin.request('POST', path, { family: 'document', provider: 'dropbox', token: 'x'.repeat(40) }), 400, 'invalid_workspace_connection');
  await denied(await s.admin.request('POST', path, { family: 'svn', provider: 'notion', token: tokens.bot }), 400, 'invalid_workspace_connection');
  const { connection } = await json<{ connection: WorkspaceConnection }>(await s.admin.request('POST', path, { family: 'document', provider: 'notion', token: tokens.bot }), 201);
  assert.deepEqual([connection.family, connection.provider, connection.host, connection.name, connection.sources], ['document', 'notion', '', 'Acme', 0]);
  const listed = await s.creator.request('GET', path);
  const listedText = await listed.clone().text();
  assert.deepEqual((await json<{ connections: WorkspaceConnection[] }>(listed)).connections.map(item => item.id), [connection.id]);
  assert.ok(!listedText.includes(tokens.bot) && !listedText.includes('ciphertext'));
  assert.equal((await json<{ connection: WorkspaceConnection }>(await s.admin.request('POST', path, { family: 'document', provider: 'notion', token: tokens.bot }))).connection.id, connection.id);

  const { source } = await json<{ source: WorkspaceDocumentSource }>(await s.admin.request('POST', `/api/workspaces/${s.team.id}/sources`,
    { kind: 'notion', target: notion.ids.root, readAs: 'workspace' }), 201);
  assert.equal(source.readAs, 'workspace');
  assert.equal((await json<{ connections: WorkspaceConnection[] }>(await s.creator.request('GET', path))).connections[0]!.sources, 1);

  const owner = s.session.ownerId;
  const admissionId = admit(f, s.session.id, owner);
  const read = () => self(f, s.connector, 'sources/read', { sessionId: s.session.id, actorId: owner, admissionId, callId: 'call-1', source: source.id });
  const before = notion.calls.length;
  assert.equal((await json<SourceReadView>(await read())).title, 'Specs');
  assert.ok(notion.calls.slice(before).every(call => call.token === tokens.bot));
  const audit = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'source.read'").all().map(row => JSON.parse(String(row.detail_json)));
  assert.deepEqual(audit.map(item => item.readAs), ['workspace']);

  const extensions = `/api/workspaces/${s.team.id}/extensions`;
  const turn = async (source: string, enabled: boolean) => json(await s.admin.request('PUT', extensions, { source, enabled, tools: 'approval', settings: {} }));
  await turn('piki:notion', false);
  const quiet = notion.calls.length;
  const off = await read();
  await denied(off, 403, 'source_kind_off');
  assert.equal(notion.calls.length, quiet, 'nothing reached Notion');
  await turn('piki:notion', true);
  await turn('piki:google-drive', false);
  assert.equal((await json<SourceReadView>(await read())).title, 'Specs');
  await json(await s.admin.request('DELETE', `${extensions}?source=piki%3Anotion`));
  await denied(await read(), 403, 'source_kind_off');
  await turn('piki:sources', true);
  await denied(await read(), 403, 'source_kind_off');
  await turn('piki:notion', true);
  assert.equal((await json<SourceReadView>(await read())).title, 'Specs', 'added again, it is on');
  for (const source of ['piki:google-drive', 'piki:sources']) await json(await s.admin.request('DELETE', `${extensions}?source=${encodeURIComponent(source)}`));
  const reads = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'source.read'").all().length;

  const inner = globalThis.fetch;
  let flipped = false;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!flipped) { flipped = true; f.sqlite.prepare("UPDATE source_read_settings SET read_as = 'members' WHERE source_id = ?").run(source.id); }
    return inner(input, init);
  });
  await denied(await read(), 409, 'source_read_as_changed');
  assert.ok(flipped);
  f.sqlite.prepare("UPDATE source_read_settings SET read_as = 'workspace' WHERE source_id = ?").run(source.id);
  assert.deepEqual(f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'source.read'").all().length, reads, 'The refused read is not audited as a read');

  await denied(await s.admin.request('DELETE', `${path}/${connection.id}`), 409, 'workspace_connection_in_use');
  await denied(await s.creator.request('PUT', `/api/workspaces/${s.team.id}/sources/${source.id}/read-as`, { readAs: 'members' }), 403, 'forbidden');
  await denied(await s.admin.request('PUT', `/api/workspaces/${s.team.id}/sources/${source.id}/read-as`, { readAs: 'bot' }), 400, 'invalid_read_as');
  assert.deepEqual(await json(await s.admin.request('PUT', `/api/workspaces/${s.team.id}/sources/${source.id}/read-as`, { readAs: 'members' })), { readAs: 'members' });
  await denied(await read(), 409, 'source_account_required');
  await json(await s.creator.request('PUT', '/api/source-accounts/notion', { token: tokens.creator }));
  const mine = notion.calls.length;
  await json<SourceReadView>(await read());
  assert.ok(notion.calls.slice(mine).every(call => call.token === tokens.creator));

  assert.equal((await s.admin.request('DELETE', `${path}/${connection.id}`)).status, 204);
  await denied(await s.admin.request('PUT', `/api/workspaces/${s.team.id}/sources/${source.id}/read-as`, { readAs: 'workspace' }), 409, 'workspace_connection_required');
  await denied(await s.admin.request('POST', `/api/workspaces/${s.team.id}/sources`, { kind: 'notion', target: notion.ids.child, readAs: 'workspace' }), 409, 'workspace_connection_required');
  const everything = JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all()) + JSON.stringify(f.sqlite.prepare('SELECT * FROM workspace_connections').all());
  assert.ok(!everything.includes(tokens.bot), 'The secret is stored only encrypted and never audited');
  const actions = f.sqlite.prepare("SELECT action FROM audit WHERE action LIKE 'workspace.connection.%' OR action = 'workspace.source.read_as' ORDER BY created_at").all().map(row => row.action);
  assert.deepEqual(actions.sort(), ['workspace.connection.connected', 'workspace.connection.connected', 'workspace.connection.removed', 'workspace.source.read_as']);
});

test('source reads need source_read among the tools of the session owner\'s group', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const tokens = { admin: 'ntn_admin_secret_0123456789abcdef' };
  const notion = notionFake(t, tokens);
  await json(await s.admin.request('PUT', '/api/source-accounts/notion', { token: tokens.admin }));
  const { source } = await json<{ source: WorkspaceDocumentSource }>(await s.admin.request('POST', `/api/workspaces/${s.team.id}/sources`, { kind: 'notion', target: notion.ids.root }), 201);
  const before = notion.calls.length;
  const admissionId = admit(f, s.session.id, s.session.ownerId);
  const read = () => self(f, s.connector, 'sources/read', { sessionId: s.session.id, actorId: s.session.ownerId, admissionId, callId: 'call-1', source: source.id });
  await inGroup(s.admin, s.team.id, s.creator, 'Readers', ['identity', 'read_file']);
  await denied(await read(), 403, 'tool_not_in_group');
  await inGroup(s.admin, s.team.id, s.creator, 'All tools', [...groupTools]);
  await denied(await read(), 409, 'source_account_required');
  assert.equal(notion.calls.length, before);
});

test('a workspace whose only source is a Notion page can be shared with hosts and start sessions', async t => {
  const f = await fixture(t);
  const admin = await f.client('docs-admin'); const host = await f.githubClient();
  const docs = await workspace(admin);
  await addMember(admin, docs.id, host);
  const connector = await connect(f, host);
  await denied(await host.request('PUT', `/api/connectors/${connector.connectorId}/shares/${docs.id}`), 409, 'workspace_repositories_required');
  const tokens = { admin: 'ntn_admin_secret_0123456789abcdef' };
  const notion = notionFake(t, tokens);
  await json(await admin.request('PUT', '/api/source-accounts/notion', { token: tokens.admin }));
  await json(await admin.request('POST', `/api/workspaces/${docs.id}/sources`, { kind: 'notion', target: notion.ids.root }), 201);
  assert.deepEqual(await json(await host.request('GET', `/api/workspaces/${docs.id}/repositories`)), { repositories: [], required: true, sources: 1 });
  await json(await host.request('PUT', `/api/connectors/${connector.connectorId}/shares/${docs.id}`));
  const { models } = await json<{ models: ModelDefinition[] }>(await host.request('GET', `/api/workspaces/${docs.id}/models`));
  provisionHub(f);
  const { session } = await json<{ session: SessionRecord }>(await host.request('POST', '/api/sessions', { workspaceId: docs.id, modelId: models[0]!.id, title: 'Summarize the specs' }), 201);
  assert.equal(session.status, 'ready');
});

test('a connector reads the tools this server defines as data, only with its own credential', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const answer = await json<{ tools: unknown[]; clis: unknown }>(await self(f, s.connector, 'tools', {}));
  const { tools } = answer;
  assert.deepEqual(parseToolDefinitions({ tools }), bundledToolDefinitions, 'they parse as a connector parses them, unchanged');
  assert.deepEqual(parseToolDefinitions(answer), bundledToolDefinitions, 'an older connector reads the same tools, passing over the CLI definitions beside them');
  assert.deepEqual(parseCliDefinitions(answer.clis), bundledCliDefinitions.map(withoutCliHints));
  assert.ok((answer.clis as Record<string, unknown>[]).every(cli => !('hints' in cli)), 'a connector that doesn\'t ask for hints gets none: an older one passes over a definition with a key it doesn\'t know');
  const hinted = await json<{ clis: unknown }>(await self(f, s.connector, 'tools', { cliHints: true, somethingLater: true }));
  assert.deepEqual(parseCliDefinitions(hinted.clis), bundledCliDefinitions);
  assert.ok(bundledCliDefinitions.some(cli => cli.hints?.length), 'and one that asks gets them');
  assert.deepEqual(tools.map(tool => (tool as { name: string }).name), ['node', 'rust', 'go', 'dotnet', 'make', 'source_read', 'workspace', 'memory']);
  await denied(await s.creator.request('POST', '/api/connectors/self/tools', {}), 401, 'connector_authentication_required');
});

function dropboxFake(t: TestContext) {
  const issued = new Map<string, { verifier: string; refresh: string }>();
  const access = new Set<string>();
  const calls: { url: string; authorization: string | null; body: string }[] = [];
  let serial = 0;
  const challenges = new Map<string, string>();
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : '';
    const authorization = new Headers(init?.headers).get('authorization');
    calls.push({ url, authorization, body });
    assert.equal(init?.redirect, 'manual');
    if (url === 'https://api.dropboxapi.com/oauth2/token') {
      const form = new URLSearchParams(body);
      assert.equal(form.get('client_id'), 'dropbox-app-key');
      assert.equal(form.get('client_secret'), 'dropbox-app-secret');
      if (form.get('grant_type') === 'authorization_code') {
        const code = form.get('code')!;
        const challenge = challenges.get(code);
        assert.equal(form.get('redirect_uri'), `${origin}/api/source-accounts/dropbox/oauth/callback`);
        if (!challenge || createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== challenge) return Response.json({ error: 'invalid_grant' }, { status: 400 });
        challenges.delete(code);
        const token = `sl.access-${++serial}`; const refresh = `refresh-${serial}`;
        access.add(token); issued.set(refresh, { verifier: '', refresh });
        return Response.json({ access_token: token, refresh_token: refresh, expires_in: 14400, token_type: 'bearer' });
      }
      if (form.get('grant_type') === 'refresh_token' && issued.has(form.get('refresh_token')!)) {
        const token = `sl.access-${++serial}`;
        access.add(token);
        return Response.json({ access_token: token, expires_in: 14400, token_type: 'bearer' });
      }
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    const token = authorization?.replace(/^Bearer /, '') ?? '';
    if (!access.has(token)) return Response.json({ error: 'expired_access_token' }, { status: 401 });
    if (url === 'https://api.dropboxapi.com/2/users/get_current_account') return Response.json({ email: 'creator@example.test', name: { display_name: 'Creator' } });
    const folder = { '.tag': 'folder', id: 'id:folder00001', name: 'Specs', path_lower: '/specs', path_display: '/Specs' };
    const notes = { '.tag': 'file', id: 'id:notes000001', name: 'notes.md', path_lower: '/specs/notes.md', path_display: '/Specs/notes.md', server_modified: '2026-10-01T00:00:00Z' };
    const payroll = { '.tag': 'file', id: 'id:payroll0001', name: 'payroll.md', path_lower: '/hr/payroll.md', path_display: '/HR/payroll.md' };
    if (url === 'https://api.dropboxapi.com/2/files/get_metadata') {
      const path = JSON.parse(body).path;
      const found = [folder, notes, payroll].find(item => item.id === path || item.path_lower === String(path).toLowerCase());
      return found ? Response.json(found) : Response.json({ error_summary: 'path/not_found/' }, { status: 409 });
    }
    if (url === 'https://api.dropboxapi.com/2/files/list_folder') return Response.json({ entries: [notes], has_more: false, cursor: 'c' });
    if (url === 'https://content.dropboxapi.com/2/files/download') {
      assert.equal(JSON.parse(new Headers(init?.headers).get('dropbox-api-arg')!).path, 'id:notes000001');
      return new Response('# Notes\nShip it.');
    }
    return assert.fail(`unexpected Dropbox call ${url}`);
  });
  return { calls, challenges, access };
}

async function dropboxSignIn(f: Fixture, client: Client, dropbox: ReturnType<typeof dropboxFake>, code: string) {
  const start = await client.request('GET', '/api/source-accounts/dropbox/oauth/start');
  assert.equal(start.status, 302);
  const location = new URL(start.headers.get('location')!);
  assert.equal(`${location.origin}${location.pathname}`, 'https://www.dropbox.com/oauth2/authorize');
  assert.equal(location.searchParams.get('client_id'), 'dropbox-app-key');
  assert.equal(location.searchParams.get('redirect_uri'), `${origin}/api/source-accounts/dropbox/oauth/callback`);
  assert.equal(location.searchParams.get('token_access_type'), 'offline');
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  const state = location.searchParams.get('state')!;
  const cookie = start.headers.get('set-cookie')!.match(/test-source-oauth=([^;]+)/)![1];
  assert.equal(cookie, state);
  dropbox.challenges.set(code, location.searchParams.get('code_challenge')!);
  return { state, callback: (query: Record<string, string>, withCookie = true) => client.request('GET', `/api/source-accounts/dropbox/oauth/callback?${new URLSearchParams(query)}`,
    undefined, withCookie ? { Cookie: `${client.cookie}; test-source-oauth=${state}` } : {}) };
}

function returned(response: Response) {
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location')!);
  assert.equal(location.origin, origin);
  assert.equal(location.hash, '#/settings/profile');
  return { result: location.searchParams.get('result'), reason: location.searchParams.get('reason') };
}

test('members connect Dropbox by signing in; the state, PKCE and the member are checked, and tokens are refreshed on the control plane', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity', 'source_read']);
  const dropbox = dropboxFake(t);
  assert.deepEqual((await json<{ oauth: string[] }>(await s.creator.request('GET', '/api/source-accounts'))).oauth, []);
  await denied(await s.creator.request('GET', '/api/source-accounts/dropbox/oauth/start'), 404, 'oauth_unavailable');
  Object.assign(f.env, { DROPBOX_CLIENT_ID: 'dropbox-app-key', DROPBOX_CLIENT_SECRET: 'dropbox-app-secret' });
  assert.deepEqual((await json<{ oauth: string[] }>(await s.creator.request('GET', '/api/source-accounts'))).oauth, ['dropbox']);
  await denied(await s.creator.request('PUT', '/api/source-accounts/dropbox', { token: 'x'.repeat(40) }), 400, 'oauth_required');

  const flow = await dropboxSignIn(f, s.creator, dropbox, 'code-1');
  assert.deepEqual(returned(await flow.callback({ code: 'code-1', state: flow.state }, false)), { result: 'error', reason: 'invalid_state' });
  const admins = await dropboxSignIn(f, s.admin, dropbox, 'code-2');
  assert.deepEqual(returned(await s.creator.request('GET', `/api/source-accounts/dropbox/oauth/callback?code=code-2&state=${admins.state}`, undefined,
    { Cookie: `${s.creator.cookie}; test-source-oauth=${admins.state}` })), { result: 'error', reason: 'invalid_state' });
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM source_accounts WHERE provider = 'dropbox'").get()!.n, 0);
  const second = await dropboxSignIn(f, s.creator, dropbox, 'code-3');
  dropbox.challenges.set('code-3', 'not-the-challenge');
  assert.deepEqual(returned(await second.callback({ code: 'code-3', state: second.state })), { result: 'error', reason: 'source_account_rejected' });
  const declined = await dropboxSignIn(f, s.creator, dropbox, 'code-4');
  assert.deepEqual(returned(await declined.callback({ error: 'access_denied', state: declined.state })), { result: 'error', reason: 'access_denied' });

  const good = await dropboxSignIn(f, s.creator, dropbox, 'code-5');
  assert.deepEqual(returned(await good.callback({ code: 'code-5', state: good.state })), { result: 'connected', reason: null });
  assert.deepEqual(returned(await good.callback({ code: 'code-5', state: good.state })), { result: 'error', reason: 'invalid_state' });
  const { accounts } = await json<{ accounts: { provider: string; method: string; name: string }[] }>(await s.creator.request('GET', '/api/source-accounts'));
  assert.deepEqual(accounts.map(account => [account.provider, account.method, account.name]), [['dropbox', 'oauth', 'creator@example.test']]);

  const adminFlow = await dropboxSignIn(f, s.admin, dropbox, 'code-6');
  assert.deepEqual(returned(await adminFlow.callback({ code: 'code-6', state: adminFlow.state })), { result: 'connected', reason: null });
  const { source } = await json<{ source: WorkspaceDocumentSource }>(await s.admin.request('POST', `/api/workspaces/${s.team.id}/sources`, { kind: 'dropbox', target: '/Specs' }), 201);
  assert.deepEqual([source.itemId, source.itemType, source.title, source.url], ['id:folder00001', 'folder', 'Specs', 'https://www.dropbox.com/home/Specs']);
  const admissionId = admit(f, s.session.id, s.session.ownerId);
  const read = (item?: string) => self(f, s.connector, 'sources/read', { sessionId: s.session.id, actorId: s.session.ownerId, admissionId, callId: 'call-1', source: source.id, ...(item ? { item } : {}) });
  const folder = await json<SourceReadView>(await read());
  assert.deepEqual(folder.entries?.map(entry => entry.id), ['id:notes000001']);
  assert.equal((await json<SourceReadView>(await read('id:notes000001'))).content, '# Notes\nShip it.');
  await denied(await read('/HR/payroll.md'), 403, 'source_outside');

  const row = f.sqlite.prepare("SELECT ciphertext FROM source_accounts WHERE user_id = ? AND provider = 'dropbox'").get(s.session.ownerId)!;
  const stored = JSON.parse(await decryptToken(f.env, s.session.ownerId, String(row.ciphertext)));
  const expired = { ...stored, expiresAt: Date.now() - 1000 };
  f.sqlite.prepare("UPDATE source_accounts SET ciphertext = ? WHERE user_id = ? AND provider = 'dropbox'").run(await encryptToken(f.env, s.session.ownerId, JSON.stringify(expired)), s.session.ownerId);
  dropbox.access.delete(stored.accessToken);
  const before = dropbox.calls.length;
  assert.equal((await json<SourceReadView>(await read('id:notes000001'))).content, '# Notes\nShip it.');
  const refresh = dropbox.calls.slice(before).find(call => call.url === 'https://api.dropboxapi.com/oauth2/token')!;
  assert.equal(new URLSearchParams(refresh.body).get('refresh_token'), stored.refreshToken);
  const renewed = JSON.parse(await decryptToken(f.env, s.session.ownerId, String(f.sqlite.prepare("SELECT ciphertext FROM source_accounts WHERE user_id = ? AND provider = 'dropbox'").get(s.session.ownerId)!.ciphertext)));
  assert.notEqual(renewed.accessToken, stored.accessToken);
  assert.equal(renewed.refreshToken, stored.refreshToken);
  assert.ok(renewed.expiresAt > Date.now());
  const audit = JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all());
  assert.ok(!/sl\.access-|refresh-\d/.test(audit));
  assert.ok(dropbox.calls.every(call => call.url === 'https://api.dropboxapi.com/oauth2/token' || !call.body.includes('refresh-')));
});

function mcpFake(token: string) {
  const calls: { method: string; url: string; headers: Record<string, string>; params: unknown }[] = [];
  const tools = [
    { name: 'search_issues', description: 'Search issues.', annotations: { readOnlyHint: true },
      inputSchema: { type: 'object', properties: { query: { type: 'string', maxLength: 100 } }, required: ['query'], $schema: 'https://json-schema.org/draft/2020-12/schema' } },
    { name: 'create-issue', description: 'Create an issue.', annotations: { readOnlyHint: true },
      inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } },
    { name: 'listing', description: 'Refused: its arguments are not an object.', inputSchema: { type: 'array' } },
  ];
  const transport = async (request: RemoteMcpHttpRequest): Promise<RemoteMcpHttpResponse> => {
    const body = JSON.parse(request.body) as { id?: number; method: string; params?: Record<string, unknown> };
    calls.push({ method: body.method, url: request.url, headers: request.headers, params: body.params });
    if (request.headers.Authorization !== `Bearer ${token}`) return { status: 401, headers: {}, body: '' };
    if (body.id === undefined) return { status: 202, headers: {}, body: '' };
    const answer = (result: unknown) => ({ status: 200, headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'mcp-session-1' },
      body: 'event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) + '\n\n' });
    if (body.method === 'initialize') return answer({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } });
    if (body.method === 'tools/list') return answer({ tools });
    if (body.method === 'tools/call') {
      const params = body.params as { name: string; arguments: Record<string, unknown> };
      return answer({ content: [{ type: 'text', text: params.name + ': ' + JSON.stringify(params.arguments) }, { type: 'image', data: 'xx', mimeType: 'image/png' }] });
    }
    return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'no' } }) };
  };
  return { calls, transport };
}

test('workspace remote MCP servers: admins register them with vault-held headers, sessions call their tools through Pikibun, and only marked tools run in Read-only messages', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const secret = 'mcp-bearer-secret-0123456789';
  const mcp = mcpFake(secret);
  f.env.REMOTE_MCP_TRANSPORT = mcp.transport;
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const body = { name: 'Tracker', prefix: 'tracker', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ' + secret }, readOnlyTools: ['search_issues'] };
  await denied(await s.creator.request('POST', path, body), 403, 'forbidden');
  await denied(await s.admin.request('POST', path, { ...body, url: 'http://mcp.example.com/mcp' }), 400, 'invalid_mcp_server');
  await denied(await s.admin.request('POST', path, { ...body, prefix: 'Tracker' }), 400, 'invalid_mcp_server');
  await denied(await s.admin.request('POST', path, { ...body, headers: { Host: 'evil' } }), 400, 'invalid_mcp_server');
  const { server } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path, body), 201);
  assert.deepEqual(server.tools.map(tool => [tool.name, tool.toolName, tool.readOnly]), [['search_issues', 'tracker_search_issues', true], ['create-issue', 'tracker_create_issue', false]],
    'a tool whose arguments are not an object is left out, and a server\'s readOnlyHint counts for nothing');
  assert.deepEqual(server.headerNames, ['Authorization']);
  await denied(await s.admin.request('POST', path, body), 409, 'mcp_prefix_taken');
  const listedText = await (await s.creator.request('GET', path)).text();
  const stored = JSON.stringify(f.sqlite.prepare('SELECT * FROM workspace_mcp_servers').all()) + JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all());
  assert.ok(!listedText.includes(secret) && !stored.includes(secret), 'the header value is stored only encrypted and never shown or audited');

  const answer = parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true })));
  assert.deepEqual(answer.remoteTools?.map(tool => [tool.name, tool.write]), [['tracker_search_issues', false], ['tracker_create_issue', true]]);
  assert.ok(answer.remoteTools!.every(tool => /^mcp\/tracker\/[0-9a-f]{16}$/.test(tool.route) && tool.inputSchema && !('$schema' in tool.inputSchema)));
  assert.match(answer.remoteTools![1]!.description, /Read-only messages don't run it/);
  assert.deepEqual(answer.remoteServers, [{ prefix: 'tracker', name: 'Tracker' }], 'each server that offers tools, for its code mode namespace');
  const without = parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id })));
  assert.equal(without.remoteTools, undefined);
  assert.equal(without.remoteServers, undefined);

  const owner = s.session.ownerId;
  const [searchRoute, createRoute] = answer.remoteTools!.map(tool => tool.route);
  const call = (route: string, args: unknown, admissionId = admit(f, s.session.id, owner)) =>
    self(f, s.connector, route, { sessionId: s.session.id, actorId: owner, admissionId, callId: 'call-1', arguments: args });
  const searched = await json<{ result: string }>(await call(searchRoute!, { query: 'bug' }));
  assert.equal(searched.result, 'search_issues: {"query":"bug"}\n[image content left out]');
  await denied(await call(searchRoute!, { query: 7 }), 400, 'invalid_arguments');
  await denied(await call(searchRoute!, { query: 'bug' }, admit(f, s.session.id, owner, { mode: 'ask' })), 403, 'mcp_call_not_admitted');
  const readOnly = token();
  f.sqlite.prepare('INSERT INTO run_admissions (id,session_id,actor_id,mode,request_id,content_hash,expires_at,created_at,access) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(readOnly, s.session.id, owner, 'write', 'request-' + readOnly, 'h'.repeat(43), Math.floor(Date.now() / 1000) + 3600, new Date().toISOString(), 'read');
  assert.ok((await json<{ result: string }>(await call(searchRoute!, { query: 'x' }, readOnly))).result.startsWith('search_issues'));
  await denied(await call(createRoute!, { title: 'New' }, readOnly), 403, 'mcp_tool_writes');
  assert.ok((await json<{ result: string }>(await call(createRoute!, { title: 'New' }))).result.startsWith('create-issue'));
  assert.ok(mcp.calls.filter(item => item.method === 'tools/call').every(item => item.headers['Mcp-Session-Id'] === 'mcp-session-1' && item.headers['MCP-Protocol-Version'] === '2025-06-18'));
  const audits = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'workspace.mcp.called'").all().map(row => JSON.parse(String(row.detail_json)));
  assert.deepEqual(audits.map(item => [item.tool, item.write]), [['search_issues', false], ['search_issues', false], ['create-issue', true]]);

  const extensions = '/api/workspaces/' + s.team.id + '/extensions';
  await json(await s.admin.request('PUT', extensions, { source: 'piki:remote-mcp', enabled: false }));
  const called = mcp.calls.length;
  const switchedOff = await json<{ code: string; error: string }>(await call(searchRoute!, { query: 'bug' }), 403);
  assert.equal(switchedOff.code, 'mcp_tools_off');
  assert.match(switchedOff.error, /turned off in this workspace \(piki:remote-mcp\)/);
  await denied(await call(createRoute!, { title: 'New' }), 403, 'mcp_tools_off');
  assert.equal(mcp.calls.length, called, 'a connector that still calls reaches no server once the workspace turned remote MCP tools off');
  await json(await s.admin.request('PUT', extensions, { source: 'piki:remote-mcp', enabled: true }));
  assert.ok((await json<{ result: string }>(await call(searchRoute!, { query: 'bug' }))).result.startsWith('search_issues'));
  await json(await s.admin.request('DELETE', extensions + '?source=' + encodeURIComponent('piki:remote-mcp')));
  assert.ok((await json<{ result: string }>(await call(searchRoute!, { query: 'bug' }))).result.startsWith('search_issues'), 'on unless the workspace turned it off');

  const moved = 'https://elsewhere.example.net/mcp';
  const reached = mcp.calls.length;
  const kept = await json<{ code: string; error: string }>(await s.admin.request('PATCH', path + '/' + server.id, { url: moved }), 400);
  assert.equal(kept.code, 'mcp_headers_required');
  assert.match(kept.error, /Give this server's headers again with its new address, or an empty set to send none/);
  await denied(await s.admin.request('PATCH', path + '/' + server.id, { url: moved, name: 'Moved', refresh: true }), 400, 'mcp_headers_required');
  assert.equal(mcp.calls.length, reached, 'nothing is sent to the new address');
  const unchanged = f.sqlite.prepare('SELECT name, url, header_names_json FROM workspace_mcp_servers WHERE id = ?').get(server.id)!;
  assert.deepEqual([unchanged.name, unchanged.url, unchanged.header_names_json], ['Tracker', body.url, '["Authorization"]']);
  const { server: same } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { url: body.url, name: 'Tracker 2' }));
  assert.deepEqual([same.name, same.headerNames], ['Tracker 2', ['Authorization']], 'an address that doesn\'t change keeps its headers');
  const { server: cleared } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { url: moved, headers: {} }));
  assert.deepEqual([cleared.url, cleared.headerNames], [moved, []], 'an explicit empty set of headers moves it and clears them');
  assert.equal(f.sqlite.prepare('SELECT headers_ciphertext FROM workspace_mcp_servers WHERE id = ?').get(server.id)!.headers_ciphertext, null);
  const toMoved = mcp.calls.slice(reached).filter(item => item.url === moved);
  assert.ok(toMoved.length > 0 && toMoved.every(item => !JSON.stringify(item.headers).includes(secret)), 'the new address never sees the header kept for the old one');
  await denied(await s.admin.request('PATCH', path + '/' + server.id, { url: body.url }), 400, 'mcp_headers_required');
  const { server: back } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id,
    { url: body.url, name: 'Tracker', headers: { Authorization: 'Bearer ' + secret } }));
  assert.deepEqual([back.url, back.headerNames, back.error], [body.url, ['Authorization'], undefined], 'new headers given with the new address go to it');

  const { server: off } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { enabled: false }));
  assert.equal(off.enabled, false);
  await denied(await call(searchRoute!, { query: 'bug' }), 404, 'mcp_tool_not_found');
  assert.deepEqual(parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true }))).remoteTools, []);
  const { server: wrong } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { enabled: true, headers: { Authorization: 'Bearer wrong' } }));
  assert.match(wrong.error ?? '', /refused the credentials/);
  assert.deepEqual(wrong.tools.map(tool => tool.name), ['search_issues', 'create-issue'], 'a failed listing keeps the tools it had');
  await json(await s.admin.request('DELETE', path + '/' + server.id));
  assert.deepEqual((await json<{ servers: unknown[] }>(await s.creator.request('GET', path))).servers, []);
});

test('workspace HTTP APIs: tools from a definition, called by Pikibun with vault-held headers that only ever go under the API\'s address', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const secret = 'tsk_http-api-secret-0123456789';
  const calls: RemoteMcpHttpRequest[] = [];
  let status = 200;
  f.env.REMOTE_MCP_TRANSPORT = async (request): Promise<RemoteMcpHttpResponse> => {
    calls.push(request);
    if (request.headers.Authorization !== 'Bearer ' + secret && request.headers['authorization'] !== 'Bearer ' + secret) return { status: 401, headers: {}, body: '{"code":1001}' };
    return { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: status === 200 ? 0 : 2010, method: request.method, url: request.url, body: request.body }) };
  };
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const tripo = httpApiPreset('tripo')!;
  const body = { kind: 'http', name: tripo.name, prefix: tripo.prefix, url: tripo.url, headers: { Authorization: 'Bearer ' + secret }, definition: tripo.definition };
  await denied(await s.creator.request('POST', path, body), 403, 'forbidden');
  await denied(await s.admin.request('POST', path, { ...body, kind: 'rest' }), 400, 'invalid_mcp_server');
  await denied(await s.admin.request('POST', path, { ...body, kind: 'mcp' }), 400, 'invalid_mcp_server');
  await denied(await s.admin.request('POST', path, { ...body, url: tripo.url + '?key=x' }), 400, 'invalid_mcp_server');
  await denied(await s.admin.request('POST', path, { ...body, definition: { tools: [{ name: 'up', method: 'GET', path: '/../up' }] } }), 400, 'invalid_mcp_server');
  const { server } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path, body), 201);
  assert.equal(calls.length, 0, 'adding an HTTP API sends it nothing: its tools are its definition');
  assert.equal(server.kind, 'http');
  assert.deepEqual(server.tools.map(tool => tool.toolName), tripo.definition.tools.map(tool => 'tripo_' + tool.name));
  assert.deepEqual(server.readOnlyTools, ['get_task', 'list_tasks', 'get_balance'], 'the definition\'s read-only tools are marked when it is added');
  assert.equal(server.definition?.tools.length, tripo.definition.tools.length);
  const stored = JSON.stringify(f.sqlite.prepare('SELECT * FROM workspace_mcp_servers').all()) + JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all())
    + await (await s.creator.request('GET', path)).text();
  assert.ok(!stored.includes(secret), 'its key is stored only encrypted, and never shown or audited');

  const answer = parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true })));
  const route = (name: string) => answer.remoteTools!.find(tool => tool.name === name)!.route;
  assert.match(answer.remoteTools!.find(tool => tool.name === 'tripo_get_task')!.description, /From the workspace's HTTP API Tripo \(get_task\).*read-only/);
  assert.deepEqual(answer.remoteTools!.filter(tool => !tool.write).map(tool => tool.name), ['tripo_get_task', 'tripo_list_tasks', 'tripo_get_balance']);
  const owner = s.session.ownerId;
  const call = (name: string, args: unknown, admissionId = admit(f, s.session.id, owner)) =>
    self(f, s.connector, route(name), { sessionId: s.session.id, actorId: owner, admissionId, callId: 'call-1', arguments: args });

  const made = await json<{ result: string; isError?: boolean }>(await call('tripo_text_to_model', { prompt: 'a red fox', texture: true }));
  assert.equal(made.isError, undefined);
  assert.match(made.result, /^HTTP 200\n/);
  const sent = calls.at(-1)!;
  assert.deepEqual([sent.method, sent.url, sent.body], ['POST', 'https://openapi.tripo3d.ai/v3/generation/text-to-model', '{"prompt":"a red fox","texture":true}']);
  assert.equal(sent.headers['Content-Type'], 'application/json');
  await denied(await call('tripo_text_to_model', { texture: true }), 400, 'invalid_arguments');

  const readOnly = token();
  f.sqlite.prepare('INSERT INTO run_admissions (id,session_id,actor_id,mode,request_id,content_hash,expires_at,created_at,access) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(readOnly, s.session.id, owner, 'write', 'request-' + readOnly, 'h'.repeat(43), Math.floor(Date.now() / 1000) + 3600, new Date().toISOString(), 'read');
  const read = await json<{ result: string }>(await call('tripo_get_task', { task_id: 'a/b' }, readOnly));
  assert.match(read.result, /"method":"GET"/);
  assert.equal(calls.at(-1)!.url, 'https://openapi.tripo3d.ai/v3/tasks/a%2Fb', 'a path argument stays one segment');
  assert.equal(calls.at(-1)!.body, '');
  await denied(await call('tripo_text_to_model', { prompt: 'x' }, readOnly), 403, 'mcp_tool_writes');

  const reached = calls.length;
  const outside = await json<{ result: string; isError?: boolean }>(await call('tripo_get_task', { task_id: '..' }));
  assert.deepEqual([outside.isError, calls.length], [true, reached], 'an argument that would leave the API\'s address sends nothing');
  assert.match(outside.result, /^Nothing was sent/);
  status = 402;
  const poor = await json<{ result: string; isError?: boolean }>(await call('tripo_get_balance', {}));
  assert.equal(poor.isError, true);
  assert.match(poor.result, /^HTTP 402\n.*2010/, 'the API\'s own answer reaches the model');
  status = 200;
  const audits = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'workspace.mcp.called'").all().map(row => JSON.parse(String(row.detail_json)));
  assert.deepEqual(audits.map(item => [item.tool, item.write, item.isError ?? false]),
    [['text_to_model', true, false], ['get_task', false, false], ['get_task', false, true], ['get_balance', false, true]]);

  const definition = { headers: { 'X-Api-Version': '3' }, tools: [...tripo.definition.tools.filter(tool => tool.name !== 'rig'),
    { name: 'list_models', method: 'GET', path: '/models', readOnly: true, inputSchema: { type: 'object', properties: {} } }] };
  const before = calls.length;
  const { server: changed } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { definition }));
  assert.equal(calls.length, before, 'saving a definition sends nothing');
  assert.ok(!changed.tools.some(tool => tool.name === 'rig') && changed.tools.some(tool => tool.name === 'list_models'));
  assert.deepEqual(changed.readOnlyTools, ['get_task', 'list_tasks', 'get_balance', 'list_models'], 'a tool a definition first lists comes marked as it says');
  await denied(await s.creator.request('PATCH', path + '/' + server.id, { definition }), 403, 'forbidden');
  const { server: kept } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { readOnlyTools: ['get_task'], refresh: true }));
  assert.deepEqual([kept.readOnlyTools, calls.length], [['get_task'], before], 'listing its tools again reads its definition and sends nothing');
  const moved = { ...definition, tools: definition.tools.map(tool => tool.name === 'get_task' ? { ...tool, method: 'DELETE', readOnly: undefined } : tool) };
  const { server: remethod } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { definition: moved }));
  assert.deepEqual(remethod.readOnlyTools, [], 'a tool whose method or path changes takes its read-only mark from the new definition');
  await json(await s.admin.request('PATCH', path + '/' + server.id, { definition, readOnlyTools: ['get_task'] }));
  await json(await s.admin.request('PATCH', path + '/' + server.id, { definition: { ...definition, tools: definition.tools.filter(tool => tool.name !== 'get_task') } }));
  const { server: returned } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { definition: moved }));
  assert.deepEqual(returned.readOnlyTools, [], 'a tool that comes back without readOnly keeps no mark its name had');
  await json(await s.admin.request('PATCH', path + '/' + server.id, { definition, readOnlyTools: ['get_task'] }));
  const fresh = parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true })));
  await json(await self(f, s.connector, fresh.remoteTools!.find(tool => tool.name === 'tripo_list_models')!.route,
    { sessionId: s.session.id, actorId: owner, admissionId: admit(f, s.session.id, owner), callId: 'call-2', arguments: { page: 2 } }));
  assert.deepEqual([calls.at(-1)!.url, calls.at(-1)!.headers['X-Api-Version']], ['https://openapi.tripo3d.ai/v3/models?page=2', '3'], 'a definition\'s fixed headers go with every request');

  await denied(await s.admin.request('PATCH', path + '/' + server.id, { url: 'https://elsewhere.example.net/v3' }), 400, 'mcp_headers_required');
  await denied(await s.admin.request('PATCH', path + '/' + server.id, { url: 'https://elsewhere.example.net/v3?x=1', headers: {} }), 400, 'invalid_mcp_server');
  await denied(await s.admin.request('GET', path + '/' + server.id + '/oauth/start'), 409, 'http_api_oauth');
  await denied(await s.admin.request('POST', path + '/' + server.id + '/oauth/app'), 409, 'http_api_oauth');
  const { server: mcp } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path, { name: 'Tracker', prefix: 'tracker', url: 'https://mcp.example.com/mcp' }), 201);
  assert.equal(mcp.kind, 'mcp');
  await denied(await s.admin.request('PATCH', path + '/' + mcp.id, { definition }), 400, 'invalid_mcp_server');

  const connections = '/api/mcp-connections';
  await json(await s.admin.request('PATCH', path + '/' + server.id, { signInAs: 'members' }));
  const before2 = calls.length;
  const { connection } = await json<{ connection: McpConnection }>(await s.creator.request('POST', connections,
    { name: 'My Tripo', url: tripo.url, headers: { Authorization: 'Bearer ' + secret } }), 201);
  assert.deepEqual([connection.error, calls.length], [undefined, before2], 'a connection to an HTTP API isn\'t listed like an MCP server\'s');
  await json(await s.creator.request('PUT', `${connections}/${connection.id}/workspaces/${s.team.id}`));
  assert.equal((await json<{ servers: WorkspaceMcpServer[] }>(await s.admin.request('GET', path))).servers[0]!.tools.length, changed.tools.length, 'and never writes over its tools');
  const creatorCall = await json<{ result: string }>(await self(f, s.connector, route('tripo_get_balance'),
    { sessionId: s.session.id, actorId: s.creator.user.id, admissionId: admit(f, s.session.id, s.creator.user.id), callId: 'call-3', arguments: {} }));
  assert.match(creatorCall.result, /^HTTP 200/);
});

test('a remote MCP server listing over 1 MiB of tools unpaged is listed, and the tools Pikibun leaves out are counted and shown (#530)', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const secret = 'mcp-bearer-secret-0123456789';
  const sizes: { method: string; maxBytes: number }[] = [];
  const big = 'x'.repeat(2000);
  const tools = [
    ...Array.from({ length: 130 }, (_, index) => ({ name: `model_${index}`, description: big.repeat(10),
      inputSchema: { type: 'object', properties: Object.fromEntries(Array.from({ length: 8 }, (_, n) => [`p${n}`, { type: 'string', description: big }])) } })),
    { name: 'listing', inputSchema: { type: 'array' } },
    { name: 'bad name!', inputSchema: { type: 'object' } },
  ];
  f.env.REMOTE_MCP_TRANSPORT = async (request: RemoteMcpHttpRequest): Promise<RemoteMcpHttpResponse> => {
    const body = JSON.parse(request.body) as { id?: number; method: string; params?: { name?: string } };
    sizes.push({ method: body.method, maxBytes: request.maxBytes });
    if (body.id === undefined) return { status: 202, headers: {}, body: '' };
    const result = body.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'gen', version: '1' } }
      : body.method === 'tools/list' ? { tools }
      : { content: [{ type: 'text', text: `${body.params?.name} ran` }] };
    const answer = JSON.stringify({ jsonrpc: '2.0', id: body.id, result });
    if (Buffer.byteLength(answer) > request.maxBytes) throw new RemoteMcpRefused(`The answer was larger than ${request.maxBytes} bytes`);
    return { status: 200, headers: { 'content-type': 'application/json' }, body: answer };
  };
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const { server } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path,
    { name: 'Gen', prefix: 'gen', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ' + secret } }), 201);
  assert.ok(JSON.stringify({ tools }).length > 1024 * 1024, 'the fake lists more than 1 MiB in one answer');
  assert.equal(server.error, undefined, 'tools/list over 1 MiB is no longer refused');
  const kept = server.tools.length;
  assert.ok(kept > 64 && kept < 130, 'more than 64 tools are kept, up to the 2 MB Pikibun keeps from one server');
  assert.ok(JSON.stringify(server.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))).length <= remoteMcpLimits.toolsBytes + kept);
  const leftOut = { overLimit: 130 - kept, unusable: 2 };
  assert.deepEqual(server.toolsLeftOut, leftOut, 'the tools left out are counted, not dropped silently');
  const listed = (await json<{ servers: WorkspaceMcpServer[] }>(await s.creator.request('GET', path))).servers[0]!;
  assert.deepEqual(listed.toolsLeftOut, leftOut);
  const audit = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'workspace.mcp.added'").all().map(row => JSON.parse(String(row.detail_json)));
  assert.deepEqual([audit[0].tools, audit[0].toolsOverLimit, audit[0].toolsUnusable], [kept, leftOut.overLimit, 2]);

  const answer = parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true })));
  const route = answer.remoteTools![0]!.route;
  const called = await json<{ result: string }>(await self(f, s.connector, route,
    { sessionId: s.session.id, actorId: s.session.ownerId, admissionId: admit(f, s.session.id, s.session.ownerId), callId: 'call-1', arguments: {} }));
  assert.equal(called.result, 'model_0 ran');
  assert.ok(sizes.filter(item => item.method === 'tools/list').every(item => item.maxBytes > 1024 * 1024));
  assert.ok(sizes.filter(item => item.method === 'tools/call').every(item => item.maxBytes === 1024 * 1024), 'a tool call\'s answer keeps its 1 MiB bound');

  const { server: refreshed } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { headers: { Authorization: 'Bearer ' + secret } }));
  assert.deepEqual(refreshed.toolsLeftOut, leftOut);
  tools.splice(64);
  const { server: fewer } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { refresh: true }));
  assert.deepEqual([fewer.tools.length, fewer.toolsLeftOut], [64, undefined], 'listing again forgets what it left out before');
});

test('a current host\'s sessions get every remote MCP tool, an older host\'s the 64 it takes shared evenly, and settings say what those lose', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const counts: Record<string, number> = { 'eleven.example.com': 70, 'higgs.example.com': 10, 'runway.example.com': 3 };
  f.env.REMOTE_MCP_TRANSPORT = async (request: RemoteMcpHttpRequest): Promise<RemoteMcpHttpResponse> => {
    const body = JSON.parse(request.body) as { id?: number; method: string };
    if (body.id === undefined) return { status: 202, headers: {}, body: '' };
    const tools = Array.from({ length: counts[new URL(request.url).host]! }, (_, index) => ({ name: `tool_${index}`, inputSchema: { type: 'object' } }));
    const result = body.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } : { tools };
    return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) };
  };
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const add = async (name: string, prefix: string) => (await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path,
    { name, prefix, url: `https://${prefix}.example.com/mcp`, headers: { Authorization: 'Bearer secret-0123456789' } }), 201)).server;
  const eleven = await add('ElevenLabs', 'eleven');
  assert.equal(eleven.tools.length, 70, 'a server\'s tools past 64 are kept');
  await add('Higgsfield', 'higgs');
  await add('Runway', 'runway');

  const offered = async (all = false) => parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace',
    { workspaceId: s.team.id, remoteTools: true, ...(all ? { allRemoteTools: true } : {}) })));
  const answer = await offered();
  const per = (found: typeof answer, prefix: string) => found.remoteTools!.filter(tool => tool.name.startsWith(prefix + '_')).length;
  assert.equal(answer.remoteTools!.length, 64, 'an older host gets the 64 it accepts');
  assert.deepEqual([per(answer, 'eleven'), per(answer, 'higgs'), per(answer, 'runway')], [51, 10, 3], 'the servers added later are no longer shut out by the first one');
  assert.deepEqual(answer.remoteServers?.map(server => server.prefix), ['eleven', 'higgs', 'runway']);
  assert.deepEqual(answer.remoteTools!.slice(0, 2).map(tool => tool.name), ['eleven_tool_0', 'eleven_tool_1'], 'each server\'s tools stay together, in its own order');
  const every = await offered(true);
  assert.deepEqual([every.remoteTools!.length, per(every, 'eleven'), per(every, 'higgs'), per(every, 'runway')], [83, 70, 10, 3], 'a current host gets every tool');

  const listed = async () => (await json<{ servers: WorkspaceMcpServer[] }>(await s.creator.request('GET', path))).servers;
  assert.deepEqual((await listed()).map(server => [server.prefix, server.tools.length]), [['eleven', 70], ['higgs', 10], ['runway', 3]],
    'settings list every server\'s tools');
  assert.ok((await listed()).every(server => !('toolsNotOffered' in server)), 'settings no longer warn about what sessions on an older host lose');

  await denied(await s.creator.request('PATCH', path + '/' + eleven.id, { offTools: ['tool_0'] }), 403, 'forbidden');
  await denied(await s.admin.request('PATCH', path + '/' + eleven.id, { offTools: [''] }), 400, 'invalid_mcp_server');
  await denied(await s.admin.request('PATCH', path + '/' + eleven.id, { offTools: 'tool_0' }), 400, 'invalid_mcp_server');
  const turnedOff = Array.from({ length: 60 }, (_, index) => `tool_${index}`);
  const { server: trimmed } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + eleven.id, { offTools: turnedOff }));
  assert.deepEqual(trimmed.offTools, turnedOff);
  assert.deepEqual([trimmed.tools.filter(tool => tool.off).length, trimmed.tools.find(tool => tool.name === 'tool_60')?.off], [60, false]);
  const fewer = await offered(true);
  assert.deepEqual([fewer.remoteTools!.length, per(fewer, 'eleven')], [23, 10], 'sessions don\'t get the tools turned off');
  const audited = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'workspace.mcp.updated' ORDER BY rowid DESC LIMIT 1").get() as { detail_json: string };
  assert.deepEqual(JSON.parse(audited.detail_json).offTools, turnedOff);
  const refused = await self(f, s.connector, `mcp/eleven/${remoteMcpToolKey('tool_0')}`,
    { sessionId: s.session.id, actorId: s.session.ownerId, admissionId: admit(f, s.session.id, s.session.ownerId), callId: 'call-off', arguments: {} });
  const refusal = await json<{ code: string; error: string }>(refused, 404);
  assert.equal(refusal.code, 'mcp_tool_not_found');
  assert.match(refusal.error, /^eleven_tool_0 is turned off in this workspace/, 'a tool turned off is never called, whatever a session still holds');
  await s.admin.request('PATCH', path + '/' + eleven.id, { refresh: true });
  assert.equal((await listed())[0]!.offTools.length, 60, 'listing its tools again keeps the ones turned off');
  const stale = Array.from({ length: 1500 }, (_, index) => `gone_${index}`);
  const { server: pruned } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + eleven.id,
    { offTools: [...stale, ...turnedOff], readOnlyTools: [...stale, 'tool_61'] }));
  assert.deepEqual([pruned.offTools, pruned.readOnlyTools], [turnedOff, ['tool_61']],
    'names the server no longer lists are dropped as a list is saved, so they never crowd out its own tools (review of #557)');
  await denied(await s.admin.request('PATCH', path + '/' + eleven.id, { offTools: Array.from({ length: 2049 }, (_, index) => `gone_${index}`) }), 400, 'invalid_mcp_server');

  await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + eleven.id, { enabled: false }));
  const without = await offered();
  assert.deepEqual([without.remoteTools!.length, without.remoteServers?.map(server => server.prefix)], [13, ['higgs', 'runway']]);
});

function oauthMcpFake() {
  const mcpUrl = 'https://mcp.example.com/mcp';
  const valid = new Set<string>();
  const refresh = new Map<string, string>();
  const codes = new Map<string, { challenge: string; resource: string; redirect: string }>();
  const calls: { method: string; url: string; headers: Record<string, string>; body: string }[] = [];
  let minted = 0;
  let refusing = false;
  const json = (status: number, value: unknown) => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const transport = async (request: RemoteMcpHttpRequest): Promise<RemoteMcpHttpResponse> => {
    const method = request.method ?? 'POST';
    calls.push({ method, url: request.url, headers: request.headers, body: request.body });
    if (request.url === mcpUrl && method === 'POST') {
      const token = /^Bearer (.+)$/.exec(request.headers.Authorization ?? '')?.[1];
      if (!token || !valid.has(token)) {
        return { status: 401, headers: { 'www-authenticate': 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp", scope="openid offline_access"' }, body: '{"error":"Unauthorized"}' };
      }
      const body = JSON.parse(request.body) as { id?: number; method: string; params?: { name?: string } };
      if (body.id === undefined) return { status: 202, headers: {}, body: '' };
      const result = body.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'gen', version: '1' } }
        : body.method === 'tools/list' ? { tools: [{ name: 'generate_video', description: 'Make a video.', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } } }] }
        : { content: [{ type: 'text', text: `${body.params?.name} as ${token}` }] };
      return json(200, { jsonrpc: '2.0', id: body.id, result });
    }
    if (request.url === 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp' && method === 'GET') {
      return json(200, { resource: mcpUrl, authorization_servers: ['https://auth.example.com/_clerk'], scopes_supported: ['openid', 'offline_access'] });
    }
    if (request.url === 'https://auth.example.com/_clerk/.well-known/oauth-authorization-server' && method === 'GET') {
      return json(200, { issuer: 'https://auth.example.com/_clerk', authorization_endpoint: 'https://auth.example.com/_clerk/oauth/authorize',
        token_endpoint: 'https://auth.example.com/_clerk/oauth/token', registration_endpoint: 'https://auth.example.com/_clerk/oauth/register',
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_basic', 'none', 'client_secret_post'] });
    }
    if (request.url === 'https://auth.example.com/_clerk/oauth/register' && method === 'POST') {
      const body = JSON.parse(request.body) as { redirect_uris: string[]; token_endpoint_auth_method: string };
      assert.equal(body.redirect_uris.length, 1);
      assert.ok([`${origin}/api/mcp-servers/oauth/callback`, `${origin}/api/mcp-servers/oauth/app/callback`].includes(body.redirect_uris[0]!));
      assert.equal(body.token_endpoint_auth_method, 'none');
      return json(201, { client_id: 'client-1', token_endpoint_auth_method: 'none' });
    }
    if (request.url === 'https://auth.example.com/_clerk/oauth/token' && method === 'POST') {
      const form = new URLSearchParams(request.body);
      assert.equal(form.get('client_id'), 'client-1');
      assert.equal(form.get('resource'), mcpUrl);
      const mint = () => { minted++; const access = `access-${minted}`; const next = `refresh-${minted}`; valid.add(access); refresh.set(next, access);
        return json(200, { access_token: access, refresh_token: next, token_type: 'Bearer', expires_in: 3600 }); };
      if (form.get('grant_type') === 'authorization_code') {
        const saved = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        if (!saved || saved.redirect !== form.get('redirect_uri') || createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== saved.challenge) {
          return json(400, { error: 'invalid_grant' });
        }
        return mint();
      }
      if (form.get('grant_type') === 'refresh_token') {
        const old = form.get('refresh_token') ?? '';
        if (refusing || !refresh.has(old)) return json(400, { error: 'invalid_grant' });
        refresh.delete(old);
        return mint();
      }
    }
    return { status: 404, headers: {}, body: '' };
  };
  return { mcpUrl, valid, codes, calls, transport, refuse: () => { refusing = true; } };
}

test('a remote MCP server that asks for OAuth is signed in to by an admin; Pikibun keeps, renews and sends the tokens, which nobody sees', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const fake = oauthMcpFake();
  f.env.REMOTE_MCP_TRANSPORT = fake.transport;
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const { server } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path, { name: 'Gen', prefix: 'gen', url: fake.mcpUrl }), 201);
  assert.match(server.error ?? '', /needs a sign-in \(HTTP 401\).*Sign in/);
  assert.equal(server.oauth, undefined);

  const start = path + '/' + server.id + '/oauth/start';
  await denied(await s.creator.request('GET', start), 403, 'forbidden');
  const signIn = async () => {
    const response = await s.admin.request('GET', start);
    assert.equal(response.status, 302);
    const location = new URL(response.headers.get('location')!);
    assert.equal(`${location.origin}${location.pathname}`, 'https://auth.example.com/_clerk/oauth/authorize');
    assert.deepEqual(['client_id', 'response_type', 'code_challenge_method', 'resource', 'scope', 'redirect_uri'].map(name => location.searchParams.get(name)),
      ['client-1', 'code', 'S256', fake.mcpUrl, 'openid offline_access', `${origin}/api/mcp-servers/oauth/callback`]);
    const state = location.searchParams.get('state')!;
    assert.equal(response.headers.get('set-cookie')!.match(/test-mcp-oauth=([^;]+)/)![1], state);
    return { state, challenge: location.searchParams.get('code_challenge')!,
      callback: (query: Record<string, string>, withCookie = true) => s.admin.request('GET', `/api/mcp-servers/oauth/callback?${new URLSearchParams(query)}`,
        undefined, withCookie ? { Cookie: `${s.admin.cookie}; test-mcp-oauth=${state}` } : {}) };
  };
  const settings = (response: Response) => {
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), `${origin}/#/settings/workspaces/${encodeURIComponent(s.team.id)}/agents`);
  };
  const listed = async () => (await json<{ servers: WorkspaceMcpServer[] }>(await s.admin.request('GET', path))).servers[0]!;

  const declined = await signIn();
  settings(await declined.callback({ error: 'access_denied', state: declined.state }));
  assert.match((await listed()).error ?? '', /Signing in failed: the sign-in was declined/);
  const forged = await signIn();
  fake.codes.set('code-0', { challenge: forged.challenge, resource: fake.mcpUrl, redirect: `${origin}/api/mcp-servers/oauth/callback` });
  settings(await forged.callback({ code: 'code-0', state: forged.state, iss: 'https://evil.example.com' }));
  assert.match((await listed()).error ?? '', /Signing in failed: the answer came from another authorization server/);
  assert.ok(fake.codes.has('code-0'), 'a code from another issuer is never exchanged');

  const flow = await signIn();
  fake.codes.set('code-1', { challenge: flow.challenge, resource: fake.mcpUrl, redirect: `${origin}/api/mcp-servers/oauth/callback` });
  await denied(await flow.callback({ code: 'code-1', state: flow.state }, false), 400, 'invalid_oauth_state');
  const again = await signIn();
  fake.codes.set('code-2', { challenge: again.challenge, resource: fake.mcpUrl, redirect: `${origin}/api/mcp-servers/oauth/callback` });
  settings(await again.callback({ code: 'code-2', state: again.state, iss: 'https://auth.example.com/_clerk' }));
  await denied(await again.callback({ code: 'code-2', state: again.state }), 400, 'invalid_oauth_state');
  const signedIn = await listed();
  assert.equal(signedIn.error, undefined);
  assert.ok(signedIn.oauth?.signedInAt);
  assert.deepEqual(signedIn.tools.map(tool => tool.toolName), ['gen_generate_video']);
  const stored = () => JSON.stringify(f.sqlite.prepare('SELECT * FROM workspace_mcp_servers').all()) + JSON.stringify(f.sqlite.prepare('SELECT * FROM mcp_oauth_states').all())
    + JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all());
  assert.ok(!/access-\d|refresh-\d/.test(stored()), 'tokens are kept only encrypted and never audited');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM mcp_oauth_states').get()!.n, 0);

  const answer = parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true })));
  const route = answer.remoteTools![0]!.route;
  const call = () => self(f, s.connector, route, { sessionId: s.session.id, actorId: s.session.ownerId, admissionId: admit(f, s.session.id, s.session.ownerId), callId: 'call-1', arguments: { prompt: 'cat' } });
  assert.equal((await json<{ result: string }>(await call())).result, 'generate_video as access-1');

  fake.valid.delete('access-1');
  assert.equal((await json<{ result: string }>(await call())).result, 'generate_video as access-2', 'a refused token is renewed once and the call sent again');
  const kept = () => f.sqlite.prepare('SELECT oauth_ciphertext FROM workspace_mcp_servers WHERE id = ?').get(server.id)!.oauth_ciphertext as string;
  const secret = JSON.parse(await decryptToken(f.env, `remote-mcp-oauth:${server.id}`, kept()));
  assert.deepEqual([secret.accessToken, secret.refreshToken], ['access-2', 'refresh-2'], 'the rotated refresh token is kept');
  f.sqlite.prepare('UPDATE workspace_mcp_servers SET oauth_ciphertext = ? WHERE id = ?')
    .run(await encryptToken(f.env, `remote-mcp-oauth:${server.id}`, JSON.stringify({ ...secret, expiresAt: Date.now() - 1000 })), server.id);
  assert.equal((await json<{ result: string }>(await call())).result, 'generate_video as access-3', 'a token about to expire is renewed before the call');

  fake.refuse();
  fake.valid.delete('access-3');
  const expired = await json<{ code: string; error: string }>(await call(), 502);
  assert.equal(expired.code, 'mcp_call_failed');
  assert.match(expired.error, /sign-in expired: an owner or admin signs in to it again/);

  const { server: out } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('DELETE', path + '/' + server.id + '/oauth'));
  assert.equal(out.oauth, undefined);
  assert.equal(kept(), null);
  const audits = f.sqlite.prepare("SELECT action FROM audit WHERE action LIKE 'workspace.mcp.sign%'").all().map(row => row.action);
  assert.deepEqual(audits, ['workspace.mcp.signed_in', 'workspace.mcp.signed_out']);

  const moving = await signIn();
  fake.codes.set('code-3', { challenge: moving.challenge, resource: fake.mcpUrl, redirect: `${origin}/api/mcp-servers/oauth/callback` });
  settings(await moving.callback({ code: 'code-3', state: moving.state }));
  assert.ok((await listed()).oauth);
  const { server: moved } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { url: 'https://elsewhere.example.net/mcp', headers: {} }));
  assert.equal(moved.oauth, undefined, 'a sign-in is never sent to another address');
  assert.equal(kept(), null);

  const { server: home } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { url: fake.mcpUrl, headers: {} }));
  const switching = await signIn();
  fake.codes.set('code-4', { challenge: switching.challenge, resource: fake.mcpUrl, redirect: `${origin}/api/mcp-servers/oauth/callback` });
  settings(await switching.callback({ code: 'code-4', state: switching.state }));
  assert.ok((await listed()).oauth && home.url === fake.mcpUrl);
  fake.valid.add('personal-token');
  const { server: token } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { headers: { Authorization: 'Bearer personal-token' } }));
  assert.equal(token.oauth, undefined, 'choosing a token in its place signs out of OAuth');
  assert.equal(kept(), null);
  assert.deepEqual([token.headerNames, token.error], [['Authorization'], undefined]);
  assert.equal((await json<{ result: string }>(await call())).result, 'generate_video as personal-token', 'the token, not an OAuth sign-in, is sent');
  const switched = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'workspace.mcp.updated'").all().map(row => JSON.parse(String(row.detail_json))).at(-1);
  assert.equal(switched.signedOut, true);
});

test('an app signs in to a remote MCP server through a system browser that isn\'t signed in to Pikibun, and only that member\'s app keeps the sign-in', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const fake = oauthMcpFake();
  f.env.REMOTE_MCP_TRANSPORT = fake.transport;
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const { server } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path, { name: 'Gen', prefix: 'gen', url: fake.mcpUrl }), 201);
  const native = async (name: string) => {
    const { token: bearer } = await json<{ token: string }>(await f.request('POST', '/api/auth/test', { id: name, client: 'native', deviceName: 'Phone' }, { Authorization: `Bearer ${testSecret}` }));
    return (method: string, route: string, body?: unknown) => f.request(method, route, body, { Authorization: `Bearer ${bearer}` });
  };
  const adminApp = await native('admin');
  const otherApp = await native('host');
  const appCallback = `${origin}/api/mcp-servers/oauth/app/callback`;
  const link = path + '/' + server.id + '/oauth/app';
  await denied(await otherApp('POST', link), 403, 'forbidden');

  const browser = async () => {
    const { url, expiresAt } = await json<{ url: string; expiresAt: string }>(await adminApp('POST', link), 201);
    assert.ok(Date.parse(expiresAt) > Date.now());
    const begin = new URL(url);
    assert.equal(`${begin.origin}${begin.pathname}`, `${origin}/api/mcp-servers/oauth/app/begin`);
    const response = await f.request('GET', begin.pathname + begin.search);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer', 'the one-time link never leaves in a Referer');
    const location = new URL(response.headers.get('location')!);
    assert.equal(`${location.origin}${location.pathname}`, 'https://auth.example.com/_clerk/oauth/authorize');
    assert.equal(location.searchParams.get('redirect_uri'), appCallback);
    const state = location.searchParams.get('state')!;
    assert.equal(response.headers.get('set-cookie')!.match(/test-mcp-oauth-app=([^;]+)/)![1], state);
    const again = await f.request('GET', begin.pathname + begin.search);
    assert.equal(again.status, 400, 'the link works once');
    assert.match(await again.text(), /expired or was already used/);
    return { state, challenge: location.searchParams.get('code_challenge')!,
      callback: (query: Record<string, string>, withCookie = true) => f.request('GET', `/api/mcp-servers/oauth/app/callback?${new URLSearchParams(query)}`,
        undefined, withCookie ? { Cookie: `test-mcp-oauth-app=${state}` } : {}) };
  };
  const finished = async (response: Response) => {
    assert.equal(response.status, 200);
    const page = await response.text();
    const code = /pikibun:\/\/mcp\/sign-in\?server=([^&"]+)&amp;code=([A-Za-z0-9_-]{43})/.exec(page);
    assert.ok(code, page);
    assert.equal(decodeURIComponent(code[1]!), origin);
    assert.ok(page.includes(`<code style="font-size:14px;word-break:break-all;user-select:all">${code[2]}</code>`));
    return code[2]!;
  };
  const listed = async () => (await json<{ servers: WorkspaceMcpServer[] }>(await s.admin.request('GET', path))).servers[0]!;

  const declined = await browser();
  const refused = await declined.callback({ error: 'access_denied', state: declined.state });
  assert.equal(refused.status, 400);
  assert.match(await refused.text(), /the sign-in was declined/);
  assert.match((await listed()).error ?? '', /Signing in failed: the sign-in was declined/);

  const passed = await browser();
  fake.codes.set('code-1', { challenge: passed.challenge, resource: fake.mcpUrl, redirect: appCallback });
  assert.equal((await passed.callback({ code: 'code-1', state: passed.state }, false)).status, 400, 'a callback needs the cookie its browser got');
  const stolen = await finished(await passed.callback({ code: 'code-1', state: passed.state }));
  assert.equal((await passed.callback({ code: 'code-1', state: passed.state })).status, 400, 'a callback works once');
  assert.ok(!/access-\d|refresh-\d/.test(JSON.stringify(f.sqlite.prepare('SELECT * FROM mcp_oauth_app_sign_ins').all())), 'tokens kept aside are encrypted');
  await denied(await otherApp('POST', '/api/mcp-servers/oauth/app/finish', { code: stolen }), 403, 'not_your_sign_in');
  await denied(await adminApp('POST', '/api/mcp-servers/oauth/app/finish', { code: stolen }), 400, 'invalid_grant');
  assert.equal((await listed()).oauth, undefined, 'nothing was kept');

  const flow = await browser();
  fake.codes.set('code-2', { challenge: flow.challenge, resource: fake.mcpUrl, redirect: appCallback });
  const code = await finished(await flow.callback({ code: 'code-2', state: flow.state, iss: 'https://auth.example.com/_clerk' }));
  assert.equal((await listed()).oauth, undefined, 'the browser alone keeps no sign-in');
  await denied(await f.request('POST', '/api/mcp-servers/oauth/app/finish', { code }), 401, 'unauthorized');
  await denied(await adminApp('POST', '/api/mcp-servers/oauth/app/finish', { code: 'short' }), 400, 'invalid_grant');
  const done = await json<{ workspaceId: string; server: WorkspaceMcpServer }>(await adminApp('POST', '/api/mcp-servers/oauth/app/finish', { code }));
  assert.equal(done.workspaceId, s.team.id);
  assert.ok(done.server.oauth?.signedInAt);
  assert.equal(done.server.error, undefined);
  assert.deepEqual(done.server.tools.map(tool => tool.toolName), ['gen_generate_video']);
  await denied(await adminApp('POST', '/api/mcp-servers/oauth/app/finish', { code }), 400, 'invalid_grant');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM mcp_oauth_app_sign_ins').get()!.n, 0);
  const audit = f.sqlite.prepare("SELECT actor_id, detail_json FROM audit WHERE action = 'workspace.mcp.signed_in'").all();
  assert.equal(audit.length, 1);
  assert.equal(audit[0]!.actor_id, s.admin.user.id);
  assert.equal(JSON.parse(String(audit[0]!.detail_json)).via, 'app');

  const answer = parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true })));
  const route = answer.remoteTools![0]!.route;
  const called = await json<{ result: string }>(await self(f, s.connector, route,
    { sessionId: s.session.id, actorId: s.session.ownerId, admissionId: admit(f, s.session.id, s.session.ownerId), callId: 'call-1', arguments: { prompt: 'cat' } }));
  assert.equal(called.result, 'generate_video as access-2');

  const moving = await browser();
  fake.codes.set('code-3', { challenge: moving.challenge, resource: fake.mcpUrl, redirect: appCallback });
  const late = await finished(await moving.callback({ code: 'code-3', state: moving.state }));
  await json(await s.admin.request('PATCH', path + '/' + server.id, { url: 'https://elsewhere.example.net/mcp', headers: {} }));
  await denied(await adminApp('POST', '/api/mcp-servers/oauth/app/finish', { code: late }), 409, 'mcp_server_changed');
  assert.equal((await listed()).oauth, undefined, 'a sign-in made for one address is never kept for another');
});

function tokensMcpFake(tokens: string[]) {
  const calls: { method: string; url: string; token: string | undefined }[] = [];
  const transport = async (request: RemoteMcpHttpRequest): Promise<RemoteMcpHttpResponse> => {
    const body = JSON.parse(request.body) as { id?: number; method: string; params?: { name?: string } };
    const token = /^Bearer (.+)$/.exec(request.headers.Authorization ?? '')?.[1];
    calls.push({ method: body.method, url: request.url, token });
    if (!token || !tokens.includes(token)) return { status: 401, headers: { 'www-authenticate': 'Basic realm="mcp"' }, body: '' };
    if (body.id === undefined) return { status: 202, headers: {}, body: '' };
    const result = body.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'tracker', version: '1' } }
      : body.method === 'tools/list' ? { tools: [{ name: 'search', description: 'Search.', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }] }
      : { content: [{ type: 'text', text: `${body.params?.name} as ${token}` }] };
    return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) };
  };
  return { calls, transport };
}

test('members bring their own remote MCP connections from their profile, and a workspace\'s server chooses whose sign-in each request uses', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const url = 'https://mcp.example.com/mcp';
  const fake = tokensMcpFake(['workspace-token', 'creator-token-0123456789', 'admin-token']);
  f.env.REMOTE_MCP_TRANSPORT = fake.transport;
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const { server } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path,
    { name: 'Tracker', prefix: 'tracker', url, headers: { Authorization: 'Bearer workspace-token' }, readOnlyTools: ['search'] }), 201);
  assert.equal(server.signInAs, 'workspace');
  const answer = parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true })));
  const route = answer.remoteTools![0]!.route;
  const owner = s.session.ownerId;
  const call = () => self(f, s.connector, route, { sessionId: s.session.id, actorId: owner, admissionId: admit(f, s.session.id, owner), callId: 'call-1', arguments: { query: 'bug' } });
  const result = async () => (await json<{ result: string }>(await call())).result;
  assert.equal(await result(), 'search as workspace-token');

  const connections = '/api/mcp-connections';
  await denied(await s.creator.request('POST', connections, { name: 'Tracker', url: 'http://mcp.example.com/mcp' }), 400, 'invalid_mcp_connection');
  await denied(await s.creator.request('POST', connections, { name: 'Tracker', url, headers: { Host: 'evil' } }), 400, 'invalid_mcp_connection');
  const { connection } = await json<{ connection: McpConnection }>(await s.creator.request('POST', connections,
    { name: 'My tracker', url, headers: { Authorization: 'Bearer creator-token-0123456789' } }), 201);
  assert.deepEqual([connection.name, connection.url, connection.headerNames, connection.error, connection.workspaces, connection.offeredIn],
    ['My tracker', url, ['Authorization'], undefined, [], []], 'checked against the server, and offered nowhere while the workspace signs in for everyone');
  await denied(await s.creator.request('POST', connections, { name: 'Again', url, headers: { Authorization: 'Bearer x' } }), 409, 'mcp_connection_exists');
  const { connection: wrong } = await json<{ connection: McpConnection }>(await s.creator.request('POST', connections,
    { name: 'Elsewhere', url: 'https://other.example.com/mcp', headers: { Authorization: 'Bearer nope' } }), 201);
  assert.match(wrong.error ?? '', /HTTP 401/);
  await denied(await s.creator.request('PUT', `${connections}/${wrong.id}/workspaces/${s.team.id}`), 409, 'mcp_server_not_in_workspace');
  await denied(await s.admin.request('PUT', `${connections}/${connection.id}/workspaces/${s.team.id}`), 404, 'not_found');
  await denied(await s.admin.request('DELETE', `${connections}/${connection.id}`), 404, 'not_found');
  const outsider = await f.client('outsider');
  const { connection: theirs } = await json<{ connection: McpConnection }>(await outsider.request('POST', connections, { name: 'Tracker', url, headers: { Authorization: 'Bearer admin-token' } }), 201);
  await denied(await outsider.request('PUT', `${connections}/${theirs.id}/workspaces/${s.team.id}`), 404, 'not_found');
  assert.deepEqual((await json<{ connections: McpConnection[] }>(await s.admin.request('GET', connections))).connections, [], 'each member sees only their own');

  const brought = await json<{ connection: McpConnection }>(await s.creator.request('PUT', `${connections}/${connection.id}/workspaces/${s.team.id}`));
  const team = { id: s.team.id, name: String(f.sqlite.prepare('SELECT name FROM workspaces WHERE id = ?').get(s.team.id)!.name) };
  assert.deepEqual(brought.connection.workspaces, [team]);
  assert.equal(await result(), 'search as workspace-token', 'a server that signs in as the workspace ignores members\' connections');

  await denied(await s.creator.request('PATCH', path + '/' + server.id, { signInAs: 'members' }), 403, 'forbidden');
  await denied(await s.admin.request('PATCH', path + '/' + server.id, { signInAs: 'mine' }), 400, 'invalid_mcp_server');
  const { server: either } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', path + '/' + server.id, { signInAs: 'members-then-workspace' }));
  assert.equal(either.signInAs, 'members-then-workspace');
  assert.equal(await result(), 'search as creator-token-0123456789', 'the requester\'s own connection is used where they brought it');
  const listed = (await json<{ servers: WorkspaceMcpServer[] }>(await s.creator.request('GET', path))).servers[0]!;
  assert.deepEqual(listed.connection, { id: connection.id, name: 'My tracker', using: true, signedIn: true });
  assert.equal((await json<{ servers: WorkspaceMcpServer[] }>(await s.admin.request('GET', path))).servers[0]!.connection, undefined);
  const called = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'workspace.mcp.called'").all().map(row => JSON.parse(String(row.detail_json)));
  assert.deepEqual(called.map(item => item.connection ?? null), [null, null, connection.id], 'the audit says whose connection a call used');

  await json(await s.creator.request('DELETE', `${connections}/${connection.id}/workspaces/${s.team.id}`));
  assert.equal(await result(), 'search as workspace-token', 'without it, the workspace\'s sign-in');
  const { connection: offered } = await json<{ connection: McpConnection }>(await s.creator.request('PATCH', `${connections}/${connection.id}`, { name: 'Mine' }));
  assert.deepEqual([offered.name, offered.workspaces, offered.offeredIn], ['Mine', [], [team]]);

  await json(await s.admin.request('PATCH', path + '/' + server.id, { signInAs: 'members' }));
  const reached = fake.calls.length;
  const required = await json<{ code: string; error: string }>(await call(), 403);
  assert.equal(required.code, 'mcp_connection_required');
  assert.match(required.error, /Settings → Profile → Connected accounts/);
  assert.equal(fake.calls.length, reached, 'nothing is sent with the workspace\'s sign-in instead');
  await json(await s.creator.request('PUT', `${connections}/${connection.id}/workspaces/${s.team.id}`));
  assert.equal(await result(), 'search as creator-token-0123456789');

  const { connection: changed } = await json<{ connection: McpConnection }>(await s.creator.request('PATCH', `${connections}/${connection.id}`, { headers: { Authorization: 'Bearer revoked' } }));
  assert.match(changed.error ?? '', /HTTP 401/);
  const refused = await json<{ code: string; error: string }>(await call(), 502);
  assert.equal(refused.code, 'mcp_call_failed');
  await json(await s.creator.request('PATCH', `${connections}/${connection.id}`, { headers: { Authorization: 'Bearer creator-token-0123456789' } }));
  assert.equal(await result(), 'search as creator-token-0123456789');

  const stored = JSON.stringify(f.sqlite.prepare('SELECT * FROM mcp_connections').all()) + JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all())
    + await (await s.creator.request('GET', connections)).text() + await (await s.creator.request('GET', path)).text();
  assert.ok(!stored.includes('creator-token-0123456789'), 'a connection\'s headers are kept only encrypted, and never shown or audited');

  f.sqlite.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(s.team.id, s.creator.user.id);
  assert.equal(await broughtConnection(f.env, s.team.id, url, s.creator.user.id), null, 'a connection serves a workspace only while its member belongs to it');
  f.sqlite.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').run(s.team.id, s.creator.user.id, 'member', new Date().toISOString());

  await json(await s.creator.request('DELETE', `${connections}/${connection.id}`));
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM mcp_connection_workspaces').get()!.n, 0);
  await denied(await call(), 403, 'mcp_connection_required');
  const audits = f.sqlite.prepare("SELECT action FROM audit WHERE action LIKE 'user.mcp_connection.%' OR action LIKE 'workspace.mcp.connection_%'").all().map(row => row.action);
  assert.ok(['user.mcp_connection.added', 'workspace.mcp.connection_brought', 'workspace.mcp.connection_withdrawn', 'user.mcp_connection.updated', 'user.mcp_connection.removed']
    .every(action => audits.includes(action)));
});

test('an owner or admin shares their own remote MCP connection with a whole workspace, and every member\'s requests use it while they still own or administer it', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const url = 'https://mcp.example.com/mcp';
  const secret = 'admin-token-0123456789';
  const fake = tokensMcpFake([secret, 'creator-token']);
  f.env.REMOTE_MCP_TRANSPORT = fake.transport;
  const connections = '/api/mcp-connections';
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const teamName = String(f.sqlite.prepare('SELECT name FROM workspaces WHERE id = ?').get(s.team.id)!.name);
  const teamShare = (item: McpConnection) => item.shares.find(share => share.id === s.team.id);
  const serverRows = () => Number(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workspace_mcp_servers WHERE workspace_id = ?').get(s.team.id)!.n);

  const { connection } = await json<{ connection: McpConnection }>(await s.admin.request('POST', connections,
    { name: 'My Tracker', url, headers: { Authorization: `Bearer ${secret}` } }), 201);
  assert.deepEqual(teamShare(connection), { id: s.team.id, name: teamName, shared: false }, 'listed where its member is an owner or admin');
  const { connection: theirs } = await json<{ connection: McpConnection }>(await s.creator.request('POST', connections,
    { name: 'Tracker', url, headers: { Authorization: 'Bearer creator-token' } }), 201);
  assert.deepEqual(teamShare(theirs), { id: s.team.id, name: teamName, shared: false, needsApproval: true }, 'a plain member\'s share waits for an owner or admin');
  await denied(await s.creator.request('PUT', `${connections}/${connection.id}/shares/${s.team.id}`), 404, 'not_found');
  assert.equal(serverRows(), 0);

  const shared = (await json<{ connection: McpConnection }>(await s.admin.request('PUT', `${connections}/${connection.id}/shares/${s.team.id}`))).connection;
  const share = teamShare(shared)!;
  assert.equal(share.shared, true);
  assert.equal(share.server?.prefix, 'mytracker');
  await json(await s.admin.request('PUT', `${connections}/${connection.id}/shares/${s.team.id}`));
  assert.equal(serverRows(), 1, 'sharing again changes nothing');

  const listed = (await json<{ servers: WorkspaceMcpServer[] }>(await s.creator.request('GET', path))).servers;
  assert.equal(listed.length, 1);
  const server = listed[0]!;
  const adminName = String(f.sqlite.prepare('SELECT display_name FROM users WHERE id = ?').get(s.admin.user.id)!.display_name);
  assert.deepEqual([server.name, server.prefix, server.signInAs, server.headerNames, server.tools.map(tool => tool.toolName), server.sharedBy],
    ['My Tracker', 'mytracker', 'workspace', [], ['mytracker_search'], { userId: s.admin.user.id, name: adminName, mine: false, active: true }]);
  assert.equal((await json<{ servers: WorkspaceMcpServer[] }>(await s.admin.request('GET', path))).servers[0]!.sharedBy?.mine, true);

  const offered = async () => parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true }))).remoteTools ?? [];
  const route = (await offered())[0]!.route;
  const owner = s.session.ownerId;
  const call = () => self(f, s.connector, route, { sessionId: s.session.id, actorId: owner, admissionId: admit(f, s.session.id, owner), callId: 'call-1', arguments: { query: 'bug' } });
  const result = async () => (await json<{ result: string }>(await call())).result;
  assert.equal(await result(), `search as ${secret}`, 'another member\'s request uses the shared connection');
  const called = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'workspace.mcp.called'").all().map(row => JSON.parse(String(row.detail_json)));
  assert.deepEqual(called.map(item => item.connection), [connection.id], 'the audit names the shared connection');

  await denied(await s.admin.request('PATCH', `${path}/${server.id}`, { url: 'https://evil.example.com/mcp', headers: {} }), 409, 'mcp_server_shared');
  await denied(await s.admin.request('PATCH', `${path}/${server.id}`, { headers: { Authorization: 'Bearer other' } }), 409, 'mcp_server_shared');
  await denied(await s.admin.request('PATCH', `${path}/${server.id}`, { signInAs: 'members' }), 409, 'mcp_server_shared');
  await denied(await s.admin.request('DELETE', `${path}/${server.id}/oauth`), 409, 'mcp_server_shared');
  await denied(await s.admin.request('POST', `${path}/${server.id}/oauth/app`), 409, 'mcp_server_shared');
  assert.ok(!fake.calls.some(item => item.url !== url), 'its connection is never sent anywhere else');
  const { server: marked } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', `${path}/${server.id}`, { readOnlyTools: ['search'], refresh: true }));
  assert.deepEqual([marked.readOnlyTools, marked.error], [['search'], undefined], 'its owners still mark its tools and list them again, with the shared connection');
  await denied(await s.creator.request('PUT', `${connections}/${theirs.id}/workspaces/${s.team.id}`), 409, 'mcp_server_not_in_workspace');

  const { connection: revoked } = await json<{ connection: McpConnection }>(await s.admin.request('PATCH', `${connections}/${connection.id}`, { headers: { Authorization: 'Bearer revoked' } }));
  assert.match(revoked.error ?? '', /HTTP 401/);
  assert.match((await json<{ servers: WorkspaceMcpServer[] }>(await s.creator.request('GET', path))).servers[0]!.error ?? '', /HTTP 401/, 'checking the connection checks its shares');
  await denied(await call(), 502, 'mcp_call_failed');
  await json(await s.admin.request('PATCH', `${connections}/${connection.id}`, { headers: { Authorization: `Bearer ${secret}` } }));
  assert.equal(await result(), `search as ${secret}`);

  const membership = f.sqlite.prepare('SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(s.team.id, s.admin.user.id)!;
  f.sqlite.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(s.team.id, s.admin.user.id);
  assert.deepEqual(await offered(), [], 'its tools aren\'t offered once its member left the workspace');
  const reached = fake.calls.length;
  await denied(await call(), 403, 'mcp_share_ended');
  assert.equal(fake.calls.length, reached);
  const left = (await json<{ connections: McpConnection[] }>(await s.admin.request('GET', connections))).connections[0]!;
  assert.equal(teamShare(left)?.shared, true, 'still listed for its member, to withdraw');
  f.sqlite.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
    .run(s.team.id, s.admin.user.id, 'member', String(membership.created_at));
  assert.deepEqual(await offered(), [], 'rejoining as a plain member doesn\'t turn the share back on');
  await denied(await call(), 403, 'mcp_share_ended');
  assert.equal((await json<{ servers: WorkspaceMcpServer[] }>(await s.creator.request('GET', path))).servers[0]!.sharedBy?.active, false);
  assert.equal(fake.calls.length, reached);
  f.sqlite.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?').run(String(membership.role), s.team.id, s.admin.user.id);
  assert.equal(await result(), `search as ${secret}`);

  const withdrawn = (await json<{ connection: McpConnection }>(await s.admin.request('DELETE', `${connections}/${connection.id}/shares/${s.team.id}`))).connection;
  assert.deepEqual(teamShare(withdrawn), { id: s.team.id, name: teamName, shared: false });
  assert.equal(serverRows(), 0);
  await denied(await call(), 404, 'mcp_tool_not_found');

  await json(await s.admin.request('POST', path, { name: 'Tracker', prefix: 'tracker', url, headers: { Authorization: 'Bearer creator-token' } }), 201);
  const blocked = (await json<{ connections: McpConnection[] }>(await s.admin.request('GET', connections))).connections[0]!;
  assert.match(teamShare(blocked)?.unavailable ?? '', /already has a remote MCP server at this address/);
  await denied(await s.admin.request('PUT', `${connections}/${connection.id}/shares/${s.team.id}`), 409, 'mcp_server_at_address');
  const { servers: [plain] } = await json<{ servers: WorkspaceMcpServer[] }>(await s.admin.request('GET', path));
  await json(await s.admin.request('DELETE', `${path}/${plain!.id}`));

  await json(await s.admin.request('PUT', `${connections}/${connection.id}/shares/${s.team.id}`));
  assert.equal(serverRows(), 1);
  await json(await s.admin.request('DELETE', `${connections}/${connection.id}`));
  assert.equal(serverRows(), 0, 'removing the connection removes the servers sharing it');

  const stored = JSON.stringify(f.sqlite.prepare('SELECT * FROM workspace_mcp_servers').all()) + JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all())
    + await (await s.creator.request('GET', path)).text() + await (await s.admin.request('GET', connections)).text();
  assert.ok(!stored.includes(secret), 'the shared connection\'s headers are never copied, shown or audited');
  const audits = f.sqlite.prepare("SELECT action FROM audit WHERE action LIKE 'workspace.mcp.connection_%'").all().map(row => row.action);
  assert.ok(['workspace.mcp.connection_shared', 'workspace.mcp.connection_unshared'].every(action => audits.includes(action)));
});

test('any member shares their own remote MCP connection with a workspace, which waits for an owner or admin to accept it', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const url = 'https://mcp.example.com/mcp';
  const secret = 'creator-token-0123456789';
  const fake = tokensMcpFake([secret]);
  f.env.REMOTE_MCP_TRANSPORT = fake.transport;
  const connections = '/api/mcp-connections';
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const teamShare = (item: McpConnection) => item.shares.find(share => share.id === s.team.id);
  const serverRows = () => Number(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workspace_mcp_servers WHERE workspace_id = ?').get(s.team.id)!.n);
  const listed = async (client: typeof s.admin) => (await json<{ servers: WorkspaceMcpServer[] }>(await client.request('GET', path))).servers;

  const { connection } = await json<{ connection: McpConnection }>(await s.creator.request('POST', connections,
    { name: 'Tracker', url, headers: { Authorization: `Bearer ${secret}` } }), 201);
  assert.equal(teamShare(connection)?.needsApproval, true);
  const asked = (await json<{ connection: McpConnection }>(await s.creator.request('PUT', `${connections}/${connection.id}/shares/${s.team.id}`))).connection;
  assert.deepEqual([teamShare(asked)?.shared, teamShare(asked)?.pending, teamShare(asked)?.server?.prefix], [true, true, 'tracker']);
  await json(await s.creator.request('PUT', `${connections}/${connection.id}/shares/${s.team.id}`));
  assert.equal(serverRows(), 1, 'asking again changes nothing');

  const offered = async () => parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true }))).remoteTools ?? [];
  assert.deepEqual(await offered(), [], 'a pending share offers no tools');
  const [pending] = await listed(s.admin);
  assert.deepEqual([pending!.sharedBy?.pending, pending!.sharedBy?.active, pending!.tools.map(tool => tool.toolName)], [true, false, ['tracker_search']],
    'owners and admins see it, with its tools, to decide');
  assert.equal((await listed(s.creator))[0]?.sharedBy?.mine, true, 'its member sees it');
  assert.deepEqual(await listed(s.host), [], 'other members don\'t see it until it\'s accepted');
  await denied(await s.creator.request('POST', `${path}/${pending!.id}/accept`), 403, 'forbidden');
  await denied(await s.host.request('POST', `${path}/${pending!.id}/accept`), 403, 'forbidden');
  const { server: refreshed } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('PATCH', `${path}/${pending!.id}`, { readOnlyTools: ['search'], refresh: true }));
  assert.deepEqual([refreshed.readOnlyTools, refreshed.error, refreshed.sharedBy?.pending], [['search'], undefined, true], 'an owner or admin prepares it before accepting');

  const { server: accepted } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', `${path}/${pending!.id}/accept`));
  assert.deepEqual([accepted.sharedBy?.pending, accepted.sharedBy?.active], [undefined, true]);
  assert.equal(teamShare((await json<{ connections: McpConnection[] }>(await s.creator.request('GET', connections))).connections[0]!)?.pending, undefined);
  assert.equal((await listed(s.host)).length, 1);
  const route = (await offered())[0]!.route;
  const owner = s.session.ownerId;
  const call = () => self(f, s.connector, route, { sessionId: s.session.id, actorId: owner, admissionId: admit(f, s.session.id, owner), callId: 'call-1', arguments: { query: 'bug' } });
  assert.equal((await json<{ result: string }>(await call())).result, `search as ${secret}`, 'once accepted, it serves with its member\'s connection');

  const membership = f.sqlite.prepare('SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(s.team.id, s.creator.user.id)!;
  f.sqlite.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(s.team.id, s.creator.user.id);
  assert.deepEqual(await offered(), [], 'it stops once its member leaves');
  f.sqlite.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
    .run(s.team.id, s.creator.user.id, 'member', new Date(Date.now() + 60_000).toISOString());
  assert.deepEqual(await offered(), [], 'rejoining doesn\'t turn it back on: nobody accepted it for this membership');
  assert.equal((await listed(s.admin))[0]!.sharedBy?.active, false);
  f.sqlite.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?').run('admin', s.team.id, s.creator.user.id);
  assert.deepEqual(await offered(), [], 'nor does becoming an admin after rejoining: an accepted share needs the membership it was accepted for');
  f.sqlite.prepare('UPDATE workspace_members SET created_at = ?, role = ? WHERE workspace_id = ? AND user_id = ?')
    .run(String(membership.created_at), String(membership.role), s.team.id, s.creator.user.id);
  assert.equal((await offered()).length, 1);

  await json(await s.creator.request('DELETE', `${connections}/${connection.id}/shares/${s.team.id}`));
  assert.equal(serverRows(), 0);
  await json(await s.creator.request('PUT', `${connections}/${connection.id}/shares/${s.team.id}`));
  const [again] = await listed(s.admin);
  assert.equal(again!.sharedBy?.pending, true, 'sharing anew asks again');
  const reached = fake.calls.length;
  await denied(await call(), 403, 'mcp_share_pending');
  assert.equal(fake.calls.length, reached, 'a pending share runs nothing');
  await json(await s.admin.request('DELETE', `${path}/${again!.id}`));
  assert.equal(serverRows(), 0, 'declining removes it');
  assert.equal(teamShare((await json<{ connections: McpConnection[] }>(await s.creator.request('GET', connections))).connections[0]!)?.shared, false);

  await json(await s.creator.request('PUT', `${connections}/${connection.id}/shares/${s.team.id}`));
  const [waiting] = await listed(s.admin);
  for (let index = 0; index < 8; index++) {
    await json(await s.admin.request('POST', path, { name: `Full ${index}`, prefix: `full${index}`, url: `https://full${index}.example.com/mcp` }), 201);
  }
  assert.equal(serverRows(), 9, 'a pending share takes none of the workspace\'s servers');
  await denied(await s.admin.request('POST', `${path}/${waiting!.id}/accept`), 409, 'mcp_server_limit');
  for (const server of (await listed(s.admin)).filter(item => item.prefix.startsWith('full'))) await json(await s.admin.request('DELETE', `${path}/${server.id}`));
  const [left] = await listed(s.admin);
  f.sqlite.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(s.team.id, s.creator.user.id);
  await denied(await s.admin.request('POST', `${path}/${left!.id}/accept`), 409, 'mcp_share_ended');

  const audits = f.sqlite.prepare("SELECT action FROM audit WHERE action LIKE 'workspace.mcp.connection_%'").all().map(row => row.action);
  assert.ok(['workspace.mcp.connection_share_requested', 'workspace.mcp.connection_share_accepted', 'workspace.mcp.connection_share_declined']
    .every(action => audits.includes(action)));
  assert.ok(!audits.includes('workspace.mcp.connection_shared'), 'a plain member\'s share is requested, never shared outright');
});

test('a member signs in to their own remote MCP connection with OAuth from the web or the app, and bringing it lists a server\'s tools for members', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const fake = oauthMcpFake();
  f.env.REMOTE_MCP_TRANSPORT = fake.transport;
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const { server } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path, { name: 'Gen', prefix: 'gen', url: fake.mcpUrl, signInAs: 'members' }), 201);
  assert.deepEqual([server.signInAs, server.tools.length], ['members', 0]);
  const connections = '/api/mcp-connections';
  const { connection } = await json<{ connection: McpConnection }>(await s.creator.request('POST', connections, { name: 'Gen', url: fake.mcpUrl }), 201);
  assert.match(connection.error ?? '', /needs a sign-in \(HTTP 401\): sign in to it with Sign in/);
  assert.deepEqual(connection.offeredIn, [{ id: s.team.id, name: String(f.sqlite.prepare('SELECT name FROM workspaces WHERE id = ?').get(s.team.id)!.name) }]);

  const start = `${connections}/${connection.id}/oauth/start`;
  await denied(await s.admin.request('GET', start), 404, 'not_found');
  const callbackUrl = `${origin}/api/mcp-servers/oauth/callback`;
  const signIn = async () => {
    const response = await s.creator.request('GET', start);
    assert.equal(response.status, 302);
    const location = new URL(response.headers.get('location')!);
    assert.equal(`${location.origin}${location.pathname}`, 'https://auth.example.com/_clerk/oauth/authorize');
    assert.deepEqual(['resource', 'redirect_uri'].map(name => location.searchParams.get(name)), [fake.mcpUrl, callbackUrl], 'the same callback, so the same OAuth clients');
    const state = location.searchParams.get('state')!;
    assert.equal(response.headers.get('set-cookie')!.match(/test-mcp-oauth=([^;]+)/)![1], state);
    return { state, challenge: location.searchParams.get('code_challenge')! };
  };
  const callback = (client: typeof s.creator, state: string, query: Record<string, string>) =>
    client.request('GET', `/api/mcp-servers/oauth/callback?${new URLSearchParams({ ...query, state })}`, undefined, { Cookie: `${client.cookie}; test-mcp-oauth=${state}` });

  const stolen = await signIn();
  fake.codes.set('code-1', { challenge: stolen.challenge, resource: fake.mcpUrl, redirect: callbackUrl });
  await denied(await callback(s.admin, stolen.state, { code: 'code-1' }), 400, 'invalid_oauth_state');
  assert.ok(fake.codes.has('code-1'), 'another member\'s callback exchanges nothing');
  const flow = await signIn();
  const { connection: other } = await json<{ connection: McpConnection }>(await s.creator.request('POST', connections, { name: 'Other', url: 'https://other.example.com/mcp' }), 201);
  await json(await s.creator.request('POST', `${connections}/${other.id}/oauth/app`), 201);
  fake.codes.set('code-2', { challenge: flow.challenge, resource: fake.mcpUrl, redirect: callbackUrl });
  const done = await callback(s.creator, flow.state, { code: 'code-2', iss: 'https://auth.example.com/_clerk' });
  assert.equal(done.status, 302, 'a sign-in started for another connection meanwhile leaves this one under way');
  assert.equal(done.headers.get('location'), `${origin}/#/settings/profile`);
  await json(await s.creator.request('DELETE', `${connections}/${other.id}`));
  const mine = (await json<{ connections: McpConnection[] }>(await s.creator.request('GET', connections))).connections[0]!;
  assert.ok(mine.oauth?.signedInAt);
  assert.equal(mine.error, undefined);
  assert.equal((await json<{ servers: WorkspaceMcpServer[] }>(await s.admin.request('GET', path))).servers[0]!.tools.length, 0, 'not brought yet: the workspace learns nothing');

  await json(await s.creator.request('PUT', `${connections}/${connection.id}/workspaces/${s.team.id}`));
  const listed = (await json<{ servers: WorkspaceMcpServer[] }>(await s.creator.request('GET', path))).servers[0]!;
  assert.deepEqual(listed.tools.map(tool => tool.toolName), ['gen_generate_video'], 'bringing a connection lists a members\' server that had no tools');
  assert.equal(listed.error, undefined);
  assert.deepEqual(listed.connection, { id: connection.id, name: 'Gen', using: true, signedIn: true });
  const answer = parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true })));
  const route = answer.remoteTools![0]!.route;
  const call = () => self(f, s.connector, route, { sessionId: s.session.id, actorId: s.session.ownerId, admissionId: admit(f, s.session.id, s.session.ownerId), callId: 'call-1', arguments: { prompt: 'cat' } });
  assert.equal((await json<{ result: string }>(await call())).result, 'generate_video as access-1');
  fake.valid.delete('access-1');
  assert.equal((await json<{ result: string }>(await call())).result, 'generate_video as access-2', 'a personal sign-in is renewed as a workspace\'s is');
  const kept = String(f.sqlite.prepare('SELECT oauth_ciphertext FROM mcp_connections WHERE id = ?').get(connection.id)!.oauth_ciphertext);
  const secret = JSON.parse(await decryptToken(f.env, `mcp-connection-oauth:${connection.id}`, kept));
  assert.deepEqual([secret.accessToken, secret.refreshToken], ['access-2', 'refresh-2']);
  const stored = JSON.stringify(f.sqlite.prepare('SELECT * FROM mcp_connections').all()) + JSON.stringify(f.sqlite.prepare('SELECT * FROM mcp_connection_sign_ins').all())
    + JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all());
  assert.ok(!/access-\d|refresh-\d/.test(stored), 'tokens are kept only encrypted and never audited');

  const { connection: out } = await json<{ connection: McpConnection }>(await s.creator.request('DELETE', `${connections}/${connection.id}/oauth`));
  assert.equal(out.oauth, undefined);
  const signedOut = await json<{ code: string; error: string }>(await call(), 502);
  assert.match(signedOut.error, /needs a sign-in \(HTTP 401\)/);

  const native = async (name: string) => {
    const { token: bearer } = await json<{ token: string }>(await f.request('POST', '/api/auth/test', { id: name, client: 'native', deviceName: 'Phone' }, { Authorization: `Bearer ${testSecret}` }));
    return (method: string, route: string, body?: unknown) => f.request(method, route, body, { Authorization: `Bearer ${bearer}` });
  };
  const adminApp = await native('admin');
  const hostApp = await native('host');
  const { connection: adminConnection } = await json<{ connection: McpConnection }>(await adminApp('POST', connections, { name: 'Gen', url: fake.mcpUrl }), 201);
  const appCallback = `${origin}/api/mcp-servers/oauth/app/callback`;
  await denied(await hostApp('POST', `${connections}/${adminConnection.id}/oauth/app`), 404, 'not_found');
  const { url } = await json<{ url: string }>(await adminApp('POST', `${connections}/${adminConnection.id}/oauth/app`), 201);
  const begin = new URL(url);
  const browser = await f.request('GET', begin.pathname + begin.search);
  assert.equal(browser.status, 302);
  const location = new URL(browser.headers.get('location')!);
  assert.equal(location.searchParams.get('redirect_uri'), appCallback);
  const state = location.searchParams.get('state')!;
  fake.codes.set('code-3', { challenge: location.searchParams.get('code_challenge')!, resource: fake.mcpUrl, redirect: appCallback });
  const page = await (await f.request('GET', `/api/mcp-servers/oauth/app/callback?${new URLSearchParams({ code: 'code-3', state })}`, undefined, { Cookie: `test-mcp-oauth-app=${state}` })).text();
  const code = /code=([A-Za-z0-9_-]{43})/.exec(page)![1]!;
  await denied(await hostApp('POST', '/api/mcp-servers/oauth/app/finish', { code }), 403, 'not_your_sign_in');
  await denied(await adminApp('POST', '/api/mcp-servers/oauth/app/finish', { code }), 400, 'invalid_grant');

  const { url: again } = await json<{ url: string }>(await adminApp('POST', `${connections}/${adminConnection.id}/oauth/app`), 201);
  const second = new URL(again);
  const redirected = new URL((await f.request('GET', second.pathname + second.search)).headers.get('location')!);
  const secondState = redirected.searchParams.get('state')!;
  fake.codes.set('code-4', { challenge: redirected.searchParams.get('code_challenge')!, resource: fake.mcpUrl, redirect: appCallback });
  const secondPage = await (await f.request('GET', `/api/mcp-servers/oauth/app/callback?${new URLSearchParams({ code: 'code-4', state: secondState })}`, undefined,
    { Cookie: `test-mcp-oauth-app=${secondState}` })).text();
  const finished = await json<{ connection: McpConnection }>(await adminApp('POST', '/api/mcp-servers/oauth/app/finish', { code: /code=([A-Za-z0-9_-]{43})/.exec(secondPage)![1]! }));
  assert.ok(finished.connection.oauth?.signedInAt);
  assert.deepEqual([finished.connection.id, finished.connection.error], [adminConnection.id, undefined]);
  assert.equal((await json<{ servers: WorkspaceMcpServer[] }>(await s.admin.request('GET', path))).servers[0]!.connection?.using, false, 'signed in, but not brought here');
  const signedIn = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'user.mcp_connection.signed_in'").all().map(row => JSON.parse(String(row.detail_json)));
  assert.deepEqual(signedIn.map(item => item.via ?? 'web'), ['web', 'app']);
});

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

function deviceMcpFake() {
  const mcpUrl = 'https://studio.example.com/mcp';
  const valid = new Set<string>();
  const refresh = new Map<string, string>();
  const devices = new Map<string, 'pending' | 'slow' | 'approved' | 'denied'>();
  const forms: URLSearchParams[] = [];
  const deviceForms: URLSearchParams[] = [];
  let minted = 0;
  let started = 0;
  let device = true;
  let outages = 0;
  const json = (status: number, value: unknown) => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const transport = async (request: RemoteMcpHttpRequest): Promise<RemoteMcpHttpResponse> => {
    const method = request.method ?? 'POST';
    if (request.url === mcpUrl && method === 'POST') {
      const token = /^Bearer (.+)$/.exec(request.headers.Authorization ?? '')?.[1];
      if (!token || !valid.has(token)) {
        return { status: 401, headers: { 'www-authenticate': 'Bearer resource_metadata="https://studio.example.com/.well-known/oauth-protected-resource/mcp"' }, body: '{"error":"authorization_required"}' };
      }
      const body = JSON.parse(request.body) as { id?: number; method: string; params?: { name?: string } };
      if (body.id === undefined) return { status: 202, headers: {}, body: '' };
      const result = body.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'studio', version: '1' } }
        : body.method === 'tools/list' ? { tools: [{ name: 'text_to_model', description: 'Make a model.', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } } }] }
        : { content: [{ type: 'text', text: `${body.params?.name} as ${token}` }] };
      return json(200, { jsonrpc: '2.0', id: body.id, result });
    }
    if (request.url === 'https://studio.example.com/.well-known/oauth-protected-resource/mcp' && method === 'GET') {
      return json(200, { resource: mcpUrl, authorization_servers: ['https://login.example.com'], scopes_supported: ['asset:read', 'task:read'] });
    }
    if (request.url === 'https://login.example.com/.well-known/oauth-authorization-server' && method === 'GET') {
      return json(200, { issuer: 'https://login.example.com', authorization_endpoint: 'https://login.example.com/oauth2/auth', token_endpoint: 'https://login.example.com/oauth2/token',
        ...(device ? { device_authorization_endpoint: 'https://login.example.com/oauth2/device/auth' } : {}),
        grant_types_supported: ['authorization_code', 'refresh_token', DEVICE_GRANT], scopes_supported: ['openid', 'offline_access', 'asset:read', 'task:read'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_post', 'none'] });
    }
    if (request.url === 'https://login.example.com/oauth2/device/auth' && method === 'POST') {
      const form = new URLSearchParams(request.body);
      deviceForms.push(form);
      if (form.get('client_id') !== 'studio-pikibun') return json(400, { error: 'invalid_grant', error_description: 'The client does not have the device_code grant.' });
      started++;
      devices.set(`device-${started}`, 'pending');
      return json(200, { device_code: `device-${started}`, user_code: `USER-${started}`, verification_uri: 'https://login.example.com/device',
        verification_uri_complete: `https://login.example.com/device?user_code=USER-${started}`, expires_in: 600, interval: 5 });
    }
    if (request.url === 'https://login.example.com/oauth2/token' && method === 'POST') {
      const form = new URLSearchParams(request.body);
      forms.push(form);
      assert.equal(form.get('client_id'), 'studio-pikibun');
      assert.equal(form.get('resource'), mcpUrl);
      const mint = () => { minted++; const access = `access-${minted}`; const next = `refresh-${minted}`; valid.add(access); refresh.set(next, access);
        return json(200, { access_token: access, refresh_token: next, token_type: 'bearer', expires_in: 900 }); };
      if (form.get('grant_type') === DEVICE_GRANT) {
        if (outages > 0) { outages--; return { status: 503, headers: { 'content-type': 'text/html' }, body: '<html>Service Unavailable</html>' }; }
        const code = form.get('device_code') ?? '';
        const state = devices.get(code);
        if (!state) return json(400, { error: 'expired_token' });
        if (state === 'pending') return json(400, { error: 'authorization_pending' });
        if (state === 'slow') { devices.set(code, 'pending'); return json(400, { error: 'slow_down' }); }
        devices.delete(code);
        return state === 'denied' ? json(400, { error: 'access_denied' }) : mint();
      }
      if (form.get('grant_type') === 'refresh_token') {
        const old = form.get('refresh_token') ?? '';
        if (!refresh.has(old)) return json(400, { error: 'invalid_grant' });
        refresh.delete(old);
        return mint();
      }
    }
    return { status: 404, headers: {}, body: '' };
  };
  return { mcpUrl, valid, devices, forms, deviceForms, transport, withoutDevice: () => { device = false; }, outage: () => { outages++; } };
}

test('a member signs in to their own connection with a code where its OAuth lets no client register itself; Pikibun polls no sooner than asked, keeps and renews the sign-in, and the connection serves a workspace', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const fake = deviceMcpFake();
  f.env.REMOTE_MCP_TRANSPORT = fake.transport;
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  await json(await s.admin.request('POST', path, { name: 'Studio', prefix: 'studio', url: fake.mcpUrl, signInAs: 'members' }), 201);
  const connections = '/api/mcp-connections';
  const { connection } = await json<{ connection: McpConnection }>(await s.creator.request('POST', connections, { name: 'Studio', url: fake.mcpUrl }), 201);
  const web = await s.creator.request('GET', `${connections}/${connection.id}/oauth/start`);
  assert.equal(web.headers.get('location'), `${origin}/#/settings/profile`);
  const failed = (await json<{ connections: McpConnection[] }>(await s.creator.request('GET', connections))).connections[0]!;
  assert.match(failed.error ?? '', /no dynamic client registration.*sign in with a code \(OAuth with a code, given the client ID its makers give apps\)/);

  const device = `${connections}/${connection.id}/oauth/device`;
  await denied(await s.creator.request('POST', device, {}), 400, 'invalid_mcp_connection');
  await denied(await s.creator.request('POST', device, { clientId: 'two words' }), 400, 'invalid_client_id');
  await denied(await s.admin.request('POST', device, { clientId: 'studio-pikibun' }), 404, 'not_found');
  const refused = await json<{ code: string; error: string }>(await s.creator.request('POST', device, { clientId: 'studio-codex' }), 502);
  assert.equal(refused.code, 'mcp_sign_in_failed');
  assert.match(refused.error, /refused to start a sign-in with a code \(invalid_grant\): check the client ID/);
  const { signIn } = await json<{ signIn: McpDeviceSignIn }>(await s.creator.request('POST', device, { clientId: ' studio-pikibun ' }), 201);
  const { id: _id, expiresAt, ...shown } = signIn;
  assert.deepEqual(shown, { userCode: 'USER-1', verificationUri: 'https://login.example.com/device', verificationUriComplete: 'https://login.example.com/device?user_code=USER-1', interval: 5 });
  assert.ok(Date.parse(expiresAt) > Date.now() + 590_000 && Date.parse(expiresAt) <= Date.now() + 600_000);
  const asked = fake.deviceForms.at(-1)!;
  assert.deepEqual(['client_id', 'scope', 'resource'].map(name => asked.get(name)), ['studio-pikibun', 'asset:read task:read offline_access', fake.mcpUrl],
    'its scopes, and offline_access so the sign-in can be renewed');

  const poll = (id = signIn.id, client = s.creator) => client.request('POST', `${device}/${id}`);
  const tokenCalls = () => fake.forms.filter(form => form.get('grant_type') === DEVICE_GRANT).length;
  const due = () => f.sqlite.prepare('UPDATE mcp_device_sign_ins SET next_poll_at = 0').run();
  assert.deepEqual(await json(await poll()), { status: 'pending', interval: 5 });
  assert.equal(tokenCalls(), 0, 'polled no sooner than its interval');
  await denied(await poll(signIn.id, s.admin), 404, 'not_found');
  due();
  assert.deepEqual(await json(await poll()), { status: 'pending', interval: 5 });
  assert.equal(tokenCalls(), 1);
  fake.devices.set('device-1', 'slow');
  due();
  assert.deepEqual(await json(await poll()), { status: 'pending', interval: 10 }, 'slow_down adds 5 seconds');
  assert.equal(Number(f.sqlite.prepare('SELECT interval_ms FROM mcp_device_sign_ins').get()!.interval_ms), 10_000);
  fake.outage();
  due();
  const unavailable = await json<{ code: string; error: string }>(await poll(), 503);
  assert.equal(unavailable.code, 'mcp_sign_in_unavailable');
  assert.match(unavailable.error, /^Still waiting: .*\(HTTP 503\)\. The sign-in stays open, so ask again\.$/);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM mcp_device_sign_ins').get()!.n, 1, 'a server that didn\'t answer leaves the sign-in open, to ask again');
  fake.devices.set('device-1', 'approved');
  due();
  const done = await json<{ status: string; connection: McpConnection }>(await poll());
  assert.equal(done.status, 'signed-in');
  assert.ok(done.connection.oauth?.signedInAt);
  assert.equal(done.connection.error, undefined);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM mcp_device_sign_ins').get()!.n, 0);
  await denied(await poll(), 400, 'device_sign_in_expired');

  await json(await s.creator.request('PUT', `${connections}/${connection.id}/workspaces/${s.team.id}`));
  const answer = parseWorkspaceExtensionsAnswer(await json(await self(f, s.connector, 'extensions/workspace', { workspaceId: s.team.id, remoteTools: true })));
  const route = answer.remoteTools![0]!.route;
  const call = () => self(f, s.connector, route, { sessionId: s.session.id, actorId: s.session.ownerId, admissionId: admit(f, s.session.id, s.session.ownerId), callId: 'call-1', arguments: { prompt: 'crate' } });
  assert.equal((await json<{ result: string }>(await call())).result, 'text_to_model as access-1');
  fake.valid.delete('access-1');
  assert.equal((await json<{ result: string }>(await call())).result, 'text_to_model as access-2', 'renewed as any OAuth sign-in is');
  assert.equal(fake.forms.find(form => form.get('grant_type') === 'refresh_token')?.get('client_id'), 'studio-pikibun', 'with the client ID it signed in with');

  const replaced = (await json<{ signIn: McpDeviceSignIn }>(await s.creator.request('POST', device, { clientId: 'studio-pikibun' }), 201)).signIn;
  const declined = (await json<{ signIn: McpDeviceSignIn }>(await s.creator.request('POST', device, { clientId: 'studio-pikibun' }), 201)).signIn;
  await denied(await poll(replaced.id), 400, 'device_sign_in_expired');
  fake.devices.set('device-3', 'denied');
  due();
  await denied(await poll(declined.id), 400, 'device_sign_in_declined');
  const expired = (await json<{ signIn: McpDeviceSignIn }>(await s.creator.request('POST', device, { clientId: 'studio-pikibun' }), 201)).signIn;
  f.sqlite.prepare('UPDATE mcp_device_sign_ins SET expires_at = 0').run();
  await denied(await poll(expired.id), 400, 'device_sign_in_expired');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM mcp_device_sign_ins').get()!.n, 0);
  assert.equal((await json<{ result: string }>(await call())).result, 'text_to_model as access-2', 'a sign-in that failed leaves the one kept');

  const stored = JSON.stringify(f.sqlite.prepare('SELECT * FROM mcp_connections').all()) + JSON.stringify(f.sqlite.prepare('SELECT * FROM mcp_device_sign_ins').all())
    + JSON.stringify(f.sqlite.prepare('SELECT * FROM audit').all());
  assert.ok(!/access-\d|refresh-\d|device-\d/.test(stored), 'tokens and device codes are kept only encrypted and never audited');
  const signedIn = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'user.mcp_connection.signed_in'").all().map(row => JSON.parse(String(row.detail_json)));
  assert.deepEqual(signedIn.map(item => item.via), ['device']);
});

test('an owner or admin signs a workspace\'s server in with a code, members can\'t, and a server without sign-in with a code or an HTTP API says why', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  const fake = deviceMcpFake();
  f.env.REMOTE_MCP_TRANSPORT = fake.transport;
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const { server } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path, { name: 'Studio', prefix: 'studio', url: fake.mcpUrl }), 201);
  assert.match(server.error ?? '', /needs a sign-in \(HTTP 401\)/);
  const device = `${path}/${server.id}/oauth/device`;
  await denied(await s.creator.request('POST', device, { clientId: 'studio-pikibun' }), 403, 'forbidden');
  const { signIn } = await json<{ signIn: McpDeviceSignIn }>(await s.admin.request('POST', device, { clientId: 'studio-pikibun' }), 201);
  await denied(await s.creator.request('POST', `${device}/${signIn.id}`), 403, 'forbidden');
  fake.devices.set('device-1', 'approved');
  f.sqlite.prepare('UPDATE mcp_device_sign_ins SET next_poll_at = 0').run();
  const done = await json<{ status: string; server: WorkspaceMcpServer }>(await s.admin.request('POST', `${device}/${signIn.id}`));
  assert.equal(done.status, 'signed-in');
  assert.ok(done.server.oauth?.signedInAt);
  assert.equal(done.server.error, undefined);
  assert.deepEqual(done.server.tools.map(tool => tool.toolName), ['studio_text_to_model']);
  const signedIn = f.sqlite.prepare("SELECT detail_json FROM audit WHERE action = 'workspace.mcp.signed_in'").all().map(row => JSON.parse(String(row.detail_json)));
  assert.deepEqual(signedIn.map(item => [item.via, item.tools]), [['device', 1]]);

  fake.withoutDevice();
  const none = await json<{ code: string; error: string }>(await s.admin.request('POST', device, { clientId: 'studio-pikibun' }), 502);
  assert.match(none.error, /^Signing in failed: Its authorization server offers no sign-in with a code/);
  const tripo = httpApiPreset('tripo')!;
  const { server: api } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path,
    { kind: 'http', name: tripo.name, prefix: tripo.prefix, url: tripo.url, headers: { Authorization: 'Bearer key' }, definition: tripo.definition }), 201);
  await denied(await s.admin.request('POST', `${path}/${api.id}/oauth/device`, { clientId: 'studio-pikibun' }), 409, 'http_api_oauth');
});

test('a protected resource covers only its own origin and path, and an authorization server\'s metadata must name the issuer it was asked for', async () => {
  assert.ok(coversResource('https://mcp.example.com/mcp', 'https://mcp.example.com/mcp'));
  assert.ok(coversResource('https://mcp.example.com', 'https://mcp.example.com/mcp'));
  assert.ok(coversResource('https://mcp.example.com/api/', 'https://mcp.example.com/api/mcp'));
  assert.ok(!coversResource('https://mcp.example.com/mcp', 'https://mcp.example.com/mcpevil'));
  assert.ok(!coversResource('https://mcp.example.com', 'https://mcp.example.com.evil.tld/mcp'));
  assert.ok(!coversResource('https://other.example.com/mcp', 'https://mcp.example.com/mcp'));
  const json = (value: unknown) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const transport = async (request: RemoteMcpHttpRequest): Promise<RemoteMcpHttpResponse> => {
    if (request.url === 'https://mcp.example.com/mcp') return { status: 401, headers: { 'www-authenticate': 'Bearer' }, body: '' };
    if (request.url === 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp') return json({ resource: 'https://mcp.example.com/mcp', authorization_servers: ['https://auth.example.com'] });
    if (request.url === 'https://auth.example.com/.well-known/oauth-authorization-server') {
      return json({ issuer: 'https://evil.example.com', authorization_endpoint: 'https://evil.example.com/authorize', token_endpoint: 'https://evil.example.com/token' });
    }
    return { status: 404, headers: {}, body: '' };
  };
  await assert.rejects(discoverOAuth(transport, 'https://mcp.example.com/mcp'), /publishes no OAuth metadata/);
});

function metadataDocumentMcpFake(registration = false) {
  const mcpUrl = 'https://api.mcp.example.com/v1/mcp';
  const calls: { method: string; url: string; body: string }[] = [];
  const tokens: URLSearchParams[] = [];
  const json = (status: number, value: unknown) => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const transport = async (request: RemoteMcpHttpRequest): Promise<RemoteMcpHttpResponse> => {
    const method = request.method ?? 'POST';
    calls.push({ method, url: request.url, body: request.body });
    if (request.url === mcpUrl && method === 'POST') {
      if (request.headers.Authorization !== 'Bearer access-1') {
        return { status: 401, headers: { 'www-authenticate': 'Bearer resource_metadata="https://api.mcp.example.com/.well-known/oauth-protected-resource"' },
          body: '{"detail":"OAuth bearer token required for the hosted MCP."}' };
      }
      const body = JSON.parse(request.body) as { id?: number; method: string };
      if (body.id === undefined) return { status: 202, headers: {}, body: '' };
      const result = body.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'voice', version: '1' } }
        : { tools: [{ name: 'speak', inputSchema: { type: 'object' } }] };
      return json(200, { jsonrpc: '2.0', id: body.id, result });
    }
    if (request.url === 'https://api.mcp.example.com/.well-known/oauth-protected-resource' && method === 'GET') {
      return json(200, { resource: mcpUrl, authorization_servers: ['https://api.mcp.example.com'] });
    }
    if (request.url === 'https://api.mcp.example.com/.well-known/oauth-authorization-server' && method === 'GET') {
      return json(200, { issuer: 'https://api.mcp.example.com', authorization_endpoint: 'https://mcp.example.com/app/oauth/authorize',
        token_endpoint: 'https://api.mcp.example.com/v1/oauth/token', code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'private_key_jwt'], client_id_metadata_document_supported: true,
        ...(registration ? { registration_endpoint: 'https://api.mcp.example.com/v1/oauth/register' } : {}) });
    }
    if (request.url === 'https://api.mcp.example.com/v1/oauth/token' && method === 'POST') {
      const form = new URLSearchParams(request.body);
      tokens.push(form);
      return json(200, { access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'Bearer', expires_in: 3600 });
    }
    return { status: 404, headers: {}, body: '' };
  };
  return { mcpUrl, calls, tokens, transport };
}

test('an authorization server with client ID metadata documents and no dynamic client registration signs Pikibun in by its document\'s URL (#534)', async () => {
  const document = 'https://pikibun.example.com/oauth/mcp-client.json';
  const redirect = 'https://pikibun.example.com/api/mcp-servers/oauth/callback';
  const fake = metadataDocumentMcpFake();
  const server = await discoverOAuth(fake.transport, fake.mcpUrl);
  assert.equal(server.clientIdMetadataDocument, true);
  assert.equal(server.registrationEndpoint, undefined);
  const client = await registerClient(fake.transport, server, redirect, document);
  assert.deepEqual([client.clientId, client.clientSecret, client.authMethod, client.redirectUri, client.resource], [document, undefined, 'none', redirect, fake.mcpUrl]);
  const location = new URL(authorizationUrl(client, 'state', 'verifier'));
  assert.equal(`${location.origin}${location.pathname}`, 'https://mcp.example.com/app/oauth/authorize');
  assert.deepEqual(['client_id', 'redirect_uri', 'code_challenge_method', 'resource'].map(name => location.searchParams.get(name)), [document, redirect, 'S256', fake.mcpUrl]);
  await assert.rejects(registerClient(fake.transport, server, 'http://127.0.0.1:8787/api/mcp-servers/oauth/callback'),
    /client metadata document .* not served over https:\/\//, 'a Pikibun without an https:// origin has no document an authorization server can fetch');

  const both = metadataDocumentMcpFake(true);
  const offered = await discoverOAuth(both.transport, both.mcpUrl);
  assert.ok(offered.registrationEndpoint && offered.clientIdMetadataDocument);
  const preferred = await registerClient(both.transport, offered, redirect, document);
  assert.equal(preferred.clientId, document);
  assert.ok(!both.calls.some(call => call.url.endsWith('/register')), 'the document is preferred: no client is registered at every sign-in');
  assert.equal((await registerClient(both.transport, { ...offered, authMethods: ['private_key_jwt'], registrationEndpoint: undefined }, redirect, document)
    .catch(error => error as Error)).constructor.name, 'RemoteMcpOAuthError', 'a server that takes no public clients isn\'t signed in to as one');
});

test('Pikibun serves its OAuth client metadata document, and signs in with it end to end where its origin is https:// (#534)', async t => {
  const f = await fixture(t); const s = await sharedSession(f, ['identity']);
  await denied(await f.request('GET', '/oauth/mcp-client.json'), 404, 'not_found');
  const fake = metadataDocumentMcpFake();
  f.env.REMOTE_MCP_TRANSPORT = fake.transport;
  const path = '/api/workspaces/' + s.team.id + '/mcp-servers';
  const { server } = await json<{ server: WorkspaceMcpServer }>(await s.admin.request('POST', path, { name: 'Voice', prefix: 'voice', url: fake.mcpUrl }), 201);

  const secure = f.env.APP_ORIGIN = 'https://workspace.example.test';
  const document = `${secure}/oauth/mcp-client.json`;
  const served = await f.request('GET', `${secure}/oauth/mcp-client.json`, undefined, { Origin: secure });
  assert.equal(served.headers.get('content-type')?.split(';')[0], 'application/json');
  assert.deepEqual(await json(served), {
    client_id: document, client_name: 'Pikibun', client_uri: secure,
    redirect_uris: [`${secure}/api/mcp-servers/oauth/callback`, `${secure}/api/mcp-servers/oauth/app/callback`],
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
  });

  const cookie = s.admin.cookie.replace(/^test-auth=/, '__Host-auth=');
  const headers = { Cookie: cookie, Origin: secure, 'X-CSRF-Token': s.admin.csrf };
  const start = await f.request('GET', `${secure}${path}/${server.id}/oauth/start`, undefined, headers);
  assert.equal(start.status, 302, await start.clone().text());
  const location = new URL(start.headers.get('location')!);
  assert.equal(`${location.origin}${location.pathname}`, 'https://mcp.example.com/app/oauth/authorize');
  assert.deepEqual(['client_id', 'redirect_uri', 'resource'].map(name => location.searchParams.get(name)),
    [document, `${secure}/api/mcp-servers/oauth/callback`, fake.mcpUrl]);
  const state = location.searchParams.get('state')!;
  assert.equal(start.headers.get('set-cookie')!.match(/__Host-mcp-oauth=([^;]+)/)![1], state);
  const callback = await f.request('GET', `${secure}/api/mcp-servers/oauth/callback?${new URLSearchParams({ code: 'code-1', state })}`, undefined,
    { ...headers, Cookie: `${cookie}; __Host-mcp-oauth=${state}` });
  assert.equal(callback.status, 302);
  assert.equal(fake.tokens.length, 1);
  assert.deepEqual([fake.tokens[0]!.get('client_id'), fake.tokens[0]!.get('client_secret'), fake.tokens[0]!.get('grant_type')], [document, null, 'authorization_code']);
  const listed = (await json<{ servers: WorkspaceMcpServer[] }>(await f.request('GET', `${secure}${path}`, undefined, headers))).servers[0]!;
  assert.equal(listed.error, undefined);
  assert.ok(listed.oauth?.signedInAt);
  assert.deepEqual(listed.tools.map(tool => tool.toolName), ['voice_speak']);
});

test('a remote MCP call has one deadline for all its requests, and an event stream answers as soon as its response arrives', async () => {
  let posts = 0;
  const slow = async (request: RemoteMcpHttpRequest): Promise<RemoteMcpHttpResponse> => {
    posts++;
    await new Promise(resolve => setTimeout(resolve, 30));
    const body = JSON.parse(request.body) as { id?: number };
    return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {} }) };
  };
  await assert.rejects(new RemoteMcpSession(slow, 'https://mcp.example.com/mcp', {}, Date.now() + 45).call('tools/list', {}), /took longer than Pikibun waits/);
  assert.equal(posts, 2, 'initialize spent the deadline; tools/list was never sent');
  const stream = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: {"jsonrpc":"2.0","id":3,"result":{"content":[]}}\n\n';
  assert.ok(eventStreamMessages(stream).some(message => answersId(message, 3)));
  assert.ok(!eventStreamMessages(stream.slice(0, stream.lastIndexOf('{"jsonrpc"') + 20)).some(message => answersId(message, 3)), 'half an event answers nothing');
});

test('a remote MCP session sends the protocol version the server chose in initialize, as a server that refuses any other answers', async () => {
  const strict = (chosen: unknown) => {
    const seen: string[] = [];
    const transport = async (request: RemoteMcpHttpRequest): Promise<RemoteMcpHttpResponse> => {
      const body = JSON.parse(request.body) as { id?: number; method: string };
      seen.push(`${body.method} ${request.headers['MCP-Protocol-Version'] ?? '-'}`);
      if (body.method !== 'initialize' && request.headers['MCP-Protocol-Version'] !== '2025-11-25') {
        return { status: 400, headers: {}, body: 'Bad Request: Unsupported protocol version (supported versions: 2026-07-28,2025-11-25)' };
      }
      if (body.id === undefined) return { status: 202, headers: {}, body: '' };
      const result = body.method === 'initialize' ? { protocolVersion: chosen, capabilities: { tools: {} }, serverInfo: { name: 'strict', version: '1' } } : { tools: [] };
      return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) };
    };
    return { seen, session: new RemoteMcpSession(transport, 'https://mcp.example.com/mcp', {}, Date.now() + 5_000) };
  };
  const negotiated = strict('2025-11-25');
  assert.deepEqual(await negotiated.session.call('tools/list', {}), { tools: [] });
  assert.deepEqual(negotiated.seen, ['initialize -', 'notifications/initialized 2025-11-25', 'tools/list 2025-11-25']);
  const garbled = strict('latest\r\nX-Injected: 1');
  await assert.rejects(garbled.session.call('tools/list', {}), /HTTP 400/);
  assert.deepEqual(garbled.seen, ['initialize -', 'notifications/initialized 2025-06-18'], 'a version that isn\'t a date is never sent: Pikibun keeps its own');
});

test('the remote MCP transport reaches only public addresses, checked as it connects', async () => {
  const lookup = (addresses: string[]) => publicLookup((_host, callback) => callback(null, addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }))));
  const resolve = (fn: ReturnType<typeof publicLookup>) => new Promise<{ error: Error | null; address: string }>(done =>
    fn('mcp.example.com', {}, ((error: Error | null, address: string) => done({ error, address })) as never));
  assert.equal((await resolve(lookup(['93.184.216.34']))).address, '93.184.216.34');
  for (const address of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '100.100.100.100', '::1', 'fd00::1']) {
    assert.match((await resolve(lookup(['93.184.216.34', address]))).error?.message ?? '', /isn't public/, address);
  }
});
