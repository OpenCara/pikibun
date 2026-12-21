import { platform } from "nsh";
import { homedir } from "os";
import nshProcess from "process";
import { STDIO_FRAME } from "../../../../packages/shared/src/app-host-protocol";
import { CLI_VERSION } from "../app-version";
import { agentSocketImport } from "./agent-socket";
import { isVersion } from "./version";
import { CMD, cmdArgs, cmdRun, cmdRunOwn, lastLines } from "./windows-cmd";

const SHELLS = ["zsh", "bash", "sh"];
const CLI_FOLDER = "cli";
export const CHECK_FOLDER = "cli-check";
export function globalPackage(version: string = CLI_VERSION): string {
  return `pikibun@${isVersion(version) && version.includes("-") ? version : "latest"}`;
}
export const INSTALL_COMMAND = `npm install -g ${globalPackage()}`;

export function loginShell(os: string, shell: string | undefined): string {
  const name = shell?.split("/").pop();
  return name && SHELLS.includes(name) ? name : os === "macos" ? "zsh" : "bash";
}

const shellWord = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;
export const shellArg = (text: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : shellWord(text));

export function appCliFolder(os: string, dataDir: string | null | undefined, folder = CLI_FOLDER): string | null {
  if (!dataDir) return null;
  const separator = os === "windows" ? "\\" : "/";
  return `${dataDir.replace(/[\\/]+$/, "")}${separator}${folder}`;
}

export function pikibunCommand(os: string, shell: string | undefined, cli: string | null | undefined, args: readonly string[]): { command: string; args: string[] } {
  if (os === "windows") {
    if (!cli) return { command: CMD, args: cmdArgs(cmdRun("pikibun", args)) };
    return { command: CMD, args: cmdArgs(cmdRunOwn(`${CLI_FOLDER}\\node_modules\\.bin\\pikibun.cmd`, "pikibun", args)) };
  }
  const path = cli ? `PATH=${shellWord(`${cli}/node_modules/.bin`)}:"$PATH"; export PATH; ` : "";
  return { command: loginShell(os, shell), args: ["-ilc", `${agentSocketImport(os)}${path}exec pikibun ${args.map(shellArg).join(" ")}`] };
}

export function ownCopyPackage(version: string = CLI_VERSION): string {
  return `pikibun@${isVersion(version) ? version : "latest"}`;
}

export function installCommand(os: string, shell: string | undefined, cli?: string | null, version: string = CLI_VERSION): { command: string; args: string[]; line: string } {
  const own = ["npm", "install", "--prefix", os === "windows" ? CLI_FOLDER : cli ?? "", "--no-audit", "--no-fund", ownCopyPackage(version)];
  if (os === "windows") {
    const words = cli ? own : ["npm", "install", "-g", globalPackage(version)];
    return { command: CMD, args: cmdArgs(cmdRun(words[0], words.slice(1))), line: words.join(" ") };
  }
  const line = cli ? own.map((word, index) => (index === 3 ? shellWord(word) : word)).join(" ") : `npm install -g ${globalPackage(version)}`;
  return { command: loginShell(os, shell), args: ["-ilc", line], line };
}

export const WSL = "wsl";
export const WSL_DISTRO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const WSL_CLI = "$HOME/.local/share/pikibun/app-cli";
export const NVM_INSTALL = "curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && . \"$HOME/.nvm/nvm.sh\" && nvm install 24";
const DOCKER_DISTRO = /^docker-desktop(-data)?$/i;

export interface CommandTarget { wsl?: { distro?: string } }

export function wslCommand(distro: string | undefined, line: string): { command: string; args: string[] } {
  if (distro !== undefined && !WSL_DISTRO.test(distro)) throw new Error("That isn't the name of a WSL distribution.");
  return { command: WSL, args: [...(distro ? ["--distribution", distro] : []), "--cd", "~", "--exec", "bash", "-ilc", line] };
}

export function wslPikibunCommand(distro: string | undefined, args: readonly string[]): { command: string; args: string[] } {
  return wslCommand(distro, `PATH="${WSL_CLI}/node_modules/.bin:$PATH"; export PATH; exec pikibun ${args.map(shellArg).join(" ")}`);
}

