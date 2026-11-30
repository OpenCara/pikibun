import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { base64url } from "../packages/shared/src/identity.js";
import { meshLimits } from "../packages/shared/src/mesh.js";
import { MeshEndpoint, MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { publicKeyOfSecret } from "../packages/shared/src/mesh-keys.js";
import type {
  MeshConnection, MeshIncoming, MeshPath, MeshRecvStream, MeshStream, MeshTransport, MeshTransportEndpoint, MeshTransportOptions,
} from "../packages/shared/src/mesh-transport.js";

const ALPN = "pikibun/transport-test/1";
const bounded = { timeout: 60_000 };

setTimeout(() => { process.stderr.write("tests/mesh-transport.test.ts: still running after 180s\n"); process.exit(1); }, 180_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-transport.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function opened(t: TestContext, secret: Uint8Array = randomBytes(32), alpn = ALPN): Promise<MeshTransportEndpoint> {
  const endpoint = await irohTransport().open({ secret, alpn, relays: "none", bind: "127.0.0.1:0" });
  t.after(() => endpoint.close());
  return endpoint;
}

function soon<T>(work: Promise<T>, what: string, milliseconds = 10_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), milliseconds);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function fails(work: Promise<unknown>, what: string): Promise<void> {
  await assert.rejects(soon(work, what), (error: unknown) => !(error instanceof Error && error.message.startsWith("Timed out waiting")), `${what}: by itself, and in time`);
}

async function connected(left: MeshTransportEndpoint, right: MeshTransportEndpoint): Promise<{ dialed: MeshConnection; accepted: MeshConnection }> {
  const incoming = right.accept();
  const dialing = left.connect({ key: right.key, direct: right.address().direct });
  const accepted = await soon((await soon(incoming, "a connection arriving"))!.accept(), "its handshake");
  return { dialed: await soon(dialing, "the dialled connection"), accepted };
}

async function all(recv: MeshRecvStream, most = 64 * 1024): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for (;;) {
    const part = await soon(recv.read(most), "bytes to read");
    if (part === undefined) return Buffer.concat(parts);
    assert.ok(part.length >= 1 && part.length <= most, "a read gives at least one byte and at most what was asked for");
    parts.push(part);
  }
}

