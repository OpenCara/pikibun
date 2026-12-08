import { irohRelay, relayDescription, relayHost, relayKindLabel } from "./mesh-relays.js";
import type { MeshPath } from "./mesh-transport.js";

export type MeshNetwork = "local" | "lan" | "tailscale" | "zerotier" | "internet";
export type MeshMethod = MeshPath["kind"];

export interface MeshLink {
  method: MeshMethod;
  network?: MeshNetwork;
  address?: string;
  rttMs?: number;
}

export interface MeshInterface {
  network: "tailscale" | "zerotier";
  cidr: string;
}

export interface InterfaceEntry {
  family: string | number;
  cidr?: string | null;
  internal?: boolean;
}

const ADDRESS = /^[^\s\x00-\x1f\x7f]{1,300}$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6 = /^[0-9a-f:.]{2,45}$/i;
const NAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/;
const LAN_SUFFIXES = [".local", ".lan", ".home", ".home.arpa", ".internal", ".localdomain"];
const TAILSCALE_SUFFIXES = [".ts.net", ".beta.tailscale.net"];
const ZEROTIER_SUFFIXES = [".zt"];

export const meshNetworkNames: Record<MeshNetwork, string> = { local: "This computer", lan: "LAN", tailscale: "Tailscale", zerotier: "ZeroTier", internet: "Internet" };
export const meshMethodNames: Record<MeshMethod, string> = { direct: "Direct", relay: "Relay", unknown: "Unknown" };

export function octets(ip: string): number[] | null {
  const found = IPV4.exec(ip);
  if (!found) return null;
  const parts = found.slice(1, 5).map(Number);
  return parts.every((part, index) => part <= 255 && String(part) === found[index + 1]) ? parts : null;
}

export function hextets(ip: string): number[] | null {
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

function hostOf(address: string): string {
  const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(address);
  if (bracketed) return bracketed[1]!;
  const ported = /^([^:[\]]+):\d{1,5}$/.exec(address);
  return (ported ? ported[1]! : address).toLowerCase().replace(/\.$/, "");
}

function relayUrl(text: string): URL | undefined {
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
}

export function pathAddress(kind: MeshMethod, value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const bare = value.trim().replace(/^(?:ip|relay):(?!\/\/)/i, "");
  if (!ADDRESS.test(bare)) return undefined;
  if (kind === "relay") return relayUrl(bare)?.href;
  if (kind !== "direct") return undefined;
  const host = hostOf(bare);
  return octets(host) || hextets(host) ? bare : undefined;
}

function toNumber(four: readonly number[]): number {
  return ((four[0]! << 24) | (four[1]! << 16) | (four[2]! << 8) | four[3]!) >>> 0;
}

function inside(four: readonly number[], cidr: string): boolean {
  const [base, bits] = cidr.split("/");
  const start = octets(base ?? "");
  const width = Number(bits);
  if (!start || !Number.isInteger(width) || width < 8 || width > 32) return false;
  const mask = (0xffffffff << (32 - width)) >>> 0;
  return ((toNumber(four) & mask) >>> 0) === ((toNumber(start) & mask) >>> 0);
}

function networkOfV4(four: readonly number[], interfaces: readonly MeshInterface[]): MeshNetwork {
  const [a, b] = four as [number, number];
  if (a === 127) return "local";
  const hinted = interfaces.find(item => inside(four, item.cidr));
  if (hinted) return hinted.network;
  if (a === 100 && b >= 64 && b <= 127) return "tailscale";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return "lan";
  return "internet";
}

export function meshNetworkOf(address: string, interfaces: readonly MeshInterface[] = []): MeshNetwork | undefined {
  const host = hostOf(address.trim());
  const four = octets(host);
  if (four) return networkOfV4(four, interfaces);
  const six = hextets(host);
  if (six) {
    if (six.slice(0, 5).every(part => part === 0) && six[5] === 0xffff) return networkOfV4([six[6]! >> 8, six[6]! & 0xff, six[7]! >> 8, six[7]! & 0xff], interfaces);
    if (six.slice(0, 7).every(part => part === 0) && six[7] === 1) return "local";
    if (six[0] === 0xfd7a && six[1] === 0x115c && six[2] === 0xa1e0) return "tailscale";
    if (six[0]! >> 8 === 0xfc) return "zerotier";
    if (six[0]! >> 8 === 0xfd && (six[4]! & 0xff) === 0x99 && six[5]! >> 8 === 0x93) return "zerotier";
    if ((six[0]! & 0xfe00) === 0xfc00 || (six[0]! & 0xffc0) === 0xfe80) return "lan";
    return "internet";
  }
  if (!NAME.test(host)) return undefined;
  if (host === "localhost") return "local";
  if (TAILSCALE_SUFFIXES.some(suffix => host.endsWith(suffix))) return "tailscale";
  if (ZEROTIER_SUFFIXES.some(suffix => host.endsWith(suffix))) return "zerotier";
  if (LAN_SUFFIXES.some(suffix => host.endsWith(suffix))) return "lan";
  return undefined;
}

export const LOCAL_ROUTES = 4;

const ROUTE = /^(?:\[([0-9a-fA-F:.]{2,45})\]|(\d{1,3}(?:\.\d{1,3}){3})):(\d{1,5})$/;

export function loopbackAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false;
  const found = ROUTE.exec(value);
  if (!found) return false;
  const port = Number(found[3]);
  if (port < 1 || port > 65535 || String(port) !== found[3]) return false;
  const host = found[1] ?? found[2]!;
  return (octets(host) !== null || hextets(host) !== null) && meshNetworkOf(host) === "local";
}

