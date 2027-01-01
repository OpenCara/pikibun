import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { RunnerRuntime } from "../apps/runner/src/mesh/runtime.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { runMeshCommand } from "../apps/runner/src/mesh/control.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { MeshConsole } from "../apps/server/src/mesh/console.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { decodeMeshCode, decodeNetworkLink, encodeNetworkLink, meshEndpointRequestTypes, meshRequestTypes, parseMeshRequest, parseMeshResponse, type MeshModel, type MeshRequest } from "../packages/shared/src/mesh.js";
import { newSessionId } from "../packages/shared/src/mesh-asks.js";
import { servedHostKey } from "../packages/shared/src/mesh-trust.js";
import { MeshEndpoint, MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { randomBytes } from "node:crypto";
import { JOIN_REQUESTS_SETTING, SHARED_DEVICE, sharedDevice } from "../packages/shared/src/mesh-logs.js";
import { keySigner, newDeviceKey, newRecoveryCode, randomToken, recoverySigner, signingKey } from "../packages/shared/src/mesh-keys.js";
import { personSuccessor, SUCCESSOR_SETTING } from "../packages/shared/src/user-log.js";
import { ConsoleCore, parseConsoleAction } from "../packages/shared/src/mesh-console-core.js";
import type { ConsoleNetwork } from "../packages/shared/src/mesh-console.js";
import { consolePage } from "../packages/shared/src/mesh-console-page.js";
import { outranks, peerEntries, peerOfKey, peerSettingKey, peerState, PEER_OFF } from "../packages/shared/src/mesh-peers.js";
import type { WorkspaceLogState } from "../packages/shared/src/workspace-log.js";
import { workspaceHostOf, workspaceKey } from "../packages/shared/src/mesh-holders.js";
import { peerDevices } from "../apps/runner/src/mesh/relay-vouch.js";
import { bash, git } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 120_000 };
const serving = { timeout: 180_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };

setTimeout(() => { process.stderr.write("tests/mesh-networks.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-networks.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-networks-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

async function host(t: TestContext, name: string, serves = false): Promise<HostMesh & { directory: string }> {
  const where = await temporary(t);
  const mesh = await HostMesh.start(where, {
    ...loopback, name,
    ...(serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(where, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, unsandboxed: true },
      }, authority),
    } : {}),
  });
  t.after(() => mesh.close());
  await mesh.logs.set("name", name);
  return Object.assign(mesh, { directory: where });
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 200): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const refused = (status: number) => (error: unknown) => error instanceof MeshError && error.status === status;

async function joined(owner: HostMesh, other: HostMesh, ws: string, role: "admin" | "member" | "viewer"): Promise<void> {
  const code = decodeMeshCode(await owner.logs.inviteCode(ws, role));
  assert.ok(code?.kind === "join");
  await other.logs.join(code);
}

const id = (fill: string) => fill.repeat(43).slice(0, 43);

const signerOf = (mesh: HostMesh) => (mesh.logs as unknown as { signer: Parameters<typeof mesh.logs.store.sign>[0] }).signer;

test("whose change to a device counts: someone above its person, by the workspace's ranks", () => {
  const [fay, ola, ada, gus] = [id("f"), id("o"), id("a"), id("g")];
  const state: WorkspaceLogState = {
    log: id("w"), rules: 1, name: "Team", founder: fay, owners: [fay, ola], roles: { [fay]: "owner", [ola]: "owner", [ada]: "admin", [gus]: "member" },
    unconfirmed: {}, grants: {}, settings: {}, offers: [], successors: [], heads: [], waiting: [], refused: [],
  };
  assert.equal(outranks(state, { person: ada }, gus), true, "an admin outranks a member");
  assert.equal(outranks(state, { person: ada }, ola), false, "and no owner");
  assert.equal(outranks(state, { person: ada }, ada), true, "and changes their own");
  assert.equal(outranks(state, { person: ola }, ada), true, "an owner outranks an admin");
  assert.equal(outranks(state, { person: ola }, fay), false, "and nobody outranks the first owner");
  assert.equal(outranks(state, { person: fay }, ola), true, "who outranks the owners after them");
  assert.equal(outranks(state, { person: ola, browser: true }, ada), false, "from a browser an owner is an admin");
  assert.equal(outranks(state, { person: gus }, ada), false, "a member changes nobody else's");
  const device = Buffer.alloc(32, 3).toString("base64url");
  assert.equal(peerOfKey(peerSettingKey(device)), device);
  assert.equal(peerOfKey("peers.nothex"), undefined);
  const key = peerSettingKey(device);
  const written = (...writes: [unknown, string][]) => ({ ...state, settings: { [key]: writes.at(-1)![0] as never }, peerWrites: { [key]: writes.map(([value, by]) => ({ value: value as never, by: { person: by } })) } });
  assert.equal(peerState(written([{ state: "inactive" }, ada]), gus, device), "inactive");
  assert.equal(peerState(written([{ state: "inactive" }, ada]), ola, device), undefined, "a change by someone not above its person is ignored");
  assert.equal(peerState(written([{ state: "asleep" }, fay]), gus, device), undefined, "and so is a state that isn't one");
  assert.equal(peerState(written([{ state: "inactive" }, fay], [null, ada]), fay, device), "inactive", "nobody below undoes what the first owner did to their own device");
  assert.equal(peerState(written([{ state: "deleted" }, ola], [null, ada]), ada, device), "deleted", "nor an admin what an owner did to an admin's");
  assert.equal(peerState(written([{ state: "deleted" }, ada], [null, ola]), gus, device), undefined, "while someone above undoes it");
  assert.deepEqual(peerEntries(written([{ state: "deleted" }, ada]), () => ola).map(entry => [entry.state, entry.honoured]), [["deleted", false]]);
});

