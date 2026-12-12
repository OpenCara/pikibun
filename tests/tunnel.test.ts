import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseHostTunnelConfig, parseHostTunnelStatus, quickTunnelUrl, serviceOutputLimits, tunnelUnavailableReason,
  tunnelUnavailableText, validTunnelUrl, tunnelAddress, tunnelLinkHeld, withoutTunnelSecret, withoutTunnelSecrets, type SessionTunnelReport } from "../packages/shared/src/tunnel.js";
import { createTunnelGate, gatedLink, TUNNEL_DESKTOP_COOKIE, TUNNEL_FRAME_COOKIE, tunnelGateToken } from "../apps/runner/src/tunnel-gate.js";
import { serveCommand, tunnelRequest } from "../apps/runner/src/tunnel-command.js";
import { pinServiceSocket, SERVICE_MARK, SessionService, serviceLimits, serviceShellCommand, type ServiceExit, type ServiceProcess } from "../apps/runner/src/session-service.js";
import { SessionTunnel } from "../apps/runner/src/session/tunnel.js";
import { HostTunnels, HostTunnelSource, NO_ADDRESS, type QuickTunnel } from "../apps/runner/src/tunnel-host.js";
import { cloudflaredAsset, downloadedCloudflareds, latestCloudflared } from "../apps/runner/src/cloudflared.js";
import { SERVICE_DRIVER } from "../apps/runner/src/sandbox-python.generated.js";
import { fakeCloudflared } from "./helpers/fake-cloudflared.js";
import { python } from "./helpers/workspaces.js";

async function directory(t: { after: (fn: () => Promise<void>) => void }, name: string): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), `pikibun-${name}-`)));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function shortSocket(path: string): string {
  const short = relative(process.cwd(), path);
  return short.length < path.length ? short : path;
}

async function until<T>(read: () => T | undefined, what: string, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await delay(20);
  }
}

test("a quick tunnel's address is read from cloudflared's own lines, never api.trycloudflare.com", () => {
  assert.equal(quickTunnelUrl("2026-01-01T00:00:00Z INF |  https://bright-river-fox.trycloudflare.com                    |"), "https://bright-river-fox.trycloudflare.com");
  assert.equal(quickTunnelUrl('ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": EOF'), undefined);
  assert.equal(quickTunnelUrl('Post "https://api.trycloudflare.com/tunnel" then https://two-words.trycloudflare.com'), "https://two-words.trycloudflare.com");
  for (const line of ["https://evil.trycloudflare.com.example.com", "http://plain.trycloudflare.com", "https://a_b.trycloudflare.com", "INF Registered tunnel connection", ""]) {
    assert.equal(quickTunnelUrl(line), undefined, line);
  }
  assert.ok(validTunnelUrl("https://bright-river-fox.trycloudflare.com"));
  for (const url of ["https://api.trycloudflare.com", "https://x.trycloudflare.com/path", "https://example.com", "http://x.trycloudflare.com", 5]) assert.ok(!validTunnelUrl(url), String(url));
});

