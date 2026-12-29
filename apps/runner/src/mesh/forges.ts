import type { GitProvider } from "../../../../packages/shared/src/repositories.js";
import { RunnerError } from "../protocol.js";

const TIMEOUT_MS = 20_000;
const MOST_FILES = 300;
const GITEA_PAGE = 50;
const GITEA_PAGES = 10;

export interface ForgePull { url: string; number: number; created: boolean; draft?: boolean }
export interface ForgePullFiles { files: { path: string; status: string; additions?: number; deletions?: number; patch?: string }[]; commits: { sha: string; message: string; author?: string; date?: string }[] }
export interface ForgeRepository { provider: GitProvider; host: string; fullName: string }
export interface ForgePullSummary { title: string; state: "draft" | "open" | "merged" | "closed"; body: string; author: string | null; createdAt: string; head: string; base: string }
export interface BranchPull { url: string; number: number; state: ForgePullSummary["state"] }
export interface ForgeRepositoryFound { id: string; fullName: string; defaultBranch: string; private: boolean }

export interface ForgeApi {
  repository(): Promise<ForgeRepositoryFound>;
  defaultBranch(): Promise<string>;
  openPullRequest(input: ForgePullInput): Promise<ForgePull>;
  branchPull(head: string): Promise<BranchPull | null>;
  pullFiles(number: number): Promise<ForgePullFiles>;
  pullSummary(number: number): Promise<ForgePullSummary>;
}

export interface ForgePullInput { head: string; base?: string; title: string; body: string; draft?: boolean }
interface OpenPull { url: string; number: number; base: string; draft?: boolean }
interface BranchPulls { kind: string; prefix: string; open(): Promise<OpenPull[]>; defaultBranch(): Promise<string>; create(base: string): Promise<ForgePull> }

type Fetch = typeof fetch;

async function call(fetcher: Fetch, url: string, authorization: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: unknown }> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: init.method ?? "GET", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Authorization: authorization, Accept: "application/json", "User-Agent": "Pikibun", ...(init.body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new RunnerError(502, `${new URL(url).host} couldn't be reached`);
  }
  const text = await response.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { status: response.status, body };
}

function refused(answer: { status: number; body: unknown }, what: string): never {
  const said = answer.body as { message?: unknown; error?: unknown } | null;
  const reason = typeof said?.message === "string" ? said.message : typeof said?.error === "string" ? said.error
    : said?.error && typeof (said.error as { message?: unknown }).message === "string" ? (said.error as { message: string }).message : `HTTP ${answer.status}`;
  throw new RunnerError(answer.status === 401 || answer.status === 403 ? 403 : answer.status === 404 ? 404 : 502, `${what}: ${reason.slice(0, 300)}`);
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record) : []);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const given = (value: unknown): boolean => value !== undefined && value !== null && value !== "";
const differs = (one: unknown, other: unknown): boolean => given(one) && given(other) && String(one).toLowerCase() !== String(other).toLowerCase();
const asFound = (pull: OpenPull): ForgePull => ({ url: pull.url, number: pull.number, created: false, ...(pull.draft === undefined ? {} : { draft: pull.draft }) });

export const livePull = (pull: { state: BranchPull["state"] }): boolean => pull.state === "open" || pull.state === "draft";

export function latestPull<T extends BranchPull>(pulls: readonly T[]): T | null {
  const newest = [...pulls].sort((one, other) => other.number - one.number);
  return newest.find(livePull) ?? newest[0] ?? null;
}

