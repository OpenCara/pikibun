import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createConnector } from "../apps/runner/src/connector.js";
import { deviceKey, savedDeviceKey } from "../apps/runner/src/mesh/device-key.js";
import { HostMesh, meshAnnouncer, meshRelays, readMeshStatus, RETIRED_RELAYS } from "../apps/runner/src/mesh/host.js";
import { irohTransport, loadIroh } from "../apps/runner/src/mesh/iroh.js";
import { meshMain, reachedLine } from "../apps/runner/src/mesh-cli.js";
import { IROH_RELAYS, PIKIBUN_RELAY, PUBLIC_RELAYS } from "../packages/shared/src/mesh-relays.js";
import { ConnectorSetupError } from "../apps/runner/src/protocol.js";
import { publicKeyOf } from "../packages/shared/src/identity.js";
import {
  decodeMeshAddress, encodeMeshAddress, meshLimits, parseMeshAddress, parseMeshRequest, parseMeshResponse, sameMeshAddress, validDirectAddress, validRelayUrl,
  type MeshAddress, type MeshRequest,
} from "../packages/shared/src/mesh.js";
import { MeshEndpoint, MeshError } from "../packages/shared/src/mesh-endpoint.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const bounded = { timeout: 60_000 };
const FILE_LIMIT_MS = 240_000;
const LINGER_MS = 15_000;

const closing = new Set<string>();

function afterwards(t: TestContext, what: string, close: () => Promise<unknown>): void {
  t.after(async () => {
    const name = `${what} of "${t.name.slice(0, 50)}"`;
    closing.add(name);
    await close();
    closing.delete(name);
  });
}

function giveUp(when: string): void {
  process.stderr.write(`tests/mesh.test.ts: its process was still running ${when}. Closing that began and didn't finish: ${[...closing].join("; ") || "none"}. `
    + `Node knows of: ${process.getActiveResourcesInfo().join(", ") || "nothing"}\n`);
  process.exit(1);
}

setTimeout(() => giveUp(`${FILE_LIMIT_MS / 1000}s after it started`), FILE_LIMIT_MS).unref();
after(() => { setTimeout(() => giveUp(`${LINGER_MS / 1000}s after its last test`), LINGER_MS).unref(); });

async function temporary(t: TestContext, prefix: string): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function keyPair() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  return { privateKey: pair.privateKey, publicKey: await publicKeyOf(pair.publicKey) };
}

async function endpoint(t: TestContext, secret: Uint8Array = randomBytes(32)): Promise<MeshEndpoint> {
  const mesh = await MeshEndpoint.open({ transport: irohTransport(), secret, ...loopback });
  afterwards(t, "an endpoint", () => mesh.close());
  return mesh;
}

test("a mesh address names a device with where to reach it, and survives being written as text", async () => {
  const device = (await keyPair()).publicKey;
  const address: MeshAddress = { device, relay: "https://relay.pikibun.example./", direct: ["192.168.1.20:4433", "[2001:db8::1]:4433"] };
  assert.deepEqual(parseMeshAddress(address), address);
  assert.deepEqual(parseMeshAddress({ device }), { device });
  assert.deepEqual(parseMeshAddress({ device, direct: [] }), { device }, "no direct address is the same as none given");
  const text = encodeMeshAddress(address);
  assert.match(text, /^mesh1\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeMeshAddress(text), address);
  assert.equal(sameMeshAddress(address, { ...address, direct: [...address.direct!].reverse() }), true);
  assert.equal(sameMeshAddress(address, { device, relay: address.relay! }), false);
  assert.equal(sameMeshAddress(undefined, undefined), true);
  assert.equal(sameMeshAddress(address, undefined), false);

  for (const invalid of [
    null, "text", [], {}, { device: "short" }, { device, extra: 1 }, { device, relay: "ftp://relay.example" }, { device, relay: "https://user:secret@relay.example/" },
    { device, relay: "https://relay.example/?token=1" }, { device, relay: "relay.example" }, { device, relay: `https://${"a".repeat(300)}.example` },
    { device, direct: "192.168.1.20:4433" }, { device, direct: ["192.168.1.20"] }, { device, direct: ["192.168.1.256:1"] }, { device, direct: ["192.168.1.20:0"] },
    { device, direct: ["192.168.1.20:65536"] }, { device, direct: ["host.example:4433"] }, { device, direct: ["[fe80::1%eth0]:4433"] },
    { device, direct: ["10.0.0.1:1", "10.0.0.1:1"] }, { device, direct: Array.from({ length: meshLimits.directAddresses + 1 }, (_, index) => `10.0.0.1:${index + 1}`) },
  ]) assert.equal(parseMeshAddress(invalid), null, JSON.stringify(invalid));
  assert.throws(() => encodeMeshAddress({ device: "short" }), /Invalid mesh address/);
  for (const invalid of [text.slice(6), `mesh2.${text.slice(6)}`, `${text}=`, "mesh1.", `mesh1.${Buffer.from("not json").toString("base64url")}`, `mesh1.${"A".repeat(4000)}`, 7]) {
    assert.equal(decodeMeshAddress(invalid), null, String(invalid).slice(0, 40));
  }
  assert.equal(validDirectAddress("[::ffff:192.0.2.1]:443"), true);
  assert.equal(validDirectAddress("[1234]:443"), false);
  assert.equal(validRelayUrl("http://127.0.0.1:3340"), true, "a relay without a certificate is addressed by plain http");
  assert.equal(validRelayUrl("https://relay.example/ path"), false);
});