test("a host's tunnel setting and status are checked as the browser's are; a session's reason to have none is a fixed one", () => {
  for (const config of [{ source: "auto" }, { source: "download" }, { source: "off" }, { source: "path", path: "/usr/local/bin/cloudflared" }]) assert.deepEqual(parseHostTunnelConfig(config), config);
  for (const invalid of [null, "auto", { source: "elsewhere" }, { source: "path" }, { source: "path", path: "cloudflared" }, { source: "auto", path: "/x" },
    { source: "path", path: "/x\n--token" }, { source: "auto", token: "secret" }]) {
    assert.throws(() => parseHostTunnelConfig(invalid), /tunnel setting|cloudflared/, JSON.stringify(invalid));
  }
  const status = { source: "auto", state: "ready", executable: "/usr/local/bin/cloudflared", version: "2026.1.0", downloadable: true };
  assert.deepEqual(parseHostTunnelStatus(status), status);
  for (const invalid of [{ ...status, state: "online" }, { ...status, extra: 1 }, { ...status, error: "x".repeat(1025) }, { ...status, downloadable: "yes" }]) {
    assert.throws(() => parseHostTunnelStatus(invalid), /Invalid tunnel status/);
  }
  assert.equal(tunnelUnavailableReason("ready"), undefined);
  assert.equal(tunnelUnavailableReason("unsupported"), "sandbox");
  assert.equal(tunnelUnavailableReason("missing"), "missing");
  assert.match(tunnelUnavailableText("off"), /refuses tunnels/);
  assert.match(tunnelUnavailableText("nonsense"), /can't put a server online/);
});

test("a tunnel's link loses its secret wherever it is written, and its bare address is the tunnel's origin", () => {
  const token = tunnelGateToken();
  const address = "https://quiet-river.trycloudflare.com";
  const link = gatedLink(address, token);
  assert.equal(tunnelAddress(link), address);
  assert.equal(tunnelAddress(address), address);
  assert.ok(!tunnelAddress(`https://evil.example/?pikibun_tunnel=${token}`).includes(token));
  assert.ok(!tunnelAddress(`not a url ?pikibun_tunnel=${token}`).includes(token));
  assert.equal(withoutTunnelSecret(`open ${link} now`), `open ${address}/?pikibun_tunnel=[redacted] now`);
  assert.equal(withoutTunnelSecret(`next=${encodeURIComponent(link)}`), `next=${encodeURIComponent(`${address}/?pikibun_tunnel`)}%3D[redacted]`);
  assert.equal(withoutTunnelSecret(`Cookie: ${TUNNEL_FRAME_COOKIE}=${token}; a=b`), `Cookie: ${TUNNEL_FRAME_COOKIE}=[redacted]; a=b`);
  assert.equal(withoutTunnelSecret("the pikibun_tunnel parameter"), "the pikibun_tunnel parameter");
  const entry = { id: "0:1", text: `see ${link}`, toolCalls: [{ id: "c1", name: "tunnel", args: { note: link } }], kept: { n: 1 } };
  const shown = withoutTunnelSecrets(entry);
  assert.ok(!JSON.stringify(shown).includes(token));
  assert.equal(shown.kept, entry.kept, "What holds no secret is kept as it is");
  const plain = { id: "0:2", text: "nothing here", list: [{ a: 1 }] };
  assert.equal(withoutTunnelSecrets(plain), plain);
  assert.equal(tunnelLinkHeld({ url: link, access: "link" }), true);
  assert.equal(tunnelLinkHeld({ url: address, access: "link" }), false);
  assert.equal(tunnelLinkHeld({ url: address, access: "public" }), true);
  assert.equal(tunnelLinkHeld({ url: address }), true, "A tunnel from before links is open at its address");
});

test("the tunnel tool takes start with serve, checked as the browser's serve is, or status or stop with nothing else, before any card", () => {
  assert.deepEqual(tunnelRequest({ action: "status" }), { action: "status" });
  assert.deepEqual(tunnelRequest({ action: "stop" }), { action: "stop" });
  assert.deepEqual(tunnelRequest({ action: "start", serve: { program: "pnpm", args: ["preview", "--port", "4173"], directory: "app", port: 4173 } }),
    { action: "start", serve: { program: "pnpm", args: ["preview", "--port", "4173"], directory: "app", port: 4173 }, access: "link" });
  assert.deepEqual(tunnelRequest({ action: "start", serve: { program: "python3", args: ["-m", "http.server", "8000"], venv: ".venv", port: 8000, timeout_seconds: 120 } }),
    { action: "start", serve: { program: "python3", args: ["-m", "http.server", "8000"], venv: ".venv", port: 8000, timeout_seconds: 120 }, access: "link" });
  assert.equal(tunnelRequest({ action: "start", serve: { program: "node", port: 3000 }, access: "public" }).access, "public");
  assert.deepEqual(tunnelRequest({ action: "start", serve: { program: "python3", args: ["gui.py"], port: 6080, desktop: {} } }).serve,
    { program: "python3", args: ["gui.py"], port: 6080, desktop: { width: 1280, height: 800 } }, "a desktop of the default size");
  assert.deepEqual(tunnelRequest({ action: "start", serve: { program: "python3", args: ["gui.py"], port: 6080, desktop: { width: 1920, height: 1080 } } }).serve?.desktop,
    { width: 1920, height: 1080 });
  const refusals: [unknown, RegExp][] = [
    [undefined, /takes \{action/], [{}, /action is one of start, status, stop/], [{ action: "open" }, /action is one of/],
    [{ action: "start" }, /start needs serve/], [{ action: "status", serve: { program: "node", port: 1 } }, /status takes nothing else/],
    [{ action: "stop", url: "https://x" }, /takes action, serve and access, not url/],
    [{ action: "stop", access: "public" }, /stop takes nothing else/], [{ action: "start", serve: { program: "node", port: 1 }, access: "private" }, /access is link or public/],
    [{ action: "start", serve: { program: "bash", args: ["-c", "nc -l 80"], port: 80 } }, /serve.program is one of the node and python tools' programs/],
    [{ action: "start", serve: { program: "node", port: 0 } }, /serve.port is a whole number from 1 to 65535/],
    [{ action: "start", serve: { program: "node", port: 70_000 } }, /serve.port/],
    [{ action: "start", serve: { program: "npm", args: ["publish"], port: 3000 } }, /serve: .*publish/],
    [{ action: "start", serve: { program: "node", args: ["server.js"], directory: "../elsewhere", port: 3000 } }, /serve: directory is a path within the session's worktree/],
    [{ action: "start", serve: { program: "node", venv: ".venv", port: 3000 } }, /serve.venv is a virtual environment, for Python's programs/],
    [{ action: "start", serve: { program: "node", port: 3000, url: "http://x" } }, /serve is \{program/],
    [{ action: "start", serve: { program: "python3", port: 6080, desktop: { width: 100 } } }, /serve.desktop.width is a whole number from 320 to 3840/],
    [{ action: "start", serve: { program: "python3", port: 6080, desktop: { height: 5000 } } }, /serve.desktop.height is a whole number from 240 to 2160/],
    [{ action: "start", serve: { program: "python3", port: 6080, desktop: { depth: 8 } } }, /serve.desktop is \{width\?, height\?\}/],
    [{ action: "start", serve: { program: "python3", port: 6080, desktop: true } }, /serve.desktop is \{width\?, height\?\}/],
  ];
  for (const [input, refusal] of refusals) assert.throws(() => tunnelRequest(input), refusal, JSON.stringify(input));
});

test("a service runs as one quoted command: the driver, the socket it listens on, the connector's Node.js for Node's programs, and the program as JSON", () => {
  const serve = { program: "pnpm", args: ["preview", "--port", "4173", "it's"], port: 4173 };
  assert.equal(serviceShellCommand(serve, { nodeBin: "/opt/pikibun/node/bin" }),
    `'/opt/pikibun/service/pikibun-service' '--socket' '/run/pikibun-service/http.sock' '--node-bin' '/opt/pikibun/node/bin' '${JSON.stringify(serve).replaceAll("'", `'\\''`)}' </dev/null 2>&1`);
  assert.ok(!serviceShellCommand({ program: "python3", port: 8000 }, { nodeBin: "/opt/pikibun/node/bin" }).includes("--node-bin"));
  assert.equal(serveCommand({ program: "python3", args: ["gui.py"], port: 6080, desktop: { width: 800, height: 600 } }), "python3 gui.py on a 800x600 desktop",
    "the panel says a desktop is what's online");
  assert.deepEqual(serviceLimits(3600, 4), { seconds: 3600, cpuSeconds: 14_400, fileBytes: 16 * 1024 ** 3, openFiles: 8192 });
  assert.equal(serviceLimits(10, 1).seconds, 300);
  assert.equal(serviceLimits(1e9, 1).seconds, 86_400);
});

function fakeProcess() {
  const exit = Promise.withResolvers<ServiceExit>();
  let output: (chunk: Buffer) => void = () => {};
  let killed = 0;
  const process: ServiceProcess = { exited: exit.promise, kill: () => { killed++; exit.resolve({ code: null, signal: "SIGKILL" }); } };
  return {
    process, killed: () => killed,
    start: async (onOutput: (chunk: Buffer) => void) => { output = onOutput; return process; },
    print: (text: string) => output(Buffer.from(text)),
    exit: (code: number) => exit.resolve({ code, signal: null }),
  };
}

test("a session service keeps its last lines, says when its port answers, and stops once, for its first reason: stop, its lifetime or its exit", async () => {
  const one = fakeProcess();
  const service = await SessionService.start({ start: one.start, lifetimeMs: 60_000 });
  one.print("listening on 4173\nhalf a li");
  one.print(`ne\n${SERVICE_MARK}{"kind":"ready","port":4173}\n`);
  await service.ready;
  assert.deepEqual(service.lines(), ["listening on 4173", "half a line"], "the driver's notices aren't the program's output");
  assert.equal(service.running, true);
  const [first, second] = await Promise.all([service.stop("stop"), service.stop("lifetime")]);
  assert.deepEqual([first.reason, second.reason], ["stop", "stop"]);
  assert.equal(service.running, false);
  assert.ok(one.killed() >= 1);
  const two = fakeProcess();
  const timed = await SessionService.start({ start: two.start, lifetimeMs: 30 });
  assert.equal((await timed.stopped).reason, "lifetime");
  assert.ok(timed.expiresAt - timed.startedAt === 30);
  const three = fakeProcess();
  const exited = await SessionService.start({ start: three.start, lifetimeMs: 60_000 });
  three.print(`Error: listen EADDRINUSE\n${SERVICE_MARK}{"kind":"error","message":"node exited (1) before port 4173 answered"}\n`);
  three.exit(1);
  await assert.rejects(exited.ready, /node exited \(1\) before port 4173 answered/);
  assert.deepEqual(await exited.stopped, { reason: "exited", exit: { code: 1, signal: null } });
  assert.deepEqual(exited.lines(), ["Error: listen EADDRINUSE"]);
  const four = fakeProcess();
  const chatty = await SessionService.start({ start: four.start, lifetimeMs: 60_000 });
  for (let index = 0; index < 100; index++) four.print(`line ${index}\n`);
  four.print(`${"x".repeat(2000)}\n`);
  assert.equal(chatty.lines().length, serviceOutputLimits.lines);
  assert.equal(chatty.lines().at(-1)!.length, serviceOutputLimits.lineLength);
  assert.equal(chatty.lines()[0], `line ${100 - serviceOutputLimits.lines + 1}`);
  await chatty.stop("closed");
  await assert.rejects(SessionService.start({ start: async () => { throw new Error("Sandbox is closed"); }, lifetimeMs: 60_000 }), /Sandbox is closed/);
});

test("a desktop's secret comes from its service's ready notice, never from the program's output, and goes to the tunnel opened for it", async () => {
  const secret = "Abc_def-0123456789abcdefghijklmnopqrstuvwxy";
  const desktop = fakeProcess();
  const service = await SessionService.start({ start: desktop.start, lifetimeMs: 60_000 });
  desktop.print(`pikibun-service {"kind":"ready","port":6080,"desktop":"forged-by-the-program-0000000"}\n`);
  desktop.print(`${SERVICE_MARK}{"port":6080,"desktop":"${secret}","kind":"ready"}\n`);
  await service.ready;
  assert.equal(service.desktopSecret, secret);
  assert.deepEqual(service.lines(), ['pikibun-service {"kind":"ready","port":6080,"desktop":"forged-by-the-program-0000000"}'], "the notice itself is never shown");
  await service.stop("stop");
  for (const value of ["short", 5, "has spaces in it, which no token has", "x".repeat(300)]) {
    const odd = fakeProcess();
    const started = await SessionService.start({ start: odd.start, lifetimeMs: 60_000 });
    odd.print(`${SERVICE_MARK}${JSON.stringify({ kind: "ready", port: 6080, desktop: value })}\n`);
    await started.ready;
    assert.equal(started.desktopSecret, undefined, String(value));
    await started.stop("stop");
  }

  const opened: (string | undefined)[] = [];
  const sessionTunnel = new SessionTunnel({
    startService: async (serve, onOutput) => {
      const process = fakeProcess();
      const started = await process.start(onOutput);
      setTimeout(() => process.print(`${SERVICE_MARK}${JSON.stringify({ port: serve.port, ...(serve.desktop ? { desktop: secret } : {}), kind: "ready" })}\n`), 5);
      return started;
    },
    openTunnel: async (_signal, _access, given) => { opened.push(given); return fakeTunnel().tunnel; },
    lifetimeMs: async () => 60_000,
    report: async () => {},
    recheck: async () => {},
  });
  await sessionTunnel.start({ program: "python3", args: ["gui.py"], port: 6080, desktop: { width: 1280, height: 800 } }, "test:alice");
  await sessionTunnel.start({ program: "node", args: ["server.js"], port: 4173 }, "test:alice");
  await sessionTunnel.close();
  assert.deepEqual(opened, [secret, undefined], "only a desktop's tunnel learns a secret");
  assert.ok(!JSON.stringify(sessionTunnel.status()).includes(secret));
});

test("a desktop's tunnel hands the desktop its secret as a cookie of the request, gated or public, which no browser ever holds or can forge", async t => {
  const root = await directory(t, "desktop-gate");
  const socket = shortSocket(join(root, "desktop.sock"));
  const service: Server = createServer((request, response) => response.end(`cookie=${request.headers.cookie ?? ""}`));
  service.on("upgrade", (request, upgraded) => {
    upgraded.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Seen-Cookie: ${request.headers.cookie ?? ""}\r\n\r\n`);
  });
  await new Promise<void>(resolve => service.listen(socket, resolve));
  t.after(() => new Promise<void>(resolve => service.close(() => resolve())));
  const secret = "Abc_def-0123456789abcdefghijklmnopqrstuvwxy";
  let gates = 0;
  const gate = async (token: string | undefined) => {
    const server = createTunnelGate(socket, token, () => {}, secret);
    const path = shortSocket(join(root, `gate-${gates++}.sock`));
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
    t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
    return path;
  };
  const get = (gatePath: string, path: string, cookie?: string) => new Promise<{ status: number; body: string; cookies: string[] }>((resolve, reject) => {
    const request = httpRequest({ socketPath: gatePath, path, headers: cookie ? { Cookie: cookie } : {} }, response => {
      let body = "";
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body, cookies: response.headers["set-cookie"] ?? [] }));
    });
    request.on("error", reject);
    request.end();
  });
  const upgrade = async (gatePath: string, path: string, cookie: string) => {
    const { connect } = await import("node:net");
    const client = connect({ path: gatePath });
    let answer = "";
    client.on("data", chunk => { answer += chunk; });
    client.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${cookie ? `Cookie: ${cookie}\r\n` : ""}\r\n`);
    await new Promise(resolve => client.once("close", resolve));
    return answer;
  };
  const desktopCookie = `${TUNNEL_DESKTOP_COOKIE}=${secret}`;
  const seen = (cookie: string) => new RegExp(`^HTTP/1\\.1 101[^]*\r\nX-Seen-Cookie: ${cookie}\r\n`);

  const token = tunnelGateToken();
  const gated = await gate(token);
  assert.equal((await get(gated, "/vnc.html")).status, 401, "the gate still admits only the link's holders");
  const page = await get(gated, "/vnc.html", `theme=dark; pikibun_tunnel=${token}; ${TUNNEL_DESKTOP_COOKIE}=forged`);
  assert.equal(page.body, `cookie=theme=dark; ${desktopCookie}`, "the desktop gets the secret, and never a browser's own pikibun_desktop");
  const opened = await get(gated, `/?pikibun_tunnel=${token}`);
  assert.equal(opened.status, 303);
  assert.ok(!opened.cookies.some(cookie => cookie.includes(secret)), "the browser is never given it");
  assert.match(await upgrade(gated, "/websockify", `${TUNNEL_DESKTOP_COOKIE}=${secret}`), /^HTTP\/1\.1 401 /, "nor does holding it get anyone past the gate");
  assert.match(await upgrade(gated, "/websockify", `pikibun_tunnel=${token}`), seen(desktopCookie));
  assert.match(await upgrade(gated, `/websockify?pikibun_tunnel=${token}`, `${TUNNEL_DESKTOP_COOKIE}=forged; a=1`), seen(`a=1; ${desktopCookie}`));

  const open = await gate(undefined);
  assert.equal((await get(open, "/vnc.html")).body, `cookie=${desktopCookie}`, "a public desktop's tunnel lets anyone in, and passes the secret too");
  const kept = await get(open, "/?pikibun_tunnel=anything");
  assert.equal(kept.status, 200, "with no link, the gate's own parameter means nothing");
  assert.match(await upgrade(open, "/websockify", `${TUNNEL_DESKTOP_COOKIE}=forged`), seen(desktopCookie));
});

function fakeTunnel(url = "https://test-tunnel.trycloudflare.com") {
  const closed = Promise.withResolvers<void>();
  let closes = 0;
  const tunnel: QuickTunnel = { url, link: url, access: "public", connected: () => true, closed: closed.promise, close: async () => { closes++; closed.resolve(); } };
  return { tunnel, closes: () => closes, fail: () => closed.resolve() };
}

test("a session's tunnel starts its server and tunnel together, and whatever stops one stops the other, reported once with why", async () => {
  const reports: Omit<SessionTunnelReport, "sessionId">[] = [];
  const services: ReturnType<typeof fakeProcess>[] = [];
  const tunnels: ReturnType<typeof fakeTunnel>[] = [];
  let allowed = true;
  const sessionTunnel = new SessionTunnel({
    startService: async (_serve, onOutput) => {
      const service = fakeProcess();
      services.push(service);
      const process = await service.start(onOutput);
      setTimeout(() => service.print(`serving\n${SERVICE_MARK}{"kind":"ready","port":4173}\n`), 5);
      return process;
    },
    openTunnel: async () => { const tunnel = fakeTunnel(`https://tunnel-${tunnels.length}.trycloudflare.com`); tunnels.push(tunnel); return tunnel.tunnel; },
    lifetimeMs: async () => 60_000,
    report: async report => { reports.push(report); },
    recheck: async () => { if (!allowed) throw new Error("Authorization denied"); },
    recheckMs: 20,
  });
  const serve = { program: "node", args: ["server.js"], port: 4173 };
  const started = await sessionTunnel.start(serve, "test:alice");
  assert.equal(started.url, "https://tunnel-0.trycloudflare.com");
  assert.equal(started.online, true);
  assert.deepEqual(sessionTunnel.view() && { url: sessionTunnel.view()!.url, command: sessionTunnel.view()!.command, port: sessionTunnel.view()!.port },
    { url: "https://tunnel-0.trycloudflare.com", command: "node server.js", port: 4173 });
  assert.deepEqual(reports.map(report => [report.event, report.url, report.actorId]), [["started", "https://tunnel-0.trycloudflare.com", "test:alice"]]);
  assert.ok(reports[0]!.expiresAt);
  assert.deepEqual(sessionTunnel.status().output, ["serving"]);

  await sessionTunnel.start(serve, "test:bob");
  assert.deepEqual(reports.slice(1).map(report => [report.event, report.url, report.reason ?? report.actorId]),
    [["stopped", "https://tunnel-0.trycloudflare.com", "replaced"], ["started", "https://tunnel-1.trycloudflare.com", "test:bob"]]);
  assert.equal(tunnels[0]!.closes(), 1);
  assert.ok(services[0]!.killed() >= 1);

  assert.deepEqual(await sessionTunnel.stop("stop", "test:carol"), { stopped: true, url: "https://tunnel-1.trycloudflare.com" });
  assert.deepEqual(reports.at(-1), { event: "stopped", url: "https://tunnel-1.trycloudflare.com", reason: "stop", actorId: "test:carol" });
  assert.equal(sessionTunnel.view(), undefined);
  assert.deepEqual(sessionTunnel.status().stopped?.reason, "stop");
  assert.deepEqual(await sessionTunnel.stop("stop"), { stopped: false }, "nothing online to stop");

  await sessionTunnel.start(serve, "test:alice");
  services.at(-1)!.exit(0);
  await until(() => reports.at(-1)?.event === "stopped" ? reports.at(-1) : undefined, "the exit's report");
  assert.equal(reports.at(-1)!.reason, "exited");
  assert.equal(tunnels.at(-1)!.closes(), 1);

  await sessionTunnel.start(serve, "test:alice");
  tunnels.at(-1)!.fail();
  await until(() => reports.at(-1)?.event === "stopped" ? reports.at(-1) : undefined, "the tunnel's report");
  assert.equal(reports.at(-1)!.reason, "failed");
  assert.ok(services.at(-1)!.killed() >= 1);

  await sessionTunnel.start(serve, "test:alice");
  allowed = false;
  await until(() => reports.at(-1)?.event === "stopped" ? reports.at(-1) : undefined, "the recheck's report");
  assert.equal(reports.at(-1)!.reason, "revoked");
  allowed = true;

  await sessionTunnel.start(serve, "test:alice");
  await sessionTunnel.stop("session-stop", "test:alice");
  assert.equal(reports.at(-1)!.reason, "session-stop");
  await sessionTunnel.start(serve, "test:alice");
  await sessionTunnel.close();
  assert.equal(reports.at(-1)!.reason, "closed");
  await assert.rejects(sessionTunnel.start(serve, "test:alice"), /closing/);
  const stops = reports.filter(report => report.event === "stopped").map(report => report.url);
  assert.equal(new Set(stops).size, stops.length);
  assert.equal(reports.filter(report => report.event === "started").length, stops.length);
});

