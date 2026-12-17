import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runMeshCommand } from "../apps/runner/src/mesh/control.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { decodeMeshCode, type MeshRequest } from "../packages/shared/src/mesh.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { servedHostKey, servedHosts, servesOn } from "../packages/shared/src/mesh-trust.js";
import { repositoryFromAddress } from "../packages/shared/src/mesh-workspace.js";
import type { UserLogState } from "../packages/shared/src/user-log.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 120_000 };

setTimeout(() => { process.stderr.write("tests/mesh-served.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-served.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-served-")));
  if (process.platform !== "win32") await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, options: { directory?: string; background?: boolean } = {}): Promise<Host> {
  const directory = options.directory ?? await temporary(t);
  const mesh = await HostMesh.start(directory, { ...loopback, name, ...(options.background === undefined ? {} : { background: options.background }) });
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
const refused = (status: number, said?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!said || said.test(error.message));

test("the hosts a person's tokens serve their sessions on are settings of their log, one for each host, that a full device wrote", () => {
  const [first, second, third, device] = [identity("a"), identity("b"), identity("c"), identity("d")];
  const wrote = (...values: [unknown, boolean?][]) => values.map(([value, browser]) => ({ value, by: { device, ...(browser ? { browser: true } : {}) } }));
  const user = { settings: { name: "Bo" }, trustWrites: {
    [servedHostKey(first)]: wrote([true], [null, true]), [servedHostKey(second)]: wrote([true], [false]), [servedHostKey(third)]: wrote([true, true]), "served.nothex": wrote([true]),
  } } as unknown as UserLogState;
  assert.deepEqual(servedHosts(user), [first]);
  assert.deepEqual([servesOn(user, first), servesOn(user, second), servesOn(user, third), servesOn(undefined, first)], [true, false, false, false]);
  assert.deepEqual(servedHosts(undefined), []);
});

test("a person lets their tokens serve their own sessions on another member's host, and only then does their host answer for them", bounded, async t => {
  const directory = await temporary(t);
  const [ana, bo, eve] = await Promise.all([host(t, "Ana's host"), host(t, "Bo's host", { directory, background: true }), host(t, "Eve's host")]);
  const ws = await ana.logs.foundWorkspace("Team");
  await joins(ana, ws, bo, "collaborator");
  await ana.sessions.share(ws, true);
  const repository = (await ana.logs.addRepository(ws, repositoryFromAddress("https://github.com/acme/app")!)).repository;
  await bo.sessions.credentials.add({ host: "github.com", token: `ghp_${"b".repeat(36)}`, account: "bo" }, Date.now, bo.device);
  await until(async () => { await bo.sync(); return (await bo.logs.store.workspace(ws))?.settings; }, settings => Object.keys(settings ?? {}).some(key => key.startsWith("repository.")), "the repository reaching the member's host");
  await until(async () => { await bo.sync(); return (await bo.logs.store.workspace(ws))?.offers.some(offer => offer.answer === "accepted"); }, shared => shared === true, "the member's host hearing that the other host is shared");

  const asks = (owner: string) => ana.endpoint.ask(bo.address(), { type: "through", action: "check", person: ana.person, workspace: ws, session: "s1", owner, repository: repository.id } as MeshRequest, "session");
  await assert.rejects(asks(bo.person), refused(403, /uses no credential of its person's for that/), "a host keeps its person's tokens to itself until that person says otherwise");

  const said: string[] = [];
  const mesh = (...args: string[]) => meshMain([...args, "--state-dir", directory], text => { said.push(text); }, 1_000);
  const last = () => said.splice(0).join("");
  await mesh("served");
  assert.match(last(), /on your own hosts only/);
  await assert.rejects(mesh("serve", eve.device), /No host of someone you share a workspace with matches/);
  await assert.rejects(runMeshCommand(bo.logs, { type: "serve", device: eve.device, served: true }), refused(404, /isn't a host of someone you share a workspace with/));
  await mesh("serve", ana.device.slice(0, 8));
  assert.match(last(), /now serve your own sessions on Ana's host, .*'s: that host asks one of yours, which keeps the tokens/);
  await mesh("served");
  assert.equal(last(), `${ana.device}\n`);
  assert.equal(servesOn((await bo.logs.me()).state, ana.device), true);

  assert.deepEqual((await asks(bo.person)).body, { serves: true }, "the member's host now answers the other for the member's own session");
  await assert.rejects(asks(ana.person), refused(403), "and for nobody else's");
  await mesh("serve", ana.device, "--stop");
  assert.match(last(), /no longer serve your sessions on Ana's host/);
  await assert.rejects(asks(bo.person), refused(403));
});

test("the app says which hosts its person's tokens serve their sessions on", bounded, async t => {
  const [mine, theirs] = await Promise.all([host(t, "My host"), host(t, "Their host")]);
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await mine.logs.enrolCode());
  const ws = await mine.logs.foundWorkspace("Team");
  await joins(mine, ws, theirs, "member");
  await until(async () => { await ana.client.sync(); return ana.client.hosts(ws); }, hosts => hosts.length === 2, "the app knowing both hosts of the workspace");
  const declined = (status: number, code: string) => (error: unknown) => error instanceof ApiError && error.status === status && error.code === code;
  assert.deepEqual(await ana.api("/api/served-hosts"), { hosts: [] });
  await assert.rejects(ana.api(`/api/served-hosts/${identity("x")}`, { method: "PUT" }), declined(404, "refused"));
  await assert.rejects(ana.api(`/api/served-hosts/${mine.device}`, { method: "PUT" }), declined(404, "refused"), "a person's own hosts need no leave");
  assert.deepEqual(await ana.api(`/api/served-hosts/${theirs.device}`, { method: "PUT" }), { ok: true });
  assert.deepEqual(await ana.api("/api/served-hosts"), { hosts: [{ connectorId: theirs.device }] });
  await until(async () => { await mine.sync(); return servesOn((await mine.logs.me()).state, theirs.device); }, served => served, "the person's host hearing of it");
  assert.deepEqual(await ana.api(`/api/served-hosts/${theirs.device}`, { method: "DELETE" }), { ok: true });
  assert.deepEqual(await ana.api("/api/served-hosts"), { hosts: [] });
});
