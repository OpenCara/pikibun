import { base64url } from "../../shared/src/identity.js";
import { signsAsItsDevice } from "../../shared/src/mesh-keys.js";
import { signOperation, verifyOperation, type LogEntry } from "../../shared/src/mesh-log.js";
import { verifyConnectionProof, type ConnectionChallenge, type ConnectionProof } from "../../shared/src/mesh-proof.js";
import { userLog, type UserAction } from "../../shared/src/user-log.js";
import { keepContract, logStorageContract } from "../../../tests/helpers/mesh-storage-contract.js";
import { openDatabase } from "../src/browser-database.js";
import { BrowserDevice, ed25519Supported } from "../src/browser-device.js";
import { browserStorage } from "../src/browser-storage.js";

interface Report {
  userAgent: string;
  supported?: boolean;
  device?: { publicKey: string; created: boolean; createdAt: string; extractable: boolean; exports: Record<string, string> };
  operation?: LogEntry<UserAction>;
  signMs?: number;
  proof?: { challenge: ConnectionChallenge; proof: ConnectionProof; verifiedHere: boolean; signsAsItsDevice: boolean; proveMs: number };
  storage?: { openedTogether: { keys: number; made: number }; exportable: string; mismatched: string; upgraded: string; held: { whileHeld: string; afterwards: string; pastItsWait: string } };
  kept?: { contractMs: number; operations: number; twoAtOnce: boolean };
  withoutEd25519?: { supported: boolean; opening: string; verifying: string };
  done: boolean;
  error?: string;
}

const params = new URLSearchParams(location.search);
const KEEPING = "pikibun-mesh-proof-keeping";
const report: Report = { userAgent: navigator.userAgent, done: false };
const shown = document.getElementById("report")!;
const state = document.getElementById("state")!;
Object.assign(globalThis, { proof: report });

const said = (error: unknown) => error instanceof Error ? `${error.name}: ${error.message}` : String(error);

async function withoutEd25519<T>(work: () => Promise<T>): Promise<T> {
  const subtle = SubtleCrypto.prototype as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const named = (algorithm: unknown) => (typeof algorithm === "string" ? algorithm : (algorithm as { name?: string } | null)?.name) === "Ed25519";
  const saved = { generateKey: subtle.generateKey!, importKey: subtle.importKey!, sign: subtle.sign!, verify: subtle.verify! };
  const refusing = (original: (...args: unknown[]) => Promise<unknown>, at: number) => function (this: SubtleCrypto, ...args: unknown[]) {
    return named(args[at]) ? Promise.reject(new DOMException("Algorithm: Unrecognized name", "NotSupportedError")) : original.apply(this, args);
  };
  Object.assign(subtle, { generateKey: refusing(saved.generateKey, 0), importKey: refusing(saved.importKey, 2), sign: refusing(saved.sign, 0), verify: refusing(saved.verify, 0) });
  try { return await work(); }
  finally { Object.assign(subtle, saved); }
}

function settled<T>(request: IDBRequest<T> | IDBOpenDBRequest): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error);
  });
}

async function planted(name: string, record: unknown): Promise<string> {
  await settled(indexedDB.deleteDatabase(name));
  const opening = indexedDB.open(name, 1);
  opening.onupgradeneeded = () => { opening.result.createObjectStore("keys"); };
  const db = await settled<IDBDatabase>(opening);
  await settled(db.transaction("keys", "readwrite").objectStore("keys").put(record, "device"));
  db.close();
  const device = await BrowserDevice.open({ database: name });
  const result = device.created && device.publicKey !== (record as { publicKey: string }).publicKey && !device.signingKey.extractable ? "replaced" : "kept";
  await device.forget();
  return result;
}

const pause = (milliseconds: number) => new Promise<void>(resolve => { setTimeout(resolve, milliseconds); });

async function heldByAnother(): Promise<NonNullable<Report["storage"]>["held"]> {
  const older = async (name: string): Promise<IDBDatabase> => {
    await settled(indexedDB.deleteDatabase(name));
    const opening = indexedDB.open(name, 1);
    opening.onupgradeneeded = () => { opening.result.createObjectStore("keys"); };
    return settled<IDBDatabase>(opening);
  };
  const first = await older("pikibun-mesh-proof-held");
  const opening = openDatabase("pikibun-mesh-proof-held");
  const whileHeld = await Promise.race([opening.then(() => "opened", error => `failed, ${said(error)}`), pause(300).then(() => "waiting")]);
  first.close();
  const afterwards = await Promise.race([
    opening.then(database => {
      const stores = [...database.objectStoreNames].sort().join();
      database.close();
      return stores;
    }, error => `failed, ${said(error)}`),
    pause(5_000).then(() => "still waiting"),
  ]);
  const second = await older("pikibun-mesh-proof-held-long");
  const pastItsWait = await Promise.race([
    openDatabase("pikibun-mesh-proof-held-long", 200).then(database => {
      database.close();
      return "opened";
    }, said),
    pause(3_000).then(() => "never gave up"),
  ]);
  second.close();
  return { whileHeld, afterwards, pastItsWait };
}