const gitlabState = (item: Record<string, unknown>): BranchPull["state"] => (item.state === "merged" ? "merged" : item.state === "opened" ? (item.draft === true ? "draft" : "open") : "closed");
const giteaState = (item: Record<string, unknown>): BranchPull["state"] => (item.merged === true ? "merged" : item.state === "closed" ? "closed" : item.draft === true ? "draft" : "open");
const bitbucketState = (item: Record<string, unknown>): BranchPull["state"] => (item.state === "MERGED" ? "merged" : item.state === "OPEN" ? (item.draft === true ? "draft" : "open") : "closed");
const azureState = (item: Record<string, unknown>): BranchPull["state"] => (item.status === "completed" ? "merged" : item.status === "abandoned" ? "closed" : item.isDraft === true ? "draft" : "open");
const githubState = (item: Record<string, unknown>): BranchPull["state"] => (item.merged === true || typeof item.merged_at === "string" ? "merged" : item.state === "closed" ? "closed" : item.draft === true ? "draft" : "open");

async function branchPull(input: ForgePullInput, forge: BranchPulls): Promise<ForgePull> {
  const open = await forge.open();
  const named = (pull: OpenPull) => `${forge.prefix}${pull.number} against ${pull.base || "an unknown base"} (${pull.url})`;
  if (input.base === undefined && open.length > 1) {
    throw new RunnerError(409, `${input.head} has ${open.length} open ${forge.kind}s: ${open.map(named).join(", ")}. Nothing was opened or changed: give base to say which one`);
  }
  const same = input.base === undefined ? open[0] : open.find(pull => pull.base === input.base);
  if (same) return asFound(same);
  if (open[0]) {
    throw new RunnerError(409, `${input.head} already has an open ${forge.kind} against another base: ${named(open[0])}. Nothing was opened: `
      + `leave base out or give base ${open[0].base} to use that one, or close it before opening one against ${input.base}`);
  }
  const base = input.base ?? await forge.defaultBranch();
  if (base === input.head) throw new RunnerError(400, "The pull request base must differ from the pushed branch");
  try {
    return await forge.create(base);
  } catch (error) {
    const again = (await forge.open().catch(() => [])).find(pull => pull.base === base);
    if (again) return asFound(again);
    throw error;
  }
}

function gitlab(repository: ForgeRepository, authorization: string, fetcher: Fetch): ForgeApi {
  const base = `https://${repository.host}/api/v4/projects/${encodeURIComponent(repository.fullName)}`;
  const defaultBranch = async () => {
    const answer = await call(fetcher, base, authorization);
    if (answer.status !== 200) refused(answer, "GitLab didn't say the project's default branch");
    return str(record(answer.body).default_branch) || "main";
  };
  return {
    async repository() {
      const answer = await call(fetcher, base, authorization);
      if (answer.status !== 200) refused(answer, `GitLab has no project ${repository.fullName}, or this account can't read it`);
      const item = record(answer.body);
      return { id: String(item.id ?? repository.fullName), fullName: str(item.path_with_namespace) || repository.fullName, defaultBranch: str(item.default_branch) || "main",
        private: item.visibility !== "public" };
    },
    defaultBranch,
    openPullRequest: input => branchPull(input, { kind: "merge request", prefix: `${repository.fullName}!`, defaultBranch,
      async open() {
        const answer = await call(fetcher, `${base}/merge_requests?state=opened&source_branch=${encodeURIComponent(input.head)}&per_page=100`, authorization);
        if (answer.status !== 200) refused(answer, `GitLab didn't list ${input.head}'s open merge requests, so nothing was opened`);
        return list(answer.body).filter(item => str(item.source_branch) === input.head && !differs(item.source_project_id, item.target_project_id))
          .map(item => ({ url: str(item.web_url), number: Number(item.iid), base: str(item.target_branch), draft: item.draft === true }));
      },
      async create(target) {
        const title = input.draft ? `Draft: ${input.title}` : input.title;
        const answer = await call(fetcher, `${base}/merge_requests`, authorization, { method: "POST", body: { source_branch: input.head, target_branch: target, title, description: input.body } });
        if (answer.status !== 201) refused(answer, "GitLab refused the merge request");
        const made = record(answer.body);
        return { url: str(made.web_url), number: Number(made.iid), created: true, ...(input.draft !== undefined ? { draft: input.draft } : {}) };
      },
    }),
    async branchPull(head) {
      const answer = await call(fetcher, `${base}/merge_requests?state=all&source_branch=${encodeURIComponent(head)}&per_page=100`, authorization);
      if (answer.status !== 200) refused(answer, `GitLab didn't list ${head}'s merge requests`);
      return latestPull(list(answer.body).filter(item => str(item.source_branch) === head && !differs(item.source_project_id, item.target_project_id))
        .map(item => ({ url: str(item.web_url), number: Number(item.iid), state: gitlabState(item) })));
    },
    async pullSummary(number) {
      const answer = await call(fetcher, `${base}/merge_requests/${number}`, authorization);
      if (answer.status !== 200) refused(answer, "GitLab didn't show the merge request");
      const item = record(answer.body);
      return { title: str(item.title), state: gitlabState(item), body: str(item.description), author: str(record(item.author).username) || null, createdAt: str(item.created_at), head: str(item.source_branch), base: str(item.target_branch) };
    },
    async pullFiles(number) {
      const changes = await call(fetcher, `${base}/merge_requests/${number}/changes`, authorization);
      if (changes.status !== 200) refused(changes, "GitLab didn't list the merge request's changes");
      const commits = await call(fetcher, `${base}/merge_requests/${number}/commits`, authorization);
      return {
        files: list(record(changes.body).changes).slice(0, MOST_FILES).map(item => ({ path: str(item.new_path), status: item.new_file ? "added" : item.deleted_file ? "removed" : item.renamed_file ? "renamed" : "modified" })),
        commits: (commits.status === 200 ? list(commits.body) : []).map(item => ({ sha: str(item.id), message: str(item.title) })),
      };
    },
  };
}

