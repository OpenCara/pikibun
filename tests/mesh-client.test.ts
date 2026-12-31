import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runMeshCommand } from "../apps/runner/src/mesh/control.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { RunnerRuntime } from "../apps/runner/src/mesh/runtime.js";
import { FileKeep, FileLogStorage } from "../apps/runner/src/mesh/storage.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { MeshClient, type FollowedView, type MeshClientOptions } from "../packages/client/src/mesh-client.js";
import { decodeMeshCode, encodeMeshAddress, type MeshModel } from "../packages/shared/src/mesh.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { keyProver, keySigner, newBrowserKey, publicKeyOfSecret, recoverySigner, secretSigner, signingKey, webKeys, type MeshKeys } from "../packages/shared/src/mesh-keys.js";
import { MemoryKeep, MemoryLogStorage, memoryStorage, type MeshStorage } from "../packages/shared/src/mesh-storage.js";
import { toolGroupKey } from "../packages/shared/src/mesh-sessions.js";
import { LogStore } from "../packages/shared/src/mesh-log-store.js";
import type { SessionView } from "../packages/shared/src/types.js";
import { USER_RULES } from "../packages/shared/src/user-log.js";
import { WORKSPACE_RULES } from "../packages/shared/src/workspace-log.js";
import { keepContract, keepRaces, logStorageContract } from "./helpers/mesh-storage-contract.js";
import { bash, git } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const bounded = { timeout: 120_000 };
const sessions = { timeout: 180_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };

