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
  allowed?: readonly string[];
}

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
}

export function parseWorkspaceRelays(value: unknown): string[] | undefined {
  const relays = (value as { relays?: unknown } | null)?.relays;
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => key !== "relays") || !Array.isArray(relays)) return undefined;
  if (relays.length > MOST_NAMED_RELAYS) return undefined;
  const urls: string[] = [];
  for (const item of relays) {
    if (typeof item !== "string" || relayProblem(item)) return undefined;
    const url = normalRelay(item)!;
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

export function workspaceRelaysOf(value: unknown): { relays: string[]; chosen: boolean } {
  const relays = value === undefined || value === null ? undefined : parseWorkspaceRelays(value);
  return relays ? { relays, chosen: true } : { relays: [...DEFAULT_WORKSPACE_RELAYS], chosen: false };
}

export function workspaceRelaysProblem(given: readonly string[]): string | undefined {
  if (given.length > MOST_NAMED_RELAYS) return `Name at most ${MOST_NAMED_RELAYS} relays`;
  for (const url of given) {
    const problem = relayProblem(url);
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
  const relays = place.browser ? all.filter(url => !relayProblem(url, place)) : all;
  const unusable = all.filter(url => !relays.includes(url));
  return { relays, from: from.map(item => ({ ...item, relays: [...item.relays] })), conflict: from.some(item => !sameSet(item.relays, from[0]!.relays)), ...(unusable.length ? { unusable } : {}) };
}

export function followsPolicy(relay: string | undefined, policy: Pick<RelayPolicy, "relays">): boolean {
  const url = relay ? normalRelay(relay) ?? relay : undefined;
  return url !== undefined && policy.relays.some(item => (normalRelay(item) ?? item) === url);
}