test("a stop or a close while a start waits for the one it replaces to go offline cancels the start: nothing new goes online", async () => {
  const reports: Omit<SessionTunnelReport, "sessionId">[] = [];
  let services = 0;
  let opened = 0;
  const release = Promise.withResolvers<void>();
  let held = true;
  const sessionTunnel = new SessionTunnel({
    startService: async (_serve, onOutput) => {
      services++;
      const service = fakeProcess();
      const process = await service.start(onOutput);
      setTimeout(() => service.print(`${SERVICE_MARK}{"kind":"ready","port":4173}\n`), 5);
      return process;
    },
    openTunnel: async () => {
      opened++;
      const closed = Promise.withResolvers<void>();
      const hold = held;
      held = false;
      return { url: `https://held-${opened}.trycloudflare.com`, link: `https://held-${opened}.trycloudflare.com`, access: "public" as const, connected: () => true, closed: closed.promise,
        close: async () => { if (hold) await release.promise; closed.resolve(); } };
    },
    lifetimeMs: async () => 60_000,
    report: async report => { reports.push(report); },
    recheck: async () => {},
  });
  const serve = { program: "node", args: ["server.js"], port: 4173 };
  await sessionTunnel.start(serve, "test:alice");
  const replacement = sessionTunnel.start(serve, "test:bob");
  await until(() => reports.some(report => report.event === "stopped") || opened === 1 ? true : undefined, "the replacement to wait");
  await delay(20);
  const stopping = sessionTunnel.stop("stop", "test:carol");
  release.resolve();
  assert.deepEqual(await stopping, { stopped: true, url: "https://held-1.trycloudflare.com" });
  await assert.rejects(replacement, /The start was stopped\. Nothing is online/);
  assert.equal(sessionTunnel.view(), undefined);
  assert.deepEqual([services, opened], [1, 1], "the replacement never started its server or tunnel");
  assert.deepEqual(reports.map(report => report.event), ["started", "stopped"]);

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(sessionTunnel.start(serve, "test:alice", aborted.signal), /The start was stopped/);
  const late = sessionTunnel.start(serve, "test:alice");
  const closing = sessionTunnel.close();
  await assert.rejects(late, /stopped|closing/);
  await closing;
  assert.equal(sessionTunnel.view(), undefined);
  assert.equal(opened, 1);
});

