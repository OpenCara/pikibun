import assert from "node:assert/strict";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { after, type TestContext } from "node:test";
import { GitHubApi, GitHubMemory } from "../apps/runner/src/mesh/github.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import type { HostFacet } from "../apps/runner/src/mesh/host-settings.js";
import { defaultHostConfig } from "../packages/shared/src/host-config.js";
import type { HostedSession } from "../apps/runner/src/mesh/runtime.js";
import { RunnerError } from "../apps/runner/src/protocol.js";
import { decodeMeshCode } from "../packages/shared/src/mesh.js";
import { meshRepositoryValue, repositorySettingKey } from "../packages/shared/src/mesh-workspace.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const bounded = { timeout: 120_000 };
const token = "ghp_the_hosts_token";
const headSha = "c".repeat(40);
const mergedSha = "d".repeat(40);
const createdAt = "2026-10-01T00:00:00Z";
const api = "https://api.github.com/repos/owner/repo";

setTimeout(() => { process.stderr.write("tests/mesh-github.test.ts: still running after 600s\n"); process.exit(1); }, 600_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-github.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

const refused = (status: number, text: RegExp) => (error: unknown) => error instanceof RunnerError && error.status === status && text.test(error.message);

type Route = (init?: RequestInit) => Response;

function github(t: TestContext, routes: Record<string, Route>, wanted = token): { calls: string[] } {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    assert.equal(init?.redirect, "manual");
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${wanted}`);
    const route = routes[`${method} ${url}`] ?? (method === "GET" ? routes[url] : undefined);
    assert.ok(route, `unexpected GitHub call ${method} ${url}`);
    return route(init);
  });
  return { calls };
}

const comments = (from: number, count: number) => Array.from({ length: count }, (_, index) => ({
  id: from + index, user: { login: "commenter" }, created_at: createdAt, body: `comment ${from + index}`, html_url: `https://github.com/owner/repo/pull/5#issuecomment-${from + index}`,
}));

test("a host reads a pull request with its reviews, review comments and checks, bounded as the Pikibun server bounded it", bounded, async t => {
  const hunk = `${"h".repeat(10)}${"line\n".repeat(300)}`;
  const { calls } = github(t, {
    [`${api}/issues/5`]: () => Response.json({ html_url: "https://github.com/owner/repo/pull/5", title: "Fix it", state: "open", user: { login: "author" },
      created_at: createdAt, body: "b".repeat(16005), labels: [{ name: "bug" }, "plain"], pull_request: { url: `${api}/pulls/5` } }),
    [`${api}/issues/5/comments?per_page=100&page=1`]: () => Response.json(comments(1, 100), { headers: {
      Link: `<https://api.github.com/repositories/7/issues/5/comments?per_page=100&page=2>; rel="next", <https://api.github.com/repositories/7/issues/5/comments?per_page=100&page=3>; rel="last"`,
    } }),
    [`${api}/issues/5/comments?per_page=100&page=2`]: () => Response.json(comments(101, 100)),
    [`${api}/issues/5/comments?per_page=100&page=3`]: () => Response.json(comments(201, 30)),
    [`${api}/pulls/5`]: () => Response.json({ draft: false, merged: false, mergeable: true, mergeable_state: "clean",
      head: { ref: "feature", sha: headSha, repo: { full_name: "owner/repo" } }, base: { ref: "main", sha: "a".repeat(40) } }),
    [`${api}/pulls/5/reviews?per_page=100&page=1`]: () => Response.json([{ id: 11, user: { login: "reviewer" }, state: "CHANGES_REQUESTED",
      submitted_at: createdAt, commit_id: headSha, body: "Please fix", html_url: "https://github.com/owner/repo/pull/5#pullrequestreview-11" }]),
    [`${api}/pulls/5/comments?per_page=100&page=1`]: () => Response.json([{ id: 21, user: { login: "reviewer" }, created_at: createdAt,
      path: "src/a.ts", line: 12, original_line: 10, commit_id: headSha, body: "Off by one", diff_hunk: hunk, html_url: "https://github.com/owner/repo/pull/5#discussion_r21" }]),
    [`${api}/commits/${headSha}/check-runs?per_page=100&page=1`]: () => Response.json({ total_count: 101,
      check_runs: Array.from({ length: 100 }, (_, index) => ({ name: `run-${index + 1}`, status: "completed", conclusion: "success" })) }),
    [`${api}/commits/${headSha}/check-runs?per_page=100&page=2`]: () => Response.json({ total_count: 101, check_runs: [{ name: "test", status: "completed", conclusion: "failure" }] }),
    [`${api}/commits/${headSha}/status?per_page=100&page=1`]: () => Response.json({ state: "pending", total_count: 2, statuses: [{ context: "ci/legacy", state: "pending" }, { context: "ci/lint", state: "success" }] }),
    [`${api}/issues/6`]: () => Response.json({ message: "Not Found" }, { status: 404 }),
    [`${api}/issues/8`]: () => Response.json({ html_url: "https://github.com/owner/repo/issues/8", title: "Long thread", state: "open", user: { login: "author" }, created_at: createdAt, body: "€".repeat(16000), labels: [] }),
    [`${api}/issues/8/comments?per_page=100&page=1`]: () => Response.json(comments(1, 100).map(item => ({ ...item, body: "é".repeat(1000) }))),
  });
  const reads = new GitHubApi(token, new GitHubMemory());
  const view = await reads.readIssue("owner/repo", 5);
  assert.deepEqual([view.repository, view.number, view.url, view.title, view.state, view.author, view.createdAt, view.labels],
    ["owner/repo", 5, "https://github.com/owner/repo/pull/5", "Fix it", "open", "author", createdAt, ["bug", "plain"]]);
  assert.equal(view.body, `${"b".repeat(16000)}\n… 5 more characters`);
  assert.equal(view.comments.length, 100);
  assert.deepEqual([view.comments[0]!.id, view.comments.at(-1)!.id], [131, 230], "of a long thread the newest hundred comments are read");
  assert.deepEqual(view.omitted, { comments: 130, checks: 3 });
  const pull = view.pullRequest!;
  assert.deepEqual([pull.draft, pull.merged, pull.mergeable, pull.mergeableState, pull.head, pull.base],
    [false, false, true, "clean", { ref: "feature", sha: headSha, repository: "owner/repo" }, { ref: "main", sha: "a".repeat(40) }]);
  assert.deepEqual(pull.reviews, [{ id: 11, author: "reviewer", state: "CHANGES_REQUESTED", submittedAt: createdAt, commit: headSha, body: "Please fix", url: "https://github.com/owner/repo/pull/5#pullrequestreview-11" }]);
  assert.equal(pull.reviewComments[0]!.diffHunk, `… ${hunk.length - 1500} earlier characters\n${hunk.slice(-1500)}`);
  assert.deepEqual(pull.checks.slice(0, 2), [{ name: "test", status: "completed", conclusion: "failure" }, { name: "ci/legacy", status: "pending", conclusion: null }], "checks that didn't pass come first");
  assert.equal(pull.checks.length, 100);
  await assert.rejects(reads.readIssue("owner/repo", 6), refused(404, /no such issue or pull request/));
  const long = await reads.readIssue("owner/repo", 8);
  assert.ok(new TextEncoder().encode(JSON.stringify(long)).length <= 96 * 1024 && (long.omitted?.comments ?? 0) > 0, "a view too large for the read limit loses its oldest comments");
  assert.ok(calls.every(call => call.startsWith("GET ")));
});

