import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { BLOCKER_LABELS, main, openBlockers, parseReleaseOver } from "../scripts/release-blockers.mjs";

const root = join(import.meta.dirname, "..");
const workflows = join(root, ".github", "workflows");
const repository = "OpenCara/pikibun";
const RELEASE_WORKFLOWS = ["release.yml", "release-app.yml", "release-server.yml", "release-extensions.yml"];

function listing(label: string, page = 1) {
  return `GET https://api.github.com/repos/OpenCara/pikibun/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100&page=${page}`;
}

function github(answers: Record<string, unknown[] | number>) {
  const calls: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    calls.push(key);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer the-token");
    const answer = answers[key];
    if (answer === undefined) throw new Error(`unexpected request ${key}`);
    return typeof answer === "number" ? new Response("", { status: answer }) : Response.json(answer);
  }) as typeof fetch;
  return { fetcher, calls };
}

const env = (extra: Record<string, string> = {}) => ({ GITHUB_REPOSITORY: repository, GH_TOKEN: "the-token", ...extra });

const openP0 = { number: 823, title: "Hosts forget tokens a browser trusted" };
const blocker = { number: 840, title: "The app's update loops" };
const pullRequest = { number: 841, title: "Fix the update loop", pull_request: { url: "https://api.github.com/repos/OpenCara/pikibun/pulls/841" } };

function logs(t: TestContext) {
  const logged: string[] = [];
  t.mock.method(console, "log", (line: string) => { logged.push(line); });
  return logged;
}

test("the labels that hold a release are release-blocker and priority: P0", () => {
  assert.deepEqual(BLOCKER_LABELS, ["release-blocker", "priority: P0"]);
});

test("a release fails while an issue labelled release-blocker or priority: P0 is open, naming each by number and title", async t => {
  const logged = logs(t);
  const { fetcher, calls } = github({
    [listing("release-blocker")]: [blocker, pullRequest],
    [listing("priority: P0")]: [openP0, blocker],
  });
  assert.equal(await main(env(), fetcher), 1);
  assert.deepEqual(calls, [listing("release-blocker"), listing("priority: P0")]);
  const errors = logged.filter(line => line.startsWith("::error::"));
  assert.deepEqual(errors.slice(0, 2), [
    "::error::Open release blocker: #823 Hosts forget tokens a browser trusted (priority: P0)",
    "::error::Open release blocker: #840 The app's update loops (release-blocker, priority: P0)",
  ]);
  assert.match(errors[2]!, /^::error::2 open issues hold this release: fix them first, or, to release over them knowingly, start this workflow by hand on the tag with release-over set to 823 840, or remove the label\.$/);
  assert.ok(!logged.some(line => line.includes("#841")), "a pull request with the label is not an issue");
});

test("a release goes on when no issue holds it", async t => {
  const logged = logs(t);
  const { fetcher } = github({ [listing("release-blocker")]: [pullRequest], [listing("priority: P0")]: [] });
  assert.equal(await main(env(), fetcher), 0);
  assert.deepEqual(logged, ["No open issue is labelled release-blocker or priority: P0."]);
});

test("release-over passes over the blockers it names, and only those", async t => {
  const logged = logs(t);
  const answers = { [listing("release-blocker")]: [blocker], [listing("priority: P0")]: [openP0] };
  assert.equal(await main(env({ RELEASE_OVER: "#823" }), github(answers).fetcher), 1);
  assert.ok(logged.includes("::notice::Released over #823 Hosts forget tokens a browser trusted (priority: P0), which this run was started to release over (release-over)."));
  assert.ok(logged.includes("::error::Open release blocker: #840 The app's update loops (release-blocker)"));
  assert.ok(!logged.some(line => line.startsWith("::error::Open release blocker: #823")));

  logged.length = 0;
  assert.equal(await main(env({ RELEASE_OVER: "823, 840" }), github(answers).fetcher), 0);
  assert.equal(logged.filter(line => line.startsWith("::notice::Released over")).length, 2);
  assert.ok(!logged.some(line => line.startsWith("::error::")));

  logged.length = 0;
  assert.equal(await main(env({ RELEASE_OVER: "999" }), github({ [listing("release-blocker")]: [], [listing("priority: P0")]: [] }).fetcher), 0);
  assert.ok(logged.includes("::warning::release-over names #999, which is not an open issue labelled release-blocker or priority: P0."));
});