test("the connector reaches the socket the service bound, never what the sandbox puts in its place", async t => {
  const root = await directory(t, "pinned-socket");
  const shared = shortSocket(join(root, "shared"));
  await mkdir(shared);
  const listen = async (path: string, name: string) => {
    const server = createServer((_request, response) => response.end(name));
    await new Promise<void>(resolve => server.listen(path, resolve));
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  };
  const get = (socketPath: string) => new Promise<string>((resolve, reject) => {
    const request = httpRequest({ socketPath, path: "/" }, response => { let body = ""; response.on("data", chunk => { body += chunk; }); response.on("end", () => resolve(body)); });
    request.on("error", reject);
    request.end();
  });
  assert.throws(() => pinServiceSocket(shared), /isn't there/);
  const host = shortSocket(join(root, "host.sock"));
  await listen(host, "the host's own service");
  await symlink(resolve(host), join(shared, "http.sock"));
  assert.throws(() => pinServiceSocket(shared), /replaced with something else/);
  await rm(join(shared, "http.sock"));
  await listen(join(shared, "http.sock"), "the session's server");
  const pinned = pinServiceSocket(shared);
  assert.equal(pinned, join(`${shared}.connector`, "http.sock"));
  assert.equal(await get(pinned), "the session's server");
  await rm(join(shared, "http.sock"));
  await symlink(resolve(host), join(shared, "http.sock"));
  assert.equal(await get(join(shared, "http.sock")), "the host's own service", "what a connector following the path would have reached");
  assert.equal(await get(pinned), "the session's server");
});

test("a server that never answers, or a tunnel that never opens, leaves nothing online and says why", async () => {
  const reports: Omit<SessionTunnelReport, "sessionId">[] = [];
  let process: ReturnType<typeof fakeProcess> | undefined;
  let tunnelFails = false;
  const sessionTunnel = new SessionTunnel({
    startService: async (_serve, onOutput) => {
      process = fakeProcess();
      const started = await process.start(onOutput);
      setTimeout(() => {
        if (tunnelFails) process!.print(`${SERVICE_MARK}{"kind":"ready","port":3000}\n`);
        else { process!.print(`Cannot find module 'server.js'\n${SERVICE_MARK}{"kind":"error","message":"node exited (1) before port 3000 answered"}\n`); process!.exit(1); }
      }, 5);
      return started;
    },
    openTunnel: async () => { throw new Error(NO_ADDRESS); },
    lifetimeMs: async () => 60_000,
    report: async report => { reports.push(report); },
    recheck: async () => {},
  });
  await assert.rejects(sessionTunnel.start({ program: "node", args: ["server.js"], port: 3000 }, "test:alice"),
    /node exited \(1\) before port 3000 answered\. Nothing is online\.\nThe server's last output:\nCannot find module 'server.js'/);
  tunnelFails = true;
  await assert.rejects(sessionTunnel.start({ program: "node", args: ["server.js"], port: 3000 }, "test:alice"), /couldn't get an address from Cloudflare.*Nothing is online; the server was stopped/s);
  assert.ok(process!.killed() >= 1);
  assert.deepEqual(reports, [], "nothing went online, so nothing is reported");
  assert.equal(sessionTunnel.view(), undefined);
});

test("the service's driver relays its Unix socket to the declared port only, prints the program's output, and ends with it", { skip: !python && "python3 is not installed" }, async t => {
  const root = await directory(t, "service-driver");
  const driver = join(root, "pikibun-service");
  await writeFile(driver, SERVICE_DRIVER, { mode: 0o755 });
  await writeFile(join(root, "server.js"), `require("node:http").createServer((q, s) => { console.log("GET " + q.url); s.end("hello from " + q.headers.host); })
    .listen(Number(process.argv[2]), "127.0.0.1", () => console.log("listening"));`);
  const port = await new Promise<number>(resolve => { const probe = createServer(); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); }); });
  const socket = shortSocket(join(root, "s.sock"));
  const child = spawn(python, ["-I", driver, "--socket", socket, "--node-bin", join(process.execPath, ".."),
    JSON.stringify({ program: "node", args: ["server.js", String(port)], directory: root, port, timeout_seconds: 20 })], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { child.kill("SIGKILL"); });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  await until(() => output.includes(`${SERVICE_MARK}{"port": ${port}, "kind": "ready"}`) ? true : undefined, "the driver to be ready");
  assert.ok(existsSync(socket));
  const answer = await new Promise<string>((resolve, reject) => {
    const request = httpRequest({ socketPath: socket, path: "/hello", headers: { host: "x.trycloudflare.com" } }, response => {
      let body = "";
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve(body));
    });
    request.on("error", reject);
    request.end();
  });
  assert.equal(answer, "hello from x.trycloudflare.com");
  await until(() => output.includes("GET /hello") ? true : undefined, "the program's output");
  assert.match(output, /^listening$/m);
  child.kill("SIGTERM");
  const code = await new Promise<number | null>(resolve => child.once("close", resolve));
  assert.equal(code, 0);
  assert.match(output, /"kind": "exited"/);
});