test("mesh requests and answers are parsed strictly", () => {
  const nonce = "0123456789abcdef-_AZ";
  assert.deepEqual(parseMeshRequest({ type: "ping", nonce }), { type: "ping", nonce });
  for (const invalid of [null, "ping", { type: "ping" }, { type: "ping", nonce: "short" }, { type: "ping", nonce, extra: true }, { type: "pong", nonce }, { type: "sync", nonce }]) {
    assert.equal(parseMeshRequest(invalid), null, JSON.stringify(invalid));
  }
  const log = "A".repeat(43);
  const between = { type: "between", person: log, workspace: log, action: "read", body: true };
  assert.deepEqual(parseMeshRequest(between), between, "a host asks another for a person's sessions with a body that says what");
  for (const invalid of [{ ...between, body: undefined }, { ...between, action: "wait" }, { ...between, person: "short" }, { ...between, session: "s1" }]) {
    assert.equal(parseMeshRequest(invalid), null, JSON.stringify(invalid));
  }
  assert.deepEqual(parseMeshResponse({ type: "pong", nonce }), { type: "pong", nonce });
  assert.deepEqual(parseMeshResponse({ type: "error", status: 404, error: "This host doesn't answer that request" }), { type: "error", status: 404, error: "This host doesn't answer that request" });
  for (const invalid of [null, { type: "pong" }, { type: "pong", nonce, more: 1 }, { type: "error", status: 200, error: "fine" }, { type: "error", status: 404 },
    { type: "error", status: 404, error: "" }, { type: "error", status: 404, error: "line\nbreak" }, { type: "error", status: 404.5, error: "half" }]) {
    assert.equal(parseMeshResponse(invalid), null, JSON.stringify(invalid));
  }
});

