import assert from "node:assert/strict";
import test from "node:test";
import { forgeApi } from "../apps/runner/src/mesh/forges.js";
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
  const gitea = standIn({ "POST https://code.example.org/api/v1/repos/team/widget/pulls": { status: 201, body: { number: 3, html_url: "https://code.example.org/team/widget/pulls/3" } } });
  const one = await forgeApi({ provider: "gitea", host: "code.example.org", fullName: "team/widget" }, "Bearer t", gitea.fetcher)!.openPullRequest({ head: "b", base: "main", title: "T", body: "" });
  assert.deepEqual([one.number, gitea.asked[0]!.authorization], [3, "token t"], "Gitea takes its token as token, not Bearer");

  const bitbucket = standIn({ "POST https://api.bitbucket.org/2.0/repositories/team/widget/pullrequests": { status: 201, body: { id: 9, links: { html: { href: "https://bitbucket.org/team/widget/pull-requests/9" } } } } });
  const two = await forgeApi({ provider: "bitbucket", host: "bitbucket.org", fullName: "team/widget" }, "Bearer b", bitbucket.fetcher)!.openPullRequest({ head: "b", base: "main", title: "T", body: "B" });
  assert.deepEqual([two.url, (bitbucket.asked[0]!.body as { source: unknown }).source], ["https://bitbucket.org/team/widget/pull-requests/9", { branch: { name: "b" } }]);

  const repos = "https://dev.azure.com/org/Proj/_apis/git/repositories/widget";
  const azure = standIn({
    [`POST ${repos}/pullrequests?api-version=7.1`]: { status: 409, body: { message: "An active pull request for the source and target branch already exists" } },
    [`GET ${repos}/pullrequests?*`]: { status: 200, body: { value: [{ pullRequestId: 42, isDraft: false }] } },
  });
  const three = await forgeApi({ provider: "azure-devops", host: "dev.azure.com", fullName: "org/Proj/widget" }, "Basic x", azure.fetcher)!.openPullRequest({ head: "b", base: "main", title: "T", body: "" });
  assert.deepEqual(three, { url: "https://dev.azure.com/org/Proj/_git/widget/pullrequest/42", number: 42, created: false, draft: false }, "the open one of the branch is found again");
  assert.equal(forgeApi({ provider: "git", host: "git.example.com", fullName: "x" }, "Bearer y"), undefined, "a plain Git host has no pull requests");
});

test("a forge's refusal reaches the session in words, as a refusal and not a crash", async () => {
  const { fetcher } = standIn({ "POST https://api.github.com/repos/acme/widget/pulls": { status: 422, body: { message: "Validation Failed" } } });
  await assert.rejects(forgeApi({ provider: "github", host: "github.com", fullName: "acme/widget" }, "Bearer g", fetcher)!.openPullRequest({ head: "b", base: "main", title: "T", body: "" }),
    (error: unknown) => error instanceof RunnerError && error.status === 502 && /GitHub refused the pull request: Validation Failed/.test(error.message));
});
