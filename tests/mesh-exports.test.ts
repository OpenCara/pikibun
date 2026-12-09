import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { RunnerRuntime } from "../apps/runner/src/mesh/runtime.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { meshMap } from "../packages/client/src/mesh-map.js";
import { meshSessionName } from "../packages/client/src/mesh-names.js";
import { IMPORT_SOURCE_SETTING, IMPORTED_MEMBER_SETTING, decodeMeshCode, parseMeshRequest, type MeshModel } from "../packages/shared/src/mesh.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import {
  checkSessionExport, copiedSettings, copiedWorkspace, exportLimits, sessionExport, SESSION_EXPORT, WORKSPACE_EXPORT, workspaceHosts, type SessionExport, type SessionExportParts, type WorkspaceExport,
} from "../packages/shared/src/mesh-exports.js";
import { extensionOfferName, extensionOfferValue, offeredExtension } from "../packages/shared/src/mesh-offers.js";
import { sessionActionPermissions, toolGroupKey } from "../packages/shared/src/mesh-sessions.js";
import { sessionSettingKey } from "../packages/shared/src/mesh-workspace.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import type { EntryView, SessionView } from "../packages/shared/src/types.js";
import { bash, git } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 120_000 };
const sessions = { timeout: 240_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };

setTimeout(() => { process.stderr.write("tests/mesh-exports.test.ts: still running after 420s\n"); process.exit(1); }, 420_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-exports.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-exports-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, options: { serves?: boolean } = {}): Promise<Host> {
  const directory = await temporary(t);
  const mesh = await HostMesh.start(directory, {
    ...loopback, name,
    ...(options.serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, unsandboxed: true },
      }, authority),
    } : {}),
  });
  t.after(() => mesh.close());
  return Object.assign(mesh, { directory });
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 400): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function joins(owner: Host, workspace: string, member: Host, role: "admin" | "collaborator" | "member" | "viewer"): Promise<void> {
  const code = decodeMeshCode(await owner.logs.inviteCode(workspace, role));
  assert.ok(code?.kind === "join");
  await member.logs.join(code);
  await until(() => owner.logs.members(workspace), members => members.some(item => item.person === member.person && item.devices > 0), `${role} joining`);
}

const refused = (status: number, text?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!text || text.test(error.message));
const declined = (status: number, code: string) => (error: unknown) => error instanceof ApiError && error.status === status && error.code === code;
const sessionId = () => `s${randomBytes(16).toString("hex")}`;
const identity = (seed: string) => Buffer.alloc(32, seed).toString("base64url");
const texts = (view: SessionView) => view.entries.map(entry => entry.text).join("\n");

async function settled(asker: Host, at: Host, session: string, shows: RegExp): Promise<SessionView> {
  return until(async () => ((await asker.sessions.actAt(at.address(), session, "view", {})).body as { view: SessionView }).view, view => !view.busy && shows.test(texts(view)), `the session showing ${shows}`);
}

function entry(index: number, conversation: string, size = 100): EntryView {
  return { id: `e${index}`, kind: "message", role: index % 2 ? "assistant" : "user", text: `${index} ${"x".repeat(size)}`, conversationId: conversation };
}

function parts(entries: EntryView[]): SessionExportParts {
  return {
    exportedAt: "2026-12-03T00:00:00.000Z", exportedBy: identity("p"), host: { device: identity("d"), name: "Host", person: identity("p") }, workspace: { id: identity("w"), name: "Team" },
    session: { id: "s1", title: "Notes", owner: identity("p"), createdAt: "2026-12-01T00:00:00.000Z", model: faux }, people: { [identity("p")]: "Fay" },
    view: { entries, conversations: [{ id: "shared", mode: "write" }, { id: "side", mode: "ask", actorId: identity("p") }] },
    activity: [], connections: { children: [], messages: [] }, schedules: [],
  };
}