test("a host uses relay.pikibun.com where no workspace names relays: the relays it is given where it runs are ignored, and said to be, but for none, for tests and networks with no relay", () => {
  const said: string[] = [];
  const warn = (line: string) => { said.push(line); };
  assert.deepEqual(meshRelays(undefined, undefined, warn), [...PUBLIC_RELAYS]);
  assert.deepEqual(meshRelays([], "", warn), [...PUBLIC_RELAYS]);
  assert.deepEqual(meshRelays(undefined, "public", warn), [...PUBLIC_RELAYS]);
  assert.deepEqual(meshRelays(undefined, "iroh", warn), [...PUBLIC_RELAYS]);
  assert.deepEqual(said, []);
  assert.deepEqual(PUBLIC_RELAYS, [PIKIBUN_RELAY], "relay.pikibun.com is what a device opens with, before any workspace names relays");
  assert.ok(!PUBLIC_RELAYS.some(url => IROH_RELAYS.includes(url)), "iroh's are its fallback where it doesn't answer, not listed beside it");
  assert.ok(PUBLIC_RELAYS.every(validRelayUrl));
  assert.deepEqual([...IROH_RELAYS].sort(), [...loadIroh().RelayMode.defaultMode().relayMap().urls()].sort(), "iroh's public relays are the ones its own default names");
  assert.equal(meshRelays(undefined, "none", warn), "none");
  assert.equal(meshRelays(["none"], "https://relay.one.example", warn), "none");
  assert.deepEqual(said, []);
  assert.deepEqual(meshRelays([PIKIBUN_RELAY], undefined, warn), [...PUBLIC_RELAYS]);
  assert.deepEqual(meshRelays(undefined, "https://relay.one.example, https://relay.two.example/", warn), [...PUBLIC_RELAYS]);
  assert.deepEqual(meshRelays(["relay.example"], "none", warn), [...PUBLIC_RELAYS], "what the command line names wins over the environment, and is ignored");
  assert.deepEqual(said, [RETIRED_RELAYS, RETIRED_RELAYS, RETIRED_RELAYS]);
  assert.match(RETIRED_RELAYS, /workspaces' owners and admins name/);
});

test("a host says where its endpoint is once it has a relay, and again only when that changes", async () => {
  const device = (await keyPair()).publicKey;
  const relay = "https://relay.pikibun.example./";
  const lines: string[] = [];
  const announce = meshAnnouncer(line => lines.push(line));
  announce({ device, direct: ["192.168.1.20:4433"] });
  assert.deepEqual(lines, [], "a relay is on its way: nothing to say yet");
  announce({ device, relay, direct: ["192.168.1.20:4433"] });
  announce({ device, relay, direct: ["192.168.1.20:5544"] });
  assert.deepEqual(lines, [`Mesh endpoint: device ${device}, through the relay ${relay}. "pikibun mesh status" shows its address.`]);
  announce({ device });
  assert.equal(lines.length, 2, "losing the relay is said");
  assert.match(lines[1]!, /with no relay/);

  const alone: string[] = [];
  meshAnnouncer(line => alone.push(line), "none")({ device, direct: ["192.168.1.20:4433"] });
  assert.equal(alone.length, 1, "a host started with no relay says so at once");
});

test("a host's device key is made once, privately, and is the key of its endpoint", bounded, async t => {
  const directory = await temporary(t, "mesh-device-");
  assert.equal(await savedDeviceKey(directory), undefined, "reading never makes one");
  const [first, again] = await Promise.all([deviceKey(directory), deviceKey(directory)]);
  assert.equal(first.publicKey, again.publicKey, "two starts at once share one key");
  assert.deepEqual((await savedDeviceKey(directory))?.secret, first.secret);
  assert.equal(first.secret.length, 32);
  if (process.platform !== "win32") assert.equal((await stat(join(directory, "device.json"))).mode & 0o777, 0o600);
  const saved = JSON.parse(await readFile(join(directory, "device.json"), "utf8")) as Record<string, string>;
  assert.deepEqual(Object.keys(saved).sort(), ["createdAt", "privateKey", "publicKey", "version"]);

  const mesh = await endpoint(t, first.secret);
  assert.equal(mesh.device, first.publicKey, "iroh addresses the endpoint by the same key");
  assert.deepEqual(mesh.address().device, first.publicKey);
  assert.equal(mesh.address().relay, undefined);
  assert.ok(mesh.address().direct?.every(item => item.startsWith("127.0.0.1:")), JSON.stringify(mesh.address()));

  const other = await deviceKey(await temporary(t, "mesh-device-other-"));
  await writeFile(join(directory, "device.json"), JSON.stringify({ ...saved, publicKey: other.publicKey }));
  await assert.rejects(deviceKey(directory), /doesn't match its public key/);
  if (process.platform !== "win32") {
    await writeFile(join(directory, "device.json"), JSON.stringify(saved));
    await chmod(join(directory, "device.json"), 0o644);
    await assert.rejects(deviceKey(directory), /mode0600/);
  }
  await assert.rejects(deviceKey("relative"), /absolute path/);
});

test("two endpoints reach each other by device key, and an endpoint answers only what it knows", bounded, async t => {
  const [left, right] = await Promise.all([endpoint(t), endpoint(t)]);
  const pong = await left.ping(right.address());
  assert.equal(pong.path.kind, "direct");
  assert.ok(pong.milliseconds >= 0 && pong.milliseconds < 5000);
  assert.equal((await right.ping(left.address())).path.kind, "direct", "either side dials");
  assert.equal((await left.ping(right.address())).path.kind, "direct", "and again over the connection it has");

  const unknown = await left.request(right.address(), { type: "sync", nonce: "0123456789abcdef" } as unknown as MeshRequest);
  assert.deepEqual(unknown.response, { type: "error", status: 404, error: "This host doesn't answer that request" });
  const malformed = await left.request(right.address(), { type: "ping", nonce: "short" });
  assert.deepEqual(malformed.response, { type: "error", status: 400, error: "Invalid mesh request" });
  const untyped = await left.request(right.address(), { nonce: "0123456789abcdef" } as unknown as MeshRequest);
  assert.deepEqual(untyped.response, { type: "error", status: 400, error: "That isn't a mesh request" });

  await assert.rejects(left.ping(left.address()), (error: unknown) => error instanceof MeshError && error.status === 400 && /endpoint's own/.test(error.message));
  await assert.rejects(left.ping({ device: "short" }), (error: unknown) => error instanceof MeshError && error.status === 400);
  await assert.rejects(left.request(right.address(), { type: "ping", nonce: "a".repeat(meshLimits.messageBytes) }),
    (error: unknown) => error instanceof MeshError && error.status === 413);
});

test("a peer that isn't there is given up on in time, and one that came back at a new address is found again", { timeout: 30_000 }, async t => {
  const left = await endpoint(t);
  const absent = { device: (await keyPair()).publicKey, direct: ["127.0.0.1:9"] };
  const started = performance.now();
  await assert.rejects(left.ping(absent, { timeoutMs: 400 }), (error: unknown) => error instanceof MeshError && error.status === 504);
  assert.ok(performance.now() - started < 5000);

  const secret = randomBytes(32);
  const first = await MeshEndpoint.open({ transport: irohTransport(), secret, ...loopback });
  const before = first.address();
  await left.ping(before);
  await first.close();
  await assert.rejects(first.ping(left.address()), (error: unknown) => error instanceof MeshError && error.status === 503);
  const second = await endpoint(t, secret);
  assert.equal(second.device, first.device);
  assert.notDeepEqual(second.address().direct, before.direct);
  let reached: Awaited<ReturnType<MeshEndpoint["ping"]>> | undefined;
  for (let attempt = 0; attempt < 20 && !reached; attempt++) {
    reached = await left.ping(second.address(), { timeoutMs: 1000 }).catch(() => undefined);
    if (!reached) await delay(100);
  }
  assert.equal(reached?.path.kind, "direct");
});

test("a host's endpoint uses its device key, and records its address while it runs", bounded, async t => {
  const directory = await temporary(t, "mesh-host-");
  const addresses: MeshAddress[] = [];
  const mesh = await HostMesh.start(directory, loopback, { onAddress: address => addresses.push(address) });
  let closed = false;
  afterwards(t, "the host's endpoint", async () => { if (!closed) await mesh.close(); });
  assert.equal(mesh.device, (await savedDeviceKey(directory))!.publicKey);
  const status = await readMeshStatus(directory);
  assert.equal(status?.pid, process.pid);
  assert.deepEqual(status?.address, mesh.address());
  assert.deepEqual(addresses.at(-1), mesh.address());
  if (process.platform !== "win32") assert.equal((await stat(join(directory, "mesh.json"))).mode & 0o777, 0o600);
  assert.deepEqual((await mesh.logs.me()).state.devices.map(device => device.key), [mesh.device], "it is the first device of the person it made");

  const caller = await endpoint(t);
  assert.equal((await caller.ping(mesh.address())).path.kind, "direct");

  closed = true;
  await mesh.close();
  assert.equal(await readMeshStatus(directory), undefined, "a stopped host records no address");
  const again = await HostMesh.start(directory, loopback);
  afterwards(t, "the host's second endpoint", () => again.close());
  assert.equal(again.device, mesh.device, "the device key outlives the process");
});

test("pikibun mesh shows a host's key, whose device it is and its address, and reaches another host by that address", { timeout: 30_000 }, async t => {
  const directory = await temporary(t, "mesh-cli-");
  const run = async (...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", directory], text => { output += text; });
    return output;
  };
  assert.match(await run(), /^Usage: pikibun mesh <command>/);
  assert.match(await run("status"), /has no device key yet in .*: it is made when the host first starts/);
  assert.equal(await savedDeviceKey(directory), undefined, "asking never makes the key");

  const mesh = await HostMesh.start(directory, loopback);
  let closed = false;
  afterwards(t, "the host's endpoint", async () => { if (!closed) await mesh.close(); });
  const running = await run("status");
  assert.ok(running.startsWith(`Device ${mesh.device}\n`), running);
  assert.ok(running.includes(`One of the devices of person ${mesh.person}\n  device 1 of 1, oldest first\n`), running);
  assert.ok(running.includes("through no relay") && running.includes(`directly at ${mesh.address().direct!.join(", ")}`), running);
  assert.ok(running.includes(`Running as process ${process.pid};`), running);
  const address = /^Address (mesh1\.[A-Za-z0-9_-]+)$/m.exec(running)?.[1];
  assert.deepEqual(decodeMeshAddress(address), mesh.address());

  const reached = await run("ping", address!, "--count", "1");
  assert.ok(reached.startsWith(`Reaching device ${mesh.device}\n`), reached);
  assert.match(reached, /\n {2}1: answered in \d+ ms, directly on this computer \(127\.0\.0\.1:\d+\)\nAnswered 1 of 1\.\n$/);
  assert.equal(reachedLine(2, 310, { kind: "relay", rttMs: 300 }), "  2: answered in 310 ms, through a relay");
  assert.equal(reachedLine(3, 320, { kind: "relay", address: "https://relay.pikibun.com/" }), "  3: answered in 320 ms, through Pikibun's public relay relay.pikibun.com");
  assert.equal(reachedLine(4, 9, { kind: "direct", address: "192.168.1.20:41234" }), "  4: answered in 9 ms, directly over the LAN (192.168.1.20:41234)");
  assert.equal(reachedLine(5, 9, { kind: "direct", address: "10.147.17.5:41234" }, [{ network: "zerotier", cidr: "10.147.17.9/24" }]), "  5: answered in 9 ms, directly over ZeroTier (10.147.17.5:41234)");
  assert.equal(reachedLine(6, 9, { kind: "unknown" }), "  6: answered in 9 ms, by a path iroh didn't name");

  await assert.rejects(run("ping", "mesh1.nothing"), (error: unknown) => error instanceof ConnectorSetupError && /isn't a mesh address/.test(error.message));
  await assert.rejects(run("ping", encodeMeshAddress({ device: mesh.device })), /nowhere to reach it/);
  await assert.rejects(run("ping", address!, "--count", "0"), /--count is a number from 1 to 100/);
  await assert.rejects(run("vote"), /Unknown mesh command: vote/);

  closed = true;
  await mesh.close();
  assert.match(await run("status"), /The host isn't running, so it has no address now\.\n$/);
  await assert.rejects(run("ping", address!, "--count", "1", "--timeout", "1"), (error: unknown) => error instanceof ConnectorSetupError && /The host didn't answer/.test(error.message));
  await assert.rejects(run("ping", address!, "--timeout", "0"), /--timeout is a number from 1 to 120/);
});

function connector(dataDir: string, extra: Partial<Parameters<typeof createConnector>[0]>) {
  return createConnector({
    dataDir, localModels: { manifest: () => Promise.resolve([]), resolve: () => Promise.reject(new Error("This fixture runs no model")) },
    acquireLease: () => Promise.resolve(() => Promise.resolve()), unsandboxed: true,
    ...extra,
  });
}

test("a host opens its endpoint when it starts, and closes it when it stops", { timeout: 30_000 }, async t => {
  const dataDir = await temporary(t, "mesh-connector-");
  const seen = Promise.withResolvers<MeshAddress>();
  const host = connector(dataDir, { mesh: loopback, onMeshAddress: address => seen.resolve(address) });
  void host.start().catch(() => {});
  let stopped = false;
  afterwards(t, "the connector", async () => { if (!stopped) await host.stop(); });
  const address = await seen.promise;
  while (!host.mesh) await delay(10);
  assert.deepEqual(host.mesh.address(), address);
  const caller = await endpoint(t);
  assert.equal((await caller.ping(address)).path.kind, "direct");
  assert.equal(host.mesh.device, address.device);
  stopped = true;
  await host.stop();
  assert.equal(await readMeshStatus(dataDir), undefined);
  await assert.rejects(caller.ping(address, { timeoutMs: 400 }), MeshError);
});
