import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { gitAuthorization } from "../apps/runner/src/mesh/credentials.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { headLine, RepositoryMemoryReader } from "../apps/runner/src/mesh/repository-memory.js";
import type { HostedSession } from "../apps/runner/src/mesh/runtime.js";
import { RunnerError } from "../apps/runner/src/protocol.js";
import { parseWorkspaceExtensionsAnswer } from "../packages/shared/src/host-extensions.js";
import { meshRepositoryValue, repositorySettingKey } from "../packages/shared/src/mesh-workspace.js";
import { parseWorkspaceMemoryPrompt, workspaceMemoryLimits, workspaceMemoryPrompt, type WorkspaceMemoryPrompt } from "../packages/shared/src/workspace-memory.js";
import { git as hasGit } from "./helpers/workspaces.js";

const withGit = { timeout: 120_000, skip: hasGit ? false : "needs git" };

setTimeout(() => { process.stderr.write("tests/repository-memory.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/repository-memory.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

function git(cwd: string, ...args: string[]): string {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Up", GIT_AUTHOR_EMAIL: "up@example.test", GIT_COMMITTER_NAME: "Up", GIT_COMMITTER_EMAIL: "up@example.test" } });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr}`);
  return run.stdout.trim();
}

async function upstream(t: TestContext): Promise<{ work: string; bare: string; url: string; commit: (files: Record<string, string>, message?: string) => Promise<string> }> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "repository-memory-")));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const work = join(directory, "work");
  const bare = join(directory, "app.git");
  await mkdir(work);
  git(work, "init", "-q", "-b", "main");
  await writeFile(join(work, "README.md"), "The app\n");
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "First");
  git(directory, "clone", "-q", "--bare", work, bare);
  git(bare, "config", "uploadpack.allowFilter", "true");
  git(work, "remote", "add", "origin", bare);
  const commit = async (files: Record<string, string>, message = "Change") => {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(work, path, ".."), { recursive: true });
      await writeFile(join(work, path), text);
    }
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", message);
    git(work, "push", "-q", "origin", "HEAD:main");
    return git(work, "rev-parse", "HEAD");
  };
  return { work, bare, url: new URL(`file://${bare.replaceAll("\\", "/").replace(/^(?=[A-Za-z]:)/, "/")}`).href, commit };
}

test("the branch's commit is read from what the forge lists, a branch before a tag of its name and a tag's peeled commit first", () => {
  const a = "a".repeat(40);
  const b = "b".repeat(40);
  const c = "c".repeat(40);
  assert.deepEqual(headLine(`${a}\tHEAD\n${b}\trefs/heads/main\n`, null), { commit: a, name: "HEAD" });
  assert.deepEqual(headLine(`${a}\trefs/tags/v1\n${b}\trefs/tags/v1^{}\n`, "v1"), { commit: b, name: "refs/tags/v1" });
  assert.deepEqual(headLine(`${a}\trefs/tags/v1\n`, "v1"), { commit: a, name: "refs/tags/v1" });
  assert.deepEqual(headLine(`${a}\trefs/heads/v1\n`, "v1"), { commit: a, name: "refs/heads/v1" });
  assert.deepEqual(headLine(`${a}\trefs/heads/main\n${b}\trefs/tags/main\n${c}\trefs/tags/main^{}\n`, "main"), { commit: a, name: "refs/heads/main" });
  assert.equal(headLine("", "main"), undefined);
  assert.equal(headLine(`not a commit\trefs/heads/main\n`, "main"), undefined);
});

for (const annotated of [false, true]) {
  test(`a branch named is read at the branch, not at ${annotated ? "an annotated" : "a lightweight"} tag of the same name, and not held under the wrong commit`, withGit, async t => {
    const repo = await upstream(t);
    const reviewed = await repo.commit({ ".pikibun/memory.md": "- Reviewed.\n" });
    git(repo.work, "switch", "-q", "-c", "side");
    await writeFile(join(repo.work, ".pikibun/memory.md"), "- Unreviewed.\n");
    git(repo.work, "commit", "-q", "-am", "Unreviewed");
    git(repo.work, "push", "-q", "origin", "side");
    git(repo.work, "tag", ...(annotated ? ["-a", "-m", "Tag"] : []), "main", "side");
    git(repo.work, "push", "-q", "origin", "refs/tags/main");

    const reader = new RepositoryMemoryReader();
    assert.deepEqual(await reader.read({ remote: repo.url, ref: "main", folder: ".pikibun" }), { instructions: "", memory: "- Reviewed.\n", commit: reviewed });
    git(repo.work, "push", "-q", "origin", ":refs/tags/main");
    assert.deepEqual(await reader.read({ remote: repo.url, ref: "main", folder: ".pikibun" }), { instructions: "", memory: "- Reviewed.\n", commit: reviewed }, "once the tag is gone");
  });
}

