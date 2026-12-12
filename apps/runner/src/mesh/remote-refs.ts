import { execFile } from "node:child_process";
import { hostProgram } from "../program-path.js";
import { RunnerError } from "../protocol.js";

const TIMEOUT_MS = 20_000;
const COMMIT = /^[0-9a-f]{7,40}$/i;

export type RefAnswer = "found" | "missing" | "unchecked";

export function remoteRef(remote: string, authorization: string | undefined, ref: string, timeoutMs = TIMEOUT_MS): Promise<RefAnswer> {
  const env: NodeJS.ProcessEnv = {
    ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_CONFIG_NOSYSTEM: "1",
    ...(authorization ? { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: `Authorization: ${authorization}`, GIT_CONFIG_KEY_1: "credential.helper", GIT_CONFIG_VALUE_1: "" }
      : { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "" }),
  };
  const patterns = ref === "HEAD" ? ["HEAD"] : [`refs/heads/${ref}`, `refs/tags/${ref}`, `refs/tags/${ref}^{}`];
  return new Promise((resolve, reject) => {
    execFile(hostProgram("git"), ["ls-remote", "--", remote, ...patterns], { env, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error && (error as NodeJS.ErrnoException).code === "ENOENT") { resolve("unchecked"); return; }
      if (error) {
        const said = String(stderr || error.message).replace(/Authorization:[^\n]*/gi, "").split("\n").find(line => line.trim())?.trim().slice(0, 300) ?? "it couldn't be reached";
        reject(new RunnerError(409, `${new URL(remote).host} didn't list the repository's branches and tags (${said})`));
        return;
      }
      if (stdout.trim()) resolve("found");
      else resolve(COMMIT.test(ref) ? "unchecked" : "missing");
    });
  });
}

export const refChecks = { remoteRef };

export function startingFolders(repositories: readonly { fullName: string }[]): string[] {
  const clean = (part: string) => part.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^\.+/, "") || "repository";
  const last = repositories.map(item => clean(item.fullName.split("/").pop()!));
  const taken = new Set<string>();
  return repositories.map((item, index) => {
    const plain = last[index]!;
    let folder = last.filter(name => name.toLowerCase() === plain.toLowerCase()).length > 1 ? clean(item.fullName.split("/").join("-")) : plain;
    for (let n = 2; taken.has(folder.toLowerCase()); n++) folder = `${plain}-${n}`;
    taken.add(folder.toLowerCase());
    return folder;
  });
}
