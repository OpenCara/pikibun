import { open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { base64url, fromBase64url, IDENTITY_KEY, publicKeyOf } from "../../../../packages/shared/src/identity.js";
import { createFilled } from "../private-file.js";
import { exactMode, OPEN_FILE } from "../platform.js";
import { StateSeal } from "./sealed.js";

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

async function read(directory: string): Promise<DeviceFile | undefined> {
  const path = join(directory, DEVICE_FILE);
  let file;
  try { file = await open(path, OPEN_FILE); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Cannot safely open the device key");
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !exactMode(stat, 0o600) || stat.size > DEVICE_FILE_LIMIT) throw new Error("The device key must be an owned mode0600 regular file");
    return parseDeviceFile(JSON.parse(await StateSeal.for(directory).open(DEVICE_FILE, await file.readFile("utf8"))));
  } finally { await file.close(); }
}

export async function savedDeviceKey(directory: string): Promise<DeviceKey | undefined> {
  if (!isAbsolute(directory)) throw new Error("The device key's directory must be an absolute path");
  const file = await read(directory);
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
    await createFilled(path, await StateSeal.for(directory).seal(DEVICE_FILE, JSON.stringify(made)));
  }
  throw new Error("The device key could not be made");
}
