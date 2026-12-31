import { parseApiCredentialGrant } from "../apps/runner/src/api-access.js";
import { CredentialRefused, credentialSummary, HostCredentials } from "../apps/runner/src/mesh/credentials.js";
import { HostModelKeys, keyCatalog } from "../apps/runner/src/mesh/model-keys.js";
import type { HostedSession } from "../apps/runner/src/mesh/runtime.js";
import {
  meshRepositoryValue, NETWORK_SETTING, repositorySettingKey, sessionSettingChange, sessionSettingKey, sessionSettingNames, workspaceMemoryStore, workspaceSessionSetting,
} from "../packages/shared/src/mesh-workspace.js";
import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createConnector } from "../apps/runner/src/connector.js";
import { AllowedLedger } from "../apps/runner/src/mesh/allowed.js";
import { savedDeviceKey } from "../apps/runner/src/mesh/device-key.js";
import { parseEgressGrant } from "../apps/runner/src/egress.js";
import { parseGitDirectGrant } from "../apps/runner/src/git-direct.js";
import type { LogLine } from "../apps/runner/src/failure-log.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { hostedSession, meshBinding, RunnerRuntime } from "../apps/runner/src/mesh/runtime.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { validateBinding } from "../apps/runner/src/protocol.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import {
  decodeMeshCode, meshLimits, parseMeshFrame, parseMeshRequest, parseMeshResponse, type MeshAddress, type MeshFrame, type MeshModel, type MeshRequest, type MeshResponse,
} from "../packages/shared/src/mesh.js";
import { askOwn, listSessions } from "../packages/shared/src/mesh-asks.js";
import { defaultHostConfig } from "../packages/shared/src/host-config.js";
import type { HostFacet } from "../apps/runner/src/mesh/host-settings.js";
import { MeshEndpoint, MeshError, type MeshAsked } from "../packages/shared/src/mesh-endpoint.js";
import { trustedHostKey, trustedHosts, trustsHost } from "../packages/shared/src/mesh-trust.js";
import { extensionOfferName, extensionOfferValue, offeredExtension, starterExtensionOffers, workspaceExtensions } from "../packages/shared/src/mesh-offers.js";
import { defaultWorkspaceExtensions, starterWorkspaceExtensions } from "../packages/shared/src/host-extensions.js";
import { keySigner, newBrowserKey, signingKey } from "../packages/shared/src/mesh-keys.js";
import {
  decideSession, deviceStanding, grantRefusal, memberSessionPermissions, memberToolGroups, memberTools, personSettingName, sessionActionPermissions, startsSessions, toolGroupKey, toolMemberKey,
} from "../packages/shared/src/mesh-sessions.js";
import type { Json } from "../packages/shared/src/log-rules.js";
import type { SessionView, WorkspaceRole } from "../packages/shared/src/types.js";
import type { UserLogState } from "../packages/shared/src/user-log.js";
import { applyViewPatch, type SessionViewPatch } from "../packages/shared/src/view-patch.js";
import type { WorkspaceLogState } from "../packages/shared/src/workspace-log.js";
import { bash, git } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 120_000 };
const sessions = { timeout: 180_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };

setTimeout(() => { process.stderr.write("tests/mesh-sessions.test.ts: still running after 420s\n"); process.exit(1); }, 420_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-sessions.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-sessions-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, options: { serves?: boolean; now?: () => number; directory?: string; log?: LogLine; facet?: HostFacet } = {}): Promise<Host> {
  const directory = options.directory ?? await temporary(t);
  const mesh = await HostMesh.start(directory, {
    ...loopback, name, ...(options.now ? { now: options.now } : {}), ...(options.facet ? { host: options.facet } : {}),
    ...(options.serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, unsandboxed: true },
      }, authority),
    } : {}),
  }, options.log ? { log: options.log } : {});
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

async function knows(mesh: Host, workspace: string, person: string, role: WorkspaceRole | undefined): Promise<void> {
  await until(async () => (await mesh.logs.store.workspace(workspace))?.roles[person], found => found === role, `a host learning that ${person.slice(0, 6)} is ${role ?? "no member"}`);
}

const refused = (status: number, text?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!text || text.test(error.message));
const sessionId = () => `s${randomBytes(16).toString("hex")}`;
const identity = (seed: string) => Buffer.alloc(32, seed).toString("base64url");

function workspaceState(roles: Record<string, WorkspaceRole>, settings: WorkspaceLogState["settings"] = {}): WorkspaceLogState {
  const founder = Object.keys(roles)[0]!;
  return { log: identity("w"), rules: 1, name: "Team", founder, owners: [founder], roles, unconfirmed: {}, grants: {}, settings, offers: [], successors: [], heads: [], waiting: [], refused: [] };
}

function texts(view: SessionView): string {
  return view.entries.map(entry => entry.text).join("\n");
}

test("session requests, their answers and a watch's frames are parsed strictly", () => {
  const [person, workspace] = [identity("p"), identity("w")];
  const session = sessionId();
  const requests: MeshRequest[] = [
    { type: "sessions", person, workspace },
    { type: "sessions", person, workspace, active: true },
    { type: "sessions", person, workspace, active: true, agents: true, times: true },
    { type: "sessions", person, workspace, active: true, agents: true, times: true, version: true },
    { type: "session-create", person, workspace, session, title: "Fix the parser", model: faux },
    { type: "session", person, session, action: "submit", body: true },
    { type: "session", person, session, action: "stop" },
    { type: "session-watch", person, session },
    { type: "session-watch", person, session, since: "0123456789abcdef0123456789abcdef", brief: true },
  ];
  for (const request of requests) assert.deepEqual(parseMeshRequest(request), request);
  for (const [wants, asked] of [[[], {}], [["active"], { active: true }], [["times", "version", "agents", "active", "times"], { active: true, agents: true, times: true, version: true }],
    [["agents", "from-a-later-app"], { agents: true }], [["from-a-later-app"], {}]] as const) {
    assert.deepEqual(parseMeshRequest({ type: "sessions", person, workspace, wants }), { type: "sessions", person, workspace, ...asked }, `a host gives what it knows of ${JSON.stringify(wants)}, and refuses nothing for the rest`);
  }
  for (const invalid of [
    ...["active", [1], ["Active"], ["a b"], [""], ["x".repeat(33)], Array.from({ length: 33 }, (_, index) => `w${index}`), { active: true }, null].map(wants => ({ type: "sessions", person, workspace, wants })),
    { type: "sessions", person, workspace, wants: ["agents"], agents: true },
    { type: "sessions", person }, { type: "sessions", person: "short", workspace }, { type: "sessions", person, workspace, extra: 1 }, { type: "sessions", person, workspace, active: false }, { type: "sessions", person, workspace, times: false },
    { type: "sessions", person, workspace, version: false }, { type: "sessions", person, workspace, version: "0.80.0" },
    { type: "session-create", person, workspace, session: "tooshort", title: "x", model: faux }, { type: "session-create", person, workspace, session, title: " ", model: faux },
    { type: "session-create", person, workspace, session, title: "x", model: { provider: "../x", modelId: "m" } }, { type: "session-create", person, workspace, session, title: "a\nb", model: faux },
    { type: "session", person, session, action: "create" }, { type: "session", person, session, action: "delete" }, { type: "session", person, session, action: "view", body: false },
    { type: "session", person, session: "../escape", action: "view" }, { type: "session", session, action: "view" },
    { type: "session-watch", person, session, since: "not-a-revision" }, { type: "session-watch", person, session, brief: false },
  ]) assert.equal(parseMeshRequest(invalid), null, JSON.stringify(invalid));

  const summary = { id: session, workspace, owner: person, title: "Fix the parser", createdAt: "2026-11-30T10:00:00.000Z", model: faux };
  const answers: MeshResponse[] = [
    { type: "sessions", workspace, sessions: [summary], creates: true, models: [fauxModel] },
    { type: "sessions", workspace, sessions: [{ ...summary, activity: "waiting" }], creates: true, models: [] },
    { type: "sessions", workspace, sessions: [{ ...summary, activity: "done", activityAt: "2026-11-30T10:00:00.000Z" }], creates: true, models: [] },
    { type: "sessions", workspace, sessions: [summary], creates: true, models: [], archived: 3 },
    { type: "sessions", workspace, sessions: [], creates: true, models: [], agents: true, version: "0.80.0" },
    { type: "sessions", workspace, sessions: [], creates: true, models: [], version: "0.80.0-beta.1" },
    { type: "sessions", workspace, sessions: [], creates: true, models: [{ ...fauxModel, thinkingLevels: ["off", "low", "high"], thinkingLevel: "high" }, { ...fauxModel, modelId: "faux-2", thinkingLevels: ["off"] }] },
    { type: "session", status: 200, body: { submissionId: "x" } },
    { type: "session", status: 403, body: null },
  ];
  for (const answer of answers) assert.deepEqual(parseMeshResponse(answer), answer);
  for (const invalid of [
    { type: "sessions", workspace, sessions: [{ ...summary, owner: "short" }], creates: true, models: [] }, { type: "sessions", workspace, sessions: [], creates: "yes", models: [] },
    ...[-1, 1.5, "2"].map(archived => ({ type: "sessions", workspace, sessions: [], creates: true, models: [], archived })),
    ...[true, 80, "", "0.80.0\n", "x".repeat(65), " 0.80.0"].map(version => ({ type: "sessions", workspace, sessions: [], creates: true, models: [], version })),
    ...[{ activityAt: "2026-11-30T10:00:00.000Z" }, { activity: "done", activityAt: "yesterday" }, { activity: "done", activityAt: 7 }].map(extra => ({ type: "sessions", workspace, sessions: [{ ...summary, ...extra }], creates: true, models: [] })),
    ...["busy", "toString", 1, null].map(activity => ({ type: "sessions", workspace, sessions: [{ ...summary, activity }], creates: true, models: [] })),
    { type: "sessions", workspace, sessions: [], creates: true, models: [{ provider: "faux", modelId: "m" }] }, { type: "session", status: 99, body: {} }, { type: "session", status: 200 },
    ...[{ thinkingLevels: [] }, { thinkingLevels: ["huge"] }, { thinkingLevels: ["low", "low"] }, { thinkingLevels: "high" }, { thinkingLevel: "huge" },
      { thinkingLevels: ["off", "low"], thinkingLevel: "high" }, { cost: 1 }].map(extra => ({ type: "sessions", workspace, sessions: [], creates: true, models: [{ ...fauxModel, ...extra }] })),
  ]) assert.equal(parseMeshResponse(invalid), null, JSON.stringify(invalid));

  const frames: MeshFrame[] = [
    { type: "view", revision: "0123456789abcdef0123456789abcdef", view: { entries: [] } }, { type: "patch", patch: { base: "a", revision: "b" } }, { type: "ping" },
    { type: "end", status: 403, reason: "Your role doesn't let you watch it" },
  ];
  for (const frame of frames) assert.deepEqual(parseMeshFrame(frame), frame);
  for (const invalid of [{ type: "view", revision: "short", view: {} }, { type: "view", revision: "0123456789abcdef0123456789abcdef", view: [] }, { type: "ping", extra: 1 },
    { type: "end", status: 403 }, { type: "end", status: 403, reason: "two\nlines" }, { type: "pong" }]) assert.equal(parseMeshFrame(invalid), null, JSON.stringify(invalid));
});

