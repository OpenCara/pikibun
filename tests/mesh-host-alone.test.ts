import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createConnector } from "../apps/runner/src/connector.js";
import { SERVING, hostNotice } from "../apps/runner/src/connect-setup.js";
import { connectMain } from "../apps/runner/src/connect-cli.js";
import { ImportedMembers } from "../apps/runner/src/imported-members.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { adoptedBinding, hostedSession, RunnerRuntime, serverMade, serverMadeSessions } from "../apps/runner/src/mesh/runtime.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { ConnectorSetupError, validateBinding } from "../apps/runner/src/protocol.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { actOnSession, RunnerService } from "../apps/runner/src/server.js";
import { WORK_MARKER, type RunnerConfig } from "../apps/runner/src/session.js";
import { sha256 } from "../packages/shared/src/crypto.js";
import {
  decodeMeshCode, importedMember, importedMemberKey, importedMembers, parseImportedMember, parseImportSource, type MeshModel,
} from "../packages/shared/src/mesh.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { askOwn } from "../packages/shared/src/mesh-asks.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import type { FormerSession } from "../packages/shared/src/mesh-former.js";
import { parseFormerSession, type FormerBrought, type FormerSessions } from "../packages/shared/src/mesh-former.js";
import type { AuthorizationRequest, RunnerAction, RunnerBinding, RunnerTicket, SessionView } from "../packages/shared/src/types.js";
import { bash, git, linuxSandboxMissing } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const sessions = { timeout: 240_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const sandboxed = { timeout: 240_000, skip: linuxSandboxMissing() ?? false };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };
const models = { manifest: () => Promise.resolve([fauxModel]), resolve: (model: { provider: string; modelId: string }) => Promise.resolve({ models: runnerModels(model as never, true), provider: model.provider, modelId: model.modelId }) };
const SERVER = "https://pikibun.example";
const CONNECTOR = "fixture-connector";
const SECRET = "mesh-host-alone-test-secret-not-a-production-secret";
const TEAM = "7f3c1a52-0c1e-4c57-9d0b-0d6a3a1b2c3d";
const OTHER = "9aa0b6f1-51f0-4d7a-8a57-6a1f0e9d8c7b";
const repository = fileURLToPath(new URL("../", import.meta.url));
const cli = join(repository, "packages/cli/src/cli.ts");

setTimeout(() => { process.stderr.write("tests/mesh-host-alone.test.ts: still running after 540s\n"); process.exit(1); }, 540_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-host-alone.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-host-alone-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, options: { directory?: string; serves?: boolean; sandboxed?: boolean; offers?: typeof models } = {}): Promise<Host> {
  const directory = options.directory ?? await temporary(t);
  const mesh = await HostMesh.start(directory, {
    ...loopback, name,
    ...(options.serves ? {
      sessions: (authority, device) => new RunnerRuntime({ directory: join(directory, "mesh", "runner"), device, models: options.offers ?? models, runner: { allowFaux: true, ...(options.sandboxed ? {} : { unsandboxed: true }) } }, authority),
    } : {}),
  });
  t.after(() => mesh.close());
  return Object.assign(mesh, { directory });
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 600): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const refused = (status: number, text?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!text || text.test(error.message));
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const texts = (view: SessionView): string => view.entries.map(entry => entry.text).join("\n");

async function run(directory: string, ...args: string[]): Promise<string> {
  let output = "";
  await meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 20_000);
  return output;
}

interface Former { id: string; name: string; login: string }
const fay: Former = { id: "github:1", name: "Fay", login: "fay" };
const bo: Former = { id: "github:2", name: "Bo", login: "bo" };
const cy: Former = { id: "password:cy", name: "Cy", login: "cy" };
const di: Former = { id: "github:4", name: "Di", login: "di" };

function serverBinding(id: string, workspace: string, owner: Former, title: string, extra: Partial<RunnerBinding["session"]> = {}): RunnerBinding {
  const createdAt = "2026-10-01T09:00:00.000Z";
  return {
    session: { id, workspaceId: workspace, ownerId: owner.id, ownerName: owner.name, agentVersionId: `version-${id}`, title, policyVersion: 3, status: "ready", createdAt,
      connectorId: CONNECTOR, connectorOwnerId: fay.id, visibility: "workspace", ...extra },
    owner: { id: owner.id, githubId: "1", githubLogin: owner.login, displayName: owner.name, gitName: owner.name, gitEmail: `${owner.login}@example.test`, env: { APP_SERVER_SET: "from-the-server" }, githubConnected: true },
    agent: { id: `version-${id}`, agentId: "agent", authorId: owner.id, workspaceId: workspace, version: 1, name: "Agent", description: "", instructions: "Answer briefly.",
      tools: ["identity", "read_file", "write", "ls", "grep", "git_push", "sessions", "source_read", "github_read"], modelId: "model-row", createdAt },
    model: { id: "model-row", workspaceId: workspace, name: "Faux", provider: "faux", modelId: "faux-1", connectorId: CONNECTOR, connectorOwnerId: fay.id },
  };
}

async function ticket(binding: RunnerBinding, action: RunnerAction): Promise<RunnerTicket> {
  const now = Math.floor(Date.now() / 1000);
  return { aud: "runner", sessionId: binding.session.id, actorId: binding.owner.id, ownerId: binding.owner.id, action, policyVersion: binding.session.policyVersion, iat: now, exp: now + 60,
    jti: randomUUID(), bodyHash: await sha256(""), connectorId: CONNECTOR };
}

const allow = async (input: AuthorizationRequest) => ({ allowed: true, ownerId: input.ownerId, policyVersion: 3 });

function serverRunner(directory: string, extra: Partial<RunnerConfig> = {}): RunnerService {
  return new RunnerService({ dataDir: join(directory, "runner"), sharedSecret: SECRET, controlPlaneUrl: "http://127.0.0.1:8787", connectorId: CONNECTOR, allowFaux: true, unsandboxed: true,
    resolveModels: model => models.resolve(model), authorize: allow, ...extra });
}

async function serverMakes(service: RunnerService, binding: RunnerBinding, message?: string): Promise<void> {
  const session = await service.provision(binding, await ticket(binding, "create"));
  if (message === undefined) return;
  await actOnSession(service, session, "submit", await ticket(binding, "submit"), () => ({ content: message, requestId: `request-${binding.session.id}`, admissionId: randomBytes(32).toString("base64url") }));
  await until(() => session.view(), view => !view.busy && /Deterministic test provider result/.test(texts(view)), `the Pikibun server's session ${binding.session.id} settling`);
}

async function exported(directory: string, members: readonly (Former & { role: string })[], workspace = TEAM, name = "Team"): Promise<string> {
  const path = join(directory, `workspace-${workspace}.json`);
  await writeFile(path, JSON.stringify({
    format: "pikibun-workspace-export-v1", exportedAt: "2026-11-30T00:00:00.000Z", server: SERVER, workspace: { id: workspace, name },
    members: members.map(member => ({ id: member.id, name: member.name, login: member.login, role: member.role })), settings: {},
  }));
  return path;
}

