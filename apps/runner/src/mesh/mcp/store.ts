import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readdir, unlink } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import {
  MCP_HOST_CALLBACK_PORT, MCP_HOST_CLIENT_ID, remoteMcpHeaders, remoteMcpLimits, remoteMcpSignInHeaders, remoteMcpToolKey, remoteMcpToolList, remoteMcpUrl,
  type RemoteMcpSignIn, type RemoteMcpTool, type RemoteMcpToolsLeftOut, type RemoteMcpTransport,
} from "../../../../../packages/shared/src/remote-mcp.js";
import { mcpPrefix } from "../../../../../packages/shared/src/mesh-offers.js";
import { StateSeal } from "../sealed.js";
import { RunnerError } from "../../protocol.js";
import { callRemoteMcpTool, discoverRemoteMcpTools, RemoteMcpError, RemoteMcpUnauthorized, type RemoteMcpCallResult } from "./client.js";
import { authorizationUrl, discoverOAuth, httpsUrl, metadataClient, oauthSecret, registerClient, tokenRequest, type McpOAuthClient, type McpOAuthSecret } from "./oauth.js";
import { publicHttpsTransport, RemoteMcpRefused } from "./transport.js";

const DIRECTORY = "mcp";
const ID = /^[0-9a-f]{16}$/;
const NAME = /^[^\x00-\x1f\x7f]{1,64}$/;
const FILE_BYTES = 4 * 1024 * 1024;
const SIGN_IN_MS = 10 * 60_000;
const RENEW_BEFORE_MS = 60_000;
const CALLBACK = "/callback";

export interface McpConnection {
  id: string;
  name: string;
  url: string;
  headers?: Record<string, string>;
  oauth?: McpOAuthSecret;
  readOnlyTools: string[];
  ownSessions?: true;
  tools: RemoteMcpTool[];
  leftOut?: RemoteMcpToolsLeftOut;
  discoveredAt?: string;
  error?: string;
  createdAt: string;
}

export interface McpSummary {
  id: string;
  name: string;
  url: string;
  signIn: "none" | "token" | "header" | "oauth";
  headerNames: string[];
  tools: { name: string; description: string; readOnly: boolean }[];
  ownSessions: boolean;
  discoveredAt?: string;
  error?: string;
  createdAt: string;
}

export function mcpSummary(connection: McpConnection): McpSummary {
  const headerNames = Object.keys(connection.headers ?? {});
  return {
    id: connection.id, name: connection.name, url: connection.url,
    signIn: connection.oauth ? "oauth" : !headerNames.length ? "none" : headerNames.some(name => name.toLowerCase() === "authorization") ? "token" : "header", headerNames,
    tools: connection.tools.map(tool => ({ name: tool.name, description: tool.description.slice(0, 300), readOnly: connection.readOnlyTools.includes(tool.name) })),
    ownSessions: connection.ownSessions === true,
    ...(connection.discoveredAt ? { discoveredAt: connection.discoveredAt } : {}), ...(connection.error ? { error: connection.error } : {}), createdAt: connection.createdAt,
  };
}

function refusal(error: unknown, what: string): RunnerError {
  if (error instanceof RunnerError) return error;
  if (error instanceof RemoteMcpUnauthorized) return new RunnerError(409, `${what} refused the sign-in this host keeps for it (HTTP ${error.status}): sign in to it again`);
  if (error instanceof RemoteMcpError || error instanceof RemoteMcpRefused) return new RunnerError(502, `${what}: ${error.message.slice(0, 400)}`);
  return new RunnerError(502, `${what} couldn't be reached`);
}

function parsed(id: string, value: unknown): McpConnection | undefined {
  const input = value as Record<string, unknown> | null;
  if (!ID.test(id) || !input || typeof input !== "object" || Array.isArray(input) || input.version !== 1 || input.id !== id || typeof input.name !== "string" || !NAME.test(input.name)
    || typeof input.createdAt !== "string" || !Number.isFinite(Date.parse(input.createdAt))) return undefined;
  let url: string;
  let headers: Record<string, string> | undefined;
  let tools: RemoteMcpTool[];
  try {
    url = remoteMcpUrl(input.url);
    headers = input.headers === undefined ? undefined : remoteMcpHeaders(input.headers);
    tools = remoteMcpToolList(input.tools ?? []).tools;
  } catch { return undefined; }
  const oauth = input.oauth === undefined ? undefined : oauthSecret(input.oauth);
  if (input.oauth !== undefined && !oauth) return undefined;
  const readOnly = Array.isArray(input.readOnlyTools) ? input.readOnlyTools.filter((item): item is string => typeof item === "string" && item.length <= 128).slice(0, remoteMcpLimits.tools) : [];
  return {
    id, name: input.name, url, ...(headers && Object.keys(headers).length ? { headers } : {}), ...(oauth ? { oauth } : {}), readOnlyTools: readOnly, ...(input.ownSessions === true ? { ownSessions: true as const } : {}), tools,
    ...(typeof input.discoveredAt === "string" ? { discoveredAt: input.discoveredAt } : {}), ...(typeof input.error === "string" ? { error: input.error.slice(0, 500) } : {}), createdAt: input.createdAt,
  };
}

