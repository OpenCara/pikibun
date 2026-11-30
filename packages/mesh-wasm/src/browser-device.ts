import { base64url, fromBase64url, IDENTITY_KEY } from "../../shared/src/identity.js";
import { keyProver, type DeviceProver } from "../../shared/src/mesh-keys.js";
import type { ConnectionChallenge, ConnectionProof } from "../../shared/src/mesh-proof.js";
import { DATABASE, finished, KEYS, openDatabase, settled } from "./browser-database.js";

export { connectionProofLimits, connectionStatement, verifyConnectionProof, type ConnectionChallenge, type ConnectionProof } from "../../shared/src/mesh-proof.js";

const RECORD = "device";
const encoder = new TextEncoder();

export class Ed25519Unsupported extends Error {
  constructor(options?: ErrorOptions) {
    super("This browser can't keep a Pikibun key: it has no Ed25519 in WebCrypto. Chrome 137, Firefox 129 and Safari 17 are the first that do", options);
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

function sameRecord(left: unknown, right: unknown): boolean {
  const [one, other] = [left as Partial<Kept> | undefined, right as Partial<Kept> | undefined];
  return typeof one?.publicKey === "string" && one.publicKey === other?.publicKey && one.createdAt === other.createdAt;
}

async function usable(value: unknown): Promise<Kept | undefined> {
  const kept = value as Partial<Kept> | undefined;
  const key = kept?.privateKey;
  if (kept?.version !== 1 || typeof kept.publicKey !== "string" || !IDENTITY_KEY.test(kept.publicKey) || typeof kept.createdAt !== "string" || !(key instanceof CryptoKey)) return undefined;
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
    const db = await openDatabase(name);
    try {
      const before = await settled(db.transaction(KEYS, "readonly").objectStore(KEYS).get(RECORD)) as unknown;
      const found = await usable(before);
      if (found) return new BrowserDevice(found.publicKey, found.privateKey, found.createdAt, false, name);
      let pair: CryptoKeyPair;
      try { pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as CryptoKeyPair; }
      catch (error) {
        if (await ed25519Supported()) throw error;
        throw new Ed25519Unsupported({ cause: error });
      }
      const made: Kept = { version: 1, publicKey: base64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), privateKey: pair.privateKey, createdAt: new Date().toISOString() };
      const transaction = db.transaction(KEYS, "readwrite");
      const store = transaction.objectStore(KEYS);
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

  prover(): DeviceProver {
    return keyProver(this.publicKey, this.signingKey);
  }

  prove(challenge: ConnectionChallenge): Promise<ConnectionProof> {
    return this.prover().prove(challenge);
  }

  async forget(): Promise<void> {
    const db = await openDatabase(this.name);
    try {
      const transaction = db.transaction(KEYS, "readwrite");
      const done = finished(transaction);
      transaction.objectStore(KEYS).delete(RECORD);
      await done;
    } finally {
      db.close();
    }
  }
}
