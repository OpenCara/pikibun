import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { DESKTOP_DRIVER, SERVICE_DRIVER } from "../apps/runner/src/sandbox-python.generated.js";

const python = spawnSync("sh", ["-c", "command -v python3"], { encoding: "utf8" }).stdout?.trim() ?? "";
const skip = !python && "python3 is not installed";

const SECRET = "a-secret-of-the-desktop-start_0123456789ab";
const COOKIE = `pikibun_desktop=${SECRET}`;

const FAKE_XVNC = `#!${python || "/usr/bin/python3"} -I
import os, socket, sys, threading
args = sys.argv[1:]
if args == ['-help']:
    sys.stderr.write('VNC parameters:\\n  rfbport      - TCP port to listen for RFB protocol\\n')
    if not os.environ.get('FAKE_XVNC_OLD'):
        sys.stderr.write('  rfbunixpath  - UNIX socket path to listen for RFB protocol\\n')
    sys.exit(0)
path = args[args.index('-rfbunixpath') + 1]
mode = int(args[args.index('-rfbunixmode') + 1], 8)
with open(os.environ['FAKE_XVNC_LOG'], 'w') as log:
    log.write(' '.join(args))
starts = os.environ.get('FAKE_XVNC_STARTS')
if starts:
    with open(args[args.index('-auth') + 1], 'rb') as authority, open(starts, 'a') as log:
        log.write(args[0] + ' ' + authority.read().hex() + '\\n')
once = os.environ.get('FAKE_XVNC_FAIL_ONCE')
if once and not os.path.exists(once):
    open(once, 'w').close()
    sys.exit(1)
listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
listener.bind(path)
os.chmod(path, mode)
listener.listen(8)
def serve(client):
    client.sendall(b'RFB 003.008\\n')
    while True:
        data = client.recv(65536)
        if not data:
            break
        client.sendall(b'echo:' + data)
    client.close()
while True:
    client, _ = listener.accept()
    threading.Thread(target=serve, args=(client,), daemon=True).start()
`;

function authorityRecords(data: Buffer) {
  const records: { family: number; address: string; number: string; name: string; cookie: number }[] = [];
  let at = 0;
  const field = () => {
    const length = data.readUInt16BE(at);
    const value = data.subarray(at + 2, at + 2 + length);
    at += 2 + length;
    return value;
  };
  while (at < data.length) {
    const family = data.readUInt16BE(at);
    at += 2;
    const [address, number, name, cookie] = [field(), field(), field(), field()];
    records.push({ family, address: address.toString("latin1"), number: number.toString("latin1"), name: name.toString("latin1"), cookie: cookie.length });
  }
  return records;
}

function pathSocketPossible(): boolean {
  const writable = (path: string) => { try { accessSync(path, constants.W_OK | constants.X_OK); return true; } catch { return false; } };
  try {
    return lstatSync("/tmp/.X11-unix").isDirectory() && writable("/tmp/.X11-unix");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" && writable("/tmp");
  }
}

async function freePort(): Promise<number> {
  return new Promise(resolve => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); });
  });
}

