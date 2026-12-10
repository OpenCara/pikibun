import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app } from "../apps/server/src/index.js";
import { consoleRelays, MeshConsole, type MeshConsoleLike } from "../apps/server/src/mesh/console.js";
import { CONSOLE_OFF } from "../apps/server/src/mesh/routes.js";
import { loadConfig } from "../apps/server/src/config.js";
import type { Env } from "../apps/server/src/types.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { decodeMeshCode } from "../packages/shared/src/mesh.js";
import { publicRelays, WORKSPACE_RELAYS_SETTING } from "../packages/shared/src/mesh-relays.js";
import type { ConsoleMachine, ConsoleOverview } from "../packages/shared/src/mesh-console.js";
import { testDatabase } from "./helpers/accounts.js";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { startServer } from "../apps/server/src/serve.js";
import { RELAY_ACCESS_PATH } from "../packages/shared/src/mesh-console.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const bounded = { timeout: 120_000 };
const origin = "http://localhost:8787";
const password = "correct horse battery";

setTimeout(() => { process.stderr.write("tests/mesh-console.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-console.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

const made: string[] = [];
after(() => Promise.all(made.map(directory => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))));

async function temporary(prefix: string): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  await chmod(directory, 0o700);
  made.push(directory);
  return directory;
}

async function host(t: TestContext, name: string): Promise<HostMesh> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-console-host-")));
  await chmod(directory, 0o700);
  const remove = () => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const mesh = await HostMesh.start(directory, { ...loopback, syncMs: 3_600_000, name }).catch(async (error: unknown) => {
    await remove();
    throw error;
  });
  let closing: Promise<void> | undefined;
  const close = mesh.close.bind(mesh);
  mesh.close = () => {
    closing ??= close();
    return closing;
  };
  t.after(async () => {
    await mesh.close();
    await remove();
  });
  return mesh;
}

async function meshConsole(t: TestContext, directory?: string, extra: Partial<Parameters<typeof MeshConsole.open>[0]> = {}): Promise<MeshConsole> {
  const opened = await MeshConsole.open({
    directory: directory ?? await temporary("mesh-console-"), name: "Pikibun console (test)", transport: irohTransport(), ...loopback,
    background: false, probeTimeoutMs: 3_000, syncWaitMs: 2_000, ...extra,
  });
  t.after(() => opened.close());
  return opened;
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 400): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

type Enabled = Extract<ConsoleOverview, { enabled: true }>;

const enabled = (overview: ConsoleOverview): Enabled => {
  assert.equal(overview.enabled, true);
  return overview as Enabled;
};

const machine = (overview: Enabled, device: string): ConsoleMachine => {
  const found = overview.machines.find(item => item.device === device);
  assert.ok(found, `the console lists ${device}`);
  return found;
};