test("a host remembers what GitHub said didn't change, and stops asking while its credential's rate limit is used up", bounded, async t => {
  let asked = 0;
  let limited = false;
  github(t, {
    [`${api}/issues/9`]: init => {
      asked++;
      if (limited) return Response.json({ message: "API rate limit exceeded" }, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600) } });
      if (new Headers(init?.headers).get("if-none-match") === "\"v1\"") return new Response(null, { status: 304 });
      return Response.json({ html_url: "https://github.com/owner/repo/issues/9", title: "Kept", state: "open", user: { login: "author" }, created_at: createdAt, body: "", labels: [] }, { headers: { etag: "\"v1\"" } });
    },
    [`${api}/issues/9/comments?per_page=100&page=1`]: () => Response.json([]),
  });
  const memory = new GitHubMemory();
  assert.equal((await new GitHubApi(token, memory).readIssue("owner/repo", 9)).title, "Kept");
  assert.equal((await new GitHubApi(token, memory).readIssue("owner/repo", 9)).title, "Kept", "an answer GitHub says is unchanged is the one remembered");
  assert.equal(asked, 2);
  limited = true;
  await assert.rejects(new GitHubApi(token, memory).readIssue("owner/repo", 9), refused(429, /rate limit .* is used up until \d\d:\d\d UTC/));
  await assert.rejects(new GitHubApi(token, memory).readIssue("owner/repo", 9), refused(429, /rate limit/));
  assert.equal(asked, 3, "nothing is asked while the limit lasts");
  limited = false;
  assert.equal((await new GitHubApi("ghp_another", new GitHubMemory()).readIssue("owner/repo", 9).catch(() => ({ title: "refused" }))).title, "refused", "another credential isn't this one");
});

test("a host says why GitHub refuses its credential a repository, and how to lift an organization's OAuth app restrictions", bounded, async t => {
  let answer: () => Response = () => Response.json({ message: "Although you appear to have the correct authorization credentials, the `owner` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited." }, { status: 403 });
  github(t, { [api]: () => answer(), [`${api}/issues/9`]: () => answer() });
  const reads = new GitHubApi(token, new GitHubMemory());
  const restricted = refused(403, /cannot read this repository: the owner organization restricts OAuth apps.*github\.com\/organizations\/owner\/settings\/oauth_application_policy.*--repository "owner\/\*"/);
  await assert.rejects(reads.repository("owner/repo"), restricted, "looking the repository up");
  await assert.rejects(reads.readIssue("owner/repo", 9), restricted, "and reading in it");
  answer = () => Response.json({ message: "Resource protected by organization\nSAML enforcement." }, { status: 403 });
  await assert.rejects(reads.repository("owner/repo"), refused(403, /cannot read this repository: Resource protected by organization SAML enforcement$/), "another reason is GitHub's own");
  answer = () => new Response("<html>", { status: 403 });
  await assert.rejects(reads.repository("owner/repo"), refused(403, /cannot read this repository$/), "an answer that gives none is still a refusal");
});

