import { platform } from "nsh";
import nshProcess from "process";
import { tailscalePeers } from "../../../../packages/shared/src/mesh-nearby";
import { loginShell } from "./pikibun-command";
import { CMD, cmdArgs, cmdRun } from "./windows-cmd";

const TAILSCALE_MS = 4_000;
const TAILSCALE_LINES = 20_000;
const MAC_TAILSCALE = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

export function tailscaleCommand(os: string, shell: string | undefined): { command: string; args: string[] } | null {
  if (os === "windows") return { command: CMD, args: cmdArgs(cmdRun("tailscale", ["status", "--json"])) };
  if (os === "macos") return { command: loginShell(os, shell), args: ["-lc", `tailscale status --json 2>/dev/null || '${MAC_TAILSCALE}' status --json`] };
  if (os === "linux") return { command: loginShell(os, shell), args: ["-lc", "tailscale status --json"] };
  return null;
}

export function tailscaleAddresses(): Promise<string[]> {
  const run = tailscaleCommand(platform.os, nshProcess.env.SHELL);
  if (!run) return Promise.resolve([]);
  return new Promise(resolve => {
    let child: ReturnType<typeof nshProcess.spawn>;
    try { child = nshProcess.spawn(run.command, run.args, { lines: true }); }
    catch { resolve([]); return; }
    const lines: string[] = [];
    let done = false;
    const finish = (found: string[]) => { if (!done) { done = true; resolve(found); } };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { }
      finish([]);
    }, TAILSCALE_MS);
    child.on("stdout", line => { if (lines.length < TAILSCALE_LINES) lines.push(line); });
    child.on("exit", result => {
      clearTimeout(timer);
      if (result.code !== 0) { finish([]); return; }
      try { finish(tailscalePeers(JSON.parse(lines.join("\n")))); } catch { finish([]); }
    });
  });
}