test("a session's export holds its whole conversation, or as much of the latest as fits, and says how much it left out", bounded, () => {
  const entries = [...Array.from({ length: 30 }, (_, index) => entry(index, "shared")), entry(30, "side"), entry(31, "side")];
  const whole = sessionExport(parts(entries));
  assert.deepEqual([whole.format, whole.version, whole.left, whole.entries.length], [SESSION_EXPORT, 1, 0, 32]);
  assert.deepEqual(whole.conversations, [{ id: "shared", mode: "write", entries: 30 }, { id: "side", mode: "ask", actorId: identity("p"), entries: 2 }]);
  assert.equal(checkSessionExport(JSON.parse(JSON.stringify(whole)), "s1")?.entries.length, 32);

  const most = Buffer.byteLength(JSON.stringify(sessionExport(parts([])))) + 20 * (Buffer.byteLength(JSON.stringify(entry(10, "shared"))) + 1) + 200;
  const cut = sessionExport(parts(entries), most);
  assert.ok(Buffer.byteLength(JSON.stringify(cut)) <= most, "it fits the bound it was given");
  assert.ok(cut.left > 0 && cut.left + cut.entries.length === 32);
  assert.deepEqual(cut.entries.at(-1), entries.at(-1), "the latest entries are the ones kept");
  assert.equal(cut.entries[0]!.id, `e${cut.left}`);
  assert.deepEqual(cut.conversations[0], { id: "shared", mode: "write", entries: 30 - cut.left, left: cut.left });
  assert.throws(() => sessionExport(parts(entries), 200), refused(413, /too large to export/));
  assert.equal(exportLimits.sessionBytes, 24 * 1024 * 1024 - 64 * 1024, "an export fits a session's answer over the mesh");

  for (const changed of [{ format: "something" }, { version: 2 }, { session: { id: "s2" } }, { entries: "none" }, { left: -0.5 }] as Partial<SessionExport>[]) {
    assert.equal(checkSessionExport({ ...whole, ...changed }, "s1"), undefined, JSON.stringify(changed));
  }
  assert.equal(sessionActionPermissions.export, "read", "whoever may read a session may export it");
  assert.deepEqual(parseMeshRequest({ type: "session", person: identity("p"), session: "s1aaaaaaaaaaaaaaaaaaaaaaa", action: "export" }),
    { type: "session", person: identity("p"), session: "s1aaaaaaaaaaaaaaaaaaaaaaa", action: "export" });
  assert.deepEqual(meshMap.filter(row => row.path.endsWith("/export")).map(row => [row.method, row.path, row.fate]),
    [["GET", "/api/workspaces/:workspace/export", "logs"], ["GET", "/api/sessions/:session/export", "host"]]);
  assert.deepEqual(meshMap.filter(row => /\/database(\/|$)/.test(row.path)).map(row => row.step), ["later", "later", "later", "later", "later", "later", "later"],
    "a Pikibun server's Postgres database, its automatic backups included, waits");
  assert.deepEqual(meshMap.filter(row => row.path.endsWith("/database-home")).map(row => [row.method, row.fate]), [["GET", "logs"], ["PUT", "logs"]],
    "the host that keeps a workspace's database is chosen in its log");
});