test("the console is nobody's until a host's code enrols it, then lists its person's and their members' machines and networks, and which hosts answer", bounded, async t => {
  const laptop = await host(t, "Laptop");
  await laptop.logs.set("name", "Fay");
  const ws = await laptop.logs.foundWorkspace("Team");
  const nas = await host(t, "Gus's NAS");
  await nas.logs.set("name", "Gus");
  assert.deepEqual(await nas.logs.join(decodeMeshCode(await laptop.logs.inviteCode(ws, "member")) as never), { workspace: ws, role: "member" });

  const directory = await temporary("mesh-console-");
  const first = await meshConsole(t, directory);
  const before = await first.overview();
  assert.deepEqual(before.enabled && [before.console.enrolled, before.console.person, before.machines, before.networks], [false, undefined, [], []], "it is nobody's device and shows nothing");
  if (process.platform !== "win32") assert.equal((await stat(join(directory, "device.json"))).mode & 0o777, 0o600, "its key is its own, private to the server");
  await assert.rejects(first.enrol(await laptop.logs.inviteCode(ws, "member")), (error: unknown) => error instanceof MeshError && error.status === 400, "an invitation isn't an enrolment");

  assert.deepEqual(await first.enrol(await laptop.logs.enrolCode()), { person: laptop.person });
  assert.deepEqual((await laptop.logs.me()).state.devices.map(device => [device.name, device.kind]), [["Laptop", "host"], ["Pikibun console (test)", "app"]],
    "it is enrolled as one of its person's devices, which are the ones that decide it");

  const enrolled = enabled(await until(() => first.refresh(), found => found.enabled && found.machines.some(item => item.device === nas.device), "the console fetching the member's log"));
  assert.deepEqual([enrolled.console.enrolled, enrolled.console.person, enrolled.console.personName], [true, laptop.person, "Fay"]);
  assert.deepEqual(enrolled.networks.map(network => [network.id, network.name, network.role, network.members.map(member => [member.name, member.role, member.you])]),
    [[ws, "Team", "owner", [["Fay", "owner", true], ["Gus", "member", false]]]]);
  assert.deepEqual(enrolled.machines.map(item => [item.name, item.kind, item.personName, item.yours, item.console]), [
    ["Laptop", "host", "Fay", true, false],
    ["Pikibun console (test)", "app", "Fay", true, true],
    ["Gus's NAS", "host", "Gus", false, false],
  ], "its own person's first, then the members', each with whose it is");
  assert.deepEqual(machine(enrolled, nas.device).workspaces, [ws], "with the networks it is in through its person");
  const online = machine(enrolled, laptop.device);
  assert.equal(online.status, "online", "a host that answers its ping is online");
  assert.ok(online.lastSeen && online.checkedAt && typeof online.milliseconds === "number");
  assert.deepEqual([online.link?.method, online.link?.network], ["direct", "local"], "and says how it was reached: directly, on this computer");
  assert.deepEqual(machine(enrolled, first.device).status, "online", "the console itself is up while it answers");

  await nas.close();
  const after = enabled(await first.refresh());
  const offline = machine(after, nas.device);
  assert.equal(offline.status, "offline", "a host that stopped is offline");
  assert.ok(offline.lastSeen, "and keeps when it was last seen");
  assert.ok(offline.error);
  assert.equal(offline.milliseconds, undefined);
  assert.equal(machine(after, laptop.device).status, "online");

  await first.close();
  const again = await meshConsole(t, directory);
  assert.equal(again.device, first.device, "the console's key outlives a restart");
  const restarted = enabled(await again.overview());
  assert.equal(restarted.console.enrolled, true, "and so does whose device it is");
  assert.equal(machine(restarted, laptop.device).status, "unchecked", "what pings found isn't kept: nothing is known until the first round");

  await laptop.logs.removeDevice(again.device);
  const removed = enabled(await until(() => again.refresh(), found => found.enabled && !found.console.enrolled, "the console hearing that it was removed", 40));
  assert.equal(removed.console.enrolled, false, "a device of its person removes it, since it was enrolled after them");
  assert.deepEqual(removed.machines, []);
});

test("the console keeps the relays MESH_RELAYS gives it, whatever relays its person's workspaces name", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const ws = await laptop.logs.foundWorkspace("Team");
  const opened = await meshConsole(t);
  await opened.enrol(await laptop.logs.enrolCode());
  await laptop.logs.setWorkspace(ws, WORKSPACE_RELAYS_SETTING, { relays: ["https://relay.example.com/"] });
  await until(async () => { await opened.client.logs.syncWith(laptop.address()); return opened.client.logs.store.workspace(ws); },
    state => state?.settings[WORKSPACE_RELAYS_SETTING] !== undefined, "the console hearing of the workspace's relays");
  assert.deepEqual((await opened.client.relayPolicy())?.relays, ["https://relay.example.com/"], "it sees what the workspace names");
  await opened.client.followRelays();
  assert.equal(opened.client.relays(), "none", "and doesn't dial it from the server");
});

const fixedOverview: ConsoleOverview = {
  enabled: true, console: { device: "device-key", name: "Console", address: { device: "device-key" }, enrolled: false }, machines: [], networks: [],
};