async function until<T>(read: () => T | undefined, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

async function setUp(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "pikibun-desktop-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  const web = join(root, "novnc");
  await mkdir(bin);
  await mkdir(join(web, "core"), { recursive: true });
  await writeFile(join(bin, "Xvnc"), FAKE_XVNC, { mode: 0o755 });
  await writeFile(join(web, "vnc.html"), "<!doctype html><title>noVNC</title>");
  await writeFile(join(web, "core", "rfb.js"), "export default class RFB {}");
  await writeFile(join(root, "secret.txt"), "not for the viewer");
  await mkdir(join(root, "javascript"));
  await writeFile(join(root, "javascript", "pako.js"), "export const pako = 1;");
  await symlink(join(root, "javascript", "pako.js"), join(web, "core", "pako.js"));
  const driver = join(root, "pikibun-desktop");
  await writeFile(driver, DESKTOP_DRIVER, { mode: 0o755 });
  return { root, bin, web, driver, log: join(root, "xvnc.log") };
}

function run(driver: string, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(python, ["-I", driver, ...args], { stdio: ["ignore", "pipe", "pipe"], env, detached: true });
  let output = "";
  child.stdout!.on("data", chunk => { output += chunk; });
  child.stderr!.on("data", chunk => { output += chunk; });
  const closed = new Promise<number | null>(resolve => child.once("close", resolve));
  return { child, output: () => output, closed };
}

function kill(child: ChildProcess): void {
  try { process.kill(-child.pid!, "SIGKILL"); } catch { }
}

function answers(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}

test("a desktop: Xvnc on a display of its own, the program on it, and noVNC with a WebSocket bridge to the display on the port", { skip }, async t => {
  const { root, bin, web, driver, log } = await setUp(t);
  const port = await freePort();
  const program = "import os, time; print('app on ' + os.environ['DISPLAY'] + ' ' + os.environ['GDK_BACKEND'] + ' ' + str('PIKIBUN_DESKTOP_SECRET' in os.environ) + ' ' + os.environ['XAUTHORITY'], flush=True); time.sleep(60)";
  const desktop = run(driver, ["--port", String(port), "--size", "800x600", "--web", web, "--", python, "-c", program],
    { PATH: `${bin}:/usr/bin:/bin`, FAKE_XVNC_LOG: log, TMPDIR: root, HOME: root, PIKIBUN_DESKTOP_SECRET: SECRET, XAUTHORITY: join(root, "host-xauthority") });
  t.after(() => kill(desktop.child));
  await until(() => desktop.output().includes(`is on port ${port}`) ? true : undefined, "the desktop to be ready");
  const display = /display :(\d+) \(800x600\) is on port/.exec(desktop.output())?.[1];
  assert.ok(display, desktop.output());
  const given = await until(() => new RegExp(`app on :${display} x11 False (\\S+)\\n`).exec(desktop.output())?.[1], "the program on the display, without the desktop's secret");
  const xvnc = await readFile(log, "utf8");
  const local = process.platform === "linux" && pathSocketPossible() ? " -nolisten local" : "";
  const unix = new RegExp(`^:${display} -geometry 800x600 -depth 24 -rfbport -1 -rfbunixpath (\\S+) -rfbunixmode 0600 -localhost -SecurityTypes None -AlwaysShared -nolisten tcp${local} -auth (\\S+) -desktop Pikibun$`).exec(xvnc);
  assert.ok(unix, `no RFB port on TCP, a Unix socket only (finding 93 of #654), an X display that takes a cookie (#771), and on Linux no abstract socket where the path socket can be made: ${xvnc}`);
  const rfb = unix[1]!;
  assert.equal(rfb, join(dirname(rfb), `rfb-${display}`));
  assert.ok([root, "/tmp"].includes(dirname(dirname(rfb))), `in the session's own temporary directory, or /tmp where its path is too long for a socket: ${rfb}`);
  const directory = await stat(dirname(rfb));
  assert.ok(directory.isDirectory());
  assert.equal(directory.mode & 0o777, 0o700, "in a directory only the session's user reaches");
  assert.equal((await stat(rfb)).mode & 0o777, 0o600);
  const authority = unix[2]!;
  assert.equal(authority, join(dirname(rfb), "Xauthority"), "the display's cookie is in the same directory");
  assert.equal(given, authority, "the program gets the display's cookie in XAUTHORITY, not the host's");
  assert.equal((await stat(authority)).mode & 0o777, 0o600, "only the session's user reads the cookie");
  assert.deepEqual(authorityRecords(await readFile(authority)), [{ family: 0xffff, address: "", number: display, name: "MIT-MAGIC-COOKIE-1", cookie: 16 }],
    "one MIT-MAGIC-COOKIE-1 record of 128 bits for this display, for any host name");

  const home = await fetch(`http://127.0.0.1:${port}/`, { redirect: "manual" });
  assert.equal(home.status, 302);
  assert.equal(home.headers.get("location"), "vnc.html?autoconnect=true&resize=scale&reconnect=true&reconnect_delay=1000&path=websockify");
  const page = await fetch(`http://127.0.0.1:${port}/vnc.html`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  const module = await fetch(`http://127.0.0.1:${port}/core/rfb.js`);
  assert.equal(module.headers.get("content-type"), "text/javascript; charset=utf-8", "noVNC's modules load as JavaScript");
  assert.equal(await module.text(), "export default class RFB {}");
  const linked = await fetch(`http://127.0.0.1:${port}/core/pako.js`);
  assert.equal(linked.status, 200, "a file the package links to elsewhere, as distributions do with shared libraries");
  assert.equal(await linked.text(), "export const pako = 1;");
  for (const path of ["/core/..%2f..%2fsecret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/core", "/missing.js", "/core/pako.js%00"]) {
    assert.equal((await fetch(`http://127.0.0.1:${port}${path}`)).status, 404, `${path}: nothing outside noVNC's files, and no listings`);
  }

  const init = { protocols: ["binary"], headers: { Cookie: COOKIE } };
  const socket = new WebSocket(`ws://127.0.0.1:${port}/websockify`, init as unknown as string[]);
  socket.binaryType = "arraybuffer";
  const received: string[] = [];
  socket.addEventListener("message", event => { received.push(Buffer.from(event.data as ArrayBuffer).toString("latin1")); });
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve); socket.addEventListener("error", reject); });
  assert.equal(socket.protocol, "binary");
  await until(() => received.join("").includes("RFB 003.008\n") ? true : undefined, "the display's greeting");
  const big = Buffer.alloc(70_000, 7);
  socket.send(Buffer.from("key-event"));
  socket.send(big);
  await until(() => received.join("").includes("echo:key-event") ? true : undefined, "the display's answer");
  await until(() => received.join("").length >= "RFB 003.008\n".length + "echo:key-event".length + big.length ? true : undefined, "a frame past 64 KiB");
  socket.close();

  const handshake = (headers: string, host = `127.0.0.1:${port}`, path = "/websockify") => new Promise<string>(resolve => {
    const raw = connect(port, "127.0.0.1");
    let answer = "";
    raw.on("data", chunk => { answer += chunk.toString("latin1"); if (answer.includes("\r\n\r\n")) { raw.destroy(); resolve(answer); } });
    raw.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${headers}\r\n`);
  });
  const admitted = `Cookie: ${COOKIE}\r\n`;
  const accepted = await handshake(`Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${admitted}`);
  assert.match(accepted, /^HTTP\/1\.1 101 /);
  assert.match(accepted, /\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=\r\n/, "RFC 6455's own example");
  assert.doesNotMatch(accepted, /Sec-WebSocket-Protocol/, "no protocol asked, none answered");
  assert.match(await handshake(`Sec-WebSocket-Key: x\r\nSec-WebSocket-Version: 8\r\n${admitted}`), /^HTTP\/1\.1 400 /, "only WebSocket version 13");
  assert.match(await handshake(`Sec-WebSocket-Key: x\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: base64\r\n${admitted}`), /^HTTP\/1\.1 400 /, "binary frames only");

  const bare = "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n";
  for (const [cookies, why] of [
    ["", "no secret: another local user's program, which reaches the loopback port (finding 93 of #654)"],
    ["Cookie: pikibun_desktop=not-the-secret-of-this-start\r\n", "another secret"],
    [`Cookie: pikibun_desktop=${SECRET}x\r\n`, "the secret and more"],
    [`Cookie: pikibun_desktop=${SECRET.slice(0, -1)}\r\n`, "part of the secret"],
    [`Cookie: other_desktop=${SECRET}\r\n`, "the secret under another name"],
  ]) {
    const refused = await handshake(`${bare}${cookies}Origin: http://127.0.0.1:${port}\r\n`);
    assert.match(refused, /^HTTP\/1\.1 403 /, why);
    assert.doesNotMatch(refused, /Sec-WebSocket-Accept/, why);
  }
  assert.match(await handshake(`${bare}Cookie: theme=dark; ${COOKIE}; a=b\r\n`), /^HTTP\/1\.1 101 /, "the secret among the page's other cookies");
  assert.match(await handshake(`${bare}Cookie: theme=dark\r\nCookie: ${COOKIE}\r\n`), /^HTTP\/1\.1 101 /, "or in a Cookie header of its own");

  const upgrade = `${bare}${admitted}`;
  for (const [origin, host] of [[`http://127.0.0.1:${port}`, `127.0.0.1:${port}`], [`http://localhost:${port}`, `localhost:${port}`], [`http://[::1]:${port}`, `[::1]:${port}`],
    ["https://quiet-lake-1234.trycloudflare.com", "quiet-lake-1234.trycloudflare.com"], ["https://quiet-lake-1234.trycloudflare.com:443", "quiet-lake-1234.trycloudflare.com"]]) {
    assert.match(await handshake(`${upgrade}Origin: ${origin}\r\n`, host), /^HTTP\/1\.1 101 /, `its own page at ${host} drives it`);
  }
  for (const [origin, host, why] of [
    ["https://evil.example", `127.0.0.1:${port}`, "a page of another site, which a WebSocket's lack of CORS would let in (finding 93 of #654)"],
    [`http://127.0.0.1:${port + 1}`, `127.0.0.1:${port}`, "another port of the same computer is another site"],
    ["null", `127.0.0.1:${port}`, "a page with no origin, such as a file or a sandboxed frame"],
    [`http://evil.example:${port}`, `evil.example:${port}`, "a name rebound to 127.0.0.1 (DNS rebinding), even from its own page"],
    ["https://quiet-lake-1234.trycloudflare.com.evil.example", "quiet-lake-1234.trycloudflare.com.evil.example", "a name that only starts like the tunnel's"],
  ]) assert.match(await handshake(`${upgrade}Origin: ${origin}\r\n`, host), /^HTTP\/1\.1 403 /, why);
  assert.match(await handshake(upgrade, `evil.example:${port}`), /^HTTP\/1\.1 403 /, "a rebound name, with no Origin");
  assert.match(await handshake("", `evil.example:${port}`, "/vnc.html"), /^HTTP\/1\.1 403 /, "nor any of its files under another site's name");

  process.kill(desktop.child.pid!, "SIGTERM");
  assert.equal(await desktop.closed, 0, desktop.output());
  assert.equal(existsSync(dirname(rfb)), false, "Xvnc ends with the desktop, and its socket's directory goes too");
  assert.equal(existsSync(authority), false, "and the display's cookie with it");
  assert.equal(await answers(port), false, "and so does the viewer's port");
});