function gitea(repository: ForgeRepository, authorization: string, fetcher: Fetch): ForgeApi {
  const base = `https://${repository.host}/api/v1/repos/${repository.fullName}`;
  const auth = authorization.replace(/^Bearer /, "token ");
  const defaultBranch = async () => {
    const answer = await call(fetcher, base, auth);
    if (answer.status !== 200) refused(answer, "The forge didn't say the repository's default branch");
    return str(record(answer.body).default_branch) || "main";
  };
  return {
    async repository() {
      const answer = await call(fetcher, base, auth);
      if (answer.status !== 200) refused(answer, `The forge has no repository ${repository.fullName}, or this account can't read it`);
      const item = record(answer.body);
      return { id: String(item.id ?? repository.fullName), fullName: str(item.full_name) || repository.fullName, defaultBranch: str(item.default_branch) || "main", private: item.private === true };
    },
    defaultBranch,
    openPullRequest: input => branchPull(input, { kind: "pull request", prefix: `${repository.fullName}#`, defaultBranch,
      async open() {
        const found: OpenPull[] = [];
        for (let page = 1; page <= GITEA_PAGES; page += 1) {
          const answer = await call(fetcher, `${base}/pulls?state=open&limit=${GITEA_PAGE}&page=${page}`, auth);
          if (answer.status !== 200) refused(answer, `The forge didn't list ${input.head}'s open pull requests, so nothing was opened`);
          const items = list(answer.body);
          for (const item of items) {
            const head = record(item.head);
            const target = record(item.base);
            if (str(head.ref) !== input.head || differs(record(head.repo).full_name, record(target.repo).full_name)) continue;
            found.push({ url: str(item.html_url), number: Number(item.number), base: str(target.ref), ...(typeof item.draft === "boolean" ? { draft: item.draft } : {}) });
          }
          if (items.length < GITEA_PAGE) break;
        }
        return found;
      },
      async create(target) {
        const title = input.draft ? `WIP: ${input.title}` : input.title;
        const answer = await call(fetcher, `${base}/pulls`, auth, { method: "POST", body: { head: input.head, base: target, title, body: input.body } });
        if (answer.status !== 201) refused(answer, "The forge refused the pull request");
        const made = record(answer.body);
        return { url: str(made.html_url), number: Number(made.number), created: true, ...(input.draft !== undefined ? { draft: input.draft } : {}) };
      },
    }),
    async branchPull(head) {
      const answer = await call(fetcher, `${base}/pulls?state=all&sort=recentupdate&limit=${GITEA_PAGE}`, auth);
      if (answer.status !== 200) refused(answer, `The forge didn't list ${head}'s pull requests`);
      return latestPull(list(answer.body).filter(item => str(record(item.head).ref) === head && !differs(record(record(item.head).repo).full_name, record(record(item.base).repo).full_name))
        .map(item => ({ url: str(item.html_url), number: Number(item.number), state: giteaState(item) })));
    },
    async pullSummary(number) {
      const answer = await call(fetcher, `${base}/pulls/${number}`, auth);
      if (answer.status !== 200) refused(answer, "The forge didn't show the pull request");
      const item = record(answer.body);
      return { title: str(item.title), state: giteaState(item), body: str(item.body), author: str(record(item.user).login) || null, createdAt: str(item.created_at), head: str(record(item.head).ref), base: str(record(item.base).ref) };
    },
    async pullFiles(number) {
      const files = await call(fetcher, `${base}/pulls/${number}/files?limit=${MOST_FILES}`, auth);
      if (files.status !== 200) refused(files, "The forge didn't list the pull request's files");
      const commits = await call(fetcher, `${base}/pulls/${number}/commits`, auth);
      return {
        files: list(files.body).map(item => ({ path: str(item.filename), status: str(item.status), additions: Number(item.additions) || 0, deletions: Number(item.deletions) || 0 })),
        commits: (commits.status === 200 ? list(commits.body) : []).map(item => ({ sha: str(item.sha), message: str(record(item.commit).message).split("\n")[0]! })),
      };
    },
  };
}

