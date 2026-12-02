import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { adminUserId } from './authority/index.js';
import { openDatabase } from './db/index.js';
import type { Env } from './types.js';
import { webBuild } from './static.js';
import type { MeshRelays } from '../../../packages/shared/src/mesh-endpoint.js';
import { consoleRelays } from './mesh/console.js';

export interface ServerConfig {
  env: Env;
  hosts: string[];
  port: number;
  trustProxy: boolean;
  staticDir: string;
  preview?: { origin: string; staticDir: string };
  databaseUrl: string;
  mesh?: MeshConsoleConfig;
}

export interface MeshConsoleConfig {
  directory: string;
  name: string;
  relays: MeshRelays;
}

export class ConfigurationError extends Error {}

export const defaultDatabaseUrl = 'sqlite:///data/pikibun.sqlite';
export const defaultMeshDirectory = '/data/mesh';
const MESH_NAME = /^[^\x00-\x1f\x7f]{1,64}$/;

function meshConsoleConfig(processEnv: NodeJS.ProcessEnv, origin: string): MeshConsoleConfig | undefined {
  const on = processEnv.MESH_CONSOLE ?? 'off';
  if (!['on', 'off'].includes(on)) throw new ConfigurationError('MESH_CONSOLE must be "on" or "off".');
  if (on === 'off') return undefined;
  const directory = processEnv.MESH_DIR || defaultMeshDirectory;
  if (!isAbsolute(directory)) throw new ConfigurationError('MESH_DIR must be an absolute path, such as /data/mesh.');
  const name = (processEnv.MESH_CONSOLE_NAME || `Pikibun console (${new URL(origin).host})`).trim().slice(0, 64);
  if (!MESH_NAME.test(name)) throw new ConfigurationError('MESH_CONSOLE_NAME must be a name of 1 to 64 printable characters.');
  let relays: MeshRelays;
  try { relays = consoleRelays(processEnv.MESH_RELAYS); } catch (error) { throw new ConfigurationError((error as Error).message); }
  return { directory, name, relays };
}
export const stringVars = [
  'APP_ORIGIN', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'TEST_AUTH_ENABLED', 'TEST_AUTH_SECRET', 'TEST_AUTH_EXPIRES_AT', 'ADMIN_USER_IDS', 'PASSWORD_AUTH', 'SIGNUP', 'PIKIBUN_VERSION',
] as const;
const CLIENT_BUILD = 'dist/client';
const CLIENT_BUILD_BEFORE_RENAME = 'dist/preview';

function clientBuildDirectory(configured: string | undefined): string {
  const directory = resolve(configured || CLIENT_BUILD);
  const namesMovedBuild = directory === resolve(CLIENT_BUILD_BEFORE_RENAME) && (!existsSync(directory) || existsSync(resolve(CLIENT_BUILD)));
  return namesMovedBuild ? resolve(CLIENT_BUILD) : directory;
}

export async function loadConfig(processEnv: NodeJS.ProcessEnv = process.env): Promise<ServerConfig> {
  const env = { APP_ORIGIN: '' } as Env;
  for (const name of stringVars) {
    const value = processEnv[name];
    if (value !== undefined && value !== '') env[name] = value;
  }
  if (!env.APP_ORIGIN) throw new ConfigurationError('APP_ORIGIN is required (the public https origin of this server).');
  try {
    const origin = new URL(env.APP_ORIGIN);
    if (origin.origin !== env.APP_ORIGIN) throw new Error();
  } catch {
    throw new ConfigurationError('APP_ORIGIN must be an origin such as https://pikibun.example.com (no path, credentials or trailing slash).');
  }
  if (env.ADMIN_USER_IDS && env.ADMIN_USER_IDS.split(',').some(item => !adminUserId(env, item.trim()))) {
    throw new ConfigurationError('ADMIN_USER_IDS must list user IDs such as github:12345 or password:alice, separated by commas.');
  }
  if (env.PASSWORD_AUTH !== undefined && !['true', 'false'].includes(env.PASSWORD_AUTH)) throw new ConfigurationError('PASSWORD_AUTH must be "true" or "false".');
  if (env.SIGNUP !== undefined && !['open', 'off'].includes(env.SIGNUP)) {
    throw new ConfigurationError('SIGNUP must be "open" or "off" (unset: GitHub sign-ups are open and password accounts are made by the operator).');
  }
  const listenHosts = [...new Set((processEnv.HOST || '0.0.0.0').split(',').map(host => host.trim()))];
  if (listenHosts.some(host => !host)) throw new ConfigurationError('HOST must be an address to listen on, or several separated by commas.');
  const staticDir = clientBuildDirectory(processEnv.STATIC_DIR);
  if (processEnv.STATIC_CLIENT && processEnv.STATIC_CLIENT !== 'nsh') {
    throw new ConfigurationError('STATIC_CLIENT: the React web client was removed. Remove STATIC_CLIENT, and STATIC_DIR if it names dist/web, to serve the Native Shell client.');
  }
  if (webBuild(staticDir) === 'other') {
    throw new ConfigurationError(`STATIC_DIR (${staticDir}) holds a web page that isn't the Native Shell client, such as the removed React client's. Point STATIC_DIR at the NSH build (pnpm build writes it to dist/client), or leave it unset.`);
  }
  let preview: ServerConfig['preview'];
  if (processEnv.PREVIEW_ORIGIN) {
    const previewDir = clientBuildDirectory(processEnv.PREVIEW_STATIC_DIR);
    try {
      const origin = new URL(processEnv.PREVIEW_ORIGIN);
      if (origin.origin !== processEnv.PREVIEW_ORIGIN || origin.protocol !== 'https:' || origin.origin === env.APP_ORIGIN) throw new Error();
      preview = { origin: origin.origin, staticDir: previewDir };
    } catch {
      throw new ConfigurationError('PREVIEW_ORIGIN must be a distinct https origin (no path or trailing slash).');
    }
    if (webBuild(previewDir) === 'other') {
      throw new ConfigurationError(`PREVIEW_STATIC_DIR (${previewDir}) holds a web page that isn't the Native Shell client. Point it at the NSH build (dist/client).`);
    }
  } else if (processEnv.PREVIEW_STATIC_DIR) {
    throw new ConfigurationError('PREVIEW_STATIC_DIR requires PREVIEW_ORIGIN.');
  }
  const port = Number(processEnv.PORT ?? '8787');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigurationError('PORT must be a TCP port number.');
  const trustProxyValue = processEnv.TRUST_PROXY ?? 'false';
  if (!['true', 'false'].includes(trustProxyValue)) throw new ConfigurationError('TRUST_PROXY must be "true" or "false".');
  const databaseUrl = processEnv.DATABASE_URL || defaultDatabaseUrl;
  const mesh = meshConsoleConfig(processEnv, env.APP_ORIGIN);
  env.DB = await openDatabase(databaseUrl);
  return {
    env, port, databaseUrl,
    ...(mesh ? { mesh } : {}),
    hosts: listenHosts,
    trustProxy: trustProxyValue === 'true',
    staticDir,
    ...(preview ? { preview } : {}),
  };
}
