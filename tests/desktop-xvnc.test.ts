import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { DESKTOP_DRIVER } from "../apps/runner/src/sandbox-python.generated.js";
import { sandboxEtc } from "../apps/runner/src/sandbox.js";
import { linuxSandboxMissing } from "./helpers/workspaces.js";

const which = (command: string) => spawnSync("sh", ["-c", `command -v ${command}`], { encoding: "utf8" }).stdout?.trim() ?? "";
const python = which("python3");
const xvnc = which("Xvnc") || which("Xtigervnc");
const xdpyinfo = which("xdpyinfo");
const help = xvnc ? (spawnSync(xvnc, ["-help"], { encoding: "utf8", timeout: 10_000 }).output ?? []).join("") : "";
const version = /TigerVNC [\d.]+/.exec(help)?.[0] ?? "an Xvnc that didn't say its version";
const missing = process.platform !== "linux" ? "the real Xvnc's display is checked on Linux"
  : !python ? "python3 is not installed"
  : !help.toLowerCase().includes("rfbunixpath") ? "TigerVNC's Xvnc with -rfbunixpath is not installed (tigervnc-standalone-server)"
  : !xdpyinfo ? "xdpyinfo is not installed (x11-utils)"
  : undefined;
const required = process.env.PIKIBUN_TEST_XVNC === "required";

const SECRET = "a-secret-of-the-desktop-start_0123456789ab";
const REFUSED = /Authorization required|No protocol specified|not authorized/;
const SIZE = /dimensions:\s+800x600 pixels/;
const PROBE = `xdpyinfo > "$1/admitted.txt" 2>&1
admitted=$?
XAUTHORITY=/dev/null xdpyinfo > "$1/refused.txt" 2>&1
refused=$?
cat /proc/net/unix > "$1/sockets.txt"
echo "probed $admitted $refused $XAUTHORITY"
if [ -n "$2" ]; then exec sleep "$2"; fi
`;

function pathSocketPossible(): boolean {
  const writable = (path: string) => { try { accessSync(path, constants.W_OK | constants.X_OK); return true; } catch { return false; } };
  try {
    return lstatSync("/tmp/.X11-unix").isDirectory() && writable("/tmp/.X11-unix");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" && writable("/tmp");
  }
}

function socketPaths(table: string): string[] {
  return table.split("\n").slice(1).map(line => line.trim().split(/\s+/)[7] ?? "").filter(Boolean);
}

async function freePort(): Promise<number> {
  return new Promise(resolve => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); });
  });
}

function sandboxed(root: string): string[] {
  return ["/usr/bin/bwrap", "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
    "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64", "--symlink", "usr/bin", "/bin",
    "--symlink", "/session/tmp", "/tmp", "--proc", "/proc", "--dev", "/dev", "--bind", root, "/session",
    ...Object.keys(sandboxEtc("", 0, 0)).flatMap(name => ["--ro-bind", join(root, "etc", name), `/etc/${name}`]),
    "--remount-ro", "/proc", "--remount-ro", "/dev", "--remount-ro", "/", "--"];
}

