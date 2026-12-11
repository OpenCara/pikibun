import { describe, expect, test } from "nsh/test";
import { networkSignature, watchNetworks } from "../src/lib/mesh-engine";

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

describe("the app's networks", () => {
  test("are named by their interfaces and addresses, in no particular order, and by nothing where the module can't list them", () => {
    const wifi = { name: "wlan0", kind: "wifi", address: "192.168.1.20", prefix: 24 };
    const cellular = { name: "rmnet0", kind: "cellular", address: "10.12.0.7", prefix: 30 };
    expect(networkSignature({ networks: () => [wifi, cellular] })).toBe(networkSignature({ networks: () => [cellular, wifi] }));
    expect(networkSignature({ networks: () => [cellular] })).not.toBe(networkSignature({ networks: () => [wifi, cellular] }));
    expect(networkSignature({ networks: () => [] })).toBe("");
    expect(networkSignature({})).toBe(undefined);
    expect(networkSignature({ networks: () => { throw new Error("no interfaces"); } })).toBe(undefined);
  });

  test("tell of a change once, not while the app is in the background, and never where they can't be listed", async () => {
    let current = "wlan0 192.168.1.20/24";
    let background = false;
    let told = 0;
    const stop = watchNetworks(() => current, () => { told++; }, { everyMs: 10, paused: () => background });
    await wait(100);
    expect(told).toBe(0);
    current = "rmnet0 10.12.0.7/30";
    await wait(100);
    expect(told).toBe(1);
    background = true;
    current = "wlan0 192.168.7.3/24";
    await wait(100);
    expect(told).toBe(1);
    background = false;
    await wait(100);
    expect(told).toBe(2);
    stop();
    current = "";
    await wait(100);
    expect(told).toBe(2);

    let unlisted = 0;
    watchNetworks(() => undefined, () => { unlisted++; }, { everyMs: 10 })();
    expect(unlisted).toBe(0);
  });
});