const team = [{ ...fay, role: "owner" }, { ...bo, role: "collaborator" }, { ...cy, role: "member" }, { ...di, role: "admin" }];
const workspaceId = (output: string): string => /\n {2}([A-Za-z0-9_-]{43})\n/.exec(output)![1]!;
const code = (output: string): string => /^(mesh-join1\.[A-Za-z0-9_-]+)$/m.exec(output)![1]!;

async function joins(member: Host, shown: string): Promise<void> {
  const decoded = decodeMeshCode(code(shown));
  assert.ok(decoded?.kind === "join");
  await member.logs.join(decoded);
}

test("who a member of a Pikibun server became is a record in the workspace's log, named by that member's ID", async () => {
  const [person, other] = ["p", "q"].map(seed => Buffer.alloc(32, seed).toString("base64url"));
  const key = await importedMemberKey("github:42");
  assert.match(key, /^reserved\.import\.member\.[0-9a-f]{64}$/, "an owner's setting, short enough for any ID");
  assert.equal(await importedMemberKey("x".repeat(128)).then(found => found.length), key.length);
  await assert.rejects(importedMemberKey(""), /1 to 128 characters/);
  await assert.rejects(importedMemberKey("two\nlines"), /1 to 128 characters/);
  assert.deepEqual(parseImportedMember({ member: "github:42", person }), { member: "github:42", person });
  for (const invalid of [{ member: "github:42" }, { member: "github:42", person: "short" }, { member: "", person }, { member: "github:42", person, more: 1 }, "github:42", null]) {
    assert.equal(parseImportedMember(invalid), undefined, JSON.stringify(invalid));
  }
  const settings = { [key]: { member: "github:42", person }, [await importedMemberKey("github:7")]: { member: "github:8", person: other }, "reserved.import.member.zz": { member: "github:9", person: other } };
  assert.equal(await importedMember(settings, "github:42"), person);
  assert.equal(await importedMember(settings, "github:7"), undefined, "a record under another member's key says nothing");
  assert.equal(await importedMember(settings, "github:8"), undefined);
  assert.deepEqual(await importedMembers(settings), [{ member: "github:42", person }]);
  assert.deepEqual(parseImportSource({ server: SERVER, workspace: TEAM, exportedAt: "2026-11-30T00:00:00.000Z" }), { server: SERVER, workspace: TEAM, exportedAt: "2026-11-30T00:00:00.000Z" });
  assert.equal(parseImportSource({ server: SERVER, workspace: TEAM }), undefined);
});

test("a session a Pikibun server made is given a record of the mesh: its log, its owner's person and its host's device, with what says where its files are", () => {
  const [workspace, person, hostPerson] = ["w", "p", "h"].map(seed => Buffer.alloc(32, seed).toString("base64url"));
  const device = Buffer.alloc(32, "d").toString("base64url");
  const made = serverBinding("0b1a3e85-e866-543d-6c7d-b20eb6080cf3", TEAM, bo, "Fix\nthe parser", { repositoryMode: "clone", branch: "pikibun/fix-the-parser-0b1a3e85e866", hostEnvironment: true, hostDirectory: "/srv/work" });
  assert.equal(serverMade(made, made.session.id), made);
  assert.equal(serverMade(made, "another"), undefined);
  assert.equal(hostedSession(made, made.session.id), undefined, "the mesh doesn't take it for one of its own");
  const to = { workspace: workspace!, owner: { person: person!, name: "Bo of the mesh", email: `${person}@person.pikibun.invalid` }, host: { device, person: hostPerson! } };
  const binding = adoptedBinding(made, to);
  assert.deepEqual(validateBinding(JSON.parse(JSON.stringify(binding)), made.session.id, true), JSON.parse(JSON.stringify(binding)));
  assert.deepEqual(hostedSession(binding, made.session.id), { id: made.session.id, workspace, owner: person, title: "Fix the parser", createdAt: "2026-10-01T09:00:00.000Z", model: faux, branch: "pikibun/fix-the-parser-0b1a3e85e866" });
  assert.equal(serverMade(binding, made.session.id), undefined, "and once given it is no longer a Pikibun server's");
  assert.deepEqual([binding.session.connectorId, binding.session.connectorOwnerId, binding.session.repositoryMode, binding.session.branch, binding.session.hostEnvironment, binding.session.hostDirectory],
    [device, hostPerson, "clone", "pikibun/fix-the-parser-0b1a3e85e866", true, "/srv/work"]);
  assert.deepEqual([binding.owner.id, binding.owner.gitName, binding.owner.gitEmail, binding.owner.env, binding.owner.githubLogin], [person, "Bo of the mesh", `${person}@person.pikibun.invalid`, {}, null],
    "its owner's Git identity, account and environment were its owner's on the Pikibun server, and don't come along");
  assert.deepEqual(binding.agent.tools, ["identity", "read_file", "write", "ls", "grep", "git_push", "sessions", "source_read", "github_read"], "it keeps the tools it had");
  assert.equal(binding.agent.instructions, "Answer briefly.");
  assert.equal(adoptedBinding({ ...made, session: { ...made.session, createdAt: "not a time", title: " " } }, to).session.createdAt, "1970-01-01T00:00:00.000Z");
  assert.equal(adoptedBinding({ ...made, session: { ...made.session, title: " " } }, to).session.title, "Untitled session");
});

test("a host starts with no pairing and no Pikibun server, and serves the mesh's sessions", sessions, async t => {
  const dataDir = await temporary(t);
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL) => { calls.push(String(input instanceof Request ? input.url : input)); return Promise.reject(new Error("A host calls no Pikibun server")); });
  const start = () => createConnector({ dataDir, allowFaux: true, unsandboxed: true, localModels: models, browser: { supported: false }, tunnel: { supported: false }, mesh: loopback });
  const connector = start();
  let stopped = false;
  t.after(() => (stopped ? undefined : connector.stop()));
  await connector.start();
  const mesh = connector.mesh!;
  assert.equal(mesh.sessions.serving, true);
  assert.match(await hostNotice(mesh), new RegExp(`^It is a device of person ${mesh.person}, and keeps 0 workspaces you are in\\. "pikibun mesh create NAME" founds one`));
  await assert.rejects(stat(join(dataDir, "connector.json")), /ENOENT/, "it has no pairing, and makes none");

  assert.match(await run(dataDir, "status"), new RegExp(`One of the devices of person ${mesh.person}\\n[^]*\\nAddress mesh1\\.`));
  const ws = workspaceId(await run(dataDir, "create", "Team"));
  assert.match(await hostNotice(mesh), /keeps 1 workspace you are in\.$/);
  const peer = await host(t, "Peer");
  await joins(peer, await run(dataDir, "invite", "Team", "--role", "collaborator"));
  assert.match(await run(dataDir, "share", "Team"), /may now start them on this host/);
  const id = `s${randomBytes(16).toString("hex")}`;
  await peer.sessions.startAt(mesh.address(), { workspace: ws, session: id, title: "With no Pikibun server", model: faux });
  assert.equal((await peer.sessions.actAt(mesh.address(), id, "submit", { content: "TEST_WRITE alone.txt\nwritten on a host alone", requestId: "one" })).status, 200);
  await until(async () => ((await peer.sessions.actAt(mesh.address(), id, "view", {})).body as { view: SessionView }).view, view => !view.busy && /Deterministic test provider result/.test(texts(view)), "the session's answer");
  assert.equal(await readFile(join(dataDir, "mesh", "runner", "sessions", id, "sandbox", "worktree", "alone.txt"), "utf8"), "written on a host alone");
  assert.match(await run(dataDir, "sessions", "Team"), /keeps 1 session of that workspace:\n {2}With no Pikibun server\n/);
  assert.match(await run(dataDir, "adopt"), /^This host keeps 0 sessions that a Pikibun server made, in /);
  await assert.rejects(stat(join(dataDir, "runner")), /ENOENT/, "it keeps no Pikibun server's sessions");
  assert.deepEqual(calls, [], "it asked no Pikibun server anything");

  stopped = true;
  await connector.stop();
  const again = start();
  t.after(() => again.stop());
  await again.start();
  assert.equal(again.mesh!.person, mesh.person, "it is the same person's device when it starts again");
  assert.deepEqual((await again.mesh!.sessions.hosted(ws)).map(session => session.id), [id]);
});

