import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { after, type TestContext } from "node:test";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { RunnerRuntime } from "../apps/runner/src/mesh/runtime.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { sessionBranchName } from "../packages/shared/src/git-push.js";
import { decodeMeshCode, type MeshModel } from "../packages/shared/src/mesh.js";
import { meshRepositoryValue, repositorySettingKey } from "../packages/shared/src/mesh-workspace.js";
import type { SessionView } from "../packages/shared/src/types.js";
import { startGitHttpServer } from "./helpers/git-http.js";
import { linuxSandboxMissing } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };
const missing = linuxSandboxMissing();
const sandboxed = { timeout: 300_000, skip: missing ?? false };

setTimeout(() => { process.stderr.write("tests/mesh-git.test.ts: still running after 600s\n"); process.exit(1); }, 600_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-git.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, serves: boolean, now?: () => number): Promise<Host> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-git-host-")));
  await chmod(directory, 0o700);
  const mesh = await HostMesh.start(directory, {
    ...loopback, syncMs: 3_600_000, name, ...(now ? { now } : {}),
    ...(serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, allowTestShell: true },
      }, authority),
    } : {}),
  });
  t.after(async () => {
    await mesh.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  return Object.assign(mesh, { directory });
}

function git(cwd: string, ...args: string[]): string {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "Up", GIT_AUTHOR_EMAIL: "up@example.test", GIT_COMMITTER_NAME: "Up", GIT_COMMITTER_EMAIL: "up@example.test" } });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr}`);
  return run.stdout.trim();
}

const texts = (view: SessionView): string => view.entries.map(entry => entry.text).join("\n");

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 1200): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

test("a session of the mesh clones its workspace's repository through its host and pushes its own branch, with its host's person's credential", sandboxed, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-git-upstream-")));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const projects = join(directory, "projects");
  const bare = join(projects, "acme", "app.git");
  await mkdir(join(projects, "acme"), { recursive: true });
  const work = join(directory, "work");
  await mkdir(work);
  git(work, "init", "-q", "-b", "main");
  await writeFile(join(work, "README.md"), "The upstream's first line\n");
  git(work, "add", "README.md");
  git(work, "commit", "-q", "-m", "First");
  git(directory, "clone", "-q", "--bare", work, bare);
  git(bare, "config", "http.receivepack", "true");
  const token = "ghp_the_host_persons_token";
  const authorization = `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  const server = await startGitHttpServer(projects, { authorization });
  t.after(() => server.close());
  const real = globalThis.fetch;
  const asked: { path: string; authorized: boolean }[] = [];
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "github.com") return real(input, init);
    asked.push({ path: `${url.pathname}${url.search}`, authorized: new Headers(init?.headers).get("authorization") === authorization });
    return real(`${server.url(url.pathname.slice(1))}${url.search}`, init);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });

  const [a, b, laptop] = await Promise.all([host(t, "Host", true), host(t, "Bo", false), host(t, "The host's person's laptop", false)]);
  const enrolment = decodeMeshCode(await a.logs.enrolCode());
  assert.ok(enrolment?.kind === "enrol");
  assert.equal(await laptop.logs.enrolWith(enrolment), a.person);
  const ws = await a.logs.foundWorkspace("Team");
  const code = decodeMeshCode(await a.logs.inviteCode(ws, "collaborator"));
  assert.ok(code?.kind === "join");
  await b.logs.join(code);
  await until(() => a.logs.members(ws), members => members.some(member => member.person === b.person && member.devices > 0), "the member joining");
  await a.sessions.share(ws, true);
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000aa"), meshRepositoryValue({ provider: "github", host: "github.com", fullName: "acme/app" }));

  const said = async (mesh: Host, session: string, command: string): Promise<string> => {
    const before = (await mesh.sessions.actAt(a.address(), session, "view", {})).body as { view: SessionView };
    const count = before.view.entries.length;
    await mesh.sessions.actAt(a.address(), session, "submit", { content: `TEST_BASH ${command}`, requestId: `r${Date.now()}${Math.random()}` });
    const view = await until(async () => ((await mesh.sessions.actAt(a.address(), session, "view", {})).body as { view: SessionView }).view,
      found => !found.busy && found.entries.length > count + 1, `the answer to ${command.slice(0, 40)}`);
    return texts({ ...view, entries: view.entries.slice(count) });
  };

  await a.sessions.credentials.add({ host: "github.com", token, account: "ada" });
  const theirs = `s${"1".repeat(32)}`;
  await b.sessions.startAt(a.address(), { workspace: ws, session: theirs, title: "A member's", model: faux });
  const refused = await said(b, theirs, "git clone -q https://github.com/acme/app.git app 2>&1; echo cloned=$?");
  assert.match(refused, /cloned=[1-9]/, refused);
  assert.ok(asked.length > 0 && asked.every(item => !item.authorized), "another member's session reads with no credential of the host's person");

  const mine = `s${"2".repeat(32)}`;
  await laptop.sync();
  await until(() => laptop.sessions.startAt(a.address(), { workspace: ws, session: mine, title: "Mine", model: faux }).then(() => true, () => false), started => started, "the host's person's own session starting", 100);
  asked.length = 0;
  const cloned = await said(laptop, mine, "git clone -q https://github.com/acme/app.git app 2>&1; echo cloned=$?; cat app/README.md");
  assert.match(cloned, /cloned=0/, cloned);
  assert.match(cloned, /The upstream's first line/, cloned);
  assert.ok(asked.some(item => item.path.includes("git-upload-pack")) && asked.every(item => item.authorized), "the host reads the repository itself, with its person's credential");
  assert.ok(!cloned.includes(token), "the token never enters the sandbox");

  const branch = sessionBranchName("Mine", mine);
  const pushed = await said(laptop, mine, `cd app && git switch -q -c ${branch} && echo work > work.txt && git add work.txt && git commit -q -m Work && git push -q origin ${branch} 2>&1; echo pushed=$?`);
  assert.match(pushed, /pushed=0/, pushed);
  assert.equal(git(bare, "log", "--format=%s", "-1", branch), "Work", "the session's branch is on the provider");
  const elsewhere = await said(laptop, mine, "cd app && git push origin HEAD:main 2>&1; echo pushed=$?");
  assert.match(elsewhere, /pushed=[1-9]/, elsewhere);
  assert.equal(git(bare, "log", "--format=%s", "-1", "main"), "First", "and no other branch is pushed through the host");
  const kept = await said(laptop, mine, "cd app && git config --get remote.origin.url; env | grep -c ghp_ ; cat .git/config | grep -c ghp_; true");
  assert.ok(!kept.includes(token), kept);

  const credential = (await a.sessions.credentials.list())[0]!;
  const lend = (writes: boolean) => a.logs.lendCredential(ws, { id: credential.id, provider: credential.provider, host: credential.host, account: credential.account, writes }, true);
  assert.deepEqual(await lend(false), { workspace: ws, offered: true, accepted: true });
  asked.length = 0;
  const lent = await said(b, theirs, "rm -rf app; git clone -q https://github.com/acme/app.git app 2>&1; echo cloned=$?; cat app/README.md");
  assert.match(lent, /cloned=0/, lent);
  assert.match(lent, /The upstream's first line/, lent);
  assert.ok(asked.length > 0 && asked.every(item => item.authorized), "a credential lent to the workspace reads for another member's session on the lender's host");
  const theirBranch = sessionBranchName("A member's", theirs);
  const unpushed = await said(b, theirs, `cd app && git switch -q -c ${theirBranch} && echo theirs > theirs.txt && git add theirs.txt && git commit -q -m Theirs && git push -q origin ${theirBranch} 2>&1; echo pushed=$?`);
  assert.match(unpushed, /pushed=[1-9]/, unpushed);
  assert.throws(() => git(bare, "rev-parse", "--verify", theirBranch), "one lent to read pushes nothing");
  await lend(true);
  const theirPush = await said(b, theirs, `cd app && git push -q origin ${theirBranch} 2>&1; echo pushed=$?`);
  assert.match(theirPush, /pushed=0/, theirPush);
  assert.equal(git(bare, "log", "--format=%s", "-1", theirBranch), "Theirs", "and one lent to push pushes the member's session's own branch");
  const others = await said(b, theirs, `cd app && git push origin HEAD:${branch} 2>&1; echo pushed=$?`);
  assert.match(others, /pushed=[1-9]/, others);
  assert.equal(git(bare, "log", "--format=%s", "-1", branch), "Work", "but not another session's");
  const hidden = await said(b, theirs, "cd app && env | grep -c ghp_ ; grep -rc ghp_ .git/config; true");
  assert.ok(!hidden.includes(token), hidden);
});

