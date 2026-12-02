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
import { publicRelays } from "../packages/shared/src/mesh-relays.js";
import type { ConsoleMachine, ConsoleOverview } from "../packages/shared/src/mesh-console.js";
import { testDatabase } from "./helpers/accounts.js";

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

async function meshConsole(t: TestContext, directory?: string): Promise<MeshConsole> {
  const opened = await MeshConsole.open({
    directory: directory ?? await temporary("mesh-console-"), name: "Pikibun console (test)", transport: irohTransport(), ...loopback,
    background: false, probeTimeoutMs: 3_000, syncWaitMs: 2_000,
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
  assert.equal((await stat(join(directory, "device.json"))).mode & 0o777, 0o600, "its key is its own, private to the server");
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

test("the console's routes answer the server's administrators only, and pass the mesh's refusals on", async t => {
  const enrolled: string[] = [];
  const f = await fixture(t, {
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
  for (const path of ["/api/admin/mesh", "/api/admin/mesh/enrol", "/api/admin/mesh/sync", "/api/auth/password/login", "/api/auth/csrf"]) assert.ok(source.includes(`"${path}"`), path);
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
