import { randomBytes } from 'node:crypto';
import type { Hono } from 'hono';
import { z } from 'zod';
import { validP256Point } from '../../../runner/src/mesh/web-push.js';
import { fail } from '../http.js';
import { body, fields } from '../schemas.js';
import type { AppContext, AppEnv } from '../types.js';
import type { PushPlatform, PushProviders } from './providers.js';
import { checkVapid, PushRefusal, pushBody, pushHeaders } from './web-push.js';

export const PUSH_PATH = '/push';
export const pushLimits = {
  subscriptionsPerToken: 20,
  createdPerMinute: 120,
  createdPerAddress: 10,
  addressWindowMs: 60 * 60_000,
  pushesPerWindow: 60,
  windowMs: 10 * 60_000,
  tracked: 10_000,
  unseenMs: 30 * 24 * 60 * 60_000,
  pruneEveryMs: 60 * 60_000,
} as const;

export interface Window { start: number; count: number }

export function counted(windows: Map<string, Window>, key: string, at: number, windowMs: number, most: number): boolean {
  const window = windows.get(key);
  if (!window && windows.size >= pushLimits.tracked) {
    for (const [kept, old] of windows) if (at - old.start >= windowMs) windows.delete(kept);
    while (windows.size >= pushLimits.tracked) windows.delete(windows.keys().next().value!);
  }
  if (!window || at - window.start >= windowMs) {
    windows.set(key, { start: at, count: 1 });
    return true;
  }
  return ++window.count <= most;
}

