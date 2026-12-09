import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { type TestContext } from "node:test";
import { base64url } from "../packages/shared/src/identity.js";
import { MeshEndpoint } from "../packages/shared/src/mesh-endpoint.js";
import { meshLimits } from "../packages/shared/src/mesh.js";
import type { MeshConnection, MeshIncoming, MeshStream, MeshTransport, MeshTransportEndpoint } from "../packages/shared/src/mesh-transport.js";

const settle = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 5); });

class Connection implements MeshConnection {
  readonly #ended = Promise.withResolvers<void>();
  readonly #waiting: ((stream: MeshStream | undefined) => void)[] = [];
  readonly #queued: MeshStream[] = [];
  readonly #holds: (() => void)[] = [];
  closed$ = false;

  constructor(readonly peer: Uint8Array) {}

  limitStreams(): void {}
  open(): Promise<MeshStream> {
    let release = () => {};
    const held = new Promise<undefined>(resolve => { release = () => resolve(undefined); });
    this.#holds.push(release);
    return Promise.resolve({
      send: { write: async () => {}, finish: async () => {}, reset: async () => {}, stopped: () => new Promise(() => {}) },
      recv: { read: () => held, stop: async () => {} },
    });
  }
  path() { return Promise.resolve({ kind: "direct" as const }); }
  closed(): Promise<void> { return this.#ended.promise; }

  accept(): Promise<MeshStream> {
    const queued = this.#queued.shift();
    if (queued) return Promise.resolve(queued);
    if (this.closed$) return Promise.reject(new Error("closed"));
    return new Promise((resolve, reject) => { this.#waiting.push(stream => (stream ? resolve(stream) : reject(new Error("closed")))); });
  }

  close(): void {
    if (this.closed$) return;
    this.closed$ = true;
    for (const waiting of this.#waiting.splice(0)) waiting(undefined);
    for (const hold of this.#holds.splice(0)) hold();
    this.#ended.resolve();
  }

  busy(): void {
    let release = () => {};
    const held = new Promise<undefined>(resolve => { release = () => resolve(undefined); });
    this.#holds.push(release);
    const stream: MeshStream = {
      send: { write: async () => {}, finish: async () => {}, reset: async () => {}, stopped: () => new Promise(() => {}) },
      recv: { read: () => held, stop: async () => {} },
    };
    const waiting = this.#waiting.shift();
    if (waiting) waiting(stream); else this.#queued.push(stream);
  }
}

class Endpoint implements MeshTransportEndpoint {
  readonly key = new Uint8Array(randomBytes(32));
  readonly #arrivals: MeshIncoming[] = [];
  readonly #waiting: ((incoming: MeshIncoming | undefined) => void)[] = [];
  refused = 0;

  address() { return { direct: [] }; }
  watchAddress() { return { stop: async () => {} }; }
  connect(): Promise<MeshConnection> { return Promise.reject(new Error("not in this test")); }

  accept(): Promise<MeshIncoming | undefined> {
    const next = this.#arrivals.shift();
    if (next) return Promise.resolve(next);
    return new Promise(resolve => { this.#waiting.push(resolve); });
  }

  async close(): Promise<void> {
    for (const waiting of this.#waiting.splice(0)) waiting(undefined);
  }

  async arrive(peer: Uint8Array): Promise<Connection> {
    const connection = new Connection(peer);
    const incoming: MeshIncoming = { accept: async () => connection, refuse: () => { this.refused++; connection.close(); } };
    const waiting = this.#waiting.shift();
    if (waiting) waiting(incoming); else this.#arrivals.push(incoming);
    await settle();
    return connection;
  }
}

async function opened(t: TestContext): Promise<{ mesh: MeshEndpoint; endpoint: Endpoint }> {
  const endpoint = new Endpoint();
  const transport: MeshTransport = { open: async () => endpoint };
  let tick = 0;
  const mesh = await MeshEndpoint.open({ transport, secret: randomBytes(32), relays: "none", now: () => ++tick });
  t.after(() => mesh.close());
  return { mesh, endpoint };
}

const key = (): Uint8Array => new Uint8Array(randomBytes(32));

test("one peer holds at most four connections to an endpoint, and a fifth replaces its idlest, or is refused while all four are busy", async t => {
  const { mesh, endpoint } = await opened(t);
  const peer = key();
  const first = await endpoint.arrive(peer);
  const held = [first];
  for (let index = 0; index < 3; index++) held.push(await endpoint.arrive(peer));
  held[1]!.busy();
  held[2]!.busy();
  held[3]!.busy();
  await settle();
  const fifth = await endpoint.arrive(peer);
  assert.equal(first.closed$, true, "the peer's idle connection makes room");
  assert.equal(fifth.closed$, false, "for its new one");
  assert.deepEqual(held.slice(1).map(item => item.closed$), [false, false, false], "its busy connections are kept");
  assert.equal(mesh.connected().length, 4);
  fifth.busy();
  await settle();
  const sixth = await endpoint.arrive(peer);
  assert.equal(sixth.closed$, true, "a peer whose four connections are all busy gets no fifth");
  assert.equal(mesh.connected().length, 4);
});

test("a full endpoint makes room for a new peer by dropping the idlest connection, keeps busy ones, and refuses only when every connection is busy", async t => {
  const { mesh, endpoint } = await opened(t);
  const strangers: Connection[] = [];
  for (let index = 0; index < meshLimits.connections; index++) strangers.push(await endpoint.arrive(key()));
  assert.equal(mesh.connected().length, meshLimits.connections);
  strangers[0]!.busy();
  const asking = mesh.request({ device: base64url(strangers[1]!.peer) }, { type: "ping", nonce: "n".repeat(22) }, { timeoutMs: 10_000 }).catch(() => undefined);
  await settle();
  const member = await endpoint.arrive(key());
  assert.equal(endpoint.refused, 0, "a full endpoint still lets a new peer in");
  assert.equal(member.closed$, false);
  assert.equal(strangers[0]!.closed$, false, "a connection carrying a request is kept");
  assert.equal(strangers[1]!.closed$, false, "and so is one the endpoint is asking its peer on");
  assert.equal(strangers[2]!.closed$, true, "the connection idle the longest is dropped");
  assert.equal(mesh.connected().length, meshLimits.connections);
  member.busy();
  for (const stranger of strangers.slice(3)) stranger.busy();
  await settle();
  const late = await endpoint.arrive(key());
  assert.equal(late.closed$, true, "with every connection busy, a new one is refused");
  assert.equal(member.closed$, false);
  assert.equal(mesh.connected().length, meshLimits.connections);
  strangers[1]!.close();
  await asking;
});
