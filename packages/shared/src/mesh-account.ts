import { sha256 } from "./crypto.js";
import { checkBackup } from "./mesh-backup.js";
import { MeshError } from "./mesh-endpoint.js";
import { randomToken } from "./mesh-keys.js";

export const ACCOUNT_CODE_LINK = "pikibun://auth/code";
export const ACCOUNT_FILE = "account.json";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const NAME = /^[^\x00-\x1f\x7f]{1,100}$/;

export type AccountFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface AccountSession {
  origin: string;
  token: string;
  expiresAt: string;
  user: { id: string; username?: string; displayName?: string };
}

export interface AccountBackup {
  sealed: string;
  size: number;
  savedAt: string;
}

export interface GithubSignIn {
  url: string;
  verifier: string;
}

export function parseAccountSession(text: string | undefined): AccountSession | undefined {
  try {
    const value = JSON.parse(text ?? "null") as ({ version?: unknown } & Partial<AccountSession>) | null;
    if (value?.version !== 1 || typeof value.origin !== "string" || typeof value.token !== "string" || !TOKEN.test(value.token) || typeof value.expiresAt !== "string"
      || !value.user || typeof value.user !== "object" || typeof value.user.id !== "string") return undefined;
    return { origin: accountOrigin(value.origin), token: value.token, expiresAt: value.expiresAt, user: value.user };
  } catch {
    return undefined;
  }
}

export function accountSessionText(session: AccountSession): string {
  return JSON.stringify({ version: 1, ...session });
}

export function accountOrigin(text: string): string {
  let url: URL;
  try { url = new URL(text.includes("://") ? text : `https://${text}`); }
  catch { throw new MeshError(400, "That isn't an account service's address: give it as https://pikibun.example.com"); }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) {
    throw new MeshError(400, "An account service is reached over https://, or http:// on this computer alone");
  }
  return url.origin;
}

export function accountCodeLink(text: string): { origin: string; code: string } | undefined {
  try {
    const url = new URL(text.trim());
    if (`${url.protocol}//${url.host}${url.pathname}` !== ACCOUNT_CODE_LINK) return undefined;
    const server = url.searchParams.get("server");
    const code = url.searchParams.get("code");
    return server && code && TOKEN.test(code) ? { origin: accountOrigin(server), code } : undefined;
  } catch {
    return undefined;
  }
}

export class AccountRefused extends MeshError {
  constructor(status: number, message: string, readonly code: string | undefined) { super(status, message); }
}

const noBackup = (error: unknown): boolean => error instanceof AccountRefused && error.status === 404 && error.code === "no_backup";

async function answer<T>(response: Response): Promise<T> {
  const text = await response.text();
  let value: unknown;
  try { value = JSON.parse(text); } catch { value = undefined; }
  if (!response.ok) {
    const said = value && typeof value === "object" ? value as { error?: unknown; code?: unknown } : {};
    throw new AccountRefused(response.status, typeof said.error === "string" ? said.error.replace(/\.$/, "") : `The account service answered ${response.status}`,
      typeof said.code === "string" ? said.code : undefined);
  }
  if (value === undefined) throw new MeshError(502, "The account service's answer isn't JSON");
  return value as T;
}

async function ask<T>(fetcher: AccountFetch, url: string, init: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetcher(url, { ...init, redirect: "error" }); }
  catch { throw new MeshError(503, `The account service at ${new URL(url).origin} couldn't be reached`); }
  return answer<T>(response);
}

function deviceName(name: string): string {
  const clean = name.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 100);
  return NAME.test(clean) ? clean : "Pikibun";
}

function session(origin: string, value: { token?: unknown; expiresAt?: unknown; user?: unknown }): AccountSession {
  const user = value.user && typeof value.user === "object" ? value.user as Record<string, unknown> : undefined;
  if (typeof value.token !== "string" || !TOKEN.test(value.token) || typeof value.expiresAt !== "string" || !user || typeof user.id !== "string") {
    throw new MeshError(502, "The account service's answer to signing in isn't one");
  }
  return {
    origin, token: value.token, expiresAt: value.expiresAt,
    user: { id: user.id, ...(typeof user.username === "string" ? { username: user.username } : {}), ...(typeof user.displayName === "string" ? { displayName: user.displayName } : {}) },
  };
}

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export async function passwordSignIn(origin: string, username: string, password: string, name: string, fetcher: AccountFetch = fetch): Promise<AccountSession> {
  const at = accountOrigin(origin);
  return session(at, await ask(fetcher, `${at}/api/auth/native/password`, json({ username, password, deviceName: deviceName(name) })));
}