async function fixture(t: TestContext, mesh?: MeshConsoleLike, overrides: Partial<Env> = {}) {
  const { db } = await testDatabase();
  t.after(() => db.close());
  const env: Env = { DB: db, APP_ORIGIN: origin, TEST_AUTH_ENABLED: "true", TEST_AUTH_SECRET: "mesh-console-test-secret-not-for-deployment",
    TEST_AUTH_EXPIRES_AT: new Date(Date.now() + 3600000).toISOString(), PASSWORD_AUTH: "true", SIGNUP: "open", ADMIN_USER_IDS: "password:root", ...(mesh ? { MESH: mesh } : {}), ...overrides };
  const request = (method: string, path: string, init: { headers?: Record<string, string>; body?: unknown } = {}) =>
    app.request(path, { method, headers: { ...(init.body === undefined ? {} : { "Content-Type": "application/json" }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body) }, env);
  const signUp = async (username: string) => {
    const admins = env.ADMIN_USER_IDS;
    env.ADMIN_USER_IDS = "";
    const response = await request("POST", "/api/auth/password/signup", { headers: { Origin: origin }, body: { username, password } });
    env.ADMIN_USER_IDS = admins;
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    const csrf = await (await request("GET", "/api/auth/csrf", { headers: { Cookie: cookie } })).json() as { csrfToken: string };
    return { Cookie: cookie, Origin: origin, "X-CSRF-Token": csrf.csrfToken };
  };
  return { env, request, signUp };
}

const relayUnused = {
  act: () => Promise.resolve({ overview: fixedOverview }),
  relayAdmits: () => Promise.resolve(false),
  shareRelay: () => Promise.resolve(fixedOverview),
  openRelay: () => Promise.resolve(fixedOverview),
};

test("the console's routes answer the server's administrators only, and pass the mesh's refusals on", async t => {
  const enrolled: string[] = [];
  const f = await fixture(t, {
    ...relayUnused,
    overview: () => Promise.resolve(fixedOverview),
    refresh: () => Promise.resolve({ ...fixedOverview, probedAt: "2026-01-01T00:00:00.000Z" }),
    enrol: code => {
      if (code === "used") return Promise.reject(new MeshError(403, "That code was used already"));
      if (code === "broken") return Promise.reject(new MeshError(500, "Something inside broke"));
      enrolled.push(code);
      return Promise.resolve({ person: "person-key" });
    },
  });
  assert.equal((await f.request("GET", "/api/admin/mesh")).status, 401, "nobody signed in sees nothing");
  const root = await f.signUp("root");
  const ada = await f.signUp("ada");
  assert.equal((await f.request("GET", "/api/admin/mesh", { headers: ada })).status, 403, "an account that isn't an administrator is refused");
  assert.equal((await f.request("POST", "/api/admin/mesh/sync", { headers: ada })).status, 403);

  const overview = await f.request("GET", "/api/admin/mesh", { headers: { Cookie: root.Cookie } });
  assert.equal(overview.status, 200);
  assert.deepEqual(await overview.json(), fixedOverview);
  assert.equal((await f.request("POST", "/api/admin/mesh/sync", { headers: { Cookie: root.Cookie, Origin: origin } })).status, 403, "a change needs the CSRF token");
  assert.equal(((await (await f.request("POST", "/api/admin/mesh/sync", { headers: root })).json()) as { probedAt?: string }).probedAt, "2026-01-01T00:00:00.000Z");

  const enrol = (code: unknown) => f.request("POST", "/api/admin/mesh/enrol", { headers: root, body: { code } });
  assert.equal((await enrol("  mesh-enrol1.good  ")).status, 200);
  assert.deepEqual(enrolled, ["mesh-enrol1.good"], "the code is passed on trimmed");
  const used = await enrol("used");
  assert.deepEqual([used.status, await used.json()], [403, { error: "That code was used already", code: "mesh_refused" }]);
  assert.equal((await enrol("broken")).status, 502, "what the mesh fails with inside is a bad gateway, not the server's own failure");
  assert.equal((await enrol(42)).status, 400);
  assert.equal((await enrol("x".repeat(4097))).status, 400, "a code longer than any the mesh makes");
  assert.equal((await enrol("x".repeat(5000))).status, 413);
});

test("a server without the console says so, to administrators, and how to turn it on", async t => {
  const f = await fixture(t);
  const root = await f.signUp("root");
  assert.deepEqual(await (await f.request("GET", "/api/admin/mesh", { headers: root })).json(), { enabled: false, reason: CONSOLE_OFF });
  const refused = await f.request("POST", "/api/admin/mesh/enrol", { headers: root, body: { code: "mesh-enrol1.x" } });
  assert.equal(refused.status, 503);
  assert.equal(((await f.request("GET", "/api/health")).headers.get("content-type") ?? "").includes("json"), true);
  assert.equal((await (await f.request("GET", "/api/health")).json() as { meshConsole: boolean }).meshConsole, false);

  const failed = await fixture(t, undefined, { MESH_UNAVAILABLE: "The console couldn't start: no iroh here" });
  const admin = await failed.signUp("root");
  assert.deepEqual(await (await failed.request("GET", "/api/admin/mesh", { headers: admin })).json(), { enabled: false, reason: "The console couldn't start: no iroh here" },
    "and why it couldn't start, where it was on");
});

test("the console's page and its script are served to anyone, under the server's content security policy, and ask the API for everything", async t => {
  const f = await fixture(t);
  const page = await f.request("GET", "/console");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") ?? "", /text\/html/);
  assert.match(page.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  const body = await page.text();
  assert.match(body, /<script type="module" src="\/console\/console\.js"><\/script>/);
  assert.doesNotMatch(body.replace(/<script type="module" src="[^"]+"><\/script>/, ""), /<script/, "no inline script, which the policy would block");
  const script = await f.request("GET", "/console/console.js");
  assert.match(script.headers.get("content-type") ?? "", /javascript/);
  const source = await script.text();
  assert.doesNotThrow(() => new Function(source.replace(/^\s*import\b.*$/gm, "")), "the script parses");
  for (const path of ["/api/admin/mesh", "/api/admin/mesh/enrol", "/api/admin/mesh/sync", "/api/admin/mesh/relay/share", "/api/admin/mesh/relay/open", "/api/auth/password/login", "/api/auth/csrf"]) {
    assert.ok(source.includes(`"${path}"`), path);
  }
  assert.doesNotMatch(source, /pikibun\.com/, "the console sends nobody to another server");
  assert.match((await f.request("GET", "/console/console.css")).headers.get("content-type") ?? "", /text\/css/);
});

test("the image's build has every file of the host's code that the server bundles, and no other", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const result = await build({
    entryPoints: [`${root}apps/server/src/main.ts`], bundle: true, platform: "node", format: "esm", write: false, metafile: true, logLevel: "silent",
    external: ["pg-native", "bufferutil", "utf-8-validate", "@number0/iroh"], absWorkingDir: root,
  });
  const bundled = Object.keys(result.metafile.inputs).filter(input => input.startsWith("apps/runner/")).sort();
  assert.ok(bundled.includes("apps/runner/src/mesh/iroh-transport.ts"), "the server bundles iroh's transport");
  assert.ok(!bundled.includes("apps/runner/src/protocol.ts"), "and not the connector's protocol, which would bring half the host with it");
  const dockerfile = (await readFile(`${root}Dockerfile`, "utf8")).replace(/\\\r?\n/g, " ");
  const copied = [...dockerfile.matchAll(/^COPY (?!--)(.+) (\S+)$/gm)].flatMap(([, sources, target]) =>
    sources!.split(/\s+/).filter(source => source.startsWith("apps/runner/")).map(source => target!.endsWith("/") ? `${target}${source.split("/").at(-1)}` : source));
  const ignore = (await readFile(`${root}.dockerignore`, "utf8")).split(/\r?\n/);
  assert.ok(!ignore.includes("apps/runner"), "apps/runner's contents are left out, not the directory, which nothing below it could be let back out of");
  const included = ignore.filter(line => line.startsWith("!apps/runner/") && line.endsWith(".ts")).map(line => line.slice(1));
  for (const file of included) {
    const parents = file.split("/").slice(2, -1).map((_, index, parts) => `apps/runner/${parts.slice(0, index + 1).join("/")}`);
    for (const parent of parents) assert.ok(ignore.includes(`!${parent}`) && ignore.includes(`${parent}/*`), `.dockerignore lets ${parent} through and leaves out the rest of it`);
  }
  assert.deepEqual([...copied].sort(), bundled, "the Dockerfile copies them");
  assert.deepEqual([...included].sort(), bundled, ".dockerignore lets them through");
});

test("the console is configured by MESH_CONSOLE, MESH_DIR, MESH_RELAYS and MESH_CONSOLE_NAME, and is off unless asked for", async () => {
  const base = { APP_ORIGIN: "https://pikibun.example.com", DATABASE_URL: "sqlite::memory:" };
  const off = await loadConfig({ ...base });
  await off.env.DB.close();
  assert.equal(off.mesh, undefined);
  const on = await loadConfig({ ...base, MESH_CONSOLE: "on" });
  await on.env.DB.close();
  assert.deepEqual(on.mesh, { directory: "/data/mesh", name: "Pikibun console (pikibun.example.com)", relays: publicRelays() });
  assert.equal(on.webApp, true, "the web app is served unless WEB_APP=off");
  const named = await loadConfig({ ...base, MESH_CONSOLE: "on", MESH_DIR: "/srv/mesh", MESH_RELAYS: "https://relay.example.com/", MESH_CONSOLE_NAME: "Office console" });
  await named.env.DB.close();
  assert.deepEqual(named.mesh, { directory: "/srv/mesh", name: "Office console", relays: ["https://relay.example.com/"] });
  await assert.rejects(loadConfig({ ...base, MESH_CONSOLE: "yes" }), /MESH_CONSOLE must be/);
  await assert.rejects(loadConfig({ ...base, MESH_CONSOLE: "on", MESH_DIR: "relative/mesh" }), /MESH_DIR must be an absolute path/);
  await assert.rejects(loadConfig({ ...base, MESH_CONSOLE: "on", MESH_RELAYS: "ftp://nope" }), /MESH_RELAYS/);
  assert.equal(consoleRelays("none"), "none");
  assert.equal(consoleRelays("iroh"), "default");
  assert.deepEqual(consoleRelays(" public "), publicRelays());
});

const hex = (device: string): string => Buffer.from(device, "base64url").toString("hex");
const token = "relay-access-token-0123456789abcdef0123456789";

test("the relay admits every device of the members of the workspaces shared with it, anyone while it is open, and nobody else", bounded, async t => {
  const laptop = await host(t, "Laptop");
  await laptop.logs.set("name", "Fay");
  const team = await laptop.logs.foundWorkspace("Team");
  const solo = await laptop.logs.foundWorkspace("Solo");
  const nas = await host(t, "Gus's NAS");
  await nas.logs.join(decodeMeshCode(await laptop.logs.inviteCode(team, "member")) as never);
  const ivy = await host(t, "Ivy's box");
  await ivy.logs.join(decodeMeshCode(await laptop.logs.inviteCode(solo, "member")) as never);
  const stranger = await host(t, "Stranger");

  const pings: string[] = [];
  const relay = createServer((request, response) => { pings.push(request.url ?? ""); response.writeHead(request.url === "/ping" ? 200 : 404).end(); });
  await new Promise<void>(resolve => relay.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => relay.close(() => resolve())));
  const url = `http://127.0.0.1:${(relay.address() as AddressInfo).port}/`;

  const directory = await temporary("mesh-console-");
  const first = await meshConsole(t, directory, { relay: { url, answering: true } });
  assert.equal(await first.relayAdmits(laptop.device), false, "nothing is shared before the console is anyone's");
  assert.equal(await first.relayAdmits(first.device), true, "the console itself");
  await first.enrol(await laptop.logs.enrolCode());
  await until(() => first.refresh(), found => found.enabled && [nas.device, ivy.device].every(device => found.machines.some(item => item.device === device)), "the members' logs");
  assert.equal(await first.relayAdmits(laptop.device), false, "a workspace isn't shared until an administrator shares it");

  const shared = enabled(await first.shareRelay(team, true));
  assert.deepEqual(shared.relay?.shared, [team]);
  assert.equal(await first.relayAdmits(laptop.device), true, "the console's person's host");
  assert.equal(await first.relayAdmits(nas.device), true, "a member's host");
  assert.equal(await first.relayAdmits(ivy.device), false, "a member of a workspace that isn't shared");
  assert.equal(await first.relayAdmits(stranger.device), false, "a stranger");
  await first.shareRelay(solo, true);
  assert.equal(await first.relayAdmits(ivy.device), true, "once that one is shared too");
  await first.shareRelay(solo, false);
  assert.equal(await first.relayAdmits(ivy.device), false, "and not once it is no longer");
  await assert.rejects(first.shareRelay("no-such-workspace", true), (error: unknown) => error instanceof MeshError && error.status === 404);

  const opened = enabled(await first.openRelay(15));
  assert.ok(opened.relay?.openUntil && Date.parse(opened.relay.openUntil) > Date.now() + 14 * 60_000);
  assert.equal(await first.relayAdmits(stranger.device), true, "anyone, while an administrator keeps it open for a device that is joining");
  await first.openRelay(0);
  assert.equal(await first.relayAdmits(stranger.device), false, "until it is closed");
  await first.openRelay(15);
  await Promise.all([first.openRelay(0), first.shareRelay(solo, true)]);
  assert.equal(await first.relayAdmits(stranger.device), false, "a share made while a close is written keeps the close");
  await Promise.all([first.shareRelay(solo, false), first.openRelay(15)]);
  assert.equal(await first.relayAdmits(ivy.device), true, "and an open made while an unshare is written keeps the unshare, admitting her only for being open");
  await first.openRelay(0);
  assert.equal(await first.relayAdmits(ivy.device), false, "so she is refused once it is closed");
  assert.deepEqual(JSON.parse(await readFile(join(directory, "relay.json"), "utf8")), { version: 1, workspaces: [team] });
  await assert.rejects(first.openRelay(61), RangeError);

  const seen = enabled(await first.refresh()).relay!;
  assert.deepEqual(seen.refused.map(item => [item.device, item.times]), [[ivy.device, 1], [stranger.device, 2]],
    "the devices it refused lately, the latest first; a device admitted since leaves the list");
  assert.equal(seen.admitted, (await laptop.logs.me()).state.devices.length + 1, "the devices of the shared workspace's members");
  assert.equal(seen.status, "up", "the relay answered its ping");
  assert.ok(pings.includes("/ping") && typeof seen.milliseconds === "number" && seen.askedAt);
  assert.equal(seen.answering, true);
  assert.equal(seen.url, url);

  await new Promise<void>(resolve => { relay.close(() => resolve()); relay.closeAllConnections(); });
  const down = enabled(await first.refresh()).relay!;
  assert.equal(down.status, "down", "a relay that doesn't answer is down");
  assert.ok(down.error);

  await first.close();
  const again = await meshConsole(t, directory, { relay: { url, answering: false } });
  assert.deepEqual(enabled(await again.overview()).relay?.shared, [team], "what is shared outlives a restart");
  assert.equal(await again.relayAdmits(nas.device), true);
  assert.equal(JSON.parse(await readFile(join(directory, "relay.json"), "utf8")).version, 1);
  if (process.platform !== "win32") assert.equal((await stat(join(directory, "relay.json"))).mode & 0o777, 0o600);
});

test("the relay asks the server about each endpoint with its token, and the console's administrators share it and open it", async t => {
  const asked: string[] = [];
  const shares: [string, boolean][] = [];
  const opens: number[] = [];
  const admitted = Buffer.alloc(32, 7).toString("base64url");
  const mesh: MeshConsoleLike = {
    overview: () => Promise.resolve(fixedOverview), refresh: () => Promise.resolve(fixedOverview), enrol: () => Promise.resolve({ person: "p" }),
    act: () => Promise.resolve({ overview: fixedOverview }),
    relayAdmits: device => {
      asked.push(device);
      if (device === Buffer.alloc(32, 9).toString("base64url")) return Promise.reject(new Error("the logs can't be read"));
      return Promise.resolve(device === admitted);
    },
    shareRelay: (workspace, shared) => {
      if (workspace === "unknown") return Promise.reject(new MeshError(404, "The console's person isn't in that workspace"));
      shares.push([workspace, shared]);
      return Promise.resolve(fixedOverview);
    },
    openRelay: minutes => { opens.push(minutes); return Promise.resolve(fixedOverview); },
  };
  const ask = (f: Awaited<ReturnType<typeof fixture>>, headers: Record<string, string>) => f.request("POST", RELAY_ACCESS_PATH, { headers });
  const unset = await fixture(t, mesh);
  const refusedUnset = await ask(unset, { Authorization: `Bearer ${token}`, "X-Iroh-Endpoint-Id": hex(admitted) });
  assert.deepEqual([refusedUnset.status, await refusedUnset.text()], [403, "false"], "without RELAY_ACCESS_TOKEN the server answers no relay");

  const f = await fixture(t, mesh, { RELAY_ACCESS_TOKEN: token });
  const yes = await ask(f, { Authorization: `Bearer ${token}`, "X-Iroh-Endpoint-Id": hex(admitted) });
  assert.deepEqual([yes.status, await yes.text()], [200, "true"], "an admitted endpoint, with no account, cookie or CSRF token: the relay's token is its credential");
  assert.deepEqual(asked, [admitted], "the endpoint's ID is read as the device key");
  const no = await ask(f, { Authorization: `Bearer ${token}`, "X-Iroh-Endpoint-Id": hex(Buffer.alloc(32, 8).toString("base64url")) });
  assert.deepEqual([no.status, await no.text()], [403, "false"]);
  assert.equal((await ask(f, { Authorization: `Bearer ${token}x`, "X-Iroh-Endpoint-Id": hex(admitted) })).status, 403, "a wrong token");
  assert.equal((await ask(f, { "X-Iroh-Endpoint-Id": hex(admitted) })).status, 403, "no token");
  assert.equal((await ask(f, { Authorization: `Bearer ${token}`, "X-Iroh-Endpoint-Id": "not-an-id" })).status, 400);
  assert.equal((await ask(f, { Authorization: `Bearer ${token}`, "X-Iroh-Endpoint-Id": hex(Buffer.alloc(32, 9).toString("base64url")) })).status, 503, "a failure refuses");
  assert.equal(asked.length, 3, "only a request with the token reaches the console");
  const off = await fixture(t, undefined, { RELAY_ACCESS_TOKEN: token });
  assert.equal((await ask(off, { Authorization: `Bearer ${token}`, "X-Iroh-Endpoint-Id": hex(admitted) })).status, 503, "without the console nobody is admitted");

  const root = await f.signUp("root");
  const ada = await f.signUp("ada");
  const share = (headers: Record<string, string>, body: unknown) => f.request("POST", "/api/admin/mesh/relay/share", { headers, body });
  const open = (headers: Record<string, string>, body: unknown) => f.request("POST", "/api/admin/mesh/relay/open", { headers, body });
  assert.equal((await share(ada, { workspace: "ws", shared: true })).status, 403, "an account that isn't an administrator");
  assert.equal((await open(ada, { minutes: 15 })).status, 403);
  assert.equal((await share({ Cookie: root.Cookie, Origin: origin }, { workspace: "ws", shared: true })).status, 403, "a change needs the CSRF token");
  assert.equal((await share(root, { workspace: "ws", shared: true })).status, 200);
  assert.equal((await share(root, { workspace: "ws", shared: false })).status, 200);
  assert.equal((await share(root, { workspace: "unknown", shared: true })).status, 404);
  assert.equal((await share(root, { workspace: "ws", shared: "yes" })).status, 400);
  assert.deepEqual(shares, [["ws", true], ["ws", false]]);
  assert.equal((await open(root, { minutes: 15 })).status, 200);
  assert.equal((await open(root, { minutes: 0 })).status, 200);
  for (const minutes of [16, -1, 1.5, "15"]) assert.equal((await open(root, { minutes })).status, 400, String(minutes));
  assert.deepEqual(opens, [15, 0]);
  const audit = await f.env.DB.query<{ action: string }>("SELECT action FROM audit WHERE action LIKE 'mesh.relay.%' ORDER BY rowid").all();
  assert.deepEqual(audit.map(row => row.action), ["mesh.relay.shared", "mesh.relay.unshared", "mesh.relay.opened", "mesh.relay.closed"]);
});

test("the relay's settings: RELAY_URL and RELAY_ACCESS_TOKEN go with the console, and WEB_APP=off leaves the console alone", async () => {
  const base = { APP_ORIGIN: "https://preview.pikibun.example", DATABASE_URL: "sqlite::memory:", MESH_CONSOLE: "on" };
  const relayed = await loadConfig({ ...base, RELAY_URL: "https://relay.pikibun.com", RELAY_ACCESS_TOKEN: token, WEB_APP: "off" });
  await relayed.env.DB.close();
  assert.deepEqual(relayed.mesh?.relay, { url: "https://relay.pikibun.com/", answering: true });
  assert.equal(relayed.env.RELAY_ACCESS_TOKEN, token);
  assert.equal(relayed.webApp, false);
  const unaddressed = await loadConfig({ ...base, RELAY_ACCESS_TOKEN: token });
  await unaddressed.env.DB.close();
  assert.deepEqual(unaddressed.mesh?.relay, { answering: true });
  await assert.rejects(loadConfig({ ...base, MESH_CONSOLE: "off", RELAY_ACCESS_TOKEN: token }), /need the console/);
  await assert.rejects(loadConfig({ ...base, RELAY_ACCESS_TOKEN: "short" }), /RELAY_ACCESS_TOKEN must be/);
  await assert.rejects(loadConfig({ ...base, RELAY_URL: "ftp://relay.example.com" }), /RELAY_URL/);
  await assert.rejects(loadConfig({ ...base, RELAY_URL: "https://relay.example.com/path" }), /RELAY_URL/);
  await assert.rejects(loadConfig({ ...base, WEB_APP: "no" }), /WEB_APP must be/);
  await assert.rejects(loadConfig({ ...base, WEB_APP: "off", PREVIEW_ORIGIN: "https://other.pikibun.example" }), /PREVIEW_ORIGIN serves a second web app/);
});

test("a server with WEB_APP=off serves the console alone: every page leads to it, and its API still answers", async t => {
  const config = await loadConfig({ APP_ORIGIN: "https://preview.pikibun.example", DATABASE_URL: "sqlite::memory:", HOST: "127.0.0.1", PORT: "0", WEB_APP: "off" });
  const server = await startServer(config);
  t.after(() => server.close());
  const get = (path: string) => fetch(`http://127.0.0.1:${server.address.port}${path}`, { redirect: "manual" });
  for (const path of ["/", "/index.html", "/settings/hosts", "/nsh.0123456789.wasm"]) {
    const response = await get(path);
    assert.equal(response.status, 302, path);
    assert.equal(response.headers.get("location"), "/console", path);
  }
  const refused = await get("/?error=Sign-ups%20are%20closed");
  assert.equal(refused.headers.get("location"), "/console?error=Sign-ups%20are%20closed", "a page's query goes with it, such as why a sign-in was refused");
  const page = await get("/console");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Pikibun console/);
  const health = await (await get("/api/health")).json() as { webApp: boolean; meshConsole: boolean };
  assert.deepEqual([health.webApp, health.meshConsole], [false, false]);
  assert.equal((await get("/api/no-such-route")).status, 401, "an API path is never sent to the page");
});
