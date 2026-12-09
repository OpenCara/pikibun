import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { HostMesh } from "../../apps/runner/src/mesh/host.js";
import { RunnerRuntime } from "../../apps/runner/src/mesh/runtime.js";
import { runnerModels } from "../../apps/runner/src/provider.js";
import { invitedRoles, type MeshModel } from "../../packages/shared/src/mesh.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const fauxModel: MeshModel = { provider: "faux", modelId: "faux-1", name: "Deterministic test provider" };
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".wasm": "application/wasm", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".css": "text/css; charset=utf-8", ".ttf": "font/ttf", ".woff2": "font/woff2",
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = createSocket();
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const { port } = socket.address() as { port: number };
      socket.close(() => resolve(port));
    });
  });
}

async function localRelay(work: string, binary: string, stop: (() => void | Promise<void>)[]): Promise<string> {
  const port = await freePort();
  const config = join(work, "relay.toml");
  await writeFile(config, `http_bind_addr = "127.0.0.1:${port}"\nenable_metrics = false\nenable_quic_addr_discovery = false\n`);
  const relay: ChildProcess = spawn(binary, ["--dev", "--config-path", config], { stdio: ["ignore", "ignore", "pipe"] });
  stop.push(() => { relay.kill(); });
  let output = "";
  relay.stderr!.on("data", chunk => { output = `${output}${chunk}`.slice(-4000); });
  const failed = new Promise<never>((_resolve, reject) => {
    relay.once("error", error => reject(new Error(`iroh's relay couldn't be started (${error.message}): cargo install iroh-relay --version 1.6.0 --features server --locked, or name its binary with --iroh-relay`)));
    relay.once("exit", code => reject(new Error(`iroh's relay ended (${code}):\n${output}`)));
  });
  failed.catch(() => {});
  const address = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt++) {
    const up = await Promise.race([fetch(address).then(() => true, () => false), failed]);
    if (up) return address;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`iroh's relay didn't answer at ${address}:\n${output}`);
}

export function standPolicy(relays: readonly string[]): string {
  const reached = relays.flatMap(relay => { const { protocol, host } = new URL(relay); return [`${protocol}//${host}`, `${protocol === "https:" ? "wss:" : "ws:"}//${host}`]; });
  return [
    "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:", "font-src 'self' data:", "media-src 'self' blob:",
    `connect-src 'self' blob: data: ${reached.join(" ")}`, "worker-src 'self' blob:", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'", "form-action 'self'",
  ].join("; ");
}

export interface Stand {
  origin: string;
  relay: string;
  host: HostMesh;
  workspace: string;
  close(): Promise<void>;
}

export async function startStand(options: { site: string; port?: number; relayBinary?: string; policy?: boolean }): Promise<Stand> {
  const stop: (() => void | Promise<void>)[] = [];
  const close = async () => { for (const end of stop.reverse()) await Promise.resolve(end()).catch(() => undefined); };
  try {
    const work = await mkdtemp(join(tmpdir(), "pikibun-web-stand-"));
    stop.push(() => rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
    const relay = await localRelay(work, options.relayBinary || process.env.IROH_RELAY || "iroh-relay", stop);
    const directory = join(work, "host");
    await mkdir(directory, { mode: 0o700 });
    const host = await HostMesh.start(directory, {
      relays: [relay], name: "Stand host", bind: "127.0.0.1:0", syncMs: 3_600_000,
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, unsandboxed: true },
      }, authority),
    });
    stop.push(() => host.close());
    await host.logs.set("name", "Ada");
    const workspace = await host.logs.foundWorkspace("Analytical Engine");
    await host.sessions.share(workspace, true);
    for (let attempt = 0; attempt < 200 && !host.address().relay; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    if (!host.address().relay) throw new Error("The host never reached its relay");
    const site = normalize(options.site);
    const policy = standPolicy([relay]);

    const server = createServer((request, response) => {
      void (async () => {
        const url = new URL(request.url ?? "/", "http://stand");
        const json = (body: unknown) => { response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }); response.end(JSON.stringify(body)); };
        if (url.pathname === "/mesh.json") return json({ relays: [relay] });
        if (url.pathname === "/stand/enrol") return json({ code: await host.logs.enrolCode(url.searchParams.get("enrols") === "device" ? "device" : "browser") });
        if (url.pathname === "/stand/invite") {
          const role = invitedRoles.find(item => item === url.searchParams.get("role")) ?? "member";
          return json({ code: await host.logs.inviteCode(workspace, role) });
        }
        if (url.pathname === "/stand/state") {
          const me = await host.logs.me();
          return json({ person: me.person, workspace, devices: me.state.devices.map(device => ({ kind: device.kind, name: device.name })), members: await host.logs.members(workspace), hosted: await host.sessions.hosted(workspace) });
        }
        const file = normalize(join(site, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname)));
        if (file !== site && !file.startsWith(`${site}${sep}`)) { response.writeHead(403).end(); return; }
        try {
          const body = await readFile(file);
          response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream", "cache-control": "no-store", ...(options.policy ? { "content-security-policy": policy } : {}) });
          response.end(body);
        } catch {
          response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
        }
      })().catch(error => { response.writeHead(500, { "content-type": "text/plain" }).end(String(error)); });
    });
    stop.push(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
    const port = options.port ?? await freePort();
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
    return { origin: `http://127.0.0.1:${port}`, relay, host, workspace, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { port: { type: "string", default: "4610" }, site: { type: "string", default: join(root, "dist", "client") }, "iroh-relay": { type: "string" }, policy: { type: "boolean", default: false } } });
  const stand = await startStand({ site: values.site!, port: Number(values.port), ...(values["iroh-relay"] ? { relayBinary: values["iroh-relay"] } : {}), policy: values.policy === true });
  const ending = async () => {
    await stand.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void ending());
  process.once("SIGTERM", () => void ending());
  console.log(`The web build is served at ${stand.origin}/ with a host (${stand.host.device.slice(0, 8)}) behind iroh's relay at ${stand.relay}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
