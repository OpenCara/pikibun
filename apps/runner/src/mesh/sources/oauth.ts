import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { documentKindNames } from "../../../../../packages/shared/src/sources.js";
import { MCP_HOST_CALLBACK_PORT } from "../../../../../packages/shared/src/remote-mcp.js";
import {
  SOURCE_CALLBACK_PATH, hostOAuthClient, hostOAuthProviders, oauthClientEnv, signInAuthorization, type HostOAuthClient, type HostOAuthKind,
} from "../../../../../packages/shared/src/source-oauth.js";
import { RunnerError } from "../../protocol.js";
import { accountRejected, clean, json, rateLimited, upstream } from "./document-http.js";
import { fail } from "./fail.js";

const SIGN_IN_MS = 10 * 60_000;
const REFRESH_EARLY_MS = 60_000;

type Json = Record<string, unknown>;

export interface SourceOAuthSecret { mode: "oauth"; accessToken: string; refreshToken?: string; expiresAt?: number }

interface Pending { kind: HostOAuthKind; client: HostOAuthClient; redirect: string; state: string; verifier: string; expires: number; server: Server }

export interface SourceOAuthOptions { env?: Record<string, string | undefined>; callbackPort?: number }

async function tokenAnswer(name: string, answer: Awaited<ReturnType<typeof upstream>>): Promise<Json> {
  if (answer.status === 429) rateLimited(name);
  if (answer.status === 400 || answer.status === 401 || answer.status === 403) accountRejected(name);
  if (answer.status !== 200) fail(502, "source_unavailable", `${name} could not complete the sign-in. Try again later.`);
  return json(name, answer);
}

async function bearerJson(name: string, url: string, token: string, init: RequestInit = {}): Promise<Json> {
  const answer = await upstream(name, url, { ...init, headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(init.headers ?? {}) } }, 256 * 1024);
  if (answer.status === 401) accountRejected(name);
  if (answer.status !== 200) fail(502, "source_unavailable", `${name} could not complete the sign-in. Try again later.`);
  return json(name, answer);
}

async function accountName(kind: HostOAuthKind, secret: SourceOAuthSecret, tokens: Json): Promise<string> {
  if (kind === "notion") return clean(tokens.workspace_name) || "Notion";
  if (kind === "google-drive") return clean(((await bearerJson("Google Drive", "https://www.googleapis.com/drive/v3/about?fields=user", secret.accessToken)).user as Json | undefined)?.emailAddress) || "Google Drive";
  if (kind === "dropbox") {
    const account = await bearerJson("Dropbox", "https://api.dropboxapi.com/2/users/get_current_account", secret.accessToken, { method: "POST" });
    return clean(account.email) || clean((account.name as Json | undefined)?.display_name) || "Dropbox";
  }
  const me = await bearerJson("Microsoft", "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", secret.accessToken);
  return clean(me.mail) || clean(me.userPrincipalName) || "Microsoft";
}

export function sourceOAuthSecret(tokens: Json, now: number, previous?: SourceOAuthSecret): SourceOAuthSecret {
  if (typeof tokens.access_token !== "string" || !tokens.access_token) fail(502, "invalid_source_response", "The provider returned no access token.");
  const lifetime = typeof tokens.expires_in === "number" ? tokens.expires_in : typeof tokens.expires_in === "string" ? Number(tokens.expires_in) : NaN;
  const refreshToken = typeof tokens.refresh_token === "string" && tokens.refresh_token ? tokens.refresh_token : previous?.refreshToken;
  return { mode: "oauth", accessToken: tokens.access_token, ...(refreshToken ? { refreshToken } : {}), ...(Number.isFinite(lifetime) && lifetime > 0 ? { expiresAt: now + lifetime * 1000 } : {}) };
}

export function keptOAuthSecret(text: string): SourceOAuthSecret | undefined {
  try {
    const value = JSON.parse(text) as Partial<SourceOAuthSecret>;
    if (value.mode !== "oauth" || typeof value.accessToken !== "string" || !value.accessToken) return undefined;
    return { mode: "oauth", accessToken: value.accessToken, ...(typeof value.refreshToken === "string" ? { refreshToken: value.refreshToken } : {}), ...(typeof value.expiresAt === "number" ? { expiresAt: value.expiresAt } : {}) };
  } catch {
    return undefined;
  }
}

export class SourceOAuth {
  readonly #env: Record<string, string | undefined>;
  readonly #port: number;
  #pending: Pending | undefined;

  constructor(private readonly now: () => number, options: SourceOAuthOptions = {}) {
    this.#env = options.env ?? process.env;
    this.#port = options.callbackPort ?? MCP_HOST_CALLBACK_PORT;
  }

