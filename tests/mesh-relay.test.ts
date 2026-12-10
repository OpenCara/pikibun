import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { generateKeyPairSync, sign, X509Certificate } from "node:crypto";
import { createSocket } from "node:dgram";
import { access, chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { request } from "node:https";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { servedRelay } from "../apps/runner/src/connect-cli.js";
import { HostMesh, type HostMeshOptions } from "../apps/runner/src/mesh/host.js";
import { endpointDevice, IROH_RELAY_INSTALL, IROH_RELAY_VERSION, ownRelayFirst, relayAdmission, relayConfig, relayPlan, serveRelay } from "../apps/runner/src/mesh/relay.js";
import { answerVouch, peerDevices, relayVouchers, RelayVouches, vouchTargets, VOUCHED_MS, type RelayLogs } from "../apps/runner/src/mesh/relay-vouch.js";
import { peerSettingKey } from "../packages/shared/src/mesh-peers.js";
import type { UserLogState } from "../packages/shared/src/user-log.js";
import type { WorkspaceLogState } from "../packages/shared/src/workspace-log.js";
import { ConnectorSetupError } from "../apps/runner/src/protocol.js";
import { decodeMeshCode, meshLimits, parseMeshRequest, type MeshCode } from "../packages/shared/src/mesh.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { DEFAULT_WORKSPACE_RELAYS, IROH_RELAYS, PIKIBUN_RELAY, WORKSPACE_RELAYS_SETTING } from "../packages/shared/src/mesh-relays.js";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { loadConfig } from "../apps/server/src/config.js";
import { startServer } from "../apps/server/src/serve.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { RELAY_ACCESS_PATH } from "../packages/shared/src/mesh-console.js";
import { meshLink, meshLinkSummary, pathAddress } from "../packages/shared/src/mesh-network.js";

const bounded = { timeout: 180_000 };

setTimeout(() => { process.stderr.write("tests/mesh-relay.test.ts: still running after 420s\n"); process.exit(1); }, 420_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-relay.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function findBinary(): Promise<string | undefined> {
  const named = process.env.IROH_RELAY;
  const candidates = named ? [named] : (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(directory => join(directory, process.platform === "win32" ? "iroh-relay.exe" : "iroh-relay"));
  for (const candidate of candidates) {
    try { await access(candidate); return resolve(candidate); } catch { }
  }
  return undefined;
}

const binary = await findBinary();
const needsRelay = { ...bounded, skip: binary ? false : `iroh's relay isn't installed (${IROH_RELAY_INSTALL}, or IROH_RELAY names it)` };

const removing: string[] = [];
after(() => Promise.all(removing.map(directory => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))));

async function made(): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-relay-")));
  await chmod(directory, 0o700);
  removing.push(directory);
  return directory;
}

async function started(t: TestContext, directory: string, options: HostMeshOptions, lines?: string[]): Promise<HostMesh> {
  const mesh = await HostMesh.start(directory, { bind: "127.0.0.1:0", syncMs: 3_600_000, background: false, ...options }, lines ? { log: line => { lines.push(line); } } : {});
  let closing: Promise<void> | undefined;
  const close = mesh.close.bind(mesh);
  mesh.close = () => {
    closing ??= close();
    return closing;
  };
  t.after(() => mesh.close());
  return mesh;
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 400): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

function freeUdpPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = createSocket("udp4");
    socket.once("error", reject);
    socket.bind(0, "127.0.0.1", () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });
}

function udpTaken(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createSocket("udp4");
    socket.once("error", () => { socket.close(); resolve(true); });
    socket.bind(port, "127.0.0.1", () => { socket.close(() => resolve(false)); });
  });
}

function tcpListening(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const probe = connect({ host: "127.0.0.1", port });
    probe.once("connect", () => { probe.destroy(); resolve(true); });
    probe.once("error", () => { probe.destroy(); resolve(false); });
  });
}

const invitation = (code: string) => decodeMeshCode(code) as Extract<MeshCode, { kind: "join" }>;
const hex = (device: string) => Buffer.from(device, "base64url").toString("hex");

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const length = body.length < 128 ? Buffer.from([body.length]) : body.length < 256 ? Buffer.from([0x81, body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 255]);
  return Buffer.concat([Buffer.from([tag]), length, body]);
}

function selfSigned(name: string): { cert: string; key: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const algorithm = der(0x30, der(0x06, Buffer.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])));
  const subject = der(0x30, der(0x31, der(0x30, der(0x06, Buffer.from([0x55, 0x04, 0x03])), der(0x0c, Buffer.from(name)))));
  const validity = der(0x30, der(0x17, Buffer.from("260101000000Z")), der(0x17, Buffer.from("360101000000Z")));
  const names = der(0xa3, der(0x30, der(0x30, der(0x06, Buffer.from([0x55, 0x1d, 0x11])), der(0x04, der(0x30, der(0x82, Buffer.from(name)))))));
  const body = der(0x30, der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, Buffer.from([0x01])), algorithm, subject, validity, subject, publicKey.export({ type: "spki", format: "der" }), names);
  const certificate = der(0x30, body, algorithm, der(0x03, Buffer.concat([Buffer.from([0]), sign("sha256", body, privateKey)])));
  const lines = certificate.toString("base64").match(/.{1,64}/g)!.join("\n");
  return { cert: `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`, key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
}

