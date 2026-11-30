import { base64url } from "../../shared/src/identity.js";
import { decodeMeshAddress, MESH_ALPN } from "../../shared/src/mesh.js";
import { signOperation, verifyOperation, type LogEntry } from "../../shared/src/mesh-log.js";
import { userLog, type UserAction } from "../../shared/src/user-log.js";
import { BrowserDevice, connectionSecret, ed25519Supported, verifyConnectionProof, type ConnectionChallenge, type ConnectionProof } from "../src/browser-device.js";
import { browserTransport, loadMeshWasm } from "../src/transport.js";
import { dial, exchange } from "./client.js";

interface Report {
  userAgent: string;
  supported?: boolean;
  device?: { publicKey: string; created: boolean; createdAt: string; extractable: boolean; exports: Record<string, string> };
  operation?: LogEntry<UserAction>;
  signMs?: number;
  proof?: { challenge: ConnectionChallenge; proof: ConnectionProof; verifiedHere: boolean; hostTook?: string; roundTripsMs: number; again: string };
  storage?: { openedTogether: { keys: number; made: number }; exportable: string; mismatched: string };
  withoutEd25519?: { supported: boolean; opening: string; verifying: string };
  done: boolean;
  error?: string;
}

const params = new URLSearchParams(location.search);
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

async function storage(): Promise<NonNullable<Report["storage"]>> {
  const raw = async (key: CryptoKey) => base64url(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
  const together = "pikibun-mesh-proof-together";
  await settled(indexedDB.deleteDatabase(together));
  const opened = await Promise.all(Array.from({ length: 6 }, () => BrowserDevice.open({ database: together })));
  await opened[0]!.forget();
  const exportable = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const [kept, other] = await Promise.all([0, 1].map(() => crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as Promise<CryptoKeyPair>));
  const createdAt = new Date().toISOString();
  return {
    openedTogether: { keys: new Set(opened.map(device => device.publicKey)).size, made: opened.filter(device => device.created).length },
    exportable: await planted("pikibun-mesh-proof-exportable", { version: 1, publicKey: await raw(exportable.publicKey), privateKey: exportable.privateKey, createdAt }),
    mismatched: await planted("pikibun-mesh-proof-mismatched", { version: 1, publicKey: await raw(other!.publicKey), privateKey: kept!.privateKey, createdAt }),
  };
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

  const host = decodeMeshAddress(params.get("standin"));
  if (host) {
    state.textContent = "Proving this browser's key on a connection made with another";
    const relays = (params.get("relay") ?? "default") === "default" ? "default" as const : params.get("relay")!.split(",");
    const endpoint = await browserTransport(loadMeshWasm({ module: new URL("./pkg/mesh_wasm.js", location.href) })).open({ secret: connectionSecret(), alpn: MESH_ALPN, relays });
    try {
      const connection = await dial(endpoint, host, 30_000);
      const asked = performance.now();
      const { nonce } = await exchange(connection, { type: "challenge" }) as { nonce: string };
      const challenge = { connection: base64url(endpoint.key), host: base64url(connection.peer), nonce };
      const proof = await device.prove(challenge);
      const answer = await exchange(connection, { type: "device", ...proof }) as { type: string; device?: string };
      const roundTripsMs = Math.round(performance.now() - asked);
      const again = await exchange(connection, { type: "device", ...proof }) as { type: string };
      report.proof = {
        challenge, proof, verifiedHere: await verifyConnectionProof(proof, challenge) === device.publicKey, roundTripsMs, again: again.type,
        ...(answer.type === "ok" && answer.device ? { hostTook: answer.device } : {}),
      };
      connection.close();
    } finally {
      await endpoint.close();
    }
  }

  state.textContent = "What the browser's storage is trusted with";
  report.storage = await storage();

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
