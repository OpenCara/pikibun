import { base64url } from "./identity.js";
import { meshLimits, validRelayUrl } from "./mesh.js";
import type { MeshRelays } from "./mesh-transport.js";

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

export const PUBLIC_RELAYS: readonly string[] = [...IROH_RELAYS];

export function publicRelays(): string[] {
  return [...PUBLIC_RELAYS];
}

const IROH_DOMAINS = ["n0.iroh.link", "iroh.network"];

function hostname(url: string): string | undefined {
  try { return new URL(url).hostname.toLowerCase().replace(/\.$/, ""); } catch { return undefined; }
}

export type RelayKind = "public" | "private";

export function relayKind(url: string): RelayKind | undefined {
  const name = hostname(url);
  if (name === undefined) return undefined;
  return IROH_DOMAINS.some(domain => name === domain || name.endsWith(`.${domain}`)) ? "public" : "private";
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
  if (relayKind(url) === "public") return `iroh's public relay ${host}`;
  return hostname(url) === hostname(PIKIBUN_RELAY) ? `Pikibun's private relay ${host}` : `the private relay ${host}`;
}

export const MOST_NAMED_RELAYS = 8;

export interface RelayChoice {
  iroh: boolean;
  named: string[];
}

export const IROH_CHOICE: RelayChoice = { iroh: true, named: [] };

export type RelayMode = "iroh" | "named" | "both" | "none";

export function relayMode(choice: RelayChoice): RelayMode {
  return choice.iroh ? (choice.named.length ? "both" : "iroh") : choice.named.length ? "named" : "none";
}

export interface RelayPlace {
  browser?: boolean;
  plainPage?: boolean;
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
  if (relayKind(url) === "public") return "That is one of iroh's public relays: choose iroh's public relays instead of naming it";
  if (place.browser && /^http:/i.test(url) && !place.plainPage) return "A page served over HTTPS reaches only a relay with a certificate: its address starts with https://";
  if (place.browser && hostname(url) === hostname(PIKIBUN_RELAY)) return "relay.pikibun.com carries only the devices its workspaces' logs name, and a browser's key is in no log: it can't carry this browser";
  return undefined;
}

export function relayChoiceProblem(choice: RelayChoice, place: RelayPlace = {}): string | undefined {
  if (choice.named.length > MOST_NAMED_RELAYS) return `Name at most ${MOST_NAMED_RELAYS} relays`;
  for (const url of choice.named) {
    const problem = relayProblem(url, place);
    if (problem) return `${url}: ${problem}`;
  }
  if (place.browser && !choice.iroh && !choice.named.length) return "A browser reaches its peers only through a relay: choose at least one";
  return undefined;
}

export function parseRelayChoice(value: unknown): RelayChoice | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { iroh, named } = value as { iroh?: unknown; named?: unknown };
  if (typeof iroh !== "boolean" || !Array.isArray(named) || named.length > MOST_NAMED_RELAYS) return undefined;
  const urls: string[] = [];
  for (const item of named) {
    const url = typeof item === "string" ? normalRelay(item) : undefined;
    if (!url || relayKind(url) === "public") return undefined;
    if (!urls.includes(url)) urls.push(url);
  }
  return { iroh, named: urls };
}

export function sameRelayChoice(left: RelayChoice, right: RelayChoice): boolean {
  return left.iroh === right.iroh && left.named.length === right.named.length && left.named.every((url, index) => url === right.named[index]);
}

export function choiceRelays(choice: RelayChoice, place: RelayPlace = {}): MeshRelays {
  if (!choice.named.length) return choice.iroh ? (place.browser ? "default" : publicRelays()) : "none";
  return choice.iroh ? [...choice.named, ...IROH_RELAYS] : [...choice.named];
}

export function relaysChoice(relays: MeshRelays): RelayChoice {
  if (relays === "default") return { ...IROH_CHOICE };
  if (relays === "none") return { iroh: false, named: [] };
  const named = relays.filter(url => relayKind(url) !== "public").map(url => normalRelay(url) ?? url);
  return { iroh: relays.some(url => relayKind(url) === "public"), named: [...new Set(named)] };
}

export type HostRelays = "public" | "none" | string[];

export function hostRelays(choice: RelayChoice): HostRelays {
  const relays = choiceRelays(choice);
  return relays === "none" ? "none" : relays === "default" || (choice.iroh && !choice.named.length) ? "public" : [...relays];
}

export const WORKSPACE_RELAYS_SETTING = "relays";

export interface WorkspaceRelays {
  workspace: string;
  name: string;
  relays: string[];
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
  if (!relays.length || relays.length > MOST_NAMED_RELAYS) return undefined;
  const urls: string[] = [];
  for (const item of relays) {
    if (typeof item !== "string" || relayProblem(item)) return undefined;
    const url = normalRelay(item)!;
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

export function workspaceRelaysProblem(given: readonly string[]): string | undefined {
  if (!given.length) return "Name at least one relay, or let members choose theirs";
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
  const from = set.filter(item => item.relays.length);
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

export function relayChoiceSummary(choice: RelayChoice): string {
  const named = choice.named.map(url => relayHost(url) ?? url).join(", ");
  switch (relayMode(choice)) {
    case "iroh": return "iroh's public relays";
    case "named": return named;
    case "both": return `${named}, and iroh's public relays`;
    default: return "No relay: direct paths only";
  }
}
