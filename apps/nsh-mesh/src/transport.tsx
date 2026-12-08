import { Mesh, type MeshConnection as NativeConnection, type MeshEndpoint as NativeEndpoint, type MeshStream as NativeStream } from "pikibun-mesh";
import type { MeshConnection, MeshPath, MeshStream, MeshTransport, MeshTransportEndpoint } from "../../../packages/shared/src/mesh-transport";

const settled = (work: Promise<unknown>): Promise<void> => work.then(() => undefined, () => undefined);

function stream(native: NativeStream): MeshStream {
  return {
    send: {
      write: bytes => native.write(bytes),
      finish: () => native.finish(),
      reset: async code => { native.reset(code); },
      stopped: () => settled(native.stopped()),
    },
    recv: {
      read: async most => await native.read(most) ?? undefined,
      stop: async code => { native.stop(code); },
    },
  };
}

function pathOf(native: NativeConnection): MeshPath {
  const { kind, rttMs, address } = native.path() as { kind: string; rttMs?: number | null; address?: string | null };
  return { kind: kind === "direct" || kind === "relay" ? kind : "unknown", ...(typeof rttMs === "number" ? { rttMs } : {}), ...(typeof address === "string" ? { address } : {}) };
}

function connection(native: NativeConnection): MeshConnection {
  return {
    peer: native.peer,
    limitStreams: most => native.limitStreams(most),
    open: async () => stream(await native.open()),
    accept: async () => stream(await native.accept()),
    path: async () => pathOf(native),
    closed: () => settled(native.closed()),
    close: () => native.close(),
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
    online: timeoutMs => native.online(timeoutMs),
    connect: async to => connection(await native.connect({ key: to.key, relay: to.relay ?? null, direct: [...to.direct] })),
    async accept() {
      const incoming = await native.accept();
      return incoming ? { accept: async () => connection(await incoming.accept()), refuse: () => incoming.refuse() } : undefined;
    },
    close: () => native.close(),
  };
}

export function nativeTransport(): MeshTransport {
  return {
    async open({ secret, alpn, relays, tokens, bind, loopback, streams }) {
      if (loopback) throw new Error("An app's endpoint doesn't listen on its computer's loopback addresses alone: a host's does");
      const named = relays === "default" ? null : relays === "none" ? [] : [...relays];
      return endpoint(await Mesh.open({ secret, alpn, relays: named, relayTokens: named && tokens ? named.map(url => tokens[url] ?? "") : null, bind: bind ?? null, streams: streams ?? null }));
    },
  };
}

export const publicKeyOf = (secret: Uint8Array): Uint8Array => Mesh.publicKey(secret);

export const irohVersion = (): string => Mesh.irohVersion();