test("a relay's address says how it is served: plain HTTP, a certificate from Let's Encrypt, or one given", () => {
  assert.deepEqual(relayPlan({ url: "http://203.0.113.5:3340" }), { url: "http://203.0.113.5:3340/", secure: false, hostname: "203.0.113.5", http: "[::]:3340", access: "members" });
  assert.deepEqual(relayPlan({ url: "http://relay.example.com", access: "everyone", bind: "127.0.0.1" }).http, "127.0.0.1:80");
  assert.deepEqual(relayPlan({ url: "https://relay.example.com/", contact: "ops@example.com" }), {
    url: "https://relay.example.com/", secure: true, hostname: "relay.example.com", access: "members", http: "[::]:80", https: "[::]:443", quic: "[::]:7842", contact: "ops@example.com",
  });
  const given = relayPlan({ url: "https://relay.example.com:8443", certificate: { cert: "/etc/relay/fullchain.pem", key: "/etc/relay/key.pem" }, ports: { http: 8080, quic: 9000 }, bind: "0.0.0.0" });
  assert.deepEqual([given.http, given.https, given.quic, given.contact], ["0.0.0.0:8080", "0.0.0.0:8443", "0.0.0.0:9000", undefined]);

  const refused = (options: Parameters<typeof relayPlan>[0], text: RegExp) => assert.throws(() => relayPlan(options), (error: unknown) => error instanceof ConnectorSetupError && text.test(error.message));
  refused({ url: "relay.example.com" }, /the address peers reach/);
  refused({ url: "ftp://relay.example.com" }, /https:\/\/ or http:\/\//);
  refused({ url: "https://relay.example.com/relay" }, /no path/);
  refused({ url: "https://relay.example.com/?token=1" }, /no path, query/);
  refused({ url: "https://user:secret@relay.example.com" }, /credentials/);
  refused({ url: "https://relay.example.com" }, /needs a certificate/);
  refused({ url: "https://relay.example.com", contact: "not an address" }, /needs a certificate/);
  refused({ url: "https://203.0.113.5", contact: "ops@example.com" }, /not an IP address/);
  refused({ url: "https://relay.example.com:8443", contact: "ops@example.com" }, /port 443/);
  refused({ url: "https://relay.example.com", contact: "ops@example.com", certificate: { cert: "c", key: "k" } }, /Choose one/);
  refused({ url: "http://relay.example.com", contact: "ops@example.com" }, /has no certificate/);
  refused({ url: "http://relay.example.com", bind: "localhost" }, /IP address/);
  refused({ url: "https://relay.example.com", contact: "ops@example.com", ports: { quic: 70_000 } }, /QUIC port/);
});

test("the relay's configuration is iroh's own: address discovery only with a certificate, and access answered by the host or open", () => {
  const plain = relayConfig(relayPlan({ url: "http://203.0.113.5:3340" }), "/state/mesh/relay", "http://127.0.0.1:4000/access");
  assert.equal(plain, 'http_bind_addr = "[::]:3340"\nenable_quic_addr_discovery = false\nenable_metrics = false\n\n[access.http]\nurl = "http://127.0.0.1:4000/access"\n');
  assert.doesNotMatch(plain, /bearer/, "the host's secret for its answers goes in the relay's environment, not the file");
  const acme = relayConfig(relayPlan({ url: "https://relay.example.com", contact: "ops@example.com", access: "everyone" }), "/state/mesh/relay");
  assert.equal(acme, [
    'http_bind_addr = "[::]:80"', "enable_quic_addr_discovery = true", "enable_metrics = false", 'access = "everyone"', "",
    "[tls]", 'https_bind_addr = "[::]:443"', 'quic_bind_addr = "[::]:7842"', 'hostname = "relay.example.com"', 'cert_mode = "LetsEncrypt"', 'contact = "ops@example.com"',
    'cert_dir = "/state/mesh/relay/certificates"', "prod_tls = true", "",
  ].join("\n"));
  const files = relayConfig(relayPlan({ url: "https://relay.example.com", certificate: { cert: 'C:\\certs\\"relay".pem', key: "/k.pem" } }), "/r", "http://127.0.0.1:1/access");
  assert.match(files, /cert_mode = "Reloading"\nmanual_cert_path = "C:\\\\certs\\\\\\"relay\\".pem"\nmanual_key_path = "\/k.pem"/, "paths are quoted as TOML strings");
  assert.throws(() => relayConfig(relayPlan({ url: "http://127.0.0.1:1" }), "/r"), /needs the address the host answers it at/);
});

test("a host's own relay comes first among the relays it uses; endpoint IDs are read as device keys", () => {
  const own = "https://relay.example.com/";
  assert.deepEqual(ownRelayFirst(own, undefined), [own]);
  assert.deepEqual(ownRelayFirst(own, "none"), [own]);
  assert.deepEqual(ownRelayFirst(own, "default"), [own, ...IROH_RELAYS]);
  assert.deepEqual(ownRelayFirst(own, ["https://other.example/", own]), [own, "https://other.example/"]);
  const device = Buffer.alloc(32, 7).toString("base64url");
  assert.equal(endpointDevice(hex(device)), device);
  for (const invalid of ["", "0".repeat(63), "G".repeat(64), "A".repeat(64), `${"0".repeat(64)}0`]) assert.equal(endpointDevice(invalid), undefined, invalid);
  assert.equal(IROH_RELAY_VERSION, "1.6.0", "the version CI installs (.github/workflows/ci.yml) and the one named to people");
});

test("relay.pikibun.com's deploy runs the version CI tests, with the configuration a host writes for a public relay, admitting Pikibun's builds by their token, with limits", async () => {
  const root = new URL("../", import.meta.url);
  const deployed = await readFile(new URL("deploy/relay/relay.toml", root), "utf8");
  const contact = /^contact = "([^"]+)"$/m.exec(deployed)![1]!;
  const plan = relayPlan({ url: "https://relay.pikibun.com", contact, access: "everyone" });
  const [served, limits] = deployed.split("\n[limits]\n");
  assert.equal(served, relayConfig(plan, "/var/lib/iroh-relay").replace('access = "everyone"\n', "access.shared_token = []\n"),
    "the token itself isn't in the repository: IROH_RELAY_ACCESS_TOKEN gives it, and the relay doesn't start without it");
  assert.match(limits!, /^accept_conn_limit = \d+\.\d+$/m);
  assert.match(limits!, /^\[limits\.client\.rx\]\nbytes_per_second = \d+\nmax_burst_bytes = \d+$/m);
  assert.equal(plan.url, PIKIBUN_RELAY);
  assert.deepEqual([...DEFAULT_WORKSPACE_RELAYS], [PIKIBUN_RELAY], "it is the relay a workspace names until its owners and admins choose others");
  const compose = await readFile(new URL("deploy/relay/docker-compose.yml", root), "utf8");
  assert.doesNotMatch(compose, /IROH_RELAY_HTTP_BEARER_TOKEN/, "a public relay asks nobody whom to carry");
  assert.match(compose, /IROH_RELAY_ACCESS_TOKEN: \$\{PIKIBUN_RELAY_TOKEN:\?/, "and is given the token, without which Compose refuses to start it");
  assert.match(await readFile(new URL("deploy/relay/iroh-relay.service", root), "utf8"), /^EnvironmentFile=\/etc\/iroh-relay\/env$/m, "so is the unit that runs it without Docker");
  assert.match(await readFile(new URL("deploy/relay/Dockerfile", root), "utf8"), new RegExp(`^ARG IROH_RELAY_VERSION=${IROH_RELAY_VERSION.replaceAll(".", "\\.")}$`, "m"));
  assert.match(await readFile(new URL(".github/workflows/ci.yml", root), "utf8"), new RegExp(`IROH_RELAY_VERSION: ${IROH_RELAY_VERSION.replaceAll(".", "\\.")}\n`));
});