setTimeout(() => { process.stderr.write("tests/mesh-client.test.ts: still running after 420s\n"); process.exit(1); }, 420_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-client.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-client-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, options: { serves?: boolean; enrol?: string; directory?: string } = {}): Promise<Host> {
  const directory = options.directory ?? await realpath(await mkdtemp(join(tmpdir(), "mesh-client-host-")));
  await chmod(directory, 0o700);
  const remove = () => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const mesh = await HostMesh.start(directory, {
    ...loopback, syncMs: 3_600_000, name, ...(options.enrol ? { enrol: options.enrol } : {}),
    ...(options.serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, unsandboxed: true },
      }, authority),
    } : {}),
  }).catch(async (error: unknown) => {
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
  return Object.assign(mesh, { directory });
}

async function app(t: TestContext, name: string, storage: MeshStorage = memoryStorage(), extra: Partial<MeshClientOptions> = {}): Promise<MeshClient> {
  const client = await MeshClient.open({ transport: irohTransport(), storage, name, ...loopback, background: false, ...extra });
  t.after(() => client.close());
  return client;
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

function texts(view: SessionView): string {
  return view.entries.map(entry => entry.text).join("\n");
}

test("an app makes its key, is nobody's until a code from a host enrols it, and then keeps its person's log and their workspaces", bounded, async t => {
  const laptop = await host(t, "Laptop");
  await laptop.logs.set("name", "Fay");
  const ws = await laptop.logs.foundWorkspace("Team");
  const storage = memoryStorage();
  const phone = await app(t, "Fay's phone", storage);

  const kept = JSON.parse((await storage.keep.read("device.json"))!) as Record<string, string>;
  assert.deepEqual(Object.keys(kept).sort(), ["createdAt", "publicKey", "secret", "version"]);
  assert.equal(kept.publicKey, phone.device, "the key it made is the key of its endpoint");
  assert.equal(phone.address().device, phone.device);
  assert.equal(await phone.identity(), undefined, "it is nobody's device until it is enrolled");
  await assert.rejects(phone.workspaces(), refused(409, /nobody's yet/));
  await assert.rejects(phone.foundWorkspace("Mine"), refused(409, /nobody's yet/));
  assert.deepEqual(await phone.sync(), { peers: 0, reached: 0, added: 0 });
  assert.deepEqual((await storage.logs.logs()), [], "and it founds no person by itself");
  await assert.rejects(phone.enrol("mesh-enrol1.nothing"), refused(400, /enrols a device/));
  await assert.rejects(phone.enrol(await laptop.logs.inviteCode(ws, "member")), refused(400, /enrols a device/), "an invitation isn't an enrolment");

  let changes = 0;
  phone.onChange(() => { changes++; });
  const code = await laptop.logs.enrolCode();
  assert.equal(await phone.enrol(code), laptop.person);
  assert.ok(changes > 0, "its screens are told that what it keeps changed");
  assert.deepEqual((await laptop.logs.me()).state.devices.map(device => [device.key, device.kind, device.name]), [[laptop.device, "host", "Laptop"], [phone.device, "app", "Fay's phone"]]);
  const identity = await phone.identity();
  assert.deepEqual([identity?.person, identity?.name, identity?.device, identity?.enrolled, identity?.recovery, identity?.recoverySaved], [laptop.person, "Fay", phone.device, true, true, false],
    "the recovery code stays with the device that made the person");
  assert.deepEqual(identity?.devices.map(device => [device.key, device.kind, device.you]), [[laptop.device, "host", false], [phone.device, "app", true]]);
  assert.deepEqual((await phone.workspaces()).map(item => [item.id, item.name, item.role]), [[ws, "Team", "owner"]], "it was given its person's workspaces as it was enrolled");
  assert.deepEqual((await phone.members(ws)).map(member => [member.person, member.role, member.name, member.you, member.devices]), [[laptop.person, "owner", "Fay", true, 2]]);
  assert.deepEqual((await laptop.logs.me()).state.devices.map(device => device.address?.device), [laptop.device, undefined], "only the host signs where it is reached: an app signs no address");
  assert.deepEqual([...new Set((await phone.logs.store.entries(laptop.person)).filter(entry => entry.operation.action.type === "address").map(entry => entry.operation.device))], [laptop.device],
    "and puts none in the log");

  const other = await app(t, "Someone's phone");
  await assert.rejects(other.enrol(code), refused(403, /used already/), "a code works once");
  assert.equal(await other.identity(), undefined);

  const before = changes;
  await laptop.logs.rename(ws, "Renamed");
  await until(() => phone.workspaces(), found => found[0]?.name === "Renamed", "a host's change reaching the app as it is made");
  await until(() => Promise.resolve(changes), count => count > before, "the app's screens being told, once it has fetched all that changed");
  await phone.rename(ws, "From the phone");
  await until(() => laptop.logs.workspaces(), found => found[0]?.name === "From the phone", "what the app signs reaching the host: a person's devices act as one member");
  await phone.setName("Fay B.");
  await until(async () => (await laptop.logs.me()).state.settings.name, name => name === "Fay B.", "the name the app gave its person");

  await phone.close();
  const again = await app(t, "Fay's phone", storage);
  assert.equal(again.device, phone.device, "the key outlives the app");
  assert.equal((await again.identity())?.person, laptop.person);
  assert.deepEqual((await again.workspaces()).map(item => [item.id, item.name]), [[ws, "From the phone"]], "and so does what it keeps");
  await laptop.logs.rename(ws, "While it was away");
  await delay(300);
  assert.equal((await again.workspaces())[0]?.name, "From the phone", "a host tells nobody who isn't connected to it, and dials no app");
  assert.deepEqual(await again.attending(), []);
  assert.ok((await again.sync()).reached >= 1);
  assert.equal((await again.workspaces())[0]?.name, "While it was away");
  assert.deepEqual(await again.attending(), [laptop.device], "it keeps the connection its sync opened");
  await laptop.logs.rename(ws, "Told as it was made");
  await until(() => again.workspaces(), found => found[0]?.name === "Told as it was made", "the host telling the app that is connected to it");

  const told = await laptop.logs.removeDevice(again.device);
  assert.deepEqual(told, { peers: 1, reached: 1 }, "a removal is told to the removed app while it is connected");
  const removed = await until(() => again.identity(), found => found?.enrolled === false, "the app hearing that its person removed it");
  assert.deepEqual(removed?.devices.map(device => device.key), [laptop.device]);
  await assert.rejects(again.rename(ws, "Taken"), refused(403));
});

const addressOf = async (client: MeshClient, device: string) => (await client.identity())?.devices.find(item => item.key === device)?.address;
const listed = (client: MeshClient, workspace: string, device: string) => until(() => client.sessions(workspace, { timeoutMs: 5_000 }),
  hosts => hosts.some(item => item.host.device === device && item.state === "listed"), "the app listing the host's sessions, which is what shows it online");

test("a host enrolled by an app's code tells the app where it is reached, and keeps its person's workspaces, so the app finds it online", sessions, async t => {
  const phone = await app(t, "Fay's phone");
  const { person } = await phone.found();
  const ws = await phone.foundWorkspace("Team");

  const laptop = await host(t, "Laptop", { serves: true });
  assert.deepEqual(await runMeshCommand(laptop.logs, { type: "join", code: await phone.enrolCode() }), { person, introduced: true },
    "pikibun mesh join through a running host answers once the app holds the address the host signed: an app has none of its own in the log, so nothing else would tell it");
  assert.equal((await addressOf(phone, laptop.device))?.device, laptop.device);
  assert.deepEqual((await laptop.logs.workspaces()).map(item => item.id), [ws], "the host is given its person's workspaces as it is enrolled");
  await listed(phone, ws, laptop.device);

  const desk = await host(t, "Desk", { serves: true, enrol: await phone.enrolCode() });
  assert.deepEqual((await desk.logs.workspaces()).map(item => item.id), [ws], "a host started with the app's code, as the desktop app's Local hosts start, is given the workspaces too");
  await until(() => addressOf(phone, desk.device), address => address?.device === desk.device, "the app taking the address of a host that refused its requests while it was starting");
  await listed(phone, ws, desk.device);
});

test("a host that pikibun mesh join enrolled with no host running tells the app the address it is reached at when it starts later, with no other host to pass it on", sessions, async t => {
  const phone = await app(t, "Fay's phone");
  const { person } = await phone.found();
  const ws = await phone.foundWorkspace("Team");
  const directory = await temporary(t);
  let said = "";
  await meshMain(["join", await phone.enrolCode(), "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { said += text; }, 20_000);
  assert.match(said, new RegExp(`now a device of person ${person}`));
  assert.doesNotMatch(said, /didn't take the address/);
  const tower = (await phone.identity())!.devices.find(item => item.kind === "host")!;
  assert.ok(tower.address, "pikibun mesh join with no host running stays open until the app took the address, before it closes the host it started");
  const later = await host(t, "Tower", { serves: true, directory });
  assert.equal(later.device, tower.key);
  assert.notDeepEqual(later.address(), tower.address, "started again, it is reached at another port");
  await until(() => addressOf(phone, later.device), address => JSON.stringify(address) === JSON.stringify(later.address()), "the app taking the address the host signed as it started again");
  await listed(phone, ws, later.device);
  await later.close();
  const again = await host(t, "Tower", { serves: true, directory });
  await until(() => addressOf(phone, again.device), address => JSON.stringify(address) === JSON.stringify(again.address()), "and each time it starts");
  await listed(phone, ws, again.device);
});

test("a host that an app enrolled before it told the app its address is shown online once pikibun mesh join runs again with a new code", sessions, async t => {
  const phone = await app(t, "Fay's phone");
  const { person } = await phone.found();
  const ws = await phone.foundWorkspace("Team");
  const laptop = await host(t, "Laptop", { serves: true });
  await laptop.logs.enrolWith(decodeMeshCode(await phone.enrolCode()) as Extract<NonNullable<ReturnType<typeof decodeMeshCode>>, { kind: "enrol" }>);
  await laptop.logs.publish(laptop.address());
  await delay(500);
  assert.equal(await addressOf(phone, laptop.device), undefined, "enrolled as a host was before this was fixed, the app never got its address");

  assert.deepEqual(await runMeshCommand(laptop.logs, { type: "join", code: await phone.enrolCode() }), { person, introduced: true }, "joining the same person again enrols nothing");
  assert.equal((await laptop.logs.me()).state.devices.filter(device => device.key === laptop.device).length, 1);
  assert.equal((await addressOf(phone, laptop.device))?.device, laptop.device);
  await listed(phone, ws, laptop.device);
});

test("an app founds a person and a workspace, admits a host's person by a code it answers itself, changes their role, and comes back by its recovery code", bounded, async t => {
  const directory = await temporary(t);
  const storage: MeshStorage = { logs: new FileLogStorage(join(directory, "logs")), keep: new FileKeep(directory) };
  const [tablet, bo, cy] = await Promise.all([app(t, "Tablet", storage), host(t, "Bo's host"), host(t, "Cy's host")]);
  await bo.logs.set("name", "Bo");

  const made = await tablet.found();
  assert.match(made.recoveryCode, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.equal(await tablet.recoveryCode(), made.recoveryCode);
  const state = (await tablet.logs.me()).state;
  assert.deepEqual(state.devices.map(device => [device.key, device.kind, device.name]), [[tablet.device, "app", "Tablet"]], "its first device is an app");
  assert.equal((await recoverySigner(made.recoveryCode)).device, state.recovery);
  assert.equal((await tablet.identity())?.recoverySaved, true);
  await assert.rejects(tablet.found(), refused(409, /already/));
  if (process.platform !== "win32") assert.equal((await stat(join(directory, "device.json"))).mode & 0o777, 0o600);
  await tablet.setName("Ana");

  const ws = await tablet.foundWorkspace("Studio");
  assert.equal((await stat(join(directory, "logs", ws, `${ws}.json`))).isFile(), true, "an operation a file, where the storage is a directory");
  await assert.rejects(tablet.invite(ws, "owner"), refused(400));
  const code = await tablet.invite(ws, "collaborator");
  assert.equal(await tablet.codeOpen(code), true);
  const invitation = decodeMeshCode(code);
  assert.ok(invitation?.kind === "join" && invitation.address.device === tablet.device);
  assert.deepEqual(await bo.logs.join(invitation), { workspace: ws, role: "collaborator" }, "a host joins by a code an app showed, and the app answers for it");
  assert.equal(await tablet.codeOpen(code), false);
  await assert.rejects(cy.logs.join(invitation), refused(403), "an invitation works once");
  assert.deepEqual((await tablet.members(ws)).map(member => [member.person, member.role, member.name, member.you]), [[made.person, "owner", "Ana", true], [bo.person, "collaborator", "Bo", false]]);
  assert.deepEqual((await bo.logs.members(ws)).map(member => [member.role, member.name]), [["owner", "Ana"], ["collaborator", "Bo"]]);

  assert.deepEqual(await tablet.setRole(ws, bo.person, "admin"), { peers: 1, reached: 1 });
  await until(() => bo.logs.members(ws), members => members[1]?.role === "admin", "the promotion reaching the host");
  await until(() => bo.logs.audience([ws]), audience => audience.some(address => address.device === tablet.device), "the host counting the app that told it of the workspace among those it tells");
  await bo.logs.rename(ws, "Bo's name for it");
  await until(() => tablet.workspaces(), found => found[0]?.name === "Bo's name for it", "an admin's change reaching the app on the connection between them");
  assert.equal((await tablet.sync()).reached, 1);
  assert.deepEqual(await tablet.attending(), [bo.device]);
  await tablet.setSetting(ws, toolGroupKey("readers"), { name: "Readers", tools: ["read"] });
  assert.deepEqual(await tablet.setting(ws, toolGroupKey("readers")), { name: "Readers", tools: ["read"] });
  await until(async () => (await bo.logs.store.workspace(ws))?.settings[toolGroupKey("readers")], value => value !== undefined, "the setting reaching the host");
  await assert.rejects(tablet.setSetting(ws, "Not.A.Key", 1), refused(400));

  const hosts = await until(() => tablet.hosts(ws), found => found[0]?.address !== undefined, "the member's host signing where it is reached");
  assert.deepEqual(hosts, [{ device: bo.device, name: "Bo's host", person: bo.person, owner: "Bo", address: { device: bo.device, direct: bo.address().direct }, yours: false }],
    "a workspace's hosts are its members' devices that are hosts");
  assert.deepEqual((await tablet.sessions(ws)).map(found => [found.host.device, found.state, found.error?.status]), [[bo.device, "refused", 404]], "a host that serves no sessions says so");
  await assert.rejects(bo.sessions.listAt(tablet.address(), ws), refused(404, /keeps no sessions/), "and an app keeps none to ask for");
  await assert.rejects(cy.endpoint.ask(tablet.address(), { type: "log-ids", log: ws }, "log-ids"), refused(404, /device doesn't keep that log for you/), "an app gives a workspace's log to its members' devices only");
  await assert.rejects(cy.endpoint.ask(tablet.address(), { type: "kept" }, "kept"), refused(403));
  assert.deepEqual((await cy.endpoint.request(tablet.address(), { type: "vote" } as never)).response, { type: "error", status: 404, error: "This device doesn't answer that request" });
  assert.deepEqual(Object.keys((await bo.endpoint.ask(tablet.address(), { type: "logs", logs: [ws, made.person] }, "logs")).summaries).sort(), [ws, made.person].sort());

  const spare = await app(t, "Spare tablet");
  await assert.rejects(spare.recover("0000-0000-0000-0000-0000-0000-0000-0000", made.person, bo.address()), refused(403, /recovery code/));
  await assert.rejects(spare.recover(made.recoveryCode, made.person, "mesh1.nothing"), refused(400));
  assert.equal(await spare.recover(made.recoveryCode, made.person, encodeMeshAddress(bo.address())), made.person, "from the log any host of one of the person's workspaces keeps");
  assert.deepEqual((await spare.identity())?.devices.map(device => [device.name, device.kind, device.you]), [["Tablet", "app", false], ["Spare tablet", "app", true]]);
  await until(() => tablet.identity(), found => found?.devices.length === 2, "the first device hearing of the one its recovery code enrolled");
  assert.deepEqual((await spare.workspaces()).map(item => [item.id, item.role]), [[ws, "owner"]], "and is given the workspaces its person has a role in by the host it recovered from");
  assert.equal((await spare.sync()).reached >= 1, true);
  assert.deepEqual((await spare.identity())?.devices.map(device => device.address), [undefined, undefined]);
  assert.equal(await tablet.forgetRecoveryCode(), true);
  assert.equal(await tablet.recoveryCode(), undefined);
  assert.equal((await tablet.identity())?.recoverySaved, false);

  await tablet.setRole(ws, bo.person, "none");
  await until(() => bo.logs.workspaces(), found => found[0]?.role === undefined, "the removed member's host hearing of it");
  assert.deepEqual(await tablet.hosts(ws), [], "someone removed is no longer among the workspace's hosts");
});

test("an app leaves a host that is turned off in a workspace out of that workspace's hosts and sessions, and has it back when it is turned on again", bounded, async t => {
  const [tablet, bo] = await Promise.all([app(t, "Tablet"), host(t, "Bo's host")]);
  await tablet.found();
  await tablet.setName("Ana");
  const ws = await tablet.foundWorkspace("Studio");
  const other = await tablet.foundWorkspace("Elsewhere");
  for (const id of [ws, other]) {
    const invitation = decodeMeshCode(await tablet.invite(id, "collaborator"));
    assert.ok(invitation?.kind === "join");
    assert.deepEqual(await bo.logs.join(invitation), { workspace: id, role: "collaborator" });
  }
  const listed = async (id: string) => (await tablet.hosts(id)).map(found => found.device);
  await until(() => tablet.hosts(ws), found => found[0]?.address !== undefined, "the member's host signing where it is reached");
  assert.deepEqual(await listed(ws), [bo.device]);
  assert.deepEqual((await tablet.sessions(ws)).map(found => found.host.device), [bo.device]);

  await tablet.setPeer(ws, bo.device, "inactive");
  assert.deepEqual(await listed(ws), [], "a host turned off in the workspace is not among its hosts");
  assert.deepEqual(await tablet.sessions(ws), [], "so the app asks it nothing there");
  assert.deepEqual(await listed(other), [bo.device], "and in the workspaces where it is on, it is still there");
  assert.deepEqual((await tablet.sessions(other)).map(found => found.host.device), [bo.device]);

  await tablet.setPeer(ws, bo.device, "deleted");
  assert.deepEqual(await listed(ws), [], "a host deleted from the workspace is left out as well");

  await tablet.setPeer(ws, bo.device, null);
  assert.deepEqual(await listed(ws), [bo.device], "and turned on again it is among them again");
  assert.deepEqual((await tablet.sessions(ws)).map(found => found.host.device), [bo.device]);
});

test("a browser's key is enrolled for seven days, signs for its person and enrols nothing", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const ws = await laptop.logs.foundWorkspace("Team");
  await assert.rejects(MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name: "Exported", kind: "browser", ...loopback, background: false }), /can't export/);
  await assert.rejects(MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name: "Proving", device: await newBrowserKey(), ...loopback, background: false }), /Only a browser/);
  const key = await newBrowserKey();
  const storage = memoryStorage();
  const tab = await app(t, "Fay's browser", storage, { kind: "browser", device: key });
  assert.equal(tab.device, key.device, "its device is the key that signs");
  assert.notEqual(tab.address().device, key.device, "and its endpoint has a key made for the time it is open");
  assert.equal(await storage.keep.read("device.json"), undefined, "neither of which it keeps");
  await assert.rejects(tab.found(), refused(400, /founds no person/));
  await assert.rejects(tab.enrol(await laptop.logs.enrolCode()), refused(403, /enrols a host or an app, not a browser/), "a code says what it enrols: a page can't make itself a full device, nor a host a browser");
  assert.equal(await tab.identity(), undefined);
  assert.equal(await tab.enrol(await laptop.logs.enrolCode("browser")), laptop.person);
  const enrolled = (await laptop.logs.me()).state.devices.find(device => device.key === tab.device);
  assert.deepEqual([enrolled?.kind, enrolled?.name], ["browser", "Fay's browser"]);
  const days = (Date.parse(enrolled!.until!) - Date.now()) / 86_400_000;
  assert.ok(days > 6.9 && days <= 7, `the host that enrols it says when it ends: ${enrolled?.until}`);
  assert.equal((await tab.identity())?.devices[1]?.until, enrolled?.until);
  await assert.rejects(tab.enrolCode(), refused(400, /enrols no other device/));
  await assert.rejects(tab.invite(ws, "member"), refused(400, /shows no code/));
  await assert.rejects(tab.recover("0000-0000-0000-0000-0000-0000-0000-0000", laptop.person, laptop.address()), refused(400, /recovery code/));
  await tab.rename(ws, "From a browser");
  await until(() => laptop.logs.workspaces(), found => found[0]?.name === "From a browser", "what the browser signs reaching the host, which fetches it on the connection the browser opened");
  assert.deepEqual((await laptop.logs.me()).state.devices.map(device => device.address?.device), [laptop.device, undefined], "a browser signs no address");
  await laptop.logs.rename(ws, "From the host");
  await until(() => tab.workspaces(), found => found[0]?.name === "From the host", "the host telling the browser on that connection");
  await assert.rejects(tab.removeDevice(laptop.device), refused(403), "a browser removes no device");
  const member = (await newBrowserKey()).device;
  await assert.rejects(tab.setRole(ws, member, "admin"), refused(403, /browser's key doesn't make that change/), "from a browser, an owner appoints no admin");
  await assert.rejects(tab.setSetting(ws, "reserved.plan", "mine"), refused(403, /browser's key/));
  await assert.rejects(tab.handOver(ws, laptop.person), refused(400, /hands no workspace over/));
  assert.deepEqual(await tab.setRole(ws, member, "viewer"), { peers: 1, reached: 1 });
  await until(() => laptop.logs.members(ws), members => members.length === 2, "a member a browser added");

  await tab.close();
  const again = await app(t, "Fay's browser", storage, { kind: "browser", device: key });
  assert.notEqual(again.address().device, tab.address().device, "another key at every opening");
  assert.deepEqual((await again.workspaces()).map(item => [item.id, item.name]), [[ws, "From the host"]], "what it kept outlives the page");
  assert.ok((await again.sync()).reached >= 1);
  assert.equal((await again.members(ws)).length, 2);

  const exported = crypto.getRandomValues(new Uint8Array(32));
  const exportable = keyProver(await publicKeyOfSecret(exported), await signingKey(exported));
  const honest = await app(t, "Another browser", memoryStorage(), { kind: "browser", device: exportable });
  await honest.enrol(await laptop.logs.enrolCode("browser"));
  const direct = await app(t, "That key as an endpoint's", memoryStorage(), { secret: exported });
  assert.equal(direct.device, honest.device);
  await assert.rejects(direct.enrol(await laptop.logs.enrolCode("browser")), refused(403, /enrols a browser, and nothing else/), "a code for a browser makes no full device of a key that connects by itself");
  await assert.rejects(direct.endpoint.ask(laptop.address(), { type: "log-ids", log: ws }, "log-ids"), refused(404), "a browser's key that connects without proving it is given no workspace's log");
  await assert.rejects(direct.endpoint.ask(laptop.address(), { type: "kept" }, "kept"), refused(403));
  assert.equal((await honest.endpoint.ask(laptop.address(), { type: "kept" }, "kept")).logs.length, 1, "which the same key is given on a connection that proved it");
  const plain = await app(t, "An app that asks as a browser", memoryStorage());
  const offered = await laptop.logs.enrolCode("browser");
  await assert.rejects(plain.endpoint.ask(laptop.address(), { type: "enrol", secret: decodeMeshCode(offered)!.secret, kind: "browser", name: "Not a browser" }, "enrolled"), refused(403, /proved its key/),
    "and a browser is enrolled only on a connection that proved its key");
  await assert.rejects(plain.enrol(offered), refused(403, /enrols a browser, and nothing else/));
});

test("an app's own key is never worked out through WebCrypto, and a recovery key's only by what the platform supplies", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const refusing: MeshKeys = { publicKey: () => Promise.reject(new Error("This engine works out no public key")) };
  const storage = memoryStorage();
  const phone = await app(t, "Phone", storage, { keys: refusing });
  assert.equal(await phone.enrol(await laptop.logs.enrolCode()), laptop.person);
  await phone.setName("Fay");
  await until(async () => (await laptop.logs.me()).state.settings.name, name => name === "Fay", "what the app signed with a key nothing derived");

  const fresh = await app(t, "Fresh", memoryStorage(), { keys: refusing });
  await assert.rejects(fresh.found(), /works out no public key/);
  assert.equal(await fresh.identity(), undefined, "and nothing is left of a person that couldn't be founded");

  const asked: number[] = [];
  const counting: MeshKeys = { publicKey: secret => { asked.push(secret.length); return webKeys.publicKey(secret); } };
  const [tablet, spare] = await Promise.all([app(t, "Tablet", memoryStorage(), { keys: counting }), app(t, "Spare", memoryStorage(), { keys: refusing })]);
  const made = await tablet.found();
  assert.deepEqual(asked, [32], "the platform is asked once, for the recovery key");
  await spare.enrol(await tablet.enrolCode());
  assert.equal((await tablet.identity())?.devices.length, 2);
  await tablet.removeDevice(spare.device, made.recoveryCode);
  assert.deepEqual([asked.length, (await tablet.identity())?.devices.length], [2, 1], "and again to sign with it");

  const given = crypto.getRandomValues(new Uint8Array(32));
  const keeping = memoryStorage();
  const fixed = await app(t, "Kept elsewhere", keeping, { secret: given, keys: refusing });
  assert.equal(fixed.device, await publicKeyOfSecret(given), "a key the platform keeps itself is the endpoint's");
  assert.equal(await keeping.keep.read("device.json"), undefined);

  await phone.close();
  const kept = JSON.parse((await storage.keep.read("device.json"))!) as Record<string, string>;
  await storage.keep.write("device.json", JSON.stringify({ ...kept, publicKey: tablet.device }));
  await assert.rejects(MeshClient.open({ transport: irohTransport(), storage, name: "Phone", ...loopback, background: false }), /doesn't match its public key/);
  await storage.keep.write("device.json", "not a key");
  await assert.rejects(MeshClient.open({ transport: irohTransport(), storage, name: "Phone", ...loopback, background: false }), /can't be read/);
});

test("an app joins a workspace by a host's code, and leaves it", bounded, async t => {
  const [owner, laptop] = await Promise.all([host(t, "Owner's host"), host(t, "Laptop")]);
  const phone = await app(t, "Phone");
  await phone.enrol(await laptop.logs.enrolCode());
  const ws = await owner.logs.foundWorkspace("Team");
  await assert.rejects(phone.join(await laptop.logs.enrolCode()), refused(400, /invitation/));
  assert.deepEqual(await phone.join(await owner.logs.inviteCode(ws, "member")), { workspace: ws, role: "member" });
  assert.deepEqual((await owner.logs.members(ws)).map(member => [member.person, member.role, member.devices]), [[owner.person, "owner", 1], [laptop.person, "member", 2]]);
  assert.deepEqual((await phone.workspaces()).map(item => [item.id, item.role, item.members]), [[ws, "member", 2]]);
  assert.deepEqual((await phone.hosts(ws)).map(found => [found.device, found.yours]).sort(), [[laptop.device, true], [owner.device, false]].sort());
  await assert.rejects(phone.invite(ws), refused(403), "a member invites nobody");
  await assert.rejects(phone.setRole(ws, owner.person, "none"), refused(403));
  assert.deepEqual(await laptop.logs.workspaces(), [], "nobody dials the app to ask it");
  assert.ok((await phone.sync()).reached >= 2);
  const learned = await until(() => laptop.logs.workspaces(), found => found.length === 1 && found[0]!.role !== undefined,
    "the app telling its person's host, when it syncs, of the workspace that host lacks, and that host keeping the whole of its log");
  assert.deepEqual(learned.map(item => [item.id, item.role]), [[ws, "member"]], "the person's host learns from the app which workspace they joined");

  const left = await phone.leave(ws);
  assert.ok(left.reached >= 1);
  await until(() => owner.logs.members(ws), members => members.length === 1, "the owner's host hearing that they left");
  assert.equal((await phone.workspaces())[0]?.role, undefined);

  await owner.close();
  assert.deepEqual((await phone.sessions(ws, { timeoutMs: 1_500 })).map(found => [found.host.device, found.state, found.sessions]), [[owner.device, "unreachable", []]],
    "a host that isn't there is given up on, and said to be unreachable");
});

test("an app that is open syncs by itself: soon after it is opened, and soon after it joined a workspace", bounded, async t => {
  const [owner, laptop] = await Promise.all([host(t, "Owner's host"), host(t, "Laptop")]);
  const storage = memoryStorage();
  const first = await app(t, "Phone", storage);
  await first.enrol(await laptop.logs.enrolCode());
  await first.close();

  const quiet = await app(t, "Phone", storage);
  await delay(4_000);
  assert.deepEqual(await quiet.attending(), [], "with its own work switched off, an app that nobody tells to sync holds no connection");
  await quiet.close();

  const phone = await app(t, "Phone", storage, { background: true, syncMs: 600_000, attendMs: 600_000 });
  assert.deepEqual(await phone.attending(), []);
  await until(() => phone.attending(), hosts => hosts.length === 1 && hosts[0] === laptop.device, "the app syncing by itself after it was opened, and keeping the connection");
  await laptop.logs.set("name", "Fay");
  await until(() => phone.identity(), found => found?.name === "Fay", "its host telling it of a change, with nobody having asked it to sync");

  const ws = await owner.logs.foundWorkspace("Team");
  await phone.join(await owner.logs.inviteCode(ws, "member"));
  await until(() => laptop.logs.workspaces(), found => found.length === 1 && found[0]!.role === "member", "the app syncing by itself soon after it joined, so that its person's host learns of the workspace");
});

test("an app lists a workspace's hosts and their sessions, starts one, sends it a message and follows its view", sessions, async t => {
  const shared = await host(t, "Shared host", { serves: true });
  const [phone, reader] = await Promise.all([app(t, "Phone"), app(t, "Reader's phone")]);
  await phone.found();
  await phone.setName("Ana");
  await reader.found();
  const ws = await shared.logs.foundWorkspace("Team");
  await phone.join(await shared.logs.inviteCode(ws, "collaborator"));
  await reader.join(await shared.logs.inviteCode(ws, "viewer"));

  const where = async (client: MeshClient) => (await client.sessions(ws)).find(found => found.host.device === shared.device);
  const before = await where(phone);
  assert.deepEqual([before?.host.name, before?.state, before?.workspace, before?.sessions, before?.creates, before?.models], ["Shared host", "listed", ws, [], false, []],
    "a host takes sessions from its own person until it is shared");
  const to = shared.address();
  assert.deepEqual(before?.host.address, to);
  await assert.rejects(phone.start(to, { workspace: ws, title: "Too early", model: faux }), refused(403, /pikibun mesh share/));
  await shared.sessions.share(ws, true);
  await until(() => phone.hosts(ws), hosts => hosts.some(host => host.offer === "accepted"), "the app hearing that the host was offered and accepted");
  const offered = await where(phone);
  assert.deepEqual([offered?.creates, offered?.models], [true, [fauxModel]], "an app takes a host for the workspace's once its own copy of the log says its offer was accepted");

  const made = await phone.start(to, { workspace: ws, title: "From an app", model: faux });
  assert.match(made.id, /^s[0-9a-f]{32}$/, "the app chooses the session's ID, from 128 random bits");
  const plain = ({ activity: _activity, ...session }: typeof made) => session;
  assert.deepEqual({ ...plain(made), id: "", createdAt: "" }, { id: "", workspace: ws, owner: (await phone.identity())!.person, title: "From an app", createdAt: "", model: faux });
  assert.deepEqual(plain(await phone.start(to, { workspace: ws, title: "From an app", model: faux, session: made.id })), plain(made), "asking twice with one ID starts one session");
  assert.deepEqual((await where(phone))?.sessions.map(plain), [plain(made)]);
  assert.deepEqual((await where(reader))?.sessions.map(plain), [plain(made)], "every member's app sees every session of the workspace");
  assert.equal((await where(reader))?.creates, false, "and a viewer's is told it starts none");
  await assert.rejects(reader.start(to, { workspace: ws, title: "A viewer's", model: faux }), refused(403, /viewer/));

  const first = await phone.act(to, made.id, "view", {});
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const sent = await phone.act(to, made.id, "submit", { content: "TEST_WRITE notes.txt\nwritten from an app", requestId: "first" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const follow = async (client: MeshClient, done: (view: SessionView) => boolean, from?: FollowedView) => {
    const stop = new AbortController();
    const giveUp = setTimeout(() => stop.abort(), 60_000);
    let held: FollowedView | undefined;
    let shown = 0;
    try {
      const end = await client.view(to, made.id, followed => {
        held = followed;
        shown++;
        if (done(followed.view)) stop.abort();
      }, { signal: stop.signal, ...(from ? { from } : {}) });
      assert.equal(end.status, 499, `the watch ended by itself: ${end.reason}`);
    } finally {
      clearTimeout(giveUp);
    }
    assert.ok(held && done(held.view), `the view never showed what was waited for: ${held ? texts(held.view).slice(0, 2000) : "no view"}`);
    return { ...held, shown };
  };
  const written = await follow(phone, view => !view.busy && /Deterministic test provider result/.test(texts(view)));
  assert.match(texts(written.view), /TEST_WRITE notes\.txt/);
  assert.equal(await readFile(join(shared.directory, "mesh", "runner", "sessions", made.id, "sandbox", "worktree", "notes.txt"), "utf8"), "written from an app");
  assert.equal(((await phone.act(to, made.id, "files", { path: "notes.txt" })).body as { files: { text?: string } }).files.text, "written from an app");

  const frames: string[] = [];
  const stop = new AbortController();
  const watching = phone.watch(to, { session: made.id, since: written.revision }, frame => { frames.push(frame.type); if (frame.type === "patch") stop.abort(); }, { signal: stop.signal });
  assert.equal((await phone.act(to, made.id, "submit", { content: "TEST_READ notes.txt", requestId: "second" })).status, 200);
  assert.equal((await watching).status, 499);
  assert.ok(!frames.includes("view"), `an app that names the revision it has is sent what changed: ${frames.join(",")}`);
  const read = await follow(phone, view => !view.busy && /Deterministic test provider result:\s+written from an app/.test(texts(view)), written);
  assert.ok(read.view.entries.length > written.view.entries.length);
  const stale = await follow(phone, view => view.entries.length === read.view.entries.length, { view: written.view, revision: "0".repeat(32) });
  assert.deepEqual(stale.view.entries.map(entry => entry.id), read.view.entries.map(entry => entry.id), "a revision the host no longer has is answered with the whole view");
  const refit = follow(phone, view => !view.busy && view.entries.length > read.view.entries.length, { view: { ...read.view, entries: [] }, revision: read.revision });
  await delay(300);
  assert.equal((await phone.act(to, made.id, "submit", { content: "TEST_READ notes.txt", requestId: "third" })).status, 200);
  assert.deepEqual((await refit).view.entries.slice(0, read.view.entries.length).map(entry => entry.id), read.view.entries.map(entry => entry.id),
    "a view that the host's changes don't fit is asked for again, whole");

  assert.equal((await follow(reader, view => view.entries.length > 0)).view.sessionId, made.id, "a viewer's app reads it");
  await assert.rejects(reader.act(to, made.id, "submit", { content: "TEST_IDENTITY", requestId: "viewer" }), refused(403, /\(viewer\)/));
  assert.deepEqual((await phone.act(to, made.id, "grants")).body, { owner: made.owner, grants: [] });

  const ended = reader.view(to, made.id, () => {});
  await delay(300);
  await shared.logs.setRole(ws, (await reader.identity())!.person, "none");
  assert.deepEqual(await ended, { type: "end", status: 404, reason: "This host has no such session for you" }, "a removal ends the watch of whom it removed");
  await assert.rejects(reader.act(to, made.id, "view", {}), refused(404));
});

test("the app's side, and the shared code it stands on, use nothing of Node.js or of a host", bounded, async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const bundled = await build({
    absWorkingDir: root, entryPoints: ["packages/client/src/mesh-client.ts"], bundle: true, platform: "browser", format: "esm", write: false, metafile: true, logLevel: "silent",
  });
  const sources = Object.keys(bundled.metafile.inputs).sort();
  assert.ok(sources.includes("packages/shared/src/mesh-endpoint.ts") && sources.includes("packages/shared/src/mesh-logs.ts") && sources.includes("packages/shared/src/workspace-log.ts"), sources.join(", "));
  assert.deepEqual(sources.filter(source => !/^packages\/(shared|client)\/src\/[a-z-]+\.ts$/.test(source)), [], "nothing of a host, and no package");
  const text = bundled.outputFiles[0]!.text.replace(/"(?:[^"\\\n]|\\.)*"/g, "\"\"");
  for (const absent of [/\bnode:/, /\bprocess\./, /\bBuffer\b/, /\brequire\(/, /withResolvers/, /AbortSignal\.any/]) assert.doesNotMatch(text, absent);
});

test("whoever reads a log while it is being added sees it as it was at some earlier point, and then all of it", bounded, async () => {
  const [ownerKey, memberKey] = [await newBrowserKey(), await newBrowserKey()];
  const source = new LogStore(new MemoryLogStorage());
  const founding = (name: string, nonce: string) => ({ type: "found" as const, kind: "user" as const, rules: USER_RULES, nonce: nonce.repeat(24), device: { kind: "host" as const, name } });
  const owner = await source.sign(ownerKey, "user", {}, founding("Owner", "n"));
  const member = await source.sign(memberKey, "user", {}, founding("Member", "m"));
  const ws = await source.sign(ownerKey, "workspace", { actor: owner.id }, { type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce: "w".repeat(24), name: "Team", founder: owner.id });
  await source.sign(ownerKey, "workspace", { log: ws.id, actor: owner.id }, { type: "role", member: member.id, role: "member" });
  await source.sign(ownerKey, "workspace", { log: ws.id, actor: owner.id }, { type: "name", name: "Renamed" });

  const slow = new MemoryLogStorage();
  const write = slow.write.bind(slow);
  slow.write = async (log, id, text) => {
    await write(log, id, text);
    await delay(120);
  };
  const target = new LogStore(slow);
  await target.add(owner.id, "user", await source.entries(owner.id));
  await target.add(member.id, "user", await source.entries(member.id));
  const adding = target.add(ws.id, "workspace", await source.entries(ws.id));
  const seen = new Set<string>();
  let settled = false;
  void adding.then(() => { settled = true; }, () => { settled = true; });
  while (!settled) {
    const state = await target.workspace(ws.id);
    seen.add(state === undefined ? "nothing" : `${state.name}, ${state.roles[member.id] ?? "no role yet"}, waiting ${state.waiting.length}, refused ${state.refused.length}`);
    await delay(20);
  }
  assert.equal((await adding).added.length, 3);
  const whole = await target.workspace(ws.id);
  assert.deepEqual([whole?.name, whole?.roles[member.id]], ["Renamed", "member"]);
  assert.deepEqual([...seen].filter(state => !["nothing", "Team, no role yet, waiting 0, refused 0", "Team, member, waiting 0, refused 0", "Renamed, member, waiting 0, refused 0"].includes(state)), [],
    "each state on the way is the log with its later operations not there yet: nothing waits and nothing is refused");
  assert.ok(seen.has("Team, no role yet, waiting 0, refused 0"), "a reader does see the log part-way: a workspace it keeps, in which someone has no role yet");
});

test("of several makers of a kept file at once one is told yes, and of several takers one, which is why a code works once", bounded, async t => {
  await keepRaces(new FileKeep(await temporary(t)));
});

test("what a device keeps is the same in memory and in files, and two log stores over one storage see each other's operations", bounded, async t => {
  const directory = await temporary(t);
  await keepContract(new MemoryKeep());
  await keepContract(new FileKeep(directory), false);
  assert.throws(() => new FileKeep("relative"), /absolute path/);
  assert.throws(() => new FileLogStorage("relative"), /absolute path/);

  const secret = crypto.getRandomValues(new Uint8Array(32));
  const signer = await secretSigner(secret);
  assert.deepEqual(await signer.sign(new Uint8Array([1, 2, 3])), await keySigner(signer.device, await signingKey(secret)).sign(new Uint8Array([1, 2, 3])));
  for (const storage of [new MemoryLogStorage(), new FileLogStorage(join(directory, "logs"))]) await logStorageContract(storage);
});
