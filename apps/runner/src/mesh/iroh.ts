import { createRequire } from "node:module";
import type * as Bindings from "@number0/iroh";
import type { MeshReport } from "../../../../packages/shared/src/mesh-endpoint.js";
import type {
  MeshConnection, MeshIncoming, MeshPath, MeshPeer, MeshReach, MeshRecvStream, MeshSendStream, MeshStream, MeshTransport, MeshTransportEndpoint, MeshTransportOptions, MeshWatch,
} from "../../../../packages/shared/src/mesh-transport.js";
import { FailureLog, type LogLine } from "../failure-log.js";
import { ConnectorSetupError } from "../protocol.js";

export type Iroh = typeof Bindings;

let loaded: Iroh | undefined;

export function loadIroh(): Iroh {
  if (loaded) return loaded;
  try { loaded = createRequire(import.meta.url)("@number0/iroh") as Iroh; }
  catch (error) {
    throw new ConnectorSetupError(`Pikibun's network can't start on this computer: iroh, which carries it, has no build for ${process.platform} ${process.arch}, or its package isn't installed. `
      + "It is built for Linux (x64, arm64 and 32-bit ARM), Windows (x64 and arm64) and Macs with Apple silicon. Reinstall pikibun (npm install -g pikibun@latest) if this computer is one of those.", { cause: error });
  }
  return loaded;
}

export function meshReporter(log?: LogLine): MeshReport {
  const failures = new FailureLog(log);
  return (context, error) => failures.report(context, error);
}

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

export function irohTransport(iroh: Iroh = loadIroh()): MeshTransport {
  return {
    async open(options: MeshTransportOptions): Promise<MeshTransportEndpoint> {
      const { Endpoint, RelayMode, presetMinimal } = iroh;
      const alpn = Array.from(new TextEncoder().encode(options.alpn));
      const builder = Endpoint.builder();
      presetMinimal(builder);
      builder.relayMode(options.relays === "default" ? RelayMode.defaultMode() : options.relays === "none" ? RelayMode.disabled() : RelayMode.customFromUrls([...options.relays]));
      if (options.bind) builder.bindAddr(options.bind);
      builder.alpns([alpn]);
      builder.secretKey(Array.from(options.secret));
      return new IrohEndpoint(iroh, await builder.bind(), alpn);
    },
  };
}
