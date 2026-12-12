import type * as Bindings from "@number0/iroh";
import type {
  MeshConnection, MeshIncoming, MeshPath, MeshPeer, MeshReach, MeshRecvStream, MeshSendStream, MeshStream, MeshTransport, MeshTransportEndpoint, MeshTransportOptions, MeshWatch,
} from "../../../../packages/shared/src/mesh-transport.js";

export type Iroh = typeof Bindings;

class IrohSend implements MeshSendStream {
  constructor(private readonly send: Bindings.SendStream) {}

  write(bytes: Uint8Array): Promise<void> { return this.send.writeAll(Array.from(bytes)); }

  finish(): Promise<void> { return this.send.finish(); }

  reset(code: number): Promise<void> { return this.send.reset(BigInt(code)); }

  async stopped(): Promise<void> { await this.send.stopped(); }
}

class IrohRecv implements MeshRecvStream {
  constructor(private readonly recv: Bindings.RecvStream) {}

  async read(most: number): Promise<Uint8Array | undefined> {
    const bytes = await this.recv.read(most);
    return bytes.length ? Uint8Array.from(bytes) : undefined;
  }

  stop(code: number): Promise<void> { return this.recv.stop(BigInt(code)); }
}

function streamOf(stream: Bindings.BiStream): MeshStream {
  return { send: new IrohSend(stream.send), recv: new IrohRecv(stream.recv) };
}

class IrohConnection implements MeshConnection {
  #peer?: Uint8Array;

  constructor(private readonly connection: Bindings.Connection) {}

  get peer(): Uint8Array { return this.#peer ??= Uint8Array.from(this.connection.remoteId().toBytes()); }

  limitStreams(most: number): void {
    this.connection.setMaxConcurrentBiStreams(BigInt(most));
    this.connection.setMaxConcurrentUniStreams(0n);
  }

  async open(): Promise<MeshStream> { return streamOf(await this.connection.openBi()); }

  async accept(): Promise<MeshStream> { return streamOf(await this.connection.acceptBi()); }

  path(): Promise<MeshPath> {
    try {
      const selected = this.connection.paths().find(path => path.isSelected);
      if (!selected) return Promise.resolve({ kind: "unknown" });
      return Promise.resolve({ kind: selected.isRelay ? "relay" : selected.isIp ? "direct" : "unknown", rttMs: selected.rttMs, ...(selected.remoteAddr ? { address: selected.remoteAddr } : {}) });
    } catch {
      return Promise.resolve({ kind: "unknown" });
    }
  }

  closed(): Promise<void> { return this.connection.closed().then(() => {}, () => {}); }

  close(): void { this.connection.close(0n, []); }
}

class IrohIncoming implements MeshIncoming {
  constructor(private readonly incoming: Bindings.Incoming) {}

  async accept(): Promise<MeshConnection> { return new IrohConnection(await (await this.incoming.accept()).connect()); }

  refuse(): void { void this.incoming.refuse().catch(() => {}); }
}

class IrohEndpoint implements MeshTransportEndpoint {
  readonly key: Uint8Array;

  constructor(private readonly iroh: Iroh, private readonly endpoint: Bindings.Endpoint, private readonly alpn: number[]) {
    this.key = Uint8Array.from(endpoint.id().toBytes());
  }

  address(): MeshReach {
    const address = this.endpoint.addr();
    const relay = address.relayUrl();
    return { ...(relay ? { relay } : {}), direct: address.directAddresses() };
  }

  watchAddress(changed: () => void): MeshWatch {
    const watch = this.endpoint.watchAddr(() => changed());
    return { stop: () => watch.stop() };
  }

  async online(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (this.endpoint.isClosed()) return false;
      const stats = this.endpoint.stats();
      if ((stats["socket:relay_conns_success"]?.value ?? 0) > (stats["socket:relay_conns_closed"]?.value ?? 0)) return true;
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await new Promise(resolve => { setTimeout(resolve, Math.min(ONLINE_POLL_MS, left)); });
    }
  }

  async connect(to: MeshPeer): Promise<MeshConnection> {
    const { EndpointAddr, EndpointId } = this.iroh;
    return new IrohConnection(await this.endpoint.connect(new EndpointAddr(EndpointId.fromBytes(Array.from(to.key)), to.relay ?? null, [...to.direct]), this.alpn));
  }

  async accept(): Promise<MeshIncoming | undefined> {
    try {
      const incoming = await this.endpoint.acceptNext();
      return incoming ? new IrohIncoming(incoming) : undefined;
    } catch (error) {
      if (this.endpoint.isClosed()) return undefined;
      throw error;
    }
  }

  close(): Promise<void> { return this.endpoint.close(); }
}

const ONLINE_POLL_MS = 200;

function customRelays(iroh: Iroh, relays: readonly string[], tokens: Readonly<Record<string, string>> | undefined): Bindings.RelayMode {
  if (!tokens) return iroh.RelayMode.customFromUrls([...relays]);
  const map = iroh.RelayMap.fromUrls([...relays]);
  for (const url of map.urls()) {
    const config = map.get(url);
    const token = tokens[url] ?? Object.entries(tokens).find(([named]) => new URL(named).href === url)?.[1];
    if (config && token) map.insert({ ...config, authToken: token });
  }
  return iroh.RelayMode.custom(map);
}

export const LOOPBACK_BINDS = ["127.0.0.1:0", "[::1]:0"] as const;

export function irohTransportOf(iroh: Iroh): MeshTransport {
  return {
    async open(options: MeshTransportOptions): Promise<MeshTransportEndpoint> {
      const { Endpoint, RelayMode, presetMinimal } = iroh;
      const alpn = Array.from(new TextEncoder().encode(options.alpn));
      const bound = (binds: readonly string[]) => {
        const builder = Endpoint.builder();
        presetMinimal(builder);
        builder.relayMode(options.loopback || options.relays === "none" ? RelayMode.disabled()
          : options.relays === "default" ? RelayMode.defaultMode() : customRelays(iroh, options.relays, options.tokens));
        for (const bind of binds) builder.bindAddr(bind);
        builder.alpns([alpn]);
        builder.secretKey(Array.from(options.secret));
        return builder.bind();
      };
      if (!options.loopback) return new IrohEndpoint(iroh, await bound(options.bind ? [options.bind] : []), alpn);
      if (options.bind !== undefined) throw new Error("An endpoint on this computer's loopback addresses chooses no other address to listen on");
      const endpoint = await bound(LOOPBACK_BINDS).catch(() => bound(LOOPBACK_BINDS.slice(0, 1)));
      return new IrohEndpoint(iroh, endpoint, alpn);
    },
  };
}
