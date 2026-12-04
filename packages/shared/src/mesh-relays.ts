export const PIKIBUN_RELAY = "https://relay.pikibun.com/";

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
