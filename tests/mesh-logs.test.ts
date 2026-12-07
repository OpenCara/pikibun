import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { savedDeviceKey } from "../apps/runner/src/mesh/device-key.js";
import { HostMesh, meshAnnouncer, RECOVERY_REMINDER } from "../apps/runner/src/mesh/host.js";
import { fileLogStore } from "../apps/runner/src/mesh/storage.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { decodeMeshCode, encodeMeshCode, parseMeshRequest, parseMeshResponse } from "../packages/shared/src/mesh.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { normalRecoveryCode, recoverySigner, signingKey } from "../packages/shared/src/mesh-keys.js";
import { signOperation } from "../packages/shared/src/mesh-log.js";
import { parseWorkspaceExport } from "../packages/shared/src/workspace-export.js";
import { workspaceLog, type WorkspaceAction } from "../packages/shared/src/workspace-log.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 90_000 };

setTimeout(() => { process.stderr.write("tests/mesh-logs.test.ts: still running after 240s\n"); process.exit(1); }, 240_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-logs.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-logs-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function host(t: TestContext, name: string, directory?: string): Promise<HostMesh & { directory: string }> {
  const where = directory ?? await temporary(t);
  const mesh = await HostMesh.start(where, { ...loopback, name });
  t.after(() => mesh.close());
  return Object.assign(mesh, { directory: where });
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const refused = (status: number) => (error: unknown) => error instanceof MeshError && error.status === status;

test("a host makes its person the first time it starts, with a recovery code beside its key", bounded, async t => {
  const a = await host(t, "Laptop");
  const { person, state } = await a.logs.me();
  assert.equal(person, a.person);
  assert.deepEqual(state.devices, [{ key: a.device, kind: "host", name: "Laptop", enrolled: person, address: { device: a.device, direct: a.address().direct } }]);
  const path = a.logs.recoveryPath(person);
  const code = (await readFile(path, "utf8")).trim();
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await recoverySigner(code.toLowerCase().replaceAll("-", " "))).device, state.recovery);
  assert.equal(normalRecoveryCode("short"), undefined);
  const lines: string[] = [];
  meshAnnouncer(line => lines.push(line), "none", a.directory)(a.address());
  await until(() => Promise.resolve(lines), said => said.includes(RECOVERY_REMINDER), "the reminder that the recovery code is still saved");
  assert.equal(lines.filter(line => line === RECOVERY_REMINDER).length, 1);
  await a.close();
  const again = await host(t, "Laptop", a.directory);
  assert.equal(again.person, person, "the person outlives the process");
  assert.equal((await again.logs.me()).state.devices.length, 1);
  await rm(path);
  const quiet: string[] = [];
  meshAnnouncer(line => quiet.push(line), "none", a.directory)(again.address());
  await delay(200);
  assert.ok(!quiet.includes(RECOVERY_REMINDER), "and nothing once its owner forgot it here");
});

test("a host with a relay signs it with its addresses on this computer and its private networks, so a device beside it dials it directly, and not its address on the internet", bounded, async t => {
  const a = await host(t, "Laptop");
  const relay = "https://relay.example/";
  const signed = async () => (await a.logs.me()).state.devices.find(device => device.key === a.device)?.address;
  await a.logs.publish({ device: a.device, relay, direct: ["203.0.113.7:35315", "192.168.1.20:41234", "100.101.102.103:41234"] });
  assert.deepEqual(await signed(), { device: a.device, relay, direct: ["100.101.102.103:41234", "192.168.1.20:41234"] });
  const count = (await a.logs.store.entries(a.person)).length;
  await a.logs.publish({ device: a.device, relay, direct: ["192.168.1.20:41234", "203.0.113.7:40000", "100.101.102.103:41234"] });
  assert.equal((await a.logs.store.entries(a.person)).length, count, "its address on the internet changing, as a NAT maps it again, signs nothing");
  await a.logs.publish({ device: a.device, relay, direct: ["203.0.113.7:35315"] });
  assert.deepEqual(await signed(), { device: a.device, relay }, "and with only that, it signs its relay alone");
});

