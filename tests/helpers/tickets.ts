import { sha256 } from "../../packages/shared/src/crypto.js";
import type { RunnerAction, RunnerTicket } from "../../packages/shared/src/types.js";
import { RunnerError } from "../../apps/runner/src/protocol.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function decodeBase64url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid encoding");
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)), (char) => char.charCodeAt(0));
  if (base64url(bytes) !== value) throw new Error("Noncanonical encoding");
  return bytes;
}

async function signingKey(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error("Signing secret must contain at least 32 characters");
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signToken<T extends object>(payload: T, secret: string): Promise<string> {
  const header = base64url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = base64url(encoder.encode(JSON.stringify(payload)));
  const message = `${header}.${body}`;
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await signingKey(secret), encoder.encode(message)));
  return `${message}.${base64url(signature)}`;
}

export async function verifyToken<T>(token: string, secret: string): Promise<T | null> {
  try {
    if (token.length > 24_000 || secret.length < 32) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [headerPart, payloadPart, signaturePart] = parts;
    const header = JSON.parse(decoder.decode(decodeBase64url(headerPart)));
    if (header.alg !== "HS256" || header.typ !== "JWT") return null;
    const valid = await crypto.subtle.verify("HMAC", await signingKey(secret), decodeBase64url(signaturePart), encoder.encode(`${headerPart}.${payloadPart}`));
    if (!valid) return null;
    const payload: unknown = JSON.parse(decoder.decode(decodeBase64url(payloadPart)));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    const claims = payload as Record<string, unknown>;
    const now = Math.floor(Date.now() / 1000);
    if (typeof claims.exp !== "number" || !Number.isSafeInteger(claims.exp) || claims.exp <= now) return null;
    if (claims.iat !== undefined && (typeof claims.iat !== "number" || !Number.isSafeInteger(claims.iat) || claims.iat > now + 5)) return null;
    return payload as T;
  } catch {
    return null;
  }
}

export async function verifyRunnerTicket(token: string, secret: string, action: RunnerAction, sessionId: string, body: string, now = Date.now()): Promise<RunnerTicket> {
  const ticket = await verifyToken<RunnerTicket>(token, secret);
  if (!ticket || ticket.aud !== "runner" || ticket.action !== action || ticket.sessionId !== sessionId || ticket.bodyHash !== await sha256(body)
    || !Number.isSafeInteger(ticket.exp) || ticket.exp * 1000 <= now || !Number.isSafeInteger(ticket.iat) || ticket.iat * 1000 > now + 5000
    || ticket.exp <= ticket.iat || ticket.exp - ticket.iat > 60 || !Number.isSafeInteger(ticket.policyVersion)
    || typeof ticket.ownerId !== "string" || !ticket.ownerId || typeof ticket.actorId !== "string" || !ticket.actorId
    || typeof ticket.jti !== "string" || !ticket.jti) throw new RunnerError(401, "Ticket scope or expiry mismatch");
  return ticket;
}
