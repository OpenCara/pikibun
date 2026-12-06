import { host, platform, signal, Storage } from "nsh";
import { parseRelayChoice, type RelayChoice, type RelayPlace } from "../../../../packages/shared/src/mesh-relays";

export const RELAYS_KEY = "pikibun.relays";

export const deviceRelayChoice = signal<RelayChoice | undefined>(undefined);
export const deviceRelaysLoaded = signal(false);

let loading: Promise<RelayChoice | undefined> | undefined;

export function storedRelayChoice(): Promise<RelayChoice | undefined> {
  loading ??= Storage.getItem(RELAYS_KEY).catch(() => null).then(text => {
    let value: unknown;
    try { value = text ? JSON.parse(text) : undefined; } catch { value = undefined; }
    const choice = parseRelayChoice(value);
    deviceRelayChoice.set(choice);
    deviceRelaysLoaded.set(true);
    return choice;
  });
  return loading;
}

export async function saveRelayChoice(choice: RelayChoice | undefined): Promise<void> {
  await (choice ? Storage.setItem(RELAYS_KEY, JSON.stringify(choice)) : Storage.removeItem(RELAYS_KEY));
  loading = Promise.resolve(choice);
  deviceRelayChoice.set(choice);
  deviceRelaysLoaded.set(true);
}

export function forgetLoadedRelays(): void {
  loading = undefined;
  deviceRelaysLoaded.set(false);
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
