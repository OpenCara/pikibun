export type MeshRelays = "default" | "none" | readonly string[];

export interface MeshPath {
  kind: "direct" | "relay" | "unknown";
  rttMs?: number;
}

export interface MeshReach {
  relay?: string;
  direct: readonly string[];
}

export interface MeshPeer extends MeshReach {
  key: Uint8Array;
}

export interface MeshTransportOptions {
  secret: Uint8Array;
  alpn: string;
  relays: MeshRelays;
  bind?: string;
}

export interface MeshTransport {
  open(options: MeshTransportOptions): Promise<MeshTransportEndpoint>;
}

export interface MeshWatch {
  stop(): Promise<void>;
}

export interface MeshTransportEndpoint {
  readonly key: Uint8Array;
  address(): MeshReach;
  watchAddress(changed: () => void): MeshWatch;
  connect(to: MeshPeer): Promise<MeshConnection>;
  accept(): Promise<MeshIncoming | undefined>;
  close(): Promise<void>;
}

export interface MeshIncoming {
  accept(): Promise<MeshConnection>;
  refuse(): void;
}

export interface MeshConnection {
  readonly peer: Uint8Array;
  limitStreams(most: number): void;
  open(): Promise<MeshStream>;
  accept(): Promise<MeshStream>;
  path(): Promise<MeshPath>;
  closed(): Promise<void>;
  close(): void;
}

export interface MeshStream {
  readonly send: MeshSendStream;
  readonly recv: MeshRecvStream;
}

export interface MeshSendStream {
  write(bytes: Uint8Array): Promise<void>;
  finish(): Promise<void>;
  reset(code: number): Promise<void>;
  stopped(): Promise<void>;
}

export interface MeshRecvStream {
  read(most: number): Promise<Uint8Array | undefined>;
  stop(code: number): Promise<void>;
}

interface WasmStream {
  write(bytes: Uint8Array): Promise<void>;
  finish(): Promise<void>;
  reset(code: number): void;
  stopped(): Promise<void>;
  read(most: number): Promise<Uint8Array | undefined>;
  stop(code: number): void;
}

interface WasmConnection {
  peer(): Uint8Array;
  limitStreams(most: number): void;
  open(): Promise<WasmStream>;
  accept(): Promise<WasmStream>;
  path(): MeshPath;
  closed(): Promise<string>;
  close(): void;
}

interface WasmIncoming {
  accept(): Promise<WasmConnection>;
  refuse(): void;
}

interface WasmEndpoint {
  key(): Uint8Array;
  address(): { relay?: string; direct: string[] };
  online(): Promise<void>;
  watchAddress(changed: () => void): { stop(): void };
  connect(key: Uint8Array, relay: string | undefined, direct: string[]): Promise<WasmConnection>;
  accept(): Promise<WasmIncoming | undefined>;
  close(): Promise<void>;
}

export interface MeshWasm {
  WasmEndpoint: { open(secret: Uint8Array, alpn: Uint8Array, relays: string[], defaultRelays: boolean): Promise<WasmEndpoint> };
}

export interface MeshWasmSource {
  module: string | URL;
  wasm?: string | URL | BufferSource | WebAssembly.Module | Response | Promise<Response>;
}

const loaded = new Map<string, Promise<MeshWasm>>();

export function loadMeshWasm(source: MeshWasmSource): Promise<MeshWasm> {
  const address = String(source.module);
  let loading = loaded.get(address);
  if (!loading) {
    loading = (async () => {
      const module = await import(/* @vite-ignore */ address) as MeshWasm & { default(input?: { module_or_path: unknown }): Promise<unknown> };
      await module.default(source.wasm === undefined ? undefined : { module_or_path: source.wasm });
      return module;
    })();
    loaded.set(address, loading);
    loading.catch(() => { if (loaded.get(address) === loading) loaded.delete(address); });
  }
  return loading;
}

function stream(inner: WasmStream): MeshStream {
  return {
    send: {
      write: bytes => inner.write(bytes),
      finish: () => inner.finish(),
      reset: async code => { inner.reset(code); },
      stopped: () => inner.stopped(),
    },
    recv: {
      read: most => inner.read(most),
      stop: async code => { inner.stop(code); },
    },
  };
}

function connection(inner: WasmConnection): MeshConnection {
  const peer = inner.peer();
  return {
    peer,
    limitStreams: most => inner.limitStreams(most),
    open: async () => stream(await inner.open()),
    accept: async () => stream(await inner.accept()),
    path: async () => inner.path(),
    closed: async () => { await inner.closed(); },
    close: () => inner.close(),
  };
}

function insecure(relay: string): boolean {
  return /^http:/i.test(relay);
}

export function browserTransport(wasm: MeshWasm | Promise<MeshWasm>, page: { protocol?: string } | undefined = globalThis.location): MeshTransport {
  return {
    async open(options) {
      if (options.bind !== undefined) throw new Error("A browser can't choose where its endpoint listens");
      if (options.relays === "none") throw new Error("A browser reaches its peers only through a relay");
      if (options.secret.length !== 32) throw new Error("A secret key is 32 bytes");
      const relays = options.relays === "default" ? [] : [...options.relays];
      if (options.relays !== "default" && !relays.length) throw new Error("A browser reaches its peers only through a relay");
      if (page?.protocol === "https:" && relays.some(insecure)) throw new Error("A page served over HTTPS reaches only a relay with a certificate: its address starts with https://");
      const endpoint = await (await wasm).WasmEndpoint.open(options.secret, new TextEncoder().encode(options.alpn), relays, options.relays === "default");
      const key = endpoint.key();
      const watches = new Set<{ stop(): void }>();
      return {
        key,
        address: () => {
          const { relay, direct } = endpoint.address();
          return { ...(relay === undefined ? {} : { relay }), direct };
        },
        watchAddress: changed => {
          const watch = endpoint.watchAddress(() => { changed(); });
          watches.add(watch);
          return { stop: async () => { watches.delete(watch); watch.stop(); } };
        },
        connect: async to => connection(await endpoint.connect(to.key, to.relay, [...to.direct])),
        accept: async () => {
          const incoming = await endpoint.accept();
          return incoming && { accept: async () => connection(await incoming.accept()), refuse: () => incoming.refuse() };
        },
        close: async () => {
          for (const watch of watches) watch.stop();
          watches.clear();
          await endpoint.close();
        },
      };
    },
  };
}
