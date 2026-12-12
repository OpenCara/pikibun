import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryFilePath, repositoryMemoryFiles, repositoryMemoryLimits, workspaceMemoryLimits } from "../../../../packages/shared/src/workspace-memory.js";
import { hostProgram } from "../program-path.js";
import { RunnerError } from "../protocol.js";

const TIMEOUT_MS = 30_000;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const HELD = 100;

export interface RepositoryMemoryRead {
  instructions: string;
  memory: string;
  commit: string;
}

export interface RepositoryMemoryAsk {
  remote: string;
  authorization?: string;
  ref: string | null;
  folder: string;
}

class GitFailed extends Error {
  constructor(message: string, readonly overflow = false) { super(message); }
}

function environment(authorization: string | undefined): NodeJS.ProcessEnv {
  return {
    ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_CONFIG_NOSYSTEM: "1", GIT_ASKPASS: "", SSH_ASKPASS: "",
    ...(authorization ? { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: `Authorization: ${authorization}`, GIT_CONFIG_KEY_1: "credential.helper", GIT_CONFIG_VALUE_1: "" }
      : { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "" }),
  };
}

const said = (text: string): string => text.replace(/Authorization:[^\n]*/gi, "").split("\n").map(line => line.trim()).find(line => line && !/^warning:/i.test(line))?.slice(0, 300) ?? "";

function git(args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number, maxBuffer = 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(hostProgram("git"), args, { env, timeout: timeoutMs, maxBuffer, windowsHide: true, encoding: "buffer" }, (error, stdout, stderr) => {
      if (!error) { resolve(stdout); return; }
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") { reject(new RunnerError(503, "This host has no git to read the workspace's memory from its repository with")); return; }
      reject(new GitFailed(said(String(stderr ?? "")) || said(error.message) || "git failed", code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"));
    });
  });
}

function fit(text: string, limit: number, path: string): string {
  const clean = text.replaceAll("\0", "");
  if (clean.length <= limit) return clean;
  const note = `\n\n[Cut at ${limit} characters: ${path} is longer than the workspace's memory holds. Shorten it.]`;
  return `${clean.slice(0, limit - note.length).replace(/[\uD800-\uDBFF]$/, "")}${note}`;
}

export interface ListedRef {
  commit: string;
  name: string;
}

export function headLine(listing: string, ref: string | null): ListedRef | undefined {
  const lines = listing.split("\n").map(line => line.trim().split(/\s+/)).filter(parts => parts.length === 2 && COMMIT.test(parts[0]!));
  const named = (name: string) => lines.find(parts => parts[1] === name)?.[0];
  const found = (name: string, commit: string | undefined): ListedRef | undefined => commit ? { commit, name } : undefined;
  if (ref === null) return found("HEAD", named("HEAD"));
  return found(`refs/heads/${ref}`, named(`refs/heads/${ref}`)) ?? found(`refs/tags/${ref}`, named(`refs/tags/${ref}^{}`) ?? named(`refs/tags/${ref}`));
}

export class RepositoryMemoryReader {
  readonly #held = new Map<string, { commit: string; read: RepositoryMemoryRead }>();
  readonly #reading = new Map<string, Promise<RepositoryMemoryRead>>();
  readonly #rewrite: (remote: string) => string;
  readonly #timeoutMs: number;

