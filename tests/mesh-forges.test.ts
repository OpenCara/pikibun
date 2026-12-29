import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { forgeApi, type ForgeRepository } from "../apps/runner/src/mesh/forges.js";
import { remoteRef, startingFolders } from "../apps/runner/src/mesh/remote-refs.js";
import { parseMeshSessionPull } from "../packages/shared/src/mesh.js";
import { pullOfRepository } from "../apps/runner/src/mesh/sessions.js";
import { RunnerError } from "../apps/runner/src/protocol.js";

interface Asked { method: string; url: string; authorization: string; body: unknown }

function standIn(answers: Record<string, { status: number; body?: unknown }>): { fetcher: typeof fetch; asked: Asked[] } {
  const asked: Asked[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = init?.headers as Record<string, string>;
    asked.push({ method, url, authorization: headers.Authorization ?? "", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const key = Object.keys(answers).find(name => name === `${method} ${url}` || (name.endsWith("*") && `${method} ${url}`.startsWith(name.slice(0, -1))));
    const answer = key ? answers[key]! : { status: 404, body: { message: "Not found" } };
    return new Response(answer.body === undefined ? "" : JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetcher, asked };
}

test("a host opens a merge request on GitLab, or finds the open one of its branch, as a draft where asked", async () => {
  const base = "https://gitlab.example.com/api/v4/projects/team%2Fwidget";
  const { fetcher, asked } = standIn({
    [`GET ${base}`]: { status: 200, body: { default_branch: "trunk" } },
    [`GET ${base}/merge_requests*`]: { status: 200, body: [] },
    [`POST ${base}/merge_requests`]: { status: 201, body: { iid: 7, web_url: "https://gitlab.example.com/team/widget/-/merge_requests/7" } },
  });
  const api = forgeApi({ provider: "gitlab", host: "gitlab.example.com", fullName: "team/widget" }, "Bearer glpat", fetcher)!;
  assert.equal(await api.defaultBranch(), "trunk");
  const opened = await api.openPullRequest({ head: "pikibun/s1", base: "trunk", title: "Fix it", body: "Why", draft: true });
  assert.deepEqual(opened, { url: "https://gitlab.example.com/team/widget/-/merge_requests/7", number: 7, created: true, draft: true });
  assert.deepEqual(asked.at(-1), { method: "POST", url: `${base}/merge_requests`, authorization: "Bearer glpat", body: { source_branch: "pikibun/s1", target_branch: "trunk", title: "Draft: Fix it", description: "Why" } });
});

test("a host opens pull requests on Gitea and Forgejo, Bitbucket and Azure DevOps, each by its own API", async () => {
  const gitea = standIn({
    "GET https://code.example.org/api/v1/repos/team/widget/pulls?*": { status: 200, body: [] },
    "POST https://code.example.org/api/v1/repos/team/widget/pulls": { status: 201, body: { number: 3, html_url: "https://code.example.org/team/widget/pulls/3" } },
  });
  const one = await forgeApi({ provider: "gitea", host: "code.example.org", fullName: "team/widget" }, "Bearer t", gitea.fetcher)!.openPullRequest({ head: "b", base: "main", title: "T", body: "" });
  assert.deepEqual([one.number, ...gitea.asked.map(call => call.authorization)], [3, "token t", "token t"], "Gitea takes its token as token, not Bearer");

  const bitbucket = standIn({
    "GET https://api.bitbucket.org/2.0/repositories/team/widget/pullrequests?*": { status: 200, body: { values: [] } },
    "POST https://api.bitbucket.org/2.0/repositories/team/widget/pullrequests": { status: 201, body: { id: 9, links: { html: { href: "https://bitbucket.org/team/widget/pull-requests/9" } } } },
  });
  const two = await forgeApi({ provider: "bitbucket", host: "bitbucket.org", fullName: "team/widget" }, "Bearer b", bitbucket.fetcher)!.openPullRequest({ head: "b", base: "main", title: "T", body: "B" });
  assert.deepEqual([two.url, (bitbucket.asked.at(-1)!.body as { source: unknown }).source], ["https://bitbucket.org/team/widget/pull-requests/9", { branch: { name: "b" } }]);

  const repos = "https://dev.azure.com/org/Proj/_apis/git/repositories/widget";
  const answers: Record<string, { status: number; body?: unknown }> = {
    [`POST ${repos}/pullrequests?api-version=7.1`]: { status: 409, body: { message: "An active pull request for the source and target branch already exists" } },
    [`GET ${repos}/pullrequests?*`]: { status: 200, body: { value: [] } },
  };
  const azure = standIn(answers);
  const meanwhile = (async (input: string | URL | Request, init?: RequestInit) => {
    const answer = await azure.fetcher(input, init);
    if (init?.method === "POST") answers[`GET ${repos}/pullrequests?*`] = { status: 200, body: { value: [{ pullRequestId: 42, isDraft: false, sourceRefName: "refs/heads/b", targetRefName: "refs/heads/main" }] } };
    return answer;
  }) as typeof fetch;
  const three = await forgeApi({ provider: "azure-devops", host: "dev.azure.com", fullName: "org/Proj/widget" }, "Basic x", meanwhile)!.openPullRequest({ head: "b", base: "main", title: "T", body: "" });
  assert.deepEqual(three, { url: "https://dev.azure.com/org/Proj/_git/widget/pullrequest/42", number: 42, created: false, draft: false }, "one opened meanwhile is found again when the forge refuses a second");
  assert.deepEqual(azure.asked.map(call => call.method), ["GET", "POST", "GET"]);
  assert.equal(forgeApi({ provider: "git", host: "git.example.com", fullName: "x" }, "Bearer y"), undefined, "a plain Git host has no pull requests");
});

interface Listed { number: number; base: string; draft: boolean; fork?: boolean }
interface Forge { name: string; repository: ForgeRepository; authorization: string; about: string; aboutBody: unknown; listing: string; listed: (pulls: Listed[]) => unknown;
  creating: string; made: unknown; target: (body: Record<string, unknown>) => unknown; page: (number: number) => string; mark: string; kind: string }

const gitlabPage = (number: number) => `https://gitlab.example.com/team/widget/-/merge_requests/${number}`;
const giteaPage = (number: number) => `https://code.example.org/team/widget/pulls/${number}`;
const bitbucketPage = (number: number) => `https://bitbucket.org/team/widget/pull-requests/${number}`;
const azurePage = (number: number) => `https://dev.azure.com/org/Proj/_git/widget/pullrequest/${number}`;
const enterprisePage = (number: number) => `https://git.example.com/acme/widget/pull/${number}`;
const forges: Forge[] = [
  { name: "GitLab", repository: { provider: "gitlab", host: "gitlab.example.com", fullName: "team/widget" }, authorization: "Bearer g",
    about: "https://gitlab.example.com/api/v4/projects/team%2Fwidget", aboutBody: { default_branch: "trunk" }, listing: "https://gitlab.example.com/api/v4/projects/team%2Fwidget/merge_requests?",
    listed: pulls => pulls.map(pull => ({ iid: pull.number, web_url: gitlabPage(pull.number), source_branch: "step", target_branch: pull.base, draft: pull.draft, source_project_id: pull.fork ? 6 : 5, target_project_id: 5 })),
    creating: "https://gitlab.example.com/api/v4/projects/team%2Fwidget/merge_requests", made: { iid: 9, web_url: gitlabPage(9) }, target: body => body.target_branch,
    page: gitlabPage, mark: "team/widget!", kind: "merge request" },
  { name: "Gitea", repository: { provider: "gitea", host: "code.example.org", fullName: "team/widget" }, authorization: "Bearer t",
    about: "https://code.example.org/api/v1/repos/team/widget", aboutBody: { default_branch: "trunk" }, listing: "https://code.example.org/api/v1/repos/team/widget/pulls?",
    listed: pulls => pulls.map(pull => ({ number: pull.number, html_url: giteaPage(pull.number), draft: pull.draft,
      head: { ref: "step", repo: { full_name: pull.fork ? "fork/widget" : "team/widget" } }, base: { ref: pull.base, repo: { full_name: "team/widget" } } })),
    creating: "https://code.example.org/api/v1/repos/team/widget/pulls", made: { number: 9, html_url: giteaPage(9) }, target: body => body.base,
    page: giteaPage, mark: "team/widget#", kind: "pull request" },
  { name: "Bitbucket", repository: { provider: "bitbucket", host: "bitbucket.org", fullName: "team/widget" }, authorization: "Bearer b",
    about: "https://api.bitbucket.org/2.0/repositories/team/widget", aboutBody: { mainbranch: { name: "trunk" } }, listing: "https://api.bitbucket.org/2.0/repositories/team/widget/pullrequests?",
    listed: pulls => ({ values: pulls.map(pull => ({ id: pull.number, links: { html: { href: bitbucketPage(pull.number) } }, draft: pull.draft,
      source: { branch: { name: "step" }, repository: { full_name: pull.fork ? "fork/widget" : "team/widget" } }, destination: { branch: { name: pull.base }, repository: { full_name: "team/widget" } } })) }),
    creating: "https://api.bitbucket.org/2.0/repositories/team/widget/pullrequests", made: { id: 9, links: { html: { href: bitbucketPage(9) } } },
    target: body => (body.destination as { branch: { name: string } }).branch.name, page: bitbucketPage, mark: "team/widget#", kind: "pull request" },
  { name: "Azure DevOps", repository: { provider: "azure-devops", host: "dev.azure.com", fullName: "org/Proj/widget" }, authorization: "Basic x",
    about: "https://dev.azure.com/org/Proj/_apis/git/repositories/widget?api-version=7.1", aboutBody: { defaultBranch: "refs/heads/trunk" },
    listing: "https://dev.azure.com/org/Proj/_apis/git/repositories/widget/pullrequests?",
    listed: pulls => ({ value: pulls.map(pull => ({ pullRequestId: pull.number, isDraft: pull.draft, sourceRefName: "refs/heads/step", targetRefName: `refs/heads/${pull.base}`,
      ...(pull.fork ? { forkSource: { name: "refs/heads/step" } } : {}) })) }),
    creating: "https://dev.azure.com/org/Proj/_apis/git/repositories/widget/pullrequests?api-version=7.1", made: { pullRequestId: 9 },
    target: body => String(body.targetRefName).replace(/^refs\/heads\//, ""), page: azurePage, mark: "org/Proj/widget#", kind: "pull request" },
  { name: "GitHub Enterprise", repository: { provider: "github-enterprise", host: "git.example.com", fullName: "acme/widget" }, authorization: "Bearer e",
    about: "https://git.example.com/api/v3/repos/acme/widget", aboutBody: { default_branch: "trunk" }, listing: "https://git.example.com/api/v3/repos/acme/widget/pulls?",
    listed: pulls => pulls.map(pull => ({ number: pull.number, html_url: enterprisePage(pull.number), draft: pull.draft,
      head: { ref: "step", repo: { full_name: pull.fork ? "fork/widget" : "acme/widget" } }, base: { ref: pull.base } })),
    creating: "https://git.example.com/api/v3/repos/acme/widget/pulls", made: { number: 9, html_url: enterprisePage(9), draft: true }, target: body => body.base,
    page: enterprisePage, mark: "acme/widget#", kind: "pull request" },
];
const states: Record<string, Record<"open" | "merged" | "closed", Record<string, unknown>>> = {
  GitLab: { open: { state: "opened" }, merged: { state: "merged" }, closed: { state: "closed" } },
  Gitea: { open: { state: "open", merged: false }, merged: { state: "closed", merged: true }, closed: { state: "closed", merged: false } },
  Bitbucket: { open: { state: "OPEN" }, merged: { state: "MERGED" }, closed: { state: "DECLINED" } },
  "Azure DevOps": { open: { status: "active" }, merged: { status: "completed" }, closed: { status: "abandoned" } },
  "GitHub Enterprise": { open: { state: "open", merged_at: null }, merged: { state: "closed", merged_at: "2026-12-01T00:00:00Z" }, closed: { state: "closed", merged_at: null } },
};

test("on each forge, a branch's pull request is found whatever its state: the open one first, then the newest, and never a fork's", async () => {
  for (const forge of forges) {
    const answers: Record<string, { status: number; body?: unknown }> = {};
    const { fetcher, asked } = standIn(answers);
    const api = forgeApi(forge.repository, forge.authorization, fetcher)!;
    const listing = (pulls: (Listed & { state: "open" | "merged" | "closed" })[]) => {
      const body = forge.listed(pulls) as Record<string, unknown>[] | { values?: Record<string, unknown>[]; value?: Record<string, unknown>[] };
      const items = Array.isArray(body) ? body : body.values ?? body.value!;
      items.forEach((item, index) => { Object.assign(item, states[forge.name]![pulls[index]!.state]); });
      answers[`GET ${forge.listing}*`] = { status: 200, body };
    };
    listing([{ number: 8, base: "main", draft: false, fork: true, state: "open" }]);
    assert.equal(await api.branchPull("step"), null, `${forge.name}: a fork's branch of that name isn't this one`);
    listing([{ number: 3, base: "main", draft: false, state: "merged" }, { number: 4, base: "main", draft: false, state: "closed" }]);
    assert.deepEqual(await api.branchPull("step"), { url: forge.page(4), number: 4, state: "closed" }, forge.name);
    listing([{ number: 5, base: "main", draft: false, state: "merged" }, { number: 4, base: "main", draft: true, state: "open" }]);
    assert.deepEqual(await api.branchPull("step"), { url: forge.page(4), number: 4, state: "draft" }, forge.name);
    listing([{ number: 5, base: "main", draft: false, state: "merged" }]);
    assert.deepEqual(await api.branchPull("step"), { url: forge.page(5), number: 5, state: "merged" }, forge.name);
    assert.ok(asked.every(call => call.method === "GET"), `${forge.name}: looking changes nothing`);
    answers[`GET ${forge.listing}*`] = { status: 403, body: { message: "No" } };
    await assert.rejects(api.branchPull("step"), (error: unknown) => error instanceof RunnerError && error.status === 403, forge.name);
  }
});

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const conflict = (pattern: RegExp) => (error: unknown) => error instanceof RunnerError && error.status === 409 && pattern.test(error.message);

test("on each forge, git_push's pull request goes to the branch's open one whatever its base, refuses another base for it, and opens one against the default branch when none is open", async () => {
  for (const forge of forges) {
    const answers: Record<string, { status: number; body?: unknown }> = {
      [`GET ${forge.about}`]: { status: 200, body: forge.aboutBody },
      [`POST ${forge.creating}`]: { status: 201, body: forge.made },
    };
    const listing = (pulls: Listed[]) => { answers[`GET ${forge.listing}*`] = { status: 200, body: forge.listed(pulls) }; };
    const { fetcher, asked } = standIn(answers);
    const api = forgeApi(forge.repository, forge.authorization, fetcher)!;
    const ask = { head: "step", title: "Step one", body: "Ready" };
    const named = (number: number, base: string) => `${literal(forge.mark)}${number} against ${base} \\(${literal(forge.page(number))}\\)`;

    listing([{ number: 4, base: "cutover", draft: true }]);
    assert.deepEqual(await api.openPullRequest({ ...ask, draft: false }), { url: forge.page(4), number: 4, created: false, draft: true },
      `${forge.name}: with base left out, the branch's open one against another branch than the default one is used`);
    assert.ok(asked.every(call => call.method === "GET" && call.url.startsWith(forge.listing) && !/cutover|trunk/.test(call.url)),
      `${forge.name}: it is found by head alone, and the default branch isn't asked for`);
    assert.equal((await api.openPullRequest({ ...ask, base: "cutover" })).number, 4, `${forge.name}: with its own base given, it is used`);
    await assert.rejects(api.openPullRequest({ ...ask, base: "trunk" }),
      conflict(new RegExp(`^step already has an open ${forge.kind} against another base: ${named(4, "cutover")}\\. Nothing was opened`)), `${forge.name}: another base is refused, naming it`);

    listing([{ number: 4, base: "cutover", draft: false }, { number: 3, base: "trunk", draft: false }]);
    await assert.rejects(api.openPullRequest(ask), conflict(new RegExp(`^step has 2 open ${forge.kind}s: ${named(4, "cutover")}, ${named(3, "trunk")}\\. .*give base to say which one$`)),
      `${forge.name}: several open with no base given are refused, naming each`);
    assert.equal((await api.openPullRequest({ ...ask, base: "trunk" })).number, 3, `${forge.name}: with base given, the one against it is used`);
    assert.ok(!asked.some(call => call.method === "POST"), `${forge.name}: nothing was opened`);

    listing([{ number: 8, base: "trunk", draft: false, fork: true }]);
    assert.deepEqual(await api.openPullRequest({ ...ask, draft: true }), { url: forge.page(9), number: 9, created: true, draft: true },
      `${forge.name}: with none open but a fork's of the same name, one is opened`);
    assert.ok(asked.some(call => call.method === "GET" && call.url === forge.about), `${forge.name}: the default branch is asked for`);
    assert.equal(forge.target(asked.at(-1)!.body as Record<string, unknown>), "trunk", `${forge.name}: and it is opened against the default branch`);

    listing([]);
    await assert.rejects(api.openPullRequest({ ...ask, head: "trunk" }), (error: unknown) => error instanceof RunnerError && error.status === 400 && /base must differ from the pushed branch/.test(error.message),
      `${forge.name}: the default branch isn't opened against itself`);
  }
});

test("a forge that doesn't list a branch's open pull requests opens none", async () => {
  const { fetcher, asked } = standIn({ "GET https://gitlab.example.com/api/v4/projects/team%2Fwidget/merge_requests?*": { status: 500, body: { message: "Internal error" } } });
  await assert.rejects(forgeApi({ provider: "gitlab", host: "gitlab.example.com", fullName: "team/widget" }, "Bearer g", fetcher)!.openPullRequest({ head: "step", title: "T", body: "" }),
    (error: unknown) => error instanceof RunnerError && error.status === 502 && /^GitLab didn't list step's open merge requests, so nothing was opened: Internal error$/.test(error.message));
  assert.deepEqual(asked.map(call => call.method), ["GET"]);
});

test("a host looks a repository up on each forge by its name, as the forge names it, and a forge's 404 stays a 404", async () => {
  const azure = standIn({ "GET https://dev.azure.com/shiningpie/ShiningPie/_apis/git/repositories/ShiningPie?api-version=7.1": { status: 200,
    body: { id: "5f0c-guid", name: "ShiningPie", defaultBranch: "refs/heads/develop", project: { name: "ShiningPie", visibility: "private" } } } });
  assert.deepEqual(await forgeApi({ provider: "azure-devops", host: "dev.azure.com", fullName: "shiningpie/ShiningPie/ShiningPie" }, "Basic x", azure.fetcher)!.repository(),
    { id: "5f0c-guid", fullName: "shiningpie/ShiningPie/ShiningPie", defaultBranch: "develop", private: true });
  assert.equal(azure.asked[0]!.authorization, "Basic x");

  const gitlab = standIn({ "GET https://gitlab.example.com/api/v4/projects/team%2Ftools%2Fwidget": { status: 200, body: { id: 12, path_with_namespace: "team/tools/widget", default_branch: "trunk", visibility: "internal" } } });
  assert.deepEqual(await forgeApi({ provider: "gitlab", host: "gitlab.example.com", fullName: "team/tools/widget" }, "Bearer g", gitlab.fetcher)!.repository(),
    { id: "12", fullName: "team/tools/widget", defaultBranch: "trunk", private: true }, "an internal project isn't public");

  const bitbucket = standIn({ "GET https://api.bitbucket.org/2.0/repositories/team/widget": { status: 200, body: { uuid: "{0a1b}", full_name: "team/widget", mainbranch: { name: "main" }, is_private: false } } });
  assert.deepEqual(await forgeApi({ provider: "bitbucket", host: "bitbucket.org", fullName: "team/widget" }, "Bearer b", bitbucket.fetcher)!.repository(),
    { id: "0a1b", fullName: "team/widget", defaultBranch: "main", private: false });

  const gitea = standIn({ "GET https://code.example.org/api/v1/repos/Team/Widget": { status: 200, body: { id: 4, full_name: "team/widget", default_branch: "main", private: true } } });
  assert.deepEqual(await forgeApi({ provider: "gitea", host: "code.example.org", fullName: "Team/Widget" }, "Bearer t", gitea.fetcher)!.repository(),
    { id: "4", fullName: "team/widget", defaultBranch: "main", private: true }, "the forge's own name is kept");

  const enterprise = standIn({ "GET https://git.example.com/api/v3/repos/acme/widget": { status: 200, body: { id: 3, full_name: "acme/widget", default_branch: "main", private: false } } });
  assert.deepEqual(await forgeApi({ provider: "github-enterprise", host: "git.example.com", fullName: "acme/widget" }, "Bearer e", enterprise.fetcher)!.repository(),
    { id: "3", fullName: "acme/widget", defaultBranch: "main", private: false });

  const missing = standIn({});
  await assert.rejects(forgeApi({ provider: "azure-devops", host: "dev.azure.com", fullName: "org/Proj/none" }, "Basic x", missing.fetcher)!.repository(),
    (error: unknown) => error instanceof RunnerError && error.status === 404 && /Azure DevOps has no repository org\/Proj\/none/.test(error.message));
});

test("a second push of a branch finds its open pull request on Bitbucket and GitHub Enterprise, and each forge says what a pull request is now", async () => {
  const bitbucket = standIn({
    "POST https://api.bitbucket.org/2.0/repositories/team/widget/pullrequests": { status: 400, body: { error: { message: "There is already an open pull request from b to main" } } },
    "GET https://api.bitbucket.org/2.0/repositories/team/widget/pullrequests?*": { status: 200, body: { values: [{ id: 9, links: { html: { href: "https://bitbucket.org/team/widget/pull-requests/9" } },
      source: { branch: { name: "b" } }, destination: { branch: { name: "main" } } }] } },
    "GET https://api.bitbucket.org/2.0/repositories/team/widget/pullrequests/9": { status: 200, body: { title: "T", state: "MERGED", description: "B", author: { display_name: "Ana" }, created_on: "2026-12-01T00:00:00Z", source: { branch: { name: "b" } }, destination: { branch: { name: "main" } } } },
  });
  const api = forgeApi({ provider: "bitbucket", host: "bitbucket.org", fullName: "team/widget" }, "Bearer b", bitbucket.fetcher)!;
  assert.deepEqual(await api.openPullRequest({ head: "b", base: "main", title: "T", body: "B" }), { url: "https://bitbucket.org/team/widget/pull-requests/9", number: 9, created: false, draft: false });
  assert.deepEqual(await api.pullSummary(9), { title: "T", state: "merged", body: "B", author: "Ana", createdAt: "2026-12-01T00:00:00Z", head: "b", base: "main" });

  const enterprise = standIn({
    "POST https://git.example.com/api/v3/repos/acme/widget/pulls": { status: 422, body: { message: "A pull request already exists for acme:b." } },
    "GET https://git.example.com/api/v3/repos/acme/widget/pulls?*": { status: 200, body: [{ number: 4, html_url: "https://git.example.com/acme/widget/pull/4", draft: true, head: { ref: "b" }, base: { ref: "main" } }] },
  });
  const found = await forgeApi({ provider: "github-enterprise", host: "git.example.com", fullName: "acme/widget" }, "Bearer e", enterprise.fetcher)!.openPullRequest({ head: "b", base: "main", title: "T", body: "" });
  assert.deepEqual(found, { url: "https://git.example.com/acme/widget/pull/4", number: 4, created: false, draft: true });
  assert.match(enterprise.asked.at(-1)!.url, /head=acme%3Ab/);
  assert.ok(![...bitbucket.asked, ...enterprise.asked].some(call => call.method === "POST"), "the open one is found before anything is opened");

  const quoted = standIn({ "GET https://api.bitbucket.org/2.0/repositories/team/widget/pullrequests?*": { status: 200, body: { values: [{ id: 5, links: { html: { href: "https://bitbucket.org/team/widget/pull-requests/5" } },
    source: { branch: { name: 'say-"hi"' } }, destination: { branch: { name: "main" } } }] } } });
  assert.equal((await forgeApi({ provider: "bitbucket", host: "bitbucket.org", fullName: "team/widget" }, "Bearer b", quoted.fetcher)!.openPullRequest({ head: 'say-"hi"', title: "T", body: "" })).number, 5);
  assert.equal(new URL(quoted.asked[0]!.url).searchParams.get("q"), 'source.branch.name="say-\\"hi\\"" AND state="OPEN"', "a quote in the branch's name is escaped in Bitbucket's query, not dropped");
});

test("a host checks a branch or tag a new session names on the repository's remote, and gives repositories of one name folders of their own", async t => {
  const directory = await mkdtemp(join(tmpdir(), "remote-refs-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const work = join(directory, "work");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: work, stdio: "ignore", env: { ...process.env, GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@example.com" } });
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("tag", "-a", "v1.2.0", "-m", "v1.2.0");
  const remote = pathToFileURL(work).href;
  assert.equal(await remoteRef(remote, undefined, "main"), "found");
  assert.equal(await remoteRef(remote, undefined, "v1.2.0"), "found");
  assert.equal(await remoteRef(remote, undefined, "nope"), "missing");
  assert.equal(await remoteRef(remote, undefined, "0123abcd"), "unchecked", "a commit isn't listed, so it isn't refused");
  await assert.rejects(remoteRef(pathToFileURL(join(directory, "none")).href, undefined, "main"), (error: unknown) => error instanceof RunnerError && error.status === 409);
  assert.deepEqual(startingFolders([{ fullName: "acme/widget" }, { fullName: "other/widget" }, { fullName: "team/tools/cli" }]), ["acme-widget", "other-widget", "cli"]);
});

test("a session keeps the pull request it opened on any forge, by its page's address", () => {
  for (const [url, number] of [["https://github.com/acme/widget/pull/3", 3], ["https://gitlab.example.com/team/tools/widget/-/merge_requests/7", 7], ["https://code.example.org:3000/team/widget/pulls/4", 4],
    ["https://bitbucket.org/team/widget/pull-requests/9", 9], ["https://dev.azure.com/org/My%20Project/_git/widget/pullrequest/42", 42], ["https://git.example.com/acme/widget/pull/5", 5]] as const) {
    assert.deepEqual(parseMeshSessionPull({ url, number, state: "open" }), { url, number, state: "open" }, url);
  }
  for (const url of ["http://github.com/acme/widget/pull/3", "https://user@github.com/acme/widget/pull/3", "https://github.com/acme/widget/pull/3?x=1", "https://github.com/acme/widget/issues/3", "javascript:alert(1)//pull/3"]) {
    assert.equal(parseMeshSessionPull({ url, number: 3, state: "open" }), null, url);
  }
  assert.equal(parseMeshSessionPull({ url: "https://github.com/acme/widget/pull/3", number: 4, state: "open" }), null, "the number is the address's");
  for (const [url, repository] of [["https://github.com/Acme/Widget/pull/3", "acme/widget"], ["https://gitlab.example.com/team/tools/widget/-/merge_requests/7", "team/tools/widget"],
    ["https://dev.azure.com/org/My%20Project/_git/widget/pullrequest/42", "org/My Project/widget"], ["https://bitbucket.org/team/widget/pull-requests/9", "team/widget"]] as const) {
    assert.equal(pullOfRepository(url, repository), true, url);
  }
  assert.equal(pullOfRepository("https://github.com/other/widget/pull/3", "acme/widget"), false, "a session's kept pull request is its repository's, read again after a restart");
});

test("a forge's refusal reaches the session in words, as a refusal and not a crash", async () => {
  const { fetcher } = standIn({
    "GET https://api.github.com/repos/acme/widget/pulls?*": { status: 200, body: [] },
    "POST https://api.github.com/repos/acme/widget/pulls": { status: 422, body: { message: "Validation Failed" } },
  });
  await assert.rejects(forgeApi({ provider: "github", host: "github.com", fullName: "acme/widget" }, "Bearer g", fetcher)!.openPullRequest({ head: "b", base: "main", title: "T", body: "" }),
    (error: unknown) => error instanceof RunnerError && error.status === 502 && /GitHub refused the pull request: Validation Failed/.test(error.message));
});
