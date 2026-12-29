import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import type { Api } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import type { Waiting } from "../packages/client/src/mesh-waiting.js";
import { decodeMeshCode } from "../packages/shared/src/mesh.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const bounded = { timeout: 120_000 };
setTimeout(() => { process.stderr.write("tests/mesh-waiting.test.ts: still running after 180s\n"); process.exit(1); }, 180_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-waiting.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

type App = MeshDoor & { client: MeshClient; person: string };

async function host(t: TestContext, name: string): Promise<HostMesh> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-waiting-host-")));
  const mesh = await HostMesh.start(directory, { ...loopback, syncMs: 3_600_000, name });
  t.after(async () => { await mesh.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  return mesh;
}

async function app(t: TestContext, name: string): Promise<App> {
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name, ...loopback, background: false, here: false });
  t.after(() => client.close());
  const { person } = await client.found();
  await client.setName(name);
  return { client, person, ...createMeshDoor({ client, askMs: 2_000 }) };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  for (let attempt = 0; attempt < 400; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const call = <T>(api: Api, method: string, path: string, body?: unknown) => api<T>(path, { method, ...(body === undefined ? {} : { body }) });
const waiting = (door: App) => door.api<Waiting>("/api/waiting");
const nothing: Waiting = { mentions: [], requests: [], offers: [] };

test("what waits beside sessions is a mention until it is answered, and, for an owner or admin, who asks to join and what members offer", bounded, async t => {
  const [keeper, desk] = await Promise.all([host(t, "Keeper"), host(t, "Desk")]);
  const [ana, bo, cy] = await Promise.all([app(t, "Ana"), app(t, "Bo"), app(t, "Cy")]);
  assert.deepEqual(await waiting(ana), nothing, "nothing waits for a person with no workspace");
  const ws = await keeper.logs.foundWorkspace("Team");
  await ana.client.join(await keeper.logs.inviteCode(ws, "admin"));
  await bo.client.join(await keeper.logs.inviteCode(ws, "member"));
  await desk.logs.join(decodeMeshCode(await keeper.logs.inviteCode(ws, "member")) as never);
  const synced = () => Promise.all([keeper.logs.sync(), desk.logs.sync(), ana.client.sync(), bo.client.sync()]);
  for (const door of [ana, bo]) await until(async () => { await synced(); return door.client.hosts(ws); }, found => found.some(item => item.device === keeper.device && item.address), "every app knowing the room's host");
  const at = `/api/workspaces/${ws}`;
  await call(ana.api, "PUT", `${at}/room`, { host: keeper.device });
  await until(async () => { await synced(); return bo.api<{ home: unknown }>(`${at}/room`); }, found => found.home !== null, "the member's app hearing of the room");

  const id = randomBytes(16).toString("base64url");
  await call(bo.api, "POST", `${at}/room/messages`, { id, text: "@Ana is it still 1 October?", people: [ana.person] });
  const asked = await until(() => waiting(ana), found => found.mentions.length === 1, "the mention waiting for whom it names");
  assert.deepEqual(asked.mentions.map(({ at: _at, ...item }) => item), [{ workspaceId: ws, messageId: id, author: bo.person, authorName: "Bo", text: "@Ana is it still 1 October?" }]);
  assert.deepEqual(await waiting(bo), nothing, "and for nobody else");
  await call(ana.api, "POST", `${at}/room/messages`, { id: randomBytes(16).toString("base64url"), text: "Yes.", replyTo: id });
  assert.deepEqual((await waiting(ana)).mentions, [], "her answer ends it at once");

  await desk.logs.shareHost(ws, desk.device, true);
  const offered = await until(async () => { await synced(); return waiting(ana); }, found => found.offers.length === 1, "the offer waiting for the admin");
  assert.deepEqual([offered.offers[0]!.kind, offered.offers[0]!.name], ["host", "Desk"]);
  assert.deepEqual((await waiting(bo)).offers, [], "a member answers no offer");
  await call(ana.api, "PUT", `${at}/offers/${offered.offers[0]!.id}`, { answer: "accepted" });
  assert.deepEqual((await waiting(ana)).offers, []);

  await call(ana.api, "PUT", `${at}/network/requests`, { on: true });
  await synced();
  const { link } = await ana.api<{ link: string }>(`${at}/network/link`);
  await until(() => call<{ state: string }>(cy.api, "POST", "/api/workspaces/ask", { link }).catch(() => ({ state: "" })), found => found.state === "waiting", "the host keeping the request");
  const knocking = await until(() => waiting(ana), found => found.requests.length === 1, "the request waiting for the admin");
  assert.equal(knocking.requests[0]!.person, cy.person);
  assert.deepEqual((await waiting(bo)).requests, []);
  await call(ana.api, "DELETE", `${at}/network/requests/${cy.person}`);
  assert.deepEqual(await until(() => waiting(ana), found => !found.requests.length, "the refusal ending the wait"), nothing);
});

test("a room whose host is off holds up nothing else that waits", bounded, async t => {
  const keeper = await host(t, "Keeper");
  const ana = await app(t, "Ana");
  const ws = await keeper.logs.foundWorkspace("Team");
  await ana.client.join(await keeper.logs.inviteCode(ws, "admin"));
  await until(async () => { await Promise.all([keeper.logs.sync(), ana.client.sync()]); return ana.client.hosts(ws); }, found => found.some(item => item.address), "the app knowing the host");
  await call(ana.api, "PUT", `/api/workspaces/${ws}/room`, { host: keeper.device });
  await keeper.close();
  const from = Date.now();
  assert.deepEqual(await waiting(ana), nothing);
  assert.ok(Date.now() - from < 10_000);
});