  constructor(options: { rewrite?: (remote: string) => string; timeoutMs?: number } = {}) {
    this.#rewrite = options.rewrite ?? (remote => remote);
    this.#timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  }

  read(ask: RepositoryMemoryAsk): Promise<RepositoryMemoryRead> {
    const key = `${ask.remote}\0${ask.ref ?? ""}\0${ask.folder}\0${ask.authorization ? createHash("sha256").update(ask.authorization).digest("base64url") : ""}`;
    const running = this.#reading.get(key);
    if (running) return running;
    const reading = this.#read(key, ask).finally(() => { this.#reading.delete(key); });
    this.#reading.set(key, reading);
    return reading;
  }

  async #read(key: string, ask: RepositoryMemoryAsk): Promise<RepositoryMemoryRead> {
    const remote = this.#rewrite(ask.remote);
    const host = (() => { try { return new URL(ask.remote).host; } catch { return "The repository's host"; } })();
    const env = environment(ask.authorization);
    const patterns = ask.ref === null ? ["HEAD"] : [`refs/heads/${ask.ref}`, `refs/tags/${ask.ref}`, `refs/tags/${ask.ref}^{}`];
    let listing: string;
    try { listing = (await git(["ls-remote", "--", remote, ...patterns], env, this.#timeoutMs)).toString("utf8"); }
    catch (error) {
      if (error instanceof GitFailed) throw new RunnerError(502, `${host} didn't answer for the repository that keeps the workspace's memory (${error.message})`);
      throw error;
    }
    const listed = headLine(listing, ask.ref) ?? (ask.ref !== null && COMMIT.test(ask.ref) ? { commit: ask.ref, name: ask.ref } : undefined);
    if (!listed) throw new RunnerError(404, `The repository that keeps the workspace's memory has no ${ask.ref === null ? "default branch" : `branch or tag ${ask.ref}`}`);
    const held = this.#held.get(key);
    if (held?.commit === listed.commit) return held.read;
    const read = await this.#fetch(remote, env, listed, ask, host);
    if (this.#held.size >= HELD) this.#held.clear();
    this.#held.set(key, { commit: read.commit, read });
    return read;
  }

  async #fetch(remote: string, env: NodeJS.ProcessEnv, target: ListedRef, ask: RepositoryMemoryAsk, host: string): Promise<RepositoryMemoryRead> {
    const directory = await mkdtemp(join(tmpdir(), "pikibun-memory-"));
    try {
      const inside = (args: readonly string[], maxBuffer?: number) => git(["-C", directory, ...args], env, this.#timeoutMs, maxBuffer);
      await inside(["init", "-q", "--bare"]);
      await inside(["remote", "add", "--", "origin", remote]);
      for (const [name, value] of [["core.repositoryformatversion", "1"], ["remote.origin.promisor", "true"], ["remote.origin.partialclonefilter", "blob:none"], ["extensions.partialClone", "origin"]] as const) {
        await inside(["config", name, value]);
      }
      const wanted = target.name;
      try { await inside(["fetch", "-q", "--depth=1", "--no-tags", "--filter=blob:none", "origin", wanted]); }
      catch (error) {
        if (!(error instanceof GitFailed)) throw error;
        try { await inside(["fetch", "-q", "--depth=1", "--no-tags", "origin", wanted]); }
        catch (again) {
          if (again instanceof GitFailed) throw new RunnerError(502, `${host} didn't send the commit that keeps the workspace's memory (${again.message})`);
          throw again;
        }
      }
      const fetched = (await inside(["rev-parse", "--verify", "FETCH_HEAD^{commit}"])).toString("utf8").trim();
      const paths = { instructions: memoryFilePath(ask.folder, repositoryMemoryFiles.instructions), memory: memoryFilePath(ask.folder, repositoryMemoryFiles.memory) };
      const listed = (await inside(["ls-tree", "-z", "FETCH_HEAD", "--", paths.instructions, paths.memory])).toString("utf8");
      const blobs = new Map<string, string>();
      for (const entry of listed.split("\0")) {
        const match = /^(\d{6}) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(entry);
        if (match && (match[1] === "100644" || match[1] === "100755") && match[2] === "blob") blobs.set(match[4]!, match[3]!);
      }
      const text = async (path: string, limit: number): Promise<string> => {
        const blob = blobs.get(path);
        if (!blob) return "";
        try { return fit(new TextDecoder("utf-8").decode(await inside(["cat-file", "blob", blob], repositoryMemoryLimits.fileBytes)), limit, path); }
        catch (error) {
          if (error instanceof GitFailed && error.overflow) return "";
          if (error instanceof GitFailed) throw new RunnerError(502, `${host} didn't send ${path} (${error.message})`);
          throw error;
        }
      };
      return {
        instructions: await text(paths.instructions, workspaceMemoryLimits.instructionsChars), memory: await text(paths.memory, workspaceMemoryLimits.memoryChars),
        commit: COMMIT.test(fetched) ? fetched : target.commit,
      };
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
    }
  }
}
