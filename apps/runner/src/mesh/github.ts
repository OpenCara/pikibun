import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  GitHubCommentView, GitHubIssueResult, GitHubIssueView, GitHubMergeResult, GitHubPullRequestView, GitHubReviewCommentView, GitHubReviewView,
} from "../../../../packages/shared/src/types.js";
import { RunnerError } from "../protocol.js";
import { latestPull, type BranchPull } from "./forges.js";

const API = "https://api.github.com";
const REMOTE_TIMEOUT_MS = 20_000;
const READ_BYTES = 96 * 1024;
const PAGE_BYTES = 4 * 1024 * 1024;
const LIST_ITEMS = 100;
const CHECK_PAGES = 10;
const BODY_CHARACTERS = 16_000;
const HUNK_CHARACTERS = 1_500;
const DUPLICATE_ISSUE_MINUTES = 15;
const COMMENT_SKEW_MS = 5_000;
const COMMENT_REREADS_MS = [0, 5_000, 10_000];
const UNCLEAR_COMMENT_MS = 10 * 60_000;
const encoder = new TextEncoder();

interface Remembered { etag: string; bytes: Uint8Array; link: string | null }

const ENTRY_LIMIT = 1000;
const ENTRY_BYTES = 4 * 1024 * 1024;
const TOTAL_BYTES = 64 * 1024 * 1024;
const LONGEST_LIMIT_MS = 60 * 60_000;
const UNKNOWN_LIMIT_MS = 60_000;

export class GitHubMemory {
  readonly #reads = new Map<string, Remembered>();
  readonly #limits = new Map<string, number>();
  readonly #users = new Map<string, string>();
  readonly #unclear = new Map<string, { since: number; last: number }>();
  #held = 0;

  static key(token: string): string {
    return createHash("sha256").update(token).digest("base64url");
  }