export function wslInstallCommand(distro: string | undefined, version: string = CLI_VERSION): { command: string; args: string[]; line: string } {
  const line = `npm install --prefix "${WSL_CLI}" --no-audit --no-fund ${ownCopyPackage(version)}`;
  return { ...wslCommand(distro, line), line };
}

export const WSL_CHECK_CLI = "$HOME/.local/share/pikibun/app-cli-check";

export function checkInstallCommand(os: string, shell: string | undefined, dataDir: string | null | undefined, version: string, target: CommandTarget = {}): { command: string; args: string[]; line: string } | null {
  if (target.wsl) {
    const line = `npm install --prefix "${WSL_CHECK_CLI}" --no-audit --no-fund ${ownCopyPackage(version)}`;
    return { ...wslCommand(target.wsl.distro, line), line };
  }
  const folder = appCliFolder(os, dataDir, CHECK_FOLDER);
  if (!folder) return null;
  const words = ["npm", "install", "--prefix", os === "windows" ? CHECK_FOLDER : folder, "--no-audit", "--no-fund", ownCopyPackage(version)];
  if (os === "windows") return { command: CMD, args: cmdArgs(cmdRun(words[0]!, words.slice(1))), line: words.join(" ") };
  const line = words.map((word, index) => (index === 3 ? shellWord(word) : word)).join(" ");
  return { command: loginShell(os, shell), args: ["-ilc", line], line };
}

export function checkedCommand(os: string, shell: string | undefined, dataDir: string | null | undefined, args: readonly string[], target: CommandTarget = {}): { command: string; args: string[] } | null {
  if (target.wsl) return wslCommand(target.wsl.distro, `exec "${WSL_CHECK_CLI}/node_modules/.bin/pikibun" ${args.map(shellArg).join(" ")}`);
  const folder = appCliFolder(os, dataDir, CHECK_FOLDER);
  if (!folder) return null;
  if (os === "windows") return { command: CMD, args: cmdArgs([`${CHECK_FOLDER}\\node_modules\\.bin\\pikibun.cmd`, ...args]) };
  return { command: loginShell(os, shell), args: ["-ilc", `exec ${shellWord(`${folder}/node_modules/.bin/pikibun`)} ${args.map(shellArg).join(" ")}`] };
}

export function checkRemoveCommand(os: string, shell: string | undefined, dataDir: string | null | undefined, target: CommandTarget = {}): { command: string; args: string[] } | null {
  if (target.wsl) return wslCommand(target.wsl.distro, `rm -rf "${WSL_CHECK_CLI}"`);
  const folder = appCliFolder(os, dataDir, CHECK_FOLDER);
  if (!folder) return null;
  if (os === "windows") return { command: CMD, args: cmdArgs(["if", "exist", CHECK_FOLDER, "rmdir", "/s", "/q", CHECK_FOLDER]) };
  return { command: loginShell(os, shell), args: ["-c", `rm -rf ${shellWord(folder)}`] };
}

export function parseWslList(output: string): string[] {
  const names = output.replace(/\u0000/g, "").replace(/\uFEFF/g, "").split(/\r?\n/).map(line => line.trim())
    .filter(name => WSL_DISTRO.test(name) && !DOCKER_DISTRO.test(name));
  return [...new Set(names)];
}

export const plainOutput = (line: string) => line.replace(/\u0000/g, "").replace(/^\uFEFF/, "");

export function commandDirectory(): string | undefined {
  if (nshProcess.dataDir) return undefined;
  try { return homedir(); } catch { return undefined; }
}

export interface CommandLink {
  send(message: object): void;
  onMessage(listener: (value: unknown) => void): void;
  onOutput(listener: (line: string) => void): void;
  onExit(listener: (result: { code?: number | null; error?: string | null }) => void): void;
  end(): void;
  kill(): void;
}

