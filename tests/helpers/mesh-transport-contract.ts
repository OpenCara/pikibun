import assert from "node:assert/strict";
import test from "node:test";
import { base64url } from "../../packages/shared/src/identity.js";
import { meshLimits } from "../../packages/shared/src/mesh.js";
import { MeshEndpoint } from "../../packages/shared/src/mesh-endpoint.js";
import { pathAddress } from "../../packages/shared/src/mesh-network.js";
import { publicKeyOfSecret } from "../../packages/shared/src/mesh-keys.js";
import type {
  MeshConnection, MeshIncoming, MeshPath, MeshRecvStream, MeshRelays, MeshStream, MeshTransport, MeshTransportEndpoint,
} from "../../packages/shared/src/mesh-transport.js";

export interface TransportPlatform {
  name: string;
  transport: MeshTransport;
  relays: MeshRelays;
  bind?: string;
  path: "direct" | "relay";
  stopsAtOnce: boolean;
  limitsStreams: boolean;
}

interface Cleanup { after(work: () => unknown): void }

const ALPN = "pikibun/transport-test/1";
const bounded = { timeout: 90_000 };

export const delay = (milliseconds: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, milliseconds); });

export function random(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(length));
  for (let offset = 0; offset < length; offset += 65536) crypto.getRandomValues(bytes.subarray(offset, offset + 65536));
  return bytes;
}

export function soon<T>(work: Promise<T>, what: string, milliseconds = 15_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), milliseconds);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export async function fails(work: Promise<unknown>, what: string): Promise<void> {
  await assert.rejects(soon(work, what), (error: unknown) => !(error instanceof Error && error.message.startsWith("Timed out waiting")), `${what}: by itself, and in time`);
}

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((offset, part) => {
    whole.set(part, offset);
    return offset + part.length;
  }, 0);
  return whole;
}

export async function all(recv: MeshRecvStream, most = 64 * 1024): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for (;;) {
    const part = await soon(recv.read(most), "bytes to read");
    if (part === undefined) return joined(parts);
    assert.ok(part.length >= 1 && part.length <= most, "a read gives at least one byte and at most what was asked for");
    parts.push(part);
  }
}