async function start(t: test.TestContext, inSandbox: boolean) {
  const root = await mkdtemp(join(tmpdir(), "pikibun-xvnc-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const here = inSandbox ? "/session" : root;
  await mkdir(join(root, "novnc", "core"), { recursive: true });
  await writeFile(join(root, "novnc", "vnc.html"), "<!doctype html><title>noVNC</title>");
  await writeFile(join(root, "novnc", "core", "rfb.js"), "export default class RFB {}");
  await writeFile(join(root, "pikibun-desktop"), DESKTOP_DRIVER, { mode: 0o755 });
  await writeFile(join(root, "probe.sh"), PROBE);
  if (inSandbox) {
    await mkdir(join(root, "tmp"));
    await mkdir(join(root, "etc"));
    for (const [name, text] of Object.entries(sandboxEtc(here, process.getuid!(), process.getgid!()))) await writeFile(join(root, "etc", name), text);
  }
  const helper = [inSandbox ? "/usr/bin/python3" : python, "-I", join(here, "pikibun-desktop"), "--port", String(await freePort()), "--size", "800x600",
    "--web", join(here, "novnc"), "--", "sh", join(here, "probe.sh"), here, ...(inSandbox ? [] : ["120"])];
  const [command, ...args] = inSandbox ? [...sandboxed(root), ...helper] : helper;
  const env = inSandbox ? { PATH: "/usr/bin:/bin", TMPDIR: "/tmp", HOME: here, PIKIBUN_DESKTOP_SECRET: SECRET }
    : { PATH: [...new Set([dirname(xvnc), dirname(xdpyinfo), "/usr/bin", "/bin"])].join(":"), TMPDIR: root, HOME: root, PIKIBUN_DESKTOP_SECRET: SECRET };
  const child = spawn(command!, args, { stdio: ["ignore", "pipe", "pipe"], env, detached: true });
  t.after(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { } });
  let output = "";
  let ended = false;
  child.stdout!.on("data", chunk => { output += chunk; });
  child.stderr!.on("data", chunk => { output += chunk; });
  const closed = new Promise<number | null>(resolve => child.once("close", code => { ended = true; resolve(code); }));
  const until = async <T>(read: () => T | undefined, what: string): Promise<T> => {
    const end = Date.now() + 45_000;
    for (;;) {
      const value = read();
      if (value !== undefined) return value;
      if (ended || Date.now() > end) throw new Error(`${ended ? "the desktop ended" : "timed out"} before ${what}:\n${output}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  const display = await until(() => /display :(\d+) \(800x600\) is on port/.exec(output)?.[1], "its display was ready");
  const probed = await until(() => /probed (\d+) (\d+) (\S+)\n/.exec(output) ?? undefined, "its program had tried the display");
  return { root, child, display, admitted: probed[1]!, refused: probed[2]!, authority: probed[3]!, closed, output: () => output };
}

async function probes(desktop: Awaited<ReturnType<typeof start>>, abstract: boolean): Promise<void> {
  const report = (name: string) => readFile(join(desktop.root, name), "utf8");
  const admitted = await report("admitted.txt");
  assert.equal(desktop.admitted, "0", `the desktop's program opens its display with the cookie it was given:\n${admitted}\n${desktop.output()}`);
  assert.match(admitted, new RegExp(`^name of display:\\s+:${desktop.display}\\b`, "m"), admitted);
  assert.match(admitted, SIZE, `the desktop's own display, at the size it was given:\n${admitted}`);
  const refused = await report("refused.txt");
  assert.notEqual(desktop.refused, "0", `a client without the cookie is refused:\n${refused}`);
  assert.match(refused, REFUSED, "by the display's access control, not for want of a socket");
  const sockets = socketPaths(await report("sockets.txt"));
  assert.ok(sockets.includes(`/tmp/.X11-unix/X${desktop.display}`), `the display listens on its path socket: ${sockets.join(" ")}`);
  assert.equal(sockets.includes(`@/tmp/.X11-unix/X${desktop.display}`), abstract,
    abstract ? "where /tmp/.X11-unix can't take the path socket, the abstract one stays, behind the cookie" : "and, with -nolisten local, on no abstract socket");
}

test("a real Xvnc admits the desktop's program and any client with its cookie, refuses the rest, has no abstract socket on Linux, and its cookie goes with it",
  { skip: !required && missing, timeout: 120_000 }, async t => {
    assert.equal(missing, undefined, `CI's sandbox part installs TigerVNC's Xvnc and xdpyinfo for this test: ${missing}`);
    t.diagnostic(`${version}: ${xvnc}`);
    const abstract = !pathSocketPossible();
    const desktop = await start(t, false);
    const { root, display, authority } = desktop;
    assert.equal(dirname(dirname(authority)), root, `XAUTHORITY names the file in the desktop's own directory: ${authority}`);
    await probes(desktop, abstract);

    const client = (file: string) => spawnSync(xdpyinfo, ["-display", `:${display}`], { encoding: "utf8", timeout: 15_000, env: { PATH: "/usr/bin:/bin", HOME: root, XAUTHORITY: file } });
    const bare = client("/dev/null");
    assert.notEqual(bare.status, 0, "another local user's client, which hasn't the cookie, is refused");
    assert.match(`${bare.stdout}${bare.stderr}`, REFUSED);
    const cookie = await readFile(authority);
    await writeFile(join(root, "forged"), cookie.map((byte, at) => at < cookie.length - 16 ? byte : byte ^ 0xff));
    const forged = client(join(root, "forged"));
    assert.notEqual(forged.status, 0, "a cookie of its own is refused too");
    assert.match(`${forged.stdout}${forged.stderr}`, /Invalid MIT-MAGIC-COOKIE-1 key/);
    const given = client(authority);
    assert.equal(given.status, 0, `a client given the file is admitted, as the program's own children are: ${given.stderr}`);
    assert.match(given.stdout, SIZE);

    process.kill(desktop.child.pid!, "SIGTERM");
    assert.equal(await desktop.closed, 0, desktop.output());
    assert.equal(existsSync(authority), false, "the cookie goes when the desktop stops");
    assert.equal(existsSync(dirname(authority)), false, "with the desktop's own directory");
    assert.deepEqual(socketPaths(await readFile("/proc/net/unix", "utf8")).filter(path => path.endsWith(`/tmp/.X11-unix/X${display}`)), [], "and Xvnc has stopped");
  });

test("in the Linux sandbox, whose /tmp has no /tmp/.X11-unix, Xvnc makes its path socket itself and the desktop works without the abstract socket",
  { skip: !required && (missing ?? linuxSandboxMissing()), timeout: 120_000 }, async t => {
    assert.equal(missing ?? linuxSandboxMissing(), undefined, "CI's sandbox part has bubblewrap, TigerVNC's Xvnc and xdpyinfo for this test");
    const desktop = await start(t, true);
    assert.equal(await desktop.closed, 0, `the desktop ends with its program: ${desktop.output()}`);
    await probes(desktop, false);
    assert.ok(lstatSync(join(desktop.root, "tmp", ".X11-unix")).isDirectory(), "Xvnc made the directory of its path socket in the session's own /tmp");
    assert.equal(existsSync(join(desktop.root, "tmp", ".X11-unix", `X${desktop.display}`)), false, "and took its socket away when the desktop ended");
    assert.match(desktop.authority, /^\/tmp\/pikibun-vnc-[^/]+\/Xauthority$/);
    assert.equal(existsSync(join(desktop.root, desktop.authority)), false, "the cookie goes with the desktop");
  });
