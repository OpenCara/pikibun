import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { NSH_TUI_HOSTS, TUI_PACKAGE_HOSTS } from "../scripts/nsh.mjs";
import { binaryKind, glibcNeeded, glibcTooNew, hostFile, hostOf, LINUX_GLIBC } from "../packages/tui/scripts/binary.mjs";
import { executableOf } from "../packages/tui/scripts/host.mjs";
import { exitCode, findHost, forwardedSignals, hostArguments, hostBinary, hostInOwnSession, hostKey, hostPackage, logFile, TUI_HOSTS } from "../packages/tui/src/launcher.js";
import { findOnPath, TUI_COMMAND, tuiLaunch } from "../packages/cli/src/tui.js";

const repository = fileURLToPath(new URL("../", import.meta.url));

test("the launcher knows a host package for each platform the terminal app is built for, and no other", () => {
  assert.deepEqual([...TUI_HOSTS], [...TUI_PACKAGE_HOSTS]);
  for (const host of TUI_HOSTS) assert.ok(NSH_TUI_HOSTS[host], `Native Shell publishes a terminal host for ${host}`);
  assert.equal(hostKey("darwin", "x64"), null);
  assert.equal(hostKey("win32", "arm64"), null);
  assert.equal(hostKey("linux", "x64"), "linux-x64");
  assert.equal(hostKey("darwin", "arm64"), "darwin-arm64");
  assert.equal(hostKey("freebsd", "x64"), null);
  assert.equal(hostKey("linux", "ia32"), null);
  assert.equal(hostPackage("linux-arm64"), "@pikibun/tui-linux-arm64");
  assert.equal(hostBinary("win32"), "nsh-tui-host.exe");
  assert.equal(hostBinary("linux"), "nsh-tui-host");
});

test("the launcher finds this computer's host in its package, or says what is missing and how to get it", () => {
  const asked: string[] = [];
  const resolve = (id: string) => { asked.push(id); return `/lib/node_modules/${id}`; };
  assert.deepEqual(findHost({ env: {}, platform: "darwin", arch: "arm64", resolve }), { path: "/lib/node_modules/@pikibun/tui-darwin-arm64/bin/nsh-tui-host" });
  assert.deepEqual(asked, ["@pikibun/tui-darwin-arm64/bin/nsh-tui-host"]);
  assert.deepEqual(findHost({ env: { PIKIBUN_TUI_HOST: "/opt/nsh-tui-host" }, platform: "linux", arch: "x64", resolve }), { path: "/opt/nsh-tui-host" },
    "a host of one's own, such as a Native Shell checkout's, wins");
  const missing = findHost({ env: {}, platform: "win32", arch: "x64", resolve: () => { throw new Error("Cannot find module"); } });
  assert.ok("error" in missing && missing.error.includes("@pikibun/tui-win32-x64") && missing.error.includes("--omit=optional"), JSON.stringify(missing));
  const unsupported = findHost({ env: {}, platform: "freebsd", arch: "x64", resolve });
  assert.ok("error" in unsupported && unsupported.error.includes("freebsd-x64"), JSON.stringify(unsupported));
});

test("the host runs the bundled app, with its log where each system keeps logs unless the options name a file", () => {
  assert.deepEqual(hostArguments(["--no-mouse"], "/pkg/app/bundle.js", "/logs/tui.log"), ["--bundle", "/pkg/app/bundle.js", "--log-file", "/logs/tui.log", "--no-mouse"]);
  assert.deepEqual(hostArguments(["--log-file", "/tmp/mine.log"], "/b.js", "/logs/tui.log"), ["--bundle", "/b.js", "--log-file", "/tmp/mine.log"]);
  assert.deepEqual(hostArguments(["--log-file=/tmp/mine.log"], "/b.js", "/logs/tui.log"), ["--bundle", "/b.js", "--log-file=/tmp/mine.log"]);
  assert.equal(logFile({}, "linux", "/home/ada"), "/home/ada/.local/state/pikibun/tui.log");
  assert.equal(logFile({ XDG_STATE_HOME: "/state" }, "linux", "/home/ada"), "/state/pikibun/tui.log");
  assert.equal(logFile({}, "darwin", "/Users/ada"), "/Users/ada/Library/Logs/Pikibun/tui.log");
  assert.equal(logFile({ LOCALAPPDATA: "C:\\Users\\Ada\\AppData\\Local" }, "win32", "C:\\Users\\Ada"), "C:\\Users\\Ada\\AppData\\Local\\Pikibun\\Logs\\tui.log");
  assert.equal(exitCode(3, null), 3);
  assert.equal(exitCode(null, "SIGTERM"), 143);
  assert.equal(exitCode(null, null), 1);
});

