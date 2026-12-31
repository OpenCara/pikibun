import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { judge, main, RERUNS, rerunUnstarted, type RunJob } from "../scripts/release-rerun.mjs";

const root = join(import.meta.dirname, "..");
const base = "https://api.github.com/repos/OpenCara/pikibun/actions/runs/7";

const passed = (name: string): RunJob => ({ name, conclusion: "success", runner_id: 1000033797, steps: [{}, {}] });
const failed = (name: string): RunJob => ({ name, conclusion: "failure", runner_id: 1000033804, steps: [{}, {}] });
const unstarted = (name: string): RunJob => ({ name, conclusion: "cancelled", runner_id: 0, steps: [] });
const skipped = (name: string): RunJob => ({ name, conclusion: "skipped", runner_id: null, steps: [] });

interface Attempt { conclusion: string; jobs?: RunJob[]; total?: number }

function github(attempts: Attempt[], options: { polls?: number; broken?: (method: string, call: number) => number | undefined } = {}) {
  let attempt = 1;
  let polls = 0;
  let clock = 0;
  const calls: string[] = [];
  const logged: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = String(input).slice(base.length);
    assert.ok(String(input).startsWith(base));
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer token");
    calls.push(`${method} ${path}`);
    const status = options.broken?.(method, calls.length);
    if (status) return new Response("{}", { status });
    if (method === "POST") {
      assert.equal(path, "/rerun-failed-jobs");
      attempt++;
      polls = options.polls ?? 0;
      return new Response("{}", { status: 201 });
    }
    if (path === "") {
      if (polls-- > 0) return Response.json({ status: "in_progress", conclusion: null, run_attempt: attempt });
      return Response.json({ status: "completed", conclusion: attempts[attempt - 1]!.conclusion, run_attempt: attempt });
    }
    assert.equal(path, `/attempts/${attempt}/jobs?per_page=100`);
    const { jobs = [], total } = attempts[attempt - 1]!;
    return Response.json({ total_count: total ?? jobs.length, jobs });
  }) as typeof fetch;
  const follow = (limits = RERUNS) => rerunUnstarted({
    repository: "OpenCara/pikibun", run: "7", token: "token", fetcher, limits, now: () => clock,
    sleep: async milliseconds => { clock += milliseconds; }, log: line => { logged.push(line); },
  });
  return { follow, calls, logged, fetcher, reruns: () => calls.filter(call => call.startsWith("POST")).length };
}

test("a job counts as never started only when it was cancelled with no runner and no step", () => {
  assert.deepEqual(judge([passed("windows"), unstarted("macos"), skipped("github-release")]), { unstarted: ["macos"], failed: [] });
  assert.deepEqual(judge([unstarted("macos"), failed("tui")]), { unstarted: ["macos"], failed: ["tui"] });
  assert.deepEqual(judge([{ name: "windows", conclusion: "cancelled", runner_id: 12, steps: [{}] }]), { unstarted: [], failed: ["windows"] }, "a job that timed out on its runner did start");
  assert.deepEqual(judge([{ name: "ios", conclusion: "failure", runner_id: 0, steps: [] }]), { unstarted: [], failed: ["ios"] }, "as where an environment's approval was refused");
});

test("CI's verify jobs fail with a job that never started, and are no failure of their own", () => {
  const verify = [failed("ci / ci / verify"), failed("ci / verify")];
  assert.deepEqual(judge([unstarted("ci / ci / platforms (macos-latest)"), ...verify]), { unstarted: ["ci / ci / platforms (macos-latest)"], failed: [] });
  assert.deepEqual(judge([unstarted("ci / ci / platforms (macos-latest)"), failed("ci / ci / tests (shard-1)"), ...verify]).failed, ["ci / ci / tests (shard-1)"]);
  assert.deepEqual(judge(verify).failed, ["ci / ci / verify", "ci / verify"], "with nothing else to blame, they count");
});

test("a release that only lacked a runner is re-run until it passes, as app-v0.66.0 needed seven attempts", async () => {
  const lacking = { conclusion: "failure", jobs: [passed("windows"), unstarted("macos"), skipped("github-release")] };
  const run = github([...Array<Attempt>(6).fill(lacking), { conclusion: "success" }], { polls: 15 });
  assert.deepEqual(await run.follow(), { outcome: "passed", attempt: 7, detail: "attempt 7 ended success" });
  assert.equal(run.reruns(), 6);
  assert.equal(run.logged[0], "Attempt 1: macos never got a runner, and nothing else failed. Re-running the failed jobs.");
});

test("nothing is re-run once a job failed by itself, or someone cancelled the run", async () => {
  const broken = github([{ conclusion: "failure", jobs: [unstarted("macos"), failed("windows")] }]);
  assert.deepEqual(await broken.follow(), { outcome: "failed", attempt: 1, detail: "windows failed in attempt 1, and macos never got a runner" });
  assert.equal(broken.reruns(), 0);
  const later = github([{ conclusion: "failure", jobs: [unstarted("macos")] }, { conclusion: "failure", jobs: [failed("macos")] }]);
  assert.equal((await later.follow()).detail, "macos failed in attempt 2");
  assert.equal(later.reruns(), 1);
  const cancelled = github([{ conclusion: "failure", jobs: [unstarted("macos")] }, { conclusion: "cancelled", jobs: [unstarted("macos")] }]);
  assert.equal((await cancelled.follow()).outcome, "ended");
  assert.equal(cancelled.reruns(), 1);
});