function requireUsable(server: Pick<McpConnection, "id" | "name">, kept: readonly McpConnection[]): void {
  const prefix = mcpPrefix(server.name);
  if (!prefix) throw new RunnerError(400, "That MCP server's name has no letter to name its tools by: keep it under another name");
  const used = kept.filter(item => item.ownSessions && item.id !== server.id);
  const taken = used.find(item => mcpPrefix(item.name) === prefix);
  if (taken) throw new RunnerError(409, `Your sessions use ${taken.name}, whose tools start with ${prefix}_ already: keep this one under another name`);
  if (used.length >= remoteMcpLimits.servers) throw new RunnerError(409, `Your own sessions use at most ${remoteMcpLimits.servers} MCP servers: stop using another one first`);
}

interface Pending { client: McpOAuthClient; state: string; verifier: string; expires: number; server: Server; fixedPort: boolean }

export interface HostMcpOptions { clientId?: string; callbackPort?: number }

function clientIdOf(given: string | undefined): string {
  const configured = given ?? process.env.PIKIBUN_MCP_CLIENT_ID;
  return configured && httpsUrl(configured) ? configured : MCP_HOST_CLIENT_ID;
}

export class HostMcp {
  readonly #folder: string;
  readonly #pending = new Map<string, Pending>();
  readonly #renewing = new Map<string, Promise<McpConnection>>();
  #turn: Promise<unknown> = Promise.resolve();
  readonly #seal: StateSeal;

  readonly #clientId: string;
  readonly #callbackPort: number;

  constructor(directory: string, private readonly now: () => number, private readonly transport: RemoteMcpTransport = publicHttpsTransport(), options: HostMcpOptions = {}) {
    this.#folder = join(directory, DIRECTORY);
    this.#seal = StateSeal.for(dirname(directory));
    this.#clientId = clientIdOf(options.clientId);
    this.#callbackPort = options.callbackPort ?? MCP_HOST_CALLBACK_PORT;
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(work, work);
    this.#turn = done.catch(() => {});
    return done;
  }

  async list(): Promise<McpConnection[]> {
    let names: string[];
    try { names = await readdir(this.#folder); } catch { return []; }
    const found: McpConnection[] = [];
    for (const name of names.sort()) {
      const id = /^([0-9a-f]{16})\.json$/.exec(name)?.[1];
      const connection = id ? await this.get(id) : undefined;
      if (connection) found.push(connection);
    }
    return found.sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : left.id < right.id ? -1 : 1)).slice(0, remoteMcpLimits.connections);
  }

  async get(id: string): Promise<McpConnection | undefined> {
    if (!ID.test(id)) return undefined;
    try {
      const path = join(this.#folder, `${id}.json`);
      const found = await lstat(path);
      if (!found.isFile() || found.size > FILE_BYTES) return undefined;
      return parsed(id, JSON.parse(await this.#seal.read(path)));
    } catch {
      return undefined;
    }
  }

  async #save(connection: McpConnection): Promise<McpConnection> {
    await mkdir(this.#folder, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(this.#folder, 0o700);
    await this.#seal.write(join(this.#folder, `${connection.id}.json`), `${JSON.stringify({ version: 1, ...connection })}\n`, "replace");
    return connection;
  }

  async #named(id: string): Promise<McpConnection> {
    const connection = await this.get(id);
    if (!connection) throw new RunnerError(404, "This host keeps no MCP server with that ID");
    return connection;
  }

  add(input: { name?: unknown; url?: unknown; signIn?: unknown; readOnlyTools?: unknown; ownSessions?: unknown }): Promise<McpConnection> {
    return this.#serial(async () => {
      if (typeof input.name !== "string" || !NAME.test(input.name.trim()) || !input.name.trim()) throw new RunnerError(400, "An MCP server is kept under a name of one line, at most 64 characters");
      let url: string;
      let headers: Record<string, string>;
      try {
        url = remoteMcpUrl(input.url);
        headers = input.signIn === undefined ? {} : remoteMcpSignInHeaders(input.signIn as RemoteMcpSignIn);
      } catch (error) { throw new RunnerError(400, error instanceof Error ? error.message : "That isn't an MCP server's address and sign-in"); }
      const before = await this.list();
      const name = input.name.trim();
      if (before.some(item => item.name.toLowerCase() === name.toLowerCase())) throw new RunnerError(409, "This host keeps an MCP server under that name already");
      if (before.length >= remoteMcpLimits.connections) throw new RunnerError(409, `A host keeps at most ${remoteMcpLimits.connections} MCP servers`);
      const readOnly = Array.isArray(input.readOnlyTools) ? input.readOnlyTools.filter((item): item is string => typeof item === "string") : [];
      const id = randomBytes(8).toString("hex");
      if (input.ownSessions === true) requireUsable({ id, name }, before);
      const connection: McpConnection = { id, name, url, ...(Object.keys(headers).length ? { headers } : {}), readOnlyTools: readOnly, ...(input.ownSessions === true ? { ownSessions: true as const } : {}), tools: [], createdAt: new Date(this.now()).toISOString() };
      await this.#save(connection);
      const oauth = (input.signIn as { method?: unknown } | undefined)?.method === "oauth";
      return oauth ? connection : this.#discovered(connection);
    });
  }