test("a display another desktop took is left for the next one, and a viewer that stops answering is let go", { skip }, async t => {
  const { root, bin, web, driver, log } = await setUp(t);
  const port = await freePort();
  const starts = join(root, "starts.log");
  const desktop = run(driver, ["--port", String(port), "--web", web, "--idle", "2", "--", python, "-c", "import time; time.sleep(60)"],
    { PATH: `${bin}:/usr/bin:/bin`, FAKE_XVNC_LOG: log, FAKE_XVNC_FAIL_ONCE: join(root, "failed-once"), FAKE_XVNC_STARTS: starts, TMPDIR: root, HOME: root, PIKIBUN_DESKTOP_SECRET: SECRET });
  t.after(() => kill(desktop.child));
  await until(() => desktop.output().includes(`is on port ${port}`) ? true : undefined, "the desktop to be ready");
  const tried = /Xvnc exited \(1\) before display :(\d+) was ready: another desktop may have taken it; trying the next display/.exec(desktop.output());
  assert.ok(tried, desktop.output());
  const taken = Number(tried[1]) + 1;
  assert.match(desktop.output(), new RegExp(`display :${taken} \\(1280x800\\) is on port ${port}`));
  const records = (await readFile(starts, "utf8")).trim().split("\n").map(line => {
    const [display, hex] = line.split(" ");
    return [display, authorityRecords(Buffer.from(hex!, "hex")).map(record => record.number)];
  });
  assert.deepEqual(records, [[`:${tried[1]}`, [tried[1]]], [`:${taken}`, [String(taken)]]], "each attempt's cookie is for the display that attempt takes");

  const silent = connect(port, "127.0.0.1");
  const bytes: Buffer[] = [];
  silent.on("data", chunk => bytes.push(chunk));
  const ended = new Promise<number>(resolve => silent.once("close", () => resolve(Date.now())));
  const started = Date.now();
  silent.write(`GET /websockify HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: ${COOKIE}\r\n\r\n`);
  const closedAt = await ended;
  const received = Buffer.concat(bytes);
  assert.ok(received.includes(Buffer.from([0x89, 7, ...Buffer.from("pikibun")])), "pinged while it was quiet");
  assert.ok(received.includes(Buffer.from([0x88, 2, 0x03, 0xe8])), "then closed");
  assert.ok(closedAt - started >= 2000 && closedAt - started < 10_000, `let go after the idle time, not before (${closedAt - started} ms)`);
});

