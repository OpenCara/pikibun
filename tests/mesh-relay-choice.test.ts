import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { type TestContext } from "node:test";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { MeshEndpoint, MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { IROH_RELAYS, irohRelay, normalRelay, PIKIBUN_RELAY, pikibunRelay, relayDescription, relayHost, relayKind, relayKindLabel, relayProblem } from "../packages/shared/src/mesh-relays.js";
import type { MeshAddress, MeshRequest, MeshResponse } from "../packages/shared/src/mesh.js";
import type { MeshTransport } from "../packages/shared/src/mesh-transport.js";

const bounded = { timeout: 60_000 };
const OWN = "https://relay.example.com/";

test("a relay is public, iroh's or Pikibun's, or a private one, and is named by its host", () => {
  for (const url of IROH_RELAYS) assert.equal(relayKind(url), "public", url);
  assert.equal(relayKind("https://use1-1.relay.n0.iroh.link/"), "public");
  assert.equal(relayKind("https://relay.iroh.network/"), "public");
  assert.equal(relayKind(PIKIBUN_RELAY), "public");
  assert.equal(relayKind("https://relay.pikibun.com./"), "public");
  assert.equal(relayKind("https://other.relay.pikibun.com/"), "private", "only relay.pikibun.com itself is Pikibun's public relay");
  assert.deepEqual([irohRelay(IROH_RELAYS[0]!), irohRelay(PIKIBUN_RELAY), pikibunRelay(PIKIBUN_RELAY), pikibunRelay(OWN)], [true, false, true, false]);
  assert.deepEqual([relayKindLabel(IROH_RELAYS[0]!), relayKindLabel(PIKIBUN_RELAY), relayKindLabel(OWN)], ["iroh's, public", "Pikibun's, public", "private"]);
  assert.equal(relayKind("https://iroh.link.example.com/"), "private", "a name that only contains iroh's isn't iroh's");
  assert.equal(relayKind("http://192.168.1.2:3340/"), "private");
  assert.equal(relayKind("not a url"), undefined);
  assert.equal(relayHost("https://euc1-1.relay.n0.iroh.link./"), "euc1-1.relay.n0.iroh.link");
  assert.equal(relayHost("http://192.168.1.2:3340/"), "192.168.1.2:3340");
  assert.equal(relayHost("ftp://relay.example.com/"), undefined);
  assert.equal(relayDescription("https://euc1-1.relay.n0.iroh.link./"), "iroh's public relay euc1-1.relay.n0.iroh.link");
  assert.equal(relayDescription(PIKIBUN_RELAY), "Pikibun's public relay relay.pikibun.com");
  assert.equal(relayDescription(OWN), "the private relay relay.example.com");
});

test("a relay a workspace names is checked as a host's is, and as a browser can use it", () => {
  assert.equal(normalRelay("relay.example.com"), OWN, "a bare name is read as https");
  assert.equal(normalRelay(" https://relay.example.com "), OWN);
  assert.equal(normalRelay("http://203.0.113.5:3340"), "http://203.0.113.5:3340/");
  for (const invalid of ["", "ftp://relay.example.com", "https://relay.example.com/path", "https://relay.example.com/?token=1", "https://user:secret@relay.example.com/", "https://relay example.com"]) {
    assert.ok(relayProblem(invalid), invalid);
  }
  assert.equal(relayProblem(OWN), undefined);
  assert.equal(relayProblem("http://203.0.113.5:3340"), undefined, "a device names a relay without a certificate, as a host does");
  assert.match(relayProblem(IROH_RELAYS[0]!)!, /iroh's public relays, which a workspace doesn't name/);
  assert.match(relayProblem("http://203.0.113.5:3340", { browser: true })!, /only a relay with a certificate/);
  assert.equal(relayProblem("http://127.0.0.1:3340", { browser: true, plainPage: true }), undefined, "a page served over plain HTTP reaches a plain relay");
  assert.equal(relayProblem(PIKIBUN_RELAY, { browser: true }), undefined, "relay.pikibun.com is open to everyone, browsers too");
  assert.equal(relayProblem(PIKIBUN_RELAY), undefined, "a workspace may still name it");
});

const person = Buffer.alloc(32, "p").toString("base64url");
const session = `s${"0".repeat(32)}`;

async function opened(t: TestContext, options: { transport?: MeshTransport; handle?: (request: MeshRequest) => Promise<MeshResponse | void>; onAddress?: (address: MeshAddress) => void } = {}): Promise<MeshEndpoint> {
  const mesh = await MeshEndpoint.open({
    transport: options.transport ?? irohTransport(), secret: randomBytes(32), relays: "none", bind: "127.0.0.1:0",
    ...(options.handle ? { handle: options.handle } : {}), ...(options.onAddress ? { onAddress: options.onAddress } : {}),
  });
  t.after(() => mesh.close());
  return mesh;
}

test("an endpoint opens again with other relays, keeping its key, once no request is under way", bounded, async t => {
  const holding = Promise.withResolvers<void>();
  const host = await opened(t, {
    handle: async request => {
      if (request.type === "session") await holding.promise;
      return { type: "session", status: 200, body: { done: true } };
    },
  });
  const published: MeshAddress[] = [];
  const app = await opened(t, { onAddress: address => { published.push(address); } });
  const device = app.device;
  const first = app.address().direct?.[0];
  assert.equal((await app.ping(host.address())).path.kind, "direct");
  assert.equal(app.relays(), "none");

  const asking = app.request(host.address(), { type: "session", person, session, action: "view" }, { timeoutMs: 20_000 });
  await new Promise(resolve => { setTimeout(resolve, 200); });
  assert.equal(await app.reopen("none", { waitMs: 300 }), false, "a request under way isn't cut: the endpoint waits, then leaves it for the next start");
  holding.resolve();
  assert.equal((await asking).response.type, "session", "and the request is answered");

  assert.equal(await app.reopen("none"), true);
  assert.equal(app.device, device, "the endpoint keeps its key");
  assert.notEqual(app.address().direct?.[0], first, "it listens afresh");
  assert.equal(published.at(-1)?.direct?.[0], app.address().direct?.[0], "and says where it is reached now");
  assert.equal((await app.ping(host.address())).path.kind, "direct", "it reaches its peers again");
  assert.equal((await host.ping(app.address())).path.kind, "direct", "and they reach it");
  await assert.rejects(app.reopen(["ftp://relay.example.com"]), /Invalid relay address/);
  assert.equal(app.relays(), "none");
});

test("an endpoint serving a request waits for it before it opens again, as for one it asks", bounded, async t => {
  const holding = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const host = await opened(t, {
    handle: async request => {
      if (request.type === "session") {
        started.resolve();
        await holding.promise;
      }
      return { type: "session", status: 200, body: { done: true } };
    },
  });
  const app = await opened(t);
  const asking = app.request(host.address(), { type: "session", person, session, action: "view" }, { timeoutMs: 20_000 });
  await started.promise;
  assert.equal(await host.reopen("none", { waitMs: 300 }), false, "a request the host is carrying out isn't cut");
  holding.resolve();
  assert.equal((await asking).response.type, "session", "and its asker gets the answer");
  assert.equal(await host.reopen("none"), true, "then it opens again");
});

test("an endpoint that can't open with the relays it was given opens again with the ones it had, and says why", bounded, async t => {
  const real = irohTransport();
  let refuse = false;
  const transport: MeshTransport = { open: options => (refuse && options.relays !== "none" ? Promise.reject(new Error("no such relay")) : real.open(options)) };
  const host = await opened(t);
  const app = await opened(t, { transport });
  refuse = true;
  await assert.rejects(app.reopen([OWN]), /no such relay/);
  assert.equal(app.relays(), "none", "it keeps the relays it had");
  assert.equal((await app.ping(host.address())).path.kind, "direct", "and still reaches its peers");
  let broken = false;
  const shut = await opened(t, { transport: { open: options => (broken ? Promise.reject(new Error("no endpoint today")) : real.open(options)) } });
  broken = true;
  await assert.rejects(shut.reopen([OWN]), /no endpoint today/, "where it can open with neither, it says why");
  await assert.rejects(shut.ping(host.address(), { timeoutMs: 2_000 }), (error: unknown) => error instanceof MeshError && error.status === 503 && /couldn't be opened again/.test(error.message),
    "and refuses to ask anyone until it is opened again");
  broken = false;
  assert.equal(await shut.reopen("none"), true, "which a later choice does");
  assert.equal((await shut.ping(host.address())).path.kind, "direct");
  await app.close();
  await assert.rejects(app.reopen("none"), (error: unknown) => error instanceof MeshError && error.status === 503);
});
