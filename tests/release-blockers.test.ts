import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BLOCKER_LABELS, main, openBlockers, releaseOver } from "../scripts/release-blockers.mjs";

const workflows = join(import.meta.dirname, "..", ".github", "workflows");
const repository = "OpenCara/pikibun";
const blockerList = `https://api.github.com/repos/${repository}/issues?state=open&labels=release-blocker&per_page=100`;
const p0List = `https://api.github.com/repos/${repository}/issues?state=open&labels=priority%3A%20P0&per_page=100`;

type Issue = { number: number; title: string; pull_request?: { url: string } };
type Page = () => Response;

const list = (issues: Issue[], next?: string): Page => () =>
  Response.json(issues, next ? { headers: { link: `<${next}>; rel="next", <${next}>; rel="last"` } } : undefined);

function github(pages: Record<string, Page>) {
  const asked: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    asked.push(url);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer the-token");
    const page = pages[url];
    if (!page) throw new Error(`unexpected request ${url}`);
    return page();
  }) as typeof fetch;
  return { fetcher, asked };
}

async function run(t: test.TestContext, pages: Record<string, Page>, over?: string, fetcher?: typeof fetch) {
  const logged: string[] = [];
  const log = t.mock.method(console, "log", (line: string) => { logged.push(line); });
  const stub = github(pages);
  try {
    const code = await main({ GITHUB_REPOSITORY: repository, GH_TOKEN: "the-token", RELEASE_OVER: over }, fetcher ?? stub.fetcher);
    return { code, logged, asked: stub.asked };
  } finally {
    log.mock.restore();
  }
}

const releases = { number: 837, title: "Releases: refuse to publish while an issue labelled release-blocker is open" };
const tokens = { number: 823, title: "Hosts forget tokens" };
const lends = { number: 606, title: "Lends withdrawn" };

test("open issues labelled release-blocker or priority: P0 hold the release, each named by its number and title", async t => {
  assert.deepEqual(BLOCKER_LABELS, ["release-blocker", "priority: P0"]);
  const { code, logged, asked } = await run(t, { [blockerList]: list([releases]), [p0List]: list([tokens]) });
  assert.equal(code, 1);
  assert.deepEqual(asked, [blockerList, p0List]);
  assert.deepEqual(logged.filter(line => line.startsWith("::error::")), [
    `::error::#823 "Hosts forget tokens" (priority: P0) is open, and holds this release.`,
    `::error::#837 "${releases.title}" (release-blocker) is open, and holds this release.`,
  ]);
  assert.match(logged.at(-1)!, /^2 open issues hold this release\. .*remove its label, or start this workflow by hand on the tag with release-over set to 823, 837\.$/);
});

test("with no open release blocker the release goes on", async t => {
  const { code, logged } = await run(t, { [blockerList]: list([]), [p0List]: list([]) });
  assert.equal(code, 0);
  assert.deepEqual(logged, [`No open issue is labelled "release-blocker" or "priority: P0".`]);
});

test("pull requests are left out, and an issue with both labels is one blocker", async t => {
  const pull = { number: 840, title: "A pull request labelled release-blocker", pull_request: { url: "https://api.github.com/repos/OpenCara/pikibun/pulls/840" } };
  const { fetcher } = github({ [blockerList]: list([pull, tokens]), [p0List]: list([tokens, { ...pull, number: 841 }]) });
  assert.deepEqual(await openBlockers({ repository, token: "the-token", fetcher }), [{ ...tokens, labels: ["release-blocker", "priority: P0"] }]);
  const onlyPulls = await run(t, { [blockerList]: list([pull]), [p0List]: list([]) });
  assert.equal(onlyPulls.code, 0, "a pull request with the label holds nothing");
});