function bitbucket(repository: ForgeRepository, authorization: string, fetcher: Fetch): ForgeApi {
  const base = `https://api.bitbucket.org/2.0/repositories/${repository.fullName}`;
  const defaultBranch = async () => {
    const answer = await call(fetcher, base, authorization);
    if (answer.status !== 200) refused(answer, "Bitbucket didn't say the repository's main branch");
    return str(record(record(answer.body).mainbranch).name) || "main";
  };
  return {
    async repository() {
      const answer = await call(fetcher, base, authorization);
      if (answer.status !== 200) refused(answer, `Bitbucket has no repository ${repository.fullName}, or this account can't read it`);
      const item = record(answer.body);
      return { id: str(item.uuid).replace(/[{}]/g, "") || repository.fullName, fullName: str(item.full_name) || repository.fullName,
        defaultBranch: str(record(item.mainbranch).name) || "main", private: item.is_private !== false };
    },
    defaultBranch,
    openPullRequest: input => branchPull(input, { kind: "pull request", prefix: `${repository.fullName}#`, defaultBranch,
      async open() {
        const query = encodeURIComponent(`source.branch.name="${input.head.replace(/["\\]/g, "\\$&")}" AND state="OPEN"`);
        const answer = await call(fetcher, `${base}/pullrequests?q=${query}&pagelen=50`, authorization);
        if (answer.status !== 200) refused(answer, `Bitbucket didn't list ${input.head}'s open pull requests, so nothing was opened`);
        return list(record(answer.body).values)
          .filter(item => str(record(record(item.source).branch).name) === input.head && !differs(record(record(item.source).repository).full_name, record(record(item.destination).repository).full_name))
          .map(item => ({ url: str(record(record(item.links).html).href), number: Number(item.id), base: str(record(record(item.destination).branch).name), draft: item.draft === true }));
      },
      async create(target) {
        const answer = await call(fetcher, `${base}/pullrequests`, authorization, { method: "POST", body: {
          title: input.title, description: input.body, source: { branch: { name: input.head } }, destination: { branch: { name: target } }, ...(input.draft ? { draft: true } : {}),
        } });
        if (answer.status !== 201) refused(answer, "Bitbucket refused the pull request");
        const made = record(answer.body);
        return { url: str(record(record(made.links).html).href), number: Number(made.id), created: true, ...(input.draft !== undefined ? { draft: input.draft } : {}) };
      },
    }),
    async branchPull(head) {
      const query = encodeURIComponent(`source.branch.name="${head.replace(/["\\]/g, "\\$&")}" AND (state="OPEN" OR state="MERGED" OR state="DECLINED" OR state="SUPERSEDED")`);
      const answer = await call(fetcher, `${base}/pullrequests?q=${query}&sort=-created_on&pagelen=50`, authorization);
      if (answer.status !== 200) refused(answer, `Bitbucket didn't list ${head}'s pull requests`);
      return latestPull(list(record(answer.body).values)
        .filter(item => str(record(record(item.source).branch).name) === head && !differs(record(record(item.source).repository).full_name, record(record(item.destination).repository).full_name))
        .map(item => ({ url: str(record(record(item.links).html).href), number: Number(item.id), state: bitbucketState(item) })));
    },
    async pullSummary(number) {
      const answer = await call(fetcher, `${base}/pullrequests/${number}`, authorization);
      if (answer.status !== 200) refused(answer, "Bitbucket didn't show the pull request");
      const item = record(answer.body);
      return { title: str(item.title), state: bitbucketState(item), body: str(item.description), author: str(record(item.author).display_name) || null, createdAt: str(item.created_on),
        head: str(record(record(item.source).branch).name), base: str(record(record(item.destination).branch).name) };
    },
    async pullFiles(number) {
      const files = await call(fetcher, `${base}/pullrequests/${number}/diffstat?pagelen=100`, authorization);
      if (files.status !== 200) refused(files, "Bitbucket didn't list the pull request's files");
      const commits = await call(fetcher, `${base}/pullrequests/${number}/commits`, authorization);
      return {
        files: list(record(files.body).values).map(item => ({ path: str(record(item.new).path) || str(record(item.old).path), status: str(item.status),
          additions: Number(item.lines_added) || 0, deletions: Number(item.lines_removed) || 0 })),
        commits: list(record(commits.body).values).map(item => ({ sha: str(item.hash), message: str(item.message).split("\n")[0]! })),
      };
    },
  };
}

