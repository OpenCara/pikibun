import { base64url, fromBase64url } from "../../../packages/shared/src/identity";
import { logDigest } from "../../../packages/shared/src/mesh";
import { operationId, signOperation, verifyOperation, type LogOperation } from "../../../packages/shared/src/mesh-log";
import { resolveUser, userLog, type UserAction } from "../../../packages/shared/src/user-log";
import { deviceKeyOf, newDeviceKey } from "./device-key";

export interface CryptoReport {
  edges: string;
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

const edges: [message: string, publicKey: string, signature: string][] = [
  ["8c93255d71dcab10e8f379c26200f3c7bd5f09d9bc3068d3ef4edeb4853022b6", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a0000000000000000000000000000000000000000000000000000000000000000"],
  ["9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa", "f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43a5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04"],
  ["aebf3f2601a0c8c5d39cc7d8911642f740b78168218da8471772b35f9d35b9ab", "f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa8c4bd45aecaca5b24fb97bc10ac27ac8751a7dfe1baff8b953ec9f5833ca260e"],
  ["9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79", "cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d", "9046a64750444938de19f227bb80485e92b83fdb4b6506c160484c016cc1852f87909e14428a7a1d62e9f22f3d3ad7802db02eb2e688b6c52fcd6648a98bd009"],
  ["e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c", "cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d", "160a1cb0dc9c0258cd0a7d23e94d8fa878bcb1925f2c64246b2dee1796bed5125ec6bc982a269b723e0668e540911a9a6a58921d6925e434ab10aa7940551a09"],
  ["e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c", "cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d", "21122a84e0b5fca4052f5b1235c80a537878b38f3142356b2c2384ebad4668b7e40bc836dac0f71076f9abe3a53f9c03c1ceeeddb658d0030494ace586687405"],
  ["85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40", "442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623", "e96f66be976d82e60150baecff9906684aebb1ef181f67a7189ac78ea23b6c0e547f7690a0e2ddcd04d87dbc3490dc19b3b3052f7ff0538cb68afb369ba3a514"],
  ["85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40", "442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623", "8ce5b96c8f26d0ab6c47958c9e68b937104cd36e13c33566acd2fe8d38aa19427e71f98a473474f2f13f06f97c20d58cc3f54b8bd0d272f42b695dd7e89a8c22"],
  ["9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41", "f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43", "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff03be9678ac102edcd92b0210bb34d7428d12ffc5df5f37e359941266a4e35f0f"],
  ["9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41", "f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43", "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffca8c5b64cd208982aa38d4936621a4775aa233aa0505711d8fdcfdaa943d4908"],
  ["e96b7021eb39c1a163b6da4e3093dcd3f21387da4cc4572be588fafae23c155b", "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", "a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04"],
  ["39a591f5321bbe07fd5a23dc2f39d025d74526615746727ceefd6e82ae65c06f", "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", "a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04"],
];

export async function edgeVerdicts(): Promise<string> {
  let verdicts = "";
  for (const [message, publicKey, signature] of edges) {
    try {
      const key = await crypto.subtle.importKey("raw", unhex(publicKey), ed25519, false, ["verify"]);
      verdicts += await crypto.subtle.verify(ed25519, key, unhex(signature), unhex(message)) ? "1" : "0";
    } catch {
      verdicts += "x";
    }
  }
  return verdicts;
}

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
  return { edges: await edgeVerdicts(), signaturesPerSecond, verificationsPerSecond, bareSeed, privateKeyWithoutPublic: alone.done, errorName: short.name };
}