async function storage(): Promise<NonNullable<Report["storage"]>> {
  const raw = async (key: CryptoKey) => base64url(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
  const together = "pikibun-mesh-proof-together";
  await settled(indexedDB.deleteDatabase(together));
  const opened = await Promise.all(Array.from({ length: 6 }, () => BrowserDevice.open({ database: together })));
  await opened[0]!.forget();
  const exportable = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const [kept, other] = await Promise.all([0, 1].map(() => crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as Promise<CryptoKeyPair>));
  const createdAt = new Date().toISOString();
  const older = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as CryptoKeyPair;
  const olderKey = await raw(older.publicKey);
  const upgraded = "pikibun-mesh-proof-upgraded";
  await settled(indexedDB.deleteDatabase(upgraded));
  const opening = indexedDB.open(upgraded, 1);
  opening.onupgradeneeded = () => { opening.result.createObjectStore("keys"); };
  const db = await settled<IDBDatabase>(opening);
  await settled(db.transaction("keys", "readwrite").objectStore("keys").put({ version: 1, publicKey: olderKey, privateKey: older.privateKey, createdAt }, "device"));
  db.close();
  const found = await BrowserDevice.open({ database: upgraded });
  const again = browserStorage({ database: upgraded });
  await again.keep.write("person.json", "kept beside the key");
  const besides = await again.keep.read("person.json");
  again.close();
  await found.forget();
  return {
    openedTogether: { keys: new Set(opened.map(device => device.publicKey)).size, made: opened.filter(device => device.created).length },
    exportable: await planted("pikibun-mesh-proof-exportable", { version: 1, publicKey: await raw(exportable.publicKey), privateKey: exportable.privateKey, createdAt }),
    mismatched: await planted("pikibun-mesh-proof-mismatched", { version: 1, publicKey: await raw(other!.publicKey), privateKey: kept!.privateKey, createdAt }),
    upgraded: !found.created && found.publicKey === olderKey && besides === "kept beside the key" ? "kept" : "lost",
    held: await heldByAnother(),
  };
}

async function keeping(): Promise<NonNullable<Report["kept"]>> {
  await settled(indexedDB.deleteDatabase(KEEPING));
  const [one, other] = [browserStorage({ database: KEEPING }), browserStorage({ database: KEEPING })];
  try {
    const began = performance.now();
    await keepContract(one.keep);
    await logStorageContract(one.logs, 20);
    const contractMs = Math.round(performance.now() - began);
    const made = await Promise.all([one.keep.create("person.json", "one"), other.keep.create("person.json", "other")]);
    await Promise.all(Array.from({ length: 40 }, (_, index) => (index % 2 ? one : other).logs.write("L".repeat(43), String(index).padStart(43, "0"), `operation ${index}`)));
    const operations = (await other.logs.ids("L".repeat(43))).length;
    const stamps = [await one.logs.stamp("L".repeat(43)), await other.logs.stamp("L".repeat(43))];
    if (stamps[0] !== stamps[1] || stamps[0] === undefined) throw new Error("Two connections to one database gave a log two stamps");
    await one.logs.write("L".repeat(43), "0".repeat(43), "operation 0");
    if (await one.logs.stamp("L".repeat(43)) !== stamps[0]) throw new Error("Writing an operation that is there changed its log's stamp");
    await one.clear();
    if ((await other.logs.logs()).length || await other.keep.read("person.json") !== undefined) throw new Error("What was cleared is still kept");
    return { contractMs, operations, twoAtOnce: made.filter(Boolean).length === 1 };
  } finally {
    one.close();
    other.close();
  }
}

async function run(): Promise<void> {
  state.textContent = "Making or finding this browser's key";
  report.supported = await ed25519Supported();
  const device = await BrowserDevice.open();
  const exports: Record<string, string> = {};
  for (const format of ["pkcs8", "jwk", "raw"] as const) {
    exports[format] = await crypto.subtle.exportKey(format, device.signingKey).then(() => "exported", error => `refused, ${said(error)}`);
  }
  report.device = { publicKey: device.publicKey, created: device.created, createdAt: device.createdAt, extractable: device.signingKey.extractable, exports };

  const log = "L".repeat(43);
  const operation = { log, device: device.publicKey, seen: [log], at: new Date().toISOString(), action: { type: "setting", key: "name", value: "Signed by a key that can't be exported" } as UserAction };
  const started = performance.now();
  for (let index = 0; index < 50; index++) report.operation = await signOperation(device.signingKey, operation, userLog);
  report.signMs = Math.round((performance.now() - started) / 50 * 100) / 100;
  await verifyOperation(JSON.parse(JSON.stringify(report.operation)), userLog);

  state.textContent = "Signing that a connection's key is this browser's";
  const challenge: ConnectionChallenge = { connection: base64url(crypto.getRandomValues(new Uint8Array(32))), host: base64url(crypto.getRandomValues(new Uint8Array(32))), nonce: base64url(crypto.getRandomValues(new Uint8Array(16))) };
  const proving = performance.now();
  let proof = await device.prove(challenge);
  for (let index = 1; index < 50; index++) proof = await device.prove(challenge);
  report.proof = {
    challenge, proof, verifiedHere: await verifyConnectionProof(proof, challenge) === device.publicKey, signsAsItsDevice: await signsAsItsDevice(device.prover()),
    proveMs: Math.round((performance.now() - proving) / 50 * 100) / 100,
  };

  state.textContent = "What the browser's storage is trusted with";
  report.storage = await storage();

  state.textContent = "Keeping logs and a device's few things in IndexedDB";
  report.kept = await keeping();

  state.textContent = "As a browser with no Ed25519 in WebCrypto";
  const good = JSON.parse(JSON.stringify(report.operation)) as unknown;
  report.withoutEd25519 = await withoutEd25519(async () => ({
    supported: await ed25519Supported(),
    opening: await BrowserDevice.open({ database: "pikibun-mesh-proof-none" }).then(() => "made a key", said),
    verifying: await verifyOperation(good, userLog).then(() => "verified", said),
  }));
  if (params.get("forget")) await device.forget();
  report.done = true;
}

run().catch((error: unknown) => { report.error = said(error); }).finally(() => {
  state.textContent = report.error ? `Failed: ${report.error}` : "Done";
  shown.textContent = JSON.stringify(report, null, 2);
  document.title = report.error ? "failed" : "done";
});