test("every page of GitHub's answer is read", async t => {
  const second = `${blockerList}&page=2`;
  const third = `${blockerList}&page=3`;
  const { code, logged, asked } = await run(t, { [blockerList]: list([releases], second), [second]: list([lends], third), [third]: list([tokens]), [p0List]: list([]) });
  assert.equal(code, 1);
  assert.deepEqual(asked, [blockerList, second, third, p0List]);
  assert.deepEqual(logged.filter(line => line.startsWith("::error::")).map(line => /#(\d+)/.exec(line)?.[1]), ["606", "823", "837"]);
  const away = github({ [blockerList]: list([releases], "https://example.com/issues?page=2") });
  await assert.rejects(openBlockers({ repository, token: "the-token", fetcher: away.fetcher }), /next page is outside https:\/\/api\.github\.com/);
});

test("release-over passes over exactly the blockers it names", async t => {
  const pages = { [blockerList]: list([releases, lends]), [p0List]: list([]) };
  const one = await run(t, pages, "837");
  assert.equal(one.code, 1, "a blocker release-over doesn't name still holds the release");
  assert.deepEqual(one.logged.filter(line => /^::(error|warning)::/.test(line)), [
    `::warning::Released over #837 "${releases.title}" (release-blocker), which release-over names.`,
    `::error::#606 "Lends withdrawn" (release-blocker) is open, and holds this release.`,
  ]);
  const both = await run(t, pages, "#837, 606");
  assert.equal(both.code, 0);
  assert.equal(both.logged.filter(line => line.startsWith("::warning::Released over")).length, 2);
  assert.equal(both.logged.at(-1), "Every open release blocker is released over, as release-over asks.");
  const other = await run(t, pages, "837 999");
  assert.equal(other.code, 1, "a number that isn't a blocker passes nothing over");
  assert.ok(other.logged.includes(`::notice::release-over names #999, which is not an open issue labelled "release-blocker" or "priority: P0".`));
  assert.deepEqual(releaseOver(""), []);
  assert.deepEqual(releaseOver(" 837,#606  837\n"), [837, 606]);
  assert.throws(() => releaseOver("837; all"), /release-over takes issue numbers, such as 837 or "837, 606", not 837;, all/);
  const wrong = await run(t, {}, "all");
  assert.equal(wrong.code, 1);
  assert.deepEqual(wrong.asked, [], "a release-over that names no issue fails before asking GitHub");
});

test("where GitHub doesn't answer, the release stops rather than go on unchecked", async t => {
  const failing = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  const unreachable = await run(t, {}, undefined, failing);
  assert.equal(unreachable.code, 1);
  assert.deepEqual(unreachable.logged, [`::error::Couldn't list the open issues labelled "release-blocker" or "priority: P0" (fetch failed), so nothing is released unchecked: run this again once GitHub answers.`]);
  const refused = await run(t, { [blockerList]: list([]), [p0List]: () => new Response("", { status: 502 }) });
  assert.equal(refused.code, 1);
  assert.match(refused.logged[0]!, /GitHub answered HTTP 502 for the open issues labelled priority: P0/);
  const strange = await run(t, { [blockerList]: () => Response.json({ message: "Moved" }) });
  assert.equal(strange.code, 1);
  assert.match(strange.logged[0]!, /isn't a list/);
  await assert.rejects(main({ GH_TOKEN: "the-token" }, failing), /GITHUB_REPOSITORY/);
});

test("the check runs when started through a link, rather than pass without looking", async t => {
  const directory = await mkdtemp(join(tmpdir(), "pikibun-release-blockers-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await symlink(join(import.meta.dirname, "..", "scripts", "release-blockers.mjs"), join(directory, "linked.mjs"));
  assert.throws(() => execFileSync(process.execPath, [join(directory, "linked.mjs")], { stdio: "pipe", env: { ...process.env, GITHUB_REPOSITORY: "" } }), /Set GITHUB_REPOSITORY/);
});

function section(workflow: string, start: RegExp): string {
  const at = workflow.search(start);
  assert.ok(at >= 0, `no ${start}`);
  const lines = workflow.slice(at).split("\n");
  const indent = (line: string) => line.length - line.trimStart().length;
  const end = lines.findIndex((line, index) => index > 0 && line.trim() !== "" && indent(line) <= indent(lines[0]!));
  return `${lines.slice(0, end < 0 ? undefined : end).join("\n")}\n`;
}

function jobs(workflow: string): Map<string, string> {
  const body = workflow.slice(workflow.search(/^jobs:\n/m));
  const found = new Map<string, string>();
  const heads = [...body.matchAll(/^ {2}([a-z][a-z0-9-]*):\n/gm)];
  heads.forEach((head, index) => found.set(head[1]!, body.slice(head.index, heads[index + 1]?.index)));
  return found;
}

test("every release workflow's check looks for open blockers with issues: read, and a run by hand takes release-over", async () => {
  for (const file of ["release.yml", "release-app.yml", "release-server.yml", "release-extensions.yml"]) {
    const workflow = await readFile(join(workflows, file), "utf8");
    const check = jobs(workflow).get("check") ?? "";
    assert.match(check, /\n {4}permissions:\n {6}contents: read\n {6}issues: read\n/, `${file}'s check reads issues`);
    assert.match(check, /\n {4}uses: \.\/\.github\/workflows\/release-check\.yml\n/, `${file}'s check is release-check.yml`);
    assert.match(check, /\n {6}release-over: \$\{\{ inputs\.release-over \|\| '' \}\}\n/, `${file} passes release-over on`);
    const dispatch = section(workflow, /^ {2}workflow_dispatch:\n/m);
    assert.match(dispatch, /\n {6}release-over:\n {8}description: .*\n {8}type: string\n {8}default: ""\n/, `${file} takes release-over when started by hand`);
  }
  const shared = await readFile(join(workflows, "release-check.yml"), "utf8");
  assert.match(section(shared, /^permissions:\n/m), /^permissions:\n {2}contents: read\n {2}issues: read\n/);
  assert.match(section(shared, /^ {6}release-over:\n/m), /\n {8}type: string\n/);
  const steps = jobs(shared).get("check") ?? "";
  const released = steps.indexOf("      - name: Released already\n");
  const blockers = steps.indexOf("      - name: No open release blocker\n");
  assert.ok(released > 0 && blockers > released, "the blockers are looked for once the version is known not to be released");
  assert.equal(steps.slice(blockers), [
    "      - name: No open release blocker",
    "        if: steps.released.outputs.released != 'true'",
    "        env:",
    "          RELEASE_OVER: ${{ inputs.release-over }}",
    "          GH_TOKEN: ${{ github.token }}",
    "        run: node scripts/release-blockers.mjs",
    "",
  ].join("\n"), "a version released already skips it, so a second run of its tag still passes");
});
