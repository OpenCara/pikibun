import { base64url, IDENTITY_KEY } from "./identity.js";
import { parseMeshAddress, type MeshAddress } from "./mesh.js";
import { randomBytes, sha256 } from "./mesh-keys.js";

export const NEARBY_PORT = 47474;
export const NEARBY_PORTS = 4;
export const NEARBY_PATH = "/.well-known/pikibun-host";

export const nearbyLimits = {
  answerBytes: 4096,
  subnets: 4,
  sweep: 1024,
  named: 32,
  peers: 256,
  hosts: 64,
  concurrency: 48,
  timeoutMs: 900,
} as const;

export interface NearbyAnswer {
  type: "pikibun-host";
  version: 1;
  device: string;
  name: string;
  address: MeshAddress;
  token: boolean;
}

export interface NearbyHost {
  device: string;
  name: string;
  address: MeshAddress;
  token: boolean;
  at: string;
}

export type NearbyAsk = (url: string, timeoutMs: number) => Promise<unknown>;

const DEVICE_NAME = /^[^\x00-\x1f\x7f]{1,100}$/;
const HOST_NAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6 = /^[0-9a-f:.]{2,45}$/i;
const LOCAL_SUFFIXES = [".local", ".lan", ".home", ".home.arpa", ".internal", ".ts.net", ".beta.tailscale.net", ".zt", ".localdomain"];

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function nearbyName(name: string): string {
  return name.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 100) || "Host";
}

export function nearbyAnswer(host: { device: string; name: string; address: MeshAddress; token: boolean }): NearbyAnswer {
  return { type: "pikibun-host", version: 1, device: host.device, name: nearbyName(host.name), address: host.address, token: host.token };
}

export function parseNearbyAnswer(value: unknown): Omit<NearbyHost, "at"> | null {
  const input = record(value);
  if (!input || Object.keys(input).some(key => !["type", "version", "device", "name", "address", "token"].includes(key))) return null;
  if (input.type !== "pikibun-host" || input.version !== 1 || typeof input.device !== "string" || !IDENTITY_KEY.test(input.device)
    || typeof input.name !== "string" || !DEVICE_NAME.test(input.name) || !input.name.trim() || typeof input.token !== "boolean") return null;
  const address = parseMeshAddress(input.address);
  if (!address || address.device !== input.device) return null;
  return { device: input.device, name: input.name, address, token: input.token };
}

function octets(ip: string): number[] | null {
  const found = IPV4.exec(ip);
  if (!found) return null;
  const parts = found.slice(1, 5).map(Number);
  return parts.every((part, index) => part <= 255 && String(part) === found[index + 1]) ? parts : null;
}

function hextets(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!IPV6.test(text) || !text.includes(":")) return null;
  const embedded = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (embedded) {
    const four = octets(embedded[1]!);
    if (!four) return null;
    text = `${text.slice(0, -embedded[1]!.length)}${((four[0]! << 8) | four[1]!).toString(16)}:${((four[2]! << 8) | four[3]!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if ([...head, ...tail].some(part => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  return [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail].map(part => Number.parseInt(part, 16));
}

function privateV4([a, b]: number[]): boolean {
  return a === 10 || a === 127 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168) || (a === 100 && b! >= 64 && b! <= 127) || (a === 169 && b === 254);
}

export function privateAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  const four = octets(ip);
  if (four) return privateV4(four);
  const six = hextets(ip);
  if (!six) return false;
  if (six.slice(0, 5).every(part => part === 0) && six[5] === 0xffff) return privateV4([six[6]! >> 8, six[6]! & 0xff]);
  if (six.slice(0, 7).every(part => part === 0) && six[7] === 1) return true;
  return (six[0]! & 0xfe00) === 0xfc00 || (six[0]! & 0xffc0) === 0xfe80;
}

export function nearbyHostAllowed(header: string | undefined): boolean {
  if (header === undefined || header === "") return true;
  const host = header.toLowerCase().replace(/:\d{1,5}$/, "");
  if (host.startsWith("[") && host.endsWith("]")) return hextets(host) !== null;
  if (octets(host) || host === "localhost") return true;
  if (!HOST_NAME.test(host)) return false;
  const bare = host.replace(/\.$/, "");
  return !bare.includes(".") || LOCAL_SUFFIXES.some(suffix => bare.endsWith(suffix));
}

export function nearbyTarget(text: string): string | null {
  const value = text.trim().replace(/^\[|\]$/g, "");
  if (!value || value.length > 253) return null;
  if (octets(value)) return value;
  if (value.includes(":")) return hextets(value) ? value.toLowerCase() : null;
  return HOST_NAME.test(value) ? value.toLowerCase().replace(/\.$/, "") : null;
}

function addressOnly(text: string): string {
  const bracketed = /^\[([^\]]+)\]:\d{1,5}$/.exec(text);
  if (bracketed) return bracketed[1]!;
  return /^[^:]+:\d{1,5}$/.test(text) ? text.replace(/:\d{1,5}$/, "") : text;
}

export function nearbySweep(own: Iterable<string>, prefix = 24): string[] {
  const width = Math.min(32, Math.max(22, Math.floor(prefix)));
  const found: string[] = [];
  const seen = new Set<string>();
  const mine = new Set<string>();
  let subnets = 0;
  for (const item of own) {
    const four = octets(addressOnly(item));
    if (!four) continue;
    mine.add(four.join("."));
    const [a, b] = four;
    if (!(a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168))) continue;
    const value = ((four[0]! << 24) | (four[1]! << 16) | (four[2]! << 8) | four[3]!) >>> 0;
    const size = 2 ** (32 - width);
    const base = Math.floor(value / size) * size;
    const key = `${base}/${width}`;
    if (seen.has(key) || subnets >= nearbyLimits.subnets) continue;
    seen.add(key);
    subnets++;
    for (let offset = 1; offset < size - 1 && found.length < nearbyLimits.sweep * nearbyLimits.subnets; offset++) {
      const ip = base + offset;
      found.push([ip >>> 24, (ip >>> 16) & 0xff, (ip >>> 8) & 0xff, ip & 0xff].join("."));
    }
  }
  return found.filter(ip => !mine.has(ip));
}

export function tailscalePeers(status: unknown): string[] {
  const peers = record(record(status)?.Peer);
  if (!peers) return [];
  const found: string[] = [];
  for (const item of Object.values(peers)) {
    const peer = record(item);
    if (!peer || peer.Online === false || !Array.isArray(peer.TailscaleIPs)) continue;
    const four = peer.TailscaleIPs.find((ip): ip is string => typeof ip === "string" && octets(ip) !== null);
    if (four && !found.includes(four)) found.push(four);
    if (found.length >= nearbyLimits.peers) break;
  }
  return found;
}

export function nearbyUrl(target: string, port: number): string {
  return `http://${target.includes(":") ? `[${target}]` : target}:${port}${NEARBY_PATH}`;
}

