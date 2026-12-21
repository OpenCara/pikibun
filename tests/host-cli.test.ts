import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { SAFE_MODE } from "../apps/runner/src/app-host.js";
import { appUnsandboxedWarning } from "../apps/runner/src/connect-setup.js";
import { checkHost } from "../apps/runner/src/host-check.js";
import type { PikiExtension } from "../apps/runner/src/extensions/piki/index.js";
import { HostMesh, RETIRED_RELAYS } from "../apps/runner/src/mesh/host.js";
import { STDIO_FRAME, type HostEvent } from "../packages/shared/src/app-host-protocol.js";
import { acquireRunnerLease } from "../apps/runner/src/lease.js";

const repository = fileURLToPath(new URL("../", import.meta.url));
const cli = join(repository, "packages/cli/src/cli.ts");

async function launch(stateDir: string, home: string) {
  const child = spawn(process.execPath, ["--import", "tsx", cli, "host", "--stdio", "--state-dir", stateDir], {
    cwd: repository, stdio: ["pipe", "pipe", "pipe"],
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, PIKIBUN_MESH_RELAYS: "none", PIKIBUN_MESH_DISCOVERY: "off", ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}) },
  });
  child.stderr.resume();
  const events: HostEvent[] = [];
  const waiters: { match: (event: HostEvent) => boolean; resolve: (event: HostEvent) => void; reject: (error: Error) => void }[] = [];
  let exited: Error | undefined;
  const exit = new Promise<number | null>(resolve => child.once("exit", code => {
    exited = new Error(`The host exited (code ${code})`);
    for (const waiter of waiters.splice(0)) waiter.reject(exited);
    resolve(code);
  }));
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", line => {
    if (!line.startsWith(STDIO_FRAME)) return;
    const event = JSON.parse(line.slice(STDIO_FRAME.length)) as HostEvent;
    events.push(event);
    for (const waiter of waiters.splice(0)) { if (waiter.match(event)) waiter.resolve(event); else waiters.push(waiter); }
  });
  const next = (match: (event: HostEvent) => boolean): Promise<HostEvent> => {
    const found = events.find(match);
    if (found) return Promise.resolve(found);
    if (exited) return Promise.reject(exited);
    const waiting = Promise.withResolvers<HostEvent>();
    waiters.push({ match, resolve: waiting.resolve, reject: waiting.reject });
    return waiting.promise;
  };
  await next(event => event.type === "ready");
  const write = (line: string) => child.stdin.write(`${line}\n`);
  const send = (value: unknown) => write(JSON.stringify(value));
  let id = 1000;
  const request = async (message: Record<string, unknown>) => {
    const requestId = id++;
    send({ ...message, id: requestId });
    return next(event => event.type === "result" && event.id === requestId);
  };
  const close = async () => {
    child.stdin.end();
    return exit;
  };
  return { events, next, request, close, send, write };
}

