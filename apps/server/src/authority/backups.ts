import type { Hono } from 'hono';
import { z } from 'zod';
import { checkBackup } from '../../../../packages/shared/src/mesh-backup.js';
import { MeshError } from '../../../../packages/shared/src/mesh-endpoint.js';
import { fail, now } from '../http.js';
import { body, fields } from '../schemas.js';
import type { AppContext, AppEnv } from '../types.js';
import { auditAfterChange } from './audit.js';
import { dbResult, privateResponse } from './auth.js';

export const ACCOUNT_BACKUP_BYTES = 16 * 1024 * 1024;

export interface AccountBackup {
  sealed: string;
  size: number;
  savedAt: string;
}

const saveBody = fields({ sealed: z.string({ error: 'sealed is the backup file, as text.' }) }, 'Only sealed is accepted.', { required: ['sealed'] });

async function read(c: AppContext) {
  const row = await dbResult(c.env.DB.query<{ sealed: string; size: number; saved_at: string }>('SELECT sealed, size, saved_at FROM identity_backups WHERE user_id = ?')
    .bind(c.get('auth').userId).first());
  if (!row) fail(404, 'no_backup', 'This account keeps no backup.');
  return c.json({ sealed: row.sealed, size: Number(row.size), savedAt: row.saved_at } satisfies AccountBackup);
}

async function summary(c: AppContext) {
  const row = await dbResult(c.env.DB.query<{ size: number; saved_at: string }>('SELECT size, saved_at FROM identity_backups WHERE user_id = ?')
    .bind(c.get('auth').userId).first());
  if (!row) fail(404, 'no_backup', 'This account keeps no backup.');
  return c.json({ size: Number(row.size), savedAt: row.saved_at });
}

async function save(c: AppContext) {
  const { sealed } = await body(c, saveBody, { maxBytes: ACCOUNT_BACKUP_BYTES + 1024 });
  if (sealed.length > ACCOUNT_BACKUP_BYTES) fail(413, 'backup_too_large', `An account keeps a backup of at most ${ACCOUNT_BACKUP_BYTES / 1024 / 1024} MiB.`);
  try { checkBackup(sealed); }
  catch (error) {
    if (error instanceof MeshError) fail(400, 'invalid_backup', error.message);
    throw error;
  }
  const userId = c.get('auth').userId;
  const savedAt = now();
  await dbResult(c.env.DB.batch([
    c.env.DB.query(`INSERT INTO identity_backups (user_id, sealed, size, saved_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET sealed = excluded.sealed, size = excluded.size, saved_at = excluded.saved_at`)
      .bind(userId, sealed, sealed.length, savedAt),
    auditAfterChange(c.env, userId, 'account.backup.saved', null, { size: sealed.length }),
  ]));
  return c.json({ size: sealed.length, savedAt });
}

async function remove(c: AppContext) {
  const userId = c.get('auth').userId;
  const [removed] = await dbResult(c.env.DB.batch([
    c.env.DB.query('DELETE FROM identity_backups WHERE user_id = ?').bind(userId),
    auditAfterChange(c.env, userId, 'account.backup.deleted', null, {}),
  ]));
  if (removed!.changes !== 1) fail(404, 'no_backup', 'This account keeps no backup.');
  return c.json({ ok: true });
}

export function registerBackups(app: Hono<AppEnv>): void {
  app.get('/api/me/backup', privateResponse, read);
  app.get('/api/me/backup/summary', privateResponse, summary);
  app.put('/api/me/backup', privateResponse, save);
  app.delete('/api/me/backup', privateResponse, remove);
}
