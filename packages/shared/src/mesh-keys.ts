import { base64url, fromBase64url, IDENTITY_KEY } from "./identity.js";
import { MeshError } from "./mesh-endpoint.js";
import { signConnectionProof, type ConnectionChallenge, type ConnectionProof } from "./mesh-proof.js";

export interface DeviceSigner {
  readonly device: string;
  sign(message: Uint8Array): Promise<Uint8Array>;
}

export interface DeviceProver extends DeviceSigner {
  prove(challenge: ConnectionChallenge): Promise<ConnectionProof>;
}

export interface MeshKeys {
  publicKey(secret: Uint8Array): Promise<string>;
}

const PKCS8_SEED = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const RECOVERY_CHARACTERS = 32;
const encoder = new TextEncoder();

function owned(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.length));
  copy.set(bytes);
  return copy;
}

export function randomBytes(count: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(new ArrayBuffer(count)));
}

export function randomToken(count: number): string {
  return base64url(randomBytes(count));
}

export async function sha256(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", owned(encoder.encode(text))));
}

export async function signingKey(secret: Uint8Array): Promise<CryptoKey> {
  if (secret.length !== 32) throw new Error("A device key's secret is 32 bytes");
  const encoded = new Uint8Array(new ArrayBuffer(PKCS8_SEED.length + 32));
  encoded.set(PKCS8_SEED);
  encoded.set(secret, PKCS8_SEED.length);
  return crypto.subtle.importKey("pkcs8", encoded, { name: "Ed25519" }, true, ["sign"]);
}

export async function publicKeyOfSecret(secret: Uint8Array): Promise<string> {
  const jwk = await crypto.subtle.exportKey("jwk", await signingKey(secret));
  if (typeof jwk.x !== "string") throw new Error("The key has no public part");
  return jwk.x;
}

export const webKeys: MeshKeys = { publicKey: publicKeyOfSecret };

export async function newDeviceKey(): Promise<{ secret: Uint8Array<ArrayBuffer>; publicKey: string }> {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as unknown as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  if (typeof jwk.d !== "string" || typeof jwk.x !== "string" || !IDENTITY_KEY.test(jwk.d) || !IDENTITY_KEY.test(jwk.x)) throw new Error("The key that was made has no secret or no public part");
  return { secret: fromBase64url(jwk.d), publicKey: jwk.x };
}

export function keySigner(device: string, key: CryptoKey): DeviceSigner {
  return { device, sign: async message => new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, owned(message))) };
}

export function keyProver(device: string, key: CryptoKey): DeviceProver {
  const signer = keySigner(device, key);
  return { device, sign: message => signer.sign(message), prove: challenge => signConnectionProof(device, message => signer.sign(message), challenge) };
}

export async function newBrowserKey(): Promise<DeviceProver> {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as unknown as CryptoKeyPair;
  return keyProver(base64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), pair.privateKey);
}

export async function secretSigner(secret: Uint8Array, keys: MeshKeys = webKeys): Promise<DeviceSigner> {
  return keySigner(await keys.publicKey(secret), await signingKey(secret));
}

export async function signsAsItsDevice(signer: DeviceSigner): Promise<boolean> {
  try {
    const probe = randomBytes(32);
    const key = await crypto.subtle.importKey("raw", fromBase64url(signer.device), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, owned(await signer.sign(probe)), probe);
  } catch {
    return false;
  }
}

export function newRecoveryCode(): string {
  const characters = Array.from(randomBytes(RECOVERY_CHARACTERS), byte => CROCKFORD[byte & 31]!);
  return Array.from({ length: RECOVERY_CHARACTERS / 4 }, (_, group) => characters.slice(group * 4, group * 4 + 4).join("")).join("-");
}

export function normalRecoveryCode(text: string): string | undefined {
  const characters = text.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return characters.length === RECOVERY_CHARACTERS && [...characters].every(character => CROCKFORD.includes(character)) ? characters : undefined;
}

export async function recoverySigner(code: string, keys: MeshKeys = webKeys): Promise<DeviceSigner> {
  const normal = normalRecoveryCode(code);
  if (!normal) throw new MeshError(400, "That isn't a recovery code: it is 32 letters and digits, in groups of four");
  return secretSigner(await sha256(`pikibun recovery v1\n${normal}`), keys);
}