test("pikibun connect's relay options", () => {
  assert.equal(servedRelay({}), undefined);
  assert.deepEqual(servedRelay({ "serve-relay": "http://203.0.113.5:3340", "relay-access": "everyone", "iroh-relay": "/opt/iroh-relay" }), { url: "http://203.0.113.5:3340", access: "everyone", binary: "/opt/iroh-relay" });
  const files = servedRelay({ "serve-relay": "https://relay.example.com", "relay-cert": "cert.pem", "relay-key": "key.pem" })!;
  assert.ok(files.certificate!.cert.endsWith("cert.pem") && files.certificate!.cert !== "cert.pem", "the files are named from where the command ran");
  assert.throws(() => servedRelay({ "relay-contact": "ops@example.com" }), /--relay-contact goes with --serve-relay/);
  assert.throws(() => servedRelay({ "relay-access": "everyone", "iroh-relay": "x" }), /--relay-access, --iroh-relay go with --serve-relay/);
  assert.throws(() => servedRelay({ "serve-relay": "http://203.0.113.5", "relay-access": "some" }), /members or everyone/);
  assert.throws(() => servedRelay({ "serve-relay": "https://relay.example.com", "relay-cert": "cert.pem" }), /go together/);
  assert.throws(() => servedRelay({ "serve-relay": "https://relay.example.com" }), /needs a certificate/);
});

