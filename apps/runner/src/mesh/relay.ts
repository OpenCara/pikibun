import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, isIP } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { IROH_RELAYS } from "../../../../packages/shared/src/mesh-relays.js";
import { validRelayUrl } from "../../../../packages/shared/src/mesh.js";
import type { MeshRelays } from "../../../../packages/shared/src/mesh-endpoint.js";
import type { MeshLogs } from "../../../../packages/shared/src/mesh-logs.js";
import { stderrLine, type LogLine } from "../failure-log.js";
import { writePrivate } from "../private-file.js";
import { ConnectorSetupError } from "../protocol.js";

export const IROH_RELAY_VERSION = "1.5.0";
export const IROH_RELAY_INSTALL = `cargo install iroh-relay --version ${IROH_RELAY_VERSION} --features server --locked`;
export const IROH_RELAY_ENV = "IROH_RELAY";
export const RELAY_QUIC_PORT = 7842;

const RELAY_DIRECTORY = "relay";
const CONFIG_FILE = "relay.toml";
const ACCESS_PATH = "/access";
const BEARER_ENV = "IROH_RELAY_HTTP_BEARER_TOKEN";
const START_MS = 30_000;
const STOP_MS = 5_000;
const RESTART_MS = 5_000;
const RESTART_MAX_MS = 60_000;
const STEADY_MS = 60_000;
const ADMITTED_MS = 5_000;
const OFFERS_READ = 1_024;
const OFFERS_REMEMBERED = 65_536;
const OUTPUT_KEPT = 4_000;
const ENDPOINT_ID = /^[0-9a-f]{64}$/;

export type RelayAccess = "members" | "everyone";

export interface RelayCertificate {
  cert: string;
  key: string;
}

export interface RelayServeOptions {
  url: string;
  binary?: string;
  certificate?: RelayCertificate;
  contact?: string;
  access?: RelayAccess;
  bind?: string;
  ports?: { http?: number; quic?: number };
  restartMs?: number;
}

export interface RelayPlan {
  url: string;
  secure: boolean;
  hostname: string;
  http: string;
  https?: string;
  quic?: string;
  certificate?: RelayCertificate;
  contact?: string;
  access: RelayAccess;
}

export interface ServedRelay {
  readonly url: string;
  readonly access: RelayAccess;
  close(): Promise<void>;
}

const socket = (ip: string, port: number): string => `${isIP(ip) === 6 ? `[${ip}]` : ip}:${port}`;

function port(value: number | undefined, fallback: number, what: string): number {
  const chosen = value ?? fallback;
  if (!Number.isSafeInteger(chosen) || chosen < 0 || chosen > 65_535) throw new ConnectorSetupError(`${what} is a port from 0 to 65535.`);
  return chosen;
}

