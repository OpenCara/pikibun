import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { HostMesh, readMeshStatus } from "../apps/runner/src/mesh/host.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { decodeMeshCode, type MeshAddress } from "../packages/shared/src/mesh.js";
import type { SessionView, SubmitInput, SubmitResult } from "../packages/shared/src/types.js";
import { linuxSandboxMissing } from "./helpers/workspaces.js";

const repository = fileURLToPath(new URL("../", import.meta.url));
const cli = join(repository, "packages/cli/src/cli.ts");
const heldText = "Deterministic test provider held for 5000ms.";
const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;

type Exit = { code: number | null; signal: NodeJS.Signals | null; error?: Error };
type HostChild = { process: ChildProcess; exited: Promise<Exit>; output: () => string; ready: Promise<void> };

async function bounded<T>(promise: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds); })]);
  } finally {
    clearTimeout(timer);
  }
}

function launchHost(stateDir: string, home: string): HostChild {
  const child = spawn(process.execPath, ["--import", "tsx", cli, "connect", "--allow-faux", "--state-dir", stateDir, "--relay", "none", "--bind", "127.0.0.1:0"], {
    cwd: repository,
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, TMPDIR: home, LANG: "C.UTF-8", TZ: "UTC", NODE_ENV: "test" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const exited = new Promise<Exit>(resolve => {
    child.once("error", error => resolve({ code: null, signal: null, error }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const ready = new Promise<void>((resolve, reject) => {
    const capture = (chunk: Uint8Array) => {
      output = (output + new TextDecoder().decode(chunk)).slice(-64 * 1024);
      if (/^It is a device of person /m.test(output)) resolve();
    };
    child.stdout!.on("data", capture);
    child.stderr!.on("data", capture);
    void exited.then(exit => reject(new Error(`The host exited before it was ready: ${JSON.stringify(exit)}\n${output}`)));
  });
  void ready.catch(() => {});
  return { process: child, exited, ready, output: () => output };
}

async function stopHost(host: HostChild): Promise<void> {
  if (host.process.exitCode !== null || host.process.signalCode !== null || !host.process.pid) return;
  host.process.kill("SIGTERM");
  try {
    await bounded(host.exited, 15_000, "The host did not stop when told to");
  } catch {
    host.process.kill("SIGKILL");
    await bounded(host.exited, 5000, "The host did not exit after SIGKILL");
  }
}

async function run(directory: string, ...args: string[]): Promise<string> {
  let output = "";
  await meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 20_000);
  return output;
}

async function device(t: TestContext, name: string): Promise<HostMesh> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-crash-device-")));
  await chmod(directory, 0o700);
  const mesh = await HostMesh.start(directory, { ...loopback, name });
  t.after(async () => { await mesh.close(); await rm(directory, { recursive: true, force: true }); });
  return mesh;
}

function identityResult(view: SessionView): Record<string, unknown> {
  for (const entry of [...view.entries].reverse()) {
    if (entry.role !== "toolResult") continue;
    try {
      const value: unknown = JSON.parse(entry.text);
      if (value && typeof value === "object" && "ownerId" in value) return value as Record<string, unknown>;
    } catch { }
  }
  assert.fail(`Missing the identity tool's result: ${JSON.stringify(view.entries)}`);
}

test("a host that is killed reopens its session's SQLite, resumes the pending generation, and keeps the owner's and each submission's identity", { timeout: 240_000, skip: linuxSandboxMissing() ?? false }, async t => {
  const temporary = await realpath(await mkdtemp(join(tmpdir(), "host-crash-")));
  const stateDir = join(temporary, "state");
  const children: HostChild[] = [];
  let active: HostChild | undefined;
  let stopped: PromiseSettledResult<unknown>[] = [];
  try {
    const start = async (): Promise<MeshAddress> => {
      const host = launchHost(stateDir, temporary);
      children.push(host);
      active = host;
      await bounded(host.ready, 60_000, `The host took too long to start: ${host.output()}`);
      for (const deadline = Date.now() + 15_000; ;) {
        const status = await readMeshStatus(stateDir);
        if (status && status.pid === host.process.pid) return status.address;
        if (Date.now() > deadline) assert.fail(`The host recorded no address: ${host.output()}`);
        await delay(50);
      }
    };
    let to = await start();
    const ws = /\n {2}([A-Za-z0-9_-]{43})\n/.exec(await run(stateDir, "create", "Team"))![1]!;
    const owner = await device(t, "The session's owner");
    const stranger = await device(t, "Nobody of the workspace");
    const invitation = decodeMeshCode(/^(mesh-join1\.[A-Za-z0-9_-]+)$/m.exec(await run(stateDir, "invite", "Team", "--role", "collaborator"))![1]!);
    assert.ok(invitation?.kind === "join");
    await owner.logs.join(invitation);
    assert.match(await run(stateDir, "share", "Team"), /may now start them on this host/);
    const id = `s${randomBytes(16).toString("hex")}`;
    await owner.sessions.startAt(to, { workspace: ws, session: id, title: "A host's crash", model: { provider: "faux", modelId: "fixture" } });

    const act = async (action: "view" | "submit", body: unknown, from = owner) => from.sessions.actAt(to, id, action, body);
    const view = async (): Promise<SessionView> => {
      const answer = await act("view", {});
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      return (answer.body as { view: SessionView }).view;
    };
    const waitForView = async (description: string, predicate: (value: SessionView) => boolean, timeout = 30_000) => {
      const deadline = Date.now() + timeout;
      let last: SessionView | undefined;
      do {
        t.signal.throwIfAborted();
        assert.ok(active && active.process.exitCode === null && active.process.signalCode === null, `The host exited: ${active?.output()}`);
        try { last = await view(); }
        catch (error) {
          if (!((error as { status?: number }).status! >= 500)) throw error;
          continue;
        }
        if (predicate(last)) return last;
        await delay(40, undefined, { signal: t.signal });
      } while (Date.now() < deadline);
      assert.fail(`${description}; last view=${JSON.stringify(last)}\n${active?.output()}`);
    };
    const submit = async (input: SubmitInput): Promise<SubmitResult> => {
      const answer = await act("submit", input);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      const result = answer.body as SubmitResult;
      assert.ok(result.submissionId && result.conversationId);
      return result;
    };
    const settledWith = (input: SubmitInput) => (value: SessionView) => !value.busy && value.entries.some(entry => entry.role === "user" && entry.text === input.content)
      && value.entries.at(-1)?.role !== "user";
    const assertDedup = async (input: SubmitInput, original: SubmitResult) => {
      const before = await view();
      const duplicate = await submit(input);
      assert.equal(duplicate.submissionId, original.submissionId, "a submission keeps its ID when it is sent again");
      assert.equal(duplicate.conversationId, original.conversationId);
      assert.equal(duplicate.status, "settled", "the host's receipt agrees with the completed submission, and isn't left running");
      const conflict = await act("submit", { ...input, content: `${input.content}\nconflicting-content` });
      assert.equal(conflict.status, 409, "the same request ID with another body is refused after the restart too");
      const after = await view();
      assert.equal(after.busy, false);
      assert.deepEqual(after.entries, before.entries, "neither a retry nor a conflict runs a submission again");
      assert.equal(after.entries.filter(entry => entry.role === "user" && entry.text === input.content).length, 1);
    };

    const outsider = await act("submit", { requestId: "from-nobody", content: "TEST_HOLD 1" }, stranger).then(answer => answer.status, error => (error as { status?: number }).status);
    assert.ok(outsider === 403 || outsider === 404, `someone who is no member of the workspace is refused (${outsider})`);
    assert.equal((await view()).entries.some(entry => entry.text === "TEST_HOLD 1"), false);

    const identityInput = { requestId: randomUUID(), content: "TEST_IDENTITY" };
    const identityReceipt = await submit(identityInput);
    const ownerIdentity = identityResult(await waitForView("the identity run did not settle", settledWith(identityInput)));
    assert.equal(ownerIdentity.ownerId, owner.person);
    assert.equal(ownerIdentity.actingAs, owner.person);
    assert.equal(ownerIdentity.initiatedBy, owner.person);
    assert.equal(ownerIdentity.gitName, "Pikibun member");
    assert.deepEqual(ownerIdentity.env, {});
    assert.match(String(ownerIdentity.home), /^\/sessions\/[^/]+\/home$/);
    assert.match(String(ownerIdentity.worktree), /^\/sessions\/[^/]+\/worktree$/);

    const fileContent = `private owner workspace ${randomUUID()}`;
    const writeInput = { requestId: randomUUID(), content: `TEST_WRITE crash-marker.txt\n${fileContent}` };
    const writeReceipt = await submit(writeInput);
    const baseline = await waitForView("the write did not settle", settledWith(writeInput));
    assert.ok(baseline.entries.some(entry => entry.role === "toolResult" && entry.text === "Successfully wrote to crash-marker.txt"));

    const holdInput = { requestId: randomUUID(), content: "TEST_HOLD 5000" };
    const holdReceipt = await submit(holdInput);
    assert.ok(["queued", "running"].includes(holdReceipt.status), "the receipt may come before the model starts");
    const pending = await waitForView("the held message never reached the session's transcript", value =>
      value.busy && value.entries.some(entry => entry.role === "user" && entry.text === holdInput.content), 5000);
    assert.equal(pending.entries.some(entry => entry.role === "assistant" && entry.text === heldText), false);
    const crashed = active!;
    assert.equal(crashed.process.kill("SIGKILL"), true);
    const crashExit = await bounded(crashed.exited, 5000, "the killed host was not reaped");
    assert.equal(crashExit.signal, "SIGKILL", "a host that stops when asked is no crash");

    const sqlitePath = join(stateDir, "mesh", "runner", "sessions", id, "session.sqlite");
    assert.equal(new TextDecoder().decode((await readFile(sqlitePath)).subarray(0, 16)), "SQLite format 3\0");
    const { DatabaseSync } = await import("node:sqlite");
    const database = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      assert.deepEqual(database.prepare("PRAGMA quick_check").all().map(row => Object.values(row)[0]), ["ok"]);
    } finally {
      database.close();
    }

    to = await start();
    assert.notEqual(active!.process.pid, crashed.process.pid);
    const recovered = await waitForView("the pending generation was not resumed after the host was killed", value =>
      !value.busy && value.entries.some(entry => entry.role === "assistant" && entry.text === heldText), 120_000);
    assert.deepEqual(recovered.owner, baseline.owner);
    assert.equal(recovered.owner.id, owner.person);
    for (const entry of baseline.entries) {
      assert.deepEqual(recovered.entries.find(saved => saved.id === entry.id), entry, "what the transcript held before the crash is there exactly");
    }
    const pendingInput = pending.entries.find(entry => entry.role === "user" && entry.text === holdInput.content)!;
    assert.deepEqual(recovered.entries.find(entry => entry.id === pendingInput.id), pendingInput, "the message that was under way keeps its entry");
    assert.equal(recovered.entries.filter(entry => entry.role === "assistant" && entry.text === heldText).length, 1);
    await assertDedup(holdInput, holdReceipt);
    await assertDedup(identityInput, identityReceipt);
    await assertDedup(writeInput, writeReceipt);

    const readInput = { requestId: randomUUID(), content: "TEST_READ crash-marker.txt" };
    await submit(readInput);
    const readView = await waitForView("the worktree could not be read after the restart", settledWith(readInput));
    assert.ok(readView.entries.some(entry => entry.role === "toolResult" && entry.text.includes(fileContent)), "the sandbox's files outlive the host's process");
    const again = { requestId: randomUUID(), content: "TEST_IDENTITY" };
    await submit(again);
    const finalView = await waitForView("the identity run after the restart did not settle", value => settledWith(again)(value) && value.entries.length > readView.entries.length + 1);
    assert.deepEqual(identityResult(finalView), ownerIdentity, "the owner's identity, HOME and worktree are the ones it had before the crash");
  } catch (error) {
    for (const host of children) t.diagnostic(`Host ${host.process.pid ?? "unspawned"}:\n${host.output()}`);
    throw error;
  } finally {
    stopped = await Promise.allSettled(children.map(stopHost));
    await rm(temporary, { recursive: true, force: true });
  }
  for (const result of stopped) if (result.status === "rejected") throw result.reason;
});
