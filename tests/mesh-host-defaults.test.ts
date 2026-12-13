import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { HostSettings } from "../apps/runner/src/mesh/host-settings.js";
import { runMeshCommand } from "../apps/runner/src/mesh/control.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { RunnerError } from "../apps/runner/src/protocol.js";
import { ApiError, type Api } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { applyHostDefaults, defaultHostConfig, parseHostDefaults, parseHostProfileSettings, type HostConfig, type HostDefaults } from "../packages/shared/src/host-config.js";
import { decodeMeshCode } from "../packages/shared/src/mesh.js";
import { changePreferences, preferenceValue, type Preferences } from "../packages/shared/src/mesh-preferences.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const A = "A".repeat(43);

setTimeout(() => { process.stderr.write("tests/mesh-host-defaults.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-host-defaults.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function directory(t: TestContext): Promise<string> {
  const made = await realpath(await mkdtemp(join(tmpdir(), "mesh-host-defaults-")));
  await chmod(made, 0o700);
  t.after(() => rm(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return made;
}

async function host(t: TestContext, name: string): Promise<HostMesh> {
  const mesh = await HostMesh.start(await directory(t), { ...loopback, syncMs: 3_600_000, name, background: false });
  t.after(() => mesh.close());
  return mesh;
}

interface App extends MeshDoor { client: MeshClient }

async function app(t: TestContext, name: string): Promise<App> {
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name, ...loopback, background: false });
  t.after(() => client.close());
  return { client, ...createMeshDoor({ client, askMs: 3_000 }) };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  for (let attempt = 0; attempt < 300; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const put = <T>(api: Api, path: string, body: unknown) => api<T>(path, { method: "PUT", body });
const refusedAt = (status: number, said?: RegExp) => (error: unknown) => error instanceof ApiError && error.status === status && (!said || said.test(error.message));

test("a profile's host defaults are some of a host's settings, none of them one that lets anyone reach more", () => {
  assert.deepEqual(parseHostDefaults({ commandTimeoutSeconds: 600, cacheWarming: false, builtinExtensions: ["codemode"] }),
    { commandTimeoutSeconds: 600, cacheWarming: false, builtinExtensions: ["pi:codemode"] });
  for (const refused of [{}, { gitCredentials: true }, { hostSessions: true }, { gpu: true }, { fakeIpTunnels: true }, { compaction: {} }, { commandTimeoutSeconds: 5 },
    { previewMiB: 1000 }, { builtinExtensions: ["pi:nothing"] }, { cacheWarming: "yes" }, [], "600"]) {
    assert.equal(parseHostDefaults(refused), undefined, JSON.stringify(refused));
  }
  assert.equal(preferenceValue("hostDefaults", { gitCredentials: true }), undefined);
  assert.deepEqual(preferenceValue("hostDefaults", { previewMiB: 25 }), { previewMiB: 25 });
  assert.throws(() => changePreferences({}, { hostDefaults: { ownerForgeAccess: true } }, A, 0), /isn't a value for the preference hostDefaults/);

  const defaults: HostDefaults = { commandTimeoutSeconds: 600, commandTimeoutUnlimited: false, previewMiB: 25, cacheWarming: false };
  assert.deepEqual(applyHostDefaults({}, {}), { config: {} });
  assert.deepEqual(applyHostDefaults({ previewMiB: 5, gpu: true }, defaults), {
    config: { commandTimeoutSeconds: 600, commandTimeoutUnlimited: false, cacheWarming: false, previewMiB: 5, gpu: true },
    profile: { follows: ["commandTimeoutSeconds", "commandTimeoutUnlimited", "cacheWarming"], overrides: ["previewMiB"] },
  });
  assert.deepEqual(applyHostDefaults({ commandTimeoutUnlimited: true }, defaults).profile,
    { follows: ["previewMiB", "cacheWarming"], overrides: ["commandTimeoutSeconds", "commandTimeoutUnlimited"] }, "a time limit set on a host keeps both of its parts");
  assert.deepEqual(parseHostProfileSettings({ follows: ["previewMiB"], overrides: [] }), { follows: ["previewMiB"], overrides: [] });
  for (const refused of [{ follows: [], overrides: [] }, { follows: ["gitCredentials"], overrides: [] }, { follows: ["previewMiB"] }, null]) assert.equal(parseHostProfileSettings(refused), undefined);
});

test("a host follows its profile's defaults except where a setting is set on it, and goes back to following one", async t => {
  const settings = new HostSettings(await directory(t));
  let profile: HostDefaults = {};
  settings.follow(() => Promise.resolve(profile));
  assert.equal(await settings.profile(), undefined);
  await settings.change({ previewMiB: 50 });
  profile = { commandTimeoutUnlimited: true, previewMiB: 2, cacheWarming: false, builtinExtensions: ["pi:codemode", "pi:tool-search"] };
  const config: HostConfig = await settings.config();
  assert.deepEqual([config.commandTimeoutUnlimited, config.previewMiB, config.cacheWarming, config.builtinExtensions], [true, 50, false, ["pi:codemode", "pi:tool-search"]]);
  assert.deepEqual(await settings.profile(), { follows: ["commandTimeoutUnlimited", "cacheWarming", "builtinExtensions"], overrides: ["previewMiB"] });

  await settings.change({ commandTimeoutSeconds: 120, commandTimeoutUnlimited: false });
  assert.deepEqual([(await settings.config()).commandTimeoutSeconds, (await settings.config()).commandTimeoutUnlimited], [120, false], "a setting changed on the host wins");
  const back = await settings.change({ previewMiB: null, commandTimeoutSeconds: null });
  assert.deepEqual([back.previewMiB, back.commandTimeoutUnlimited], [2, true], "null follows the profile again, for both parts of the time limit");
  assert.deepEqual(await settings.profile(), { follows: ["commandTimeoutUnlimited", "previewMiB", "cacheWarming", "builtinExtensions"], overrides: [] });
  const both = await settings.change({ gpu: true, cacheWarming: null });
  assert.deepEqual([both.gpu, both.cacheWarming], [true, false]);
  await assert.rejects(settings.change({ gitCredentials: null }), (error: unknown) => error instanceof RunnerError && error.status === 400 && /profile sets/.test(error.message));
  await assert.rejects(settings.change({ previewMiB: 0 }), (error: unknown) => error instanceof RunnerError && error.status === 400);

  profile = {};
  assert.deepEqual([(await settings.config()).commandTimeoutUnlimited, (await settings.config()).previewMiB], [false, defaultHostConfig.previewMiB], "without a profile, a host's own or the default");
  settings.follow(() => Promise.reject(new Error("unreadable")));
  assert.equal((await settings.config()).gpu, true, "a profile that can't be read leaves the host's own");
});

test("host defaults set in the app reach every host of the person, whose settings and the command line say which they follow", { timeout: 240_000 }, async t => {
  const laptop = await host(t, "Laptop");
  const desktop = await host(t, "Desktop");
  const enrol = decodeMeshCode(await laptop.logs.enrolCode());
  assert.ok(enrol?.kind === "enrol");
  assert.equal(await desktop.logs.enrolWith(enrol), laptop.person);
  const phone = await app(t, "Phone");
  await phone.client.enrol(await laptop.logs.enrolCode());
  await until(async () => (await laptop.logs.me()).state.devices.filter(device => device.kind === "host" && device.address).length, count => count === 2, "both hosts saying where they are reached");
  await Promise.all([desktop.logs.pull(laptop.address(), [laptop.person]), phone.client.sync()]);
  await until(async () => (await phone.client.ownHosts()).filter(item => item.address).length, count => count === 2, "the phone learning where its person's hosts are");

  await assert.rejects(put(phone.api, "/api/me/preferences", { hostDefaults: { hostSessions: true } }), refusedAt(400, /hostDefaults/));
  const set = await put<{ preferences: Preferences }>(phone.api, "/api/me/preferences", { hostDefaults: { previewMiB: 25, cacheWarming: false } });
  assert.deepEqual(set.preferences.hostDefaults, { previewMiB: 25, cacheWarming: false });
  await until(() => laptop.hostDefaults(), found => found.previewMiB === 25, "the laptop keeping the defaults");
  await laptop.sessions.own.sharePreferences();
  assert.deepEqual(await desktop.hostDefaults(), { previewMiB: 25, cacheWarming: false }, "one host passes them to the other");

  const settings = new HostSettings(desktop.logs.directory);
  settings.follow(() => desktop.hostDefaults());
  await settings.change({ cacheWarming: true });
  assert.deepEqual([(await settings.config()).previewMiB, (await settings.config()).cacheWarming], [25, true]);

  const described = await runMeshCommand(desktop.logs, { type: "host" }) as { config: HostConfig; profile?: unknown };
  assert.deepEqual([described.config.previewMiB, described.profile], [25, { follows: ["previewMiB"], overrides: ["cacheWarming"] }]);
  const followed = await runMeshCommand(desktop.logs, { type: "host-config", change: { cacheWarming: null } }) as { config: HostConfig };
  assert.equal(followed.config.cacheWarming, false, "the command line makes a setting follow the profile again");

  await put(phone.api, "/api/me/preferences", { hostDefaults: null });
  await until(() => laptop.hostDefaults(), found => !Object.keys(found).length, "clearing the defaults reaching the laptop");
  assert.equal((await new HostSettings(laptop.logs.directory).config()).previewMiB, defaultHostConfig.previewMiB);
});
