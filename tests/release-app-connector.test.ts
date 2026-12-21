import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { releasedCli } from "../scripts/app-version.mjs";
import { connectorOnNpm, main, NPM_LOOKS } from "../scripts/release-app-connector.mjs";

const root = join(import.meta.dirname, "..");
const npm = "https://registry.npmjs.org/pikibun/0.2.0";

async function repository(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "pikibun-app-connector-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Release", "-c", "user.email=release@example.invalid", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: directory, encoding: "utf8", stdio: "pipe" });
  git("init", "-q");
  const commit = (...tags: string[]) => {
    git("commit", "-q", "--allow-empty", "-m", tags.join(" ") || "untagged");
    for (const tag of tags) git("tag", tag);
  };
  return { directory, git, commit };
}

function registry(statuses: number[]) {
  const asked: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return new Response("{}", { status: statuses[Math.min(asked.length, statuses.length) - 1] });
  }) as typeof fetch;
  return { fetcher, asked };
}

async function released(t: test.TestContext, statuses: number[]) {
  const r = await repository(t);
  r.commit("cli-v0.1.0");
  r.commit("cli-v0.2.0", "cli-v0.3.0-beta.1");
  const { fetcher, asked } = registry(statuses);
  const slept: number[] = [];
  const logged: string[] = [];
  const log = t.mock.method(console, "log", (line: string) => { logged.push(line); });
  try {
    const code = await main(["1.4.0"], { cwd: r.directory, fetcher, sleep: async milliseconds => { slept.push(milliseconds); }, log: line => logged.push(line) });
    return { code, asked, slept, logged };
  } finally {
    log.mock.restore();
  }
}

test("the connector looked for is the one scripts/app-version.mjs pins: the latest cli-v tag at or before the commit, a release's for a release", async t => {
  const r = await repository(t);
  r.commit();
  assert.throws(() => releasedCli("1.0.0", r.directory), /No cli-v release tag at or before HEAD .*fetch-depth: 0/);
  r.commit("cli-v0.1.0");
  r.commit("cli-v0.2.0-beta.1");
  assert.equal(releasedCli("1.0.0", r.directory), "0.1.0");
  assert.equal(releasedCli("1.0.0-beta.1", r.directory), "0.2.0-beta.1");
  r.commit("cli-v0.2.0");
  r.git("checkout", "-q", "HEAD~1");
  assert.equal(releasedCli("1.0.0", r.directory), "0.1.0", "a tag on a later commit isn't pinned");
});

test("the app's version script still stamps the version it pins", async t => {
  const r = await repository(t);
  r.commit("cli-v0.1.0");
  await mkdir(join(r.directory, "scripts"));
  await mkdir(join(r.directory, "apps", "nsh", "src"), { recursive: true });
  await copyFile(join(root, "scripts", "app-version.mjs"), join(r.directory, "scripts", "app-version.mjs"));
  const stamp = (...args: string[]) => execFileSync(process.execPath, ["scripts/app-version.mjs", ...args], { cwd: r.directory, encoding: "utf8", stdio: "pipe" });
  const stamped = () => readFile(join(r.directory, "apps", "nsh", "src", "app-version.ts"), "utf8");
  stamp("1.2.0");
  assert.equal(await stamped(), `export const APP_VERSION: string = "1.2.0";\nexport const CLI_VERSION: string = "0.1.0";\n`);
  stamp("1.2.0", "0.9.0");
  assert.match(await stamped(), /CLI_VERSION: string = "0\.9\.0"/);
  assert.throws(() => stamp("latest"), /Not a semantic version: "latest"/);
  await symlink(join(r.directory, "scripts", "app-version.mjs"), join(r.directory, "linked.mjs"));
  execFileSync(process.execPath, ["linked.mjs", "1.3.0"], { cwd: r.directory, stdio: "pipe" });
  assert.match(await stamped(), /APP_VERSION: string = "1\.3\.0"/, "started through a link, it still stamps");
});