test("a repository's memory is its folder's instructions.md and memory.md at the branch's commit, read again only once the commit moves", withGit, async t => {
  const repo = await upstream(t);
  const first = await repo.commit({ ".pikibun/instructions.md": "Be brief.\n", ".pikibun/memory.md": "- The gizmo lives in src/gizmo.\n" });
  const reader = new RepositoryMemoryReader();
  const read = await reader.read({ remote: repo.url, ref: null, folder: ".pikibun" });
  assert.deepEqual(read, { instructions: "Be brief.\n", memory: "- The gizmo lives in src/gizmo.\n", commit: first });
  assert.equal(await reader.read({ remote: repo.url, ref: "main", folder: ".pikibun" }).then(again => again.commit), first, "a branch named reads the same commit");
  assert.equal(await reader.read({ remote: repo.url, ref: null, folder: ".pikibun" }), read, "an unchanged commit is not fetched again");

  const second = await repo.commit({ ".pikibun/memory.md": "- The gizmo moved to lib/gizmo.\n" });
  assert.deepEqual(await reader.read({ remote: repo.url, ref: null, folder: ".pikibun" }), { instructions: "Be brief.\n", memory: "- The gizmo moved to lib/gizmo.\n", commit: second });

  assert.deepEqual(await reader.read({ remote: repo.url, ref: null, folder: "elsewhere" }), { instructions: "", memory: "", commit: second }, "missing files are empty");
  await repo.commit({ "memory.md": "At the top\n" });
  assert.equal((await reader.read({ remote: repo.url, ref: null, folder: "" })).memory, "At the top\n", "an empty folder is the repository's top");

  git(repo.work, "tag", "v1", first);
  git(repo.work, "push", "-q", "origin", "v1");
  assert.equal((await reader.read({ remote: repo.url, ref: "v1", folder: ".pikibun" })).memory, "- The gizmo lives in src/gizmo.\n", "a tag reads the commit it names");
  await assert.rejects(reader.read({ remote: repo.url, ref: "nowhere", folder: ".pikibun" }), (error: unknown) => error instanceof RunnerError && error.status === 404 && /no branch or tag nowhere/.test(error.message));
  await assert.rejects(reader.read({ remote: `${repo.url}-missing`, ref: null, folder: ".pikibun" }), (error: unknown) => error instanceof RunnerError && error.status === 502);
});