test("the service's driver says when the port never answers, and leaves nothing running", { skip: !python && "python3 is not installed" }, async t => {
  const root = await directory(t, "service-silent");
  const driver = join(root, "pikibun-service");
  await writeFile(driver, SERVICE_DRIVER, { mode: 0o755 });
  const run = (serve: unknown) => new Promise<{ code: number | null; output: string }>(resolve => {
    const child = spawn(python, ["-I", driver, "--socket", shortSocket(join(root, "s.sock")), JSON.stringify(serve)], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    child.once("close", code => resolve({ code, output }));
  });
  const silent = await run({ program: "python3", args: ["-c", "import time; print('busy', flush=True); time.sleep(30)"], directory: root, port: 9, timeout_seconds: 1 });
  assert.equal(silent.code, 1);
  assert.match(silent.output, /port 9 did not answer within 1 seconds of python3 starting/);
  assert.match(silent.output, /^busy$/m);
  const refused = await run({ program: "bash", args: ["-c", "true"], port: 9 });
  assert.equal(refused.code, 2);
  assert.match(refused.output, /serve runs one of node, npm/);
  const exited = await run({ program: "python3", args: ["-c", "print('bye')"], directory: root, port: 9 });
  assert.equal(exited.code, 1);
  assert.match(exited.output, /python3 exited \(0\) before port 9 answered/);
});

test("on the host, the service's driver refuses a port another program has, and its server ends with the runner that started it, even one killed outright",
  { skip: (process.platform === "win32" && "Windows hosts serve nothing") || (!python && "python3 is not installed"), timeout: 60_000 }, async t => {
  const root = await directory(t, "service-host");
  const driver = join(root, "pikibun-service");
  await writeFile(driver, SERVICE_DRIVER, { mode: 0o755 });
  await writeFile(join(root, "server.js"), `require("node:http").createServer((q, s) => s.end("up")).listen(Number(process.argv[2]), "127.0.0.1", () => console.log("listening"));`);
  const free = () => new Promise<number>(resolve => { const probe = createServer(); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); }); });
  const answers = (port: number) => fetch(`http://127.0.0.1:${port}/`).then(response => response.text(), () => undefined);
  const start = (port: number) => {
    const child = spawn(python, ["-I", driver, "--host", "--desktop", join(root, "no-desktop"), "--socket", shortSocket(join(root, `${port}.sock`)), "--node-bin", join(process.execPath, ".."),
      JSON.stringify({ program: "node", args: ["server.js", String(port)], directory: root, port, timeout_seconds: 20 })], { stdio: ["pipe", "pipe", "pipe"], detached: true });
    t.after(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { } });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    const closed = new Promise<number | null>(resolve => child.once("close", resolve));
    return { child, closed, output: () => output };
  };

  const taken: Server = createServer((_, response) => response.end());
  await new Promise<void>(resolve => taken.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => taken.close(() => resolve())));
  const busy = (taken.address() as { port: number }).port;
  const refused = start(busy);
  assert.equal(await refused.closed, 1);
  assert.match(refused.output(), new RegExp(`port ${busy} already answers on this host before node starts: another program listens there, perhaps another session's server, so serve on a free port`));
  assert.doesNotMatch(refused.output(), /listening/, "the server never started");

  const port = await free();
  const ended = start(port);
  await until(() => ended.output().includes('"kind": "ready"') || undefined, "the server to be ready");
  assert.equal(await answers(port), "up");
  ended.child.stdin.end();
  assert.equal(await ended.closed, 0, "the runner went away, so the server stops");
  assert.equal(await answers(port), undefined);

  const again = await free();
  const killed = start(again);
  await until(() => killed.output().includes('"kind": "ready"') || undefined, "the server to be ready");
  process.kill(-killed.child.pid!, "SIGKILL");
  await killed.closed;
  let gone = false;
  for (let attempt = 0; attempt < 100 && !gone; attempt++) {
    gone = (await answers(again)) === undefined;
    if (!gone) await delay(100);
  }
  assert.ok(gone, "the server stops with its driver");
});

