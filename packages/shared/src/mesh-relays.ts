import { base64url } from "./identity.js";
import { meshLimits, validRelayUrl } from "./mesh.js";
import type { MeshRelays } from "./mesh-transport.js";
import { PIKIBUN_RELAY_TOKEN } from "./relay-token.js";

export const PIKIBUN_RELAY = "https://relay.pikibun.com/";

const ENDPOINT_ID = /^[0-9a-f]{64}$/;

export function endpointDevice(id: string): string | undefined {
  if (!ENDPOINT_ID.test(id)) return undefined;
  const bytes = new Uint8Array(32);
  for (let index = 0; index < 32; index++) bytes[index] = parseInt(id.slice(index * 2, index * 2 + 2), 16);
  return base64url(bytes);
}

export const IROH_RELAYS: readonly string[] = [
  "https://aps1-1.relay.n0.iroh.link./",
  "https://euc1-1.relay.n0.iroh.link./",
  "https://use1-1.relay.n0.iroh.link./",
  "https://usw1-1.relay.n0.iroh.link./",
];

export const PUBLIC_RELAYS: readonly string[] = [PIKIBUN_RELAY];

export const DEFAULT_WORKSPACE_RELAYS: readonly string[] = [PIKIBUN_RELAY];

export function publicRelays(): string[] {
  return [...PUBLIC_RELAYS];
}

const IROH_DOMAINS = ["n0.iroh.link", "iroh.network"];

function hostname(url: string): string | undefined {
  try { return new URL(url).hostname.toLowerCase().replace(/\.$/, ""); } catch { return undefined; }
}

export type RelayKind = "public" | "private";

export function irohRelay(url: string): boolean {
  const name = hostname(url);
  return name !== undefined && IROH_DOMAINS.some(domain => name === domain || name.endsWith(`.${domain}`));
}

export function pikibunRelay(url: string): boolean {
  const name = hostname(url);
  return name !== undefined && name === hostname(PIKIBUN_RELAY);
}

export const RELAY_TOKEN = /^[A-Za-z0-9._~-]{16,200}$/;

export function relayTokens(relays: MeshRelays, token: string = PIKIBUN_RELAY_TOKEN): Record<string, string> | undefined {
  if (typeof relays === "string" || !RELAY_TOKEN.test(token)) return undefined;
  const found = relays.filter(pikibunRelay);
  return found.length ? Object.fromEntries(found.map(url => [url, token])) : undefined;
}

export function relayKind(url: string): RelayKind | undefined {
  if (hostname(url) === undefined) return undefined;
  return irohRelay(url) || pikibunRelay(url) ? "public" : "private";
}

export function relayKindLabel(url: string): string {
  return irohRelay(url) ? "iroh's, public" : pikibunRelay(url) ? "Pikibun's, public" : "private";
}

export function relayHost(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.host.replace(/\.(?=:|$)/, "") : undefined;
  } catch {
    return undefined;
  }
}

export function relayDescription(url: string): string {
  const host = relayHost(url) ?? url;
  if (irohRelay(url)) return `iroh's public relay ${host}`;
  return pikibunRelay(url) ? `Pikibun's public relay ${host}` : `the private relay ${host}`;
}

export const MOST_NAMED_RELAYS = 8;

export interface RelayPlace {
  browser?: boolean;
  plainPage?: boolean;
  local?: boolean;
  trusted?: readonly string[];
  allowed?: readonly string[];
}

const LOCAL_NAME = /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/;

function localIpv4(text: string): boolean | undefined {
  const parts = text.split(".");
  if (parts.length !== 4 || !parts.every(part => /^\d{1,3}$/.test(part))) return undefined;
  const [a, b] = parts.map(Number) as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || a >= 224;
}

function ipv6Words(text: string): number[] | undefined {
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const part = (piece: string) => (piece ? piece.split(":") : []);
  const head = part(halves[0]!);
  const tail = halves.length === 2 ? part(halves[1]!) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return undefined;
  const words = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  return words.every(word => /^[0-9a-f]{1,4}$/.test(word)) ? words.map(word => parseInt(word, 16)) : undefined;
}

