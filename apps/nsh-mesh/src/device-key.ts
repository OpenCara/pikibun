import { base64url, fromBase64url } from "../../../packages/shared/src/identity";

export interface DeviceKey {
  secret: Uint8Array;
  publicKey: string;
  signing: CryptoKey;
}

export async function deviceKeyOf(secret: Uint8Array, publicKey: string): Promise<DeviceKey> {
  if (secret.length !== 32) throw new Error("A device key's secret is 32 bytes");
  const signing = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", d: base64url(secret), x: publicKey }, { name: "Ed25519" }, false, ["sign"]);
  return { secret, publicKey, signing };
}

export async function newDeviceKey(): Promise<DeviceKey> {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey) as { d?: unknown; x?: unknown };
  if (typeof jwk.d !== "string" || typeof jwk.x !== "string") throw new Error("The engine's WebCrypto gave no Ed25519 key to keep");
  return deviceKeyOf(fromBase64url(jwk.d), jwk.x);
}