test("a second host becomes a device of the first's person by a code that works once", bounded, async t => {
  const [a, b, c] = await Promise.all([host(t, "Laptop"), host(t, "Desktop"), host(t, "Other")]);
  assert.notEqual(a.person, b.person);
  const text = await a.logs.enrolCode();
  const code = decodeMeshCode(text);
  assert.ok(code?.kind === "enrol" && code.person === a.person);
  assert.equal(encodeMeshCode(code), text);
  assert.equal(await b.logs.enrolWith(code), a.person);
  assert.deepEqual((await a.logs.me()).state.devices.map(device => [device.key, device.name]), [[a.device, "Laptop"], [b.device, "Desktop"]]);
  assert.equal((await b.logs.me()).person, a.person);
  await assert.rejects(c.logs.enrolWith(code), refused(403), "a code works once");
  assert.equal((await c.logs.me()).person, c.person);
  await until(async () => (await a.logs.me()).state.devices[1]?.address, address => address !== undefined, "the new device's address in the log");

  const ws = await a.logs.foundWorkspace("Team");
  await b.logs.sync();
  assert.deepEqual((await b.logs.workspaces()).map(item => [item.id, item.role]), [[ws, "owner"]], "a person's devices keep the same workspaces");
  await b.logs.rename(ws, "Renamed");
  assert.equal((await until(() => a.logs.workspaces(), found => found[0]?.name === "Renamed", "the other device's change"))[0]?.name, "Renamed");

  await assert.rejects(b.logs.removeDevice(a.device), refused(403), "a newer device doesn't remove an older one");
  const kept = await a.logs.store.heads(ws);
  const told = await a.logs.removeDevice(b.device);
  assert.deepEqual(told, { peers: 1, reached: 1 });
  assert.deepEqual((await a.logs.me()).state.removed, { [b.device]: { [ws]: kept } });
  await until(async () => (await b.logs.me()).state.devices.length, count => count === 1, "the removed host hearing of it");
  await assert.rejects(b.logs.rename(ws, "Taken"), refused(403));

  const key = await signingKey((await savedDeviceKey(b.directory))!.secret);
  const backdated = await signOperation(key, { log: ws, actor: a.person, device: b.device, seen: [ws], at: new Date().toISOString(), action: { type: "name", name: "Stolen" } }, workspaceLog);
  const admission = await a.logs.store.add(ws, "workspace", [backdated]);
  assert.deepEqual([admission.added, admission.refused], [[], [{ id: backdated.id, reason: "device" }]], "what the removed device signs as if before isn't even kept");
  assert.equal((await a.logs.workspaces())[0]?.name, "Renamed", "and what its removal kept stands");
});

test("a workspace is joined by a code, its log reaches every member's host, and nobody else is given it", bounded, async t => {
  const [a, c, d] = await Promise.all([host(t, "Fay"), host(t, "Cy"), host(t, "Dee")]);
  await c.logs.set("name", "Cy");
  const ws = await a.logs.foundWorkspace("Team");
  const code = decodeMeshCode(await a.logs.inviteCode(ws, "member"));
  assert.ok(code?.kind === "join" && code.workspace === ws);
  assert.deepEqual(await c.logs.join(code), { workspace: ws, role: "member" });
  await assert.rejects(d.logs.join(code), refused(403), "an invitation works once");
  assert.deepEqual((await a.logs.members(ws)).map(member => [member.person, member.role, member.name, member.you]), [[a.person, "owner", undefined, true], [c.person, "member", "Cy", false]]);
  assert.deepEqual((await c.logs.members(ws)).map(member => member.role), ["owner", "member"]);
  await assert.rejects(c.logs.inviteCode(ws, "member"), refused(403));
  await assert.rejects(c.logs.setRole(ws, a.person, "none"), refused(403));

  const asked = await d.endpoint.ask(a.address(), { type: "logs", logs: [ws, a.person] }, "logs");
  assert.deepEqual(Object.keys(asked.summaries), [a.person], "a person's log is given to whoever names it, a workspace's to its members' devices");
  await assert.rejects(d.endpoint.ask(a.address(), { type: "log-ids", log: ws }, "log-ids"), refused(404));
  await assert.rejects(d.endpoint.ask(a.address(), { type: "log-ops", log: ws, ids: [ws] }, "log-ops"), refused(404));
  await assert.rejects(d.endpoint.ask(a.address(), { type: "kept" }, "kept"), refused(403));

  assert.deepEqual(await a.logs.setRole(ws, c.person, "admin"), { peers: 1, reached: 1 });
  await until(() => c.logs.members(ws), members => members[1]?.role === "admin", "the promotion reaching the member");
  await c.logs.setRole(ws, c.person, "member");
  const settled = await until(() => a.logs.members(ws), members => members[1]?.role === "member" && !members[1].unconfirmed, "the founder's host confirming the step-down");
  assert.equal(settled.length, 2);
  await until(() => c.logs.members(ws), members => !members[1]?.unconfirmed, "the confirmation reaching the member");

  await a.logs.setRole(ws, c.person, "none");
  await until(() => c.logs.workspaces(), found => found[0]?.role === undefined, "the removed member's host hearing of it");
  await assert.rejects(c.logs.rename(ws, "Mine"), refused(403));

  await a.logs.rename(ws, "After");
  const all = await a.logs.store.ids(ws);
  const given = await c.endpoint.ask(a.address(), { type: "log-ids", log: ws }, "log-ids");
  const later = all.filter(id => !given.ids.includes(id));
  assert.equal(later.length, 1, "a removed member's devices are given the log up to their removal, and nothing signed after");
  assert.equal((await c.endpoint.ask(a.address(), { type: "logs", logs: [ws] }, "logs")).summaries[ws]?.count, given.ids.length);
  assert.deepEqual((await c.endpoint.ask(a.address(), { type: "log-ops", log: ws, ids: later }, "log-ops")).entries, []);
  await c.logs.sync();
  assert.equal((await c.logs.workspaces())[0]?.name, "Team");
  await a.logs.setRole(ws, c.person, "viewer");
  await until(() => c.logs.workspaces(), found => found[0]?.role === "viewer" && found[0].name === "After", "someone added again being given all of it");
});