test("a host that no longer offers a session's model still opens the session, and starts no new one on that model", sessions, async t => {
  const directory = await temporary(t);
  const first = await host(t, "Before", { directory, serves: true });
  const peer = await host(t, "Peer");
  const ws = await first.logs.foundWorkspace("Team");
  await joins(peer, await run(directory, "invite", "Team", "--role", "collaborator"));
  await first.sessions.share(ws, true);
  const id = `s${randomBytes(16).toString("hex")}`;
  await peer.sessions.startAt(first.address(), { workspace: ws, session: id, title: "On a model that goes", model: faux });
  assert.equal((await peer.sessions.actAt(first.address(), id, "submit", { content: "TEST_IDENTITY", requestId: "one" })).status, 200);
  const read = async (from: Host) => ((await peer.sessions.actAt(from.address(), id, "view", {})).body as { view: SessionView }).view;
  const before = await until(() => read(first), view => !view.busy && /Deterministic test provider result/.test(texts(view)), "the session's answer");
  await first.close();

  const other: MeshModel = { ...fauxModel, modelId: "faux-2" };
  const offers = { manifest: () => Promise.resolve([other]), resolve: (model: { provider: string; modelId: string }) => (model.modelId === other.modelId ? models.resolve(model) : Promise.reject(new Error("Requested local Pi model is unavailable"))) };
  const again = await host(t, "After", { directory, serves: true, offers });
  assert.equal(texts(await read(again)), texts(before));
  const sent = await peer.sessions.actAt(again.address(), id, "submit", { content: "TEST_IDENTITY", requestId: "two" });
  assert.equal(sent.status, 422);
  assert.match(JSON.stringify(sent.body), /no longer offers faux-1\. Choose another model/);
  await assert.rejects(peer.sessions.startAt(again.address(), { workspace: ws, session: `s${randomBytes(16).toString("hex")}`, title: "New", model: faux }));
});

test("pikibun mesh host shows and changes a host's own settings, whether it is running or not", sessions, async t => {
  const dataDir = await temporary(t);
  assert.match(await run(dataDir, "host"), /^This host's settings \("pikibun mesh host NAME VALUE" changes one\):\n {2}commandTimeoutSeconds {4}3600\n/);
  assert.match(await run(dataDir, "host", "commandTimeoutSeconds", "900"), /^Set commandTimeoutSeconds\. Sessions on this host pick it up within a minute\.\n$/);
  await assert.rejects(run(dataDir, "host", "commandTimeoutSeconds", "5"), /between 30 and 3600 seconds/);
  await assert.rejects(run(dataDir, "host", "commandTimeoutSeconds", "soon"), /A setting's value is JSON/);
  await assert.rejects(run(dataDir, "host", "pairing", "true"), /Invalid host configuration/);
  await assert.rejects(run(dataDir, "model", "faux-1", "off"), /model takes PROVIDER\/MODEL and on or off/);
  assert.match(await run(dataDir, "model", "faux/faux-1", "off"), /^This host no longer offers faux\/faux-1/);
  await run(dataDir, "create", "Team");
  assert.match(await run(dataDir, "host-commands", "Team", "--sessions", "--days", "3"), /^Every member of that workspace may run host commands on this computer in their own sessions and messages, outside the sandbox, as its user, and start sessions directly on it, for 3 days\.\n/);
  assert.match(await run(dataDir, "host"), /\nHost commands: every member of workspace [A-Za-z0-9_-]{8}, with sessions on the host, until 2\d{3}-[^\n]*\.\n$/);
  await assert.rejects(run(dataDir, "host-commands", "Nowhere"), /No workspace|no such workspace|matches/i);
  assert.match(await run(dataDir, "host-commands", "Team", "--remove"), /^The members of that workspace run no host commands here by that grant any more\. This host keeps 0 grants\.\n$/);
  assert.match(await run(dataDir, "host"), /\n {2}commandTimeoutSeconds {4}900\n[^]*\nTurned off: faux\/faux-1\.\n$/);

  const connector = createConnector({ dataDir, allowFaux: true, unsandboxed: true, localModels: models, browser: { supported: false }, tunnel: { supported: false }, hardware: null, gpu: "render", mesh: loopback });
  t.after(() => connector.stop());
  await connector.start();
  assert.match(await run(dataDir, "host"), /\n {2}commandTimeoutSeconds {4}900\n[^]*\nIt offers 0 models\.\nTurned off: faux\/faux-1\.\n$/, "a running host answers with what it kept while it was stopped");
  assert.equal((await connector.mesh!.sessions.host!.describe()).gpu, undefined, "a host without the sandbox has no GPU to lend: its commands already run on the machine");
  assert.deepEqual(await connector.mesh!.sessions.host!.describe().then(said => [said.config.commandTimeoutSeconds, said.models.length, said.disabledModels.map(model => model.modelId)]), [900, 0, ["faux-1"]]);
  assert.match(await run(dataDir, "model", "faux/faux-1", "on"), /^This host offers faux\/faux-1 again\.\n$/);
  await run(dataDir, "host", "cacheWarming", "false");
  assert.match(await run(dataDir, "host"), /\n {2}cacheWarming {13}false\n[^]*\nIt offers 1 model: faux\/faux-1\.\n$/);
});

test("pikibun connect asks nothing, says that it serves the mesh and whose device it is, and stops when told; a pairing is refused, and said to be gone", { timeout: 120_000, skip: sessions.skip }, async t => {
  const home = await temporary(t);
  const stateDir = join(home, "state");
  await assert.rejects(connectMain(["--allow-faux", "--unsafe-no-sandbox", "--state-dir", stateDir, "--server", "https://pikibun.example"]),
    (error: unknown) => error instanceof ConnectorSetupError && /^--server is gone with the Pikibun server\. A host pairs with nothing now: it serves Pikibun's peer-to-peer network, and "pikibun mesh join CODE"/.test(error.message));
  const child = spawn(process.execPath, ["--import", "tsx", cli, "connect", "--allow-faux", "--unsafe-no-sandbox", "--state-dir", stateDir, "--relay", "none"], {
    cwd: repository, stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}) },
  });
  const exited = new Promise<number | null>(resolve => child.once("exit", resolve));
  t.after(() => { child.kill("SIGKILL"); });
  const lines: string[] = [];
  createInterface({ input: child.stderr, crlfDelay: Infinity }).on("line", line => { lines.push(line); });
  await until(() => Promise.resolve(lines), found => found.some(line => line.startsWith("It is a device of person ")), "the host saying whose device it is", 1200);
  assert.ok(lines.includes(SERVING), lines.join("\n"));
  assert.ok(lines.some(line => line.startsWith("Mesh endpoint: device ")) && lines.some(line => /recovery code/.test(line)), lines.join("\n"));
  assert.ok(!lines.some(line => /Pairing code|Local connector: (connecting|connected)|Settings > Hosts/.test(line)), `it asked for no pairing and connected to nothing:\n${lines.join("\n")}`);
  assert.match(await run(stateDir, "status"), /One of the devices of person [A-Za-z0-9_-]{43}\n[^]*\nRunning as process \d+/);
  await assert.rejects(stat(join(home, ".local", "share", "pikibun", "server")), /ENOENT/, "it started no Pikibun of this computer's own either");
  child.kill("SIGTERM");
  assert.equal(await exited, 0);
  assert.ok(lines.includes("The host stopped."), lines.join("\n"));
});

