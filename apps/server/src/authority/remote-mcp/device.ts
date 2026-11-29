import { REMOTE_MCP_DEVICE_CLIENT_ID, type McpDeviceSignIn } from '../../../../../packages/shared/src/remote-mcp.js';
import type { Env } from '../../types.js';
import { fail, id, now } from '../../http.js';
import { decryptToken, encryptToken } from '../vault.js';
import { failure, transport, type SignInOwner } from './credentials.js';
import { deviceAuthorization, deviceToken, discoverOAuth, RemoteMcpOAuthError, type McpDeviceAuthorization, type McpOAuthClient, type McpOAuthSecret } from './oauth.js';

export type DeviceTarget = { server: string } | { connection: string };

export type DevicePoll = { status: 'pending'; interval: number } | { status: 'signed-in'; secret: McpOAuthSecret; url: string };

interface DeviceRow { id: string; url: string; device_ciphertext: string; interval_ms: number | string; next_poll_at: number | string; expires_at: number | string }

const SLOW_DOWN_MS = 5_000;
const MAX_INTERVAL_MS = 60_000;
const EXPIRED = 'This sign-in with a code has expired, was replaced by another or was already finished: start it again.';

const context = (signInId: string) => `mcp-device-sign-in:${signInId}`;
const column = (target: DeviceTarget) => 'server' in target ? 'server_id' : 'connection_id';
const targetId = (target: DeviceTarget) => 'server' in target ? target.server : target.connection;

export function deviceClientId(value: unknown): string {
  const clientId = typeof value === 'string' ? value.trim() : '';
  if (!REMOTE_MCP_DEVICE_CLIENT_ID.test(clientId)) fail(400, 'invalid_client_id', 'clientId must be the client ID the server\'s makers give apps: one line of at most 255 printable characters, without spaces.');
  return clientId;
}

export async function startDeviceSignIn(env: Env, target: DeviceTarget, userId: string, url: string, clientId: string, owner: SignInOwner): Promise<McpDeviceSignIn> {
  let started: McpDeviceAuthorization;
  try { started = await deviceAuthorization(transport(env), await discoverOAuth(transport(env), url), clientId); }
  catch (error) { return fail(502, 'mcp_sign_in_failed', `Signing in failed: ${failure(error, false, owner)}.`); }
  const signInId = id();
  const at = Date.now();
  const interval = started.interval * 1000;
  const expiresAt = at + started.expiresIn * 1000;
  const ciphertext = await encryptToken(env, context(signInId), JSON.stringify({ client: started.client, deviceCode: started.deviceCode }));
  await env.DB.batch([
    env.DB.query(`DELETE FROM mcp_device_sign_ins WHERE expires_at < ? OR (user_id = ? AND ${column(target)} = ?)`).bind(at, userId, targetId(target)),
    env.DB.query(`INSERT INTO mcp_device_sign_ins (id, user_id, server_id, connection_id, url, device_ciphertext, interval_ms, next_poll_at, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(signInId, userId, 'server' in target ? target.server : null, 'connection' in target ? target.connection : null, url, ciphertext, interval, at + interval, expiresAt, now()),
  ]);
  return {
    id: signInId, userCode: started.userCode, verificationUri: started.verificationUri,
    ...(started.verificationUriComplete ? { verificationUriComplete: started.verificationUriComplete } : {}),
    expiresAt: new Date(expiresAt).toISOString(), interval: started.interval,
  };
}

async function forget(env: Env, signInId: string): Promise<void> {
  await env.DB.query('DELETE FROM mcp_device_sign_ins WHERE id = ?').bind(signInId).run();
}

export async function pollDeviceSignIn(env: Env, target: DeviceTarget, userId: string, signInId: string, owner: SignInOwner): Promise<DevicePoll> {
  const at = Date.now();
  const row = await env.DB.query<DeviceRow>(`SELECT id, url, device_ciphertext, interval_ms, next_poll_at, expires_at FROM mcp_device_sign_ins
    WHERE id = ? AND user_id = ? AND ${column(target)} = ?`).bind(signInId, userId, targetId(target)).first();
  if (!row) return fail(400, 'device_sign_in_expired', EXPIRED);
  if (Number(row.expires_at) < at) {
    await forget(env, row.id);
    return fail(400, 'device_sign_in_expired', 'The code expired before it was entered: start the sign-in again.');
  }
  const interval = Number(row.interval_ms);
  const wait = (until: number) => ({ status: 'pending' as const, interval: Math.max(1, Math.ceil((until - Date.now()) / 1000)) });
  if (Number(row.next_poll_at) > at) return wait(Number(row.next_poll_at));
  const claimed = await env.DB.query('UPDATE mcp_device_sign_ins SET next_poll_at = ? WHERE id = ? AND next_poll_at = ? RETURNING id')
    .bind(at + interval, row.id, row.next_poll_at).first();
  if (!claimed) return wait(at + interval);
  let flow: { client: McpOAuthClient; deviceCode: string };
  try { flow = JSON.parse(await decryptToken(env, context(row.id), row.device_ciphertext)) as typeof flow; }
  catch {
    await forget(env, row.id);
    return fail(400, 'device_sign_in_expired', 'Pikibun couldn\'t read the sign-in it started: start it again.');
  }
  let answer: Awaited<ReturnType<typeof deviceToken>>;
  try { answer = await deviceToken(transport(env), flow.client, flow.deviceCode); }
  catch (error) {
    const code = error instanceof RemoteMcpOAuthError ? error.code : undefined;
    if (!code) return fail(503, 'mcp_sign_in_unavailable', `Still waiting: ${failure(error, false, owner)}. The sign-in stays open, so ask again.`);
    await forget(env, row.id);
    if (code === 'expired_token') return fail(400, 'device_sign_in_expired', 'The code expired before it was entered: start the sign-in again.');
    if (code === 'access_denied') return fail(400, 'device_sign_in_declined', 'The sign-in was declined on the server\'s page: start it again to sign in.');
    return fail(502, 'mcp_sign_in_failed', `Signing in failed: ${failure(error, false, owner)}.`);
  }
  if (answer === 'pending') return wait(at + interval);
  if (answer === 'slow_down') {
    const slower = Math.min(interval + SLOW_DOWN_MS, MAX_INTERVAL_MS);
    await env.DB.query('UPDATE mcp_device_sign_ins SET interval_ms = ?, next_poll_at = ? WHERE id = ?').bind(slower, at + slower, row.id).run();
    return wait(at + slower);
  }
  const finished = await env.DB.query('DELETE FROM mcp_device_sign_ins WHERE id = ? RETURNING id').bind(row.id).first();
  if (!finished) return fail(400, 'device_sign_in_expired', EXPIRED);
  return { status: 'signed-in', secret: answer, url: row.url };
}