test("a first owner hands a workspace over to a successor log, which its members' hosts follow", bounded, async t => {
  const [a, c] = await Promise.all([host(t, "Fay"), host(t, "Cy")]);
  const ws = await a.logs.foundWorkspace("Team");
  const code = decodeMeshCode(await a.logs.inviteCode(ws, "member"));
  assert.ok(code?.kind === "join");
  await c.logs.join(code);
  await assert.rejects(c.logs.handOver(ws, c.person, "admin"), refused(403), "only the first owner hands it over");
  await assert.rejects(a.logs.handOver(ws, "A".repeat(43), "admin"), refused(400));

  const handed = await a.logs.handOver(ws, c.person, "admin");
  assert.deepEqual([handed.peers, handed.reached], [1, 1]);
  const mine = await a.logs.workspaces();
  assert.deepEqual(mine.map(item => [item.id, item.role, item.continued, item.continues]), [[ws, "owner", handed.successor, undefined], [handed.successor, "admin", undefined, ws]].sort((left, right) => (left[0]! < right[0]! ? -1 : 1)));
  assert.equal(await a.logs.current(ws), handed.successor);
  const theirs = await until(() => c.logs.workspaces(), found => found.some(item => item.id === handed.successor), "the successor reaching the new founder's host");
  assert.equal(theirs.find(item => item.id === handed.successor)?.role, "owner");
  assert.equal(await c.logs.current(ws), handed.successor);
  await c.logs.setRole(handed.successor, a.person, "none");
  await until(() => a.logs.workspaces(), found => found.find(item => item.id === handed.successor)?.role === undefined, "the former founder being removed like anyone");
  await assert.rejects(a.logs.handOver(ws, a.person, "owner"), refused(409));
  await assert.rejects(a.logs.follow(ws, ws), refused(400));
  await a.logs.follow(ws, handed.successor);
});

test("a store keeps only operations that count, whichever process wrote them", bounded, async t => {
  const a = await host(t, "Fay");
  const ws = await a.logs.foundWorkspace("Team");
  const other = fileLogStore(join(a.directory, "mesh", "logs"));
  assert.deepEqual(await other.workspace(ws), await a.logs.store.workspace(ws), "a second reader of the same directory sees the same log");
  await a.logs.rename(ws, "Again");
  assert.equal((await other.workspace(ws))?.name, "Again");

  const stranger = await host(t, "Eve");
  const key = await signingKey((await savedDeviceKey(stranger.directory))!.secret);
  const sign = (action: WorkspaceAction, seen: string[]) =>
    signOperation(key, { log: ws, actor: stranger.person, device: stranger.device, seen, at: new Date().toISOString(), action }, workspaceLog);
  await a.logs.pull(stranger.address(), [stranger.person]);
  const [claim, leave] = [await sign({ type: "role", member: stranger.person, role: "owner" }, [ws]), await sign({ type: "role", member: stranger.person, role: "none" }, [ws])];
  const orphan = await sign({ type: "name", name: "Orphan" }, [claim.id.split("").reverse().join("")]);
  const before = await a.logs.store.ids(ws);
  const admission = await a.logs.store.add(ws, "workspace", [claim, leave, orphan, { nonsense: true }]);
  assert.deepEqual(admission.added, []);
  assert.deepEqual(admission.refused.map(item => item.reason).sort(), ["invalid", "unauthorised", "unauthorised"]);
  assert.deepEqual(admission.waiting, [orphan.id]);
  assert.deepEqual(await a.logs.store.ids(ws), before, "a stranger's operations, even leaving, are never kept");
});