async function serverLeft(t: TestContext): Promise<{ directory: string; ids: Record<"fay" | "bo" | "cy" | "di" | "other" | "busy", string> }> {
  const directory = await temporary(t);
  const ids = { fay: randomUUID(), bo: randomUUID(), cy: randomUUID(), di: randomUUID(), other: randomUUID(), busy: randomUUID() };
  const service = serverRunner(directory);
  await service.initialize();
  await serverMakes(service, serverBinding(ids.fay, TEAM, fay, "Fay's notes"), "TEST_WRITE fay.txt\nfay wrote this on the Pikibun server");
  await serverMakes(service, serverBinding(ids.bo, TEAM, bo, "Bo's parser"), "TEST_WRITE notes.txt\nbo wrote this on the Pikibun server");
  await serverMakes(service, serverBinding(ids.cy, TEAM, cy, "Cy's draft"));
  await serverMakes(service, serverBinding(ids.di, TEAM, di, "Di's review"));
  await serverMakes(service, serverBinding(ids.busy, TEAM, fay, "Fay's long run"));
  await serverMakes(service, serverBinding(ids.other, OTHER, fay, "In a workspace nobody imported"));
  await service.close();
  await writeFile(join(directory, "runner", "sessions", ids.busy, WORK_MARKER), "");
  return { directory, ids };
}

