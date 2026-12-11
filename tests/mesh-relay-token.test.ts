import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { MeshEndpoint } from "../packages/shared/src/mesh-endpoint.js";
import { IROH_RELAYS, PIKIBUN_RELAY, PUBLIC_RELAYS, relayTokens } from "../packages/shared/src/mesh-relays.js";
import { RelayFollower } from "../packages/shared/src/mesh-relay-policy.js";
import { MemoryKeep } from "../packages/shared/src/mesh-storage.js";
import { PIKIBUN_RELAY_TOKEN } from "../packages/shared/src/relay-token.js";

const run = promisify(execFile);
const TOKEN = "test-token-0123456789abcdef";
const root = new URL("../", import.meta.url);

setTimeout(() => { process.stderr.write("tests/mesh-relay-token.test.ts: still running after 180s\n"); process.exit(1); }, 180_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-relay-token.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-relay-token-")));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

async function findBinary(): Promise<string | undefined> {
  const named = process.env.IROH_RELAY;
  const candidates = named ? [named] : (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(directory => join(directory, process.platform === "win32" ? "iroh-relay.exe" : "iroh-relay"));
  for (const candidate of candidates) {
    try { await access(candidate); return resolve(candidate); } catch { }
  }
  return undefined;
}

const binary = await findBinary();

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(done => { server.listen(0, "127.0.0.1", done); });
  const { port } = server.address() as { port: number };
  await new Promise<void>(done => { server.close(() => done()); });
  return port;
}

test("the token goes to relay.pikibun.com alone, and only a token that can travel in a URL's query", () => {
  assert.equal(PIKIBUN_RELAY_TOKEN, "", "the repository carries none: a release writes it from its secret");
  assert.deepEqual(relayTokens([PIKIBUN_RELAY], TOKEN), { [PIKIBUN_RELAY]: TOKEN });
  assert.deepEqual(relayTokens(["https://relay.example.com/", PIKIBUN_RELAY, ...IROH_RELAYS], TOKEN), { [PIKIBUN_RELAY]: TOKEN }, "a workspace's own relay and iroh's are given nothing");
  assert.equal(relayTokens(["https://relay.example.com/"], TOKEN), undefined);
  assert.equal(relayTokens("default", TOKEN), undefined);
  assert.equal(relayTokens("none", TOKEN), undefined);
  assert.equal(relayTokens([PIKIBUN_RELAY]), undefined, "a build without one presents none");
  for (const invalid of ["", "short", "has space in it 0123456789", "x".repeat(201), "a&b=c0123456789abcdef"]) assert.equal(relayTokens([PIKIBUN_RELAY], invalid), undefined, invalid);
});

test("a release writes the token from its secret, and refuses to build without one, or with one a URL can't carry", async t => {
  const directory = await temporary(t);
  const out = join(directory, "relay-token.ts");
  const script = fileURLToPath(new URL("scripts/relay-token.mjs", root));
  const env = (token?: string) => ({ ...process.env, PIKIBUN_RELAY_TOKEN: token ?? "" });
  await run(process.execPath, [script, "--out", out], { env: env(TOKEN) });
  assert.equal(await readFile(out, "utf8"), `export const PIKIBUN_RELAY_TOKEN: string = ${JSON.stringify(TOKEN)};\n`);
  await writeFile(out, "kept");
  const without = await run(process.execPath, [script, "--out", out], { env: env() });
  assert.match(without.stdout, /carries no relay token/);
  assert.equal(await readFile(out, "utf8"), "kept", "a build of one's own leaves the file as it is");
  await assert.rejects(run(process.execPath, [script, "--required", "--out", out], { env: env() }), /PIKIBUN_RELAY_TOKEN is empty/);
  await assert.rejects(run(process.execPath, [script, "--out", out], { env: env("has a space 0123456789") }), /16 to 200 letters/);
  assert.equal(await readFile(out, "utf8"), "kept");
});

function follower(online: () => boolean, now: () => number, keep?: MemoryKeep, start: "none" | string[] = [...PUBLIC_RELAYS]) {
  let opened: "none" | string[] = start;
  const reopens: ("none" | string[])[] = [];
  const told: string[] = [];
  const asked: number[] = [];
  const endpoint = {
    relays: () => opened,
    reopen: async (next: "none" | string[]) => { reopens.push(next); opened = next; return true; },
    online: async (timeoutMs: number) => { asked.push(timeoutMs); return online(); },
  };
  const logs = { workspaces: async () => [{ id: "w1", name: "Team", role: "member" }], store: { workspace: async () => ({ settings: {} }) } };
  const options = { own: () => [...PUBLIC_RELAYS], now, probe: async () => true, onlineMs: 25, log: (line: string) => { told.push(line); }, ...(keep ? { keep } : {}) };
  const following = new RelayFollower(endpoint as never, logs as never, options);
  return { following, reopens, told, asked, relays: () => opened, starting: () => RelayFollower.starting(logs as never, options) };
}

test("a device keeps that relay.pikibun.com didn't let it on, and starts on iroh's next time, until the half hour is up", async () => {
  let now = 1_000_000;
  let admitted = false;
  const keep = new MemoryKeep();
  const first = follower(() => admitted, () => now, keep);
  assert.deepEqual(await first.starting(), [PIKIBUN_RELAY], "a device that was never refused starts on relay.pikibun.com");
  await first.following.check();
  assert.deepEqual(first.relays(), [...IROH_RELAYS]);
  assert.match(await keep.read("relays-refused.json") ?? "", /"until":2800000/);

  now += 60_000;
  const second = follower(() => admitted, () => now, keep, [...IROH_RELAYS]);
  assert.deepEqual(await second.starting(), [...IROH_RELAYS], "started again, it opens on iroh's at once, not on relay.pikibun.com and then again");
  await second.following.check();
  assert.deepEqual([second.relays(), second.reopens, second.asked], [[...IROH_RELAYS], [], []], "and its first check leaves it there, waiting for nothing");

  now += 30 * 60_000;
  admitted = true;
  const third = follower(() => admitted, () => now, keep, [...IROH_RELAYS]);
  assert.deepEqual(await third.starting(), [PIKIBUN_RELAY], "half an hour later it tries relay.pikibun.com again");
  await third.following.check();
  assert.deepEqual(third.relays(), [PIKIBUN_RELAY]);
  assert.equal(await keep.read("relays-refused.json"), undefined, "and forgets the refusal once let on");
  await keep.write("relays-refused.json", JSON.stringify({ version: 1, until: now + 365 * 24 * 60 * 60_000 }));
  let later = now;
  const capped = follower(() => true, () => later, keep);
  assert.deepEqual((await capped.following.wanted({ probe: false })).relays, [...IROH_RELAYS]);
  later += 30 * 60_000 + 1;
  assert.deepEqual((await capped.following.wanted({ probe: false })).relays, [PIKIBUN_RELAY], "a refusal kept for longer than half an hour lasts half an hour from when it is read");
  await keep.write("relays-refused.json", "not json");
  assert.deepEqual(await follower(() => true, () => now, keep).starting(), [PIKIBUN_RELAY], "nor does one it can't read");
});

test("a device relay.pikibun.com doesn't let on falls back to iroh's, says why, and tries relay.pikibun.com again half an hour later", async () => {
  let now = 0;
  let admitted = false;
  const device = follower(() => admitted, () => now);
  await device.following.check();
  assert.deepEqual(device.relays(), [...IROH_RELAYS], "the relay answers /ping, and refused it all the same");
  assert.deepEqual(device.asked, [25], "it waited for the relay once");
  assert.match(device.told.at(-1)!, /relay\.pikibun\.com didn't let it on .*iroh's public relays, and tries relay\.pikibun\.com again in 30 minutes/);
  now = 29 * 60_000;
  await device.following.check();
  assert.deepEqual(device.relays(), [...IROH_RELAYS], "it doesn't try again before then");
  assert.equal(device.reopens.length, 1);
  admitted = true;
  now = 31 * 60_000;
  await device.following.check();
  assert.deepEqual(device.relays(), [PIKIBUN_RELAY], "then relay.pikibun.com again, which let it on this time");
  await device.following.check();
  assert.deepEqual(device.asked, [25, 25], "once let on, it isn't asked again");
  assert.equal(device.reopens.length, 2);
});

test("a device relay.pikibun.com lets on stays there, and one whose workspace named it explicitly isn't checked", async () => {
  const kept = follower(() => true, () => 0);
  await kept.following.check();
  await kept.following.check();
  assert.deepEqual([kept.relays(), kept.reopens, kept.asked], [[PIKIBUN_RELAY], [], [25]]);
  const logs = { workspaces: async () => [{ id: "w1", name: "Team", role: "member" }], store: { workspace: async () => ({ settings: { relays: { relays: [PIKIBUN_RELAY] } } }) } };
  const asked: number[] = [];
  const endpoint = { relays: () => [PIKIBUN_RELAY], reopen: async () => true, online: async (timeoutMs: number) => { asked.push(timeoutMs); return false; } };
  const named = new RelayFollower(endpoint as never, logs as never, { own: () => [...PUBLIC_RELAYS], probe: async () => true, onlineMs: 25 });
  assert.deepEqual((await named.check()).relays, [PIKIBUN_RELAY]);
  assert.deepEqual(asked, [], "a workspace that chose relay.pikibun.com keeps it, as it does while it doesn't answer");
});

test("a host's endpoint presents its token to a relay that admits by token, which lets it on, carries its connections, and refuses one without", { timeout: 120_000, skip: binary ? false : "iroh's relay isn't installed (IROH_RELAY names it)" }, async t => {
  const directory = await temporary(t);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}/`;
  const config = join(directory, "relay.toml");
  await writeFile(config, `enable_relay = true\nhttp_bind_addr = "127.0.0.1:${port}"\nenable_quic_addr_discovery = false\nenable_metrics = false\naccess.shared_token = []\n`);
  const relay = spawn(binary!, ["--config-path", config], { stdio: "ignore", env: { ...process.env, IROH_RELAY_ACCESS_TOKEN: TOKEN } });
  t.after(() => { relay.kill(); });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await fetch(`${url}ping`).then(response => response.ok, () => false)) break;
    await delay(100);
  }
  const transport = irohTransport();
  const open = async (token?: string) => {
    const endpoint = await transport.open({ secret: randomBytes(32), alpn: "pikibun/test/1", relays: [url], ...(token ? { tokens: { [url]: token } } : {}), bind: "127.0.0.1:0" });
    t.after(() => endpoint.close());
    return endpoint;
  };
  const online = (endpoint: { online?(timeoutMs: number): Promise<boolean> }) => endpoint.online!(5_000);
  const admitted = await open(TOKEN);
  assert.equal(await online(admitted), true);
  assert.equal(admitted.address().relay, url);
  const refused = await open();
  assert.equal(await online(refused), false, "without the token the relay refuses it");
  assert.equal(refused.address().relay, url, "though its address names the relay all the same, which is why the follower asks");
  assert.equal(await online(await open("wrong-token-0123456789")), false);

  const other = await open(TOKEN);
  assert.equal(await online(other), true);
  void (async () => {
    const incoming = await admitted.accept();
    const connection = await incoming!.accept();
    const stream = await connection.accept();
    await stream.send.write((await stream.recv.read(16))!);
    await stream.send.finish();
    await delay(500);
  })();
  const connection = await other.connect({ key: admitted.key, relay: url, direct: [] });
  const stream = await connection.open();
  await stream.send.write(new Uint8Array([4, 2]));
  await stream.send.finish();
  assert.deepEqual([...(await stream.recv.read(16))!], [4, 2], "two devices with the token reach each other through it");

  const mesh = await MeshEndpoint.open({ transport, secret: randomBytes(32), relays: [url], bind: "127.0.0.1:0" });
  t.after(() => mesh.close());
  assert.equal(await mesh.online(2_000), false, "the shared endpoint says it isn't let on");
  const none = await MeshEndpoint.open({ transport, secret: randomBytes(32), relays: "none", bind: "127.0.0.1:0" });
  t.after(() => none.close());
  assert.equal(await none.online(10), true, "and an endpoint with no relay has nothing to be let onto");
});
