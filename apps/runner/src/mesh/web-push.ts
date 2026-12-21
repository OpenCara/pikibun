import { createCipheriv, createECDH, createPrivateKey, createPublicKey, hkdfSync, randomBytes, sign, type KeyObject } from "node:crypto";

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(privateKeyObject(ecdh.getPrivateKey(), ecdh.getPublicKey()).export({ format: "der", type: "pkcs8" })) };
}

function privateKeyObject(d: Uint8Array, publicKey: Uint8Array): KeyObject {
  return createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: b64url(d), x: b64url(publicKey.subarray(1, 33)), y: b64url(publicKey.subarray(33, 65)) } });
}

export function validVapidKeys(value: unknown): value is VapidKeys {
  const keys = value as Partial<VapidKeys> | null;
  if (!keys || typeof keys.publicKey !== "string" || typeof keys.privateKey !== "string" || !validP256Point(keys.publicKey)) return false;
  try {
    const key = createPrivateKey({ key: Buffer.from(keys.privateKey, "base64url"), format: "der", type: "pkcs8" });
    return b64url(Buffer.from(createPublicKey(key).export({ format: "jwk" }).x ?? "", "base64url")) === b64url(Buffer.from(keys.publicKey, "base64url").subarray(1, 33));
  } catch {
    return false;
  }
}

export function validP256Point(value: string): boolean {
  if (!/^[A-Za-z0-9_-]{86,88}$/.test(value)) return false;
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== 65 || bytes[0] !== 4) return false;
  try {
    createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: b64url(bytes.subarray(1, 33)), y: b64url(bytes.subarray(33)) } });
    return true;
  } catch {
    return false;
  }
}

export function vapidAuthorization(endpoint: string, subject: string, keys: VapidKeys, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const header = b64url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSeconds + 12 * 3600, sub: subject })));
  const key = createPrivateKey({ key: Buffer.from(keys.privateKey, "base64url"), format: "der", type: "pkcs8" });
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${keys.publicKey}`;
}

const RECORD_SIZE = 4096;
export const PUSH_PAYLOAD_BYTES = RECORD_SIZE - 17 - 86;

export function encryptPushPayload(payload: Uint8Array, p256dh: string, auth: string): Uint8Array<ArrayBuffer> {
  const userAgentPublic = Buffer.from(p256dh, "base64url");
  const authSecret = Buffer.from(auth, "base64url");
  if (userAgentPublic.length !== 65 || authSecret.length !== 16) throw new Error("Invalid subscription keys.");
  if (payload.length > PUSH_PAYLOAD_BYTES) throw new Error("Push payload too large.");
  const server = createECDH("prime256v1");
  server.generateKeys();
  const serverPublic = server.getPublicKey();
  const shared = server.computeSecret(userAgentPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), userAgentPublic, serverPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, keyInfo, 32));
  const salt = randomBytes(16);
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const record = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(serverPublic.length, 20);
  return new Uint8Array(Buffer.concat([header, serverPublic, record]));
}

const pushServiceHosts = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

export const PIKIBUN_PUSH_GATEWAY = "push.pikibun.com";
export const PUSH_GATEWAYS_ENV = "PIKIBUN_PUSH_GATEWAYS";
const GATEWAY_NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const GATEWAY_PATH = /^\/push\/[A-Za-z0-9_-]{43}$/;

export function pushGateways(configured = process.env[PUSH_GATEWAYS_ENV]): string[] {
  const named = (configured ?? "").split(",").map(item => item.trim().toLowerCase().replace(/^https:\/\//, "").replace(/\/+$/, "")).filter(Boolean);
  return [...new Set([PIKIBUN_PUSH_GATEWAY, ...named.filter(name => GATEWAY_NAME.test(name))])];
}

export function allowedPushEndpoint(endpoint: string, gateways: readonly string[] = pushGateways()): boolean {
  const url = URL.parse(endpoint);
  if (!url || url.protocol !== "https:" || url.username || url.password || (url.port !== "" && url.port !== "443") || endpoint.length > 1024) return false;
  if (pushServiceHosts.some(host => host.test(url.hostname))) return true;
  return gateways.includes(url.hostname) && GATEWAY_PATH.test(url.pathname) && !url.search && !url.hash;
}

export function pushGatewayEndpoint(endpoint: string, gateways: readonly string[] = pushGateways()): boolean {
  const url = URL.parse(endpoint);
  return url !== null && !pushServiceHosts.some(host => host.test(url.hostname)) && gateways.includes(url.hostname);
}

export interface PushAnswer {
  status: number;
  code?: string;
}

export const GATEWAY_GONE_CODE = "no_subscription";

export function pushSubscriptionGone(endpoint: string, answer: PushAnswer, gateways: readonly string[] = pushGateways()): boolean {
  if (answer.status === 410) return true;
  if (answer.status !== 404) return false;
  return !pushGatewayEndpoint(endpoint, gateways) || answer.code === GATEWAY_GONE_CODE;
}

const ANSWER_BYTES = 4096;

export async function readPushAnswer(response: Response): Promise<PushAnswer> {
  if (response.status !== 404 || !response.body) {
    await response.body?.cancel().catch(() => {});
    return { status: response.status };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size <= ANSWER_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
  } catch {
    return { status: response.status };
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (size > ANSWER_BYTES) return { status: response.status };
  try {
    const said = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    const code = said && typeof said === "object" ? (said as { code?: unknown }).code : undefined;
    return typeof code === "string" && code.length <= 64 ? { status: response.status, code } : { status: response.status };
  } catch {
    return { status: response.status };
  }
}