export const fetchNearby: NearbyAsk = async (url, timeoutMs) => {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>(resolve => { timer = setTimeout(() => { stop.abort(); resolve(undefined); }, timeoutMs); });
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(url, { method: "GET", headers: { Accept: "application/json" }, redirect: "error", signal: stop.signal });
        if (!response.ok) return undefined;
        const text = await response.text();
        return text.length > nearbyLimits.answerBytes ? undefined : JSON.parse(text) as unknown;
      })(),
      timeout,
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
};

export interface NearbySearch {
  swept?: readonly string[];
  named?: readonly string[];
  ask?: NearbyAsk;
  port?: number;
  ports?: number;
  concurrency?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export async function findNearby(search: NearbySearch): Promise<NearbyHost[]> {
  const ask = search.ask ?? fetchNearby;
  const base = search.port ?? NEARBY_PORT;
  const ports = Math.max(1, Math.min(NEARBY_PORTS, search.ports ?? NEARBY_PORTS));
  const timeoutMs = search.timeoutMs ?? nearbyLimits.timeoutMs;
  const named = [...new Set((search.named ?? []).map(nearbyTarget).filter((item): item is string => item !== null))].slice(0, nearbyLimits.named);
  const swept = [...new Set((search.swept ?? []).map(nearbyTarget).filter((item): item is string => item !== null && !named.includes(item)))];
  let order = 0;
  const queue: { target: string; port: number; first: boolean; order: number }[] = [
    ...named.flatMap(target => Array.from({ length: ports }, (_, index) => ({ target, port: base + index, first: false, order: order++ }))),
    ...swept.map(target => ({ target, port: base, first: true, order: order++ })),
  ];
  const found = new Map<string, NearbyHost & { order: number }>();
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      if (search.signal?.aborted || found.size >= nearbyLimits.hosts) return;
      const answer = parseNearbyAnswer(await ask(nearbyUrl(next.target, next.port), timeoutMs).catch(() => undefined));
      if (!answer) continue;
      if (next.first) for (let index = 1; index < ports; index++) queue.push({ target: next.target, port: base + index, first: false, order: order++ });
      const known = found.get(answer.device);
      if (!known || next.order < known.order) found.set(answer.device, { ...answer, at: next.target.includes(":") ? `[${next.target}]:${next.port}` : `${next.target}:${next.port}`, order: next.order });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(search.concurrency ?? nearbyLimits.concurrency, 128)) }, worker));
  return [...found.values()].map(({ device, name, address, token, at }) => ({ device, name, address, token, at })).sort((left, right) => left.name.localeCompare(right.name) || left.device.localeCompare(right.device));
}

export function reachedAt(host: NearbyHost): string[] {
  const at = addressOnly(host.at);
  const direct = (host.address.direct ?? []).filter(item => privateAddress(addressOnly(item)));
  return [...direct.filter(item => addressOnly(item) === at), ...direct.filter(item => addressOnly(item) !== at)];
}

const TOKEN_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const TOKEN_GROUPS = 5;
const TOKEN_GROUP = 5;
export const HOST_TOKEN = /^[0-9a-hjkmnp-tv-z]{5}(?:-[0-9a-hjkmnp-tv-z]{5}){4}$/;

export function newHostToken(): string {
  const bytes = randomBytes(TOKEN_GROUPS * TOKEN_GROUP);
  const characters = Array.from(bytes, byte => TOKEN_ALPHABET[byte & 31]!);
  return Array.from({ length: TOKEN_GROUPS }, (_, index) => characters.slice(index * TOKEN_GROUP, index * TOKEN_GROUP + TOKEN_GROUP).join("")).join("-");
}

export const TOKEN_PROOF = /^[A-Za-z0-9_-]{43}$/;

export async function tokenProof(token: string, host: string, asker: string, side: "asker" | "host"): Promise<string> {
  return base64url(await sha256(`pikibun-host-token/1\n${side}\n${token}\n${host}\n${asker}`));
}

export function hostToken(text: unknown): string | undefined {
  if (typeof text !== "string" || text.length > 80) return undefined;
  const bare = text.toLowerCase().replace(/[\s-]+/g, "").replace(/[il]/g, "1").replace(/o/g, "0");
  if (bare.length !== TOKEN_GROUPS * TOKEN_GROUP || ![...bare].every(character => TOKEN_ALPHABET.includes(character))) return undefined;
  return Array.from({ length: TOKEN_GROUPS }, (_, index) => bare.slice(index * TOKEN_GROUP, index * TOKEN_GROUP + TOKEN_GROUP)).join("-");
}
