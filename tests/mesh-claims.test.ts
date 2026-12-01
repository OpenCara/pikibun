import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gistProves } from "../apps/runner/src/mesh/claims.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor, type MeshMember } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { decodeMeshCode } from "../packages/shared/src/mesh.js";
import { askOwn } from "../packages/shared/src/mesh-asks.js";
import { claimProof, claimText, githubClaim, githubClaimValue, GITHUB_CLAIM_SETTING } from "../packages/shared/src/mesh-claims.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import type { UserProfile } from "../packages/shared/src/types.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 120_000 };

setTimeout(() => { process.stderr.write("tests/mesh-claims.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-claims.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-claims-")));
  if (process.platform !== "win32") await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string): Promise<Host> {
  const directory = await temporary(t);
  const mesh = await HostMesh.start(directory, { ...loopback, name });
  t.after(() => mesh.close());
  return Object.assign(mesh, { directory });
}

interface App extends MeshDoor { client: MeshClient }

async function app(t: TestContext, name: string): Promise<App> {
  const storage = memoryStorage();
  const client = await MeshClient.open({ transport: irohTransport(), storage, name, relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  return { client, ...createMeshDoor({ client, keep: storage.keep, askMs: 3_000 }) };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 400): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const identity = (seed: string) => Buffer.alloc(32, seed).toString("base64url");
const GIST = "0123456789abcdef0123456789abcdef";

interface Gist { owner: { login: string; id: number } | null; public: boolean; files: Record<string, { content: string; truncated?: boolean }> }

function github(t: TestContext, state: { gists: Map<string, Gist>; tokens: Map<string, { login: string; id: number; gists: boolean }>; asked: string[] }): void {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "api.github.com") return real(input, init);
    const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "");
    const user = token ? state.tokens.get(token) : undefined;
    state.asked.push(`${init?.method ?? "GET"} ${url.pathname}${token ? " with a token" : ""}`);
    if (url.pathname === "/user") return user ? Response.json({ login: user.login, id: user.id }) : Response.json({}, { status: 401 });
    if (url.pathname === "/gists" && init?.method === "POST") {
      if (!user?.gists) return Response.json({ message: "Resource not accessible by personal access token" }, { status: 403 });
      const sent = JSON.parse(String(init.body)) as { public: boolean; files: Gist["files"] };
      const id = `${state.gists.size}`.padStart(32, "a");
      state.gists.set(id, { owner: { login: user.login, id: user.id }, public: sent.public, files: sent.files });
      return Response.json({ id }, { status: 201 });
    }
    const gist = state.gists.get(url.pathname.replace("/gists/", ""));
    return gist ? Response.json(gist) : Response.json({ message: "Not Found" }, { status: 404 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
}

test("a claim is a setting that names an account and a gist, and nothing else is one", () => {
  const claim = { login: "ada-l", id: 7, gist: GIST };
  assert.deepEqual(githubClaim({ [GITHUB_CLAIM_SETTING]: githubClaimValue(claim) }), claim);
  for (const invalid of [undefined, "ada-l", { login: "ada-l", id: 7 }, { ...claim, gist: "not-hex" }, { ...claim, login: "-ada" }, { ...claim, login: "a".repeat(40) }, { ...claim, id: 0 }, { ...claim, id: "7" }, { ...claim, more: 1 }]) {
    assert.equal(githubClaim({ [GITHUB_CLAIM_SETTING]: invalid }), undefined, JSON.stringify(invalid));
  }
  assert.equal(githubClaim(undefined), undefined);
  assert.ok(claimText(identity("p")).split("\n").includes(claimProof(identity("p"))), "the text a gist holds has the line a host looks for, on a line of its own");
});

test("a gist proves a claim when it is public, the account's own, and names the identity on a line of its own", bounded, async t => {
  const person = identity("p");
  const state = { gists: new Map<string, Gist>(), tokens: new Map<string, { login: string; id: number; gists: boolean }>(), asked: [] as string[] };
  github(t, state);
  const claim = { login: "ada-l", id: 7, gist: GIST };
  const gist = (change: Partial<Gist> = {}): Gist => ({ owner: { login: "Ada-L", id: 7 }, public: true, files: { "pikibun.md": { content: claimText(person) } }, ...change });
  const checked = async (found: Gist | undefined) => { if (found) state.gists.set(GIST, found); else state.gists.delete(GIST); return gistProves(claim, person); };
  assert.deepEqual(await checked(gist()), { verified: true }, "an account's name is one whatever its case");
  assert.deepEqual(await checked(undefined), { verified: false, reason: "GitHub has no such gist" });
  assert.deepEqual(await checked(gist({ owner: { login: "ada-l", id: 8 } })), { verified: false, reason: "The gist is another account's" }, "an account renamed and its name taken by another is told apart by its number");
  assert.deepEqual(await checked(gist({ owner: { login: "eve", id: 7 } })), { verified: false, reason: "The gist is another account's" });
  assert.deepEqual(await checked(gist({ owner: null })), { verified: false, reason: "The gist is another account's" });
  assert.equal((await checked(gist({ public: false }))).verified, false);
  assert.equal((await checked(gist({ files: { "x.md": { content: `see ${claimProof(person)} here` } } }))).verified, false, "the line stands alone: a gist that quotes it in a sentence proves nothing");
  assert.equal((await checked(gist({ files: { "x.md": { content: claimProof(identity("q")) } } }))).verified, false, "another identity's line proves nothing of this one");
  assert.equal((await checked(gist({ files: { "x.md": { content: claimText(person), truncated: true } } }))).verified, false);
  assert.ok(state.asked.every(line => line === `GET /gists/${GIST}`), "a public gist is read with no token");
});

test("a host publishes its person's claim with the token it keeps, and checks another person's for its own person's devices", bounded, async t => {
  const state = { gists: new Map<string, Gist>(), tokens: new Map<string, { login: string; id: number; gists: boolean }>(), asked: [] as string[] };
  github(t, state);
  const [ana, bo] = await Promise.all([host(t, "Ana's host"), host(t, "Bo's host")]);
  const ws = await ana.logs.foundWorkspace("Team");
  const code = decodeMeshCode(await ana.logs.inviteCode(ws, "member"));
  assert.ok(code?.kind === "join");
  await bo.logs.join(code);
  const refused = (status: number, said: RegExp) => (error: unknown) => (error as { status?: number }).status === status && said.test((error as Error).message);

  await assert.rejects(ana.sessions.claims.claim({}), refused(409, /keeps no token for github\.com/));
  const token = `ghp_${"a".repeat(36)}`;
  await ana.sessions.credentials.add({ host: "github.com", token, account: "ada" }, Date.now, ana.device);
  state.tokens.set(token, { login: "ada-l", id: 7, gists: false });
  await assert.rejects(ana.sessions.claims.claim({}), refused(403, /can't make a gist/), "a token that may not make gists says how to make one by hand");
  state.tokens.set(token, { login: "ada-l", id: 7, gists: true });
  const made = await ana.sessions.claims.claim({});
  assert.deepEqual([made.claim?.login, made.claim?.id, made.proof], ["ada-l", 7, claimProof(ana.person)]);
  const gist = state.gists.get(made.claim!.gist)!;
  assert.deepEqual([gist.public, Object.keys(gist.files), gist.files["pikibun.md"]!.content], [true, ["pikibun.md"], claimText(ana.person)]);
  assert.deepEqual(githubClaim((await ana.logs.me()).state.settings), made.claim, "the claim is a setting of the person's own log");

  await until(async () => githubClaim((await bo.logs.store.user(ana.person))?.settings), found => found !== undefined, "the claim reaching a co-member's host");
  const checked = await bo.sessions.claims.check([ana.person, bo.person, "not a person"]);
  assert.deepEqual([checked[ana.person]?.login, checked[ana.person]?.verified, checked[bo.person]], ["ada-l", true, null], "a co-member's host reads the gist itself, and someone who claims nothing is nobody on GitHub");
  const asked = state.asked.length;
  await bo.sessions.claims.check([ana.person]);
  assert.equal(state.asked.length, asked, "a claim that held is believed for an hour");

  state.gists.delete(made.claim!.gist);
  await ana.sessions.claims.claim({ remove: true });
  assert.equal(githubClaim((await ana.logs.me()).state.settings), undefined);
  state.gists.set(GIST, { owner: { login: "ada-l", id: 7 }, public: true, files: { "notes.md": { content: `mine\n${claimProof(ana.person)}\n` } } });
  await assert.rejects(ana.sessions.claims.claim({ gist: "nope" }), refused(400, /named by its ID/));
  await assert.rejects(ana.sessions.claims.claim({ gist: "f".repeat(32) }), refused(404, /no such gist/));
  state.gists.set("e".repeat(32), { owner: { login: "ada-l", id: 7 }, public: true, files: { "notes.md": { content: claimProof(bo.person) } } });
  await assert.rejects(ana.sessions.claims.claim({ gist: "e".repeat(32) }), refused(422, /no line that says exactly/));
  assert.deepEqual((await ana.sessions.claims.claim({ gist: GIST })).claim, { login: "ada-l", id: 7, gist: GIST }, "a gist its person made by hand is taken once the host has read it");

  const answer = await askOwn(bo.endpoint, bo.person, ana.address(), "claims-check", { people: [ana.person] }).catch((error: unknown) => error);
  assert.equal((answer as { status?: number }).status, 404, "a host checks claims for its own person's devices");
});

test("pikibun mesh claim github names the account, members shows it, and the app's door shows what a host confirmed", bounded, async t => {
  const state = { gists: new Map<string, Gist>(), tokens: new Map<string, { login: string; id: number; gists: boolean }>(), asked: [] as string[] };
  github(t, state);
  const directory = await temporary(t);
  const said: string[] = [];
  const mesh = (...args: string[]) => meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { said.push(text); }, 1_000, () => Promise.resolve(token));
  const last = () => said.splice(0).join("");
  const token = `ghp_${"b".repeat(36)}`;
  state.tokens.set(token, { login: "grace", id: 9, gists: true });
  await mesh("create", "Team");
  await assert.rejects(mesh("claim", "github"), /keeps no token for github\.com/);
  await mesh("credential", "github.com");
  last();
  await mesh("claim", "github");
  assert.match(last(), /says you are grace on GitHub, with https:\/\/gist\.github\.com\/grace\/[0-9a-f]{32} to show for it/);
  await mesh("members", "Team");
  assert.match(last(), /grace on GitHub, as a gist of theirs says/);
  for (const gist of state.gists.values()) gist.public = false;
  await mesh("claim", "github", "--remove");
  assert.match(last(), /no longer names a GitHub account/);
  await mesh("members", "Team");
  assert.doesNotMatch(last(), /GitHub/);

  const mine = await host(t, "Ana's host");
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await mine.logs.enrolCode());
  await until(async () => { await ana.client.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 1 && Boolean(hosts[0]!.address), "the app knowing where its person's host is reached");
  const ws = await mine.logs.foundWorkspace("Studio");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app keeping the workspace");
  const declined = (status: number, code: string) => (error: unknown) => error instanceof ApiError && error.status === status && error.code === code;
  assert.equal((await ana.api<{ user: UserProfile }>("/api/me")).user.githubLogin, null);
  await assert.rejects(ana.api("/api/me/claims/github", { method: "PUT", body: { gist: 7 } }), declined(400, "invalid_input"));
  await assert.rejects(ana.api("/api/me/claims/github", { method: "PUT", body: {} }), declined(409, "refused"), "a host with no token for github.com publishes nothing");
  const other = `ghp_${"c".repeat(36)}`;
  state.tokens.set(other, { login: "ada-l", id: 7, gists: true });
  await mine.sessions.credentials.add({ host: "github.com", token: other, account: "ada" }, Date.now, mine.device);
  const claimed = await ana.api<{ claim: { login: string; gist: string }; proof: string }>("/api/me/claims/github", { method: "PUT", body: {} });
  assert.deepEqual([claimed.claim.login, claimed.proof], ["ada-l", claimProof(mine.person)]);
  await until(async () => { await ana.client.sync(); return ana.api<{ user: UserProfile }>("/api/me"); }, found => found.user.githubLogin === "ada-l", "the app reading its person's claim from their log");
  const listed = await until(() => ana.api<{ members: MeshMember[] }>(`/api/workspaces/${ws}/members`), found => found.members[0]?.githubLogin === "ada-l", "the members list showing what a host confirmed");
  assert.equal(listed.members.length, 1);
  assert.deepEqual(await ana.api("/api/me/claims/github", { method: "DELETE" }), { ok: true });
  assert.equal((await ana.api<{ user: UserProfile }>("/api/me")).user.githubLogin, null);
});
