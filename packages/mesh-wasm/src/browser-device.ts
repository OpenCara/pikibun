import { base64url, canonicalJson, fromBase64url } from "../../shared/src/identity.js";

const DATABASE = "pikibun-mesh";
const STORE = "keys";
const RECORD = "device";
const KEY = /^[A-Za-z0-9_-]{43}$/;
const NONCE = /^[A-Za-z0-9_-]{22,64}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const PREFIX = "pikibun connection v1\n";
const encoder = new TextEncoder();

export const connectionProofLimits = {
  seconds: 15 * 60,
  challengeSeconds: 60,
} as const;

export interface ConnectionChallenge {
  connection: string;
  host: string;
  nonce: string;
}

export interface ConnectionProof {
  device: string;
  signature: string;
}

export class Ed25519Unsupported extends Error {
  constructor(options?: ErrorOptions) {
    super("This browser can't keep a Pikibun key: it has no Ed25519 in WebCrypto. Chrome 137, Firefox 129 and Safari 17 are the first that do", options);
  }
}

function text(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

export function connectionStatement(device: string, challenge: ConnectionChallenge): Uint8Array<ArrayBuffer> {
  const { connection, host, nonce } = challenge;
  if (!text(device, KEY) || !text(connection, KEY) || !text(host, KEY) || !text(nonce, NONCE)) throw new Error("Invalid connection statement");
  if (Object.keys(challenge).some(key => key !== "connection" && key !== "host" && key !== "nonce")) throw new Error("Invalid connection statement");
  const encoded = encoder.encode(`${PREFIX}${canonicalJson({ connection, device, host, nonce })}`);
  const bytes = new Uint8Array(new ArrayBuffer(encoded.length));
  bytes.set(encoded);
  return bytes;
}

export async function verifyConnectionProof(proof: unknown, challenge: ConnectionChallenge): Promise<string | undefined> {
  if (!proof || typeof proof !== "object" || Array.isArray(proof)) return undefined;
  const { device, signature, ...more } = proof as Record<string, unknown>;
  if (Object.keys(more).length || !text(device, KEY) || !text(signature, SIGNATURE)) return undefined;
  try {
    const key = await crypto.subtle.importKey("raw", fromBase64url(device), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, fromBase64url(signature), connectionStatement(device, challenge)) ? device : undefined;
  } catch {
    return undefined;
  }
}

export async function ed25519Supported(): Promise<boolean> {
  try {
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as CryptoKeyPair;
    const signature = await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, encoder.encode("pikibun"));
    return await crypto.subtle.verify({ name: "Ed25519" }, pair.publicKey, signature, encoder.encode("pikibun"));
  } catch {
    return false;
  }
}

export function connectionSecret(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(new ArrayBuffer(32)));
}

interface Kept {
  version: 1;
  publicKey: string;
  privateKey: CryptoKey;
  createdAt: string;
}

function settled<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The browser's storage failed"));
  });
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error("The browser's storage failed"));
  });
}

function database(name: string): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open(name, 1);
    opening.onupgradeneeded = () => { opening.result.createObjectStore(STORE); };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error ?? new Error("The browser's storage couldn't be opened"));
    opening.onblocked = () => reject(new Error("The browser's storage is held by another page"));
  });
}

function sameRecord(left: unknown, right: unknown): boolean {
  const [one, other] = [left as Partial<Kept> | undefined, right as Partial<Kept> | undefined];
  return typeof one?.publicKey === "string" && one.publicKey === other?.publicKey && one.createdAt === other.createdAt;
}

async function usable(value: unknown): Promise<Kept | undefined> {
  const kept = value as Partial<Kept> | undefined;
  const key = kept?.privateKey;
  if (kept?.version !== 1 || !text(kept.publicKey, KEY) || typeof kept.createdAt !== "string" || !(key instanceof CryptoKey)) return undefined;
  if (key.type !== "private" || key.extractable || key.algorithm.name !== "Ed25519" || !key.usages.includes("sign")) return undefined;
  try {
    const probe = encoder.encode(`pikibun device ${kept.publicKey}`);
    const signature = await crypto.subtle.sign({ name: "Ed25519" }, key, probe);
    const verifying = await crypto.subtle.importKey("raw", fromBase64url(kept.publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, verifying, signature, probe) ? kept as Kept : undefined;
  } catch {
    return undefined;
  }
}

export class BrowserDevice {
  private constructor(readonly publicKey: string, readonly signingKey: CryptoKey, readonly createdAt: string, readonly created: boolean, private readonly name: string) {}

  static async open(options: { database?: string } = {}): Promise<BrowserDevice> {
    const name = options.database ?? DATABASE;
    const db = await database(name);
    try {
      const before = await settled(db.transaction(STORE, "readonly").objectStore(STORE).get(RECORD)) as unknown;
      const found = await usable(before);
      if (found) return new BrowserDevice(found.publicKey, found.privateKey, found.createdAt, false, name);
      let pair: CryptoKeyPair;
      try { pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as CryptoKeyPair; }
      catch (error) {
        if (await ed25519Supported()) throw error;
        throw new Ed25519Unsupported({ cause: error });
      }
      const made: Kept = { version: 1, publicKey: base64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), privateKey: pair.privateKey, createdAt: new Date().toISOString() };
      const transaction = db.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      const done = finished(transaction);
      const raced = await settled(store.get(RECORD)) as unknown;
      const ours = raced === undefined || sameRecord(raced, before) || (raced as Partial<Kept>).version !== 1;
      if (ours) store.put(made, RECORD);
      await done;
      const kept = ours ? made : await usable(raced);
      if (!kept) throw new Error("Another page of this site stored a key that can't be used: forget it and enrol this browser again");
      return new BrowserDevice(kept.publicKey, kept.privateKey, kept.createdAt, ours, name);
    } finally {
      db.close();
    }
  }

  async prove(challenge: ConnectionChallenge): Promise<ConnectionProof> {
    const signature = await crypto.subtle.sign({ name: "Ed25519" }, this.signingKey, connectionStatement(this.publicKey, challenge));
    return { device: this.publicKey, signature: base64url(new Uint8Array(signature)) };
  }

  async forget(): Promise<void> {
    const db = await database(this.name);
    try {
      const transaction = db.transaction(STORE, "readwrite");
      const done = finished(transaction);
      transaction.objectStore(STORE).delete(RECORD);
      await done;
    } finally {
      db.close();
    }
  }
}