test("a file longer than the memory holds is cut and says so, and a link, a folder or a file over a megabyte is read as empty", withGit, async t => {
  const repo = await upstream(t);
  await repo.commit({ "m/memory.md": "x".repeat(workspaceMemoryLimits.memoryChars + 500), "m/instructions.md/inside.md": "a folder\n" });
  const reader = new RepositoryMemoryReader();
  const cut = await reader.read({ remote: repo.url, ref: null, folder: "m" });
  assert.equal(cut.memory.length, workspaceMemoryLimits.memoryChars);
  assert.match(cut.memory, /\[Cut at 32000 characters: m\/memory\.md is longer than the workspace's memory holds\. Shorten it\.\]$/);
  assert.equal(cut.instructions, "", "a folder at the file's path is empty");
  assert.ok(parseWorkspaceMemoryPrompt({ instructions: cut.instructions, memory: cut.memory, revision: 0, pendingNotes: 0 }), "what is cut still fits the prompt");

  await repo.commit({ "big/memory.md": "y".repeat(1024 * 1024 + 1) });
  assert.equal((await reader.read({ remote: repo.url, ref: null, folder: "big" })).memory, "");
  if (process.platform !== "win32") {
    await mkdir(join(repo.work, "linked"), { recursive: true });
    await symlink("../README.md", join(repo.work, "linked", "memory.md"));
    await repo.commit({});
    assert.equal((await reader.read({ remote: repo.url, ref: null, folder: "linked" })).memory, "");
  }
});

test("the prompt names the repository, the branch, the files and the commit, and tells the agent a change is a pull request", () => {
  const prompt: WorkspaceMemoryPrompt = { instructions: "Be brief.", memory: "- Use pnpm.", revision: 0, pendingNotes: 0,
    repository: { name: "github.com/acme/app", ref: null, folder: ".pikibun", commit: "c".repeat(40) } };
  assert.deepEqual(parseWorkspaceMemoryPrompt(JSON.parse(JSON.stringify(prompt))), prompt, "it crosses from the host to the session");
  for (const repository of [{ ...prompt.repository, commit: "short" }, { ...prompt.repository, folder: "../x" }, { ...prompt.repository, name: "" }, "github.com/acme/app"]) {
    assert.equal(parseWorkspaceMemoryPrompt({ ...prompt, repository }), undefined, JSON.stringify(repository));
  }
  const text = workspaceMemoryPrompt(prompt, { tool: true, sessions: true });
  assert.match(text, /Workspace instructions, from \.pikibun\/instructions\.md in github\.com\/acme\/app \(its default branch\)/);
  assert.match(text, /Workspace memory, from \.pikibun\/memory\.md in github\.com\/acme\/app \(its default branch, commit cccccccccccc\)/);
  assert.match(text, /edit \.pikibun\/memory\.md in a clone of github\.com\/acme\/app and open a pull request against its default branch/);
  assert.match(text, /Leave its merge to the people who review that repository/);
  assert.match(text, /sessions \{action: "search", query\}/);
  assert.doesNotMatch(text, /revision|notes? wait/);
  const empty = workspaceMemoryPrompt({ ...prompt, instructions: "", memory: "", repository: { ...prompt.repository!, ref: "memory" } }, { tool: true, sessions: false });
  assert.match(empty, /\.pikibun\/memory\.md in github\.com\/acme\/app \(branch memory\) is empty or missing so far/);
  assert.equal(workspaceMemoryPrompt({ ...prompt, instructions: "", memory: "" }, { tool: false, sessions: true }), "", "with no tool and nothing in the files, nothing is said");
});

test("a host gives its sessions the memory a workspace keeps in a repository, and its memory tool only reads it there", { ...withGit, skip: withGit.skip || (process.platform === "win32" ? "a host's files on Windows" : false) }, async t => {
  const repo = await upstream(t);
  const commit = await repo.commit({ ".pikibun/instructions.md": "Be brief.\n", ".pikibun/memory.md": "- Use pnpm.\n" });
  const directory = await realpath(await mkdtemp(join(tmpdir(), "repository-memory-host-")));
  await chmod(directory, 0o700);
  const mesh = await HostMesh.start(directory, { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000, name: "Host" });
  t.after(async () => { await mesh.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const asked: string[] = [];
  mesh.sessions.memoryReader = new RepositoryMemoryReader({ rewrite: remote => { asked.push(remote); return repo.url; } });

  const ws = await mesh.logs.foundWorkspace("Team");
  await mesh.logs.setWorkspace(ws, repositorySettingKey("00000000000000aa"), meshRepositoryValue({ provider: "github", host: "github.com", fullName: "acme/app" }));
  assert.equal((await mesh.sessions.workspace(ws)).memory, undefined, "off until the workspace adds the extension");
  await mesh.logs.offerExtension(ws, { source: "piki:memory" });
  assert.equal((await mesh.sessions.workspace(ws)).memory, undefined, "in the database with no host keeping it, there is none");

  await mesh.logs.setSessionSetting(ws, "memory-store", { repository: "00000000000000aa" });
  assert.deepEqual((await mesh.sessions.workspace(ws)).memory, { instructions: "Be brief.\n", memory: "- Use pnpm.\n", revision: 0, pendingNotes: 0,
    repository: { name: "github.com/acme/app", ref: null, folder: ".pikibun", commit } });
  assert.deepEqual(asked, ["https://github.com/acme/app.git"], "the host reads the workspace's repository at its forge");

  const { person } = await mesh.logs.me();
  const session = { id: "s1", workspace: ws, owner: person, title: "Notes", createdAt: new Date().toISOString(), model: { provider: "faux", modelId: "faux-1" } } as unknown as HostedSession;
  const read = await mesh.sessions.brokered(session, "memory", { action: "read", actorId: person }) as { memory: Record<string, unknown>; pendingNotes: number };
  assert.deepEqual(read.memory, { instructions: "Be brief.\n", memory: "- Use pnpm.\n", repository: "github.com/acme/app", ref: null, commit,
    files: { instructions: ".pikibun/instructions.md", memory: ".pikibun/memory.md" } });
  for (const action of ["note", "update", "resolve", "notes"]) {
    await assert.rejects(mesh.sessions.brokered(session, "memory", { action, actorId: person, text: "x", revision: 0, memory: "x", notes: "n1", status: "accepted" }),
      (error: unknown) => error instanceof RunnerError && error.status === 409 && /keeps its memory in github\.com\/acme\/app .*pull request that edits \.pikibun\/memory\.md/.test(error.message), action);
  }

  await mesh.logs.setWorkspace(ws, repositorySettingKey("00000000000000aa"), null);
  assert.equal((await mesh.sessions.workspace(ws)).memory, undefined, "a repository the workspace no longer has keeps no memory");
  await assert.rejects(mesh.sessions.brokered(session, "memory", { action: "read", actorId: person }), (error: unknown) => error instanceof RunnerError && /a repository it no longer has/.test(error.message));
});

test("what a host's person's unlent credential reads from the memory's repository reaches their own sessions alone, and another member's session gets what a lent one reads", { timeout: 120_000, skip: process.platform === "win32" ? "a host's files on Windows" : false }, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "repository-memory-lent-")));
  await chmod(directory, 0o700);
  const logged: string[] = [];
  const mesh = await HostMesh.start(directory, { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000, name: "Host" }, { log: line => { logged.push(line); } });
  t.after(async () => { await mesh.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const credential = await mesh.sessions.credentials.add({ host: "github.com", token: `ghp_${"a".repeat(36)}`, account: "ada" });
  const header = gitAuthorization(credential);
  const asked: (string | undefined)[] = [];
  mesh.sessions.memoryReader = { read: async (ask: { authorization?: string }) => {
    asked.push(ask.authorization);
    if (ask.authorization !== header) throw new RunnerError(502, "github.com didn't answer for the repository that keeps the workspace's memory (not found)");
    return { instructions: "", memory: "- Private.\n", commit: "c".repeat(40) };
  } } as unknown as RepositoryMemoryReader;

  const ws = await mesh.logs.foundWorkspace("Team");
  await mesh.logs.setWorkspace(ws, repositorySettingKey("00000000000000aa"), meshRepositoryValue({ provider: "github", host: "github.com", fullName: "acme/internal" }));
  await mesh.logs.offerExtension(ws, { source: "piki:memory" });
  await mesh.logs.setSessionSetting(ws, "memory-store", { repository: "00000000000000aa" });
  const { person } = await mesh.logs.me();
  const alone = await mesh.sessions.workspace(ws);
  assert.equal(alone.memory?.memory, "- Private.\n", "the host's person's sessions read with their credential");
  assert.equal(alone.membersMemory, undefined, "a host the workspace doesn't share runs no other member's sessions, so reads nothing for them");
  assert.deepEqual(asked, [header]);

  assert.equal((await mesh.sessions.share(ws, true)).accepted, true);
  asked.length = 0;
  const shared = await mesh.sessions.workspace(ws);
  assert.equal(shared.memory?.memory, "- Private.\n");
  assert.equal(shared.membersMemory, undefined, "another member's session gets no memory where only an unlent credential reads it");
  assert.deepEqual(asked, [undefined], "it is read as anyone reads");
  assert.ok(!logged.some(line => /workspace's memory/.test(line)), `and that isn't a failure of the host's: ${logged.join("\n")}`);

  const session = (owner: string) => ({ id: `s-${owner}`, workspace: ws, owner, title: "Notes", createdAt: new Date().toISOString(), model: { provider: "faux", modelId: "faux-1" } }) as unknown as HostedSession;
  const member = session("p-another-member");
  await assert.rejects(mesh.sessions.brokered(member, "memory", { action: "read", actorId: member.owner }), (error: unknown) => error instanceof RunnerError && error.status === 502,
    "its memory tool reads as its prompt does");
  const own = await mesh.sessions.brokered(session(person), "memory", { action: "read", actorId: person }) as { memory: { memory: string } };
  assert.equal(own.memory.memory, "- Private.\n");

  assert.equal((await mesh.logs.lendCredential(ws, { id: credential.id, provider: credential.provider, host: credential.host, account: credential.account, writes: false }, true)).accepted, true);
  const lent = await mesh.sessions.brokered(member, "memory", { action: "read", actorId: member.owner }) as { memory: { memory: string } };
  assert.equal(lent.memory.memory, "- Private.\n", "lent to the workspace, the credential reads for another member's session");
  asked.length = 0;
  const answered = await mesh.sessions.workspace(ws);
  assert.deepEqual([answered.memory?.memory, answered.membersMemory?.memory], ["- Private.\n", "- Private.\n"], "and its prompt gets the same");
  assert.deepEqual(asked, [header, header]);
  assert.deepEqual(parseWorkspaceExtensionsAnswer(JSON.parse(JSON.stringify(answered))).membersMemory, answered.membersMemory, "both cross from the host to its sessions");

  await mesh.logs.lendCredential(ws, { id: credential.id }, false);
  await mesh.sessions.brokered(session(person), "memory", { action: "read", actorId: person });
  assert.equal((await mesh.sessions.workspace(ws)).membersMemory, undefined, "withdrawn, it reads for them no more");
});
