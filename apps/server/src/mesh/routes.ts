import { timingSafeEqual } from 'node:crypto';
import type { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { MeshError } from '../../../../packages/shared/src/mesh-endpoint.js';
import { RELAY_ACCESS_PATH, RELAY_OPEN_MINUTES, type ConsoleOverview } from '../../../../packages/shared/src/mesh-console.js';
import { parseConsoleAction } from '../../../../packages/shared/src/mesh-console-core.js';
import { endpointDevice } from '../../../../packages/shared/src/mesh-relays.js';
import { auditStatement } from '../authority/index.js';
import { fail } from '../http.js';
import { z } from 'zod';
import { body, fields, text } from '../schemas.js';
import type { AppEnv, Env } from '../types.js';
import type { MeshConsoleLike } from './console.js';

const CODE_LIMIT = 4096;
const PASSED_ON: readonly number[] = [400, 403, 404, 409, 410, 429];
const enrolBody = fields({ code: text('code', CODE_LIMIT).transform(code => code.trim()) }, 'Send the code one of your devices shows, as code.', { required: ['code'] });
const shareBody = fields({ workspace: text('workspace', 256), shared: z.boolean() }, 'Send the workspace, and shared: true or false.', { required: ['workspace', 'shared'] });
const openBody = fields({ minutes: z.number().int().min(0).max(RELAY_OPEN_MINUTES) }, `Send minutes, from 0 (closed) to ${RELAY_OPEN_MINUTES}.`, { required: ['minutes'] });

function sameSecret(given: string, expected: string): boolean {
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function registerRelayAccess(app: Hono<AppEnv>): void {
  app.post(RELAY_ACCESS_PATH, async c => {
    const token = c.env.RELAY_ACCESS_TOKEN;
    const deny = (status: 400 | 403 | 503) => c.text('false', status);
    if (!token || !sameSecret(c.req.header('authorization') ?? '', `Bearer ${token}`)) return deny(403);
    if (!c.env.MESH) return deny(503);
    const device = endpointDevice(c.req.header('x-iroh-endpoint-id') ?? '');
    if (!device) return deny(400);
    try {
      return await c.env.MESH.relayAdmits(device) ? c.text('true', 200) : deny(403);
    } catch {
      return deny(503);
    }
  });
}

export const CONSOLE_OFF = 'The console is off: set MESH_CONSOLE=on and restart the server (docs/design/mesh-console.md).';

function meshConsole(env: Env): MeshConsoleLike {
  if (!env.MESH) fail(503, 'mesh_console_off', env.MESH_UNAVAILABLE ?? CONSOLE_OFF);
  return env.MESH;
}

async function meshCall<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (error) {
    if (error instanceof MeshError) {
      fail((PASSED_ON.includes(error.status) ? error.status : 502) as ContentfulStatusCode, 'mesh_refused', error.message);
    }
    throw error;
  }
}

export function registerMeshConsole(app: Hono<AppEnv>): void {
  app.get('/api/admin/mesh', async c => {
    if (!c.env.MESH) return c.json({ enabled: false, reason: c.env.MESH_UNAVAILABLE ?? CONSOLE_OFF } satisfies ConsoleOverview);
    return c.json(await meshCall(() => c.env.MESH!.overview()));
  });
  app.post('/api/admin/mesh/enrol', async c => {
    const mesh = meshConsole(c.env);
    const { code } = await body(c, enrolBody, { maxBytes: CODE_LIMIT + 256 });
    const { person } = await meshCall(() => mesh.enrol(code));
    await c.env.DB.batch([auditStatement(c.env, c.get('auth').userId, 'mesh.console.enrolled', null, null, { person })]);
    return c.json(await meshCall(() => mesh.overview()));
  });
  app.post('/api/admin/mesh/sync', async c => {
    const mesh = meshConsole(c.env);
    return c.json(await meshCall(() => mesh.refresh()));
  });
  app.post('/api/admin/mesh/act', async c => {
    const mesh = meshConsole(c.env);
    const action = parseConsoleAction(await body(c, z.record(z.string(), z.unknown(), { error: 'Send an action and what it names.' })));
    if (!action) fail(400, 'invalid_input', 'That isn\'t an action the console takes: invite, role, peer, requests, admit, refuse, join-requests or link, with the workspace and what each names.');
    const answer = await meshCall(() => mesh.act(action));
    if (action.action !== 'requests' && action.action !== 'link') {
      const { action: kind, ...detail } = action;
      await c.env.DB.batch([auditStatement(c.env, c.get('auth').userId, `mesh.console.${kind}`, null, null, detail)]);
    }
    return c.json(answer);
  });
  app.post('/api/admin/mesh/relay/share', async c => {
    const mesh = meshConsole(c.env);
    const { workspace, shared } = await body(c, shareBody);
    const overview = await meshCall(() => mesh.shareRelay(workspace, shared));
    await c.env.DB.batch([auditStatement(c.env, c.get('auth').userId, shared ? 'mesh.relay.shared' : 'mesh.relay.unshared', null, null, { workspace })]);
    return c.json(overview);
  });
  app.post('/api/admin/mesh/relay/open', async c => {
    const mesh = meshConsole(c.env);
    const { minutes } = await body(c, openBody);
    const overview = await meshCall(() => mesh.openRelay(minutes));
    await c.env.DB.batch([auditStatement(c.env, c.get('auth').userId, minutes ? 'mesh.relay.opened' : 'mesh.relay.closed', null, null, { minutes })]);
    return c.json(overview);
  });
}