test("an endpoint of iroh's Node.js binding is addressed by its key, and reaches another by an address alone", bounded, async t => {
  const secret = randomBytes(32);
  const [left, right] = await Promise.all([opened(t, secret), opened(t)]);
  assert.ok(left.key instanceof Uint8Array && left.key.length === 32);
  assert.equal(base64url(left.key), await publicKeyOfSecret(secret), "the endpoint's key is the public half of the secret it was given");
  const reach = right.address();
  assert.equal(reach.relay, undefined, "no relay where none was asked for");
  assert.ok(reach.direct.length >= 1 && reach.direct.every(address => address.startsWith("127.0.0.1:")), JSON.stringify(reach));

  const { dialed, accepted } = await connected(left, right);
  assert.deepEqual(Buffer.from(dialed.peer), Buffer.from(right.key));
  assert.deepEqual(Buffer.from(accepted.peer), Buffer.from(left.key), "the side that accepts learns the key that dialled");
  accepted.limitStreams(16);
  const path: MeshPath = await dialed.path();
  assert.equal(path.kind, "direct");
  assert.ok(path.rttMs === undefined || path.rttMs >= 0);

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

test("a stream is written, finished, read to its end, reset and stopped as the interface says", bounded, async t => {
  const [left, right] = await Promise.all([opened(t), opened(t)]);
  const { dialed, accepted } = await connected(left, right);
  accepted.limitStreams(16);
  const exchange = async (): Promise<{ asker: MeshStream; answerer: MeshStream }> => {
    const asker = await soon(dialed.open(), "a stream opening");
    await asker.send.write(Uint8Array.of(1));
    const answerer = await soon(accepted.accept(), "the stream arriving");
    assert.deepEqual(await soon(answerer.recv.read(1), "the first byte"), Uint8Array.of(1));
    return { asker, answerer };
  };

  const whole = await exchange();
  const sent = new Uint8Array(randomBytes(200_000));
  for (let offset = 0; offset < sent.length; offset += 64 * 1024) await whole.asker.send.write(sent.subarray(offset, offset + 64 * 1024));
  await whole.asker.send.finish();
  assert.deepEqual(Buffer.from(await all(whole.answerer.recv, 10_000)), Buffer.from(sent), "what was written arrives whole and in order, then the end");
  assert.equal(await whole.answerer.recv.read(10), undefined, "the end is said again to whoever asks again");
  await whole.answerer.send.write(new TextEncoder().encode("answer"));
  await whole.answerer.send.finish();
  assert.equal(new TextDecoder().decode(await all(whole.asker.recv)), "answer", "each side writes its own half");
  await soon(whole.answerer.send.stopped(), "a half that was read to its end saying so");

  const abandoned = await exchange();
  await abandoned.asker.send.reset(1);
  await fails(all(abandoned.answerer.recv), "a reader being told that the writer gave up");

  const unwanted = await exchange();
  let stopped = false;
  void unwanted.asker.send.stopped().then(() => { stopped = true; }, () => { stopped = true; });
  await delay(100);
  assert.equal(stopped, false, "a writer isn't told anything while the reader is still there");
  await unwanted.answerer.recv.stop(1);
  await soon(unwanted.asker.send.stopped(), "the writer learning that the reader stopped");
  await fails((async () => { for (;;) await unwanted.asker.send.write(new Uint8Array(64 * 1024)); })(), "writing to a reader that stopped");

  const cut = await exchange();
  const reading = cut.answerer.recv.read(10);
  void reading.catch(() => {});
  accepted.close();
  await fails(reading, "a read in flight ending with its connection");
  await fails(cut.asker.send.write(new Uint8Array(64 * 1024)).then(() => cut.asker.send.finish()).then(() => all(cut.asker.recv)), "a stream of a closed connection");
});

test("an endpoint turns a connection away, and has no next connection once it is closed", bounded, async t => {
  const [left, right] = await Promise.all([opened(t), opened(t)]);
  const arriving = right.accept();
  const dialing = left.connect({ key: right.key, direct: right.address().direct });
  void dialing.catch(() => {});
  const incoming: MeshIncoming | undefined = await soon(arriving, "a connection arriving");
  incoming!.refuse();
  await fails(soon(dialing, "the refusal reaching the dialler", 5_000), "a refused connection never opening");

  const later = right.accept();
  await right.close();
  let next = await soon(later, "accepting ending with the endpoint");
  for (let waiting = 0; next !== undefined && waiting < 8; waiting++) {
    next.refuse();
    next = await soon(right.accept(), "what was already waiting running out");
  }
  assert.equal(next, undefined, "a closed endpoint has no next connection, once what was already waiting was handed over");
  assert.equal(await soon(right.accept(), "accepting on a closed endpoint"), undefined);
});

test("a dial with another protocol arrives, and its handshake is never finished", bounded, async t => {
  const [right, other] = await Promise.all([opened(t), opened(t, randomBytes(32), "pikibun/another/1")]);
  const stray = other.connect({ key: right.key, direct: right.address().direct });
  void stray.catch(() => {});
  const misdialled = await soon(right.accept(), "another protocol's dial arriving");
  await fails(misdialled!.accept(), "another protocol's handshake");
  await other.close();
  let settled = false;
  void stray.then(() => { settled = true; }, () => { settled = true; });
  for (let waited = 0; !settled && waited < 80; waited++) await delay(100);
});

test("an endpoint answers at most sixteen of a connection's streams at once, whatever iroh let the peer open", bounded, async t => {
  let running = 0;
  let most = 0;
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const host = await MeshEndpoint.open({
    transport: irohTransport(), secret: randomBytes(32), relays: "none", bind: "127.0.0.1:0",
    handle: async () => {
      most = Math.max(most, ++running);
      await held;
      running--;
      return { type: "kept", logs: [] };
    },
  });
  t.after(() => host.close());
  const asker = await MeshEndpoint.open({ transport: irohTransport(), secret: randomBytes(32), relays: "none", bind: "127.0.0.1:0" });
  t.after(() => asker.close());
  const asked = Array.from({ length: 40 }, () => asker.ask(host.address(), { type: "kept" }, "kept"));
  for (let waited = 0; running < meshLimits.streams && waited < 100; waited++) await delay(50);
  await delay(500);
  assert.equal(running, meshLimits.streams, "the rest wait their turn, unread");
  release();
  assert.deepEqual((await soon(Promise.all(asked), "every request being answered in its turn")).map(answer => answer.logs.length), Array.from({ length: 40 }, () => 0));
  assert.equal(most, meshLimits.streams);
  assert.equal((await asker.ping(host.address())).path.kind, "direct");
});

class Counting implements MeshTransport {
  readonly opened: MeshTransportOptions[] = [];
  constructor(private readonly inner: MeshTransport) {}
  open(options: MeshTransportOptions): Promise<MeshTransportEndpoint> {
    this.opened.push(options);
    return this.inner.open(options);
  }
}

test("the mesh's endpoint asks a transport for nothing but what the interface names", bounded, async t => {
  const transport = new Counting(irohTransport());
  const secret = randomBytes(32);
  const first = await MeshEndpoint.open({ transport, secret, relays: [], bind: "127.0.0.1:0" });
  t.after(() => first.close());
  const second = await MeshEndpoint.open({ transport, secret: randomBytes(32), relays: "none", bind: "127.0.0.1:0" });
  t.after(() => second.close());
  assert.deepEqual(transport.opened.map(options => [options.alpn, options.relays, options.bind, options.secret.length, options.streams]),
    [["pikibun/mesh/1", "none", "127.0.0.1:0", 32, meshLimits.streams], ["pikibun/mesh/1", "none", "127.0.0.1:0", 32, meshLimits.streams]], "an empty list of relays is no relay");
  assert.deepEqual(transport.opened.flatMap(options => Object.keys(options)).filter(key => !["secret", "alpn", "relays", "bind", "streams"].includes(key)), []);
  assert.equal(first.device, await publicKeyOfSecret(secret));
  assert.equal((await first.ping(second.address())).path.kind, "direct");
  await assert.rejects(MeshEndpoint.open({ transport, secret: randomBytes(31) }), /32 bytes/);
  await assert.rejects(MeshEndpoint.open({ transport, secret, relays: ["relay.example"] }), /Invalid relay address/);
  assert.equal(transport.opened.length, 2, "and is asked for nothing when what it was given is wrong");
  await assert.rejects(first.ping(first.address()), (error: unknown) => error instanceof MeshError && error.status === 400);
});
