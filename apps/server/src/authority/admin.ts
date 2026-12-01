import type { Hono } from 'hono';
import { adminListLimit, type AdminList, type AdminOverview, type AdminUser } from '../../../../packages/shared/src/admin.js';
import { auditAfterChange } from './audit.js';
import { fail, now, PASSWORD_USER_ID, testMode, userIdentifier } from '../http.js';
import type { Env, AppEnv } from '../types.js';

export function adminUserId(env: Env, value: string): boolean {
  return /^github:[1-9][0-9]*$/.test(value) || PASSWORD_USER_ID.test(value) || (testMode(env) && /^test:[A-Za-z0-9_-]{1,128}$/.test(value));
}

export function instanceAdmins(env: Env): Set<string> {
  return new Set((env.ADMIN_USER_IDS ?? '').split(',').map(item => item.trim()).filter(item => adminUserId(env, item)));
}

export function isInstanceAdmin(env: Env, userId: string): boolean {
  return instanceAdmins(env).has(userId);
}

interface AdminUserRow { id: string; github_login: string | null; display_name: string; created_at: string; suspended_at: string | null }

function list<T>(rows: T[]): AdminList<T> {
  return { items: rows.slice(0, adminListLimit), truncated: rows.length > adminListLimit };
}

async function adminUsers(env: Env, userId?: string): Promise<AdminUserRow[]> {
  return env.DB.query<AdminUserRow>(`SELECT u.id, u.github_login, u.display_name, u.created_at, u.suspended_at
    FROM users u WHERE (? IS NULL OR u.id = ?) ORDER BY u.created_at DESC, u.id DESC LIMIT ?`)
    .bind(userId ?? null, userId ?? null, adminListLimit + 1).all();
}

function adminUser(admins: Set<string>, row: AdminUserRow): AdminUser {
  return { id: row.id, githubLogin: row.github_login, displayName: row.display_name, createdAt: row.created_at, instanceAdmin: admins.has(row.id), suspendedAt: row.suspended_at };
}

async function requireUser(env: Env, userId: string): Promise<void> {
  if (!await env.DB.query('SELECT 1 FROM users WHERE id = ?').bind(userId).first()) fail(404, 'not_found', 'User not found.');
}

export function registerAdmin(app: Hono<AppEnv>): void {
  app.use('/api/admin/*', async (c, next) => {
    if (!isInstanceAdmin(c.env, c.get('auth').userId)) fail(403, 'forbidden', 'Instance administrator access is required.');
    await next();
  });
  app.get('/api/admin/overview', async c => {
    const counts = await c.env.DB.query<{ users: number; suspended_users: number }>(`SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM users WHERE suspended_at IS NOT NULL) AS suspended_users`).first();
    return c.json({ overview: { users: Number(counts?.users ?? 0), suspendedUsers: Number(counts?.suspended_users ?? 0) } satisfies AdminOverview });
  });
  app.get('/api/admin/users', async c => {
    const admins = instanceAdmins(c.env);
    return c.json(list((await adminUsers(c.env)).map(row => adminUser(admins, row))) satisfies AdminList<AdminUser>);
  });
  app.post('/api/admin/users/:id/suspend', async c => {
    const actor = c.get('auth').userId;
    const userId = userIdentifier(c.req.param('id'));
    if (isInstanceAdmin(c.env, userId)) fail(409, 'instance_admin', 'Instance administrators can\'t be suspended. Remove them from ADMIN_USER_IDS first.');
    await requireUser(c.env, userId);
    await c.env.DB.batch([
      c.env.DB.query('UPDATE users SET suspended_at = ? WHERE id = ? AND suspended_at IS NULL').bind(now(), userId),
      auditAfterChange(c.env, actor, 'user.suspended', null, { userId }),
      c.env.DB.query('DELETE FROM auth_sessions WHERE user_id = ?').bind(userId),
      c.env.DB.query('DELETE FROM native_auth_codes WHERE user_id = ?').bind(userId),
    ]);
    return c.json({ user: adminUser(instanceAdmins(c.env), (await adminUsers(c.env, userId))[0]!) });
  });
  app.post('/api/admin/users/:id/unsuspend', async c => {
    const actor = c.get('auth').userId;
    const userId = userIdentifier(c.req.param('id'));
    await requireUser(c.env, userId);
    await c.env.DB.batch([
      c.env.DB.query('UPDATE users SET suspended_at = NULL WHERE id = ? AND suspended_at IS NOT NULL').bind(userId),
      auditAfterChange(c.env, actor, 'user.unsuspended', null, { userId }),
    ]);
    return c.json({ user: adminUser(instanceAdmins(c.env), (await adminUsers(c.env, userId))[0]!) });
  });
}