export function spawnPikibun(args: readonly string[], target: CommandTarget = {}): CommandLink {
  const { command, args: words } = target.wsl ? wslPikibunCommand(target.wsl.distro, args)
    : pikibunCommand(platform.os, nshProcess.env.SHELL, appCliFolder(platform.os, nshProcess.dataDir), args);
  const cwd = commandDirectory();
  const child = nshProcess.spawn(command, words, { stdin: "pipe", lines: true, ...(cwd ? { cwd } : {}) });
  const messages: ((value: unknown) => void)[] = [];
  const output: ((line: string) => void)[] = [];
  const say = (raw: string) => { const line = plainOutput(raw); if (line.trim()) for (const listener of output) listener(line.slice(0, 1000)); };
  child.on("stdout", line => {
    if (!line.startsWith(STDIO_FRAME)) { say(line); return; }
    let value: unknown;
    try { value = JSON.parse(line.slice(STDIO_FRAME.length)); } catch { say("Pikibun's command sent a malformed message."); return; }
    for (const listener of messages) listener(value);
  });
  child.on("stderr", say);
  return {
    send: message => { try { child.write(`${JSON.stringify(message)}\n`); } catch { } },
    onMessage: listener => { messages.push(listener); },
    onOutput: listener => { output.push(listener); },
    onExit: listener => { child.on("exit", result => listener(result)); },
    end: () => { try { child.end(); } catch { } },
    kill: () => { try { child.kill(); } catch { } },
  };
}

const VERSION_TIMEOUT_MS = 30_000;
const REPORTED_VERSION = /^v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?)$/;

export function reportedVersion(lines: readonly string[]): string | null {
  for (const line of [...lines].reverse()) {
    const match = REPORTED_VERSION.exec(line.trim());
    if (match) return match[1]!;
  }
  return null;
}

export function commandVersion(target: CommandTarget = {}): Promise<string | null> {
  return new Promise(resolve => {
    let link: CommandLink;
    try { link = spawnPikibun(["--version"], target); }
    catch { resolve(null); return; }
    const lines: string[] = [];
    const deadline = setTimeout(() => link.kill(), VERSION_TIMEOUT_MS);
    link.onOutput(line => { lines.push(line); if (lines.length > 40) lines.shift(); });
    link.onExit(result => { clearTimeout(deadline); resolve(result.code === 0 ? reportedVersion(lines) : null); });
    link.end();
  });
}

export type LaunchProblem =
  | { kind: "missing" }
  | { kind: "outdated" }
  | { kind: "failed"; message: string };

export function commandProblem(lines: readonly string[], code: number | null | undefined, outdated: RegExp, subject: string): LaunchProblem {
  const text = lines.join("\n");
  if (outdated.test(text)) return { kind: "outdated" };
  if (code === 127 || code === 9009 || /pikibun: (command )?not found|not found: pikibun|'pikibun' is not recognized/i.test(text)) return { kind: "missing" };
  const node = lines.find(line => line.startsWith("pikibun needs Node.js"));
  if (node) return { kind: "failed", message: `${node} Install Node.js 24 (from https://nodejs.org, or nvm install 24), then choose Refresh.` };
  const last = lastLines(lines);
  return { kind: "failed", message: last ? `${subject} could not start: ${last}` : `${subject} could not start (exit code ${code ?? "unknown"}).` };
}

export interface LogLine { time: number; level: "info" | "warning" | "error"; message: string }

type Result<Event> = Extract<Event, { type: "result" }>;
type Request<R> = R extends unknown ? Omit<R, "id"> : never;

export interface ChannelOptions<Event extends { type: string }> {
  launch(): CommandLink;
  before?(): Promise<void>;
  eventTypes: ReadonlySet<string>;
  problem(lines: readonly string[], code: number | null | undefined): LaunchProblem;
  failure(id: number, message: string, notReady: boolean): Result<Event>;
  subject: string;
  onReady?(version: string | undefined, features: string[]): void;
  onEvent(event: Exclude<Event, Result<Event> | { type: "ready" }>): void;
  onOutput(line: string): void;
  onExit(code: number | null | undefined, expected: boolean): void;
}

