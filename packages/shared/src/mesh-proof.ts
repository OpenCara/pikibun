import { base64url, canonicalJson, fromBase64url, IDENTITY_KEY } from "./identity.js";

const NONCE = /^[A-Za-z0-9_-]{22,64}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const PREFIX = "pikibun connection v1\n";
const encoder = new TextEncoder();

export const connectionProofLimits = {
  seconds: 15 * 60,
  challengeSeconds: 60,
  renewSeconds: 10 * 60,
  nonceBytes: 16,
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

function text(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

export const proofNonce = (value: unknown): value is string => text(value, NONCE);
export const proofSignature = (value: unknown): value is string => text(value, SIGNATURE);

export function newProofNonce(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(new ArrayBuffer(connectionProofLimits.nonceBytes))));
}

export function connectionStatement(device: string, challenge: ConnectionChallenge): Uint8Array<ArrayBuffer> {
  const { connection, host, nonce } = challenge;
  if (!text(device, IDENTITY_KEY) || !text(connection, IDENTITY_KEY) || !text(host, IDENTITY_KEY) || !text(nonce, NONCE)) throw new Error("Invalid connection statement");
  if (Object.keys(challenge).some(key => key !== "connection" && key !== "host" && key !== "nonce")) throw new Error("Invalid connection statement");
  const encoded = encoder.encode(`${PREFIX}${canonicalJson({ connection, device, host, nonce })}`);
  const bytes = new Uint8Array(new ArrayBuffer(encoded.length));
  bytes.set(encoded);
  return bytes;
}

export async function verifyConnectionProof(proof: unknown, challenge: ConnectionChallenge): Promise<string | undefined> {
  if (!proof || typeof proof !== "object" || Array.isArray(proof)) return undefined;
  const { device, signature, ...more } = proof as Record<string, unknown>;
  if (Object.keys(more).length || !text(device, IDENTITY_KEY) || !text(signature, SIGNATURE)) return undefined;
  try {
    const key = await crypto.subtle.importKey("raw", fromBase64url(device), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, fromBase64url(signature), connectionStatement(device, challenge)) ? device : undefined;
  } catch {
    return undefined;
  }
}

export async function signConnectionProof(device: string, sign: (message: Uint8Array) => Promise<Uint8Array>, challenge: ConnectionChallenge): Promise<ConnectionProof> {
  return { device, signature: base64url(await sign(connectionStatement(device, challenge))) };
}
