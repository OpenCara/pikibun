import { ApiError } from "./api";
import { createMeshDoor, type MeshDoor } from "./mesh-api";
import { MeshClient, type FollowedView } from "./mesh-client";
import { MeshError, type MeshRelays } from "../../shared/src/mesh-endpoint";
import { validRelayUrl } from "../../shared/src/mesh";
import type { LogStorage, MeshKeep, MeshStorage } from "../../shared/src/mesh-storage";
import type { MeshTransport } from "../../shared/src/mesh-transport";

const DATABASE = "pikibun-mesh-app";
const OPERATIONS = "operations";
const LOGS = "logs";
const KEEP = "keep";

type Answer = { ok: true; value: unknown } | { ok: false; status: number; code: string; message: string };

function settled<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("This browser's storage refused"));
  });
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("This browser's storage refused"));
    transaction.onabort = () => reject(transaction.error ?? new Error("This browser's storage gave up"));
  });
}

function opened(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("This browser keeps nothing for a page, so it can't be one of your devices. A private window may be why."));
  const request = indexedDB.open(DATABASE, 1);
  request.onupgradeneeded = () => {
    for (const name of [OPERATIONS, LOGS, KEEP]) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
  };
  return settled(request);
}

interface LogRecord { stamp: number; count: number }

export function browserStorage(database: IDBDatabase): MeshStorage {
  const within = (log: string) => IDBKeyRange.bound(`${log}/`, `${log}/\uffff`);
  const logs: LogStorage = {
    async logs() {
      const store = database.transaction(LOGS).objectStore(LOGS);
      const [names, records] = await Promise.all([settled(store.getAllKeys()), settled(store.getAll() as IDBRequest<LogRecord[]>)]);
      return names.flatMap((name, index) => (typeof name === "string" && records[index]!.count > 0 ? [name] : []));
    },
    async stamp(log) {
      const record = await settled(database.transaction(LOGS).objectStore(LOGS).get(log) as IDBRequest<LogRecord | undefined>);
      return record && record.count > 0 ? String(record.stamp) : undefined;
    },
    async ids(log) {
      const keys = await settled(database.transaction(OPERATIONS).objectStore(OPERATIONS).getAllKeys(within(log)));
      return keys.map(key => String(key).slice(log.length + 1));
    },
    async read(log, id) {
      const text = await settled(database.transaction(OPERATIONS).objectStore(OPERATIONS).get(`${log}/${id}`) as IDBRequest<unknown>);
      return typeof text === "string" ? text : undefined;
    },
    async write(log, id, text) {
      const transaction = database.transaction([OPERATIONS, LOGS], "readwrite");
      const done = finished(transaction);
      const operations = transaction.objectStore(OPERATIONS);
      if (await settled(operations.get(`${log}/${id}`)) === undefined) {
        operations.put(text, `${log}/${id}`);
        const records = transaction.objectStore(LOGS);
        const record = await settled(records.get(log) as IDBRequest<LogRecord | undefined>);
        records.put({ stamp: (record?.stamp ?? 0) + 1, count: (record?.count ?? 0) + 1 } satisfies LogRecord, log);
      }
      await done;
    },
    async forget(log) {
      const transaction = database.transaction([OPERATIONS, LOGS], "readwrite");
      const done = finished(transaction);
      transaction.objectStore(OPERATIONS).delete(within(log));
      const records = transaction.objectStore(LOGS);
      const record = await settled(records.get(log) as IDBRequest<LogRecord | undefined>);
      records.put({ stamp: (record?.stamp ?? 0) + 1, count: 0 } satisfies LogRecord, log);
      await done;
    },
  };
  const keep: MeshKeep = {
    async read(name) {
      const text = await settled(database.transaction(KEEP).objectStore(KEEP).get(name) as IDBRequest<unknown>);
      return typeof text === "string" ? text : undefined;
    },
    async write(name, text) {
      const transaction = database.transaction(KEEP, "readwrite");
      const done = finished(transaction);
      transaction.objectStore(KEEP).put(text, name);
      await done;
    },
    async create(name, text) {
      const transaction = database.transaction(KEEP, "readwrite");
      const done = finished(transaction);
      const store = transaction.objectStore(KEEP);
      const free = await settled(store.get(name)) === undefined;
      if (free) store.put(text, name);
      await done;
      return free;
    },
    async remove(name) {
      const transaction = database.transaction(KEEP, "readwrite");
      const done = finished(transaction);
      const store = transaction.objectStore(KEEP);
      const there = await settled(store.get(name)) !== undefined;
      if (there) store.delete(name);
      await done;
      return there;
    },
  };
  return { logs, keep };
}

