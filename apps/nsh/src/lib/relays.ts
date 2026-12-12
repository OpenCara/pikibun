import { host, platform, Storage } from "nsh";
import { localRelay, type RelayPlace } from "../../../../packages/shared/src/mesh-relays";

export const RETIRED_RELAYS_KEY = "pikibun.relays";

export function forgetRetiredRelays(): void {
  void Storage.removeItem(RETIRED_RELAYS_KEY).catch(() => undefined);
}

let base: Promise<string> | undefined;

export async function relayPlace(browser: boolean): Promise<RelayPlace> {
  if (!browser) return {};
  base ??= (async () => {
    if (platform.os !== "web") return "";
    try { return host.available() ? String(await host.call<string>("page.base", {})) : ""; } catch { return ""; }
  })();
  const page = await base;
  return { browser: true, plainPage: /^http:/i.test(page), ...(/^https?:/i.test(page) && localRelay(page) ? { local: true } : {}) };
}
