import { base64url } from "./identity.js";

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
