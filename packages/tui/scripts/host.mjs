#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { meshToolchain, NSH_TUI_HOST, NSH_VERSION, TUI_PACKAGE_HOSTS } from "../../../scripts/nsh.mjs";
import { hostFile, hostOf } from "./binary.mjs";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const app = path.join(repository, "apps", "nsh");
const usage = `Usage: node packages/tui/scripts/host.mjs [--out <dir>]

Builds the terminal host of Pikibun's terminal app for this computer, from Native Shell ${NSH_VERSION}'s crates and the
mesh's module (apps/nsh/ext/pikibun-mesh: iroh), with the Rust that module pins and the crates apps/nsh/tui/Cargo.lock
pins, into <out>/<platform>-<arch>/ (packages/tui/dist/.hosts). packages/tui/scripts/build.mjs --built <out> packs it.
`;

export function buildHost(out) {
  const channel = meshToolchain();
  const target = process.env.CARGO_TARGET_DIR ?? path.join(app, "target");
  const built = spawnSync("cargo", ["build", "--release", "--locked", "--message-format=json-render-diagnostics", "--manifest-path", path.join(app, NSH_TUI_HOST.workspace, "Cargo.toml"), "-p", NSH_TUI_HOST.package],
    { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", maxBuffer: 256 * 1024 * 1024, env: { ...process.env, RUSTUP_TOOLCHAIN: channel, CARGO_TARGET_DIR: target } });
  if (built.error) throw built.error;
  if (built.status !== 0) throw new Error(`cargo build exited with ${built.status}`);
  const made = executableOf(built.stdout, NSH_TUI_HOST.package);
  if (!made) throw new Error(`cargo build named no executable of ${NSH_TUI_HOST.package}`);
  const host = hostOf(made);
  if (!host || !TUI_PACKAGE_HOSTS.includes(host)) throw new Error(`${made} is built for ${host ?? "a computer this doesn't know"}, which the terminal app has no package for`);
  const file = path.join(out, host, hostFile(host));
  mkdirSync(path.dirname(file), { recursive: true });
  cpSync(made, file);
  chmodSync(file, 0o755);
  const ran = spawnSync(file, ["--help"], { encoding: "utf8" });
  if (ran.error) throw ran.error;
  if (ran.status !== 0 || !ran.stdout.includes("--bundle")) throw new Error(`${file} --help exited with ${ran.status}: ${(ran.stderr || ran.stdout).trim().split("\n")[0] ?? ""}`);
  return { host, file, bytes: statSync(file).size };
}

export function executableOf(messages, name) {
  let found;
  for (const line of messages.split("\n")) {
    if (!line.startsWith("{")) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (message.reason === "compiler-artifact" && message.executable && message.target?.name === name && message.target.kind?.includes("bin")) found = message.executable;
  }
  return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { out: { type: "string", default: path.join(repository, "packages", "tui", "dist", ".hosts") }, help: { type: "boolean" } } });
  if (values.help) {
    process.stdout.write(usage);
    process.exit(0);
  }
  try {
    const { host, file, bytes } = buildHost(path.resolve(values.out));
    console.error(`The terminal host for ${host}, with the mesh's module: ${file} (${(bytes / 1_000_000).toFixed(1)} MB)`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