test("a host gives the sessions a Pikibun server made to the people their owners became, and leaves the others as they are", sessions, async t => {
  const left = await serverLeft(t);
  const { ids } = left;
  const [a, b, c, d] = await Promise.all([host(t, "Fay's host", { directory: left.directory, serves: true }), host(t, "Bo"), host(t, "Cy"), host(t, "Di")]);
  await b.logs.set("name", "Bo of the mesh");
  const serverSession = (id: string) => join(a.directory, "runner", "sessions", id, "binding.json");
  const meshSession = (id: string) => join(a.directory, "mesh", "runner", "sessions", id, "binding.json");

  assert.match(await run(a.directory, "adopt"), new RegExp(`^This host keeps 6 sessions that a Pikibun server made, in ${literal(join(a.directory, "runner"))}:\\n {2}5 of that server's workspace ${TEAM}\\n {4}which no workspace this host keeps was imported from[^\\n]*\\n {2}1 of that server's workspace ${OTHER}\\n`));
  const imported = await run(a.directory, "import", await exported(a.directory, team));
  const ws = workspaceId(imported);
  assert.match(imported, /Its 3 other members join by a code each, with the role they had, which says who they were there[^]*\n {2}collaborator Bo \(bo\)\n {15}github:2\n[^]*\nYou are recorded as who Fay \(fay\) was there/);
  assert.equal(await importedMember((await a.logs.store.workspace(ws))!.settings, fay.id), a.person, "whoever imports is taken to be the file's owner");
  assert.match(await run(a.directory, "adopt"), new RegExp(`5 of that server's workspace ${TEAM}\\n {4}imported here as Team: "pikibun mesh adopt ${ws.slice(0, 8)}" lists them\\n`));

  const plan = await run(a.directory, "adopt", "Team");
  assert.match(plan, new RegExp(`^Team \\(${ws}\\) was imported from https://pikibun\\.example, where it was workspace ${TEAM},\\nby person ${a.person}\\. Its owners say who became whom\\.\\nThis host keeps 5 sessions that Pikibun server made for it:\\n`));
  assert.ok(plan.includes(`  Fay's notes\n    ${ids.fay}, started 2026-10-01T09:00:00.000Z, owned there by github:1\n    would be given to person ${a.person}\n`), plan);
  assert.ok(plan.includes(`  Bo's parser\n    ${ids.bo}, started 2026-10-01T09:00:00.000Z, owned there by github:2\n    stays: nobody is recorded as who its owner there became\n`), plan);
  assert.match(plan, /\n2 would be given and 3 stay as they are\.\n"pikibun mesh adopt [A-Za-z0-9_-]{8} --give" gives them, while the host runs\.[^]*\n"pikibun mesh imported [A-Za-z0-9_-]{8}" lists who became whom\.\n$/);
  assert.equal((await stat(serverSession(ids.fay))).isFile(), true, "listing gives nothing");

  const invited = await run(a.directory, "invite", "Team", "--member", "bo");
  assert.match(invited, /\nIt admits them as collaborator, and whoever uses it is recorded as who Bo \(bo\) was on that Pikibun server\.\n$/);
  await joins(b, invited);
  assert.equal((await b.logs.store.workspace(ws))?.roles[b.person], "collaborator", "with the role the file gave them");
  assert.equal(await importedMember((await b.logs.store.workspace(ws))!.settings, bo.id), b.person, "the member who joined holds the record as soon as they have joined");
  await assert.rejects(run(a.directory, "invite", "Team", "--member", "github:2"), /is recorded as who [A-Za-z0-9_-]{43} was/, "one member of the Pikibun server became one person");
  await assert.rejects(run(a.directory, "invite", "Team", "--member", "nobody-there"), /No member of that Pikibun server's workspace matches/);
  await joins(d, await run(a.directory, "invite", "Team", "--member", "Di"));
  assert.equal((await a.logs.store.workspace(ws))?.roles[d.person], "admin");

  await until(async () => (await d.logs.store.workspace(ws))?.roles[d.person], role => role === "admin", "the admin's host holding the workspace");
  await assert.rejects(run(d.directory, "imported", "Team", "password:cy", d.person), /Only an owner of the workspace says who a member of the Pikibun server became/);
  await assert.rejects(run(d.directory, "invite", "Team", "--member", "password:cy", "--role", "member"), /Only an owner of the workspace/);
  await assert.rejects(d.logs.setWorkspace(ws, await importedMemberKey(cy.id), { member: cy.id, person: d.person }), refused(403), "the log refuses an admin's record, whatever their host is made to sign");
  await assert.rejects(new ImportedMembers(a.logs).set(ws, cy.id, c.person), refused(404, /no role in the workspace/), "nor is someone outside the workspace recorded");
  await d.logs.setWorkspace(ws, "import.source", { server: SERVER, workspace: OTHER, exportedAt: "2026-11-30T00:00:00.000Z" });
  await until(async () => (await a.logs.store.workspace(ws))?.settings["import.source"], value => (value as { workspace?: string } | undefined)?.workspace === OTHER, "the admin's setting reaching the host");
  assert.match(await run(a.directory, "adopt", "Team"), new RegExp(`where it was workspace ${TEAM},\\n[^]*\\nThis host keeps 5 sessions that Pikibun server made for it:\\n`),
    "where a workspace was imported from is what its founding says: nothing set later moves another workspace's sessions into it");

  const listed = await run(a.directory, "imported", "Team");
  assert.ok(listed.includes(`owner        Fay (fay)\n             github:1\n             is person ${a.person}, an owner here\n`), listed);
  assert.ok(listed.includes(`collaborator Bo (bo)\n             github:2\n             is Bo of the mesh, person ${b.person}, a collaborator here\n`), listed);
  assert.ok(listed.includes(`member       Cy (cy)\n             password:cy\n             nobody yet: "pikibun mesh invite ${ws.slice(0, 8)} --member password:cy" shows a code for them\n`), listed);

  await a.logs.setRole(ws, d.person, "none");
  const given = await run(a.directory, "adopt", "Team", "--give");
  assert.ok(given.includes(`  Fay's notes\n    ${ids.fay}, started 2026-10-01T09:00:00.000Z, owned there by github:1\n    given to person ${a.person}\n`), given);
  assert.ok(given.includes(`  Bo's parser\n    ${ids.bo}, started 2026-10-01T09:00:00.000Z, owned there by github:2\n    given to Bo of the mesh, person ${b.person}\n`), given);
  assert.ok(given.includes(`  Cy's draft\n    ${ids.cy}, started 2026-10-01T09:00:00.000Z, owned there by password:cy\n    stays: nobody is recorded as who its owner there became\n`), given);
  assert.ok(given.includes(`  Di's review\n    ${ids.di}, started 2026-10-01T09:00:00.000Z, owned there by github:4\n    stays: the person its owner there became has no role in the workspace now\n`), given);
  assert.ok(given.includes(`  Fay's long run\n    ${ids.busy}, started 2026-10-01T09:00:00.000Z, owned there by github:1\n    stays: it is working. Stop it, or wait for it to finish\n`), given);
  assert.match(given, /\nGave 2 sessions to the people their owners became\. 3 stay as that Pikibun server left them, to give once that changes\.\n/);

  for (const id of [ids.fay, ids.bo]) await assert.rejects(stat(serverSession(id)), /ENOENT/, "a session that was given is no longer among the Pikibun server's");
  for (const id of [ids.cy, ids.di, ids.busy, ids.other]) {
    assert.equal(serverMade(JSON.parse(await readFile(serverSession(id), "utf8")), id)?.session.workspaceId, id === ids.other ? OTHER : TEAM, "the others are as the Pikibun server left them");
  }
  const record = JSON.parse(await readFile(meshSession(ids.bo), "utf8")) as RunnerBinding;
  assert.deepEqual([record.session.workspaceId, record.session.ownerId, record.session.connectorId, record.session.connectorOwnerId, record.owner.gitName, record.owner.env, record.session.title],
    [ws, b.person, a.device, a.person, "Bo of the mesh", {}, "Bo's parser"]);
  assert.deepEqual((await a.sessions.hosted(ws)).map(session => [session.id, session.owner]).sort(), [[ids.bo, b.person], [ids.fay, a.person]].sort());

  const to = a.address();
  const view = await b.sessions.actAt(to, ids.bo, "view", {});
  assert.equal(view.status, 200, JSON.stringify(view.body).slice(0, 300));
  assert.match(texts((view.body as { view: SessionView }).view), /TEST_WRITE notes\.txt[^]*Deterministic test provider result/, "its conversation is the one it had");
  assert.equal(((await b.sessions.actAt(to, ids.bo, "files", { path: "notes.txt" })).body as { files: { text?: string } }).files.text, "bo wrote this on the Pikibun server");
  assert.deepEqual((await b.sessions.actAt(to, ids.bo, "grants")).body, { owner: b.person, grants: [] }, "the session roles a Pikibun server kept aren't on its host, so it has none");
  assert.equal((await b.sessions.actAt(to, ids.bo, "submit", { content: "TEST_READ notes.txt", requestId: "in-the-mesh" })).status, 200);
  const after = await until(async () => ((await b.sessions.actAt(to, ids.bo, "view", {})).body as { view: SessionView }).view,
    found => !found.busy && texts(found).split("Deterministic test provider result").length > 2, "the session working on in the mesh");
  assert.equal(after.owner.id, b.person);
  assert.deepEqual(await b.sessions.actAt(to, ids.bo, "restart"), { status: 200, body: { ok: true, sessionId: ids.bo } }, "its owner is the person its owner became");
  await assert.rejects(a.sessions.actAt(b.address(), ids.bo, "view", {}), refused(404));
  await assert.rejects(c.sessions.actAt(to, ids.bo, "view", {}), refused(403, /doesn't list this device/), "someone outside the workspace reaches nothing of it");
  assert.equal((await b.sessions.actAt(to, ids.fay, "view", {})).status, 200, "a member reads the workspace's sessions, as on the Pikibun server");
  await assert.rejects(b.sessions.actAt(to, ids.cy, "view", {}), refused(404, /no such session for you/), "a session that wasn't given isn't reached over the mesh");
  await a.sessions.share(ws, true);
  await assert.rejects(b.sessions.startAt(to, { workspace: ws, session: ids.cy, title: "In its place", model: faux }), refused(409, /a session with that ID already/),
    "nor is its ID taken by a new session, which would keep it from ever being given");

  assert.match(await run(a.directory, "adopt", "Team", "--give"), /\nGave 0 sessions to the people their owners became\. 3 stay as that Pikibun server left them/, "giving again gives nothing twice");
  await a.logs.setRole(ws, b.person, "owner");
  await until(async () => (await b.logs.store.workspace(ws))?.roles[b.person], role => role === "owner", "the second owner's host learning of it");
  await assert.rejects(run(b.directory, "invite", "Team", "--member", "password:cy"), /doesn't keep the file that workspace was imported from, so say which role to invite them with/);
  const elsewhere = await run(b.directory, "invite", "Team", "--member", "password:cy", "--role", "member");
  assert.match(elsewhere, /^This host doesn't keep the file that workspace was imported from, so "password:cy" is taken as the member's exact ID on that Pikibun server\.\n[^]*\nIt admits them as member, and whoever uses it is recorded as who password:cy was/,
    "another owner's host has the log and not the file");
  await joins(c, elsewhere);
  const known = await run(b.directory, "imported", "Team");
  assert.ok(known.includes("This host doesn't keep the file it was imported from, so only the members someone became are listed, by their ID there.\n")
    && known.includes(`             password:cy\n             password:cy\n             is person ${c.person}, a member here\n`), known);
  await until(async () => importedMember((await a.logs.store.workspace(ws))!.settings, cy.id), person => person === c.person, "the record another owner's host signed reaching the host that gives");
  assert.equal(await a.logs.store.user(c.person), undefined, "the host that gives wasn't the one that admitted them");
  assert.ok((await run(a.directory, "adopt", "Team")).includes(`owned there by password:cy\n    stays: this host doesn't hold the log of the person its owner there became yet ("pikibun mesh sync" fetches it)\n`),
    "a session isn't given to someone whose devices its host couldn't yet tell from a stranger's");
  await a.sync();
  await rm(join(a.directory, "runner", "sessions", ids.busy, WORK_MARKER));
  await mkdir(join(a.directory, "mesh", "runner", "sessions"), { recursive: true });
  await rename(join(a.directory, "runner", "sessions", ids.cy), join(a.directory, "mesh", "runner", "sessions", ids.cy));
  assert.deepEqual((await a.sessions.hosted(ws)).map(session => session.id).sort(), [ids.bo, ids.fay].sort(), "a session that was moved and not yet given a record is nobody's meanwhile");
  const later = await run(a.directory, "adopt", "Team", "--give");
  assert.ok(later.includes(`  Cy's draft\n    ${ids.cy}, started 2026-10-01T09:00:00.000Z, owned there by password:cy\n    given to person ${c.person}\n`), later);
  assert.match(later, /\nGave 2 sessions to the people their owners became\. 1 stays as that Pikibun server left it, to give once that changes\.\n/, "run again after more members joined, it gives theirs, and finishes a giving that was cut short");
  assert.equal((await c.sessions.actAt(to, ids.cy, "view", {})).status, 200);
  assert.equal((await a.sessions.actAt(c.address(), ids.cy, "view", {}).catch(error => (error as MeshError).status)), 404);
  assert.match(await run(a.directory, "adopt"), new RegExp(`^This host keeps 2 sessions that a Pikibun server made[^]*1 of that server's workspace ${TEAM}\\n[^]*1 of that server's workspace ${OTHER}\\n {4}which no workspace this host keeps was imported from`));
  assert.equal((await serverMadeSessions(join(a.directory, "runner"), join(a.directory, "mesh", "runner"))).length, 2);
  assert.deepEqual(await a.sessions.allowed(), []);

  const successor = /continues as ([A-Za-z0-9_-]{43}),/.exec(await run(a.directory, "hand-over", "Team", a.person, "--role", "owner"))![1]!;
  assert.deepEqual((await a.sessions.hosted(successor)).map(session => session.id).sort(), [ids.bo, ids.busy, ids.cy, ids.fay].sort(), "the sessions go with their workspace to the log it continues as");
  await a.logs.setRole(successor, d.person, "member");
  const handed = await run(a.directory, "adopt", "Team", "--give");
  assert.match(handed, new RegExp(`^Team \\(${successor}\\) was imported from https://pikibun\\.example, where it was workspace ${TEAM},\\nby person ${a.person}\\.`), "which still says where the first log was imported from");
  assert.ok(handed.includes(`  Di's review\n    ${ids.di}, started 2026-10-01T09:00:00.000Z, owned there by github:4\n    given to person ${d.person}\n`), handed);
  assert.equal((JSON.parse(await readFile(meshSession(ids.di), "utf8")) as RunnerBinding).session.workspaceId, successor);
});

test("a host's own person brings the sessions they owned on a Pikibun server into a workspace of theirs, from the host or from their app; members' sessions stay", sessions, async t => {
  const left = await serverLeft(t);
  const { ids } = left;
  const [a, phone, b] = await Promise.all([host(t, "Fay's host", { directory: left.directory, serves: true }), host(t, "Fay's phone"), host(t, "Bo")]);
  const code = decodeMeshCode(await a.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  assert.equal(await phone.logs.enrolWith(code), a.person);
  await until(async () => (await a.logs.me()).state.devices.filter(device => device.address).length, count => count >= 2, "each device signing where it is reached");
  const own = async (action: "former-sessions" | "former-bring", body?: unknown, from: Host = phone) => {
    const answer = await askOwn(from.endpoint, a.person, a.address(), action, body, { timeoutMs: 120_000 });
    return [answer.status, answer.body] as const;
  };
  const meshSession = (id: string) => join(a.directory, "mesh", "runner", "sessions", id, "binding.json");

  const listing = await run(a.directory, "bring");
  assert.match(listing, new RegExp(`^The previous version, with a Pikibun server, left 6 sessions on this host, in ${literal(join(a.directory, "runner"))}:\\n`));
  assert.ok(listing.includes(`  Fay's notes\n    ${ids.fay}, started 2026-10-01T09:00:00.000Z, in that server's workspace ${TEAM}, owned there by github:1\n    yours to bring\n`), listing);
  assert.ok(listing.includes(`  In a workspace nobody imported\n    ${ids.other}, started 2026-10-01T09:00:00.000Z, in that server's workspace ${OTHER}, owned there by github:1\n    yours to bring\n`),
    `a session is brought wherever its workspace was, and nobody need import it:\n${listing}`);
  assert.ok(listing.includes(`  Bo's parser\n    ${ids.bo}, started 2026-10-01T09:00:00.000Z, in that server's workspace ${TEAM}, owned there by github:2\n    stays: it was another member's on that Pikibun server, owned there by github:2: "pikibun mesh adopt" gives it to the person they became, once its workspace is imported\n`), listing);
  assert.ok(listing.includes(`  Fay's long run\n    ${ids.busy}, started 2026-10-01T09:00:00.000Z, in that server's workspace ${TEAM}, owned there by github:1\n    stays: it is working, or was when the previous version stopped: let it finish there first\n`), listing);
  assert.match(listing, /\n2 sessions can be brought\. "pikibun mesh bring WORKSPACE SESSION\.\.\." brings them/);

  const [status, said] = await own("former-sessions");
  assert.equal(status, 200, JSON.stringify(said));
  const listed = said as FormerSessions;
  assert.deepEqual(listed.sessions.map(item => parseFormerSession(item)), listed.sessions, "the app reads what the host answers");
  assert.deepEqual(listed.sessions.filter(item => item.outcome === "brings").map(item => item.session).sort(), [ids.fay, ids.other].sort());
  assert.deepEqual(listed.sessions.map(item => item.outcome), ["brings", "brings", "stays", "stays", "stays", "stays"],
    "the ones that can be brought come first, so that ones that stay never hide them past the listing's end");
  await assert.rejects(own("former-sessions", undefined, b), refused(403), "another person's device is answered nothing of it");

  const mine = workspaceId(await run(a.directory, "create", "Mine"));
  const theirs = workspaceId(await run(b.directory, "create", "Theirs"));
  await joins(a, await run(b.directory, "invite", "Theirs", "--role", "viewer"));
  assert.deepEqual(await own("former-bring", { workspace: theirs, sessions: [ids.fay] }), [403, { error: "A viewer of a workspace starts no sessions in it, and is brought none" }]);
  assert.equal((await own("former-bring", { workspace: mine, sessions: [] }))[0], 400);
  assert.equal((await own("former-bring", { workspace: mine, sessions: [ids.fay, ids.fay] }))[0], 400);

  const [broughtStatus, broughtBody] = await own("former-bring", { workspace: mine, sessions: [ids.fay, ids.bo, ids.busy, "no-such-session"] });
  assert.equal(broughtStatus, 200, JSON.stringify(broughtBody));
  const brought = broughtBody as FormerBrought;
  assert.deepEqual([brought.workspace, brought.name], [mine, "Mine"]);
  assert.deepEqual(brought.sessions.map(item => [item.session, item.outcome]), [[ids.fay, "brought"], [ids.bo, "stays"], [ids.busy, "stays"], ["no-such-session", "stays"]]);
  const record = JSON.parse(await readFile(meshSession(ids.fay), "utf8")) as RunnerBinding;
  assert.deepEqual([record.session.workspaceId, record.session.ownerId, record.session.connectorId, record.session.connectorOwnerId, record.owner.env, record.session.title],
    [mine, a.person, a.device, a.person, {}, "Fay's notes"]);
  assert.deepEqual((await own("former-bring", { workspace: mine, sessions: [ids.fay] }))[1], { workspace: mine, name: "Mine", sessions: [{ session: ids.fay, title: "Fay's notes",
    createdAt: "2026-10-01T09:00:00.000Z", workspace: mine, member: a.person, model: faux, outcome: "brought" }] }, "asking again for one already brought says so");
  const view = await phone.sessions.actAt(a.address(), ids.fay, "view", {});
  assert.equal(view.status, 200, JSON.stringify(view.body).slice(0, 300));
  assert.match(texts((view.body as { view: SessionView }).view), /TEST_WRITE fay\.txt[^]*Deterministic test provider result/, "it keeps its conversation");
  assert.equal(((await phone.sessions.actAt(a.address(), ids.fay, "files", { path: "fay.txt" })).body as { files: { text?: string } }).files.text, "fay wrote this on the Pikibun server");

  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name: "Fay's app", relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  assert.equal(await client.enrol(await a.logs.enrolCode()), a.person);
  const door = createMeshDoor({ client, askMs: 5_000 });
  await until(async () => { await client.sync(); return client.ownHosts(); }, hosts => hosts.some(item => item.device === a.device && Boolean(item.address)), "the app knowing where its person's host is reached");
  const shown = await door.api<{ sessions: FormerSession[]; more: number }>(`/api/connectors/${a.device}/former-sessions`);
  assert.deepEqual(shown.sessions.filter(item => item.outcome === "brings").map(item => item.session), [ids.other], "the app lists them as the host answers");
  await assert.rejects(door.api(`/api/connectors/${a.device}/former-sessions`, { method: "POST", body: { workspaceId: mine, sessionIds: [] } }),
    (error: unknown) => error instanceof ApiError && error.status === 400);
  const kept = await door.api<{ workspaceId: string; name: string; sessions: FormerSession[] }>(`/api/connectors/${a.device}/former-sessions`,
    { method: "POST", body: { workspaceId: mine, sessionIds: [ids.bo] } });
  assert.deepEqual([kept.workspaceId, kept.name, kept.sessions.map(item => [item.session, item.outcome])], [mine, "Mine", [[ids.bo, "stays"]]]);
  assert.match(await run(a.directory, "bring", "Mine", ids.other.slice(0, 8)), new RegExp(`^ {2}In a workspace nobody imported\\n {4}${ids.other}\\n {4}brought\\nBrought 1 session into Mine \\(${mine}\\), as yours\\.\\n$`));
  assert.deepEqual((await a.sessions.hosted(mine)).map(session => [session.id, session.owner]).sort(), [[ids.fay, a.person], [ids.other, a.person]].sort());
  assert.match(await run(a.directory, "bring", "Mine", "--all"), /^No session the previous version left on this host can be brought now/);
  assert.match(await run(a.directory, "bring"), /left 4 sessions on this host[^]*\nNone of them can be brought now\.\n$/);
  assert.match(await run(a.directory, "adopt"), new RegExp(`^This host keeps 4 sessions that a Pikibun server made[^]*4 of that server's workspace ${TEAM}\\n`), "what is left is still adopt's to give");
});

test("a host that isn't running lists what it would give and gives nothing, and a workspace that wasn't imported has no session of a Pikibun server", sessions, async t => {
  const left = await serverLeft(t);
  const made = await run(left.directory, "create", "Founded here");
  await assert.rejects(run(left.directory, "adopt", "Founded here"), /wasn't imported from a Pikibun server, so no session a Pikibun server made is its/);
  await assert.rejects(run(left.directory, "imported", workspaceId(made)), /wasn't imported from a Pikibun server/);
  await assert.rejects(run(left.directory, "invite", "Founded here", "--member", "github:2"), /wasn't imported from a Pikibun server/);
  const imported = await run(left.directory, "import", await exported(left.directory, team), "--as", "none");
  assert.match(imported, /Its 4 members join by a code each[^]*\nA code admits who was its owner there as an admin: "pikibun mesh role" makes them an owner after\.\nNobody is recorded as who you were there\./);
  const ws = workspaceId(imported);
  assert.match(await run(left.directory, "adopt", ws), /\n0 would be given and 5 stay as they are\.\n/);
  const person = /person ([A-Za-z0-9_-]{43})\n/.exec(await run(left.directory, "status"))![1]!;
  assert.match(await run(left.directory, "imported", ws, "fay", person), new RegExp(`^Recorded that ${person} is who Fay \\(fay\\) was on that Pikibun server\\.\\n`));
  assert.match(await run(left.directory, "adopt", ws), /\n2 would be given and 3 stay as they are\.\n/);
  await assert.rejects(run(left.directory, "adopt", ws, "--give"), /This host gives sessions while it runs \("pikibun connect", or the app's host\)/);
  assert.match(await run(left.directory, "imported", ws, "github:1", "none"), /^Nobody is recorded as who Fay \(fay\) became any more\.\n/);
  assert.match(await run(left.directory, "adopt", ws), /\n0 would be given and 5 stay as they are\.\n/);
  await assert.rejects(run(left.directory, "import", await exported(left.directory, team), "--as", "nobody-there"), /No member in that file matches "nobody-there"/);
  assert.equal((await run(left.directory, "workspaces")).split("\n").filter(line => line.startsWith("Team: ")).length, 1, "a member the file doesn't list founds nothing");

  const shown = Promise.withResolvers<string>();
  let output = "";
  const waiting = meshMain(["invite", ws, "--member", "bo", "--state-dir", left.directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => {
    output += text;
    if (/^mesh-join1\./m.test(output)) shown.resolve(output);
  }, 30_000);
  const peer = await host(t, "Bo");
  await joins(peer, await shown.promise);
  await waiting;
  assert.match(output, /No host is running here[^]*The code was used\.\nIt admits them as collaborator, and whoever uses it is recorded as who Bo \(bo\) was on that Pikibun server\.\n$/);
  assert.ok((await run(left.directory, "imported", ws)).includes(`collaborator Bo (bo)\n             github:2\n             is person ${peer.person}, a collaborator here\n`),
    "the command that answers for a host that isn't running records who used its code");

  const second = workspaceId(await run(left.directory, "import", await exported(left.directory, team)));
  assert.match(await run(left.directory, "adopt"), new RegExp(`5 of that server's workspace ${TEAM}\\n {4}imported here as Team: "pikibun mesh adopt (${ws.slice(0, 8)}|${second.slice(0, 8)})" lists them\\n`
    + ` {4}imported here as Team: "pikibun mesh adopt (${ws.slice(0, 8)}|${second.slice(0, 8)})" lists them\\n {4}More than one workspace here says it was imported from that one`),
    "where two workspaces say they were imported from one, the host's person is told, and chooses by its ID");
  await assert.rejects(run(left.directory, "adopt", "Team"), /More than one workspace matches "Team": give more of its ID/);
});

test("a session stays, with the reason said, where another connection of the computer may have it or its host can't run it", sessions, async t => {
  const directory = await temporary(t);
  const ids = { portable: randomUUID(), model: randomUUID(), plain: randomUUID() };
  const service = serverRunner(directory);
  await service.initialize();
  await serverMakes(service, serverBinding(ids.portable, TEAM, fay, "Portable", { portable: true }));
  const other = serverBinding(ids.model, TEAM, fay, "On a model that went");
  await serverMakes(service, { ...other, model: { ...other.model, modelId: "faux-2" } });
  await serverMakes(service, serverBinding(ids.plain, TEAM, fay, "Plain"));
  await service.close();
  const a = await host(t, "Fay's host", { directory, serves: true });
  const ws = workspaceId(await run(directory, "import", await exported(directory, team)));
  const given = await run(directory, "adopt", ws, "--give");
  assert.ok(given.includes(`owned there by github:1\n    stays: it is a portable session, which another connection of this computer may have open\n`), given);
  assert.ok(given.includes(`owned there by github:1\n    stays: this host doesn't offer its model now (faux/faux-2)\n`), given);
  assert.match(given, /\nGave 1 session to the people their owners became\. 2 stay as that Pikibun server left them/);
  assert.deepEqual((await a.sessions.hosted(ws)).map(session => session.id), [ids.plain]);
});

test("a session in the sandbox is given with its files, a packed one still packed, and one that runs on the host itself only to the host's own person", sandboxed, async t => {
  const directory = await temporary(t);
  const chosen = await temporary(t);
  const ids = { open: randomUUID(), packed: randomUUID(), onHost: randomUUID(), theirs: randomUUID() };
  const service = serverRunner(directory, { unsandboxed: false });
  await service.initialize();
  await serverMakes(service, serverBinding(ids.open, TEAM, fay, "In the sandbox"), "TEST_WRITE kept.txt\nwritten in the sandbox");
  const packed = serverBinding(ids.packed, TEAM, fay, "Archived");
  await serverMakes(service, packed, "TEST_WRITE packed.txt\nwritten before it was packed");
  assert.equal((await service.pack(ids.packed, await ticket(packed, "pack"))).packed, true);
  await serverMakes(service, serverBinding(ids.onHost, TEAM, fay, "On the host", { hostEnvironment: true, hostDirectory: chosen }), "TEST_WRITE there.txt\nwritten in a folder its owner chose");
  await serverMakes(service, serverBinding(ids.theirs, TEAM, bo, "A member's, on the host", { hostEnvironment: true }));
  await service.close();
  const a = await host(t, "Fay's host", { directory, serves: true, sandboxed: true });
  const ws = workspaceId(await run(directory, "import", await exported(directory, team)));
  assert.match(await run(directory, "adopt", ws, "--give"), /\nGave 3 sessions to the people their owners became\. 1 stays as that Pikibun server left it, to give once that changes\.\n/);
  const folder = join(directory, "mesh", "runner", "sessions");
  assert.equal((await stat(join(folder, ids.packed, "sandbox.pack"))).isFile(), true, "a packed session is still packed");
  await assert.rejects(stat(join(folder, ids.packed, "sandbox")), /ENOENT/);
  const peer = await host(t, "Peer");
  await joins(peer, await run(directory, "invite", ws, "--role", "admin"));
  await run(directory, "imported", ws, "bo", peer.person);
  assert.match(await run(directory, "adopt", ws, "--give"), /\n {4}stays: it runs directly on this computer, which only its host's own person's sessions do\nGave 0 sessions/);
  assert.equal((await a.sessions.actAt(peer.address(), ids.onHost, "view", {}).catch(error => (error as MeshError).status)), 404);
  assert.equal((await peer.sessions.actAt(a.address(), ids.onHost, "submit", { content: "TEST_READ there.txt", requestId: "on-the-host" })).status, 200);
  await until(async () => ((await peer.sessions.actAt(a.address(), ids.onHost, "view", {})).body as { view: SessionView }).view,
    view => !view.busy && /Deterministic test provider result:\s+written in a folder its owner chose/.test(texts(view)), "the host's own person's session working on, in the folder it had");
  const to = a.address();
  assert.match(texts(((await peer.sessions.actAt(to, ids.packed, "view", {})).body as { view: SessionView }).view), /TEST_WRITE packed\.txt/);
  assert.deepEqual(await peer.sessions.actAt(to, ids.packed, "files", { path: "packed.txt" }), { status: 409, body: { error: "This session's files are packed. Unarchive it to use them" } });
  assert.equal(((await peer.sessions.actAt(to, ids.open, "files", { path: "kept.txt" })).body as { files: { text?: string } }).files.text, "written in the sandbox");
  assert.equal((await peer.sessions.actAt(to, ids.open, "submit", { content: "TEST_READ kept.txt", requestId: "after" })).status, 200);
  await until(async () => ((await peer.sessions.actAt(to, ids.open, "view", {})).body as { view: SessionView }).view,
    view => !view.busy && /Deterministic test provider result:\s+written in the sandbox/.test(texts(view)), "the sandboxed session working on in the mesh");
});