test("a host admits to its relay its person's devices and its workspaces' members', anyone while a code of its is unused, and nobody else", bounded, async t => {
  const ada = await started(t, await made(), { relays: "none" });
  const workspace = await ada.logs.foundWorkspace("Engine");
  const cy = await started(t, await made(), { relays: "none" });
  const stranger = await started(t, await made(), { relays: "none" });
  await cy.logs.join(invitation(await ada.logs.inviteCode(workspace, "member")));
  let clock = Date.now();
  const admits = relayAdmission(ada.logs, join(ada.logs.directory, "offers"), { now: () => clock, cacheMs: 0 });

  assert.equal(await admits(ada.device), true, "the host itself");
  await until(() => admits(cy.device), admitted => admitted, "Cy's host admitted as a member's");
  assert.equal(await admits(stranger.device), false, "a stranger");
  assert.equal(await admits(Buffer.alloc(32, 1).toString("base64url")), false);

  await ada.logs.enrolCode();
  assert.equal(await admits(stranger.device), true, "anyone, while a code this host made is unused: whoever it is for isn't known before it is used");
  clock += 16 * 60_000;
  assert.equal(await admits(stranger.device), false, "and not once the code is too old");
  clock = Date.now();
  const offers = join(ada.logs.directory, "offers");
  await Promise.all(Array.from({ length: 1_100 }, (_, index) => writeFile(join(offers, `old-${index}.json`), JSON.stringify({ version: 1, kind: "enrol", expiresAt: "2026-01-01T00:00:00.000Z" }))));
  assert.equal(await admits(stranger.device), false);
  await ada.logs.enrolCode();
  assert.equal(await admits(stranger.device), true, "a code is found among more old ones than are read at once");
  clock += 16 * 60_000;

  const elsewhere = await ada.logs.foundWorkspace("Elsewhere");
  await stranger.logs.join(invitation(await ada.logs.inviteCode(elsewhere, "viewer")));
  await until(() => admits(stranger.device), admitted => admitted, "a member of another of its workspaces admitted");
  await ada.logs.setRole(elsewhere, (await stranger.logs.me()).person, "none");
  assert.equal(await admits(stranger.device), false, "a member removed is refused once the host has the removal");
  assert.equal(await admits(cy.device), true);

  const cached = relayAdmission(ada.logs, join(ada.logs.directory, "offers"), { now: () => clock, cacheMs: 60_000 });
  assert.equal(await cached(cy.device), true);
  await ada.logs.setRole(workspace, (await cy.logs.me()).person, "none");
  assert.equal(await cached(cy.device), true, "what was admitted is kept for a few seconds");
  clock += 61_000;
  assert.equal(await cached(cy.device), false);
});

test("a relay-vouch request names a relay and at most a thousand and twenty-four device keys", () => {
  const device = Buffer.alloc(32, 7).toString("base64url");
  assert.deepEqual(parseMeshRequest({ type: "relay-vouch", relay: "https://relay.example.com/", devices: [device, device] }), { type: "relay-vouch", relay: "https://relay.example.com/", devices: [device] });
  assert.deepEqual(parseMeshRequest({ type: "relay-vouch", relay: "http://203.0.113.5:3340/", devices: [] }), { type: "relay-vouch", relay: "http://203.0.113.5:3340/", devices: [] });
  assert.equal(parseMeshRequest({ type: "relay-vouch", relay: "ftp://relay.example.com/", devices: [device] }), null);
  assert.equal(parseMeshRequest({ type: "relay-vouch", relay: "https://relay.example.com/", devices: ["not a key"] }), null);
  assert.equal(parseMeshRequest({ type: "relay-vouch", relay: "https://relay.example.com/", devices: [device], workspace: "x" }), null);
  const many = Array.from({ length: meshLimits.relayVouched + 1 }, (_, index) => Buffer.alloc(32, index % 256).toString("base64url"));
  assert.equal(parseMeshRequest({ type: "relay-vouch", relay: "https://relay.example.com/", devices: many }), null);
  assert.ok(JSON.stringify({ type: "relay-vouch", relay: `https://${"r".repeat(250)}.example/`, devices: many.slice(1) }).length < meshLimits.messageBytes, "the most it names fits in a message");
});