test("the command line reaches a running host, and answers for one that isn't running", bounded, async t => {
  const a = await host(t, "Fay");
  const second = await temporary(t);
  const run = async (directory: string, ...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 20_000);
    return output;
  };
  assert.match(await run(a.directory, "status"), new RegExp(`One of the devices of person ${a.person}\\n {2}device 1 of 1`));
  assert.match(await run(a.directory, "name", "Fay"), /see you as Fay/);
  const made = await run(a.directory, "create", "Team");
  const ws = /\n {2}([A-Za-z0-9_-]{43})\n$/.exec(made)?.[1];
  assert.ok(ws && (await a.logs.workspaces())[0]?.id === ws, "the running host signed it");
  assert.match(await run(a.directory, "workspaces"), /^Team: you are an owner, 1 member\n/);
  assert.match(await run(a.directory, "devices"), /Fay, person .*\n {2}1\. Fay \(host\), this host\n[^]*This host still keeps a copy/);
  assert.match(await run(a.directory, "recovery"), /^([0-9A-Z]{4}-){7}[0-9A-Z]{4}\n\nWrite it down/);
  assert.match(await run(a.directory, "recovery", "--forget"), /^Deleted/);
  assert.match(await run(a.directory, "recovery"), /keeps no recovery code/);

  await assert.rejects(run(second, "workspaces"), /nobody's device yet/);
  assert.match(await run(second, "create", "Solo"), /Founded workspace Solo/);
  const invited = await run(a.directory, "invite", "Team", "--role", "admin");
  const code = /^(mesh-join1\.[A-Za-z0-9_-]+)\n/.exec(invited)?.[1];
  assert.ok(code);
  assert.match(await run(second, "join", code), new RegExp(`You joined workspace ${ws} as admin`));
  assert.match(await run(second, "members", "Team"), /owner +Fay\n[^]*admin +\(no name\) \(you\)/);
  const them = (await a.logs.members(ws))[1]!.person;
  assert.match(await run(a.directory, "role", "Team", them.slice(0, 8), "viewer"), /is now viewer\.\n(Told \d of \d|No other host)/);
  await assert.rejects(run(a.directory, "role", "Team", "nobody", "viewer"), /No member matches/);
  await assert.rejects(run(a.directory, "role", "Team", them, "boss"), /A role is one of/);
  await assert.rejects(run(a.directory, "join", "mesh-join1.nothing"), /isn't a code/);

  const exported = join(second, "export.json");
  await writeFile(exported, JSON.stringify({
    format: "pikibun-workspace-export-v1", exportedAt: "2026-11-30T00:00:00.000Z", server: "https://pikibun.example", workspace: { id: "ws_1", name: "Moved" },
    members: [{ id: "u1", name: "Fay", login: "fay", role: "owner" }, { id: "u2", name: "Cy", role: "admin" }], settings: { presets: { preset: "balanced" } },
  }));
  const imported = await run(second, "import", exported);
  assert.match(imported, /^Founded workspace Moved from https:\/\/pikibun\.example, with you as its first owner\.\n {2}[A-Za-z0-9_-]{43}\nIts 1 other member joins by a code[^]*\n {2}admin +Cy\n/);
  assert.match(await run(second, "workspaces"), /Moved: you are an owner, 1 member/);
  await writeFile(exported, JSON.stringify({ format: "other" }));
  await assert.rejects(run(second, "import", exported), /isn't a workspace a Pikibun server exported/);
  await writeFile(exported, JSON.stringify({ format: "pikibun-workspace-export-v1", workspace: { id: "ws_1", name: "Moved" }, tables: {} }));
  await assert.rejects(run(second, "import", exported), /That is a workspace's data export[^]*--mesh-export/);
  await assert.rejects(run(second, "import", join(second, "absent.json")), /can't be read/);
  const self = /person ([A-Za-z0-9_-]{43})\n/.exec(await run(second, "status"))![1]!;
  const handed = await run(second, "hand-over", "Moved", self, "--role", "owner");
  assert.match(handed, /The workspace continues as [A-Za-z0-9_-]{43}, whose first owner is/);
  assert.match(await run(second, "workspaces"), /Moved: you are an owner, 1 member\n {2}[A-Za-z0-9_-]{43}\n {2}It continues [A-Za-z0-9_-]{43}, which its first owner handed over\n/);

  const shown = Promise.withResolvers<string>();
  let output = "";
  const waiting = meshMain(["invite", "Solo", "--state-dir", second, "--relay", "none", "--bind", "127.0.0.1:0"], text => {
    output += text;
    const found = /^(mesh-join1\.[A-Za-z0-9_-]+)\n/.exec(output)?.[1];
    if (found) shown.resolve(found);
  }, 30_000);
  const solo = decodeMeshCode(await shown.promise);
  assert.ok(solo?.kind === "join");
  assert.equal((await a.logs.join(solo)).role, "member");
  await waiting;
  assert.match(output, /No host is running here[^]*The code was used\.\n$/);
});

test("the requests and answers of the logs are parsed strictly", () => {
  const id = "A".repeat(43);
  const address = { device: id, direct: ["127.0.0.1:1"] };
  const requests: unknown[] = [
    { type: "logs", logs: [id] }, { type: "log-ids", log: id }, { type: "log-ids", log: id, after: id }, { type: "log-ops", log: id, ids: [id] },
    { type: "log-changed", logs: [id], address }, { type: "kept" }, { type: "enrol", secret: "s".repeat(32), kind: "host", name: "Laptop" },
    { type: "join", secret: "s".repeat(32), person: id, address },
  ];
  for (const request of requests) assert.deepEqual(parseMeshRequest(request), request);
  const invalid: unknown[] = [
    { type: "logs", logs: [] }, { type: "logs", logs: [id, id] }, { type: "logs", logs: ["short"] }, { type: "log-ids", log: id, after: 1 }, { type: "log-ops", log: id, ids: [] },
    { type: "log-changed", logs: [id] }, { type: "kept", logs: [] }, { type: "enrol", secret: "short", kind: "host", name: "Laptop" },
    { type: "enrol", secret: "s".repeat(32), kind: "watch", name: "Laptop" }, { type: "enrol", secret: "s".repeat(32), kind: "host", name: " " }, { type: "join", secret: "s".repeat(32), person: id },
  ];
  for (const request of invalid) assert.equal(parseMeshRequest(request), null, JSON.stringify(request));
  const answers: unknown[] = [
    { type: "logs", summaries: { [id]: { kind: "user", count: 1, digest: id } } }, { type: "log-ids", ids: [id], more: false }, { type: "log-ops", entries: [{ id }] },
    { type: "ok" }, { type: "kept", logs: [id] }, { type: "enrolled", person: id }, { type: "joined", workspace: id, role: "member" },
  ];
  for (const answer of answers) assert.deepEqual(parseMeshResponse(answer), answer);
  for (const answer of [{ type: "logs", summaries: { [id]: { kind: "other", count: 1, digest: id } } }, { type: "log-ids", ids: [id, id], more: false }, { type: "log-ops", entries: [1] },
    { type: "joined", workspace: id, role: "owner" }, { type: "enrolled", person: "short" }]) assert.equal(parseMeshResponse(answer), null, JSON.stringify(answer));
  assert.equal(decodeMeshCode("mesh-enrol1.nothing"), null);

  const exported = {
    format: "pikibun-workspace-export-v1", exportedAt: "2026-11-30T00:00:00.000Z", server: "https://pikibun.example", workspace: { id: "ws_1", name: "Team" },
    members: [{ id: "u1", name: "Fay", login: "fay", role: "owner" }, { id: "u2", name: "Cy", role: "viewer" }], settings: { presets: { preset: "balanced" } },
  };
  assert.deepEqual(parseWorkspaceExport(exported), exported);
  for (const wrong of [{ ...exported, format: "v0" }, { ...exported, server: "pikibun.example" }, { ...exported, members: [] }, { ...exported, members: [exported.members[1]] },
    { ...exported, members: [exported.members[0], exported.members[0]] }, { ...exported, members: [exported.members[0], { ...exported.members[1], role: "boss" }] },
    { ...exported, settings: { "Bad Section": 1 } }, { ...exported, workspace: { id: "ws_1", name: " " } }, { ...exported, exportedAt: "today" }]) {
    assert.throws(() => parseWorkspaceExport(wrong), /isn't a workspace a Pikibun server exported/, JSON.stringify(wrong).slice(0, 100));
  }
});