test("an archived session's files are packed by its owner, or by its host a week later, and unpacked when it is unarchived", sandboxed, async t => {
  let later = 0;
  const [a, laptop] = await Promise.all([host(t, "Host", true, () => Date.now() + later), host(t, "The host's person's laptop", false)]);
  const enrolment = decodeMeshCode(await a.logs.enrolCode());
  assert.ok(enrolment?.kind === "enrol");
  assert.equal(await laptop.logs.enrolWith(enrolment), a.person);
  const ws = await a.logs.foundWorkspace("Alone");
  await until(async () => (await laptop.logs.workspaces()).length, count => count === 1, "the laptop to hold the workspace", 200);
  const to = a.address();
  const id = `s${"7".repeat(32)}`;
  const made = await laptop.sessions.startAt(to, { workspace: ws, session: id, title: "Kept for later", model: faux });
  const said = async (action: Parameters<Host["sessions"]["actAt"]>[2], body?: unknown) => {
    const answer = await laptop.sessions.actAt(to, id, action, body);
    return [answer.status, answer.body] as const;
  };
  const view = async () => (await said("view", {}))[1] as { view: SessionView };
  assert.equal((await said("submit", { content: "TEST_WRITE notes.txt\nkept while packed", requestId: "write" }))[0], 200);
  await until(view, shown => !shown.view.busy && /Deterministic test provider result/.test(texts(shown.view)), "the file to be written");
  const file = async () => said("files", { path: "notes.txt" });
  assert.equal(((await file())[1] as { files: { text?: string } }).files.text, "kept while packed");

  assert.deepEqual(await said("archive", {}), [200, { session: { ...made, archived: true } }]);
  const packed = await said("pack", {});
  assert.deepEqual(packed, [200, { session: { ...made, archived: true, packed: true } }], JSON.stringify(packed));
  assert.deepEqual(await said("pack", {}), packed, "packing twice changes nothing");
  assert.deepEqual((await laptop.sessions.listAt(to, ws)).sessions, [{ ...made, archived: true, packed: true }]);
  const refused = await file();
  assert.ok(refused[0] === 409 && /packed/.test(JSON.stringify(refused[1])), `a packed session's files aren't read: ${JSON.stringify(refused)}`);
  assert.ok(texts((await view()).view).includes("TEST_WRITE notes.txt"), "its conversation still is");

  assert.deepEqual(await said("unarchive", {}), [200, { session: made }]);
  assert.equal(((await until(file, answer => answer[0] === 200, "the files to be unpacked", 300))[1] as { files: { text?: string } }).files.text, "kept while packed");
  assert.equal((await said("submit", { content: "TEST_READ notes.txt", requestId: "read" }))[0], 200);
  await until(view, shown => !shown.view.busy && /Deterministic test provider result:\s+kept while packed/.test(texts(shown.view)), "the session to read its file again");
  const { events } = (await said("activity", {}))[1] as { events: { action: string; detail: Record<string, unknown> }[] };
  assert.deepEqual(events.map(event => event.action).reverse(), ["session.created", "session.archived", "session.packed", "session.unpacked", "session.unarchived"]);
  const counted = events.find(event => event.action === "session.packed")!.detail;
  assert.ok(Number.isSafeInteger(counted.bytes) && (counted.bytes as number) > 0, `what was packed is recorded: ${JSON.stringify(counted)}`);

  await until(view, shown => !shown.view.busy, "the session to be idle");
  assert.equal((await said("archive", {}))[0], 200);
  assert.deepEqual(await a.sessions.packDue(), [], "a session archived just now isn't packed yet");
  later = 6 * 86_400_000;
  assert.deepEqual(await a.sessions.packDue(), [], "nor six days later");
  later = 8 * 86_400_000;
  await a.logs.setSessionSetting(ws, "packing", { automatic: false });
  assert.deepEqual(await a.sessions.packDue(), [], "nor ever, where its workspace's log says its hosts don't");
  await a.logs.setSessionSetting(ws, "packing", { automatic: true });
  assert.deepEqual(await a.sessions.packDue(), [id], "a week after it was archived, its host packs it");
  assert.deepEqual(await a.sessions.packDue(), [], "once");
  assert.deepEqual(await a.sessions.hosted(ws), [{ ...made, archived: true, packed: true }]);
  const last = ((await said("activity", {}))[1] as { events: { action: string; actorId: string; detail: Record<string, unknown> }[] }).events[0]!;
  assert.deepEqual([last.action, last.actorId, last.detail.automatic], ["session.packed", a.person, true], "recorded as its owner's, and as automatic");
});
