import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { deviceKey } from "../apps/runner/src/mesh/device-key.js";
import { HostMesh, meshDirectory, meshLogStore } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { HostLogs } from "../apps/runner/src/mesh/logs.js";
import { HostMcp, mcpSummary } from "../apps/runner/src/mesh/mcp/store.js";
import { publicLookup, type AddressLookup } from "../apps/runner/src/mesh/mcp/transport.js";
import { createServer as listen, type Server } from "node:net";
import { admission, RunnerRuntime, type HostedSession, type SessionAuthority } from "../apps/runner/src/mesh/runtime.js";
import { MeshSessions } from "../apps/runner/src/mesh/sessions.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { RunnerError } from "../apps/runner/src/protocol.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { decodeMeshCode, meshSlowRequest, parseMeshRequest, type MeshModel, type MeshRequest, type MeshSessionRequest } from "../packages/shared/src/mesh.js";
import { MeshError, type MeshAsked } from "../packages/shared/src/mesh-endpoint.js";
import { keySigner, signingKey } from "../packages/shared/src/mesh-keys.js";
import { parseWorkspaceExtensionsAnswer } from "../packages/shared/src/host-extensions.js";
import type { Json } from "../packages/shared/src/log-rules.js";
import { mcpNoRoom, mcpOfferName, mcpOffers, mcpOfferValue, mcpPrefix, offeredMcp, workspaceMcp } from "../packages/shared/src/mesh-offers.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { peerState } from "../packages/shared/src/mesh-peers.js";
import { MCP_HOST_CALLBACK, MCP_HOST_CLIENT_ID, mcpHostClientDocument, remoteMcpToolKey, type RemoteMcpHttpRequest, type RemoteMcpHttpResponse, type RemoteMcpTransport } from "../packages/shared/src/remote-mcp.js";
import type { SessionView, WorkspaceRole } from "../packages/shared/src/types.js";
import type { WorkspaceLogState, WorkspaceOffer } from "../packages/shared/src/workspace-log.js";
import { bash, git } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 120_000 };
const sessions = { timeout: 180_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };
const MCP = "https://mcp.example.test/mcp";
const AUTH = "https://auth.example.test";