test("a host's relay carries whom the members of a workspace that names it vouch for, while they are members and for fifteen minutes", bounded, async t => {
  const relay = "http://127.0.0.1:9/";
  const ada = await started(t, await made(), { relays: [relay] });
  const engine = await ada.logs.foundWorkspace("Engine");
  await ada.logs.setWorkspace(engine, WORKSPACE_RELAYS_SETTING, { relays: [relay] });
  const plain = await ada.logs.foundWorkspace("Plain");
  const hal = await started(t, await made(), { relays: [relay] });
  const bea = await started(t, await made(), { relays: "none" });
  const ivy = await started(t, await made(), { relays: "none" });
  await hal.logs.join(invitation(await ada.logs.inviteCode(engine, "viewer")));
  await ivy.logs.join(invitation(await ada.logs.inviteCode(plain, "member")));
  await until(() => ada.logs.members(engine), found => found.length === 2, "Hal joining Engine");
  await until(() => ada.logs.members(plain), found => found.length === 2, "Ivy joining Plain");
  await until(() => peerDevices(ada.logs), found => found.has(hal.device) && found.has(ivy.device), "Ada keeping Hal's and Ivy's devices");

  let clock = Date.now();
  const vouches = new RelayVouches(relay, () => clock);
  const admits = relayAdmission(ada.logs, join(ada.logs.directory, "offers"), { now: () => clock, cacheMs: 0, vouches });
  const vouch = (by: HostMesh, devices: string[], options: { relay?: string; connection?: string; into?: RelayVouches } = {}) =>
    answerVouch(ada.logs, "into" in options ? options.into : vouches, { type: "relay-vouch", relay: options.relay ?? relay, devices }, by.device, { connection: options.connection ?? by.device });
  const refused = (status: number) => (error: unknown) => error instanceof MeshError && error.status === status;

  assert.equal(await admits(bea.device), false, "a member of none of its workspaces isn't carried");
  assert.deepEqual(await vouch(hal, [bea.device]), { type: "ok" });
  assert.equal(await admits(bea.device), true, "a member of a workspace that names the relay vouches for a member of another of its workspaces, which the relay's host doesn't keep");
  assert.equal((await peerDevices(ada.logs)).has(bea.device), false, "so it is the vouch that lets her through");

  await assert.rejects(vouch(ivy, [bea.device]), refused(403), "a member of a workspace that doesn't name the relay");
  await assert.rejects(vouch(bea, [bea.device]), refused(403), "a stranger");
  await assert.rejects(vouch(hal, [bea.device], { connection: ivy.device }), refused(403), "a key proven over another device's connection");
  await assert.rejects(vouch(hal, [bea.device], { relay: "https://relay.example.com/" }), refused(404), "a relay this host doesn't serve");
  await assert.rejects(vouch(hal, [bea.device], { into: undefined }), refused(404), "a host that serves no relay limited to members");
  assert.deepEqual(await vouch(ada, [ivy.device]), { type: "ok" }, "the relay's own person vouches too");

  await vouch(hal, [ivy.device]);
  assert.equal(await admits(bea.device), false, "a vouch replaces the one before it");
  await vouch(hal, [bea.device]);
  clock += VOUCHED_MS;
  assert.equal(await admits(bea.device), false, "and lasts fifteen minutes unless it is made again");
  await vouch(hal, [bea.device]);
  assert.equal(await admits(bea.device), true);
  await ada.logs.setWorkspace(engine, WORKSPACE_RELAYS_SETTING, null);
  assert.equal(await admits(bea.device), false, "it counts only while the voucher's workspace names the relay");
  await ada.logs.setWorkspace(engine, WORKSPACE_RELAYS_SETTING, { relays: [relay] });
  assert.equal(await admits(bea.device), true);
  await ada.logs.setRole(engine, (await hal.logs.me()).person, "none");
  assert.equal(await admits(bea.device), false, "and while the voucher is a member");
});

test("a host vouches to the hosts on its workspaces' relays, to none turned off in the workspace it shares with them, and takes no vouch from one", async () => {
  const relay = "https://relay.example.com/";
  const key = (fill: number) => Buffer.alloc(32, fill).toString("base64url");
  const [ada, hal, ivy, log] = [key(1), key(2), key(3), key(4)];
  const [adas, hals, ivys] = [key(11), key(12), key(13)];
  const at = (device: string) => ({ key: device, kind: "host", name: "A host", address: { device, relay } });
  const users: Record<string, Pick<UserLogState, "devices" | "settings">> = { [ada]: { devices: [at(adas)], settings: {} }, [hal]: { devices: [at(hals)], settings: {} }, [ivy]: { devices: [at(ivys)], settings: {} } } as never;
  const named: WorkspaceLogState = {
    log, rules: 1, name: "Engine", founder: ada, owners: [ada], roles: { [ada]: "owner", [hal]: "member", [ivy]: "member" },
    unconfirmed: {}, grants: {}, settings: { [WORKSPACE_RELAYS_SETTING]: { relays: [relay] } }, offers: [], successors: [], heads: [], waiting: [], refused: [],
  };
  let state = named;
  const logs = {
    device: adas, me: async () => ({ person: ada, state: users[ada] }),
    store: { logs: async () => [{ id: log, kind: "workspace" }], workspace: async () => state, user: async (person: string) => users[person] },
  } as unknown as RelayLogs;
  const targets = async () => (await vouchTargets(logs)).map(target => target.device).sort();
  assert.deepEqual(await targets(), [hals, ivys].sort(), "the members' hosts on a relay the workspace names");
  assert.equal((await relayVouchers(logs, relay)).has(hals), true);

  const off = { value: { state: "inactive" as const }, by: { person: ada } };
  state = { ...named, settings: { ...named.settings, [peerSettingKey(hals)]: off.value }, peerWrites: { [peerSettingKey(hals)]: [off] } };
  assert.deepEqual(await targets(), [ivys], "a host turned off in the workspace is told nothing of whom this host knows");
  assert.equal((await relayVouchers(logs, relay)).has(hals), false, "and isn't taken as a voucher");
});