test("a desktop ends with its program, with the program's exit code, and says what the host lacks before anything starts", { skip }, async t => {
  const { root, bin, web, driver, log } = await setUp(t);
  const port = await freePort();
  const unsecured = { PATH: `${bin}:/usr/bin:/bin`, FAKE_XVNC_LOG: log, TMPDIR: root, HOME: root };
  const env = { ...unsecured, PIKIBUN_DESKTOP_SECRET: SECRET };
  const exits = run(driver, ["--port", String(port), "--web", web, "--", python, "-c", "import sys; sys.exit(3)"], env);
  t.after(() => kill(exits.child));
  assert.equal(await exits.closed, 3, exits.output());
  assert.match(exits.output(), /exited \(3\): the desktop closes/);
  assert.match(await readFile(log, "utf8"), /-geometry 1280x800 /, "1280x800 by default");

  const debian = join(root, "debian");
  await mkdir(debian);
  await symlink("/etc/alternatives/pikibun-no-such-xvnc", join(debian, "Xvnc"));
  await writeFile(join(debian, "Xtigervnc"), FAKE_XVNC, { mode: 0o755 });
  await rm(log, { force: true });
  const linked = run(driver, ["--port", String(port), "--web", web, "--", python, "-c", "import sys; sys.exit(4)"], { ...env, PATH: debian });
  t.after(() => kill(linked.child));
  assert.equal(await linked.closed, 4, linked.output());
  assert.ok(existsSync(log), "Debian's Xtigervnc, where Xvnc links through an /etc/alternatives the Linux sandbox doesn't have");

  const noXvnc = run(driver, ["--port", String(port), "--web", web, "--", python, "-c", "pass"], { PATH: "/nonexistent", TMPDIR: root, PIKIBUN_DESKTOP_SECRET: SECRET });
  assert.equal(await noXvnc.closed, 2);
  assert.match(noXvnc.output(), /a desktop needs TigerVNC's Xvnc: tigervnc-standalone-server on Debian and Ubuntu, .*which the host lacks/);

  await rm(log, { force: true });
  const oldXvnc = run(driver, ["--port", String(port), "--web", web, "--", python, "-c", "pass"], { ...env, FAKE_XVNC_OLD: "1" });
  assert.equal(await oldXvnc.closed, 2);
  assert.match(oldXvnc.output(), /this host's Xvnc has no -rfbunixpath, so its display would answer on a TCP port any local user reaches: a desktop needs TigerVNC 1\.9 or later/);
  assert.equal(existsSync(log), false, "an Xvnc without Unix sockets is never started");

  for (const secret of [undefined, "", "short", `${SECRET.slice(0, 10)} ${SECRET.slice(11)}`]) {
    const refused = run(driver, ["--port", String(port), "--web", web, "--", python, "-c", "pass"], secret === undefined ? unsecured : { ...unsecured, PIKIBUN_DESKTOP_SECRET: secret });
    assert.equal(await refused.closed, 2, String(secret));
    assert.match(refused.output(), /a desktop takes a secret of at least 22 URL-safe characters from its starter, in PIKIBUN_DESKTOP_SECRET/);
  }

  const noViewer = run(driver, ["--port", String(port), "--web", join(root, "none"), "--", python, "-c", "pass"], env);
  assert.equal(await noViewer.closed, 2);
  assert.match(noViewer.output(), /a desktop needs noVNC's files: the novnc package/);

  for (const args of [["--port", "0", "--", "x"], ["--port", "6080", "--size", "100x100", "--", "x"], ["--port", "6080", "--size", "big", "--", "x"], ["--port", "6080"]]) {
    const refused = run(driver, args, env);
    assert.equal(await refused.closed, 2, args.join(" "));
  }
});

test("the service's driver and the browser's start a desktop's program through the desktop helper, or say the sandbox has none", { skip }, async t => {
  const root = await mkdtemp(join(tmpdir(), "pikibun-desktop-service-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const driver = join(root, "pikibun-service");
  await writeFile(driver, SERVICE_DRIVER, { mode: 0o755 });
  const child = spawn(python, ["-I", driver, "--socket", join(root, "s.sock"),
    JSON.stringify({ program: "python3", args: ["gui.py"], directory: root, port: 6080, desktop: { width: 1280, height: 800 } })], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  const code = await new Promise<number | null>(resolve => child.once("close", resolve));
  assert.equal(code, 2);
  assert.match(output, /this sandbox has no desktop helper/, "outside a sandbox that mounts it, at /opt/pikibun/desktop/pikibun-desktop");

  const helper = join(root, "fake-desktop");
  await writeFile(helper, `import os, sys, http.server
port = int(sys.argv[sys.argv.index('--port') + 1])
with open(os.environ['FAKE_DESKTOP_LOG'], 'w') as log:
    log.write(os.environ.get('PIKIBUN_DESKTOP_SECRET', ''))
http.server.HTTPServer(('127.0.0.1', port), http.server.BaseHTTPRequestHandler).serve_forever()
`);
  const port = await freePort();
  const seen = join(root, "secret.txt");
  const service = spawn(python, ["-I", driver, "--desktop", helper, "--socket", join(root, "d.sock"),
    JSON.stringify({ program: "python3", args: ["gui.py"], directory: root, port, desktop: { width: 1280, height: 800 } })],
    { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin", FAKE_DESKTOP_LOG: seen, PIKIBUN_DESKTOP_SECRET: "the-service-own-environment-secret" }, detached: true });
  const ended = new Promise<number | null>(resolve => service.once("close", resolve));
  t.after(() => { service.kill("SIGTERM"); });
  let notices = "";
  service.stdout.on("data", chunk => { notices += chunk; });
  const ready = await until(() => /\x1epikibun-service (\{.*"kind": "ready".*\})/.exec(notices)?.[1], "the service to be ready");
  const notice = JSON.parse(ready) as { port: number; desktop?: string };
  const secret = await readFile(seen, "utf8");
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/, "256 random bits made at this start");
  assert.notEqual(secret, "the-service-own-environment-secret");
  assert.deepEqual(notice, { port, desktop: secret, kind: "ready" }, "the connector learns it from the service, for the tunnel's gate");
  service.kill("SIGTERM");
  assert.equal(await ended, 0);
  assert.equal(await answers(port), false, "the desktop ends with its service");
});
