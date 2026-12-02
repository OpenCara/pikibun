import type { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { MeshError } from '../../../../packages/shared/src/mesh-endpoint.js';
import type { ConsoleOverview } from '../../../../packages/shared/src/mesh-console.js';
import { auditStatement } from '../authority/audit.js';
import { fail } from '../http.js';
import { body, fields, text } from '../schemas.js';
import type { AppEnv, Env } from '../types.js';
import type { MeshConsoleLike } from './console.js';

const CODE_LIMIT = 4096;
const PASSED_ON: readonly number[] = [400, 403, 404, 409, 410, 429];
const enrolBody = fields({ code: text('code', CODE_LIMIT).transform(code => code.trim()) }, 'Send the code one of your devices shows, as code.', { required: ['code'] });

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
}