test("a host comments, opens an issue once and merges a pull request, and says what GitHub left unknown", bounded, async t => {
  let issues: { number: number; title: string; user: { id: number }; created_at: string }[] = [];
  let merge: () => Response = () => Response.json({ merged: true, sha: mergedSha });
  let pullState: Record<string, unknown> = { merged: false, state: "open", head: { sha: headSha } };
  const { calls } = github(t, {
    "https://api.github.com/user": () => Response.json({ id: 42, login: "ada" }),
    [`POST ${api}/issues/5/comments`]: init => Response.json({ id: 77, html_url: "https://github.com/owner/repo/pull/5#issuecomment-77", echoed: JSON.parse(String(init?.body)).body }, { status: 201 }),
    [`POST ${api}/issues/6/comments`]: () => Response.json({ message: "Issue is locked." }, { status: 403 }),
    [`POST ${api}/issues`]: init => {
      const made = { number: 12, title: JSON.parse(String(init?.body)).title as string, user: { id: 42 }, created_at: new Date().toISOString() };
      issues = [made];
      return Response.json(made, { status: 201 });
    },
    [`PUT ${api}/pulls/5/merge`]: () => merge(),
    [`${api}/pulls/5`]: () => Response.json(pullState),
  });
  const routes = (path: string) => path.startsWith(`${api}/issues?state=open`);
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => (routes(String(input)) ? Response.json(issues) : real(input, init)));
  const memory = new GitHubMemory();
  const writes = new GitHubApi(token, memory);
  assert.deepEqual(await writes.comment("owner/repo", 5, "Looks good"), { id: 77, url: "https://github.com/owner/repo/pull/5#issuecomment-77" });
  await assert.rejects(writes.comment("owner/repo", 6, "No"), refused(422, /did not take the comment on owner\/repo#6: Issue is locked$/));

  assert.deepEqual(await writes.openIssue("owner/repo", "A bug", "Steps"), { number: 12, url: "https://github.com/owner/repo/issues/12" });
  await assert.rejects(writes.openIssue("owner/repo", "A bug", "Steps again"), refused(422, /owner\/repo#12 was opened with this exact title 1 minute ago/), "the same title isn't opened twice within a quarter of an hour");
  assert.equal(calls.filter(call => call === `POST ${api}/issues`).length, 1);

  assert.deepEqual(await writes.merge("owner/repo", 5, headSha, "squash"), { sha: mergedSha, url: "https://github.com/owner/repo/pull/5" });
  merge = () => Response.json({ message: "Pull Request is not mergeable" }, { status: 405 });
  await assert.rejects(writes.merge("owner/repo", 5, headSha, "squash"), refused(422, /did not merge owner\/repo#5: Pull Request is not mergeable$/));
  merge = () => new Response("bad gateway", { status: 502 });
  await assert.rejects(writes.merge("owner/repo", 5, headSha, "squash"), refused(422, /isn't merged: it is still open at cccccccccccc/), "an outcome GitHub didn't confirm is read back");
  pullState = { merged: true, merge_commit_sha: mergedSha, head: { sha: headSha } };
  assert.deepEqual(await new GitHubApi(token, new GitHubMemory()).merge("owner/repo", 5, headSha, "squash"), { sha: mergedSha, url: "https://github.com/owner/repo/pull/5" }, "and a merge that did happen is reported as one");
});

test("an unclear comment is looked for on GitHub's clock, read again before giving up, and never said safe to post again", bounded, async t => {
  const onGitHub = Date.parse("2026-10-01T00:10:00Z");
  const empty = () => Response.json([], { headers: { date: new Date(onGitHub).toUTCString() } });
  let listings: (() => Response)[] = [];
  let posted: () => Response = () => new Response("bad gateway", { status: 502 });
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url === "https://api.github.com/user") return Response.json({ id: 42, login: "ada" });
    if (method === "POST" && url === `${api}/issues/5/comments`) return posted();
    assert.equal(url, `${api}/issues/5/comments?per_page=100&page=1`);
    return (listings.shift() ?? empty)();
  });
  const listed = (items: { id: number; user: number; body: string; created: string }[], date = onGitHub) => () => Response.json(
    items.map(item => ({ id: item.id, user: { id: item.user }, body: item.body, created_at: item.created, html_url: `https://github.com/owner/repo/pull/5#issuecomment-${item.id}` })),
    { headers: { date: new Date(date).toUTCString() } });
  const failing = () => new Response("bad gateway", { status: 502 });
  const waits: number[] = [];
  const wait = async (ms: number) => { waits.push(ms); };
  const fresh = () => new GitHubApi(token, new GitHubMemory());
  const posts = () => calls.filter(call => call === `POST ${api}/issues/5/comments`).length;
  const reads = () => calls.filter(call => call.startsWith(`GET ${api}/issues/5/comments?`)).length;
  const url = (id: number) => `https://github.com/owner/repo/pull/5#issuecomment-${id}`;

  listings = [listed([
    { id: 80, user: 7, body: "Fixed in abc", created: "2026-10-01T00:09:59Z" },
    { id: 81, user: 42, body: "Fixed in abc", created: "2026-10-01T00:08:00Z" },
    { id: 82, user: 42, body: "Fixed in abc", created: "2026-10-01T00:10:01Z" },
  ])];
  assert.deepEqual(await fresh().comment("owner/repo", 5, "Fixed in abc", () => onGitHub, wait), { id: 82, url: url(82) },
    "this account's comment with this body made since the attempt started is the one GitHub didn't confirm");
  assert.deepEqual(waits, [], "found at the first read, nothing is waited for");

  listings = [listed([{ id: 85, user: 42, body: "Ahead", created: "2026-10-01T00:10:02Z" }])];
  assert.deepEqual(await fresh().comment("owner/repo", 5, "Ahead", () => onGitHub + 2 * 60_000, wait), { id: 85, url: url(85) },
    "a host clock two minutes ahead doesn't hide the comment: the attempt is placed on GitHub's clock by its Date header");

  const earlier = listed([{ id: 83, user: 42, body: "LGTM", created: "2026-10-01T00:09:30Z" }]);
  listings = [earlier, earlier, earlier];
  await assert.rejects(fresh().comment("owner/repo", 5, "LGTM", () => onGitHub - 60_000, wait), refused(502, /none with this body from this account has appeared there after 15 seconds/),
    "with the host's clock a minute behind, the same body posted before this attempt isn't taken for it");

  waits.length = 0;
  listings = [empty, listed([{ id: 86, user: 42, body: "Late", created: "2026-10-01T00:10:04Z" }])];
  assert.deepEqual(await fresh().comment("owner/repo", 5, "Late", () => onGitHub, wait), { id: 86, url: url(86) }, "a comment that lands a few seconds late is found by the next read");
  assert.deepEqual(waits, [5_000]);

  waits.length = 0;
  const memory = new GitHubMemory();
  const before = posts();
  listings = [empty, empty, empty];
  await assert.rejects(new GitHubApi(token, memory).comment("owner/repo", 5, "Unseen", () => onGitHub, wait),
    error => refused(502, /after 15 seconds\. It may still appear: look at the thread before commenting again/)(error) && !/safe/.test((error as Error).message),
    "none found after reading again isn't taken for nothing posted");
  assert.deepEqual(waits, [5_000, 10_000]);
  listings = [listed([{ id: 87, user: 42, body: "Unseen", created: "2026-10-01T00:10:20Z" }], onGitHub + 60_000)];
  assert.deepEqual(await new GitHubApi(token, memory).comment("owner/repo", 5, "Unseen", () => onGitHub + 60_000, wait), { id: 87, url: url(87) },
    "posting the same body again looks first, and reports the earlier one that landed in the meantime");
  assert.equal(posts(), before + 1, "so it isn't posted twice");

  listings = [empty, empty, empty];
  await assert.rejects(new GitHubApi(token, memory).comment("owner/repo", 5, "Twice", () => onGitHub, wait), refused(502, /after 15 seconds/));
  listings = [failing];
  const blocked = posts();
  await assert.rejects(new GitHubApi(token, memory).comment("owner/repo", 5, "Twice", () => onGitHub + 60_000, wait),
    refused(502, /An earlier comment with this exact body on owner\/repo#5 was left unconfirmed.*Nothing was posted/), "where that can't be checked, nothing is posted");
  assert.equal(posts(), blocked);
  posted = () => Response.json({ id: 88, html_url: url(88) }, { status: 201 });
  listings = [empty];
  assert.deepEqual(await new GitHubApi(token, memory).comment("owner/repo", 5, "Twice", () => onGitHub + 60_000, wait), { id: 88, url: url(88) },
    "where the earlier one isn't there, the comment is posted");
  assert.equal(posts(), blocked + 1);
  const settled = reads();
  assert.deepEqual(await new GitHubApi(token, memory).comment("owner/repo", 5, "Twice", () => onGitHub + 90_000, wait), { id: 88, url: url(88) });
  assert.equal(reads(), settled, "once one is confirmed, the next posts without looking first");

  posted = () => new Response("bad gateway", { status: 502 });
  listings = [empty, empty, empty];
  await assert.rejects(new GitHubApi(token, memory).comment("owner/repo", 5, "Stale", () => onGitHub, wait), refused(502, /after 15 seconds/));
  posted = () => Response.json({ id: 89, html_url: url(89) }, { status: 201 });
  const stale = reads();
  assert.deepEqual(await new GitHubApi(token, memory).comment("owner/repo", 5, "Stale", () => onGitHub + 11 * 60_000, wait), { id: 89, url: url(89) });
  assert.equal(reads(), stale, "an unclear attempt is looked for first only for ten minutes");

  posted = () => new Response("bad gateway", { status: 502 });
  listings = [empty, empty, empty];
  await assert.rejects(new GitHubApi(token, memory).comment("owner/repo", 5, "Thrice", () => onGitHub, wait), refused(502, /after 15 seconds/));
  listings = [empty, empty, empty, empty];
  await assert.rejects(new GitHubApi(token, memory).comment("owner/repo", 5, "Thrice", () => onGitHub + 5 * 60_000, wait), refused(502, /after 15 seconds/));
  const third = posts();
  listings = [listed([{ id: 90, user: 42, body: "Thrice", created: "2026-10-01T00:10:03Z" }], onGitHub + 8 * 60_000)];
  assert.deepEqual(await new GitHubApi(token, memory).comment("owner/repo", 5, "Thrice", () => onGitHub + 8 * 60_000, wait), { id: 90, url: url(90) },
    "after two unclear attempts, the first one landing late is still found: the earliest start is kept");
  assert.equal(posts(), third);
  listings = [empty, empty, empty];
  await assert.rejects(new GitHubApi(token, memory).comment("owner/repo", 5, "Kept", () => onGitHub, wait), refused(502, /after 15 seconds/));
  listings = [empty, empty, empty, empty];
  await assert.rejects(new GitHubApi(token, memory).comment("owner/repo", 5, "Kept", () => onGitHub + 9 * 60_000, wait), refused(502, /after 15 seconds/));
  const kept = reads();
  listings = [empty];
  posted = () => Response.json({ id: 91, html_url: url(91) }, { status: 201 });
  await new GitHubApi(token, memory).comment("owner/repo", 5, "Kept", () => onGitHub + 15 * 60_000, wait);
  assert.equal(reads(), kept + 1, "the ten minutes run from the latest unclear attempt");

  posted = () => Response.json({ html_url: url(84) }, { status: 201 });
  listings = [empty, empty, empty];
  await assert.rejects(fresh().comment("owner/repo", 5, "Created", () => onGitHub, wait), refused(502, /said it created the comment on owner\/repo#5 but didn't return it/),
    "a comment GitHub said it created is never said not to be posted");
  posted = () => new Response("bad gateway", { status: 502 });
  listings = [failing, failing, failing];
  await assert.rejects(fresh().comment("owner/repo", 5, "Unread", () => onGitHub, wait), refused(502, /could not confirm the outcome, and its comments couldn't be read/),
    "a read that fails too leaves it unknown");
});

test("git_push's pull request goes to the branch's open one whatever its base, and refuses another base for it", bounded, async t => {
  let pulls: Record<string, unknown>[] = [];
  const pull = (number: number, base: string, draft: boolean) => ({ number, html_url: `https://github.com/owner/repo/pull/${number}`, draft, node_id: `PR_node${number}`,
    head: { ref: "step", repo: { full_name: "owner/repo" } }, base: { ref: base } });
  const { calls } = github(t, {
    [api]: () => Response.json({ id: 7, full_name: "owner/repo", default_branch: "main" }),
    [`POST ${api}/pulls`]: init => {
      const body = JSON.parse(String(init?.body)) as { base: string; draft?: boolean };
      pulls = [pull(41, body.base, body.draft === true)];
      return Response.json(pulls[0], { status: 201 });
    },
    [`PATCH ${api}/pulls/40`]: init => Response.json(JSON.parse(String(init?.body))),
    "POST https://api.github.com/graphql": () => Response.json({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }),
  });
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith(`${api}/pulls?state=open`)) return real(input, init);
    calls.push(`GET ${String(input)}`);
    return Response.json(pulls);
  });
  const writes = new GitHubApi(token, new GitHubMemory());
  const asked = { head: "step", title: "Step one", body: "Ready" };
  pulls = [pull(40, "cutover", true)];
  assert.deepEqual(await writes.openPullRequest("owner/repo", { ...asked, draft: false }), { url: "https://github.com/owner/repo/pull/40", number: 40, draft: false, created: false },
    "a draft against a branch other than the default one is made ready when base is left out");
  assert.ok(calls.includes(`PATCH ${api}/pulls/40`) && calls.includes("POST https://api.github.com/graphql"));
  assert.ok(!calls.includes(`POST ${api}/pulls`) && !calls.includes(`GET ${api}`), "and nothing is opened against the default branch");
  pulls = [pull(40, "cutover", false)];
  assert.deepEqual(await writes.openPullRequest("owner/repo", { ...asked, base: "cutover" }), { url: "https://github.com/owner/repo/pull/40", number: 40, draft: false, created: false });
  await assert.rejects(writes.openPullRequest("owner/repo", { ...asked, base: "main", draft: false }),
    refused(409, /^step already has an open pull request against another base: owner\/repo#40 against cutover \(https:\/\/github\.com\/owner\/repo\/pull\/40\)\. Nothing was opened/));
  pulls = [pull(40, "cutover", false), pull(39, "main", false)];
  await assert.rejects(writes.openPullRequest("owner/repo", asked), refused(409, /^step has 2 open pull requests: owner\/repo#40 against cutover .*, owner\/repo#39 against main .*give base to say which one$/));
  assert.equal((await writes.openPullRequest("owner/repo", { ...asked, base: "main" })).number, 39, "with base given, the one against it is used");
  assert.ok(!calls.includes(`POST ${api}/pulls`));
  pulls = [];
  assert.deepEqual(await writes.openPullRequest("owner/repo", { ...asked, draft: true }), { url: "https://github.com/owner/repo/pull/41", number: 41, draft: true, created: true },
    "with none open, one is opened against the default branch");
  assert.ok(calls.includes(`GET ${api}`));
  await assert.rejects(writes.openPullRequest("owner/repo", { ...asked, head: "main" }), refused(400, /base must differ from the pushed branch/));
});

test("on github.com, a branch's pull request is found whatever its state: the open one first, then the newest, and never a fork's", bounded, async t => {
  let pulls: Record<string, unknown>[] = [];
  const asked: string[] = [];
  const pull = (number: number, fields: Record<string, unknown>, from = "owner/repo") => ({ number, html_url: `https://github.com/owner/repo/pull/${number}`, draft: false, merged_at: null,
    head: { ref: "step", repo: { full_name: from } }, base: { ref: "main" }, ...fields });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(`${init?.method ?? "GET"} ${String(input)}`);
    return Response.json(pulls);
  });
  const find = () => new GitHubApi(token, new GitHubMemory()).branchPull("owner/repo", "step");
  assert.equal(await find(), null);
  pulls = [pull(9, { state: "open" }, "fork/repo")];
  assert.equal(await find(), null, "a fork's branch of that name isn't this one");
  const merged = pull(8, { state: "closed", merged_at: "2026-12-01T00:00:00Z" });
  pulls = [merged, pull(7, { state: "closed" })];
  assert.deepEqual(await find(), { url: "https://github.com/owner/repo/pull/8", number: 8, state: "merged" });
  pulls = [merged, pull(7, { state: "open", draft: true })];
  assert.deepEqual(await find(), { url: "https://github.com/owner/repo/pull/7", number: 7, state: "draft" });
  assert.ok(asked.every(call => call.startsWith(`GET ${api}/pulls?state=all&`) && call.endsWith("&head=owner%3Astep")));
});

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, facet?: HostFacet): Promise<Host> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-github-host-")));
  await chmod(directory, 0o700);
  const mesh = await HostMesh.start(directory, { ...loopback, syncMs: 3_600_000, name, ...(facet ? { host: facet } : {}) });
  t.after(async () => {
    await mesh.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  return Object.assign(mesh, { directory });
}

test("a host's GitHub tools reach its workspace's github.com repositories only, with the credential that serves the session", bounded, async t => {
  const [a, b] = await Promise.all([host(t, "Host"), host(t, "Bo")]);
  const ws = await a.logs.foundWorkspace("Team");
  const code = decodeMeshCode(await a.logs.inviteCode(ws, "collaborator"));
  assert.ok(code?.kind === "join");
  await b.logs.join(code);
  for (let attempt = 0; !(await a.logs.members(ws)).some(member => member.person === b.person && member.devices > 0); attempt++) {
    assert.ok(attempt < 400, "the member joining");
    await delay(50);
  }
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000aa"), meshRepositoryValue({ provider: "github", host: "github.com", fullName: "owner/repo" }));
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000bb"), meshRepositoryValue({ provider: "gitlab", host: "gitlab.com", fullName: "owner/repo" }));
  const authority = a.sessions.authority();
  const session = (owner: string): HostedSession => ({ id: `s${"3".repeat(32)}`, workspace: ws, owner, title: "Work", createdAt: new Date().toISOString(), model: { provider: "faux", modelId: "faux-1" } });
  const [mine, theirs] = [session(a.person), session(b.person)];
  const request = (issue: number) => ({ sessionId: mine.id, actorId: a.person, admissionId: "admission", callId: "call", repository: "Owner/Repo", issue });
  const effect = { sessionId: mine.id, actorId: a.person, approvalId: "approval", admissionId: "admission" };
  const { calls } = github(t, {
    [`${api}/issues/9`]: () => Response.json({ html_url: "https://github.com/owner/repo/issues/9", title: "Read", state: "open", user: { login: "author" }, created_at: createdAt, body: "", labels: [] }),
    [`${api}/issues/9/comments?per_page=100&page=1`]: () => Response.json([]),
    [`POST ${api}/issues/9/comments`]: () => Response.json({ id: 5, html_url: "https://github.com/owner/repo/issues/9#issuecomment-5" }, { status: 201 }),
  });

  await assert.rejects(authority.githubRead(mine, request(9)), refused(409, /holds no credential for github\.com/));
  assert.equal(calls.length, 0, "with no credential GitHub is asked nothing");
  const credential = await a.sessions.credentials.add({ host: "github.com", token, account: "ada" });
  assert.equal((await authority.githubRead(mine, request(9))).title, "Read", "a repository is named without regard to case, and read by the name the workspace gave it");
  await assert.rejects(authority.githubRead(mine, { ...request(9), repository: "other/place" }), refused(403, /other\/place is not a github\.com repository of this workspace/));
  await assert.rejects(authority.githubComment(mine, { ...effect, repository: "other/place", issue: 1, body: "x" }), refused(403, /not a github\.com repository/));
  assert.deepEqual(await authority.githubComment(mine, { ...effect, repository: "owner/repo", issue: 9, body: "Done" }), { id: 5, url: "https://github.com/owner/repo/issues/9#issuecomment-5" });

  await assert.rejects(authority.githubRead(theirs, request(9)), refused(409, /Neither this host nor a host that is up keeps a credential for github\.com that this session may use/));
  const lend = (writes: boolean) => a.logs.lendCredential(ws, { id: credential.id, provider: "github", host: "github.com", account: "ada", writes }, true);
  await lend(false);
  assert.equal((await authority.githubRead(theirs, request(9))).title, "Read", "a credential lent to read reads for another member's session");
  await assert.rejects(authority.githubComment(theirs, { ...effect, repository: "owner/repo", issue: 9, body: "No" }), refused(409, /keeps a credential for github\.com that writes that this session may use/));
  await lend(true);
  assert.equal((await authority.githubComment(theirs, { ...effect, repository: "owner/repo", issue: 9, body: "Yes" })).id, 5);
  assert.ok(!JSON.stringify((await a.logs.store.workspace(ws))!.offers).includes(token));
});

test("a host whose person turned on its Git credentials opens an issue for their session with Git's credential helper, and for nobody else's", bounded, async t => {
  let gitCredentials = false;
  const facet = { unsandboxed: false, config: async () => ({ ...defaultHostConfig, gitCredentials }) } as unknown as HostFacet;
  const [a, b] = await Promise.all([host(t, "Host", facet), host(t, "Bo")]);
  const ws = await a.logs.foundWorkspace("Team");
  const code = decodeMeshCode(await a.logs.inviteCode(ws, "collaborator"));
  assert.ok(code?.kind === "join");
  await b.logs.join(code);
  for (let attempt = 0; !(await a.logs.members(ws)).some(member => member.person === b.person && member.devices > 0); attempt++) {
    assert.ok(attempt < 400, "the member joining");
    await delay(50);
  }
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000aa"), meshRepositoryValue({ provider: "github", host: "github.com", fullName: "owner/repo" }));
  const helped = "gho_from_the_credential_helper";
  const saved = Object.fromEntries(["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_KEY_1", "GIT_CONFIG_VALUE_1"].map(name => [name, process.env[name]]));
  t.after(() => { for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });
  Object.assign(process.env, { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "credential.helper", GIT_CONFIG_VALUE_1: `!f() { test "$1" = get && printf 'username=ada\\npassword=${helped}\\n'; }; f` });
  let issues: { number: number; title: string; user: { id: number }; created_at: string }[] = [];
  const { calls } = github(t, {
    "https://api.github.com/user": () => Response.json({ id: 42, login: "ada" }),
    [`POST ${api}/issues`]: init => {
      const made = { number: 13, title: JSON.parse(String(init?.body)).title as string, user: { id: 42 }, created_at: new Date().toISOString() };
      issues = [made];
      return Response.json(made, { status: 201 });
    },
  }, helped);
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith(`${api}/issues?state=open`) ? Response.json(issues) : real(input, init)));
  const authority = a.sessions.authority();
  const session = (owner: string): HostedSession => ({ id: `s${"5".repeat(32)}`, workspace: ws, owner, title: "Work", createdAt: new Date().toISOString(), model: { provider: "faux", modelId: "faux-1" } });
  const [mine, theirs] = [session(a.person), session(b.person)];
  const issue = (title: string) => ({ sessionId: mine.id, actorId: a.person, approvalId: "approval", admissionId: "admission", repository: "owner/repo", title, body: "Found on WSL2" });

  await assert.rejects(authority.githubIssue(mine, issue("Off")), refused(409, /holds no credential for github\.com: .*turns on its Git credentials/), "off, the host's Git credentials serve nothing");
  assert.equal(calls.length, 0);
  gitCredentials = true;
  assert.deepEqual(await authority.githubIssue(mine, issue("On")), { number: 13, url: "https://github.com/owner/repo/issues/13" }, "on, the person's own session opens it with the helper's token");
  assert.ok(calls.includes(`POST ${api}/issues`));
  await assert.rejects(authority.githubIssue(theirs, { ...issue("Theirs"), sessionId: theirs.id, actorId: b.person }), refused(409, /Neither this host nor a host that is up keeps a credential for github\.com that writes/),
    "another member's session never gets the host's Git credentials");
  const grant = await authority.pushCredential(mine, { sessionId: mine.id, approvalId: "tool-1", actorId: a.person, admissionId: "admission",
    operation: { kind: "git.push", repository: "owner/repo", directory: "repo", branch: "feature", commit: headSha } });
  assert.equal(grant.authorization, `Basic ${Buffer.from(`ada:${helped}`).toString("base64")}`, "a push signs in to Git as the helper said");
  gitCredentials = false;
  await assert.rejects(authority.githubIssue(mine, issue("Off again")), refused(409, /holds no credential/), "turned off, it stops at once");
  assert.equal((await a.sessions.credentials.list()).length, 0, "the host keeps none of it in its credentials");
});

test("git_push gets the credential that serves the session, and its pull request is opened by the session's host", bounded, async t => {
  const [a, b] = await Promise.all([host(t, "Host"), host(t, "Bo")]);
  const ws = await a.logs.foundWorkspace("Team");
  const code = decodeMeshCode(await a.logs.inviteCode(ws, "collaborator"));
  assert.ok(code?.kind === "join");
  await b.logs.join(code);
  for (let attempt = 0; !(await a.logs.members(ws)).some(member => member.person === b.person && member.devices > 0); attempt++) {
    assert.ok(attempt < 400, "the member joining");
    await delay(50);
  }
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000aa"), meshRepositoryValue({ provider: "github", host: "github.com", fullName: "owner/repo" }));
  await a.logs.setWorkspace(ws, repositorySettingKey("00000000000000bb"), meshRepositoryValue({ provider: "gitlab", host: "gitlab.example.org", fullName: "team/tools" }));
  const authority = a.sessions.authority();
  const session = (owner: string, branch: string): HostedSession => ({ id: `s${"4".repeat(32)}`, workspace: ws, owner, title: "Work", createdAt: new Date().toISOString(), model: { provider: "faux", modelId: "faux-1" }, branch });
  const [mine, theirs] = [session(a.person, "pikibun/work-444444444444"), session(b.person, "pikibun/work-444444444444")];
  const push = (branch: string, more: Record<string, unknown> = {}) => ({ kind: "git.push" as const, repository: "owner/repo", directory: "repo", branch, commit: headSha, ...more });
  const ask = (hosted: HostedSession, operation: ReturnType<typeof push>, approvalId = "tool-1") => authority.pushCredential(hosted, { sessionId: hosted.id, approvalId, actorId: hosted.owner, operation, admissionId: "admission" });
  let pulls: Record<string, unknown>[] = [];
  let creation: (body: Record<string, unknown>) => Response = body => {
    const made = { number: 31, html_url: "https://github.com/owner/repo/pull/31", draft: body.draft === true, node_id: "PR_node31", head: { ref: body.head, repo: { full_name: "owner/repo" } }, base: { ref: body.base } };
    pulls = [made];
    return Response.json(made, { status: 201 });
  };
  const { calls } = github(t, {
    [api]: () => Response.json({ id: 7, full_name: "owner/repo", default_branch: "main" }),
    [`${api}/branches/pikibun/work-444444444444`]: () => Response.json({ name: "pikibun/work-444444444444", commit: { sha: headSha } }),
    [`${api}/branches/feature`]: () => Response.json({ name: "feature", commit: { sha: "e".repeat(40) } }),
    [`POST ${api}/pulls`]: init => creation(JSON.parse(String(init?.body)) as Record<string, unknown>),
    [`PATCH ${api}/pulls/31`]: () => Response.json({}),
    "POST https://api.github.com/graphql": () => Response.json({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }),
    [`${api}/actions/runs?event=push&branch=cli-v1.0.0&per_page=20`]: () => Response.json({ workflow_runs: [
      { name: "Release pikibun (npm)", head_branch: "cli-v1.0.0", head_sha: headSha, status: "queued", conclusion: null, html_url: "https://github.com/owner/repo/actions/runs/77" },
      { name: "Release pikibun (npm)", head_branch: "cli-v1.0.0", head_sha: "e".repeat(40), status: "completed", conclusion: "success", html_url: "https://github.com/owner/repo/actions/runs/70" },
    ] }),
  });
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith(`${api}/pulls?state=open`) ? Response.json(pulls) : real(input, init)));

  await assert.rejects(ask(mine, push("feature")), refused(409, /holds no credential for github\.com/));
  const credential = await a.sessions.credentials.add({ host: "github.com", token, account: "ada" });
  await assert.rejects(ask(mine, { ...push("feature"), repository: "other/place" }), refused(403, /does not name a repository of this workspace/));
  await assert.rejects(ask(mine, push("main", { pullRequest: { title: "T", body: "B" } })), refused(400, /base must differ from the pushed branch/));
  await assert.rejects(ask(mine, push("feature", { tag: "v1", pullRequest: { title: "T", body: "B" } })), refused(400, /A tag push opens no pull request/));
  await assert.rejects(ask(mine, { ...push("feature", { pullRequest: { title: "T", body: "B" } }), repository: "gitlab.example.org/team/tools" }), refused(409, /holds no credential for gitlab\.example\.org/));

  const given = await ask(mine, push("feature", { pullRequest: { title: "Add it", body: "Because", draft: true } }));
  assert.deepEqual([given.remote, given.authorization], ["https://github.com/owner/repo.git", `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`], "the host's person pushes any branch of theirs with their own credential");
  await assert.rejects(authority.pushComplete(mine, { sessionId: mine.id, approvalId: "tool-other", credentialId: given.credentialId, outcome: "pushed", tip: headSha }), refused(403, /does not match a push/));
  await assert.rejects(authority.pushComplete(mine, { sessionId: mine.id, approvalId: "tool-1", credentialId: given.credentialId, outcome: "pushed", tip: headSha }), refused(409, /pushed branch moved/),
    "a pull request is opened only for the tip that was pushed");
  await assert.rejects(authority.pushComplete(mine, { sessionId: mine.id, approvalId: "tool-1", credentialId: given.credentialId, outcome: "pushed", tip: headSha }), refused(403, /does not match a push/), "and a push is completed once");

  const own = await ask(mine, push("pikibun/work-444444444444", { pullRequest: { title: "Add it", body: "Because", draft: true } }), "tool-2");
  assert.deepEqual(await authority.pushComplete(mine, { sessionId: mine.id, approvalId: "tool-2", credentialId: own.credentialId, outcome: "pushed", tip: headSha }),
    { pullRequest: { url: "https://github.com/owner/repo/pull/31", number: 31, created: true, draft: true } });
  assert.ok(calls.includes(`POST ${api}/pulls`));
  creation = () => Response.json({ message: "Validation Failed", errors: [{ message: "A pull request already exists for owner:pikibun/work-444444444444." }] }, { status: 422 });
  const again = await ask(mine, push("pikibun/work-444444444444", { pullRequest: { title: "Add it", body: "Ready now", draft: false } }), "tool-3");
  assert.deepEqual(await authority.pushComplete(mine, { sessionId: mine.id, approvalId: "tool-3", credentialId: again.credentialId, outcome: "up-to-date", tip: headSha }),
    { pullRequest: { url: "https://github.com/owner/repo/pull/31", number: 31, created: false, draft: false } }, "a pull request that is there is found, and made ready for review where the push asks");
  assert.ok(calls.includes(`PATCH ${api}/pulls/31`) && calls.includes("POST https://api.github.com/graphql"));
  const plain = await ask(mine, push("pikibun/work-444444444444"), "tool-4");
  assert.deepEqual(await authority.pushComplete(mine, { sessionId: mine.id, approvalId: "tool-4", credentialId: plain.credentialId, outcome: "pushed", tip: headSha }),
    { pullRequest: { url: "https://github.com/owner/repo/pull/31", number: 31, created: false } }, "a push that asks for none is told of the open one for its branch");
  const failed = await ask(mine, push("pikibun/work-444444444444", { pullRequest: { title: "T", body: "B" } }), "tool-5");
  assert.deepEqual(await authority.pushComplete(mine, { sessionId: mine.id, approvalId: "tool-5", credentialId: failed.credentialId, outcome: "failed" }), {}, "a push that failed opens nothing");
  const tagged = await ask(mine, push("main", { tag: "cli-v1.0.0" }), "tool-9");
  assert.deepEqual(await authority.pushComplete(mine, { sessionId: mine.id, approvalId: "tool-9", credentialId: tagged.credentialId, outcome: "pushed", tip: headSha }),
    { workflowRuns: { runs: [{ name: "Release pikibun (npm)", url: "https://github.com/owner/repo/actions/runs/77", status: "queued" }], waitedSeconds: 0 } },
    "a tag's push is told the workflow runs it started on its commit, and opens no pull request");

  await assert.rejects(ask(theirs, push("pikibun/work-444444444444")), refused(409, /lent this workspace no credential for github\.com that writes/));
  await a.logs.lendCredential(ws, { id: credential.id, provider: "github", host: "github.com", account: "ada", writes: true }, true);
  assert.equal((await ask(theirs, push("pikibun/work-444444444444"), "tool-6")).remote, "https://github.com/owner/repo.git");
  await assert.rejects(ask(theirs, push("feature"), "tool-7"), refused(403, /lent to the workspace, a session pushes its own branch only: pikibun\/work-444444444444/));
  await assert.rejects(ask(theirs, push("pikibun/work-444444444444", { tag: "v1" }), "tool-8"), refused(403, /its own branch only/));
});
