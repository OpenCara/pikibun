import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { runMeshCommand, type MeshCommand } from "../apps/runner/src/mesh/control.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { startConsole } from "../apps/runner/src/console-cli.js";
import { MeshConsole } from "../apps/server/src/mesh/console.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { decodeMeshCode, decodeNetworkLink, encodeNetworkLink, parseMeshRequest, parseMeshResponse } from "../packages/shared/src/mesh.js";
import { MeshEndpoint, MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { randomBytes } from "node:crypto";
import { JOIN_REQUESTS_SETTING } from "../packages/shared/src/mesh-logs.js";
import { parseConsoleAction } from "../packages/shared/src/mesh-console-core.js";
import type { ConsoleActionAnswer, ConsoleNetwork, ConsoleOverview } from "../packages/shared/src/mesh-console.js";
import { consolePage } from "../packages/shared/src/mesh-console-page.js";
import { outranks, peerEntries, peerOfKey, peerSettingKey, peerState, PEER_OFF } from "../packages/shared/src/mesh-peers.js";
import type { WorkspaceLogState } from "../packages/shared/src/workspace-log.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 120_000 };

setTimeout(() => { process.stderr.write("tests/mesh-networks.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-networks.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-networks-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

async function host(t: TestContext, name: string): Promise<HostMesh & { directory: string }> {
  const where = await temporary(t);
  const mesh = await HostMesh.start(where, { ...loopback, name });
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

test("a host's console shows its person's networks and changes them through the running host", bounded, async t => {
  const [fay, gus] = await Promise.all([host(t, "Fay"), host(t, "Gus")]);
  const ws = await fay.logs.foundWorkspace("Team");
  await joined(fay, gus, ws, "member");
  const consoleOf = (mesh: HostMesh, command: Partial<Extract<MeshCommand, { type: "console" }>> = {}) => runMeshCommand(mesh.logs, { type: "console", ...command }, mesh.sessions);

  const overview = await consoleOf(fay) as Extract<ConsoleOverview, { enabled: true }>;
  assert.deepEqual([overview.enabled, overview.host, overview.console.person, overview.console.name], [true, true, fay.person, "Fay"]);
  const network = overview.networks[0]!;
  assert.deepEqual([network.id, network.manages, network.joinRequests], [ws, true, false]);
  assert.deepEqual(network.devices.map(device => [device.name, device.changeable, device.state]), [["Fay", true, undefined], ["Gus", true, undefined]]);

  const turned = await consoleOf(fay, { action: { action: "peer", workspace: ws, device: gus.device, state: "deleted" } }) as Extract<ConsoleActionAnswer, { overview: unknown }>;
  const after = turned.overview as Extract<ConsoleOverview, { enabled: true }>;
  assert.equal(after.networks[0]!.devices.find(device => device.device === gus.device)?.state, "deleted");
  const invited = await consoleOf(fay, { action: { action: "invite", workspace: ws, role: "viewer" } }) as { code?: string };
  assert.equal(decodeMeshCode(invited.code)?.kind, "join");
  await consoleOf(fay, { action: { action: "join-requests", workspace: ws, on: true } });
  const linked = await consoleOf(fay, { action: { action: "link", workspace: ws } }) as { link?: string; overview: Extract<ConsoleOverview, { enabled: true }> };
  assert.equal(decodeNetworkLink(linked.link)?.workspace, ws);
  assert.equal(linked.overview.networks[0]!.joinRequests, true);
  const requests = await consoleOf(fay, { action: { action: "requests", workspace: ws } }) as { requests: unknown[]; workspace: string };
  assert.deepEqual([requests.workspace, requests.requests], [ws, []]);

  await until(() => gus.logs.store.workspace(ws), state => state?.settings[JOIN_REQUESTS_SETTING] === "on", "the member hearing of it", 100).catch(() => undefined);
  const theirs = await consoleOf(gus) as Extract<ConsoleOverview, { enabled: true }>;
  assert.equal(theirs.networks[0]?.manages, false, "a member's console shows the network read-only");
  assert.ok(theirs.networks[0]?.devices.every(device => !device.changeable));
  await assert.rejects(consoleOf(gus, { action: { action: "peer", workspace: ws, device: fay.device, state: "inactive" } }), refused(403));
  await assert.rejects(consoleOf(fay, { action: { action: "peer", workspace: ws, device: "nope", state: "inactive" } as never }), refused(400));
  await assert.rejects(runMeshCommand(fay.logs, { type: "join-ask", link: "mesh-network1.nothing" }), refused(400));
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
  assert.match(listed, /^Hal, asked /);
  assert.match(await run(fay.directory, "admit", "Team", hal.person, "--role", "viewer"), /Admitted them as viewer/);
  await asking;
  assert.match(said, new RegExp(`You joined workspace ${ws} as viewer`));
});

test("the console on a host serves its page on 127.0.0.1, answers only with its token, and passes the host's refusals on", async t => {
  const directory = await temporary(t);
  const asked: MeshCommand[] = [];
  const started = await startConsole(directory, {
    token: "a".repeat(32),
    ask: command => {
      asked.push(command);
      if (command.type === "console" && command.action) return Promise.reject(new MeshError(403, "Only an owner does that"));
      return Promise.resolve({ enabled: true, host: true });
    },
  });
  t.after(() => started.close());
  assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+\/console#token=a{32}$/);
  const base = `http://127.0.0.1:${started.port}`;
  const page = await fetch(`${base}/console`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  const script = await (await fetch(`${base}/console/console.js`)).text();
  for (const path of ["/api/console", "/api/console/sync", "/api/console/act"]) assert.ok(script.includes(`"${path}"`), path);
  assert.doesNotMatch(script, /\/api\/admin\/mesh/, "the host's console has no server's routes");
  assert.doesNotThrow(() => new Function(script));
  assert.equal((await fetch(`${base}/api/console`)).status, 401, "nothing without the token");
  assert.equal((await fetch(`${base}/api/console`, { headers: { Authorization: "Bearer wrong" } })).status, 401);
  const auth = { Authorization: `Bearer ${"a".repeat(32)}` };
  assert.deepEqual(await (await fetch(`${base}/api/console`, { headers: auth })).json(), { enabled: true, host: true });
  assert.equal((await fetch(`${base}/api/console/sync`, { method: "POST", headers: auth })).status, 200);
  const act = await fetch(`${base}/api/console/act`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ action: "link", workspace: id("w") }) });
  assert.deepEqual([act.status, await act.json()], [403, { error: "Only an owner does that" }]);
  const foreign = await fetch(`${base}/api/console/act`, { method: "POST", headers: { ...auth, Origin: "https://evil.example" }, body: "{}" });
  assert.equal(foreign.status, 403, "a page of another origin is refused");
  assert.deepEqual(asked, [{ type: "console" }, { type: "console", refresh: true }, { type: "console", action: { action: "link", workspace: id("w") } }]);
  const rebound = await new Promise<number>((resolve, reject) => {
    const sent = httpRequest({ host: "127.0.0.1", port: started.port, path: "/api/console", headers: { Host: "evil.example", ...auth } }, response => { response.resume(); resolve(response.statusCode ?? 0); });
    sent.on("error", reject);
    sent.end();
  });
  assert.equal(rebound, 421, "a name that only points at this computer is refused");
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
  const server = consolePage("server").js;
  assert.ok(server.includes("\"/api/admin/mesh/act\""));
});