async function relays(): Promise<MeshRelays> {
  let named: unknown;
  try {
    const response = await fetch(new URL("mesh.json", document.baseURI), { cache: "no-store" });
    if (!response.ok) return "default";
    named = (await response.json() as { relays?: unknown } | null)?.relays;
  } catch {
    return "default";
  }
  if (named === undefined) return "default";
  if (!Array.isArray(named) || !named.length || !named.every(validRelayUrl)) throw new Error("This page's mesh.json names its relays as a list of https:// addresses, and this one doesn't.");
  return named as string[];
}

function refusal(error: unknown): Answer {
  if (error instanceof ApiError) return { ok: false, status: error.status, code: error.code, message: error.message };
  if (error instanceof MeshError) return { ok: false, status: error.status, code: error.status === 502 || error.status === 504 ? "host_unreachable" : "refused", message: error.message };
  return { ok: false, status: 500, code: "page", message: error instanceof Error && error.message ? error.message : "The page's part of Pikibun failed." };
}

export interface MeshPageEvents {
  changed(): void;
  shown(frame: { id: number; view: FollowedView["view"]; revision: string }): void;
}

export type MeshPage = Record<"open" | "identity" | "enrol" | "found" | "recover" | "api" | "follow" | "unfollow", (args: Record<string, unknown>) => Promise<Answer>>;

export function openMeshPage(events: MeshPageEvents, transport: () => MeshTransport): MeshPage {
  let starting: Promise<{ client: MeshClient; door: MeshDoor }> | undefined;
  const follows = new Map<number, AbortController>();
  const started = (name: string) => {
    starting ??= (async () => {
      if (!await ed25519()) throw new Error("This browser can't be one of your devices: it has no Ed25519 in WebCrypto. Chrome 137, Firefox 129 and Safari 17, or later, do.");
      const storage = browserStorage(await opened());
      const client = await MeshClient.open({ transport: transport(), storage, name, kind: "browser", relays: await relays() });
      client.onChange(() => events.changed());
      return { client, door: createMeshDoor({ client, keep: storage.keep }) };
    })();
    starting.catch(() => { starting = undefined; });
    return starting;
  };
  const running = () => starting ?? Promise.reject(new Error("The page's part of Pikibun wasn't started."));
  const answered = (work: (args: Record<string, unknown>) => Promise<unknown>) => async (args: Record<string, unknown>): Promise<Answer> => {
    try { return { ok: true, value: await work(args ?? {}) }; } catch (error) { return refusal(error); }
  };
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return {
    open: answered(async args => {
      const { client } = await started(text(args.name) || "Pikibun in a browser");
      return { device: client.device, kind: "browser" };
    }),
    identity: answered(async () => (await (await running()).client.identity()) ?? null),
    enrol: answered(async args => (await running()).client.enrol(text(args.code))),
    found: answered(async () => (await running()).client.found()),
    recover: answered(async args => (await running()).client.recover(text(args.code), text(args.person), text(args.from))),
    api: answered(async args => (await running()).door.api(text(args.path), { method: text(args.method) || "GET", ...(args.body !== undefined ? { body: args.body } : {}) })),
    follow: answered(async args => {
      const id = Number(args.id);
      const stop = new AbortController();
      follows.set(id, stop);
      try {
        const end = await (await running()).door.follow(text(args.session), followed => events.shown({ id, view: followed.view, revision: followed.revision }),
          { signal: stop.signal, ...(args.from ? { from: args.from as FollowedView } : {}) });
        return { status: end.status, reason: end.reason };
      } finally {
        follows.delete(id);
      }
    }),
    unfollow: answered(async args => {
      follows.get(Number(args.id))?.abort();
      return null;
    }),
  };
}

async function ed25519(): Promise<boolean> {
  try {
    await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    return true;
  } catch {
    return false;
  }
}