function linkLocal(address: string): boolean {
  const host = hostOf(address.trim());
  const four = octets(host);
  if (four) return four[0] === 169 && four[1] === 254;
  const six = hextets(host);
  return six !== null && (six[0]! & 0xffc0) === 0xfe80;
}

export function steadyAddresses(direct: readonly string[]): string[] {
  return [...new Set(direct)].filter(address => {
    const network = meshNetworkOf(address);
    return network !== undefined && network !== "internet" && network !== "local" && !linkLocal(address);
  }).sort();
}

export function meshInterfaces(found: Record<string, readonly InterfaceEntry[] | undefined>): MeshInterface[] {
  const hints: MeshInterface[] = [];
  for (const [name, entries] of Object.entries(found)) {
    const network = /^zt|zerotier|^feth\d/i.test(name) ? "zerotier" : /^tailscale/i.test(name) ? "tailscale" : undefined;
    if (!network) continue;
    for (const entry of entries ?? []) {
      if (entry.internal || (entry.family !== "IPv4" && entry.family !== 4) || !entry.cidr || !octets(entry.cidr.split("/")[0] ?? "")) continue;
      if (!hints.some(item => item.cidr === entry.cidr)) hints.push({ network, cidr: entry.cidr });
    }
  }
  return hints;
}

export function meshLink(path: MeshPath, interfaces: readonly MeshInterface[] = []): MeshLink {
  const address = pathAddress(path.kind, path.address);
  let network: MeshNetwork | undefined;
  if (address && path.kind === "direct") network = meshNetworkOf(address, interfaces);
  else if (path.kind === "relay") {
    const host = address ? relayUrl(address)?.hostname.replace(/^\[|\]$/g, "") : undefined;
    network = (host ? meshNetworkOf(host, interfaces) : undefined) ?? "internet";
  }
  return {
    method: path.kind, ...(network ? { network } : {}), ...(address ? { address } : {}),
    ...(typeof path.rttMs === "number" && Number.isFinite(path.rttMs) ? { rttMs: Math.round(path.rttMs) } : {}),
  };
}

export function relayName(address: string | undefined): string | undefined {
  return address && relayUrl(address) ? relayHost(address) : undefined;
}

export function irohRelayLink(link: MeshLink | undefined): boolean {
  return link?.method === "relay" && link.address !== undefined && irohRelay(link.address);
}

export function meshLinkMethod(link: MeshLink): string {
  const relay = link.method === "relay" ? relayName(link.address) : undefined;
  const kind = relay ? ` (${relayKindLabel(link.address!)})` : "";
  const time = link.rttMs === undefined ? "" : `, ${link.rttMs} ms`;
  return `${meshMethodNames[link.method]}${relay ? ` through ${relay}${kind}` : ""}${time}`;
}

export function meshLinkSummary(link: MeshLink): string {
  return link.method === "unknown" ? "Connected by a path iroh didn't name" : `${link.network ? `${meshNetworkNames[link.network]} · ` : ""}${meshLinkMethod(link)}`;
}

export function meshLinkSentence(link: MeshLink): string {
  if (link.method === "relay") return `through ${link.address && relayName(link.address) ? relayDescription(link.address) : "a relay"}`;
  if (link.method !== "direct") return "by a path iroh didn't name";
  const over = link.network === "local" ? " on this computer" : link.network === "internet" ? " over the internet" : link.network === "lan" ? " over the LAN"
    : link.network ? ` over ${meshNetworkNames[link.network]}` : "";
  return `directly${over}${link.address ? ` (${link.address})` : ""}`;
}