test("a host serves iroh's relay, names it in its address, admits its members' devices through it and refuses a stranger's", needsRelay, async t => {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const lines: string[] = [];
  const adaDirectory = await made();
  const ada = await started(t, adaDirectory, { relays: "none", relay: { url, binary: binary!, bind: "127.0.0.1" } }, lines);
  assert.equal(ada.relay?.url, `${url}/`);
  assert.ok(lines.some(line => line.includes(`Serving iroh's relay at ${url}/`) && line.includes("its workspaces' members")), lines.join("\n"));
  await until(() => Promise.resolve(ada.address().relay), relay => relay === `${url}/`, "the host's address to name its own relay");

  const config = await readFile(join(adaDirectory, "mesh", "relay", "relay.toml"), "utf8");
  const answering = /url = "(http:\/\/127\.0\.0\.1:\d+\/access)"/.exec(config)![1]!;
  const asked = (headers: Record<string, string>) => fetch(answering, { method: "POST", headers }).then(async response => [response.status, await response.text()] as const);
  assert.deepEqual(await asked({ "x-iroh-endpoint-id": hex(ada.device) }), [403, "false"], "the host answers only the relay it started, which knows its secret");
  assert.deepEqual(await asked({ "x-iroh-endpoint-id": hex(ada.device), authorization: "Bearer wrong" }), [403, "false"]);

  const workspace = await ada.logs.foundWorkspace("Engine");
  const cyDirectory = await made();
  const cyFirst = await started(t, cyDirectory, { relays: "none" });
  await cyFirst.logs.join(invitation(await ada.logs.inviteCode(workspace, "member")));
  await until(() => ada.logs.members(workspace), found => found.length === 2, "Cy joining");
  await cyFirst.close();
  const cy = await started(t, cyDirectory, { relays: [`${url}/`] });
  const onRelay = { device: ada.device, relay: `${url}/` };
  const answer = await until(() => cy.endpoint.ping(onRelay, { timeoutMs: 5_000 }).catch(() => undefined), reached => reached !== undefined, "Cy reaching Ada through her relay", 20);
  assert.ok(answer, "a member's device reaches the host through its relay alone");

  const stranger = await started(t, await made(), { relays: [`${url}/`] });
  await assert.rejects(stranger.endpoint.ping(onRelay, { timeoutMs: 6_000 }), MeshError, "a stranger's device is turned away by the relay, and can't reach the host through it");
  await ada.logs.enrolCode();
  const opened = await until(() => stranger.endpoint.ping(onRelay, { timeoutMs: 5_000 }).catch(() => undefined), reached => reached !== undefined, "the stranger reaching Ada while her code is open", 20);
  assert.ok(opened, "the same stranger gets through once the host has a code open, so it was the relay that turned it away");

  await ada.close();
  assert.equal(await tcpListening(port), false, "the relay ends with the host");
});

test("a host whose home is a member's relay vouches there for its other workspaces' members, who then reach it through that relay alone", needsRelay, async t => {
  const url = `http://127.0.0.1:${await freePort()}/`;
  const adaDirectory = await made();
  const adaFirst = await started(t, adaDirectory, { relays: "none" });
  const engine = await adaFirst.logs.foundWorkspace("Engine");
  await adaFirst.logs.setWorkspace(engine, WORKSPACE_RELAYS_SETTING, { relays: [url] });
  const beaDirectory = await made();
  const beaFirst = await started(t, beaDirectory, { relays: "none" });
  const other = await beaFirst.logs.foundWorkspace("Other");
  const halDirectory = await made();
  const halFirst = await started(t, halDirectory, { relays: "none" });
  await halFirst.logs.join(invitation(await adaFirst.logs.inviteCode(engine, "member")));
  await halFirst.logs.join(invitation(await beaFirst.logs.inviteCode(other, "member")));
  await until(() => adaFirst.logs.members(engine), found => found.length === 2, "Hal joining Engine");
  await until(() => beaFirst.logs.members(other), found => found.length === 2, "Hal joining Other");
  await Promise.all([adaFirst.close(), beaFirst.close(), halFirst.close()]);

  const ada = await started(t, adaDirectory, { relays: [url], relay: { url, binary: binary!, bind: "127.0.0.1" } });
  await until(() => Promise.resolve(ada.address().relay), relay => relay === url, "Ada's address to name her relay");
  const hal = await started(t, halDirectory, { relays: [url] });
  await until(() => Promise.resolve(hal.address().relay), relay => relay === url, "Hal's home to be the relay Engine names");
  await hal.logs.syncWith(ada.address());
  const bea = await started(t, beaDirectory, { relays: [url] });
  assert.equal((await peerDevices(ada.logs)).has(bea.device), false, "Ada keeps nothing of Bea, who shares no workspace with her");

  await until(() => hal.vouchToRelays().then(() => bea.endpoint.ping({ device: hal.device, relay: url }, { timeoutMs: 5_000 })).catch(() => undefined), reached => reached !== undefined,
    "Bea reaching Hal through Ada's relay once Hal vouched for her there", 20);
  const stranger = await started(t, await made(), { relays: [url] });
  await assert.rejects(stranger.endpoint.ping({ device: hal.device, relay: url }, { timeoutMs: 6_000 }), MeshError, "while a device nobody vouched for is still turned away");
});

