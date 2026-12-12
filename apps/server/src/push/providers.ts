import { connect, constants, type ClientHttp2Session } from 'node:http2';
import { sign, type KeyObject } from 'node:crypto';
import type { PushHeaders } from './web-push.js';

export type PushPlatform = 'apns' | 'fcm';

export interface PushTarget {
  token: string;
  sandbox: boolean;
}

export interface PushMessage extends PushHeaders {
  ciphertext: Uint8Array;
}

export type PushOutcome = { kind: 'sent' } | { kind: 'gone'; reason: string } | { kind: 'failed'; reason: string };

export interface PushProvider {
  send(target: PushTarget, message: PushMessage): Promise<PushOutcome>;
  close?(): Promise<void>;
}

export type PushProviders = Partial<Record<PushPlatform, PushProvider>>;

export const PUSH_ALERT = { title: 'Pikibun', body: 'Something happened in one of your sessions.' } as const;
const SEND_TIMEOUT_MS = 10_000;
const b64url = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64url');

function jwt(header: Record<string, unknown>, claims: Record<string, unknown>, key: KeyObject, algorithm: 'ES256' | 'RS256'): string {
  const signed = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = sign('sha256', Buffer.from(signed), algorithm === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key);
  return `${signed}.${b64url(signature)}`;
}

function apnsReason(body: Buffer): string | undefined {
  try {
    const reason = (JSON.parse(body.toString('utf8')) as { reason?: unknown } | null)?.reason;
    return typeof reason === 'string' ? reason : undefined;
  } catch {
    return undefined;
  }
}

export function apnsPayload(ciphertext: Uint8Array): string {
  return JSON.stringify({ aps: { alert: PUSH_ALERT, 'mutable-content': 1, sound: 'default' }, pikibun: { v: 1, p: b64url(ciphertext) } });
}

export interface ApnsOptions {
  keyId: string;
  teamId: string;
  topic: string;
  key: KeyObject;
  origins?: { production: string; sandbox: string };
  now?: () => number;
}

const APNS_ORIGINS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
const APNS_TOKEN_SECONDS = 40 * 60;
const APNS_GONE = new Set(['BadDeviceToken', 'DeviceTokenNotForTopic', 'Unregistered', 'ExpiredToken']);

export class ApnsProvider implements PushProvider {
  readonly #sessions = new Map<string, ClientHttp2Session>();
  #token?: { value: string; at: number };
  readonly #now: () => number;
  readonly #origins: { production: string; sandbox: string };

  constructor(private readonly options: ApnsOptions) {
    this.#now = options.now ?? Date.now;
    this.#origins = options.origins ?? APNS_ORIGINS;
  }

  #providerToken(): string {
    const seconds = Math.floor(this.#now() / 1000);
    if (!this.#token || seconds - this.#token.at >= APNS_TOKEN_SECONDS) {
      this.#token = { value: jwt({ alg: 'ES256', kid: this.options.keyId }, { iss: this.options.teamId, iat: seconds }, this.options.key, 'ES256'), at: seconds };
    }
    return this.#token.value;
  }