test("pikibun host --stdio speaks the host's protocol over stdin and stdout, and ends with its stdin", async t => {
  if (process.platform === "win32") { t.skip("runs a POSIX state directory"); return; }
  const home = await realpath(await mkdtemp(join(tmpdir(), "pikibun-host-cli-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const host = await launch("~/state", home);
  let closed = false;
  t.after(async () => { if (!closed) await host.close(); });
  const ready = host.events.find(event => event.type === "ready");
  assert.ok(ready?.type === "ready" && ready.features?.includes("safe-mode"), "it says it can start in safe mode");
  const inspected = await host.request({ type: "inspect", allowFaux: true });
  assert.ok(inspected.type === "result" && inspected.ok && inspected.inspection);
  assert.equal(inspected.inspection.stateDir, join(home, "state"));
  assert.deepEqual(inspected.inspection.models.map(model => model.provider), ["faux"]);
  assert.equal(inspected.inspection.identity, undefined, "a host that never started is nobody's device, and has no key");
  closed = true;
  assert.equal(await host.close(), 0);
});

test("the host refuses malformed requests and reports what this machine would run", async t => {
  const stateDir = await realpath(await mkdtemp(join(tmpdir(), "pikibun-app-host-")));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const host = await launch(stateDir, stateDir);
  try {
    for (const malformed of [
      { type: "inspect", id: 1, extra: true },
      { type: "launch", id: 2 },
      { type: "start", id: 3, enrol: "" },
      { type: "start", id: 4, server: "https://pikibun.example" },
      { type: "start", id: 5, pairing: { id: "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed", code: "Z3AQnmLC6x9-xm2HZqXObhdMmKQhqLOKk3ST1ZuBYIw" } },
      { type: "view", id: 6, sessionId: "session" },
      { type: "start", id: 9, relays: [] },
      { type: "start", id: 10, relays: "iroh" },
      { type: "start", id: 11, relays: ["https://relay.example.com/", 7] },
      { type: "start", id: 12, safeMode: "yes" },
      { type: "entries", id: 8, sessionId: "session", conversation: "0", before: "0:1", limit: 5 },
      { type: "stop", id: -1 },
    ]) {
      host.send(malformed);
      if (malformed.id >= 0) assert.deepEqual(await host.next(event => event.type === "result" && event.id === malformed.id),
        { type: "result", id: malformed.id, ok: false, error: { code: "invalid-request", message: "The host refused a malformed request." } });
    }
    const isError = (event: HostEvent) => event.type === "log" && event.level === "error";
    await host.next(isError);
    for (const line of [JSON.stringify("not an object"), "not JSON"]) {
      const earlier = new Set(host.events);
      host.write(line);
      await host.next(event => isError(event) && !earlier.has(event));
    }

    const inspected = await host.request({ type: "inspect", allowFaux: true });
    assert.ok(inspected.type === "result" && inspected.ok && inspected.inspection);
    const inspection = inspected.inspection;
    assert.equal(inspection.stateDir, stateDir);
    assert.equal(inspection.identity, undefined);
    if (process.platform === "win32") {
      assert.match(inspection.unsupported ?? "", /^Native Windows has no sandbox by default\./);
      assert.deepEqual([inspection.models, inspection.unsandboxedWarning], [[], undefined], "and nothing is said of a host that can't run");
      return;
    }
    assert.deepEqual([inspection.unsupported, inspection.modelsError, inspection.models.map(model => `${model.provider}/${model.modelId}`)], [undefined, undefined, ["faux/fixture"]]);
    if (process.platform === "darwin") assert.equal(inspection.mode, "unsandboxed");
    assert.equal(inspection.unsandboxedWarning, inspection.mode === "unsandboxed" ? appUnsandboxedWarning() : undefined);
  } finally {
    await host.close();
  }
});

test("starting needs consent where unsandboxed, and another host's lease on the state directory is reported as such", async t => {
  if (process.platform !== "darwin" && process.platform !== "linux") { t.skip("the host runs on macOS and Linux"); return; }
  const stateDir = await realpath(await mkdtemp(join(tmpdir(), "pikibun-app-host-")));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const host = await launch(stateDir, stateDir);
  const code = async (fields: Record<string, unknown>) => {
    const result = await host.request({ type: "start", allowFaux: true, unsandboxedConsent: true, ...fields });
    return result.type === "result" && !result.ok ? result.error.code : "ok";
  };
  try {
    const inspected = await host.request({ type: "inspect", allowFaux: true });
    if (inspected.type === "result" && inspected.ok && inspected.inspection?.mode === "unsandboxed") {
      assert.equal(await code({ unsandboxedConsent: false }), "consent-required");
    }
    const release = await acquireRunnerLease(stateDir, () => {});
    try {
      assert.equal(await code({ relays: ["https://relay.example.com/"] }), "ok", "an app from before workspaces named relays may still send its own: they are ignored");
      const warned = await host.next(event => event.type === "log" && event.message === RETIRED_RELAYS);
      assert.ok(warned.type === "log" && warned.level === "warning");
      const failed = await host.next(event => event.type === "failed");
      assert.ok(failed.type === "failed");
      assert.equal(failed.error.code, "lease-busy");
      assert.match(failed.error.message, /pikibun connect/);
      await host.next(event => event.type === "status" && event.state === "stopped");
      assert.equal(host.events.some(event => event.type === "log" && event.message === SAFE_MODE), false);
      assert.equal(await code({ safeMode: true }), "ok", "the app's safe mode is a start like any other");
      const safe = await host.next(event => event.type === "log" && event.message === SAFE_MODE);
      assert.ok(safe.type === "log" && safe.level === "warning");
      const again = await host.next(event => event.type === "failed" && event !== failed);
      assert.equal(again.type === "failed" ? again.error.code : undefined, "lease-busy");
    } finally { await release(); }
  } finally {
    await host.close();
  }
});

test("the host serves the mesh and says whose device it is: a code from one of a person's devices makes it theirs, and no other person's after", { timeout: 120_000 }, async t => {
  if (process.platform !== "darwin" && process.platform !== "linux") { t.skip("the host runs on macOS and Linux"); return; }
  const stateDir = await realpath(await mkdtemp(join(tmpdir(), "pikibun-app-host-mesh-")));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const device = async (name: string) => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "pikibun-app-host-peer-")));
    const mesh = await HostMesh.start(directory, { relays: "none", bind: "127.0.0.1:0", name });
    t.after(async () => { await mesh.close(); await rm(directory, { recursive: true, force: true }); });
    return mesh;
  };
  const mine = await device("The app's device");
  const stranger = await device("Someone else's");
  const host = await launch(stateDir, stateDir);
  const stop = async () => {
    const stopped = await host.request({ type: "stop" });
    assert.ok(stopped.type === "result" && stopped.ok, JSON.stringify(stopped));
    await host.next(event => event.type === "status" && event.state === "stopped" && host.events.indexOf(event) > host.events.findLastIndex(earlier => earlier.type === "status" && earlier.state === "connected"));
  };
  try {
    const malformed = await host.request({ type: "start", allowFaux: true, unsandboxedConsent: true, enrol: "not-a-code" });
    assert.ok(malformed.type === "result" && malformed.ok, "the code is read as the host starts");
    const refused = await host.next(event => event.type === "failed");
    assert.deepEqual(refused.type === "failed" && refused.error, { code: "setup", message: "That isn't a code that enrols a device." });
    await host.next(event => event.type === "status" && event.state === "stopped");
    const before = await host.request({ type: "inspect", allowFaux: true });
    assert.ok(before.type === "result" && before.ok && before.inspection);
    assert.deepEqual(Object.keys(before.inspection.identity ?? {}), ["device"], "it has its key by now, and is nobody's device yet");

    const started = await host.request({ type: "start", allowFaux: true, unsandboxedConsent: true, enrol: await mine.logs.enrolCode() });
    assert.ok(started.type === "result" && started.ok, JSON.stringify(started));
    const connected = await host.next(event => event.type === "status" && event.state === "connected");
    assert.ok(connected.type === "status" && connected.identity?.person === mine.person && /^[A-Za-z0-9_-]{43}$/.test(connected.identity.device), JSON.stringify(connected));
    await host.next(event => event.type === "log" && event.message.startsWith(`It is a device of person ${mine.person}, and keeps 0 workspaces you are in.`));
    const logged = host.events.flatMap(event => (event.type === "log" ? [event.message] : []));
    assert.ok(logged.some(message => message.startsWith("This host serves Pikibun's peer-to-peer network")) && logged.some(message => message.startsWith("Mesh endpoint: device ")), logged.join("\n"));
    assert.deepEqual((await mine.logs.me()).state.devices.map(item => item.key).sort(), [mine.device, connected.identity.device].sort(), "the person's log lists it");
    const again = await host.request({ type: "start", allowFaux: true, unsandboxedConsent: true });
    assert.equal(again.type === "result" && !again.ok ? again.error.code : undefined, "already-running");
    const inspected = await host.request({ type: "inspect", allowFaux: true });
    assert.deepEqual(inspected.type === "result" && inspected.ok ? inspected.inspection?.identity : undefined, { device: connected.identity.device, person: mine.person });
    await stop();

    const other = await host.request({ type: "start", allowFaux: true, unsandboxedConsent: true, enrol: await stranger.logs.enrolCode() });
    assert.ok(other.type === "result" && other.ok);
    const another = await host.next(event => event.type === "failed" && event !== refused);
    assert.equal(another.type === "failed" ? another.error.code : undefined, "another-person");
    await host.next(event => event.type === "status" && event.state === "stopped" && host.events.indexOf(event) > host.events.indexOf(another));
    assert.equal((await stranger.logs.me()).state.devices.length, 1, "nothing was signed into the other person's log");

    const same = await host.request({ type: "start", allowFaux: true, unsandboxedConsent: true, enrol: await mine.logs.enrolCode() });
    assert.ok(same.type === "result" && same.ok);
    const back = await host.next(event => event.type === "status" && event.state === "connected" && event !== connected);
    assert.ok(back.type === "status" && back.identity?.person === mine.person, "a code of the person it is already a device of changes nothing");
    await stop();
    assert.equal(host.events.filter(event => event.type === "failed").length, 2, JSON.stringify(host.events.filter(event => event.type === "failed")));
  } finally {
    await host.close();
  }
});