function localIpv6(text: string): boolean {
  const words = ipv6Words(text);
  if (!words) return true;
  const [first, second, , , , sixth, high, low] = words as [number, number, number, number, number, number, number, number];
  const embedded = () => localIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`) === true;
  const zero = (from: number, to: number) => words.slice(from, to).every(word => word === 0);
  if (zero(0, 6)) return (high === 0 && low <= 1) || embedded();
  if (zero(0, 5) && sixth === 0xffff) return embedded();
  if (first === 0x64 && second === 0xff9b && zero(2, 6)) return embedded();
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0 || (first & 0xff00) === 0xff00;
}

export function localRelay(url: string): boolean {
  const name = hostname(url);
  if (name === undefined) return false;
  if (name.startsWith("[")) return localIpv6(name.slice(1, -1));
  return localIpv4(name) ?? (!name.includes(".") || LOCAL_NAME.test(name));
}

export const LOCAL_RELAY_PROBLEM = "That address is on a local network (loopback, a private or link-local address, or a name without a dot), which every member's device would dial inside its own network: name a relay on the internet. "
  + "A relay on your own network is named with \"pikibun mesh relays WORKSPACE RELAY --local\", and only devices started to take local relays use it";

export function normalRelay(text: string): string | undefined {
  const trimmed = text.trim();
  const given = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!validRelayUrl(given)) return undefined;
  const url = new URL(given);
  return url.pathname === "/" ? url.href : undefined;
}

export function relayProblem(text: string, place: RelayPlace = {}): string | undefined {
  if (!text.trim()) return "Type a relay's address, such as https://relay.example.com";
  const url = normalRelay(text);
  if (!url) return "A relay is an https:// address with no path, query or password (http:// for one without a certificate)";
  if (url.length > meshLimits.relayUrl) return "That address is too long";
  if (irohRelay(url)) return "That is one of iroh's public relays, which a workspace doesn't name: name relay.pikibun.com, a relay of your own, or none";
  if (!place.local && localRelay(url) && !place.trusted?.some(item => (normalRelay(item) ?? item) === url)) return LOCAL_RELAY_PROBLEM;
  if (place.browser && /^http:/i.test(url) && !place.plainPage) return "A page served over HTTPS reaches only a relay with a certificate: its address starts with https://";
  if (place.browser && place.allowed && !place.allowed.some(item => (normalRelay(item) ?? item) === url)) {
    return "This page's Content-Security-Policy doesn't let a browser reach it: whoever serves the page names it in the page's mesh.json";
  }
  return undefined;
}

export const WORKSPACE_RELAYS_SETTING = "relays";

export interface WorkspaceRelays {
  workspace: string;
  name: string;
  relays: string[];
  chosen?: boolean;
}

export interface RelayPolicy {
  relays: string[];
  from: WorkspaceRelays[];
  conflict: boolean;
  unusable?: string[];
  unnamed?: string[];
}

export function parseWorkspaceRelays(value: unknown): string[] | undefined {
  const relays = (value as { relays?: unknown } | null)?.relays;
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => key !== "relays") || !Array.isArray(relays)) return undefined;
  if (relays.length > MOST_NAMED_RELAYS) return undefined;
  const urls: string[] = [];
  for (const item of relays) {
    if (typeof item !== "string" || relayProblem(item, { local: true })) return undefined;
    const url = normalRelay(item)!;
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

export function workspaceRelaysOf(value: unknown): { relays: string[]; chosen: boolean } {
  const relays = value === undefined || value === null ? undefined : parseWorkspaceRelays(value);
  return relays ? { relays, chosen: true } : { relays: [...DEFAULT_WORKSPACE_RELAYS], chosen: false };
}

export function workspaceRelaysProblem(given: readonly string[], place: RelayPlace = {}): string | undefined {
  if (given.length > MOST_NAMED_RELAYS) return `Name at most ${MOST_NAMED_RELAYS} relays`;
  for (const url of given) {
    const problem = relayProblem(url, place);
    if (problem) return `${url}: ${problem}`;
  }
  return undefined;
}

export function workspaceRelaysValue(given: readonly string[]): { relays: string[] } {
  return { relays: [...new Set(given.map(url => normalRelay(url) ?? url))] };
}

const sameSet = (left: readonly string[], right: readonly string[]): boolean => left.length === right.length && left.every(url => right.includes(url));

export function relayPolicy(set: readonly WorkspaceRelays[], place: RelayPlace = {}): RelayPolicy | undefined {
  const from = set.filter(item => item.relays.length && !(place.browser && item.chosen === false));
  if (!from.length) return undefined;
  const all: string[] = [];
  for (const item of from) for (const url of item.relays) if (!all.includes(url)) all.push(url);
  const relays = all.filter(url => !relayProblem(url, place));
  const unusable = all.filter(url => !relays.includes(url));
  const unnamed = set.filter(item => item.chosen !== false && !item.relays.length).map(item => item.name);
  return { relays, from: from.map(item => ({ ...item, relays: [...item.relays] })), conflict: from.some(item => !sameSet(item.relays, from[0]!.relays)), ...(unusable.length ? { unusable } : {}),
    ...(unnamed.length ? { unnamed } : {}) };
}

export function followsPolicy(relay: string | undefined, policy: Pick<RelayPolicy, "relays">): boolean {
  const url = relay ? normalRelay(relay) ?? relay : undefined;
  return url !== undefined && policy.relays.some(item => (normalRelay(item) ?? item) === url);
}