test("a relay that asks the console carries the devices of the workspaces shared with it, a stranger only while it is open, and nobody while the console is down", needsRelay, async t => {
  const token = randomBytes(32).toString("hex");
  const config = await loadConfig({
    APP_ORIGIN: "https://preview.pikibun.example", DATABASE_URL: "sqlite::memory:", HOST: "127.0.0.1", PORT: "0", WEB_APP: "off",
    MESH_CONSOLE: "on", MESH_DIR: await made(), MESH_RELAYS: "none", RELAY_ACCESS_TOKEN: token,
  });
  const server = await startServer(config, { meshTransport: irohTransport, meshBind: "127.0.0.1:0" });
  let serverClosed = false;
  t.after(() => serverClosed ? undefined : server.close());
  const meshConsole = config.env.MESH!;

  const port = await freePort();
  const url = `http://127.0.0.1:${port}/`;
  const relayDirectory = await made();
  await writeFile(join(relayDirectory, "relay.toml"), relayConfig(relayPlan({ url, bind: "127.0.0.1", access: "members" }), relayDirectory,
    `http://127.0.0.1:${server.address.port}${RELAY_ACCESS_PATH}`));
  const relay = spawn(binary!, ["--config-path", join(relayDirectory, "relay.toml")], { stdio: "ignore", env: { ...process.env, IROH_RELAY_HTTP_BEARER_TOKEN: token } });
  t.after(() => { relay.kill(); });
  await until(() => tcpListening(port), listening => listening, "iroh's relay to listen");

  const adaDirectory = await made();
  const cyDirectory = await made();
  const adaFirst = await started(t, adaDirectory, { relays: "none" });
  const workspace = await adaFirst.logs.foundWorkspace("Engine");
  const cyFirst = await started(t, cyDirectory, { relays: "none" });
  await cyFirst.logs.join(invitation(await adaFirst.logs.inviteCode(workspace, "member")));
  await meshConsole.enrol(await adaFirst.logs.enrolCode());
  await until(() => meshConsole.refresh(), found => found.enabled && found.machines.some(item => item.device === cyFirst.device), "the console learning of Cy");
  await meshConsole.shareRelay(workspace, true);
  await adaFirst.close();
  await cyFirst.close();

  const ada = await started(t, adaDirectory, { relays: [url] });
  const cy = await started(t, cyDirectory, { relays: [url] });
  const onRelay = { device: ada.device, relay: url };
  const reached = await until(() => cy.endpoint.ping(onRelay, { timeoutMs: 5_000 }).catch(() => undefined), value => value !== undefined, "Cy reaching Ada through a private relay that asks the console", 20);
  assert.ok(reached, "a member's device reaches a host of a shared workspace from its address on the relay alone");

  const stranger = await started(t, await made(), { relays: [url] });
  await assert.rejects(stranger.endpoint.ping(onRelay, { timeoutMs: 6_000 }), MeshError, "a stranger's device is turned away");
  const overview = await meshConsole.overview();
  assert.ok(overview.enabled && overview.relay?.refused.some(item => item.device === stranger.device), "and the console lists it as refused");
  await meshConsole.openRelay(15);
  const opened = await until(() => stranger.endpoint.ping(onRelay, { timeoutMs: 5_000 }).catch(() => undefined), value => value !== undefined, "the stranger getting through while the relay is open", 20);
  assert.ok(opened, "the same stranger gets through while an administrator keeps the relay open, so it was the console that turned it away");
  await meshConsole.openRelay(0);

  await server.close();
  serverClosed = true;
  const late = await started(t, await made(), { relays: [url] });
  await assert.rejects(late.endpoint.ping(onRelay, { timeoutMs: 6_000 }), MeshError, "with the console down, the relay admits no new device");
});

test("a relay open to everyone carries a stranger's connection too", needsRelay, async t => {
  const url = `http://127.0.0.1:${await freePort()}`;
  const ada = await started(t, await made(), { relays: "none", relay: { url, binary: binary!, bind: "127.0.0.1", access: "everyone" } });
  await until(() => Promise.resolve(ada.address().relay), relay => relay === `${url}/`, "the host's address to name its own relay");
  const stranger = await started(t, await made(), { relays: [`${url}/`] });
  const reached = await until(() => stranger.endpoint.ping({ device: ada.device, relay: `${url}/` }, { timeoutMs: 5_000 }).catch(() => undefined), value => value !== undefined, "a stranger reaching the host", 20);
  assert.ok(reached);
});