test("the connector's quick tunnel runs cloudflared on the host, pointed at a loopback port it forwards to the service's socket, with nothing of its environment", async t => {
  const root = await directory(t, "quick-tunnel");
  const executable = await fakeCloudflared(root);
  const socket = shortSocket(join(root, "http.sock"));
  const service: Server = createServer((request, response) => response.end(`served ${request.url}`));
  await new Promise<void>(resolve => service.listen(socket, resolve));
  t.after(() => new Promise<void>(resolve => service.close(() => resolve())));
  process.env.PIKIBUN_TUNNEL_TEST_SECRET = "never-for-cloudflared";
  t.after(() => { delete process.env.PIKIBUN_TUNNEL_TEST_SECRET; });
  const lines: string[] = [];
  const tunnels = new HostTunnels({ cloudflared: () => ({ executable }), directory: join(root, "state"), log: line => lines.push(line), connectMs: 5000 });
  const tunnel = await tunnels.open(socket, undefined, "public");
  assert.equal(tunnel.url, "https://fake-quick-tunnel.trycloudflare.com", "the address, never api.trycloudflare.com from its errors");
  assert.equal(tunnel.link, tunnel.url, "a public tunnel's link is its address");
  await until(() => tunnel.connected() || undefined, "the edge connection");
  const edge = Number(await until(() => lines.map(line => /^FAKE_EDGE=(\d+)$/.exec(line)?.[1]).find(Boolean), "the fake edge"));
  const response = await fetch(`http://127.0.0.1:${edge}/page?x=1`);
  assert.equal(await response.text(), "served /page?x=1");
  const call = JSON.parse((await readFile(join(root, "calls.jsonl"), "utf8")).trim().split("\n").at(-1)!) as { args: string[]; env: Record<string, string>; cwd: string };
  const url = call.args[call.args.indexOf("--url") + 1]!;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.deepEqual(call.args.slice(0, 4), ["tunnel", "--no-autoupdate", "--config", join(root, "state", "config.yml")]);
  assert.equal(await readFile(join(root, "state", "config.yml"), "utf8"), "{}\n", "no host configuration applies");
  assert.equal(call.env.PIKIBUN_TUNNEL_TEST_SECRET, undefined, "nothing of the connector's environment");
  assert.equal(call.env.HOME, join(root, "state", "home"));
  assert.equal(await (await fetch(`${url}/other`)).text(), "served /other");
  await tunnel.close();
  await tunnel.closed;
  assert.equal(tunnel.connected(), false);
  await assert.rejects(fetch(`http://127.0.0.1:${edge}/`), "cloudflared ended");
  await assert.rejects(fetch(`${url}/`), "and so did the forwarding");
});

