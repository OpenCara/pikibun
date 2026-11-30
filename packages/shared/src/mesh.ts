import { base64url, canonicalJson, fromBase64url, IDENTITY_KEY } from "./identity.js";

export const MESH_ALPN = "pikibun/mesh/1";

export const meshLimits = {
  messageBytes: 64 * 1024,
  addressBytes: 2048,
  relayUrl: 300,
  directAddresses: 16,
  connections: 64,
  streams: 16,
} as const;

export interface MeshAddress {
  device: string;
  relay?: string;
  direct?: string[];
}

export type MeshRequest = { type: "ping"; nonce: string };

export const meshRequestTypes: readonly MeshRequest["type"][] = ["ping"];

export type MeshResponse =
  | { type: "pong"; nonce: string }
  | { type: "error"; status: number; error: string };

const ADDRESS_PREFIX = "mesh1.";
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const ERROR_TEXT = /^[\x20-\x7e\u00a0-\uffff]{1,300}$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/;
const IPV6 = /^\[([0-9A-Fa-f:]{2,39}|[0-9A-Fa-f:]{2,30}:(?:\d{1,3}\.){3}\d{1,3})\]:(\d{1,5})$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function only(input: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  return required.every(key => key in input) && Object.keys(input).every(key => required.includes(key) || optional.includes(key));
}

function port(text: string): boolean {
  const value = Number(text);
  return value >= 1 && value <= 65535 && String(value) === text;
}

export function validDirectAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false;
  const v4 = IPV4.exec(value);
  if (v4) return v4.slice(1, 5).every(part => Number(part) <= 255 && String(Number(part)) === part) && port(v4[5]!);
  const v6 = IPV6.exec(value);
  return v6 !== null && v6[1]!.includes(":") && port(v6[2]!);
}

export function validRelayUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > meshLimits.relayUrl || /[\s\\\x00-\x1f\x7f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export function parseMeshAddress(value: unknown): MeshAddress | null {
  const input = record(value);
  if (!input || !only(input, ["device"], ["relay", "direct"]) || typeof input.device !== "string" || !IDENTITY_KEY.test(input.device)) return null;
  const address: MeshAddress = { device: input.device };
  if (input.relay !== undefined) {
    if (!validRelayUrl(input.relay)) return null;
    address.relay = input.relay;
  }
  if (input.direct !== undefined) {
    if (!Array.isArray(input.direct) || input.direct.length > meshLimits.directAddresses || !input.direct.every(validDirectAddress)
      || new Set(input.direct).size !== input.direct.length) return null;
    if (input.direct.length) address.direct = [...input.direct];
  }
  return address;
}

export function encodeMeshAddress(address: MeshAddress): string {
  const checked = parseMeshAddress(address);
  if (!checked) throw new Error("Invalid mesh address");
  return `${ADDRESS_PREFIX}${base64url(encoder.encode(canonicalJson(checked)))}`;
}

export function decodeMeshAddress(text: unknown): MeshAddress | null {
  if (typeof text !== "string" || !text.startsWith(ADDRESS_PREFIX) || text.length > ADDRESS_PREFIX.length + Math.ceil(meshLimits.addressBytes * 4 / 3)) return null;
  try {
    const bytes = fromBase64url(text.slice(ADDRESS_PREFIX.length));
    return bytes.length > meshLimits.addressBytes ? null : parseMeshAddress(JSON.parse(decoder.decode(bytes)));
  } catch {
    return null;
  }
}

export function sameMeshAddress(left: MeshAddress | undefined, right: MeshAddress | undefined): boolean {
  if (!left || !right) return left === right;
  return left.device === right.device && left.relay === right.relay
    && [...(left.direct ?? [])].sort().join() === [...(right.direct ?? [])].sort().join();
}

export function meshRequestType(value: unknown): string | null {
  const type = record(value)?.type;
  return typeof type === "string" && /^[a-z][a-z-]{0,31}$/.test(type) ? type : null;
}

export function parseMeshRequest(value: unknown): MeshRequest | null {
  const input = record(value);
  if (!input) return null;
  if (input.type === "ping" && only(input, ["type", "nonce"]) && typeof input.nonce === "string" && NONCE.test(input.nonce)) return { type: "ping", nonce: input.nonce };
  return null;
}

export function parseMeshResponse(value: unknown): MeshResponse | null {
  const input = record(value);
  if (!input) return null;
  if (input.type === "pong" && only(input, ["type", "nonce"]) && typeof input.nonce === "string" && NONCE.test(input.nonce)) return { type: "pong", nonce: input.nonce };
  if (input.type === "error" && only(input, ["type", "status", "error"]) && Number.isInteger(input.status) && (input.status as number) >= 400 && (input.status as number) <= 599
    && typeof input.error === "string" && ERROR_TEXT.test(input.error)) return { type: "error", status: input.status as number, error: input.error };
  return null;
}
