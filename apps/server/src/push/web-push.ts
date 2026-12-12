import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { validP256Point } from '../../../runner/src/mesh/web-push.js';

export const PUSH_BODY_BYTES = 2900;
export const VAPID_LIFETIME_SECONDS = 24 * 3600;
export const TTL_MOST_SECONDS = 28 * 24 * 3600;

export const urgencies = ['very-low', 'low', 'normal', 'high'] as const;
export type Urgency = (typeof urgencies)[number];

export interface PushHeaders {
  ttl: number;
  urgency: Urgency;
  topic?: string;
}

export class PushRefusal extends Error {
  constructor(readonly status: 400 | 401 | 403 | 413 | 415, readonly code: string, message: string) { super(message); }
}

const B64URL = /^[A-Za-z0-9_-]+$/;
const TOPIC = /^[A-Za-z0-9_-]{1,32}$/;

function decodedJson(part: string): Record<string, unknown> | undefined {
  if (!B64URL.test(part)) return undefined;
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

export function p256PublicKey(point: string): KeyObject {
  const bytes = Buffer.from(point, 'base64url');
  return createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: bytes.subarray(1, 33).toString('base64url'), y: bytes.subarray(33).toString('base64url') } });
}

export function vapidParameters(header: string | undefined): { token: string; key: string } | undefined {
  const match = header?.match(/^vapid\s+(.+)$/i);
  if (!match) return undefined;
  const found: Record<string, string> = {};
  for (const part of match[1]!.split(',')) {
    const pair = part.trim().match(/^([a-z]+)\s*=\s*"?([^"\s]+)"?$/i);
    if (!pair) return undefined;
    found[pair[1]!.toLowerCase()] = pair[2]!;
  }
  return found.t && found.k ? { token: found.t, key: found.k.replace(/=+$/, '') } : undefined;
}

export function checkVapid(header: string | undefined, audience: string, subscribed: string, nowSeconds: number): void {
  const given = vapidParameters(header);
  if (!given) throw new PushRefusal(401, 'vapid_required', 'A push is taken only with a VAPID signature (Authorization: vapid t=…, k=…).');
  if (!validP256Point(given.key)) throw new PushRefusal(401, 'vapid_invalid', 'The VAPID key is not a P-256 public key.');
  if (given.key !== subscribed) throw new PushRefusal(403, 'vapid_mismatch', 'This subscription takes pushes signed by another key.');
  const parts = given.token.split('.');
  const [head, claims] = parts.slice(0, 2).map(decodedJson);
  if (parts.length !== 3 || !head || !claims || !B64URL.test(parts[2]!)) throw new PushRefusal(401, 'vapid_invalid', 'The VAPID token is not a JWT.');
  if (head.alg !== 'ES256' || (head.typ !== undefined && head.typ !== 'JWT')) throw new PushRefusal(401, 'vapid_invalid', 'A VAPID token is signed with ES256.');
  if (claims.aud !== audience) throw new PushRefusal(401, 'vapid_audience', `A VAPID token for this gateway names ${audience} as its audience.`);
  if (typeof claims.exp !== 'number' || !Number.isInteger(claims.exp) || claims.exp <= nowSeconds || claims.exp > nowSeconds + VAPID_LIFETIME_SECONDS) {
    throw new PushRefusal(401, 'vapid_expired', 'A VAPID token expires within 24 hours, and this one has expired or lasts longer.');
  }
  const signature = Buffer.from(parts[2]!, 'base64url');
  const signed = signature.length === 64 && verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), { key: p256PublicKey(given.key), dsaEncoding: 'ieee-p1363' }, signature);
  if (!signed) throw new PushRefusal(401, 'vapid_signature', 'The VAPID signature does not verify.');
}

export function pushHeaders(headers: Headers): PushHeaders {
  if (headers.get('content-encoding')?.trim().toLowerCase() !== 'aes128gcm') {
    throw new PushRefusal(415, 'encoding_unsupported', 'A push is encrypted for its subscriber (Content-Encoding: aes128gcm).');
  }
  const ttlText = headers.get('ttl')?.trim();
  if (ttlText === undefined || !/^\d{1,10}$/.test(ttlText)) throw new PushRefusal(400, 'ttl_required', 'A push says how long it may wait (TTL, in seconds).');
  const urgency = (headers.get('urgency')?.trim().toLowerCase() || 'normal') as Urgency;
  if (!urgencies.includes(urgency)) throw new PushRefusal(400, 'urgency_invalid', 'Urgency is very-low, low, normal or high.');
  const topic = headers.get('topic')?.trim();
  if (topic !== undefined && !TOPIC.test(topic)) throw new PushRefusal(400, 'topic_invalid', 'A topic is at most 32 base64url characters.');
  return { ttl: Math.min(Number(ttlText), TTL_MOST_SECONDS), urgency, ...(topic ? { topic } : {}) };
}

export async function pushBody(request: Request): Promise<Uint8Array> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > PUSH_BODY_BYTES) throw new PushRefusal(413, 'push_too_large', `A push is at most ${PUSH_BODY_BYTES} bytes here.`);
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > PUSH_BODY_BYTES) {
      await reader.cancel();
      throw new PushRefusal(413, 'push_too_large', `A push is at most ${PUSH_BODY_BYTES} bytes here.`);
    }
    chunks.push(part.value);
  }
  if (size < 103) throw new PushRefusal(400, 'push_invalid', 'A push is an aes128gcm record: its header and at least one block.');
  return Buffer.concat(chunks);
}