  #drop(id: string): void {
    const entry = this.#reads.get(id);
    if (!entry) return;
    this.#reads.delete(id);
    this.#held -= entry.bytes.byteLength;
  }

  recall(token: string, url: string): Remembered | undefined {
    const id = `${GitHubMemory.key(token)} ${url}`;
    const entry = this.#reads.get(id);
    if (!entry) return undefined;
    this.#reads.delete(id);
    this.#reads.set(id, entry);
    return entry;
  }

  remember(token: string, url: string, response: Response, bytes: Uint8Array): void {
    const id = `${GitHubMemory.key(token)} ${url}`;
    this.#drop(id);
    const etag = response.headers.get("etag");
    if (!etag || !/^(?:W\/)?"[\x21\x23-\x7e]{1,200}"$/.test(etag) || bytes.byteLength > ENTRY_BYTES) return;
    this.#reads.set(id, { etag, bytes, link: response.headers.get("link") });
    this.#held += bytes.byteLength;
    for (const oldest of this.#reads.keys()) {
      if (this.#reads.size <= ENTRY_LIMIT && this.#held <= TOTAL_BYTES) break;
      this.#drop(oldest);
    }
  }

  forget(token: string, url: string): void {
    this.#drop(`${GitHubMemory.key(token)} ${url}`);
  }

  limit(token: string, response: Response, now = Date.now()): number {
    const retry = Number(response.headers.get("retry-after"));
    const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
    const until = Math.min(retry > 0 ? now + retry * 1000 : reset > now ? reset : now + UNKNOWN_LIMIT_MS, now + LONGEST_LIMIT_MS);
    for (const [id, end] of this.#limits) if (end <= now) this.#limits.delete(id);
    if (this.#limits.size >= ENTRY_LIMIT) this.#limits.delete(this.#limits.keys().next().value!);
    this.#limits.set(GitHubMemory.key(token), until);
    return until;
  }

  limitedUntil(token: string, now = Date.now()): number | undefined {
    const id = GitHubMemory.key(token);
    const until = this.#limits.get(id);
    if (until === undefined) return undefined;
    if (until > now) return until;
    this.#limits.delete(id);
    return undefined;
  }

  unclearComment(token: string, thread: string, now = Date.now()): number | undefined {
    const id = `${GitHubMemory.key(token)} ${thread}`;
    const kept = this.#unclear.get(id);
    if (kept === undefined) return undefined;
    if (kept.last > now - UNCLEAR_COMMENT_MS) return kept.since;
    this.#unclear.delete(id);
    return undefined;
  }

  noteUnclearComment(token: string, thread: string, started: number): void {
    const id = `${GitHubMemory.key(token)} ${thread}`;
    const kept = this.#unclear.get(id);
    const since = kept && kept.last > started - UNCLEAR_COMMENT_MS ? Math.min(kept.since, started) : started;
    this.#unclear.delete(id);
    if (this.#unclear.size >= ENTRY_LIMIT) this.#unclear.delete(this.#unclear.keys().next().value!);
    this.#unclear.set(id, { since, last: started });
  }

  settleComment(token: string, thread: string): void {
    this.#unclear.delete(`${GitHubMemory.key(token)} ${thread}`);
  }

  user(token: string): string | undefined { return this.#users.get(GitHubMemory.key(token)); }

  knowUser(token: string, id: string): void {
    if (this.#users.size >= ENTRY_LIMIT) this.#users.delete(this.#users.keys().next().value!);
    this.#users.set(GitHubMemory.key(token), id);
  }
}

const rateLimited = (response: Response): boolean => response.status === 429
  || (response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")));

function rateLimitText(until: number, now = Date.now()): string {
  const minutes = Math.max(1, Math.ceil((until - now) / 60_000));
  return `The GitHub rate limit of the credential this host uses is used up until ${new Date(until).toISOString().slice(11, 16)} UTC, in about ${minutes} minute${minutes === 1 ? "" : "s"}. `
    + "Until then this host makes no GitHub requests with it, so retrying sooner gets nothing: carry on with work that doesn't need GitHub";
}

const refusalReason = (result: Record<string, unknown> | null): string =>
  (typeof result?.message === "string" ? result.message.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 300).replace(/\.+$/, "") : "");

function unreadableText(path: string, result: Record<string, unknown> | null): string {
  const refusal = "The credential this host uses for GitHub cannot read this repository";
  const reason = refusalReason(result);
  const owner = /^\/repos\/([A-Za-z0-9_.-]{1,100})\//.exec(path)?.[1];
  if (owner && /OAuth App access restrictions/i.test(reason)) {
    return `${refusal}: the ${owner} organization restricts OAuth apps, and hasn't approved the one this credential was made with. `
      + `An owner of ${owner} approves it at https://github.com/organizations/${owner}/settings/oauth_application_policy, `
      + `or this host's person keeps another token for it (pikibun mesh credential github.com --repository "${owner}/*")`;
  }
  return reason ? `${refusal}: ${reason}` : refusal;
}

async function boundedBytes(response: Response, limit: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (reader) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) throw new Error("GitHub response too large");
      chunks.push(part.value);
    }
  } catch (error) {
    await reader?.cancel().catch(() => {});
    throw error;
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

const parseJson = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));

function lastPage(link: string | null): number | null {
  const last = /<[^>]*[?&]page=(\d{1,6})[^>]*>;\s*rel="last"/.exec(link ?? "");
  return last ? Number(last[1]) : null;
}

function serverDate(response: Response): number | null {
  const date = Date.parse(response.headers.get("date") ?? "");
  return Number.isFinite(date) ? date : null;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RunnerError(502, "GitHub returned an unexpected response");
  return value as Record<string, unknown>;
}

const string = (value: unknown): string => (typeof value === "string" ? value : "");
const nullableString = (value: unknown): string | null => (typeof value === "string" ? value : null);
const integer = (value: unknown): number | null => (Number.isSafeInteger(value) ? value as number : null);
const login = (user: unknown): string | null => (user && typeof user === "object" ? nullableString((user as Record<string, unknown>).login) : null);

function clip(value: unknown): string {
  const body = string(value);
  return body.length <= BODY_CHARACTERS ? body : `${body.slice(0, BODY_CHARACTERS)}\n… ${body.length - BODY_CHARACTERS} more characters`;
}

const passed = (check: GitHubPullRequestView["checks"][number]) => check.status === "completed" && ["success", "neutral", "skipped"].includes(check.conclusion ?? "");

function fit(view: GitHubIssueView): GitHubIssueView {
  const size = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
  let total = size(view);
  if (total <= READ_BYTES) return view;
  const pull = view.pullRequest;
  const entries = [
    ...view.comments.map(item => ({ list: "comments" as const, item, at: item.createdAt })),
    ...(pull?.reviews ?? []).map(item => ({ list: "reviews" as const, item, at: item.submittedAt ?? "" })),
    ...(pull?.reviewComments ?? []).map(item => ({ list: "reviewComments" as const, item, at: item.createdAt })),
  ].sort((left, right) => left.at.localeCompare(right.at));
  const dropped = new Set<object>();
  const omitted = { ...view.omitted };
  const drop = (entry: (typeof entries)[number]) => {
    dropped.add(entry.item);
    omitted[entry.list] = (omitted[entry.list] ?? 0) + 1;
  };
  const build = (): GitHubIssueView => ({
    ...view, comments: view.comments.filter(item => !dropped.has(item)),
    ...(pull ? { pullRequest: { ...pull, reviews: pull.reviews.filter(item => !dropped.has(item)), reviewComments: pull.reviewComments.filter(item => !dropped.has(item)) } } : {}),
    omitted,
  });
  let next = 0;
  for (; next < entries.length && total > READ_BYTES; next++) {
    drop(entries[next]!);
    total -= size(entries[next]!.item) + 1;
  }
  let result = build();
  for (; next < entries.length && size(result) > READ_BYTES; next++) {
    drop(entries[next]!);
    result = build();
  }
  for (let length = view.body.length; size(result) > READ_BYTES && length > 0;) {
    length = Math.floor(length / 2);
    result.body = length ? `${view.body.slice(0, length)}\n… cut to fit the read limit` : "";
  }
  while (size(result) > READ_BYTES && result.pullRequest?.checks.length) {
    result.pullRequest.checks = result.pullRequest.checks.slice(0, -1);
    omitted.checks = (omitted.checks ?? 0) + 1;
  }
  if (size(result) > READ_BYTES) throw new RunnerError(502, "This issue or pull request is too large to read");
  return result;
}

const sharedMemory = new GitHubMemory();

const moved = (status: number) => status === 301 || status === 302 || status === 307 || status === 308;

class GitHubMoved extends RunnerError {
  constructor() { super(502, "GitHub could not complete the read. Try again later"); }
}

export class GitHubApi {
  constructor(private readonly token: string, private readonly memory: GitHubMemory = sharedMemory) {}

  #headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "OpenCara-Agent-Workspace" };
  }

  #limited(): void {
    const until = this.memory.limitedUntil(this.token);
    if (until !== undefined) throw new RunnerError(429, rateLimitText(until));
  }

  async get(path: string, limit = PAGE_BYTES): Promise<{ value: unknown; last: number | null; date: number | null }> {
    const url = `${API}${path}`;
    this.#limited();
    const remembered = this.memory.recall(this.token, url);
    let response: Response;
    try {
      response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS), headers: { ...this.#headers(), ...(remembered ? { "If-None-Match": remembered.etag } : {}) } });
    } catch { throw new RunnerError(502, "GitHub could not be reached. Try again later"); }
    if (response.status === 304 && remembered) {
      await response.body?.cancel();
      return { value: parseJson(remembered.bytes), last: lastPage(remembered.link), date: serverDate(response) };
    }
    if (response.status !== 200) {
      const limited = rateLimited(response);
      if (!limited) this.memory.forget(this.token, url);
      if (response.status === 403 && !limited) throw new RunnerError(403, unreadableText(path, await this.#answer(response, 65_536)));
      await response.body?.cancel();
      if (response.status === 401) throw new RunnerError(409, "GitHub no longer accepts the credential this host uses for it: its person replaces it (pikibun mesh credential github.com)");
      if (limited) throw new RunnerError(429, rateLimitText(this.memory.limit(this.token, response)));
      if (response.status === 404 || response.status === 410) throw new RunnerError(404, "GitHub has no such issue or pull request in this repository, or the credential this host uses can't read it");
      if (moved(response.status)) throw new GitHubMoved();
      throw new RunnerError(502, "GitHub could not complete the read. Try again later");
    }
    let value: unknown;
    let bytes: Uint8Array;
    try { bytes = await boundedBytes(response, limit); value = parseJson(bytes); }
    catch { throw new RunnerError(502, "GitHub returned a response too large or malformed to read"); }
    this.memory.remember(this.token, url, response, bytes);
    return { value, last: lastPage(response.headers.get("link")), date: serverDate(response) };
  }

  async #newest(path: string): Promise<{ items: Record<string, unknown>[]; omitted: number }> {
    const page = async (number: number) => {
      const result = await this.get(`${path}?per_page=${LIST_ITEMS}&page=${number}`);
      if (!Array.isArray(result.value)) throw new RunnerError(502, "GitHub returned an unexpected response");
      return { items: result.value.map(record), last: result.last };
    };
    const first = await page(1);
    if (first.last === null || first.last <= 1) return { items: first.items, omitted: 0 };
    const [previous, last] = await Promise.all([first.last > 2 ? page(first.last - 1) : first, page(first.last)]);
    const items = [...previous.items, ...last.items].slice(-LIST_ITEMS);
    return { items, omitted: (first.last - 1) * LIST_ITEMS + last.items.length - items.length };
  }

  async #checkListing(path: string, key: string): Promise<{ items: Record<string, unknown>[]; total: number }> {
    const page = async (number: number) => {
      const value = record((await this.get(`${path}?per_page=${LIST_ITEMS}&page=${number}`)).value);
      const items = value[key];
      if (!Array.isArray(items)) throw new RunnerError(502, "GitHub returned an unexpected response");
      return { items: items.map(record), total: integer(value.total_count) ?? items.length };
    };
    const first = await page(1);
    const pages = Math.min(Math.ceil(first.total / LIST_ITEMS), CHECK_PAGES);
    const rest = await Promise.all(Array.from({ length: Math.max(pages - 1, 0) }, (_, index) => page(index + 2)));
    return { items: [first, ...rest].flatMap(result => result.items), total: Math.max(first.total, first.items.length) };
  }

  async #checks(base: string, sha: string): Promise<{ checks: GitHubPullRequestView["checks"]; omitted: number }> {
    const [runs, statuses] = await Promise.all([this.#checkListing(`${base}/commits/${sha}/check-runs`, "check_runs"), this.#checkListing(`${base}/commits/${sha}/status`, "statuses")]);
    const all = [
      ...runs.items.map(run => ({ name: string(run.name).slice(0, 200), status: string(run.status), conclusion: nullableString(run.conclusion) })),
      ...statuses.items.map(status => {
        const state = string(status.state);
        return { name: string(status.context).slice(0, 200), status: state === "pending" ? "pending" : "completed", conclusion: state === "pending" ? null : state };
      }),
    ];
    const kept = [...all.filter(check => !passed(check)), ...all.filter(passed)].slice(0, LIST_ITEMS);
    return { checks: kept, omitted: runs.total + statuses.total - kept.length };
  }

  async readIssue(fullName: string, number: number): Promise<GitHubIssueView> {
    const base = `/repos/${fullName}`;
    const issue = record((await this.get(`${base}/issues/${number}`)).value);
    const isPull = issue.pull_request !== undefined && issue.pull_request !== null;
    const [comments, details, reviews, reviewComments] = await Promise.all([
      this.#newest(`${base}/issues/${number}/comments`),
      isPull ? this.get(`${base}/pulls/${number}`).then(result => record(result.value)) : undefined,
      isPull ? this.#newest(`${base}/pulls/${number}/reviews`) : undefined,
      isPull ? this.#newest(`${base}/pulls/${number}/comments`) : undefined,
    ]);
    let pullRequest: GitHubPullRequestView | undefined;
    let checksOmitted = 0;
    if (details && reviews && reviewComments) {
      const head = record(details.head);
      const target = record(details.base);
      const sha = string(head.sha);
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new RunnerError(502, "GitHub returned an unexpected pull request");
      const headRepository = head.repo && typeof head.repo === "object" ? nullableString((head.repo as Record<string, unknown>).full_name) : null;
      const found = await this.#checks(base, sha);
      checksOmitted = found.omitted;
      pullRequest = {
        draft: details.draft === true, merged: details.merged === true, mergeable: typeof details.mergeable === "boolean" ? details.mergeable : null,
        mergeableState: string(details.mergeable_state),
        head: { ref: string(head.ref), sha, repository: headRepository }, base: { ref: string(target.ref), sha: string(target.sha) },
        reviews: reviews.items.map((item): GitHubReviewView => ({
          id: integer(item.id) ?? 0, author: login(item.user), state: string(item.state), submittedAt: nullableString(item.submitted_at), commit: nullableString(item.commit_id),
          body: clip(item.body), url: string(item.html_url),
        })),
        reviewComments: reviewComments.items.map((item): GitHubReviewCommentView => {
          const hunk = string(item.diff_hunk);
          return {
            id: integer(item.id) ?? 0, inReplyTo: integer(item.in_reply_to_id), author: login(item.user), createdAt: string(item.created_at),
            path: string(item.path), line: integer(item.line), originalLine: integer(item.original_line), commit: string(item.commit_id), body: clip(item.body),
            diffHunk: hunk.length <= HUNK_CHARACTERS ? hunk : `… ${hunk.length - HUNK_CHARACTERS} earlier characters\n${hunk.slice(-HUNK_CHARACTERS)}`,
            url: string(item.html_url),
          };
        }),
        checks: found.checks,
      };
    }
    const omitted = {
      ...(comments.omitted ? { comments: comments.omitted } : {}), ...(reviews?.omitted ? { reviews: reviews.omitted } : {}),
      ...(reviewComments?.omitted ? { reviewComments: reviewComments.omitted } : {}), ...(checksOmitted ? { checks: checksOmitted } : {}),
    };
    const labels = Array.isArray(issue.labels) ? issue.labels.map(label => (typeof label === "string" ? label : string(record(label).name))) : [];
    return fit({
      repository: fullName, number, url: string(issue.html_url), title: string(issue.title), state: string(issue.state), author: login(issue.user),
      createdAt: string(issue.created_at), body: clip(issue.body), labels,
      comments: comments.items.map((item): GitHubCommentView => ({ id: integer(item.id) ?? 0, author: login(item.user), createdAt: string(item.created_at), body: clip(item.body), url: string(item.html_url) })),
      ...(pullRequest ? { pullRequest } : {}), ...(Object.keys(omitted).length ? { omitted } : {}),
    });
  }

  async #send(method: "POST" | "PUT", path: string, body: unknown): Promise<Response | undefined> {
    this.#limited();
    try {
      return await fetch(`${API}${path}`, { method, redirect: "manual", signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS), headers: { ...this.#headers(), "Content-Type": "application/json" }, body: JSON.stringify(body) });
    } catch {
      return undefined;
    }
  }

  async #answer(response: Response, limit: number): Promise<Record<string, unknown> | null> {
    try {
      const value = parseJson(await boundedBytes(response, limit));
      return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }

  #refused(response: Response, result: Record<string, unknown> | null, what: string): never {
    if (response.status === 401) throw new RunnerError(409, "GitHub no longer accepts the credential this host uses for it: its person replaces it (pikibun mesh credential github.com)");
    if (rateLimited(response)) throw new RunnerError(429, rateLimitText(this.memory.limit(this.token, response)));
    throw new RunnerError(422, `${what}: ${refusalReason(result) || `HTTP ${response.status}`}`);
  }

  #commentUrl(given: unknown): string | undefined {
    let url: URL;
    try { url = new URL(string(given)); } catch { return undefined; }
    return url.protocol === "https:" && url.hostname === "github.com" ? url.href : undefined;
  }

  async #ownComments(fullName: string, issue: number, body: string, now: () => number): Promise<{ found: { id: number; url: string; createdAt: number }[]; offset: number } | undefined> {
    const user = await this.#user();
    if (!user) return undefined;
    const path = `/repos/${fullName}/issues/${issue}/comments?per_page=${LIST_ITEMS}&page=`;
    let page = await this.get(`${path}1`);
    if (page.last !== null && page.last > 1) page = await this.get(`${path}${page.last}`);
    const offset = page.date === null ? 0 : page.date - now();
    if (!Array.isArray(page.value)) return undefined;
    const found = page.value.flatMap(item => {
      if (!item || typeof item !== "object") return [];
      const comment = item as Record<string, unknown>;
      const author = comment.user && typeof comment.user === "object" ? (comment.user as Record<string, unknown>).id : undefined;
      const createdAt = Date.parse(string(comment.created_at));
      if (String(author) !== user || comment.body !== body || !Number.isFinite(createdAt) || !Number.isSafeInteger(comment.id)) return [];
      const url = this.#commentUrl(comment.html_url);
      return url ? [{ id: comment.id as number, url, createdAt }] : [];
    });
    return { found, offset };
  }

  async comment(fullName: string, issue: number, body: string, now: () => number = Date.now, wait: (ms: number) => Promise<unknown> = delay): Promise<{ id: number; url: string }> {
    const thread = `${fullName}#${issue} ${createHash("sha256").update(body).digest("base64url")}`;
    const since = (seen: { found: { id: number; url: string; createdAt: number }[]; offset: number }, startedAt: number) => {
      const fresh = seen.found.filter(item => item.createdAt >= startedAt + seen.offset - COMMENT_SKEW_MS).sort((left, right) => left.createdAt - right.createdAt).at(-1);
      return fresh && { id: fresh.id, url: fresh.url };
    };
    const earlier = this.memory.unclearComment(this.token, thread, now());
    if (earlier !== undefined) {
      const seen = await this.#ownComments(fullName, issue, body, now).catch(() => undefined);
      if (!seen) {
        throw new RunnerError(502, `An earlier comment with this exact body on ${fullName}#${issue} was left unconfirmed, and GitHub couldn't be read to see whether it landed. `
          + "Nothing was posted: look at the thread before commenting again");
      }
      const landed = since(seen, earlier);
      if (landed) {
        this.memory.settleComment(this.token, thread);
        return landed;
      }
    }
    const started = now();
    const ambiguous = async (created = false): Promise<{ id: number; url: string }> => {
      let read = false;
      for (const pause of COMMENT_REREADS_MS) {
        if (pause) await wait(pause);
        const seen = await this.#ownComments(fullName, issue, body, now).catch(() => undefined);
        if (!seen) continue;
        read = true;
        const fresh = since(seen, started);
        if (fresh) {
          this.memory.settleComment(this.token, thread);
          return fresh;
        }
      }
      this.memory.noteUnclearComment(this.token, thread, started);
      const seconds = COMMENT_REREADS_MS.reduce((total, pause) => total + pause, 0) / 1000;
      const again = `A comment with this exact body on ${fullName}#${issue} in the next ${UNCLEAR_COMMENT_MS / 60_000} minutes looks for this one first, so it isn't posted twice`;
      if (created) throw new RunnerError(502, `GitHub said it created the comment on ${fullName}#${issue} but didn't return it, and it isn't listed yet. Look at the thread before commenting again. ${again}`);
      if (read) {
        throw new RunnerError(502, `GitHub didn't confirm the comment on ${fullName}#${issue}, and none with this body from this account has appeared there after ${seconds} seconds. `
          + `It may still appear: look at the thread before commenting again. ${again}`);
      }
      throw new RunnerError(502, `GitHub could not confirm the outcome, and its comments couldn't be read. Look at the issue or pull request before commenting again. ${again}`);
    };
    const response = await this.#send("POST", `/repos/${fullName}/issues/${issue}/comments`, { body });
    if (!response) return ambiguous();
    const result = await this.#answer(response, 1024 * 1024);
    if (response.status >= 400 && response.status < 500) this.#refused(response, result, `GitHub did not take the comment on ${fullName}#${issue}`);
    if (response.status !== 201 || typeof result?.id !== "number") return ambiguous(response.status === 201);
    const url = this.#commentUrl(result.html_url);
    if (!url) return ambiguous(true);
    this.memory.settleComment(this.token, thread);
    return { id: result.id, url };
  }

  async #mergeState(fullName: string, pull: number): Promise<{ merged: true; sha: string; head: string } | { merged: false; state: string; head: string } | undefined> {
    try {
      const value = record((await this.get(`/repos/${fullName}/pulls/${pull}`)).value);
      const sha = value.merge_commit_sha;
      const found = value.head && typeof value.head === "object" ? (value.head as Record<string, unknown>).sha : undefined;
      const head = typeof found === "string" ? found : "";
      if (value.merged === true) return typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha) ? { merged: true, sha, head } : undefined;
      if (value.merged !== false || (value.state !== "open" && value.state !== "closed")) return undefined;
      return { merged: false, state: value.state, head };
    } catch {
      return undefined;
    }
  }

  async merge(fullName: string, pull: number, sha: string, method: string): Promise<GitHubMergeResult> {
    const url = `https://github.com/${fullName}/pull/${pull}`;
    const ambiguous = async (): Promise<GitHubMergeResult> => {
      const settled = await this.#mergeState(fullName, pull);
      if (!settled || (settled.merged && settled.head !== sha)) throw new RunnerError(502, "GitHub could not confirm the outcome. Look at the pull request before requesting another merge");
      if (settled.merged) return { sha: settled.sha, url };
      throw new RunnerError(422, `GitHub didn't confirm the merge of ${fullName}#${pull}, and reading it again shows it isn't merged: `
        + `it is ${settled.state === "open" ? "still open" : "closed"}${settled.head ? ` at ${settled.head.slice(0, 12)}` : ""}. Read it again before another merge`);
    };
    const response = await this.#send("PUT", `/repos/${fullName}/pulls/${pull}/merge`, { sha, merge_method: method });
    if (!response) return ambiguous();
    const result = await this.#answer(response, 65_536);
    if (response.status === 200) {
      const merged = result?.sha;
      if (result?.merged !== true || typeof merged !== "string" || !/^[0-9a-f]{40}$/.test(merged)) return ambiguous();
      return { sha: merged, url };
    }
    if (response.status < 400 || response.status >= 500) return ambiguous();
    return this.#refused(response, result, `GitHub did not merge ${fullName}#${pull}`);
  }

  async repositories(most = 300): Promise<{ repositories: { id: string; fullName: string; defaultBranch: string; private: boolean }[]; truncated: boolean }> {
    const found: { id: string; fullName: string; defaultBranch: string; private: boolean }[] = [];
    let truncated = false;
    for (let page = 1; found.length < most; page++) {
      const result = await this.get(`/user/repos?per_page=100&sort=pushed&page=${page}`, 4 * 1024 * 1024);
      if (!Array.isArray(result.value)) throw new RunnerError(502, "GitHub returned an unexpected response");
      for (const item of result.value.map(record)) {
        const fullName = string(item.full_name);
        if (/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(fullName)) found.push({ id: String(integer(item.id) ?? fullName), fullName, defaultBranch: string(item.default_branch) || "main", private: item.private === true });
      }
      if (result.value.length < 100 || result.last === null || page >= result.last) break;
      truncated = found.length >= most;
    }
    return { repositories: found.slice(0, most), truncated: truncated || found.length > most };
  }

  async repository(fullName: string): Promise<{ repositories: { id: string; fullName: string; defaultBranch: string; private: boolean }[]; truncated: boolean }> {
    let value: Record<string, unknown>;
    try { value = record((await this.get(`/repos/${fullName}`, 1024 * 1024)).value); }
    catch (error) {
      if (error instanceof GitHubMoved) throw new RunnerError(404, `GitHub has moved ${fullName}: it was renamed or transferred, so look it up by its new owner/name`);
      if (error instanceof RunnerError && error.status === 404) throw new RunnerError(404, `GitHub has no repository ${fullName}, or this account can't read it`);
      throw error;
    }
    const found = string(value.full_name);
    if (!/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(found)) throw new RunnerError(502, "GitHub returned an unexpected repository");
    return { repositories: [{ id: String(integer(value.id) ?? found), fullName: found, defaultBranch: string(value.default_branch) || "main", private: value.private === true }], truncated: false };
  }

  async defaultBranch(fullName: string): Promise<string> {
    const branch = record((await this.get(`/repos/${fullName}`, 1024 * 1024)).value).default_branch;
    if (typeof branch !== "string" || !branch) throw new RunnerError(502, "GitHub returned an unexpected repository");
    return branch;
  }

  async branchTip(fullName: string, branch: string): Promise<string | null> {
    try {
      const commit = record((await this.get(`/repos/${fullName}/branches/${branch.split("/").map(encodeURIComponent).join("/")}`, 1024 * 1024)).value).commit;
      const sha = commit && typeof commit === "object" ? (commit as Record<string, unknown>).sha : undefined;
      return typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
    } catch (error) {
      if (error instanceof RunnerError && error.status === 404) return null;
      throw error;
    }
  }

  #pull(value: unknown): { url: string; number: number; draft: boolean; node: unknown } {
    const item = record(value);
    let url: URL;
    try { url = new URL(string(item.html_url)); } catch { throw new RunnerError(502, "GitHub returned an unexpected pull request"); }
    if (url.protocol !== "https:" || url.hostname !== "github.com" || !Number.isSafeInteger(item.number) || (item.number as number) < 1) throw new RunnerError(502, "GitHub returned an unexpected pull request");
    return { url: url.href, number: item.number as number, draft: item.draft === true, node: item.node_id };
  }

  async pullState(fullName: string, number: number): Promise<BranchPull["state"]> {
    return this.#stateOf(record((await this.get(`/repos/${fullName}/pulls/${number}`, 1024 * 1024)).value));
  }

  #stateOf(item: Record<string, unknown>): BranchPull["state"] {
    if (item.merged === true || typeof item.merged_at === "string") return "merged";
    if (item.state === "closed") return "closed";
    if (item.state !== "open") throw new RunnerError(502, "GitHub returned an unexpected pull request");
    return item.draft === true ? "draft" : "open";
  }

  async #openFrom(fullName: string, head: string): Promise<{ url: string; number: number; draft: boolean; node: unknown; base: string }[]> {
    return (await this.#pullsFrom(fullName, head, "open")).map(({ state: _state, ...pull }) => pull);
  }

  async branchPull(fullName: string, head: string): Promise<BranchPull | null> {
    const found = latestPull(await this.#pullsFrom(fullName, head, "all"));
    return found ? { url: found.url, number: found.number, state: found.state } : null;
  }

  async #pullsFrom(fullName: string, head: string, states: "open" | "all"): Promise<(BranchPull & { draft: boolean; node: unknown; base: string })[]> {
    const owner = fullName.split("/")[0]!;
    const { value } = await this.get(`/repos/${fullName}/pulls?state=${states}&sort=created&direction=desc&per_page=${LIST_ITEMS}&head=${encodeURIComponent(`${owner}:${head}`)}`);
    if (!Array.isArray(value)) return [];
    return value.flatMap(item => {
      if (!item || typeof item !== "object") return [];
      const fields = item as Record<string, unknown>;
      const source = fields.head && typeof fields.head === "object" ? fields.head as Record<string, unknown> : {};
      const repository = source.repo && typeof source.repo === "object" ? source.repo as Record<string, unknown> : {};
      if (source.ref !== head || String(repository.full_name ?? "").toLowerCase() !== fullName.toLowerCase()) return [];
      const target = fields.base && typeof fields.base === "object" ? string((fields.base as Record<string, unknown>).ref) : "";
      return [{ ...this.#pull(item), base: target, state: states === "open" ? (fields.draft === true ? "draft" as const : "open" as const) : this.#stateOf(fields) }];
    });
  }

  async openBranchPullRequest(fullName: string, head: string): Promise<{ url: string; number: number; draft: boolean } | null> {
    const open = (await this.#openFrom(fullName, head))[0];
    return open ? { url: open.url, number: open.number, draft: open.draft } : null;
  }

  async openPullRequest(fullName: string, input: { head: string; base?: string; title: string; body: string; draft?: boolean }): Promise<{ url: string; number: number; created: boolean; draft: boolean }> {
    const unavailable = new RunnerError(502, "GitHub could not open or find the pull request. Look at the repository before asking again");
    const open = await this.#openFrom(fullName, input.head).catch(error => {
      if (error instanceof RunnerError && (error.status === 409 || error.status === 429)) throw error;
      throw new RunnerError(502, `GitHub could not list ${input.head}'s open pull requests, so nothing was opened. Try again later`);
    });
    const named = (pull: { number: number; url: string; base: string }) => `${fullName}#${pull.number} against ${pull.base || "an unknown base"} (${pull.url})`;
    if (input.base === undefined && open.length > 1) {
      throw new RunnerError(409, `${input.head} has ${open.length} open pull requests: ${open.map(named).join(", ")}. Nothing was opened or changed: give base to say which one`);
    }
    const same = input.base === undefined ? open[0] : open.find(pull => pull.base === input.base);
    if (same) return this.#settlePull(fullName, same, input, unavailable);
    if (open[0]) {
      throw new RunnerError(409, `${input.head} already has an open pull request against another base: ${named(open[0])}. Nothing was opened: `
        + `leave base out or give base ${open[0].base} to use that one, or close it before opening one against ${input.base}`);
    }
    const base = input.base ?? await this.defaultBranch(fullName);
    if (base === input.head) throw new RunnerError(400, "The pull request base must differ from the pushed branch");
    const creation = await this.#send("POST", `/repos/${fullName}/pulls`, { title: input.title, head: input.head, base, body: input.body, ...(input.draft ? { draft: true } : {}) });
    if (!creation) throw unavailable;
    const made = await this.#answer(creation, 1024 * 1024);
    if (creation.status === 200 || creation.status === 201) {
      const { node: _node, ...pull } = this.#pull(made);
      return { ...pull, created: true };
    }
    if ([401, 403, 404].includes(creation.status)) this.#refused(creation, made, `GitHub did not open a pull request in ${fullName}`);
    if (creation.status !== 422) throw unavailable;
    const refusal = JSON.stringify(made ?? "").toLowerCase();
    if (input.draft && /draft pull requests? (?:are|is) not supported|draft.*not (?:supported|available|enabled)/.test(refusal)) {
      throw new RunnerError(422, "GitHub refused a draft pull request for this repository; open it without draft: true");
    }
    const found = (await this.#openFrom(fullName, input.head)).find(pull => pull.base === base);
    if (!found) this.#refused(creation, made, `GitHub did not open a pull request in ${fullName}`);
    return this.#settlePull(fullName, found, input, unavailable);
  }

  async #settlePull(fullName: string, found: { url: string; number: number; draft: boolean; node: unknown }, input: { title: string; body: string; draft?: boolean }, unavailable: RunnerError):
  Promise<{ url: string; number: number; created: boolean; draft: boolean }> {
    const { node, url, number, draft } = found;
    const open = { url, number, draft };
    if (input.draft !== false || !open.draft) return { ...open, created: false };
    if (typeof node !== "string" || !/^[A-Za-z0-9_=-]{1,200}$/.test(node)) throw unavailable;
    const patched = await fetch(`${API}/repos/${fullName}/pulls/${open.number}`, { method: "PATCH", redirect: "manual", signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
      headers: { ...this.#headers(), "Content-Type": "application/json" }, body: JSON.stringify({ title: input.title, body: input.body }) }).catch(() => undefined);
    await patched?.body?.cancel();
    if (!patched || patched.status < 200 || patched.status >= 300) throw unavailable;
    const marked = await this.#send("POST", "/graphql", { query: "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }", variables: { id: node } });
    const answer = marked ? await this.#answer(marked, 65_536) : null;
    const data = answer?.data && typeof answer.data === "object" ? (answer.data as Record<string, unknown>).markPullRequestReadyForReview : undefined;
    const pull = data && typeof data === "object" ? (data as Record<string, unknown>).pullRequest : undefined;
    if (!pull || typeof pull !== "object" || (pull as Record<string, unknown>).isDraft !== false) throw new RunnerError(409, "GitHub still marks the pull request as a draft; make it ready for review there");
    return { ...open, created: false, draft: false };
  }

  async #user(): Promise<string | undefined> {
    const known = this.memory.user(this.token);
    if (known) return known;
    try {
      const id = record((await this.get("/user", 65_536)).value).id;
      if (!Number.isSafeInteger(id)) return undefined;
      this.memory.knowUser(this.token, String(id));
      return String(id);
    } catch {
      return undefined;
    }
  }

  async #ownIssues(fullName: string, title: string, sinceMs: number): Promise<{ number: number; url: string; createdAt: number }[]> {
    const user = await this.#user();
    if (!user) return [];
    const { value } = await this.get(`/repos/${fullName}/issues?state=open&sort=created&direction=desc&per_page=${LIST_ITEMS}&since=${encodeURIComponent(new Date(sinceMs).toISOString())}`);
    if (!Array.isArray(value)) return [];
    return value.flatMap(item => {
      if (!item || typeof item !== "object") return [];
      const issue = item as Record<string, unknown>;
      const author = issue.user && typeof issue.user === "object" ? (issue.user as Record<string, unknown>).id : undefined;
      const createdAt = Date.parse(typeof issue.created_at === "string" ? issue.created_at : "");
      if (issue.pull_request !== undefined || String(author) !== user || issue.title !== title || !(createdAt >= sinceMs) || !Number.isSafeInteger(issue.number) || (issue.number as number) < 1) return [];
      return [{ number: issue.number as number, url: `https://github.com/${fullName}/issues/${issue.number}`, createdAt }];
    });
  }

  async openIssue(fullName: string, title: string, body: string, now: () => number = Date.now): Promise<GitHubIssueResult> {
    const recent = await this.#ownIssues(fullName, title, now() - DUPLICATE_ISSUE_MINUTES * 60_000).catch(() => []);
    if (recent[0]) {
      const minutes = Math.max(1, Math.round((now() - recent[0].createdAt) / 60_000));
      throw new RunnerError(422, `${fullName}#${recent[0].number} was opened with this exact title ${minutes} minute${minutes === 1 ? "" : "s"} ago, with the same credential: `
        + `${recent[0].url}. Nothing was opened: add to that issue, or give this one a title of its own if it is another issue`);
    }
    const started = now();
    const ambiguous = async (): Promise<GitHubIssueResult> => {
      const found = await this.#ownIssues(fullName, title, started - 60_000).catch(() => []);
      if (found.length === 1) return { number: found[0]!.number, url: found[0]!.url };
      throw new RunnerError(502, `GitHub could not confirm the outcome. Look for the issue in ${fullName} before requesting another`);
    };
    const response = await this.#send("POST", `/repos/${fullName}/issues`, { title, body });
    if (!response) return ambiguous();
    const result = await this.#answer(response, 1024 * 1024);
    if (response.status === 201) {
      const number = result?.number;
      if (!Number.isSafeInteger(number) || (number as number) < 1) return ambiguous();
      return { number: number as number, url: `https://github.com/${fullName}/issues/${number}` };
    }
    if (response.status < 400 || response.status >= 500) return ambiguous();
    return this.#refused(response, result, `GitHub did not open an issue in ${fullName}`);
  }

  async tagWorkflowRuns(fullName: string, tag: string, sha: string): Promise<TagWorkflowRun[]> {
    const { value } = await this.get(`/repos/${fullName}/actions/runs?event=push&branch=${encodeURIComponent(tag)}&per_page=${TAG_RUNS_LISTED}`, 1024 * 1024);
    const runs = record(value).workflow_runs;
    if (!Array.isArray(runs)) throw new RunnerError(502, "GitHub returned an unexpected response");
    return runs.map(record).filter(run => run.head_branch === tag && run.head_sha === sha).flatMap(run => {
      let url: URL;
      try { url = new URL(string(run.html_url)); } catch { return []; }
      if (url.protocol !== "https:" || url.hostname !== "github.com") return [];
      return [{ name: string(run.name).slice(0, 200) || "workflow", url: url.href, status: string(run.conclusion) || string(run.status) || "unknown" }];
    });
  }
}

export interface TagWorkflowRun { name: string; url: string; status: string }

const TAG_RUNS_LISTED = 20;
export const TAG_RUNS_WAIT_MS = 25_000;
const TAG_RUNS_POLL_MS = 5_000;

export async function tagWorkflowRuns(api: Pick<GitHubApi, "tagWorkflowRuns">, fullName: string, tag: string, sha: string,
  options: { waitMs?: number; pollMs?: number; now?: () => number; sleep?: (ms: number) => Promise<unknown> } = {}): Promise<{ runs: TagWorkflowRun[]; waitedSeconds: number; error?: string }> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const started = now();
  const until = started + (options.waitMs ?? TAG_RUNS_WAIT_MS);
  for (;;) {
    let runs: TagWorkflowRun[];
    try {
      runs = await api.tagWorkflowRuns(fullName, tag, sha);
    } catch (error) {
      const said = error instanceof RunnerError && error.status === 429 ? error.message : "GitHub didn't list the repository's workflow runs to the credential this host uses";
      return { runs: [], waitedSeconds: Math.round((now() - started) / 1000), error: said };
    }
    const left = until - now();
    if (runs.length > 0 || left <= 0) return { runs, waitedSeconds: Math.round((now() - started) / 1000) };
    await sleep(Math.min(options.pollMs ?? TAG_RUNS_POLL_MS, left));
  }
}
