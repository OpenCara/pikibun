import { exists, mkdir, readdir, readFile, rename, rmdir, unlink, writeFile } from "fs/promises";
import nshProcess from "process";
import { lifecycle, platform, Storage, untracked } from "nsh";
import { createMeshDoor } from "../../../../packages/client/src/mesh-api";
import { MeshClient } from "../../../../packages/client/src/mesh-client";
import { base64url } from "../../../../packages/shared/src/identity";
import { keptName, storedLogName, type LogStorage, type MeshKeep, type MeshStorage } from "../../../../packages/shared/src/mesh-storage";
import type { MeshConnection, MeshPath, MeshStream, MeshTransport, MeshTransportEndpoint } from "../../../../packages/shared/src/mesh-transport";
import { publicRelays } from "../../../../packages/shared/src/mesh-relays";
import type { AppMesh } from "./mesh";
import { loadNativeMesh } from "./mesh-module";
import { tailscaleAddresses } from "./nearby";

interface NativeStream {
  write(bytes: Uint8Array): Promise<void>;
  finish(): Promise<void>;
  reset(code: number): void;
  stopped(): Promise<number | null>;
  read(most: number): Promise<Uint8Array | null>;
  stop(code: number): void;
}

interface NativeConnection {
  readonly peer: Uint8Array;
  limitStreams(most: number): void;
  open(): Promise<NativeStream>;
  accept(): Promise<NativeStream>;
  path(): { kind: string; rttMs?: number | null; address?: string | null };
  closed(): Promise<string>;
  close(): void;
}

interface NativeEndpoint {
  readonly key: Uint8Array;
  address(): { relay?: string | null; direct: string[] };
  addressChanged(after: number): Promise<number | null>;
  online?(timeoutMs: number): Promise<boolean>;
  connect(to: { key: Uint8Array; relay?: string | null; direct: string[] }): Promise<NativeConnection>;
  accept(): Promise<{ accept(): Promise<NativeConnection>; refuse(): void } | null>;
  networkChanged(): Promise<void>;
  close(): Promise<void>;
}

export interface NativeMesh {
  available(): boolean;
  irohVersion(): string;
  publicKey(secret: Uint8Array): Uint8Array;
  networks?(): { name: string; kind: string; address: string; prefix: number }[];
  open(options: { secret: Uint8Array; alpn: string; relays?: string[] | null; relayTokens?: string[] | null; bind?: string | null; streams?: number | null }): Promise<NativeEndpoint>;
}

const NETWORK_POLL_MS = 2_000;

export const PRIVATE_FOLDER = { recursive: true, mode: 0o700 } as const;

export const NOT_LINKED = "This build of Pikibun carries no way onto the mesh: it was built without the module that holds iroh. Open Pikibun in a browser, or build it with the module.";

export async function nativeMesh(): Promise<NativeMesh> {
  const loaded = await loadNativeMesh().catch(() => ({} as { Mesh?: NativeMesh }));
  if (!loaded.Mesh?.available()) throw new Error(NOT_LINKED);
  return loaded.Mesh;
}

const settled = (work: Promise<unknown>): Promise<void> => work.then(() => undefined, () => undefined);

function stream(native: NativeStream): MeshStream {
  return {
    send: { write: bytes => native.write(bytes), finish: () => native.finish(), reset: async code => { native.reset(code); }, stopped: () => settled(native.stopped()) },
    recv: { read: async most => await native.read(most) ?? undefined, stop: async code => { native.stop(code); } },
  };
}

function pathOf(native: NativeConnection): MeshPath {
  const { kind, rttMs, address } = native.path();
  return { kind: kind === "direct" || kind === "relay" ? kind : "unknown", ...(typeof rttMs === "number" ? { rttMs } : {}), ...(typeof address === "string" ? { address } : {}) };
}

function connection(native: NativeConnection): MeshConnection {
  return {
    peer: native.peer, limitStreams: most => native.limitStreams(most), open: async () => stream(await native.open()), accept: async () => stream(await native.accept()),
    path: async () => pathOf(native), closed: () => settled(native.closed()), close: () => native.close(),
  };
}

