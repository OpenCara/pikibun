import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { RunnerRuntime, type HostedSession } from "../apps/runner/src/mesh/runtime.js";
import { HostSources } from "../apps/runner/src/mesh/sources/store.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { RunnerError } from "../apps/runner/src/protocol.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import type { Json } from "../packages/shared/src/log-rules.js";
import { decodeMeshCode, type MeshModel, type MeshRequest } from "../packages/shared/src/mesh.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { offeredSource, sourceOfferId, sourceOfferName, sourceOfferValue, workspaceSources, type LentSource } from "../packages/shared/src/mesh-offers.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import type { SourceReadView } from "../packages/shared/src/sources.js";
import type { SessionView, WorkspaceRole } from "../packages/shared/src/types.js";
import type { WorkspaceLogState, WorkspaceOffer } from "../packages/shared/src/workspace-log.js";
import { bash, git } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 120_000 };
const sessions = { timeout: 180_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };
const TOKEN = `ntn_${"a".repeat(40)}`;
const PAGE = "11111111-2222-3333-4444-555555555555";
const CHILD = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const OUTSIDE = "99999999-8888-7777-6666-555555555555";

setTimeout(() => { process.stderr.write("tests/mesh-documents.test.ts: still running after 420s\n"); process.exit(1); }, 420_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-documents.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

interface Notion { asked: string[]; tokens: Set<string> }

function notion(t: TestContext): Notion {
  const state: Notion = { asked: [], tokens: new Set([TOKEN]) };
  const real = globalThis.fetch;
  const title = (text: string) => ({ Name: { type: "title", title: [{ plain_text: text }] } });
  const pages: Record<string, unknown> = {
    [PAGE]: { object: "page", id: PAGE, url: `https://www.notion.so/Handbook-${PAGE.replace(/-/g, "")}`, last_edited_time: "2026-11-30T10:00:00.000Z", parent: { type: "workspace", workspace: true }, properties: title("Handbook") },
    [CHILD]: { object: "page", id: CHILD, url: `https://www.notion.so/Onboarding-${CHILD.replace(/-/g, "")}`, last_edited_time: "2026-11-29T10:00:00.000Z", parent: { type: "page_id", page_id: PAGE }, properties: title("Onboarding") },
    [OUTSIDE]: { object: "page", id: OUTSIDE, url: `https://www.notion.so/Payroll-${OUTSIDE.replace(/-/g, "")}`, last_edited_time: "2026-11-28T10:00:00.000Z", parent: { type: "workspace", workspace: true }, properties: title("Payroll") },
  };
  const blocks: Record<string, unknown[]> = {
    [PAGE]: [
      { id: "b1", type: "heading_1", heading_1: { rich_text: [{ plain_text: "How we work" }] } },
      { id: "b2", type: "paragraph", paragraph: { rich_text: [{ plain_text: "Ship small, " }, { plain_text: "often", annotations: { bold: true } }, { plain_text: "." }] } },
      { id: CHILD, type: "child_page", child_page: { title: "Onboarding" } },
    ],
    [CHILD]: [{ id: "c1", type: "to_do", to_do: { checked: true, rich_text: [{ plain_text: "Read the handbook" }] } }],
    [OUTSIDE]: [{ id: "o1", type: "paragraph", paragraph: { rich_text: [{ plain_text: "Salaries" }] } }],
  };
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "api.notion.com") return real(input, init);
    const path = url.pathname.replace(/^\/v1/, "");
    state.asked.push(`${init?.method ?? "GET"} ${path}`);
    const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "");
    if (!token || !state.tokens.has(token)) return Response.json({ object: "error", status: 401 }, { status: 401 });
    if (path === "/users/me") return Response.json({ object: "user", name: "Team bot", bot: { workspace_name: "Acme" } });
    const page = /^\/pages\/([0-9a-f-]+)$/.exec(path)?.[1];
    if (page) return pages[page] ? Response.json(pages[page]) : Response.json({ object: "error" }, { status: 404 });
    const children = /^\/blocks\/([0-9a-f-]+)\/children$/.exec(path)?.[1];
    if (children) return Response.json({ results: blocks[children] ?? [], has_more: false });
    return Response.json({ object: "error" }, { status: 404 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  return state;
}

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-documents-")));
  if (process.platform !== "win32") await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, options: { serves?: boolean; directory?: string } = {}): Promise<Host> {
  const directory = options.directory ?? await temporary(t);
  const mesh = await HostMesh.start(directory, {
    ...loopback, name,
    ...(options.serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, unsandboxed: true },
      }, authority),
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

test("a document is lent by an offer that names what it is and where, and a workspace reads the ones accepted", () => {
  const id = sourceOfferId("notion", PAGE);
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.notEqual(id, sourceOfferId("google-drive", PAGE), "one item of two providers is two sources");
  const lent: LentSource = { id, provider: "notion", item: PAGE, type: "page", title: "Handbook", url: "https://www.notion.so/Handbook" };
  const value = sourceOfferValue(lent);
  assert.deepEqual(offeredSource({ name: sourceOfferName(id), value }), lent);
  assert.equal(offeredSource({ name: sourceOfferName("0".repeat(16)), value }), undefined, "an offer is named after the item it lends");
  const changes: Record<string, Json>[] = [{ provider: "wiki" }, { type: "blog" }, { title: "" }, { title: "a\nb" }, { url: "http://www.notion.so/x" }, { url: "javascript:alert(1)" }, { item: "" }, { extra: 1 }, { kind: "mcp" }];
  for (const change of changes) assert.equal(offeredSource({ name: sourceOfferName(id), value: { ...value as Record<string, Json>, ...change } }), undefined, JSON.stringify(change));
  const [ana, bo, gone] = [identity("a"), identity("b"), identity("g")];
  const offer = (seed: string, member: string, item: string, answer?: WorkspaceOffer["answer"]): WorkspaceOffer => ({
    id: identity(seed), member, name: sourceOfferName(sourceOfferId("notion", item)), value: sourceOfferValue({ provider: "notion", item, type: "page", title: item, url: "https://www.notion.so/x" }), ...(answer ? { answer, by: ana } : {}),
  });
  const kept = state({ [ana]: "owner", [bo]: "member" }, [offer("1", bo, "one"), offer("2", ana, "one", "accepted"), offer("3", bo, "one", "accepted"), offer("4", bo, "two", "disabled"), offer("5", gone, "three", "accepted"), offer("6", bo, "four", "accepted")]);
  assert.deepEqual(workspaceSources(kept).map(item => [item.source.item, item.offer.member === ana]), [["one", true], ["four", false]], "accepted ones of people who are still members, the first signed where two lend one item");
});

test("a host keeps a document account by its secret, finds what a link names, and reads it and what is under it", bounded, async t => {
  const api = notion(t);
  const directory = await temporary(t);
  const sources = new HostSources(directory, () => Date.UTC(2026, 11, 1));
  await assert.rejects(sources.connect("dropbox", { provider: "dropbox" }), refusedRunner(400, /signs in on its own page: sign in under the host's document accounts in the app/));
  await assert.rejects(sources.connect("tencent-docs", { provider: "tencent-docs" }), refusedRunner(400, /Tencent Docs only lets a registered website sign in/));
  await assert.rejects(sources.connect("notion", { provider: "notion", token: "short" }), refusedRunner(400, /internal integration secret/));
  await assert.rejects(sources.connect("notion", { provider: "notion", token: `ntn_${"z".repeat(40)}` }), refusedRunner(403, /rejected the account/));
  assert.deepEqual(await sources.connect("notion", { provider: "notion", token: TOKEN }), { provider: "notion", method: "secret", name: "Acme", createdAt: "2026-12-01T00:00:00.000Z" });
  assert.deepEqual(await sources.list(), [{ provider: "notion", method: "secret", name: "Acme", createdAt: "2026-12-01T00:00:00.000Z" }], "a host says which accounts it keeps, and never their secrets");
  if (process.platform !== "win32") assert.equal((await stat(join(directory, "sources", "notion.json"))).mode & 0o777, 0o600);
  assert.match(await readFile(join(directory, "sources", "notion.json"), "utf8"), new RegExp(TOKEN));
  await assert.rejects(sources.resolve("google-drive", "https://drive.google.com/drive/folders/abcdefghijklmnop"), refusedRunner(409, /keeps no Google Drive account/));

  await assert.rejects(sources.resolve("notion", "https://example.com/not-notion"), refusedRunner(400, /link of a Notion page or database/));
  const root = await sources.resolve("notion", `https://www.notion.so/Handbook-${PAGE.replace(/-/g, "")}`);
  assert.deepEqual(root, { id: PAGE, type: "page", title: "Handbook", url: `https://www.notion.so/Handbook-${PAGE.replace(/-/g, "")}` });
  const whole = await sources.read("notion", root, null);
  assert.deepEqual([whole.source, whole.kind, whole.title, whole.content, whole.entries, whole.truncated],
    ["Handbook", "notion", "Handbook", "# How we work\nShip small, **often**.\n[Page: Onboarding] (id aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee)", [{ id: CHILD, type: "page", title: "Onboarding" }], false]);
  const under = await sources.read("notion", root, CHILD);
  assert.deepEqual([under.title, under.content], ["Onboarding", "- [x] Read the handbook"]);
  await assert.rejects(sources.read("notion", root, OUTSIDE), refusedRunner(403, /not under this source/), "a source is the item that was lent and what is under it, and nothing beside it");
  assert.equal(await sources.remove("notion"), true);
  assert.equal(await sources.remove("notion"), false);
  assert.ok(api.asked.includes("GET /users/me"));
});

test("a host signs in to a document provider on its page, which comes back to the host or is pasted, and refreshes the token", bounded, async t => {
  const real = globalThis.fetch;
  const asked: { path: string; body: URLSearchParams }[] = [];
  let issued = 0;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host === "login.microsoftonline.com") {
      const body = new URLSearchParams(String(init?.body ?? ""));
      asked.push({ path: url.pathname, body });
      return body.get("scope") ? Response.json({ access_token: "graph-1", refresh_token: "graph-refresh", expires_in: 3600 }) : Response.json({ error: "invalid_request", error_description: "AADSTS900144" }, { status: 400 });
    }
    if (url.host === "graph.microsoft.com") return Response.json({ mail: "ana@contoso.com" });
    if (url.host !== "api.dropboxapi.com") return real(input, init);
    if (url.pathname === "/oauth2/token") {
      const body = new URLSearchParams(String(init?.body ?? ""));
      asked.push({ path: url.pathname, body });
      if (body.get("code") === "refused") return Response.json({ error: "invalid_grant" }, { status: 400 });
      issued++;
      return Response.json({ access_token: `access-${issued}`, ...(body.get("grant_type") === "authorization_code" ? { refresh_token: "refresh-1" } : {}), expires_in: 14_400 });
    }
    if (url.pathname === "/2/users/get_current_account") return Response.json({ email: "ana@example.com", name: { display_name: "Ana" } });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  let now = Date.UTC(2026, 11, 1);
  const directory = await temporary(t);
  const none = new HostSources(directory, () => now, { env: {}, callbackPort: 0 });
  assert.deepEqual(none.oauth.offered(), [], "a build that carries no client, on a host whose person set none, signs in to nothing");
  await assert.rejects(none.signIn("dropbox"), refusedRunner(409, /no Dropbox sign-in.*PIKIBUN_DROPBOX_CLIENT_ID/));
  const sources = new HostSources(directory, () => now, { env: { PIKIBUN_DROPBOX_CLIENT_ID: "dropbox-app", PIKIBUN_NOTION_CLIENT_ID: "notion-app" }, callbackPort: 0 });
  t.after(() => sources.oauth.close());
  assert.deepEqual(sources.oauth.offered(), ["dropbox"], "Notion needs its client's secret as well");
  await assert.rejects(sources.signIn("tencent-docs"), refusedRunner(400));
  await assert.rejects(sources.finishSignIn("http://127.0.0.1/callback?code=x&state=y"), refusedRunner(409, /No sign-in/));

  const started = await sources.signIn("dropbox");
  const page = new URL(started.url);
  assert.equal(page.origin + page.pathname, "https://www.dropbox.com/oauth2/authorize");
  assert.match(started.redirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.deepEqual([page.searchParams.get("client_id"), page.searchParams.get("redirect_uri"), page.searchParams.get("code_challenge_method")], ["dropbox-app", started.redirect, "S256"]);
  const state = page.searchParams.get("state")!;
  await assert.rejects(sources.finishSignIn("not an address"), refusedRunner(400, /starts with http:\/\/127\.0\.0\.1/));
  await assert.rejects(sources.finishSignIn(`${started.redirect}?code=abc&state=forged`), refusedRunner(400, /isn't the one this sign-in ends at/));

  const back = await real(`${started.redirect}?code=abc&state=${encodeURIComponent(state)}`);
  assert.equal(back.status, 200);
  assert.match(await back.text(), /Signed in to Dropbox/);
  const exchange = asked.at(-1)!.body;
  assert.deepEqual([exchange.get("grant_type"), exchange.get("code"), exchange.get("redirect_uri"), exchange.get("client_id"), exchange.get("client_secret")], ["authorization_code", "abc", started.redirect, "dropbox-app", null]);
  assert.ok((exchange.get("code_verifier") ?? "").length >= 43);
  assert.deepEqual(await sources.list(), [{ provider: "dropbox", method: "oauth", name: "ana@example.com", createdAt: "2026-12-01T00:00:00.000Z" }]);
  if (process.platform !== "win32") assert.equal((await stat(join(directory, "sources", "dropbox.json"))).mode & 0o777, 0o600);
  await assert.rejects(sources.finishSignIn(`${started.redirect}?code=abc&state=${encodeURIComponent(state)}`), refusedRunner(409, /No sign-in/), "a sign-in finishes once");

  const again = await sources.signIn("dropbox");
  const pasted = await sources.finishSignIn(`${again.redirect}?code=def&state=${encodeURIComponent(new URL(again.url).searchParams.get("state")!)}`);
  assert.deepEqual([pasted.provider, pasted.method, pasted.name], ["dropbox", "oauth", "ana@example.com"], "where the page couldn't come back, its pasted address finishes it");
  const third = await sources.signIn("dropbox");
  await assert.rejects(sources.finishSignIn(`${third.redirect}?code=refused&state=${encodeURIComponent(new URL(third.url).searchParams.get("state")!)}`), (error: unknown) => (error as { status?: number }).status === 403 && /rejected/.test(String((error as Error).message)));

  assert.equal(await sources.oauth.refreshed("dropbox", { mode: "oauth", accessToken: "access-2", refreshToken: "refresh-1", expiresAt: now + 4 * 3_600_000 }), null, "a token far from expiring isn't refreshed");
  now += 4 * 3_600_000;
  const fresh = await sources.oauth.refreshed("dropbox", { mode: "oauth", accessToken: "access-2", refreshToken: "refresh-1", expiresAt: now + 30_000 });
  assert.deepEqual(fresh, { mode: "oauth", accessToken: `access-${issued}`, refreshToken: "refresh-1", expiresAt: now + 14_400_000 }, "a refresh keeps the refresh token the provider didn't replace");
  assert.deepEqual([asked.at(-1)!.body.get("grant_type"), asked.at(-1)!.body.get("refresh_token")], ["refresh_token", "refresh-1"]);

  const microsoft = new HostSources(directory, () => now, { env: { PIKIBUN_ONEDRIVE_CLIENT_ID: "entra-app" }, callbackPort: 0 });
  t.after(() => microsoft.oauth.close());
  const signing = await microsoft.signIn("onedrive");
  assert.equal(new URL(signing.url).searchParams.get("scope"), "offline_access User.Read Files.Read.All", "no scope that only an administrator grants");
  const onedrive = await microsoft.finishSignIn(`${signing.redirect}?code=ms&state=${encodeURIComponent(new URL(signing.url).searchParams.get("state")!)}`);
  assert.deepEqual([onedrive.provider, onedrive.name], ["onedrive", "ana@contoso.com"]);
  assert.equal(asked.at(-1)!.body.get("scope"), "offline_access User.Read Files.Read.All", "Microsoft's token endpoint is told the scope");
  await microsoft.oauth.refreshed("onedrive", { mode: "oauth", accessToken: "graph-1", refreshToken: "graph-refresh", expiresAt: now });
  assert.deepEqual([asked.at(-1)!.body.get("grant_type"), asked.at(-1)!.body.get("scope")], ["refresh_token", "offline_access User.Read Files.Read.All"]);
});

test("a member lends a workspace a document, and a session on another member's host reads it through the lender's", bounded, async t => {
  const api = notion(t);
  const [ana, bo, cy, eve] = await Promise.all([host(t, "Ana's host"), host(t, "Bo's host"), host(t, "Cy's host"), host(t, "Eve's host")]);
  const ws = await ana.logs.foundWorkspace("Team");
  await joins(ana, ws, bo, "member");
  await joins(ana, ws, cy, "viewer");
  await assert.rejects(ana.sessions.lendSource(ws, "notion", PAGE, true), refused(409, /keeps no Notion account/));
  await ana.sessions.sources.connect("notion", { provider: "notion", token: TOKEN });
  await assert.rejects(ana.sessions.lendSource(ws, "notion", "not a link", true), refused(400));
  const lent = await ana.sessions.lendSource(ws, "notion", PAGE, true);
  const id = sourceOfferId("notion", PAGE);
  assert.deepEqual([lent.offered, lent.accepted, lent.source], [true, true, { id, provider: "notion", item: PAGE, type: "page", title: "Handbook", url: `https://www.notion.so/Handbook-${PAGE.replace(/-/g, "")}` }]);

  const session = (owner: string): HostedSession => ({ id: `s${randomBytes(16).toString("hex")}`, workspace: ws, owner, title: "Reads the handbook", createdAt: new Date().toISOString(), model: faux });
  assert.deepEqual((await ana.sessions.egress(session(ana.person))).sources, [{ id, kind: "notion", type: "page", title: "Handbook" }], "a session is told which documents its workspace reads");
  const off = (await ana.sessions.workspace(ws)).extensions.filter(extension => !extension.enabled).map(extension => extension.source);
  assert.ok(!off.includes("piki:notion") && off.includes("piki:google-drive"), "and has the tool that reads them for the kinds it has, and no other");

  const mine = await ana.sessions.brokered(session(ana.person), "sources/read", { source: id }) as SourceReadView;
  assert.match(mine.content ?? "", /Ship small/);
  await until(async () => { await bo.sync(); return workspaceSources((await bo.logs.store.workspace(ws))!).length; }, count => count === 1, "the offer reaching another member's host");
  const before = api.asked.length;
  const theirs = await bo.sessions.brokered(session(bo.person), "sources/read", { source: id, item: CHILD }) as SourceReadView;
  assert.deepEqual([theirs.source, theirs.title, theirs.content], ["Handbook", "Onboarding", "- [x] Read the handbook"], "the lender's host reads, with the account it keeps");
  assert.ok(api.asked.length > before);
  assert.ok(!JSON.stringify(theirs).includes(TOKEN));
  await assert.rejects(bo.sessions.brokered(session(bo.person), "sources/read", { source: id, item: OUTSIDE }), refusedRunner(403, /not under this source/));
  await assert.rejects(bo.sessions.brokered(session(bo.person), "sources/read", { source: "0".repeat(16) }), refusedRunner(404, /no such source/));
  await assert.rejects(bo.sessions.brokered(session(bo.person), "sources/read", { source: id, item: "a\nb" }), refusedRunner(400));

  const ask = (asker: Host, owner: string, body: unknown = {}) => asker.endpoint.ask(ana.address(), { type: "lent", person: asker.person, workspace: ws, offer: id, action: "source-read", session: "s1", owner, body: true } as MeshRequest, "session", { body });
  await assert.rejects(ask(eve, eve.person), refused(404), "a host of nobody in the workspace reads nothing");
  await assert.rejects(ask(bo, cy.person), refused(403, /starts no sessions/));
  await assert.rejects(ask(bo, ana.person), refused(403, /from its own person only/));

  api.tokens.clear();
  await assert.rejects(bo.sessions.brokered(session(bo.person), "sources/read", { source: id }), refusedRunner(403, /rejected the account/), "what the provider says of the account reaches the session that asked");
  api.tokens.add(TOKEN);
  assert.deepEqual(await ana.sessions.ownSources("source-remove", { provider: "notion" }), { removed: true, withdrawn: 1 }, "an account that is forgotten takes back what it read");
  await until(async () => { await bo.sync(); return workspaceSources((await bo.logs.store.workspace(ws))!).length; }, count => count === 0, "the withdrawal reaching the other host");
  await assert.rejects(bo.sessions.brokered(session(bo.person), "sources/read", { source: id }), refusedRunner(404));
});

test("a person's document lent to a workspace is read for their own sessions on their other hosts, through the host that keeps the account", bounded, async t => {
  notion(t);
  const [home, laptop] = await Promise.all([host(t, "Ana's host"), host(t, "Ana's laptop")]);
  const code = decodeMeshCode(await home.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  assert.equal(await laptop.logs.enrolWith(code), home.person);
  await until(async () => (await home.logs.me()).state.devices.filter(device => device.address).length, count => count === 2, "each host signing where it is reached");
  const ws = await home.logs.foundWorkspace("Mine");
  await home.sessions.sources.connect("notion", { provider: "notion", token: TOKEN });
  await home.sessions.lendSource(ws, "notion", PAGE, true);
  const id = sourceOfferId("notion", PAGE);
  await until(async () => { await laptop.sync(); return laptop.logs.store.workspace(ws).then(state => (state ? workspaceSources(state).length : 0)); }, count => count === 1, "the offer reaching the laptop");
  assert.equal(await laptop.sessions.sources.has("notion"), false, "the laptop keeps no copy of the account");
  const session: HostedSession = { id: `s${randomBytes(16).toString("hex")}`, workspace: ws, owner: home.person, title: "On the laptop", createdAt: new Date().toISOString(), model: faux };
  const read = await laptop.sessions.brokered(session, "sources/read", { source: id }) as SourceReadView;
  assert.match(read.content ?? "", /Ship small/, "the host that keeps the account reads it");
  assert.ok(!JSON.stringify(read).includes(TOKEN));
});

test("a session reads a lent document with source_read, an item under it, and nothing beside it", sessions, async t => {
  notion(t);
  const ana = await host(t, "Ana's host", { serves: true });
  const bo = await host(t, "Bo's host");
  const ws = await ana.logs.foundWorkspace("Team");
  await joins(ana, ws, bo, "collaborator");
  await ana.sessions.share(ws, true);
  await ana.sessions.sources.connect("notion", { provider: "notion", token: TOKEN });
  await ana.sessions.lendSource(ws, "notion", PAGE, true);
  const id = sourceOfferId("notion", PAGE);
  const session = `s${randomBytes(16).toString("hex")}`;
  await bo.sessions.startAt(ana.address(), { workspace: ws, session, title: "Read the handbook", model: faux });
  const said = async (content: string, shows: RegExp) => {
    assert.equal((await bo.sessions.actAt(ana.address(), session, "submit", { content, requestId: randomBytes(8).toString("hex") })).status, 200);
    return until(async () => ((await bo.sessions.actAt(ana.address(), session, "view", {})).body as { view: SessionView }).view, view => !view.busy && shows.test(texts(view)), `the session showing ${shows}`);
  };
  await said(`TEST_CALL source_read ${JSON.stringify({ source: id })}`, /Ship small, \*\*often\*\*\./);
  await said(`TEST_CALL source_read ${JSON.stringify({ source: id, item: CHILD })}`, /Read the handbook/);
  await said(`TEST_CALL source_read ${JSON.stringify({ source: id, item: OUTSIDE })}`, /not under this source/);
});

test("pikibun mesh source keeps an account and lends what it reads, and the app's door does the same through a host", bounded, async t => {
  notion(t);
  const directory = await temporary(t);
  const said: string[] = [];
  const mesh = (...args: string[]) => meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { said.push(text); }, 1_000, () => Promise.resolve(TOKEN));
  const last = () => said.splice(0).join("");
  await mesh("create", "Team");
  last();
  await mesh("sources");
  assert.match(last(), /keeps no document account/);
  await assert.rejects(mesh("source", "dropbox"), /signs in on its own page: sign in under the host's document accounts in the app/);
  await mesh("source", "notion");
  const kept = last();
  assert.match(kept, /Kept Notion: Acme\./);
  assert.doesNotMatch(kept, new RegExp(TOKEN));
  await mesh("sources");
  assert.match(last(), /Notion: Acme\n {2}kept since /);
  await mesh("source", "lend", "Team", "notion", PAGE);
  assert.match(last(), /now read "Handbook" with source_read, as source [0-9a-f]{16}, through this host/);
  await mesh("offers", "Team");
  assert.match(last(), /Notion page "Handbook", read as source [0-9a-f]{16}\n {2}offered by .*, accepted by/);
  await mesh("source", "lend", "Team", "notion", "Handbook", "--withdraw");
  assert.match(last(), /Withdrew that document/);
  await mesh("source", "notion", "--remove");
  assert.match(last(), /Forgot that account\./);

  const mine = await host(t, "Ana's host");
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await mine.logs.enrolCode());
  await until(async () => { await ana.client.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 1 && Boolean(hosts[0]!.address), "the app knowing where its person's host is reached");
  const ws = await mine.logs.foundWorkspace("Studio");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app keeping the workspace");
  const declined = (status: number, code: string, text?: RegExp) => (error: unknown) => error instanceof ApiError && error.status === status && error.code === code && (!text || text.test(error.message));
  assert.deepEqual(await ana.api("/api/source-accounts"), { accounts: [], oauth: [] });
  await assert.rejects(ana.api("/api/source-accounts/notion", { method: "PUT", body: { token: "short" } }), declined(400, "refused", /integration secret/));
  await assert.rejects(ana.api("/api/source-accounts/notion/oauth/start"), declined(410, "gone", /a host signs in itself/));
  await assert.rejects(ana.api("/api/source-accounts/dropbox/sign-in", { method: "POST", body: {} }), declined(409, "refused", /carries the provider's client/));
  await assert.rejects(ana.api("/api/source-accounts/sign-in/finish", { method: "POST", body: { connectorId: "elsewhere", address: "http://127.0.0.1:38421/callback" } }), declined(404, "not_found"));
  const account = await ana.api<{ provider: string; name: string }>("/api/source-accounts/notion", { method: "PUT", body: { token: TOKEN } });
  assert.deepEqual([account.provider, account.name], ["notion", "Acme"]);
  const accounts = await ana.api<{ accounts: { provider: string; name: string; connectorId: string }[] }>("/api/source-accounts");
  assert.deepEqual(accounts.accounts.map(item => [item.provider, item.name, item.connectorId]), [["notion", "Acme", mine.device]]);
  assert.ok(!JSON.stringify(accounts).includes(TOKEN));
  await assert.rejects(ana.api(`/api/workspaces/${ws}/sources`, { method: "POST", body: { kind: "feishu", target: "x" } }), declined(409, "refused", /keeps an account of that kind/));
  await assert.rejects(ana.api(`/api/workspaces/${ws}/sources`, { method: "POST", body: { kind: "git", target: "x" } }), declined(400, "invalid_input"));
  const added = await ana.api<{ source: { id: string; kind: string; itemId: string; title: string }; lent: { accepted: boolean } }>(`/api/workspaces/${ws}/sources`, { method: "POST", body: { kind: "notion", target: PAGE } });
  assert.deepEqual([added.source.kind, added.source.itemId, added.source.title, added.lent.accepted], ["notion", PAGE, "Handbook", true]);
  const listed = await ana.api<{ sources: { id: string; title: string; state: string; mine: boolean; read: boolean }[]; answers: boolean }>(`/api/workspaces/${ws}/sources`);
  assert.deepEqual([listed.sources.map(item => [item.id, item.title, item.state, item.mine, item.read]), listed.answers], [[[added.source.id, "Handbook", "accepted", true, true]], true]);
  await assert.rejects(ana.api(`/api/workspaces/${ws}/sources/${added.source.id}/read-as`, { method: "PUT", body: { readAs: "members" } }), declined(410, "gone", /account of the member who lent it/));
  assert.deepEqual(await ana.api(`/api/workspaces/${ws}/sources/${added.source.id}`, { method: "DELETE" }), { ok: true });
  assert.deepEqual((await ana.api<{ sources: unknown[] }>(`/api/workspaces/${ws}/sources`)).sources, []);
  assert.deepEqual(await ana.api("/api/source-accounts/notion", { method: "DELETE" }), { ok: true });
  await assert.rejects(ana.api("/api/source-accounts/notion", { method: "DELETE" }), declined(404, "not_found"));
});