test("a workspace's export is read again as a copy: its settings and the extensions its owners answered, without what said where it was imported from", bounded, () => {
  const owner = identity("o");
  const node = { source: "piki:node", tools: "automatic" as const, settings: {} };
  const exported = {
    format: WORKSPACE_EXPORT, version: 1, exportedAt: "2026-12-03T00:00:00.000Z", exportedBy: { person: owner, device: identity("d") },
    workspace: { id: identity("w"), name: "Team", founder: owner, owners: [owner], rules: 1, successors: [] },
    members: [{ person: owner, name: "Fay", role: "owner", devices: [] }, { person: identity("m"), role: "member", devices: [] }, { person: "short", role: "member", devices: [] }],
    settings: {
      [toolGroupKey("readers")]: { name: "Readers", tools: ["read"] }, [IMPORT_SOURCE_SETTING]: { server: "https://old.example", workspace: "w1", exportedAt: "2026-11-30T00:00:00.000Z" },
      [`${IMPORTED_MEMBER_SETTING}${"a".repeat(64)}`]: { member: "github:1", person: owner }, "Not A Key": true, "big.value": "x".repeat(17 * 1024),
    },
    offers: [
      { id: identity("0"), member: identity("m"), name: extensionOfferName(node.source), value: extensionOfferValue(node), answer: "disabled", by: owner },
      { id: identity("1"), member: owner, name: extensionOfferName(node.source), value: extensionOfferValue(node), answer: "accepted", by: owner },
      { id: identity("2"), member: identity("m"), name: extensionOfferName("npm:left-pad@1.3.0"), value: extensionOfferValue({ source: "npm:left-pad@1.3.0", tools: "automatic", settings: {} }) },
      { id: identity("3"), member: identity("m"), name: "host.x", value: { kind: "host", device: identity("h") }, answer: "accepted", by: owner },
    ],
    history: [], hosts: [],
  };
  const copy = copiedWorkspace(exported);
  assert.deepEqual([copy.name, copy.from, copy.exportedAt], ["Team", identity("w"), "2026-12-03T00:00:00.000Z"]);
  assert.deepEqual(copy.settings, { [toolGroupKey("readers")]: { name: "Readers", tools: ["read"] } });
  assert.deepEqual(copy.left, ["Not A Key", "big.value"]);
  assert.deepEqual(copy.extensions, [{ ...node, enabled: true }], "an offer nobody answered, and anything but an extension, isn't carried; of two offers of one extension, the accepted one counts, as in the log");
  assert.deepEqual(copiedWorkspace({ ...exported, offers: exported.offers.slice(0, 1) }).extensions, [{ ...node, enabled: false }]);
  assert.deepEqual(copiedWorkspace({ ...exported, members: exported.members.slice(0, 1) }).extensions, [{ ...node, enabled: true }], "an offer by someone who is no member counts for nothing");
  assert.deepEqual(copy.members.map(member => [member.person, member.role, member.name]), [[owner, "owner", "Fay"], [identity("m"), "member", undefined]]);
  assert.throws(() => copiedWorkspace({ ...exported, version: 2 }), refused(400, /newer Pikibun/));
  assert.throws(() => copiedWorkspace({ ...exported, format: "pikibun-workspace-export-v1" }), refused(400, /isn't a workspace's export/));
  assert.throws(() => copiedWorkspace({ ...exported, workspace: { ...exported.workspace, name: "two\nlines" } }), refused(400));

  const many = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`many.key${index}`, index]));
  const split = copiedSettings(many);
  assert.deepEqual([Object.keys(split.founding).length, split.later.length], [256, 44], "what a founding can't hold is set after it");
});