test("the host runs in a session of its own outside Windows, so the commands it starts have no terminal to take, and hears the terminal's signals through the launcher", () => {
  assert.equal(hostInOwnSession("darwin"), true);
  assert.equal(hostInOwnSession("linux"), true);
  assert.equal(hostInOwnSession("win32"), false);
  assert.deepEqual(forwardedSignals(true), ["SIGTERM", "SIGHUP", "SIGINT", "SIGWINCH"]);
  assert.deepEqual(forwardedSignals(false), ["SIGTERM", "SIGHUP"]);
});

const IN_A_TERMINAL = String.raw`
import os, pty, select, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
out = b""
while True:
    ready, _, _ = select.select([fd], [], [], 30)
    if not ready:
        break
    try:
        chunk = os.read(fd, 4096)
    except OSError:
        break
    if not chunk:
        break
    out += chunk
_, status = os.waitpid(pid, 0)
sys.stdout.write(out.decode("utf-8", "replace"))
sys.exit(os.waitstatus_to_exitcode(status))
`;

const hasPty = process.platform !== "win32" && spawnSync("python3", ["-c", "import pty"], { stdio: "ignore" }).status === 0;
const loginShells = ["bash", "zsh"].filter(shell => spawnSync(shell, ["-c", "exit 0"], { stdio: "ignore" }).status === 0);

test("in a terminal, the interactive login shells the app starts run their commands rather than stop for the terminal", { skip: (!hasPty && "no python3 pty here") || (!loginShells.length && "no bash or zsh") }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pikibun-tui-session-"));
  try {
    const report = path.join(dir, "report");
    const host = path.join(dir, "stand-in-host");
    writeFileSync(host, [
      "#!/bin/sh",
      "set -m 2>/dev/null",
      `report='${report}'`,
      "if (: < /dev/tty) 2>/dev/null; then echo terminal=controlling >> \"$report\"; else echo terminal=none >> \"$report\"; fi",
      ...loginShells.map(shell => `${shell} -ilc 'echo ${shell}=ran' < /dev/null >> "$report" 2>/dev/null & sleep 3; kill -9 $! 2>/dev/null`),
      "exit 0",
      "",
    ].join("\n"), { mode: 0o755 });
    for (const rc of [".bashrc", ".bash_profile", ".zshrc"]) writeFileSync(path.join(dir, rc), "");
    const result = spawnSync("python3", ["-c", IN_A_TERMINAL, process.execPath, "--import", "tsx", path.join(repository, "packages/tui/src/bin.ts"), "--log-file", path.join(dir, "tui.log")], {
      encoding: "utf8", timeout: 60_000, cwd: repository,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, ZDOTDIR: dir, TERM: "xterm-256color", PIKIBUN_TUI_HOST: host },
    });
    assert.equal(result.status, 0, `${result.stdout} ${result.stderr}`);
    const lines = readFileSync(report, "utf8").trim().split("\n").sort();
    assert.deepEqual(lines, [...loginShells.map(shell => `${shell}=ran`), "terminal=none"].sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pikibun tui starts the pikibun-tui on the PATH, as Windows names it too, or runs @pikibun/tui from npm", () => {
  const files = new Set(["/usr/local/bin/pikibun-tui", "C:\\npm\\pikibun-tui.cmd"]);
  const exists = (file: string) => files.has(file);
  assert.equal(findOnPath(TUI_COMMAND, { PATH: "/usr/bin:/usr/local/bin" }, "linux", exists), "/usr/local/bin/pikibun-tui");
  assert.equal(findOnPath(TUI_COMMAND, { PATH: "/usr/bin" }, "linux", exists), null);
  assert.equal(findOnPath(TUI_COMMAND, { Path: "C:\\Windows;C:\\npm", PATHEXT: ".COM;.EXE;.BAT;.CMD" }, "win32", exists), "C:\\npm\\pikibun-tui.cmd");
  assert.deepEqual(tuiLaunch(["--no-mouse"], "/usr/local/bin/pikibun-tui", "linux"),
    { command: "/usr/local/bin/pikibun-tui", args: ["--no-mouse"], shell: false, fromNpm: false });
  assert.deepEqual(tuiLaunch([], "C:\\npm\\pikibun-tui.cmd", "win32"), { command: "C:\\npm\\pikibun-tui.cmd", args: [], shell: true, fromNpm: false });
  assert.deepEqual(tuiLaunch(["--fps"], null, "darwin"), { command: "npx", args: ["--yes", "@pikibun/tui@latest", "--fps"], shell: false, fromNpm: true });
  assert.equal(tuiLaunch([], null, "win32").command, "npx.cmd");
});