export function relayPlan(options: RelayServeOptions): RelayPlan {
  let url: URL;
  try { url = new URL(options.url); } catch { throw new ConnectorSetupError("--serve-relay takes the address peers reach the relay at, such as https://relay.example.com (or http://ADDRESS:PORT for one without a certificate)."); }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.pathname !== "/" || url.search || url.hash || !url.hostname) {
    throw new ConnectorSetupError("--serve-relay is an https:// or http:// address with a name or an IP address and, at most, a port: no path, query or credentials.");
  }
  const normalized = `${url.protocol}//${url.host}/`;
  if (!validRelayUrl(normalized)) throw new ConnectorSetupError("--serve-relay isn't an address a relay can have.");
  const secure = url.protocol === "https:";
  const bind = options.bind ?? "::";
  if (!isIP(bind)) throw new ConnectorSetupError("The relay listens on an IP address.");
  const access = options.access ?? "members";
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (!secure) {
    if (options.certificate || options.contact) throw new ConnectorSetupError("A relay at an http:// address has no certificate: give it an https:// address to use --relay-cert or --relay-contact.");
    return { url: normalized, secure, hostname, http: socket(bind, port(url.port ? Number(url.port) : undefined, 80, "The relay's port")), access };
  }
  if (options.certificate && options.contact) throw new ConnectorSetupError("Choose one: --relay-cert and --relay-key give the relay a certificate, --relay-contact has Let's Encrypt make one.");
  if (!options.certificate) {
    if (!options.contact || !/^[^\s@<>"]+@[^\s@<>"]+$/.test(options.contact)) throw new ConnectorSetupError("A relay at an https:// address needs a certificate: --relay-contact EMAIL has Let's Encrypt make one, or --relay-cert FILE and --relay-key FILE give one.");
    if (isIP(hostname)) throw new ConnectorSetupError("Let's Encrypt certifies a domain name, not an IP address: give the relay's name, or a certificate with --relay-cert and --relay-key.");
    if (url.port && url.port !== "443") throw new ConnectorSetupError("Let's Encrypt checks the relay's name on port 443: leave the port out, or give a certificate with --relay-cert and --relay-key.");
  }
  const https = port(url.port ? Number(url.port) : undefined, 443, "The relay's port");
  return {
    url: normalized, secure, hostname, access,
    http: socket(bind, port(options.ports?.http, 80, "The relay's HTTP port")),
    https: socket(bind, https),
    quic: socket(bind, port(options.ports?.quic, RELAY_QUIC_PORT, "The relay's QUIC port")),
    ...(options.certificate ? { certificate: options.certificate } : { contact: options.contact! }),
  };
}

const toml = (value: string): string => JSON.stringify(value);

export function relayConfig(plan: RelayPlan, directory: string, accessUrl?: string): string {
  const lines = [
    `http_bind_addr = ${toml(plan.http)}`,
    `enable_quic_addr_discovery = ${plan.secure}`,
    "enable_metrics = false",
  ];
  if (plan.access === "everyone") lines.push(`access = "everyone"`);
  if (plan.secure) {
    lines.push("", "[tls]", `https_bind_addr = ${toml(plan.https!)}`, `quic_bind_addr = ${toml(plan.quic!)}`, `hostname = ${toml(plan.hostname)}`);
    if (plan.certificate) lines.push(`cert_mode = "Reloading"`, `manual_cert_path = ${toml(plan.certificate.cert)}`, `manual_key_path = ${toml(plan.certificate.key)}`);
    else lines.push(`cert_mode = "LetsEncrypt"`, `contact = ${toml(plan.contact!)}`, `cert_dir = ${toml(join(directory, "certificates"))}`, "prod_tls = true");
  }
  if (plan.access === "members") {
    if (!accessUrl) throw new Error("A relay limited to members needs the address the host answers it at");
    lines.push("", "[access.http]", `url = ${toml(accessUrl)}`);
  }
  return `${lines.join("\n")}\n`;
}

export function ownRelayFirst(own: string, relays: MeshRelays | undefined): string[] {
  const rest = relays === undefined || relays === "none" ? [] : relays === "default" ? [...IROH_RELAYS] : relays;
  return [own, ...rest.filter(relay => relay !== own)];
}

export function endpointDevice(id: string): string | undefined {
  return ENDPOINT_ID.test(id) ? Buffer.from(id, "hex").toString("base64url") : undefined;
}

async function codeOutstanding(directory: string, now: number, expired: Set<string>): Promise<boolean> {
  let names: string[];
  try { names = (await readdir(directory)).filter(name => name.endsWith(".json") && !expired.has(name)); } catch { return false; }
  if (expired.size > OFFERS_REMEMBERED) expired.clear();
  for (const name of names.slice(0, OFFERS_READ)) {
    try {
      const offer = JSON.parse(await readFile(join(directory, name), "utf8")) as { version?: unknown; expiresAt?: unknown };
      if (offer?.version !== 1 || typeof offer.expiresAt !== "string") continue;
      if (Date.parse(offer.expiresAt) > now) return true;
      expired.add(name);
    } catch { }
  }
  return false;
}

