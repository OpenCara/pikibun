import { open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { base64url, fromBase64url, IDENTITY_KEY, publicKeyOf } from "../../../../packages/shared/src/identity.js";
import { createFilled } from "../identity.js";
import { exactMode, OPEN_FILE } from "../platform.js";

const DEVICE_FILE = "device.json";
const DEVICE_FILE_LIMIT = 4096;
const LOAD_ATTEMPTS = 4;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export interface DeviceKey {
  publicKey: string;
  secret: Uint8Array;
  createdAt: string;
}

interface DeviceFile { version: 1; publicKey: string; privateKey: string; createdAt: string }

function parseDeviceFile(value: unknown): DeviceFile {
  const input = value as DeviceFile;
  if (!input || typeof input !== "object" || input.version !== 1 || typeof input.publicKey !== "string" || !IDENTITY_KEY.test(input.publicKey)
    || typeof input.privateKey !== "string" || typeof input.createdAt !== "string" || !TIMESTAMP.test(input.createdAt)) throw new Error("Invalid device key file");
  return { version: 1, publicKey: input.publicKey, privateKey: input.privateKey, createdAt: input.createdAt };
}

async function secretOf(file: DeviceFile): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("pkcs8", fromBase64url(file.privateKey), { name: "Ed25519" }, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", key);
  if (jwk.x !== file.publicKey || typeof jwk.d !== "string") throw new Error("The device's private key doesn't match its public key");
  const secret = fromBase64url(jwk.d);
  if (secret.length !== 32) throw new Error("Invalid device key file");
  return secret;
}

async function read(path: string): Promise<DeviceFile | undefined> {
  let file;
  try { file = await open(path, OPEN_FILE); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Cannot safely open the device key");
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !exactMode(stat, 0o600) || stat.size > DEVICE_FILE_LIMIT) throw new Error("The device key must be an owned mode0600 regular file");
    return parseDeviceFile(JSON.parse(await file.readFile("utf8")));
  } finally { await file.close(); }
}

const PKCS8_SEED = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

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

export async function savedDeviceKey(directory: string): Promise<DeviceKey | undefined> {
  if (!isAbsolute(directory)) throw new Error("The device key's directory must be an absolute path");
  const file = await read(join(directory, DEVICE_FILE));
  return file && { publicKey: file.publicKey, secret: await secretOf(file), createdAt: file.createdAt };
}

export async function deviceKey(directory: string): Promise<DeviceKey> {
  const path = join(directory, DEVICE_FILE);
  for (let attempt = 0; attempt < LOAD_ATTEMPTS; attempt++) {
    const saved = await savedDeviceKey(directory);
    if (saved) return saved;
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as unknown as CryptoKeyPair;
    const made: DeviceFile = { version: 1, publicKey: await publicKeyOf(pair.publicKey), createdAt: new Date().toISOString(),
      privateKey: base64url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))) };
    await createFilled(path, JSON.stringify(made));
  }
  throw new Error("The device key could not be made");
}
