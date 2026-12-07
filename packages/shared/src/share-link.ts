import { base64url, fromBase64url } from "./identity.js";
import { decodeMeshAddress, encodeMeshAddress, type MeshAddress } from "./mesh.js";

export const SHARE_ORIGIN = "https://pikibun.com";
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

export interface ShareToken { address: MeshAddress; session: string; secret: string }

export function encodeShareToken(token: ShareToken): string {
  return base64url(new TextEncoder().encode(JSON.stringify({ a: encodeMeshAddress(token.address), s: token.session, k: token.secret })));
}

export function decodeShareToken(text: unknown): ShareToken | null {
  if (typeof text !== "string" || text.length > 4096) return null;
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fromBase64url(text))) as { a?: unknown; s?: unknown; k?: unknown };
    const address = decodeMeshAddress(value.a);
    if (!address || typeof value.s !== "string" || !SESSION.test(value.s) || typeof value.k !== "string" || !SECRET.test(value.k)) return null;
    return { address, session: value.s, secret: value.k };
  } catch {
    return null;
  }
}

export const shareUrl = (token: ShareToken, origin: string = SHARE_ORIGIN): string => `${origin}/#/shared/${encodeShareToken(token)}`;