  #session(origin: string): ClientHttp2Session {
    const kept = this.#sessions.get(origin);
    if (kept && !kept.closed && !kept.destroyed) return kept;
    const session = connect(origin);
    const forget = () => { if (this.#sessions.get(origin) === session) this.#sessions.delete(origin); };
    session.on('error', forget);
    session.on('goaway', forget);
    session.on('close', forget);
    session.unref();
    this.#sessions.set(origin, session);
    return session;
  }

  send(target: PushTarget, message: PushMessage): Promise<PushOutcome> {
    const origin = target.sandbox ? this.#origins.sandbox : this.#origins.production;
    const body = apnsPayload(message.ciphertext);
    const expiration = message.ttl === 0 ? 0 : Math.floor(this.#now() / 1000) + message.ttl;
    const headers: Record<string, string> = {
      [constants.HTTP2_HEADER_METHOD]: 'POST',
      [constants.HTTP2_HEADER_PATH]: `/3/device/${target.token}`,
      authorization: `bearer ${this.#providerToken()}`,
      'apns-topic': this.options.topic,
      'apns-push-type': 'alert',
      'apns-priority': message.urgency === 'high' || message.urgency === 'normal' ? '10' : '5',
      'apns-expiration': String(expiration),
      'content-type': 'application/json',
      ...(message.topic ? { 'apns-collapse-id': message.topic } : {}),
    };
    return new Promise(resolve => {
      let settled = false;
      let session: ClientHttp2Session | undefined;
      const lost = (error?: Error) => done({ kind: 'failed', reason: `APNs couldn't be reached${error ? `: ${error.message}` : ''}` });
      const done = (outcome: PushOutcome) => {
        if (settled) return;
        settled = true;
        session?.off('error', lost);
        session?.off('close', lost);
        resolve(outcome);
      };
      let request;
      try {
        session = this.#session(origin);
        session.once('error', lost);
        session.once('close', lost);
        request = session.request(headers);
      } catch (error) {
        lost(error as Error);
        return;
      }
      request.setTimeout(SEND_TIMEOUT_MS, () => { request.close(constants.NGHTTP2_CANCEL); done({ kind: 'failed', reason: 'APNs didn\'t answer in time' }); });
      let status = 0;
      const chunks: Buffer[] = [];
      request.on('response', answer => { status = Number(answer[constants.HTTP2_HEADER_STATUS]); });
      request.on('data', (chunk: Buffer) => { if (chunks.length < 64) chunks.push(chunk); });
      request.on('error', error => done({ kind: 'failed', reason: `APNs couldn't be reached: ${error.message}` }));
      request.on('end', () => {
        if (status === 200) return done({ kind: 'sent' });
        const reason = apnsReason(Buffer.concat(chunks)) ?? `APNs answered ${status}`;
        if (reason === 'ExpiredProviderToken' || reason === 'InvalidProviderToken') this.#token = undefined;
        done(status === 410 || (status === 400 && APNS_GONE.has(reason)) ? { kind: 'gone', reason } : { kind: 'failed', reason });
      });
      request.end(body);
    });
  }

  async close(): Promise<void> {
    const sessions = [...this.#sessions.values()];
    this.#sessions.clear();
    await Promise.all(sessions.map(session => new Promise<void>(resolve => {
      if (session.closed || session.destroyed) return resolve();
      if (session.connecting) {
        session.socket?.destroy();
        session.destroy();
        return resolve();
      }
      session.close(() => resolve());
      setTimeout(() => { session.destroy(); resolve(); }, 2000).unref();
    })));
  }
}

export interface FcmAccount {
  projectId: string;
  clientEmail: string;
  key: KeyObject;
}

export interface FcmOptions extends FcmAccount {
  fetch?: typeof fetch;
  tokenUrl?: string;
  origin?: string;
  now?: () => number;
}

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export function fcmMessage(token: string, message: PushMessage): Record<string, unknown> {
  return {
    message: {
      token,
      data: { pikibun: '1', p: b64url(message.ciphertext) },
      android: { priority: message.urgency === 'high' ? 'HIGH' : 'NORMAL', ttl: `${message.ttl}s`, ...(message.topic ? { collapse_key: message.topic } : {}) },
    },
  };
}

export class FcmProvider implements PushProvider {
  #access?: { token: string; until: number };
  readonly #fetch: typeof fetch;
  readonly #now: () => number;

  constructor(private readonly options: FcmOptions) {
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
  }

  async #accessToken(): Promise<string> {
    if (this.#access && this.#access.until > this.#now()) return this.#access.token;
    const tokenUrl = this.options.tokenUrl ?? GOOGLE_TOKEN_URL;
    const iat = Math.floor(this.#now() / 1000);
    const assertion = jwt({ alg: 'RS256', typ: 'JWT' }, { iss: this.options.clientEmail, scope: FCM_SCOPE, aud: tokenUrl, iat, exp: iat + 3600 }, this.options.key, 'RS256');
    const answer = await this.#fetch(tokenUrl, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    const given = await answer.json().catch(() => ({})) as { access_token?: unknown; expires_in?: unknown };
    if (!answer.ok || typeof given.access_token !== 'string') throw new Error(`Google refused the service account (${answer.status})`);
    const lasts = typeof given.expires_in === 'number' && given.expires_in > 120 ? given.expires_in : 3600;
    this.#access = { token: given.access_token, until: this.#now() + (lasts - 60) * 1000 };
    return given.access_token;
  }

  async send(target: PushTarget, message: PushMessage): Promise<PushOutcome> {
    let access: string;
    try { access = await this.#accessToken(); } catch (error) { return { kind: 'failed', reason: (error as Error).message }; }
    const origin = this.options.origin ?? 'https://fcm.googleapis.com';
    let answer: Response;
    try {
      answer = await this.#fetch(`${origin}/v1/projects/${encodeURIComponent(this.options.projectId)}/messages:send`, {
        method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
        body: JSON.stringify(fcmMessage(target.token, message)), signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch (error) {
      return { kind: 'failed', reason: `FCM couldn't be reached: ${(error as Error).message}` };
    }
    if (answer.ok) return { kind: 'sent' };
    const error = (await answer.json().catch(() => ({})) as { error?: { status?: unknown; details?: { errorCode?: unknown }[] } }).error;
    const code = error?.details?.find(detail => typeof detail?.errorCode === 'string')?.errorCode ?? error?.status ?? `HTTP ${answer.status}`;
    if (answer.status === 401) this.#access = undefined;
    return answer.status === 404 || code === 'UNREGISTERED' ? { kind: 'gone', reason: String(code) } : { kind: 'failed', reason: String(code) };
  }
}
