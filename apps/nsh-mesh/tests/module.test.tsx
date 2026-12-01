import { expect, open, test } from "nsh/test";
import { Mesh } from "pikibun-mesh";
import { encodeMeshCode } from "../../../packages/shared/src/mesh";

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
const unhex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], pair => Number.parseInt(pair, 16));
const shown = (app: { texts(): string[] }) => app.texts().flatMap(text => text.split("\n"));

test("the module is linked, and derives a device's public key from its secret", () => {
  expect(Mesh.available()).toBe(true);
  expect(Mesh.irohVersion()).toBe("1.5.0");
  expect(hex(Mesh.publicKey(unhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")))).toBe("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
  expect(() => Mesh.publicKey(new Uint8Array(31))).toThrow("32 bytes");
});

test("an endpoint takes only a whole key, a protocol and addresses it can read", async () => {
  const opening = (options: Partial<Parameters<typeof Mesh.open>[0]>) => Promise.resolve().then(() => Mesh.open({ secret: new Uint8Array(32).fill(7), alpn: "pikibun/mesh/1", relays: [], bind: "127.0.0.1:0", ...options }));
  await expect(opening({ secret: new Uint8Array(31) })).rejects.toThrow("32 bytes");
  await expect(opening({ alpn: "" })).rejects.toThrow("protocol");
  await expect(opening({ relays: ["not a relay"] })).rejects.toThrow("relay");
  await expect(opening({ bind: "localhost" })).rejects.toThrow("ip:port");
});

test("an endpoint opens only with the network a test gave the app", async () => {
  const code = encodeMeshCode({ kind: "enrol", address: { device: "A".repeat(43), direct: ["127.0.0.1:9"] }, secret: "A".repeat(24), person: "B".repeat(43) });
  const app = await open("../App.tsx", { storage: { proof: JSON.stringify({ code, seeds: 0, relays: "none", bind: "127.0.0.1:0" }) } });
  await app.waitUntil(() => shown(app).some(text => text.startsWith("proof: ")), { timeout: 30_000 });
  expect(shown(app).find(text => text.startsWith("proof: "))).toContain("proof: failed: pikibun-mesh: a test's app reaches the network only with");
  expect(shown(app).some(text => text.startsWith("ping: "))).toBe(false);
});