test("pikibun's help lists tui, and pikibun tui --help explains it without @pikibun/tui installed", () => {
  const cli = path.join(repository, "packages/cli/src/cli.ts");
  const help = spawnSync(process.execPath, ["--import", "tsx", cli, "--help"], { cwd: repository, encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /\n {2}tui {9}Pikibun in this terminal/);
  const tui = spawnSync(process.execPath, ["--import", "tsx", cli, "tui", "--help"], { cwd: repository, encoding: "utf8", env: { ...process.env, PATH: path.dirname(process.execPath) } });
  assert.equal(tui.status, 0, tui.stderr);
  assert.match(tui.stdout, /^Usage: pikibun tui/);
  assert.match(tui.stdout, /npm install -g @pikibun\/tui/);
});

test("the build puts the launcher, the app's bundle under its own id and every host as an optional dependency in @pikibun/tui", t => {
  const work = mkdtempSync(path.join(tmpdir(), "pikibun-tui-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const app = path.join(work, "app");
  spawnSync(process.execPath, ["-e", `require("fs").mkdirSync(${JSON.stringify(path.join(app, "assets"))}, { recursive: true })`]);
  writeFileSync(path.join(app, "bundle.js"), "export {};\n");
  writeFileSync(path.join(app, "bundle.js.map"), "{}\n");
  writeFileSync(path.join(app, "bundle.nshc"), "bytecode");
  writeFileSync(path.join(app, "capabilities.json"), "{}\n");
  writeFileSync(path.join(app, "assets", "logo.png"), "png");
  const out = path.join(work, "dist");
  const built = spawnSync(process.execPath, [path.join(repository, "packages/tui/scripts/build.mjs"), "--app", app, "--hosts", "", "--version", "0.20.0-beta.1", "--out", out], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const manifest = JSON.parse(readFileSync(path.join(out, "tui", "package.json"), "utf8")) as Record<string, unknown>;
  assert.equal(manifest.name, "@pikibun/tui");
  assert.equal(manifest.version, "0.20.0-beta.1");
  assert.equal(manifest.scripts, undefined);
  assert.deepEqual(manifest.bin, { "pikibun-tui": "bin/pikibun-tui.js" });
  assert.deepEqual(manifest.optionalDependencies, Object.fromEntries(TUI_HOSTS.map(host => [`@pikibun/tui-${host}`, "0.20.0-beta.1"])));
  assert.deepEqual(JSON.parse(readFileSync(path.join(out, "tui", "app", "app.json"), "utf8")), { id: "com.pikibun.tui", name: "Pikibun" });
  for (const file of ["bundle.js", "bundle.js.map", "capabilities.json", "assets/logo.png"]) assert.ok(existsSync(path.join(out, "tui", "app", file)), file);
  assert.equal(existsSync(path.join(out, "tui", "app", "bundle.nshc")), false, "a bundle the host loads as source only: it refuses bytecode from a file");
  const launcher = path.join(out, "tui", "bin", "pikibun-tui.js");
  assert.ok(readFileSync(launcher, "utf8").startsWith("#!/usr/bin/env node\n"));
  if (process.platform !== "win32") assert.ok(statSync(launcher).mode & 0o111, "the launcher is executable");
  const version = spawnSync(process.execPath, [launcher, "--version"], { encoding: "utf8" });
  assert.equal(version.stdout, "0.20.0-beta.1\n");
  const outsideTerminal = spawnSync(process.execPath, [launcher], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  assert.equal(outsideTerminal.status, 1);
  assert.match(outsideTerminal.stderr, /draws in a terminal/);
});

function programFor(host: string): Buffer {
  const bytes = Buffer.alloc(512);
  const arm = host.endsWith("-arm64");
  if (host.startsWith("linux-")) {
    bytes.writeUInt32BE(0x7f454c46, 0);
    bytes.writeUInt16LE(arm ? 0xb7 : 0x3e, 18);
  } else if (host.startsWith("darwin-")) {
    bytes.writeUInt32LE(0xfeedfacf, 0);
    bytes.writeUInt32LE(arm ? 0x0100000c : 0x01000007, 4);
  } else {
    bytes.writeUInt16LE(0x5a4d, 0);
    bytes.writeUInt32LE(0x80, 0x3c);
    bytes.writeUInt32LE(0x4550, 0x80);
    bytes.writeUInt16LE(arm ? 0xaa64 : 0x8664, 0x84);
  }
  return bytes;
}

test("the host built is the executable Cargo's messages name, wherever its Cargo keeps builds", () => {
  const artifact = (name: string, kind: string[], executable: string | null) =>
    JSON.stringify({ reason: "compiler-artifact", target: { name, kind }, executable, filenames: [] });
  const messages = [
    artifact("iroh", ["lib"], null),
    artifact("build-script-build", ["custom-build"], null),
    "warning: not a message",
    "{not json",
    artifact("nsh-tui-host", ["bin"], "/home/runner/.cargo/targets/nsh-1a2b/release/nsh-tui-host"),
    JSON.stringify({ reason: "build-finished", success: true }),
  ].join("\n");
  assert.equal(executableOf(messages, "nsh-tui-host"), "/home/runner/.cargo/targets/nsh-1a2b/release/nsh-tui-host");
  assert.equal(executableOf(messages, "iroh"), undefined, "a library has no executable");
  assert.equal(executableOf(JSON.stringify({ reason: "build-finished", success: true }), "nsh-tui-host"), undefined);
});

test("a Linux host names the newest glibc it needs, and one needing more than Ubuntu 22.04's is refused", t => {
  assert.equal(LINUX_GLIBC, "2.35");
  assert.equal(glibcNeeded(Buffer.from("\0GLIBC_2.2.5\0GLIBC_2.17\0GLIBC_2.9\0GLIBC_PRIVATE\0")), "2.17", "by version, not as text");
  assert.equal(glibcNeeded(Buffer.from("\0GLIBC_2.34\0GLIBC_2.43\0GLIBC_2.39\0")), "2.43");
  assert.equal(glibcNeeded(Buffer.from("no symbol versions")), null);
  const work = mkdtempSync(path.join(tmpdir(), "pikibun-tui-glibc-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const file = path.join(work, "nsh-tui-host");
  writeFileSync(file, Buffer.from("\0GLIBC_2.2.5\0GLIBC_2.35\0"));
  assert.equal(glibcTooNew(file), null, "Ubuntu 22.04's own glibc is fine");
  writeFileSync(file, Buffer.from("\0GLIBC_2.35\0GLIBC_2.43\0"));
  assert.match(glibcTooNew(file) ?? "", /needs glibc 2\.43, newer than 2\.35/);
});

test("a host is known by what its file says it is built for, so none is packed under another computer's name", t => {
  for (const host of TUI_HOSTS) {
    const [platform, arch] = host.split("-");
    assert.deepEqual(binaryKind(programFor(host)), { platform, arch }, host);
  }
  assert.equal(binaryKind(Buffer.from("#!/bin/sh\nexit 0\n")), null);
  assert.equal(binaryKind(Buffer.alloc(0)), null);
  const riscv = programFor("linux-x64");
  riscv.writeUInt16LE(0xf3, 18);
  assert.deepEqual(binaryKind(riscv), { platform: "linux", arch: null });
  assert.equal(hostOf(process.execPath), `${process.platform}-${process.arch}`, "Node.js itself, as a file of this computer's kind");

  const work = mkdtempSync(path.join(tmpdir(), "pikibun-tui-built-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const app = path.join(work, "app");
  mkdirSync(app);
  writeFileSync(path.join(app, "bundle.js"), "export {};\n");
  writeFileSync(path.join(app, "capabilities.json"), "{}\n");
  const built = path.join(work, "built");
  for (const host of TUI_HOSTS) {
    mkdirSync(path.join(built, host), { recursive: true });
    writeFileSync(path.join(built, host, hostFile(host)), programFor(host === "linux-arm64" ? "linux-x64" : host));
  }
  const build = (...more: string[]) => spawnSync(process.execPath, [path.join(repository, "packages/tui/scripts/build.mjs"), "--app", app, "--version", "1.2.3", "--out", path.join(work, "dist"), ...more], { encoding: "utf8" });
  const mixed = build("--hosts", "all", "--built", built);
  assert.equal(mixed.status, 1);
  assert.match(mixed.stderr, /linux-arm64[/\\]nsh-tui-host is built for linux-x64, not for linux-arm64/);
  writeFileSync(path.join(built, "linux-arm64", "nsh-tui-host"), programFor("linux-arm64"));
  const packed = build("--hosts", "all", "--built", built);
  assert.equal(packed.status, 0, packed.stderr);
  for (const host of TUI_HOSTS) {
    const manifest = JSON.parse(readFileSync(path.join(work, "dist", "hosts", host, "package.json"), "utf8")) as { name: string; version: string; os: string[]; cpu: string[]; description: string };
    assert.deepEqual([manifest.name, manifest.version, manifest.os, manifest.cpu], [`@pikibun/tui-${host}`, "1.2.3", [host.split("-")[0]], [host.split("-")[1]]]);
    assert.match(manifest.description, /built with Pikibun's mesh module \(iroh\)/);
    assert.deepEqual(readFileSync(path.join(work, "dist", "hosts", host, "bin", hostFile(host))), programFor(host));
  }
  const newGlibc = Buffer.concat([programFor("linux-x64"), Buffer.from("\0GLIBC_2.2.5\0GLIBC_2.34\0GLIBC_2.43\0")]);
  writeFileSync(path.join(built, "linux-x64", "nsh-tui-host"), newGlibc);
  const tooNew = build("--hosts", "all", "--built", built);
  assert.equal(tooNew.status, 1, "a Linux host built on too new a system is never packed");
  assert.match(tooNew.stderr, /linux-x64[/\\]nsh-tui-host needs glibc 2\.43, newer than 2\.35: build it on Ubuntu 22\.04/);
  writeFileSync(path.join(built, "linux-x64", "nsh-tui-host"), programFor("linux-x64"));
  const missing = build("--hosts", "all", "--built", path.join(work, "nowhere"));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /isn't there: packages\/tui\/scripts\/host\.mjs builds it on a computer of its kind/);
  const others = TUI_HOSTS.filter(host => host !== `${process.platform}-${process.arch}`);
  const alone = build("--hosts", others.join(","));
  assert.equal(alone.status, 1);
  assert.match(alone.stderr, /Only this computer's host .* is built here/);
  const both = build("--hosts", "all", "--built", built, "--prebuilt");
  assert.equal(both.status, 1);
  assert.match(both.stderr, /can't both be given/);
});
