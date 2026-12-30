import { spawn } from "node:child_process";
import { closeSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir, release } from "node:os";
import { posix, win32 } from "node:path";
import { computerHelp, type ComputerRequest } from "../../../packages/shared/src/computer.js";

export interface ComputerDriver { executable: string }

export interface ComputerDriverLookup {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  home?: string;
  execPath?: string;
  wsl?: boolean;
}

const OUTPUT_BYTES = 48 * 1024 * 1024;

export const runsInWsl = (platform: NodeJS.Platform = process.platform, kernel: string = release()): boolean => platform === "linux" && /microsoft/i.test(kernel);

function program(path: string, platform: NodeJS.Platform): string | undefined {
  let file: number | undefined;
  try {
    const real = realpathSync(path);
    const info = statSync(real);
    if (!info.isFile() || (platform !== "win32" && !(info.mode & 0o111))) return undefined;
    file = openSync(real, "r");
    const start = Buffer.alloc(2);
    return readSync(file, start, 0, 2, 0) === 2 && start.toString("latin1") !== "#!" ? real : undefined;
  } catch { return undefined; }
  finally { if (file !== undefined) closeSync(file); }
}

export function computerDriver(options: ComputerDriverLookup = {}): ComputerDriver | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const home = options.home ?? homedir();
  const paths = platform === "win32" ? win32 : posix;
  const found = (path: string) => { const executable = program(path, platform); return executable ? { executable } : undefined; };
  if (env.PIKIBUN_AGENT_DESKTOP) return paths.isAbsolute(env.PIKIBUN_AGENT_DESKTOP) ? found(env.PIKIBUN_AGENT_DESKTOP) : undefined;
  const execFolder = paths.dirname(options.execPath ?? process.execPath);
  const folders = [...((platform === "win32" ? env.PATH ?? env.Path : env.PATH) ?? "").split(platform === "win32" ? ";" : ":").map(folder => folder.trim().replace(/^"(.*)"$/, "$1")),
    execFolder, ...(platform === "win32" ? [env.APPDATA ? win32.join(env.APPDATA, "npm") : ""]
      : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", posix.join(home, ".local", "bin"), posix.join(home, ".npm-global", "bin")])];
  const names = [...((options.wsl ?? (options.platform === undefined && runsInWsl())) ? [`agent-desktop-win32-${arch}.exe`] : []),
    `agent-desktop-${platform}-${arch}${platform === "win32" ? ".exe" : ""}`];
  const usable = [...new Set(folders)].filter(folder => paths.isAbsolute(folder));
  for (const name of names) {
    for (const folder of usable) {
      const packaged = platform === "win32" ? win32.join(folder, "node_modules", "agent-desktop", "bin") : launcherFolder(posix.join(folder, "agent-desktop"));
      const driver = packaged ? found(paths.join(packaged, name)) : undefined;
      if (driver) return driver;
    }
  }
  for (const folder of usable) {
    const driver = found(paths.join(folder, platform === "win32" ? "agent-desktop.exe" : "agent-desktop"));
    if (driver) return driver;
  }
  return undefined;
}

function launcherFolder(path: string): string | undefined {
  try { return posix.dirname(realpathSync(path)); } catch { return undefined; }
}

export interface ComputerAnswer { ok: boolean; text: string; image?: Buffer }

export function computerAnswer(output: string, exitCode: number | null, help = false): ComputerAnswer {
  let envelope: unknown;
  try { envelope = JSON.parse(output); } catch { return { ok: help && exitCode === 0 && !!output.trim(), text: output.trim() || `agent-desktop ended with exit code ${exitCode} and said nothing` }; }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return { ok: false, text: output.trim() };
  const { ok, command, data, version: _, ...rest } = envelope as Record<string, unknown>;
  const taken = command === "screenshot" && data && typeof data === "object" ? data as Record<string, unknown> : undefined;
  if (taken && typeof taken.data === "string") {
    const { data: encoded, ...about } = taken;
    return { ok: ok === true, text: JSON.stringify({ ok, command, data: about, ...rest }), image: Buffer.from(encoded as string, "base64") };
  }
  return { ok: ok === true, text: JSON.stringify({ ok, command, data, ...rest }) };
}

export function runComputer(driver: ComputerDriver, request: ComputerRequest, options: { cwd: string; env: NodeJS.ProcessEnv; seconds: number; signal?: AbortSignal | undefined }): Promise<ComputerAnswer> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(driver.executable, [...(request.headed ? ["--headed"] : []), request.command, ...request.args],
      { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const output: Buffer[] = [];
    let bytes = 0;
    let errors = "";
    let failure: string | undefined;
    const stop = (reason: string) => {
      failure ??= reason;
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const abort = () => stop("The call was stopped. What it had already done on the desktop stays done");
    const timer = setTimeout(() => stop(`agent-desktop took longer than ${options.seconds} seconds. What it had already done on the desktop stays done`), options.seconds * 1000);
    options.signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > OUTPUT_BYTES) stop("agent-desktop answered with more than 48 MiB");
      else output.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => { if (errors.length < 8000) errors += chunk.toString("utf8"); });
    child.on("error", error => { failure ??= `agent-desktop couldn't run: ${error.message}`; });
    child.on("close", exitCode => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (failure) reject(new Error(failure));
      else resolve(computerAnswer(Buffer.concat(output).toString("utf8").trim() || errors, exitCode, computerHelp(request.args)));
    });
  });
}