test("a session's host exports it to whoever may read it, the command line writes it and a workspace's export, and another host founds a copy from that", sessions, async t => {
  const [a, b, c, d, e] = await Promise.all([host(t, "Fay's host", { serves: true }), host(t, "Cy"), host(t, "Vi"), host(t, "Dee"), host(t, "Elsewhere")]);
  await b.logs.set("name", "Cy");
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, b, "collaborator");
  await joins(a, ws, c, "viewer");
  await joins(a, await a.logs.foundWorkspace("Another"), e, "admin");
  await a.sessions.share(ws, true);
  const to = a.address();
  const id = sessionId();
  await b.sessions.startAt(to, { workspace: ws, session: id, title: "Write the notes", model: faux });
  const token = `ghp_${"0123456789abcdefghijklmnopqrstuvwxyz".slice(0, 36)}`;
  assert.equal((await b.sessions.actAt(to, id, "submit", { content: `TEST_WRITE notes.txt\nGITHUB_TOKEN=${token}`, requestId: "first" })).status, 200);
  await settled(b, a, id, /Deterministic test provider result/);
  await b.sessions.actAt(to, id, "grant", { member: c.person, role: "viewer" });

  const asked = async (asker: Host) => {
    const answer = await asker.sessions.actAt(to, id, "export");
    assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 300));
    return checkSessionExport(answer.body, id)!;
  };
  const viewer = await asked(c);
  assert.ok(viewer, "a viewer exports a session they read");
  assert.deepEqual([viewer.session.title, viewer.session.owner, viewer.workspace, viewer.host.device, viewer.exportedBy, viewer.left], ["Write the notes", b.person, { id: ws, name: "Team" }, a.device, c.person, 0]);
  assert.match(texts({ entries: viewer.entries } as SessionView), /TEST_WRITE notes\.txt/);
  assert.ok(!JSON.stringify(viewer).includes(token) && JSON.stringify(viewer).includes("[redacted]"), "a secret is hidden before the export leaves the host");
  assert.equal(viewer.roles, undefined, "the session's roles only for whoever manages it");
  assert.equal(viewer.incomplete, undefined, "every part of it was read");
  assert.equal(viewer.people[b.person], "Cy");
  assert.deepEqual(viewer.activity.map(event => event.action), ["session.created", "session.role.given"], "its activity, oldest first");
  assert.equal(viewer.conversations.reduce((sum, item) => sum + item.entries, 0), viewer.entries.length);
  assert.deepEqual((await asked(b)).roles, [{ member: c.person, role: "viewer" }]);
  await assert.rejects(e.sessions.actAt(to, id, "export"), refused(404, /no such session for you/), "someone with no role is told what a wrong ID is told");
  assert.equal((await b.sessions.actAt(to, id, "export", { brief: true })).status, 400);

  const files = await temporary(t);
  const run = async (directory: string, ...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 20_000);
    return output;
  };
  const fromB = join(files, "session-from-b.json");
  assert.match(await run(b.directory, "export", "Team", fromB, "--session", id, "--host", a.device.slice(0, 10)),
    /^Wrote the export of the session "Write the notes" to .*: \d+ entries of its conversation, with its record and its activity\.\n/);
  if (process.platform !== "win32") assert.equal((await stat(fromB)).mode & 0o777, 0o600);
  const written = JSON.parse(await readFile(fromB, "utf8")) as SessionExport;
  assert.deepEqual([written.format, written.session.id, written.exportedBy, written.roles], [SESSION_EXPORT, id, b.person, [{ member: c.person, role: "viewer" }]]);
  const fromA = join(files, "session-from-a.json");
  assert.match(await run(a.directory, "export", ws, fromA, "--session", id), /^Wrote the export of the session/, "a host exports its own session for its own person");
  await assert.rejects(run(b.directory, "export", ws, fromA, "--session", id), /exports its own sessions while it runs/);
  await assert.rejects(run(b.directory, "export", ws, fromA, "--host", a.device), /goes with --session/);
  await assert.rejects(run(b.directory, "export", ws, join(files, "absent", "file.json")), /isn't a folder/);
  await assert.rejects(run(e.directory, "export", ws, fromA), /No workspace matches/);

  await a.logs.setWorkspace(ws, toolGroupKey("readers"), { name: "Readers", tools: ["identity", "ls", "read", "grep"] });
  await a.logs.setSessionSetting(ws, "attachments", { maxFileBytes: 1024 * 1024 });
  await until(async () => (await b.logs.store.workspace(ws))?.settings[sessionSettingKey("attachments")], found => found !== undefined, "the settings reaching the collaborator's host");
  await until(async () => { await b.logs.sync(); return workspaceHosts(b.logs, ws); }, found => found.length === 3, "the collaborator's host knowing every member's host");
  const team = join(files, "team.json");
  const said = await run(b.directory, "export", "Team", team);
  assert.match(said, /^Wrote the export of Team to .*: 3 members, \d+ operations of its log, and 1 session listed by 1 of its 3 hosts\.\nThe hosts that didn't answer are named in it, with no sessions\.\n/);
  const workspace = JSON.parse(await readFile(team, "utf8")) as WorkspaceExport;
  assert.deepEqual([workspace.format, workspace.workspace.id, workspace.workspace.founder, workspace.exportedBy.person], [WORKSPACE_EXPORT, ws, a.person, b.person]);
  assert.deepEqual(workspace.members.map(member => [member.person, member.role]), [[a.person, "owner"], [b.person, "collaborator"], [c.person, "viewer"]]);
  assert.deepEqual(workspace.settings[toolGroupKey("readers")], { name: "Readers", tools: ["identity", "ls", "read", "grep"] });
  assert.ok(workspace.offers.some(offer => offeredExtension(offer)) && workspace.history.length > 3 && workspace.history.every(item => item.counted));
  const hosts = new Map(workspace.hosts.map(item => [item.device, item]));
  assert.deepEqual(hosts.get(a.device)?.sessions.map(item => [item.id, item.title]), [[id, "Write the notes"]]);
  assert.deepEqual([hosts.get(a.device)?.state, hosts.get(b.device)?.state, hosts.get(c.device)?.state], ["listed", "stopped", "refused"], "its own host runs no sessions, and the viewer's serves none");

  const before = (await d.logs.workspaces()).length;
  const copied = await run(d.directory, "import", team);
  const made = /\n {2}([A-Za-z0-9_-]{43})\n/.exec(copied)?.[1];
  assert.ok(made && made !== ws, copied);
  assert.match(copied, /^Founded workspace Team, with you as its first owner, as a copy of workspace .* as it was exported on/);
  assert.match(copied, /Its 3 other members join by a code each/);
  assert.match(copied, new RegExp(`\\nIts settings, as the file had them \\("pikibun mesh setting ${made.slice(0, 8)} KEY" shows one\\): [^\\n]*${toolGroupKey("readers").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.equal((await d.logs.workspaces()).length, before + 1);
  const state = (await d.logs.store.workspace(made))!;
  assert.deepEqual([state.founder, state.name, state.settings[toolGroupKey("readers")], state.settings[sessionSettingKey("attachments")]],
    [d.person, "Team", workspace.settings[toolGroupKey("readers")], workspace.settings[sessionSettingKey("attachments")]]);
  assert.deepEqual(state.offers.filter(offer => offeredExtension(offer)).map(offer => [offeredExtension(offer)!.source, offer.answer]).sort(),
    workspace.offers.filter(offer => offeredExtension(offer) && offer.answer).map(offer => [offeredExtension(offer)!.source, offer.answer]).sort(), "Pikibun's own extensions, as they were answered");
  assert.ok(state.offers.every(offer => offer.member === d.person));
  await assert.rejects(run(d.directory, "import", team, "--as", "someone"), /--as says who you were on a Pikibun server/);
});

test("the app exports a session and a workspace through its door", sessions, async t => {
  const [a, b] = await Promise.all([host(t, "Fay's host", { serves: true }), host(t, "Cy")]);
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, b, "member");
  await a.sessions.share(ws, true);
  const id = sessionId();
  await b.sessions.startAt(a.address(), { workspace: ws, session: id, title: "Notes", model: faux });
  assert.equal((await b.sessions.actAt(a.address(), id, "submit", { content: "TEST_WRITE notes.txt\nhello", requestId: "first" })).status, 200);
  await settled(b, a, id, /Deterministic test provider result/);

  const storage = memoryStorage();
  const client = await MeshClient.open({ transport: irohTransport(), storage, name: "Cy's phone", relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  const door: MeshDoor = createMeshDoor({ client, askMs: 3_000 });
  await client.enrol(await b.logs.enrolCode());
  await until(async () => { await client.sync(); return client.workspaces(); }, found => found.some(item => item.id === ws), "the app keeping the workspace");
  await until(async () => { await client.sync(); return client.hosts(ws); }, found => found.some(item => item.device === a.device && item.address), "the app knowing where the host is reached");

  const name = meshSessionName(id, a.device);
  const session = await door.api<{ export: SessionExport; name: string }>(`/api/sessions/${name}/export`);
  assert.deepEqual([session.export.format, session.export.session.id, session.export.exportedBy, session.name], [SESSION_EXPORT, id, b.person, `pikibun-session-${id}.json`]);
  assert.match(texts({ entries: session.export.entries } as SessionView), /TEST_WRITE notes\.txt/);
  await assert.rejects(door.api(`/api/sessions/${meshSessionName(sessionId(), a.device)}/export`), declined(404, "refused"));

  const exported = await door.api<{ export: WorkspaceExport; name: string }>(`/api/workspaces/${ws}/export`);
  assert.deepEqual([exported.export.format, exported.export.workspace.id, exported.export.exportedBy.person], [WORKSPACE_EXPORT, ws, b.person]);
  assert.match(exported.name, /^pikibun-workspace-team-[A-Za-z0-9_-]{8}\.json$/);
  assert.deepEqual(exported.export.hosts.find(item => item.device === a.device)?.sessions.map(item => item.id), [id]);
  await assert.rejects(door.api(`/api/workspaces/${identity("z")}/export`), declined(404, "not_found"));
});
