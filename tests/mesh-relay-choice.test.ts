import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { type TestContext } from "node:test";
import { meshRelays } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { chosenRelays } from "../packages/client/src/mesh-page.js";
import { MeshEndpoint, MeshError } from "../packages/shared/src/mesh-endpoint.js";
import {
  choiceRelays, hostRelays, IROH_CHOICE, IROH_RELAYS, normalRelay, parseRelayChoice, PIKIBUN_RELAY, relayChoiceProblem, relayChoiceSummary, relayDescription, relayHost, relayKind,
  relayMode, relayProblem, relaysChoice, type RelayChoice,
} from "../packages/shared/src/mesh-relays.js";
import type { MeshAddress, MeshRequest, MeshResponse } from "../packages/shared/src/mesh.js";
import type { MeshTransport } from "../packages/shared/src/mesh-transport.js";

const bounded = { timeout: 60_000 };
const OWN = "https://relay.example.com/";

test("a relay is iroh's public one or a private one, and is named by its host", () => {
  for (const url of IROH_RELAYS) assert.equal(relayKind(url), "public", url);
  assert.equal(relayKind("https://use1-1.relay.n0.iroh.link/"), "public");
  assert.equal(relayKind("https://relay.iroh.network/"), "public");
  assert.equal(relayKind(PIKIBUN_RELAY), "private");
  assert.equal(relayKind("https://iroh.link.example.com/"), "private", "a name that only contains iroh's isn't iroh's");
  assert.equal(relayKind("http://192.168.1.2:3340/"), "private");
  assert.equal(relayKind("not a url"), undefined);
  assert.equal(relayHost("https://euc1-1.relay.n0.iroh.link./"), "euc1-1.relay.n0.iroh.link");
  assert.equal(relayHost("http://192.168.1.2:3340/"), "192.168.1.2:3340");
  assert.equal(relayHost("ftp://relay.example.com/"), undefined);
  assert.equal(relayDescription("https://euc1-1.relay.n0.iroh.link./"), "iroh's public relay euc1-1.relay.n0.iroh.link");
  assert.equal(relayDescription(PIKIBUN_RELAY), "Pikibun's private relay relay.pikibun.com");
  assert.equal(relayDescription(OWN), "the private relay relay.example.com");
});

test("a relay a person names is checked as a host's is, and as a browser can use it", () => {
  assert.equal(normalRelay("relay.example.com"), OWN, "a bare name is read as https");
  assert.equal(normalRelay(" https://relay.example.com "), OWN);
  assert.equal(normalRelay("http://203.0.113.5:3340"), "http://203.0.113.5:3340/");
  for (const invalid of ["", "ftp://relay.example.com", "https://relay.example.com/path", "https://relay.example.com/?token=1", "https://user:secret@relay.example.com/", "https://relay example.com"]) {
    assert.ok(relayProblem(invalid), invalid);
  }
  assert.equal(relayProblem(OWN), undefined);
  assert.equal(relayProblem("http://203.0.113.5:3340"), undefined, "a device names a relay without a certificate, as a host does");
  assert.match(relayProblem(IROH_RELAYS[0]!)!, /choose iroh's public relays instead/);
  assert.match(relayProblem("http://203.0.113.5:3340", { browser: true })!, /only a relay with a certificate/);
  assert.equal(relayProblem("http://127.0.0.1:3340", { browser: true, plainPage: true }), undefined, "a page served over plain HTTP reaches a plain relay");
  assert.match(relayProblem(PIKIBUN_RELAY, { browser: true })!, /can't carry this browser/);
  assert.equal(relayProblem(PIKIBUN_RELAY), undefined);
  assert.match(relayChoiceProblem({ iroh: false, named: [] }, { browser: true })!, /only through a relay/);
  assert.equal(relayChoiceProblem({ iroh: false, named: [] }), undefined, "an app or a desktop may use direct paths alone");
  assert.match(relayChoiceProblem({ iroh: true, named: Array.from({ length: 9 }, (_, index) => `https://r${index}.example.com/`) })!, /at most 8/);
});

test("a device's choice is kept as iroh's, named relays, both or none, and read back strictly", () => {
  assert.deepEqual(parseRelayChoice({ iroh: true, named: [] }), IROH_CHOICE);
  assert.deepEqual(parseRelayChoice({ iroh: false, named: ["relay.example.com", OWN] }), { iroh: false, named: [OWN] });
  for (const invalid of [null, "iroh", {}, { iroh: "yes", named: [] }, { iroh: true }, { iroh: true, named: [7] }, { iroh: true, named: ["ftp://x.example"] },
    { iroh: true, named: [IROH_RELAYS[0]] }, { iroh: true, named: Array.from({ length: 9 }, (_, index) => `https://r${index}.example.com/`) }]) {
    assert.equal(parseRelayChoice(invalid), undefined, JSON.stringify(invalid));
  }
  const cases = [
    { choice: IROH_CHOICE, mode: "iroh", app: [...IROH_RELAYS], browser: "default", host: "public", summary: "iroh's public relays" },
    { choice: { iroh: false, named: [PIKIBUN_RELAY] }, mode: "named", app: [PIKIBUN_RELAY], browser: [PIKIBUN_RELAY], host: [PIKIBUN_RELAY], summary: "relay.pikibun.com" },
    { choice: { iroh: true, named: [OWN] }, mode: "both", app: [OWN, ...IROH_RELAYS], browser: [OWN, ...IROH_RELAYS], host: [OWN, ...IROH_RELAYS], summary: "relay.example.com, and iroh's public relays" },
    { choice: { iroh: false, named: [] }, mode: "none", app: "none", browser: "none", host: "none", summary: "No relay: direct paths only" },
  ] as const;
  for (const item of cases) {
    const choice: RelayChoice = { iroh: item.choice.iroh, named: [...item.choice.named] };
    assert.equal(relayMode(choice), item.mode);
    assert.deepEqual(choiceRelays(choice), item.app, item.mode);
    assert.deepEqual(choiceRelays(choice, { browser: true }), item.browser, item.mode);
    assert.deepEqual(hostRelays(choice), item.host, item.mode);
    assert.equal(relayChoiceSummary(choice), item.summary);
    assert.deepEqual(relaysChoice(choiceRelays(choice)), choice, "what an endpoint uses is read back as the choice it came from");
    const host = hostRelays(choice);
    assert.deepEqual(meshRelays(typeof host === "string" ? [host] : host, "https://ignored.example.com"), item.app, "a host started with it takes it over its environment");
  }
  assert.deepEqual(relaysChoice("default"), IROH_CHOICE);
});

test("a page takes the device's choice where a browser can use it, and the page's relays otherwise", () => {
  assert.deepEqual(chosenRelays({ iroh: false, named: [OWN] }), [OWN]);
  assert.equal(chosenRelays({ iroh: true, named: [] }), "default");
  assert.equal(chosenRelays({ iroh: false, named: [] }), undefined, "a browser needs a relay");
  assert.equal(chosenRelays({ iroh: false, named: [PIKIBUN_RELAY] }), undefined, "nor one that can't carry a browser");
  assert.equal(chosenRelays({ iroh: false, named: ["http://203.0.113.5:3340/"] }), undefined, "outside a page served over plain HTTP, a relay needs a certificate");
  assert.equal(chosenRelays(undefined), undefined);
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
