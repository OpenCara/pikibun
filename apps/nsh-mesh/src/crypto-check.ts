import { base64url, fromBase64url } from "../../../packages/shared/src/identity";
import { logDigest } from "../../../packages/shared/src/mesh";
import { operationId, signOperation, verifyOperation, type LogOperation } from "../../../packages/shared/src/mesh-log";
import { resolveUser, userLog, type UserAction } from "../../../packages/shared/src/user-log";
import { deviceKeyOf, newDeviceKey } from "./device-key";

export interface CryptoReport {
  signaturesPerSecond: number;
  verificationsPerSecond: number;
  bareSeed: "signs and exports" | "signs, but doesn't export" | "imports, but doesn't sign" | "doesn't import";
  privateKeyWithoutPublic: boolean;
  errorName: string;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
const unhex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], pair => Number.parseInt(pair, 16));
const ed25519 = { name: "Ed25519" } as const;
const PKCS8_SEED = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];

const vectors = [
  {
    secret: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
    publicKey: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
    message: "",
    signature: "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
  },
  {
    secret: "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
    publicKey: "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
    message: "72",
    signature: "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
  },
  {
    secret: "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
    publicKey: "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
    message: "af82",
    signature: "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a",
  },
];

function holds(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

async function attempt(work: () => Promise<unknown>): Promise<{ done: boolean; name: string }> {
  try {
    await work();
    return { done: true, name: "" };
  } catch (error) {
    return { done: false, name: error instanceof Error ? error.name : typeof error };
  }
}

export async function checkCrypto(rounds = 200): Promise<CryptoReport> {
  holds(hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("abc")))) === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "SHA-256 of \"abc\" is wrong");
  holds(await logDigest(["b", "a"]) === await logDigest(["a", "b"]), "A log's digest depends on the order its operations are named in");

  for (const vector of vectors) {
    const key = await deviceKeyOf(unhex(vector.secret), base64url(unhex(vector.publicKey)));
    const message = unhex(vector.message);
    holds(hex(new Uint8Array(await crypto.subtle.sign(ed25519, key.signing, message))) === vector.signature, "An Ed25519 signature differs from RFC 8032's");
    const verifying = await crypto.subtle.importKey("raw", unhex(vector.publicKey), ed25519, false, ["verify"]);
    holds(await crypto.subtle.verify(ed25519, verifying, unhex(vector.signature), message), "RFC 8032's signature didn't verify");
    const forged = unhex(vector.signature);
    forged[0] = forged[0]! ^ 1;
    holds(!await crypto.subtle.verify(ed25519, verifying, forged, message), "A changed signature verified");
    holds(!await crypto.subtle.verify(ed25519, verifying, unhex(vector.signature), Uint8Array.from([...message, 0])), "A signature verified for another message");
  }

  const [first, second] = [await newDeviceKey(), await newDeviceKey()];
  holds(first.publicKey !== second.publicKey && first.secret.length === 32, "Two new device keys are one");
  const at = "2026-11-30T00:00:00.000Z";
  const founding: LogOperation<UserAction> = { device: first.publicKey, seen: [], at, action: { type: "found", kind: "user", rules: 1, nonce: "mesh-native-proof-nonce", device: { kind: "app", name: "A phone" } } };
  const root = await signOperation(first.signing, founding, userLog);
  holds(root.id === await operationId(root.operation) && /^[A-Za-z0-9_-]{43}$/.test(root.id), "An operation isn't named by its hash");
  const enrol = await signOperation(first.signing, { log: root.id, device: first.publicKey, seen: [root.id], at, action: { type: "enrol", device: second.publicKey, kind: "app", name: "A tablet" } }, userLog);
  const state = resolveUser(root.id, [await verifyOperation(JSON.parse(JSON.stringify(enrol)), userLog), await verifyOperation(root, userLog)]);
  holds(state.devices.map(device => device.key).join() === [first.publicKey, second.publicKey].join(), "A signed log of two devices doesn't resolve to them");
  const refusals = await Promise.all([
    attempt(() => verifyOperation({ ...enrol, operation: { ...enrol.operation, at: "2026-11-30T00:00:01.000Z" } }, userLog)),
    attempt(() => verifyOperation({ ...enrol, operation: { ...enrol.operation, device: second.publicKey } }, userLog)),
    attempt(() => signOperation(second.signing, founding, userLog)),
  ]);
  holds(refusals.every(refusal => !refusal.done), "An operation that was changed, or signed by another key than it names, was taken");

  const message = new TextEncoder().encode("pikibun log v1\n{}");
  const verifying = await crypto.subtle.importKey("raw", fromBase64url(first.publicKey), ed25519, false, ["verify"]);
  let started = performance.now();
  let signature = new Uint8Array(64);
  for (let round = 0; round < rounds; round++) signature = new Uint8Array(await crypto.subtle.sign(ed25519, first.signing, message));
  const signaturesPerSecond = Math.round(rounds * 1000 / Math.max(1, performance.now() - started));
  started = performance.now();
  for (let round = 0; round < rounds; round++) holds(await crypto.subtle.verify(ed25519, verifying, signature, message), "A signature stopped verifying");
  const verificationsPerSecond = Math.round(rounds * 1000 / Math.max(1, performance.now() - started));

  const seed = unhex(vectors[0]!.secret);
  let bareSeed: CryptoReport["bareSeed"] = "doesn't import";
  let imported: CryptoKey | undefined;
  if ((await attempt(async () => { imported = await crypto.subtle.importKey("pkcs8", Uint8Array.from([...PKCS8_SEED, ...seed]), ed25519, true, ["sign"]); })).done && imported) {
    const key = imported;
    const signs = await attempt(async () => holds(hex(new Uint8Array(await crypto.subtle.sign(ed25519, key, new Uint8Array(0)))) === vectors[0]!.signature, "A bare seed signs otherwise"));
    const exports = await attempt(async () => holds((await crypto.subtle.exportKey("jwk", key) as { x?: unknown }).x === base64url(unhex(vectors[0]!.publicKey)), "A bare seed exports another public key"));
    bareSeed = !signs.done ? "imports, but doesn't sign" : exports.done ? "signs and exports" : "signs, but doesn't export";
  }
  const alone = await attempt(() => crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", d: base64url(seed) }, ed25519, false, ["sign"]));
  const short = await attempt(() => crypto.subtle.importKey("raw", new Uint8Array(31), ed25519, false, ["verify"]));
  holds(!short.done, "A public key of 31 bytes was imported");
  return { signaturesPerSecond, verificationsPerSecond, bareSeed, privateKeyWithoutPublic: alone.done, errorName: short.name };
}
