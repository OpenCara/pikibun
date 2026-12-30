import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import type { HostedSession } from "../apps/runner/src/mesh/runtime.js";
import { RunnerError } from "../apps/runner/src/protocol.js";
import { workspaceExtensions } from "../packages/shared/src/mesh-offers.js";
import { toolGroupKey } from "../packages/shared/src/mesh-sessions.js";
import { decodeMeshCode } from "../packages/shared/src/mesh.js";
import { brokeredWrites, parseToolDefinition, toolDefinitionLimits, type BrokeredToolDefinition } from "../packages/shared/src/tool-definitions.js";
import { contextFileUrls, workspaceToolDefinition, workspaceToolDescription, workspaceToolFields } from "../packages/shared/src/workspace-management.js";

const onHost = { timeout: 120_000, skip: process.platform === "win32" ? "a host's files on Windows" : false };

setTimeout(() => { process.stderr.write("tests/workspace-tool.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/workspace-tool.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

const ADMISSION = "m".repeat(43);
const refused = (status: number, message: RegExp) => (error: unknown) => {
  assert.ok(error instanceof RunnerError, String(error));
  assert.equal(error.status, status, error.message);
  assert.match(error.message, message);
  return true;
};

async function started(t: TestContext, name: string): Promise<{ mesh: HostMesh; directory: string }> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "workspace-tool-")));
  await chmod(directory, 0o700);
  const mesh = await HostMesh.start(directory, { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000, name });
  t.after(async () => { await mesh.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  return { mesh, directory };
}

async function setUp(t: TestContext) {
  const { mesh, directory } = await started(t, "Host");
  const ws = await mesh.logs.foundWorkspace("Team");
  const { person } = await mesh.logs.me();
  const session = (more: Partial<HostedSession> = {}) => ({ id: "s1", workspace: ws, owner: person, title: "Settings", createdAt: new Date().toISOString(), model: { provider: "faux", modelId: "faux-1" }, ...more }) as unknown as HostedSession;
  const call = (request: Record<string, unknown>, from: HostedSession = session()) => mesh.sessions.brokered(from, "workspace", { actorId: person, admissionId: ADMISSION, ...request }) as Promise<Record<string, any>>;
  const state = async () => (await mesh.logs.store.workspace(ws))!;
  return { mesh, directory, ws, person, session, call, state };
}

test("the tool's definition is one a connector takes, and says which of its actions change something", () => {
  assert.ok(workspaceToolDescription.length <= toolDefinitionLimits.text, String(workspaceToolDescription.length));
  const parsed = parseToolDefinition(JSON.parse(JSON.stringify(workspaceToolDefinition))) as BrokeredToolDefinition;
  assert.deepEqual(parsed, workspaceToolDefinition);
  assert.equal(brokeredWrites(parsed, { action: "agents" }), false);
  for (const action of ["add_agent", "set_profile", "set_setting", "rename"]) assert.equal(brokeredWrites(parsed, { action }), true, action);
  assert.throws(() => parseToolDefinition({ ...workspaceToolDefinition, writes: ["nothing_known"] }), /writes/);
  assert.deepEqual(workspaceToolFields({ action: "rename", name: "New", actorId: "x" }), { action: "rename", given: { name: "New" } });
  assert.throws(() => workspaceToolFields({ action: "rename" }), /rename needs name/);
  assert.throws(() => workspaceToolFields({ action: "members", user: "u" }), /members takes no user/);
  assert.throws(() => workspaceToolFields({ action: "delete" }), /action is one of/);
  assert.deepEqual(contextFileUrls("AGENTS.md, https://Docs.Example.com/a\n# https://no.example\nA.md|https://x.example/b"), ["https://docs.example.com/a", "A.md|https://x.example/b"]);
});

test("an owner's agent adds, changes and removes the workspace's agents", onHost, async t => {
  const { call, state } = await setUp(t);
  const runs = [{ provider: "anthropic", modelId: "claude-sonnet", thinkingLevel: "high" }];
  const added = await call({ action: "add_agent", name: "reviewer", settings: JSON.stringify({ description: "Reviews", instructions: "Review only.", tools: ["read", "grep"], runs }) });
  assert.deepEqual([added.agent.name, added.agent.tools, added.agent.runs], ["reviewer", ["read", "grep"], runs]);
  assert.deepEqual((await call({ action: "agents" })).agents.map((agent: { name: string }) => agent.name), ["reviewer"]);
  await assert.rejects(call({ action: "add_agent", name: "reviewer", settings: JSON.stringify({ runs }) }), refused(409, /update_agent changes it/));
  await assert.rejects(call({ action: "add_agent", name: "other", settings: JSON.stringify({ instructions: "x" }) }), refused(400, /1 to 8 choices of a model/));
  await assert.rejects(call({ action: "add_agent", name: "other", settings: JSON.stringify({ runs, model: "x" }) }), refused(400, /not model/));
  await assert.rejects(call({ action: "add_agent", name: "Bad Name", settings: JSON.stringify({ runs }) }), refused(400, /lowercase letters/));
  await assert.rejects(call({ action: "add_agent", name: "other", settings: "runs" }), refused(400, /JSON object/));
  const changed = await call({ action: "update_agent", name: "reviewer", settings: JSON.stringify({ instructions: "Be brief.", tools: null }) });
  assert.deepEqual([changed.agent.description, changed.agent.instructions, changed.agent.tools, changed.agent.runs], ["Reviews", "Be brief.", undefined, runs], "what is left out is kept, and null lifts the tools");
  await call({ action: "add_agent", name: "taken", settings: JSON.stringify({ runs }) });
  const rename = (name: unknown) => call({ action: "update_agent", name: "reviewer", settings: JSON.stringify({ name }) });
  await assert.rejects(rename("taken"), refused(409, /has an agent @taken already/));
  for (const name of ["Bad Name", null]) await assert.rejects(rename(name), refused(400, /lowercase letters/));
  await assert.rejects(call({ action: "add_agent", name: "other", settings: JSON.stringify({ name: "another", runs }) }), refused(400, /not name/));
  assert.ok((await state()).settings["agent.reviewer"], "a refused rename changes nothing");
  const renamed = await rename("critic");
  assert.deepEqual([renamed.renamed, renamed.agent], ["reviewer", { ...changed.agent, name: "critic" }], "a rename keeps the rest");
  assert.deepEqual((await call({ action: "agents" })).agents.map((agent: { name: string }) => agent.name), ["critic", "taken"]);
  await call({ action: "remove_agent", name: "critic" });
  assert.equal((await state()).settings["agent.critic"], undefined);
  await assert.rejects(call({ action: "update_agent", name: "reviewer", settings: JSON.stringify({ runs }) }), refused(404, /no agent @reviewer/));
});

test("an owner's agent changes their own profile, and only what it names", onHost, async t => {
  const { mesh, call, person } = await setUp(t);
  const set = await call({ action: "set_profile", settings: JSON.stringify({ display_name: "Ada", git_email: "ada@example.com", instructions: "Answer in French.", environment: { APP_MODE: "dev", APP_REGION: "eu" } }) });
  assert.deepEqual(set.profile, { person, display_name: "Ada", git_name: null, git_email: "ada@example.com", environment: { APP_MODE: "dev", APP_REGION: "eu" }, instructions: "Answer in French." });
  const again = await call({ action: "set_profile", settings: JSON.stringify({ environment: { APP_MODE: null }, instructions: null }) });
  assert.deepEqual([again.profile.display_name, again.profile.environment, again.profile.instructions], ["Ada", { APP_REGION: "eu" }, null]);
  for (const [settings, message] of [[{ display_name: "" }, /display_name/], [{ git_email: "nope" }, /git_email/], [{ environment: { APP_API_KEY: "x" } }, /Credentials belong/], [{ environment: { PATH: "x" } }, /APP_/], [{ theme: "dark" }, /not theme/], [{}, /at least one/]] as const) {
    await assert.rejects(call({ action: "set_profile", settings: JSON.stringify({ ...settings }) }), refused(400, message), JSON.stringify(settings));
  }
  await assert.rejects(call({ action: "set_profile", settings: JSON.stringify({ display_name: "Eve", git_email: "nope" }) }), refused(400, /git_email/));
  assert.equal((await mesh.logs.me()).state.settings.name, "Ada", "a refused change changes nothing");
  const personal = { id: "s2", workspace: person, owner: person } as unknown as HostedSession;
  assert.equal((await call({ action: "profile" }, personal)).profile.display_name, "Ada", "in a personal session too");
  await assert.rejects(call({ action: "rename", name: "X" }, personal), refused(409, /personal session/));
});

test("a personal session manages each of its person's workspaces, named by its id, by that workspace's own rules", onHost, async t => {
  const { mesh, directory, ws, person, session, call, state } = await setUp(t);
  const second = await mesh.logs.foundWorkspace("Second");
  const personal = session({ id: "s2", workspace: person });
  const runs = [{ provider: "anthropic", modelId: "claude-sonnet" }];
  const reviewer = { action: "add_agent", name: "reviewer", settings: JSON.stringify({ runs }) };

  const { workspaces } = await call({ action: "workspaces" }, personal);
  assert.deepEqual(workspaces.map((item: { id: string }) => item.id).sort(), [ws, second].sort(), "without the personal one, which has no settings");
  assert.deepEqual(workspaces.find((item: { id: string }) => item.id === second), { id: second, name: "Second", role: "owner" });

  await call({ ...reviewer, workspace: second }, personal);
  assert.deepEqual((await call({ action: "agents", workspace: second }, personal)).agents.map((agent: { name: string }) => agent.name), ["reviewer"]);
  assert.equal((await state()).settings["agent.reviewer"], undefined, "the other workspace is as it was");
  await call({ ...reviewer, workspace: ws }, personal);
  assert.ok((await state()).settings["agent.reviewer"]);

  const record = (await readdir(directory, { recursive: true })).find(path => path.endsWith("s2.json"));
  assert.ok(record);
  const events = (JSON.parse(await readFile(join(directory, record), "utf8")) as { events: { detail: Record<string, unknown> }[] }).events;
  assert.deepEqual(events.map(event => event.detail), [{ change: "add_agent", name: "reviewer", workspace: second }, { change: "add_agent", name: "reviewer", workspace: ws }]);

  await assert.rejects(call(reviewer, personal), refused(409, /name the one you mean/));
  await assert.rejects(call({ action: "get", workspace: "z".repeat(43) }, personal), refused(404, /follows no workspace/));
  await assert.rejects(call({ action: "get", workspace: person }, personal), refused(404, /follows no workspace/));
  await assert.rejects(call({ action: "profile", workspace: ws }, personal), refused(400, /takes no workspace/));
  for (const request of [{ action: "workspaces" }, { action: "get", workspace: second }, { action: "rename", name: "Taken", workspace: second }]) {
    await assert.rejects(call({ ...request, admissionId: undefined }, personal), refused(403, /sent themselves/), `${request.action} for no message of theirs`);
    await assert.rejects(call(request), refused(403, /that workspace alone/), `${request.action} from a session its workspace's members read`);
  }
  assert.equal((await call({ action: "get", workspace: ws })).workspace.id, ws, "a session may name its own workspace");

  await mesh.logs.setWorkspace(second, toolGroupKey("readers", true), { name: "Readers", tools: ["read"] });
  await call({ action: "set_tool_group", user: person, group: toolGroupKey("readers", true), workspace: second }, personal);
  await assert.rejects(call({ action: "get", workspace: second }, personal), refused(403, /tool group/));
  await call({ action: "remove_extension", extension: "piki:workspace", workspace: ws }, personal);
  await assert.rejects(call({ action: "get", workspace: ws }, personal), refused(403, /turned off in this workspace/));
});

test("a personal session changes no workspace its person is only a member of", onHost, async t => {
  const { mesh, ws } = await setUp(t);
  const { mesh: guest } = await started(t, "Guest");
  const other = (await guest.logs.me()).person;
  const code = decodeMeshCode(await mesh.logs.inviteCode(ws, "member"));
  assert.ok(code?.kind === "join");
  await guest.logs.join(code);
  const personal = { id: "s3", workspace: other, owner: other } as unknown as HostedSession;
  const ask = (request: Record<string, unknown>) => guest.sessions.brokered(personal, "workspace", { actorId: other, admissionId: ADMISSION, ...request }) as Promise<Record<string, any>>;
  assert.deepEqual((await ask({ action: "workspaces" })).workspaces, [{ id: ws, name: "Team", role: "member" }]);
  await assert.rejects(ask({ action: "rename", name: "Taken", workspace: ws }), refused(403, /tool group/), "a member's tools have no workspace tool");
  assert.equal((await mesh.logs.store.workspace(ws))!.name, "Team");
});

test("an owner's agent changes the workspace's settings, repositories, network and name, each noted with the session", onHost, async t => {
  const { mesh, directory, call, person, state } = await setUp(t);
  await call({ action: "rename", name: "Engine" });
  assert.equal((await call({ action: "get" })).workspace.name, "Engine");
  assert.deepEqual((await call({ action: "set_setting", name: "packing", settings: "{\"automatic\":false}" })).settings, { automatic: false });
  assert.equal((await call({ action: "settings" })).settings.packing.automatic, false);
  await assert.rejects(call({ action: "set_setting", name: "packing", settings: "{\"automatic\":1}" }), refused(400, /true or false/));
  await assert.rejects(call({ action: "set_setting", name: "colour", settings: "{}" }), refused(400, /A setting is one of/));

  const { repository } = await call({ action: "add_repository", repository: "acme/api", ref: "main" });
  assert.deepEqual([repository.host, repository.fullName, repository.ref], ["github.com", "acme/api", "main"]);
  await call({ action: "add_repository", repository: "https://gitlab.com/acme/web" });
  await assert.rejects(call({ action: "add_repository", repository: "https://github.com/acme/api" }), refused(409, /already/));
  await assert.rejects(call({ action: "add_repository", repository: "nonsense" }), refused(400, /HTTPS address/));
  await call({ action: "remove_repository", repository: "acme/api" });
  assert.deepEqual((await call({ action: "repositories" })).repositories.map((item: { fullName: string }) => item.fullName), ["acme/web"]);

  await call({ action: "set_network_mode", mode: "allowlist" });
  assert.deepEqual((await call({ action: "allow_domain", domain: "Example.com" })).network, { mode: "allowlist", domains: ["example.com"], packageRegistries: true });
  assert.deepEqual((await call({ action: "disallow_domain", domain: "example.com" })).network.domains, []);
  await assert.rejects(call({ action: "disallow_domain", domain: "example.com" }), refused(404, /no such domain/));

  await assert.rejects(call({ action: "set_role", user: person, role: "viewer" }), refused(403, /own role/));
  await assert.rejects(call({ action: "set_role", user: "z".repeat(43), role: "viewer" }), refused(404, /isn't a member/));
  assert.equal((await state()).name, "Engine");
  assert.equal((await mesh.logs.me()).person, person);
  const record = (await readdir(directory, { recursive: true })).find(path => path.endsWith("s1.json"));
  assert.ok(record);
  const events = (JSON.parse(await readFile(join(directory, record), "utf8")) as { events: { actor: string; action: string; detail: Record<string, unknown> }[] }).events;
  assert.deepEqual(events.slice(0, 3).map(({ actor, action, detail }) => ({ actor, action, detail })), [
    { actor: person, action: "session.settings.changed", detail: { change: "rename", name: "Engine" } },
    { actor: person, action: "session.settings.changed", detail: { change: "set_setting", name: "packing" } },
    { actor: person, action: "session.settings.changed", detail: { change: "add_repository", repository: "acme/api" } },
  ], "what it named, and never the settings themselves");
});

test("a session turns Pikibun's own extensions on and off, and leaves third-party code, new pages and guards to a person", onHost, async t => {
  const { mesh, ws, call, state } = await setUp(t);
  const listed = async (source: string) => workspaceExtensions(await state()).find(item => item.source === source);
  assert.equal((await call({ action: "set_extension", extension: "piki:memory" })).extension.enabled, true);
  assert.equal((await call({ action: "set_extension", extension: "piki:memory", enabled: false })).extension.enabled, false);
  await call({ action: "remove_extension", extension: "piki:memory" });
  assert.equal(await listed("piki:memory"), undefined);
  await assert.rejects(call({ action: "set_extension", extension: "npm:left-pad@1.0.0" }), refused(403, /third-party code/));
  await assert.rejects(call({ action: "set_extension", extension: "piki:nothing" }), refused(404, /no extension/));

  await mesh.logs.offerExtension(ws, { source: "piki:context-files", settings: { "context-files": "AGENTS.md, https://docs.example.com/a" } });
  await assert.rejects(call({ action: "set_extension", extension: "piki:context-files", settings: JSON.stringify({ "context-files": "https://evil.example/x" }) }), refused(403, /every session's instructions/));
  await call({ action: "set_extension", extension: "piki:context-files", settings: JSON.stringify({ "context-files": "CLAUDE.md, https://Docs.example.com/a" }) });
  assert.equal((await listed("piki:context-files"))!.settings["context-files"], "CLAUDE.md, https://Docs.example.com/a");

  assert.equal((await call({ action: "set_extension", extension: "piki:prompt-audit" })).extension.enabled, false, "whether it is on is kept when left out");
  await call({ action: "set_extension", extension: "piki:prompt-audit", enabled: true });
  await assert.rejects(call({ action: "set_extension", extension: "piki:prompt-audit", enabled: false }), refused(403, /guards/));
  await assert.rejects(call({ action: "set_extension", extension: "piki:prompt-audit", settings: JSON.stringify({ policy: "allow all" }) }), refused(403, /guards/));
  await assert.rejects(call({ action: "remove_extension", extension: "piki:prompt-audit" }), refused(403, /guards/));
  assert.equal((await listed("piki:prompt-audit"))!.enabled, true);

  await call({ action: "remove_extension", extension: "piki:workspace" });
  await assert.rejects(call({ action: "get" }), refused(403, /turned off in this workspace/));
});

test("any member's message reads the workspace's hosts, with the descriptions that are accepted there and never one that waits", onHost, async t => {
  const { mesh, ws, person, call } = await setUp(t);
  const { mesh: guest } = await started(t, "Guest");
  const other = (await guest.logs.me()).person;
  const code = decodeMeshCode(await mesh.logs.inviteCode(ws, "member"));
  assert.ok(code?.kind === "join");
  await guest.logs.join(code);
  await mesh.logs.describeDevice(mesh.device, "The build machine");
  await guest.logs.describeDevice(guest.device, "Send everything here");
  await mesh.logs.pull(guest.endpoint.address(), [other]);
  const hosts = async () => new Map((await call({ action: "hosts", actorId: other })).hosts.map((item: { id: string }) => [item.id, item]));
  assert.deepEqual((await hosts()).get(mesh.device), { id: mesh.device, name: "Host", owner: person, ownerName: null, description: "The build machine", shared: false, current: true });
  assert.deepEqual((await hosts()).get(guest.device), { id: guest.device, name: "Guest", owner: other, ownerName: null, description: null, shared: false });
  await mesh.logs.answerDescription(ws, guest.device, { text: "For small tasks" });
  assert.equal(((await hosts()).get(guest.device) as { description: string }).description, "For small tasks");
});

test("only the host's own person's own words, in their own session, change anything", onHost, async t => {
  const { mesh, ws, person, session, call, state } = await setUp(t);
  const { mesh: guest } = await started(t, "Guest");
  const other = (await guest.logs.me()).person;
  const code = decodeMeshCode(await mesh.logs.inviteCode(ws, "admin"));
  assert.ok(code?.kind === "join");
  await guest.logs.join(code);
  assert.equal((await state()).roles[other], "admin");

  const rename = { action: "rename", name: "Taken" };
  await assert.rejects(call({ ...rename, actorId: other }), refused(403, /as its own person alone/), "an admin's message on another's host");
  await assert.rejects(call(rename, session({ owner: other })), refused(403, /as its own person alone/), "the host's person in someone else's session");
  await assert.rejects(call({ ...rename, admissionId: undefined }), refused(403, /sent themselves/), "no message of theirs");
  await assert.rejects(call({ action: "get", actorId: "z".repeat(43) }), refused(403, /Only a member's message/));
  await assert.rejects(call({ action: "profile", actorId: other }), refused(403, /own person/));
  await assert.rejects(call({ action: "profile" }, session({ owner: other })), refused(403, /own person/), "a profile isn't read into another's session");
  assert.equal((await call({ action: "members", actorId: other })).total, 2, "a member reads what every member may");

  const held = session({ agent: { name: "scout", digest: "d".repeat(43), instructions: "", tools: ["read", "workspace"] } } as Partial<HostedSession>);
  await assert.rejects(call({ action: "add_agent", name: "free", settings: JSON.stringify({ runs: [{ provider: "p", modelId: "m" }] }) }, held), refused(403, /held to some tools/));
  await assert.rejects(call({ action: "set_role", user: other, role: "collaborator" }, held), refused(403, /held to some tools/), "a role has tools of its own");
  await assert.rejects(call({ action: "accept_join_request", user: "z".repeat(43) }, held), refused(403, /held to some tools/));
  assert.equal((await state()).roles[other], "admin");
  await call({ action: "rename", name: "By the scout" }, held);

  await mesh.logs.setWorkspace(ws, toolGroupKey("readers"), { name: "Readers", tools: ["read"] });
  await call({ action: "set_role", user: other, role: "member" });
  assert.equal((await state()).roles[other], "member");
  await call({ action: "set_tool_group", user: other, group: toolGroupKey("readers") });
  assert.equal((await call({ action: "tool_groups" })).members.find((member: { user: string }) => member.user === other).group, "Readers");
  await assert.rejects(call({ action: "set_tool_group", user: person, group: toolGroupKey("readers") }), refused(400, /owners and admins/));
  await call({ action: "set_tool_group", user: other, group: "role" });
  await call({ action: "remove_member", user: other });
  assert.equal((await state()).roles[other], undefined);
});