export function relayAdmission(logs: Pick<MeshLogs, "device" | "me" | "store">, offers: string, options: { now?: () => number; cacheMs?: number } = {}): (device: string) => Promise<boolean> {
  const now = options.now ?? Date.now;
  const keep = options.cacheMs ?? ADMITTED_MS;
  let cached: { at: number; devices: Set<string> } | undefined;
  const expired = new Set<string>();
  const admitted = async (): Promise<Set<string>> => {
    if (cached && now() - cached.at < keep) return cached.devices;
    const devices = new Set<string>([logs.device]);
    const { person, state } = await logs.me();
    for (const device of state.devices) devices.add(device.key);
    const people = new Set<string>();
    for (const log of await logs.store.logs()) {
      if (log.kind !== "workspace") continue;
      const workspace = await logs.store.workspace(log.id).catch(() => undefined);
      if (!workspace?.roles[person]) continue;
      for (const member of Object.keys(workspace.roles)) people.add(member);
    }
    people.delete(person);
    for (const member of people) for (const device of (await logs.store.user(member).catch(() => undefined))?.devices ?? []) devices.add(device.key);
    cached = { at: now(), devices };
    return devices;
  };
  return async device => (await admitted()).has(device) || await codeOutstanding(offers, now(), expired);
}

function sameSecret(given: string, expected: string): boolean {
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function answerAccess(server: Server, token: string, admits: (device: string) => Promise<boolean>): Promise<string> {
  server.on("request", (request: IncomingMessage, response: ServerResponse) => {
    const answer = (status: number, body: string) => {
      if (!response.destroyed && !response.writableEnded) response.writeHead(status, { "content-type": "text/plain" }).end(body);
    };
    const deny = (status: number) => { answer(status, "false"); };
    response.on("error", () => {});
    request.resume();
    if (request.method !== "POST" || request.url !== ACCESS_PATH || !sameSecret(request.headers.authorization ?? "", `Bearer ${token}`)) return deny(403);
    const given = request.headers["x-iroh-endpoint-id"];
    const device = typeof given === "string" ? endpointDevice(given) : undefined;
    if (!device) return deny(400);
    admits(device).then(admitted => {
      if (admitted) answer(200, "true");
      else deny(403);
    }, () => deny(503));
  });
  server.headersTimeout = 5_000;
  server.requestTimeout = 10_000;
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}${ACCESS_PATH}`;
}

function listening(address: string): Promise<boolean> {
  const split = address.lastIndexOf(":");
  const ip = address.slice(0, split).replace(/^\[|\]$/g, "");
  const at = ip === "::" ? "::1" : ip === "0.0.0.0" ? "127.0.0.1" : ip;
  const tries = at === "::1" ? ["::1", "127.0.0.1"] : [at];
  return tries.reduce<Promise<boolean>>((before, host) => before.then(up => up || new Promise<boolean>(resolve => {
    const probe = connect({ host, port: Number(address.slice(split + 1)) });
    probe.setTimeout(1_000);
    probe.once("connect", () => { probe.destroy(); resolve(true); });
    probe.once("error", () => { probe.destroy(); resolve(false); });
    probe.once("timeout", () => { probe.destroy(); resolve(false); });
  })), Promise.resolve(false));
}

export const relayMissing = (binary: string, reason: string): ConnectorSetupError => new ConnectorSetupError(
  `iroh's relay couldn't be started from ${binary} (${reason}). Install it with Rust's cargo: ${IROH_RELAY_INSTALL}, or name its binary with --iroh-relay or ${IROH_RELAY_ENV}.`);

export async function serveRelay(directory: string, options: RelayServeOptions, admits: (device: string) => Promise<boolean>, log: LogLine = stderrLine): Promise<ServedRelay> {
  const plan = relayPlan(options);
  const binary = options.binary || process.env[IROH_RELAY_ENV] || "iroh-relay";
  if (await listening(plan.http)) {
    throw new ConnectorSetupError(`Something already listens on ${plan.http}, where the relay is to: a relay an earlier start of this host left running, or another server. Stop it, then start the host again.`);
  }
  const home = join(directory, RELAY_DIRECTORY);
  await mkdir(plan.secure && !plan.certificate ? join(home, "certificates") : home, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("base64url");
  const server = createServer();
  let accessUrl: string | undefined;
  if (plan.access === "members") accessUrl = await answerAccess(server, token, admits);
  const config = join(home, CONFIG_FILE);
  try { await writePrivate(config, relayConfig(plan, home, accessUrl), "replace"); }
  catch (error) { server.close(); throw error; }

  let child: ChildProcess | undefined;
  let closed = false;
  let output = "";
  let failures = 0;
  let restart: AbortController | undefined;
  const restartMs = options.restartMs ?? RESTART_MS;
  const tail = () => output.trim().split("\n").slice(-12).join("\n");

  const again = (what: string, said: string): void => {
    if (closed) return;
    const wait = Math.min(RESTART_MAX_MS, restartMs * 2 ** (failures - 1));
    log(`${what}; starting it again in ${Math.round(wait / 100) / 10}s. What it said:\n${said || "nothing"}`);
    restart = new AbortController();
    delay(wait, undefined, { signal: restart.signal }).then(() => closed ? undefined : start(), () => undefined)
      .catch((error: unknown) => {
        failures += 1;
        again(`iroh's relay at ${plan.url} didn't start again`, error instanceof Error ? error.message : String(error));
      });
  };

  const start = (): Promise<void> => new Promise<void>((resolve, reject) => {
    output = "";
    const started = Date.now();
    const running = spawn(binary, ["--config-path", config], { cwd: home, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, [BEARER_ENV]: token } });
    child = running;
    running.stderr!.setEncoding("utf8");
    running.stderr!.on("data", (chunk: string) => { output = `${output}${chunk}`.slice(-OUTPUT_KEPT); });
    let ready = false;
    running.once("error", error => {
      if (child === running) child = undefined;
      if (!ready) reject(relayMissing(binary, error.message));
    });
    running.once("exit", (code, signal) => {
      if (child === running) child = undefined;
      if (!ready) { reject(new ConnectorSetupError(`iroh's relay ended as it started (${signal ?? code}). What it said:\n${tail() || "nothing"}`)); return; }
      if (closed) return;
      failures = Date.now() - started > STEADY_MS ? 1 : failures + 1;
      again(`iroh's relay at ${plan.url} ended (${signal ?? code})`, tail());
    });
    void (async () => {
      const deadline = Date.now() + START_MS;
      while (child === running && !closed && Date.now() < deadline) {
        if (await listening(plan.http)) { ready = true; resolve(); return; }
        await delay(100);
      }
      if (!ready && child === running) {
        running.kill("SIGKILL");
        reject(new ConnectorSetupError(`iroh's relay didn't listen on ${plan.http} within ${START_MS / 1000}s. What it said:\n${tail() || "nothing"}`));
      }
    })();
  });

  const stop = async (): Promise<void> => {
    closed = true;
    restart?.abort();
    const running = child;
    if (running && running.exitCode === null && running.signalCode === null) {
      const exited = new Promise<void>(resolve => running.once("exit", () => resolve()));
      running.kill("SIGTERM");
      const timer = setTimeout(() => running.kill("SIGKILL"), STOP_MS);
      await exited;
      clearTimeout(timer);
    }
    await new Promise<void>(resolve => { if (!server.listening) { resolve(); return; } server.close(() => resolve()); server.closeAllConnections(); });
  };

  try { await start(); }
  catch (error) { await stop(); throw error; }
  return { url: plan.url, access: plan.access, close: stop };
}