test("a role, a session's owner and a session role decide what a person may do in a session", () => {
  const [owner, admin, collaborator, member, viewer, stranger] = ["o", "a", "c", "m", "v", "s"].map(identity);
  const state = workspaceState({ [owner!]: "owner", [admin!]: "admin", [collaborator!]: "collaborator", [member!]: "member", [viewer!]: "viewer" });
  const session = { owner: member!, grants: {} };
  assert.deepEqual(memberSessionPermissions(state, member!, session), ["read", "ask", "write", "approve", "manage"], "its owner does everything");
  assert.deepEqual(memberSessionPermissions(state, owner!, session), ["read", "ask", "write", "manage"]);
  assert.deepEqual(memberSessionPermissions(state, admin!, session), ["read", "ask", "write", "manage"]);
  assert.deepEqual(memberSessionPermissions(state, collaborator!, session), ["read", "ask", "write"]);
  assert.deepEqual(memberSessionPermissions(state, viewer!, session), ["read"]);
  assert.deepEqual(memberSessionPermissions(state, stranger!, session), []);
  assert.deepEqual(memberSessionPermissions(state, viewer!, { owner: member!, grants: { [viewer!]: "admin" } }), ["read"], "a viewer is never given more than read");
  assert.deepEqual(memberSessionPermissions(state, viewer!, { owner: collaborator!, grants: { [member!]: "collaborator" } }), ["read"]);
  assert.deepEqual(memberSessionPermissions(state, member!, { owner: collaborator!, grants: { [member!]: "collaborator" } }), ["read", "ask", "write"], "a session role adds to the workspace's");
  assert.deepEqual(memberSessionPermissions(state, admin!, { owner: stranger!, grants: {} }), [], "a session whose owner left answers nobody");

  const decide = (person: string, permission: "read" | "write" | "manage", extra: Partial<Parameters<typeof decideSession>[0]> = {}) => decideSession({ workspace: state, person, session, permission, ...extra });
  assert.equal(decide(collaborator!, "write").allowed, true);
  assert.deepEqual([decide(viewer!, "write").allowed, decide(viewer!, "write").refusal], [false, "permission"]);
  assert.equal(decide(stranger!, "read").refusal, "member");
  assert.equal(decide(owner!, "manage", { ownerOnly: true }).refusal, "owner", "restarting is the owner's alone");
  assert.equal(decide(member!, "manage", { ownerOnly: true }).allowed, true);
  assert.equal(decide(admin!, "read", { device: "unknown" }).refusal, "device");
  assert.equal(decide(admin!, "read", { device: "expired" }).refusal, "expired");
  assert.equal(decideSession({ workspace: state, person: admin!, session: { owner: stranger!, grants: {} }, permission: "read" }).refusal, "owner-left");
  assert.equal(sessionActionPermissions.submit, "write");
  assert.deepEqual([startsSessions(state, member!), startsSessions(state, viewer!), startsSessions(state, stranger!)], [true, false, false]);

  assert.equal(grantRefusal(state, session, member!, viewer!, "viewer"), undefined);
  assert.match(grantRefusal(state, session, member!, viewer!, "member")!, /viewer of the workspace/);
  assert.match(grantRefusal(state, session, member!, member!, "admin")!, /owner always has full access/);
  assert.match(grantRefusal(state, session, member!, stranger!, "viewer")!, /member of the session's workspace/);
  assert.match(grantRefusal(state, session, admin!, collaborator!, "admin")!, /a permission they lack/, "an admin holds no approve to give");
  assert.equal(grantRefusal(state, session, admin!, collaborator!, "collaborator"), undefined);

  const device = (kind: "host" | "browser", until?: string) => ({ devices: [{ key: "k", kind, name: "D", enrolled: "e", ...(until ? { until } : {}) }] }) as unknown as UserLogState;
  const now = Date.parse("2026-11-30T10:00:00Z");
  assert.equal(deviceStanding(device("host"), "k", now), "enrolled");
  assert.equal(deviceStanding(device("host"), "other", now), "unknown");
  assert.equal(deviceStanding(undefined, "k", now), "unknown");
  assert.equal(deviceStanding(device("browser", "2026-12-01T00:00:00Z"), "k", now), "enrolled");
  assert.equal(deviceStanding(device("browser", "2026-11-30T09:59:59Z"), "k", now), "expired", "a browser's key ends when its enrolment says, by the host's clock");
});

test("tool groups come from the log: by role, or by a group an owner or admin made, and only an owner limits an admin", () => {
  const [owner, admin, member, viewer] = ["o", "a", "m", "v"].map(identity);
  const roles: Record<string, WorkspaceRole> = { [owner!]: "owner", [admin!]: "admin", [member!]: "member", [viewer!]: "viewer" };
  const byRole = workspaceState(roles);
  assert.equal(memberTools(byRole, member!)?.name, "Members");
  assert.ok(memberTools(byRole, member!)!.tools.includes("write") && !memberTools(byRole, member!)!.tools.includes("git_push"));
  assert.deepEqual(memberTools(byRole, viewer!)?.tools, ["identity", "ls", "read", "grep"]);
  assert.equal(memberTools(byRole, identity("s")), undefined);
  assert.deepEqual(Object.keys(memberToolGroups(byRole)).sort(), [member!, viewer!].sort(), "owners and admins have every tool, so nothing is off for them");
  assert.ok(memberToolGroups(byRole)[viewer!]!.off.includes("write"));

  assert.match(personSettingName(member!), /^[0-9a-f]{64}$/);
  assert.equal(toolGroupKey("readers"), "tools.group.readers");
  assert.equal(toolMemberKey(admin!, true), `reserved.tools.member.${personSettingName(admin!)}`);
  assert.throws(() => toolGroupKey("Readers"), /lowercase/);
  const readers = { name: "Readers", tools: ["identity", "ls", "read_file", "grep"] };
  const grouped = workspaceState(roles, {
    [toolGroupKey("readers")]: readers, [toolMemberKey(member!)]: "readers", [toolMemberKey(admin!)]: "readers",
    [toolGroupKey("pushers")]: { name: "Pushers", tools: ["read", "git_push"] }, [toolMemberKey(viewer!)]: "pushers",
  });
  assert.deepEqual(memberTools(grouped, member!), { name: "Readers", tools: ["identity", "ls", "read", "grep"] }, "an older tool name is read as the one it became");
  assert.equal(memberTools(grouped, admin!)?.name, "Owners and admins", "what an admin could set doesn't limit an admin");
  assert.deepEqual(memberTools(grouped, viewer!), { name: "Pushers", tools: ["read", "git_push"] }, "a group may give more than the role's");
  const limited = workspaceState(roles, { [toolGroupKey("readers", true)]: readers, [toolMemberKey(admin!, true)]: "readers", [toolMemberKey(member!, true)]: "readers" });
  assert.equal(memberTools(limited, admin!)?.name, "Readers", "an owner's setting does");
  assert.equal(memberTools(limited, member!)?.name, "Members", "and the reserved keys are for admins and owners alone");
  for (const broken of [{ name: "", tools: [] }, { name: "X", tools: ["no_such_tool"] }, { name: "X" }, { name: "X", tools: [], more: 1 }, "readers", null]) {
    const state = workspaceState(roles, { [toolGroupKey("readers")]: broken as never, [toolMemberKey(member!)]: "readers" });
    assert.equal(memberTools(state, member!)?.name, "Members", `a group that isn't one leaves the role's tools: ${JSON.stringify(broken)}`);
  }
});

test("a workspace's settings for its sessions are read from its log with a default for each, and an unreadable one is the default", () => {
  const defaults = {
    transcripts: { paging: true, toolOutput: "full" }, "child-sessions": { childModels: true }, "cache-warming": { mode: "idle" }, packing: { automatic: true }, attachments: { maxFileBytes: 10 * 1024 * 1024 },
    "memory-store": { repository: null, branch: null, folder: ".pikibun" },
  };
  for (const name of sessionSettingNames) {
    assert.deepEqual(workspaceSessionSetting({}, name), defaults[name], name);
    const unreadables: Json[] = [null, 7, "brief", [], { other: 1 }, { toolOutput: "short", childModels: "no", mode: "always", automatic: 0, maxFileBytes: 12 }];
    for (const unreadable of unreadables) {
      assert.deepEqual(workspaceSessionSetting({ [sessionSettingKey(name)]: unreadable }, name), defaults[name], `${name}: ${JSON.stringify(unreadable)}`);
    }
    for (const refused of [undefined, null, {}, [], "x", { other: true }]) assert.throws(() => sessionSettingChange({}, name, refused), /^Error: Set /, `${name}: ${JSON.stringify(refused)}`);
  }
  const set = <Name extends (typeof sessionSettingNames)[number]>(name: Name, change: unknown, before: Record<string, never> | Record<string, unknown> = {}) => {
    const made = sessionSettingChange(before as never, name, change);
    assert.deepEqual(workspaceSessionSetting({ [sessionSettingKey(name)]: made.value }, name), made.settings, "what is written reads back as what was answered");
    return made.settings;
  };
  assert.deepEqual(set("transcripts", { toolOutput: "brief" }), { paging: true, toolOutput: "brief" });
  assert.deepEqual(set("transcripts", { paging: true }, { [sessionSettingKey("transcripts")]: { toolOutput: "brief" } }), { paging: true, toolOutput: "brief" }, "a change of one leaves the other");
  assert.throws(() => sessionSettingChange({}, "transcripts", { paging: false }), /always sent with its latest entries first/);
  assert.throws(() => sessionSettingChange({}, "transcripts", { toolOutput: "short" }), /full or brief/);
  assert.deepEqual(set("child-sessions", { childModels: false }), { childModels: false });
  assert.deepEqual(set("cache-warming", { mode: "off" }), { mode: "off" });
  assert.throws(() => sessionSettingChange({}, "cache-warming", { mode: "always" }), /idle, streaming or off/);
  assert.deepEqual(set("packing", { automatic: false }), { automatic: false });
  assert.deepEqual(set("attachments", { maxFileBytes: 2 * 1024 * 1024 }), { maxFileBytes: 2 * 1024 * 1024 });
  for (const size of [1024, 51 * 1024 * 1024, 1.5 * 1024 * 1024 + 0.5, "2000000"]) assert.throws(() => sessionSettingChange({}, "attachments", { maxFileBytes: size }), /whole number of bytes from 1048576 to 52428800/);

  const repositories = { [repositorySettingKey("00000000000000aa")]: meshRepositoryValue({ provider: "github", host: "github.com", fullName: "acme/app", ref: "main" }) };
  assert.deepEqual(set("memory-store", { repository: "00000000000000aa" }, repositories), { repository: "00000000000000aa", branch: null, folder: ".pikibun" });
  assert.deepEqual(set("memory-store", { repository: "00000000000000aa", branch: "memory", folder: "docs/agents" }, repositories), { repository: "00000000000000aa", branch: "memory", folder: "docs/agents" });
  assert.deepEqual(set("memory-store", { repository: "00000000000000aa", branch: null, folder: "" }, repositories), { repository: "00000000000000aa", branch: null, folder: "" }, "an empty folder is the repository's top");
  assert.deepEqual(set("memory-store", { repository: null }, repositories), { repository: null, branch: null, folder: ".pikibun" }, "null goes back to the database");
  assert.throws(() => sessionSettingChange(repositories, "memory-store", { repository: "00000000000000bb" }), /one of this workspace's repositories/, "a repository the workspace doesn't have");
  assert.throws(() => sessionSettingChange(repositories, "memory-store", { branch: "main" }), /^Error: Set repository/, "the repository is always named");
  for (const folder of ["../up", "/abs", "a//b", "a/./b", "a/", "with space", "x".repeat(201)]) {
    assert.throws(() => sessionSettingChange(repositories, "memory-store", { repository: "00000000000000aa", folder }), /Set folder/, folder);
  }
  assert.throws(() => sessionSettingChange(repositories, "memory-store", { repository: "00000000000000aa", branch: "-bad" }), /Set branch/);
  assert.deepEqual(workspaceMemoryStore({}), { kind: "database" });
  const chosen = { ...repositories, [sessionSettingKey("memory-store")]: { repository: "00000000000000aa", folder: ".pikibun" } };
  const store = workspaceMemoryStore(chosen);
  assert.deepEqual(store.kind === "repository" ? [store.repository.fullName, store.ref, store.folder] : store, ["acme/app", "main", ".pikibun"], "the branch defaults to the repository's own");
  assert.deepEqual(workspaceMemoryStore({ [sessionSettingKey("memory-store")]: { repository: "00000000000000aa", branch: "memory", folder: "m" } }), { kind: "removed", folder: "m", ref: "memory" },
    "a repository the workspace no longer has keeps no memory, rather than the database's");
});

test("a workspace's extensions are what its members offer and its owners and admins accepted, and a new workspace starts with Pikibun's set", () => {
  const [owner, member, gone] = [identity("o"), identity("m"), identity("g")];
  let made = 0;
  const starter = starterExtensionOffers(owner, () => identity(String.fromCharCode(65 + made++)));
  assert.deepEqual(starter.map(offer => [offeredExtension(offer)?.source, offer.answer, offer.by]), defaultWorkspaceExtensions.map(source => [source, starterWorkspaceExtensions.includes(source) ? "accepted" : "disabled", owner]));
  const roles = { [owner]: "owner", [member]: "member" } as const;
  const listed = workspaceExtensions({ offers: starter, roles });
  assert.deepEqual(listed.filter(item => item.enabled).map(item => item.source).sort(), [...starterWorkspaceExtensions].sort());
  assert.ok(listed.find(item => item.source === "npm:pi-web-access@0.46.0")?.integrity?.startsWith("sha512-"), "the one a sandboxed host fetches by itself keeps its digest");
  assert.deepEqual(listed.filter(item => !item.enabled).map(item => item.source).sort(), defaultWorkspaceExtensions.filter(source => !starterWorkspaceExtensions.includes(source)).sort());

  const offer = (id: string, by: string, source: string, answer?: "accepted" | "disabled" | "disallowed", more: Record<string, unknown> = {}) => ({
    id: identity(id), member: by, name: extensionOfferName(source), value: extensionOfferValue({ source, tools: "automatic", settings: {}, ...more }), ...(answer ? { answer, by: owner } : {}),
  });
  const guard = "npm:cc-safety-net@2.7.2";
  const of = (...offers: ReturnType<typeof offer>[]) => workspaceExtensions({ offers, roles }).map(item => [item.source, item.enabled, item.settings]);
  assert.deepEqual(of(offer("1", member, guard)), [], "an offer nobody answered runs nowhere");
  assert.deepEqual(of(offer("1", member, guard, "disallowed")), []);
  assert.deepEqual(of(offer("1", member, guard, "accepted", { settings: { strict: true } })), [[guard, true, { strict: true }]]);
  assert.deepEqual(of(offer("1", member, guard, "disabled")), [[guard, false, {}]]);
  assert.deepEqual(of(offer("1", gone, guard, "accepted")), [], "what someone who left offered goes with them");
  assert.deepEqual(of(offer("1", member, guard, "disabled"), offer("2", owner, "npm:cc-safety-net@2.8.0", "accepted")), [["npm:cc-safety-net@2.8.0", true, {}]],
    "one package runs once, and an accepted offer of it comes before a disabled one");
  assert.deepEqual(of(offer("1", member, guard, "accepted"), offer("2", owner, "npm:cc-safety-net@2.8.0", "accepted")), [[guard, true, {}]]);
  assert.equal(offeredExtension({ ...offer("1", member, guard), name: "extension.other" }), undefined, "an offer is named after its package");
  assert.equal(offeredExtension({ name: extensionOfferName(guard), value: { kind: "extension", source: "npm:cc-safety-net@latest", tools: "automatic", settings: {} } }), undefined, "and pins an exact version");
  assert.equal(offeredExtension({ name: extensionOfferName(guard), value: { kind: "host", device: identity("d") } }), undefined);
  assert.match(extensionOfferName("npm:@scope/some.package@1.0.0"), /^extension\.npm-scope-some-package-[0-9a-f]{8}$/);
  assert.equal(extensionOfferName("npm:cc-safety-net@2.7.2"), extensionOfferName("npm:cc-safety-net@2.8.0"), "every version of a package is one offer of its member's");
});

test("a session of the mesh is bound to its workspace's log, its owner's person and its host's device", () => {
  const [workspace, person, hostPerson] = ["w", "p", "h"].map(identity);
  const device = `-${identity("d").slice(1)}`;
  const id = sessionId();
  const binding = meshBinding({ id, workspace: workspace!, title: "Fix it", model: faux, owner: { person: person!, name: "Cy", email: "cy@example.test" }, host: { device, person: hostPerson! } }, "2026-11-30T10:00:00.000Z");
  assert.deepEqual(validateBinding(JSON.parse(JSON.stringify(binding)), id, true), JSON.parse(JSON.stringify(binding)), "a device key names the host, whatever character it starts with");
  assert.deepEqual([binding.session.workspaceId, binding.session.ownerId, binding.session.connectorId, binding.session.connectorOwnerId], [workspace, person, device, hostPerson]);
  assert.ok(binding.agent.tools.includes("write") && binding.agent.tools.includes("git_push") && binding.agent.tools.includes("github_read")
    && binding.agent.tools.includes("sessions") && binding.agent.tools.includes("schedule") && binding.agent.tools.includes("source_read"), "every tool, the ones a Pikibun server answered for among them");
  assert.deepEqual([binding.session.repositoryMode, binding.session.branch], ["clone", `pikibun/fix-it-${id.replace(/[^0-9a-f]/g, "").slice(0, 12)}`], "it clones what it needs, and has a branch of its own");
  assert.deepEqual([binding.owner.displayName, binding.owner.gitName, binding.owner.gitEmail], ["Cy", "Cy", "cy@example.test"]);
  const named = meshBinding({ id, workspace: workspace!, title: "Fix it", model: faux, owner: { person: person!, name: "Cy", email: "cy@work.example", gitName: "Cy Young" }, host: { device, person: hostPerson! } }, "2026-11-30T10:00:00.000Z");
  assert.deepEqual([named.owner.displayName, named.owner.gitName, named.owner.gitEmail], ["Cy", "Cy Young", "cy@work.example"], "it commits by the name and address its owner's log gives for that");
  assert.deepEqual(binding.owner.env, {});
  const env = meshBinding({ id, workspace: workspace!, title: "Fix it", model: faux, owner: { person: person!, name: "Cy", email: "cy@example.test", env: { APP_TEAM: "platform" } }, host: { device, person: hostPerson! } }, "2026-11-30T10:00:00.000Z");
  assert.deepEqual(env.owner.env, { APP_TEAM: "platform" }, "and runs with the environment its owner's host gave it");
  assert.deepEqual(hostedSession(binding, id), { id, workspace, owner: person, title: "Fix it", createdAt: "2026-11-30T10:00:00.000Z", model: faux, branch: binding.session.branch });
  assert.equal(hostedSession(binding, "other"), undefined);
  assert.equal(hostedSession({ ...binding, session: { ...binding.session, workspaceId: "a-server-row" } }, id), undefined, "a session a Pikibun server made isn't one of the mesh's");
});

test("a host's ledger of what it allowed keeps hours, and lists what a change refuses from when the change says it was made", async t => {
  const directory = await temporary(t);
  let now = Date.parse("2026-11-30T10:10:00Z");
  const ledger = new AllowedLedger(join(directory, "allowed.json"), () => now);
  const item = { workspace: "w", person: "p", device: "d", session: "s", action: "view" };
  ledger.record(item);
  ledger.record(item);
  ledger.record(item, false);
  now = Date.parse("2026-11-30T11:30:00Z");
  ledger.record(item);
  ledger.record({ ...item, person: "q" });
  assert.deepEqual(ledger.entries().map(entry => [entry.person, entry.hour, entry.count]), [["p", "2026-11-30T10", 2], ["p", "2026-11-30T11", 1], ["q", "2026-11-30T11", 1]]);
  assert.equal(await ledger.review(() => Promise.resolve("allowed")), 0);
  await ledger.flush();
  assert.equal((JSON.parse(await readFile(join(directory, "allowed.json"), "utf8")) as { allowed: unknown[] }).allowed.length, 3);

  now = Date.parse("2026-11-30T11:40:00Z");
  const change = { log: "w", id: "x", actor: "o", device: "od", at: "2026-11-30T11:00:00.000Z" };
  assert.equal(await ledger.review(entry => Promise.resolve(entry.person === "p" ? { reason: "member" as const, change } : "allowed")), 1);
  const listed = await ledger.listed();
  assert.deepEqual(listed.map(entry => [entry.person, entry.count, entry.first, entry.last, entry.reason, entry.change?.id, entry.noticed]),
    [["p", 1, "2026-11-30T11:30:00.000Z", "2026-11-30T11:30:00.000Z", "member", "x", "2026-11-30T11:40:00.000Z"]], "the hour before the change was made isn't listed");
  assert.deepEqual(ledger.entries().map(entry => entry.person), ["q"], "what the logs refuse leaves the ledger either way");

  ledger.record({ ...item, person: "r" });
  const late = { ...change, id: "y", at: "2026-11-30T12:00:00.000Z" };
  await ledger.review(entry => Promise.resolve(entry.person === "r" ? { reason: "role" as const, change: late } : "allowed"));
  assert.deepEqual((await ledger.listed()).map(entry => entry.person).sort(), ["p", "r"], "a change that says it was made after it arrived says nothing about when");
  ledger.record({ ...item, person: "t" });
  await ledger.review(entry => Promise.resolve(entry.person === "t" ? "gone" : "allowed"));
  assert.equal((await ledger.listed()).length, 2);

  await ledger.flush();
  const again = new AllowedLedger(join(directory, "allowed.json"), () => now);
  assert.deepEqual((await again.listed()).map(entry => entry.person).sort(), ["p", "r"], "the list outlives the process");
  now += 8 * 24 * 3_600_000;
  again.record({ ...item, person: "u" });
  await again.review(() => Promise.resolve("allowed"));
  assert.deepEqual(again.entries().map(entry => entry.person), ["u"], "the ledger keeps seven days");
  assert.equal(await again.clear(), 2);
  assert.deepEqual(await again.listed(), []);
});

async function endpoint(t: TestContext, handle?: (request: MeshRequest, peer: string, asked: MeshAsked) => Promise<MeshResponse | void>): Promise<MeshEndpoint> {
  const mesh = await MeshEndpoint.open({ transport: irohTransport(), secret: randomBytes(32), relays: "none", bind: "127.0.0.1:0", ...(handle ? { handle } : {}) });
  t.after(() => mesh.close());
  return mesh;
}

test("an endpoint carries a request's body, a large answer in pieces and a stream, each bounded", bounded, async t => {
  const person = identity("p");
  const session = sessionId();
  const watching = { open: 0, stopped: 0 };
  const hold = Promise.withResolvers<void>();
  const server = await endpoint(t, async (request, _peer, asked) => {
    if (request.type === "session" && request.action === "submit") return { type: "session", status: 200, body: { echo: await asked.body() } };
    if (request.type === "session" && request.action === "stop") throw new MeshError(403, "Refused before the body was read");
    if (request.type === "session" && request.action === "view") return { type: "session", status: 200, body: { big: "x".repeat(3 * 1024 * 1024) } };
    if (request.type === "session" && request.action === "image") return { type: "session", status: 200, body: { big: "x".repeat(meshLimits.sessionAnswerBytes) } };
    if (request.type === "session-watch" && request.brief && request.since) {
      await new Promise(resolve => asked.signal.addEventListener("abort", resolve, { once: true }));
      return;
    }
    if (request.type === "session-watch" && request.brief) {
      watching.open++;
      let held = true;
      void hold.promise.then(() => { held = false; });
      while (held && !asked.signal.aborted) {
        await asked.send({ type: "ping" }).catch(() => {});
        await delay(100);
      }
      if (asked.signal.aborted) watching.stopped++;
      return;
    }
    if (request.type === "session-watch") {
      await asked.send({ type: "view", revision: "0".repeat(32), view: { entries: [], text: "y".repeat(200_000) } });
      await asked.send({ type: "patch", patch: { base: "0".repeat(32), revision: "1".repeat(32) } });
      if (request.since) throw new MeshError(403, "You may no longer read it");
      await asked.send({ type: "end", status: 410, reason: "The session closed" });
      await asked.send({ type: "ping" });
      return;
    }
    throw new MeshError(404, "Not here");
  });
  const client = await endpoint(t);
  const to = server.address();
  const ask = (action: "submit" | "stop" | "view" | "image", body?: unknown) =>
    client.ask(to, { type: "session", person, session, action, ...(body === undefined ? {} : { body: true as const }) }, "session", body === undefined ? {} : { body });

  const body = { content: "héllo\n\"quoted\"", images: ["z".repeat(700_000)] };
  assert.deepEqual((await ask("submit", body)).body, { echo: body }, "a body of several pieces arrives whole");
  await assert.rejects(ask("submit", { content: "x".repeat(meshLimits.bodyBytes) }), refused(413));
  await assert.rejects(ask("stop", { content: "x".repeat(900_000) }), refused(403, /before the body/), "a refusal reaches an asker who is still sending the body");
  await assert.rejects(client.ask(to, { type: "session", person, session, action: "submit", body: true }, "session"), refused(400, /body is missing/));
  await assert.rejects(client.ask(to, { type: "session", person, session, action: "submit" }, "session", { body: {} }), refused(400, /takes no body/));
  await assert.rejects(client.ask(to, { type: "ping", nonce: "0123456789abcdef" }, "pong", { body: {} }), refused(400, /takes no body/));
  assert.equal(((await ask("view")).body as { big: string }).big.length, 3 * 1024 * 1024);
  await assert.rejects(ask("image"), refused(500, /too large to send/));

  const frames: MeshFrame[] = [];
  assert.deepEqual(await client.watch(to, { type: "session-watch", person, session }, frame => { frames.push(frame); }), { type: "end", status: 410, reason: "The session closed" });
  assert.deepEqual(frames.map(frame => frame.type), ["view", "patch"], "nothing follows the frame that ends a stream");
  assert.equal((frames[0] as unknown as { view: { text: string } }).view.text.length, 200_000);
  assert.deepEqual(await client.watch(to, { type: "session-watch", person, session, since: "0".repeat(32) }, () => {}), { type: "end", status: 403, reason: "You may no longer read it" });
  assert.deepEqual(await client.watch(to, { type: "session-watch", person, session: "../x" } as never, () => {}), { type: "end", status: 400, reason: "Invalid mesh request" });

  const stops = Array.from({ length: meshLimits.watches }, () => new AbortController());
  const held = stops.map(stop => client.watch(to, { type: "session-watch", person, session, brief: true }, () => {}, { signal: stop.signal }));
  await until(() => Promise.resolve(watching.open), open => open === meshLimits.watches, "the watches opening");
  assert.deepEqual(await client.watch(to, { type: "session-watch", person, session, brief: true }, () => {}), { type: "end", status: 429, reason: "This host holds no more watches for one connection" });
  assert.equal((await client.ping(to)).path.kind, "direct", "watches leave streams for other requests");
  stops[0]!.abort();
  assert.deepEqual(await held[0], { type: "end", status: 499, reason: "The asker stopped watching" });
  await until(() => Promise.resolve(watching.stopped), stopped => stopped === 1, "the host learning, at its next frame, that the asker stopped");
  hold.resolve();
  assert.deepEqual((await Promise.all(held.slice(1))).map(end => end.status), Array.from({ length: meshLimits.watches - 1 }, () => 200));
  await assert.rejects(client.watch(to, { type: "session-watch", person, session, brief: true, since: "0".repeat(32) }, () => {}, { idleMs: 300 }), refused(504), "a host that goes quiet is given up on");
});

test("an endpoint pipes bytes both ways with no bound on their number, under a head that says how it went", bounded, async t => {
  const through = { person: identity("p"), workspace: identity("w"), session: `s${"4".repeat(32)}`, owner: identity("o"), repository: "00000000000000aa" };
  const relay = (service: "upload-pack" | "info-refs" | "lfs-batch" | "receive-pack"): Extract<MeshRequest, { type: "relay" }> => ({ type: "relay", service, ...through });
  const answering = await endpoint(t, async (request, _peer, asked) => {
    if (request.type !== "relay") throw new MeshError(404, "Not here");
    if (request.service === "info-refs") throw new MeshError(403, "Not for you");
    if (request.service === "lfs-batch") return undefined;
    const taken: Uint8Array[] = [];
    const body = asked.raw();
    for (let chunk = await body.read(); chunk; chunk = await body.read()) taken.push(chunk);
    const all = Buffer.concat(taken);
    if (request.service === "receive-pack") return asked.pipe({ status: 204, headers: {} });
    let sent = 0;
    await asked.pipe({ status: 200, headers: { "content-type": "application/x-git-upload-pack-result" } }, {
      read: () => Promise.resolve(sent < all.length ? all.subarray(sent, sent += 300_000).map(byte => byte ^ 0xff) : undefined),
      cancel: () => {},
    });
    return undefined;
  });
  const asking = await endpoint(t);
  const sent = randomBytes(5 * 1024 * 1024);
  let offset = 0;
  const answer = await asking.pipe(answering.address(), relay("upload-pack"), { read: () => Promise.resolve(offset < sent.length ? sent.subarray(offset, offset += 1_000_000) : undefined), cancel: () => {} });
  assert.deepEqual([answer.status, answer.headers], [200, { "content-type": "application/x-git-upload-pack-result" }]);
  const got: Uint8Array[] = [];
  for (let chunk = await answer.body.read(); chunk; chunk = await answer.body.read()) got.push(chunk);
  assert.ok(Buffer.concat(got).equals(Buffer.from(sent.map(byte => byte ^ 0xff))), "5 MiB went out and came back whole, which no answer of the other kinds may hold");
  const empty = await asking.pipe(answering.address(), relay("receive-pack"), new Uint8Array([1, 2, 3]));
  assert.deepEqual([empty.status, empty.headers, await empty.body.read()], [204, {}, undefined]);
  await assert.rejects(asking.pipe(answering.address(), relay("info-refs")), refused(403, /Not for you/), "a refusal comes as the head, and no bytes after it");
  await assert.rejects(asking.pipe(answering.address(), relay("lfs-batch")), refused(500, /gave no answer/));
  await assert.rejects(asking.pipe(asking.address(), relay("upload-pack")), refused(400), "an endpoint doesn't ask itself");
  assert.equal(parseMeshRequest({ ...relay("upload-pack"), command: { old: "0".repeat(40), new: "1".repeat(40), ref: "refs/heads/x y" } }), null);
  assert.equal(parseMeshRequest({ ...relay("upload-pack"), service: "archive" }), null);
  assert.equal(parseMeshRequest({ ...relay("upload-pack"), repository: "aa" }), null);
  assert.deepEqual(parseMeshRequest({ type: "through", action: "check", ...through, writes: true }), { type: "through", action: "check", ...through, writes: true });
  assert.equal(parseMeshRequest({ type: "through", action: "token", ...through }), null);
});

async function watched(asker: Host, at: Host, session: string, done: (view: SessionView) => boolean, base?: { view: SessionView; revision: string }): Promise<{ view: SessionView; frames: string[] }> {
  let view = base?.view;
  const since = base?.revision;
  const frames: string[] = [];
  const stop = new AbortController();
  const giveUp = setTimeout(() => stop.abort(), 60_000);
  try {
    const end = await asker.sessions.watchAt(at.address(), { session, ...(since ? { since } : {}) }, frame => {
      frames.push(frame.type);
      if (frame.type === "view") view = frame.view as unknown as SessionView;
      if (frame.type === "patch" && view) view = applyViewPatch(view, frame.patch as unknown as SessionViewPatch);
      if (view && done(view)) stop.abort();
    }, { signal: stop.signal });
    assert.equal(end.status, 499, `the watch ended by itself: ${end.reason}`);
  } finally {
    clearTimeout(giveUp);
  }
  assert.ok(view && done(view), `the watch never showed what was waited for: ${frames.join(",")} ${view ? texts(view).slice(0, 2000) : "no view"}`);
  return { view, frames };
}

test("a host tells a workspace's owners and admins which connector it runs when they ask, and its other members nothing", bounded, async t => {
  const facet = (version?: string) => ({ unsandboxed: false, ...(version ? { version } : {}), config: async () => defaultHostConfig }) as unknown as HostFacet;
  const [a, b, c, d] = await Promise.all([host(t, "Fay's host", { serves: true, facet: facet("0.80.0") }), host(t, "Cy"), host(t, "Mo"), host(t, "Dev build", { serves: true, facet: facet() })]);
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, b, "admin");
  await joins(a, ws, c, "collaborator");
  const to = a.address();
  assert.equal((await listSessions(b.endpoint, b.person, to, ws, { version: true })).version, "0.80.0");
  assert.equal((await listSessions(b.endpoint, b.person, to, ws, { wants: ["version"] })).version, "0.80.0", "asked for by name too");
  assert.equal("version" in await listSessions(b.endpoint, b.person, to, ws, { agents: true }), false, "only when asked: an app from before it refuses a listing that names a version");
  assert.equal("version" in await listSessions(c.endpoint, c.person, to, ws, { version: true }), false, "a collaborator isn't told");
  const other = await d.logs.foundWorkspace("Builds");
  await joins(d, other, b, "admin");
  assert.equal("version" in await listSessions(b.endpoint, b.person, d.address(), other, { version: true }), false, "a connector that knows no version of its own says none");
});

async function settled(asker: Host, at: Host, session: string, shows: RegExp): Promise<SessionView> {
  return until(async () => ((await asker.sessions.actAt(at.address(), session, "view", {})).body as { view: SessionView }).view, view => !view.busy && shows.test(texts(view)), `the session showing ${shows}`);
}

test("a member starts a session on another member's host, sends it a message and watches the answer arrive, each decided from the host's log", sessions, async t => {
  const [a, b, c, d, e] = await Promise.all([host(t, "Fay's host", { serves: true }), host(t, "Cy"), host(t, "Mo"), host(t, "Vi"), host(t, "Elsewhere")]);
  await b.logs.set("name", "Cy");
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, b, "collaborator");
  await joins(a, ws, c, "member");
  await joins(a, ws, d, "viewer");
  await joins(a, await a.logs.foundWorkspace("Another"), e, "admin");
  const to = a.address();

  const before = await b.sessions.listAt(to, ws);
  assert.deepEqual(before, { type: "sessions", workspace: ws, sessions: [], creates: false, models: [] }, "a host takes sessions from its own person until it is shared");
  const id = sessionId();
  const start = { workspace: ws, session: id, title: "Write the notes", model: faux };
  await assert.rejects(b.sessions.startAt(to, start), refused(403, /pikibun mesh share/));
  assert.deepEqual(await a.sessions.share(ws, true), { workspace: ws, offered: true, accepted: true }, "an owner's offer of their own host is accepted with it");
  assert.deepEqual(await b.sessions.listAt(to, ws), { ...before, creates: true, models: [fauxModel] });
  assert.equal((await d.sessions.listAt(to, ws)).creates, false, "a viewer starts none");
  await assert.rejects(d.sessions.startAt(to, { ...start, session: sessionId() }), refused(403, /viewer/));
  await assert.rejects(b.sessions.startAt(to, { ...start, model: { provider: "faux", modelId: "other" } }), refused(400, /no such model/));

  assert.equal((await a.sessions.workspace(ws)).ownerInstructions, undefined, "a host whose person keeps no instructions passes none");
  await a.logs.preferences.change(a.person, { environment: { APP_HOST: "fay" }, instructions: "Answer as Fay likes." }, a.device, Date.now());
  assert.equal((await a.sessions.workspace(ws)).ownerInstructions, "Answer as Fay likes.", "the host passes its person's own instructions, which its runner gives only to that person's sessions");
  const made = await b.sessions.startAt(to, start);
  assert.deepEqual({ ...made, createdAt: "" }, { id, workspace: ws, owner: b.person, title: "Write the notes", createdAt: "", model: faux });
  assert.deepEqual(await b.sessions.startAt(to, start), made, "asking twice starts one session");
  await assert.rejects(c.sessions.startAt(to, start), refused(409), "an ID names one session on a host");
  await assert.rejects(a.sessions.hosted(identity("x")), refused(404));
  assert.deepEqual(await a.sessions.hosted(ws), [made]);
  assert.deepEqual((await c.sessions.listAt(to, ws)).sessions, [made], "every member sees every session of the workspace");
  const binding = JSON.parse(await readFile(join(a.directory, "mesh", "runner", "sessions", id, "binding.json"), "utf8")) as { session: Record<string, unknown>; owner: Record<string, unknown> };
  assert.deepEqual([binding.session.workspaceId, binding.session.ownerId, binding.session.connectorId, binding.session.connectorOwnerId, binding.owner.gitName],
    [ws, b.person, a.device, a.person, "Cy"], "the session's record names the log, the person and the host's device");
  assert.deepEqual(binding.owner.env, {}, "another member's session runs without the environment of the host's person");

  const first = await b.sessions.actAt(to, id, "view", {});
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const { view: empty, revision } = first.body as { view: SessionView; revision: string };
  assert.deepEqual([empty.sessionId, empty.busy, empty.approvals], [id, false, []]);
  assert.deepEqual((await b.sessions.actAt(to, id, "view", { since: revision })).body, { patch: { base: revision, revision } });
  assert.equal((await b.sessions.actAt(to, id, "view", { since: 7 })).status, 400);
  await assert.rejects(a.sessions.listAt(to, ws), refused(400), "an endpoint doesn't ask itself");

  const sent = await b.sessions.actAt(to, id, "submit", { content: "TEST_WRITE notes.txt\nwritten over the mesh", requestId: "first" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const done = await watched(b, a, id, view => !view.busy && /Deterministic test provider result/.test(texts(view)), { view: empty, revision });
  assert.ok(done.frames.includes("patch") && !done.frames.includes("view"), `an asker that names the revision it has is sent what changed: ${done.frames.join(",")}`);
  assert.match(texts(done.view), /TEST_WRITE notes\.txt/);
  assert.equal(await readFile(join(a.directory, "mesh", "runner", "sessions", id, "sandbox", "worktree", "notes.txt"), "utf8"), "written over the mesh");
  assert.equal(((await b.sessions.actAt(to, id, "files", { path: "notes.txt" })).body as { files: { text?: string } }).files.text, "written over the mesh");
  assert.equal((await watched(c, a, id, view => view.entries.length > 0)).frames[0], "view", "a member reads every session of the workspace");

  const token = `ghp_${"0123456789abcdefghijklmnopqrstuvwxyz".slice(0, 36)}`;
  assert.equal((await b.sessions.actAt(to, id, "submit", { content: `TEST_WRITE env.txt\nGITHUB_TOKEN=${token}`, requestId: "secret" })).status, 200);
  const shown = await settled(b, a, id, /env\.txt/);
  assert.ok(!JSON.stringify(shown).includes(token) && texts(shown).includes("[redacted]"), "a secret is hidden before the view leaves the host, for its owner too");
  assert.equal((await readFile(join(a.directory, "mesh", "runner", "sessions", id, "sandbox", "worktree", "env.txt"), "utf8")).includes(token), true);
  assert.deepEqual(((await b.sessions.actAt(to, id, "files", { path: "env.txt" })).body as { files: { text?: string; redacted?: boolean } }).files.text, "GITHUB_TOKEN=[redacted]");
  const page = await b.sessions.actAt(to, id, "entries", { conversation: shown.entries[0]!.conversationId, before: shown.entries.at(-1)!.id, limit: 50 });
  assert.ok(page.status === 200 && !JSON.stringify(page.body).includes(token) && (page.body as { entries: unknown[] }).entries.length === shown.entries.length - 1, JSON.stringify(page).slice(0, 300));
  assert.equal((await d.sessions.actAt(to, id, "view", {})).status, 200);

  await assert.rejects(c.sessions.actAt(to, id, "submit", { content: "TEST_IDENTITY", requestId: "c" }), refused(403, /\(member\) doesn't let you submit it/));
  await assert.rejects(d.sessions.actAt(to, id, "ask", { content: "TEST_IDENTITY", requestId: "d" }), refused(403, /\(viewer\)/));
  await assert.rejects(c.sessions.actAt(to, id, "grants"), refused(403));
  await assert.rejects(a.sessions.actAt(b.address(), id, "view", {}), refused(404, /doesn't answer that request/), "a host that serves no sessions says so");
  assert.deepEqual(await b.sessions.actAt(to, id, "grant", { member: d.person, role: "member" }), { status: 403, body: { error: "A viewer of the workspace can only be a session's viewer" } });
  assert.deepEqual((await b.sessions.actAt(to, id, "grant", { member: c.person, role: "collaborator" })).body, { owner: b.person, grants: [{ member: c.person, role: "collaborator" }] });
  assert.equal((await c.sessions.actAt(to, id, "submit", { content: "TEST_READ notes.txt", requestId: "c" })).status, 200, "a session role adds to the workspace's");
  await settled(c, a, id, /Deterministic test provider result:\s+written over the mesh/);

  await a.logs.setWorkspace(ws, toolGroupKey("readers"), { name: "Readers", tools: ["identity", "ls", "read", "grep"] });
  await a.logs.setWorkspace(ws, toolMemberKey(c.person), "readers");
  assert.equal((await c.sessions.actAt(to, id, "submit", { content: "TEST_WRITE theirs.txt\nnot written", requestId: "c-writes" })).status, 200);
  await settled(c, a, id, /Denied: write is not available|isn't among the tools of the person who sent this message \(Readers\)/);
  await assert.rejects(readFile(join(a.directory, "mesh", "runner", "sessions", id, "sandbox", "worktree", "theirs.txt"), "utf8"), /ENOENT/, "a message runs only the tools its sender's group has");

  assert.deepEqual((await b.sessions.actAt(to, id, "grant", { member: c.person, role: null })).body, { owner: b.person, grants: [] });
  await assert.rejects(c.sessions.actAt(to, id, "stop"), refused(403));
  assert.deepEqual((await b.sessions.actAt(to, id, "grants")).body, { owner: b.person, grants: [] });
  await assert.rejects(c.sessions.actAt(to, id, "restart"), refused(403));
  assert.deepEqual(await b.sessions.actAt(to, id, "restart"), { status: 200, body: { ok: true, sessionId: id } }, "its owner restarts it");

  await assert.rejects(e.sessions.actAt(to, id, "view", {}), refused(404, /no such session for you/), "someone with no role is told what a wrong ID is told");
  await assert.rejects(b.sessions.actAt(to, sessionId(), "view", {}), refused(404, /no such session for you/));
  await assert.rejects(e.sessions.listAt(to, ws), refused(404, /no such workspace for you/));
  await assert.rejects(e.sessions.watchAt(to, { session: id }, () => {}).then(end => { throw new MeshError(end.status, end.reason); }), refused(404, /no such session for you/));
  await assert.rejects(e.endpoint.ask(to, { type: "session", person: b.person, session: id, action: "view", body: true }, "session", { body: {} }), refused(403, /doesn't list this device/),
    "naming another person gets a device nothing");
  const stranger = await host(t, "Nobody");
  await assert.rejects(stranger.sessions.listAt(to, ws), refused(403, /doesn't list this device/), "a host vouches for no device of a person whose log it doesn't keep");
  assert.deepEqual(await a.sessions.allowed(), [], "nothing a change of the logs refused");
});

test("a session's host keeps its title, how it shows tool output, whether it is archived, and who changed them", sessions, async t => {
  const [a, b, c, d] = await Promise.all([host(t, "Fay's host", { serves: true }), host(t, "Cy"), host(t, "Mo"), host(t, "Ad")]);
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, b, "collaborator");
  await joins(a, ws, c, "collaborator");
  await joins(a, ws, d, "admin");
  await a.sessions.share(ws, true);
  const to = a.address();
  const id = sessionId();
  const made = await b.sessions.startAt(to, { workspace: ws, session: id, title: "Write the notes", model: faux });
  const said = async (asker: Host, action: Parameters<Host["sessions"]["actAt"]>[2], body?: unknown) => {
    const answer = await asker.sessions.actAt(to, id, action, body);
    return [answer.status, answer.body] as const;
  };
  const listed = async () => (await c.sessions.listAt(to, ws)).sessions;

  await assert.rejects(c.sessions.actAt(to, id, "rename", { title: "Mine now" }), refused(403, /\(collaborator\) doesn't let you rename it/), "a member who doesn't manage the session");
  await b.sessions.actAt(to, id, "grant", { member: c.person, role: "admin" });
  await assert.rejects(c.sessions.actAt(to, id, "rename", { title: "Mine now" }), refused(403, /Only a session's owner, or an owner or admin of its workspace, may rename it/),
    "a session role lets nobody rename or archive: its owner does, and the workspace's owners and admins");
  for (const title of ["", "   ", "two\nlines", "x".repeat(201), 7]) assert.deepEqual(await said(b, "rename", { title }), [400, { error: "The title must be a single non-empty line of at most 200 characters" }]);
  assert.equal((await said(b, "rename", { title: "Notes", more: 1 }))[0], 400);
  assert.deepEqual(await said(b, "rename", { title: "  The notes, written  " }), [200, { session: { ...made, title: "The notes, written" } }]);
  assert.deepEqual(await listed(), [{ ...made, title: "The notes, written" }], "everyone is listed the new title");
  assert.deepEqual(await said(d, "rename", { title: "As the admin has it" }), [200, { session: { ...made, title: "As the admin has it" } }], "an admin of the workspace renames it too");

  assert.equal((await said(b, "submit", { content: "TEST_WRITE notes.txt\nwritten over the mesh", requestId: "first" }))[0], 200);
  await settled(b, a, id, /Deterministic test provider result/);
  const lines = Array.from({ length: 60 }, (_, line) => `line ${line} of a long file`).join("\n");
  assert.equal((await said(b, "submit", { content: `TEST_WRITE long.txt\n${lines}`, requestId: "long" }))[0], 200);
  await settled(b, a, id, /long\.txt/);
  assert.equal((await said(b, "submit", { content: "TEST_READ long.txt", requestId: "read" }))[0], 200);
  const full = await settled(b, a, id, /Deterministic test provider result:\s+line 0 of a long file/);
  const results = (view: SessionView) => view.entries.filter(entry => entry.role === "toolResult").map(entry => entry.text ?? "").join("\n");
  assert.match(results(full), /line 59 of a long file/);
  await until(listed, found => found[0]?.activity === "done", "the host keeping that the session is done");
  assert.equal((await listed())[0]!.activityAt, undefined, "an app that doesn't ask for times isn't sent one it wouldn't understand");
  assert.equal((await said(b, "output", { toolOutput: "short" }))[0], 400);
  assert.deepEqual(await said(b, "output", { toolOutput: "brief" }), [200, { session: { ...made, title: "As the admin has it", brief: true, activity: "done" } }],
    "a session is listed with what it is doing");
  const brief = (await c.sessions.actAt(to, id, "view", {})).body as { view: SessionView };
  assert.ok(!/line 59 of a long file/.test(results(brief.view)) && results(brief.view).length < results(full).length, "brief tool output is what everyone is sent, whatever they asked for");
  assert.deepEqual(await said(b, "output", { toolOutput: "full" }), [200, { session: { ...made, title: "As the admin has it", activity: "done" } }]);

  await assert.rejects(c.sessions.actAt(to, id, "archive", {}), refused(403, /Only a session's owner, or an owner or admin of its workspace, may archive it/));
  assert.equal((await said(b, "unarchive", {}))[0], 409);
  assert.equal((await said(b, "pack", {}))[0], 409, "only an archived session is packed");
  assert.equal((await said(b, "archive", { children: true }))[0], 400);
  const archived = { ...made, title: "As the admin has it", archived: true };
  assert.deepEqual(await said(b, "archive", {}), [200, { session: archived }]);
  assert.deepEqual(await said(d, "archive", {}), [200, { session: archived }], "archiving twice changes nothing");
  assert.deepEqual(await listed(), [archived]);
  for (const action of ["submit", "ask"] as const) {
    assert.deepEqual(await said(b, action, { content: "TEST_IDENTITY", requestId: action }), [409, { error: "This session is archived: unarchive it first" }]);
  }
  const translation = { text: "Hello", language: "ja", provider: "nobody", modelId: "never" };
  assert.deepEqual(await said(b, "translate", translation), [409, { error: "This session is archived: unarchive it first" }]);
  assert.deepEqual(await said(b, "rename", { title: "Later" }), [409, { error: "This session is archived: unarchive it first" }]);
  assert.equal((await said(c, "view", {}))[0], 200, "an archived session is still read");
  assert.equal(((await said(b, "files", { path: "notes.txt" }))[1] as { files: { text?: string } }).files.text, "written over the mesh");
  await assert.rejects(c.sessions.actAt(to, id, "pack", {}), refused(403, /Only a session's owner may pack it/));
  const packing = await said(b, "pack", {});
  assert.ok(packing[0] >= 400 && packing[0] < 500, `a session that runs without the sandbox isn't packed: ${JSON.stringify(packing)}`);
  assert.deepEqual(await listed(), [archived], "and isn't marked as packed");
  await assert.rejects(c.sessions.actAt(to, id, "unarchive", {}), refused(403, /may unarchive it/));
  assert.deepEqual(await said(d, "unarchive", {}), [200, { session: { ...made, title: "As the admin has it", activity: "done" } }], "an archived session is listed as archived, not with what it last did");
  assert.equal((await said(b, "submit", { content: "TEST_READ notes.txt", requestId: "again" }))[0], 200, "and takes messages again");
  await settled(b, a, id, /Deterministic test provider result:\s+written over the mesh/);

  assert.deepEqual(await said(b, "tunnel", {}), [200, { stopped: false }], "a session with nothing online has nothing to take offline");
  assert.equal((await said(b, "tunnel", { action: "start" }))[0], 400);
  assert.deepEqual(await said(b, "translate", translation), [422, { error: "This session's host doesn't offer nobody/never, the model chosen for translations, so nothing was translated" }]);
  assert.equal((await said(b, "translate", { text: "Hello", language: "ja" }))[0], 400);
  assert.deepEqual(await said(b, "sudo", { id: "p1", decline: true }), [403, { error: "Only the host's own person answers sudo on it, in their own sessions" }]);
  await assert.rejects(c.sessions.actAt(to, id, "sudo", { id: "p1", decline: true }), refused(403, /Only a session's owner may sudo it/));

  const { events } = (await said(c, "activity", {}))[1] as { events: { id: string; actorId: string; action: string; detail: Record<string, unknown>; createdAt: string }[] };
  assert.deepEqual(events.map(event => [event.action, event.actorId === b.person ? "owner" : event.actorId === d.person ? "admin" : "other", event.detail]).reverse(), [
    ["session.created", "owner", {}], ["session.role.given", "owner", { member: c.person, role: "admin" }], ["session.renamed", "owner", {}], ["session.renamed", "admin", {}],
    ["session.tool_output.updated", "owner", { toolOutput: "brief" }], ["session.tool_output.updated", "owner", { toolOutput: "full" }],
    ["session.archived", "owner", {}], ["session.unarchived", "admin", {}],
  ], "its host recorded who changed it, newest first, and every member reads that");
  assert.ok(events.every(event => /^[A-Za-z0-9_-]{16}$/.test(event.id) && Number.isFinite(Date.parse(event.createdAt))));

  const running = async () => (await a.sessions.authority().workspace(ws)).extensions.filter(item => item.enabled).map(item => item.source);
  assert.deepEqual((await running()).sort(), [...starterWorkspaceExtensions].sort(), "a host tells a session's runner the extensions its workspace's log accepted");
  assert.deepEqual(await b.logs.offerExtension(ws, { source: "npm:cc-safety-net@2.7.2" }), { workspace: ws, offered: true, accepted: false, extension: { source: "npm:cc-safety-net@2.7.2", tools: "automatic", settings: {} } });
  await until(async () => (await a.logs.store.workspace(ws))?.offers.find(offer => offer.member === b.person && offeredExtension(offer)), found => found !== undefined, "the host hearing of the member's extension");
  assert.ok(!(await running()).includes("npm:cc-safety-net@2.7.2"), "a member's extension runs nowhere until an owner or admin accepts it");
  await assert.rejects(b.logs.offerExtension(ws, { source: "npm:cc-safety-net" }), refused(400), "an extension is pinned to an exact version");
  const node = (await a.logs.store.workspace(ws))!.offers.find(offer => offeredExtension(offer)?.source === "piki:node")!;
  await a.logs.answerOffer(ws, node.id, "disabled");
  assert.ok(!(await running()).includes("piki:node"));
  assert.equal((await said(b, "submit", { content: "TEST_BASH echo hello", requestId: "no node" }))[0], 200);
  await settled(b, a, id, /Denied: node is not available/);
  await a.logs.answerOffer(ws, node.id, "accepted");
  assert.ok((await running()).includes("piki:node"), "and what it disabled, its sessions lose until it is accepted again");

  await a.logs.setSessionSetting(ws, "transcripts", { toolOutput: "brief" });
  await a.logs.setSessionSetting(ws, "attachments", { maxFileBytes: 1024 * 1024 });
  await a.logs.setSessionSetting(ws, "cache-warming", { mode: "streaming" });
  await until(async () => (await b.logs.store.workspace(ws))?.settings[sessionSettingKey("cache-warming")], set => set !== undefined, "the settings reaching the other host");
  const second = await b.sessions.startAt(to, { workspace: ws, session: sessionId(), title: "Started brief", model: faux });
  assert.equal(second.brief, true, "a session started where its workspace's log says brief shows brief tool output from the start");
  assert.equal((await listed()).find(item => item.id === id)!.brief, undefined, "and one started before isn't changed");
  const chunk = { uploadId: "u".repeat(16), name: "big.bin", offset: 0, data: "" };
  assert.deepEqual(await said(b, "upload", { ...chunk, size: 1024 * 1024 + 1 }), [413, { error: "A file may be at most 1 MB in this workspace" }]);
  assert.notEqual((await said(b, "upload", { ...chunk, size: 1024 * 1024 }))[0], 413, "a file of the size the workspace allows isn't refused for its size");
  const bound = hostedSession(JSON.parse(await readFile(join(a.directory, "mesh", "runner", "sessions", id, "binding.json"), "utf8")), id)!;
  assert.deepEqual(await a.sessions.cacheWarming(bound), { mode: "streaming", child: false }, "a session keeps its models' caches warm as its workspace's log says");
  assert.deepEqual(await a.sessions.cacheWarming({ ...bound, workspace: identity("z") }), { mode: "off", child: false });

  const kept = JSON.parse(await readFile(join(a.directory, "mesh", "sessions", `${id}.json`), "utf8")) as { version: number; title: string; grants: Record<string, string>; events: unknown[] };
  assert.deepEqual([kept.version, kept.title, kept.grants, kept.events.length], [1, "As the admin has it", { [c.person]: "admin" }, 8]);
  assert.equal((await stat(join(a.directory, "mesh", "sessions", `${id}.json`))).mode & 0o777, 0o600);
});

test("work goes on until a removal reaches the host, which then ends the watches of whom it removed and lists what it allowed since", sessions, async t => {
  let clock = Date.now() - 90 * 60_000;
  const [o, a, b, c] = await Promise.all([host(t, "Owner"), host(t, "Shared host", { serves: true, now: () => clock }), host(t, "Bo"), host(t, "Cy")]);
  const ws = await o.logs.foundWorkspace("Team");
  for (const member of [a, b, c]) await joins(o, ws, member, "collaborator");
  for (const member of [b, c]) await knows(a, ws, member.person, "collaborator");
  await a.sync();
  const to = a.address();
  const id = sessionId();
  assert.deepEqual(await a.sessions.share(ws, true), { workspace: ws, offered: true, accepted: false }, "a member offers their host, and doesn't accept it");
  await assert.rejects(b.sessions.startAt(to, { workspace: ws, session: id, title: "Before", model: faux }), refused(403, /no owner or admin accepted/), "an offer nobody accepted shares nothing");
  const offered = await until(async () => ((await o.logs.store.workspace(ws))?.offers ?? []).filter(offer => offer.name.startsWith("host.")), offers => offers.length === 1, "the owner's host hearing of the offer");
  assert.deepEqual(offered.map(offer => [offer.member, offer.value, offer.answer]), [[a.person, { kind: "host", device: a.device }, undefined]]);
  await assert.rejects(b.logs.answerOffer(ws, offered[0]!.id, "accepted"), refused(403), "a collaborator answers no offer");
  await o.logs.answerOffer(ws, offered[0]!.id, "accepted");
  await until(() => a.sessions.shared(), shared => shared.includes(ws), "the host hearing that its offer was accepted");
  await b.sessions.startAt(to, { workspace: ws, session: id, title: "Before", model: faux });
  assert.equal((await b.sessions.actAt(to, id, "view", {})).status, 200);
  assert.equal((await b.sessions.actAt(to, id, "stop")).status, 200);

  clock = Date.now();
  const key = await signingKey((await savedDeviceKey(o.directory))!.secret);
  const removal = await o.logs.store.sign(keySigner(o.device, key), "workspace", { log: ws, actor: o.person }, { type: "role", member: b.person, role: "none" });
  assert.equal((await o.logs.store.workspace(ws))?.roles[b.person], undefined, "the owner's host has removed them");
  clock = Date.now() + 2_000;

  assert.equal((await b.sessions.actAt(to, id, "view", {})).status, 200, "a host that hasn't heard goes on answering");
  assert.equal((await b.sessions.actAt(to, id, "stop")).status, 200);
  const frames: string[] = [];
  const watching = b.sessions.watchAt(to, { session: id }, frame => { frames.push(frame.type); });
  await until(() => Promise.resolve(frames.length), count => count > 0, "the watch's first frame");
  assert.deepEqual(await a.sessions.allowed(), [], "and nothing is listed while its logs still allow it");

  await a.sync();
  assert.equal((await a.logs.store.workspace(ws))?.roles[b.person], undefined, "the removal arrived with the next sync");
  assert.deepEqual(await watching, { type: "end", status: 404, reason: "This host has no such session for you" }, "the watch of someone removed ends");
  await assert.rejects(b.sessions.actAt(to, id, "view", {}), refused(404));
  await assert.rejects(b.sessions.listAt(to, ws), refused(404));

  const listed = await a.sessions.allowed();
  assert.deepEqual(listed.map(item => item.action).sort(), ["act:write", "stop", "view", "watch"], "what it allowed after the removal was made, and nothing from the hour before");
  for (const item of listed) {
    assert.deepEqual([item.workspace, item.person, item.session, item.reason, item.change?.id, item.change?.actor, item.change?.at], [ws, b.person, id, "member", removal.id, o.person, removal.operation.at]);
    assert.equal(item.device, item.action.startsWith("act:") ? undefined : b.device, "a request is listed with its device, what a run did for its sender without one");
    assert.ok(item.count >= 1 && Date.parse(item.last) >= Date.parse(removal.operation.at) && Date.parse(item.noticed) >= Date.parse(item.last));
  }
  let output = "";
  await meshMain(["allowed", "--state-dir", a.directory], text => { output += text; });
  assert.ok(output.includes(`${b.person}, from device ${b.device}\n    view in session ${id}: 1 time`) && output.includes("now they are no longer a member of the workspace")
    && output.includes(`refused by ${removal.id}, which ${o.person} signed, saying ${removal.operation.at}`), output);

  await o.close();
  assert.equal((await c.sessions.listAt(to, ws)).sessions.length, 1, "no freshness rule stops work: the host answers from the logs it has, with nobody to sync with");
  await assert.rejects(c.sessions.actAt(to, id, "view", {}), refused(403, /owner is no longer a member/), "a session whose owner was removed answers nobody");
  await assert.rejects(c.sessions.actAt(to, id, "stop"), refused(403, /owner is no longer a member/));

  output = "";
  await meshMain(["allowed", "--forget", "--state-dir", a.directory], text => { output += text; });
  assert.equal(output, "Forgot 4 of them.\n");
  assert.deepEqual(await a.sessions.allowed(), []);
});

test("a device is answered once the host knows it as its person's, and no longer once it was removed", sessions, async t => {
  const [a, b, phone] = await Promise.all([host(t, "Host", { serves: true }), host(t, "Laptop"), host(t, "Phone")]);
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, b, "collaborator");
  await a.sessions.share(ws, true);
  const to = a.address();
  const id = sessionId();
  await b.sessions.startAt(to, { workspace: ws, session: id, title: "Mine", model: faux });

  await assert.rejects(phone.endpoint.ask(to, { type: "session", person: b.person, session: id, action: "view", body: true }, "session", { body: {} }), refused(403, /enrolled a moment ago/),
    "a host that hasn't heard of an enrolment doesn't take the device's word");
  const code = decodeMeshCode(await b.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  assert.equal(await phone.logs.enrolWith(code), b.person);
  await until(() => phone.sessions.actAt(to, id, "view", {}).then(answer => answer.status, () => 0), status => status === 200,
    "the host hearing of the enrolment from the host that signed it, which tells the hosts connected to it");
  assert.equal((await phone.sessions.actAt(to, id, "view", {})).status, 200, "a person's devices act as one member");
  assert.equal((await phone.sessions.actAt(to, id, "stop")).status, 200);

  const told = await b.logs.removeDevice(phone.device);
  assert.ok(told.reached >= 1);
  await until(async () => (await a.logs.store.user(b.person))?.devices.length, count => count === 1, "the host hearing of the removal");
  await assert.rejects(phone.sessions.actAt(to, id, "view", {}), refused(403, /doesn't list this device/));
  assert.equal((await b.sessions.actAt(to, id, "view", {})).status, 200, "the person's other device carries on");
  const listed = await a.sessions.allowed();
  assert.deepEqual(listed.map(item => [item.action, item.device, item.reason, item.change?.log]).sort(), [["stop", phone.device, "device", b.person], ["view", phone.device, "device", b.person]],
    "what the removed device was allowed is listed; what its person did isn't");
});

test("a host gives a session the network and the repositories its workspace's log sets, and reads a repository without a credential", bounded, async t => {
  const a = await host(t, "Host");
  const ws = await a.logs.foundWorkspace("Team");
  const authority = a.sessions.authority();
  const mine: HostedSession = { id: sessionId(), workspace: ws, owner: a.person, title: "Mine", createdAt: new Date().toISOString(), model: faux };
  assert.deepEqual(await authority.egress(mine), { policy: { mode: "open", domains: [], packageRegistries: true }, repositories: [] }, "a workspace that set nothing has the default policy and no repository");
  await a.logs.setWorkspace(ws, NETWORK_SETTING, { mode: "allowlist", domains: ["example.org", "*.example.net"], packageRegistries: false });
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000aa"), meshRepositoryValue({ provider: "github", host: "github.com", fullName: "OpenCara/pikibun", ref: "main" }));
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000bb"), meshRepositoryValue({ provider: "gitlab", host: "gitlab.example.org", fullName: "team/tools/cli", lfs: true }));
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000cc"), { provider: "github", host: "evil.example.org", fullName: "a/b" });
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000dd"), meshRepositoryValue({ provider: "github", host: "github.com", fullName: "opencara/Pikibun" }));
  await a.logs.setWorkspace(ws, "repository.notanid", meshRepositoryValue({ provider: "github", host: "github.com", fullName: "a/b" }));
  assert.deepEqual(await authority.egress(mine), {
    policy: { mode: "allowlist", domains: ["example.org", "*.example.net"], packageRegistries: false },
    repositories: [
      { bindingId: "00000000000000aa", provider: "github", host: "github.com", fullName: "OpenCara/pikibun" },
      { bindingId: "00000000000000bb", provider: "gitlab", host: "gitlab.example.org", fullName: "team/tools/cli", lfs: true },
    ],
  }, "a repository whose setting isn't one, or names one a second time, isn't the workspace's");
  parseEgressGrant(await authority.egress(mine));

  const read = await authority.gitDirect(mine, { bindingId: "00000000000000aa", access: "read" });
  assert.ok(read.direct && read.authorization === null && read.kind === "public" && read.remote === "https://github.com/OpenCara/pikibun.git" && Date.parse(read.expiresAt) > Date.now());
  parseGitDirectGrant(read);
  assert.equal((await authority.gitDirect(mine, { bindingId: "00000000000000bb", access: "lfs" })).direct, true);
  assert.equal((await authority.gitDirect(mine, { bindingId: "00000000000000aa", access: "lfs" })).direct, false, "Git LFS is read only where the workspace turned it on");
  const push = await authority.gitDirect(mine, { bindingId: "00000000000000aa", access: "push", command: { old: "0".repeat(40), new: "1".repeat(40), ref: "refs/heads/pikibun/x" } });
  assert.deepEqual([push.direct, !push.direct && push.reason], [false, "This host holds no credential that pushes to that repository"]);
  assert.equal((await authority.gitDirect(mine, { bindingId: "00000000000000cc", access: "read" })).direct, false, "a repository that isn't the workspace's is read by nobody");
  assert.equal((await authority.gitDirect({ ...mine, workspace: identity("n") }, { bindingId: "00000000000000aa", access: "read" })).direct, false);
  assert.deepEqual(await authority.apiCredential(mine, "api.github.com", "read"), { available: false, reason: "This host holds no credential for github.com: its person adds one with \"pikibun mesh credential\" (or You → Accounts), or turns on its Git credentials (Machines → this host → Configuration) to use the ones Git on it has, such as after gh auth setup-git", cacheSeconds: 60 });

  await a.logs.setWorkspace(ws, NETWORK_SETTING, { mode: "everything" });
  assert.deepEqual((await authority.egress(mine)).policy, { mode: "off", domains: [], packageRegistries: false }, "a policy that can't be read reaches nothing");
  await a.logs.setWorkspace(ws, NETWORK_SETTING, null);
  assert.equal((await authority.egress(mine)).policy.mode, "open");
  assert.deepEqual(await authority.egress({ ...mine, workspace: identity("n") }), { policy: { mode: "off", domains: [], packageRegistries: false }, repositories: [] });
});

test("a host keeps its person's credentials, and gives them to the sessions it runs for that person and to no other", bounded, async t => {
  const [a, b, c] = await Promise.all([host(t, "Host"), host(t, "Bo"), host(t, "Cy")]);
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, b, "collaborator");
  await joins(a, ws, c, "admin");
  const authority = a.sessions.authority();
  const session = (owner: string): HostedSession => ({ id: sessionId(), workspace: ws, owner, title: "Work", createdAt: new Date().toISOString(), model: faux });
  const [mine, theirs, admins] = [session(a.person), session(b.person), session(c.person)];
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000aa"), meshRepositoryValue({ provider: "github", host: "github.com", fullName: "OpenCara/pikibun" }));
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000bb"), meshRepositoryValue({ provider: "github", host: "github.com", fullName: "Other/tools" }));
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000cc"), meshRepositoryValue({ provider: "gitlab", host: "gitlab.com", fullName: "team/tools/cli" }));
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000dd"), meshRepositoryValue({ provider: "git", host: "git.example.org", fullName: "team/app" }));

  const store = a.sessions.credentials;
  assert.deepEqual(await store.list(), []);
  for (const [refused, why] of [
    [{ host: "localhost", token: "t" }, /is for a host/], [{ host: "github.com", token: "has space" }, /printable characters/], [{ host: "github.com", token: "" }, /printable characters/],
    [{ host: "gitlab.example.org", token: "t", provider: "github" }, /github is on github\.com/], [{ host: "github.com", token: "t", provider: "svn" }, /A provider is one of/],
    [{ host: "github.com", token: "t", repositories: ["../up"] }, /limited to repositories by their names/], [{ host: "github.com", token: "t", username: "a:b" }, /no colon/],
  ] as const) await assert.rejects(store.add(refused), (error: unknown) => error instanceof CredentialRefused && why.test(error.message));
  const general = await store.add({ host: "GitHub.com", token: " ghp_general ", account: "ada" });
  assert.deepEqual(credentialSummary(general), { id: general.id, provider: "github", host: "github.com", account: "ada", createdAt: general.createdAt });
  const narrow = await store.add({ host: "github.com", token: "ghp_other", account: "ada for Other", repositories: ["Other/*"] });
  const plain = await store.add({ host: "git.example.org", token: "secret", username: "deploy" });
  if (process.platform !== "win32") assert.equal((await stat(join(store.directory, `${general.id}.json`))).mode & 0o777, 0o600, "a credential is a file only its host's user reads");
  assert.deepEqual((await store.list()).map(item => item.id).sort(), [general.id, narrow.id, plain.id].sort());

  const basic = (user: string, token: string) => `Basic ${Buffer.from(`${user}:${token}`).toString("base64")}`;
  const read = await authority.gitDirect(mine, { bindingId: "00000000000000aa", access: "read" });
  assert.ok(read.direct && read.kind === "owner-account" && read.authorization === basic("x-access-token", "ghp_general"));
  parseGitDirectGrant(read);
  const other = await authority.gitDirect(mine, { bindingId: "00000000000000bb", access: "read" });
  assert.ok(other.direct && other.authorization === basic("x-access-token", "ghp_other"), "the credential limited to a repository's owner serves it before one for the whole host");
  const named = await authority.gitDirect(mine, { bindingId: "00000000000000dd", access: "read" });
  assert.ok(named.direct && named.authorization === basic("deploy", "secret"));
  const push = await authority.gitDirect(mine, { bindingId: "00000000000000aa", access: "push", command: { old: "0".repeat(40), new: "1".repeat(40), ref: `refs/heads/pikibun/${mine.id}` } });
  assert.ok(push.direct && push.authorization === basic("x-access-token", "ghp_general") && push.cacheSeconds === 0);
  parseGitDirectGrant(push);
  const unserved = await authority.gitDirect(mine, { bindingId: "00000000000000cc", access: "read" });
  assert.ok(unserved.direct && unserved.authorization === null, "a repository on a host with no credential is read as anyone reads it");

  const theirRead = await authority.gitDirect(theirs, { bindingId: "00000000000000aa", access: "read" });
  assert.ok(theirRead.direct && theirRead.authorization === null && theirRead.kind === "public", "another member's session gets none of the host's person's credentials");
  assert.equal((await authority.gitDirect(theirs, { bindingId: "00000000000000aa", access: "push" })).direct, false);
  assert.equal((await authority.apiCredential(theirs, "api.github.com", "read")).available, false);
  assert.equal((await authority.egress(theirs)).apis, undefined);

  assert.deepEqual((await authority.egress(mine)).apis, [{ host: "api.github.com", provider: "github" }], "the forges' APIs a session reaches are the ones its host holds a credential for");
  const api = await authority.apiCredential(mine, "api.github.com", "write");
  parseApiCredentialGrant(api);
  assert.ok(api.available);
  assert.deepEqual(api.credentials.map(item => [item.account, item.authorization, item.repositories]).sort(),
    [["session-owner", "Bearer ghp_general", ["OpenCara/pikibun"]], ["session-owner", "Bearer ghp_other", ["Other/tools"]]]);
  assert.deepEqual(await authority.apiCredential(mine, "gitlab.com", "read"), { available: false, reason: "This host holds no credential for gitlab.com: its person adds one with \"pikibun mesh credential\" (or You → Accounts), or turns on its Git credentials (Machines → this host → Configuration) to use the ones Git on it has, such as after gh auth setup-git", cacheSeconds: 60 });
  assert.equal((await authority.apiCredential(mine, "dev.azure.com", "read")).available, false);
  assert.equal((await authority.apiCredential(mine, "example.org", "read")).available, false);

  await a.logs.setWorkspace(ws, "reserved.tools.group.readers", { name: "Readers", tools: ["read", "git"] });
  await a.logs.setWorkspace(ws, toolMemberKey(a.person, true), "readers");
  const limited = await authority.apiCredential(mine, "api.github.com", "write");
  assert.ok(!limited.available && /leaves out git_push, github_comment, github_issue, github_merge/.test(limited.reason), "a person whose tool group leaves out the tools that write to a forge writes through no API");
  assert.equal((await authority.apiCredential(mine, "api.github.com", "read")).available, true);

  const lend = (credential: typeof general, writes: boolean) => a.logs.lendCredential(ws, { id: credential.id, provider: credential.provider, host: credential.host, account: credential.account,
    ...(credential.repositories ? { repositories: credential.repositories } : {}), writes }, true);
  assert.deepEqual(await lend(general, false), { workspace: ws, offered: true, accepted: true }, "an owner's credential is accepted as it is lent");
  const lentRead = await authority.gitDirect(theirs, { bindingId: "00000000000000aa", access: "read" });
  assert.ok(lentRead.direct && lentRead.kind === "owner-account" && lentRead.authorization === basic("x-access-token", "ghp_general"), "a credential lent to the workspace reads for its other members' sessions on the lender's host");
  assert.equal((await authority.gitDirect(theirs, { bindingId: "00000000000000aa", access: "push" })).direct, false, "one lent to read pushes nothing for them");
  const wider = await authority.gitDirect(theirs, { bindingId: "00000000000000bb", access: "read" });
  assert.ok(wider.direct && wider.authorization === basic("x-access-token", "ghp_general"), "one lent for a whole host reads each of the workspace's repositories there, and the one that wasn't lent serves none of them");
  const unlent = await authority.gitDirect(theirs, { bindingId: "00000000000000dd", access: "read" });
  assert.ok(unlent.direct && unlent.authorization === null, "a credential that wasn't lent serves only its person's sessions");
  assert.deepEqual((await authority.egress(theirs)).apis, [{ host: "api.github.com", provider: "github" }]);
  const lentApi = await authority.apiCredential(theirs, "api.github.com", "read");
  assert.ok(lentApi.available);
  assert.deepEqual(lentApi.credentials.map(item => [item.authorization, item.repositories]), [["Bearer ghp_general", ["OpenCara/pikibun", "Other/tools"]]]);
  const noWrite = await authority.apiCredential(admins, "api.github.com", "write");
  assert.ok(!noWrite.available && /lent this workspace no credential for github\.com that writes/.test(noWrite.reason));
  await lend(general, true);
  const lentPush = await authority.gitDirect(theirs, { bindingId: "00000000000000aa", access: "push" });
  assert.ok(lentPush.direct && lentPush.authorization === basic("x-access-token", "ghp_general"));
  assert.equal((await authority.apiCredential(admins, "api.github.com", "write")).available, true, "one lent to write writes through a forge's API for a member whose tools write to a forge");
  const collaborators = await authority.apiCredential(theirs, "api.github.com", "write");
  assert.ok(!collaborators.available && /leaves out github_merge/.test(collaborators.reason), "and for no member whose tool group leaves one of those tools out");
  const offered = (await a.logs.store.workspace(ws))!.offers.find(offer => offer.name === `credential.${general.id}`)!;
  assert.deepEqual(offered.value, { kind: "credential", provider: "github", host: "github.com", account: "ada", writes: true }, "what is lent says what it is for, and holds no token");
  await a.logs.answerOffer(ws, offered.id, "disabled");
  const disabled = await authority.gitDirect(theirs, { bindingId: "00000000000000aa", access: "read" });
  assert.ok(disabled.direct && disabled.authorization === null, "a lent credential that is disabled serves no other member");
  const still = await authority.gitDirect(mine, { bindingId: "00000000000000aa", access: "read" });
  assert.ok(still.direct && still.authorization === basic("x-access-token", "ghp_general"), "and goes on serving its own person");
  await a.logs.answerOffer(ws, offered.id, "accepted");
  await a.logs.lendCredential(ws, { id: general.id }, false);
  assert.equal((await authority.gitDirect(theirs, { bindingId: "00000000000000aa", access: "push" })).direct, false, "a credential that was withdrawn is lent no more");
  await b.sync();
  await assert.rejects(b.logs.lendCredential(ws, { id: "f".repeat(16), provider: "github", host: "github.com", account: "bo", writes: true }, true).then(async lent => {
    assert.deepEqual(lent, { workspace: ws, offered: true, accepted: false }, "a member lends, and an owner or admin accepts");
    await until(async () => (await a.logs.store.workspace(ws))?.offers.some(offer => offer.member === b.person), found => found === true, "the host hearing of a member's offer");
    const theirOffer = (await a.logs.store.workspace(ws))!.offers.find(offer => offer.member === b.person)!;
    await a.logs.answerOffer(ws, theirOffer.id, "accepted");
    const others = await authority.gitDirect(theirs, { bindingId: "00000000000000aa", access: "read" });
    assert.ok(others.direct && others.authorization === null, "what another member lends is on their hosts, not this one");
    throw new Error("checked");
  }), /checked/);

  assert.equal(await store.remove(general.id), true);
  assert.equal(await store.remove(general.id), false);
  const after = await authority.gitDirect(mine, { bindingId: "00000000000000aa", access: "read" });
  assert.ok(after.direct && after.authorization === null, "a credential that was removed serves nothing from then on");
  await writeFile(join(store.directory, "0000000000000000.json"), JSON.stringify({ version: 1, id: "1111111111111111", provider: "github", host: "github.com", account: "x", token: "t", createdAt: new Date().toISOString() }));
  await writeFile(join(store.directory, "notes.txt"), "not a credential");
  assert.deepEqual((await store.list()).map(item => item.id).sort(), [narrow.id, plain.id].sort(), "a file that isn't a credential, or names another, is none");
});

test("a person's devices keep tokens on their hosts, and the hosts that person trusts pass them to each other and to no other", bounded, async t => {
  const [a, b, c, stranger] = await Promise.all([host(t, "First host"), host(t, "Second host"), host(t, "Third host"), host(t, "Someone else's")]);
  for (const other of [b, c]) {
    const code = decodeMeshCode(await a.logs.enrolCode());
    assert.ok(code?.kind === "enrol");
    assert.equal(await other.logs.enrolWith(code), a.person);
  }
  await until(async () => (await a.logs.me()).state.devices.filter(device => device.address).length, count => count === 3, "each host signing where it is reached");
  await Promise.all([b, c].map(other => other.logs.pull(a.address(), [a.person])));
  const ask = async (from: Host, to: Host, action: Parameters<typeof askOwn>[3], body?: unknown, person = a.person) => {
    const answer = await askOwn(from.endpoint, person, to.address(), action, body);
    return [answer.status, answer.body] as const;
  };
  const kept = async (mesh: Host) => (await mesh.sessions.credentials.list()).map(item => [item.host, item.token, item.origin === a.device ? "first" : item.origin === b.device ? "second" : item.origin]);
  const token = `ghp_${"a".repeat(36)}`;

  assert.deepEqual(await ask(b, a, "credentials"), [200, { credentials: [], trusted: false }]);
  await assert.rejects(ask(stranger, a, "credentials"), refused(403, /doesn't list this device/), "nobody else's device is answered");
  await assert.rejects(ask(stranger, a, "credentials", undefined, stranger.person), refused(404, /another person's/));
  assert.deepEqual(await ask(b, a, "credential-add", { host: "github.com" }), [400, { error: "A credential is a host and a token, with a provider, an account's name, a user name and repositories where they are needed" }]);
  assert.equal((await ask(b, a, "credential-add", { host: "github.com", token: "with a space" }))[0], 400);
  const added = await ask(b, a, "credential-add", { host: "github.com", token, account: "ada" });
  const id = (added[1] as { credential: { id: string } }).credential.id;
  assert.deepEqual(added, [200, { credential: { id, provider: "github", host: "github.com", account: "ada", createdAt: (added[1] as { credential: { createdAt: string } }).credential.createdAt, origin: a.device } }],
    "a host answers with what it keeps, and never with the token");
  assert.ok(!JSON.stringify(await ask(c, a, "credentials")).includes(token));
  assert.deepEqual(await kept(a), [["github.com", token, "first"]]);
  await a.sessions.own.sync();
  assert.deepEqual([await kept(b), await kept(c)], [[], []], "a host its person doesn't trust is passed nothing");
  assert.deepEqual(await kept(a), [["github.com", token, "first"]], "and a host that was never trusted keeps what it was given directly");

  await a.logs.set(trustedHostKey(a.device), true);
  await a.logs.set(trustedHostKey(b.device), true);
  await a.logs.set(trustedHostKey(stranger.device), true);
  assert.deepEqual(trustedHosts((await a.logs.me()).state).sort(), [a.device, b.device].sort(), "only a person's own hosts are ones they trust");
  await Promise.all([b, c].map(other => other.logs.pull(a.address(), [a.person])));
  await a.sessions.own.sync();
  assert.deepEqual([await kept(b), await kept(c)], [[["github.com", token, "first"]], []], "the hosts a person trusts keep the same tokens");
  assert.deepEqual(await ask(c, a, "credentials-sync", { credentials: [], removed: {} }), [403, { error: "Credentials go between the hosts their person trusts with them, and this isn't between two of those" }]);
  assert.equal((await ask(b, a, "credentials-sync", { credentials: [{ id: "zz" }], removed: {} }))[0], 400);
  assert.deepEqual(await ask(c, a, "backup-keys-sync", { keys: [], hosts: {} }), [403, { error: "Backup keys go between the hosts their person trusts with their tokens, and this isn't between two of those" }],
    "backup keys go between the same hosts as tokens");
  assert.equal((await ask(b, a, "backup-keys-sync", { keys: [{ key: "short", madeAt: "2026-12-01T10:00:00.000Z" }], hosts: {} }))[0], 400);
  assert.equal((await ask(b, a, "backup-keys-sync", { keys: [], hosts: { nobody: null } }))[0], 400);
  const [aKey, bKey] = [await a.sessions.backups.ownKeyId(), await b.sessions.backups.ownKeyId()];
  assert.ok(aKey && bKey, "a host that sealed nothing yet makes its backup key as it first passes keys to another");
  assert.deepEqual(await ask(b, a, "backup-keys-sync", { keys: [], hosts: {} }), [200, { keys: await a.sessions.backups.keys(), hosts: { [a.device]: aKey, [b.device]: bKey } }],
    "and the hosts a person trusts hold each other's keys, and know whose each is");
  assert.equal((await a.sessions.backups.keys()).length, 2);
  await b.sessions.backups.put({ sessionId: "s1", workspace: a.person, owner: a.person, title: "First", createdAt: new Date().toISOString(), from: b.device }, Buffer.from("{}"));
  assert.equal(await b.sessions.backups.ownKeyId(), bKey, "so the key a host seals its first session backup with is already with the others");

  const own = `glpat-${"b".repeat(20)}`;
  const second = ((await ask(a, b, "credential-add", { host: "gitlab.com", token: own }))[1] as { credential: { id: string } }).credential.id;
  await b.sessions.own.sync();
  assert.deepEqual(await kept(a), [["github.com", token, "first"], ["gitlab.com", own, "second"]], "whichever of them a token was given to");

  assert.deepEqual(await ask(b, a, "credential-remove", { id }), [200, { removed: true, withdrawn: 0 }]);
  assert.deepEqual(await ask(b, a, "credential-remove", { id }), [404, { error: "This host keeps no credential with that ID" }]);
  await a.sessions.own.sync();
  assert.deepEqual(await kept(b), [["gitlab.com", own, "second"]], "a token forgotten on one is forgotten on the others");
  await b.sessions.own.sync();
  assert.deepEqual(await kept(a), [["gitlab.com", own, "second"]], "and doesn't come back from one that still had it");

  await a.logs.set(trustedHostKey(a.device), null);
  await a.sessions.own.sync();
  assert.deepEqual(await kept(a), [], "a host that is no longer trusted forgets what another gave it");
  assert.deepEqual(await kept(b), [["gitlab.com", own, "second"]], "and the host it was given to keeps it");
  assert.equal(second.length, 16);
  if (process.platform !== "win32") assert.equal((await stat(join(b.directory, "mesh", "credentials", `${second}.json`))).mode & 0o777, 0o600);
});

test("a person's model keys run their own sessions on their hosts in every workspace, pass between the hosts they trust, and run other members' sessions once lent and accepted", bounded, async t => {
  const [a, b, c] = await Promise.all([host(t, "First host"), host(t, "Second host"), host(t, "Bo's host")]);
  const code = decodeMeshCode(await a.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  assert.equal(await b.logs.enrolWith(code), a.person);
  await until(async () => (await a.logs.me()).state.devices.filter(device => device.address).length, count => count === 2, "each host signing where it is reached");
  await b.logs.pull(a.address(), [a.person]);
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, c, "collaborator");
  const ask = async (from: Host, to: Host, action: Parameters<typeof askOwn>[3], body?: unknown) => {
    const answer = await askOwn(from.endpoint, a.person, to.address(), action, body);
    return [answer.status, answer.body] as const;
  };
  const kept = async (mesh: Host) => (await mesh.sessions.modelKeys.list()).map(item => [item.provider, item.key]);
  const token = "sk-proj-abcdefgh1234";

  assert.deepEqual(await ask(b, a, "model-keys"), [200, { keys: [], trusted: false }]);
  assert.deepEqual(await ask(b, a, "model-key-add", { provider: "openai" }), [400, { error: "A model key is a provider and a key, with a name and the models it is limited to where they are wanted" }]);
  assert.deepEqual(await ask(b, a, "model-key-add", { provider: "openai", key: token, models: ["none-such"] }), [400, { error: "None of OpenAI's models matches those." }]);
  const added = await ask(b, a, "model-key-add", { provider: "openai", key: token, name: "Work", models: ["gpt-5*"] });
  const id = (added[1] as { key: { id: string } }).key.id;
  assert.equal(added[0], 200);
  assert.ok(!JSON.stringify(added).includes(token) && !JSON.stringify(await ask(b, a, "model-keys")).includes(token), "a host answers with what it keeps, and never with the key");
  const subscription = ((await ask(b, a, "model-key-add", { provider: "anthropic", key: "sk-ant-oat01-abcdefgh5678" }))[1] as { key: { id: string; kind: string } }).key;
  assert.equal(subscription.kind, "subscription");
  await a.sessions.own.sync();
  assert.deepEqual(await kept(b), [], "a host its person doesn't trust is passed nothing");
  assert.deepEqual(await kept(a), [["openai", token], ["anthropic", "sk-ant-oat01-abcdefgh5678"]], "and a host that was never trusted keeps what it was given directly");
  await a.logs.set(trustedHostKey(a.device), true);
  await a.logs.set(trustedHostKey(b.device), true);
  await b.logs.pull(a.address(), [a.person]);
  await a.sessions.own.sync();
  assert.deepEqual(await kept(b), [["openai", token], ["anthropic", "sk-ant-oat01-abcdefgh5678"]], "the hosts a person trusts keep the same keys");
  assert.deepEqual(await askOwn(c.endpoint, c.person, a.address(), "model-keys-sync", { keys: [], removed: {} }).then(answer => answer.status, (error: unknown) => (error as MeshError).status), 404,
    "another person's host is passed none");
  assert.equal((await ask(b, a, "model-keys-sync", { keys: [{ id: "zz" }], removed: {} }))[0], 400);

  const authority = a.sessions.authority();
  const session = (owner: string, workspace = ws): HostedSession => ({ id: sessionId(), workspace, owner, title: "Work", createdAt: new Date().toISOString(), model: faux });
  const [mine, theirs, elsewhere] = [session(a.person), session(c.person), session(a.person, identity("n"))];
  const provider = `openai.key-${id}`;
  assert.equal((await authority.modelKey!(mine, provider, "gpt-5.5")).key, token, "a person's key runs their own sessions");
  assert.equal((await authority.modelKey!(elsewhere, provider, "gpt-5.5")).key, token, "in every workspace, with nothing lent");
  await assert.rejects(authority.modelKey!(mine, provider, "gpt-4o"), /isn't kept for that model/);
  await assert.rejects(authority.modelKey!(mine, `openai.key-${"f".repeat(16)}`, "gpt-5.5"), /no longer keeps/);
  await assert.rejects(authority.modelKey!(mine, `anthropic.key-${id}`, "gpt-5.5"), /no longer keeps/);
  await assert.rejects(authority.modelKey!(theirs, provider, "gpt-5.5"), /isn't lent to this session's workspace/, "another member's session runs on no key that wasn't lent");

  await assert.rejects(a.sessions.lendModelKey(ws, subscription.id, true), (error: unknown) => (error as { status?: number }).status === 403 && /is a subscription/.test((error as Error).message),
    "a subscription isn't lent");
  assert.deepEqual(await a.sessions.lendModelKey(ws, id, true), { workspace: ws, offered: true, accepted: true, name: "Work" }, "an owner's key is accepted as it is lent");
  const offer = (await a.logs.store.workspace(ws))!.offers.find(item => item.name === `model-key.${id}`)!;
  assert.deepEqual(offer.value, { kind: "model-key", provider: "openai", name: "Work", models: ["gpt-5*"] }, "what is lent names the key, and holds none of it");
  assert.equal((await authority.modelKey!(theirs, provider, "gpt-5.5")).key, token, "a key lent and accepted runs the workspace's other members' sessions on the lender's hosts");
  await assert.rejects(authority.modelKey!(theirs, `anthropic.key-${subscription.id}`, keyCatalog("anthropic")[0]!.id), /is a subscription/);
  await a.logs.answerOffer(ws, offer.id, "disabled");
  await assert.rejects(authority.modelKey!(theirs, provider, "gpt-5.5"), /haven't accepted it/, "a lent key that is disabled serves no other member");
  await a.logs.answerOffer(ws, offer.id, "accepted");

  assert.deepEqual(await ask(b, a, "model-key-remove", { id }), [200, { removed: true, withdrawn: 1 }], "a key forgotten is withdrawn from the workspaces it was lent to");
  assert.equal((await a.logs.store.workspace(ws))!.offers.some(item => item.name === `model-key.${id}` && item.answer === "accepted" && item.value !== null), false);
  assert.deepEqual(await ask(b, a, "model-key-remove", { id }), [404, { error: "This host keeps no model key with that ID" }]);
  await assert.rejects(authority.modelKey!(mine, provider, "gpt-5.5"), /no longer keeps/, "a key that was forgotten serves nothing from then on");
  await a.sessions.own.sync();
  assert.deepEqual(await kept(b), [["anthropic", "sk-ant-oat01-abcdefgh5678"]], "a key forgotten on one is forgotten on the others");

  await a.logs.set(trustedHostKey(b.device), null);
  await b.logs.pull(a.address(), [a.person]);
  await b.sessions.own.sync();
  assert.deepEqual(await kept(b), [], "a host that is no longer trusted forgets what another gave it");
  assert.deepEqual(await kept(a), [["anthropic", "sk-ant-oat01-abcdefgh5678"]], "and the host it was given to keeps it");
});

test("a host that was off when its person stopped trusting it forgets what another gave it when it hears, and so does pikibun mesh trust --untrust with no host running, and neither withdraws what the other host still serves (#795, #830)", bounded, async t => {
  const [a, b, c] = await Promise.all([host(t, "First host"), host(t, "Second host"), host(t, "Bo's host")]);
  const code = decodeMeshCode(await a.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  assert.equal(await b.logs.enrolWith(code), a.person);
  await until(async () => (await a.logs.me()).state.devices.filter(device => device.address).length, count => count === 2, "each host signing where it is reached");
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, c, "collaborator");
  await a.logs.set(trustedHostKey(a.device), true);
  await a.logs.set(trustedHostKey(b.device), true);
  await b.logs.pull(a.address(), [a.person]);
  const token = await a.sessions.credentials.add({ host: "github.com", token: `ghp_${"a".repeat(36)}`, account: "ada" }, Date.now, a.device);
  const key = await a.sessions.modelKeys.add({ provider: "openai", key: "sk-proj-abcdefgh1234", name: "Work", models: ["gpt-5*"] }, Date.now, a.device);
  await b.sessions.credentials.add({ host: "gitlab.com", token: `glpat-${"b".repeat(20)}` }, Date.now, b.device);
  await b.sessions.modelKeys.add({ provider: "openai", key: "sk-proj-ijklmnop5678", name: "Mine", models: ["gpt-5*"] }, Date.now, b.device);
  const held = async (credentials: HostCredentials, keys: HostModelKeys) => [(await credentials.list()).map(item => item.account).sort(), (await keys.list()).map(item => item.name).sort()];
  const holds = (mesh: Host) => held(mesh.sessions.credentials, mesh.sessions.modelKeys);
  await a.sessions.own.sync();
  assert.deepEqual(await holds(b), [["ada", "gitlab.com"], ["Mine", "Work"]], "the hosts a person trusts keep the same tokens and keys");

  const lent = async (mesh: Host) => (await mesh.logs.store.workspace(ws))?.offers.map(offer => offer.name).filter(name => name === `credential.${token.id}` || name === `model-key.${key.id}`).sort() ?? [];
  const lend = async (to: Host) => {
    await a.logs.lendCredential(ws, { id: token.id, provider: token.provider, host: token.host, account: token.account, writes: false }, true);
    await a.sessions.lendModelKey(ws, key.id, true);
    await until(async () => { await to.logs.pull(a.address(), [ws]); return lent(to); }, names => names.length === 2, "the second host hearing of what was lent");
  };
  await lend(b);
  const both = [`credential.${token.id}`, `model-key.${key.id}`];
  const serves = async () => (await a.sessions.authority().modelKey!({ id: sessionId(), workspace: ws, owner: c.person, title: "Work", createdAt: new Date().toISOString(), model: faux },
    `openai.key-${key.id}`, "gpt-5.5")).key;

  await b.close();
  await a.logs.set(trustedHostKey(b.device), null);
  const restarted = await host(t, "Second host", { directory: b.directory });
  await restarted.logs.pull(a.address(), [a.person]);
  await restarted.sessions.own.sync();
  assert.deepEqual(await holds(restarted), [["gitlab.com"], ["Mine"]], "a host that was off when its person stopped trusting it forgets what another gave it once it hears, and keeps its own");
  assert.deepEqual(await lent(restarted), both, "and withdraws nothing from the workspaces they were lent to");
  await a.logs.pull(restarted.address(), [ws]);
  assert.deepEqual(await lent(a), both);
  assert.deepEqual(await holds(a), [["ada", "gitlab.com"], ["Mine", "Work"]], "and the host that gave them keeps them");
  assert.equal(await serves(), "sk-proj-abcdefgh1234", "and still serves the workspace's other members with what was lent");

  await a.logs.set(trustedHostKey(b.device), true);
  await restarted.logs.pull(a.address(), [a.person]);
  await restarted.sessions.own.sync();
  assert.deepEqual(await holds(restarted), [["ada", "gitlab.com"], ["Mine", "Work"]], "trusted again, it is given them again");
  await restarted.close();
  let said = "";
  await meshMain(["trust", "--untrust", "--state-dir", b.directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { said += text; }, 20_000);
  assert.match(said, /^You no longer trust this host with your credentials\./);
  const mesh = join(b.directory, "mesh");
  assert.deepEqual(await held(new HostCredentials(mesh), new HostModelKeys(mesh)), [["gitlab.com"], ["Mine"]], "pikibun mesh trust --untrust with no host running forgets them at once");
  const later = await host(t, "Second host", { directory: b.directory });
  assert.deepEqual(await lent(later), both, "and withdraws nothing");
  await a.logs.pull(later.address(), [ws]);
  assert.deepEqual([await lent(a), await serves()], [both, "sk-proj-abcdefgh1234"], "so the first host still serves them");
});

test("a host trusted only from a browser, or whose copy of its person's log says nothing of its trust, keeps what another host gave it, withdraws nothing and says so once; untrusted from a full device it forgets them, and forgetting them still withdraws them (#823, #830)", bounded, async t => {
  const said: string[] = [];
  const [a, c] = await Promise.all([host(t, "First host"), host(t, "Bo's host")]);
  const token = await a.sessions.credentials.add({ host: "github.com", token: `ghp_${"a".repeat(36)}`, account: "ada" }, Date.now, a.device);
  const key = await a.sessions.modelKeys.add({ provider: "openai", key: "sk-proj-abcdefgh1234", name: "Work", models: ["gpt-5*"] }, Date.now, a.device);
  const directory = await temporary(t);
  await new HostCredentials(join(directory, "mesh")).merge([token], {});
  await new HostModelKeys(join(directory, "mesh")).merge([key], {});
  const b = await host(t, "Second host", { directory, log: line => { said.push(line); } });
  const code = decodeMeshCode(await a.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  assert.equal(await b.logs.enrolWith(code), a.person);
  await until(async () => (await a.logs.me()).state.devices.filter(device => device.address).length, count => count === 2, "each host signing where it is reached");
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, c, "collaborator");
  await a.logs.set(trustedHostKey(a.device), true);
  const holds = async (mesh: Host) => [(await mesh.sessions.credentials.list()).map(item => item.account), (await mesh.sessions.modelKeys.list()).map(item => item.name)];
  const both = [`credential.${token.id}`, `model-key.${key.id}`];
  const lent = async (mesh: Host) => (await mesh.logs.store.workspace(ws))?.offers.map(offer => offer.name).filter(name => both.includes(name)).sort() ?? [];
  await a.logs.lendCredential(ws, { id: token.id, provider: token.provider, host: token.host, account: token.account, writes: false }, true);
  await a.sessions.lendModelKey(ws, key.id, true);
  await until(async () => { await b.logs.pull(a.address(), [ws, a.person]); return lent(b); }, names => names.length === 2, "the second host hearing of what was lent");
  const serves = async () => (await a.sessions.authority().modelKey!({ id: sessionId(), workspace: ws, owner: c.person, title: "Work", createdAt: new Date().toISOString(), model: faux },
    `openai.key-${key.id}`, "gpt-5.5")).key;
  const report = "Mesh credentials: this host keeps 1 token and 1 model key another of your hosts gave it, and passes nothing";
  const reported = () => said.filter(line => line.startsWith("Mesh credentials:")).map(line => line.slice(0, report.length));

  await b.sessions.own.sync();
  await b.sessions.own.sync();
  assert.deepEqual(await holds(b), [["ada"], ["Work"]], "a host whose copy of its person's log has no trust write for it keeps what another host gave it");
  assert.deepEqual(await lent(b), both, "and withdraws nothing");
  assert.deepEqual(reported(), [report], "and says so once in its log");

  const tab = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name: "Browser", relays: "none", bind: "127.0.0.1:0", background: false, kind: "browser", device: await newBrowserKey() });
  t.after(() => tab.close());
  await tab.enrol(await a.logs.enrolCode("browser"));
  await tab.logs.set(trustedHostKey(b.device), true);
  await until(async () => { await b.logs.pull(a.address(), [a.person]); return (await b.logs.me()).state.trustWrites?.[trustedHostKey(b.device)]?.length; }, count => count === 1,
    "the second host hearing what the browser wrote");
  assert.equal(trustsHost((await b.logs.me()).state, b.device), false, "a host only a browser trusted isn't trusted");
  await b.sessions.own.sync();
  assert.deepEqual(await holds(b), [["ada"], ["Work"]], "and keeps what another host gave it");
  assert.deepEqual(await lent(b), both, "and withdraws nothing");
  await a.logs.pull(b.address(), [ws]);
  assert.deepEqual([await lent(a), await serves()], [both, "sk-proj-abcdefgh1234"], "so what was lent stands, and the host that gave them serves it");
  assert.deepEqual(reported(), [report], "it said so once");

  await a.logs.set(trustedHostKey(b.device), true);
  await b.logs.pull(a.address(), [a.person]);
  await b.sessions.own.sync();
  assert.deepEqual(await holds(b), [["ada"], ["Work"]], "trusted from a full device, it syncs");
  await a.logs.set(trustedHostKey(b.device), null);
  await b.logs.pull(a.address(), [a.person]);
  await b.sessions.own.sync();
  assert.deepEqual(await holds(b), [[], []], "untrusted from a full device, it forgets what another host gave it");
  assert.deepEqual(await lent(b), both, "and withdraws nothing");
  await a.logs.pull(b.address(), [ws]);
  assert.deepEqual([await lent(a), await serves()], [both, "sk-proj-abcdefgh1234"], "as the host that gave them still serves what was lent");

  assert.deepEqual(await a.sessions.own.forget(token.id), { removed: true, withdrawn: 1 }, "forgetting the token withdraws it");
  assert.deepEqual(await a.sessions.own.forgetModelKey(key.id), { removed: true, withdrawn: 1 }, "and forgetting the key");
  assert.deepEqual(await lent(a), []);
  assert.deepEqual(reported(), [report]);
});

test("pikibun mesh shares a host with a workspace, lists its sessions and sets a workspace's settings", sessions, async t => {
  const [a, b] = await Promise.all([host(t, "Host", { serves: true }), host(t, "Cy")]);
  const run = async (mesh: Host, ...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", mesh.directory], text => { output += text; });
    return output;
  };
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, b, "member");
  assert.match(await run(a, "sessions", "Team"), new RegExp(`^Host ${a.device} keeps 0 sessions of that workspace\\.\\n$`));
  assert.match(await run(b, "sessions", "Team", "--host", a.device.slice(0, 8)), /keeps 0 sessions of that workspace\.\nIt takes no session from you/);
  assert.equal(await run(a, "offers", "Team"), "Its members offer it no host and no credential. \"pikibun mesh extensions\" lists its extensions, and \"pikibun mesh skills\" its skills and plugins.\n");
  assert.match(await run(a, "share", "Team"), /may now start them on this host/);
  assert.deepEqual(await a.sessions.shared(), [ws]);
  await a.logs.set("name", "Ada");
  assert.ok((await run(a, "offers", "Team")).startsWith(`host ${a.device}\n  offered by Ada, accepted by Ada\n  `));
  assert.match(await run(b, "share", "Team"), /is offered to that workspace\. It takes its members' sessions once an owner or admin accepts the offer/);
  const theirs = await until(async () => (await a.logs.store.workspace(ws))?.offers.find(offer => offer.member === b.person), offer => offer !== undefined, "the owner's host hearing of a member's offer");
  await assert.rejects(run(a, "accept", "Team", "host"), /More than one offer matches/);
  await assert.rejects(run(b, "accept", "Team", theirs!.id), /may not make that change/, "a member accepts nothing");
  assert.ok((await run(a, "disable", "Team", theirs!.id.slice(0, 10))).startsWith(`Disabled host ${b.device}.\n`));
  assert.ok((await run(a, "offers", "Team")).includes(`host ${b.device}\n  offered by ${b.person.slice(0, 8)}, disabled by Ada\n`));
  assert.ok((await run(a, "accept", "Team", theirs!.name)).startsWith(`Accepted host ${b.device}.\n`));
  assert.match(await run(a, "disallow", "Team", theirs!.id), /^Disallowed host /);
  await assert.rejects(run(a, "accept", "Team", "nothing"), /no such offer/);

  assert.equal(await run(a, "repositories", "Team"), "It has no repositories: its sessions start with an empty worktree and clone nothing.\n");
  assert.ok((await run(a, "repository", "Team", "https://github.com/OpenCara/pikibun", "--ref", "main", "--lfs")).startsWith("Added https://github.com/OpenCara/pikibun.git."));
  await assert.rejects(run(a, "repository", "Team", "https://git.example.org/team/app.git", "--provider", "svn"), /A provider is one of/);
  await assert.rejects(run(a, "repository", "Team", "nothing at all"), /isn't a repository's address/);
  assert.ok((await run(a, "repository", "Team", "https://git.example.org/team/app.git")).startsWith("Added https://git.example.org/team/app.git."));
  const listing = await run(a, "repositories", "Team");
  assert.match(listing, /^https:\/\/git\.example\.org\/team\/app\.git\n {2}git\n {2}[0-9a-f]{16}\nhttps:\/\/github\.com\/OpenCara\/pikibun\.git\n {2}github, at main, with Git LFS\n {2}[0-9a-f]{16}\n/, listing);
  await assert.rejects(run(b, "repository", "Team", "https://github.com/a/b"), /may not make that change/, "a member adds no repository");
  assert.ok((await run(a, "repository", "Team", "opencara/pikibun", "--remove")).startsWith("Removed https://github.com/OpenCara/pikibun.git."));
  await assert.rejects(run(a, "repository", "Team", "opencara/pikibun", "--remove"), /no such repository/);
  assert.match(await run(a, "network", "Team"), /its sandboxed sessions reach any public host\.\n$/);
  assert.match(await run(a, "network", "Team", "allowlist", "Docs.Example.org", "--no-registries"), /now reach docs\.example\.org\. Running sessions/);
  assert.match(await run(a, "network", "Team"), /reach docs\.example\.org\.\n$/);
  assert.match(await run(a, "network", "Team", "off"), /now reach nothing\./);
  await assert.rejects(run(a, "network", "Team", "everything"), /open, off, or allowlist/);
  await assert.rejects(run(b, "network", "Team", "open"), /may not make that change/);

  const given = async (token: string, ...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", a.directory], text => { output += text; }, 1_000, () => Promise.resolve(token));
    return output;
  };
  assert.equal(await run(a, "credentials"), "This host keeps no credentials: its sessions read repositories anyone may read, and push nowhere.\n");
  const kept = await given("ghp_from_stdin\n", "credential", "github.com", "--account", "ada", "--repository", "OpenCara/*", "--repository", "ada/notes");
  assert.match(kept, /^Kept a credential for github\.com as ada, for OpenCara\/\*, ada\/notes\.\n {2}[0-9a-f]{16}\nThis host uses it in the sessions it runs for you\./);
  assert.ok(!kept.includes("ghp_from_stdin"), "a command never shows a token");
  const tokenFile = join(a.directory, "token.txt");
  await writeFile(tokenFile, "glpat-from-a-file\n", { mode: 0o600 });
  assert.match(await run(a, "credential", "gitlab.example.org", "--provider", "gitlab", "--token-file", tokenFile), /^Kept a credential for gitlab\.example\.org as gitlab\.example\.org\.\n/);
  await assert.rejects(given("has a space", "credential", "github.com"), /printable characters with no space/);
  await assert.rejects(given("t", "credential", "nowhere"), /is for a host, such as github\.com/);
  await assert.rejects(run(a, "credential", "github.com", "--token-file", join(a.directory, "missing.txt")), /couldn't be read/);
  const credentialList = await run(a, "credentials");
  assert.match(credentialList, /^github\.com, as ada\n {2}github, for OpenCara\/\*, ada\/notes, kept since \S+\n {2}[0-9a-f]{16}\ngitlab\.example\.org, as gitlab\.example\.org\n {2}gitlab, kept since \S+\n {2}[0-9a-f]{16}\n$/, credentialList);
  assert.ok(!/ghp_|glpat/.test(credentialList));
  assert.deepEqual((await a.sessions.credentials.list()).map(item => item.token).sort(), ["ghp_from_stdin", "glpat-from-a-file"], "the running host reads what the command kept");
  const credentialId = /\n {2}([0-9a-f]{16})\n/.exec(kept)![1]!;
  assert.match(await run(a, "lend", "Team", "github.com", "--read-only"), /^This host now uses your credential for github\.com in the sessions it runs for that workspace's members, to clone\. The token stays here\.\n$/);
  assert.ok((await run(a, "offers", "Team")).includes("credential for github.com as ada, to clone, for OpenCara/*, ada/notes\n  offered by Ada, accepted by Ada\n"));
  assert.match(await run(a, "lend", "Team", credentialId.slice(0, 6)), /to clone and to push their sessions' branches\. The token stays here/);
  assert.ok((await run(a, "offers", "Team")).includes("credential for github.com as ada, to clone and push, for OpenCara/*, ada/notes\n  offered by Ada, accepted by Ada\n"));
  assert.ok(!/ghp_/.test(JSON.stringify((await a.logs.store.workspace(ws))!.offers)), "an offer holds no token");
  assert.match(await run(a, "disable", "Team", credentialId.slice(0, 8)), /^Disabled the credential for github\.com as ada\./);
  await assert.rejects(run(a, "lend", "Team", "nowhere.example.org"), /keeps no such credential/);
  assert.match(await run(a, "lend", "Team", "gitlab.example.org", "--withdraw"), /^Withdrew that credential from the workspace/);
  assert.match(await run(a, "credential", credentialId, "--remove"), /^Forgot that credential\. The sessions this host runs use it no more, and the hosts you trust forget it as they hear of it\. Withdrew it from 1 workspace it was lent to\.\n$/);
  assert.ok(!(await run(a, "offers", "Team")).includes("credential for"), "a credential that was forgotten is offered to nobody");
  await assert.rejects(run(a, "credential", credentialId, "--remove"), /keeps no credential with that ID/);
  assert.equal((await a.sessions.credentials.list()).length, 1);
  const id = sessionId();
  await b.sessions.startAt(a.address(), { workspace: ws, session: id, title: "From the command line", model: faux });
  const listed = await run(b, "sessions", ws.slice(0, 8), "--host", a.device);
  assert.ok(listed.includes(`keeps 1 session of that workspace:\n  From the command line\n    ${id}, started `) && listed.includes(`by ${b.person}, on faux/faux-1\nIt takes sessions from you, on faux/faux-1.\n`), listed);
  assert.match(await run(a, "sessions", "Team"), /keeps 1 session of that workspace:\n {2}From the command line\n/);
  await assert.rejects(run(b, "sessions", "Team"), /lists its sessions while it runs/, "a host that serves none says so");
  await assert.rejects(run(b, "sessions", "Team", "--host", "zzzz"), /No host of that workspace's members matches/);
  await assert.rejects(run(b, "sessions", "Team", "--host", "-zzzz"), /No host of that workspace's members matches/, "a key that starts with a dash is a key, not an option");
  await assert.rejects(run(b, "members", "-zzzz"), /No workspace matches "-zzzz"/);
  await assert.rejects(run(b, "sessions", "Team", "--hots", "zzzz"), /Unknown option '--hots'/);
  await assert.rejects(run(b, "share", "Nowhere"), /No workspace matches/);

  assert.match(await run(a, "unshare", "Team"), /from you alone again/);
  assert.deepEqual(await a.sessions.shared(), []);
  await assert.rejects(b.sessions.startAt(a.address(), { workspace: ws, session: sessionId(), title: "Refused", model: faux }), refused(403));
  assert.equal((await b.sessions.actAt(a.address(), id, "view", {})).status, 200, "a session started while the host was shared stays");

  assert.equal(await run(a, "setting", "Team", "tools.group.readers"), "tools.group.readers isn't set.\n");
  assert.match(await run(a, "setting", "Team", "tools.group.readers", JSON.stringify({ name: "Readers", tools: ["read"] })), /^Set tools\.group\.readers\.\n/);
  assert.equal(await run(a, "setting", "Team", "tools.group.readers"), `${JSON.stringify({ name: "Readers", tools: ["read"] })}\n`);
  await assert.rejects(run(a, "setting", "Team", "tools.group.readers", "not json"), /value is JSON/);
  await assert.rejects(run(a, "setting", "Team", "Not.A.Key", "1"), /lowercase words joined by dots/);
  await knows(b, ws, b.person, "member");
  await until(async () => (await b.logs.store.workspace(ws))?.settings["tools.group.readers"], value => value !== undefined, "the setting reaching the member's host");
  await assert.rejects(run(b, "setting", "Team", "tools.group.readers", "null"), /may not make that change/, "a member sets nothing");
  assert.match(await run(a, "setting", "Team", "tools.group.readers", "null"), /^Took tools\.group\.readers away\.\n/);
  assert.match(await run(a, "allowed"), /^Nothing: this host's logs refuse nothing/);
});

test("a host serves the mesh's sessions from a directory of their own", sessions, async t => {
  const dataDir = await temporary(t);
  const seen = Promise.withResolvers<MeshAddress>();
  const connector = createConnector({
    dataDir, allowFaux: true, unsandboxed: true,
    localModels: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
    acquireLease: () => Promise.resolve(() => Promise.resolve()),
    mesh: loopback, onMeshAddress: address => seen.resolve(address),
  });
  void connector.start().catch(() => {});
  t.after(() => connector.stop());
  const address = await seen.promise;
  const mesh = await until(() => Promise.resolve(connector.mesh), found => found !== undefined, "the connector's endpoint");
  assert.equal(mesh!.sessions.serving, true);
  const ws = await mesh!.logs.foundWorkspace("Team");
  const peer = await host(t, "Peer");
  const code = decodeMeshCode(await mesh!.logs.inviteCode(ws, "collaborator"));
  assert.ok(code?.kind === "join");
  await peer.logs.join(code);
  assert.deepEqual(await peer.sessions.listAt(address, ws), { type: "sessions", workspace: ws, sessions: [], creates: false, models: [] });
  await mesh!.sessions.share(ws, true);
  const id = sessionId();
  await peer.sessions.startAt(address, { workspace: ws, session: id, title: "On a connector", model: faux });
  assert.equal((await peer.sessions.actAt(address, id, "submit", { content: "TEST_IDENTITY", requestId: "one" })).status, 200);
  const view = await settled(peer, Object.assign(mesh!, { directory: dataDir }), id, /Deterministic test provider result/);
  assert.equal(view.owner.id, peer.person);
  assert.equal((await stat(join(dataDir, "mesh", "runner", "sessions", id, "binding.json"))).isFile(), true);
  await assert.rejects(stat(join(dataDir, "runner")), /ENOENT/, "a Pikibun server's sessions were elsewhere, and none was made");
});