test("the host lists Pi's providers to sign in to, and answers only the sign-in under way", async t => {
  const stateDir = await realpath(await mkdtemp(join(tmpdir(), "pikibun-app-host-login-")));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const host = await launch(stateDir, stateDir);
  try {
    for (const malformed of [
      { type: "providers", id: 11, extra: true },
      { type: "login", id: 12, provider: "../anthropic", method: "oauth" },
      { type: "login", id: 13, provider: "anthropic", method: "password" },
      { type: "login-answer", id: 14, login: 1, prompt: 1 },
      { type: "login-cancel", id: 15 },
    ]) {
      host.send(malformed);
      assert.deepEqual(await host.next(event => event.type === "result" && event.id === malformed.id),
        { type: "result", id: malformed.id, ok: false, error: { code: "invalid-request", message: "The host refused a malformed request." } });
    }
    const listed = await host.request({ type: "providers" });
    assert.ok(listed.type === "result" && listed.ok && listed.providers, JSON.stringify(listed));
    assert.ok(listed.providers.length > 0);
    assert.ok(listed.providers.every(provider => !provider.signedIn && provider.methods.length > 0 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(provider.id)));
    for (const message of [{ type: "login-answer", login: 1, prompt: 1, value: "x" }, { type: "login-cancel", login: 1 }]) {
      const result = await host.request(message);
      assert.ok(result.type === "result" && !result.ok && result.error.code === "not-running", JSON.stringify(result));
    }
    const unknown = await host.request({ type: "login", provider: "no-such-provider", method: "oauth" });
    assert.deepEqual(unknown.type === "result" && !unknown.ok && unknown.error, { code: "failed", message: "This provider can't sign in that way here." });
  } finally {
    await host.close();
  }
});

