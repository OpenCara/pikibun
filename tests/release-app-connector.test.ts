import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { pinnedCli } from "../scripts/app-version.mjs";
import { CONNECTOR_ATTEMPTS, CONNECTOR_INTERVAL_MS, connectorOnNpm, main } from "../scripts/release-app-connector.mjs";

const root = join(import.meta.dirname, "..");
const workflows = join(root, ".github", "workflows");
const PLATFORM_BUILDS = ["windows", "macos", "linux", "ios", "tui-host"];

function npm(statuses: Record<string, number[]>) {
  const calls: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const status = statuses[url]?.shift();
    if (status === undefined) throw new Error(`unexpected request ${url}`);
    return new Response("{}", { status });
  }) as typeof fetch;
  return { fetcher, calls };
}

function sleeper() {
  const slept: number[] = [];
  return { slept, sleep: async (ms: number) => { slept.push(ms); } };
}

function logs(t: TestContext) {
  const logged: string[] = [];
  t.mock.method(console, "log", (line: string) => { logged.push(line); });
  return logged;
}

async function repository(t: TestContext, steps: string[][]) {
  const directory = await mkdtemp(join(tmpdir(), "pikibun-app-connector-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { ...process.env, GIT_AUTHOR_NAME: "U", GIT_AUTHOR_EMAIL: "u@example.test", GIT_COMMITTER_NAME: "U", GIT_COMMITTER_EMAIL: "u@example.test" };
  for (const args of [["init", "-q", "-b", "main"], ...steps]) {
    const result = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: directory, encoding: "utf8", env: environment });
    assert.equal(result.status, 0, result.stderr);
  }
  return directory;
}

const commit = (message: string) => ["commit", "-q", "--allow-empty", "-m", message];

test("the app's release goes on at once when npm has the connector it pins", async t => {
  logs(t);
  const { fetcher, calls } = npm({ "https://registry.npmjs.org/pikibun/0.66.1": [200] });
  const { slept, sleep } = sleeper();
  assert.deepEqual(await connectorOnNpm({ cli: "0.66.1", fetcher, sleep }), { state: "released", detail: "npm has pikibun@0.66.1", attempts: 1 });
  assert.equal(calls.length, 1);
  assert.deepEqual(slept, []);
});

test("npm showing the connector late is waited for", async t => {
  const logged = logs(t);
  const { fetcher } = npm({ "https://registry.npmjs.org/pikibun/0.67.0": [404, 503, 200] });
  const { slept, sleep } = sleeper();
  const result = await connectorOnNpm({ cli: "0.67.0", fetcher, sleep });
  assert.equal(result.state, "released");
  assert.equal(result.attempts, 3);
  assert.deepEqual(slept, [CONNECTOR_INTERVAL_MS, CONNECTOR_INTERVAL_MS]);
  assert.match(logged[0]!, /^Attempt 1 of 21: npm has no pikibun@0\.67\.0; asking again in 30 seconds\.$/);
});

test("npm lacking the connector is asked for a bounded time, about 10 minutes, then fails", async t => {
  logs(t);
  assert.equal((CONNECTOR_ATTEMPTS - 1) * CONNECTOR_INTERVAL_MS, 10 * 60_000);
  const { fetcher, calls } = npm({ "https://registry.npmjs.org/pikibun/0.67.0": Array<number>(CONNECTOR_ATTEMPTS + 1).fill(404) });
  const { slept, sleep } = sleeper();
  const result = await connectorOnNpm({ cli: "0.67.0", fetcher, sleep });
  assert.deepEqual(result, { state: "missing", detail: "npm has no pikibun@0.67.0", attempts: CONNECTOR_ATTEMPTS });
  assert.equal(calls.length, CONNECTOR_ATTEMPTS);
  assert.equal(slept.length, CONNECTOR_ATTEMPTS - 1);
});