export function addressKey(address: string): string {
  if (!address.includes(':')) return address;
  const [head = '', tail] = address.split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail === undefined ? [] : tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map(group => (group || '0').toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

const SUBSCRIPTION_ID = /^[A-Za-z0-9_-]{43}$/;
const APNS_TOKEN = /^[0-9a-fA-F]{64,200}$/;
const FCM_TOKEN = /^[A-Za-z0-9_:-]{20,1024}$/;

export interface PushGatewayOptions {
  providers: PushProviders;
  now?: () => number;
}

export class PushGateway {
  readonly providers: PushProviders;
  readonly now: () => number;
  #created = { start: 0, count: 0 };
  #pruned = -Infinity;
  readonly #pushes = new Map<string, Window>();
  readonly #addresses = new Map<string, Window>();

  constructor(options: PushGatewayOptions) {
    this.providers = options.providers;
    this.now = options.now ?? Date.now;
  }

  get platforms(): PushPlatform[] { return (['apns', 'fcm'] as const).filter(platform => this.providers[platform]); }

  mayCreateFrom(address: string | undefined): boolean {
    return !address || counted(this.#addresses, addressKey(address), this.now(), pushLimits.addressWindowMs, pushLimits.createdPerAddress);
  }

  mayCreate(): boolean {
    const at = this.now();
    if (at - this.#created.start >= 60_000) this.#created = { start: at, count: 0 };
    return ++this.#created.count <= pushLimits.createdPerMinute;
  }

  mayPush(id: string): boolean {
    return counted(this.#pushes, id, this.now(), pushLimits.windowMs, pushLimits.pushesPerWindow);
  }

  pruneDue(): string | undefined {
    const at = this.now();
    if (at - this.#pruned < pushLimits.pruneEveryMs) return undefined;
    this.#pruned = at;
    return new Date(at - pushLimits.unseenMs).toISOString();
  }

  stamp(): string { return new Date(this.now()).toISOString(); }

  async close(): Promise<void> {
    await Promise.all(Object.values(this.providers).map(provider => provider.close?.()));
  }
}

interface SubscriptionRow {
  id: string;
  platform: PushPlatform;
  token: string;
  vapid_key: string;
  sandbox: number;
}

const subscribeBody = fields({
  platform: z.enum(['apns', 'fcm'], { error: 'platform is apns or fcm.' }),
  token: z.string({ error: 'token is the phone\'s APNs or FCM token.' }),
  key: z.string({ error: 'key is the VAPID public key of the host that will push.' }),
  sandbox: z.boolean({ error: 'sandbox is true or false.' }).optional(),
}, 'A subscription names its platform, the phone\'s token and the pushing host\'s VAPID key, and for APNs whether it is a development build (sandbox).', { required: ['platform', 'token', 'key'] });

function gateway(c: AppContext): PushGateway {
  const push = c.env.PUSH;
  if (!push) fail(503, 'push_gateway_off', 'This server is no push gateway now.');
  return push;
}

const endpointOf = (c: AppContext, id: string) => `${c.env.APP_ORIGIN}${PUSH_PATH}/${id}`;

function refused(c: AppContext, error: unknown): Response {
  if (error instanceof PushRefusal) return c.json({ error: error.message, code: error.code }, error.status);
  throw error;
}

async function subscribe(c: AppContext) {
  const push = gateway(c);
  const given = await body(c, subscribeBody, { maxBytes: 4096 });
  if (!push.providers[given.platform]) fail(400, 'platform_unavailable', `This gateway doesn't push to ${given.platform === 'apns' ? 'Apple' : 'Android'} devices.`);
  if (!(given.platform === 'apns' ? APNS_TOKEN : FCM_TOKEN).test(given.token)) fail(400, 'invalid_token', `That isn't an ${given.platform === 'apns' ? 'APNs' : 'FCM'} device token.`);
  const key = given.key.replace(/=+$/, '');
  if (!validP256Point(key)) fail(400, 'invalid_key', 'key is a P-256 public key, uncompressed, in base64url: a host\'s VAPID key.');
  if (given.platform === 'fcm' && given.sandbox) fail(400, 'invalid_input', 'sandbox is for APNs alone.');
  const sandbox = given.sandbox === true ? 1 : 0;
  const db = c.env.DB;
  const unseen = push.pruneDue();
  if (unseen) await db.query('DELETE FROM push_subscriptions WHERE seen_at < ?').bind(unseen).run();
  const find = () => db.query<{ id: string }>('SELECT id FROM push_subscriptions WHERE platform = ? AND token = ? AND vapid_key = ?').bind(given.platform, given.token, key).first();
  const renew = async (id: string) => {
    await db.query('UPDATE push_subscriptions SET sandbox = ?, seen_at = ? WHERE id = ?').bind(sandbox, push.stamp(), id).run();
    return c.json({ id, endpoint: endpointOf(c, id) });
  };
  const kept = await find();
  if (kept) return renew(kept.id);
  if (!push.mayCreateFrom(c.env.CLIENT_ADDRESS)) {
    fail(429, 'rate_limited', `This gateway takes at most ${pushLimits.createdPerAddress} new subscriptions an hour from one address.`);
  }
  if (!push.mayCreate()) fail(429, 'rate_limited', 'This gateway takes few new subscriptions a minute. Try again in a minute.');
  const count = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM push_subscriptions WHERE platform = ? AND token = ?').bind(given.platform, given.token).first();
  if (Number(count?.n ?? 0) >= pushLimits.subscriptionsPerToken) {
    fail(409, 'too_many_subscriptions', `A device keeps at most ${pushLimits.subscriptionsPerToken} subscriptions here: remove one it no longer uses.`);
  }
  const id = randomBytes(32).toString('base64url');
  const at = push.stamp();
  const added = await db.query(`INSERT INTO push_subscriptions (id, platform, token, vapid_key, sandbox, created_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (platform, token, vapid_key) DO NOTHING`).bind(id, given.platform, given.token, key, sandbox, at, at).run();
  if (added.changes === 1) return c.json({ id, endpoint: endpointOf(c, id) }, 201);
  const raced = await find();
  if (!raced) fail(409, 'subscription_changed', 'The subscription changed while it was made: try again.');
  return renew(raced.id);
}

async function subscription(c: AppContext): Promise<SubscriptionRow> {
  const id = c.req.param('id') ?? '';
  const row = SUBSCRIPTION_ID.test(id)
    ? await c.env.DB.query<SubscriptionRow>('SELECT id, platform, token, vapid_key, sandbox FROM push_subscriptions WHERE id = ?').bind(id).first()
    : null;
  if (!row) fail(404, 'no_subscription', 'There is no such subscription.');
  return row;
}

async function receive(c: AppContext) {
  const push = gateway(c);
  const row = await subscription(c);
  try {
    checkVapid(c.req.header('authorization'), c.env.APP_ORIGIN, row.vapid_key, Math.floor(push.now() / 1000));
    const headers = pushHeaders(c.req.raw.headers);
    const ciphertext = await pushBody(c.req.raw);
    if (!push.mayPush(row.id)) fail(429, 'rate_limited', `A subscription takes at most ${pushLimits.pushesPerWindow} pushes in ${pushLimits.windowMs / 60_000} minutes.`);
    const provider = push.providers[row.platform];
    if (!provider) fail(410, 'subscription_gone', 'This gateway no longer pushes to that platform.');
    const outcome = await provider.send({ token: row.token, sandbox: Number(row.sandbox) === 1 }, { ...headers, ciphertext });
    if (outcome.kind === 'gone') {
      await c.env.DB.query('DELETE FROM push_subscriptions WHERE id = ?').bind(row.id).run();
      fail(410, 'subscription_gone', `The device is gone (${outcome.reason}): the subscription was removed.`);
    }
    if (outcome.kind === 'failed') fail(502, 'push_failed', `The push wasn't delivered: ${outcome.reason}.`);
    const at = push.stamp();
    await c.env.DB.query('UPDATE push_subscriptions SET pushed_at = ?, seen_at = ? WHERE id = ?').bind(at, at, row.id).run();
    c.header('Location', `${endpointOf(c, row.id)}/messages/${randomBytes(12).toString('base64url')}`);
    return c.body(null, 201);
  } catch (error) {
    return refused(c, error);
  }
}

async function unsubscribe(c: AppContext) {
  gateway(c);
  const row = await subscription(c);
  await c.env.DB.query('DELETE FROM push_subscriptions WHERE id = ?').bind(row.id).run();
  return c.body(null, 204);
}

export function registerPushGateway(app: Hono<AppEnv>): void {
  app.post(`${PUSH_PATH}/subscriptions`, subscribe);
  app.post(`${PUSH_PATH}/:id`, receive);
  app.delete(`${PUSH_PATH}/:id`, unsubscribe);
}
