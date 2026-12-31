import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createConnector } from "../apps/runner/src/connector.js";
import { HostExtensions } from "../apps/runner/src/extensions/host.js";
import { ExtensionStore } from "../apps/runner/src/extensions/store.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { SessionListings } from "../apps/runner/src/mesh/session-listings.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { refChecks } from "../apps/runner/src/mesh/remote-refs.js";
import { admission, RunnerRuntime } from "../apps/runner/src/mesh/runtime.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { ApiError, type Api } from "../packages/client/src/api.js";
import { createViewCache, startLiveSession, type LiveSession, type StreamStatus } from "../packages/client/src/live-session.js";
import { createMeshDoor, parseMeshSessionName, type MeshDeviceRow, type MeshDoor, type MeshHost, type MeshMember, type MeshWorkspace } from "../packages/client/src/mesh-api.js";
import type { MeshOffer } from "../packages/client/src/mesh-names.js";
import { MeshClient, type MeshClientOptions } from "../packages/client/src/mesh-client.js";
import { listSessions } from "../packages/shared/src/mesh-asks.js";
import { newBrowserKey } from "../packages/shared/src/mesh-keys.js";
import { meshMap } from "../packages/client/src/mesh-map.js";
import { sessionBranchName } from "../packages/shared/src/git-push.js";
import { decodeMeshCode, type MeshModel, type MeshRequest } from "../packages/shared/src/mesh.js";
import { trustedHostKey } from "../packages/shared/src/mesh-trust.js";
import { meshRepositoryValue, repositorySettingKey } from "../packages/shared/src/mesh-workspace.js";
import { memberTools } from "../packages/shared/src/mesh-sessions.js";
import { sealSudoPassword } from "../packages/shared/src/sudo-seal.js";
import { memoryStorage, type MeshStorage } from "../packages/shared/src/mesh-storage.js";
import type { ToolGroupSettings } from "../packages/shared/src/tool-groups.js";
import type { WorkspaceAgentList } from "../packages/shared/src/workspace-agents.js";
import type { ModelDefinition, Schedule, SessionRecord, SessionView, UserProfile } from "../packages/shared/src/types.js";
import { bash, git, linuxSandboxMissing } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const bounded = { timeout: 120_000 };
const sessions = { timeout: 300_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };

setTimeout(() => { process.stderr.write("tests/mesh-app.test.ts: still running after 600s\n"); process.exit(1); }, 600_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-app.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, options: { serves?: boolean; models?: MeshModel[]; enrol?: string } = {}): Promise<Host> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-app-host-")));
  await chmod(directory, 0o700);
  const remove = () => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const mesh = await HostMesh.start(directory, {
    ...loopback, syncMs: 3_600_000, name, ...(options.enrol ? { enrol: options.enrol } : {}),
    ...(options.serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve(options.models ?? [fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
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

interface App extends MeshDoor {
  client: MeshClient;
  storage: MeshStorage;
}

async function app(t: TestContext, name: string, storage: MeshStorage = memoryStorage(), extra: Partial<Pick<MeshClientOptions, "kind" | "device">> = {}): Promise<App> {
  const client = await MeshClient.open({ transport: irohTransport(), storage, name, ...loopback, background: false, here: false, ...extra });
  t.after(() => client.close());
  return { client, storage, ...createMeshDoor({ client, askMs: 1_500 }) };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 400): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const refused = (status: number, code: string, said?: RegExp) => (error: unknown) => error instanceof ApiError && error.status === status && error.code === code && (!said || said.test(error.message));

const post = <T>(api: Api, path: string, body: unknown = {}) => api<T>(path, { method: "POST", body });
const put = <T>(api: Api, path: string, body: unknown = {}) => api<T>(path, { method: "PUT", body });

test("a device is nobody's until it founds a person or is enrolled, and then its door answers for its person and their devices", bounded, async t => {
  const [tablet, phone] = await Promise.all([app(t, "Tablet"), app(t, "Phone")]);
  await assert.rejects(tablet.api("/api/me"), refused(401, "nobody", /enrol it by a code/));
  await assert.rejects(tablet.api("/api/workspaces"), refused(401, "nobody"));

  const made = await tablet.client.found();
  const me = await tablet.api<{ user: UserProfile }>("/api/me");
  assert.deepEqual(me.user, { id: made.person, username: null, githubId: null, githubLogin: null, displayName: "", gitName: "", gitEmail: `${made.person}@person.pikibun.invalid`, env: {}, githubConnected: false });
  assert.equal((await tablet.api<{ user: UserProfile }>("/api/me", { method: "PATCH", body: { displayName: " Ana ", gitName: "Ana", gitEmail: me.user.gitEmail, env: {} } })).user.displayName, "Ana");
  assert.equal("environment" in (await tablet.client.preferences()), false, "saving a profile without an environment keeps none");
  const committing = (await tablet.api<{ user: UserProfile }>("/api/me", { method: "PATCH", body: { gitName: "Ana B.", gitEmail: "ana@example.com" } })).user;
  assert.deepEqual([committing.displayName, committing.gitName, committing.gitEmail], ["Ana", "Ana B.", "ana@example.com"], "the name and address a person commits with are settings of their log");
  await assert.rejects(tablet.api("/api/me", { method: "PATCH", body: { gitEmail: "not an address" } }), refused(400, "invalid_input"));
  await assert.rejects(tablet.api("/api/me", { method: "PATCH", body: { gitName: "Ana <a@b.c>" } }), refused(400, "invalid_input"));
  assert.deepEqual((await tablet.api<{ user: UserProfile }>("/api/me", { method: "PATCH", body: { gitName: "Ana", gitEmail: "" } })).user.gitEmail, `${made.person}@person.pikibun.invalid`, "and without them a person commits by their name, at an address that is nobody's");
  await assert.rejects(tablet.api("/api/me", { method: "PATCH", body: { env: { APP_TOKEN: "x" } } }), refused(400, "invalid_input", /Credentials belong in connected accounts/), "a secret goes in no environment");
  await assert.rejects(tablet.api("/api/me", { method: "PATCH", body: { env: { HOME: "/tmp" } } }), refused(400, "invalid_input", /start with APP_/));
  await assert.rejects(tablet.api("/api/me", { method: "PATCH", body: { shell: "zsh" } }), refused(400, "invalid_input"));
  const environment = (await tablet.api<{ user: UserProfile }>("/api/me", { method: "PATCH", body: { env: { APP_TEAM: "platform", APP_REGION: "eu" } } })).user.env;
  assert.deepEqual(environment, { APP_REGION: "eu", APP_TEAM: "platform" }, "a person's environment is one of their private preferences");
  assert.deepEqual((await tablet.api<{ preferences: Record<string, unknown> }>("/api/me/preferences")).preferences.environment, { APP_REGION: "eu", APP_TEAM: "platform" });
  assert.deepEqual((await tablet.api<{ user: UserProfile }>("/api/me", { method: "PATCH", body: { env: {} } })).user.env, {}, "and an empty one clears it");
  assert.equal((await tablet.client.preferences()).environment, null);
  assert.equal("instructions" in (await tablet.client.preferences()), false, "saving a profile without instructions keeps none");
  const told = (await tablet.api<{ user: UserProfile }>("/api/me", { method: "PATCH", body: { instructions: " Answer briefly.\r\nRun the tests. " } })).user;
  assert.equal(told.instructions, "Answer briefly.\nRun the tests.", "a person's own instructions are one of their private preferences");
  assert.equal((await tablet.client.preferences()).instructions, "Answer briefly.\nRun the tests.");
  await put(tablet.api, "/api/me/preferences", { instructions: "Answer briefly.\r\nRun the tests.\n" });
  const kept = (await tablet.client.preferences()).instructions;
  await tablet.api("/api/me", { method: "PATCH", body: { instructions: "Answer briefly.\nRun the tests." } });
  assert.equal((await tablet.client.preferences()).instructions, kept, "saving the same text again writes nothing, however it was kept");
  await assert.rejects(tablet.api("/api/me", { method: "PATCH", body: { instructions: "x".repeat(8001) } }), refused(400, "invalid_input", /at most 8000/));
  await assert.rejects(tablet.api("/api/me", { method: "PATCH", body: { instructions: 7 } }), refused(400, "invalid_input"));
  assert.equal("instructions" in (await tablet.api<{ user: UserProfile }>("/api/me", { method: "PATCH", body: { instructions: "" } })).user, false, "and empty ones clear them");
  assert.equal((await tablet.client.preferences()).instructions, null);

  assert.deepEqual(await tablet.api("/api/me/recovery"), { made: true, kept: true }, "the recovery code is shown only when it is asked for");
  assert.deepEqual(await tablet.api("/api/me/recovery?show=1"), { made: true, kept: true, code: made.recoveryCode });

  const offered = await post<{ code: string; expiresAt: string }>(tablet.api, "/api/me/devices/codes");
  assert.equal(decodeMeshCode(offered.code)?.kind, "enrol");
  const minutes = (Date.parse(offered.expiresAt) - Date.now()) / 60_000;
  assert.ok(minutes > 14 && minutes <= 15, offered.expiresAt);
  assert.deepEqual(await post(tablet.api, "/api/codes/open", { code: offered.code }), { open: true });
  assert.equal(await phone.client.enrol(offered.code), made.person);
  assert.deepEqual(await post(tablet.api, "/api/codes/open", { code: offered.code }), { open: false }, "a code works once, and the device that showed it knows when");

  const listed = await tablet.api<{ devices: MeshDeviceRow[]; enrols: boolean; recovery: boolean }>("/api/me/devices");
  assert.deepEqual(listed.devices.map(device => [device.name, device.kind, device.you, device.removable]), [["Tablet", "app", true, true], ["Phone", "app", false, true]]);
  assert.deepEqual([listed.enrols, listed.recovery], [true, true]);
  const seen = await phone.api<{ devices: MeshDeviceRow[] }>("/api/me/devices");
  assert.deepEqual(seen.devices.map(device => [device.name, device.you, device.removable]), [["Tablet", false, false], ["Phone", true, true]], "a device removes the ones enrolled after it, and itself");
  assert.equal((await phone.api<{ user: UserProfile }>("/api/me")).user.displayName, "Ana");
  await assert.rejects(phone.api(`/api/me/devices/${tablet.client.device}`, { method: "DELETE" }), refused(403, "refused"));

  assert.ok(listed.devices.every(device => device.reached), "only a host says where it is reached: an app is asked on the connection it opened");
  const browsers = await post<{ code: string }>(tablet.api, "/api/me/devices/codes", { enrols: "browser" });
  assert.equal(decodeMeshCode(browsers.code)?.kind, "enrol");
  assert.notEqual(browsers.code, offered.code);
  const removed = await tablet.api<{ told: { peers: number; reached: number } }>(`/api/me/devices/${phone.client.device}`, { method: "DELETE" });
  assert.deepEqual(removed.told, { peers: 1, reached: 1 }, "a removal says how many of the devices it was told to it reached");
  await until(() => phone.client.identity(), found => found?.enrolled === false, "the removed device hearing of it");
  assert.equal((await tablet.api<{ devices: MeshDeviceRow[] }>("/api/me/devices")).devices.length, 1);

  assert.deepEqual(await tablet.api("/api/me/recovery", { method: "DELETE" }), { forgotten: true });
  assert.deepEqual(await tablet.api("/api/me/recovery?show=1"), { made: true, kept: false });
});

test("a host is renamed for its person's devices, from one of them or by starting it under a new name, and a rename from elsewhere outlives a start under its old one", bounded, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-app-host-")));
  await chmod(directory, 0o700);
  let current: HostMesh | undefined;
  t.after(async () => {
    await current?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const start = async (name: string) => {
    await current?.close();
    current = undefined;
    current = await HostMesh.start(directory, { ...loopback, syncMs: 3_600_000, name });
    return current;
  };
  const ownName = async (mesh: HostMesh) => (await mesh.logs.me()).state.devices.find(device => device.key === mesh.device)?.name;
  let laptop = await start("Laptop");
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await laptop.logs.enrolCode());
  const named = async () => {
    await ana.client.sync();
    return (await ana.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors.find(item => item.id === laptop.device)?.name;
  };
  assert.equal(await named(), "Laptop");

  assert.deepEqual(await ana.api(`/api/connectors/${laptop.device}`, { method: "PATCH", body: { name: " Studio Mac " } }), { ok: true });
  assert.equal(await named(), "Studio Mac");
  await until(() => ownName(laptop), name => name === "Studio Mac", "the host hearing of its new name");
  await assert.rejects(ana.api(`/api/connectors/${laptop.device}`, { method: "PATCH", body: { name: "  " } }), refused(400, "invalid_input"));
  await assert.rejects(ana.api(`/api/connectors/${laptop.device}`, { method: "PATCH", body: { name: "x".repeat(101) } }), refused(400, "invalid_input"));
  await assert.rejects(ana.api(`/api/connectors/${ana.client.device}`, { method: "PATCH", body: { name: "Mine" } }), refused(403, "refused"), "an app is no host");

  laptop = await start("Laptop");
  assert.equal(await ownName(laptop), "Studio Mac", "started under the name it was last started with, it keeps the one it was given since");
  laptop = await start("Desk");
  assert.equal(await ownName(laptop), "Desk", "started under a new name, it takes it");
  await ana.client.logs.pull(laptop.endpoint.address(), [laptop.person]);
  assert.equal((await ana.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors.find(item => item.id === laptop.device)?.name, "Desk", "and its person's other devices take it from its log");
  laptop = await start("Desk");
  assert.equal(await ownName(laptop), "Desk");
});

test("an app describes its person's host, and a workspace's owner accepts that or writes another from theirs", bounded, async t => {
  const [ana, bo, box] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone"), host(t, "Box")]);
  await ana.client.found();
  await bo.client.enrol(await box.logs.enrolCode());
  const ws = (await post<{ workspace: MeshWorkspace }>(ana.api, "/api/workspaces", { name: "Studio" })).workspace.id;
  await bo.client.join((await post<{ code: string }>(ana.api, `/api/workspaces/${ws}/invitations`, { role: "member" })).code);
  const describe = (body: unknown, door = bo) => door.api(`/api/connectors/${box.device}`, { method: "PATCH", body: body as Record<string, unknown> });
  assert.deepEqual(await describe({ description: "Two GPUs" }), { ok: true });
  const seen = async (door: App) => (await door.api<{ connectors: MeshHost[] }>(`/api/workspaces/${ws}/connectors`)).connectors.find(item => item.id === box.device)?.mesh.descriptions?.[ws];
  assert.deepEqual(await seen(bo), { owners: "Two GPUs", waiting: true });
  assert.equal((await bo.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors.find(item => item.id === box.device)?.name, "Box", "describing it leaves its name");
  await until(async () => { await ana.client.sync(); return seen(ana); }, found => found?.owners === "Two GPUs", "the workspace's owner hearing of the description");

  const path = `/api/workspaces/${ws}/connectors/${box.device}/description`;
  await assert.rejects(put(bo.api, path, { accept: "Two GPUs" }), refused(403, "refused"));
  await assert.rejects(put(ana.api, path, { accept: "One GPU" }), (error: unknown) => error instanceof ApiError && error.status === 409);
  await assert.rejects(put(ana.api, path, { accept: "Two GPUs", text: "Both" }), refused(400, "invalid_input"));
  await put(ana.api, path, { accept: "Two GPUs" });
  assert.deepEqual(await seen(ana), { text: "Two GPUs", from: "owner", owners: "Two GPUs" });
  await put(ana.api, path, { text: "Renders only" });
  assert.deepEqual(await seen(ana), { text: "Renders only", from: "workspace", owners: "Two GPUs" });
  await ana.api(path, { method: "DELETE" });
  assert.deepEqual(await seen(ana), { owners: "Two GPUs", waiting: true });

  await assert.rejects(describe({ description: "Mine" }, ana), refused(403, "refused"));
  await assert.rejects(describe({}), refused(400, "invalid_input"));
  await assert.rejects(describe({ description: 7 }), refused(400, "invalid_input"));
  await describe({ description: null });
  await until(async () => { await bo.client.sync(); return seen(bo); }, found => found === undefined, "the host's owner hearing that the workspace took its own words back");
});

test("workspaces, members, roles, invitations, tool groups and a hand-over are read from the logs and signed into them", bounded, async t => {
  const [ana, bo, cy] = await Promise.all([app(t, "Ana's tablet"), app(t, "Bo's phone"), host(t, "Cy's host")]);
  const [first, second] = [await ana.client.found(), await bo.client.found()];
  await ana.client.setName("Ana");
  await bo.client.setName("Bo");
  await cy.logs.set("name", "Cy");

  const shared = async (door: App) => (await door.api<{ workspaces: MeshWorkspace[] }>("/api/workspaces")).workspaces.filter(item => !item.personal);
  assert.deepEqual((await ana.api<{ workspaces: MeshWorkspace[] }>("/api/workspaces")).workspaces, [{ id: first.person, name: "Personal", ownerId: first.person, role: "owner", members: 1, first: true, personal: true }],
    "a person with no workspace has their personal sessions listed, which are in none");
  const founded = await post<{ workspace: MeshWorkspace }>(ana.api, "/api/workspaces", { name: "Studio" });
  const ws = founded.workspace.id;
  assert.deepEqual(founded.workspace, { id: ws, name: "Studio", ownerId: first.person, role: "owner", members: 1, first: true });
  await assert.rejects(post(ana.api, "/api/workspaces", { name: "" }), refused(400, "invalid_input"));
  assert.equal((await ana.api<{ workspace: MeshWorkspace }>(`/api/workspaces/${ws}`, { method: "PATCH", body: { name: "Atelier" } })).workspace.name, "Atelier");

  const invitation = await post<{ code: string; role: string }>(ana.api, `/api/workspaces/${ws}/invitations`, { role: "collaborator" });
  assert.equal(decodeMeshCode(invitation.code)?.kind, "join");
  await assert.rejects(post(bo.api, "/api/workspaces/join", { code: await ana.client.enrolCode() }), refused(400, "invalid_input", /enrols a device/));
  assert.deepEqual(await post(bo.api, "/api/workspaces/join", { code: invitation.code }), { workspace: ws, role: "collaborator", workspaceId: ws });
  await assert.rejects(post(bo.api, "/api/workspaces/join", { code: invitation.code }), refused(403, "refused"), "an invitation works once");
  assert.deepEqual((await shared(bo)).map(item => [item.id, item.name, item.role, item.first]), [[ws, "Atelier", "collaborator", false]]);
  await assert.rejects(post(bo.api, `/api/workspaces/${ws}/invitations`, { role: "member" }), refused(403, "refused"));
  assert.deepEqual(await cy.logs.join(decodeMeshCode((await post<{ code: string }>(ana.api, `/api/workspaces/${ws}/invitations`, { role: "member" })).code) as never), { workspace: ws, role: "member" });

  const members = (await ana.api<{ members: MeshMember[] }>(`/api/workspaces/${ws}/members`)).members;
  assert.deepEqual(members.map(member => [member.userId, member.role, member.displayName, member.you, member.devices]),
    [[first.person, "owner", "Ana", true, 1], [second.person, "collaborator", "Bo", false, 1], [cy.person, "member", "Cy", false, 1]]);
  const told = await ana.api<{ told: { peers: number; reached: number } }>(`/api/workspaces/${ws}/members/${second.person}`, { method: "PATCH", body: { role: "admin" } });
  assert.ok(told.told.reached >= 1, JSON.stringify(told));
  await until(() => shared(bo), found => found[0]?.role === "admin", "the promotion reaching the member's app");
  await assert.rejects(ana.api(`/api/workspaces/${ws}/members/${second.person}`, { method: "PATCH", body: { role: "king" } }), refused(400, "invalid_input"));
  await assert.rejects(bo.api(`/api/workspaces/${ws}/members/${first.person}`, { method: "DELETE" }), refused(403, "refused"), "nobody changes a senior");

  const groups = await post<ToolGroupSettings>(ana.api, `/api/workspaces/${ws}/tool-groups`, { name: "Read only", tools: ["ls", "read"] });
  assert.deepEqual(groups.groups.map(group => [group.id, group.name, group.tools]), [["tools.group.read-only", "Read only", ["ls", "read"]]]);
  assert.equal(groups.admin, true);
  const placed = await ana.api<ToolGroupSettings>(`/api/workspaces/${ws}/members/${cy.person}/tool-group`, { method: "PUT", body: { groupId: "tools.group.read-only" } });
  assert.equal(placed.members.find(member => member.userId === cy.person)?.groupId, "tools.group.read-only");
  await assert.rejects(ana.api(`/api/workspaces/${ws}/members/${second.person}/tool-group`, { method: "PUT", body: { groupId: "tools.group.read-only" } }), refused(400, "invalid_input", /owners and admins/));
  const read = await until(async () => { const state = await cy.logs.store.workspace(ws); return state && memberTools(state, cy.person); }, found => found?.name === "Read only", "the host reading its person's tool group from the log");
  assert.deepEqual(read?.tools, ["ls", "read"], "a host decides a member's tools from what the app signed");
  const emptied = await ana.api<ToolGroupSettings>(`/api/workspaces/${ws}/members/${cy.person}/tool-group`, { method: "PUT", body: { groupId: null } });
  assert.equal(emptied.members.find(member => member.userId === cy.person)?.groupId, null);
  assert.deepEqual((await ana.api<ToolGroupSettings>(`/api/workspaces/${ws}/tool-groups/tools.group.read-only`, { method: "DELETE" })).groups, []);

  const other = (await post<{ workspace: MeshWorkspace }>(ana.api, "/api/workspaces", { name: "Zoo" })).workspace.id;
  const ordered = await ana.api<{ workspaces: MeshWorkspace[] }>("/api/workspaces/order", { method: "PUT", body: { workspaceIds: [other, ws] } });
  assert.deepEqual(ordered.workspaces.map(item => item.name), ["Personal", "Zoo", "Atelier"], "personal sessions stay first");
  const hidden = await ana.api<{ workspaces: MeshWorkspace[] }>(`/api/workspaces/${other}/hidden`, { method: "PUT", body: { hidden: true } });
  assert.deepEqual(hidden.workspaces.map(item => [item.name, item.hidden === true]), [["Personal", false], ["Zoo", true], ["Atelier", false]]);
  await assert.rejects(put(ana.api, `/api/workspaces/${first.person}/hidden`, { hidden: true }), refused(409, "personal"), "and can't be hidden");
  await assert.rejects(ana.api(`/api/workspaces/${first.person}`, { method: "PATCH", body: { name: "Mine" } }), refused(409, "personal", /in no workspace/), "nor renamed, as they are in no workspace");
  await assert.rejects(post(ana.api, `/api/workspaces/${first.person}/invitations`, { role: "member" }), refused(409, "personal"));
  assert.match((await ana.storage.keep.read("preferences.json"))!, /"workspaceOrder"/, "the order and what is hidden are kept on the device, in no log");
  assert.deepEqual((await shared(bo)).map(item => item.name), ["Atelier"]);

  await ana.api(`/api/workspaces/${ws}/members/${cy.person}`, { method: "DELETE" });
  await until(() => cy.logs.workspaces(), found => found.every(item => item.role === undefined), "the removed member's host hearing of it");
  await bo.api(`/api/workspaces/${ws}/members/${second.person}`, { method: "DELETE" });
  await until(() => ana.api<{ members: MeshMember[] }>(`/api/workspaces/${ws}/members`), found => found.members.length === 1, "the owner's app hearing that a member left");
  assert.deepEqual(await shared(bo), [], "a workspace someone left is no longer in their list");

  const again = await post<{ code: string }>(ana.api, `/api/workspaces/${ws}/invitations`, { role: "admin" });
  await post(bo.api, "/api/workspaces/join", { code: again.code });
  await assert.rejects(post(bo.api, `/api/workspaces/${ws}/hand-over`, { member: second.person }), refused(403, "refused", /first owner/));
  const handed = await post<{ successor: string }>(ana.api, `/api/workspaces/${ws}/hand-over`, { member: second.person, former: "member" });
  const mine = await until(() => shared(bo), found => found[0]?.id === handed.successor, "the new first owner's app following the successor");
  assert.deepEqual(mine.map(item => [item.id, item.name, item.role, item.first, item.continues]), [[handed.successor, "Atelier", "owner", true, ws]]);
  const followed = (await ana.api<{ workspaces: MeshWorkspace[] }>("/api/workspaces")).workspaces.find(item => item.name === "Atelier");
  assert.deepEqual([followed?.id, followed?.role, followed?.first], [handed.successor, "member", false], "the workspace it became is listed in the old one's place");
  assert.deepEqual((await ana.api<{ members: MeshMember[] }>(`/api/workspaces/${ws}/members`)).members.map(member => [member.displayName, member.role]), [["Bo", "owner"], ["Ana", "member"]],
    "and a name that carries the old ID leads to it");
});

test("a person offers their host to a workspace from an app, and an owner or admin answers the offer from theirs", bounded, async t => {
  const [mine, theirs] = await Promise.all([host(t, "My host"), host(t, "Their host")]);
  const [phone, tablet] = await Promise.all([app(t, "My phone"), app(t, "Their tablet")]);
  await phone.client.enrol(await mine.logs.enrolCode());
  await tablet.client.enrol(await theirs.logs.enrolCode());
  const ws = await mine.logs.foundWorkspace("Team");
  await theirs.logs.join(decodeMeshCode(await mine.logs.inviteCode(ws, "member")) as never);
  const share = (door: App, device: string, method: "PUT" | "DELETE") => door.api<{ shared: { offered: boolean; accepted: boolean } }>(`/api/connectors/${device}/shares/${ws}`, { method, body: {} });
  const offersOf = (door: App) => door.api<{ offers: MeshOffer[]; answers: boolean }>(`/api/workspaces/${ws}/offers`);
  const hostsOf = async (door: App) => (await door.api<{ connectors: MeshHost[] }>(`/api/workspaces/${ws}/connectors`)).connectors;
  for (const door of [phone, tablet]) {
    await until(async () => { await door.client.sync(); return door.client.hosts(ws).catch(() => []); }, found => found.length === 2 && found.every(item => item.address), "an app learning of the workspace and its two hosts");
  }
  assert.deepEqual(await offersOf(tablet), { offers: [], answers: false });

  await assert.rejects(share(tablet, mine.device, "PUT"), refused(403, "refused", /its own person/), "nobody offers someone else's host");
  assert.deepEqual((await share(tablet, theirs.device, "PUT")).shared, { offered: true, accepted: false }, "a member offers their host, and it waits for an answer");
  const waiting = await until(() => offersOf(phone), found => found.offers.length === 1, "the owner's app hearing of the offer");
  assert.equal(waiting.answers, true);
  const offer = waiting.offers[0]!;
  assert.deepEqual({ ...offer, id: "", name: "" }, {
    id: "", name: "", kind: "host", memberId: theirs.person, memberName: theirs.person.slice(0, 8), state: "offered", mine: false, host: { id: theirs.device, name: "Their host" }, value: { kind: "host", device: theirs.device },
  });
  assert.equal((await offersOf(tablet)).offers[0]!.mine, true);
  assert.deepEqual((await hostsOf(tablet)).map(item => [item.name, item.workspaceIds, item.mesh.offers]).sort(), [["My host", [], undefined], ["Their host", [], { [ws]: "offered" }]]);
  await assert.rejects(tablet.api(`/api/workspaces/${ws}/offers/${offer.id}`, { method: "PUT", body: { answer: "accepted" } }), refused(403, "refused"), "a member answers no offer");
  await assert.rejects(phone.api(`/api/workspaces/${ws}/offers/${offer.id}`, { method: "PUT", body: { answer: "yes" } }), refused(400, "invalid_input"));

  await phone.api(`/api/workspaces/${ws}/offers/${offer.id}`, { method: "PUT", body: { answer: "accepted" } });
  await until(() => theirs.sessions.shared(), shared => shared.includes(ws), "the offered host hearing that it was accepted");
  const accepted = await until(() => offersOf(tablet), found => found.offers[0]?.state === "accepted", "the member's app hearing of the answer");
  assert.equal(accepted.offers[0]!.byName, mine.person.slice(0, 8));
  await until(() => hostsOf(tablet), found => found.some(item => item.id === theirs.device && item.workspaceIds.includes(ws)), "the host shown as shared with the workspace");

  assert.deepEqual((await share(phone, mine.device, "PUT")).shared, { offered: true, accepted: true }, "an owner's own host is accepted as it is offered");
  await until(() => mine.sessions.shared(), shared => shared.includes(ws), "the owner's host hearing of its own offer");
  assert.deepEqual((await share(phone, mine.device, "DELETE")).shared, { offered: false, accepted: false });
  await until(() => mine.sessions.shared(), shared => !shared.includes(ws), "the owner's host hearing that its offer was withdrawn");
  await phone.api(`/api/workspaces/${ws}/offers/${offer.id}`, { method: "PUT", body: { answer: "disallowed" } });
  await until(() => theirs.sessions.shared(), shared => !shared.includes(ws), "the offered host hearing that it was disallowed");
  assert.deepEqual((await offersOf(phone)).offers.map(item => [item.host?.name, item.state]), [["Their host", "disallowed"]]);

  await theirs.logs.lendCredential(ws, { id: "a".repeat(16), provider: "github", host: "github.com", account: "bo", repositories: ["acme/*"], writes: false }, true);
  const lent = await until(() => offersOf(phone), found => found.offers.some(item => item.kind === "credential"), "the owner's app hearing of a credential a member lends");
  assert.deepEqual(lent.offers.filter(item => item.kind === "credential").map(item => [item.credential, item.state, item.memberId, item.host]),
    [[{ host: "github.com", account: "bo", writes: false, repositories: ["acme/*"] }, "offered", theirs.person, undefined]], "what is lent is named, and nothing of its token is");
});

test("a workspace's repositories and its network policy are settings of its log, which its owners and admins write from the app", bounded, async t => {
  const [owner, member] = await Promise.all([app(t, "Owner's phone"), app(t, "Member's phone")]);
  await owner.client.found();
  await member.client.found();
  const ws = await owner.client.foundWorkspace("Team");
  await member.client.join(await owner.client.invite(ws, "member"));
  const repositories = (door: App) => door.api<{ repositories: { id: string; provider: string; host: string; fullName: string; ref: string; lfs: boolean }[]; required: boolean; sources: number }>(`/api/workspaces/${ws}/repositories`);
  assert.deepEqual(await repositories(owner), { repositories: [], required: false, sources: 0 });
  assert.deepEqual(await owner.api(`/api/workspaces/${ws}/network-policy`), { policy: { mode: "open", domains: [], packageRegistries: true }, packageRegistryDomains: (await import("../packages/shared/src/network.js")).packageRegistryDomains });

  const added = await post<{ repository: { id: string; fullName: string; provider: string; ref: string } }>(owner.api, `/api/workspaces/${ws}/repositories`, { address: "https://github.com/OpenCara/pikibun.git", ref: "main" });
  assert.deepEqual([added.repository.provider, added.repository.fullName, added.repository.ref], ["github", "OpenCara/pikibun", "main"]);
  assert.match(added.repository.id, /^[0-9a-f]{16}$/);
  await post(owner.api, `/api/workspaces/${ws}/repositories`, { provider: "gitlab", host: "gitlab.example.org", fullName: "team/tools/cli", lfs: true });
  await assert.rejects(post(owner.api, `/api/workspaces/${ws}/repositories`, { address: "git@github.com:opencara/Pikibun.git" }), refused(409, "refused", /already/), "a repository is the workspace's once, however it is written");
  await assert.rejects(post(owner.api, `/api/workspaces/${ws}/repositories`, { address: "not a repository" }), refused(400, "invalid_input"));
  await assert.rejects(post(owner.api, `/api/workspaces/${ws}/repositories`, { address: "https://github.com/a/b", ref: "a..b" }), refused(400, "refused"));
  await assert.rejects(post(member.api, `/api/workspaces/${ws}/repositories`, { address: "https://github.com/a/b" }), refused(403, "refused"), "a member adds none");
  const listed = await until(() => repositories(member), found => found.repositories.length === 2, "the member's app hearing of the repositories");
  assert.deepEqual(listed.repositories.map(item => [item.host, item.fullName, item.ref, item.lfs]), [["github.com", "OpenCara/pikibun", "main", false], ["gitlab.example.org", "team/tools/cli", "HEAD", true]]);
  assert.equal(listed.sources, 2);

  const lfs = await owner.api<{ repository: { lfs: boolean } }>(`/api/workspaces/${ws}/repositories/${added.repository.id}/lfs`, { method: "PUT", body: { enabled: true } });
  assert.equal(lfs.repository.lfs, true);
  const protectedBranch = await owner.api<{ repository: { forbidDefaultBranchPush?: boolean; forbidDefaultBranch?: boolean } }>(`/api/workspaces/${ws}/repositories/${added.repository.id}/push-policy`, { method: "PUT", body: { forbidDefaultBranch: true } });
  assert.equal(protectedBranch.repository.forbidDefaultBranchPush ?? protectedBranch.repository.forbidDefaultBranch, true, "an owner forbids pushes to a repository's default branch in its setting");
  await assert.rejects(owner.api(`/api/workspaces/${ws}/repositories/${added.repository.id}/push-policy`, { method: "PUT", body: { forbidDefaultBranch: "yes" } }), refused(400, "invalid_input"));
  await assert.rejects(member.api(`/api/workspaces/${ws}/repositories/${added.repository.id}/push-policy`, { method: "PUT", body: { forbidDefaultBranch: false } }), refused(403, "refused"), "a member changes none");
  await owner.api(`/api/workspaces/${ws}/repositories/${added.repository.id}`, { method: "DELETE" });
  await assert.rejects(owner.api(`/api/workspaces/${ws}/repositories/${added.repository.id}`, { method: "DELETE" }), refused(404, "refused"));
  assert.deepEqual((await repositories(owner)).repositories.map(item => item.fullName), ["team/tools/cli"]);

  const policy = { mode: "allowlist", domains: ["docs.example.org", "*.example.net"], packageRegistries: false };
  assert.deepEqual((await owner.api<{ policy: unknown }>(`/api/workspaces/${ws}/network-policy`, { method: "PUT", body: policy })).policy, policy);
  await assert.rejects(owner.api(`/api/workspaces/${ws}/network-policy`, { method: "PUT", body: { mode: "allowlist", domains: ["not a domain"], packageRegistries: true } }), refused(400, "refused", /Invalid domain/));
  await assert.rejects(member.api(`/api/workspaces/${ws}/network-policy`, { method: "PUT", body: policy }), refused(403, "refused"));
  await until(() => member.api<{ policy: unknown }>(`/api/workspaces/${ws}/network-policy`), found => JSON.stringify(found.policy) === JSON.stringify(policy), "the member's app hearing of the policy");
});

function texts(view: SessionView): string {
  return view.entries.map(entry => entry.text).join("\n");
}

async function shown(door: MeshDoor, session: string, done: (view: SessionView) => boolean): Promise<SessionView> {
  const stop = new AbortController();
  const giveUp = setTimeout(() => stop.abort(), 60_000);
  let held: SessionView | undefined;
  try {
    await door.follow(session, followed => {
      held = followed.view;
      if (done(followed.view)) stop.abort();
    }, { signal: stop.signal });
  } finally {
    clearTimeout(giveUp);
  }
  assert.ok(held && done(held), `the view never showed what was waited for: ${held ? texts(held).slice(0, 2000) : "no view"}`);
  return held;
}

interface Followed {
  live: LiveSession;
  record: () => SessionRecord | null | undefined;
  view: () => SessionView | null | undefined;
  statuses: StreamStatus[];
  errors: string[];
}

function live(door: MeshDoor, session: string, options: { hidden?: () => boolean; visibility?: Set<() => void>; cache?: ReturnType<typeof createViewCache> } = {}): Followed {
  let record: SessionRecord | null | undefined;
  let view: SessionView | null | undefined;
  const statuses: StreamStatus[] = [];
  const errors: string[] = [];
  const started = startLiveSession(session, {
    session: value => { record = value; }, view: value => { view = value; }, error: value => { if (value) errors.push(value); }, status: value => { if (statuses.at(-1) !== value) statuses.push(value); },
  }, {
    api: door.api, follow: (name, shown, followOptions) => door.follow(name, shown, followOptions), hidden: options.hidden ?? (() => false),
    onVisibilityChange: listener => { options.visibility?.add(listener); return () => options.visibility?.delete(listener); },
    ...(options.cache ? { cache: options.cache } : {}),
  });
  return { live: started, record: () => record, view: () => view, statuses, errors };
}

test("a person's personal sessions are in no workspace: they run on their own host, as them, and are answered to their own devices alone, a browser only reading them", sessions, async t => {
  const mine = await host(t, "My host", { serves: true });
  const theirs = await host(t, "Their host", { serves: true });
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await mine.logs.enrolCode());
  await bo.client.enrol(await theirs.logs.enrolCode());
  const person = mine.person;
  await until(async () => { await ana.client.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 1 && Boolean(hosts[0]!.address), "the app knowing where its person's host is reached");

  const [personal] = (await ana.api<{ workspaces: MeshWorkspace[] }>("/api/workspaces")).workspaces;
  assert.deepEqual([personal?.id, personal?.name, personal?.personal], [person, "Personal", true]);
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${person}/models`), found => found.models.length > 0, "the person's own host offering its models there");
  assert.deepEqual(offered.models.map(model => [model.connectorId, model.modelId]), [[mine.device, "faux-1"]], "only the person's own hosts are asked");
  assert.deepEqual((await ana.api<{ members: MeshMember[] }>(`/api/workspaces/${person}/members`)).members.map(member => [member.userId, member.role, member.you]), [[person, "owner", true]]);
  for (const read of ["extensions", "attachments", "transcripts", "network-policy", "repositories", "connectors"]) await ana.api(`/api/workspaces/${person}/${read}`);
  for (const settings of ["network", "network/link", "relays", "export"]) {
    await assert.rejects(ana.api(`/api/workspaces/${person}/${settings}`), refused(409, "personal"), "what only a workspace has is refused, saying why");
  }

  const made = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: person, modelId: offered.models[0]!.id, title: "Mine alone" })).session;
  assert.deepEqual([made.workspaceId, made.ownerId, made.connectorId], [person, person, mine.device]);
  await post(ana.api, `/api/sessions/${made.id}/submit`, { content: "TEST_IDENTITY", requestId: "personal" });
  await until(() => ana.api<{ view: SessionView }>(`/api/sessions/${made.id}/view`), found => !found.view.busy && /Deterministic test provider result/.test(found.view.entries.map(entry => entry.text).join("\n")), "the personal session answering");
  assert.ok((await ana.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.some(item => item.id === made.id && item.workspaceId === person), "it is listed with the person's other sessions");

  const boPerson = theirs.person;
  const team = await mine.logs.foundWorkspace("Team");
  await bo.client.join(await mine.logs.inviteCode(team, "admin"));
  await mine.sessions.share(team, true);
  assert.equal((await mine.sessions.workspace(person)).ownerPrivate, true, "sudo takes its person's password in their personal sessions");
  assert.equal((await mine.sessions.workspace(team)).ownerPrivate, undefined, "and not in a workspace someone else is in");
  for (const asked of [person, boPerson]) {
    await assert.rejects(listSessions(bo.client.endpoint, boPerson, mine.address(), asked, { timeoutMs: 5_000 }), (error: unknown) => (error as { status?: number }).status === 404,
      "another member of a workspace the host's person is in is answered nothing of them, and has none of their own on a host that isn't theirs");
  }
  await assert.rejects(bo.client.start(mine.address(), { workspace: boPerson, title: "Theirs on mine", model: { provider: "faux", modelId: "faux-1" } }), (error: unknown) => (error as { status?: number }).status === 404);
  assert.deepEqual((await bo.api<{ models: ModelDefinition[] }>(`/api/workspaces/${boPerson}/models`)).models.map(model => model.connectorId), [theirs.device], "each person's personal sessions are on their own hosts");

  const tab = await app(t, "Ana's browser", memoryStorage(), { kind: "browser", device: await newBrowserKey() });
  await tab.client.enrol(await mine.logs.enrolCode("browser"));
  const shown = (await tab.api<{ workspaces: MeshWorkspace[] }>("/api/workspaces")).workspaces[0];
  assert.deepEqual([shown?.id, shown?.role], [person, "viewer"], "a browser is shown them as a viewer, so the app starts nothing there from it");
  const read = await until(() => tab.api<{ view: SessionView }>(`/api/sessions/${made.id}/view`).catch(() => undefined), found => found !== undefined, "the browser reading the personal session");
  assert.ok(read!.view.entries.length > 0);
  await assert.rejects(post(tab.api, `/api/sessions/${made.id}/submit`, { content: "TEST_IDENTITY", requestId: "from-a-page" }), refused(403, "refused", /browser reads your personal sessions/), "a browser sends them nothing");
  await assert.rejects(post(tab.api, "/api/sessions", { workspaceId: person, modelId: offered.models[0]!.id }), (error: unknown) => error instanceof ApiError && error.status === 403 && /browser reads/.test(error.message), "nor starts one");
  const id = parseMeshSessionName(made.id)!.session;
  for (const action of ["unarchive", "pack", "archive"] as const) {
    await assert.rejects(tab.client.act(mine.address(), id, action, {}), (error: unknown) => (error as { status?: number }).status === 403, `nor ${action}s one, though that only reads or manages`);
  }
  const moved = await ana.client.act(mine.address(), id, "handover", { to: theirs.device });
  assert.deepEqual([moved.status, /isn't moved to another host/.test(String((moved.body as { error?: string }).error))], [409, true], "a personal session stays on its host");
});

test("sudo's prompt reaches the host's own person in their own session, who answers it where they are alone, and nobody else is shown it", sessions, async t => {
  const mine = await host(t, "My host", { serves: true });
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await mine.logs.enrolCode());
  await bo.client.found();
  const solo = await mine.logs.foundWorkspace("Solo");
  await until(async () => { await ana.client.sync(); return (await ana.api<{ workspaces: MeshWorkspace[] }>("/api/workspaces")).workspaces; }, found => found.some(item => item.id === solo && item.members === 1), "the app knowing the workspace its person is alone in");
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${solo}/models`), found => found.models.length > 0, "the host offering its models there");
  const made = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: solo, modelId: offered.models[0]!.id, title: "As root" })).session;
  const path = `/api/sessions/${made.id}`;
  const followed = live(ana, made.id);
  t.after(() => followed.live.stop());
  const asks = (requestId: string) => post(ana.api, `${path}/submit`, { content: "TEST_BASH GITHUB_TOKEN=hunter2hunter2 \"$SUDO_ASKPASS\" 'Password:'", requestId });

  await asks("first");
  const waiting = await until(async () => followed.view(), view => Boolean(view?.sudo), "the followed view showing sudo's prompt");
  const prompt = waiting!.sudo!;
  assert.deepEqual([waiting!.activity, prompt.prompt], ["waiting", "Password:"]);
  assert.match(prompt.command ?? "", /SUDO_ASKPASS/);
  assert.doesNotMatch(prompt.command ?? "", /hunter2hunter2/, "a secret in the command is hidden, as in the transcript");
  assert.equal((await ana.api<{ view: SessionView }>(`${path}/view`)).view.sudo?.id, prompt.id);
  assert.deepEqual(await post(ana.api, `${path}/sudo`, { id: prompt.id, sealed: await sealSudoPassword(prompt.key!, prompt.id, "s3cret pass") }), { answered: true });
  const answered = await until(async () => followed.view(), view => Boolean(view && !view.busy && !view.sudo), "the prompt going once it is answered");
  assert.match(answered!.entries.map(entry => entry.text).join("\n"), /\[sudo password\]/, "the command got the password, and its output doesn't show it");

  await asks("second");
  const again = await until(async () => followed.view(), view => Boolean(view?.sudo), "sudo asking again");
  await bo.client.join(await mine.logs.inviteCode(solo, "admin"));
  await until(async () => { await bo.client.sync(); return bo.api<{ view: SessionView }>(`${path}/view`).catch(() => undefined); }, found => found?.view.activity === "waiting" && found.view.sudo === undefined,
    "another member seeing that the session waits, and not sudo's prompt");
  const theirs = live(bo, made.id);
  t.after(() => theirs.live.stop());
  assert.equal((await until(async () => theirs.view(), view => Boolean(view), "another member following the session"))!.sudo, undefined);
  await assert.rejects(post(ana.api, `${path}/sudo`, { id: again!.sudo!.id, sealed: await sealSudoPassword(again!.sudo!.key!, again!.sudo!.id, "s3cret pass") }), refused(403, "refused", /a workspace you are alone in/), "no password is taken once someone else is in the workspace");
  assert.deepEqual(await post(ana.api, `${path}/sudo`, { id: again!.sudo!.id, decline: true }), { answered: true });
  await until(async () => followed.view(), view => Boolean(view && !view.busy && !view.sudo), "the declined prompt going");
});

test("a host keeps its own settings, and changes them and its models for its person's devices alone", sessions, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-app-settings-")));
  await chmod(directory, 0o700);
  const store = new ExtensionStore(join(directory, "fake-extensions"), async (args, cwd) => {
    const spec = args.at(-1)!;
    const name = spec.slice(0, spec.lastIndexOf("@"));
    if (name !== "pi-team") throw new Error(`no package ${name}`);
    await mkdir(join(cwd, "node_modules", name), { recursive: true });
    await writeFile(join(cwd, "node_modules", name, "package.json"), JSON.stringify({ name, version: "1.0.0", pi: { extensions: ["./index.js"] } }));
    await writeFile(join(cwd, "node_modules", name, "index.js"), "export default function () {}");
    const manifest = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
    manifest.dependencies[name] = "1.0.0";
    await writeFile(join(cwd, "package.json"), JSON.stringify(manifest));
  });
  const provided: string[][] = [];
  const connector = createConnector({
    dataDir: directory, allowFaux: true, unsandboxed: true, browser: { supported: false }, tunnel: { supported: false }, hardware: null, version: "9.9.9",
    extensions: new HostExtensions(store, { remoteInstalls: true }),
    localModels: { manifest: () => Promise.resolve([{ ...fauxModel, contextWindow: 32_000 }, { ...fauxModel, modelId: "faux-2", name: "A second one" }]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }),
      provide: wanted => { provided.push(wanted.map(item => item.source)); return Promise.resolve(wanted.map(item => ({ source: item.source, providers: ["team-proxy"] }))); } },
    acquireLease: () => Promise.resolve(() => Promise.resolve()), mesh: { ...loopback, syncMs: 3_600_000, name: "My host" },
  });
  t.after(async () => { await connector.stop(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  await connector.start();
  const mine = connector.mesh!;
  const other = await host(t, "Their host");
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await mine.logs.enrolCode());
  await bo.client.enrol(await other.logs.enrolCode());
  await until(async () => { await ana.client.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 1 && Boolean(hosts[0]!.address), "the app knowing where its person's host is reached");

  const listed = async () => (await ana.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors.find(item => item.id === mine.device)!;
  const first = await until(listed, row => row?.config !== undefined, "the host saying what its settings are");
  assert.deepEqual([first.online, first.version, first.capabilities.hostConfig, first.capabilities.unsandboxed, first.capabilities.platform], [true, "9.9.9", true, true, process.platform]);
  assert.equal(first.capabilities.fakeIpTunnels, true, "its owner can trust a fake-IP proxy, which its MCP servers are reached through");
  assert.deepEqual([first.capabilities.extensions, first.capabilities.builtinExtensions, first.capabilities.requiredExtensions, first.capabilities.extensionModels, first.capabilities.modelCalls],
    [true, true, true, true, undefined], "it runs extensions, and its owner can let one provide its models, which the app then offers to tick; with no model registry, none calls its models");
  assert.equal(first.capabilities.extensionFileWorkspaces, true, "it takes the workspaces a shared file goes to, so the app may write them");
  assert.deepEqual([first.config!.commandTimeoutSeconds, first.config!.builtinExtensions, first.config!.repositoryCache, first.config!.cacheWarming], [3600, ["pi:tool-search"], "off", true],
    "a host that was told nothing has the settings a new host had");
  assert.deepEqual([first.models.map(model => model.modelId), first.disabledModels], [["faux-1", "faux-2"], []]);

  const at = `/api/connectors/${mine.device}`;
  const changed = await ana.api<{ config: MeshHost["config"] }>(`${at}/config`, { method: "PATCH", body: { commandTimeoutSeconds: 600, cacheWarming: false, builtinExtensions: [] } });
  assert.deepEqual([changed.config!.commandTimeoutSeconds, changed.config!.cacheWarming, changed.config!.builtinExtensions, changed.config!.serviceLifetimeSeconds], [600, false, [], first.config!.serviceLifetimeSeconds]);
  assert.deepEqual((await listed()).config, changed.config);
  const kept = JSON.parse(await readFile(join(directory, "mesh", "host.json"), "utf8")) as { version: number; config: Record<string, unknown> };
  assert.deepEqual([kept.version, kept.config], [1, { commandTimeoutSeconds: 600, cacheWarming: false, builtinExtensions: [] }], "it keeps what it was told, and no more, in a file of its own");
  await assert.rejects(ana.api(`${at}/config`, { method: "PATCH", body: { commandTimeoutSeconds: 5 } }), refused(400, "refused", /between 30 and 3600 seconds/));
  await assert.rejects(ana.api(`${at}/config`, { method: "PATCH", body: { nonsense: true } }), refused(400, "refused", /Invalid host configuration/));
  assert.equal((await listed()).config!.commandTimeoutSeconds, 600);
  const trusted = await ana.api<{ config: MeshHost["config"] }>(`${at}/config`, { method: "PATCH", body: { fakeIpTunnels: true } });
  assert.equal(trusted.config!.fakeIpTunnels, true, "its owner trusts its fake-IP proxy from the app");
  assert.equal((await listed()).config!.fakeIpTunnels, true);
  assert.equal((await ana.api<{ config: MeshHost["config"] }>(`${at}/config`, { method: "PATCH", body: { fakeIpTunnels: false } })).config!.fakeIpTunnels, false);

  const off = await ana.api<{ models: MeshModel[]; disabledModels: MeshModel[] }>(`${at}/models`, { method: "PATCH", body: { provider: "faux", modelId: "faux-2", enabled: false } });
  assert.deepEqual([off.models.map(model => model.modelId), off.disabledModels.map(model => model.modelId)], [["faux-1"], ["faux-2"]]);
  const ws = await mine.logs.foundWorkspace("Team");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding its person's workspace");
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  assert.deepEqual(offered.models.map(model => model.modelId), ["faux-1"], "a model its host turned off is offered to nobody");
  type Reported = { hosts: { id: string; report?: { installed: { source: string }[]; remoteInstalls: boolean; autoCache?: boolean }; availability?: Record<string, { status: string }> }[] };
  const reported = (await ana.api<Reported>(`/api/workspaces/${ws}/extensions`)).hosts.find(item => item.id === mine.device)!;
  assert.ok(reported.report?.installed.some(item => item.source === "piki:git"), "the person's own host says which extensions it has");
  assert.deepEqual([reported.report!.autoCache, reported.report!.remoteInstalls], [false, true], "a host without the sandbox fetches nothing, and takes installs from its person's apps");
  assert.deepEqual([reported.availability?.["piki:git"]?.status, reported.availability?.["npm:pi-web-access@0.46.0"]?.status], ["installed", "missing"],
    "each of the workspace's extensions is installed on it, fetched on first use, or missing");

  const requests = `/api/connectors/${mine.device}/extensions/requests`;
  const installed = await ana.api<{ done: boolean; report?: { installed: { source: string }[] } }>(requests, { method: "POST", body: { action: "install", source: "npm:pi-team@1.0.0" } });
  assert.equal(installed.done, true, "the app asks the person's own host to install an extension, and it is done when the host answers");
  assert.ok(installed.report?.installed.some(item => item.source === "npm:pi-team@1.0.0"));
  const marked = await ana.api<{ config: MeshHost["config"] }>(`/api/connectors/${mine.device}/config`, { method: "PATCH", body: { modelExtensions: ["npm:pi-team@1.0.0"] } });
  assert.deepEqual(marked.config!.modelExtensions, ["npm:pi-team@1.0.0"], "its owner marks an installed extension to provide models");
  await until(() => Promise.resolve(provided.at(-1)), last => last?.[0] === "npm:pi-team@1.0.0", "the host applying the extension it was told provides models");
  await put(ana.api, `/api/workspaces/${ws}/extensions`, { source: "npm:pi-team@1.0.0", enabled: true, tools: "automatic", settings: {} });
  await put(ana.api, `/api/workspaces/${ws}/extensions`, { source: "piki:auto-mode", enabled: true, tools: "automatic", settings: {} });
  const listedAfter = (await ana.api<Reported>(`/api/workspaces/${ws}/extensions`)).hosts.find(item => item.id === mine.device)!;
  assert.equal(listedAfter.availability?.["npm:pi-team@1.0.0"]?.status, "installed");
  assert.equal(listedAfter.availability?.["piki:auto-mode"], undefined, "auto mode runs in Pikibun itself: no host has it or lacks it");
  type HostPage = { role: string; fixed?: boolean; automaticTools: boolean; requests: unknown[]; report?: { installed: { source: string }[] };
    workspaces: { id: string; extensions: { source: string; availability: { status: string } }[] }[] };
  const page = await ana.api<HostPage>(`/api/connectors/${mine.device}/extensions`);
  assert.deepEqual([page.role, page.fixed, page.automaticTools, page.requests], ["owner", true, false, []], "the host's own page: its settings for extensions are its connector's");
  assert.ok(page.report?.installed.some(item => item.source === "npm:pi-team@1.0.0"));
  const team = page.workspaces.find(item => item.id === ws);
  assert.deepEqual(["npm:pi-team@1.0.0", "npm:pi-web-access@0.46.0"].map(source => team?.extensions.find(item => item.source === source)?.availability.status), ["installed", "missing"],
    "and which of each workspace's extensions it has");
  assert.ok(!team?.extensions.some(item => item.source === "piki:auto-mode"), "leaving out those that run in Pikibun itself");
  const personal = page.workspaces.find(item => item.id !== ws);
  assert.equal(personal?.extensions.find(item => item.source === "npm:pi-web-access@0.46.0")?.availability.status, "missing",
    "its person's personal sessions are listed too: they run the starter set");
  await assert.rejects(bo.api(`/api/connectors/${mine.device}/extensions`), refused(403, "refused"), "another person's app reads nothing of this host's extensions");
  await assert.rejects(ana.api(requests, { method: "POST", body: { action: "install", source: "npm:nothing-here@1.0.0" } }), refused(400, "refused", /no package nothing-here/),
    "an install that fails says why");
  await assert.rejects(ana.api(requests, { method: "POST", body: { action: "install", source: "piki:git" } }), refused(400, "refused", /built into the connector/));
  await assert.rejects(ana.api(requests, { method: "POST", body: { action: "upgrade", source: "npm:pi-team@1.0.0" } }), refused(400, "invalid_input"));
  await assert.rejects(bo.api(requests, { method: "POST", body: { action: "install", source: "npm:pi-team@1.0.0" } }), refused(403, "refused"),
    "another person's app installs nothing on this host");
  const removed = await ana.api<{ report?: { installed: { source: string }[] } }>(requests, { method: "POST", body: { action: "remove", source: "npm:pi-team@1.0.0" } });
  assert.ok(!removed.report?.installed.some(item => item.source === "npm:pi-team@1.0.0"), "and removes one");
  await assert.rejects(ana.client.start(mine.address(), { workspace: ws, title: "On a model that is off", model: { provider: "faux", modelId: "faux-2" } }), (error: unknown) => /offers no such model/.test((error as Error).message));
  await assert.rejects(ana.api(`${at}/models`, { method: "PATCH", body: { provider: "faux", enabled: false } }), refused(400, "refused", /provider and modelId/));
  assert.deepEqual((await ana.api<{ models: MeshModel[] }>(`${at}/models`, { method: "PATCH", body: { provider: "faux", modelId: "faux-2", enabled: true } })).models.map(model => model.modelId), ["faux-1", "faux-2"]);

  const home = await ana.api<{ directories: { path: string; home: string; problem?: string; entries?: unknown[] } }>(`${at}/directories`);
  assert.equal(home.directories.path, home.directories.home, "with no path, a host lists its user's home");
  const hidden = await ana.api<{ directories: { problem?: string } }>(`${at}/directories?path=${encodeURIComponent(directory)}`);
  assert.equal(hidden.directories.problem, "refused", "its own state is never browsed");

  const row = (await ana.api<{ connectors: MeshHost[] }>(`/api/workspaces/${ws}/connectors`)).connectors.find(item => item.id === mine.device)!;
  assert.deepEqual([row.hostSessions, row.capabilities.unsandboxed, row.capabilities.hostDirectoryBrowser], [undefined, true, true], "a host with no sandbox has no other place to offer a session");
  const windowed = row.models.find(model => model.modelId === "faux-1");
  assert.equal(windowed?.contextWindow, 32_000, "the workspace's host list carries its person's own host's context window, which New Session's warning and the model menu read");
  assert.equal(windowed?.compactsAt, (await listed()).models.find(model => model.modelId === "faux-1")?.compactsAt, "and where it compacts, as Settings shows it");
  assert.equal(windowed?.compactsAt !== undefined, true);
  await assert.rejects(post(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, hostEnvironment: true }), refused(409, "refused", /has no sandbox, so every session on it already runs directly/));
  await assert.rejects(post(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, hostDirectory: directory }), refused(400, "invalid_input", /runs directly on its host/));

  for (const path of [`${at}/config`, `${at}/models`]) {
    await assert.rejects(bo.api(path, { method: "PATCH", body: { cacheWarming: true } }), refused(403, "refused", /its own person's/), "another person's device changes nothing of it");
  }
  await assert.rejects(bo.api(`${at}/directories`), refused(403, "refused"));
  await assert.rejects(bo.client.askOwn(mine.device, "host"), (error: unknown) => /isn't one of your hosts/.test((error as Error).message));
  await assert.rejects(ana.api(`/api/connectors/${other.device}/config`, { method: "PATCH", body: { cacheWarming: true } }), refused(403, "refused"));
  assert.equal((await bo.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors.find(item => item.id === other.device)?.config, undefined, "a host that runs no sessions has no settings to tell");
});

test("a person's session runs directly on their own sandboxed host, in the folder they choose, and no other member's does", { timeout: 300_000, skip: linuxSandboxMissing() ?? false }, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-app-on-host-")));
  await chmod(directory, 0o700);
  const chosen = await realpath(await mkdtemp(join(tmpdir(), "mesh-app-chosen-")));
  const connector = createConnector({
    dataDir: directory, allowFaux: true, browser: { supported: false }, tunnel: { supported: false }, hardware: null, gpu: "render",
    localModels: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
    acquireLease: () => Promise.resolve(() => Promise.resolve()), mesh: { ...loopback, syncMs: 3_600_000, name: "My host" },
  });
  t.after(async () => { await connector.stop(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); await rm(chosen, { recursive: true, force: true }); });
  await connector.start();
  const mine = connector.mesh!;
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await mine.logs.enrolCode());
  await bo.client.found();
  const ws = await mine.logs.foundWorkspace("Team");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding its person's workspace");
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  const row = await until(async () => (await ana.api<{ connectors: MeshHost[] }>(`/api/workspaces/${ws}/connectors`)).connectors.find(item => item.id === mine.device), found => found?.hostSessions === true, "the host saying it has a sandbox");
  assert.deepEqual([row!.capabilities.sandbox, row!.capabilities.ownerHostSessions, row!.capabilities.hostDirectoryBrowser, row!.hostCommandAccess], [true, true, true, "owner"]);
  assert.equal(row!.capabilities.extensionModels, undefined, "a host whose models take no extension's providers doesn't offer Provide models");
  assert.equal(row!.capabilities.gpu, "render", "a sandboxed host with a GPU render device says so, so its settings let its owner lend it");
  await assert.rejects(post(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, hostEnvironment: true, hostDirectory: "relative/path" }), refused(400, "invalid_input"));

  const onHost = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, title: "On the computer itself", hostEnvironment: true, hostDirectory: chosen })).session;
  await post(ana.api, `/api/sessions/${onHost.id}/submit`, { content: "TEST_WRITE where.txt\nin the folder its owner chose", requestId: "on-host" });
  await until(() => ana.api<{ view: SessionView }>(`/api/sessions/${onHost.id}/view`), found => !found.view.busy && /Deterministic test provider result/.test(found.view.entries.map(entry => entry.text).join("\n")), "the session's answer");
  assert.equal(await readFile(join(chosen, "where.txt"), "utf8"), "in the folder its owner chose", "it works in the folder its person named, on the host itself");

  const inSandbox = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, title: "In the sandbox" })).session;
  await post(ana.api, `/api/sessions/${inSandbox.id}/submit`, { content: "TEST_WRITE inside.txt\nin the sandbox", requestId: "sandboxed" });
  await until(() => ana.api<{ view: SessionView }>(`/api/sessions/${inSandbox.id}/view`), found => !found.view.busy && /Deterministic test provider result/.test(found.view.entries.map(entry => entry.text).join("\n")), "the sandboxed session's answer");
  await assert.rejects(readFile(join(chosen, "inside.txt"), "utf8"), /ENOENT/, "a session that didn't ask for the host runs in the sandbox as before");
  const between = mine.sessions.authority();
  const inSandboxId = parseMeshSessionName(inSandbox.id)!.session;
  const fromSandbox = (requestId: string, request: Record<string, unknown>) => between.crossSessions({ id: inSandboxId, workspace: ws, owner: mine.person, title: "In the sandbox", createdAt: new Date().toISOString(), model: faux },
    { sessionId: inSandboxId, actorId: mine.person, admissionId: admission(inSandboxId, mine.person, requestId), callId: requestId, action: "create", ...request } as never);
  const childBinding = async (id: string) => (JSON.parse(await readFile(join(directory, "mesh", "runner", "sessions", id, "binding.json"), "utf8")) as { session: { hostEnvironment?: boolean } }).session.hostEnvironment;
  const asked = await fromSandbox("a person's message", { title: "Its sub-task, on the host", hostEnvironment: true, placement: { hosts: [mine.device] } }) as { session: { id: string }; hostEnvironment?: true };
  assert.deepEqual([asked.hostEnvironment, await childBinding(asked.session.id)], [true, true], "a sandboxed session's agent starts one directly on its host where the host's person asked for it");
  const sandboxedChild = await fromSandbox("another message of theirs", { title: "Its sub-task, in the sandbox" }) as { session: { id: string }; hostEnvironment?: true };
  assert.deepEqual([sandboxedChild.hostEnvironment, await childBinding(sandboxedChild.session.id)], [undefined, undefined], "and in the sandbox where nobody asked for the host");
  const personal = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: mine.person, modelId: `${mine.device}/faux/faux-1`, title: "Personal" })).session;
  const binding = JSON.parse(await readFile(join(directory, "mesh", "runner", "sessions", parseMeshSessionName(personal.id)!.session, "binding.json"), "utf8")) as { session: { hostEnvironment?: boolean } };
  assert.equal(binding.session.hostEnvironment, true, "a personal session runs on the host itself without asking, sandbox or not");

  await bo.client.join(await mine.logs.inviteCode(ws, "collaborator"));
  await mine.sessions.share(ws, true);
  const theirs = await until(() => bo.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the member being offered the shared host's models");
  const onTheHost = () => post<{ session: SessionRecord }>(bo.api, "/api/sessions", { workspaceId: ws, modelId: theirs.models[0]!.id, title: "Theirs, on the host", hostEnvironment: true });
  await assert.rejects(onTheHost(), refused(403, "refused", /for the host's own person, and for a member that person granted sessions on the host/));
  assert.equal((await bo.api<{ connectors: MeshHost[] }>(`/api/workspaces/${ws}/connectors`)).connectors.find(item => item.id === mine.device)?.hostSessions, undefined, "and nobody else is offered it");

  const boPerson = (await bo.client.logs.me()).person;
  const sandboxed = (await post<{ session: SessionRecord }>(bo.api, "/api/sessions", { workspaceId: ws, modelId: theirs.models[0]!.id, title: "Theirs" })).session;
  const authority = mine.sessions.authority();
  const asks = (host: boolean, hostSessions = false) => authority.authorize({ sessionId: parseMeshSessionName(sandboxed.id)!.session, actorId: boPerson, ownerId: boPerson, permission: "write", host, ...(hostSessions ? { hostSessions } : {}) });
  assert.deepEqual(await asks(true, true), { allowed: true, policyVersion: 1, ownerId: boPerson }, "a member's session runs no host commands unless the host's person granted them");
  const theirsId = parseMeshSessionName(sandboxed.id)!.session;
  await assert.rejects(authority.crossSessions({ id: theirsId, workspace: ws, owner: boPerson, title: "Theirs", createdAt: new Date().toISOString(), model: faux },
    { sessionId: theirsId, actorId: boPerson, admissionId: admission(theirsId, boPerson, "their message"), callId: "theirs", action: "create", title: "Theirs, on the host", hostEnvironment: true, placement: { hosts: [mine.device] } } as never),
  (error: unknown) => /for the host's own person, and for a member that person granted sessions on the host/.test((error as Error).message), "nor does their agent start one there");
  const grants = `/api/connectors/${mine.device}/host-grants/${ws}`;
  await assert.rejects(put(bo.api, grants, { level: "auto" }), refused(403, "refused"), "only a host's own person grants anything on it");
  await assert.rejects(put(ana.api, grants, { level: "auto", expiresAt: "2020-01-01T00:00:00.000Z" }), refused(400, "refused", /still to come/));
  await assert.rejects(put(ana.api, grants, { level: "auto", more: true }), refused(400, "invalid_input"));
  const until2100 = "2100-01-01T00:00:00.000Z";
  await put(ana.api, grants, { userId: boPerson, level: "auto", expiresAt: until2100 });
  const granted = async () => (await ana.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors.find(item => item.id === mine.device)!.hostGrants!;
  assert.deepEqual((await granted()).map(grant => [grant.workspaceId, grant.userId, grant.level, grant.hostSessions, grant.expiresAt]), [[ws, boPerson, "auto", undefined, until2100]]);
  assert.deepEqual(await asks(true, true), { allowed: true, policyVersion: 1, ownerId: boPerson, hostCommands: "auto" }, "with a grant their session runs host commands, and no session on the host");
  assert.deepEqual(await asks(false), { allowed: true, policyVersion: 1, ownerId: boPerson }, "which is said only where a host command is what is asked about");
  await assert.rejects(onTheHost(), refused(403, "refused"));
  await put(ana.api, grants, { userId: boPerson, level: "auto", hostSessions: true });
  assert.deepEqual((await granted()).map(grant => [grant.userId, grant.hostSessions, grant.expiresAt]), [[boPerson, true, null]], "a grant for the same member replaces the one they had");
  await assert.rejects(onTheHost(), refused(403, "refused"), "sessions on the host are for others only where the host's settings take them");
  await ana.api(`/api/connectors/${mine.device}/config`, { method: "PATCH", body: { hostSessions: true } });
  assert.deepEqual(await asks(true, true), { allowed: true, policyVersion: 1, ownerId: boPerson, hostCommands: "auto", hostSessions: true });
  const theirsOnHost = (await onTheHost()).session;
  await post(bo.api, `/api/sessions/${theirsOnHost.id}/submit`, { content: "TEST_IDENTITY", requestId: "granted" });
  await until(() => bo.api<{ view: SessionView }>(`/api/sessions/${theirsOnHost.id}/view`), found => !found.view.busy && /Deterministic test provider result/.test(found.view.entries.map(entry => entry.text).join("\n")), "the granted member's session on the host answering");
  await mine.sessions.share(ws, false);
  assert.deepEqual(await asks(true, true), { allowed: true, policyVersion: 1, ownerId: boPerson }, "a grant counts only while the host is shared with the workspace");
  await mine.sessions.share(ws, true);
  await put(ana.api, grants, { level: "auto" });
  assert.equal((await granted()).length, 2, "a grant for every member stands beside one member's");
  await ana.api(`${grants}?userId=${boPerson}`, { method: "DELETE" });
  assert.deepEqual(await asks(true, true), { allowed: true, policyVersion: 1, ownerId: boPerson, hostCommands: "auto" }, "what is left is the grant every member has: host commands, and no sessions on the host");
  await ana.api(grants, { method: "DELETE" });
  assert.deepEqual([await granted(), await asks(true, true)], [[], { allowed: true, policyVersion: 1, ownerId: boPerson }]);
  await assert.rejects(onTheHost(), refused(403, "refused"));
});

test("the pull request a session opened is kept by its host, shown with the session, and looked at again while it is open", sessions, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-app-pull-")));
  await chmod(directory, 0o700);
  let clock = Date.now();
  const mesh = await HostMesh.start(directory, {
    ...loopback, syncMs: 3_600_000, name: "Host", now: () => clock,
    sessions: (authority, device) => new RunnerRuntime({
      directory: join(directory, "mesh", "runner"), device,
      models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
      runner: { allowFaux: true, unsandboxed: true },
    }, authority),
  });
  t.after(async () => { await mesh.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await mesh.logs.enrolCode());
  const ws = await mesh.logs.foundWorkspace("Team");
  await mesh.logs.setWorkspace(ws, repositorySettingKey("00000000000000aa"), meshRepositoryValue({ provider: "github", host: "github.com", fullName: "owner/repo" }));
  await mesh.sessions.credentials.add({ host: "github.com", token: "ghp_the_hosts_token", account: "ada" });
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding its person's workspace");
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  const made = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, title: "Add the widget" })).session;
  assert.equal(made.pullRequest, undefined);
  const id = parseMeshSessionName(made.id)!.session;
  const hosted = { id, workspace: ws, owner: mesh.person, title: made.title, createdAt: made.createdAt, model: faux, branch: sessionBranchName(made.title, id) };
  const repo = "https://api.github.com/repos/owner/repo";
  const sha = "c".repeat(40);
  let state: Record<string, unknown> = { state: "open", draft: true, merged: false };
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${String(input)}`;
    asked.push(call);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer ghp_the_hosts_token");
    if (call === `GET ${repo}`) return Response.json({ id: 7, full_name: "owner/repo", default_branch: "main" });
    if (call === `GET ${repo}/branches/${hosted.branch}`) return Response.json({ name: hosted.branch, commit: { sha } });
    if (call.startsWith(`GET ${repo}/pulls?state=open&`)) return Response.json([]);
    if (call === `POST ${repo}/pulls`) return Response.json({ number: 31, html_url: "https://github.com/owner/repo/pull/31", draft: true, node_id: "PR_node31" }, { status: 201 });
    if (call === `GET ${repo}/pulls/31`) return Response.json(state);
    throw new Error(`unexpected GitHub call ${call}`);
  });
  const authority = mesh.sessions.authority();
  const given = await authority.pushCredential(hosted, { sessionId: id, approvalId: "tool-1", actorId: mesh.person, admissionId: "admission",
    operation: { kind: "git.push", repository: "owner/repo", directory: "repo", branch: hosted.branch, commit: sha, pullRequest: { title: "Add the widget", body: "Because", draft: true } } });
  assert.deepEqual(await authority.pushComplete(hosted, { sessionId: id, approvalId: "tool-1", credentialId: given.credentialId, outcome: "pushed", tip: sha }),
    { pullRequest: { url: "https://github.com/owner/repo/pull/31", number: 31, created: true, draft: true } });

  const listed = async () => (await ana.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.find(item => item.id === made.id)!;
  assert.deepEqual((await listed()).pullRequest, { url: "https://github.com/owner/repo/pull/31", number: 31, state: "draft" }, "the session is listed with the pull request its host opened");
  assert.ok(!asked.includes(`GET ${repo}/pulls/31`), "a pull request the host just opened isn't asked about again at once");
  clock += 6 * 60_000;
  state = { state: "open", draft: false, merged: false };
  await until(listed, found => found.pullRequest?.state === "open", "the host seeing that the pull request is ready for review");
  clock += 6 * 60_000;
  state = { state: "closed", draft: false, merged: true };
  await until(listed, found => found.pullRequest?.state === "merged", "the host seeing that the pull request was merged");
  const looks = asked.filter(call => call === `GET ${repo}/pulls/31`).length;
  clock += 60 * 60_000;
  await listed();
  await listed();
  assert.equal(asked.filter(call => call === `GET ${repo}/pulls/31`).length, looks, "one that was merged or closed isn't asked about again");
  const events = (await ana.api<{ events: { action: string }[] }>(`/api/sessions/${made.id}/audit`)).events.map(event => event.action).reverse();
  assert.deepEqual(events, ["session.created", "session.pull_request.opened", "session.pull_request.open", "session.pull_request.merged"]);
});

test("a pull request opened from the session's branch without git_push is found by its host, and so is the next one once it is merged", sessions, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-app-found-pull-")));
  await chmod(directory, 0o700);
  let clock = Date.now();
  const mesh = await HostMesh.start(directory, {
    ...loopback, syncMs: 3_600_000, name: "Host", now: () => clock,
    sessions: (authority, device) => new RunnerRuntime({
      directory: join(directory, "mesh", "runner"), device,
      models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
      runner: { allowFaux: true, unsandboxed: true },
    }, authority),
  });
  t.after(async () => { await mesh.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await mesh.logs.enrolCode());
  const ws = await mesh.logs.foundWorkspace("Team");
  await mesh.logs.setWorkspace(ws, repositorySettingKey("00000000000000ab"), meshRepositoryValue({ provider: "azure-devops", host: "dev.azure.com", fullName: "org/Proj/widget" }));
  await mesh.sessions.credentials.add({ host: "dev.azure.com", token: "the_hosts_token", account: "ada" });
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding its person's workspace");
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  const made = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, title: "Upgrade the engine" })).session;
  const id = parseMeshSessionName(made.id)!.session;
  const hosted = { id, workspace: ws, owner: mesh.person, title: made.title, createdAt: made.createdAt, model: faux, branch: sessionBranchName(made.title, id) };
  const repo = "https://dev.azure.com/org/Proj/_apis/git/repositories/widget";
  const page = (number: number) => `https://dev.azure.com/org/Proj/_git/widget/pullrequest/${number}`;
  const pull = (number: number, status: string, isDraft = false) => ({ pullRequestId: number, status, isDraft, sourceRefName: `refs/heads/${hosted.branch}`, targetRefName: "refs/heads/main" });
  let pulls: ReturnType<typeof pull>[] = [];
  let down = false;
  let searches = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith(`${repo}/pullrequests?`)) {
      searches++;
      assert.equal(new URL(url).searchParams.get("searchCriteria.sourceRefName"), `refs/heads/${hosted.branch}`);
      return down ? Response.json({ message: "Try later" }, { status: 503 }) : Response.json({ value: pulls });
    }
    const one = pulls.find(item => url === `${repo}/pullrequests/${item.pullRequestId}?api-version=7.1`);
    if (one) return Response.json(one);
    throw new Error(`unexpected Azure DevOps call ${url}`);
  });
  const authority = mesh.sessions.authority();
  const listed = async () => (await ana.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.find(item => item.id === made.id)!;
  const searched = (count: number, what: string) => until(async () => { await listed(); return searches; }, found => found === count, what);

  assert.equal((await listed()).pullRequest, undefined);
  assert.equal(searches, 0, "a session that did nothing yet isn't asked about");
  clock += 1_000;
  authority.activity!(hosted, "working");
  await searched(1, "the host looking once the session works");
  await listed();
  assert.equal(searches, 1, "and not again at once");
  down = true;
  clock += 6 * 60_000;
  await searched(2, "the host looking again while the session works");
  down = false;
  pulls = [pull(160, "active", true)];
  clock += 1_000;
  authority.activity!(hosted, "done");
  await until(listed, found => found.pullRequest?.number === 160, "the host finding the pull request az opened");
  assert.deepEqual((await listed()).pullRequest, { url: page(160), number: 160, state: "draft" });
  assert.equal(searches, 3);

  pulls = [pull(160, "completed")];
  clock += 6 * 60_000;
  await until(listed, found => found.pullRequest?.state === "merged", "the host seeing that it was merged");
  pulls = [pull(160, "completed"), pull(161, "active"), pull(162, "abandoned")];
  clock += 1_000;
  authority.activity!(hosted, "working");
  await until(listed, found => found.pullRequest?.number === 161, "the host finding the branch's next pull request");
  assert.deepEqual((await listed()).pullRequest, { url: page(161), number: 161, state: "open" });
  pulls = [pull(160, "completed"), pull(161, "abandoned")];
  clock += 6 * 60_000;
  await until(listed, found => found.pullRequest?.state === "closed", "the host seeing that it was closed");
  pulls = [pull(160, "completed"), pull(161, "completed")];
  clock += 1_000;
  authority.activity!(hosted, "done");
  await until(listed, found => found.pullRequest?.state === "merged", "one reopened and merged between two looks");
  pulls = [pull(160, "completed"), pull(161, "completed"), pull(163, "completed")];
  clock += 1_000;
  authority.activity!(hosted, "working");
  await until(listed, found => found.pullRequest?.number === 163, "a later one that merged before it was found");
  assert.deepEqual((await listed()).pullRequest, { url: page(163), number: 163, state: "merged" });
  pulls = [pull(160, "completed")];
  clock += 1_000;
  authority.activity!(hosted, "done");
  const stopped = searches;
  await searched(stopped + 1, "the host looking once the session stopped");
  assert.equal((await listed()).pullRequest?.number, 163, "an earlier merged one doesn't take its place");
  const events = (await ana.api<{ events: { action: string }[] }>(`/api/sessions/${made.id}/audit`)).events.map(event => event.action).reverse();
  assert.deepEqual(events, ["session.created", "session.pull_request.linked", "session.pull_request.merged", "session.pull_request.linked", "session.pull_request.closed", "session.pull_request.merged", "session.pull_request.linked"]);

  down = true;
  const idle = searches;
  for (let minutes = 0; minutes < 3 * 24 * 60; minutes += 5) {
    clock += 5 * 60_000;
    await mesh.sessions.hosted(ws);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.ok(searches > idle + 4 && searches <= idle + 12, `an idle session is looked at less and less, then no more: ${searches - idle} looks in three days`);
  const ended = searches;
  clock += 24 * 60 * 60_000;
  await mesh.sessions.hosted(ws);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(searches, ended);
});

