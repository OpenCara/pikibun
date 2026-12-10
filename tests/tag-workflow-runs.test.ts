import assert from "node:assert/strict";
import test from "node:test";
import { GitHubApi, GitHubMemory, TAG_RUNS_WAIT_MS, tagWorkflowRuns, type TagWorkflowRun } from "../apps/runner/src/mesh/github.js";
import { RunnerError } from "../apps/runner/src/protocol.js";
import { pushSummary } from "../apps/runner/src/push.js";

const sha = "c".repeat(40);
const run = (name: string): TagWorkflowRun => ({ name, url: "https://github.com/owner/repo/actions/runs/1", status: "queued" });

function clock() {
  let at = 1_000_000;
  const slept: number[] = [];
  return { now: () => at, sleep: async (ms: number) => { slept.push(ms); at += ms; }, slept };
}

test("a tag's workflow runs are those of a push of that tag on its commit, linked on github.com", async t => {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return Response.json({ workflow_runs: [
      { name: "Release app", head_branch: "app-v1.2.3", head_sha: sha, status: "in_progress", conclusion: null, html_url: "https://github.com/owner/repo/actions/runs/5" },
      { name: "Done", head_branch: "app-v1.2.3", head_sha: sha, status: "completed", conclusion: "success", html_url: "https://github.com/owner/repo/actions/runs/6" },
      { name: "Other commit", head_branch: "app-v1.2.3", head_sha: "d".repeat(40), status: "queued", html_url: "https://github.com/owner/repo/actions/runs/7" },
      { name: "Other branch", head_branch: "main", head_sha: sha, status: "queued", html_url: "https://github.com/owner/repo/actions/runs/8" },
      { name: "Elsewhere", head_branch: "app-v1.2.3", head_sha: sha, status: "queued", html_url: "https://example.com/runs/9" },
    ] });
  });
  const runs = await new GitHubApi("token", new GitHubMemory()).tagWorkflowRuns("owner/repo", "app-v1.2.3", sha);
  assert.deepEqual(asked, ["https://api.github.com/repos/owner/repo/actions/runs?event=push&branch=app-v1.2.3&per_page=20"]);
  assert.deepEqual(runs, [
    { name: "Release app", url: "https://github.com/owner/repo/actions/runs/5", status: "in_progress" },
    { name: "Done", url: "https://github.com/owner/repo/actions/runs/6", status: "success" },
  ]);
});

test("after a push, the runs are looked for until one is listed or the wait is over, and once for a tag already there", async () => {
  let listed: TagWorkflowRun[][] = [[], [], [run("Release server")]];
  const api = { tagWorkflowRuns: async () => listed.shift() ?? [] };
  const found = clock();
  assert.deepEqual(await tagWorkflowRuns(api, "owner/repo", "server-v1.0.0", sha, found), { runs: [run("Release server")], waitedSeconds: 10 });
  assert.deepEqual(found.slept, [5_000, 5_000]);

  listed = [];
  const none = clock();
  assert.deepEqual(await tagWorkflowRuns(api, "owner/repo", "server-v1.0.0", sha, none), { runs: [], waitedSeconds: TAG_RUNS_WAIT_MS / 1000 });
  assert.equal(none.slept.reduce((sum, ms) => sum + ms, 0), TAG_RUNS_WAIT_MS, "the wait is bounded");

  const once = clock();
  assert.deepEqual(await tagWorkflowRuns(api, "owner/repo", "server-v1.0.0", sha, { ...once, waitMs: 0 }), { runs: [], waitedSeconds: 0 });
  assert.deepEqual(once.slept, []);
});

test("a listing GitHub refuses says so rather than that nothing started", async () => {
  const refusing = (error: Error) => ({ tagWorkflowRuns: async () => { throw error; } });
  const forbidden = await tagWorkflowRuns(refusing(new RunnerError(403, "The credential this host uses for GitHub cannot read this repository")), "owner/repo", "cli-v1.0.0", sha, clock());
  assert.deepEqual(forbidden, { runs: [], waitedSeconds: 0, error: "GitHub didn't list the repository's workflow runs to the credential this host uses" });
  const limited = await tagWorkflowRuns(refusing(new RunnerError(429, "GitHub's rate limit for this credential resets at 10:00")), "owner/repo", "cli-v1.0.0", sha, clock());
  assert.equal(limited.error, "GitHub's rate limit for this credential resets at 10:00");
});

test("git_push's result for a tag names the runs it started, or says to look before starting one by hand", () => {
  const tag = { outcome: "pushed" as const, branch: "main", tag: "cli-v1.0.0", tip: sha, base: "a".repeat(40), previous: null, commits: [], total: 0 };
  assert.equal(pushSummary(tag), `Created tag cli-v1.0.0 at ${sha.slice(0, 12)}, on main (at ${"a".repeat(12)}).`);
  assert.equal(pushSummary(tag, undefined, { runs: [run("Release pikibun (npm)")], waitedSeconds: 3 }), [
    `Created tag cli-v1.0.0 at ${sha.slice(0, 12)}, on main (at ${"a".repeat(12)}).`,
    "Workflow runs the tag started, so don't start them by hand:",
    "- Release pikibun (npm) (queued): https://github.com/owner/repo/actions/runs/1",
  ].join("\n"));
  assert.match(pushSummary(tag, undefined, { runs: [], waitedSeconds: 25 }), /No workflow run for cli-v1\.0\.0 had started 25 seconds after the push\. If a workflow runs on this tag \(a release's\), it may start later: look again \(gh run list --branch cli-v1\.0\.0\) before starting it by hand/);
  assert.match(pushSummary({ ...tag, outcome: "up-to-date" }, undefined, { runs: [], waitedSeconds: 0 }), /already exists[^]*No workflow run for cli-v1\.0\.0 is listed: look/);
  assert.match(pushSummary(tag, undefined, { runs: [], waitedSeconds: 0, error: "GitHub didn't list the repository's workflow runs to the credential this host uses" }),
    /Couldn't see whether it started a workflow run \(GitHub didn't list .*\): look \(gh run list --branch cli-v1\.0\.0\) before starting its workflow by hand/);
});
