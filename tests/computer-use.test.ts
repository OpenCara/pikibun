import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { computerAnswer, computerDriver, runComputer, runsInWsl } from "../apps/runner/src/computer-driver.js";
import { RunnerService } from "../apps/runner/src/server.js";
import type { RunnerSession } from "../apps/runner/src/session.js";
import { computerEnvironment } from "../apps/runner/src/session/tools/computer.js";
import { computerRequest, computerUnavailableText } from "../packages/shared/src/computer.js";
import { sha256 } from "../packages/shared/src/crypto.js";
import type { WorkspaceExtensionsAnswer } from "../packages/shared/src/host-extensions.js";
import { roleTools } from "../packages/shared/src/tool-groups.js";
import { toolNames, type AuthorizationRequest, type RunnerAction, type RunnerBinding, type RunnerTicket } from "../packages/shared/src/types.js";

const HOST = "host-1";
const windows = process.platform === "win32";
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function directory(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-computer-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function executable(path: string, start = "\x7fELF"): Promise<string> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${start} a program`, { mode: 0o755 });
  await chmod(path, 0o755);
  return path;
}

async function fakeDesktop(root: string): Promise<string> {
  const path = join(root, "fake-agent-desktop");
  await writeFile(path, `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(root, "calls.jsonl"))}, JSON.stringify({ args, secret: process.env.PIKIBUN_TEST_SECRET ?? null }) + "\\n");