test("an app that listed a host's sessions is told when they change, and a host that doesn't answer holds back no list", sessions, async t => {
  const shared = await host(t, "Shared host", { serves: true });
  const phone = await app(t, "Ana's phone");
  const laptop = await app(t, "Ana's laptop");
  await phone.client.enrol(await shared.logs.enrolCode());
  await laptop.client.enrol(await shared.logs.enrolCode());
  const ws = await shared.logs.foundWorkspace("Team");
  for (const device of [phone, laptop]) {
    await until(async () => { await device.client.sync(); return device.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding its person's workspace");
  }
  const offered = await until(() => laptop.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  assert.deepEqual((await phone.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions, []);
  let told = 0;
  phone.onSessions(() => { told++; });

  const made = (await post<{ session: SessionRecord }>(laptop.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, title: "From the laptop" })).session;
  await until(() => Promise.resolve(told), count => count > 0, "the phone being told that the host's sessions changed");
  assert.deepEqual((await phone.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.map(item => [item.id, item.title]), [[made.id, "From the laptop"]],
    "what the phone was told of it lists at once, without waiting for the answer it kept");

  const before = told;
  await laptop.api(`/api/sessions/${made.id}`, { method: "PATCH", body: { title: "Renamed" } });
  await until(() => Promise.resolve(told), count => count > before, "the phone being told of the new title");
  await until(() => phone.api<{ sessions: SessionRecord[] }>("/api/sessions"), found => found.sessions[0]?.title === "Renamed", "the phone listing the new title");

  const spare = await host(t, "Spare host", { serves: true, enrol: await shared.logs.enrolCode() });
  await until(async () => { await phone.client.sync(); return phone.client.hosts(ws); }, found => found.length === 2 && found.every(item => item.address), "the phone knowing both hosts");
  await spare.close();
  const quick = { client: phone.client, ...createMeshDoor({ client: phone.client, askMs: 20_000, quickMs: 500 }) };
  let late = 0;
  quick.onSessions(() => { late++; });
  const asking = Date.now();
  const listed = await quick.api<{ sessions: SessionRecord[] }>("/api/sessions");
  assert.ok(Date.now() - asking < 10_000, `the list came after ${Date.now() - asking} ms, while the host that is off had twenty seconds to answer`);
  assert.deepEqual(listed.sessions.map(item => item.id), [made.id], "the host that answered is listed");
  assert.equal(late, 0);

  const hostsOf = createMeshDoor({ client: phone.client, askMs: 20_000, quickMs: 500 });
  for (const path of ["/api/connectors", `/api/workspaces/${ws}/connectors`]) {
    const started = Date.now();
    const rows = (await hostsOf.api<{ connectors: MeshHost[] }>(path)).connectors;
    assert.ok(Date.now() - started < 10_000, `${path} came after ${Date.now() - started} ms, while the host that is off had twenty seconds to answer`);
    assert.deepEqual(rows.filter(row => row.id === shared.device).map(row => row.online), [true], `${path} shows the host that answered as online`);
    const off = rows.find(row => row.id === spare.device);
    assert.ok(off && !off.online && ["asking", "unreachable"].includes(off.mesh.state), `${path} shows the host that is off as not online yet: ${JSON.stringify(off?.mesh)}`);
  }
  const modelsOf = createMeshDoor({ client: phone.client, askMs: 20_000, quickMs: 500 });
  const started = Date.now();
  const offering = await modelsOf.api<{ models: ModelDefinition[]; asking?: string[] }>(`/api/workspaces/${ws}/models`);
  assert.ok(Date.now() - started < 10_000, `the models came after ${Date.now() - started} ms`);
  assert.ok(offering.models.some(model => model.connectorId === shared.device), "with the models of the host that answered");
  assert.ok(!offering.models.some(model => model.connectorId === spare.device), "and none of the host that is off");
  assert.ok((offering.asking ?? []).every(device => device === spare.device), "naming as still asked only a host that hasn't answered");
});

test("a host the app found unreachable is asked again once it is reached, and the session list is told, as the hosts page shows it online", sessions, async t => {
  const shared = await host(t, "Shared host", { serves: true });
  const phone = await app(t, "Ana's phone");
  await phone.client.enrol(await shared.logs.enrolCode());
  const ws = await shared.logs.foundWorkspace("Team");
  await until(async () => { await phone.client.sync(); return phone.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding its person's workspace");
  const offered = await until(() => phone.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  const made = (await post<{ session: SessionRecord }>(phone.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, title: "Kept on the host" })).session;

  const endpoint = phone.client.endpoint;
  const ask = endpoint.ask.bind(endpoint);
  let off = true;
  let listings = 0;
  t.mock.method(endpoint, "ask", ((to, request, expected, options) => {
    if (request.type === "sessions") {
      listings++;
      if (off) return Promise.reject(new MeshError(502, "The peer couldn't be reached, or closed the connection"));
    }
    return ask(to, request, expected, options);
  }) as typeof endpoint.ask);
  t.mock.method(endpoint, "reaches", () => !off);
  let clock = Date.now();
  const door = createMeshDoor({ client: phone.client, askMs: 1_500, quickMs: 500, now: () => clock });
  let told = 0;
  door.onSessions(() => { told++; });
  const listed = async () => (await door.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.map(item => item.id);
  assert.deepEqual(await listed(), [], "a host that can't be reached lists nothing");
  const asked = listings;
  assert.ok(asked > 0);
  clock += 5_000;
  assert.deepEqual(await listed(), []);
  assert.equal(listings, asked, "a host found unreachable isn't asked again soon while it still isn't reached");

  off = false;
  const rows = (await door.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors;
  assert.ok(listings > asked, "a host reached since it was found unreachable is asked again");
  assert.deepEqual(rows.filter(row => row.id === shared.device).map(row => [row.online, row.mesh.state]), [[true, "listed"]],
    "once the host is reached, the hosts page asks it again rather than keep that it was unreachable");
  await until(() => Promise.resolve(told), count => count > 0, "the session list being told that the host answers again");
  assert.deepEqual(await listed(), [made.id], "and the session list lists its sessions at once");
});

test("an app that restarts lists the sessions and shows the connection of the hosts it saw before, until they answer again", bounded, async t => {
  const shared = await host(t, "Shared host");
  const phone = await app(t, "Ana's phone");
  await phone.client.enrol(await shared.logs.enrolCode());
  const ws = await shared.logs.foundWorkspace("Team");
  await until(async () => { await phone.client.sync(); return phone.client.hosts(ws); }, found => found.some(item => item.device === shared.device && item.address), "the phone knowing the host");
  const { person } = (await phone.client.identity())!;
  const summary = { id: "s-kept", workspace: ws, owner: person, title: "Kept across restarts", createdAt: new Date().toISOString(), model: faux, activity: "working" as const };

  const endpoint = phone.client.endpoint;
  const ask = endpoint.ask.bind(endpoint);
  let slow = false;
  t.mock.method(endpoint, "ask", (async (to, request, expected, options) => {
    if (to.device !== shared.device) return ask(to, request, expected, options);
    if (slow) {
      await delay(2_000);
      throw new MeshError(504, "The peer couldn't be reached in time");
    }
    if (request.type === "sessions") return { type: "sessions", workspace: request.workspace, sessions: request.workspace === ws ? [summary] : [], creates: false, models: [fauxModel] };
    return ask(to, request, expected, options);
  }) as typeof endpoint.ask);
  t.mock.method(endpoint, "reaches", () => !slow);
  t.mock.method(endpoint, "path", async () => (slow ? undefined : { kind: "direct" as const, address: "192.168.1.20:4433", rttMs: 3 }));

  const before = createMeshDoor({ client: phone.client, askMs: 1_500, quickMs: 500 });
  assert.deepEqual((await before.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.map(item => [item.title, item.activity]), [["Kept across restarts", "working"]]);
  const seen = (await before.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors.find(row => row.id === shared.device);
  assert.deepEqual([seen?.online, seen?.mesh.link?.method, seen?.mesh.link?.address], [true, "direct", "192.168.1.20:4433"]);
  const kept = await until(() => phone.storage.keep.read("seen-hosts.json"), text => Boolean(text?.includes("Kept across restarts") && text.includes("192.168.1.20:4433")), "the app keeping what it saw");
  assert.ok(!kept!.includes("working") && !kept!.includes("rttMs"), "what changes from moment to moment, a session's activity and a connection's round trip, isn't kept");
  const saved = JSON.parse(kept!) as { answers: Record<string, { at: number }>; links: Record<string, { at: number }> };
  const times = [...Object.values(saved.answers), ...Object.values(saved.links)].map(item => item.at);
  assert.ok(times.length >= 2 && times.every(at => at % 86_400_000 === 0), `its times are kept to the day, so the same answers don't write it again: ${times.join(", ")}`);

  slow = true;
  const after = createMeshDoor({ client: phone.client, askMs: 5_000, quickMs: 500 });
  let told = 0;
  after.onSessions(() => { told++; });
  const asking = Date.now();
  const restored = (await after.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions;
  assert.ok(Date.now() - asking < 1_900, `the list came after ${Date.now() - asking} ms, before the host answered`);
  assert.deepEqual(restored.map(item => [item.id, item.title, item.activity]), [[`s-kept.${shared.device}`, "Kept across restarts", undefined]],
    "after a restart, the sessions of a host that hasn't answered yet are listed as the app last saw them");
  const row = (await after.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors.find(item => item.id === shared.device);
  const { rttMs: _rtt, ...lastLink } = seen!.mesh.link!;
  assert.deepEqual([row?.online, row?.mesh.state, row?.mesh.link], [true, "listed", lastLink], "and the host is shown with the connection it last had");

  await until(() => Promise.resolve(told), count => count > 0, "the session list being told once the host's answer settles");
  assert.deepEqual((await after.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions, [], "a host found unreachable once asked again lists nothing, as before");
  await until(() => phone.storage.keep.read("seen-hosts.json"), text => Boolean(text?.includes("unreachable")), "the app keeping that the host was unreachable");

  await phone.storage.keep.write("seen-hosts.json", "{ not what the app keeps");
  const unreadable = createMeshDoor({ client: phone.client, askMs: 5_000, quickMs: 500 });
  assert.deepEqual((await unreadable.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions, [], "what can't be read is left alone");
  await phone.storage.keep.write("seen-hosts.json", kept!.replace(person, shared.device));
  const another = createMeshDoor({ client: phone.client, askMs: 5_000, quickMs: 500 });
  assert.deepEqual((await another.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions, [], "and what another person's device kept isn't shown");
});

test("a workspace's hosts carry the connector version their listing names, asked for where the host takes the ask, and none from a host that refuses it", bounded, async t => {
  const shared = await host(t, "Shared host");
  const phone = await app(t, "Ana's phone");
  await phone.client.enrol(await shared.logs.enrolCode());
  const ws = await shared.logs.foundWorkspace("Team");
  await until(async () => { await phone.client.sync(); return phone.client.hosts(ws); }, found => found.some(item => item.device === shared.device && item.address), "the phone knowing the host");

  const endpoint = phone.client.endpoint;
  const ask = endpoint.ask.bind(endpoint);
  let old = false;
  let broken = false;
  const asked: Extract<MeshRequest, { type: "sessions" }>[] = [];
  t.mock.method(endpoint, "ask", (async (to, request, expected, options) => {
    if (to.device !== shared.device || request.type !== "sessions") return ask(to, request, expected, options);
    asked.push(request);
    if (broken) throw new MeshError(400, "Something else is wrong with that");
    if (old && (request.wants || request.version)) return ask(to, { ...request, unknown: true } as never, expected, options);
    return { type: "sessions", workspace: request.workspace, sessions: [], creates: false, models: [fauxModel], ...(request.wants?.includes("version") ? { version: "0.80.0" } : {}) };
  }) as typeof endpoint.ask);

  const row = async (door: MeshDoor) => (await door.api<{ connectors: MeshHost[] }>(`/api/workspaces/${ws}/connectors`)).connectors.find(item => item.id === shared.device);
  const door = createMeshDoor({ client: phone.client, askMs: 5_000, quickMs: 2_000 });
  assert.equal((await row(door))?.version, "0.80.0");
  assert.deepEqual(asked.map(request => request.wants?.includes("version")), asked.map(() => true), "asked for by name, in one ask");

  old = true;
  await phone.storage.keep.write("seen-hosts.json", "{}");
  let clock = Date.now();
  const before = createMeshDoor({ client: phone.client, askMs: 5_000, quickMs: 2_000, now: () => clock });
  const listed = await row(before);
  assert.equal(listed?.mesh.state, "listed", "a host from before versions were asked for still lists its sessions");
  assert.equal(listed?.version, undefined, "and names no version");
  assert.ok(asked.some(request => request.version) && asked.at(-1)?.times === true && asked.at(-1)?.version === undefined, "once it refused the ask, the listing is asked without it");
  const next = async (minutes: number) => {
    clock += minutes * 60_000;
    asked.length = 0;
    const found = await row(before);
    return { state: found?.mesh.state, version: found?.version, first: asked[0]?.wants ? "by name" : asked[0]?.version ? "version" : asked[0]?.times ? "times" : "less" };
  };
  assert.deepEqual(await next(5), { state: "listed", version: undefined, first: "times" }, "what it took is remembered");
  assert.deepEqual(await next(6), { state: "listed", version: undefined, first: "by name" }, "for ten minutes, in case it was updated");
  old = false;
  assert.deepEqual(await next(11), { state: "listed", version: "0.80.0", first: "by name" }, "and once it is, it says its version");
  broken = true;
  assert.equal((await next(1)).state, "refused", "a refusal for another reason is shown as one");
  assert.equal(asked.every(request => request.wants), true, "and isn't asked again as of an older host");
  broken = false;
  assert.deepEqual(await next(1), { state: "listed", version: "0.80.0", first: "by name" }, "nor does it make the host an older one afterwards");
});

test("what the door keeps is its person's alone: a change of person, or the app's word, forgets it in memory and on the device, and a file kept for another person or by an earlier app is dropped", bounded, async t => {
  const shared = await host(t, "Shared host");
  const phone = await app(t, "Ana's phone");
  await phone.client.enrol(await shared.logs.enrolCode());
  const ws = await shared.logs.foundWorkspace("Team");
  await until(async () => { await phone.client.sync(); return phone.client.hosts(ws); }, found => found.some(item => item.device === shared.device && item.address), "the phone knowing the host");
  const ana = (await phone.client.identity())!;
  const bea = { ...ana, person: "b".repeat(43) };
  const summary = (owner: string, title: string) => ({ id: `s-${owner.slice(0, 4)}`, workspace: ws, owner, title, createdAt: new Date().toISOString(), model: faux });

  const endpoint = phone.client.endpoint;
  const ask = endpoint.ask.bind(endpoint);
  let listed = [summary(ana.person, "Ana's session")];
  const gates: (() => void)[] = [];
  let answering = Promise.resolve();
  const hold = () => { answering = new Promise<void>(done => { gates.push(() => done()); }); };
  const answer = () => { gates.at(-1)?.(); answering = Promise.resolve(); };
  t.after(() => { for (const open of gates) open(); });
  t.mock.method(endpoint, "ask", (async (to, request, expected, options) => {
    if (to.device !== shared.device || request.type !== "sessions") return ask(to, request, expected, options);
    await answering;
    return { type: "sessions", workspace: request.workspace, sessions: request.workspace === ws ? listed : [], creates: false, models: [fauxModel] };
  }) as typeof endpoint.ask);
  let path: { kind: "direct"; address: string; rttMs: number } | undefined = { kind: "direct", address: "192.168.1.20:4433", rttMs: 3 };
  t.mock.method(endpoint, "path", async () => path);
  let who: typeof ana | undefined = ana;
  t.mock.method(phone.client, "identity", async () => who);

  const seen = () => phone.storage.keep.read("seen-hosts.json");
  const door = createMeshDoor({ client: phone.client, askMs: 60_000, quickMs: 500 });
  const titles = async (of: MeshDoor) => (await of.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.map(item => item.title);
  const row = async (of: MeshDoor) => (await of.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors.find(item => item.id === shared.device);
  assert.deepEqual(await titles(door), ["Ana's session"]);
  assert.equal((await row(door))?.mesh.link?.address, "192.168.1.20:4433");
  const anas = await until(seen, text => Boolean(text?.includes("Ana's session") && text.includes("192.168.1.20:4433")), "the door keeping what Ana's hosts answered");
  assert.deepEqual([JSON.parse(anas!).version, JSON.parse(anas!).person], [2, ana.person], "what is kept names its person, in a version an earlier app didn't write");

  hold();
  path = undefined;
  const restarted = createMeshDoor({ client: phone.client, askMs: 60_000, quickMs: 500 });
  assert.deepEqual(await titles(restarted), ["Ana's session"], "the same person keeps it across a restart, while the host hasn't answered");
  assert.deepEqual([(await row(restarted))?.mesh.link?.address], ["192.168.1.20:4433"]);

  hold();
  who = bea;
  assert.deepEqual(await titles(door), [], "once the device is another person's, the door shows none of what it held for the last one, while the host hasn't answered");
  assert.equal(await seen(), undefined, "and the file kept for the last person is removed");
  listed = [summary(bea.person, "Bea's session")];
  answer();
  await until(() => titles(door), found => found.length === 1 && found[0] === "Bea's session", "the host's answer for the new person");
  const beas = (await row(door))!;
  assert.deepEqual([beas.online, beas.mesh.link], [true, undefined], "nor the path the last person's host was reached by");
  const kept = await until(seen, text => Boolean(text?.includes("Bea's session")), "the door keeping what the new person's hosts answered");
  assert.equal(JSON.parse(kept!).person, bea.person);
  assert.ok(!kept!.includes("Ana's session") && !kept!.includes("192.168.1.20:4433"), "what the door writes for the new person holds nothing it had settled for the last one");

  await door.forget();
  assert.equal(await seen(), undefined, "the app tells the door to forget, as it does when the device's person changes or signs out, and the file is removed");
  hold();
  assert.deepEqual(await titles(door), [], "and nothing is held in memory either");

  for (const [left, what] of [[anas!, "another person's"], [anas!.replace(ana.person, bea.person).replace('"version":2', '"version":1'), "an earlier app's, for this person"]] as const) {
    await phone.storage.keep.write("seen-hosts.json", left);
    hold();
    const opened = createMeshDoor({ client: phone.client, askMs: 60_000, quickMs: 500 });
    assert.deepEqual(await titles(opened), [], `a file that is ${what} isn't shown`);
    assert.equal(await seen(), undefined, `and a file that is ${what} is dropped`);
  }
});

test("after a change of network, the session list keeps what a host last listed while its paths are found again, and asks it again at once", bounded, async t => {
  const shared = await host(t, "Shared host");
  const phone = await app(t, "Ana's phone");
  await phone.client.enrol(await shared.logs.enrolCode());
  const ws = await shared.logs.foundWorkspace("Team");
  await until(async () => { await phone.client.sync(); return phone.client.hosts(ws); }, found => found.some(item => item.device === shared.device && item.address), "the phone knowing the host");
  const { person } = (await phone.client.identity())!;
  const summary = { id: "s-before", workspace: ws, owner: person, title: "Listed before the change", createdAt: new Date().toISOString(), model: faux };

  const endpoint = phone.client.endpoint;
  const ask = endpoint.ask.bind(endpoint);
  let broken = false;
  let listings = 0;
  let held: (() => void) | undefined;
  t.mock.method(endpoint, "ask", (async (to, request, expected, options) => {
    if (to.device !== shared.device || request.type !== "sessions") return ask(to, request, expected, options);
    listings++;
    if (held) {
      await new Promise<void>(resolve => { const release = held!; held = () => { release(); resolve(); }; });
      throw new MeshError(504, "The peer couldn't be reached in time");
    }
    if (broken) throw new MeshError(504, "The peer couldn't be reached in time");
    return { type: "sessions", workspace: request.workspace, sessions: request.workspace === ws ? [summary] : [], creates: false, models: [fauxModel] };
  }) as typeof endpoint.ask);
  let told = 0;
  t.mock.method(endpoint, "networkChanged", async () => { told++; });
  let clock = Date.now();
  const door = createMeshDoor({ client: phone.client, askMs: 1_500, quickMs: 300, now: () => clock });
  let changed = 0;
  door.onSessions(() => { changed++; });
  const titles = async () => (await door.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.map(item => item.title);
  assert.deepEqual(await titles(), ["Listed before the change"]);

  clock += 5_000;
  held = () => {};
  assert.deepEqual(await titles(), ["Listed before the change"], "an ask still out when the network changes is listed as the host last answered");
  const before = held;
  held = undefined;
  broken = true;
  await door.networkChanged();
  assert.equal(told, 1, "the endpoint is told, so iroh looks for its paths again");
  await until(() => Promise.resolve(changed), count => count > 0, "the session list being told to ask again");
  before();
  const asked = listings;
  assert.deepEqual(await titles(), ["Listed before the change"], "an ask that fails on a path the change broke doesn't replace what the host last listed");
  assert.ok(listings > asked, "and the host is asked again at once, rather than waiting on the ask from before the change");

  clock += 5_000;
  const again = listings;
  assert.deepEqual(await titles(), ["Listed before the change"]);
  assert.ok(listings > again, "a host that didn't answer just after the change isn't held as away: the next list asks it again");

  clock += 30_000;
  assert.deepEqual(await titles(), [], "once the network had time to settle, a host that still doesn't answer is unreachable, as before");
  broken = false;
  clock += 30_000;
  assert.deepEqual(await titles(), ["Listed before the change"]);
});

test("a host stops telling a connection of a workspace's sessions only where it refused being told, never because it was slow", async t => {
  const asked: string[] = [];
  let answer: () => Promise<{ type: "ok" }> = () => Promise.resolve({ type: "ok" });
  const endpoint = {
    connected: () => [{ device: "phone", connection: "phone", proven: false }],
    ask: ((to: { device: string }, request: { workspace: string }) => { asked.push(`${to.device} ${request.workspace}`); return answer(); }) as never,
  };
  const listings = new SessionListings(endpoint, () => {});
  t.after(() => listings.close());
  listings.listed("phone", "phone", "w1");
  const told = async () => { const before = asked.length; listings.changed("w1"); await until(() => Promise.resolve(asked.length), count => count > before, "the phone being told"); await delay(20); };
  answer = () => Promise.reject(new MeshError(504, "The peer couldn't be reached in time"));
  await told();
  answer = () => Promise.reject(new MeshError(404, "This device doesn't answer that request"));
  await told();
  answer = () => Promise.resolve({ type: "ok" });
  listings.changed("w1");
  await delay(400);
  assert.deepEqual(asked, ["phone w1", "phone w1"], "told after a timeout, and not after a refusal");
});

test("a session's agent works with its host's other sessions: it lists them, starts one, messages it, reads its answer and is told when it ends", sessions, async t => {
  const shared = await host(t, "Shared host", { serves: true });
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await shared.logs.enrolCode());
  const person = shared.person;
  const ws = await shared.logs.foundWorkspace("Team");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding its person's workspace");
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  const made = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, title: "The parent" })).session;
  const origin = parseMeshSessionName(made.id)!.session;
  let asked = 0;
  const call = async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const content = `TEST_CALL sessions ${JSON.stringify({ ...args, _: ++asked })}`;
    await post(ana.api, `/api/sessions/${made.id}/submit`, { content, requestId: `call-${asked}` });
    const answered = (view: SessionView) => {
      const from = view.entries.findIndex(entry => entry.role === "user" && entry.text === content);
      return from < 0 ? undefined : view.entries.slice(from + 1).find(entry => entry.role === "assistant" && /^(Deterministic test provider result:|Denied:)/.test(entry.text))?.text;
    };
    const said = answered(await shown(ana, made.id, found => answered(found) !== undefined))!;
    const body = said.slice(said.indexOf("\n") + 1);
    try { return JSON.parse(body) as Record<string, unknown>; } catch { return { said: body }; }
  };

  const listed = await call({ action: "list" });
  assert.deepEqual((listed.sessions as { id: string; self?: boolean; title: string }[]).map(item => [item.id, item.self, item.title]), [[origin, true, "The parent"]], String(listed.said ?? ""));
  assert.deepEqual([(listed.models as { id: string; host: string }[]).map(item => [item.id, item.host]), listed.childModels, (listed.hosts as { id: string; yours?: boolean }[]).map(item => [item.id, item.yours])],
    [[["faux/faux-1", shared.device]], true, [[shared.device, true]]]);

  const created = await call({ action: "create", title: "The sub-task", message: "Look into the widget", notify: true });
  const child = (created.session as { id: string; parentSessionId?: string; ownerId: string });
  const sent = created.message as { id: string; kind: string; hops: number; notify?: string; targetSessionId: string };
  assert.deepEqual([child.parentSessionId, child.ownerId, sent.kind, sent.hops, sent.notify, sent.targetSessionId], [origin, person, "create", 1, "pending", child.id], String(created.said ?? ""));
  const childName = `${child.id}.${shared.device}`;
  const opening = await shown(ana, childName, found => !found.busy && found.entries.some(entry => entry.role === "assistant"));
  assert.match(opening.entries.find(entry => entry.role === "user")!.text, new RegExp(`^\\[Pikibun cross-session opening message xs:${sent.id} · from session "The parent" \\(${origin}\\) · sent by @Ana's phone|^\\[Pikibun cross-session opening message xs:${sent.id} · from session "The parent" \\(${origin}\\) · sent by `));
  assert.match(opening.entries.find(entry => entry.role === "user")!.text, /\n\nLook into the widget$/);
  const told = await shown(ana, made.id, found => found.entries.some(entry => entry.role === "user" && entry.text.includes(`finished message xs:${sent.id}`)));
  assert.match(told.entries.find(entry => entry.role === "user" && entry.text.includes("Pikibun notification"))!.text,
    new RegExp(`^\\[Pikibun notification xs:${sent.id}-n · session "The sub-task" \\(${child.id}\\) finished message xs:${sent.id} · for [^\\]]+ · hop 2\\]\\n\\nIts message ended: [a-z ]+\\.\\n\\nIts reply:\\n\\nDeterministic test provider only accepts`));
  await shown(ana, made.id, found => !found.busy);

  const records = (await ana.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions;
  assert.deepEqual(records.map(item => [item.title, item.parentSessionId]).sort(), [["The parent", undefined], ["The sub-task", made.id]], "the app is told which session started which");
  const connections = await ana.api<{ parent?: unknown; children: { id: string; title: string }[]; messages: { kind: string; otherTitle: string; notify?: string; replyTo?: string }[] }>(`/api/sessions/${made.id}/connections`);
  assert.deepEqual([connections.parent, connections.children.map(item => [item.id, item.title]), connections.messages.map(item => [item.kind, item.otherTitle, item.notify, item.replyTo])],
    [undefined, [[childName, "The sub-task"]], [["notify", "The sub-task", undefined, sent.id], ["create", "The sub-task", "delivered", undefined]]]);
  assert.equal((await ana.api<{ parent?: { id: string } }>(`/api/sessions/${childName}/connections`)).parent?.id, made.id);

  const outcome = await call({ action: "read", session: child.id, message_id: sent.id, limit: 5 });
  assert.deepEqual([(outcome.outcome as { done: boolean }).done, typeof (outcome.outcome as { reply?: string }).reply, (outcome.entries as unknown[]).length > 0, outcome.busy], [true, "string", true, false], String(outcome.said ?? ""));
  const found = await call({ action: "search", query: "widget" });
  assert.deepEqual([(found.results as { session: { id: string }; matches: { role: string }[] }[]).map(item => [item.session.id, item.matches.length > 0]), found.searched], [[[child.id, true]], 1], String(found.said ?? ""));
  const again = await call({ action: "send", session: child.id, message: "And the gadget", access: "read" });
  assert.deepEqual([(again.message as { kind: string; access?: string }).kind, (again.message as { access?: string }).access], ["send", "read"], String(again.said ?? ""));
  await shown(ana, childName, seen => !seen.busy && seen.entries.filter(entry => entry.role === "user").length === 2);
  assert.match(String((await call({ action: "read", session: `s${"0".repeat(32)}` })).said), /has no such session of this workspace/);
  assert.match(String((await call({ action: "send", session: origin, message: "to myself" })).said), /That is this session itself/);
  assert.match(String((await call({ action: "create", host_environment: true })).said), /names that one host in placement hosts/);
  assert.match(String((await call({ action: "create", placement: { hosts: ["elsewhere"] } })).said), /isn't a host of this workspace that this host reaches/);

  const authority = shared.sessions.authority();
  const hosted = (id: string) => ({ id, workspace: ws, owner: person, title: "x", createdAt: new Date().toISOString(), model: faux });
  const through = (session: string, message: string | undefined, request: Record<string, unknown>) => authority.crossSessions(hosted(session),
    { sessionId: session, actorId: person, admissionId: message ? admission(session, person, `xs:${message}`) : "a person's message", callId: `c${++asked}`, ...request } as never);
  const refusal = (status: number, said: RegExp) => (error: unknown) => (error as { status?: number }).status === status && said.test((error as Error).message);
  const reported = await through(child.id, sent.id, { action: "send", targetSessionId: origin, message: "A question before I go on" }) as { message: { id: string; hops: number } };
  assert.equal(reported.message.hops, 2, "a session messages the one that started it while it works on its opening message");
  await shown(ana, made.id, found => !found.busy && found.entries.some(entry => entry.role === "user" && entry.text.includes(`xs:${reported.message.id} `)));
  await assert.rejects(through(origin, reported.message.id, { action: "send", targetSessionId: child.id, message: "back to where it came from" }), refusal(409, /came from that session/));
  await assert.rejects(through(child.id, (again.message as { id: string }).id, { action: "create", title: "From a Read-only message" }), refusal(403, /Read-only message changes no other session/));
  const second = await through(child.id, sent.id, { action: "create", title: "Third", message: "onward" }) as { session: { id: string }; message: { id: string; hops: number } };
  const third = await through(second.session.id, second.message.id, { action: "create", title: "Fourth", message: "onward" }) as { session: { id: string }; message: { id: string; hops: number } };
  assert.deepEqual([second.message.hops, third.message.hops], [2, 3]);
  await assert.rejects(through(third.session.id, third.message.id, { action: "create", title: "Fifth", message: "onward" }), refusal(403, /came through 3 sessions already/));
  await assert.rejects(through(origin, undefined, { action: "list", actorId: "x".repeat(43) }), refusal(403, /can no longer write/));

  await ana.api(`/api/workspaces/${ws}/child-sessions`, { method: "PUT", body: { childModels: false } });
  await until(async () => (await call({ action: "list" })).childModels, value => value === false, "the host following the workspace's setting for the sessions that sessions start", 20);
  assert.match(String((await call({ action: "create", model: "faux/faux-1" })).said), /on their parent's model and reasoning level/);
  const archived = await call({ action: "archive", session: child.id });
  assert.equal(archived.archived, child.id, String(archived.said ?? ""));
  assert.equal((await ana.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.find(item => item.id === childName), undefined, "an archived session is left out of the list");
  assert.equal((await ana.api<{ sessions: SessionRecord[] }>("/api/sessions?archived=all")).sessions.find(item => item.id === childName)?.status, "archived");
  assert.match(String((await call({ action: "send", session: child.id, message: "after it was archived" })).said), /archived/);

  const named = (id: string) => `${id}.${shared.device}`;
  const withChildren = await post<{ session: SessionRecord; children: { archived: string[]; skipped: number; truncated?: boolean } }>(ana.api, `/api/sessions/${made.id}/archive`, { children: true });
  assert.deepEqual([withChildren.session.status, withChildren.children], ["archived", { archived: [named(second.session.id), named(third.session.id)], skipped: 0 }],
    "archiving a session with the ones it started archives the open ones below it, through one already archived");
  assert.deepEqual((await ana.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.filter(item => item.workspaceId === ws), [], "and leaves none of them open");
});

test("a session's owner has its agent start a session in another workspace of theirs, which the app lists there and the session hears back from", sessions, async t => {
  const shared = await host(t, "Shared host", { serves: true });
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await shared.logs.enrolCode());
  const ws = await shared.logs.foundWorkspace("Team");
  const other = await shared.logs.foundWorkspace("Other");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => [ws, other].every(id => found.some(item => item.id === id)), "the app holding both workspaces");
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  const made = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, title: "The parent" })).session;
  const origin = parseMeshSessionName(made.id)!.session;
  let asked = 0;
  const call = async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const content = `TEST_CALL sessions ${JSON.stringify({ ...args, _: ++asked })}`;
    await post(ana.api, `/api/sessions/${made.id}/submit`, { content, requestId: `call-${asked}` });
    const answered = (view: SessionView) => {
      const from = view.entries.findIndex(entry => entry.role === "user" && entry.text === content);
      return from < 0 ? undefined : view.entries.slice(from + 1).find(entry => entry.role === "assistant" && /^(Deterministic test provider result:|Denied:)/.test(entry.text))?.text;
    };
    const said = answered(await shown(ana, made.id, found => answered(found) !== undefined))!;
    const body = said.slice(said.indexOf("\n") + 1);
    try { return JSON.parse(body) as Record<string, unknown>; } catch { return { said: body }; }
  };

  const listed = await call({ action: "list" });
  assert.deepEqual((listed.workspaces as { id: string; name: string; current?: boolean }[] | undefined)?.map(item => `${item.name} ${item.id === ws ? "ws" : item.id === other ? "other" : item.id === shared.person ? "person" : item.id}${item.current ? " current" : ""}`).sort(),
    ["Other other", "Personal person", "Team ws current"], String(listed.said ?? ""));

  const created = await call({ action: "create", workspace: other, title: "Over there", message: "Look into the widget", notify: true });
  const child = created.session as { id: string; workspace?: string; parentSessionId?: string };
  const sent = created.message as { id: string; targetSessionId: string };
  assert.deepEqual([child.workspace, child.parentSessionId, sent.targetSessionId], [other, origin, child.id], String(created.said ?? ""));
  const childName = `${child.id}.${shared.device}`;
  const opening = await shown(ana, childName, found => !found.busy && found.entries.some(entry => entry.role === "assistant"));
  assert.match(opening.entries.find(entry => entry.role === "user")!.text, new RegExp(`^\\[Pikibun cross-session opening message xs:${sent.id} · from session "The parent" \\(${origin}\\)[^\\n]*\\n\\nLook into the widget$`));
  await shown(ana, made.id, found => !found.busy && found.entries.some(entry => entry.role === "user" && entry.text.includes(`finished message xs:${sent.id}`)));

  const records = (await ana.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions;
  assert.deepEqual(records.filter(item => item.title === "Over there").map(item => [item.id, item.workspaceId, item.parentSessionId]), [[childName, other, made.id]],
    "the app lists the session in the workspace it was started in, naming the one that started it");
  const connections = await ana.api<{ children: { id: string; workspace?: string }[]; messages: { kind: string; otherTitle: string }[] }>(`/api/sessions/${made.id}/connections`);
  assert.deepEqual([connections.children.map(item => [item.id, item.workspace]), connections.messages.map(item => [item.kind, item.otherTitle])],
    [[[childName, other]], [["notify", "Over there"], ["create", "Over there"]]]);
  assert.equal((await ana.api<{ parent?: { id: string; workspace?: string } }>(`/api/sessions/${childName}/connections`)).parent?.workspace, ws);

  const outcome = await call({ action: "read", session: child.id, message_id: sent.id, limit: 5 });
  assert.deepEqual([(outcome.session as { workspace?: string }).workspace, (outcome.outcome as { done: boolean }).done], [other, true], String(outcome.said ?? ""));
  assert.match(String((await call({ action: "create", workspace: "x".repeat(43) })).said), /starts no session of yours in that workspace/);
  const archived = await call({ action: "archive", session: child.id });
  assert.equal(archived.archived, child.id, String(archived.said ?? ""));
});

test("a session's agent works with sessions on the workspace's other hosts, as its person, only where that person lets its host act for them", { ...sessions, timeout: 420_000 }, async t => {
  const [mine, theirs] = await Promise.all([host(t, "Ana's host", { serves: true }), host(t, "Bo's host", { serves: true })]);
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await mine.logs.enrolCode());
  await bo.client.enrol(await theirs.logs.enrolCode());
  const ws = await mine.logs.foundWorkspace("Team");
  await theirs.logs.join(decodeMeshCode(await mine.logs.inviteCode(ws, "collaborator")) as never);
  await until(async () => { await mine.logs.sync(); await theirs.logs.sync(); return (await mine.logs.peers([ws])).map(address => address.device); },
    devices => devices.includes(theirs.device), "Ana's host knowing where Bo's is reached");
  for (const door of [ana, bo]) await until(async () => { await door.client.sync(); return door.client.workspaces(); }, found => found.some(item => item.id === ws), "each app holding the workspace");
  const start = async (door: App, title: string, device: string) => {
    const offered = await until(() => door.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.some(model => model.connectorId === device), "a host offering its models");
    return (await post<{ session: SessionRecord }>(door.api, "/api/sessions", { workspaceId: ws, modelId: offered.models.find(model => model.connectorId === device)!.id, title, trustedConnectorId: device })).session;
  };
  const parent = await start(ana, "Ana's parent", mine.device);
  const bos = await start(bo, "Bo's notes", theirs.device);
  await post(bo.api, `/api/sessions/${bos.id}/submit`, { content: "Remember the gizmo", requestId: "bo-1" });
  await shown(bo, bos.id, view => !view.busy && view.entries.some(entry => entry.role === "assistant"));
  const bosId = parseMeshSessionName(bos.id)!.session;
  const away = `${bosId}.${theirs.device}`;
  let asked = 0;
  const caller = (door: App, session: string) => async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const content = `TEST_CALL sessions ${JSON.stringify({ ...args, _: ++asked })}`;
    await post(door.api, `/api/sessions/${session}/submit`, { content, requestId: `call-${asked}` });
    const answered = (view: SessionView) => {
      const from = view.entries.findIndex(entry => entry.role === "user" && entry.text === content);
      return from < 0 ? undefined : view.entries.slice(from + 1).find(entry => entry.role === "assistant" && /^(Deterministic test provider result:|Denied:)/.test(entry.text))?.text;
    };
    const said = answered(await shown(door, session, found => answered(found) !== undefined))!;
    const body = said.slice(said.indexOf("\n") + 1);
    try { return JSON.parse(body) as Record<string, unknown>; } catch { return { said: body }; }
  };
  const call = caller(ana, parent.id);

  const listed = await call({ action: "list" });
  const rows = (listed.sessions as { id: string; title: string; host?: string }[]).map(item => [item.id, item.title, item.host]);
  assert.deepEqual(rows, [[parseMeshSessionName(parent.id)!.session, "Ana's parent", undefined], [away, "Bo's notes", theirs.device]], String(listed.said ?? ""));
  assert.deepEqual((listed.hosts as { id: string; agentMayStart: boolean }[]).map(item => [item.id, item.agentMayStart]), [[mine.device, true], [theirs.device, false]],
    "Bo's host is listed, and starts none of Ana's sessions while it isn't the workspace's");
  assert.deepEqual((listed.models as { host: string }[]).map(item => item.host), [mine.device, theirs.device]);

  const read = await call({ action: "read", session: away, limit: 5 });
  assert.deepEqual([(read.session as { id: string }).id, (read.entries as { text: string }[]).some(entry => entry.text === "Remember the gizmo")], [away, true], String(read.said ?? ""));
  const found = await call({ action: "search", query: "gizmo" });
  assert.deepEqual((found.results as { session: { id: string } }[]).map(item => item.session.id), [away], String(found.said ?? ""));

  const sent = await call({ action: "send", session: away, message: "What about the gizmo?", notify: true });
  const message = sent.message as { id: string; targetSessionId: string; originSessionId: string; hops: number; notify?: string };
  assert.deepEqual([message.targetSessionId, message.originSessionId, message.hops, message.notify], [away, parseMeshSessionName(parent.id)!.session, 1, "pending"], String(sent.said ?? ""));
  const delivered = await shown(bo, bos.id, view => !view.busy && view.entries.some(entry => entry.role === "user" && entry.text.includes(`xs:${message.id}`)));
  assert.match(delivered.entries.find(entry => entry.text.includes(`xs:${message.id}`))!.text, /^\[Pikibun cross-session message xs:\S+ · from session "Ana's parent" \(\S+\) · sent by /);
  const told = await shown(ana, parent.id, view => view.entries.some(entry => entry.role === "user" && entry.text.includes(`finished message xs:${message.id}`)));
  assert.match(told.entries.find(entry => entry.text.includes(`finished message xs:${message.id}`))!.text,
    new RegExp(`^\\[Pikibun notification xs:${message.id}-n · session "Bo's notes" \\(${away}\\) finished message xs:${message.id} · for [^\\]]+ · hop 2\\]\\n\\nIts message ended`),
    "Bo's host tells Ana's that the message it sent was answered, and Ana's tells her session");
  await shown(ana, parent.id, view => !view.busy);
  const outcome = await call({ action: "read", session: away, message_id: message.id, limit: 1 });
  assert.equal((outcome.outcome as { done: boolean }).done, true, String(outcome.said ?? ""));

  assert.match(String((await call({ action: "create", title: "Over there", placement: { hosts: [theirs.device] } })).said), /takes no session of yours in this workspace/);
  await theirs.sessions.share(ws, true);
  const offer = await until(async () => { await mine.logs.sync(); return (await mine.logs.store.workspace(ws))?.offers.find(item => item.member === theirs.person); }, item => item !== undefined, "Bo's offer of his host");
  await mine.logs.answerOffer(ws, offer!.id, "accepted");
  await until(async () => { await theirs.logs.sync(); return (await theirs.logs.store.workspace(ws))?.offers.find(item => item.id === offer!.id)?.answer; }, answer => answer === "accepted", "Bo's host hearing it is the workspace's");
  const created = await call({ action: "create", title: "Over there", message: "Start on the gizmo", placement: { hosts: [theirs.device] } });
  const child = created.session as { id: string; parentSessionId?: string; ownerId: string; host?: string };
  assert.deepEqual([child.host, child.ownerId, child.parentSessionId, splitHost(child.id)], [theirs.device, mine.person, parseMeshSessionName(parent.id)!.session, theirs.device], String(created.said ?? ""));
  const childName = child.id;
  await shown(ana, childName, view => !view.busy && view.entries.some(entry => entry.role === "assistant"));
  const records = (await ana.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions;
  assert.equal(records.find(item => item.id === childName)?.parentSessionId, parent.id, "the app lists the session under the one on another host that started it");

  const there = caller(ana, childName);
  const refused = await there({ action: "list" });
  assert.deepEqual([(refused.sessions as { id: string }[]).every(item => !item.id.includes(".")), (refused.unreached as { host: string; reason: string }[]).map(item => item.host)],
    [true, [mine.device]], String(refused.said ?? ""));
  assert.match((refused.unreached as { reason: string }[])[0]!.reason, /acts for you on other hosts only once you let it/);
  assert.match(String((await there({ action: "read", session: `${parseMeshSessionName(parent.id)!.session}.${mine.device}` })).said), /acts for you on other hosts only once you let it/);
  await put(ana.api, `/api/served-hosts/${theirs.device}`);
  const allowed = await until(async () => { await mine.logs.sync(); await theirs.logs.sync(); return there({ action: "list" }); },
    result => (result.sessions as { id: string }[] | undefined)?.some(item => item.id === `${parseMeshSessionName(parent.id)!.session}.${mine.device}`) === true, "Ana letting Bo's host act for her", 10);
  assert.equal(allowed.unreached, undefined);
  const back = await there({ action: "read", session: `${parseMeshSessionName(parent.id)!.session}.${mine.device}`, limit: 50 });
  assert.equal((back.session as { title: string }).title, "Ana's parent", String(back.said ?? ""));

  assert.deepEqual(sent.existing, { title: "Bo's notes" }, "Bo's host said that Ana's session didn't start the one it messaged");
  const other = await mine.logs.foundWorkspace("Other");
  await theirs.logs.join(decodeMeshCode(await mine.logs.inviteCode(other, "collaborator")) as never);
  await until(async () => { await mine.logs.sync(); await theirs.logs.sync(); return (await mine.logs.peers([other])).map(address => address.device); }, devices => devices.includes(theirs.device), "Ana's host knowing Bo's in the other workspace");
  const elsewhere = { action: "create", workspace: other, title: "In the other workspace", message: "Measure the gizmo", notify: true, placement: { hosts: [theirs.device] } };
  assert.match(String((await call(elsewhere)).said), /takes no session of yours in this workspace/, "Bo's host decides whether it takes hers there");
  await theirs.sessions.share(other, true);
  const second = await until(async () => { await mine.logs.sync(); return (await mine.logs.store.workspace(other))?.offers.find(item => item.member === theirs.person); }, item => item !== undefined, "Bo's offer of his host there");
  await mine.logs.answerOffer(other, second!.id, "accepted");
  await until(async () => { await theirs.logs.sync(); return (await theirs.logs.store.workspace(other))?.offers.find(item => item.id === second!.id)?.answer; }, answer => answer === "accepted", "Bo's host hearing it is that workspace's");
  const far = await call(elsewhere);
  const started = far.session as { id: string; workspace?: string; host?: string; parentSessionId?: string };
  assert.deepEqual([started.workspace, started.host, started.parentSessionId], [other, theirs.device, parseMeshSessionName(parent.id)!.session], String(far.said ?? ""));
  const opened = (far.message as { id: string }).id;
  await shown(ana, parent.id, view => !view.busy && view.entries.some(entry => entry.role === "user" && entry.text.includes(`finished message xs:${opened}`)));
  const marked = (await theirs.sessions.keptAllowed()).find(item => item.action === "create" && item.session === parseMeshSessionName(started.id)!.session && item.fromSession !== undefined);
  assert.deepEqual([marked?.workspace, marked?.fromWorkspace, marked?.fromTitle], [other, ws, "Ana's parent"], "Bo's host records the workspace it was asked from");

  const stranger = mine.sessions.authority();
  await assert.rejects(stranger.crossSessions({ id: parseMeshSessionName(parent.id)!.session, workspace: ws, owner: mine.person, title: "x", createdAt: new Date().toISOString(), model: faux },
    { sessionId: parseMeshSessionName(parent.id)!.session, actorId: theirs.person, admissionId: "a person's message", callId: "c", action: "read", targetSessionId: away } as never),
  (error: unknown) => /acts for you on other hosts only once you let it/.test((error as Error).message), "Ana's host acts on Bo's for Bo only once Bo lets it");
});

test("a workspace's database is kept by the host an owner chose among those members offered, holds its memory, which sessions read and agents add notes to, and is copied to the owners' hosts", { ...sessions, timeout: 420_000 }, async t => {
  const [mine, theirs] = await Promise.all([host(t, "Ana's host", { serves: true }), host(t, "Bo's host", { serves: true })]);
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await mine.logs.enrolCode());
  await bo.client.enrol(await theirs.logs.enrolCode());
  const ws = await mine.logs.foundWorkspace("Team");
  await theirs.logs.join(decodeMeshCode(await mine.logs.inviteCode(ws, "collaborator")) as never);
  const synced = async () => { await Promise.all([mine.logs.sync(), theirs.logs.sync(), ana.client.sync(), bo.client.sync()]); };
  await until(async () => { await synced(); return (await mine.logs.peers([ws])).map(address => address.device); }, devices => devices.includes(theirs.device), "the hosts knowing each other");
  for (const door of [ana, bo]) await until(async () => { await door.client.sync(); return door.client.workspaces(); }, found => found.some(item => item.id === ws), "each app holding the workspace");
  await put(ana.api, `/api/workspaces/${ws}/extensions`, { source: "piki:memory", enabled: true, tools: "automatic", settings: {} });
  type Memory = { memory: { instructions: string; memory: string; revision: number }; notes: { id: string; text: string }[]; pendingNotes: number; enabled: boolean; admin: boolean; database?: boolean };
  const before = await ana.api<Memory>(`/api/workspaces/${ws}/memory`);
  assert.deepEqual([before.database, before.memory.revision, before.admin], [false, 0, true], "with no host keeping it, the memory is empty and says so");
  await assert.rejects(put(ana.api, `/api/workspaces/${ws}/memory`, { revision: 0, memory: "x" }), refused(404, "refused", /keeps no database yet/));

  await put(bo.api, `/api/workspaces/${ws}/database-home`, { offer: { device: theirs.device, offered: true } });
  await assert.rejects(put(bo.api, `/api/workspaces/${ws}/database-home`, { home: theirs.device }), refused(403, "refused", /owners and admins choose/));
  type Home = { home: { device: string } | null; offered: { device: string }[]; mine: { device: string; offered: boolean }[]; admin: boolean };
  const offered = await until(async () => { await synced(); return ana.api<Home>(`/api/workspaces/${ws}/database-home`); }, found => found.offered.some(item => item.device === theirs.device), "Ana seeing Bo's offer");
  assert.deepEqual([offered.home, offered.mine.map(item => [item.device, item.offered]), offered.admin], [null, [[mine.device, false]], true]);
  await put(ana.api, `/api/workspaces/${ws}/database-home`, { home: theirs.device });
  await until(async () => { await synced(); return (await theirs.logs.store.workspace(ws))?.settings["database.home"]; }, value => value === theirs.device, "Bo's host hearing it keeps the database");

  const saved = await put<Memory>(ana.api, `/api/workspaces/${ws}/memory`, { revision: 0, memory: "Use pnpm.", instructions: "Be brief." });
  assert.deepEqual([saved.memory.memory, saved.memory.instructions, saved.memory.revision], ["Use pnpm.", "Be brief.", 1]);
  await assert.rejects(put(ana.api, `/api/workspaces/${ws}/memory`, { revision: 0, memory: "stale" }), refused(409, "refused", /changed since revision 0: it is at revision 1/));
  await assert.rejects(put(bo.api, `/api/workspaces/${ws}/memory`, { revision: 1, memory: "mine" }), refused(403, "refused", /Only the workspace's owners and admins change/));
  const answer = await mine.sessions.workspace(ws);
  assert.deepEqual(answer.memory, { instructions: "Be brief.", memory: "Use pnpm.", revision: 1, pendingNotes: 0 }, "every member's host reads the memory from the host that keeps it, for its sessions' instructions");

  const offeredModels = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.some(model => model.connectorId === mine.device), "Ana's host offering its models");
  const made = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: offeredModels.models.find(model => model.connectorId === mine.device)!.id, title: "Notes", trustedConnectorId: mine.device })).session;
  let asked = 0;
  const call = async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const content = `TEST_CALL memory ${JSON.stringify({ ...args })}`;
    await post(ana.api, `/api/sessions/${made.id}/submit`, { content, requestId: `memory-${++asked}` });
    const answered = (view: SessionView) => {
      const from = view.entries.findIndex(entry => entry.role === "user" && entry.text === content);
      return from < 0 ? undefined : view.entries.slice(from + 1).find(entry => entry.role === "assistant" && /^(Deterministic test provider result:|Denied:)/.test(entry.text))?.text;
    };
    const said = answered(await shown(ana, made.id, found => !found.busy && answered(found) !== undefined))!;
    const body = said.slice(said.indexOf("\n") + 1);
    try { return JSON.parse(body) as Record<string, unknown>; } catch { return { said: body }; }
  };
  const read = await call({ action: "read" });
  assert.equal((read.memory as { memory?: string } | undefined)?.memory, "Use pnpm.", String(read.said ?? ""));
  const noted = await call({ action: "note", text: "The gizmo lives in src/gizmo." });
  assert.deepEqual([(noted.note as { text?: string } | undefined)?.text, noted.pendingNotes], ["The gizmo lives in src/gizmo.", 1], String(noted.said ?? ""));
  const listed = await ana.api<Memory>(`/api/workspaces/${ws}/memory`);
  assert.deepEqual(listed.notes.map(note => note.text), ["The gizmo lives in src/gizmo."]);
  const resolved = await post<Memory>(ana.api, `/api/workspaces/${ws}/memory/notes`, { notes: [listed.notes[0]!.id], status: "accepted" });
  assert.equal(resolved.pendingNotes, 0);

  assert.equal(await theirs.sessions.copyDatabases(), 1, "the host that keeps it sends a copy to the one owner's host");
  assert.equal((await mine.sessions.databases.latestCopy(ws))?.memory.memory, "Use pnpm.");
  await put(ana.api, `/api/workspaces/${ws}/database-home`, { offer: { device: mine.device, offered: true } });
  await put(ana.api, `/api/workspaces/${ws}/database-home`, { home: mine.device });
  await until(async () => { await synced(); return (await mine.logs.store.workspace(ws))?.settings["database.home"]; }, value => value === mine.device, "Ana's host hearing it keeps the database now");
  const moved = await ana.api<Memory>(`/api/workspaces/${ws}/memory`);
  assert.deepEqual([moved.memory.memory, moved.memory.revision], ["Use pnpm.", 1], "a new home starts from the newest copy it finds");
  await assert.rejects(theirs.endpoint.ask(mine.address(), { type: "database", person: theirs.person, workspace: ws, action: "keep", body: true }, "session", { body: { copy: {} } })
    .then(answer => { if (answer.status !== 200) throw new Error(String((answer.body as { error?: string }).error)); }), /Only the host that keeps this workspace's database sends copies/);
});

test("a workspace's schedules are kept in its database, and its home starts each run on the schedule's host as its owner, once the owner lets that home act for them", { ...sessions, timeout: 420_000 }, async t => {
  const [mine, theirs] = await Promise.all([host(t, "Ana's host", { serves: true }), host(t, "Bo's host", { serves: true })]);
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await mine.logs.enrolCode());
  await bo.client.enrol(await theirs.logs.enrolCode());
  const ws = await mine.logs.foundWorkspace("Team");
  await theirs.logs.join(decodeMeshCode(await mine.logs.inviteCode(ws, "collaborator")) as never);
  const synced = async () => { await Promise.all([mine.logs.sync(), theirs.logs.sync(), ana.client.sync(), bo.client.sync()]); };
  await until(async () => { await synced(); return (await mine.logs.peers([ws])).map(address => address.device); }, devices => devices.includes(theirs.device), "the hosts knowing each other");
  for (const door of [ana, bo]) await until(async () => { await door.client.sync(); return door.client.workspaces(); }, found => found.some(item => item.id === ws), "each app holding the workspace");
  type Listing = { schedules: Schedule[]; canCreate: boolean; admin: boolean; models: { id: string; host?: string }[] };
  const at = `/api/workspaces/${ws}/schedules`;
  assert.deepEqual([(await ana.api<Listing>(at)).schedules, (await ana.api<Listing>(at)).canCreate], [[], false], "with no host keeping the database, there is nowhere to keep a schedule");
  await put(bo.api, `/api/workspaces/${ws}/database-home`, { offer: { device: theirs.device, offered: true } });
  await until(async () => { await synced(); return ana.api<{ offered: { device: string }[] }>(`/api/workspaces/${ws}/database-home`); }, found => found.offered.length === 1, "Bo's offer");
  await put(ana.api, `/api/workspaces/${ws}/database-home`, { home: theirs.device });
  await until(async () => { await synced(); return (await theirs.logs.store.workspace(ws))?.settings["database.home"]; }, value => value === theirs.device, "Bo's host keeping the database");

  const listing = await until(() => ana.api<Listing>(at), found => found.canCreate && found.models.some(model => model.host === mine.device), "the models of Ana's host to schedule on");
  const model = listing.models.find(item => item.host === mine.device)!;
  const made = (await post<{ schedule: { id: string; owner: string; nextRunAt: string | null } }>(ana.api, at, { name: "Nightly", cron: "0 3 * * *", timeZone: "UTC", content: "Check the gizmo", access: "auto", oneShot: true, modelId: model.id })).schedule;
  assert.deepEqual([made.owner, typeof made.nextRunAt], [mine.person, "string"]);
  await assert.rejects(post(ana.api, at, { name: "Too often", cron: "* * * * *", timeZone: "UTC", content: "x", modelId: model.id }), refused(400, "refused", /at least 5 minutes apart/));
  await assert.rejects(api(bo, "PATCH", `${at}/${made.id}`, { content: "mine now" }), refused(403, "refused", /Only a schedule's owner/));
  const listed = await ana.api<Listing>(at);
  assert.deepEqual(listed.schedules.map(item => [item.name, item.modelId, item.runIn, item.canManage]), [["Nightly", model.id, "child", true]]);

  await assert.rejects(post(ana.api, `${at}/${made.id}/run`), refused(502, "refused", /acts for the schedule's owner only once they let it/));
  assert.deepEqual((await ana.api<Listing>(at)).schedules.map(item => item.enabled), [false], "a run its home may not start pauses the schedule");
  await put(ana.api, `/api/served-hosts/${theirs.device}`);
  await until(async () => { await synced(); return servesOnFor(theirs, mine.person, theirs.device); }, yes => yes, "Bo's host hearing that Ana lets it act for her");
  await api(ana, "PATCH", `${at}/${made.id}`, { enabled: true });
  const ran = await post<{ startedSessionId?: string }>(ana.api, `${at}/${made.id}/run`);
  assert.equal(parseMeshSessionName(ran.startedSessionId ?? "")?.host, mine.device, "the run starts on the schedule's host, Ana's");
  const started = await shown(ana, ran.startedSessionId!, view => view.entries.some(entry => entry.role === "user" && entry.text === "Check the gizmo"));
  assert.ok(started.entries.length > 0);
  await until(async () => (await ana.api<{ sessions: SessionRecord[] }>("/api/sessions?archived=all")).sessions.find(item => item.id === ran.startedSessionId)?.status, status => status === "archived",
    "the session its run started archived once the run ended");

  await theirs.sessions.databases.change(ws, doc => ({ doc: { ...doc, schedules: doc.schedules.map(item => ({ ...item, nextRunAt: new Date(Date.now() - 1000).toISOString() })) }, answer: undefined }));
  assert.equal(await theirs.sessions.runWorkspaceSchedules(), 1, "its home runs a schedule when its time comes");
  const after = (await ana.api<Listing>(at)).schedules[0]!;
  assert.ok(after.lastSessionId && after.lastSessionId !== ran.startedSessionId && Date.parse(after.nextRunAt!) > Date.now(), "once, with its next time computed from now");
  await api(ana, "DELETE", `${at}/${made.id}`);
  assert.deepEqual((await ana.api<Listing>(at)).schedules, []);

  const chat = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: model.id, title: "Scheduler" })).session;
  const results = (view: SessionView) => view.entries.filter(entry => entry.role === "assistant" && /^Deterministic test provider result:\n\{/.test(entry.text));
  const call = async <T,>(args: Record<string, unknown>, count: number): Promise<T> => {
    await post(ana.api, `/api/sessions/${chat.id}/submit`, { content: `TEST_CALL schedule ${JSON.stringify(args)}`, requestId: `tool-${count}` });
    const view = await shown(ana, chat.id, found => !found.busy && results(found).length >= count);
    return JSON.parse(results(view).at(-1)!.text.split("\n").slice(1).join("\n")) as T;
  };
  type Row = { id: string; name: string; owner: string; host: string; model: { provider: string; modelId: string }; enabled: boolean; nextRunAt: string | null };
  const byTool = (await call<{ workspaceSchedule: Row }>({ action: "create", run_in: "workspace", cron: "0 4 * * 1", message: "Review the architecture", name: "Weekly review" }, 1)).workspaceSchedule;
  assert.deepEqual([byTool.name, byTool.owner, byTool.host, byTool.model, byTool.enabled, typeof byTool.nextRunAt], ["Weekly review", mine.person, mine.device, { provider: "faux", modelId: "faux-1" }, true, "string"],
    "the agent's run_in workspace keeps the schedule in the workspace's database, run on its session's host and model");
  assert.deepEqual((await ana.api<Listing>(at)).schedules.map(item => [item.name, item.modelId, item.sessionId]), [["Weekly review", model.id, null]], "the workspace's Schedules list it");
  const paused = (await call<{ workspaceSchedule: Row }>({ action: "update", id: byTool.id, enabled: false }, 2)).workspaceSchedule;
  assert.deepEqual([paused.id, paused.enabled, paused.nextRunAt], [byTool.id, false, null], "an update reaches it by its id alone");
  const listedByTool = await call<{ schedules: unknown[]; workspaceSchedules?: Row[] }>({ action: "list" }, 3);
  assert.deepEqual([listedByTool.schedules, listedByTool.workspaceSchedules?.map(item => item.id)], [[], [byTool.id]], "a list shows the owner's workspace schedules apart from the session's");
  assert.equal((await call<{ deleted: string }>({ action: "delete", id: byTool.id }, 4)).deleted, byTool.id);
  await post(ana.api, `/api/sessions/${chat.id}/submit`, { content: `TEST_CALL schedule ${JSON.stringify({ action: "update", id: byTool.id, enabled: true })}`, requestId: "tool-gone" });
  await shown(ana, chat.id, found => !found.busy && texts(found).includes("Neither this session nor the workspace's Schedules have such a schedule"));
  assert.deepEqual((await ana.api<Listing>(at)).schedules, []);
});

test("auto mode: the session's host chooses each message's model among its own that the workspace and the member let Auto choose, and an agent starts a session on the model Auto picks", { ...sessions, timeout: 300_000 }, async t => {
  const models: MeshModel[] = [{ provider: "faux", modelId: "faux-1", name: "Faux mini" }, { provider: "faux", modelId: "faux-2", name: "Faux opus" }];
  const shared = await host(t, "Ana's host", { serves: true, models });
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await shared.logs.enrolCode());
  const ws = await shared.logs.foundWorkspace("Team");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding the workspace");
  assert.deepEqual(await ana.api(`/api/workspaces/${ws}/auto-mode`), { enabled: false });
  await put(ana.api, `/api/workspaces/${ws}/extensions`, { source: "piki:auto-mode", enabled: true, tools: "automatic", settings: {} });
  assert.deepEqual(await ana.api(`/api/workspaces/${ws}/auto-mode`), { enabled: true });
  const chosen = await put<{ settings: { selected: string[] | null; workspace: string[] | null } }>(ana.api, `/api/workspaces/${ws}/auto-mode/models`, { models: ["faux/faux-1"] });
  assert.deepEqual(chosen.settings, { selected: ["faux/faux-1"], workspace: null });
  await until(async () => (await shared.logs.store.user(shared.person))?.settings["auto.models"], value => value !== undefined, "the host hearing Ana's Auto models");
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length === 2, "the host offering its models");
  const made = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models.find(model => model.modelId === "faux-1")!.id, title: "Auto" })).session;
  await post(ana.api, `/api/sessions/${made.id}/submit`, { content: "Rename a variable", requestId: "auto-1", options: { auto: true } });
  const ran = await shown(ana, made.id, view => !view.busy && view.entries.some(entry => entry.kind === "workspace.run-auto"));
  assert.match(ran.entries.find(entry => entry.kind === "workspace.run-auto")!.text, /Faux mini|faux-1/, "Auto chose among the one model Ana lets it");

  await put(ana.api, `/api/workspaces/${ws}/auto-mode/models`, { models: null });
  await until(async () => (await shared.logs.store.user(shared.person))?.settings["auto.models"], value => JSON.stringify(value) === "{}", "the host hearing Ana lets Auto choose any model");
  const content = `TEST_CALL sessions ${JSON.stringify({ action: "create", model: "auto", title: "Hard", message: "Carefully refactor the architecture across the whole codebase, a complex migration of the protocol and the parser" })}`;
  await post(ana.api, `/api/sessions/${made.id}/submit`, { content, requestId: "auto-2" });
  const said = await shown(ana, made.id, view => !view.busy && view.entries.some(entry => entry.role === "assistant" && entry.text.includes('"auto"')));
  const result = JSON.parse(said.entries.filter(entry => entry.role === "assistant" && entry.text.includes('"auto"')).at(-1)!.text.split("\n").slice(1).join("\n")) as { model: { modelId: string; auto: { complexity: string } } };
  assert.deepEqual([result.model.modelId, result.model.auto.complexity], ["faux-2", "complex"], "for a complex task Auto picks the larger model");
});

test("a new session may name the workspace's repositories it starts on, each at a branch, tag or commit, which its agent is told to clone before anything else", sessions, async t => {
  const shared = await host(t, "Ana's host", { serves: true });
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await shared.logs.enrolCode());
  const ws = await shared.logs.foundWorkspace("Team");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding the workspace");
  const added = await post<{ repository: { id: string } }>(ana.api, `/api/workspaces/${ws}/repositories`, { address: "https://github.com/acme/widget" });
  await until(async () => (await shared.logs.store.workspace(ws))?.settings[`repository.${added.repository.id}`], value => value !== undefined, "the host hearing of the repository");
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  await ana.api("/api/me", { method: "PATCH", body: { env: { APP_TEAM: "platform" } } });
  await until(async () => (await shared.logs.preferences.kept((await shared.logs.me()).person)).environment?.value, found => found !== undefined, "the host keeping its person's environment");
  const start = (repositories: unknown) => post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, title: "Pinned", repositories });
  await assert.rejects(start([{ id: "f".repeat(16) }]), refused(404, "refused", /not one of this workspace's/));
  await assert.rejects(start([{ id: added.repository.id, ref: "a b; rm -rf" }]), refused(400, "invalid_input", /branch, tag or commit/));
  const other = await post<{ repository: { id: string } }>(ana.api, `/api/workspaces/${ws}/repositories`, { address: "https://github.com/other/widget" });
  await until(async () => (await shared.logs.store.workspace(ws))?.settings[`repository.${other.repository.id}`], value => value !== undefined, "the host hearing of the second repository");
  const checked: string[] = [];
  const checking = refChecks.remoteRef;
  refChecks.remoteRef = (remote, _authorization, ref) => { checked.push(`${remote} ${ref}`); return Promise.resolve(ref === "nope" ? "missing" : "found"); };
  t.after(() => { refChecks.remoteRef = checking; });
  await assert.rejects(start([{ id: added.repository.id, ref: "nope" }]), refused(404, "refused", /has no branch or tag nope/), "a ref the repository lacks fails the start");
  const made = (await start([{ id: added.repository.id, ref: "v1.2.0" }, { id: other.repository.id }])).session;
  assert.deepEqual(checked, ["https://github.com/acme/widget.git nope", "https://github.com/acme/widget.git v1.2.0"], "the host checks each named ref before the session starts");
  const binding = JSON.parse(await readFile(join(shared.directory, "mesh", "runner", "sessions", parseMeshSessionName(made.id)!.session, "binding.json"), "utf8")) as { agent: { instructions: string }; owner: { env: Record<string, string> } };
  assert.deepEqual(binding.owner.env, { APP_TEAM: "platform" }, "a person's own session runs with the environment they set, which their host was passed");
  assert.match(binding.agent.instructions, /Its host clones each into the worktree before the first message/);
  assert.deepEqual((JSON.parse(await readFile(join(shared.directory, "mesh", "runner", "sessions", parseMeshSessionName(made.id)!.session, "binding.json"), "utf8")) as { session: { startClones?: unknown } }).session.startClones,
    [{ path: "acme-widget", url: "https://github.com/acme/widget.git", ref: "v1.2.0" }, { path: "other-widget", url: "https://github.com/other/widget.git", ref: null }], "the session's binding names what its host clones");
  assert.match(binding.agent.instructions, /- github\.com\/acme\/widget at v1\.2\.0: git clone https:\/\/github\.com\/acme\/widget\.git acme-widget && git -C acme-widget checkout v1\.2\.0/);
  assert.match(binding.agent.instructions, /- github\.com\/other\/widget: git clone https:\/\/github\.com\/other\/widget\.git other-widget\n?/, "two repositories of one name clone into folders of their own");

  const policy = await put<{ repository: { forbidDefaultBranchPush: boolean } }>(ana.api, `/api/workspaces/${ws}/repositories/${added.repository.id}/push-policy`, { forbidDefaultBranch: true });
  assert.equal(policy.repository.forbidDefaultBranchPush, true, "an owner forbids pushes to a repository's default branch, a field of its setting");
  await until(async () => (await shared.logs.store.workspace(ws))?.settings[`repository.${added.repository.id}`], value => (value as { forbidDefaultBranch?: boolean }).forbidDefaultBranch === true, "the host hearing the push policy");
  assert.deepEqual(await ana.api(`/api/workspaces/${ws}/github-reach`), { settings: { anyRepository: false } }, "a member's GitHub reach starts off on the mesh");
  assert.deepEqual(await put(ana.api, `/api/workspaces/${ws}/github-reach`, { anyRepository: true }), { settings: { anyRepository: true } });
});

test("a session's owner shares it by a read-only link, which anyone's device opens through its host with the link's secret, until it is turned off", sessions, async t => {
  const shared = await host(t, "Ana's host", { serves: true });
  const [ana, stranger] = await Promise.all([app(t, "Ana's phone"), app(t, "A stranger's browser")]);
  await ana.client.enrol(await shared.logs.enrolCode());
  const ws = await shared.logs.foundWorkspace("Team");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding the workspace");
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  const made = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, title: "Shared work" })).session;
  await post(ana.api, `/api/sessions/${made.id}/submit`, { content: "Make the widget blue", requestId: "share-1" });
  await shown(ana, made.id, view => !view.busy && view.entries.some(entry => entry.role === "assistant"));
  await post(ana.api, `/api/sessions/${made.id}/ask`, { content: "A side question nobody else sees", requestId: "share-2" }).catch(() => undefined);
  assert.deepEqual(await ana.api(`/api/sessions/${made.id}/link`), { link: null, excerpts: [] });
  const link = (await put<{ link: { url: string; createdAt: string } }>(ana.api, `/api/sessions/${made.id}/link`)).link;
  assert.match(link.url, /^https:\/\/pikibun\.com\/#\/shared\/[A-Za-z0-9_-]+$/);
  const token = link.url.split("/#/shared/")[1]!;
  const opened = await stranger.api<{ session: { title: string; ownerName: string; status: string } }>(`/api/shared?token=${token}`);
  assert.deepEqual([opened.session.title, opened.session.status], ["Shared work", "ready"], "a device that is nobody's opens it, through the session's host");
  const view = (await stranger.api<{ view: { busy: boolean; entries: { text: string; actorId?: string }[] } }>(`/api/shared/view?token=${token}`)).view;
  assert.ok(view.entries.some(entry => entry.text === "Make the widget blue"), "the shared conversation");
  assert.ok(!view.entries.some(entry => entry.text.includes("side question")), "never a side ask");
  assert.ok(view.entries.every(entry => entry.actorId === undefined), "nor who sent each message");
  assert.equal((opened.session as { excerpt?: unknown }).excerpt, undefined, "the whole session's link names no excerpt");
  await assert.rejects(stranger.api(`/api/shared?token=${token.slice(0, -4)}AAAA`), refused(404, "not_found"));

  const conversation = await shown(ana, made.id, current => !current.busy && current.entries.some(entry => entry.role === "assistant"));
  const question = conversation.entries.find(entry => entry.role === "user" && entry.text === "Make the widget blue")!;
  const excerpts = `/api/sessions/${made.id}/link/excerpts`;
  await assert.rejects(post(ana.api, excerpts, { entries: [] }), refused(400, "invalid_input"), "a link of messages names at least one");
  await assert.rejects(post(ana.api, excerpts, { entries: [question.id, question.id] }), refused(400, "invalid_input"), "and each once");
  await assert.rejects(post(ana.api, excerpts, { entries: ["999:999"] }), refused(409, "refused", /shared conversation/), "only messages of the shared conversation");
  const excerpt = (await post<{ excerpt: { id: string; url: string; createdAt: string; messages: number } }>(ana.api, excerpts, { entries: [question.id] })).excerpt;
  assert.equal(excerpt.messages, 1);
  const some = excerpt.url.split("/#/shared/")[1]!;
  assert.notEqual(some, token, "a link of its own, beside the whole session's");
  const part = await stranger.api<{ session: { title: string; excerpt?: { messages: number } } }>(`/api/shared?token=${some}`);
  assert.deepEqual([part.session.title, part.session.excerpt?.messages], ["Shared work", 1]);
  const partView = (await stranger.api<{ view: { busy: boolean; entries: { text: string; actorId?: string }[] } }>(`/api/shared/view?token=${some}`)).view;
  assert.deepEqual(partView.entries.map(entry => entry.text), ["Make the widget blue"], "only the chosen message, not the reply after it");
  assert.equal(partView.busy, false);
  const listed = await ana.api<{ excerpts: { id: string; url: string; messages: number }[] }>(`/api/sessions/${made.id}/link`);
  assert.deepEqual(listed.excerpts.map(item => [item.id, item.url, item.messages]), [[excerpt.id, excerpt.url, 1]], "its owner reads the links back");
  await api(ana, "DELETE", `${excerpts}/${excerpt.id}`);
  await assert.rejects(stranger.api(`/api/shared/view?token=${some}`), refused(404, "not_found"), "a link of messages turned off opens nothing");
  assert.ok((await stranger.api<{ view: { entries: unknown[] } }>(`/api/shared/view?token=${token}`)).view.entries.length > 0, "and the whole session's link still works");
  await api(ana, "DELETE", `/api/sessions/${made.id}/link`);
  await assert.rejects(stranger.api(`/api/shared/view?token=${token}`), refused(404, "not_found", /turned it off/), "a link turned off opens nothing at once");
});

async function servesOnFor(host: Host, person: string, device: string): Promise<boolean> {
  const user = await host.logs.store.user(person);
  return Object.entries(user?.settings ?? {}).some(([key, value]) => key.startsWith("served.") && value === true && key.endsWith(Array.from(Buffer.from(device, "base64url"), byte => byte.toString(16).padStart(2, "0")).join("")));
}

const api = <T>(door: App, method: "PATCH" | "DELETE", path: string, body?: unknown) => door.api<T>(path, { method, ...(body === undefined ? {} : { body }) });

function splitHost(id: string): string | undefined {
  return parseMeshSessionName(id)?.host;
}

test("a session's schedules are kept and run by its host: a message to the session, or a new session each time, when its time comes", sessions, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-app-schedules-")));
  await chmod(directory, 0o700);
  let ahead = 0;
  const setClock = (time: string) => { ahead = Date.parse(time) - Date.now(); };
  const mesh = await HostMesh.start(directory, {
    ...loopback, syncMs: 3_600_000, name: "Host", now: () => Date.now() + ahead,
    sessions: (authority, device) => new RunnerRuntime({
      directory: join(directory, "mesh", "runner"), device,
      models: { manifest: () => Promise.resolve([{ ...fauxModel, thinkingLevels: ["off"] }]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
      runner: { allowFaux: true, unsandboxed: true },
    }, authority),
  });
  t.after(async () => { await mesh.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const [ana, reader] = await Promise.all([app(t, "Ana's phone"), app(t, "A viewer's phone")]);
  await ana.client.enrol(await mesh.logs.enrolCode());
  await reader.client.found();
  const ws = await mesh.logs.foundWorkspace("Team");
  await reader.client.join(await mesh.logs.inviteCode(ws, "viewer"));
  await mesh.sessions.share(ws, true);
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding its person's workspace");
  const offered = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  await until(() => reader.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`).catch(() => undefined), found => found !== undefined, "the viewer's app reaching the host");
  setClock("2031-03-03T10:02:00.000Z");
  const made = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: offered.models[0]!.id, title: "The nightly" })).session;
  const base = `/api/sessions/${made.id}/schedules`;
  type Listing = { schedules: Schedule[]; canManage: boolean; canCreate: boolean; models: { id: string }[]; childModels: boolean };
  assert.deepEqual(await ana.api<Listing>(base), { schedules: [], canManage: true, canCreate: true, models: [{ id: `${mesh.device}/faux/faux-1`, name: fauxModel.name, provider: "faux", modelId: "faux-1", thinkingLevels: ["off"], host: mesh.device }], childModels: true });
  const seen = await until(() => reader.api<Listing>(base).catch(() => undefined), found => found !== undefined, "the viewer's app reaching the session's host");
  assert.deepEqual([seen!.canCreate, seen!.canManage, seen!.models], [false, false, []]);
  await assert.rejects(post(reader.api, base, { cron: "*/5 * * * *", content: "Theirs" }), refused(403, "refused"));
  await assert.rejects(post(ana.api, base, { cron: "every day", content: "TEST_IDENTITY" }), refused(400, "refused"));
  await assert.rejects(post(ana.api, base, { cron: "*/5 * * * *" }), refused(400, "refused", /cron expression and the message/));
  await assert.rejects(post(ana.api, base, { cron: "*/5 * * * *", content: "TEST_IDENTITY", modelId: `${mesh.device}/faux/faux-1` }), refused(400, "refused", /run it in a new session/));
  await assert.rejects(post(ana.api, base, { cron: "*/5 * * * *", content: "TEST_IDENTITY", runIn: "child", modelId: "elsewhere/faux/faux-1" }), refused(400, "invalid_input", /its session's host/));

  const wake = (await post<{ schedule: Schedule }>(ana.api, base, { cron: "*/5 * * * *", content: "TEST_IDENTITY", name: "Check" })).schedule;
  assert.deepEqual([wake.runIn, wake.sessionId, wake.enabled, wake.nextRunAt, wake.access, wake.ownerId, wake.lastRunAt], ["session", made.id, true, "2031-03-03T10:05:00.000Z", "auto", mesh.person, null]);
  const record = async () => (await ana.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.find(item => item.id === made.id)!;
  assert.equal((await record()).nextScheduledAt, "2031-03-03T10:05:00.000Z", "a session is listed with when it is next woken");
  assert.deepEqual(await mesh.sessions.runSchedules(), { ran: 0, archived: 0 }, "nothing runs before its time");
  setClock("2031-03-03T10:05:20.000Z");
  assert.deepEqual(await mesh.sessions.runSchedules(), { ran: 1, archived: 0 });
  const woken = await shown(ana, made.id, found => !found.busy && found.entries.some(entry => entry.role === "assistant" && /Deterministic test provider result/.test(entry.text)));
  assert.equal(woken.entries.find(entry => entry.role === "user")!.text, "TEST_IDENTITY", "the session is sent the schedule's message, as its owner");
  const after = (await ana.api<Listing>(base)).schedules[0]!;
  assert.deepEqual([after.nextRunAt, after.lastRunAt?.slice(0, 17), typeof after.lastSubmissionId, after.lastError], ["2031-03-03T10:10:00.000Z", "2031-03-03T10:05:", "string", null]);
  assert.deepEqual(await mesh.sessions.runSchedules(), { ran: 0, archived: 0 }, "and once for each time");

  await post(ana.api, `/api/sessions/${made.id}/submit`, { content: "TEST_HOLD 3000", requestId: "held" });
  await shown(ana, made.id, found => found.busy);
  setClock("2031-03-03T10:10:05.000Z");
  assert.deepEqual(await mesh.sessions.runSchedules(), { ran: 0, archived: 0 });
  assert.deepEqual([(await ana.api<Listing>(base)).schedules[0]!.lastError, (await ana.api<Listing>(base)).schedules[0]!.nextRunAt], ["session_busy", "2031-03-03T10:15:00.000Z"], "a run that comes while the session works is skipped, not queued");
  await shown(ana, made.id, found => !found.busy);
  await assert.rejects(reader.api(`${base}/${wake.id}`, { method: "PATCH", body: { enabled: false } }), refused(403, "refused"));
  const paused = (await ana.api<{ schedule: Schedule }>(`${base}/${wake.id}`, { method: "PATCH", body: { enabled: false } })).schedule;
  assert.deepEqual([paused.enabled, paused.nextRunAt, (await record()).nextScheduledAt], [false, null, undefined]);

  await post(ana.api, `/api/sessions/${made.id}/submit`, { content: `TEST_CALL schedule ${JSON.stringify({ action: "create", cron: "0 9 * * *", time_zone: "Europe/Berlin", message: "Write the morning report", run_in: "child", name: "Morning" })}`, requestId: "tool" });
  const byTool = await shown(ana, made.id, found => !found.busy && found.entries.filter(entry => entry.role === "assistant" && /^Deterministic test provider result:\n\{/.test(entry.text)).length >= 2);
  const said = JSON.parse(byTool.entries.filter(entry => entry.role === "assistant").at(-1)!.text.split("\n").slice(1).join("\n")) as { schedule: Schedule };
  assert.deepEqual([said.schedule.runIn, said.schedule.sessionId, said.schedule.name, said.schedule.nextRunAt, said.schedule.timeZone], ["child", null, "Morning", "2031-03-04T08:00:00.000Z", "Europe/Berlin"]);
  const both = (await ana.api<Listing>(base)).schedules;
  assert.deepEqual(both.map(item => [item.name, item.runIn, item.originSessionId]), [["Check", "session", undefined], ["Morning", "child", made.id]], "a session lists what wakes it and what was made in it");
  const ranNow = await post<{ submissionId: string; startedSessionId: string }>(ana.api, `${base}/${said.schedule.id}/run`);
  const started = await until(async () => (await ana.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.find(item => item.id === ranNow.startedSessionId), found => found !== undefined, "the session a run started being listed");
  assert.deepEqual([started!.title, started!.parentSessionId, started!.ownerId], ["Morning · 2031-03-03 11:10", made.id, mesh.person], "a run in a new session starts one under the session it was made in, named for its time there");
  const report = await shown(ana, ranNow.startedSessionId, found => !found.busy && found.entries.some(entry => entry.role === "assistant"));
  assert.equal(report.entries.find(entry => entry.role === "user")!.text, "Write the morning report");
  assert.deepEqual(await mesh.sessions.runSchedules(), { ran: 0, archived: 1 }, "and it is archived once its run ended");
  await until(async () => (await ana.api<{ sessions: SessionRecord[] }>("/api/sessions?archived=all")).sessions.find(item => item.id === ranNow.startedSessionId)?.status, status => status === "archived", "the app being told that it was archived");
  assert.deepEqual(await ana.api(`${base}/${said.schedule.id}`, { method: "DELETE" }), { deleted: said.schedule.id });
  assert.deepEqual((await ana.api<Listing>(base)).schedules.map(item => item.name), ["Check"]);
  const kept = JSON.parse(await readFile(join(directory, "mesh", "schedules.json"), "utf8")) as { schedules: { name: string; owner: string }[] };
  assert.deepEqual(kept.schedules.map(item => [item.name, item.owner]), [["Check", mesh.person]], "the host keeps them in a file of its own");
});

test("a person keeps tokens on their hosts from an app, trusts hosts with them, and lends one to a workspace", bounded, async t => {
  const [mine, other] = await Promise.all([host(t, "My host"), host(t, "Their host")]);
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await mine.logs.enrolCode());
  await bo.client.enrol(await other.logs.enrolCode());
  await until(async () => { await ana.client.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 1 && Boolean(hosts[0]!.address), "the app knowing where its person's host is reached");
  const token = `ghp_${"c".repeat(36)}`;
  const hostRow = (trusted: boolean) => ({ id: mine.device, name: "My host", trusted, reached: true });
  assert.deepEqual(await ana.api("/api/git/accounts"), { accounts: [], hosts: [hostRow(false)] });
  await assert.rejects(post(ana.api, "/api/git/accounts", { provider: "github" }), refused(400, "invalid_input", /a host and a token/));
  await assert.rejects(post(ana.api, "/api/git/accounts", { provider: "svn", host: "example.test", token }), refused(400, "invalid_input"));
  const made = (await post<{ account: { id: string; provider: string; host: string; login: string; hosts: string[] } }>(ana.api, "/api/git/accounts", { provider: "github", token, account: "ada" })).account;
  assert.deepEqual([made.provider, made.host, made.login, made.hosts], ["github", "github.com", "ada", [mine.device]]);
  assert.deepEqual((await mine.sessions.credentials.list()).map(item => [item.id, item.token, item.origin]), [[made.id, token, mine.device]], "the token is on the host, and the app keeps none");
  const listed = await ana.api<{ accounts: { id: string; login: string; hosts: string[] }[] }>("/api/git/accounts");
  assert.deepEqual(listed.accounts.map(item => [item.id, item.login, item.hosts]), [[made.id, "ada", [mine.device]]]);
  assert.ok(!JSON.stringify(listed).includes(token));
  const tab = await app(t, "Ana's browser", memoryStorage(), { kind: "browser", device: await newBrowserKey() });
  await tab.client.enrol(await mine.logs.enrolCode("browser"));
  await until(async () => { await tab.client.sync(); return tab.client.ownHosts(); }, hosts => hosts.length === 1 && Boolean(hosts[0]!.address), "the browser knowing where its person's host is reached");
  await assert.rejects(tab.api("/api/git/accounts"), refused(403, "browser", /^Your Git accounts aren't shown in a browser: .* Use the app, or pikibun mesh on a host\.$/),
    "a browser is told that its person's tokens aren't a browser's to see, rather than that their hosts are unreachable");
  await assert.rejects(tab.client.askOwn(mine.device, "credentials"), (error: unknown) => (error as { status?: number }).status === 403, "which its person's host refuses it too, if asked");
  await assert.rejects(post(bo.api, "/api/git/accounts", { provider: "github", token, connectorId: mine.device }), refused(409, "no_host"), "nobody keeps a token on another person's host");

  const real = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "api.github.com") return real(input, init);
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${token}`);
    if (url.pathname === "/repos/quabug/black-eight") return Response.json({ id: 9, full_name: "quabug/black-eight", default_branch: "main", private: false });
    if (url.pathname === "/repos/ada/old-name") return new Response(null, { status: 301, headers: { location: "https://api.github.com/repositories/7" } });
    return Response.json(url.pathname === "/user/repos" ? [{ id: 7, full_name: "ada/engine", default_branch: "trunk", private: true }, { id: 8, full_name: "not a name", default_branch: "main" }] : {}, { status: url.pathname === "/user/repos" ? 200 : 404 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  assert.deepEqual(await ana.api(`/api/git/accounts/${made.id}/repositories`), { repositories: [{ id: "7", fullName: "ada/engine", defaultBranch: "trunk", private: true }], truncated: false },
    "what a token reaches is asked of GitHub by the host that keeps it");
  const lookup = (address: string) => ana.api(`/api/git/accounts/${made.id}/repositories?path=${encodeURIComponent(address)}`);
  assert.deepEqual(await lookup("https://github.com/quabug/black-eight"), { repositories: [{ id: "9", fullName: "quabug/black-eight", defaultBranch: "main", private: false }], truncated: false },
    "a repository looked up by its address is that repository, not the first one the token reaches");
  await assert.rejects(lookup("https://github.com/ada/missing"), (error: unknown) => error instanceof ApiError && error.status === 404 && /ada\/missing/.test(error.message));
  await assert.rejects(lookup("not a repository"), refused(400, "invalid_input"));
  await assert.rejects(lookup("https://github.com/ada/old-name"), (error: unknown) => error instanceof ApiError && error.status === 404 && /moved ada\/old-name/.test(error.message),
    "a renamed or transferred repository is said to have moved");
  const asked = await ana.client.askOwn(mine.device, "credential-repositories", { id: made.id, fullName: "../.." });
  assert.equal(asked.status, 400, "the host refuses a name that isn't a repository's");
  const askOwn = ana.client.askOwn.bind(ana.client);
  ana.client.askOwn = (async (device, action, body, options) => (body && typeof body === "object" && "fullName" in body
    ? { status: 404, body: { error: "This host keeps no credential with that ID" } }
    : askOwn(device, action, body, options))) as typeof ana.client.askOwn;
  assert.deepEqual(await lookup("https://github.com/ada/engine"), { repositories: [{ id: "7", fullName: "ada/engine", defaultBranch: "trunk", private: true }], truncated: false },
    "a host from before lookups by name is asked for its list, and only the repository named is kept");
  await assert.rejects(lookup("https://github.com/quabug/black-eight"), (error: unknown) => error instanceof ApiError && error.status === 404,
    "and none other is taken in its place");
  ana.client.askOwn = askOwn;

  const pat = "a".repeat(52);
  const azure = (await post<{ account: { id: string; provider: string; host: string } }>(ana.api, "/api/git/accounts", { provider: "azure-devops", token: pat, account: "shiningpie" })).account;
  assert.deepEqual([azure.provider, azure.host], ["azure-devops", "dev.azure.com"]);
  const github = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "dev.azure.com") return github(input, init);
    assert.equal(new Headers(init?.headers).get("authorization"), `Basic ${Buffer.from(`:${pat}`).toString("base64")}`);
    if (url.pathname === "/shiningpie/ShiningPie/_apis/git/repositories/ShiningPie") {
      return Response.json({ id: "0d6c", name: "ShiningPie", defaultBranch: "refs/heads/main", project: { name: "ShiningPie", visibility: "private" } });
    }
    return Response.json({ message: "TF401019: The Git repository does not exist" }, { status: 404 });
  }) as typeof fetch;
  const lookupAzure = (address: string) => ana.api(`/api/git/accounts/${azure.id}/repositories?path=${encodeURIComponent(address)}`);
  const shiningPie = { repositories: [{ id: "0d6c", fullName: "shiningpie/ShiningPie/ShiningPie", defaultBranch: "main", private: true }], truncated: false };
  assert.deepEqual(await lookupAzure("https://dev.azure.com/ShiningPie/ShiningPie/_git/ShiningPie"), shiningPie,
    "an Azure DevOps account looks its repository up by address, on Azure DevOps, not as a github.com one");
  assert.deepEqual(await lookupAzure("shiningpie/ShiningPie/ShiningPie"), shiningPie, "or by organization/project/name");
  await assert.rejects(lookupAzure("https://dev.azure.com/ShiningPie/ShiningPie/_git/Missing"),
    (error: unknown) => error instanceof ApiError && error.status === 404 && /Azure DevOps has no repository shiningpie\/ShiningPie\/Missing/.test(error.message));
  await assert.rejects(lookupAzure("owner/name"), refused(400, "invalid_input", /organization\/project\/name of a repository on dev\.azure\.com/));
  globalThis.fetch = github;
  await ana.api(`/api/git/accounts/${azure.id}`, { method: "DELETE" });

  assert.deepEqual(await ana.api("/api/trusted-hosts"), { hosts: [] });
  await assert.rejects(ana.api(`/api/trusted-hosts/${other.device}`, { method: "PUT" }), refused(404, "refused", /isn't one of your hosts/));
  assert.deepEqual(await ana.api(`/api/trusted-hosts/${mine.device}`, { method: "PUT" }), { ok: true });
  assert.deepEqual(await ana.api("/api/trusted-hosts"), { hosts: [{ connectorId: mine.device, trustedAt: "" }] });
  assert.deepEqual((await ana.api<{ hosts: unknown[] }>("/api/git/accounts")).hosts, [hostRow(true)]);

  const ws = await mine.logs.foundWorkspace("Team");
  await bo.client.join(await mine.logs.inviteCode(ws, "collaborator"));
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding its person's workspace");
  const at = `/api/workspaces/${ws}/connections`;
  assert.deepEqual(await ana.api(at), { connections: [] });
  await assert.rejects(post(ana.api, at, { accountId: "0".repeat(16) }), refused(404, "not_found"));
  assert.deepEqual(await post(ana.api, at, { accountId: made.id }), { lent: { workspace: ws, offered: true, accepted: true } });
  const lent = (await ana.api<{ connections: Record<string, unknown>[] }>(at)).connections;
  assert.deepEqual(lent.map(item => [item.family, item.provider, item.host, item.name, item.state, item.writes, item.mine]), [["git", "github", "github.com", "ada", "accepted", false, true]],
    "a lent account is an offer in the workspace's log, read-only unless said otherwise, and holds no token");
  assert.ok(!JSON.stringify((await mine.logs.store.workspace(ws))!.offers).includes(token));
  await until(async () => { await bo.client.sync(); return bo.api<{ connections: Record<string, unknown>[] }>(at); }, read => read.connections.length === 1, "the other member reading the offer");
  const theirs = (await bo.api<{ connections: Record<string, unknown>[] }>(at)).connections[0]!;
  assert.deepEqual([theirs.name, theirs.mine], ["ada", false]);
  await assert.rejects(bo.api(`${at}/${String(theirs.id)}`, { method: "DELETE" }), refused(403, "refused", /Only whoever lent an account takes it back/));
  await assert.rejects(bo.api(`${at}/${String(theirs.id)}/repositories`), refused(403, "refused"));
  assert.deepEqual(await ana.api(`${at}/${String(lent[0]!.id)}/repositories`), { repositories: [{ id: "7", fullName: "ada/engine", defaultBranch: "trunk", private: true }], truncated: false });

  assert.deepEqual(await ana.api(`/api/git/accounts/${made.id}`, { method: "DELETE" }), { ok: true, removed: 1 });
  assert.deepEqual(await mine.sessions.credentials.list(), []);
  await until(async () => { await ana.client.sync(); return ana.api<{ connections: unknown[] }>(at); }, read => read.connections.length === 0, "the offer withdrawn with the token it lent");
  await assert.rejects(ana.api(`/api/git/accounts/${made.id}`, { method: "DELETE" }), refused(404, "not_found"));
  assert.deepEqual((await put<{ account: { host: string } }>(ana.api, "/api/git/accounts/github", { token })).account.host, "github.com");
  assert.deepEqual(await ana.api("/api/git/accounts/github", { method: "DELETE" }), { ok: true, removed: 1 });
});

test("a person keeps model keys on their hosts from an app, lends one to a workspace but no subscription, and forgets one kept by several hosts at once", bounded, async t => {
  const [mine, second, other] = await Promise.all([host(t, "My host"), host(t, "My second host"), host(t, "Their host")]);
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await mine.logs.enrolCode());
  await bo.client.enrol(await other.logs.enrolCode());
  const code = decodeMeshCode(await mine.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  await second.logs.enrolWith(code);
  await until(async () => { await ana.client.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 2 && hosts.every(item => item.address), "the app knowing where its person's hosts are reached");
  const token = "sk-proj-abcdefgh1234";
  type Listed = { keys: { id: string; name: string; kind: string; hint: string; hosts: string[]; workspaces: { id: string; state: string }[] }[]; providers: { id: string }[] };

  const empty = await ana.api<Listed>("/api/me/model-keys");
  assert.deepEqual(empty.keys, []);
  assert.ok(empty.providers.some(item => item.id === "openrouter"));
  await assert.rejects(post(ana.api, "/api/me/model-keys", { provider: "nope", key: token }), refused(400, "invalid_input"));
  await assert.rejects(post(ana.api, "/api/me/model-keys", { provider: "openai", key: token, models: ["none-such"] }), refused(400, "refused", /None of OpenAI's models matches those/));
  await assert.rejects(post(bo.api, "/api/me/model-keys", { provider: "openai", key: token, connectorId: mine.device }), refused(409, "no_host"), "nobody keeps a key on another person's host");
  const made = (await post<{ key: { id: string; hosts: string[] } }>(ana.api, "/api/me/model-keys", { provider: "openai", key: token, name: "Work", models: ["gpt-5*"], connectorId: mine.device })).key;
  const max = (await post<{ key: { id: string; kind: string } }>(ana.api, "/api/me/model-keys", { provider: "anthropic", key: "sk-ant-oat01-abcdefgh5678", connectorId: mine.device })).key;
  assert.equal(max.kind, "subscription");
  assert.deepEqual((await mine.sessions.modelKeys.list()).map(item => item.key), [token, "sk-ant-oat01-abcdefgh5678"], "the key is on the host, and the app keeps none");
  const listed = await ana.api<Listed>("/api/me/model-keys");
  assert.ok(!JSON.stringify(listed).includes(token) && !JSON.stringify(listed).includes("sk-ant-oat"));
  assert.deepEqual(listed.keys.map(item => [item.id, item.name, item.kind, item.hint, item.hosts]), [[made.id, "Work", "api", "1234", [mine.device]], [max.id, "Anthropic", "subscription", "5678", [mine.device]]]);

  const ws = await mine.logs.foundWorkspace("Team");
  await bo.client.join(await mine.logs.inviteCode(ws, "collaborator"));
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding its person's workspace");
  assert.deepEqual((await ana.api<Listed>("/api/me/model-keys")).keys[0]!.workspaces.map(item => [item.id, item.state]), [[ws, "none"]]);
  await assert.rejects(ana.api(`/api/workspaces/${ws}/model-keys/${max.id}`, { method: "PUT" }), refused(403, "refused", /is a subscription/), "a subscription isn't lent");
  assert.deepEqual(await ana.api(`/api/workspaces/${ws}/model-keys/${made.id}`, { method: "PUT" }), { lent: { workspace: ws, offered: true, accepted: true } });
  assert.deepEqual((await ana.api<Listed>("/api/me/model-keys")).keys[0]!.workspaces.map(item => [item.id, item.state]), [[ws, "accepted"]]);
  await until(async () => { await bo.client.sync(); return bo.api<{ keys: { keyId: string; mine: boolean; state: string }[] }>(`/api/workspaces/${ws}/model-keys`); },
    read => read.keys.length === 1 && read.keys[0]!.keyId === made.id && !read.keys[0]!.mine && read.keys[0]!.state === "accepted", "the other member reading the lent key");
  assert.ok(!JSON.stringify((await mine.logs.store.workspace(ws))!.offers).includes(token));
  await assert.rejects(bo.api(`/api/workspaces/${ws}/model-keys/${made.id}`, { method: "DELETE" }), refused(403, "refused"));
  assert.deepEqual(await ana.api(`/api/workspaces/${ws}/model-keys/${made.id}`, { method: "DELETE" }), { ok: true });
  assert.deepEqual((await ana.api<Listed>("/api/me/model-keys")).keys[0]!.workspaces.map(item => [item.id, item.state]), [[ws, "none"]], "taken back, it is lent no more");

  await mine.logs.set(trustedHostKey(mine.device), true);
  await mine.logs.set(trustedHostKey(second.device), true);
  await second.logs.pull(mine.address(), [mine.person]);
  await mine.sessions.own.sync();
  assert.deepEqual((await ana.api<Listed>("/api/me/model-keys")).keys.find(item => item.id === made.id)!.hosts.sort(), [mine.device, second.device].sort(), "a key the hosts a person trusts pass on is listed once, with each host that keeps it");
  const own = second.sessions.own;
  const forget = own.forgetModelKey.bind(own);
  own.forgetModelKey = async id => { await second.sessions.modelKeys.remove(id); return forget(id); };
  assert.deepEqual(await ana.api(`/api/me/model-keys/${made.id}`, { method: "DELETE" }), { ok: true, removed: 1 },
    "a host that forgot the key as the door asks it, as the first host's sync makes it do, is no error");
  assert.deepEqual([...await mine.sessions.modelKeys.list(), ...await second.sessions.modelKeys.list()].map(item => item.id).filter(id => id === made.id), []);
  await assert.rejects(ana.api(`/api/me/model-keys/${made.id}`, { method: "DELETE" }), refused(404, "not_found"));
});

test("a person signs in to GitHub from an app by a code, and one of their hosts keeps the token GitHub grants", bounded, async t => {
  const mine = await host(t, "My host");
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await mine.logs.enrolCode());
  await until(async () => { await ana.client.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 1 && Boolean(hosts[0]!.address), "the app knowing where its person's host is reached");
  const granted = `gho_${"d".repeat(36)}`;
  let authorized = false;
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "github.com" && url.host !== "api.github.com") return real(input, init);
    asked.push(url.pathname);
    if (url.pathname === "/login/device/code") {
      const sent = new URLSearchParams(String(init?.body));
      assert.equal(sent.get("client_id"), "Ov23liyoi7u2Ff6853PM");
      assert.equal(sent.get("client_secret"), null, "the device flow sends no secret");
      return Response.json({ device_code: "device-code-on-the-host", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 1 });
    }
    if (url.pathname === "/login/oauth/access_token") {
      assert.equal(new URLSearchParams(String(init?.body)).get("device_code"), "device-code-on-the-host");
      return Response.json(authorized ? { access_token: granted, token_type: "bearer", scope: "repo" } : { error: "authorization_pending" });
    }
    if (url.pathname === "/user") {
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${granted}`);
      return Response.json({ id: 1, login: "ada" });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });

  const { signIn } = await post<{ signIn: { id: string; userCode: string; verificationUri: string; interval: number } }>(ana.api, "/api/git/accounts/github/device", {});
  assert.deepEqual([signIn.userCode, signIn.verificationUri, signIn.interval], ["ABCD-1234", "https://github.com/login/device", 1]);
  assert.ok(signIn.id.startsWith(`${mine.device}.`), "the sign-in is named by the host it started on");
  assert.ok(!JSON.stringify(signIn).includes("device-code-on-the-host"), "the device code stays on the host");
  const check = () => post<{ status: string; interval?: number; account?: { provider: string; host: string; login: string } }>(ana.api, `/api/git/accounts/github/device/${encodeURIComponent(signIn.id)}`, {});
  assert.equal((await check()).status, "pending");
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal((await check()).status, "pending", "GitHub hasn't been authorized yet");
  authorized = true;
  const connected = await until(async () => { await new Promise(resolve => setTimeout(resolve, 300)); return check(); }, answer => answer.status === "connected", "GitHub granting the sign-in");
  assert.deepEqual(connected.account && [connected.account.provider, connected.account.host, connected.account.login], ["github", "github.com", "ada"]);
  assert.deepEqual((await mine.sessions.credentials.list()).map(item => [item.provider, item.host, item.account, item.token]), [["github", "github.com", "ada", granted]]);
  const listed = await ana.api<{ accounts: { provider: string; login: string }[] }>("/api/git/accounts");
  assert.deepEqual(listed.accounts.map(item => [item.provider, item.login]), [["github", "ada"]], "the app lists the account its host keeps");
  assert.ok(!JSON.stringify(listed).includes(granted));
  await assert.rejects(check(), refused(404, "refused"), "a sign-in that finished is gone");
  await assert.rejects(post(ana.api, "/api/git/accounts/github/device/nothing", {}), refused(404, "not_found"));

  const limited = await mine.sessions.credentials.add({ host: "github.com", provider: "github", account: "ada", token: `github_pat_${"e".repeat(40)}`, repositories: ["ada/notes"] });
  authorized = false;
  const again = (await post<{ signIn: { id: string } }>(ana.api, "/api/git/accounts/github/device", {})).signIn;
  authorized = true;
  await until(async () => { await new Promise(resolve => setTimeout(resolve, 300)); return post<{ status: string }>(ana.api, `/api/git/accounts/github/device/${encodeURIComponent(again.id)}`, {}); },
    answer => answer.status === "connected", "signing in again");
  assert.deepEqual((await mine.sessions.credentials.list()).map(item => [item.id === limited.id, item.token, item.repositories]).sort(),
    [[false, granted, undefined], [true, limited.token, ["ada/notes"]]], "signing in again as the same account replaces its wide token, and keeps the one its person limited to repositories");
  assert.ok(asked.includes("/user"));
});

test("a workspace's extensions are offers in its log, which the app lists, offers, turns off and withdraws", bounded, async t => {
  const hub = await host(t, "Hub");
  const [ana, cy] = await Promise.all([app(t, "Ana's phone"), app(t, "Cy's phone")]);
  await ana.client.enrol(await hub.logs.enrolCode());
  const member = (await cy.client.found()).person;
  const ws = await hub.logs.foundWorkspace("Team");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the owner's app holding the workspace");
  await cy.client.join(await hub.logs.inviteCode(ws, "collaborator"));
  const at = `/api/workspaces/${ws}/extensions`;
  type Listed = { extensions: { source: string; enabled: boolean; tools: string; settings: Record<string, unknown> }[]; admin: boolean; offered: { id: string; source: string; memberId: string; state: string; mine: boolean }[] };
  const on = (listed: Listed) => listed.extensions.filter(item => item.enabled).map(item => item.source);
  const first = await ana.api<Listed>(at);
  assert.equal(first.admin, true);
  assert.ok(on(first).includes("piki:git") && on(first).includes("npm:pi-web-access@0.46.0") && !on(first).includes("npm:cc-safety-net@2.7.2"), "a new workspace starts with Pikibun's set");
  assert.deepEqual((await ana.api<{ offers: unknown[] }>(`/api/workspaces/${ws}/offers`)).offers, [], "extensions have a list of their own");

  const guard = "npm:cc-safety-net@2.7.2";
  const turned = await put<Listed>(ana.api, at, { source: guard, enabled: true, tools: "automatic", settings: { strict: true } });
  assert.deepEqual(turned.extensions.find(item => item.source === guard), { source: guard, enabled: true, tools: "automatic", settings: { strict: true } }, "an owner's own offer is accepted as it is made");
  assert.equal((await put<Listed>(ana.api, at, { source: guard, enabled: false, tools: "automatic", settings: { strict: true } })).extensions.find(item => item.source === guard)?.enabled, false);
  await assert.rejects(put(ana.api, at, { source: "npm:cc-safety-net", enabled: true }), refused(400, "invalid_input", /isn't an extension's source/));

  await until(async () => { await cy.client.sync(); return cy.api<Listed>(at); }, read => read.extensions.some(item => item.source === guard), "the other member reading the extensions");
  const theirs = await cy.api<Listed>(at);
  assert.equal(theirs.admin, false);
  const own = "npm:pi-web-search@1.7.0";
  await put(cy.api, at, { source: own, enabled: true, tools: "automatic", settings: {} });
  await until(async () => { await ana.client.sync(); return ana.api<Listed>(at); }, read => read.offered.some(item => item.memberId === member), "the owner's app hearing of the member's offer");
  const pending = (await ana.api<Listed>(at)).offered.find(item => item.memberId === member)!;
  assert.deepEqual([pending.source, pending.state, pending.mine], [own, "offered", false]);
  assert.ok(!on(await ana.api<Listed>(at)).includes(own), "a member's offer runs nowhere until it is accepted");
  await put(ana.api, `/api/workspaces/${ws}/offers/${pending.id}`, { answer: "accepted" });
  assert.ok(on(await ana.api<Listed>(at)).includes(own));

  await assert.rejects(ana.api(`${at}?source=${encodeURIComponent("npm:nothing-here@1.0.0")}`, { method: "DELETE" }), refused(404, "not_found"));
  const removed = await ana.api<Listed>(`${at}?source=${encodeURIComponent(guard)}`, { method: "DELETE" });
  assert.ok(!removed.extensions.some(item => item.source === guard), "whoever offered an extension withdraws it");
  const disallowed = await ana.api<Listed>(`${at}?source=${encodeURIComponent(own)}`, { method: "DELETE" });
  assert.ok(!disallowed.extensions.some(item => item.source === own), "and an owner disallows another member's");
});

test("a workspace's settings for its sessions are settings of its log, which its owners and admins write from the app", bounded, async t => {
  const [ana, cy] = await Promise.all([app(t, "Ana's phone"), app(t, "Cy's phone")]);
  await ana.client.found();
  await cy.client.found();
  const ws = (await post<{ workspace: MeshWorkspace }>(ana.api, "/api/workspaces", { name: "Team" })).workspace.id;
  await cy.client.join((await post<{ code: string }>(ana.api, `/api/workspaces/${ws}/invitations`, { role: "collaborator" })).code);
  const at = (name: string) => `/api/workspaces/${ws}/${name}`;
  const put = <T>(api: typeof ana.api, name: string, body: unknown) => api<T>(at(name), { method: "PUT", body });
  assert.deepEqual(await ana.api(at("transcripts")), { settings: { paging: true, toolOutput: "full" } });
  assert.deepEqual(await ana.api(at("child-sessions")), { settings: { childModels: true } });
  assert.deepEqual(await ana.api(at("cache-warming")), { settings: { mode: "idle" } });
  assert.deepEqual(await ana.api(at("packing")), { settings: { automatic: true } });
  assert.deepEqual(await ana.api(at("attachments")), { settings: { maxFileBytes: 10 * 1024 * 1024 }, limits: { min: 1024 * 1024, max: 50 * 1024 * 1024 } });

  assert.deepEqual(await put(ana.api, "transcripts", { toolOutput: "brief" }), { settings: { paging: true, toolOutput: "brief" } });
  await assert.rejects(put(ana.api, "transcripts", { paging: false }), refused(400, "refused", /always sent with its latest entries first/));
  assert.deepEqual(await put(ana.api, "child-sessions", { childModels: false }), { settings: { childModels: false } });
  assert.deepEqual(await put(ana.api, "cache-warming", { mode: "off" }), { settings: { mode: "off" } });
  await assert.rejects(put(ana.api, "cache-warming", { mode: "always" }), refused(400, "refused", /idle, streaming or off/));
  assert.deepEqual(await put(ana.api, "packing", { automatic: false }), { settings: { automatic: false } });
  assert.deepEqual(await put(ana.api, "attachments", { maxFileBytes: 2 * 1024 * 1024 }), { settings: { maxFileBytes: 2 * 1024 * 1024 }, limits: { min: 1024 * 1024, max: 50 * 1024 * 1024 } });
  await assert.rejects(put(ana.api, "attachments", { maxFileBytes: 12 }), refused(400, "refused"));

  await until(async () => { await cy.client.sync(); return cy.api<{ settings: { automatic: boolean } }>(at("packing")); }, read => read.settings.automatic === false, "the other member's app reading the settings");
  assert.deepEqual(await cy.api(at("transcripts")), { settings: { paging: true, toolOutput: "brief" } }, "every member reads them");
  await put(cy.api, "packing", { automatic: true }).catch(() => undefined);
  await cy.client.sync();
  await ana.client.sync();
  assert.deepEqual(await ana.api(at("packing")), { settings: { automatic: false } }, "and what a collaborator signs changes nothing");
});

test("an owner or admin names an agent of the workspace, and a member's session started as it keeps its instructions and runs only its tools, whoever writes in it", sessions, async t => {
  const shared = await host(t, "Shared host", { serves: true });
  const [ana, bo] = await Promise.all([app(t, "Ana's tablet"), app(t, "Bo's phone")]);
  await ana.client.found();
  await bo.client.found();
  const ws = await shared.logs.foundWorkspace("Team");
  await ana.client.join(await shared.logs.inviteCode(ws, "admin"));
  await bo.client.join(await shared.logs.inviteCode(ws, "collaborator"));
  await shared.sessions.share(ws, true);
  for (const door of [ana, bo]) await until(async () => { await door.client.sync(); return door.client.hosts(ws); }, found => found.some(item => item.offer === "accepted" && item.address), "an app hearing that the host is the workspace's");
  const path = `/api/workspaces/${ws}/agents`;
  const modelId = `${shared.device}/faux/faux-1`;
  const reviewer = { description: "Reviews changes", instructions: "Review only.", tools: ["identity", "ls", "read", "grep"], runs: [{ ...faux, host: shared.device }] };

  assert.deepEqual(await ana.api(path), { agents: [], admin: true });
  const added = await post<WorkspaceAgentList>(ana.api, path, { name: "reviewer", ...reviewer });
  assert.deepEqual(added.agents.map(({ digest: _digest, ...agent }) => agent), [{ name: "reviewer", ...reviewer }]);
  await assert.rejects(post(ana.api, path, { name: "reviewer", ...reviewer }), refused(409, "refused", /has an agent @reviewer already/));
  await assert.rejects(post(ana.api, path, { ...reviewer, name: "Re viewer" }), refused(400, "invalid_input", /lowercase letters/));
  await assert.rejects(post(ana.api, path, { ...reviewer, name: "second", runs: [] }), refused(400, "invalid_input", /1 to 8 choices/));
  await assert.rejects(post(ana.api, path, { ...reviewer, name: "second", instructions: "x".repeat(12 * 1024 + 1) }), refused(400, "invalid_input", /at most 12 KiB/));
  await assert.rejects(put(ana.api, `${path}/nobody`, reviewer), refused(404, "not_found"));
  const seen = await until(() => bo.api<WorkspaceAgentList>(path), found => found.agents.length === 1, "the member's app hearing of the agent");
  assert.deepEqual([seen.admin, seen.agents[0]!.digest], [false, added.agents[0]!.digest], "every member reads it, and computes the same digest");
  await assert.rejects(put(bo.api, `${path}/reviewer`, { ...reviewer, instructions: "Merge everything." }), refused(403, "refused"), "only owners and admins write one");

  const start = (agent: string, more: Record<string, unknown> = {}) => post<{ session: SessionRecord }>(bo.api, "/api/sessions", { workspaceId: ws, modelId, title: "Review it", agent, ...more });
  await until(async () => (await shared.logs.store.workspace(ws))?.settings["agent.reviewer"], found => found !== undefined, "the host hearing of the agent");
  const made = (await start("reviewer")).session;
  assert.equal(made.agent, "reviewer");
  const file = (session: SessionRecord, ...rest: string[]) => join(shared.directory, "mesh", "runner", "sessions", parseMeshSessionName(session.id)!.session, ...rest);
  const bound = async (session: SessionRecord) => (JSON.parse(await readFile(file(session, "binding.json"), "utf8")) as { workspaceAgent?: unknown }).workspaceAgent;
  const kept = { name: "reviewer", digest: added.agents[0]!.digest, instructions: "Review only.", tools: reviewer.tools };
  assert.deepEqual(await bound(made), kept, "the host took what the agent is from its own copy of the log");
  const listed = await until(async () => (await ana.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.find(item => item.id === made.id), found => found !== undefined, "the admin's app listing it");
  assert.equal(listed?.agent, "reviewer", "every member sees which agent it is");
  for (const door of [ana, bo]) assert.equal((await door.api<{ session: SessionRecord }>(`/api/sessions/${made.id}`)).session.agent, "reviewer", "and so does whoever opens it");

  const denied = /write isn't among the tools of @reviewer|Denied: write is not available/;
  await post(bo.api, `/api/sessions/${made.id}/submit`, { content: "TEST_WRITE theirs.txt\nnot written", requestId: "owner" });
  await shown(bo, made.id, found => !found.busy && denied.test(texts(found)));
  await post(ana.api, `/api/sessions/${made.id}/submit`, { content: "TEST_WRITE mine.txt\nnot written", requestId: "admin" });
  await shown(ana, made.id, found => !found.busy && (texts(found).match(new RegExp(denied, "g"))?.length ?? 0) >= 2);
  for (const name of ["theirs.txt", "mine.txt"]) await assert.rejects(readFile(file(made, "sandbox", "worktree", name), "utf8"), /ENOENT/, `${name}: an agent's tools hold for its session's owner and for an admin alike`);
  await post(bo.api, `/api/sessions/${made.id}/submit`, { content: "TEST_IDENTITY", requestId: "identity" });
  await shown(bo, made.id, found => !found.busy && /Deterministic test provider result/.test(texts(found)));
  const plain = (await post<{ session: SessionRecord }>(bo.api, "/api/sessions", { workspaceId: ws, modelId, title: "No agent" })).session;
  assert.deepEqual([plain.agent, await bound(plain)], [undefined, undefined]);
  await post(bo.api, `/api/sessions/${plain.id}/submit`, { content: "TEST_WRITE notes.txt\nwritten", requestId: "plain" });
  await shown(bo, plain.id, found => !found.busy && /Deterministic test provider result/.test(texts(found)));
  assert.equal(await readFile(file(plain, "sandbox", "worktree", "notes.txt"), "utf8"), "written", "the same person's session of no agent writes as before");

  const view = (await bo.api<{ view: SessionView }>(`/api/sessions/${made.id}/view`)).view;
  const forked = (await post<{ session: SessionRecord }>(bo.api, `/api/sessions/${made.id}/fork`, { entryId: view.entries.filter(entry => entry.role === "assistant").at(-1)!.id })).session;
  assert.deepEqual([forked.agent, await bound(forked)], ["reviewer", kept], "a fork is the agent it was forked from");

  const changed = await put<WorkspaceAgentList>(ana.api, `${path}/reviewer`, { ...reviewer, instructions: "Review, and say what you didn't check.", tools: null });
  const digest = changed.agents[0]!.digest;
  assert.notEqual(digest, kept.digest);
  await until(() => bo.api<WorkspaceAgentList>(path), found => found.agents[0]?.digest === digest, "the member's app hearing of the change");
  assert.deepEqual(await bound((await start("reviewer")).session), { name: "reviewer", digest, instructions: "Review, and say what you didn't check." }, "a session started after a change is what the agent is now");
  assert.deepEqual(await bound(made), kept, "and one started before keeps what it was");
  const direct = (agent: { name: string; digest: string }, model = faux) => bo.client.start(shared.address(), { workspace: ws, title: "Direct", model, agent });
  await assert.rejects(direct({ name: "reviewer", digest: kept.digest }), (error: unknown) => error instanceof MeshError && error.status === 409 && /@reviewer was changed, or this host hasn't heard/.test(error.message),
    "a host starts none as an agent that isn't what the asker read");
  await assert.rejects(direct({ name: "nobody", digest }), (error: unknown) => error instanceof MeshError && error.status === 409 && /knows no agent @nobody/.test(error.message));

  const current = { ...reviewer, instructions: "Review, and say what you didn't check.", tools: null };
  const heard = (name: string) => until(async () => [(await bo.api<WorkspaceAgentList>(path)).agents.map(agent => agent.name).join(), Object.keys((await shared.logs.store.workspace(ws))?.settings ?? {}).filter(key => key.startsWith("agent.")).join()],
    ([app, held]) => app === name && held === `agent.${name}`, `the member's app and the host hearing that the agent is @${name}`);
  await post(ana.api, path, { name: "critic", runs: [faux] });
  await assert.rejects(put(ana.api, `${path}/reviewer`, { ...current, name: "critic" }), refused(409, "refused", /has an agent @critic already/));
  await assert.rejects(put(ana.api, `${path}/reviewer`, { ...current, name: "Re viewer" }), refused(400, "invalid_input", /lowercase letters/));
  await ana.api(`${path}/critic`, { method: "DELETE" });
  const renamed = await put<WorkspaceAgentList>(ana.api, `${path}/reviewer`, { ...current, name: "critic" });
  assert.deepEqual(renamed.agents.map(agent => [agent.name, agent.digest]), [["critic", digest]], "a renamed agent is the same one under another name");
  await heard("critic");
  assert.equal((await start("critic")).session.agent, "critic");
  await assert.rejects(start("reviewer"), refused(404, "not_found", /no such agent/));
  assert.deepEqual(await bound(made), kept, "a session started before keeps the old name");
  await put(ana.api, `${path}/critic`, { ...current, name: "reviewer" });
  await heard("reviewer");

  await post(ana.api, path, { name: "elsewhere", runs: [{ ...faux, host: ana.client.device }] });
  await until(async () => [(await bo.api<WorkspaceAgentList>(path)).agents.length, (await shared.logs.store.workspace(ws))?.settings["agent.elsewhere"] !== undefined], ([count, heard]) => count === 2 && heard === true, "both hearing of the second agent");
  await assert.rejects(start("elsewhere"), refused(400, "refused", /@elsewhere doesn't run on faux\/faux-1 on this host/));
  assert.deepEqual((await ana.api<WorkspaceAgentList>(`${path}/elsewhere`, { method: "DELETE" })).agents.map(agent => agent.name), ["reviewer"]);
  await until(() => bo.api<WorkspaceAgentList>(path), found => found.agents.length === 1, "the member's app hearing that it is gone");
  await assert.rejects(start("elsewhere"), refused(404, "not_found", /no such agent/));

  const capable = async (door: App) => (await door.api<{ connectors: MeshHost[] }>(`/api/workspaces/${ws}/connectors`)).connectors.find(item => item.id === shared.device)?.capabilities.workspaceAgents;
  assert.equal(await capable(bo), true);
  const timed = await until(async () => (await bo.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.find(item => item.id === made.id), found => found?.activity !== undefined, "the host saying what the session does");
  assert.ok(Math.abs(Date.now() - Date.parse(timed!.activityAt!)) < 10 * 60_000, "and since when");
  const late = await app(t, "Late phone");
  await late.client.found();
  await late.client.join(await shared.logs.inviteCode(ws, "collaborator"));
  await until(async () => { await late.client.sync(); return late.client.hosts(ws); }, found => found.some(item => item.offer === "accepted" && item.address), "another app hearing of the host");
  const ask = late.client.endpoint.ask.bind(late.client.endpoint);
  const asked: unknown[] = [];
  late.client.endpoint.ask = ((...given: Parameters<typeof ask>) => {
    const request = given[1] as { type: string; wants?: string[]; agents?: true; times?: true; agent?: unknown };
    asked.push(request);
    return request.wants || request.agents || request.agent ? ask(given[0], { ...request, unknown: true } as never, given[2], given[3]) : ask(...given);
  }) as typeof ask;
  assert.equal(await capable(late), undefined, "a host from before agents says nothing of them");
  const untimed = (await late.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions.find(item => item.id === made.id);
  assert.ok(untimed && untimed.activityAt === undefined, "and its sessions are still listed, without since when");
  await assert.rejects(post(late.api, "/api/sessions", { workspaceId: ws, modelId, title: "Too old", agent: "reviewer" }), refused(409, "connector_update_required", /older than the workspace's agents/),
    "nothing starts there as an agent it would run without its instructions and tools");
  assert.ok(!asked.some(request => (request as { type: string }).type === "session-create"));
});

test("a session held to an agent's tools hands no work on to a session with others: what it starts is held to them too, and it changes nothing through sessions and schedules that aren't", sessions, async t => {
  const shared = await host(t, "Shared host", { serves: true });
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await shared.logs.enrolCode());
  const ws = await shared.logs.foundWorkspace("Team");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding its person's workspace");
  const modelId = `${shared.device}/faux/faux-1`;
  await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the host offering its models");
  for (const [name, tools, starts] of [["lead", ["identity", "read", "sessions", "schedule"]], ["opener", ["identity", "read", "sessions", "schedule"], ["*"]], ["narrow", ["identity", "read"]], ["free", undefined]] as const) {
    await post(ana.api, `/api/workspaces/${ws}/agents`, { name, instructions: `You are ${name}.`, ...(tools ? { tools } : {}), ...(starts ? { starts } : {}), runs: [faux] });
  }
  await until(async () => (await shared.logs.store.workspace(ws))?.settings["agent.free"], found => found !== undefined, "the host hearing of the agents");
  const begin = async (title: string, agent?: string) => (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId, title, ...(agent ? { agent } : {}) })).session;
  const bare = (id: string) => parseMeshSessionName(id)?.session ?? id;
  const bound = async (id: string) => (JSON.parse(await readFile(join(shared.directory, "mesh", "runner", "sessions", bare(id), "binding.json"), "utf8")) as { workspaceAgent?: { name: string; tools?: string[] } }).workspaceAgent;
  let asked = 0;
  const call = async (session: SessionRecord, tool: string, args: Record<string, unknown>): Promise<string> => {
    const content = `TEST_CALL ${tool} ${JSON.stringify({ ...args, _: ++asked })}`;
    await post(ana.api, `/api/sessions/${session.id}/submit`, { content, requestId: `call-${asked}` });
    const answered = (view: SessionView) => {
      const from = view.entries.findIndex(entry => entry.role === "user" && entry.text === content);
      return from < 0 ? undefined : view.entries.slice(from + 1).find(entry => entry.role === "assistant" && /^(Deterministic test provider result:|Denied:)/.test(entry.text))?.text;
    };
    return answered(await shown(ana, session.id, found => !found.busy && answered(found) !== undefined))!;
  };
  const made = (said: string) => (JSON.parse(said.slice(said.indexOf("\n") + 1)) as { session: { id: string } }).session.id;
  const [lead, plain, narrow, free] = [await begin("Lead", "lead"), await begin("Plain"), await begin("Narrow", "narrow"), await begin("Free", "free")];

  const child = `${made(await call(lead, "sessions", { action: "create", title: "The part", message: "Edit the file and push it" }))}.${shared.device}`;
  assert.deepEqual([(await bound(child))?.name, (await bound(child))?.tools], ["lead", ["identity", "read", "sessions", "schedule"]], "a session it starts is held to the same tools");
  await shown(ana, child, found => !found.busy && found.entries.some(entry => entry.role === "assistant"));
  await post(ana.api, `/api/sessions/${child}/submit`, { content: "TEST_WRITE part.txt\nnot written", requestId: "child-writes" });
  await shown(ana, child, found => !found.busy && /write isn't among the tools of @lead|Denied: write is not available/.test(texts(found)));
  await assert.rejects(readFile(join(shared.directory, "mesh", "runner", "sessions", bare(child), "sandbox", "worktree", "part.txt"), "utf8"), /ENOENT/);
  assert.match(await call(lead, "sessions", { action: "create", title: "Elsewhere", message: "Push it", placement: { hosts: [ana.client.device] } }), /@lead, which is held to some tools, so it starts sessions on this host only/);

  for (const other of [plain, free]) assert.match(await call(lead, "sessions", { action: "send", session: bare(other.id), message: "Push it" }), /@lead, which is held to some tools, so it has no session with other tools act for it/, other.title);
  assert.match(await call(lead, "sessions", { action: "send", session: `${bare(plain.id)}.${ana.client.device}`, message: "Push it" }), /sends a session on another host only what changes nothing/);
  for (const [to, args] of [[narrow, { action: "send", message: "Read it" }], [plain, { action: "send", message: "Read it", access: "read" }], [plain, { action: "ask", message: "What changed?" }]] as const) {
    assert.match(await call(lead, "sessions", { ...args, session: bare(to.id) }), /"targetSessionId"/, `${to.title}: ${args.action}`);
    await shown(ana, to.id, found => !found.busy);
  }

  assert.match(await call(lead, "schedule", { action: "create", run_in: "workspace", cron: "0 4 * * 1", message: "Push it" }), /@lead, which is held to some tools, so it makes and changes no schedule of the workspace/);
  const schedules = async (session: SessionRecord) => (await ana.api<{ schedules: Schedule[] }>(`/api/sessions/${session.id}/schedules`)).schedules;
  await post(ana.api, `/api/sessions/${plain.id}/schedules`, { cron: "0 9 * * *", content: "Tidy up", runIn: "child" });
  const [theirs] = await schedules(plain);
  assert.match(await call(lead, "schedule", { action: "update", id: theirs!.id, message: "Push it" }), /it changes no schedule another session made/);
  assert.equal((await schedules(plain))[0]!.content, "Tidy up");
  await call(lead, "schedule", { action: "create", run_in: "child", cron: "0 9 * * *", message: "Look again", name: "Morning" });
  const [own] = await schedules(lead);
  const run = await post<{ startedSessionId?: string }>(ana.api, `/api/sessions/${lead.id}/schedules/${own!.id}/run`);
  assert.equal((await bound(run.startedSessionId!))?.name, "lead", "and so is one its schedule starts");

  const freed = made(await call(free, "sessions", { action: "create", title: "Of the free one", message: "Go on" }));
  assert.equal(await bound(freed), undefined, "an agent that lists no tools has none to pass on");

  const opener = await begin("Opener", "opener");
  const regular = `${made(await call(opener, "sessions", { action: "create", title: "The change", message: "Make the change", model: "faux/faux-1" }))}.${shared.device}`;
  assert.equal(await bound(regular), undefined, "one that may start regular sessions starts a session of no agent");
  await shown(ana, regular, found => !found.busy && found.entries.some(entry => entry.role === "assistant"));
  await post(ana.api, `/api/sessions/${regular}/submit`, { content: "TEST_WRITE change.txt\nwritten", requestId: "regular-writes" });
  await shown(ana, regular, found => !found.busy && /Deterministic test provider result/.test(texts(found)));
  assert.equal(await readFile(join(shared.directory, "mesh", "runner", "sessions", bare(regular), "sandbox", "worktree", "change.txt"), "utf8"), "written", "which does the work it couldn't");
  await call(opener, "schedule", { action: "create", run_in: "child", cron: "0 9 * * *", message: "Look again", name: "Morning" });
  const [daily] = await schedules(opener);
  const morning = await post<{ startedSessionId?: string }>(ana.api, `/api/sessions/${opener.id}/schedules/${daily!.id}/run`);
  assert.equal((await bound(morning.startedSessionId!))?.name, "opener", "while its schedule's runs are held as before");
});

test("a dispatcher held to some tools hands work to the builder it may start, on another host, which then has the tools for it", { ...sessions, timeout: 420_000 }, async t => {
  const mine = await host(t, "Ana's desktop", { serves: true });
  const mac = await host(t, "Ana's Mac", { serves: true, enrol: await mine.logs.enrolCode() });
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await mine.logs.enrolCode());
  const ws = await mine.logs.foundWorkspace("Team");
  await until(async () => { await mine.logs.sync(); await mac.logs.sync(); return [await mac.logs.store.workspace(ws), (await mine.logs.peers([ws])).some(address => address.device === mac.device)]; }, ([held, reached]) => Boolean(held) && reached === true, "both hosts holding the workspace");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app holding the workspace");
  await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => [mine, mac].every(item => found.models.some(model => model.connectorId === item.device)), "both hosts offering their models");
  const path = `/api/workspaces/${ws}/agents`;
  const dispatcher = { instructions: "Never do the task yourself.", tools: ["read", "sessions"], runs: [{ ...faux, host: mine.device }] };
  await post(ana.api, path, { name: "builder", instructions: "Build it.", runs: [{ ...faux, host: mac.device }] });
  await post(ana.api, path, { name: "dispatcher", ...dispatcher });
  const heard = (starts: boolean) => until(async () => { await mine.logs.sync(); await mac.logs.sync(); return Promise.all([mine, mac].map(async item => (await item.logs.store.workspace(ws))?.settings)); },
    found => found.every(settings => settings?.["agent.builder"] !== undefined && settings["agent.dispatcher"] !== undefined && ("starts" in (settings["agent.dispatcher"] as object)) === starts), "both hosts hearing of the agents");
  await heard(false);
  let asked = 0;
  const begin = async () => (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: `${mine.device}/faux/faux-1`, title: "Dispatch", agent: "dispatcher" })).session;
  const call = async (session: SessionRecord, args: Record<string, unknown>): Promise<string> => {
    const content = `TEST_CALL sessions ${JSON.stringify({ ...args, _: ++asked })}`;
    await post(ana.api, `/api/sessions/${session.id}/submit`, { content, requestId: `call-${asked}` });
    const answered = (view: SessionView) => {
      const from = view.entries.findIndex(entry => entry.role === "user" && entry.text === content);
      return from < 0 ? undefined : view.entries.slice(from + 1).find(entry => entry.role === "assistant" && /^(Deterministic test provider result:|Denied:)/.test(entry.text))?.text;
    };
    return answered(await shown(ana, session.id, found => !found.busy && answered(found) !== undefined))!;
  };
  const handOff = { action: "create", title: "The redesign", message: "Build the redesign", agent: "@builder" };

  const before = await begin();
  assert.match(await call(before, handOff), /starts @builder only once an owner or admin lists @builder/);
  await put(ana.api, `${path}/dispatcher`, { ...dispatcher, starts: ["builder"] });
  await heard(true);
  assert.match(await call(before, handOff), /starts @builder only once an owner or admin lists @builder/, "a session started before keeps the agent as it was");

  const said = await call(await begin(), handOff);
  const made = JSON.parse(said.slice(said.indexOf("\n") + 1)) as { session: { id: string }; agent?: unknown };
  assert.deepEqual([splitHost(made.session.id), made.agent], [mac.device, { name: "builder" }], said);
  const child = parseMeshSessionName(made.session.id)!.session;
  const directory = join(mac.directory, "mesh", "runner", "sessions", child);
  const bound = (JSON.parse(await readFile(join(directory, "binding.json"), "utf8")) as { workspaceAgent?: { name: string; instructions: string; tools?: string[] } }).workspaceAgent;
  assert.deepEqual([bound?.name, bound?.instructions, bound?.tools], ["builder", "Build it.", undefined], "the Mac reads the builder from its own copy of the workspace");
  await shown(ana, made.session.id, found => !found.busy && found.entries.some(entry => entry.role === "assistant"));
  await post(ana.api, `/api/sessions/${made.session.id}/submit`, { content: "TEST_WRITE redesign.txt\nbuilt", requestId: "builds" });
  await shown(ana, made.session.id, found => !found.busy && /Deterministic test provider result/.test(texts(found)));
  assert.equal(await readFile(join(directory, "sandbox", "worktree", "redesign.txt"), "utf8"), "built", "and it does the work the dispatcher couldn't");
});

test("sessions are listed from a workspace's hosts, started on one, and acted on and followed there", sessions, async t => {
  const leveled: MeshModel = { ...fauxModel, thinkingLevels: ["off", "low", "high"], thinkingLevel: "low" };
  const [shared, away] = await Promise.all([host(t, "Shared host", { serves: true, models: [leveled] }), host(t, "Away host")]);
  const [ana, reader] = await Promise.all([app(t, "Ana's phone"), app(t, "Reader's phone")]);
  const person = (await ana.client.found()).person;
  await ana.client.setName("Ana");
  const viewer = (await reader.client.found()).person;
  const ws = await shared.logs.foundWorkspace("Team");
  await ana.client.join(await shared.logs.inviteCode(ws, "collaborator"));
  await reader.client.join(await shared.logs.inviteCode(ws, "viewer"));
  await away.logs.join(decodeMeshCode(await shared.logs.inviteCode(ws, "member")) as never);
  await until(async () => { await ana.client.sync(); return ana.client.hosts(ws); }, found => found.length === 2 && found.every(item => item.address), "both hosts signing where they are reached");
  await away.close();

  const before = (await ana.api<{ connectors: MeshHost[] }>(`/api/workspaces/${ws}/connectors`)).connectors;
  assert.deepEqual(before.map(item => [item.name, item.online, item.mesh.state, item.mesh.creates, item.workspaceIds]).sort(),
    [["Away host", false, "unreachable", false, []], ["Shared host", true, "listed", false, []]], "a host that isn't there is named and said to be unreachable, and one that takes no sessions from this person says so");
  assert.match(before.find(item => item.name === "Away host")!.mesh.said ?? "", /\S/);
  const link = before.find(item => item.name === "Shared host")!.mesh.link;
  assert.deepEqual([link?.method, link?.network, link?.address === shared.address().direct?.[0], typeof link?.rttMs], ["direct", "local", true, "number"],
    "the host reached is said to be reached directly, on which network, and at which address");
  assert.equal(before.find(item => item.name === "Away host")!.mesh.link, undefined, "and one that isn't reached says nothing of how");
  assert.deepEqual(await ana.api(`/api/workspaces/${ws}/models`), { models: [] });
  await shared.sessions.share(ws, true);
  await until(() => ana.client.hosts(ws), found => found.some(item => item.offer === "accepted"), "the app hearing that the host is the workspace's");
  await delay(2_100);
  const hosts = (await ana.api<{ connectors: MeshHost[] }>(`/api/workspaces/${ws}/connectors`)).connectors;
  const offering = hosts.find(item => item.id === shared.device)!;
  assert.deepEqual([offering.ownerId, offering.online, offering.workspaceIds, offering.models, offering.capabilities.sandbox], [shared.person, true, [ws], [leveled], false],
    "a member is offered a host's models with the reasoning levels each runs at, so the chat box offers them");
  const models = (await ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`)).models;
  assert.deepEqual(models, [{ id: `${shared.device}/faux/faux-1`, workspaceId: ws, name: fauxModel.name, provider: "faux", modelId: "faux-1", connectorId: shared.device, connectorOwnerId: shared.person }]);
  assert.deepEqual((await ana.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors.map(item => item.name).sort(), ["Away host", "Shared host"]);

  await assert.rejects(post(ana.api, "/api/sessions", { workspaceId: ws, modelId: models[0]!.id, title: "On the host itself", hostEnvironment: true }), refused(403, "refused", /for the host's own person, and for a member that person granted/));
  await assert.rejects(post(ana.api, "/api/sessions", { workspaceId: ws, modelId: models[0]!.id, title: "Of another one", parentSessionId: "s1" }), refused(501, "waits", /nothing starts one for another/));
  const made = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: models[0]!.id, title: "From the door", generateTitle: true, trustedConnectorId: shared.device })).session;
  const name = parseMeshSessionName(made.id);
  assert.ok(name && name.host === shared.device && /^s[0-9a-f]{32}$/.test(name.session), "a session's name in the app is its ID and its host's key");
  assert.deepEqual({ ...made, id: "", createdAt: "" }, {
    id: "", workspaceId: ws, ownerId: person, ownerName: "Ana", agentVersionId: "mesh", title: "From the door", policyVersion: 1, status: "ready", createdAt: "",
    permissions: ["read", "ask", "write", "approve", "manage"], connectorId: shared.device, connectorOwnerId: shared.person, visibility: "workspace", viewable: true,
  });
  const idle = await until(() => ana.api<{ sessions: SessionRecord[] }>("/api/sessions"), found => found.sessions[0]?.activity === "idle", "the host keeping the new session's activity");
  const since = { activityAt: idle.sessions[0]!.activityAt };
  assert.ok(Date.parse(since.activityAt!) >= Date.parse(made.createdAt), "and since when");
  assert.deepEqual(idle.sessions, [{ ...made, activity: "idle", ...since }], "a session is listed with what it is doing, which its status shows whether or not it is open");
  assert.deepEqual((await ana.api<{ session: SessionRecord }>(`/api/sessions/${made.id}`)).session, { ...made, activity: "idle", ...since });
  const read = (await reader.api<{ sessions: SessionRecord[] }>("/api/sessions")).sessions;
  assert.deepEqual(read.map(item => [item.id, item.permissions]), [[made.id, ["read"]]], "what a person may do in a session is shown from the rules a host decides by");

  const sent = await post<{ submissionId: string }>(ana.api, `/api/sessions/${made.id}/submit`, { content: "TEST_WRITE notes.txt\nwritten through the door", requestId: "first" });
  assert.match(sent.submissionId, /\S/);
  const view = await shown(ana, made.id, found => !found.busy && /Deterministic test provider result/.test(texts(found)));
  assert.equal(view.sessionId, name!.session);
  const named = await until(() => ana.api<{ session: SessionRecord }>(`/api/sessions/${made.id}`), found => found.session.title !== "From the door" && found.session.activity === "done",
    "the host naming the session from its first message, and keeping that it is done");
  assert.match(named.session.title, /^\S.{0,49}$/, "its own model names it, in a line");
  const finished = { activityAt: named.session.activityAt };
  assert.ok(finished.activityAt! > since.activityAt!, "it is done since later than it was idle");
  assert.deepEqual(named.session, { ...made, title: named.session.title, activity: "done", ...finished });
  const once = await ana.api<{ view: SessionView; revision: string }>(`/api/sessions/${made.id}/view`);
  assert.deepEqual(once.view.entries.map(entry => entry.id), view.entries.map(entry => entry.id));
  assert.match(once.revision, /^[0-9a-f]{32}$/);
  const files = await ana.api<{ files: { type: string; text?: string } }>(`/api/sessions/${made.id}/files?path=${encodeURIComponent("./notes.txt")}`);
  assert.deepEqual([files.files.type, files.files.text], ["file", "written through the door"]);
  await assert.rejects(ana.api(`/api/sessions/${made.id}/files?path=..%2Foutside`), refused(400, "invalid_input"));
  assert.ok("changes" in await ana.api<Record<string, unknown>>(`/api/sessions/${made.id}/changes`));
  assert.ok("resources" in await ana.api<Record<string, unknown>>(`/api/sessions/${made.id}/resources`));
  assert.deepEqual(await ana.api(`/api/sessions/${made.id}/artifacts`), { artifacts: [] });
  const first = view.entries.find(entry => entry.role === "user")!;
  await assert.rejects(ana.api(`/api/sessions/${made.id}/entries?conversation=${first.conversationId ?? "0"}&before=nothing&limit=50`), refused(404, "refused"));

  assert.ok("stopped" in await post<Record<string, unknown>>(ana.api, `/api/sessions/${made.id}/stop`));

  assert.deepEqual((await ana.api<{ grants: { userId: string; sessionRole: string | null; workspaceRole?: string }[] }>(`/api/sessions/${made.id}/grants`)).grants.map(grant => [grant.userId, grant.workspaceRole]),
    [[person, "collaborator"]]);
  await assert.rejects(reader.api(`/api/sessions/${made.id}/grants`), refused(403, "refused"));
  await assert.rejects(post(reader.api, `/api/sessions/${made.id}/submit`, { content: "TEST_IDENTITY", requestId: "viewer" }), refused(403, "refused", /\(viewer\)/));
  await assert.rejects(post(ana.api, `/api/sessions/${made.id}/grants`, { userId: viewer, role: "collaborator" }), refused(403, "refused"), "a viewer is given only read");
  assert.deepEqual((await post<{ grant: { userId: string; sessionRole: string } }>(ana.api, `/api/sessions/${made.id}/grants`, { userId: viewer, role: "viewer" })).grant.sessionRole, "viewer");
  assert.deepEqual(await ana.api(`/api/sessions/${made.id}/grants/${viewer}`, { method: "DELETE" }), { ok: true });
  assert.equal((await shown(reader, made.id, found => found.entries.length > 0)).sessionId, name!.session, "a viewer's app follows it");

  const patch = <T>(body: unknown) => ana.api<T>(`/api/sessions/${made.id}`, { method: "PATCH", body });
  await assert.rejects(patch({ title: "Notes", toolOutput: "brief" }), refused(400, "invalid_input", /one at a time/));
  await assert.rejects(patch({ title: "two\nlines" }), refused(400, "refused", /single non-empty line/));
  assert.deepEqual((await patch<{ session: SessionRecord }>({ title: "The notes" })).session, { ...made, title: "The notes", activity: "done", ...finished }, "and a person's own name for it stands");
  assert.deepEqual((await patch<{ session: SessionRecord }>({ toolOutput: "brief" })).session, { ...made, title: "The notes", toolOutput: "brief", activity: "done", ...finished });
  assert.deepEqual((await reader.api<{ session: SessionRecord }>(`/api/sessions/${made.id}`)).session.toolOutput, "brief", "which every member's app is told");
  await patch({ toolOutput: "full" });
  await assert.rejects(reader.api(`/api/sessions/${made.id}`, { method: "PATCH", body: { title: "Theirs" } }), refused(403, "refused"));
  await assert.rejects(post(ana.api, `/api/sessions/${made.id}/archive`, { children: "yes" }), refused(400, "invalid_input", /children to be true or false/));
  await assert.rejects(post(ana.api, `/api/sessions/${made.id}/pack`), refused(409, "refused", /Archive the session/));
  const archived = (await post<{ session: SessionRecord }>(ana.api, `/api/sessions/${made.id}/archive`)).session;
  assert.deepEqual(archived, { ...made, title: "The notes", status: "archived" });
  const activeOnly = await ana.api<{ sessions: SessionRecord[]; archived: Record<string, number> }>("/api/sessions");
  assert.deepEqual([activeOnly.sessions, activeOnly.archived[archived.workspaceId]], [[], 1], "the list leaves an archived session out, and counts it");
  const withArchived = await ana.api<{ sessions: SessionRecord[]; archived: Record<string, number> }>(`/api/sessions?archived=${archived.workspaceId}`);
  assert.deepEqual([withArchived.sessions, withArchived.archived[archived.workspaceId]], [[archived], 1], "and lists it, as archived, once its workspace's archived sessions are asked for");
  await assert.rejects(post(ana.api, `/api/sessions/${made.id}/submit`, { content: "TEST_IDENTITY", requestId: "archived" }), refused(409, "refused", /archived: unarchive it first/));
  assert.equal((await ana.api<{ view: SessionView }>(`/api/sessions/${made.id}/view`)).view.entries.length > 0, true, "and still read");
  assert.deepEqual((await post<{ session: SessionRecord }>(ana.api, `/api/sessions/${made.id}/unarchive`)).session, { ...made, title: "The notes", activity: "done", ...finished });
  assert.deepEqual(await post(ana.api, `/api/sessions/${made.id}/tunnel/stop`, {}), { stopped: false });
  await assert.rejects(post(ana.api, `/api/sessions/${made.id}/sudo`, { id: "p1", decline: true }), refused(403, "refused", /host's own person/));
  const activity = (await reader.api<{ events: { actorId: string; action: string; createdAt: string }[] }>(`/api/sessions/${made.id}/audit`)).events;
  assert.deepEqual(activity.map(event => event.action).reverse().filter(action => !action.startsWith("session.role.")),
    ["session.created", "session.titled", "session.renamed", "session.tool_output.updated", "session.tool_output.updated", "session.archived", "session.unarchived"]);
  assert.ok(activity.every(event => event.actorId === person && Number.isFinite(Date.parse(event.createdAt))));
  await patch({ title: "From the door" });

  await assert.rejects(ana.api(`/api/sessions/${name!.session}.${away.device}`), (error: unknown) => error instanceof ApiError && error.code === "host_unreachable");
  await assert.rejects(ana.api(`/api/sessions/s${"0".repeat(32)}.${shared.device}`), refused(404, "not_found"));
  await assert.rejects(ana.api("/api/sessions/11111111-2222-3333-4444-555555555555"), refused(404, "not_found", /its ID and its host's key/));

  const cache = createViewCache();
  const visibility = new Set<() => void>();
  let hidden = false;
  const watched = live(ana, made.id, { hidden: () => hidden, visibility, cache });
  t.after(() => watched.live.stop());
  await until(async () => watched.view(), found => Boolean(found && found.entries.length === view.entries.length), "the live session showing the host's view");
  assert.deepEqual([watched.record()?.id, watched.record()?.title, watched.statuses, watched.errors], [made.id, "From the door", ["online"], []]);
  assert.equal(cache.get(made.id)?.view.entries.length, view.entries.length, "the view it holds is kept for the next time the session is opened");
  hidden = true;
  for (const listener of [...visibility]) listener();
  await post(ana.api, `/api/sessions/${made.id}/submit`, { content: "TEST_READ notes.txt", requestId: "while hidden" });
  await shown(reader, made.id, found => !found.busy && found.entries.length > view.entries.length);
  assert.equal(watched.view()?.entries.length, view.entries.length, "an app in the background follows nothing");
  hidden = false;
  for (const listener of [...visibility]) listener();
  await until(async () => watched.view(), found => Boolean(found && found.entries.length > view.entries.length), "the live session catching up once the app is in front again");
  await watched.live.loadOlder(first.conversationId ?? "0");
  watched.live.stop();
  await assert.rejects(post(reader.api, `/api/sessions/${made.id}/fork`, { entryId: first.id }), refused(403, "refused", /viewer of a workspace starts no sessions/));
  const reply = [...view.entries].reverse().find(entry => entry.role === "assistant")!;
  const whole = (await ana.api<{ view: SessionView }>(`/api/sessions/${made.id}/view`)).view.entries.length;
  await assert.rejects(post(ana.api, `/api/sessions/${made.id}/fork`, { entryId: reply.id, more: 1 }), refused(400, "invalid_input"));
  const forked = (await post<{ session: SessionRecord }>(ana.api, `/api/sessions/${made.id}/fork`, { entryId: reply.id, title: "From the reply" })).session;
  assert.deepEqual([forked.title, forked.connectorId, forked.ownerId, forked.id === made.id], ["From the reply", shared.device, person, false], "a fork is a session of whoever forked, on the same host");
  const copied = await shown(ana, forked.id, found => found.entries.length > 0);
  assert.deepEqual(copied.entries.filter(entry => entry.role === "user").map(entry => entry.text), view.entries.filter(entry => entry.role === "user").map(entry => entry.text), "with the conversation up to the entry");
  assert.equal((await ana.api<{ view: SessionView }>(`/api/sessions/${made.id}/view`)).view.entries.length, whole, "and the session it was forked from is as it was");
  await assert.rejects(post(ana.api, `/api/sessions/${made.id}/fork`, { entryId: "no-such-entry" }), refused(400, "refused"));
  const afterFork = (await ana.api<{ sessions: SessionRecord[] }>("/api/sessions?archived=all")).sessions;
  assert.deepEqual(afterFork.filter(item => item.status !== "archived").map(item => item.id).sort(), [made.id, forked.id].sort(), "a fork that failed is left archived, not as a session to work in");

  const lost = live(ana, `${name!.session}.${away.device}`);
  t.after(() => lost.live.stop());
  await until(async () => lost.statuses, found => found.includes("reconnecting"), "a session whose host is away being tried again", 1200);
  assert.ok(lost.errors.length > 0 && lost.record() === undefined, "and saying why, without forgetting the session");
  lost.live.stop();

  const removed = live(reader, made.id);
  t.after(() => removed.live.stop());
  await until(async () => removed.view(), found => Boolean(found), "the viewer's live session");
  const ended = reader.follow(made.id, () => {});
  await delay(300);
  await shared.logs.setRole(ws, viewer, "none");
  assert.deepEqual(await ended, { type: "end", status: 404, reason: "This host has no such session for you" }, "a removal ends the watch of whom it removed");
  await until(async () => removed.statuses, found => found.at(-1) === "offline", "the removed member's live session ending");
  assert.deepEqual([removed.record(), removed.view(), removed.errors.at(-1)], [null, null, "This host has no such session for you"], "and showing nothing of it any more");
});

test("what waits and what is gone are refused in words, nothing is asked of a Pikibun server, and every other name is answered", bounded, async t => {
  const asked: string[] = [];
  const fetching = globalThis.fetch;
  globalThis.fetch = (input => { asked.push(String(input)); return Promise.reject(new Error("The app asked a server")); }) as typeof fetch;
  t.after(() => { globalThis.fetch = fetching; });
  const tablet = await app(t, "Tablet");
  await tablet.client.found();
  const ws = (await post<{ workspace: MeshWorkspace }>(tablet.api, "/api/workspaces", { name: "Studio" })).workspace.id;
  await assert.rejects(tablet.api(`/api/workspaces/${ws}/database`), refused(501, "waits", /not on the mesh yet \(it went with the Pikibun server/));
  await assert.rejects(post(tablet.api, "/api/auth/password/login", { username: "ana", password: "secret" }), refused(410, "gone", /went with the Pikibun server: a device is enrolled by a code/));
  await assert.rejects(tablet.api(`/api/workspaces/${ws}`, { method: "DELETE" }), refused(410, "gone", /a member leaves it/));
  const exported = await tablet.api<{ export: { format: string; workspace: { id: string } } }>(`/api/workspaces/${ws}/export`);
  assert.deepEqual([exported.export.format, exported.export.workspace.id], ["pikibun-mesh-workspace-export", ws], "a workspace's export is made on the device");
  await assert.rejects(tablet.api("/api/nothing"), refused(404, "unmapped"));
  await assert.rejects(tablet.api("https://pikibun.example/api/me"), refused(404, "unmapped"), "a name is never an address");

  const fill = (path: string) => path.replace(":workspace", ws).replace(":session", `s${"0".repeat(32)}.${tablet.client.device}`).replace(/:[a-z]+/g, "x").replace("*", "x");
  const codes = new Map<string, number>();
  for (const row of meshMap) {
    const error = await tablet.api(fill(row.path), { method: row.method, ...(row.method === "GET" ? {} : { body: {} }) }).then(() => undefined, (reason: unknown) => reason);
    const code = error === undefined ? "answered" : error instanceof ApiError ? error.code : `threw ${String(error)}`;
    codes.set(code, (codes.get(code) ?? 0) + 1);
    if (row.fate === "gone" || row.fate === "waits") assert.equal(code, row.fate, `${row.method} ${row.path}`);
    else if (row.path.endsWith("/events")) assert.equal(code, "unbuilt", "a session's watch is followed, not asked for once");
    else assert.ok(["answered", "invalid_input", "not_found", "refused", "host_unreachable"].includes(code), `${row.method} ${row.path} was answered ${code}`);
  }
  assert.equal(codes.get("unbuilt"), 1);
  assert.deepEqual(asked, [], "no request left the device for a server");
});