setTimeout(() => { process.stderr.write("tests/mesh-mcp.test.ts: still running after 420s\n"); process.exit(1); }, 420_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-mcp.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

interface StandIn {
  transport: RemoteMcpTransport;
  calls: { tool: string; arguments: unknown; authorization: string | undefined }[];
  asked: string[];
  tokens: Set<string>;
  header?: { name: string; value: string };
  codes: Map<string, { challenge: string; redirect: string }>;
  refreshed: number;
  expiresIn: number;
  clients: "register" | "document" | "neither";
}

function standIn(): StandIn {
  const state: StandIn = { transport: async () => ({ status: 500, headers: {}, body: "" }), calls: [], asked: [], tokens: new Set(), codes: new Map(), refreshed: 0, expiresIn: 3600, clients: "register" };
  const json = (status: number, value: unknown, headers: Record<string, string> = {}): RemoteMcpHttpResponse => ({ status, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(value) });
  state.transport = async (request: RemoteMcpHttpRequest) => {
    const url = new URL(request.url);
    const method = request.method ?? "POST";
    state.asked.push(`${method} ${url.origin}${url.pathname}`);
    const header = (name: string) => Object.entries(request.headers).find(([key]) => key.toLowerCase() === name)?.[1];
    if (url.origin === AUTH) {
      if (url.pathname === "/.well-known/oauth-authorization-server") {
        return json(200, { issuer: AUTH, authorization_endpoint: `${AUTH}/authorize`, token_endpoint: `${AUTH}/token`, code_challenge_methods_supported: ["S256"],
          ...(state.clients === "register" ? { registration_endpoint: `${AUTH}/register` } : {}),
          ...(state.clients === "document" ? { client_id_metadata_document_supported: true, token_endpoint_auth_methods_supported: ["none"] } : {}) });
      }
      if (url.pathname === "/register" && state.clients === "register") {
        const sent = JSON.parse(request.body) as { redirect_uris: string[] };
        return /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(sent.redirect_uris[0] ?? "") ? json(201, { client_id: "client-1" }) : json(400, { error: "invalid_redirect_uri" });
      }
      if (url.pathname === "/token") {
        const form = new URLSearchParams(request.body);
        if (form.get("grant_type") === "authorization_code") {
          const issued = state.codes.get(form.get("code") ?? "");
          const client = state.clients === "document" ? MCP_HOST_CLIENT_ID : "client-1";
          const proved = issued && createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === issued.challenge && form.get("redirect_uri") === issued.redirect && form.get("client_id") === client;
          if (!proved) return json(400, { error: "invalid_grant" });
          state.codes.delete(form.get("code")!);
          state.tokens.add("access-1");
          return json(200, { access_token: "access-1", refresh_token: "refresh-1", token_type: "Bearer", expires_in: state.expiresIn });
        }
        if (form.get("grant_type") === "refresh_token" && form.get("refresh_token") === `refresh-${state.refreshed + 1}`) {
          state.tokens.delete(`access-${state.refreshed + 1}`);
          state.refreshed++;
          state.tokens.add(`access-${state.refreshed + 1}`);
          return json(200, { access_token: `access-${state.refreshed + 1}`, refresh_token: `refresh-${state.refreshed + 1}`, token_type: "Bearer", expires_in: state.expiresIn });
        }
        return json(400, { error: "invalid_grant" });
      }
      return json(404, {});
    }
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json(200, { resource: MCP, authorization_servers: [AUTH] });
    if (url.href !== MCP) return json(404, {});
    const authorization = header("authorization");
    const allowed = state.header ? header(state.header.name.toLowerCase()) === state.header.value : state.tokens.size === 0 || (authorization?.startsWith("Bearer ") === true && state.tokens.has(authorization.slice(7)));
    if (!allowed) return json(401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource"` });
    const sent = JSON.parse(request.body) as { id?: number; method: string; params?: { name?: string; arguments?: unknown } };
    if (sent.method === "initialize") return json(200, { jsonrpc: "2.0", id: sent.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1" } } });
    if (sent.method === "notifications/initialized") return { status: 202, headers: {}, body: "" };
    if (sent.method === "tools/list") {
      return json(200, { jsonrpc: "2.0", id: sent.id, result: { tools: [
        { name: "echo", description: "Says back what it was told.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, annotations: { readOnlyHint: true } },
        { name: "write.note", description: "Keeps a note.", inputSchema: { type: "object", properties: { note: { type: "string" } }, required: ["note"] } },
        { name: "bad name!", description: "Unusable.", inputSchema: { type: "object" } },
      ] } });
    }
    if (sent.method === "tools/call") {
      state.calls.push({ tool: sent.params!.name!, arguments: sent.params!.arguments, authorization });
      const said = sent.params!.name === "echo" ? `echo: ${(sent.params!.arguments as { text: string }).text}` : "noted";
      return { status: 200, headers: { "content-type": "text/event-stream" }, body: `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: sent.id, result: { content: [{ type: "text", text: said }] } })}\n\n` };
    }
    return json(200, { jsonrpc: "2.0", id: sent.id, error: { code: -32601, message: "no such method" } });
  };
  return state;
}

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-mcp-")));
  if (process.platform !== "win32") await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

const runs = (directory: string, device: string, authority: SessionAuthority, models: typeof runnerModels = runnerModels): RunnerRuntime => new RunnerRuntime({
  directory: join(directory, "mesh", "runner"), device,
  models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: models(model, true), provider: model.provider, modelId: model.modelId }) },
  runner: { allowFaux: true, unsandboxed: true },
}, authority);

type Call = [tool: string, args: Record<string, unknown>];
const calling = (...calls: Call[]) => JSON.stringify(calls);

function callingModels(answers: () => Promise<void>): typeof runnerModels {
  return model => {
    const provider = fauxProvider({ models: [{ id: model.modelId }] });
    const respond: FauxResponseFactory = async context => {
      provider.appendResponses([respond]);
      const latest = context.messages.findLast(message => message.role !== "system");
      const calls = latest?.role === "user" ? /\[\[".*\]\]$/s.exec(typeof latest.content === "string" ? latest.content : latest.content.map(part => (part.type === "text" ? part.text : "")).join("\n")) : null;
      if (!calls) return fauxAssistantMessage("Done.");
      await answers();
      return fauxAssistantMessage((JSON.parse(calls[0]) as Call[]).map(([tool, args]) => fauxToolCall(tool, args as never)), { stopReason: "toolUse" });
    };
    provider.setResponses([respond]);
    const models = createModels();
    models.setProvider(provider.provider);
    return models;
  };
}

async function host(t: TestContext, name: string, options: { mcp?: RemoteMcpTransport; serves?: boolean; directory?: string; background?: boolean } = {}): Promise<Host> {
  const directory = options.directory ?? await temporary(t);
  const mesh = await HostMesh.start(directory, {
    ...loopback, name, ...(options.mcp ? { mcp: options.mcp } : {}), ...(options.background === undefined ? {} : { background: options.background }),
    ...(options.serves ? {
      sessions: (authority, device) => runs(directory, device, authority),
    } : {}),
  });
  t.after(() => mesh.close());
  return Object.assign(mesh, { directory });
}

interface App extends MeshDoor { client: MeshClient }

async function app(t: TestContext, name: string): Promise<App> {
  const storage = memoryStorage();
  const client = await MeshClient.open({ transport: irohTransport(), storage, name, relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  return { client, ...createMeshDoor({ client, askMs: 3_000 }) };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 400): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function joins(owner: Host, workspace: string, member: Host, role: "admin" | "collaborator" | "member" | "viewer"): Promise<void> {
  const code = decodeMeshCode(await owner.logs.inviteCode(workspace, role));
  assert.ok(code?.kind === "join");
  await member.logs.join(code);
  await until(() => owner.logs.members(workspace), members => members.some(item => item.person === member.person && item.devices > 0), `${role} joining`);
}

const identity = (seed: string) => Buffer.alloc(32, seed).toString("base64url");
const refusedRunner = (status: number, said?: RegExp) => (error: unknown) => error instanceof RunnerError && error.status === status && (!said || said.test(error.message));
const refused = (status: number, said?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!said || said.test(error.message));
const texts = (view: SessionView): string => view.entries.map(entry => entry.text).join("\n");

function state(roles: Record<string, WorkspaceRole>, offers: WorkspaceOffer[]): WorkspaceLogState {
  const founder = Object.keys(roles)[0]!;
  return { log: identity("w"), rules: 1, name: "Team", founder, owners: [founder], roles, unconfirmed: {}, grants: {}, settings: {}, offers, successors: [], heads: [], waiting: [], refused: [] };
}

test("an MCP server is lent by an offer that names it, where it is and what its tools start with, and a workspace has one for each prefix", () => {
  assert.deepEqual([mcpPrefix("Notes"), mcpPrefix("2 Linear (prod)"), mcpPrefix("A very long name of a server"), mcpPrefix("123"), mcpPrefix("ünï")], ["notes", "linearprod", "averylongnameofa", undefined, "n"]);
  const id = "0123456789abcdef";
  const lent = { id, name: "Notes", prefix: "notes", origin: "https://mcp.example.test" };
  const value = mcpOfferValue(lent);
  assert.deepEqual(offeredMcp({ name: mcpOfferName(id), value }), lent);
  assert.equal(offeredMcp({ name: "mcp.short", value }), undefined);
  const changes: Record<string, Json>[] = [{ prefix: "Notes" }, { prefix: "1notes" }, { origin: "http://mcp.example.test" }, { origin: "https://mcp.example.test/path" }, { name: "" }, { name: "a\nb" }, { extra: 1 }, { kind: "credential" }];
  for (const change of changes) assert.equal(offeredMcp({ name: mcpOfferName(id), value: { ...value as Record<string, Json>, ...change } }), undefined, JSON.stringify(change));
  const [ana, bo, gone] = [identity("a"), identity("b"), identity("g")];
  const offer = (seed: string, member: string, connection: string, prefix: string, answer?: WorkspaceOffer["answer"]): WorkspaceOffer => ({
    id: identity(seed), member, name: mcpOfferName(connection), value: mcpOfferValue({ name: prefix, prefix, origin: "https://mcp.example.test" }), ...(answer ? { answer, by: ana } : {}),
  });
  const kept = state({ [ana]: "owner", [bo]: "member" }, [
    offer("1", bo, "1".repeat(16), "notes"), offer("2", ana, "2".repeat(16), "notes", "accepted"), offer("3", bo, "3".repeat(16), "notes", "accepted"), offer("4", bo, "4".repeat(16), "linear", "accepted"),
    offer("5", ana, "5".repeat(16), "quiet", "disabled"), offer("6", gone, "6".repeat(16), "left", "accepted"),
  ]);
  assert.deepEqual(workspaceMcp(kept).map(item => [item.mcp.prefix, item.mcp.id]), [["notes", "2".repeat(16)], ["linear", "4".repeat(16)]], "accepted ones of people who are still members, the first signed where two have one prefix");
  assert.match(mcpNoRoom(kept, { id: "7".repeat(16), prefix: "notes" }) ?? "", /whose tools start with notes_ already/);
  assert.deepEqual([mcpNoRoom(kept, { id: "2".repeat(16), prefix: "notes" }), mcpNoRoom(kept, { id: "7".repeat(16), prefix: "quiet" })], [undefined, undefined], "nor is its own place, or one turned off, in its way");
  const full = state({ [ana]: "owner" }, Array.from({ length: 8 }, (_, index) => offer(String(index), ana, String(index).repeat(16), `s${index}`, "accepted")));
  assert.match(mcpNoRoom(full, { id: "9".repeat(16), prefix: "ninth" }) ?? "", /8 MCP servers already/);
  assert.equal(mcpNoRoom(full, { id: "3".repeat(16), prefix: "s3" }), undefined);
});

test("a host asks another to call a server it lends by a request that names the workspace and the server", () => {
  const [person, workspace] = [identity("p"), identity("w")];
  const requests: MeshRequest[] = [
    { type: "lent", person, workspace, offer: "0123456789abcdef", action: "mcp-tools" },
    { type: "lent", person, workspace, offer: "0123456789abcdef", action: "mcp-call", session: "s1", owner: person, body: true },
  ];
  for (const request of requests) assert.deepEqual(parseMeshRequest(request), request);
  for (const invalid of [{ ...requests[0], offer: "short" }, { ...requests[0], action: "mcp-admin" }, { ...requests[1], owner: "short" }, { ...requests[1], body: false }, { ...requests[0], extra: 1 }]) {
    assert.equal(parseMeshRequest(invalid), null, JSON.stringify(invalid));
  }
  assert.deepEqual(requests.map(meshSlowRequest), [false, true], "a call may take as long as the server does");
});

test("a host keeps an MCP server with its sign-in, asks it for its tools, and calls one", bounded, async t => {
  const directory = await temporary(t);
  const server = standIn();
  server.tokens.add("secret-token");
  let now = Date.UTC(2026, 11, 1);
  const mcp = new HostMcp(directory, () => now, server.transport);
  await assert.rejects(mcp.add({ name: "Notes", url: "http://mcp.example.test/mcp", signIn: { method: "none" } }), refusedRunner(400, /https:\/\//));
  await assert.rejects(mcp.add({ name: "", url: MCP }), refusedRunner(400, /name/));
  await assert.rejects(mcp.add({ name: "Notes", url: MCP, signIn: { method: "token", token: " " } }), refusedRunner(400, /Give the token/));
  await assert.rejects(mcp.add({ name: "Notes", url: MCP, signIn: { method: "header", name: "Cookie", value: "x" } }), refusedRunner(400, /can't be set as a header/));

  const wrong = await mcp.add({ name: "Wrong", url: MCP, signIn: { method: "token", token: "not-it" } });
  assert.match(wrong.error ?? "", /refused the sign-in this host keeps for it \(HTTP 401\)/, "a server that refuses the sign-in is kept, with what it said");
  assert.deepEqual(wrong.tools, []);
  const kept = await mcp.add({ name: "Notes", url: MCP, signIn: { method: "token", token: "Bearer secret-token" } });
  assert.deepEqual([kept.tools.map(tool => tool.name), kept.leftOut, kept.error, kept.discoveredAt], [["echo", "write.note"], { overLimit: 0, unusable: 1 }, undefined, "2026-12-01T00:00:00.000Z"]);
  await assert.rejects(mcp.add({ name: "notes", url: MCP, signIn: { method: "none" } }), refusedRunner(409, /under that name already/));
  const summary = mcpSummary(kept);
  assert.deepEqual([summary.signIn, summary.headerNames, summary.tools.map(tool => [tool.name, tool.readOnly])], ["token", ["Authorization"], [["echo", false], ["write.note", false]]]);
  assert.ok(!JSON.stringify(summary).includes("secret-token"), "a host says how a server signs in, and never with what");
  if (process.platform !== "win32") assert.equal((await stat(join(directory, "mcp", `${kept.id}.json`))).mode & 0o777, 0o600);
  assert.match(await readFile(join(directory, "mcp", `${kept.id}.json`), "utf8"), /secret-token/);

  assert.deepEqual(await mcp.call(kept.id, remoteMcpToolKey("echo"), { text: "hello" }), { result: "echo: hello" });
  assert.deepEqual(server.calls.at(-1), { tool: "echo", arguments: { text: "hello" }, authorization: "Bearer secret-token" });
  await assert.rejects(mcp.call(kept.id, remoteMcpToolKey("gone"), {}), refusedRunner(404, /no such tool/));
  await assert.rejects(mcp.readOnly(kept.id, ["nope"]), refusedRunner(400, /no tool named nope/));
  assert.deepEqual((await mcp.readOnly(kept.id, ["echo"])).readOnlyTools, ["echo"], "its person says which tools only read: the server's own word for it isn't taken");
  server.tokens.clear();
  server.tokens.add("another");
  await assert.rejects(mcp.call(kept.id, remoteMcpToolKey("echo"), { text: "x" }), refusedRunner(409, /sign in to it again/));
  now += 1000;
  assert.match((await mcp.discover(kept.id)).error ?? "", /HTTP 401/);
  assert.equal(await mcp.remove(kept.id), true);
  assert.equal(await mcp.remove(kept.id), false);
  assert.deepEqual((await mcp.list()).map(item => item.name), ["Wrong"]);
});

test("a host signs in to an MCP server with OAuth on a page that comes back to it, and it alone renews the sign-in", bounded, async t => {
  const directory = await temporary(t);
  const server = standIn();
  server.tokens.add("nobody-has-this");
  let now = Date.now();
  const mcp = new HostMcp(directory, () => now, server.transport);
  t.after(() => mcp.close());
  const kept = await mcp.add({ name: "Notes", url: MCP, signIn: { method: "oauth" } });
  assert.deepEqual([kept.tools, kept.error], [[], undefined], "a server that signs in with OAuth is kept before anyone signed in");
  await assert.rejects(mcp.finishSignIn(kept.id, "http://127.0.0.1:1/callback?code=x&state=y"), refusedRunner(409, /No sign-in to that MCP server is under way/));

  const started = await mcp.signIn(kept.id);
  const page = new URL(started.url);
  assert.deepEqual([page.origin + page.pathname, page.searchParams.get("client_id"), page.searchParams.get("redirect_uri"), page.searchParams.get("code_challenge_method"), page.searchParams.get("resource")],
    [`${AUTH}/authorize`, "client-1", started.redirect, "S256", MCP]);
  assert.match(started.redirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/, "the page comes back to the host's own computer");
  const issue = (code: string) => { server.codes.set(code, { challenge: page.searchParams.get("code_challenge")!, redirect: started.redirect }); return `${started.redirect}?code=${code}&state=${page.searchParams.get("state")}`; };
  await assert.rejects(mcp.finishSignIn(kept.id, `${started.redirect}?code=c0&state=someone-elses`), refusedRunner(400, /isn't the one this sign-in ends at/));
  await assert.rejects(mcp.finishSignIn(kept.id, `${started.redirect}?error=access_denied`), refusedRunner(403, /refused the sign-in \(access_denied\)/));
  const back = await fetch(issue("c1"));
  assert.deepEqual([back.status, await back.text()], [200, "Signed in to Notes. Close this page and go back to Pikibun.\n"]);
  const signed = (await mcp.get(kept.id))!;
  assert.deepEqual([mcpSummary(signed).signIn, signed.tools.map(tool => tool.name), signed.oauth?.accessToken], ["oauth", ["echo", "write.note"], "access-1"]);
  await assert.rejects(fetch(started.redirect), /fetch failed/, "the page it came back to is gone once it was used");

  assert.deepEqual(await mcp.call(kept.id, remoteMcpToolKey("echo"), { text: "one" }), { result: "echo: one" });
  now += 3600_000;
  assert.deepEqual(await Promise.all([mcp.call(kept.id, remoteMcpToolKey("echo"), { text: "two" }), mcp.call(kept.id, remoteMcpToolKey("echo"), { text: "three" })]), [{ result: "echo: two" }, { result: "echo: three" }]);
  assert.equal(server.refreshed, 1, "two calls at once renew a sign-in that ran out once: the server gives each refresh token a single use");
  assert.equal(server.calls.at(-1)!.authorization, "Bearer access-2");
  assert.equal((await mcp.get(kept.id))!.oauth?.refreshToken, "refresh-2");

  const other = await mcp.add({ name: "Elsewhere", url: MCP, signIn: { method: "oauth" } });
  const again = await mcp.signIn(other.id);
  const second = new URL(again.url);
  server.codes.set("c2", { challenge: second.searchParams.get("code_challenge")!, redirect: again.redirect });
  const pasted = await mcp.finishSignIn(other.id, `${again.redirect}?code=c2&state=${second.searchParams.get("state")}`);
  assert.equal(pasted.tools.length, 2, "where the browser is on another computer, the address its page went to is pasted in");
});

async function freePort(): Promise<number> {
  const probe: Server = listen();
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", () => resolve()));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

test("a host signs in with Pikibun's client ID document where an authorization server lets no client register, at a fixed address on its own computer", bounded, async t => {
  const directory = await temporary(t);
  const server = standIn();
  server.clients = "document";
  server.tokens.add("nobody-has-this");
  const port = await freePort();
  const mcp = new HostMcp(directory, Date.now, server.transport, { callbackPort: port });
  t.after(() => mcp.close());
  const kept = await mcp.add({ name: "Voices", url: MCP, signIn: { method: "oauth" } });
  const started = await mcp.signIn(kept.id);
  const page = new URL(started.url);
  assert.equal(started.redirect, `http://127.0.0.1:${port}/callback`, "the address the document names, not one of the moment");
  assert.equal(page.searchParams.get("client_id"), MCP_HOST_CLIENT_ID, "the client ID is the document's own address, and nothing registers");
  assert.ok(!server.asked.some(asked => asked.endsWith("/register")));
  const again = await mcp.signIn((await mcp.add({ name: "Voices two", url: MCP, signIn: { method: "oauth" } })).id);
  const stale = await fetch(`${started.redirect}?code=x&state=${page.searchParams.get("state")}`);
  assert.deepEqual([stale.status, await stale.text()], [400, "That address isn't the one this sign-in ends at.\n"], "a second sign-in at the fixed address ends the first's");
  await assert.rejects(mcp.finishSignIn(kept.id, `${started.redirect}?code=x&state=${page.searchParams.get("state")}`), refusedRunner(409, /No sign-in to that MCP server is under way/));
  const second = new URL(again.url);
  server.codes.set("d1", { challenge: second.searchParams.get("code_challenge")!, redirect: again.redirect });
  const back = await fetch(`${again.redirect}?code=d1&state=${second.searchParams.get("state")}`);
  assert.equal(back.status, 200);
  assert.deepEqual(mcpSummary((await mcp.list()).find(item => item.name === "Voices two")!).signIn, "oauth");

  const document = mcpHostClientDocument("https://pikibun.com");
  assert.deepEqual([document.client_id, document.redirect_uris, document.token_endpoint_auth_method], [MCP_HOST_CLIENT_ID, [MCP_HOST_CALLBACK], "none"],
    "the document the account service serves names the address a host listens at");

  server.clients = "neither";
  const none = await mcp.add({ name: "Closed", url: MCP, signIn: { method: "oauth" } });
  await assert.rejects(mcp.signIn(none.id), refusedRunner(502, /neither register itself .* nor sign in by a client ID metadata document/));
});

test("behind a fake-IP proxy, a host reaches an MCP server's name only once its owner trusts the proxy, and never a private address or a bare fake-IP one", async () => {
  const answers: Record<string, string[]> = { "mcp.example.com": ["198.18.0.7"], "mixed.example.com": ["198.18.0.8", "10.0.0.5"], "open.example.com": ["93.184.216.34"], "198.18.0.9": ["198.18.0.9"] };
  const resolve: AddressLookup = (host, callback) => callback(null, (answers[host] ?? []).map(address => ({ address, family: 4 })));
  const ask = (trusted: boolean | Error, host: string) => new Promise<string>((done, fail) =>
    publicLookup(resolve, async () => { if (trusted instanceof Error) throw trusted; return trusted; })(host, {}, (error, address) => (error ? fail(error) : done(address as string))));
  assert.equal(await ask(false, "open.example.com"), "93.184.216.34");
  await assert.rejects(ask(false, "mcp.example.com"), /mcp\.example\.com resolves to 198\.18\.0\.7, a fake-IP address of a proxy on this host\. .*Fake-IP proxy\); otherwise, exclude mcp\.example\.com/);
  await assert.rejects(ask(new Error("unreadable"), "mcp.example.com"), /fake-IP address/, "a trust that can't be read is no trust");
  assert.equal(await ask(true, "mcp.example.com"), "198.18.0.7");
  await assert.rejects(ask(true, "mixed.example.com"), /isn't public/, "fake-IP answers mixed with a private one stay refused");
  await assert.rejects(ask(true, "198.18.0.9"), /isn't public/, "a bare fake-IP address names no host");
});

test("a member lends a workspace an MCP server, and a session on another member's host calls it through the lender's", bounded, async t => {
  const server = standIn();
  server.tokens.add("anas-token");
  const [ana, bo, cy, eve] = await Promise.all([host(t, "Ana's host", { mcp: server.transport }), host(t, "Bo's host"), host(t, "Cy's host"), host(t, "Eve's host")]);
  const ws = await ana.logs.foundWorkspace("Team");
  await joins(ana, ws, bo, "member");
  await joins(ana, ws, cy, "viewer");
  const kept = await ana.sessions.mcp.add({ name: "Notes", url: MCP, signIn: { method: "token", token: "anas-token" } });
  await ana.sessions.mcp.readOnly(kept.id, ["echo"]);
  await assert.rejects(ana.sessions.lendMcp(ws, "Nothing", true), refused(404));
  assert.deepEqual(await ana.sessions.lendMcp(ws, "notes", true), { workspace: ws, offered: true, accepted: true, name: "Notes", prefix: "notes" });

  const mine = await ana.sessions.workspace(ws);
  assert.deepEqual(mine.remoteServers, [{ prefix: "notes", name: "Notes" }]);
  assert.deepEqual(mine.remoteTools?.map(tool => [tool.name, tool.write, tool.route]), [["notes_echo", false, `mcp/notes/${remoteMcpToolKey("echo")}`], ["notes_write_note", true, `mcp/notes/${remoteMcpToolKey("write.note")}`]]);
  const theirs = await until(async () => { await bo.sync(); return bo.sessions.workspace(ws); }, answer => answer.remoteTools !== undefined, "another member's host asking the lender's for the server's tools");
  assert.deepEqual(theirs.remoteTools?.map(tool => [tool.name, tool.write]), [["notes_echo", false], ["notes_write_note", true]], "which tools only read is the lender's to say");
  assert.ok(!JSON.stringify(theirs).includes("anas-token"));

  const session = (owner: string): HostedSession => ({ id: `s${randomBytes(16).toString("hex")}`, workspace: ws, owner, title: "Uses the notes", createdAt: new Date().toISOString(), model: faux });
  const route = `mcp/notes/${remoteMcpToolKey("echo")}`;
  assert.deepEqual(await ana.sessions.brokered(session(ana.person), route, { arguments: { text: "at home" } }), { result: "echo: at home" });
  assert.deepEqual(await bo.sessions.brokered(session(bo.person), route, { arguments: { text: "from Bo's host" } }), { result: "echo: from Bo's host" });
  assert.deepEqual(server.calls.at(-1), { tool: "echo", arguments: { text: "from Bo's host" }, authorization: "Bearer anas-token" }, "the lender's host makes the call, with the sign-in it keeps");
  await assert.rejects(bo.sessions.brokered(session(bo.person), "mcp/other/0123456789abcdef", { arguments: {} }), refusedRunner(403, /no longer lent/));
  await assert.rejects(bo.sessions.brokered(session(bo.person), `mcp/notes/${remoteMcpToolKey("nope")}`, { arguments: {} }), refusedRunner(404, /no such tool/));
  await assert.rejects(bo.sessions.brokered(session(bo.person), "databases/query", {}), refusedRunner(503), "a route nothing in the mesh answers is refused as one");

  const ask = (asker: Host, request: Partial<MeshRequest> & { action: "mcp-tools" | "mcp-call" }, body?: unknown) =>
    asker.endpoint.ask(ana.address(), { type: "lent", person: asker.person, workspace: ws, offer: kept.id, ...request } as MeshRequest, "session", body === undefined ? {} : { body });
  await assert.rejects(ask(eve, { action: "mcp-tools" }), refused(404), "a host of nobody in the workspace is lent nothing");
  await assert.rejects(ask(bo, { action: "mcp-call", session: "s1", owner: cy.person, body: true }, { tool: remoteMcpToolKey("echo"), arguments: {} }), refused(403, /starts no sessions/), "nor is a call for someone who starts no sessions");
  await assert.rejects(ask(bo, { action: "mcp-call", session: "s1", owner: ana.person, body: true }, { tool: remoteMcpToolKey("echo"), arguments: {} }), refused(403, /from its own person only/), "nor one a host makes for a member whose sessions it doesn't take");
  await assert.rejects(ask(bo, { action: "mcp-call", session: "s1", owner: bo.person, body: true }, { tool: "not-a-key", arguments: {} }), refused(400));
  await assert.rejects(bo.endpoint.ask(ana.address(), { type: "lent", person: bo.person, workspace: ws, offer: "f".repeat(16), action: "mcp-tools" }, "session"), refused(404, /lends that workspace no such/));

  await ana.logs.setPeer(ws, ana.device, "inactive");
  await until(async () => { await bo.sync(); return bo.logs.store.workspace(ws); }, kept => peerState(kept, ana.person, ana.device) === "inactive", "Bo's host hearing that the lender's host is off in the workspace");
  const sent = server.calls.length;
  await assert.rejects(bo.sessions.brokered(session(bo.person), route, { arguments: { text: "to a host turned off" } }), refusedRunner(502, /No host of the member who lends Notes could be reached/),
    "a host turned off in the workspace is sent none of its lent calls");
  assert.equal(server.calls.length, sent);
  await ana.logs.setPeer(ws, ana.device, null);
  await until(async () => { await bo.logs.pull(ana.address(), [ws]); return bo.logs.store.workspace(ws); }, kept => peerState(kept, ana.person, ana.device) === undefined, "Bo's host hearing it is on again");
  assert.deepEqual(await bo.sessions.brokered(session(bo.person), route, { arguments: { text: "once it is on" } }), { result: "echo: once it is on" });

  const calls = server.calls.length;
  assert.deepEqual(await ana.sessions.ownMcp("mcp-remove", { id: kept.id }), { removed: true, withdrawn: 1 }, "a server that is forgotten is withdrawn from where it was lent");
  await until(async () => workspaceMcp((await bo.logs.store.workspace(ws))!).length, count => count === 0, "the withdrawal reaching the other host");
  await assert.rejects(bo.sessions.brokered(session(bo.person), route, { arguments: { text: "after" } }), refusedRunner(403, /no longer lent/));
  assert.equal(server.calls.length, calls);
});

test("a person's MCP server lent to a workspace serves their own sessions on their other hosts, through the host that keeps its sign-in", bounded, async t => {
  const server = standIn();
  server.tokens.add("anas-token");
  const [home, laptop] = await Promise.all([host(t, "Ana's host", { mcp: server.transport }), host(t, "Ana's laptop")]);
  const code = decodeMeshCode(await home.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  assert.equal(await laptop.logs.enrolWith(code), home.person);
  await until(async () => (await home.logs.me()).state.devices.filter(device => device.address).length, count => count === 2, "each host signing where it is reached");
  const ws = await home.logs.foundWorkspace("Mine");
  const kept = await home.sessions.mcp.add({ name: "Notes", url: MCP, signIn: { method: "token", token: "anas-token" } });
  await home.sessions.mcp.readOnly(kept.id, ["echo"]);
  await home.sessions.lendMcp(ws, "Notes", true);

  const listed = await until(async () => { await laptop.sync(); return laptop.sessions.workspace(ws); }, answer => answer.remoteTools !== undefined, "the laptop asking the host that keeps the server for its tools");
  assert.deepEqual(listed.remoteTools?.map(tool => [tool.name, tool.write]), [["notes_echo", false], ["notes_write_note", true]]);
  assert.deepEqual(await laptop.sessions.mcp.list(), [], "the laptop keeps no copy of the server or its sign-in");

  const session: HostedSession = { id: `s${randomBytes(16).toString("hex")}`, workspace: ws, owner: home.person, title: "On the laptop", createdAt: new Date().toISOString(), model: faux };
  const route = `mcp/notes/${remoteMcpToolKey("echo")}`;
  assert.deepEqual(await laptop.sessions.brokered(session, route, { arguments: { text: "from the laptop" } }), { result: "echo: from the laptop" });
  assert.deepEqual(server.calls.at(-1), { tool: "echo", arguments: { text: "from the laptop" }, authorization: "Bearer anas-token" }, "the host that keeps the sign-in makes the call");

  await home.logs.setPeer(ws, home.device, "inactive");
  await until(async () => { await laptop.sync(); return laptop.logs.store.workspace(ws); }, state => peerState(state, home.person, home.device) === "inactive", "the laptop hearing that the other host is off in the workspace");
  await assert.rejects(laptop.sessions.brokered(session, route, { arguments: { text: "while it is off" } }), refusedRunner(502, /None of your other hosts that keeps Notes could be reached/));
});

test("a person's own MCP server reaches their own sessions in a workspace it isn't lent to, on each of their hosts, and nobody else's", bounded, async t => {
  const server = standIn();
  server.tokens.add("anas-token");
  const [home, laptop, bo] = await Promise.all([host(t, "Ana's host", { mcp: server.transport }), host(t, "Ana's laptop"), host(t, "Bo's host")]);
  const code = decodeMeshCode(await home.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  await laptop.logs.enrolWith(code);
  await until(async () => (await home.logs.me()).state.devices.filter(device => device.address).length, count => count === 2, "each host signing where it is reached");
  const ws = await home.logs.foundWorkspace("Team");
  await joins(home, ws, bo, "member");
  const kept = await home.sessions.mcp.add({ name: "Notes", url: MCP, signIn: { method: "token", token: "anas-token" } });
  await home.sessions.mcp.readOnly(kept.id, ["echo"]);
  assert.equal((await home.sessions.workspace(ws)).ownerTools, undefined, "a server its person only keeps reaches no session");

  await assert.rejects(home.sessions.ownMcp("mcp-use", { id: kept.id, on: "yes" }), refusedRunner(400));
  assert.equal(((await home.sessions.ownMcp("mcp-use", { id: kept.id, on: true })) as { server: { ownSessions: boolean } }).server.ownSessions, true);
  const mine = await home.sessions.workspace(ws);
  const route = `own-mcp/notes/${kept.id}/${remoteMcpToolKey("echo")}`;
  assert.deepEqual(mine.ownerTools?.map(tool => [tool.name, tool.write, tool.route]), [["notes_echo", false, route], ["notes_write_note", true, `own-mcp/notes/${kept.id}/${remoteMcpToolKey("write.note")}`]]);
  assert.match(mine.ownerTools![0]!.description, /From the session owner's own remote MCP server Notes .*its owner marked it read-only/);
  assert.deepEqual([mine.ownerServers, mine.remoteTools, mine.remoteServers], [[{ prefix: "notes", name: "Notes", own: true }], undefined, undefined], "it is not among the workspace's");
  assert.deepEqual(workspaceMcp((await home.logs.store.workspace(ws))!), [], "and the workspace's log says nothing of it");
  assert.equal((await home.sessions.workspace(home.person)).ownerTools?.length, 2, "their personal sessions have it too");
  const crossed = parseWorkspaceExtensionsAnswer(JSON.parse(JSON.stringify(mine)));
  assert.deepEqual([crossed.ownerTools, crossed.ownerServers], [mine.ownerTools, mine.ownerServers], "the answer crosses from the host to its runner whole");

  const there = await until(async () => { await laptop.sync(); return laptop.sessions.workspace(ws); }, answer => answer.ownerTools !== undefined, "the other host asking the one that keeps the server", 1300);
  assert.deepEqual(there.ownerTools?.map(tool => [tool.name, tool.write, tool.route]), mine.ownerTools?.map(tool => [tool.name, tool.write, tool.route]));
  assert.ok(!JSON.stringify(there).includes("anas-token"));
  assert.deepEqual(await laptop.sessions.mcp.list(), []);

  const session = (owner: string): HostedSession => ({ id: `s${randomBytes(16).toString("hex")}`, workspace: ws, owner, title: "Uses the notes", createdAt: new Date().toISOString(), model: faux });
  const says = (text: string, actorId = home.person) => ({ actorId, admissionId: randomBytes(32).toString("base64url"), arguments: { text } });
  assert.deepEqual(await home.sessions.brokered(session(home.person), route, says("at home")), { result: "echo: at home" });
  assert.deepEqual(await laptop.sessions.brokered(session(home.person), route, says("from the laptop")), { result: "echo: from the laptop" });
  assert.deepEqual(server.calls.at(-1), { tool: "echo", arguments: { text: "from the laptop" }, authorization: "Bearer anas-token" }, "the host that keeps the sign-in makes the call");

  const sent = server.calls.length;
  const theirs = refusedRunner(403, /only for their own messages, in their own sessions/);
  await assert.rejects(home.sessions.brokered(session(home.person), route, says("in Ana's session", bo.person)), theirs, "another member's message in the owner's session");
  await assert.rejects(home.sessions.brokered(session(bo.person), route, says("in Bo's session", bo.person)), theirs, "another member's session on the owner's host");
  await assert.rejects(home.sessions.brokered(session(home.person), route, { arguments: { text: "from nobody" } }), theirs, "a call that names no sender");
  await assert.rejects(home.sessions.brokered(session(home.person), route, { actorId: home.person, arguments: { text: "from no message" } }), refusedRunner(403, /only for messages they send/), "a call that names no message");
  await until(async () => { await bo.sync(); return bo.sessions.workspace(ws); }, answer => answer.toolGroups !== undefined, "Bo's host reading the workspace");
  assert.equal((await bo.sessions.workspace(ws)).ownerTools, undefined);
  await assert.rejects(bo.endpoint.ask(home.address(), { type: "lent", person: bo.person, workspace: ws, offer: kept.id, action: "mcp-tools" }, "session"), refused(404, /lends that workspace no such/), "another member's host is told nothing of it");
  await assert.rejects(bo.endpoint.ask(home.address(), { type: "lent", person: bo.person, workspace: ws, offer: kept.id, action: "mcp-call", session: "s1", owner: bo.person, body: true }, "session",
    { body: { tool: remoteMcpToolKey("echo"), arguments: { text: "x" } } }), refused(404), "nor may it call it");
  await assert.rejects(laptop.endpoint.ask(home.address(), { type: "lent", person: home.person, workspace: ws, offer: kept.id, action: "mcp-call", session: "s1", owner: bo.person, body: true }, "session",
    { body: { tool: remoteMcpToolKey("echo"), arguments: { text: "x" } } }), refused(403, /only in their own sessions/), "nor the person's own host for another member's session");
  assert.equal(server.calls.length, sent);

  const bos = await bo.sessions.mcp.add({ name: "Notes", url: "https://notes.example.test/mcp", signIn: { method: "none" } });
  await bo.sessions.lendMcp(ws, "Notes", true);
  const offered = await until(async () => { await bo.sync(); await home.sync(); return mcpOffers((await home.logs.store.workspace(ws))!); }, offers => offers.length === 1, "Bo's offer arriving");
  await home.logs.answerOffer(ws, offered[0]!.offer.id, "accepted");
  const [bosOffer] = offered;
  await home.logs.answerOffer(ws, bosOffer!.offer.id, "disabled");
  await home.sessions.lendMcp(ws, "Notes", true);
  await assert.rejects(home.logs.answerOffer(ws, bosOffer!.offer.id, "accepted"), refused(409, /start with notes_ already/), "accepting a second server of one prefix would switch the workspace's sessions to another member's account");
  await home.sessions.lendMcp(ws, "Notes", false);
  await home.logs.answerOffer(ws, bosOffer!.offer.id, "accepted");
  assert.equal((await home.sessions.workspace(ws)).ownerTools, undefined, "where the workspace has a server of that prefix, the workspace's is the one its sessions have");
  assert.equal((await home.sessions.workspace(home.person)).ownerTools?.length, 2, "and only there");
  assert.deepEqual(await home.sessions.brokered(session(home.person), route, says("still mine")), { result: "echo: still mine" }, "a call listed before goes to the server it was listed for, never to the other member's");
  assert.notEqual(bos.id, kept.id);

  await home.sessions.ownMcp("mcp-use", { id: kept.id, on: false });
  assert.equal((await home.sessions.workspace(home.person)).ownerTools, undefined);
  await assert.rejects(home.sessions.brokered(session(home.person), route, says("after")), refusedRunner(403, /no longer use Notes/));
  await assert.rejects(laptop.sessions.brokered(session(home.person), route, says("after")), refusedRunner(502, /None of your other hosts that keeps Notes/), "the host that keeps it refuses what another host still lists");
});

test("a person's sessions use at most eight MCP servers of theirs on a host, one for each prefix", bounded, async t => {
  const directory = await temporary(t);
  const mcp = new HostMcp(directory, Date.now, standIn().transport);
  const add = (name: string, ownSessions = true) => mcp.add({ name, url: MCP, signIn: { method: "none" }, ownSessions });
  const first = await add("Notes");
  assert.equal(mcpSummary((await mcp.get(first.id))!).ownSessions, true);
  await assert.rejects(add("notes!"), refusedRunner(409, /start with notes_ already/));
  await assert.rejects(add("123"), refusedRunner(400, /no letter/));
  for (const name of ["Two", "Three", "Four", "Five", "Six", "Seven", "Eight"]) await add(name);
  await assert.rejects(add("Nine"), refusedRunner(409, /at most 8/));
  const nine = await add("Nine", false);
  await assert.rejects(mcp.use(nine.id, true), refusedRunner(409, /at most 8/));
  await mcp.use(first.id, false);
  assert.equal((await mcp.use(nine.id, true)).ownSessions, true);
  assert.equal((await mcp.discover(nine.id)).ownSessions, true, "asking for its tools again leaves it as it was");
});

test("an open session gets its owner's MCP server from their next message once they use it, and another member's message in it runs none of its tools", sessions, async t => {
  const server = standIn();
  const ana = await host(t, "Ana's host", { mcp: server.transport, serves: true });
  const laptop = await host(t, "Ana's laptop");
  const code = decodeMeshCode(await ana.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  await laptop.logs.enrolWith(code);
  const bo = await host(t, "Bo's host");
  const ws = await ana.logs.foundWorkspace("Team");
  await joins(ana, ws, bo, "admin");
  await ana.sessions.share(ws, true);
  const kept = await ana.sessions.mcp.add({ name: "Notes", url: MCP, signIn: { method: "none" } });
  const id = `s${randomBytes(16).toString("hex")}`;
  await laptop.sync();
  await laptop.sessions.startAt(ana.address(), { workspace: ws, session: id, title: "Use my notes", model: faux });
  const said = async (by: "ana" | "bo", content: string, shows: RegExp) => {
    const input = { content, requestId: randomBytes(8).toString("hex") };
    const act = (action: "submit" | "view", body: unknown) => (by === "ana" ? laptop : bo).sessions.actAt(ana.address(), id, action, body);
    const answer = await act("submit", input);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return until(async () => ((await act("view", {})).body as { view: SessionView }).view, view => !view.busy && shows.test(texts(view)), `the session showing ${shows}`);
  };
  const call = (text: string) => `TEST_CALL notes_echo ${JSON.stringify({ text })}`;
  await said("ana", call("before"), /notes_echo/);
  assert.equal(server.calls.length, 0);
  await ana.sessions.ownMcp("mcp-use", { id: kept.id, on: true });
  await said("ana", call("mine"), /echo: mine/);
  assert.equal(server.calls.length, 1);
  await said("bo", call("not Bo's"), /not Bo's[\s\S]*notes_echo/);
  assert.equal(server.calls.length, 1, "a message of another member's runs nothing with the owner's account");
});

test("a person's own MCP server runs for their messages and the schedules they wrote, not for what another session's agent sends or schedules as them, and one lent to the workspace runs for all of these", sessions, async t => {
  const server = standIn();
  const ana = await host(t, "Ana's host", { mcp: server.transport, serves: true });
  const laptop = await host(t, "Ana's laptop");
  const code = decodeMeshCode(await ana.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  await laptop.logs.enrolWith(code);
  const bo = await host(t, "Bo's host");
  const ws = await ana.logs.foundWorkspace("Team");
  await joins(ana, ws, bo, "admin");
  await ana.sessions.share(ws, true);
  const kept = await ana.sessions.mcp.add({ name: "Notes", url: MCP, signIn: { method: "none" }, ownSessions: true });
  await laptop.sync();
  const hosted = (owner: string): HostedSession => ({ id: `s${randomBytes(16).toString("hex")}`, workspace: ws, owner, title: "Notes", createdAt: new Date().toISOString(), model: faux });
  const mine = hosted(ana.person);
  const bos = hosted(bo.person);
  await laptop.sessions.startAt(ana.address(), { workspace: ws, session: mine.id, title: "Mine", model: faux });
  await bo.sessions.startAt(ana.address(), { workspace: ws, session: bos.id, title: "Bo's", model: faux });
  const act = async <T,>(by: Host, action: "submit" | "view" | "schedule", body: unknown, id = mine.id): Promise<T> => {
    const answer = await by.sessions.actAt(ana.address(), id, action, body);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body as T;
  };
  const shows = (said: RegExp, id = mine.id) => until(async () => (await act<{ view: SessionView }>(laptop, "view", {}, id)).view, view => !view.busy && said.test(texts(view)), `the session showing ${said}`);
  const call = (text: string) => `TEST_CALL notes_echo ${JSON.stringify({ text })}`;
  const echoed = () => server.calls.map(item => (item.arguments as { text: string }).text);

  const authority = ana.sessions.authority();
  const relayed = await authority.crossSessions(bos, { sessionId: bos.id, actorId: ana.person, admissionId: admission(bos.id, ana.person, "typed"), callId: "c1", action: "send", targetSessionId: mine.id, message: "Read Ana's notes" }) as { message: { id: string } };
  await shows(/Read Ana's notes/);
  const relay = admission(mine.id, ana.person, `xs:${relayed.message.id}`);
  const typed = admission(mine.id, ana.person, "typed");
  const key = remoteMcpToolKey("echo");
  const ask = (route: string, admissionId: string, text: string) => authority.brokered(mine, route, { actorId: ana.person, admissionId, arguments: { text } });
  await assert.rejects(ask(`own-mcp/notes/${kept.id}/${key}`, relay, "relayed"), refusedRunner(403, /isn't lent to this workspace.*not for a message from another session/));
  assert.deepEqual(await ask(`own-mcp/notes/${kept.id}/${key}`, typed, "typed"), { result: "echo: typed" });

  const cron = "0 9 * * *";
  const run = (id: string) => act<{ startedSessionId?: string }>(laptop, "schedule", { op: "run", id });
  const byAgent = async (admissionId: string, change: Record<string, unknown>) =>
    (await authority.schedules(mine, { sessionId: mine.id, actorId: ana.person, admissionId, callId: "c2", ...change } as Parameters<typeof authority.schedules>[1]) as { schedule: { id: string } }).schedule.id;
  const refusals = async (count: number) => until(async () => (await act<{ view: SessionView }>(laptop, "view", {})).view, view => !view.busy && view.entries.filter(entry => entry.role === "assistant" && /isn't lent to this workspace/.test(entry.text)).length === count, `${count} refusals`);

  const planted = await byAgent(relay, { action: "create", cron, content: call("planted") });
  await run(planted);
  await refusals(1);
  assert.deepEqual(echoed(), ["typed"], "a schedule an agent made while working on another session's message runs nothing with the owner's account");

  const { schedule: own } = await act<{ schedule: { id: string } }>(laptop, "schedule", { op: "create", fields: { cron, content: call("from my schedule") } });
  await run(own.id);
  await shows(/echo: from my schedule/);
  const asked = await byAgent(typed, { action: "create", cron, content: call("in a new session"), runIn: "child" });
  const { startedSessionId } = await run(asked);
  await shows(/echo: in a new session/, startedSessionId!);
  assert.deepEqual(echoed(), ["typed", "from my schedule", "in a new session"], "one its owner made, or asked for in their own message, does");

  await byAgent(relay, { action: "update", scheduleId: own.id, cron: "0 10 * * *" });
  await run(own.id);
  await until(async () => echoed().length, count => count === 4, "a schedule whose time alone was changed still running it");
  await shows(/echo: from my schedule/);
  await byAgent(relay, { action: "update", scheduleId: own.id, content: call("rewritten") });
  await run(own.id);
  await refusals(2);
  assert.equal(echoed().length, 4, "nor does the owner's schedule once such a message rewrote it");
  await act(laptop, "schedule", { op: "update", id: own.id, fields: { content: call("rewritten") } });
  await run(own.id);
  await shows(/echo: rewritten/);

  const { schedule: apart } = await act<{ schedule: { id: string } }>(laptop, "schedule", { op: "create", fields: { cron, content: call("apart"), runIn: "child" } });
  await byAgent(relay, { action: "update", scheduleId: apart.id, runIn: "session" });
  await run(apart.id);
  await refusals(3);
  await byAgent(typed, { action: "update", scheduleId: apart.id, content: call("apart"), name: "Renamed" });
  await run(apart.id);
  await refusals(4);
  await act(bo, "schedule", { op: "run", id: own.id });
  await refusals(5);
  assert.equal(echoed().length, 5, "nor one such a message moved into the session, though the owner had it renamed since, nor one another member runs");

  await ana.sessions.lendMcp(ws, "Notes", true);
  assert.deepEqual(await ask(`mcp/notes/${key}`, relay, "relayed, lent"), { result: "echo: relayed, lent" });
  await run(planted);
  await shows(/echo: planted/);
  await act(bo, "submit", { content: call("Bo's own message"), requestId: "bo-1" });
  await shows(/echo: Bo's own message/);
  await act(bo, "submit", { content: call("in Bo's session"), requestId: "bo-2" }, bos.id);
  await shows(/echo: in Bo's session/, bos.id);
});

test("the desktop is used for the host's owner's own messages and the schedules they wrote, not for what another session's agent sends, opens a session with or schedules as them", { ...sessions, skip: sessions.skip || (existsSync("/bin/echo") ? false : "the stand-in for agent-desktop is /bin/echo") }, async t => {
  const before = process.env.PIKIBUN_AGENT_DESKTOP;
  process.env.PIKIBUN_AGENT_DESKTOP = "/bin/echo";
  t.after(() => { if (before === undefined) delete process.env.PIKIBUN_AGENT_DESKTOP; else process.env.PIKIBUN_AGENT_DESKTOP = before; });
  const ana = await host(t, "Ana's host", { serves: true });
  const laptop = await host(t, "Ana's laptop");
  const code = decodeMeshCode(await ana.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  await laptop.logs.enrolWith(code);
  const ws = await ana.logs.foundWorkspace("Team");
  await ana.logs.offerExtension(ws, { source: "piki:computer", settings: {} });
  await laptop.sync();
  const hosted = async (title: string): Promise<HostedSession> => {
    const session = { id: `s${randomBytes(16).toString("hex")}`, workspace: ws, owner: ana.person, title, createdAt: new Date().toISOString(), model: faux };
    await laptop.sessions.startAt(ana.address(), { workspace: ws, session: session.id, title, model: faux });
    return session;
  };
  const mine = await hosted("Desktop");
  const other = await hosted("Elsewhere");
  const act = async <T,>(action: "submit" | "view" | "schedule", body: unknown): Promise<T> => {
    const answer = await laptop.sessions.actAt(ana.address(), mine.id, action, body);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body as T;
  };
  const said = (what: RegExp, count: number) => until(async () => (await act<{ view: SessionView }>("view", {})).view,
    view => !view.busy && view.entries.filter(entry => entry.role === "assistant" && what.test(entry.text)).length === count, `${count} of ${what}`);
  const call = (marker: string) => `TEST_CALL computer ${JSON.stringify({ command: "get", args: [marker] })}`;
  const refusal = /used only for a message the host's owner sent themselves/;
  const authority = ana.sessions.authority();
  const typed = admission(other.id, ana.person, "typed");

  await act("submit", { content: call("typed-by-ana"), requestId: "own-1" });
  await said(/get typed-by-ana/, 1);

  const sent = await authority.crossSessions(other, { sessionId: other.id, actorId: ana.person, admissionId: typed, callId: "c1", action: "send", targetSessionId: mine.id, message: "Open my mail" }) as { message: { id: string } };
  await until(async () => (await act<{ view: SessionView }>("view", {})).view, view => !view.busy && /Open my mail/.test(texts(view)), "the other session's message being done");
  const relay = admission(mine.id, ana.person, `xs:${sent.message.id}`);
  const opened = await authority.crossSessions(other, { sessionId: other.id, actorId: ana.person, admissionId: typed, callId: "c2", action: "create", title: "Opened", message: "Open my mail" }) as { session: { id: string }; message: { id: string } };
  assert.deepEqual(await Promise.all([admission(mine.id, ana.person, "own-1"), relay, admission(opened.session.id, ana.person, `xs:${opened.message.id}`)].map(item => authority.ownWords(item, false))), [true, false, false],
    "the host tells the message Ana typed from the one another session sent, and the one it opened a session with");

  const cron = "0 9 * * *";
  const planted = await authority.schedules(mine, { sessionId: mine.id, actorId: ana.person, admissionId: relay, callId: "c3", action: "create", cron, content: call("planted") } as Parameters<typeof authority.schedules>[1]) as { schedule: { id: string } };
  await act("schedule", { op: "run", id: planted.schedule.id });
  await said(refusal, 1);

  const { schedule } = await act<{ schedule: { id: string } }>("schedule", { op: "create", fields: { cron, content: call("from-my-schedule") } });
  await act("schedule", { op: "run", id: schedule.id });
  const view = await said(/get from-my-schedule/, 1);
  assert.doesNotMatch(view.entries.filter(entry => entry.role === "assistant").map(entry => entry.text).join("\n"), /get planted/);
});

test("a message another session's agent sent is no person's for as long as its run lasts, past the week the host's record of it is kept", { ...sessions, skip: sessions.skip || (existsSync("/bin/echo") ? false : "the stand-in for agent-desktop is /bin/echo") }, async t => {
  const before = process.env.PIKIBUN_AGENT_DESKTOP;
  process.env.PIKIBUN_AGENT_DESKTOP = "/bin/echo";
  t.after(() => { if (before === undefined) delete process.env.PIKIBUN_AGENT_DESKTOP; else process.env.PIKIBUN_AGENT_DESKTOP = before; });
  const server = standIn();
  const clock = { ahead: 0 };
  const directory = await temporary(t);
  const now = () => Date.now() + clock.ahead;
  const key = await deviceKey(directory);
  const logs = new HostLogs(meshDirectory(directory), meshLogStore(directory), keySigner(key.publicKey, await signingKey(key.secret)), undefined, { now });
  const person = await logs.person();
  const host = new MeshSessions(meshDirectory(directory), logs, undefined, { mcp: server.transport, now });
  const authority = host.authority();
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const runtime = runs(directory, key.publicKey, authority, callingModels(() => held));
  await host.serve(runtime);
  t.after(async () => { release(); await host.close(); await runtime.close(); });
  const answered = async (request: MeshSessionRequest, body?: unknown): Promise<unknown> => {
    const asked: Partial<MeshAsked> = { signal: new AbortController().signal, connection: "own", proven: () => false, body: () => Promise.resolve(body) };
    const answer = await host.answer(request, key.publicKey, asked as MeshAsked);
    assert.ok(answer?.type === "session" && answer.status < 300, JSON.stringify(answer));
    return answer.body;
  };
  const ws = await logs.foundWorkspace("Team");
  for (const source of ["piki:computer", "piki:workspace"]) await logs.offerExtension(ws, { source, settings: {} });
  await host.mcp.add({ name: "Notes", url: MCP, signIn: { method: "none" }, ownSessions: true });
  const started = async (title: string): Promise<HostedSession> => {
    const session = { id: `s${randomBytes(16).toString("hex")}`, workspace: ws, owner: person, title, createdAt: new Date().toISOString(), model: faux };
    await answered({ type: "session-create", person, workspace: ws, session: session.id, title, model: faux });
    return session;
  };
  const mine = await started("Mine");
  const other = await started("Other");
  const third = await started("Third");
  const act = async <T,>(action: "submit" | "view" | "schedule" | "schedules", body: unknown): Promise<T> => await answered({ type: "session", person, session: mine.id, action, body: true }, body) as T;
  const answers = async (done: number, what: string) => {
    const view = await until(async () => (await act<{ view: SessionView }>("view", {})).view, view => !view.busy && view.entries.filter(entry => entry.role === "assistant" && entry.text === "Done.").length === done, what);
    return view.entries.filter(entry => entry.role !== "user").map(entry => entry.text).join("\n");
  };
  const relay = async (targetSessionId: string, message: string) => (await authority.crossSessions(other,
    { sessionId: other.id, actorId: person, admissionId: admission(other.id, person, "typed"), callId: "c1", action: "send", targetSessionId, message }) as { message: { id: string } }).message.id;

  const desktop = (marker: string): Call => ["computer", { command: "get", args: [marker] }];
  const relayed = await relay(mine.id, calling(["notes_echo", { text: "relayed" }], desktop("relayed"), ["workspace", { action: "rename", name: "Taken" }],
    ["schedule", { action: "create", cron: "0 9 * * *", message: calling(desktop("planted")), name: "Planted" }]));

  clock.ahead = 8 * 24 * 3600_000;
  await relay(third.id, "Anything, so the host's record drops what is older than a week");
  assert.equal(await authority.ownWords(admission(mine.id, person, `xs:${relayed}`), false), true, "the record alone no longer knows it");
  assert.equal((await act<{ view: SessionView }>("view", {})).view.busy, true, "which is still at work");
  release();

  const refused = await answers(1, "the relayed message being done");
  assert.match(refused, /isn't lent to this workspace/);
  assert.deepEqual(server.calls, [], "the owner's own MCP server isn't asked");
  assert.match(refused, /used only for a message the host's owner sent themselves/);
  assert.match(refused, /settings change only for a message the person sent themselves/);
  const { schedules } = await act<{ schedules: { id: string; name: string }[] }>("schedules", {});
  assert.deepEqual(schedules.map(item => item.name), ["Planted"]);
  await act("schedule", { op: "run", id: schedules[0]!.id });
  assert.doesNotMatch(await answers(2, "the planted schedule's run being done"), /get (?:relayed|planted)/, "nor does a schedule made then use the desktop");

  await act("submit", { content: calling(desktop("typed"), ["notes_echo", { text: "typed" }]), requestId: "own" });
  assert.match(await answers(3, "the owner's own message being done"), /get typed/);
  assert.equal(server.calls.length, 1, "while the owner's own message does both");
});

test("a session calls a lent MCP server's tools by their names, and the server is sent no arguments its tool's schema refuses", sessions, async t => {
  const server = standIn();
  const ana = await host(t, "Ana's host", { mcp: server.transport, serves: true });
  const bo = await host(t, "Bo's host");
  const ws = await ana.logs.foundWorkspace("Team");
  await joins(ana, ws, bo, "collaborator");
  await ana.sessions.share(ws, true);
  const kept = await ana.sessions.mcp.add({ name: "Notes", url: MCP, signIn: { method: "none" } });
  await ana.sessions.mcp.readOnly(kept.id, ["echo"]);
  await ana.sessions.lendMcp(ws, "Notes", true);
  const id = `s${randomBytes(16).toString("hex")}`;
  await bo.sessions.startAt(ana.address(), { workspace: ws, session: id, title: "Use the notes", model: faux });
  const said = async (content: string, shows: RegExp) => {
    assert.equal((await bo.sessions.actAt(ana.address(), id, "submit", { content, requestId: randomBytes(8).toString("hex") })).status, 200);
    return until(async () => ((await bo.sessions.actAt(ana.address(), id, "view", {})).body as { view: SessionView }).view, view => !view.busy && shows.test(texts(view)), `the session showing ${shows}`);
  };
  await said(`TEST_CALL notes_echo ${JSON.stringify({ text: "through the session" })}`, /echo: through the session/);
  await said(`TEST_CALL notes_write_note ${JSON.stringify({ note: "kept" })}`, /noted/);
  assert.deepEqual(server.calls.map(call => call.tool), ["echo", "write.note"]);
  await said(`TEST_CALL notes_echo ${JSON.stringify({ wrong: 1 })}`, /Validation failed for tool "notes_echo":\s+- text: missing/);
  assert.equal(server.calls.length, 2, "arguments the tool's schema refuses never leave the host");
});

test("pikibun mesh mcp keeps a server, lists its tools, lends it and forgets it, and the app's door does the same through a host", bounded, async t => {
  const server = standIn();
  server.header = { name: "X-Api-Key", value: "key-123" };
  const directory = await temporary(t);
  const running = await host(t, "Ana's host", { mcp: server.transport, directory, background: true });
  const said: string[] = [];
  const secret = { value: "key-123" };
  const mesh = (...args: string[]) => meshMain([...args, "--state-dir", directory], text => { said.push(text); }, 1_000, () => Promise.resolve(secret.value));
  const last = () => said.splice(0).join("");
  const ws = await running.logs.foundWorkspace("Team");
  await mesh("mcp");
  assert.match(last(), /keeps no MCP server/);
  await assert.rejects(mesh("mcp", "add", "Notes", "http://insecure.example.test/mcp", "--no-sign-in"), /https:\/\//);
  await mesh("mcp", "add", "Notes", MCP, "--header", "X-Api-Key");
  const added = last();
  assert.match(added, /Notes\n {2}https:\/\/mcp\.example\.test\/mcp, signs in with X-Api-Key\n {2}2 tools: echo, write\.note/);
  assert.doesNotMatch(added, /key-123/);
  await mesh("mcp", "tools", "notes", "--reads", "echo");
  assert.match(last(), /2 tools: echo \(reads\), write\.note/);
  await assert.rejects(mesh("mcp", "tools", "Missing"), /keeps no MCP server by that name/);
  await assert.rejects(mesh("mcp", "sign-in", "Notes", "--address", "http://127.0.0.1:1/callback?code=c&state=s"), /No sign-in to that MCP server is under way/);
  await mesh("mcp", "use", "Notes");
  assert.match(last(), /Your own sessions now have Notes's tools, named notes_\.\.\., in every workspace/);
  await mesh("mcp");
  assert.match(last(), /used in your own sessions, in every workspace/);
  await mesh("mcp", "use", "Notes", "--off");
  assert.match(last(), /no longer use Notes/);
  await mesh("mcp", "lend", "Team", "Notes");
  assert.match(last(), /now have Notes's tools, named notes_\.\.\./);
  await mesh("offers", "Team");
  assert.match(last(), /MCP server Notes, at https:\/\/mcp\.example\.test, whose tools start with notes_\n {2}offered by .*, accepted by/);
  await mesh("disable", "Team", "Notes");
  assert.match(last(), /Disabled the MCP server Notes/);
  assert.equal((await running.sessions.workspace(ws)).remoteTools, undefined, "a server an owner disabled gives sessions no tools");
  await mesh("accept", "Team", "Notes");
  last();

  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await running.logs.enrolCode());
  await until(async () => { await ana.client.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 1 && Boolean(hosts[0]!.address), "the app knowing where its person's host is reached");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app keeping the workspace");
  const declined = (status: number, code: string, text?: RegExp) => (error: unknown) => error instanceof ApiError && error.status === status && error.code === code && (!text || text.test(error.message));
  const listed = await ana.api<{ connections: { id: string; name: string; signIn: string; connectorId: string; tools: { name: string; readOnly: boolean }[] }[]; hosts: { reached: boolean }[] }>("/api/mcp-connections");
  assert.deepEqual(listed.connections.map(item => [item.name, item.signIn, item.connectorId, item.tools.map(tool => [tool.name, tool.readOnly])]), [["Notes", "header", running.device, [["echo", true], ["write.note", false]]]]);
  assert.ok(!JSON.stringify(listed).includes("key-123"));
  const lent = await ana.api<{ servers: { connectionId: string; name: string; prefix: string; state: string; mine: boolean; used: boolean }[]; answers: boolean }>(`/api/workspaces/${ws}/mcp-servers`);
  assert.deepEqual([lent.servers.map(item => [item.connectionId, item.name, item.prefix, item.state, item.mine, item.used]), lent.answers], [[[listed.connections[0]!.id, "Notes", "notes", "accepted", true, true]], true]);
  await assert.rejects(ana.api("/api/mcp-connections", { method: "POST", body: { name: "Bad", url: "ftp://x" } }), declined(400, "refused", /https:\/\//));
  const own = (on: unknown) => ana.api<{ connection: { ownSessions: boolean } }>(`/api/mcp-connections/${listed.connections[0]!.id}/own-sessions`, { method: "PUT", body: { on } });
  assert.equal((await own(true)).connection.ownSessions, true);
  assert.equal((await running.sessions.mcp.get(listed.connections[0]!.id))?.ownSessions, true, "the app turns it on, on the host that keeps the server");
  await assert.rejects(own("yes"), (error: unknown) => error instanceof ApiError && error.status === 400);
  assert.equal((await own(false)).connection.ownSessions, false);
  const second = await ana.api<{ connection: { id: string; name: string; error?: string } }>("/api/mcp-connections", { method: "POST", body: { name: "Second notes", url: MCP, signIn: { method: "header", name: "X-Api-Key", value: "key-123" } } });
  assert.deepEqual([second.connection.name, second.connection.error], ["Second notes", undefined]);
  assert.equal((await ana.api<{ lent: { accepted: boolean }; prefix: string }>(`/api/workspaces/${ws}/mcp-servers/${second.connection.id}`, { method: "PUT" })).prefix, "secondnotes");
  await until(async () => { await running.sync(); return running.sessions.workspace(ws); }, answer => answer.remoteServers?.length === 2, "the host hearing of the second server its person lent from the app");
  const lentState = async () => (await ana.api<{ servers: { id: string; connectionId: string; state: string; used: boolean }[] }>(`/api/workspaces/${ws}/mcp-servers`)).servers.find(item => item.connectionId === second.connection.id)!;
  for (const [answer, used] of [["disabled", false], ["disallowed", false], ["accepted", true]] as const) {
    await ana.api(`/api/workspaces/${ws}/offers/${(await lentState()).id}`, { method: "PUT", body: { answer } });
    assert.deepEqual([(await lentState()).state, (await lentState()).used], [answer, used], "an owner answers a lent server from the app as any offer");
  }
  assert.deepEqual(await ana.api(`/api/workspaces/${ws}/mcp-servers/${second.connection.id}`, { method: "DELETE" }), { ok: true });
  await assert.rejects(ana.api(`/api/mcp-connections/${"0".repeat(16)}`, { method: "DELETE" }), declined(404, "not_found"));
  assert.equal((await ana.api<{ removed: boolean }>(`/api/mcp-connections/${second.connection.id}`, { method: "DELETE" })).removed, true);

  await mesh("mcp", "remove", "Notes");
  assert.match(last(), /Forgot Notes and what it signed in with\. Withdrew it from 1 workspace it was lent to\./);
  await mesh("mcp");
  assert.match(last(), /keeps no MCP server/);
});
