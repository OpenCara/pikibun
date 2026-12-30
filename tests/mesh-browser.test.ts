import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { RunnerRuntime } from "../apps/runner/src/mesh/runtime.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient, type MeshClientOptions } from "../packages/client/src/mesh-client.js";
import { askAvailable, browserRefusals, ownAvailable, type OwnFeature } from "../packages/client/src/own-availability.js";
import { fromBase64url } from "../packages/shared/src/identity.js";
import { browserMayAsk, browserOwnActions, decodeMeshCode, meshOwnActions, parseMeshRequest, parseMeshResponse, type MeshCode, type MeshModel, type MeshOwnAction } from "../packages/shared/src/mesh.js";
import { askOwn } from "../packages/shared/src/mesh-asks.js";
import type { MeshAsked } from "../packages/shared/src/mesh-endpoint.js";
import type { MeshLogs } from "../packages/shared/src/mesh-logs.js";
import { OwnRequests } from "../apps/runner/src/mesh/own.js";
import type { HostCredentials } from "../apps/runner/src/mesh/credentials.js";
import type { FailureLog } from "../apps/runner/src/failure-log.js";
import { MeshEndpoint, MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { keyProver, keySigner, newBrowserKey, publicKeyOfSecret, signingKey, type DeviceProver } from "../packages/shared/src/mesh-keys.js";
import { LogStore } from "../packages/shared/src/mesh-log-store.js";
import { connectionProofLimits, connectionStatement, verifyConnectionProof, type ConnectionChallenge, type ConnectionProof } from "../packages/shared/src/mesh-proof.js";
import { memoryStorage, type MeshStorage } from "../packages/shared/src/mesh-storage.js";
import { servedHostKey, servesOn, trustedHostKey, trustedHosts } from "../packages/shared/src/mesh-trust.js";
import type { SessionView } from "../packages/shared/src/types.js";
import { bash, git } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const bounded = { timeout: 120_000 };
const sessions = { timeout: 180_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };

setTimeout(() => { process.stderr.write("tests/mesh-browser.test.ts: still running after 420s\n"); process.exit(1); }, 420_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-browser.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-browser-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, options: { serves?: boolean; now?: () => number } = {}): Promise<Host> {
  const directory = await temporary(t);
  const mesh = await HostMesh.start(directory, {
    ...loopback, syncMs: 3_600_000, name, ...(options.now ? { now: options.now } : {}),
    ...(options.serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, unsandboxed: true },
      }, authority),
    } : {}),
  });
  let closing: Promise<void> | undefined;
  const close = mesh.close.bind(mesh);
  mesh.close = () => {
    closing ??= close();
    return closing;
  };
  t.after(() => mesh.close());
  return Object.assign(mesh, { directory });
}

async function app(t: TestContext, name: string, storage: MeshStorage = memoryStorage(), extra: Partial<MeshClientOptions> = {}): Promise<MeshClient> {
  const client = await MeshClient.open({ transport: irohTransport(), storage, name, ...loopback, background: false, ...extra });
  t.after(() => client.close());
  return client;
}