export function transportContract(platform: TransportPlatform): void {
  const relayed = platform.relays !== "none";

  async function reached(endpoint: MeshTransportEndpoint): Promise<MeshTransportEndpoint> {
    if (!relayed) return endpoint;
    await soon(new Promise<void>(resolve => {
      if (endpoint.address().relay) return resolve();
      const watching = endpoint.watchAddress(() => {
        if (!endpoint.address().relay) return;
        void watching.stop();
        resolve();
      });
    }), "a relay", 30_000);
    return endpoint;
  }

  async function opened(t: Cleanup, secret: Uint8Array = random(32), alpn = ALPN, streams?: number): Promise<MeshTransportEndpoint> {
    const endpoint = await platform.transport.open({ secret, alpn, relays: platform.relays, ...(platform.bind ? { bind: platform.bind } : {}), ...(streams === undefined ? {} : { streams }) });
    t.after(() => soon(endpoint.close(), "an endpoint closing").catch(() => {}));
    return reached(endpoint);
  }

  async function connected(left: MeshTransportEndpoint, right: MeshTransportEndpoint): Promise<{ dialed: MeshConnection; accepted: MeshConnection }> {
    const incoming = right.accept();
    const dialing = left.connect({ key: right.key, ...right.address() });
    const accepted = await soon((await soon(incoming, "a connection arriving"))!.accept(), "its handshake");
    return { dialed: await soon(dialing, "the dialled connection"), accepted };
  }

  async function exchanged(dialed: MeshConnection, accepted: MeshConnection): Promise<{ asker: MeshStream; answerer: MeshStream }> {
    const asker = await soon(dialed.open(), "a stream opening");
    await asker.send.write(Uint8Array.of(1));
    const answerer = await soon(accepted.accept(), "the stream arriving");
    assert.deepEqual(await soon(answerer.recv.read(1), "the first byte"), Uint8Array.of(1));
    return { asker, answerer };
  }

  test(`an endpoint of ${platform.name} is addressed by its key, and reaches another by an address alone`, bounded, async t => {
    const secret = random(32);
    const [left, right] = await Promise.all([opened(t, secret), opened(t)]);
    assert.ok(left.key instanceof Uint8Array && left.key.length === 32);
    assert.equal(base64url(left.key), await publicKeyOfSecret(secret), "the endpoint's key is the public half of the secret it was given");
    const reach = right.address();
    if (relayed) {
      assert.ok(reach.relay && /^https?:\/\//.test(reach.relay), "its address is its relay's");
    } else {
      assert.equal(reach.relay, undefined, "no relay where none was asked for");
      assert.ok(reach.direct.length >= 1 && reach.direct.every(address => address.startsWith("127.0.0.1:")), JSON.stringify(reach));
    }

    const { dialed, accepted } = await connected(left, right);
    assert.deepEqual(new Uint8Array(dialed.peer), new Uint8Array(right.key));
    assert.deepEqual(new Uint8Array(accepted.peer), new Uint8Array(left.key), "the side that accepts learns the key that dialled");
    accepted.limitStreams(16);
    const path: MeshPath = await dialed.path();
    assert.equal(path.kind, platform.path);
    assert.ok(path.rttMs === undefined || path.rttMs >= 0);
    if (platform.path === "relay") assert.equal(pathAddress("relay", path.address), pathAddress("relay", reach.relay), "a connection through a relay names the relay that carries it");
    else assert.ok(reach.direct.includes(pathAddress("direct", path.address) ?? ""), `a direct connection names the address it uses: ${path.address}`);

    let changes = 0;
    const watch = left.watchAddress(() => { changes++; });
    await soon(watch.stop(), "the address watch stopping");
    assert.ok(changes >= 0);

    const learning = accepted.closed();
    dialed.close();
    await soon(dialed.closed(), "the closed connection saying so");
    await soon(learning, "the other side learning of it");
    await soon(accepted.closed(), "a connection that closed saying so to whoever asks later");
    await fails(accepted.accept(), "a closed connection giving no stream");
    await fails(dialed.open(), "a closed connection opening no stream");
  });

  test(`a stream of ${platform.name} is written, finished, read to its end, reset and stopped as the interface says`, bounded, async t => {
    const [left, right] = await Promise.all([opened(t), opened(t)]);
    const { dialed, accepted } = await connected(left, right);
    accepted.limitStreams(16);

    const whole = await exchanged(dialed, accepted);
    const sent = random(200_000);
    for (let offset = 0; offset < sent.length; offset += 64 * 1024) await whole.asker.send.write(sent.subarray(offset, offset + 64 * 1024));
    await whole.asker.send.finish();
    assert.deepEqual(new Uint8Array(await all(whole.answerer.recv, 10_000)), new Uint8Array(sent), "what was written arrives whole and in order, then the end");
    assert.equal(await whole.answerer.recv.read(10), undefined, "the end is said again to whoever asks again");
    await whole.answerer.send.write(new TextEncoder().encode("answer"));
    await whole.answerer.send.finish();
    assert.equal(new TextDecoder().decode(await all(whole.asker.recv)), "answer", "each side writes its own half");
    await soon(whole.answerer.send.stopped(), "a half that was read to its end saying so");

    const abandoned = await exchanged(dialed, accepted);
    await abandoned.asker.send.reset(1);
    await fails(all(abandoned.answerer.recv), "a reader being told that the writer gave up");

    const unwanted = await exchanged(dialed, accepted);
    let stopped = false;
    void unwanted.asker.send.stopped().then(() => { stopped = true; }, () => { stopped = true; });
    await delay(100);
    assert.equal(stopped, false, "a writer isn't told anything while the reader is still there");
    await unwanted.answerer.recv.stop(1);
    await soon(unwanted.asker.send.stopped(), "the writer learning that the reader stopped");
    await fails((async () => { for (;;) await unwanted.asker.send.write(new Uint8Array(64 * 1024)); })(), "writing to a reader that stopped");

    if (platform.stopsAtOnce) {
      const waiting = await exchanged(dialed, accepted);
      const pending = waiting.answerer.recv.read(10);
      void pending.catch(() => {});
      await delay(100);
      void waiting.answerer.recv.stop(1);
      await fails(soon(pending, "a read in flight being given up by a stop", 1_000), "a read that was stopped");

      const held = await exchanged(dialed, accepted);
      const piece = new Uint8Array(64 * 1024);
      let taken = 0;
      let writing = held.asker.send.write(piece);
      for (;;) {
        const wrote = await Promise.race([writing.then(() => true), delay(500).then(() => false)]);
        if (!wrote) break;
        taken += piece.length;
        assert.ok(taken <= 256 * 1024 * 1024, "a peer that reads nothing makes a write wait");
        writing = held.asker.send.write(piece);
      }
      void writing.catch(() => {});
      void held.asker.send.reset(1);
      await fails(soon(writing, "a write in flight being given up by a reset", 1_000), "a write that was reset");
    }

    const cut = await exchanged(dialed, accepted);
    const reading = cut.answerer.recv.read(10);
    void reading.catch(() => {});
    accepted.close();
    await fails(reading, "a read in flight ending with its connection");
    await fails(cut.asker.send.write(new Uint8Array(64 * 1024)).then(() => cut.asker.send.finish()).then(() => all(cut.asker.recv)), "a stream of a closed connection");
  });

  test(`an endpoint of ${platform.name} turns a connection away, finishes no handshake of another protocol, and has no next connection once it is closed`, bounded, async t => {
    const [left, right, other] = await Promise.all([opened(t), opened(t), opened(t, random(32), "pikibun/another/1")]);
    let next = right.accept();
    const arrival = async (what: string): Promise<MeshIncoming | undefined> => {
      const incoming = await soon(next, what);
      next = right.accept();
      return incoming;
    };
    const repeats = async (): Promise<void> => {
      for (let count = 0; count < 8; count++) {
        const again = await Promise.race([next, delay(500).then(() => "nothing" as const)]);
        if (again === "nothing" || again === undefined) return;
        again.refuse();
        next = right.accept();
      }
    };

    const dialing = left.connect({ key: right.key, ...right.address() });
    void dialing.catch(() => {});
    (await arrival("a connection arriving"))!.refuse();
    await fails(soon(dialing, "the refusal reaching the dialler", 10_000), "a refused connection never opening");
    await repeats();

    const stray = other.connect({ key: right.key, ...right.address() });
    void stray.catch(() => {});
    const misdialled = await arrival("another protocol's dial arriving");
    await fails(misdialled!.accept(), "another protocol's handshake");
    await soon(other.close(), "the other endpoint closing");
    let settled = false;
    void stray.then(() => { settled = true; }, () => { settled = true; });
    for (let waited = 0; !settled && waited < 80; waited++) await delay(100);
    await repeats();

    await soon(right.close(), "the endpoint closing");
    let last = await soon(next, "accepting ending with the endpoint");
    for (let waiting = 0; last !== undefined && waiting < 8; waiting++) {
      last.refuse();
      last = await soon(right.accept(), "what was already waiting running out");
    }
    assert.equal(last, undefined, "a closed endpoint has no next connection, once what was already waiting was handed over");
    assert.equal(await soon(right.accept(), "accepting on a closed endpoint"), undefined);
  });

  if (platform.limitsStreams) {
    test(`an endpoint of ${platform.name} that says how many streams a peer may hold keeps the peer from opening one more`, bounded, async t => {
      const [left, right] = await Promise.all([opened(t), opened(t, random(32), ALPN, 2)]);
      const { dialed, accepted } = await connected(left, right);
      const first = await exchanged(dialed, accepted);
      await exchanged(dialed, accepted);
      let third: MeshStream | undefined;
      const opening = dialed.open().then(stream => { third = stream; });
      void opening.catch(() => {});
      await delay(700);
      assert.equal(third, undefined, "the third stream waits while two are open");
      await first.asker.send.finish();
      assert.equal(await soon(first.answerer.recv.read(10), "the first stream's end"), undefined);
      await first.answerer.send.finish();
      assert.equal(await soon(first.asker.recv.read(10), "the first stream's other end"), undefined);
      await soon(opening, "the third stream opening once one of the two is done");
      assert.ok(third);
    });
  }

  test(`the mesh's endpoint over ${platform.name} answers at most sixteen of a connection's streams at once, whatever the peer was let open`, bounded, async t => {
    let running = 0;
    let most = 0;
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    const common = { transport: platform.transport, relays: platform.relays, ...(platform.bind ? { bind: platform.bind } : {}) };
    const host = await MeshEndpoint.open({
      ...common, secret: random(32),
      handle: async () => {
        most = Math.max(most, ++running);
        await held;
        running--;
        return { type: "kept", logs: [] };
      },
    });
    t.after(() => host.close());
    const asker = await MeshEndpoint.open({ ...common, secret: random(32) });
    t.after(() => asker.close());
    for (let waited = 0; relayed && !host.address().relay && waited < 300; waited++) await delay(100);
    const asked = Array.from({ length: 40 }, () => asker.ask(host.address(), { type: "kept" }, "kept", { timeoutMs: 60_000 }));
    for (const asking of asked) void asking.catch(() => {});
    for (let waited = 0; running < meshLimits.streams && waited < 200; waited++) await delay(50);
    await delay(500);
    assert.equal(running, meshLimits.streams, "the rest wait their turn");
    release();
    assert.deepEqual((await soon(Promise.all(asked), "every request being answered in its turn", 60_000)).map(answer => answer.logs.length), Array.from({ length: 40 }, () => 0));
    assert.equal(most, meshLimits.streams);
    assert.equal((await asker.ping(host.address())).path.kind, platform.path);
  });
}