test("the connector check runs when started through a link, rather than pass without looking", async t => {
  const directory = await mkdtemp(join(tmpdir(), "pikibun-app-connector-link-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await symlink(join(root, "scripts", "release-app-connector.mjs"), join(directory, "linked.mjs"));
  assert.throws(() => execFileSync(process.execPath, [join(directory, "linked.mjs")], { stdio: "pipe" }), /usage: release-app-connector\.mjs/);
});

test("an app release whose connector npm has goes on at once", async t => {
  const { code, asked, slept, logged } = await released(t, [200]);
  assert.equal(code, 0);
  assert.deepEqual(asked, [npm]);
  assert.deepEqual(slept, []);
  assert.deepEqual(logged, ["The app 1.4.0 installs pikibun 0.2.0, from cli-v0.2.0: the latest non-prerelease cli-v tag at or before this commit.", "npm has pikibun@0.2.0."]);
});

test("npm showing the connector a few minutes late holds the release only until it does", async t => {
  const { code, asked, slept, logged } = await released(t, [404, 404, 200]);
  assert.equal(code, 0);
  assert.deepEqual(asked, [npm, npm, npm]);
  assert.deepEqual(slept, [NPM_LOOKS.every, NPM_LOOKS.every]);
  assert.equal(logged[1], `npm has no pikibun@0.2.0: looking again in 30 seconds (1 of ${NPM_LOOKS.within / NPM_LOOKS.every + 1}).`);
});

test("an app release whose connector npm lacks fails, for a bounded time, naming the tag to release first", async t => {
  const { code, asked, slept, logged } = await released(t, [404]);
  const looks = NPM_LOOKS.within / NPM_LOOKS.every + 1;
  assert.equal(code, 1);
  assert.equal(asked.length, looks);
  assert.equal(slept.length, looks - 1);
  assert.ok(slept.reduce((sum, milliseconds) => sum + milliseconds, 0) <= 15 * 60_000);
  assert.equal(logged.at(-1), `::error::The app 1.4.0 installs pikibun 0.2.0, and npm has no pikibun@0.2.0 (looked ${looks} times): tag cli-v0.2.0 and wait for npm first. Once npm has it, re-run this run's failed jobs.`);
  const unknown = await released(t, [503]);
  assert.equal(unknown.code, 1, "an npm that doesn't answer doesn't let the release through");
  assert.match(unknown.logged.at(-1)!, /npm answered HTTP 503 for pikibun@0\.2\.0/);
  await assert.rejects(main(["latest"]), /usage/);
});

test("a prerelease app looks for the prerelease connector it pins", async t => {
  const r = await repository(t);
  r.commit("cli-v0.3.0-beta.1");
  const { fetcher, asked } = registry([200]);
  const result = await connectorOnNpm({ version: releasedCli("1.4.0-beta.1", r.directory), fetcher });
  assert.deepEqual(result, { state: "released", detail: "npm has pikibun@0.3.0-beta.1", looks: 1 });
  assert.deepEqual(asked, ["https://registry.npmjs.org/pikibun/0.3.0-beta.1"]);
});

function jobs(workflow: string): Map<string, string> {
  const body = workflow.slice(workflow.search(/^jobs:\n/m));
  const found = new Map<string, string>();
  const heads = [...body.matchAll(/^ {2}([a-z][a-z0-9-]*):\n/gm)];
  heads.forEach((head, index) => found.set(head[1]!, body.slice(head.index, heads[index + 1]?.index)));
  return found;
}

test("release-app.yml builds nothing before its prerequisites job found the connector on npm", async () => {
  const found = jobs(await readFile(join(root, ".github", "workflows", "release-app.yml"), "utf8"));
  const prerequisites = found.get("prerequisites") ?? "";
  assert.match(prerequisites, /\n {4}if: github\.ref_type == 'tag' && needs\.check\.outputs\.released != 'true'\n {4}needs: check\n/, "beside CI, on a tag, and skipped for a version released already");
  assert.match(prerequisites, /\n {8}with:\n {10}fetch-depth: 0\n/, "with the tags app-version.mjs reads");
  assert.match(prerequisites, /\n {10}VERSION: \$\{\{ needs\.check\.outputs\.version \}\}\n {8}run: node scripts\/release-app-connector\.mjs "\$VERSION"\n/);
  const needs = (job: string) => (/\n {4}needs: \[?([^\]\n]*)\]?\n/.exec(job)?.[1] ?? "").split(/,\s*/);
  const waiting = [...found].filter(([, job]) => needs(job).includes("ci")).map(([name]) => name);
  assert.deepEqual(waiting, ["windows", "macos", "linux", "ios", "tui-host", "tui", "tui-start"]);
  for (const name of waiting) assert.ok(needs(found.get(name)!).includes("prerequisites"), `${name} waits for the prerequisites`);
});
