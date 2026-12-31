import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const RERUNS = { attempts: 12, every: 60_000, within: 330 * 60_000, errors: 5 };

const API = "https://api.github.com";
const TIMEOUT_MS = 20_000;
const pause = milliseconds => new Promise(done => setTimeout(done, milliseconds));
const reason = error => error instanceof Error ? error.message : String(error);

export function judge(jobs) {
  const bad = jobs.filter(job => job.conclusion !== "success" && job.conclusion !== "skipped" && job.conclusion !== "neutral");
  const unstarted = bad.filter(job => job.conclusion === "cancelled" && !job.runner_id && (job.steps ?? []).length === 0);
  const failed = bad.filter(job => !unstarted.includes(job) && !(unstarted.length > 0 && /(^| \/ )verify$/.test(job.name)));
  return { unstarted: unstarted.map(job => job.name), failed: failed.map(job => job.name) };
}

export async function rerunUnstarted({ repository, run, token, fetcher = fetch, sleep = pause, now = Date.now, log = console.log, limits = RERUNS }) {
  const base = `${API}/repos/${repository}/actions/runs/${run}`;
  const ask = async (path, method = "GET") => {
    const response = await fetcher(`${base}${path}`, {
      method,
      headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`GitHub answered HTTP ${response.status} for ${method} ${path || "the run"}`);
    }
    return method === "GET" ? response.json() : undefined;
  };
  const deadline = now() + limits.within;
  let asked = 0;
  let errors = 0;
  for (;;) {
    try {
      const state = await ask("");
      const attempt = state.run_attempt;
      if (state.status === "completed" && attempt > asked) {
        if (state.conclusion !== "failure") return { outcome: state.conclusion === "success" ? "passed" : "ended", attempt, detail: `attempt ${attempt} ended ${state.conclusion}` };
        const page = await ask(`/attempts/${attempt}/jobs?per_page=100`);
        if (!Array.isArray(page.jobs) || page.total_count > page.jobs.length) throw new Error(`GitHub didn't list every job of attempt ${attempt}`);
        const { unstarted, failed } = judge(page.jobs);
        if (failed.length > 0) return { outcome: "failed", attempt, detail: `${failed.join(", ")} failed in attempt ${attempt}${unstarted.length > 0 ? `, and ${unstarted.join(", ")} never got a runner` : ""}` };
        if (unstarted.length === 0) return { outcome: "failed", attempt, detail: `attempt ${attempt} failed with no job that never got a runner` };
        if (attempt >= limits.attempts) return { outcome: "gave-up", attempt, detail: `${unstarted.join(", ")} never got a runner in attempt ${attempt}, the last this makes` };
        if (now() >= deadline) return { outcome: "gave-up", attempt, detail: `${unstarted.join(", ")} never got a runner in attempt ${attempt}, and there is no time left for another` };
        log(`Attempt ${attempt}: ${unstarted.join(", ")} never got a runner, and nothing else failed. Re-running the failed jobs.`);
        await ask("/rerun-failed-jobs", "POST");
        asked = attempt;
      }
      errors = 0;
    } catch (error) {
      errors++;
      log(`${reason(error)} (${errors} of ${limits.errors}).`);
      if (errors >= limits.errors) return { outcome: "gave-up", detail: reason(error) };
    }
    if (now() >= deadline) return { outcome: "gave-up", attempt: asked + 1, detail: "the run is still going, and this has no time left to follow it" };
    await sleep(limits.every);
  }
}

export async function main(env = process.env, options = {}) {
  if (!env.GITHUB_REPOSITORY || !/^[1-9][0-9]*$/.test(env.RUN_ID ?? "")) throw new Error("Set GITHUB_REPOSITORY (owner/name) and RUN_ID (the release run to follow)");
  const { outcome, detail } = await rerunUnstarted({ repository: env.GITHUB_REPOSITORY, run: env.RUN_ID, token: env.GH_TOKEN, ...options });
  if (outcome === "gave-up") {
    console.log(`::error::Stopped following the release: ${detail}. Re-run its failed jobs by hand.`);
    return 1;
  }
  if (outcome === "failed") console.log(`::notice::Nothing is re-run: ${detail}. Look at that first.`);
  else console.log(`The release's ${detail}.`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
