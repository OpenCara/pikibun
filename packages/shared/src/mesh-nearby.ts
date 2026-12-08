import { base64url, IDENTITY_KEY } from "./identity.js";
import { parseMeshAddress, type MeshAddress } from "./mesh.js";
import { randomBytes, sha256 } from "./mesh-keys.js";
import { hextets, LOCAL_ROUTES, loopbackAddress, meshNetworkOf, octets } from "./mesh-network.js";

export { LOCAL_ROUTES, loopbackAddress } from "./mesh-network.js";

export const NEARBY_PORT = 47474;
export const NEARBY_PORTS = 4;
export const NEARBY_PATH = "/.well-known/pikibun-host";
export const NEARBY_LOCAL_PATH = "/.well-known/pikibun-host/local";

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

export interface NearbyLocal {
  type: "pikibun-host-local";
  version: 1;
  device: string;
  direct: string[];
}

export interface LocalHost {
  device: string;
  direct: string[];
}

export type NearbyAsk = (url: string, timeoutMs: number) => Promise<unknown>;

const DEVICE_NAME = /^[^\x00-\x1f\x7f]{1,100}$/;
const HOST_NAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/;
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

function privateV4([a, b]: number[]): boolean {
  return a === 10 || a === 127 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168) || (a === 100 && b! >= 64 && b! <= 127) || (a === 169 && b === 254);
}

export function loopbackIp(ip: string | undefined): boolean {
  if (!ip) return false;
  const bare = ip.replace(/^\[|\]$/g, "");
  return (octets(bare) !== null || hextets(bare) !== null) && meshNetworkOf(bare) === "local";
}

export function nearbyLocal(device: string, direct: readonly string[]): NearbyLocal | undefined {
  const found = [...new Set(direct)].filter(loopbackAddress).slice(0, LOCAL_ROUTES);
  return found.length ? { type: "pikibun-host-local", version: 1, device, direct: found } : undefined;
}

export function parseNearbyLocal(value: unknown): LocalHost | null {
  const input = record(value);
  if (!input || Object.keys(input).some(key => !["type", "version", "device", "direct"].includes(key))) return null;
  if (input.type !== "pikibun-host-local" || input.version !== 1 || typeof input.device !== "string" || !IDENTITY_KEY.test(input.device)) return null;
  if (!Array.isArray(input.direct) || !input.direct.length || input.direct.length > LOCAL_ROUTES || !input.direct.every(loopbackAddress)) return null;
  return { device: input.device, direct: [...new Set(input.direct as string[])] };
}

export async function findLocal(search: { ask?: NearbyAsk; port?: number; ports?: number; timeoutMs?: number } = {}): Promise<LocalHost[]> {
  const ask = search.ask ?? fetchNearby;
  const base = search.port ?? NEARBY_PORT;
  const ports = Math.max(1, Math.min(NEARBY_PORTS, search.ports ?? NEARBY_PORTS));
  const timeoutMs = search.timeoutMs ?? nearbyLimits.timeoutMs;
  const answers = await Promise.all(Array.from({ length: ports }, (_, index) => ask(`http://127.0.0.1:${base + index}${NEARBY_LOCAL_PATH}`, timeoutMs).catch(() => undefined)));
  const found = new Map<string, LocalHost>();
  for (const answer of answers) {
    const parsed = parseNearbyLocal(answer);
    if (parsed && !found.has(parsed.device)) found.set(parsed.device, parsed);
  }
  return [...found.values()];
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

const dotted = (ip: number) => [ip >>> 24, (ip >>> 16) & 0xff, (ip >>> 8) & 0xff, ip & 0xff].join(".");

export interface NearbyPlan {
  addresses: string[];
  subnets: string[];
}

export function nearbyPlan(own: Iterable<{ address: string; prefix?: number }>): NearbyPlan {
  const found: string[] = [];
  const subnets: string[] = [];
  const mine = new Set<string>();
  for (const item of own) {
    const four = octets(addressOnly(item.address));
    if (!four) continue;
    mine.add(four.join("."));
    const [a, b] = four;
    if (!(a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168))) continue;
    const width = Math.min(32, Math.max(22, Math.floor(Number.isFinite(item.prefix) ? item.prefix! : 24)));
    const value = ((four[0]! << 24) | (four[1]! << 16) | (four[2]! << 8) | four[3]!) >>> 0;
    const size = 2 ** (32 - width);
    const base = Math.floor(value / size) * size;
    const key = `${dotted(base)}/${width}`;
    if (subnets.includes(key) || subnets.length >= nearbyLimits.subnets) continue;
    subnets.push(key);
    for (let offset = 1; offset < size - 1 && found.length < nearbyLimits.sweep * nearbyLimits.subnets; offset++) found.push(dotted(base + offset));
  }
  return { addresses: found.filter(ip => !mine.has(ip)), subnets };
}

export function nearbySweep(own: Iterable<string>, prefix = 24): string[] {
  return nearbyPlan(Array.from(own, address => ({ address, prefix }))).addresses;
}

export interface NearbyNetwork {
  name: string;
  kind?: string;
  address: string;
  prefix: number;
}

const CELLULAR_NAMES = /^(?:pdp_ip|rmnet|rev_rmnet|v4-rmnet|ccmni|wwan|clat)/i;
const LAN_NAMES = /^(?:en|eth|wlan|wl|wifi|wi-fi|ethernet)/i;
const TUNNEL_NAMES = /^(?:utun|ipsec|tun|tap|ppp|gif|stf|wg)/i;

export function networkRank(network: Pick<NearbyNetwork, "name" | "kind">): number | null {
  if (network.kind === "cellular" || CELLULAR_NAMES.test(network.name)) return null;
  if (network.kind === "wifi" || network.kind === "ethernet") return 0;
  if (network.kind === "tunnel" || TUNNEL_NAMES.test(network.name)) return 2;
  return LAN_NAMES.test(network.name) ? 0 : 1;
}

export function networkPlan(networks: readonly NearbyNetwork[]): NearbyPlan {
  const ranked = networks.map((network, index) => ({ network, index, rank: networkRank(network) }))
    .filter((item): item is { network: NearbyNetwork; index: number; rank: number } => item.rank !== null)
    .sort((left, right) => left.rank - right.rank || left.index - right.index);
  const plan = nearbyPlan(ranked.map(({ network }) => ({ address: network.address, prefix: network.prefix })));
  const own = new Set(networks.map(network => network.address));
  return { addresses: plan.addresses.filter(ip => !own.has(ip)), subnets: plan.subnets };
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