export class CommandChannel<Event extends { type: string }, Req extends { id: number }> {
  private link?: CommandLink;
  private ready?: Promise<void>;
  private readonly pending = new Map<number, (result: Result<Event>) => void>();
  private nextId = 1;
  private stopping = false;
  private problem?: LaunchProblem;
  private waiting?: Promise<void>;
  private starts = 0;

  constructor(private readonly options: ChannelOptions<Event>) {}

  get running(): boolean { return this.link !== undefined; }

  private isEvent(value: unknown): value is Event {
    return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string" && this.options.eventTypes.has(value.type);
  }

  private spawn(): Promise<void> {
    this.problem = undefined;
    let link: CommandLink;
    try { link = this.options.launch(); }
    catch (error) {
      this.problem = { kind: "failed", message: `${this.options.subject} could not be started: ${error instanceof Error ? error.message : String(error)}` };
      return Promise.reject(error);
    }
    this.link = link;
    this.stopping = false;
    let isReady = false;
    let settled = false;
    const early: string[] = [];
    return new Promise<void>((resolve, reject) => {
      link.onOutput(line => {
        if (isReady) { this.options.onOutput(line); return; }
        early.push(line);
        if (early.length > 40) early.shift();
      });
      link.onMessage(value => {
        if (!this.isEvent(value)) return;
        if (value.type === "ready") {
          isReady = true;
          settled = true;
          const { version, features } = value as { version?: unknown; features?: unknown };
          this.options.onReady?.(typeof version === "string" ? version : undefined,
            Array.isArray(features) ? features.filter((item): item is string => typeof item === "string").slice(0, 32) : []);
          resolve();
          return;
        }
        if (value.type !== "result") { this.options.onEvent(value as Exclude<Event, Result<Event> | { type: "ready" }>); return; }
        const result = value as Result<Event> & { id: number };
        const settle = this.pending.get(result.id);
        this.pending.delete(result.id);
        settle?.(result);
      });
      link.onExit(result => {
        if (this.link !== link) return;
        this.link = undefined;
        this.ready = undefined;
        if (!isReady) this.problem = this.options.problem(early, result.code);
        if (!settled) { settled = true; reject(new Error("exited")); }
        for (const [id, settle] of this.pending) settle(this.options.failure(id, `${this.options.subject} exited before it answered.`, false));
        this.pending.clear();
        this.options.onExit(result.code, this.stopping || !isReady);
      });
    });
  }

  private async start(): Promise<void> {
    const start = ++this.starts;
    if (this.options.before) {
      const waiting = this.options.before().catch(() => undefined);
      this.waiting = waiting;
      try { await waiting; } finally { if (this.waiting === waiting) this.waiting = undefined; }
      if (start !== this.starts) throw new Error("stopped");
    }
    return this.spawn();
  }

  get launchFailure(): LaunchProblem | undefined { return this.problem; }

  async request(message: Request<Req>, sent?: (id: number) => void): Promise<Result<Event>> {
    this.ready ??= this.start();
    const starting = this.ready;
    try { await starting; }
    catch {
      if (this.ready === starting) this.ready = undefined;
      const problem = this.problem;
      return this.options.failure(0, problem?.kind === "failed" ? problem.message : "The pikibun command isn't ready on this computer.", true);
    }
    const link = this.link!;
    const id = this.nextId++;
    const result = new Promise<Result<Event>>(resolve => this.pending.set(id, resolve));
    sent?.(id);
    link.send({ ...message, id });
    return result;
  }

  async shutdown(timeoutMs = 10_000): Promise<void> {
    const link = this.link;
    if (!link) {
      const waiting = this.waiting;
      this.starts++;
      this.ready = undefined;
      if (!waiting) return;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([waiting, new Promise<void>(resolve => { deadline = setTimeout(resolve, timeoutMs); })]);
      clearTimeout(deadline);
      return;
    }
    this.stopping = true;
    const exited = new Promise<void>(resolve => link.onExit(() => resolve()));
    const deadline = setTimeout(() => link.kill(), timeoutMs);
    void this.request({ type: "stop" } as unknown as Request<Req>).then(() => link.end());
    await exited;
    clearTimeout(deadline);
  }
}