function azure(repository: ForgeRepository, authorization: string, fetcher: Fetch): ForgeApi {
  const [organization, project, name] = repository.fullName.split("/") as [string, string, string];
  const base = `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(name)}`;
  const web = `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/_git/${encodeURIComponent(name)}/pullrequest`;
  const defaultBranch = async () => {
    const answer = await call(fetcher, `${base}?api-version=7.1`, authorization);
    if (answer.status !== 200) refused(answer, "Azure DevOps didn't say the repository's default branch");
    return str(record(answer.body).defaultBranch).replace(/^refs\/heads\//, "") || "main";
  };
  return {
    async repository() {
      const answer = await call(fetcher, `${base}?api-version=7.1`, authorization);
      if (answer.status !== 200) refused(answer, `Azure DevOps has no repository ${repository.fullName}, or this account can't read it`);
      const item = record(answer.body);
      const owner = record(item.project);
      return { id: str(item.id) || repository.fullName, fullName: `${organization}/${str(owner.name) || project}/${str(item.name) || name}`,
        defaultBranch: str(item.defaultBranch).replace(/^refs\/heads\//, "") || "main", private: owner.visibility !== "public" };
    },
    defaultBranch,
    openPullRequest: input => branchPull(input, { kind: "pull request", prefix: `${repository.fullName}#`, defaultBranch,
      async open() {
        const source = `refs/heads/${input.head}`;
        const answer = await call(fetcher, `${base}/pullrequests?searchCriteria.sourceRefName=${encodeURIComponent(source)}&searchCriteria.status=active&api-version=7.1`, authorization);
        if (answer.status !== 200) refused(answer, `Azure DevOps didn't list ${input.head}'s open pull requests, so nothing was opened`);
        return list(record(answer.body).value).filter(item => str(item.sourceRefName) === source && !given(item.forkSource))
          .map(item => ({ url: `${web}/${Number(item.pullRequestId)}`, number: Number(item.pullRequestId), base: str(item.targetRefName).replace(/^refs\/heads\//, ""), draft: item.isDraft === true }));
      },
      async create(target) {
        const answer = await call(fetcher, `${base}/pullrequests?api-version=7.1`, authorization, { method: "POST", body: {
          sourceRefName: `refs/heads/${input.head}`, targetRefName: `refs/heads/${target}`, title: input.title, description: input.body, ...(input.draft ? { isDraft: true } : {}),
        } });
        if (answer.status !== 201 && answer.status !== 200) refused(answer, "Azure DevOps refused the pull request");
        const made = record(answer.body);
        return { url: `${web}/${Number(made.pullRequestId)}`, number: Number(made.pullRequestId), created: true, ...(input.draft !== undefined ? { draft: input.draft } : {}) };
      },
    }),
    async branchPull(head) {
      const source = `refs/heads/${head}`;
      const answer = await call(fetcher, `${base}/pullrequests?searchCriteria.sourceRefName=${encodeURIComponent(source)}&searchCriteria.status=all&api-version=7.1`, authorization);
      if (answer.status !== 200) refused(answer, `Azure DevOps didn't list ${head}'s pull requests`);
      return latestPull(list(record(answer.body).value).filter(item => str(item.sourceRefName) === source && !given(item.forkSource))
        .map(item => ({ url: `${web}/${Number(item.pullRequestId)}`, number: Number(item.pullRequestId), state: azureState(item) })));
    },
    async pullSummary(number) {
      const answer = await call(fetcher, `${base}/pullrequests/${number}?api-version=7.1`, authorization);
      if (answer.status !== 200) refused(answer, "Azure DevOps didn't show the pull request");
      const item = record(answer.body);
      return { title: str(item.title), state: azureState(item), body: str(item.description), author: str(record(item.createdBy).displayName) || null, createdAt: str(item.creationDate),
        head: str(item.sourceRefName).replace(/^refs\/heads\//, ""), base: str(item.targetRefName).replace(/^refs\/heads\//, "") };
    },
    async pullFiles(number) {
      const iterations = await call(fetcher, `${base}/pullRequests/${number}/iterations?api-version=7.1`, authorization);
      if (iterations.status !== 200) refused(iterations, "Azure DevOps didn't list the pull request's changes");
      const last = list(record(iterations.body).value).at(-1);
      const changes = last ? await call(fetcher, `${base}/pullRequests/${number}/iterations/${Number(last.id)}/changes?api-version=7.1`, authorization) : undefined;
      const commits = await call(fetcher, `${base}/pullRequests/${number}/commits?api-version=7.1`, authorization);
      return {
        files: list(record(changes?.body).changeEntries).slice(0, MOST_FILES).map(item => ({ path: str(record(item.item).path).replace(/^\//, ""), status: str(item.changeType) })),
        commits: list(record(commits.body).value).map(item => ({ sha: str(item.commitId), message: str(item.comment).split("\n")[0]! })),
      };
    },
  };
}

function github(repository: ForgeRepository, authorization: string, fetcher: Fetch): ForgeApi {
  const api = repository.provider === "github" ? "https://api.github.com" : `https://${repository.host}/api/v3`;
  const base = `${api}/repos/${repository.fullName}`;
  const defaultBranch = async () => {
    const answer = await call(fetcher, base, authorization);
    if (answer.status !== 200) refused(answer, "GitHub didn't say the repository's default branch");
    return str(record(answer.body).default_branch) || "main";
  };
  return {
    async repository() {
      const answer = await call(fetcher, base, authorization);
      if (answer.status !== 200) refused(answer, `GitHub has no repository ${repository.fullName}, or this account can't read it`);
      const item = record(answer.body);
      return { id: String(item.id ?? repository.fullName), fullName: str(item.full_name) || repository.fullName, defaultBranch: str(item.default_branch) || "main", private: item.private === true };
    },
    defaultBranch,
    openPullRequest: input => branchPull(input, { kind: "pull request", prefix: `${repository.fullName}#`, defaultBranch,
      async open() {
        const owner = repository.fullName.split("/")[0]!;
        const answer = await call(fetcher, `${base}/pulls?state=open&per_page=100&head=${encodeURIComponent(`${owner}:${input.head}`)}`, authorization);
        if (answer.status !== 200) refused(answer, `GitHub didn't list ${input.head}'s open pull requests, so nothing was opened`);
        return list(answer.body).filter(item => str(record(item.head).ref) === input.head && !differs(record(record(item.head).repo).full_name, repository.fullName))
          .map(item => ({ url: str(item.html_url), number: Number(item.number), base: str(record(item.base).ref), draft: item.draft === true }));
      },
      async create(target) {
        const answer = await call(fetcher, `${base}/pulls`, authorization, { method: "POST", body: { head: input.head, base: target, title: input.title, body: input.body, ...(input.draft ? { draft: true } : {}) } });
        if (answer.status !== 201) refused(answer, "GitHub refused the pull request");
        const made = record(answer.body);
        return { url: str(made.html_url), number: Number(made.number), created: true, draft: made.draft === true };
      },
    }),
    async branchPull(head) {
      const owner = repository.fullName.split("/")[0]!;
      const answer = await call(fetcher, `${base}/pulls?state=all&per_page=100&head=${encodeURIComponent(`${owner}:${head}`)}`, authorization);
      if (answer.status !== 200) refused(answer, `GitHub didn't list ${head}'s pull requests`);
      return latestPull(list(answer.body).filter(item => str(record(item.head).ref) === head && !differs(record(record(item.head).repo).full_name, repository.fullName))
        .map(item => ({ url: str(item.html_url), number: Number(item.number), state: githubState(item) })));
    },
    async pullSummary(number) {
      const answer = await call(fetcher, `${base}/pulls/${number}`, authorization);
      if (answer.status !== 200) refused(answer, "GitHub didn't show the pull request");
      const item = record(answer.body);
      return { title: str(item.title), state: githubState(item), body: str(item.body), author: str(record(item.user).login) || null, createdAt: str(item.created_at), head: str(record(item.head).ref), base: str(record(item.base).ref) };
    },
    async pullFiles(number) {
      const files = await call(fetcher, `${base}/pulls/${number}/files?per_page=100`, authorization);
      if (files.status !== 200) refused(files, "GitHub didn't list the pull request's files");
      const commits = await call(fetcher, `${base}/pulls/${number}/commits?per_page=100`, authorization);
      return {
        files: list(files.body).map(item => ({ path: str(item.filename), status: str(item.status), additions: Number(item.additions) || 0, deletions: Number(item.deletions) || 0,
          ...(typeof item.patch === "string" ? { patch: item.patch.slice(0, 200_000) } : {}) })),
        commits: list(commits.body).map(item => ({ sha: str(item.sha), message: str(record(item.commit).message).split("\n")[0]!,
          author: str(record(record(item.commit).author).name) || str(record(item.author).login), date: str(record(record(item.commit).author).date) })),
      };
    },
  };
}

export function forgeApi(repository: ForgeRepository, authorization: string, fetcher: Fetch = fetch): ForgeApi | undefined {
  switch (repository.provider) {
    case "github": case "github-enterprise": return github(repository, authorization, fetcher);
    case "gitlab": return gitlab(repository, authorization, fetcher);
    case "gitea": return gitea(repository, authorization, fetcher);
    case "bitbucket": return bitbucket(repository, authorization, fetcher);
    case "azure-devops": return azure(repository, authorization, fetcher);
    case "git": return undefined;
  }
}