test("a connection through a relay names the relay that carries it, which the app marks as a private one", needsRelay, async t => {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}/`;
  const relayDirectory = await made();
  await writeFile(join(relayDirectory, "relay.toml"), relayConfig(relayPlan({ url, bind: "127.0.0.1", access: "everyone" }), relayDirectory));
  const relay = spawn(binary!, ["--config-path", join(relayDirectory, "relay.toml")], { stdio: "ignore" });
  t.after(() => { relay.kill(); });
  await until(() => tcpListening(port), listening => listening, "iroh's relay to listen");
  const transport = irohTransport();
  const seen: string[] = [];
  for (let round = 0; round < 5; round++) {
    const [host, peer] = await Promise.all([0, 1].map(() => transport.open({ secret: randomBytes(32), alpn: "pikibun/relay-path-test/1", relays: [url], bind: "127.0.0.1:0" })));
    try {
      await until(() => Promise.resolve(host!.address().relay), found => found === url, "the host's home relay");
      void host!.accept().then(incoming => incoming?.accept()).catch(() => {});
      const connection = await peer!.connect({ key: host!.key, relay: url, direct: [] });
      const path = await connection.path();
      seen.push(`${path.kind} ${path.address}`);
      if (path.kind !== "relay") continue;
      assert.equal(pathAddress("relay", path.address), url, "a connection through a relay names the relay that carries it");
      assert.equal(meshLinkSummary(meshLink(path)), `This computer · Relay through 127.0.0.1:${port} (private)${path.rttMs === undefined ? "" : `, ${Math.round(path.rttMs)} ms`}`);
      return;
    } finally {
      await Promise.all([host!.close(), peer!.close()]);
    }
  }
  assert.fail(`Each connection had found its direct path before it was asked: ${seen.join("; ")}`);
});

test("a relay with a certificate given in files serves HTTPS with it, and binds its QUIC port for address discovery", needsRelay, async t => {
  const directory = await made();
  const { cert, key } = selfSigned("localhost");
  assert.equal(new X509Certificate(cert).subject, "CN=localhost");
  await writeFile(join(directory, "cert.pem"), cert);
  await writeFile(join(directory, "key.pem"), key, { mode: 0o600 });
  const https = await freePort();
  const quic = await freeUdpPort();
  const served = await serveRelay(directory, {
    url: `https://localhost:${https}`, binary: binary!, bind: "127.0.0.1", access: "everyone",
    certificate: { cert: join(directory, "cert.pem"), key: join(directory, "key.pem") }, ports: { http: await freePort(), quic },
  }, () => Promise.resolve(false), () => {});
  t.after(() => served.close());
  const shown = await until(() => new Promise<string | undefined>(resolve => {
    const asking = request({ host: "127.0.0.1", port: https, servername: "localhost", path: "/", rejectUnauthorized: false }, response => {
      response.resume();
      resolve((response.socket as unknown as { getPeerCertificate(): { fingerprint256: string } }).getPeerCertificate().fingerprint256);
    });
    asking.once("error", () => resolve(undefined));
    asking.end();
  }), fingerprint => fingerprint !== undefined, "the relay to answer over HTTPS");
  assert.equal(shown, new X509Certificate(cert).fingerprint256, "the certificate it serves is the one given");
  assert.equal(await udpTaken(quic), true, "its QUIC address discovery listens");
  await served.close();
  assert.equal(await udpTaken(quic), false);
});

test("a relay that ends is started again, and again after a start that failed", { ...needsRelay, skip: needsRelay.skip || (process.platform === "win32" ? "a shell script stands in for the binary" : false) }, async () => {
  const directory = await made();
  const wrapper = join(directory, "iroh-relay-wrapper");
  const pidFile = join(directory, "pid");
  const failFile = join(directory, "fail");
  await writeFile(wrapper, `#!/bin/sh\nif [ -e '${failFile}' ]; then echo 'told to fail' >&2; exit 3; fi\necho $$ > '${pidFile}'\nexec '${binary}' "$@"\n`, { mode: 0o755 });
  const port = await freePort();
  const lines: string[] = [];
  const served = await serveRelay(directory, { url: `http://127.0.0.1:${port}`, binary: wrapper, bind: "127.0.0.1", access: "everyone", restartMs: 200 }, () => Promise.resolve(false), line => { lines.push(line); });
  try {
    const first = Number((await readFile(pidFile, "utf8")).trim());
    await writeFile(failFile, "");
    process.kill(first, "SIGKILL");
    await until(() => Promise.resolve(lines.join("\n")), said => said.includes("didn't start again"), "a restart that failed");
    assert.match(lines[0]!, /ended \(SIGKILL\); starting it again in 0\.2s/);
    assert.match(lines.join("\n"), /told to fail/, "what the relay said is in the host's log");
    await rm(failFile);
    await until(async () => Number((await readFile(pidFile, "utf8").catch(() => "0")).trim()), pid => pid !== first && pid > 0, "the relay started again");
    await until(() => tcpListening(port), up => up, "the relay listening again");
  } finally {
    await served.close();
  }
  assert.equal(await tcpListening(port), false);
});

test("a host told to serve a relay it can't start says how to install it, or that its port is taken, and starts nothing", bounded, async () => {
  const directory = await made();
  await assert.rejects(HostMesh.start(directory, { relays: "none", bind: "127.0.0.1:0", background: false, relay: { url: `http://127.0.0.1:${await freePort()}`, binary: join(directory, "no-iroh-relay") } }),
    (error: unknown) => error instanceof ConnectorSetupError && error.message.includes(IROH_RELAY_INSTALL) && error.message.includes("--iroh-relay"));
  await assert.rejects(readFile(join(directory, "mesh.json")), "no endpoint was opened");

  const taken = createServer();
  await new Promise<void>(resolve => taken.listen(0, "127.0.0.1", resolve));
  const port = (taken.address() as { port: number }).port;
  try {
    await assert.rejects(HostMesh.start(directory, { relays: "none", bind: "127.0.0.1:0", background: false, relay: { url: `http://127.0.0.1:${port}`, bind: "127.0.0.1", binary: join(directory, "no-iroh-relay") } }),
      (error: unknown) => error instanceof ConnectorSetupError && /already listens on 127\.0\.0\.1:\d+.*left running/.test(error.message));
  } finally {
    await new Promise(resolve => taken.close(resolve));
  }
});