test("an owner or admin turns a member's device off in a workspace, and its hosts stop answering it there until it is turned on", bounded, async t => {
  const [fay, ada, gus] = await Promise.all([host(t, "Fay"), host(t, "Ada"), host(t, "Gus")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, ada, ws, "admin");
  await joined(fay, gus, ws, "member");
  await until(async () => ada.logs.store.user(gus.person), user => !!user?.devices.some(device => device.key === gus.device), "the admin fetching the member's log");

  await assert.rejects(ada.logs.setPeer(ws, fay.device, "inactive"), refused(403), "an admin doesn't turn off the first owner's device");
  await assert.rejects(gus.logs.setPeer(ws, ada.device, "inactive"), refused(403), "nor a member anyone's");
  await assert.rejects(ada.logs.setPeer(ws, Buffer.alloc(32, 1).toString("base64url"), "inactive"), refused(404), "a device nobody in the workspace has isn't one of its");

  await ada.logs.setPeer(ws, gus.device, "inactive");
  const seen = await until(() => fay.logs.store.workspace(ws), state => peerState(state, gus.person, gus.device) === "inactive", "the owner's host hearing that the device is off");
  assert.deepEqual(seen?.peerWrites?.[peerSettingKey(gus.device)]?.map(write => write.by), [{ person: ada.person }], "the state says who turned it off");

  await fay.logs.rename(ws, "Renamed");
  await delay(300);
  assert.equal(await gus.logs.pull(fay.address(), [ws]), 0, "a device that is off is given nothing more of the workspace");
  assert.equal((await gus.logs.store.workspace(ws))?.name, "Team");
  assert.equal(await ada.logs.pull(fay.address(), [ws]).then(() => ada.logs.store.workspace(ws)).then(state => state?.name), "Renamed", "while the others are");

  await ada.logs.setWorkspace(ws, peerSettingKey(fay.device), { state: "deleted" });
  const ignored = await until(() => fay.logs.store.workspace(ws), state => state?.settings[peerSettingKey(fay.device)] !== undefined, "the forced setting");
  assert.equal(peerState(ignored, fay.person, fay.device), undefined, "a setting that names a device above its author is kept and ignored");
  await fay.logs.setPeer(ws, fay.device, "inactive");
  await until(() => ada.logs.store.workspace(ws), state => peerState(state, fay.person, fay.device) === "inactive", "the admin hearing the owner turned their own device off");
  await ada.logs.setWorkspace(ws, peerSettingKey(fay.device), null);
  const kept = await until(() => ada.logs.store.workspace(ws), state => state?.peerWrites?.[peerSettingKey(fay.device)]?.length === 3, "the admin's undoing");
  assert.equal(kept?.settings[peerSettingKey(fay.device)], undefined, "the admin's value is the latest");
  assert.equal(peerState(kept, fay.person, fay.device), "inactive", "and still doesn't turn the first owner's device on again");
  await fay.logs.setPeer(ws, fay.device, null);
  await until(async () => { await ada.logs.pull(fay.address(), [ws]); return ada.logs.store.workspace(ws); }, state => peerState(state, fay.person, fay.device) === undefined,
    "the first owner turning their own device on, which the others fetch as they sync");

  await ada.logs.setPeer(ws, gus.device, null);
  await until(() => fay.logs.store.workspace(ws), state => peerState(state, gus.person, gus.device) === undefined, "the device turned on again");
  await until(async () => { await gus.logs.pull(fay.address(), [ws]); return gus.logs.store.workspace(ws); }, state => state?.name === "Renamed", "the device given the log again");
});

test("a device turned off in a workspace neither asks to join it nor is told who asked", bounded, async t => {
  const [fay, ada, gus] = await Promise.all([host(t, "Fay"), host(t, "Ada"), host(t, "Gus")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, ada, ws, "admin");
  await joined(fay, gus, ws, "member");
  await fay.logs.setWorkspace(ws, JOIN_REQUESTS_SETTING, "on");
  for (const other of [ada, gus]) await until(async () => fay.logs.store.user(other.person), user => !!user?.devices.some(device => device.key === other.device), "the owner holding the others' logs");
  const asks = () => gus.endpoint.ask(fay.address(), { type: "join-ask", workspace: ws, person: gus.person, address: gus.address() }, "join-asked");
  const told = () => ada.endpoint.ask(fay.address(), { type: "join-asks", workspace: ws }, "join-asks");
  assert.deepEqual([(await asks() as { state?: string }).state, (await told()).type], ["admitted", "join-asks"]);

  await fay.logs.setPeer(ws, gus.device, "inactive");
  await fay.logs.setPeer(ws, ada.device, "inactive");
  await assert.rejects(asks(), (error: unknown) => refused(403)(error) && (error as Error).message === PEER_OFF, "a device turned off asks the workspace nothing, not even whether it is in");
  await assert.rejects(told(), refused(403), "and an admin's device turned off isn't told who asked to join");
  assert.equal((await fay.logs.joinRequests(ws)).requests.length, 0);
});

test("a host turned off in a workspace isn't answered by the workspace's database, for its own person nor for a member who lets it act for them", bounded, async t => {
  const [fay, ada, gus] = await Promise.all([host(t, "Fay"), host(t, "Ada"), host(t, "Gus")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, ada, ws, "member");
  await joined(fay, gus, ws, "member");
  await ada.logs.set(servedHostKey(gus.device), true);
  await until(async () => { await fay.logs.pull(ada.address(), [ada.person]); return fay.logs.store.user(ada.person); }, user => user?.settings[servedHostKey(gus.device)] === true,
    "the owner's host hearing that Ada lets Gus's host act for her");
  await until(async () => fay.logs.store.user(gus.person), user => !!user?.devices.some(device => device.key === gus.device), "the owner's host holding Gus's log");
  const copy = (person: string) => gus.endpoint.ask(fay.address(), { type: "database", person, workspace: ws, action: "copy" }, "session");
  const note = (person: string) => gus.endpoint.ask(fay.address(), { type: "database", person, workspace: ws, action: "memory-note", body: true }, "session", { body: { text: "Remember this" } });
  assert.deepEqual([(await copy(ada.person)).status, (await copy(gus.person)).status], [200, 200], "a host reads the database's copy for its person, and for a member who lets it act for her");

  await fay.logs.setPeer(ws, gus.device, "inactive");
  const off = (error: unknown) => refused(403)(error) && (error as Error).message === PEER_OFF;
  await assert.rejects(copy(ada.person), off, "turned off, it reads nothing of the database for the member who trusts it");
  await assert.rejects(note(ada.person), off, "and writes nothing there for her");
  await assert.rejects(copy(gus.person), off, "nor for its own person");

  await fay.logs.setPeer(ws, gus.device, null);
  assert.equal((await copy(ada.person)).status, 200, "turned on, it is answered again");
});

test("a host the old recovery code names after a hand-over acts for the person nowhere, also once that code freezes them", serving, async t => {
  const [fay, ada, gus] = await Promise.all([host(t, "Fay", true), host(t, "Ada"), host(t, "Gus")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, ada, ws, "admin");
  await joined(fay, gus, ws, "member");
  for (const other of [ada, gus]) await until(async () => fay.logs.store.user(other.person), user => !!user?.devices.some(device => device.key === other.device), "the owner's host holding the others' logs");
  const store = fay.logs.store;
  const person = ada.person;
  const old = await recoverySigner((await ada.logs.savedRecovery())!);
  const write = (key: string, value: string | boolean | null | { log: string }) => store.sign(old, "user", { log: person }, { type: "setting", key, value });
  const between = () => said(gus.endpoint.ask(fay.address(), { type: "between", person, workspace: ws, action: "list", body: true }, "session",
    { body: { origin: { session: newSessionId(), title: "Asking" }, hops: 0, request: {} } }));
  const database = () => said(gus.endpoint.ask(fay.address(), { type: "database", person, workspace: ws, action: "copy" }, "session"));
  const statuses = async () => [(await between()).status, (await database()).status];

  await write(servedHostKey(gus.device), true);
  assert.deepEqual(await statuses(), [200, 200], "before the hand-over, the code is the person's, and the host it names acts for them");
  await write(servedHostKey(gus.device), null);
  assert.deepEqual(await statuses(), [403, 403]);

  const { founding } = personSuccessor((await store.userLog(person))!, { signer: ada.device, recovery: (await recoverySigner(newRecoveryCode())).device, nonce: randomToken(18) });
  const successor = (await store.sign(signerOf(ada), "user", {}, founding)).id;
  await store.sign(old, "user", { log: person }, { type: "remove", device: ada.device, kept: { [ws]: await store.heads(ws) } });
  await write(SUCCESSOR_SETTING, { log: successor });
  assert.equal((await store.chain(person))?.current, successor);
  await write(servedHostKey(gus.device), true);
  await write("name", "Mallory");
  assert.deepEqual(await statuses(), [403, 403], "what the old code writes counts for nothing while the successor is current");

  const key = await newDeviceKey();
  const rival = (await store.sign(keySigner(key.publicKey, await signingKey(key.secret)), "user", {}, {
    type: "found", kind: "user", rules: 2, nonce: randomToken(18), recovery: (await recoverySigner(newRecoveryCode())).device,
    predecessor: { log: person, heads: [person] }, devices: [{ key: key.publicKey, kind: "host", name: "Rival" }],
  })).id;
  await write(SUCCESSOR_SETTING, { log: rival });
  assert.deepEqual((await store.chain(person))?.contested, [successor, rival].sort());
  assert.equal((await store.workspace(ws))?.roles[person], "admin", "the person keeps their role in the workspace");
  const answers = [await between(), await database()];
  assert.deepEqual(answers.map(answer => answer.status), [403, 403], "and the host the old code named is refused as them");
  assert.match(answers[0]!.error ?? "", /hasn't let the asking host act for them/);
  const row = (await fay.logs.members(ws)).find(member => member.person === person);
  assert.deepEqual([row?.role, row?.name, row?.devices], ["admin", undefined, 0], "the members' list has no name for them, so it shows their short ID");
});

interface Said { status: number; error?: string; answer?: unknown }

async function said(asking: Promise<unknown>): Promise<Said> {
  try {
    const answer = await asking as { type?: string; status?: number; error?: string; reason?: string; body?: unknown };
    if (answer.type === "error") return { status: answer.status!, ...(answer.error ? { error: answer.error } : {}) };
    if (answer.type === "end") return { status: answer.status!, ...(answer.reason ? { error: answer.reason } : {}) };
    const error = answer.type === "session" ? (answer.body as { error?: unknown } | null)?.error : undefined;
    return { status: typeof answer.status === "number" ? answer.status : 200, ...(typeof error === "string" ? { error } : {}), answer };
  } catch (error) {
    if (error instanceof MeshError) return { status: error.status, error: error.message };
    throw error;
  }
}

type Expected = "off" | { because: string; said: (said: Said) => boolean };
interface Walked { ask?: (person: string) => Promise<Said>; own: Expected; other: Expected }

test("a device turned off in a workspace is refused every request about it, as its own person's and acting for another member, or the request is listed here with why", serving, async t => {
  const [fay, ada, gus] = await Promise.all([host(t, "Fay", true), host(t, "Ada"), host(t, "Gus")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, ada, ws, "member");
  await joined(fay, gus, ws, "admin");
  await fay.logs.setWorkspace(ws, JOIN_REQUESTS_SETTING, "on");
  await fay.sessions.share(ws, true);
  await ada.logs.set(servedHostKey(gus.device), true);
  await until(async () => { await fay.logs.pull(ada.address(), [ada.person]); return fay.logs.store.user(ada.person); }, user => user?.settings[servedHostKey(gus.device)] === true,
    "the owner's host hearing that Ada lets Gus's host act for her");
  await until(async () => fay.logs.store.user(gus.person), user => !!user?.devices.some(device => device.key === gus.device), "the owner's host holding Gus's log");
  await until(() => gus.logs.store.workspace(ws), state => state?.offers.some(offer => offer.answer === "accepted") === true, "Gus's host hearing that the owner's host is shared");
  const session = newSessionId();
  await gus.sessions.startAt(fay.address(), { workspace: ws, session, title: "Gus's session", model: faux });
  const set = await gus.sessions.actAt(fay.address(), session, "backup", { to: gus.device, conversationOnly: true });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const parcel = (set.body as { parcel: string }).parcel;
  await fay.logs.setPeer(ws, gus.device, "inactive");

  const to = fay.address();
  const asks = (request: MeshRequest, body?: unknown) => {
    assert.ok(parseMeshRequest(request), `${request.type} is a request a host takes`);
    return said(gus.endpoint.request(to, request, body === undefined ? {} : { body }).then(found => found.response));
  };
  const refusedWith = (status: number) => (answer: Said) => answer.status === status;
  const ownOnly: Expected = { because: "a device asks this for its own person only: one acting for another member is refused before any workspace is read", said: refusedWith(403) };
  const unreadLog: Expected = { because: "a device turned off is none of the workspace's log's readers, so it is answered as one that may read nothing of it", said: refusedWith(404) };
  const repository = "0123456789abcdef";
  const through = (person: string) => ({ person, workspace: ws, session, owner: person, repository });
  const code = await gus.logs.enrolCode();
  const walk: Record<MeshRequest["type"], Walked> = {
    ping: { own: { because: "the endpoint answers it before any host does: it names no workspace", said: () => true }, other: { because: "as for its own person", said: () => true } },
    challenge: { own: { because: "the endpoint answers it to prove a connection's key: it names no workspace", said: () => true }, other: { because: "as for its own person", said: () => true } },
    device: { own: { because: "the endpoint answers it to prove a connection's key: it names no workspace", said: () => true }, other: { because: "as for its own person", said: () => true } },
    logs: {
      ask: () => asks({ type: "logs", logs: [ws] }),
      own: { because: "it may name other logs too: it is answered, and gives nothing of a workspace's log to a device turned off in it", said: answer => answer.status === 200 && !(ws in ((answer.answer as { summaries?: object }).summaries ?? {})) },
      other: { because: "it names no person: as for its own", said: answer => answer.status === 200 && !(ws in ((answer.answer as { summaries?: object }).summaries ?? {})) },
    },
    "log-ids": { ask: () => asks({ type: "log-ids", log: ws }), own: unreadLog, other: unreadLog },
    "log-ops": { ask: () => asks({ type: "log-ops", log: ws, ids: [ws] }), own: unreadLog, other: unreadLog },
    "log-changed": {
      ask: () => asks({ type: "log-changed", logs: [ws], address: gus.address() }),
      own: { because: "it may name other logs too: it is taken, and nothing is fetched from a device for a workspace it is turned off in", said: refusedWith(200) },
      other: { because: "it names no person: as for its own", said: refusedWith(200) },
    },
    kept: {
      ask: () => asks({ type: "kept" }),
      own: { because: "it lists the workspaces whose logs the device reads, which leaves out one it is turned off in", said: answer => answer.status === 403 || !((answer.answer as { logs?: string[] }).logs ?? []).includes(ws) },
      other: { because: "it names no person: as for its own", said: answer => answer.status === 403 || !((answer.answer as { logs?: string[] }).logs ?? []).includes(ws) },
    },
    enrol: {
      ask: () => asks({ type: "enrol", secret: "x".repeat(32), kind: "host", name: "Gus's" }),
      own: { because: "a code from one of a person's devices adds a device to that person's log, which is no workspace's", said: answer => answer.status >= 400 },
      other: { because: "it names no person: as for its own", said: answer => answer.status >= 400 },
    },
    join: {
      ask: person => asks({ type: "join", secret: "x".repeat(32), person, address: gus.address() }),
      own: { because: "an invitation's secret, which an owner or admin gave, lets a person in; a device of theirs turned off still reads nothing of the log", said: answer => answer.status >= 400 },
      other: { because: "as for its own person: the secret is what is checked", said: answer => answer.status >= 400 },
    },
    adopt: {
      ask: () => asks({ type: "adopt", secret: "x".repeat(32), code }),
      own: { because: "a host is added to a person's devices by a code, which names no workspace", said: answer => answer.status >= 400 },
      other: { because: "it names no person: as for its own", said: answer => answer.status >= 400 },
    },
    "host-token": {
      ask: () => asks({ type: "host-token", proof: "x".repeat(43) }),
      own: { because: "a host gives its token to its own person's devices, about the host and not a workspace", said: answer => answer.status >= 400 },
      other: { because: "it names no person: as for its own", said: answer => answer.status >= 400 },
    },
    "join-ask": { ask: person => asks({ type: "join-ask", workspace: ws, person, address: gus.address() }), own: "off", other: "off" },
    "join-asks": { ask: () => asks({ type: "join-asks", workspace: ws }), own: "off", other: "off" },
    "join-refuse": { ask: () => asks({ type: "join-refuse", workspace: ws, person: ada.person }), own: "off", other: "off" },
    "relay-vouch": {
      ask: () => asks({ type: "relay-vouch", relay: "https://relay.example.com/", devices: [] }),
      own: { because: "a relay's host takes vouches from the devices it would carry for a workspace that names the relay, which leave out one turned off there (relayVouchers, in tests/mesh-relay.test.ts); this host serves no relay", said: refusedWith(404) },
      other: { because: "it names no person: as for its own", said: refusedWith(404) },
    },
    sessions: { ask: person => asks({ type: "sessions", person, workspace: ws }), own: "off", other: ownOnly },
    "session-create": { ask: person => asks({ type: "session-create", person, workspace: ws, session: newSessionId(), title: "Another", model: faux }), own: "off", other: ownOnly },
    session: { ask: person => asks({ type: "session", person, session, action: "view" }), own: "off", other: ownOnly },
    "session-watch": {
      ask: person => said(gus.endpoint.watch(to, { type: "session-watch", person, session }, () => {}, { signal: AbortSignal.timeout(20_000) })),
      own: "off", other: ownOnly,
    },
    "sessions-changed": {
      ask: () => asks({ type: "sessions-changed", workspace: ws }),
      own: { because: "a host answers it to no device: hosts ask the hosts that run sessions for them", said: refusedWith(404) },
      other: { because: "it names no person: as for its own", said: refusedWith(404) },
    },
    own: {
      ask: person => asks({ type: "own", person, action: "host" }),
      own: { because: "a host answers its own person's devices only, about that person rather than a workspace; bringing former sessions into a workspace checks the device (bringFormer)", said: refusedWith(404) },
      other: { because: "as for its own person", said: refusedWith(404) },
    },
    notifications: {
      ask: person => asks({ type: "notifications", person, action: "push", body: true }, { workspace: ws, session, kind: "finished", title: "Done" }),
      own: "off", other: ownOnly,
    },
    through: { ask: person => asks({ type: "through", action: "check", ...through(person) }), own: "off", other: "off" },
    relay: { ask: person => said(gus.endpoint.pipe(to, { type: "relay", service: "info-refs", ...through(person) })), own: "off", other: "off" },
    bundle: { ask: person => asks({ type: "bundle", person, workspace: ws, digest: "x".repeat(43) }), own: "off", other: ownOnly },
    parcel: { ask: person => asks({ type: "parcel", person, id: parcel }), own: "off", other: ownOnly },
    lent: { ask: person => asks({ type: "lent", person, workspace: ws, offer: repository, action: "mcp-tools" }), own: "off", other: "off" },
    between: { ask: person => asks({ type: "between", person, workspace: ws, action: "list", body: true }, {}), own: "off", other: "off" },
    database: { ask: person => asks({ type: "database", person, workspace: ws, action: "copy" }), own: "off", other: "off" },
    room: { ask: person => asks({ type: "room", person, workspace: ws, action: "view" }), own: "off", other: ownOnly },
    "room-changed": {
      ask: () => asks({ type: "room-changed", workspace: ws }),
      own: { because: "a host answers it to no device: the host that keeps a room tells the apps that read it", said: refusedWith(404) },
      other: { because: "it names no person: as for its own", said: refusedWith(404) },
    },
    share: {
      ask: () => asks({ type: "share", session, secret: "x".repeat(43), action: "view" }),
      own: { because: "a link's secret is what is checked: whoever holds it reads that one session, with a device or none", said: answer => answer.status >= 400 },
      other: { because: "it names no person: as for its own", said: answer => answer.status >= 400 },
    },
  };
  assert.deepEqual(Object.keys(walk).sort(), [...meshRequestTypes].sort(), "every request type a host takes is decided here");
  for (const type of meshRequestTypes) {
    const walked = walk[type];
    if (!walked.ask) {
      assert.ok((meshEndpointRequestTypes as readonly string[]).includes(type), `${type} is asked here, unless the endpoint answers it`);
      continue;
    }
    for (const [whose, person, expected] of [["its own person", gus.person, walked.own], ["another member", ada.person, walked.other]] as const) {
      const answer = await walked.ask(person);
      const shown = `${type}, asked for ${whose}: ${JSON.stringify(answer).slice(0, 300)}`;
      if (expected === "off") assert.deepEqual([answer.status, answer.error], [403, PEER_OFF], shown);
      else {
        assert.ok(expected.because.length > 0 && expected.said(answer), `${shown} (listed because ${expected.because})`);
        assert.notEqual(answer.error, PEER_OFF, `${shown}: refused as turned off, so it is no longer an exception`);
      }
    }
  }
});

test("someone asks to join a workspace by its network's link, and an owner or admin lets them in or refuses", bounded, async t => {
  const [fay, ada, hal, eve] = await Promise.all([host(t, "Fay"), host(t, "Ada"), host(t, "Hal"), host(t, "Eve")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, ada, ws, "admin");
  const closed = decodeNetworkLink(await fay.logs.networkLink(ws));
  assert.ok(closed);
  assert.equal(closed.workspace, ws);
  assert.ok(closed.hosts.some(item => item.device === fay.device), "the link names the hosts of its owners and admins");
  await assert.rejects(hal.logs.askToJoin(closed), refused(403), "until an owner or admin turns requests on, nobody asks");

  await fay.logs.setWorkspace(ws, JOIN_REQUESTS_SETTING, "on");
  await until(() => ada.logs.store.workspace(ws), state => state?.settings[JOIN_REQUESTS_SETTING] === "on", "the admin hearing of it");
  const link = decodeNetworkLink(await fay.logs.networkLink(ws))!;
  const first = await hal.logs.askToJoin({ workspace: ws, hosts: link.hosts.filter(item => item.device === fay.device) });
  assert.deepEqual([first.state, first.workspace, first.host], ["waiting", ws, fay.device]);
  assert.equal((await hal.logs.askToJoin(link)).state, "waiting", "asking again waits as before");

  const both = [fay.device, ada.device].sort();
  const waiting = await fay.logs.joinRequests(ws);
  assert.deepEqual(waiting.requests.map(item => [item.person, item.name, item.device, item.hosts]), [[hal.person, "Hal", hal.device, both]], "asking again asks every host the link names");
  await assert.rejects(eve.endpoint.ask(fay.address(), { type: "join-asks", workspace: ws }, "join-asks"), refused(403), "a stranger isn't told who asked");
  await assert.rejects(hal.logs.joinRequests(ws), refused(404), "nor is the one who asked");

  await fay.logs.refuseRequest(ws, hal.person);
  assert.equal((await hal.logs.askToJoin(link)).state, "refused", "a refusal is said once");
  assert.equal((await fay.logs.joinRequests(ws)).requests.length, 0);
  assert.equal((await hal.logs.askToJoin(link)).state, "waiting", "and they may ask again");

  const seen = await ada.logs.joinRequests(ws);
  assert.deepEqual(seen.requests.map(item => [item.person, item.hosts]), [[hal.person, both]], "an admin on another host sees who waits");
  await assert.rejects(ada.logs.admitRequest(ws, eve.person, "member"), refused(404), "and admits only someone who asked");
  await assert.rejects(ada.logs.admitRequest(ws, hal.person, "admin"), refused(403), "an admin admits nobody as an admin");
  await ada.logs.admitRequest(ws, hal.person, "member");
  const admitted = await until(() => hal.logs.askToJoin(link), answer => answer.state === "admitted", "the person who asked learning they are in");
  assert.deepEqual([admitted.workspace, admitted.role], [ws, "member"]);
  assert.deepEqual((await hal.logs.workspaces()).map(item => [item.id, item.role]), [[ws, "member"]], "they keep the workspace's log");
  assert.equal((await fay.logs.joinRequests(ws)).requests.length, 0, "and wait no more");

  const trap = await eve.logs.foundWorkspace("Trap");
  const ian = await host(t, "Ian");
  await eve.logs.pull(ian.address(), [ian.person]);
  await eve.logs.setRole(trap, ian.person, "member");
  const liar = await MeshEndpoint.open({
    transport: irohTransport(), secret: randomBytes(32), relays: "none", bind: "127.0.0.1:0",
    handle: (request, peer, asked) => request.type === "join-ask" ? { type: "join-asked", workspace: trap, state: "admitted", role: "member" } : eve.logs.answer(request as never, peer, asked),
  });
  t.after(() => liar.close());
  const answered = await ian.logs.askToJoin({ workspace: ws, hosts: [liar.address(), fay.address()] });
  assert.deepEqual([answered.state, answered.workspace, answered.host], ["waiting", ws, fay.device], "a host that says it let you into another workspace is passed over for the next");
  assert.equal(await ian.logs.store.kind(trap), undefined, "and the other workspace isn't kept");

  await fay.logs.setWorkspace(ws, JOIN_REQUESTS_SETTING, null);
  await until(() => ada.logs.store.workspace(ws), state => state?.settings[JOIN_REQUESTS_SETTING] === undefined, "the admin hearing requests are off");
  await assert.rejects(eve.logs.askToJoin(link), refused(403), "requests can be turned off again");

  const moving = await fay.logs.foundWorkspace("Moving");
  await joined(fay, ada, moving, "admin");
  await fay.logs.setWorkspace(moving, JOIN_REQUESTS_SETTING, "on");
  await until(() => ada.logs.store.workspace(moving), state => state?.settings[JOIN_REQUESTS_SETTING] === "on", "the admin taking requests for it");
  const old = decodeNetworkLink(await fay.logs.networkLink(moving))!;
  const { successor } = await fay.logs.handOver(moving, fay.person, "owner");
  const continues = (error: unknown) => error instanceof MeshError && error.status === 409 && error.message.includes(successor);
  await assert.rejects(eve.logs.askToJoin(old), continues, "a link to a workspace that was handed over says what it continues as, and asks for its new link");
  await until(() => ada.logs.store.workspace(moving), state => state?.successors.includes(successor) === true, "the admin hearing of the hand-over");
  await ada.logs.store.forget(successor);
  await assert.rejects(eve.logs.askToJoin({ workspace: moving, hosts: old.hosts.filter(item => item.device === ada.device) }), continues,
    "and so does a host that has the hand-over but not yet the log it continues as");
});

test("a host counts requests to join before it fetches the asker's log, fetches only a short person's log, and forgets it when the request is refused, fails or expires", bounded, async t => {
  const [fay, hal, eve] = await Promise.all([host(t, "Fay"), host(t, "Hal"), host(t, "Eve")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await fay.logs.setWorkspace(ws, JOIN_REQUESTS_SETTING, "on");
  const link = decodeNetworkLink(await fay.logs.networkLink(ws))!;
  const file = `join-requests/${ws}.json`;
  const at = new Date().toISOString();
  const others = Array.from({ length: 64 }, (_, index) => ({ person: Buffer.alloc(32, index + 1).toString("base64url"), device: Buffer.alloc(32, index + 100).toString("base64url"), at }));
  await fay.logs.keep.write(file, JSON.stringify({ version: 1, requests: others }));
  await assert.rejects(hal.logs.askToJoin(link), refused(429), "a workspace with as many requests waiting as a host keeps takes no more");
  assert.equal(await fay.logs.store.kind(hal.person), undefined, "and the host didn't fetch the asker's log to say so");
  await fay.logs.keep.remove(file);

  await eve.logs.pull(hal.address(), [hal.person]);
  await assert.rejects(eve.endpoint.ask(fay.address(), { type: "join-ask", workspace: ws, person: hal.person, address: eve.address() }, "join-asked"), refused(403),
    "a device that asks in the name of a person whose log doesn't list it is refused");
  assert.equal(await fay.logs.store.kind(hal.person), undefined, "and the log it was fetched for to check is forgotten");

  assert.equal((await hal.logs.askToJoin(link)).state, "waiting");
  assert.equal(await fay.logs.store.kind(hal.person), "user", "a waiting request keeps its asker's log, for an admin to admit them");
  await fay.logs.refuseRequest(ws, hal.person);
  assert.equal(await fay.logs.store.kind(hal.person), undefined, "a refused request forgets it");
  assert.equal((await hal.logs.askToJoin(link)).state, "refused", "the refusal is still said");
  assert.equal(await fay.logs.store.kind(hal.person), undefined, "without keeping the log fetched to say it");
  assert.equal((await hal.logs.askToJoin(link)).state, "waiting", "and they may ask again");
  assert.equal(await fay.logs.store.kind(hal.person), "user");
  const saved = JSON.parse((await fay.logs.keep.read(file))!) as { version: number; requests: { at: string }[] };
  await fay.logs.keep.write(file, JSON.stringify({ ...saved, requests: saved.requests.map(item => ({ ...item, at: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString() })) }));
  assert.deepEqual((await fay.logs.joinRequests(ws)).requests, [], "a request expires after a week");
  assert.equal(await fay.logs.store.kind(hal.person), undefined, "and forgets the log fetched for it");
  assert.equal(await fay.logs.store.kind(fay.person), "user", "while the host keeps its own person's");
});

test("a host fetches the logs of a limited number of people asking to join a workspace in ten minutes", bounded, async t => {
  const [fay, eve] = await Promise.all([host(t, "Fay"), host(t, "Eve")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await fay.logs.setWorkspace(ws, JOIN_REQUESTS_SETTING, "on");
  const ask = (index: number) => eve.endpoint.ask(fay.address(), { type: "join-ask", workspace: ws, person: Buffer.alloc(32, index + 1).toString("base64url"), address: eve.address() }, "join-asked");
  for (let index = 0; index < 16; index++) await assert.rejects(ask(index), refused(403), `stranger ${index} isn't listed by a log the host can fetch`);
  await assert.rejects(ask(16), refused(429), "a seventeenth fetch in ten minutes is refused before it is made");
  await assert.rejects(eve.endpoint.ask(fay.address(), { type: "join-ask", workspace: ws, person: fay.person, address: eve.address() }, "join-asked"), refused(403),
    "a person whose log the host keeps already uses up no fetch");
  const other = await fay.logs.foundWorkspace("Other");
  await fay.logs.setWorkspace(other, JOIN_REQUESTS_SETTING, "on");
  await assert.rejects(eve.endpoint.ask(fay.address(), { type: "join-ask", workspace: other, person: id("x"), address: eve.address() }, "join-asked"), refused(403),
    "each workspace counts its own");
});

test("a device more than one member's log lists is the member's in whose log the key itself has signed, so listing someone else's key takes nothing from them", bounded, async t => {
  const [fay, ada, gus] = await Promise.all([host(t, "Fay"), host(t, "Ada"), host(t, "Gus")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, ada, ws, "admin");
  await joined(fay, gus, ws, "member");
  await ada.logs.store.sign(signerOf(ada), "user", { log: ada.person }, { type: "enrol", device: fay.device, kind: "host", name: "Not mine" });
  await fay.logs.pull(ada.address(), [ada.person]);
  await until(() => fay.logs.store.user(ada.person), user => !!user?.devices.some(device => device.key === fay.device), "the owner's host fetching the admin's log");
  await until(() => ada.logs.store.user(fay.person), user => !!user?.devices.some(device => device.key === fay.device), "the admin's host keeping the owner's log");
  assert.deepEqual(await fay.logs.devicePeople(ws, fay.device), [ada.person, fay.person].sort());
  assert.deepEqual(await fay.logs.deviceListings(ws, fay.device), [{ person: ada.person, signed: false }, { person: fay.person, signed: true }].sort((left, right) => (left.person < right.person ? -1 : 1)));
  assert.equal(await fay.logs.deviceOwner(ws, fay.device), fay.person, "the owner keeps her host: its key signed in her log, and never in the admin's");
  assert.equal(await ada.logs.deviceOwner(ws, fay.device), fay.person, "and the admin's host takes it as the owner's too");
  await assert.rejects(ada.logs.setPeer(ws, fay.device, "inactive"), refused(403), "so the admin who listed the owner's key turns it off neither as hers nor as the first owner's");
  await ada.logs.setWorkspace(ws, peerSettingKey(fay.device), { state: "inactive" });
  await fay.logs.pull(ada.address(), [ws]);
  const written = await until(() => fay.logs.store.workspace(ws), state => (state?.peerWrites?.[peerSettingKey(fay.device)]?.length ?? 0) > 0, "the owner's host hearing the admin's own setting");
  assert.equal(peerState(written, ada.person, fay.device), "inactive", "as the device the admin's log lists, she may write it off");
  assert.equal(await fay.logs.deviceOff(written, gus.person, fay.device), false, "but it isn't hers, so a host asked by it for another member takes it as on");
  assert.equal(await fay.logs.deviceOff(written, fay.person, fay.device), false, "as it does for the owner herself");
  await until(() => ada.logs.store.workspace(ws), state => (state?.peerWrites?.[peerSettingKey(fay.device)]?.length ?? 0) > 0, "the admin's host keeping her own setting");
  await fay.logs.setWorkspace(ws, "team.note", "heard");
  await until(() => ada.logs.store.workspace(ws), state => state?.settings["team.note"] === "heard",
    "the admin's host still pulling what the owner's host says changed, as the admin's own write turned nothing off");
  await fay.logs.setPeer(ws, fay.device, "inactive");
  await fay.logs.setPeer(ws, fay.device, null);

  const core = new ConsoleCore({ logs: fay.logs, name: "test", address: () => fay.address(), ping: (address, timeoutMs) => fay.logs.ping(address, timeoutMs), sync: () => fay.logs.sync() });
  const rows = (await core.networks())[0]!.devices.filter(device => device.device === fay.device);
  assert.deepEqual(rows.map(row => [row.person, row.holder, row.changeable, row.shared?.length]).sort(), [[ada.person, fay.person, false, 2], [fay.person, fay.person, true, 2]].sort(),
    "the network lists who lists it, whose it is taken as, and turns it off only as its holder's");
  assert.ok(!(await core.networks())[0]!.hosts.some(item => item.device === fay.device && item.person === ada.person), "and doesn't list it as the admin's host");

  const spare = await newDeviceKey();
  const spareSigner = keySigner(spare.publicKey, await signingKey(spare.secret));
  await ada.logs.store.sign(signerOf(ada), "user", { log: ada.person }, { type: "enrol", device: spare.publicKey, kind: "host", name: "Spare" });
  await gus.logs.store.sign(signerOf(gus), "user", { log: gus.person }, { type: "enrol", device: spare.publicKey, kind: "host", name: "Spare" });
  const fetched = async (signed: [boolean, boolean]) => {
    await fay.logs.pull(ada.address(), [ada.person]);
    await fay.logs.pull(gus.address(), [gus.person]);
    await until(() => fay.logs.deviceListings(ws, spare.publicKey), listed => listed.length === 2
      && listed.find(item => item.person === ada.person)?.signed === signed[0] && listed.find(item => item.person === gus.person)?.signed === signed[1], "the owner's host fetching both logs");
  };
  const tie = (signed: [boolean, boolean]) => (error: unknown) => error instanceof MeshError && error.status === 409
    && error.message === sharedDevice([{ person: ada.person, signed: signed[0], name: "Ada" }, { person: gus.person, signed: signed[1], name: "Gus" }].sort((left, right) => (left.person < right.person ? -1 : 1)))
    && error.message.includes(ada.person) && error.message.includes(gus.person) && error.message.endsWith(SHARED_DEVICE);
  await fetched([false, false]);
  assert.equal(await fay.logs.deviceOwner(ws, spare.publicKey), undefined, "a key two members list and that signed in neither log is nobody's");
  await assert.rejects(fay.logs.setPeer(ws, spare.publicKey, "inactive"), tie([false, false]), "and the refusal names both, and that it signed for neither");
  const tied = (await core.networks())[0]!.devices.filter(device => device.device === spare.publicKey);
  assert.deepEqual(tied.map(row => [row.holder, row.changeable, row.shared?.map(item => item.signed)]), [[undefined, false, [false, false]], [undefined, false, [false, false]]]);

  await ada.logs.store.sign(spareSigner, "user", { log: ada.person }, { type: "address" });
  await fetched([true, false]);
  assert.equal(await fay.logs.deviceOwner(ws, spare.publicKey), ada.person, "once the key signs in one of their logs, it is that member's");
  await gus.logs.store.sign(spareSigner, "user", { log: gus.person }, { type: "address" });
  await fetched([true, true]);
  assert.equal(await fay.logs.deviceOwner(ws, spare.publicKey), undefined, "and once it signed in both, nobody's again");
  await assert.rejects(fay.logs.setPeer(ws, spare.publicKey, "inactive"), tie([true, true]), "the refusal says it signed for both");

  assert.equal(await fay.logs.deviceOwner(ws, gus.device), gus.person, "a device one log lists is still its person's");
  await fay.logs.setPeer(ws, gus.device, "inactive");
});

test("removing a member who listed someone else's key releases it, and every place that asks whose a key is answers alike", bounded, async t => {
  const [fay, ada, gus] = await Promise.all([host(t, "Fay"), host(t, "Ada"), host(t, "Gus")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, ada, ws, "admin");
  await joined(fay, gus, ws, "member");
  const spare = (await newDeviceKey()).publicKey;
  await ada.logs.store.sign(signerOf(ada), "user", { log: ada.person }, { type: "enrol", device: spare, kind: "host", name: "Spare" });
  await gus.logs.store.sign(signerOf(gus), "user", { log: gus.person }, { type: "enrol", device: spare, kind: "host", name: "Spare" });
  await fay.logs.pull(ada.address(), [ada.person]);
  await fay.logs.pull(gus.address(), [gus.person]);
  await until(() => fay.logs.deviceListings(ws, spare), listed => listed.length === 2, "the owner's host fetching both logs");

  const user = (person: string) => fay.logs.store.user(person);
  const core = new ConsoleCore({ logs: fay.logs, name: "test", address: () => fay.address(), ping: (address, timeoutMs) => fay.logs.ping(address, timeoutMs), sync: () => fay.logs.sync() });
  const answers = async () => {
    const state = (await fay.logs.store.workspace(ws))!;
    const network = (await core.networks())[0]!;
    const reads = await fay.logs.answer({ type: "kept" }, spare).then(answer => answer.type === "kept" && answer.logs.includes(ws), () => false);
    return {
      holder: {
        resolver: (await workspaceKey(state, user, spare)).holder,
        deviceOwner: await fay.logs.deviceOwner(ws, spare),
        hostOf: await workspaceHostOf(state, user, spare),
        consoleRow: network.devices.find(row => row.device === spare && row.changeable)?.person,
        consoleHost: network.hosts.find(item => item.device === spare)?.person,
      },
      off: {
        resolver: (await workspaceKey(state, user, spare)).off,
        deviceOff: await fay.logs.deviceOff(state, fay.person, spare),
        readers: !reads,
        relayVouch: !(await peerDevices(fay.logs)).has(spare),
      },
    };
  };
  const agree = async (holder: string | undefined, off: boolean, what: string) => {
    const found = await answers();
    assert.deepEqual(found, {
      holder: { resolver: holder, deviceOwner: holder, hostOf: holder, consoleRow: holder, consoleHost: holder },
      off: { resolver: off, deviceOff: off, readers: off, relayVouch: off },
    }, what);
  };

  await agree(undefined, false, "a key two members list and that signed in neither log is nobody's, everywhere");
  await assert.rejects(fay.logs.setPeer(ws, spare, "inactive"), refused(409), "so it isn't turned off");

  await fay.logs.setRole(ws, gus.person, "none");
  const removed = (await fay.logs.store.workspace(ws))!;
  assert.ok(!removed.roles[gus.person] && removed.grants[gus.person], "the removed member keeps a grant to the log up to the removal");
  assert.ok((await fay.logs.store.user(gus.person))?.devices.some(device => device.key === spare), "and the owner's host still keeps their log, which still lists the key");
  assert.deepEqual(await fay.logs.deviceListings(ws, spare), [{ person: ada.person, signed: false }], "but only a current member's listing counts");
  await agree(ada.person, false, "so removing the member who listed it releases the key to the one left, everywhere");

  await fay.logs.setPeer(ws, spare, "inactive");
  await agree(ada.person, true, "and it is turned off as hers, everywhere");
  await fay.logs.setPeer(ws, spare, null);
  await agree(ada.person, false, "and on again");
});

test("a host's networks, as the app and the server's console read them, and the changes its command channel signs", bounded, async t => {
  const [fay, gus] = await Promise.all([host(t, "Fay"), host(t, "Gus")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, gus, ws, "member");
  const core = (mesh: HostMesh) => new ConsoleCore({ logs: mesh.logs, name: "test", address: () => mesh.address(), ping: (address, timeoutMs) => mesh.logs.ping(address, timeoutMs), sync: () => mesh.logs.sync() });
  const manage = (mesh: HostMesh, action: unknown) => runMeshCommand(mesh.logs, { type: "console", action: action as never }, mesh.sessions);

  const network = (await core(fay).networks())[0]!;
  assert.deepEqual([network.id, network.manages, network.joinRequests], [ws, true, false]);
  assert.deepEqual(network.devices.map(device => [device.name, device.changeable, device.state]), [["Fay", true, undefined], ["Gus", true, undefined]]);

  assert.ok("reached" in (await manage(fay, { action: "peer", workspace: ws, device: gus.device, state: "deleted" }) as object));
  assert.equal((await core(fay).networks())[0]!.devices.find(device => device.device === gus.device)?.state, "deleted");
  const invited = await manage(fay, { action: "invite", workspace: ws, role: "viewer" }) as { code?: string };
  assert.equal(decodeMeshCode(invited.code)?.kind, "join");
  await manage(fay, { action: "join-requests", workspace: ws, on: true });
  const linked = await manage(fay, { action: "link", workspace: ws }) as { link?: string };
  assert.equal(decodeNetworkLink(linked.link)?.workspace, ws);
  assert.equal((await core(fay).networks())[0]!.joinRequests, true);
  const requests = await manage(fay, { action: "requests", workspace: ws }) as { requests: unknown[]; workspace: string };
  assert.deepEqual([requests.workspace, requests.requests], [ws, []]);

  const theirs = (await core(gus).networks())[0];
  assert.equal(theirs?.manages, false, "a member sees the network read-only");
  assert.ok(theirs?.devices.every(device => !device.changeable));
  await assert.rejects(manage(gus, { action: "peer", workspace: ws, device: fay.device, state: "inactive" }), refused(403));
  await assert.rejects(manage(fay, { action: "peer", workspace: ws, device: "nope", state: "inactive" }), refused(400));
  await assert.rejects(runMeshCommand(fay.logs, { type: "join-ask", link: "mesh-network1.nothing" }), refused(400));
  await assert.rejects(runMeshCommand(fay.logs, { type: "manage" } as never), (error: unknown) => error instanceof MeshError && error.status === 400 && /doesn't know the command "manage"/.test(error.message),
    "a command the host doesn't know is refused, not taken for a sync");
});

test("the server's console turns devices off and answers requests, as its person", bounded, async t => {
  const [fay, gus] = await Promise.all([host(t, "Fay"), host(t, "Gus")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, gus, ws, "member");
  const opened = await MeshConsole.open({ directory: await temporary(t), name: "Console", transport: irohTransport(), relays: "none", bind: "127.0.0.1:0", background: false, probeTimeoutMs: 2_000, syncWaitMs: 2_000 });
  t.after(() => opened.close());
  await opened.enrol(await fay.logs.enrolCode());
  await until(() => opened.refresh(), found => found.enabled && found.networks[0]?.devices.some(device => device.device === gus.device) === true, "the console fetching the workspace");
  const answer = await opened.act({ action: "peer", workspace: ws, device: gus.device, state: "inactive" });
  assert.ok("overview" in answer && answer.overview.enabled);
  assert.equal(answer.overview.networks[0]!.devices.find(device => device.device === gus.device)?.state, "inactive");
  await until(() => fay.logs.store.workspace(ws), state => peerState(state, gus.person, gus.device) === "inactive", "the owner's host hearing it from the console");
  assert.equal(await opened.relayAdmits(gus.device), false, "a relay the console answers for doesn't carry it for that workspace");
});

test("the app shows a workspace as a network, turns a device off in it, answers requests to join, and asks to join by a link", bounded, async t => {
  const [fay, gus, hal] = await Promise.all([host(t, "Fay"), host(t, "Gus"), host(t, "Hal")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, gus, ws, "member");
  const open = async (name: string) => {
    const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name, relays: "none", bind: "127.0.0.1:0", background: false });
    t.after(() => client.close());
    return { client, ...createMeshDoor({ client, askMs: 1_500 }) };
  };
  const [phone, ian] = await Promise.all([open("Fay's phone"), open("Ian's phone")]);
  await phone.client.enrol(await fay.logs.enrolCode());
  const path = `/api/workspaces/${ws}/network`;
  const shown = await until(() => phone.api<{ network: ConsoleNetwork }>(path), found => found.network.devices.some(device => device.device === gus.device), "the app fetching the member's log");
  assert.deepEqual([shown.network.id, shown.network.manages, shown.network.joinRequests], [ws, true, false]);

  await phone.api(`${path}/devices/${gus.device}`, { method: "PUT", body: { state: "inactive" } });
  await until(() => fay.logs.store.workspace(ws), state => peerState(state, gus.person, gus.device) === "inactive", "the owner's host hearing it from the app");
  assert.equal((await phone.api<{ network: ConsoleNetwork }>(path)).network.devices.find(device => device.device === gus.device)?.state, "inactive");
  await assert.rejects(phone.api(`${path}/devices/${gus.device}`, { method: "PUT", body: { state: "asleep" } }), (error: unknown) => error instanceof ApiError && error.status === 400);

  await phone.api(`${path}/requests`, { method: "PUT", body: { on: true } });
  await until(() => fay.logs.store.workspace(ws), state => state?.settings[JOIN_REQUESTS_SETTING] === "on", "the owner's host taking requests");
  const { link } = await phone.api<{ link: string }>(`${path}/link`);
  assert.equal(decodeNetworkLink(link)?.hosts[0]?.device, fay.device, "an app's link names its person's hosts, which keep the requests");
  assert.equal((await hal.logs.askToJoin(decodeNetworkLink(link)!)).state, "waiting");
  const ianPerson = (await ian.client.found()).person;
  await ian.client.setName("Ian");
  assert.equal((await ian.api<{ state: string; workspaceId: string }>("/api/workspaces/ask", { method: "POST", body: { link } })).state, "waiting", "an app asks to join too");

  const waiting = await phone.api<{ requests: { person: string; name?: string }[] }>(`${path}/requests`);
  assert.deepEqual(waiting.requests.map(item => [item.person, item.name]).sort(), [[hal.person, "Hal"], [ianPerson, "Ian"]].sort());
  await phone.api(`${path}/requests/${hal.person}`, { method: "POST", body: { role: "member" } });
  await phone.api(`${path}/requests/${ianPerson}`, { method: "DELETE" });
  assert.equal((await until(() => hal.logs.askToJoin(decodeNetworkLink(link)!), answer => answer.state === "admitted", "the admitted host learning it")).role, "member");
  assert.equal((await ian.api<{ state: string }>("/api/workspaces/ask", { method: "POST", body: { link } })).state, "refused");
});

test("the command line turns devices off, takes requests to join, and lets someone in who asked by the link", bounded, async t => {
  const [fay, gus, hal] = await Promise.all([host(t, "Fay"), host(t, "Gus"), host(t, "Hal")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, gus, ws, "member");
  const run = async (directory: string, ...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 30_000);
    return output;
  };
  assert.match(await run(fay.directory, "peers", "Team"), /Gus \(host\), Gus\n/);
  assert.match(await run(fay.directory, "peer", "Team", "Gus", "--off"), /^Turned Gus off in the workspace/);
  assert.match(await run(fay.directory, "peers", "Team"), /Gus \(host\), Gus: turned off here\n/);
  assert.match(await run(fay.directory, "peer", "Team", "Gus", "--on"), /^Turned Gus on in the workspace/);
  await assert.rejects(run(fay.directory, "peer", "Team", "Gus"), /one of --off, --delete or --on/);

  assert.match(await run(fay.directory, "requests", "Team", "--open"), /takes requests to join now/);
  const link = /^(mesh-network1\.[A-Za-z0-9_-]+)\n/.exec(await run(fay.directory, "link", "Team"))?.[1];
  assert.ok(link);
  let said = "";
  const asking = meshMain(["join", link, "--state-dir", hal.directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { said += text; }, 60_000);
  await until(() => Promise.resolve(said), text => text.includes("Asked to join"), "the request");
  const listed = await until(() => run(fay.directory, "requests", "Team"), text => text.includes(hal.person), "the request listed");
  assert.match(listed, new RegExp(`^"Hal" \\(a name they chose, not verified\\), asked \\S+ from device ${hal.device}\n  ${hal.person}\n`), "the name the asker chose is marked as theirs, beside their device's key and their ID");
  assert.match(await run(fay.directory, "admit", "Team", hal.person, "--role", "viewer"), /Admitted them as viewer/);
  await asking;
  assert.match(said, new RegExp(`You joined workspace ${ws} as viewer`));
});

test("requests to join, their answers and a network's link are parsed strictly, and so are the console's actions", () => {
  const person = id("p");
  const workspace = id("w");
  const device = Buffer.alloc(32, 5).toString("base64url");
  const address = { device, relay: "https://relay.example.com" };
  assert.deepEqual(parseMeshRequest({ type: "join-ask", workspace, person, address }), { type: "join-ask", workspace, person, address });
  assert.equal(parseMeshRequest({ type: "join-ask", workspace, person }), null);
  assert.deepEqual(parseMeshRequest({ type: "join-asks", workspace }), { type: "join-asks", workspace });
  assert.equal(parseMeshRequest({ type: "join-refuse", workspace }), null);
  assert.deepEqual(parseMeshResponse({ type: "join-asked", workspace, state: "admitted", role: "member" }), { type: "join-asked", workspace, state: "admitted", role: "member" });
  assert.equal(parseMeshResponse({ type: "join-asked", workspace, state: "waiting", role: "member" }), null, "a role goes with admitted only");
  assert.deepEqual(parseMeshResponse({ type: "join-asks", workspace, requests: [{ person, device, at: "2026-12-01T00:00:00.000Z", name: "Hal" }] }),
    { type: "join-asks", workspace, requests: [{ person, device, at: "2026-12-01T00:00:00.000Z", name: "Hal" }] });
  assert.equal(parseMeshResponse({ type: "join-asks", workspace, requests: [{ person, device }] }), null);
  const link = encodeNetworkLink({ workspace, hosts: [address] });
  assert.match(link, /^mesh-network1\./);
  assert.deepEqual(decodeNetworkLink(link), { workspace, hosts: [address] });
  assert.equal(decodeNetworkLink("mesh-join1.abc"), null);
  assert.throws(() => encodeNetworkLink({ workspace, hosts: [] }));
  assert.deepEqual(parseConsoleAction({ action: "peer", workspace, device, state: null }), { action: "peer", workspace, device, state: null });
  assert.equal(parseConsoleAction({ action: "peer", workspace, device, state: "asleep" }), null);
  assert.equal(parseConsoleAction({ action: "admit", workspace, member: person, role: "owner" }), null, "nobody is admitted as an owner");
  assert.equal(parseConsoleAction({ action: "invite", workspace, role: "member", extra: true }), null);
  assert.equal(parseConsoleAction({ action: "link" }), null);
  assert.ok(PEER_OFF.length > 0);
  const server = consolePage().js;
  assert.ok(server.includes("\"/api/admin/mesh/act\""));
});