function endpoint(native: NativeEndpoint): MeshTransportEndpoint {
  return {
    key: native.key,
    address() {
      const { relay, direct } = native.address();
      return { ...(relay ? { relay } : {}), direct };
    },
    watchAddress(changed) {
      let watching = true;
      void (async () => {
        for (let seen = 0; watching;) {
          const next = await native.addressChanged(seen).catch(() => null);
          if (next === null || !watching) return;
          seen = next;
          changed();
        }
      })();
      return { stop: async () => { watching = false; } };
    },
    ...(native.online ? { online: (timeoutMs: number) => native.online!(timeoutMs) } : {}),
    networkChanged: () => native.networkChanged(),
    connect: async to => connection(await native.connect({ key: to.key, relay: to.relay ?? null, direct: [...to.direct] })),
    async accept() {
      const incoming = await native.accept();
      return incoming ? { accept: async () => connection(await incoming.accept()), refuse: () => incoming.refuse() } : undefined;
    },
    close: () => native.close(),
  };
}

export function nativeTransport(mesh: NativeMesh): MeshTransport {
  return {
    async open({ secret, alpn, relays, tokens, bind, loopback, streams }) {
      if (loopback) throw new Error("An app's endpoint doesn't listen on its computer's loopback addresses alone: a host's does");
      const named = relays === "default" ? null : relays === "none" ? [] : [...relays];
      return endpoint(await mesh.open({ secret, alpn, relays: named, relayTokens: named && tokens ? named.map(url => tokens[url] ?? "") : null, bind: bind ?? null, streams: streams ?? null }));
    },
  };
}

const separator = () => (platform.os === "windows" ? "\\" : "/");
const joined = (...parts: string[]) => parts.join(separator());
const missing = (error: unknown) => (error as { code?: string } | null)?.code === "ENOENT";

async function written(path: string, text: string): Promise<void> {
  const partial = `${path}.${Math.random().toString(36).slice(2, 12)}.tmp`;
  await writeFile(partial, text);
  try { await rename(partial, path); }
  catch (error) {
    await unlink(partial).catch(() => undefined);
    throw error;
  }
}

class FileLogs implements LogStorage {
  readonly #stamps = new Map<string, number>();
  #writes = 0;

  constructor(private readonly root: string) {}

