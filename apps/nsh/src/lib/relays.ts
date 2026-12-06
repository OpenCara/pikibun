import { host, platform, Storage } from "nsh";
import type { RelayPlace } from "../../../../packages/shared/src/mesh-relays";

export const RETIRED_RELAYS_KEY = "pikibun.relays";

export function forgetRetiredRelays(): void {
  void Storage.removeItem(RETIRED_RELAYS_KEY).catch(() => undefined);
}

let plain: Promise<boolean> | undefined;

export async function relayPlace(browser: boolean): Promise<RelayPlace> {
  if (!browser) return {};
  plain ??= (async () => {
    if (platform.os !== "web") return false;
    try { return /^http:/i.test(host.available() ? String(await host.call<string>("page.base", {})) : ""); } catch { return false; }
  })();
  return { browser: true, plainPage: await plain };
}