  offered(): HostOAuthKind[] {
    return (Object.keys(hostOAuthProviders) as HostOAuthKind[]).filter(kind => hostOAuthClient(kind, this.#env));
  }

  #client(kind: HostOAuthKind): HostOAuthClient {
    const client = hostOAuthClient(kind, this.#env);
    if (!client) {
      const names = oauthClientEnv(kind);
      throw new RunnerError(409, `This host has no ${documentKindNames[kind]} sign-in: this build of Pikibun carries no client for it, and the host's person set none (${names.id}${hostOAuthProviders[kind].needsSecret ? ` and ${names.secret}` : ""}, from ${hostOAuthProviders[kind].register})`);
    }
    return client;
  }

  async #token(kind: HostOAuthKind, client: HostOAuthClient, asked: Record<string, string>): Promise<Json> {
    const provider = hostOAuthProviders[kind];
    const grant = { ...asked, ...provider.tokenParams };
    const name = documentKindNames[kind];
    if (provider.tokenAuth === "basic") {
      return tokenAnswer(name, await upstream(name, provider.token, {
        method: "POST",
        headers: { Authorization: `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret ?? ""}`).toString("base64")}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(grant),
      }, 64 * 1024));
    }
    return tokenAnswer(name, await upstream(name, provider.token, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ ...grant, client_id: client.clientId, ...(client.clientSecret ? { client_secret: client.clientSecret } : {}) }).toString(),
    }, 64 * 1024));
  }

  async refreshed(kind: HostOAuthKind, secret: SourceOAuthSecret): Promise<SourceOAuthSecret | null> {
    if (!secret.expiresAt || secret.expiresAt > this.now() + REFRESH_EARLY_MS) return null;
    const client = hostOAuthClient(kind, this.#env);
    if (!secret.refreshToken || !client) accountRejected(documentKindNames[kind]);
    return sourceOAuthSecret(await this.#token(kind, client, { grant_type: "refresh_token", refresh_token: secret.refreshToken }), this.now(), secret);
  }

  async #close(): Promise<void> {
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending) await new Promise<void>(resolve => { pending.server.close(() => resolve()); pending.server.closeAllConnections(); });
  }

  async start(kind: HostOAuthKind, finished: (kind: HostOAuthKind, secret: SourceOAuthSecret, name: string) => Promise<unknown>): Promise<{ url: string; redirect: string; expiresAt: string }> {
    const client = this.#client(kind);
    await this.#close();
    const server = createServer((request, response) => {
      const asked = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method !== "GET" || asked.pathname !== SOURCE_CALLBACK_PATH) { response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found\n"); return; }
      const plain = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", connection: "close" };
      void this.finish(asked.href, finished).then(
        () => { response.writeHead(200, plain).end(`Signed in to ${documentKindNames[kind]}. Close this page and go back to Pikibun.\n`); },
        (error: unknown) => { response.writeHead(400, plain).end(`${error instanceof Error ? error.message : "The sign-in failed"}.\n`); });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", error => reject((error as NodeJS.ErrnoException).code === "EADDRINUSE"
        ? new RunnerError(409, `${documentKindNames[kind]} signs in at a fixed address on this computer, 127.0.0.1:${this.#port}, and another program is listening there: finish the other sign-in first, or close what listens there`)
        : error));
      server.listen(this.#port, "127.0.0.1", () => resolve());
    });
    server.unref();
    const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}${SOURCE_CALLBACK_PATH}`;
    const pending: Pending = { kind, client, redirect, state: randomBytes(32).toString("base64url"), verifier: randomBytes(48).toString("base64url"), expires: this.now() + SIGN_IN_MS, server };
    this.#pending = pending;
    setTimeout(() => { if (this.#pending === pending) void this.#close(); }, SIGN_IN_MS).unref();
    const challenge = createHash("sha256").update(pending.verifier).digest("base64url");
    return { url: signInAuthorization(kind, client, redirect, pending.state, challenge), redirect, expiresAt: new Date(pending.expires).toISOString() };
  }

  async finish(address: unknown, finished: (kind: HostOAuthKind, secret: SourceOAuthSecret, name: string) => Promise<unknown>): Promise<HostOAuthKind> {
    const pending = this.#pending;
    if (!pending || pending.expires <= this.now()) throw new RunnerError(409, "No sign-in to a document provider is under way on this host, or it waited longer than ten minutes: start it again");
    let asked: URL;
    try { asked = new URL(String(address)); } catch { throw new RunnerError(400, "Paste the whole address the page went to after you signed in: it starts with http://127.0.0.1"); }
    const refused = asked.searchParams.get("error");
    if (refused && asked.searchParams.get("state") === pending.state) {
      await this.#close();
      throw new RunnerError(403, `The page you signed in on refused the sign-in (${refused.replace(/[^\x21-\x7e]/g, "").slice(0, 64)})`);
    }
    const code = asked.searchParams.get("code");
    if (asked.pathname !== SOURCE_CALLBACK_PATH || !code || code.length > 4096 || asked.searchParams.get("state") !== pending.state) throw new RunnerError(400, "That address isn't the one this sign-in ends at");
    this.#pending = undefined;
    setTimeout(() => { pending.server.close(); pending.server.closeAllConnections(); }, 2_000).unref();
    const tokens = await this.#token(pending.kind, pending.client, { grant_type: "authorization_code", code, redirect_uri: pending.redirect, ...(hostOAuthProviders[pending.kind].pkce ? { code_verifier: pending.verifier } : {}) });
    const secret = sourceOAuthSecret(tokens, this.now());
    await finished(pending.kind, secret, (await accountName(pending.kind, secret, tokens)).slice(0, 300) || documentKindNames[pending.kind]);
    return pending.kind;
  }

  close(): Promise<void> {
    return this.#close();
  }
}