test("re-running stops at the last attempt, and when its time is up", async () => {
  const lacking = Array<Attempt>(20).fill({ conclusion: "failure", jobs: [unstarted("macos")] });
  const often = github(lacking);
  assert.equal((await often.follow()).detail, "macos never got a runner in attempt 12, the last this makes");
  assert.equal(often.reruns(), RERUNS.attempts - 1);
  const slow = github(lacking, { polls: 1_000 });
  const result = await slow.follow();
  assert.equal(result.outcome, "gave-up");
  assert.equal(slow.reruns(), 1);
  assert.ok(RERUNS.within < 350 * 60_000, "within the job's own time limit");
});

test("GitHub failing to answer is looked past a few times, and a re-run is never asked twice for one attempt", async () => {
  const attempts = [{ conclusion: "failure", jobs: [unstarted("macos")] }, { conclusion: "success" }];
  const flaky = github(attempts, { broken: (_method, call) => call === 1 || call === 4 ? 502 : undefined });
  assert.equal((await flaky.follow()).outcome, "passed");
  const down = github(attempts, { broken: () => 503 });
  assert.deepEqual(await down.follow(), { outcome: "gave-up", detail: "GitHub answered HTTP 503 for GET the run" });
  assert.equal(down.calls.length, RERUNS.errors);
  const partial = github([{ conclusion: "failure", jobs: [unstarted("macos")], total: 101 }]);
  assert.match((await partial.follow()).detail, /didn't list every job/);
  assert.equal(partial.reruns(), 0, "a job it can't see may have failed");

  let reads = 0;
  let asks = 0;
  const lagging = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") { asks++; return new Response("{}", { status: 201 }); }
    if (String(input) !== base) return Response.json({ total_count: 1, jobs: [unstarted("macos")] });
    return Response.json(++reads < 4 ? { status: "completed", conclusion: "failure", run_attempt: 1 } : { status: "completed", conclusion: "success", run_attempt: 2 });
  }) as typeof fetch;
  assert.equal((await rerunUnstarted({ repository: "OpenCara/pikibun", run: "7", fetcher: lagging, sleep: async () => {}, log: () => {} })).outcome, "passed");
  assert.equal(asks, 1, "GitHub still showed the old attempt for a while");
});

test("the script fails only when it gave up, and says what to do", async t => {
  const env = { GITHUB_REPOSITORY: "OpenCara/pikibun", RUN_ID: "7", GH_TOKEN: "token" };
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => { lines.push(line); });
  const options = { sleep: async () => {} };
  assert.equal(await main(env, { ...options, fetcher: github([{ conclusion: "failure", jobs: [failed("windows")] }]).fetcher }), 0);
  assert.equal(await main(env, { ...options, fetcher: github([], { broken: () => 500 }).fetcher }), 1);
  t.mock.restoreAll();
  assert.equal(lines[0], "::notice::Nothing is re-run: windows failed in attempt 1. Look at that first.");
  assert.match(lines.at(-1)!, /^::error::Stopped following the release: .* Re-run its failed jobs by hand\.$/);
  await assert.rejects(main({ GITHUB_REPOSITORY: "OpenCara/pikibun", RUN_ID: "../7" }), /RUN_ID/);
});

test("the workflows: only a failed release on its tag is followed, and the terminal app waits for every host", async () => {
  const workflow = (name: string) => readFile(join(root, ".github", "workflows", name), "utf8");
  const rerun = await workflow("release-app-rerun.yml");
  const release = await workflow("release-app.yml");
  assert.ok(rerun.includes(`workflows: [${/^name: (.+)$/m.exec(release)![1]}]`), "named as release-app.yml is");
  assert.match(rerun, /workflow_run\.conclusion == 'failure' && github\.event\.workflow_run\.event != 'pull_request'\n\s+&& startsWith\(github\.event\.workflow_run\.head_branch, 'app-v'\)/);
  assert.match(rerun, /\n {4}permissions:\n {6}contents: read\n {6}actions: write\n {4}steps:/);
  assert.doesNotMatch(rerun, /\n\s+ref:|secrets\./, "main's own copy, with no secret");
  const building = [...release.matchAll(/\n {2}([a-z-]+):\n {4}needs: \[check, ci, prerequisites[^\]]*\]\n {4}if: ([^\n]*)/g)];
  assert.deepEqual(building.map(([, name]) => name), ["windows", "macos", "linux", "ios", "tui-host", "tui", "tui-start"]);
  for (const [, name, condition] of building) assert.ok(condition!.includes("!contains(needs.*.result, 'cancelled')"), `${name} isn't built after a check that never got a runner`);
  assert.match(release, /\n {2}tui:\n {4}needs: \[check, ci, prerequisites, tui-host\]\n {4}if: [^\n]*needs\.tui-host\.result == 'success'/);
  assert.match(release, /\n {2}tui-start:\n {4}needs: \[check, ci, prerequisites, tui\]\n {4}if: [^\n]*needs\.tui\.result == 'success'/);
});