test("release-over takes issue numbers only", () => {
  assert.deepEqual(parseReleaseOver(""), []);
  assert.deepEqual(parseReleaseOver(undefined), []);
  assert.deepEqual(parseReleaseOver(" #823,830 823\n"), [823, 830]);
  assert.throws(() => parseReleaseOver("823 all"), /release-over takes issue numbers, such as "823 830": not "all"/);
  assert.throws(() => parseReleaseOver("0"), /not "0"/);
});

test("a release fails when GitHub doesn't list the open issues, rather than go out unchecked", async () => {
  const { fetcher } = github({ [listing("release-blocker")]: 403 });
  await assert.rejects(main(env(), fetcher), /GitHub answered HTTP 403 for the open issues labelled release-blocker/);
  await assert.rejects(main({ GH_TOKEN: "the-token" }, fetcher), /Set GITHUB_REPOSITORY/);
});

test("every page of a label's open issues is read", async () => {
  const many = Array.from({ length: 100 }, (_, index) => ({ number: 1000 + index, title: `Issue ${index}` }));
  const { fetcher, calls } = github({
    [listing("release-blocker")]: many,
    [listing("release-blocker", 2)]: [{ number: 2000, title: "The last one" }],
    [listing("priority: P0")]: [],
  });
  const blockers = await openBlockers({ repository, token: "the-token", fetcher });
  assert.equal(blockers.length, 101);
  assert.deepEqual(blockers.at(-1), { number: 2000, title: "The last one", labels: ["release-blocker"] });
  assert.deepEqual(calls, [listing("release-blocker"), listing("release-blocker", 2), listing("priority: P0")]);
});

function job(workflow: string, name: string): string {
  const body = workflow.slice(workflow.search(/^jobs:\n/m));
  const heads = [...body.matchAll(/^ {2}([a-z][a-z0-9-]*):\n/gm)];
  const index = heads.findIndex(head => head[1] === name);
  assert.ok(index >= 0, `no job ${name}`);
  return body.slice(heads[index]!.index, heads[index + 1]?.index);
}

test("every release workflow's check refuses while a release blocker is open, before anything is built", async () => {
  const check = await readFile(join(workflows, "release-check.yml"), "utf8");
  assert.match(check, /^permissions:\n {2}contents: read\n {2}issues: read\n/m, "release-check.yml may read the issues");
  assert.match(check, /^ {6}release-over:\n {8}description: .+\n {8}required: false\n {8}type: string\n/m);
  const steps = job(check, "check").split(/^ {6}- /m);
  const released = steps.findIndex(step => step.includes("id: released"));
  const blockers = steps.findIndex(step => step.includes("node scripts/release-blockers.mjs"));
  assert.ok(released > 0 && blockers > released, "the blocker check runs in the check job, after the released lookup");
  const step = steps[blockers]!;
  assert.match(step, /^ {8}if: steps\.released\.outputs\.released != 'true'$/m, "a released version's second run passes without it");
  assert.match(step, /^ {10}RELEASE_OVER: \$\{\{ inputs\.release-over \}\}$/m);
  assert.match(step, /^ {10}GH_TOKEN: \$\{\{ github\.token \}\}$/m);

  for (const file of RELEASE_WORKFLOWS) {
    const workflow = await readFile(join(workflows, file), "utf8");
    const caller = job(workflow, "check");
    assert.match(caller, /^ {4}uses: \.\/\.github\/workflows\/release-check\.yml$/m, `${file}'s check is release-check.yml`);
    assert.match(caller, /^ {4}permissions:\n {6}contents: read\n {6}issues: read\n/m, `${file} grants its check issues: read`);
    assert.match(caller, /^ {6}release-over: \$\{\{ inputs\.release-over \|\| '' \}\}$/m, `${file} passes release-over to its check`);
    assert.match(workflow, /^ {2}workflow_dispatch:\n {4}inputs:\n(?: {6}.*\n| {8}.*\n)* {6}release-over:\n {8}description: .+\n {8}type: string\n/m, `${file} takes release-over when started by hand`);
  }
});