async function endpoint(t: TestContext, options: Partial<Parameters<typeof MeshEndpoint.open>[0]> = {}): Promise<MeshEndpoint> {
  const opened = await MeshEndpoint.open({ transport: irohTransport(), secret: randomBytes(32), ...loopback, ...options });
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

const refused = (status: number, text?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!text || text.test(error.message));
const enrolment = (code: string) => decodeMeshCode(code) as Extract<MeshCode, { kind: "enrol" }>;
const invitation = (code: string) => decodeMeshCode(code) as Extract<MeshCode, { kind: "join" }>;
const texts = (view: SessionView) => view.entries.map(entry => entry.text).join("\n");

function counting(key: DeviceProver): DeviceProver & { proofs: number } {
  const counted = { device: key.device, proofs: 0, sign: (message: Uint8Array) => key.sign(message), prove: (challenge: ConnectionChallenge) => { counted.proofs++; return key.prove(challenge); } };
  return counted;
}

test("what a browser's key signs for a connection is parsed strictly, and is no operation", bounded, async () => {
  const key = await newBrowserKey();
  const [connection, hostKey] = [(await newBrowserKey()).device, (await newBrowserKey()).device];
  const challenge: ConnectionChallenge = { connection, host: hostKey, nonce: "n".repeat(22) };
  assert.equal(new TextDecoder().decode(connectionStatement(key.device, challenge)),
    `pikibun connection v1\n{"connection":"${connection}","device":"${key.device}","host":"${hostKey}","nonce":"${"n".repeat(22)}"}`, "its first line tells it from an operation, which starts pikibun log v1");
  const proof = await key.prove(challenge);
  assert.equal(await verifyConnectionProof(proof, challenge), key.device);
  const other = (await newBrowserKey()).device;
  const refusedProofs: [unknown, ConnectionChallenge][] = [
    [proof, { ...challenge, connection: other }], [proof, { ...challenge, host: other }], [proof, { ...challenge, nonce: "m".repeat(22) }], [{ ...proof, device: other }, challenge],
    [{ ...proof, extra: true }, challenge], [{ device: proof.device }, challenge], [null, challenge], [[proof], challenge], [{ ...proof, signature: proof.signature.slice(1) }, challenge],
  ];
  for (const [given, against] of refusedProofs) assert.equal(await verifyConnectionProof(given, against), undefined, JSON.stringify(given)?.slice(0, 80));
  for (const invalid of [{ ...challenge, nonce: "short" }, { ...challenge, connection: "short" }, { ...challenge, host: "" }, { ...challenge, more: 1 }]) {
    assert.throws(() => connectionStatement(key.device, invalid as ConnectionChallenge), /Invalid connection statement/);
    assert.equal(await verifyConnectionProof(proof, invalid as ConnectionChallenge), undefined);
  }
  assert.throws(() => connectionStatement("short", challenge), /Invalid connection statement/);

  assert.deepEqual(parseMeshRequest({ type: "challenge" }), { type: "challenge" });
  assert.deepEqual(parseMeshRequest({ type: "device", ...proof }), { type: "device", ...proof });
  assert.deepEqual(parseMeshResponse({ type: "challenge", nonce: "n".repeat(22) }), { type: "challenge", nonce: "n".repeat(22) });
  const invalid: unknown[] = [
    { type: "challenge", nonce: "n".repeat(22) }, { type: "device", device: proof.device }, { type: "device", ...proof, connection }, { type: "device", device: "short", signature: proof.signature },
    { type: "device", device: proof.device, signature: "short" },
  ];
  for (const value of invalid) assert.equal(parseMeshRequest(value), null, JSON.stringify(value));
  for (const value of [{ type: "challenge" }, { type: "challenge", nonce: "short" }, { type: "challenge", nonce: "n".repeat(65) }, { type: "challenge", nonce: "n".repeat(22), at: 1 }]) assert.equal(parseMeshResponse(value), null, JSON.stringify(value));
  assert.deepEqual([connectionProofLimits.seconds, connectionProofLimits.challengeSeconds, connectionProofLimits.renewSeconds], [900, 60, 600]);
});

test("a host takes a browser's key for the key iroh proved for a connection, on a nonce it chose, once, and for fifteen minutes by its own clock", bounded, async t => {
  let now = Date.UTC(2026, 10, 30);
  const seen: [string, string, boolean][] = [];
  const hosting = await endpoint(t, {
    now: () => now,
    handle: (_request, peer, asked) => {
      seen.push([peer, asked.connection, asked.proven()]);
      return { type: "kept", logs: [] };
    },
  });
  const to = hosting.address();
  const key = counting(await newBrowserKey());
  const page = await endpoint(t, { prover: key });
  assert.notEqual(page.device, key.device);

  await page.ask(to, { type: "kept" }, "kept");
  assert.deepEqual([seen, key.proofs], [[[key.device, page.device, true]], 1], "before anything else on a new connection, the page proves its device key; the host then takes the device for the asker");
  assert.deepEqual(hosting.connected(), [{ device: key.device, connection: page.device, proven: true }]);
  now += 14 * 60_000;
  await page.ask(to, { type: "kept" }, "kept");
  assert.deepEqual([seen.length, key.proofs], [2, 1], "one proof serves a connection for its fifteen minutes");
  now += 61_000;
  assert.deepEqual(hosting.connected(), [], "after them the connection is nobody's");
  await page.ask(to, { type: "kept" }, "kept");
  assert.deepEqual([seen.length, seen.at(-1), key.proofs], [3, [key.device, page.device, true], 2], "told so, the page proves again with a new nonce on the same connection, and asks again");
  assert.equal((await hosting.ping(page.address())).path.kind, "direct", "the host reaches the page on the connection the page opened");
  const third = await endpoint(t);
  await assert.rejects(third.ping(page.address(), { timeoutMs: 5_000 }), (error: unknown) => error instanceof MeshError, "and nobody else reaches it: an endpoint that proves its key accepts no connection");

  const plain = await endpoint(t);
  const other = await newBrowserKey();
  const challenged = async (): Promise<ConnectionChallenge> => ({ connection: plain.device, host: hosting.device, nonce: (await plain.ask(to, { type: "challenge" }, "challenge")).nonce });
  const proving = (proof: ConnectionProof) => plain.ask(to, { type: "device", ...proof }, "ok");
  await assert.rejects(proving(await other.prove({ connection: plain.device, host: hosting.device, nonce: "n".repeat(22) })), refused(403, /no nonce/), "a proof nobody asked a nonce for");
  let challenge = await challenged();
  assert.match(challenge.nonce, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual((await challenged()).nonce, challenge.nonce, "a new nonce replaces the last");
  await assert.rejects(proving(await other.prove(challenge)), refused(403, /doesn't prove/), "so the last one proves nothing");
  await assert.rejects(proving(await other.prove(challenge)), refused(403, /no nonce/), "and an attempt takes the nonce away, whatever came of it");
  for (const altered of [{ connection: page.device }, { host: page.device }, { nonce: "n".repeat(22) }]) {
    challenge = await challenged();
    await assert.rejects(proving(await other.prove({ ...challenge, ...altered })), refused(403, /doesn't prove/), `a statement of another ${Object.keys(altered)[0]}`);
  }
  challenge = await challenged();
  await assert.rejects(proving({ device: key.device, signature: (await other.prove(challenge)).signature }), refused(403, /doesn't prove/), "one device's signature under another's name");
  challenge = await challenged();
  now += 61_000;
  await assert.rejects(proving(await other.prove(challenge)), refused(403, /no nonce/), "a nonce older than a minute");
  await plain.ask(to, { type: "kept" }, "kept");
  assert.deepEqual(seen.at(-1), [plain.device, plain.device, false], "until it proved a device's key, a connection is its own key's");

  challenge = await challenged();
  const good = await other.prove(challenge);
  assert.deepEqual(await proving(good), { type: "ok" });
  await assert.rejects(proving(good), refused(403, /no nonce/), "a proof is taken once");
  await plain.ask(to, { type: "kept" }, "kept");
  assert.deepEqual(seen.at(-1), [other.device, plain.device, true]);
  challenge = await challenged();
  await assert.rejects(proving(await key.prove(challenge)), refused(403, /another device/), "a connection is one device's for as long as it lasts");
  now += 10 * 60_000;
  assert.deepEqual(await proving(await other.prove(await challenged())), { type: "ok" }, "the same device proves again before its time is up, and nothing is interrupted");
  now += 6 * 60_000;
  await plain.ask(to, { type: "kept" }, "kept");
  assert.deepEqual(seen.at(-1), [other.device, plain.device, true], "the fifteen minutes run from the nonce of the last proof");

  now += 10 * 60_000;
  await assert.rejects(plain.ask(to, { type: "kept" }, "kept"), refused(401, /prove it again/), "a connection whose proof ran out is told to prove again, by whatever it asks");
  assert.deepEqual(await plain.watch(to, { type: "session-watch", person: "P".repeat(43), session: "s".repeat(22) }, () => {}), { type: "end", status: 401, reason: "This connection's proof of its browser's key ran out: prove it again" });
  assert.equal((await plain.ping(to)).path.kind, "direct", "but for a ping, a nonce and a proof");
  assert.deepEqual(await proving(await other.prove(await challenged())), { type: "ok" });
  await plain.ask(to, { type: "kept" }, "kept");
  assert.deepEqual(seen.at(-1), [other.device, plain.device, true]);
  await assert.rejects(hosting.ask(plain.address(), { type: "challenge" }, "challenge"), refused(403, /the connection its page opened/), "a key is proven only towards the side that was dialled");
});

test("pikibun mesh enrol --browser shows a code that enrols a browser and nothing else, and without it a code that enrols no browser", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const shown = async (...flags: string[]): Promise<{ code: string; said: string }> => {
    let said = "";
    await meshMain(["enrol", ...flags, "--state-dir", laptop.directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { said += text; }, 20_000);
    const code = /^(mesh-enrol1\.[A-Za-z0-9_-]+)\n/.exec(said)?.[1];
    assert.ok(code, said);
    return { code, said };
  };
  const browsers = async () => (await newBrowserKey());

  const first = await shown("--browser");
  assert.match(first.said, /browser becomes one of your devices for seven days/);
  const phone = await app(t, "Phone");
  await assert.rejects(phone.enrol(first.code), refused(403, /enrols a browser, and nothing else/), "a browser's code makes no app");
  assert.equal(await phone.identity(), undefined);
  const key = await browsers();
  const tab = await app(t, "Browser", memoryStorage(), { kind: "browser", device: key });
  await assert.rejects(tab.enrol(first.code), refused(403, /used already/), "and the attempt used the code up: a code is taken away before what it enrols is looked at");
  assert.equal(await tab.enrol((await shown("--browser")).code), laptop.person);

  const plain = await shown();
  assert.match(plain.said, /pikibun mesh join/);
  const other = await app(t, "Another browser", memoryStorage(), { kind: "browser", device: await browsers() });
  await assert.rejects(other.enrol(plain.code), refused(403, /enrols a host or an app, not a browser/), "a code for a host or an app makes no browser");
  assert.equal(await phone.enrol((await shown()).code), laptop.person);

  const devices = (await laptop.logs.me()).state.devices;
  assert.deepEqual(devices.map(device => [device.key, device.kind, device.until !== undefined]), [[laptop.device, "host", false], [phone.device, "app", false], [key.device, "browser", true]]);
});

test("a host removes a browser whose time is up in its person's log, keeping what it had seen: the first of the person's hosts at once, the next an hour later", bounded, async t => {
  const clock = { first: Date.now(), second: Date.now() };
  const [first, second] = await Promise.all([host(t, "First host", { now: () => clock.first }), host(t, "Second host", { now: () => clock.second })]);
  await second.logs.enrolWith(enrolment(await first.logs.enrolCode()));
  const ws = await first.logs.foundWorkspace("Team");
  const key = await newBrowserKey();
  const tab = await app(t, "Browser", memoryStorage(), { kind: "browser", device: key });
  await tab.enrol(await first.logs.enrolCode("browser"));
  await tab.rename(ws, "From the browser");
  await until(() => first.logs.workspaces(), found => found[0]?.name === "From the browser", "what the browser signed reaching the host");
  await second.sync();
  const until7 = Date.parse((await second.logs.me()).state.devices.find(device => device.key === key.device)!.until!);
  assert.deepEqual((await second.logs.workspaces()).map(item => item.name), ["From the browser"]);

  clock.first = clock.second = until7 - 60_000;
  assert.deepEqual([await first.logs.expire(), await second.logs.expire()], [[], []], "not before its time");
  clock.first = clock.second = until7 + 30 * 60_000;
  assert.deepEqual(await second.logs.expire(), [], "the second host leaves the first an hour");
  assert.deepEqual(await first.logs.expire(), [key.device]);
  const state = (await first.logs.me()).state;
  assert.deepEqual([state.devices.map(device => device.key), state.removedBrowsers, Object.keys(state.removed[key.device] ?? {})], [[first.device, second.device], [key.device], [ws]]);
  assert.equal((await first.logs.workspaces())[0]?.name, "From the browser", "what it signed before its removal stands, as a browser's");
  assert.deepEqual(await first.logs.expire(), [], "and it is removed once");

  await tab.sync();
  assert.equal((await tab.identity())?.enrolled, false, "the browser learns that its time is up when it next asks");
  await assert.rejects(tab.rename(ws, "After its time"), refused(403), "and what it signs after counts nowhere");
  await assert.rejects(tab.endpoint.ask(first.address(), { type: "log-ids", log: ws }, "log-ids"), refused(404));

  const next = await newBrowserKey();
  const other = await app(t, "Another browser", memoryStorage(), { kind: "browser", device: next });
  await other.enrol(await first.logs.enrolCode("browser"));
  await second.sync();
  const ends = Date.parse((await second.logs.me()).state.devices.find(device => device.key === next.device)!.until!);
  await first.close();
  clock.second = ends + 59 * 60_000;
  assert.deepEqual(await second.logs.expire(), []);
  clock.second = ends + 61 * 60_000;
  assert.deepEqual(await second.logs.expire(), [next.device], "where the first host is away, the next removes it an hour later");
  assert.deepEqual((await second.logs.me()).state.removedBrowsers, [key.device, next.device].sort());
});

test("a browser starts a session and follows its view across a proof that ran out, and its key is answered only on a connection that proved it", sessions, async t => {
  const ahead = { ms: 0 };
  const shared = await host(t, "Host", { serves: true, now: () => Date.now() + ahead.ms });
  const ws = await shared.logs.foundWorkspace("Team");
  const to = shared.address();
  const exported = crypto.getRandomValues(new Uint8Array(32));
  const key = counting(keyProver(await publicKeyOfSecret(exported), await signingKey(exported)));
  const tab = await app(t, "Browser", memoryStorage(), { kind: "browser", device: key });
  await tab.enrol(await shared.logs.enrolCode("browser"));
  const made = await tab.start(to, { workspace: ws, title: "From a browser", model: faux });
  assert.equal(made.owner, shared.person);

  const stop = new AbortController();
  const shown: SessionView[] = [];
  const following = tab.view(to, made.id, followed => { shown.push(followed.view); }, { signal: stop.signal });
  void following.catch(() => {});
  await until(async () => shown.length, count => count >= 1, "the session's view");
  const proofs = key.proofs;
  ahead.ms = 16 * 60_000;
  await until(async () => key.proofs, count => count > proofs, "the watch ending as its proof ran out, and the browser proving again");
  assert.equal((await tab.act(to, made.id, "submit", { content: "TEST_WRITE notes.txt\nafter the proof ran out", requestId: "later" })).status, 200);
  await until(async () => shown.at(-1), view => view !== undefined && !view.busy && /Deterministic test provider result/.test(texts(view)), "the view going on after the browser proved again");
  stop.abort();
  assert.equal((await following).status, 499);

  const direct = await endpoint(t, { secret: exported });
  assert.equal(direct.device, key.device);
  await assert.rejects(direct.ask(to, { type: "sessions", person: shared.person, workspace: ws }, "sessions"), refused(403, /only on a connection that proved it/),
    "a browser's key that is an endpoint's own is answered nothing: a page can't keep an exportable key and connect with it");
  await assert.rejects(direct.ask(to, { type: "session", person: shared.person, session: made.id, action: "view", body: true }, "session", { body: {} }), refused(403, /only on a connection that proved it/));

  const secret = crypto.getRandomValues(new Uint8Array(32));
  const phone = await app(t, "Phone", memoryStorage(), { secret });
  await phone.enrol(await shared.logs.enrolCode());
  assert.equal((await phone.sessions(ws))[0]?.state, "listed");
  const proving = await endpoint(t, { prover: keyProver(phone.device, await signingKey(secret)) });
  await assert.rejects(proving.ask(to, { type: "sessions", person: shared.person, workspace: ws }, "sessions"), refused(403, /isn't a browser's/), "and only a browser connects with a key it proves");
  await assert.rejects(proving.ask(to, { type: "log-ids", log: ws }, "log-ids"), refused(404));
});

test("every own action is classified for a browser's key, and a browser is refused credentials, claims, bundles, settings, accounts, former sessions and what agents did", () => {
  assert.deepEqual(Object.keys(browserOwnActions).sort(), [...meshOwnActions].sort(), "a new own action is said to be a browser's or not, here and nowhere else");
  assert.ok(Object.values(browserOwnActions).every(value => typeof value === "boolean"));
  const refusedActions = meshOwnActions.filter(action => /^(credential|github-device|claim|bundle|library|template|account|former|agent-activity|mcp|source|model-key|host-(config|model|grant|extension|storage))/.test(action));
  assert.deepEqual(refusedActions.filter(browserMayAsk), [], "none of these is a browser's");
  assert.deepEqual(meshOwnActions.filter(browserMayAsk).sort(),
    ["backup-hand", "backup-remove", "backup-take", "backups", "host", "host-directories", "notify-config", "notify-preferences", "notify-subscribe", "notify-test", "notify-unsubscribe", "preferences"],
    "what the web app asks its person's hosts to read and use them and their sessions");
});

test("the app says why a browser can't do what its person's hosts don't answer a browser's key, from the list the hosts refuse by", () => {
  const named = new Set<MeshOwnAction>(Object.values(browserRefusals).flatMap(item => item.actions));
  assert.deepEqual(meshOwnActions.filter(action => !browserMayAsk(action) && !named.has(action)), [], "every own action a browser's key is refused is named, so its refusal says what it was for");
  assert.deepEqual([...named].filter(browserMayAsk), [], "and none a browser's key may ask for");
  const elsewhere = ": your hosts answer that only to the Pikibun app and to each other. Use the app, or pikibun mesh on a host.";
  for (const feature of Object.keys(browserRefusals) as OwnFeature[]) {
    assert.deepEqual([ownAvailable("app", feature), ownAvailable("host", feature), ownAvailable(undefined, feature)], [true, true, true], feature);
    assert.deepEqual(ownAvailable("browser", feature), { reason: `${browserRefusals[feature].what}${elsewhere}` }, feature);
  }
  assert.deepEqual(meshOwnActions.filter(action => askAvailable("browser", action) === true), meshOwnActions.filter(browserMayAsk));
  assert.deepEqual(askAvailable("browser", "credentials"), { reason: `Your Git accounts aren't shown in a browser${elsewhere}` });
  assert.deepEqual(askAvailable("browser", "claims-check"), { reason: `Members' GitHub names aren't checked in a browser${elsewhere}` });
  assert.equal(askAvailable("app", "credentials"), true);
});

test("a host refuses a browser's key each own action that isn't a browser's before it reads the request's body, and answers a full device of the person", async () => {
  const person = "P".repeat(43);
  const [browserKey, phoneKey, hostKey] = ["B", "C", "H"].map(letter => `${letter.repeat(42)}A`) as [string, string, string];
  const state = { devices: [{ key: hostKey, kind: "host" }, { key: phoneKey, kind: "app" }, { key: browserKey, kind: "browser", until: new Date(Date.now() + 3_600_000).toISOString() }], settings: {} };
  const logs = { device: hostKey, me: () => Promise.resolve({ person, state }) } as unknown as MeshLogs;
  const credentials = { list: () => Promise.resolve([]) } as unknown as HostCredentials;
  const failures = { report: () => {} } as unknown as FailureLog;
  const own = new OwnRequests(logs, undefined, credentials, Date.now, failures);
  let read = 0;
  const asked = (proven: boolean) => ({ proven: () => proven, body: () => { read++; return Promise.resolve({}); } }) as unknown as MeshAsked;
  for (const action of meshOwnActions.filter(item => !browserMayAsk(item))) {
    await assert.rejects(own.answer({ type: "own", person, action, body: true }, browserKey, asked(true)),
      refused(403, new RegExp(`^A browser's key doesn't ask its person's hosts for "${action}": use the app or one of your hosts$`)), action);
  }
  assert.equal(read, 0, "a refused request's body is never read");
  assert.deepEqual(await own.answer({ type: "own", person, action: "host" }, browserKey, asked(true)), { type: "session", status: 501, body: { error: "This host runs no sessions, so it has no settings of its own" } },
    "an action a browser may ask for goes on to what the host does");
  assert.deepEqual(await own.answer({ type: "own", person, action: "credentials" }, phoneKey, asked(false)), { type: "session", status: 200, body: { credentials: [], trusted: false } });
});

test("a browser's key asks its person's hosts only for the own actions a browser may, and is told which action it was refused and where to go instead", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const key = await newBrowserKey();
  const tab = await app(t, "Browser", memoryStorage(), { kind: "browser", device: key });
  await tab.enrol(await laptop.logs.enrolCode("browser"));
  const phone = await app(t, "Phone");
  await phone.enrol(await laptop.logs.enrolCode());
  const asked = (from: MeshClient, action: MeshOwnAction, body?: unknown) => askOwn(from.endpoint, laptop.person, laptop.address(), action, body, { timeoutMs: 60_000 });

  for (const action of meshOwnActions.filter(item => !browserMayAsk(item))) {
    await assert.rejects(asked(tab, action, { id: "0".repeat(16) }), refused(403, new RegExp(`for "${action}": use the app or one of your hosts$`)), action);
  }
  await tab.setPreferences({ theme: "dark" });
  const fromBrowser = await asked(tab, "preferences", { preferences: await tab.logs.preferences.kept(laptop.person) });
  assert.equal(fromBrowser.status, 200, JSON.stringify(fromBrowser.body));
  for (const action of ["host", "backups", "notify-config"] as const) {
    const answer = await asked(tab, action).then(said => JSON.stringify(said), (error: unknown) => (error instanceof Error ? error.message : String(error)));
    assert.doesNotMatch(answer, /doesn't ask its person's hosts/, action);
  }
  const fromPhone = await asked(phone, "credentials");
  assert.equal(fromPhone.status, 200, "a full device of the person is answered what a browser is refused");
  assert.deepEqual((fromPhone.body as { credentials: unknown[] }).credentials, []);
});

test("in a browser, the app's door asks a host for nothing its key isn't answered, and says why instead of listing nothing", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const tab = await app(t, "Browser", memoryStorage(), { kind: "browser", device: await newBrowserKey() });
  await tab.enrol(await laptop.logs.enrolCode("browser"));
  await until(async () => { await tab.sync(); return (await tab.ownHosts()).filter(item => item.address).length; }, count => count === 1, "the browser knowing where its person's host is reached");
  const asked: string[] = [];
  const askOwn = tab.askOwn.bind(tab);
  tab.askOwn = (device, action, ...rest) => { asked.push(action); return askOwn(device, action, ...rest); };
  const door = createMeshDoor({ client: tab, askMs: 3_000 });
  const here = (what: string) => (error: unknown) => error instanceof ApiError && error.status === 403 && error.code === "browser"
    && error.message === `${what}: your hosts answer that only to the Pikibun app and to each other. Use the app, or pikibun mesh on a host.`;
  await assert.rejects(door.api("/api/git/accounts"), here("Your Git accounts aren't shown in a browser"));
  await assert.rejects(door.api("/api/me/model-keys"), here("Your model keys aren't shown in a browser"));
  await assert.rejects(door.api("/api/source-accounts"), here("Your document accounts aren't shown in a browser"), "rather than an empty list");
  await assert.rejects(door.api("/api/mcp-connections"), here("Your MCP servers aren't shown in a browser"), "rather than an empty list");
  await assert.rejects(door.api("/api/me/library"), here("Your library isn't shown in a browser"), "rather than none of the hosts answering");
  await assert.rejects(door.api("/api/me/templates"), here("Your workspace templates aren't shown in a browser"));
  await assert.rejects(door.api("/api/me/backup/account"), here("A backup isn't kept in your account from a browser"));
  await assert.rejects(door.api(`/api/connectors/${laptop.device}/former-sessions`), here("The sessions the previous version left on a host aren't listed in a browser"));
  await assert.rejects(door.api(`/api/connectors/${laptop.device}/models`, { method: "PATCH", body: { provider: "faux", modelId: "faux-1", enabled: false } }),
    here("Which models a host offers isn't changed from a browser"));
  assert.deepEqual(asked, [], "none of it reaches a host, to be refused there");
  assert.deepEqual(await door.api("/api/trusted-hosts"), { hosts: [] }, "what a browser reads from its person's log it still reads");
});

test("a browser's key trusts no host with its person's tokens and model keys: a host only a browser trusted is sent none, and an app's trust stands over a browser's", bounded, async t => {
  const [laptop, spare] = await Promise.all([host(t, "Laptop"), host(t, "Spare")]);
  assert.equal(await spare.logs.enrolWith(enrolment(await laptop.logs.enrolCode())), laptop.person);
  const tab = await app(t, "Browser", memoryStorage(), { kind: "browser", device: await newBrowserKey() });
  await tab.enrol(await laptop.logs.enrolCode("browser"));
  const phone = await app(t, "Phone");
  await phone.enrol(await laptop.logs.enrolCode());
  await until(async () => (await laptop.logs.me()).state.devices.filter(device => device.address).length, count => count === 2, "both hosts saying where they are reached");
  const ask = (action: MeshOwnAction, body: unknown) => askOwn(spare.endpoint, laptop.person, laptop.address(), action, body);
  assert.equal((await ask("credential-add", { host: "github.com", token: `ghp_${"a".repeat(36)}`, account: "ada" })).status, 200);
  assert.equal((await ask("model-key-add", { provider: "openai", key: "sk-proj-abcdefgh1234" })).status, 200);
  await laptop.logs.set(trustedHostKey(laptop.device), true);
  const key = trustedHostKey(spare.device);
  const setting = async () => (await laptop.logs.me()).state.settings[key];
  const passed = async () => {
    await spare.logs.pull(laptop.address(), [laptop.person]);
    await laptop.sessions.own.sync();
    return [(await spare.sessions.credentials.list()).length, (await spare.sessions.modelKeys.list()).length];
  };

  await assert.rejects(tab.trustHost(spare.device, true), refused(403, /^A browser doesn't choose which of your hosts keep your tokens and model keys/));
  await assert.rejects(tab.serveOn(spare.device, true), refused(403, /^A browser doesn't choose which hosts your account's tokens serve/));
  await tab.logs.set(key, true);
  await tab.logs.set(servedHostKey(spare.device), true);
  await tab.sync();
  await until(setting, value => value === true, "the laptop taking the browser's own write");
  const { state } = await laptop.logs.me();
  assert.deepEqual([trustedHosts(state), servesOn(state, spare.device)], [[laptop.device], false], "what a browser's key signed counts in the log, and trusts nothing");
  assert.deepEqual(await passed(), [0, 0], "no token or model key is sent to a host only a browser trusted");
  assert.equal((await ask("credentials-sync", { credentials: [], removed: {} })).status, 403);
  assert.equal((await ask("model-keys-sync", { keys: [], removed: {} })).status, 403);
  assert.equal((await ask("backup-keys-sync", { keys: [], hosts: {} })).status, 403, "nor a backup key");
  const said = async (command: string) => { let text = ""; await meshMain([command, "--state-dir", laptop.directory], written => { text += written; }, 1_000); return text; };
  assert.equal(await said("trusted"), `Laptop\n  ${laptop.device}\nTrusted only from a browser, which your hosts no longer count: confirm each with pikibun mesh trust HOST, or from the app.\nSpare\n  ${spare.device}\n`);
  assert.equal(await said("served"), `Your credentials serve your sessions on your own hosts only.\nNamed only from a browser, which your hosts no longer count: confirm each with pikibun mesh serve HOST, or from the app.\n${spare.device}\n`);

  const door = createMeshDoor({ client: phone, askMs: 3_000 });
  const browserOnly = [{ connectorId: spare.device }];
  await until(async () => { await phone.sync(); return door.api<{ browserOnly?: unknown }>("/api/trusted-hosts"); }, said => said.browserOnly !== undefined, "the app hearing of the browser's writes");
  assert.deepEqual(await door.api("/api/trusted-hosts"), { hosts: [{ connectorId: laptop.device, trustedAt: "" }], browserOnly }, "the app lists apart a host only a browser trusted");
  assert.deepEqual(await door.api("/api/served-hosts"), { hosts: [], browserOnly }, "and a host only a browser let serve");
  assert.deepEqual((await phone.ownHosts()).map(item => [item.name, item.trusted, item.browserOnly ?? false]).sort(), [["Laptop", true, false], ["Spare", false, true]]);
  const tabDoor = createMeshDoor({ client: tab, askMs: 3_000 });
  const listed = JSON.stringify({ hosts: [{ connectorId: laptop.device, trustedAt: "" }], browserOnly });
  await until(async () => { await tab.sync(); return JSON.stringify(await tabDoor.api("/api/trusted-hosts")); }, said => said === listed, "so does a browser, which says to confirm it elsewhere");
  await assert.rejects(tabDoor.api(`/api/trusted-hosts/${spare.device}`, { method: "PUT" }), (error: unknown) => error instanceof ApiError && error.status === 403);

  assert.deepEqual(await door.api(`/api/trusted-hosts/${spare.device}`, { method: "PUT" }), { ok: true }, "the app confirms it, as a full device");
  assert.deepEqual((await door.api<{ hosts: unknown[]; browserOnly?: unknown }>("/api/trusted-hosts")).browserOnly, undefined);
  await phone.sync();
  await until(async () => trustedHosts((await laptop.logs.me()).state).length, count => count === 2, "the laptop taking the app's trust");
  assert.deepEqual(await passed(), [1, 1], "an app's trust passes them");
  await tab.sync();
  await tab.logs.set(key, null);
  await tab.sync();
  await until(setting, value => value === undefined, "the laptop taking the browser's later write");
  assert.deepEqual(trustedHosts((await laptop.logs.me()).state).sort(), [laptop.device, spare.device].sort(), "and a browser's write after it changes nothing");
});

test("a host passes on to the devices connected to it what it fetched from another, and an app tells a host what it signed with no host in reach", bounded, async t => {
  const [owner, member] = await Promise.all([host(t, "Owner's host"), host(t, "Member's host")]);
  const ws = await owner.logs.foundWorkspace("Team");
  const phone = await app(t, "Owner's phone");
  await phone.enrol(await owner.logs.enrolCode());
  assert.deepEqual(await phone.attending(), [owner.device]);
  await member.logs.join(invitation(await owner.logs.inviteCode(ws, "admin")));
  await until(() => phone.members(ws), members => members.length === 2, "the phone hearing of the new member from its host");
  await until(() => phone.hosts(ws), found => found.length === 2, "the phone fetching the new member's log from its own person's host, which told it of the workspace");
  assert.deepEqual(await member.logs.audience([ws]), [owner.address()], "the member's host knows of the owner's host, and of no phone");
  await member.logs.rename(ws, "The member's name for it");
  await until(() => phone.workspaces(), found => found[0]?.name === "The member's name for it", "the owner's host passing the member's change on to the phone that is connected to it");
  assert.deepEqual(await phone.attending(), [owner.device], "which was told by its own host, on the connection it holds: it never connected to the member's");

  const storage = memoryStorage();
  const tablet = await app(t, "Tablet", storage);
  const made = await tablet.found();
  const studio = await tablet.foundWorkspace("Studio");
  await member.logs.join(invitation(await tablet.invite(studio, "member")));
  assert.ok((await tablet.sync()).reached >= 1);
  const kept = JSON.parse((await storage.keep.read("device.json"))!) as { publicKey: string; secret: string };
  const unreached = keySigner(kept.publicKey, await signingKey(fromBase64url(kept.secret)));
  await new LogStore(storage.logs).sign(unreached, "workspace", { log: studio, actor: made.person }, { type: "setting", key: "theme", value: "dark" });
  await delay(300);
  assert.equal(await tablet.setting(studio, "theme"), "dark");
  assert.equal((await member.logs.store.workspace(studio))?.settings.theme, undefined, "what an app signed with no host in reach is with the app alone, and no host dials an app to ask");
  assert.ok((await tablet.sync()).reached >= 1);
  await until(async () => (await member.logs.store.workspace(studio))?.settings.theme, value => value === "dark", "the host fetching it, once the app synced and said which of its logs differ");
});
