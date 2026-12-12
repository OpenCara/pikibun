import { createPrivateKey, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { adminUserId } from './authority/index.js';
import { openDatabase } from './db/index.js';
import type { Env } from './types.js';
import { webBuild } from './static.js';
import type { MeshRelays } from '../../../packages/shared/src/mesh-endpoint.js';
import { consoleRelays } from './mesh/console.js';
import { validRelayUrl } from '../../../packages/shared/src/mesh.js';

export interface ServerConfig {
  env: Env;
  hosts: string[];
  port: number;
  trustProxy: boolean;
  staticDir: string;
  preview?: { origin: string; staticDir: string };
  webApp: boolean;
  databaseUrl: string;
  mesh?: MeshConsoleConfig;
  push?: PushConfig;
}

export interface PushConfig {
  apns?: { keyId: string; teamId: string; topic: string; key: KeyObject };
  fcm?: { projectId: string; clientEmail: string; key: KeyObject };
}

export interface MeshConsoleConfig {
  directory: string;
  name: string;
  relays: MeshRelays;
  relay?: { url?: string; answering: boolean };
}

export class ConfigurationError extends Error {}

export const defaultDatabaseUrl = 'sqlite:///data/pikibun.sqlite';
export const defaultMeshDirectory = '/data/mesh';
const MESH_NAME = /^[^\x00-\x1f\x7f]{1,64}$/;
const RELAY_TOKEN = /^[A-Za-z0-9._~+/=-]{32,256}$/;

function relayConsoleConfig(processEnv: NodeJS.ProcessEnv): MeshConsoleConfig['relay'] {
  const token = processEnv.RELAY_ACCESS_TOKEN;
  if (token !== undefined && token !== '' && !RELAY_TOKEN.test(token)) {
    throw new ConfigurationError('RELAY_ACCESS_TOKEN must be 32 to 256 characters of letters, digits and ._~+/=- (such as the output of `openssl rand -hex 32`).');
  }
  let url: string | undefined;
  if (processEnv.RELAY_URL) {
    const valid = validRelayUrl(processEnv.RELAY_URL) ? new URL(processEnv.RELAY_URL) : undefined;
    if (!valid || valid.pathname !== '/' || valid.search || valid.hash) throw new ConfigurationError('RELAY_URL must be the relay\'s address, such as https://relay.pikibun.com.');
    url = valid.href;
  }
  return url || token ? { ...(url ? { url } : {}), answering: !!token } : undefined;
}

function meshConsoleConfig(processEnv: NodeJS.ProcessEnv, origin: string): MeshConsoleConfig | undefined {
  const on = processEnv.MESH_CONSOLE ?? 'off';
  if (!['on', 'off'].includes(on)) throw new ConfigurationError('MESH_CONSOLE must be "on" or "off".');
  const relay = relayConsoleConfig(processEnv);
  if (on === 'off') {
    if (relay) throw new ConfigurationError('RELAY_URL and RELAY_ACCESS_TOKEN need the console: set MESH_CONSOLE=on.');
    return undefined;
  }
  const directory = processEnv.MESH_DIR || defaultMeshDirectory;
  if (!isAbsolute(directory)) throw new ConfigurationError('MESH_DIR must be an absolute path, such as /data/mesh.');
  const name = (processEnv.MESH_CONSOLE_NAME || `Pikibun console (${new URL(origin).host})`).trim().slice(0, 64);
  if (!MESH_NAME.test(name)) throw new ConfigurationError('MESH_CONSOLE_NAME must be a name of 1 to 64 printable characters.');
  let relays: MeshRelays;
  try { relays = consoleRelays(processEnv.MESH_RELAYS); } catch (error) { throw new ConfigurationError((error as Error).message); }
  return { directory, name, relays, ...(relay ? { relay } : {}) };
}
const APPLE_ID = /^[A-Z0-9]{10}$/;
const BUNDLE_ID = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const APNS_VARS = ['APNS_KEY_FILE', 'APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_TOPIC'] as const;

function privateKeyFile(path: string, variable: string, kind: 'ec' | 'rsa', what: string): KeyObject {
  let key: KeyObject;
  try { key = createPrivateKey(readFileSync(path, 'utf8')); } catch (error) {
    throw new ConfigurationError(`${variable} (${path}) must be ${what}: ${(error as Error).message}`);
  }
  if (key.asymmetricKeyType !== kind || (kind === 'ec' && key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')) throw new ConfigurationError(`${variable} (${path}) must be ${what}.`);
  return key;
}

function fcmAccount(path: string): NonNullable<PushConfig['fcm']> {
  let account: { type?: unknown; project_id?: unknown; client_email?: unknown; private_key?: unknown };
  try { account = JSON.parse(readFileSync(path, 'utf8')) as typeof account; } catch (error) {
    throw new ConfigurationError(`FCM_SERVICE_ACCOUNT_FILE (${path}) must be a Firebase service account's JSON key: ${(error as Error).message}`);
  }
  if (account?.type !== 'service_account' || typeof account.project_id !== 'string' || typeof account.client_email !== 'string' || typeof account.private_key !== 'string') {
    throw new ConfigurationError(`FCM_SERVICE_ACCOUNT_FILE (${path}) must be a Firebase service account's JSON key, with its project_id, client_email and private_key.`);
  }
  let key: KeyObject;
  try { key = createPrivateKey(account.private_key); } catch { throw new ConfigurationError(`FCM_SERVICE_ACCOUNT_FILE (${path}) holds a private_key that isn't one.`); }
  if (key.asymmetricKeyType !== 'rsa') throw new ConfigurationError(`FCM_SERVICE_ACCOUNT_FILE (${path}) holds a private_key that isn't an RSA key.`);
  return { projectId: account.project_id, clientEmail: account.client_email, key };
}

export function pushConfig(processEnv: NodeJS.ProcessEnv, origin: string): PushConfig | undefined {
  const on = processEnv.HUB_PUSH ?? 'off';
  if (!['on', 'off'].includes(on)) throw new ConfigurationError('HUB_PUSH must be "on" or "off".');
  const apnsSet = APNS_VARS.filter(name => processEnv[name]);
  const fcmFile = processEnv.FCM_SERVICE_ACCOUNT_FILE || undefined;
  if (on === 'off') {
    if (apnsSet.length || fcmFile) throw new ConfigurationError(`${[...apnsSet, ...(fcmFile ? ['FCM_SERVICE_ACCOUNT_FILE'] : [])].join(', ')} configure the push gateway: set HUB_PUSH=on.`);
    return undefined;
  }
  if (new URL(origin).protocol !== 'https:') throw new ConfigurationError('The push gateway needs an https APP_ORIGIN: hosts push to https addresses alone.');
  let apns: PushConfig['apns'];
  if (apnsSet.length) {
    const { APNS_KEY_FILE: file, APNS_KEY_ID: keyId, APNS_TEAM_ID: teamId } = processEnv;
    if (!file || !keyId || !teamId) throw new ConfigurationError('APNs needs APNS_KEY_FILE, APNS_KEY_ID and APNS_TEAM_ID together (APNS_TOPIC is com.pikibun.app unless set).');
    if (!APPLE_ID.test(keyId) || !APPLE_ID.test(teamId)) throw new ConfigurationError('APNS_KEY_ID and APNS_TEAM_ID are the ten letters and digits Apple gives them.');
    const topic = processEnv.APNS_TOPIC || 'com.pikibun.app';
    if (!BUNDLE_ID.test(topic)) throw new ConfigurationError('APNS_TOPIC must be the app\'s bundle ID, such as com.pikibun.app.');
    apns = { keyId, teamId, topic, key: privateKeyFile(file, 'APNS_KEY_FILE', 'ec', 'an APNs authentication key (.p8, P-256)') };
  }
  const fcm = fcmFile ? fcmAccount(fcmFile) : undefined;
  if (!apns && !fcm) throw new ConfigurationError('HUB_PUSH=on needs APNs (APNS_KEY_FILE, APNS_KEY_ID, APNS_TEAM_ID) or FCM (FCM_SERVICE_ACCOUNT_FILE), or both.');
  return { ...(apns ? { apns } : {}), ...(fcm ? { fcm } : {}) };
}

export const stringVars = [
  'APP_ORIGIN', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'TEST_AUTH_ENABLED', 'TEST_AUTH_SECRET', 'TEST_AUTH_EXPIRES_AT', 'ADMIN_USER_IDS', 'PASSWORD_AUTH', 'SIGNUP', 'PIKIBUN_VERSION',
  'WEB_APP', 'RELAY_ACCESS_TOKEN',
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
  if (env.WEB_APP !== undefined && !['on', 'off'].includes(env.WEB_APP)) throw new ConfigurationError('WEB_APP must be "on" or "off" (off: the server serves the console alone).');
  const webApp = env.WEB_APP !== 'off';
  if (!webApp && processEnv.PREVIEW_ORIGIN) throw new ConfigurationError('PREVIEW_ORIGIN serves a second web app: remove it, or WEB_APP=off.');
  const staticDir = clientBuildDirectory(processEnv.STATIC_DIR);
  if (processEnv.STATIC_CLIENT && processEnv.STATIC_CLIENT !== 'nsh') {
    throw new ConfigurationError('STATIC_CLIENT: the React web client was removed. Remove STATIC_CLIENT, and STATIC_DIR if it names dist/web, to serve the Native Shell client.');
  }
  if (webApp && webBuild(staticDir) === 'other') {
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
  const push = pushConfig(processEnv, env.APP_ORIGIN);
  env.DB = await openDatabase(databaseUrl);
  return {
    env, port, databaseUrl,
    ...(mesh ? { mesh } : {}),
    ...(push ? { push } : {}),
    hosts: listenHosts,
    trustProxy: trustProxyValue === 'true',
    staticDir,
    webApp,
    ...(preview ? { preview } : {}),
  };
}