test("the connector looked for is the one scripts/app-version.mjs pins: the latest cli-v release, or prerelease for a prerelease", async t => {
  const directory = await repository(t, [
    commit("one"), ["tag", "cli-v0.65.0"],
    commit("two"), ["tag", "cli-v0.66.0"], ["tag", "app-v0.58.0"],
    commit("three"), ["tag", "cli-v0.67.0-beta.1"],
    commit("four"),
  ]);
  assert.equal(pinnedCli("0.59.0", directory), "0.66.0");
  assert.equal(pinnedCli("0.59.0-beta.1", directory), "0.67.0-beta.1");

  const logged = logs(t);
  const { fetcher, calls } = npm({ "https://registry.npmjs.org/pikibun/0.66.0": [200], "https://registry.npmjs.org/pikibun/0.67.0-beta.1": [200] });
  assert.equal(await main(["0.59.0"], { fetcher, cwd: directory }), 0);
  assert.equal(await main(["0.59.0-beta.1"], { fetcher, cwd: directory }), 0);
  assert.deepEqual(calls, ["https://registry.npmjs.org/pikibun/0.66.0", "https://registry.npmjs.org/pikibun/0.67.0-beta.1"]);
  assert.match(logged[0]!, /^The app 0\.59\.0 installs pikibun 0\.66\.0, the latest cli-v tag at its commit \(scripts\/app-version\.mjs\)\.$/);
  assert.match(logged[1]!, /^npm has pikibun@0\.66\.0: the app's release goes on\.$/);
});

test("the app's release fails with what to do when npm never shows the connector", async t => {
  const directory = await repository(t, [commit("one"), ["tag", "cli-v0.67.0"]]);
  const logged = logs(t);
  const { fetcher } = npm({ "https://registry.npmjs.org/pikibun/0.67.0": [404, 404, 404] });
  const { sleep } = sleeper();
  assert.equal(await main(["0.59.0"], { fetcher, sleep, cwd: directory, attempts: 3, intervalMs: 300_000 }), 1);
  const error = logged.find(line => line.startsWith("::error::"));
  assert.equal(error, "::error::The app 0.59.0 installs pikibun 0.67.0, which npm still doesn't show after 10 minutes (npm has no pikibun@0.67.0). "
    + "Tag cli-v0.67.0 and wait for npm first: the tag is there, so see why release.yml's run of it hasn't published pikibun@0.67.0, "
    + "and once npm shows it, re-run this workflow's failed jobs.");
});

test("an app with no cli-v tag before it, or no version, fails before asking npm", async t => {
  const directory = await repository(t, [commit("one")]);
  const { fetcher, calls } = npm({});
  await assert.rejects(main(["0.59.0"], { fetcher, cwd: directory }), /No cli-v release tag at or before HEAD/);
  await assert.rejects(main([], { fetcher, cwd: directory }), /usage/);
  await assert.rejects(main(["latest"], { fetcher, cwd: directory }), /usage/);
  assert.deepEqual(calls, []);
});

function jobs(workflow: string): Map<string, string> {
  const body = workflow.slice(workflow.search(/^jobs:\n/m));
  const found = new Map<string, string>();
  const heads = [...body.matchAll(/^ {2}([a-z][a-z0-9-]*):\n/gm)];
  heads.forEach((head, index) => found.set(head[1]!, body.slice(head.index, heads[index + 1]?.index)));
  return found;
}

test("release-app.yml checks npm has the connector before any platform is built", async () => {
  const found = jobs(await readFile(join(workflows, "release-app.yml"), "utf8"));
  const prerequisites = found.get("prerequisites") ?? "";
  assert.match(prerequisites, /^ {4}if: github\.ref_type == 'tag' && needs\.check\.outputs\.released != 'true'$/m);
  assert.match(prerequisites, /^ {4}needs: check$/m);
  assert.match(prerequisites, /^ {10}fetch-depth: 0$/m, "it reads the cli-v tags");
  assert.match(prerequisites, /^ {10}VERSION: \$\{\{ needs\.check\.outputs\.version \}\}\n {8}run: node scripts\/release-app-connector\.mjs "\$VERSION"$/m);
  for (const name of PLATFORM_BUILDS) {
    const needs = /^ {4}needs: \[([^\]]*)\]/m.exec(found.get(name) ?? "")?.[1]?.split(/,\s*/);
    assert.ok(needs?.includes("prerequisites"), `${name} waits for the prerequisites job`);
  }
  const later = [...found.keys()].filter(name => !["check", "ci", "prerequisites", ...PLATFORM_BUILDS].includes(name));
  for (const name of later) {
    const needs = /^ {4}needs: \[([^\]]*)\]/m.exec(found.get(name)!)?.[1]?.split(/,\s*/) ?? [];
    assert.ok(needs.some(need => PLATFORM_BUILDS.includes(need) || later.includes(need)), `${name} follows a platform build`);
  }
});