  #directory(log: string): string {
    if (!storedLogName(log)) throw new Error("Invalid log");
    return joined(this.root, log);
  }

  async logs(): Promise<string[]> {
    try { return (await readdir(this.root)).filter(storedLogName); }
    catch (error) {
      if (missing(error)) return [];
      throw error;
    }
  }

  async ids(log: string): Promise<string[]> {
    try { return (await readdir(this.#directory(log))).filter(name => name.endsWith(".json")).map(name => name.slice(0, -5)).filter(storedLogName); }
    catch (error) {
      if (missing(error)) return [];
      throw error;
    }
  }

  async stamp(log: string): Promise<string | undefined> {
    const count = (await this.ids(log)).length;
    return count ? `${count}:${this.#stamps.get(log) ?? 0}` : undefined;
  }

  async read(log: string, id: string): Promise<string | undefined> {
    if (!storedLogName(id)) return undefined;
    try { return await readFile(joined(this.#directory(log), `${id}.json`), "utf8"); }
    catch { return undefined; }
  }

  async write(log: string, id: string, text: string): Promise<void> {
    if (!storedLogName(id)) throw new Error("Invalid log");
    const directory = this.#directory(log);
    const path = joined(directory, `${id}.json`);
    if (await exists(path)) return;
    await mkdir(directory, PRIVATE_FOLDER);
    await written(path, text);
    this.#stamps.set(log, ++this.#writes);
  }

  async forget(log: string): Promise<void> {
    const directory = this.#directory(log);
    let names: string[];
    try { names = await readdir(directory); }
    catch { return; }
    for (const name of names) await unlink(joined(directory, name)).catch(() => undefined);
    await rmdir(directory).catch(() => undefined);
    this.#stamps.set(log, ++this.#writes);
  }
}

class Turns {
  readonly #turns = new Map<string, Promise<unknown>>();

  take<T>(name: string, work: () => Promise<T>): Promise<T> {
    const mine = (this.#turns.get(name) ?? Promise.resolve()).then(work, work);
    const done = mine.then(() => undefined, () => undefined);
    this.#turns.set(name, done);
    void done.then(() => { if (this.#turns.get(name) === done) this.#turns.delete(name); });
    return mine;
  }
}

class FileKeep implements MeshKeep {
  readonly #turns = new Turns();

  constructor(private readonly root: string) {}

  #path(name: string): string {
    if (!keptName(name)) throw new Error("Invalid name for something a device keeps");
    return joined(this.root, ...name.split("/"));
  }

  async read(name: string): Promise<string | undefined> {
    try { return await readFile(this.#path(name), "utf8"); }
    catch { return undefined; }
  }

  async #put(name: string, text: string): Promise<void> {
    const path = this.#path(name);
    await mkdir(name.includes("/") ? joined(this.root, name.split("/")[0]!) : this.root, PRIVATE_FOLDER);
    await written(path, text);
  }

  write(name: string, text: string): Promise<void> {
    return this.#turns.take(name, () => this.#put(name, text));
  }

  create(name: string, text: string): Promise<boolean> {
    return this.#turns.take(name, async () => {
      if (await exists(this.#path(name))) return false;
      await this.#put(name, text);
      return true;
    });
  }

  remove(name: string): Promise<boolean> {
    return this.#turns.take(name, async () => {
      try {
        await unlink(this.#path(name));
        return true;
      } catch {
        return false;
      }
    });
  }
}

const KEPT = "mesh.keep.";
const LOGS = "mesh.logs";
const LOG = "mesh.log.";
const OPERATION = "mesh.op.";

async function list(key: string): Promise<string[]> {
  try {
    const value: unknown = JSON.parse(await Storage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && storedLogName(item)) : [];
  } catch {
    return [];
  }
}

class StoredLogs implements LogStorage {
  readonly #stamps = new Map<string, number>();
  readonly #turns = new Turns();
  #writes = 0;

  logs(): Promise<string[]> { return list(LOGS); }

  ids(log: string): Promise<string[]> { return storedLogName(log) ? list(`${LOG}${log}`) : Promise.resolve([]); }

  async stamp(log: string): Promise<string | undefined> {
    const count = (await this.ids(log)).length;
    return count ? `${count}:${this.#stamps.get(log) ?? 0}` : undefined;
  }

  async read(log: string, id: string): Promise<string | undefined> {
    if (!storedLogName(log) || !storedLogName(id)) return undefined;
    return await Storage.getItem(`${OPERATION}${log}.${id}`).catch(() => null) ?? undefined;
  }

  write(log: string, id: string, text: string): Promise<void> {
    if (!storedLogName(log) || !storedLogName(id)) return Promise.reject(new Error("Invalid log"));
    return this.#turns.take("logs", async () => {
      const ids = await this.ids(log);
      if (ids.includes(id)) return;
      await Storage.setItem(`${OPERATION}${log}.${id}`, text);
      await Storage.setItem(`${LOG}${log}`, JSON.stringify([...ids, id]));
      const logs = await this.logs();
      if (!logs.includes(log)) await Storage.setItem(LOGS, JSON.stringify([...logs, log]));
      this.#stamps.set(log, ++this.#writes);
    });
  }

  forget(log: string): Promise<void> {
    if (!storedLogName(log)) return Promise.resolve();
    return this.#turns.take("logs", async () => {
      for (const id of await this.ids(log)) await Storage.removeItem(`${OPERATION}${log}.${id}`).catch(() => undefined);
      await Storage.removeItem(`${LOG}${log}`).catch(() => undefined);
      await Storage.setItem(LOGS, JSON.stringify((await this.logs()).filter(name => name !== log)));
      this.#stamps.set(log, ++this.#writes);
    });
  }
}

class StoredKeep implements MeshKeep {
  readonly #turns = new Turns();

  #key(name: string): string {
    if (!keptName(name)) throw new Error("Invalid name for something a device keeps");
    return `${KEPT}${name}`;
  }

  async read(name: string): Promise<string | undefined> {
    return await Storage.getItem(this.#key(name)).catch(() => null) ?? undefined;
  }

  write(name: string, text: string): Promise<void> {
    return this.#turns.take(name, () => Storage.setItem(this.#key(name), text));
  }

  create(name: string, text: string): Promise<boolean> {
    return this.#turns.take(name, async () => {
      if (await Storage.getItem(this.#key(name)) !== null) return false;
      await Storage.setItem(this.#key(name), text);
      return true;
    });
  }

  remove(name: string): Promise<boolean> {
    return this.#turns.take(name, async () => {
      if (await Storage.getItem(this.#key(name)) === null) return false;
      await Storage.removeItem(this.#key(name));
      return true;
    });
  }
}

export const meshFolder = (dataDir: string | null | undefined): string | null => (dataDir ? joined(dataDir.replace(/[\\/]+$/, ""), "mesh") : null);

export async function engineStorage(dataDir: string | null | undefined = nshProcess.dataDir): Promise<MeshStorage & { files: boolean }> {
  const root = meshFolder(dataDir);
  if (root) {
    try {
      await mkdir(root, PRIVATE_FOLDER);
      await mkdir(joined(root, "logs"), PRIVATE_FOLDER);
      await mkdir(joined(root, "keep"), PRIVATE_FOLDER);
      const probe = joined(root, "keep", ".probe");
      await writeFile(probe, "1");
      await unlink(probe);
      return { logs: new FileLogs(joined(root, "logs")), keep: new FileKeep(joined(root, "keep")), files: true };
    } catch { }
  }
  return { logs: new StoredLogs(), keep: new StoredKeep(), files: false };
}

export function ownNetworks(native: Pick<NativeMesh, "networks">): { name: string; kind: string; address: string; prefix: number }[] | undefined {
  if (typeof native.networks !== "function") return undefined;
  try {
    const listed = native.networks();
    return Array.isArray(listed) ? listed.filter(item => item && typeof item.address === "string" && typeof item.name === "string" && typeof item.prefix === "number") : undefined;
  } catch {
    return undefined;
  }
}

export function networkSignature(native: Pick<NativeMesh, "networks">): string | undefined {
  return ownNetworks(native)?.map(item => `${item.name} ${item.address}/${item.prefix}`).sort().join(",");
}

export function watchNetworks(read: () => string | undefined, changed: () => void, options: { everyMs?: number; paused?: () => boolean } = {}): () => void {
  let last = read();
  if (last === undefined) return () => undefined;
  const timer = setInterval(() => {
    if (options.paused?.()) return;
    const next = read();
    if (next === undefined || next === last) return;
    last = next;
    changed();
  }, options.everyMs ?? NETWORK_POLL_MS);
  return () => clearInterval(timer);
}

export async function engineMesh(name: string): Promise<AppMesh> {
  const native = await nativeMesh();
  const storage = await engineStorage();
  const client = await MeshClient.open({
    transport: nativeTransport(native), storage, name, kind: "app", keys: { publicKey: secret => Promise.resolve(base64url(native.publicKey(secret))) }, relays: publicRelays(),
  });
  const door = createMeshDoor({ client });
  watchNetworks(() => networkSignature(native), () => { void door.networkChanged().catch(() => undefined); }, { paused: () => untracked(lifecycle) === "background" });
  let searched: string[] = [];
  let looks = 0;
  return {
    kind: "app", device: client.device, api: door.api,
    identity: () => client.identity(), enrol: code => client.enrol(code), found: () => client.found(), recover: (code, person, from) => client.recover(code, person, from),
    restore: async (sealed, passphrase) => (await client.restore(sealed, passphrase)).person,
    nearby: async named => {
      const look = ++looks;
      searched = [];
      return client.nearby({
        named, swept: await tailscaleAddresses().catch(() => []), networks: ownNetworks(native),
        searched: subnets => { if (look === looks) searched = subnets; },
      });
    },
    nearbySearched: () => searched,
    enrolByToken: (address, token) => client.enrolByToken(address, token),
    addHost: (address, token) => client.addHost(address, token),
    relays: () => client.relays(),
    networkChanged: () => door.networkChanged(),
    forget: () => door.forget(),
    async follow(session, shown, options) {
      const end = await door.follow(session, shown, { signal: options.signal, ...(options.from ? { from: options.from } : {}) });
      return { status: end.status, reason: end.reason };
    },
    onChange: listener => client.onChange(listener),
    onSessions: listener => door.onSessions(listener),
    onRoom: listener => door.onRoom(listener),
  };
}
