import { platform } from "nsh";
import nshProcess from "process";
import { checkedCommand, checkInstallCommand, checkRemoveCommand, commandDirectory, plainOutput, reportedVersion, type CommandTarget } from "./pikibun-command";
import { lastLines } from "./windows-cmd";

const INSTALL_MS = 5 * 60_000;
const VERSION_MS = 30_000;
const SELF_CHECK_MS = 2 * 60_000;
const REMOVE_MS = 2 * 60_000;
const NO_SELF_CHECK = /Unknown option\. Run "pikibun host --help"|pikibun host is run by the Pikibun app, over --stdio/;

interface Ran { code: number | null; error: string | null; lines: string[] }

function run(command: { command: string; args: string[] }, timeoutMs: number, say: (line: string) => void): Promise<Ran> {
  return new Promise(resolve => {
    const lines: string[] = [];
    const cwd = commandDirectory();
    let child: ReturnType<typeof nshProcess.spawn>;
    try { child = nshProcess.spawn(command.command, command.args, { lines: true, timeoutMs, ...(cwd ? { cwd } : {}) }); }
    catch (error) { resolve({ code: null, error: error instanceof Error ? error.message : String(error), lines }); return; }
    const take = (raw: string) => {
      const line = plainOutput(raw).slice(0, 1000);
      if (!line.trim()) return;
      lines.push(line);
      if (lines.length > 40) lines.shift();
      say(line);
    };
    child.on("stdout", take);
    child.on("stderr", take);
    child.on("exit", result => resolve({ code: result.code ?? null, error: result.error ?? null, lines }));
  });
}

const why = (ran: Ran) => ran.error || lastLines(ran.lines) || `exit code ${ran.code ?? "unknown"}`;

async function checkCopy(target: CommandTarget, version: string, stateDirs: readonly (string | undefined)[], say: (line: string) => void,
  install: { command: string; args: string[]; line: string }): Promise<string | null> {
  const { os } = platform;
  const command = (args: string[]) => checkedCommand(os, nshProcess.env.SHELL, nshProcess.dataDir, args, target)!;
  say(`Running ${install.line} to check pikibun ${version} before the hosts stop for it.`);
  const installed = await run(install, INSTALL_MS, say);
  if (installed.code !== 0) return `npm couldn't install it to check it (${why(installed)})`;
  const shown = await run(command(["--version"]), VERSION_MS, say);
  if (shown.code !== 0) return `pikibun --version failed (${why(shown)})`;
  const reported = reportedVersion(shown.lines);
  if (reported !== version) return reported ? `pikibun --version printed ${reported}, not ${version}` : "pikibun --version printed no version";
  for (const stateDir of stateDirs.length ? stateDirs : [undefined]) {
    const checked = await run(command(["host", "--check", ...(stateDir ? ["--state-dir", stateDir] : [])]), SELF_CHECK_MS, say);
    if (checked.code === 0) continue;
    if (NO_SELF_CHECK.test(checked.lines.join("\n"))) {
      say(`pikibun ${version} has no self-check (pikibun host --check), so its --version is the check.`);
      return null;
    }
    return `pikibun host --check${stateDir ? ` --state-dir ${stateDir}` : ""} failed (${why(checked)})`;
  }
  return null;
}

export async function checkNewCommand(target: CommandTarget, version: string, stateDirs: readonly (string | undefined)[], say: (line: string) => void): Promise<string | null> {
  const { os } = platform;
  const shell = nshProcess.env.SHELL;
  const install = checkInstallCommand(os, shell, nshProcess.dataDir, version, target);
  if (!install) return null;
  try { return await checkCopy(target, version, stateDirs, say, install); }
  finally {
    const remove = checkRemoveCommand(os, shell, nshProcess.dataDir, target);
    if (remove) await run(remove, REMOVE_MS, say);
  }
}
