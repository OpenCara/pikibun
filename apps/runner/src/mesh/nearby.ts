import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import {
  findNearby, loopbackIp, NEARBY_LOCAL_PATH, NEARBY_PATH, NEARBY_PORT, NEARBY_PORTS, nearbyHostAllowed, nearbySweep, privateAddress, tailscalePeers,
  type NearbyAnswer, type NearbyHost, type NearbyLocal,
} from "../../../../packages/shared/src/mesh-nearby.js";
import type { LogLine } from "../failure-log.js";
import { programOnPath } from "../program-path.js";

export const MESH_DISCOVERY_ENV = "PIKIBUN_MESH_DISCOVERY";
const TAILSCALE_TIMEOUT_MS = 3_000;
const TAILSCALE_BYTES = 4 * 1024 * 1024;
const TAILSCALE_APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

export interface NearbyServing {
  readonly port: number;
  close(): Promise<void>;
}

export interface NearbyServeOptions {
  port?: number;
  ports?: number;
  host?: string;
  log?: LogLine;
}

export function meshDiscovery(env: string | undefined = process.env[MESH_DISCOVERY_ENV]): boolean {
  return !["off", "0", "false", "no", "none"].includes((env ?? "").trim().toLowerCase());
}

function send(response: ServerResponse, status: number, body?: string): void {
  response.writeHead(status, {
    "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", connection: "close",
    ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }),
  });
  response.end(body);
}

function listen(server: Server, port: number, host: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const failed = (error: NodeJS.ErrnoException) => {
      server.off("listening", listening);
      if (error.code === "EADDRINUSE" || error.code === "EACCES") resolve(false);
      else reject(error);
    };
    const listening = () => {
      server.off("error", failed);
      resolve(true);
    };
    server.once("error", failed);
    server.once("listening", listening);
    server.listen({ port, host, ...(host === "::" ? { ipv6Only: false } : {}), exclusive: true });
  });
}

export async function serveNearby(answer: () => Promise<NearbyAnswer>, options: NearbyServeOptions = {}, local?: () => NearbyLocal | undefined): Promise<NearbyServing | undefined> {
  const base = options.port ?? NEARBY_PORT;
  const ports = base === 0 ? 1 : Math.max(1, options.ports ?? NEARBY_PORTS);
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    const path = (request.url ?? "").split("?")[0];
    if (!privateAddress(request.socket.remoteAddress) || !nearbyHostAllowed(request.headers.host)) {
      request.socket.destroy();
      return;
    }
    if (path === NEARBY_LOCAL_PATH && request.method === "GET" && loopbackIp(request.socket.remoteAddress)) {
      let value: NearbyLocal | undefined;
      try { value = local?.(); } catch { value = undefined; }
      send(response, value ? 200 : 404, value ? JSON.stringify(value) : undefined);
      return;
    }
    if (request.method !== "GET" || path !== NEARBY_PATH) {
      send(response, 404);
      return;
    }
    void answer().then(value => send(response, 200, JSON.stringify(value)), () => send(response, 503));
  };
  const hosts = options.host ? [options.host] : ["::", "0.0.0.0"];
  for (const host of hosts) {
    for (let index = 0; index < ports; index++) {
      const server = createServer({ requestTimeout: 5_000, headersTimeout: 5_000, keepAliveTimeout: 1_000, maxHeaderSize: 8 * 1024 }, handle);
      server.maxConnections = 64;
      server.maxHeadersCount = 32;
      let bound: boolean;
      try { bound = await listen(server, base + index, host); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EAFNOSUPPORT" || (error as NodeJS.ErrnoException).code === "EADDRNOTAVAIL") break;
        throw error;
      }
      if (!bound) continue;
      const port = (server.address() as AddressInfo).port;
      return {
        port,
        close: () => new Promise<void>(resolve => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
      };
    }
  }
  options.log?.(`This host isn't found by devices on its networks: ports ${base} to ${base + ports - 1}, where it answers them, are all taken on this computer.`);
  return undefined;
}

function run(command: string, args: readonly string[]): Promise<string | undefined> {
  return new Promise(resolve => {
    execFile(command, [...args], { timeout: TAILSCALE_TIMEOUT_MS, maxBuffer: TAILSCALE_BYTES, windowsHide: true }, (error, stdout) => resolve(error ? undefined : stdout));
  });
}

export async function tailscaleAddresses(): Promise<string[]> {
  for (const command of [programOnPath("tailscale"), TAILSCALE_APP].filter((path): path is string => path !== undefined)) {
    const output = await run(command, ["status", "--json"]);
    if (output === undefined) continue;
    try { return tailscalePeers(JSON.parse(output)); } catch { return []; }
  }
  return [];
}

export function ownSweep(): string[] {
  const found: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== "IPv4" || !entry.cidr) continue;
      const prefix = Number(entry.cidr.split("/")[1]);
      for (const ip of nearbySweep([entry.address], Number.isFinite(prefix) ? prefix : 24)) if (!found.includes(ip)) found.push(ip);
    }
  }
  return found;
}

export async function discover(options: { named?: readonly string[]; tailscale?: boolean; timeoutMs?: number; port?: number } = {}): Promise<NearbyHost[]> {
  const peers = options.tailscale === false ? [] : await tailscaleAddresses();
  return findNearby({ swept: [...ownSweep(), ...peers], named: options.named ?? [], ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}), ...(options.port ? { port: options.port } : {}) });
}