test("by default a quick tunnel opens only through its link: the secret becomes a cookie the server never sees, and anyone without it gets 401, WebSockets too", async t => {
  const root = await directory(t, "gated-tunnel");
  const executable = await fakeCloudflared(root);
  const socket = shortSocket(join(root, "http.sock"));
  const service: Server = createServer((request, response) => response.end(`served ${request.url} cookie=${request.headers.cookie ?? ""}`));
  service.on("upgrade", (request, upgraded) => {
    upgraded.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Seen-Cookie: ${request.headers.cookie ?? ""}\r\n\r\n`);
  });
  await new Promise<void>(resolve => service.listen(socket, resolve));
  t.after(() => new Promise<void>(resolve => service.close(() => resolve())));
  const lines: string[] = [];
  const tunnels = new HostTunnels({ cloudflared: () => ({ executable }), directory: join(root, "state"), log: line => lines.push(line), connectMs: 5000 });
  const tunnel = await tunnels.open(socket);
  t.after(() => tunnel.close());
  assert.equal(tunnel.access, "link");
  assert.equal(tunnel.url, "https://fake-quick-tunnel.trycloudflare.com", "the address Pikibun reports and audits carries no secret");
  const token = /^https:\/\/fake-quick-tunnel\.trycloudflare\.com\/\?pikibun_tunnel=([A-Za-z0-9_-]{32})$/.exec(tunnel.link)?.[1];
  assert.ok(token, tunnel.link);
  const edge = Number(await until(() => lines.map(line => /^FAKE_EDGE=(\d+)$/.exec(line)?.[1]).find(Boolean), "the fake edge"));
  const at = (path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${edge}${path}`, { headers, redirect: "manual" });
  const bare = await at("/page");
  assert.equal(bare.status, 401);
  assert.match(await bare.text(), /private: open it with the link/);
  assert.equal((await at("/?pikibun_tunnel=not-the-secret")).status, 401);
  assert.equal((await at("/page", { Cookie: "pikibun_tunnel=not-the-secret" })).status, 401);
  const opened = await at(`/?pikibun_tunnel=${token}&tab=2`);
  assert.equal(opened.status, 303);
  assert.equal(opened.headers.get("location"), "/?tab=2", "the secret leaves the address, the rest of it stays");
  assert.deepEqual(opened.headers.getSetCookie(), [`pikibun_tunnel=${token}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`],
    "a top-level visit gets the Lax cookie alone, which cross-site requests don't carry");
  const page = await at("/page?x=1", { Cookie: `theme=dark; pikibun_tunnel=${token}` });
  assert.equal(page.status, 200);
  assert.equal(await page.text(), "served /page?x=1 cookie=theme=dark", "the server gets its own cookies, never the tunnel's secret");
  const inFrame = await at(`/?pikibun_tunnel=${token}`, { "Sec-Fetch-Dest": "iframe" });
  assert.equal(inFrame.status, 303);
  assert.deepEqual(inFrame.headers.getSetCookie(), [`pikibun_tunnel=${token}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`,
    `pikibun_tunnel_frame=${token}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=None; Partitioned`],
    "opened in a frame, the link also sets a partitioned cookie, kept only under the page that framed it");
  const framedPage = await at("/page", { Cookie: `pikibun_tunnel_frame=${token}; theme=dark`, "Sec-Fetch-Dest": "iframe" });
  assert.equal(framedPage.status, 200);
  assert.equal(await framedPage.text(), "served /page cookie=theme=dark", "the frame's cookie admits, and is taken out too");
  assert.equal((await at("/page", { Cookie: "pikibun_tunnel_frame=not-the-secret" })).status, 401);
  const refusedInFrame = await at("/page", { "Sec-Fetch-Dest": "iframe" });
  assert.equal(refusedInFrame.status, 401);
  assert.match(await refusedInFrame.text(), /open it in a tab of its own/, "a browser that kept no cookie in the frame is told to open the app in a tab");
  const call = JSON.parse((await readFile(join(root, "calls.jsonl"), "utf8")).trim().split("\n").at(-1)!) as { args: string[] };
  const forward = new URL(call.args[call.args.indexOf("--url") + 1]!);
  const upgrade = async (cookie: string) => {
    const { connect } = await import("node:net");
    const client = connect(Number(forward.port), "127.0.0.1");
    let answer = "";
    client.on("data", chunk => { answer += chunk; });
    client.write(`GET /socket HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${cookie ? `Cookie: ${cookie}\r\n` : ""}\r\n`);
    await new Promise(resolve => client.once("close", resolve));
    return answer;
  };
  assert.match(await upgrade(""), /^HTTP\/1\.1 401/);
  const upgraded = await upgrade(`a=1; pikibun_tunnel=${token}`);
  assert.match(upgraded, /^HTTP\/1\.1 101/);
  assert.match(upgraded, /X-Seen-Cookie: a=1\r\n/);
  const framedUpgrade = await upgrade(`pikibun_tunnel_frame=${token}; b=2`);
  assert.match(framedUpgrade, /^HTTP\/1\.1 101/, "a WebSocket opened in the frame gets in with the frame's cookie");
  assert.match(framedUpgrade, /X-Seen-Cookie: b=2\r\n/);
  const linked = async (path: string) => {
    const { connect } = await import("node:net");
    const client = connect(Number(forward.port), "127.0.0.1");
    let answer = "";
    client.on("data", chunk => { answer += chunk; });
    client.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
    await new Promise(resolve => client.once("close", resolve));
    return answer;
  };
  assert.match(await linked(`/socket?pikibun_tunnel=${token}`), /^HTTP\/1\.1 101/, "a WebSocket client given the link gets in too");
  assert.match(await linked("/socket?pikibun_tunnel=not-the-secret"), /^HTTP\/1\.1 401/);
  const sideways = await fetch(`http://127.0.0.1:${forward.port}/\\evil.example/?pikibun_tunnel=${token}`, { redirect: "manual" });
  assert.equal(sideways.status, 303);
  assert.equal(sideways.headers.get("location"), "/evil.example/", "the redirect stays on the tunnel's own address");
});

test("a cloudflared that gives no address is ended, and the call says what the host needs, not the host's errors", async t => {
  const root = await directory(t, "quick-tunnel-fails");
  const exits = await fakeCloudflared(join(root), "exit");
  const lines: string[] = [];
  const tunnels = new HostTunnels({ cloudflared: () => ({ executable: exits }), directory: join(root, "state"), log: line => lines.push(line), addressMs: 5000 });
  await assert.rejects(tunnels.open(shortSocket(join(root, "none.sock"))), error => error instanceof Error && error.message === NO_ADDRESS);
  assert.ok(lines.some(line => line.includes("api.trycloudflare.com")), "its errors go to the connector's log");
  const silentRoot = join(root, "silent");
  await mkdir(silentRoot);
  const silent = await fakeCloudflared(silentRoot, "silent");
  const slow = new HostTunnels({ cloudflared: () => ({ executable: silent }), directory: join(root, "state2"), addressMs: 300 });
  await assert.rejects(slow.open(shortSocket(join(root, "none.sock"))), error => error instanceof Error && error.message === NO_ADDRESS);
  assert.deepEqual(await (await import("node:fs/promises")).readdir(join(root, "state2", "processes")), []);
  const none = new HostTunnels({ cloudflared: () => undefined, directory: join(root, "state3") });
  assert.equal(none.available, false);
  await assert.rejects(none.open("x.sock"), /no cloudflared/);
});

test("a host's cloudflared stands as its owner chose: found, at a path, downloaded and checked against its release's SHA-256, or off", async t => {
  const root = await directory(t, "cloudflared-source");
  const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from("not really a program")]);
  const installed = join(root, "bin", "cloudflared");
  await mkdir(join(root, "bin"));
  await writeFile(installed, elf, { mode: 0o755 });
  const script = join(root, "bin", "wrapper");
  await writeFile(script, "#!/bin/sh\nexec cloudflared \"$@\"\n", { mode: 0o755 });
  const base = { root: join(root, "downloads"), supported: true, platform: "linux" as const, arch: "x64" };
  const found = new HostTunnelSource({ ...base, detect: () => ({ executable: installed }) });
  assert.deepEqual(await found.apply({ source: "auto" }), { source: "auto", state: "ready", executable: installed, downloadable: true });
  assert.equal(found.current()?.executable, installed);
  assert.equal((await found.apply({ source: "path", path: script })).state, "missing");
  assert.match(found.status().error!, /isn't a program but a script/);
  assert.equal(found.current(), undefined);
  assert.equal((await found.apply({ source: "path", path: installed })).state, "ready");
  assert.deepEqual(await found.apply({ source: "off" }), { source: "off", state: "off", downloadable: true });
  assert.equal(found.current(), undefined, "off refuses tunnels on the host");
  const missing = new HostTunnelSource({ ...base, detect: () => undefined });
  assert.match((await missing.apply({ source: "auto" })).error!, /No cloudflared found on this host/);
  const elsewhere = new HostTunnelSource({ ...base, supported: false, detect: () => ({ executable: installed }) });
  assert.equal((await elsewhere.apply({ source: "auto" })).state, "unsupported");
  assert.equal(elsewhere.current(), undefined);
  assert.equal(cloudflaredAsset("linux", "x64"), "cloudflared-linux-amd64");
  assert.equal(cloudflaredAsset("darwin", "arm64"), undefined);
  assert.equal(new HostTunnelSource({ ...base, arch: "riscv64" }).downloadable, false);

  const asset = "cloudflared-linux-amd64";
  let body = elf;
  let sha = createHash("sha256").update(elf).digest("hex");
  const fetched: string[] = [];
  const fakeFetch = (async (url: string) => {
    fetched.push(String(url));
    if (String(url).startsWith("https://api.github.com/")) {
      return Response.json({ tag_name: "2026.1.0", body: `## SHA256 Checksums:\n\`\`\`\ncloudflared-darwin-amd64.tgz: ${"0".repeat(64)}\n${asset}: ${sha}\n\`\`\``,
        assets: [{ name: asset, browser_download_url: `https://github.com/cloudflare/cloudflared/releases/download/2026.1.0/${asset}` }] });
    }
    return new Response(body, { status: 200 });
  }) as unknown as typeof fetch;
  assert.deepEqual(await latestCloudflared(asset, { fetch: fakeFetch }), { version: "2026.1.0", asset, url: `https://github.com/cloudflare/cloudflared/releases/download/2026.1.0/${asset}`, sha256: sha });
  let now = 0;
  const download = new HostTunnelSource({ ...base, fetch: fakeFetch, now: () => now, detect: () => undefined });
  assert.equal((await download.apply({ source: "download" })).state, "downloading");
  await download.settled();
  assert.deepEqual(download.status(), { source: "download", state: "ready", executable: join(base.root, "2026.1.0", "cloudflared"), version: "2026.1.0", downloadable: true });
  assert.deepEqual((await downloadedCloudflareds(base.root)).map(item => item.version), ["2026.1.0"]);
  await rm(base.root, { recursive: true, force: true });
  body = Buffer.concat([elf, Buffer.from("tampered")]);
  const tampered = new HostTunnelSource({ ...base, fetch: fakeFetch, now: () => now, detect: () => undefined });
  await tampered.apply({ source: "download" });
  await tampered.settled();
  assert.equal(tampered.status().state, "failed");
  assert.match(tampered.status().error!, /doesn't match its release's SHA-256/);
  assert.equal(tampered.current(), undefined);
  sha = "";
  await assert.rejects(latestCloudflared(asset, { fetch: fakeFetch }), /lists no SHA-256/);
  now += 11 * 60_000;
  assert.ok(fetched.every(url => url.startsWith("https://api.github.com/repos/cloudflare/cloudflared/") || url.startsWith("https://github.com/cloudflare/cloudflared/releases/download/")));
});

test("a connector that stopped without ending its cloudflareds ends those it recorded as it starts again", { skip: process.platform !== "linux" && "reaping reads /proc" }, async t => {
  const root = await directory(t, "tunnel-reap");
  const executable = await fakeCloudflared(root, "silent");
  const left = spawn(executable, ["tunnel", "--url", "http://127.0.0.1:1"], { stdio: "ignore" });
  t.after(() => { left.kill("SIGKILL"); });
  await until(() => existsSync(join(root, "calls.jsonl")) || undefined, "the stray cloudflared");
  await mkdir(join(root, "state", "processes"), { recursive: true });
  const { readlinkSync } = await import("node:fs");
  await writeFile(join(root, "state", "processes", String(left.pid)), readlinkSync(`/proc/${left.pid}/exe`));
  await writeFile(join(root, "state", "processes", "999999"), "/nowhere/cloudflared");
  await chmod(join(root, "state", "processes"), 0o700);
  const exited = new Promise(resolve => left.once("exit", resolve));
  new HostTunnels({ cloudflared: () => ({ executable }), directory: join(root, "state") });
  await exited;
  assert.deepEqual(await (await import("node:fs/promises")).readdir(join(root, "state", "processes")), []);
});
