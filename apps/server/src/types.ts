import type { Context } from 'hono';
import type { UserProfile } from '../../../packages/shared/src/types';
import type { Database } from './db/types.js';
import type { MeshConsoleLike } from './mesh/console.js';
import type { PushGateway } from './push/gateway.js';

export interface Env {
  DB: Database;
  LOG?: (line: string) => void;
  APP_ORIGIN: string;
  PIKIBUN_VERSION?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  TEST_AUTH_ENABLED?: string;
  TEST_AUTH_SECRET?: string;
  TEST_AUTH_EXPIRES_AT?: string;
  ADMIN_USER_IDS?: string;
  PASSWORD_AUTH?: string;
  SIGNUP?: string;
  WEB_APP?: string;
  RELAY_ACCESS_TOKEN?: string;
  MESH?: MeshConsoleLike;
  MESH_UNAVAILABLE?: string;
  PUSH?: PushGateway;
  CLIENT_ADDRESS?: string;
}
export interface AuthIdentity {
  userId: string;
  tokenHash: string;
  csrfToken: string;
  client: 'browser' | 'native';
}
export type AppEnv = { Bindings: Env; Variables: { auth: AuthIdentity } };
export type AppContext = Context<AppEnv>;
export interface UserRow {
  id: string;
  github_id: string | null;
  github_login: string | null;
  display_name: string;
  git_name: string;
  git_email: string;
  env_json: string;
  auth_kind: 'github' | 'test' | 'password';
  created_at: string;
  suspended_at?: string | null;
  username?: string | null;
  has_password?: number;
}
export type PublicProfile = UserProfile;
