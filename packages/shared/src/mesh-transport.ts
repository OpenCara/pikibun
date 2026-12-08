export type MeshRelays = "default" | "none" | readonly string[];

export interface MeshPath {
  kind: "direct" | "relay" | "unknown";
  rttMs?: number;
  address?: string;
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
  // A token to present to a relay, by the relay's address as relays names it: relay.pikibun.com admits only Pikibun's
  // own builds (relayTokens, packages/shared/src/mesh-relays.ts).
  tokens?: Readonly<Record<string, string>>;
  bind?: string;
  streams?: number;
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
  // Resolves once the endpoint is connected to one of its relays: never while every relay refuses it, which its
  // address doesn't show, since that names its relay all the same. Left out where a backing can't tell.
  online?(): Promise<void>;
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
