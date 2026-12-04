import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { parseArgs } from "node:util";
import { CONSOLE_PATH, consolePage } from "../../../packages/shared/src/mesh-console-page.js";
import { MeshError } from "../../../packages/shared/src/mesh-endpoint.js";
import { askHost, type MeshCommand } from "./mesh/control.js";
import { meshDirectory } from "./mesh/host.js";
import { runningHost, stateDirectory } from "./mesh-cli.js";
import { ConnectorSetupError } from "./protocol.js";

const HELP = `Usage: pikibun console [options]

The mesh's console, for this host's person, on this computer: every workspace you are
in, each a network named by its ID, with its members, their devices and which hosts
answer. Where you are an owner or an admin, it invites people, answers requests to
join, changes roles, and turns devices off in a network or deletes them from it. It
signs with this host's key, and every host judges what it signs.

It runs beside the host ("pikibun connect", or the app's host) and listens on
127.0.0.1 only. Open the address it prints, which carries a token made for this run.

Options:
  --state-dir PATH   The host's private state (default ~/.local/share/pikibun/connector)
  --port PORT        The port to listen on (default: any free one)
  --help             Show this help
`;

const BODY_LIMIT = 16 * 1024;
const SECURITY = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
} as const;

export interface ConsoleServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

export interface ConsoleServerOptions {
  port?: number;
  token?: string;
  ask?: (command: MeshCommand) => Promise<unknown>;
}

function same(given: string, expected: string): boolean {
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > BODY_LIMIT) throw new MeshError(413, "That request is too large");
    chunks.push(chunk as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new MeshError(400, "Send JSON"); }
}

export async function startConsole(directory: string, options: ConsoleServerOptions = {}): Promise<ConsoleServer> {
  const ask = options.ask ?? ((command: MeshCommand) => askHost(meshDirectory(directory), command, 120_000));
  const token = options.token ?? randomBytes(24).toString("base64url");
  const page = consolePage("host");
  let port = 0;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const send = (status: number, body: string, type: string, extra: Record<string, string> = {}) => {
      if (!response.headersSent) response.writeHead(status, { ...SECURITY, "Content-Type": type, ...extra });
      response.end(body);
    };
    const json = (status: number, value: unknown) => send(status, JSON.stringify(value), "application/json; charset=utf-8");
    response.on("error", () => {});
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(request.headers.host ?? "")) return send(421, "This console answers on 127.0.0.1 only\n", "text/plain; charset=utf-8");
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
    const path = url.pathname;
    if (request.method === "GET" && (path === "/" || path === `${CONSOLE_PATH}/`)) return send(302, "", "text/plain", { Location: CONSOLE_PATH });
    if (request.method === "GET" && path === CONSOLE_PATH) return send(200, page.html, "text/html; charset=utf-8");
    if (request.method === "GET" && path === `${CONSOLE_PATH}/console.js`) return send(200, page.js, "text/javascript; charset=utf-8");
    if (request.method === "GET" && path === `${CONSOLE_PATH}/console.css`) return send(200, page.css, "text/css; charset=utf-8");
    if (!path.startsWith("/api/")) return send(404, "Not found\n", "text/plain; charset=utf-8");
    if (!same(request.headers.authorization ?? "", `Bearer ${token}`)) return json(401, { error: "Open the address pikibun console printed: it carries this run's token" });
    const origin = request.headers.origin;
    if (request.method !== "GET" && origin !== undefined && !hosts.some(host => origin === `http://${host}`)) return json(403, { error: "That page isn't this console's" });
    void (async () => {
      try {
        if (request.method === "GET" && path === "/api/console") return json(200, await ask({ type: "console" }));
        if (request.method === "POST" && path === "/api/console/sync") return json(200, await ask({ type: "console", refresh: true }));
        if (request.method === "POST" && path === "/api/console/act") {
          const body = await readBody(request);
          return json(200, await ask({ type: "console", action: body as never }));
        }
        return json(404, { error: "Not found" });
      } catch (error) {
        if (error instanceof MeshError) return json(error.status >= 400 && error.status < 600 ? error.status : 502, { error: error.message });
        return json(500, { error: "The console couldn't do that" });
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}${CONSOLE_PATH}#token=${token}`, port,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

export async function consoleMain(args: string[], write: (text: string) => void = text => { process.stdout.write(text); }, signal?: AbortSignal): Promise<void> {
  const parsed = parseArgs({ args, strict: true, allowPositionals: false, options: { help: { type: "boolean" }, "state-dir": { type: "string" }, port: { type: "string" } } });
  if (parsed.values.help) { write(HELP); return; }
  const given = parsed.values.port;
  const port = given === undefined ? 0 : /^\d{1,5}$/.test(given) && Number(given) >= 1 && Number(given) <= 65535 ? Number(given) : -1;
  if (port < 0) throw new ConnectorSetupError("--port is a number from 1 to 65535.");
  const directory = stateDirectory(parsed.values["state-dir"]);
  if (!await runningHost(directory)) throw new ConnectorSetupError("The console runs beside this host, which isn't running: start it with \"pikibun connect\" (or the app's host), then run pikibun console again.");
  let started: ConsoleServer;
  try { started = await startConsole(directory, { port }); }
  catch (error) { throw new ConnectorSetupError(`The console couldn't listen on 127.0.0.1${port ? `:${port}` : ""}: ${error instanceof Error ? error.message : String(error)}.`); }
  write(`The console of this host's person is at\n\n  ${started.url}\n\nOpen it in a browser on this computer. Anyone who has this address acts as you there: keep it to yourself. Stop it with Ctrl-C.\n`);
  await new Promise<void>(resolve => {
    const stop = () => resolve();
    if (signal) signal.addEventListener("abort", stop, { once: true });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  await started.close();
}