test("pikibun host --check reads the host's configuration and loads the extensions built into it without serving or writing, and says what failed", async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "pikibun-host-check-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", cli, "host", "--check", ...args], {
    cwd: repository, encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}) },
  });
  const passed = run("--state-dir", "~/state");
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /^pikibun .+ starts here: this host's configuration and the \d+ extensions built into it load\.\n$/);
  assert.equal(existsSync(join(home, "state")), false, "it writes nothing in the state directory");
  await mkdir(join(home, "unreadable", "mesh", "host.json"), { recursive: true });
  const unreadable = run("--state-dir", join(home, "unreadable"));
  assert.equal(unreadable.status, 1);
  assert.match(unreadable.stderr, /^This host's configuration in .+unreadable can't be read: /);
  const unknown = run("--bogus");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown option\. Run "pikibun host --help"\./);

  const broken = { info: { name: "broken", source: "piki:broken", title: "Broken", description: "Throws as it loads" }, factory: () => { throw new Error("boom"); }, forSession: () => () => {} } as unknown as PikiExtension;
  await assert.rejects(checkHost(["--check", "--state-dir", join(home, "state")], [broken]), /Extensions built into pikibun didn't load: piki:broken: .*boom/);
});

test("pikibun host is only for the app: without --stdio it says to run pikibun connect, and --help explains it", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", cli, ...args], { cwd: repository, encoding: "utf8" });
  const bare = run("host");
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /run by the Pikibun app, over --stdio\. To run this computer's host from a terminal, run "pikibun connect"/);
  const help = run("host", "--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Usage: pikibun host --stdio/);
  assert.match(help.stdout, /pikibun host --check \[--state-dir PATH\]/);
  const unknown = run("host", "--stdio", "--bogus");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown option/);
  assert.match(run("--help").stdout, /host {8}This computer's host for the Pikibun app/);
});