export async function codeSignIn(origin: string, code: string, name: string, fetcher: AccountFetch = fetch): Promise<AccountSession> {
  const at = accountOrigin(origin);
  if (!TOKEN.test(code)) throw new MeshError(400, "That isn't a sign-in code");
  return session(at, await ask(fetcher, `${at}/api/auth/native/code`, json({ code, deviceName: deviceName(name) })));
}

export async function githubSignInStart(origin: string): Promise<GithubSignIn> {
  const at = accountOrigin(origin);
  const verifier = randomToken(32);
  const query = new URLSearchParams({ challenge: await sha256(verifier), state: randomToken(16), callback: "page" });
  return { url: `${at}/api/auth/native/start?${query.toString()}`, verifier };
}

export async function githubSignInFinish(origin: string, code: string, verifier: string, name: string, fetcher: AccountFetch = fetch): Promise<AccountSession> {
  const at = accountOrigin(origin);
  const typed = code.trim();
  if (!TOKEN.test(typed)) throw new MeshError(400, "That isn't the code the sign-in page shows");
  return session(at, await ask(fetcher, `${at}/api/auth/native/token`, json({ code: typed, verifier, deviceName: deviceName(name) })));
}

export class AccountBackups {
  constructor(readonly session: AccountSession, private readonly fetcher: AccountFetch = fetch) {}

  #headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `Bearer ${this.session.token}`, ...extra };
  }

  async get(): Promise<AccountBackup | undefined> {
    try {
      const found = await ask<AccountBackup>(this.fetcher, `${this.session.origin}/api/me/backup`, { method: "GET", headers: this.#headers() });
      if (typeof found.sealed !== "string" || typeof found.savedAt !== "string") throw new MeshError(502, "The account service's backup isn't one");
      checkBackup(found.sealed);
      return { sealed: found.sealed, size: Number(found.size), savedAt: found.savedAt };
    } catch (error) {
      if (noBackup(error)) return undefined;
      throw error;
    }
  }

  async summary(): Promise<{ size: number; savedAt: string } | undefined> {
    try {
      const found = await ask<{ size?: unknown; savedAt?: unknown }>(this.fetcher, `${this.session.origin}/api/me/backup/summary`, { method: "GET", headers: this.#headers() });
      if (typeof found.savedAt !== "string" || typeof found.size !== "number") throw new MeshError(502, "The account service's answer about its backup isn't one");
      return { size: found.size, savedAt: found.savedAt };
    } catch (error) {
      if (noBackup(error)) return undefined;
      if (error instanceof AccountRefused && error.status === 404) {
        const kept = await this.get();
        return kept && { size: kept.size, savedAt: kept.savedAt };
      }
      throw error;
    }
  }

  async save(sealed: string): Promise<{ size: number; savedAt: string }> {
    checkBackup(sealed);
    return ask(this.fetcher, `${this.session.origin}/api/me/backup`, { method: "PUT", headers: this.#headers({ "Content-Type": "application/json" }), body: JSON.stringify({ sealed }) });
  }

  async remove(): Promise<boolean> {
    try {
      await ask(this.fetcher, `${this.session.origin}/api/me/backup`, { method: "DELETE", headers: this.#headers() });
      return true;
    } catch (error) {
      if (noBackup(error)) return false;
      throw error;
    }
  }

  async signOut(): Promise<void> {
    await ask(this.fetcher, `${this.session.origin}/api/auth/logout`, { method: "POST", headers: this.#headers() }).catch(error => {
      if (!(error instanceof MeshError) || error.status !== 401) throw error;
    });
  }

  async who(): Promise<AccountSession["user"]> {
    const found = await ask<{ user?: Record<string, unknown> }>(this.fetcher, `${this.session.origin}/api/me`, { method: "GET", headers: this.#headers() });
    return session(this.session.origin, { token: this.session.token, expiresAt: this.session.expiresAt, user: found.user }).user;
  }
}