const command = args.find(arg => !arg.startsWith("--"));
const say = (value, code = 0) => { process.stdout.write(JSON.stringify({ version: "2.7", command, ...value })); process.exitCode = code; };
if (command === "screenshot") say({ ok: true, data: { format: "png", width: 1, height: 1, data: "${PIXEL}" } });
else if (command === "click") say({ ok: false, error: { code: "STALE_REF", disposition: { retry: "safe" } } }, 1);
else if (command === "wait") setTimeout(() => {}, 60_000);
else say({ ok: true, data: [{ id: "w-1", title: "Notes" }] });
`, { mode: 0o755 });
  return path;
}

const calls = async (root: string) => (await readFile(join(root, "calls.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(line => JSON.parse(line) as { args: string[]; secret: string | null });

test("a computer call takes agent-desktop's commands and arguments, but none that write files, keep a session or go headed unasked", () => {
  assert.deepEqual(computerRequest({ command: "snapshot", args: ["--window-id", "w-1", "-i"] }), { command: "snapshot", args: ["--window-id", "w-1", "-i"], headed: false });
  assert.deepEqual(computerRequest({ command: "list-apps", headed: true }), { command: "list-apps", args: [], headed: true });
  for (const command of ["mcp", "batch", "sandbox", "session", "trace", "clipboard-get", "list-notifications", "key-down", "--headed", undefined]) {
    assert.throws(() => computerRequest({ command }), /command is one of/, String(command));
  }
  for (const option of ["--headed", "--session=s1", "--trace", "--debug", "--screenshot", "--stdin"]) {
    assert.throws(() => computerRequest({ command: "click", args: ["@s1:e1", option] }), /isn't taken/, option);
  }
  assert.deepEqual(computerRequest({ command: "type", args: ["@s1:e1", "--", "--headed"] }).args, ["@s1:e1", "--", "--headed"], "text after -- is text");
  assert.deepEqual(computerRequest({ command: "screenshot", args: ["--window-id", "w-1"] }).args, ["--window-id", "w-1"]);
  assert.deepEqual(computerRequest({ command: "screenshot", args: ["--screen=0"] }).args, ["--screen=0"]);
  assert.deepEqual(computerRequest({ command: "screenshot", args: ["--help"] }).args, ["--help"]);
  for (const args of [["/tmp/x.png"], ["--help", "/tmp/x.png"], ["--app", "Notes", "/tmp/x.png"], ["--", "/tmp/x.png"], ["--screen=0", "x.png"]]) {
    assert.throws(() => computerRequest({ command: "screenshot", args }), /never a file/, args.join(" "));
  }
  assert.throws(() => computerRequest({ command: "press", args: ["a\0b"] }), /args is a list/);
  assert.throws(() => computerRequest({ command: "press", args: "ctrl+s" }), /args is a list/);
});

test("agent-desktop's own program is found in npm's package behind its launcher, or as a program of its own, never the launcher script", { skip: windows && "looks through POSIX paths" }, async t => {
  const root = await directory(t);
  const lookup = { platform: "darwin" as const, arch: "arm64", home: join(root, "home"), execPath: join(root, "node", "bin", "node"), env: { PATH: `${join(root, "bin")}:relative` } };
  assert.equal(computerDriver({ ...lookup, env: { PATH: join(root, "nothing"), PIKIBUN_AGENT_DESKTOP: join(root, "absent") } }), undefined);
  const packaged = join(root, "lib", "node_modules", "agent-desktop", "bin");
  await executable(join(packaged, "agent-desktop"), "#!/usr/bin/env node");
  await mkdir(join(root, "bin"), { recursive: true });
  await symlink(join(packaged, "agent-desktop"), join(root, "bin", "agent-desktop"));
  const named = await executable(join(root, "named"));
  assert.deepEqual(computerDriver({ ...lookup, env: { PIKIBUN_AGENT_DESKTOP: named } }), { executable: named });
  const mac = await executable(join(packaged, "agent-desktop-darwin-arm64"));
  assert.deepEqual(computerDriver(lookup), { executable: mac });
  const linux = await executable(join(packaged, "agent-desktop-linux-x64"));
  assert.deepEqual(computerDriver({ ...lookup, platform: "linux", arch: "x64", wsl: false }), { executable: linux });
  assert.deepEqual(computerDriver({ ...lookup, platform: "linux", arch: "x64", wsl: true }), { executable: linux }, "in WSL without the Windows program, the Linux one");
  const exe = await executable(join(packaged, "agent-desktop-win32-x64.exe"), "MZ");
  assert.deepEqual(computerDriver({ ...lookup, platform: "linux", arch: "x64", wsl: true }), { executable: exe }, "in WSL, the Windows program: the person's desktop is Windows'");
  await rm(join(root, "bin", "agent-desktop"));
  const brewed = await executable(join(root, "bin", "agent-desktop"));
  assert.deepEqual(computerDriver(lookup), { executable: brewed });
  await rm(brewed);
  await mkdir(join(root, "node", "bin"), { recursive: true });
  await symlink(join(packaged, "agent-desktop"), join(root, "node", "bin", "agent-desktop"));
  assert.deepEqual(computerDriver(lookup), { executable: mac }, "beside the connector's Node.js, which an app-started connector's PATH leaves out");
  assert.equal(runsInWsl("linux", "6.6.87.2-microsoft-standard-WSL2"), true);
  assert.equal(runsInWsl("linux", "6.12.0-arch1"), false);
  assert.equal(runsInWsl("darwin", "microsoft"), false);
});

test("an answer keeps agent-desktop's envelope, with a screenshot's bytes apart from its text", () => {
  const shot = computerAnswer(JSON.stringify({ version: "2.7", ok: true, command: "screenshot", data: { width: 1, data: PIXEL } }), 0);
  assert.equal(shot.text, `{"ok":true,"command":"screenshot","data":{"width":1}}`);
  assert.deepEqual(shot.image, Buffer.from(PIXEL, "base64"));
  assert.deepEqual(computerAnswer(`{"version":"2.7","ok":false,"command":"click","error":{"code":"STALE_REF"}}`, 1), { ok: false, text: `{"ok":false,"command":"click","error":{"code":"STALE_REF"}}` });
  assert.deepEqual(computerAnswer("Usage: agent-desktop click", 0), { ok: false, text: "Usage: agent-desktop click" });
  assert.deepEqual(computerAnswer("Usage: agent-desktop click", 0, true), { ok: true, text: "Usage: agent-desktop click" }, "help is text, and no failure");
  assert.equal(computerAnswer("Usage: agent-desktop click", 2, true).ok, false);
  assert.match(computerAnswer("", 3).text, /exit code 3/);
});

test("a call that is stopped or takes too long ends agent-desktop, and apps it starts never get the connector's own environment", { skip: windows && "the stand-in is a script" }, async t => {
  const root = await directory(t);
  const driver = { executable: await fakeDesktop(root) };
  const request = computerRequest({ command: "wait", args: ["60000"] });
  await assert.rejects(runComputer(driver, request, { cwd: root, env: {}, seconds: 1 }), /took longer than 1 seconds/);
  const stop = new AbortController();
  const waiting = runComputer(driver, request, { cwd: root, env: {}, seconds: 60, signal: stop.signal });
  setTimeout(() => stop.abort(), 200);
  await assert.rejects(waiting, /was stopped/);
  await assert.rejects(runComputer({ executable: join(root, "absent") }, request, { cwd: root, env: {}, seconds: 5 }), /couldn't run/);
  assert.deepEqual(computerEnvironment({ PATH: "/bin", DISPLAY: ":0", PIKIBUN_TOKEN: "x", OWN_SECRET: "y" }, ["own_secret"]), { PATH: "/bin", DISPLAY: ":0" });
});

function binding(id: string, owner = "test:alice"): RunnerBinding {
  return {
    session: { id, workspaceId: "workspace", ownerId: owner, agentVersionId: "version-1", title: "Desktop", policyVersion: 1, status: "ready", createdAt: "2026-01-01T00:00:00Z",
      repositories: [], connectorId: HOST, connectorOwnerId: "test:alice" },
    owner: { id: owner, githubId: null, githubLogin: "alice", displayName: "Alice", gitName: "Alice Owner", gitEmail: "alice@example.test", env: {}, githubConnected: false },
    agent: { id: "version-1", agentId: "agent", authorId: owner, workspaceId: "workspace", version: 1, name: "Agent", description: "", instructions: "Use tools.", tools: [...toolNames], modelId: "model-1", createdAt: "2026-01-01T00:00:00Z" },
    model: { id: "model-1", workspaceId: "workspace", name: "Model", provider: "faux", modelId: "faux-1", connectorId: HOST, connectorOwnerId: "test:alice" },
  };
}

async function ticket(id: string, action: RunnerAction, actorId = "test:alice", ownerId = "test:alice"): Promise<RunnerTicket> {
  const now = Math.floor(Date.now() / 1000);
  return { aud: "runner", sessionId: id, actorId, ownerId, action, policyVersion: 1, iat: now, exp: now + 60, jti: randomUUID(), bodyHash: await sha256(""), connectorId: HOST };
}

async function idle(session: RunnerSession): Promise<void> {
  for (let count = 0; count < 1500; count++) {
    if (!(await session.view()).busy) return;
    await delay(20);
  }
  assert.fail("runner did not settle");
}

test("the computer tool is off until the workspace adds it, then runs agent-desktop for the host's owner alone, in a session on the host, and never in Read-only",
  { skip: windows && "the stand-in is a script", timeout: 120_000 }, async t => {
  const root = await directory(t);
  const driver = { executable: await fakeDesktop(root) };
  process.env.PIKIBUN_TEST_SECRET = "the connector's";
  t.after(() => { delete process.env.PIKIBUN_TEST_SECRET; });
  const faux = fauxProvider({ models: [{ id: "faux-1", input: ["text", "image"] }] });
  const contexts: string[] = [];
  const use = (args: Record<string, unknown>) => [((context: never) => { contexts.push(JSON.stringify(context)); return fauxAssistantMessage([fauxToolCall("computer", args as never)], { stopReason: "toolUse" }); }) as never,
    ((context: never) => { contexts.push(JSON.stringify(context)); return fauxAssistantMessage("Done."); }) as never];
  const models = createModels();
  models.setProvider(faux.provider);
  let answer: WorkspaceExtensionsAnswer = { extensions: [], automaticTools: false };
  let installed = true;
  const service = new RunnerService({
    dataDir: join(root, "data"), sharedSecret: "runner-computer-secret-not-a-production-secret", controlPlaneUrl: "http://127.0.0.1:8787", allowFaux: true, unsandboxed: true, connectorId: HOST,
    authorize: async (input: AuthorizationRequest) => ({ allowed: true, ownerId: input.ownerId, policyVersion: 1, hostCommands: true }) as never,
    resolveModels: async model => ({ models, provider: model.provider, modelId: model.modelId }),
    extensions: { installed: () => [], workspace: async () => answer }, computer: () => installed ? driver : undefined,
  });
  await service.initialize();
  t.after(() => service.close());
  const id = "computer-session";
  const session = await service.provision(binding(id), await ticket(id, "create"));
  const send = async (requestId: string, args: Record<string, unknown>, options: Record<string, unknown> = {}, actor = "test:alice") => {
    faux.setResponses(use(args));
    contexts.length = 0;
    await session.submit(await ticket(id, "submit", actor), { content: "Use the desktop.", requestId, admissionId: await sha256(`computer ${requestId}`), ...options }, "write");
    await idle(session);
    return contexts.at(-1) ?? "";
  };

  assert.match(await send("off", { command: "list-windows" }), /Tool computer is not available/);
  assert.deepEqual(await calls(root), []);

  answer = { extensions: [{ source: "piki:computer", enabled: true, tools: "automatic", settings: {} }], automaticTools: true };
  assert.match(await send("windows", { command: "list-windows" }), /Notes/);
  assert.match(contexts[0]!, /To use an app on the desktop of this host/);
  assert.deepEqual(await calls(root), [{ args: ["list-windows"], secret: null }], "without the connector's environment");
  assert.deepEqual((await session.view()).approvals, [], "the host's owner is asked nothing");

  const shot = await send("shot", { command: "screenshot", args: ["--window-id", "w-1"] });
  assert.match(shot, /"type":"image"/, "the model sees the screenshot");
  assert.match(await send("stale", { command: "click", args: ["@s1:e1"], headed: true }), /STALE_REF/);
  assert.deepEqual((await calls(root)).slice(1).map(call => call.args), [["screenshot", "--window-id", "w-1"], ["--headed", "click", "@s1:e1"]]);

  const ran = (await calls(root)).length;
  assert.match(await send("file", { command: "screenshot", args: ["/tmp/x.png"] }), /never a file\. Nothing ran/);
  assert.match(await send("read", { command: "list-windows" }, { options: { access: "read" } }), /Read-only message|not available/);
  assert.match(await send("member", { command: "list-windows" }, {}, "test:bob"), /Only the host's owner controls its desktop/);
  installed = false;
  assert.match(await send("missing", { command: "list-windows" }), /not available|no agent-desktop/);
  assert.match(contexts[0]!, /This session has no computer tool: This host has no agent-desktop/);
  assert.deepEqual((await session.view()).extensions?.unavailable?.filter(item => item.source === "piki:computer"), [{ source: "piki:computer", tools: ["computer"], reason: "missing" }]);
  installed = true;
  assert.equal((await calls(root)).length, ran, "none of these reached the desktop");

  const other = "members-session";
  const members = await service.provision(binding(other, "test:bob"), await ticket(other, "create", "test:bob", "test:bob"));
  assert.deepEqual((await members.view()).extensions?.unavailable?.filter(item => item.source === "piki:computer"), [{ source: "piki:computer", tools: ["computer"], reason: "owner" }]);
});

test("a member's role leaves the computer tool out, and each reason it can't run says what to do", () => {
  assert.ok(roleTools.owner.includes("computer"));
  assert.ok(!roleTools.member.includes("computer") && !roleTools.viewer.includes("computer"));
  assert.match(computerUnavailableText("sandbox"), /On this host/);
  assert.match(computerUnavailableText("missing"), /npm install -g agent-desktop/);
  assert.match(computerUnavailableText("else"), /can't control/);
});
