import type { UserProfile } from '../../../packages/shared/src/types.js';
import type { Env, UserRow } from './types.js';

export async function getUser(env: Env, userId: string): Promise<UserRow | null> {
  return env.DB.query<UserRow>(`SELECT u.*, EXISTS(SELECT 1 FROM password_credentials p WHERE p.user_id = u.id) AS has_password FROM users u WHERE u.id = ?`).bind(userId).first();
}
export function userProfile(row: UserRow): UserProfile {
  const username = row.username ?? (row.auth_kind === 'password' && row.id.startsWith('password:') ? row.id.slice('password:'.length) : null);
  return { id: row.id, username, githubId: row.github_id, githubLogin: row.github_login, displayName: row.display_name,
    gitName: row.git_name, gitEmail: row.git_email, env: JSON.parse(row.env_json), githubConnected: false };
}