  remove(id: string): Promise<boolean> {
    return this.#serial(async () => {
      if (!await this.get(id)) return false;
      await this.#forget(id);
      await unlink(join(this.#folder, `${id}.json`)).catch(() => {});
      return true;
    });
  }

  readOnly(id: string, tools: unknown): Promise<McpConnection> {
    return this.#serial(async () => {
      const connection = await this.#named(id);
      if (!Array.isArray(tools) || tools.some(item => typeof item !== "string")) throw new RunnerError(400, "Name the tools that only read");
      const known = new Set(connection.tools.map(tool => tool.name));
      const unknown = (tools as string[]).find(name => !known.has(name));
      if (unknown !== undefined) throw new RunnerError(400, `${connection.name} has no tool named ${unknown.slice(0, 64)}`);
      return this.#save({ ...connection, readOnlyTools: [...new Set(tools as string[])] });
    });
  }

  use(id: string, on: unknown): Promise<McpConnection> {
    return this.#serial(async () => {
      const { ownSessions: _used, ...rest } = await this.#named(id);
      if (typeof on !== "boolean") throw new RunnerError(400, "Say whether your own sessions use that MCP server");
      if (on) requireUsable(rest, await this.list());
      return this.#save({ ...rest, ...(on ? { ownSessions: true as const } : {}) });
    });
  }

  async #renewed(connection: McpConnection, force = false): Promise<McpConnection> {
    const oauth = connection.oauth;
    if (!oauth?.refreshToken || (!force && (oauth.expiresAt === undefined || oauth.expiresAt - this.now() > RENEW_BEFORE_MS))) return connection;
    const running = this.#renewing.get(connection.id);
    if (running) return running;
    const renewing = (async () => {
      const fresh = this.#clocked(await tokenRequest(this.transport, oauth.client, { grant_type: "refresh_token", refresh_token: oauth.refreshToken! }, oauth));
      const { error: _error, ...rest } = connection;
      return this.#save({ ...rest, oauth: fresh });
    })().finally(() => { this.#renewing.delete(connection.id); });
    this.#renewing.set(connection.id, renewing);
    return renewing;
  }

  #clocked(secret: McpOAuthSecret): McpOAuthSecret {
    return secret.expiresAt === undefined ? secret : { ...secret, expiresAt: Math.round(this.now() + (secret.expiresAt - Date.now())) };
  }

  #headers(connection: McpConnection): Record<string, string> {
    return { ...connection.headers, ...(connection.oauth ? { Authorization: `Bearer ${connection.oauth.accessToken}` } : {}) };
  }

  async #with<T>(given: McpConnection, work: (connection: McpConnection) => Promise<T>): Promise<T> {
    const connection = await this.#renewed(given);
    try { return await work(connection); }
    catch (error) {
      if (!(error instanceof RemoteMcpUnauthorized) || !connection.oauth?.refreshToken) throw error;
      return work(await this.#renewed(connection, true));
    }
  }

  async #discovered(given: McpConnection): Promise<McpConnection> {
    const at = new Date(this.now()).toISOString();
    try {
      const found = await this.#with(given, connection => discoverRemoteMcpTools(this.transport, connection.url, this.#headers(connection)));
      const now = await this.get(given.id) ?? given;
      const { error: _error, leftOut: _left, ...rest } = now;
      const names = new Set(found.tools.map(tool => tool.name));
      return await this.#save({ ...rest, tools: found.tools, readOnlyTools: now.readOnlyTools.filter(name => names.has(name)),
        ...(found.leftOut.overLimit || found.leftOut.unusable ? { leftOut: found.leftOut } : {}), discoveredAt: at });
    } catch (error) {
      const now = await this.get(given.id) ?? given;
      return this.#save({ ...now, error: refusal(error, now.name).message });
    }
  }

  discover(id: string): Promise<McpConnection> {
    return this.#serial(async () => this.#discovered(await this.#named(id)));
  }

  async call(id: string, key: string, args: Record<string, unknown>): Promise<RemoteMcpCallResult> {
    const connection = await this.#named(id);
    const tool = connection.tools.find(item => remoteMcpToolKey(item.name) === key);
    if (!tool) throw new RunnerError(404, `${connection.name} has no such tool any more. Nothing ran`);
    try { return await this.#with(connection, fresh => callRemoteMcpTool(this.transport, fresh.url, this.#headers(fresh), tool, args)); }
    catch (error) { throw refusal(error, connection.name); }
  }

  async #forget(id: string, answering = false): Promise<void> {
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    if (answering) {
      pending.server.close();
      setTimeout(() => pending.server.closeAllConnections(), 2_000).unref();
      return;
    }
    await new Promise<void>(resolve => { pending.server.close(() => resolve()); pending.server.closeAllConnections(); });
  }

  async signIn(id: string): Promise<{ url: string; redirect: string; expiresAt: string }> {
    const connection = await this.#named(id);
    await this.#forget(id);
    let listening: Server | undefined;
    try {
      const found = await discoverOAuth(this.transport, connection.url);
      const server = createServer((request, response) => {
        const asked = new URL(request.url ?? "/", "http://127.0.0.1");
        if (request.method !== "GET" || asked.pathname !== CALLBACK) { response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found\n"); return; }
        const plain = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", connection: "close" };
        void this.finishSignIn(id, asked.href).then(
          () => { response.writeHead(200, plain).end(`Signed in to ${connection.name}. Close this page and go back to Pikibun.\n`); },
          (error: unknown) => { response.writeHead(400, plain).end(`${error instanceof Error ? error.message : "The sign-in failed"}.\n`); });
      });
      listening = server;
      const fixedPort = !found.registrationEndpoint && found.clientIdMetadata === true;
      if (fixedPort) for (const [other, waiting] of this.#pending) if (waiting.fixedPort) await this.#forget(other);
      await new Promise<void>((resolve, reject) => {
        server.once("error", error => reject((error as NodeJS.ErrnoException).code === "EADDRINUSE"
          ? new RunnerError(409, `${connection.name} signs in at a fixed address on this computer, 127.0.0.1:${this.#callbackPort}, and another program is listening there: close it, or finish another host's sign-in on this computer first`)
          : error));
        server.listen(fixedPort ? this.#callbackPort : 0, "127.0.0.1", () => resolve());
      });
      const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}${CALLBACK}`;
      const client = fixedPort ? metadataClient(found, this.#clientId, redirect) : await registerClient(this.transport, found, redirect);
      const pending: Pending = { client, state: randomBytes(24).toString("base64url"), verifier: randomBytes(48).toString("base64url"), expires: this.now() + SIGN_IN_MS, server, fixedPort };
      this.#pending.set(id, pending);
      const timer = setTimeout(() => { if (this.#pending.get(id) === pending) void this.#forget(id); }, SIGN_IN_MS);
      timer.unref();
      server.unref();
      return { url: authorizationUrl(client, pending.state, pending.verifier), redirect, expiresAt: new Date(pending.expires).toISOString() };
    } catch (error) {
      listening?.close();
      throw refusal(error, connection.name);
    }
  }

  async finishSignIn(id: string, address: unknown): Promise<McpConnection> {
    const pending = this.#pending.get(id);
    if (!pending || pending.expires <= this.now()) throw new RunnerError(409, "No sign-in to that MCP server is under way on this host, or it waited longer than ten minutes: start it again");
    let asked: URL;
    try { asked = new URL(String(address)); } catch { throw new RunnerError(400, "Paste the whole address the page went to after you signed in: it starts with http://127.0.0.1"); }
    const refused = asked.searchParams.get("error");
    if (refused) throw new RunnerError(403, `The page you signed in on refused the sign-in (${refused.replace(/[^\x21-\x7e]/g, "").slice(0, 64)})`);
    const code = asked.searchParams.get("code");
    if (asked.pathname !== CALLBACK || !code || code.length > 4096 || asked.searchParams.get("state") !== pending.state) throw new RunnerError(400, "That address isn't the one this sign-in ends at");
    const connection = await this.#named(id);
    let secret: McpOAuthSecret;
    try { secret = this.#clocked(await tokenRequest(this.transport, pending.client, { grant_type: "authorization_code", code, redirect_uri: pending.client.redirectUri, code_verifier: pending.verifier })); }
    catch (error) { throw refusal(error, connection.name); }
    await this.#forget(id, true);
    const { headers: _headers, error: _error, ...rest } = connection;
    return this.#serial(async () => this.#discovered(await this.#save({ ...rest, oauth: secret })));
  }

  async close(): Promise<void> {
    for (const id of [...this.#pending.keys()]) await this.#forget(id);
  }
}
