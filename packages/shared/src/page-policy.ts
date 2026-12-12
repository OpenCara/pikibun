import { validRelayUrl } from "./mesh.js";
import { MOST_NAMED_RELAYS, PUBLIC_RELAYS } from "./mesh-relays.js";
import { QUICK_TUNNEL_DOMAIN } from "./tunnel.js";

export const PAGE_RELAYS_FILE = "mesh.json";

export const SITE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
});

export function pageRelaysOf(text: string): string[] {
  let named: unknown;
  try { named = (JSON.parse(text) as { relays?: unknown } | null)?.relays; } catch { return []; }
  if (!Array.isArray(named)) return [];
  return named.filter(validRelayUrl).slice(0, MOST_NAMED_RELAYS);
}

export function relaySources(relays: readonly string[]): string[] {
  const sources: string[] = [];
  for (const relay of relays) {
    let origin: string;
    try { origin = new URL(relay).origin; } catch { continue; }
    if (!/^https?:\/\//.test(origin)) continue;
    for (const source of [origin, origin.replace(/^http/, "ws")]) if (!sources.includes(source)) sources.push(source);
  }
  return sources;
}

export function pageContentSecurityPolicy(relays: readonly string[] = []): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://avatars.githubusercontent.com",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    `connect-src 'self' blob: data: ${relaySources([...PUBLIC_RELAYS, ...relays]).join(" ")}`,
    "worker-src 'self' blob:",
    `frame-src 'self' https://*.${QUICK_TUNNEL_DOMAIN}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

export function pagePolicy(): Record<string, string> {
  return { "content-security-policy": pageContentSecurityPolicy(), ...SITE_HEADERS };
}

export function withPageRelays(policy: string, relays: readonly string[]): string {
  const named = relays.filter(validRelayUrl).slice(0, MOST_NAMED_RELAYS);
  if (!named.length) return policy;
  const directives = policy.split(";").map(item => item.trim());
  const index = directives.findIndex(item => item.split(/\s+/)[0]!.toLowerCase() === "connect-src");
  if (index < 0) return policy;
  const sources = directives[index]!.split(/\s+/);
  const added = relaySources(named).filter(source => !sources.includes(source));
  if (!added.length) return policy;
  directives[index] = [...sources, ...added].join(" ");
  return directives.join("; ");
}
