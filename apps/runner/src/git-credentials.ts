import { Buffer } from "node:buffer";
import { homedir } from "node:os";
import { killTree, windows } from "./platform.js";
import { hostProgram } from "./program-path.js";
import { spawn } from "node:child_process";

export class HostCredentialError extends Error {
  constructor(message: string) { super(message); this.name = "HostCredentialError"; }
}

const TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

export async function hostGitAuthorization(remote: string, options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {}): Promise<string> {
  const { username, password } = await hostGitCredential(remote, options);
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

export async function hostGitCredential(remote: string, options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {}): Promise<{ username: string; password: string }> {
  let url: URL;
  try { url = new URL(remote); } catch { throw new HostCredentialError("Git remote URL is invalid"); }
  const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !loopback) || url.username || url.password || url.search || url.hash || /[\0\r\n]/.test(remote)) {
    throw new HostCredentialError("Git remote URL is invalid");
  }
  const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env), GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GCM_INTERACTIVE: "never" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"]) delete env[name];
  const fields = new Map<string, string>();
  for (const line of (await fill(`url=${remote}\n\n`, env, url.host, options.signal)).split("\n")) {
    const separator = line.indexOf("=");
    const key = line.slice(0, separator);
    if (separator > 0 && !fields.has(key)) fields.set(key, line.slice(separator + 1).replace(/\r$/, ""));
  }
  const username = fields.get("username") ?? "";
  const password = fields.get("password") ?? "";
  if (!username || !password || /[\0-\x1f\x7f:]/.test(username) || /[\0-\x1f\x7f]/.test(password)) {
    throw new HostCredentialError(`The Git credentials for ${url.host} on this host have no usable user name and password`);
  }
  return { username, password };
}

function fill(input: string, env: NodeJS.ProcessEnv, host: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return Promise.reject(new HostCredentialError("Reading the host's Git credentials was interrupted"));
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const child = spawn(hostProgram("git"), ["credential", "fill"], { cwd: windows ? homedir() : "/", env, detached: !windows, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const chunks: Buffer[] = [];
  let size = 0;
  let failure: HostCredentialError | undefined;
  const stop = (reason: HostCredentialError) => {
    failure ??= reason;
    killTree(child);
  };
  const timer = setTimeout(() => stop(new HostCredentialError("Reading the host's Git credentials timed out")), TIMEOUT_MS);
  const abort = () => stop(new HostCredentialError("Reading the host's Git credentials was interrupted"));
  signal?.addEventListener("abort", abort, { once: true });
  const settle = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
  child.stdout.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_OUTPUT_BYTES) stop(new HostCredentialError("Git returned too much credential data"));
    else chunks.push(chunk);
  });
  child.stdin.on("error", () => { });
  child.once("error", () => { settle(); reject(new HostCredentialError("Git could not be started on this host")); });
  child.once("close", code => {
    settle();
    if (failure) reject(failure);
    else if (code !== 0) reject(new HostCredentialError(`No Git credentials for ${host} are set up on this host (for example with gh auth setup-git or a credential helper)`));
    else resolve(Buffer.concat(chunks).toString("utf8"));
  });
  child.stdin.end(input);
  return promise;
}
