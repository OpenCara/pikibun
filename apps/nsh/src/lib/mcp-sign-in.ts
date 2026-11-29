import { Storage } from "nsh";

const KEY = "pikibun.mcpSignIn";
const TTL_MS = 10 * 60 * 1000;

export type McpSignInKind = "server" | "connection";

export interface McpSignInReturn { id: string; offer: boolean }

export const signInRefused = (error: string | undefined): boolean => !!error && /\(HTTP 40[13]\)/.test(error);

export const signInFailedError = (error: string | undefined): boolean => !!error?.startsWith("Signing in failed");

export async function rememberMcpSignIn(kind: McpSignInKind, id: string, offer = false): Promise<void> {
  try { await Storage.setItem(KEY, JSON.stringify({ kind, id, at: Date.now(), ...(offer ? { offer: true } : {}) })); } catch { }
}

export async function takeMcpSignIn(kind: McpSignInKind): Promise<McpSignInReturn | null> {
  try {
    const raw = await Storage.getItem(KEY);
    if (raw === null) return null;
    const { kind: saved, id, at, offer } = JSON.parse(raw) as { kind?: unknown; id?: unknown; at?: unknown; offer?: unknown };
    if (saved !== kind) return null;
    await Storage.removeItem(KEY);
    return typeof id === "string" && typeof at === "number" && Date.now() - at < TTL_MS ? { id, offer: offer === true } : null;
  } catch {
    return null;
  }
}
