import { base64url } from "../../../packages/shared/src/identity";
import { within } from "./client";
import type { MeshConnection, MeshRecvStream, MeshStream, MeshTransport, MeshTransportEndpoint } from "../../../packages/shared/src/mesh-transport";

const ALPN = "pikibun/mesh-conformance/1";
const PIECE = 64 * 1024;

function holds(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

const pause = (milliseconds: number) => new Promise<"pending">(resolve => { setTimeout(() => resolve("pending"), milliseconds); });
const outcome = <T,>(work: Promise<T>) => work.then(value => ({ value }), (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
const settles = (work: Promise<unknown>, what: string) => within(work.then(() => undefined, () => undefined), 10_000, what);
const rejects = async (work: Promise<unknown>, what: string) => holds("error" in await within(outcome(work), 10_000, what), `${what} resolved`);

async function all(recv: MeshRecvStream): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await recv.read(PIECE);
    if (!chunk) break;
    holds(chunk.length > 0 && chunk.length <= PIECE, "A read gave no bytes, or more than it was asked for");
    chunks.push(chunk);
    size += chunk.length;
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function digest(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.length));
  copy.set(bytes);
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", copy)));
}

async function pair(dialler: MeshTransportEndpoint, listener: MeshTransportEndpoint, most: number): Promise<{ out: MeshConnection; in: MeshConnection }> {
  const { direct } = listener.address();
  const dialling = dialler.connect({ key: listener.key, direct: direct.filter(address => address.startsWith("127.0.0.1:")) });
  const incoming = await within(listener.accept(), 10_000, "A connection arriving");
  holds(incoming !== undefined, "An open endpoint accepted nothing");
  const accepted = await within(incoming.accept(), 10_000, "A handshake");
  accepted.limitStreams(most);
  return { out: await within(dialling, 10_000, "Dialling"), in: accepted };
}

async function opened(from: MeshConnection, to: MeshConnection): Promise<{ out: MeshStream; in: MeshStream }> {
  const out = await within(from.open(), 10_000, "Opening a stream");
  await out.send.write(Uint8Array.of(1));
  const arrived = await within(to.accept(), 10_000, "A stream arriving");
  holds((await arrived.recv.read(PIECE))?.[0] === 1, "A stream's first byte arrived otherwise");
  return { out, in: arrived };
}

export async function conformance(transport: MeshTransport, streams: number): Promise<string[]> {
  const kept: string[] = [];
  const secret = () => crypto.getRandomValues(new Uint8Array(32));
  const open = () => transport.open({ secret: secret(), alpn: ALPN, relays: "none", bind: "127.0.0.1:0", streams });
  const [left, right] = await Promise.all([open(), open()]);
  try {
    holds(left.key.length === 32 && right.key.length === 32 && base64url(left.key) !== base64url(right.key), "Two endpoints share a key, or a key isn't 32 bytes");
    holds(left.address().relay === undefined && left.address().direct.some(address => address.startsWith("127.0.0.1:")), "An endpoint bound to loopback with no relay says otherwise");
    const watch = left.watchAddress(() => {});
    await within(watch.stop(), 2_000, "Ending an address watch");
    kept.push("an endpoint has a key and an address");

    const first = await pair(left, right, streams);
    holds(base64url(first.out.peer) === base64url(right.key) && base64url(first.in.peer) === base64url(left.key), "A connection names another peer than the one it reached");
    const sent = crypto.getRandomValues(new Uint8Array(PIECE));
    const body = new Uint8Array(3 * PIECE + 1000);
    for (let offset = 0; offset < body.length; offset += PIECE) body.set(sent.subarray(0, Math.min(PIECE, body.length - offset)), offset);
    const asking = await first.out.open();
    const answering = (async () => {
      const stream = await first.in.accept();
      const received = await all(stream.recv);
      holds(await stream.recv.read(PIECE) === undefined, "A read past the end gave something");
      await stream.send.write(new TextEncoder().encode(`${received.length} ${await digest(received)}`));
      await stream.send.finish();
      await settles(stream.send.stopped(), "The asker reading an answer to its end");
    })();
    for (let offset = 0; offset < body.length; offset += PIECE) await asking.send.write(body.subarray(offset, offset + PIECE));
    await asking.send.finish();
    holds(new TextDecoder().decode(await within(all(asking.recv), 10_000, "An answer")) === `${body.length} ${await digest(body)}`, "A body of several pieces arrived otherwise than it was sent");
    await within(answering, 10_000, "The answering side");
    await settles(asking.send.stopped(), "The answerer reading a request to its end");
    holds((await first.out.path()).kind === "direct" && (await first.in.path()).kind === "direct", "A connection on loopback isn't direct");
    kept.push("a body of several pieces crosses whole, a read ends at the end, and both sides learn the other read it all");

    const stopping = await opened(first.out, first.in);
    const reading = outcome(stopping.in.recv.read(PIECE));
    const hearing = outcome(stopping.out.send.stopped());
    holds(await Promise.race([reading, hearing, pause(300)]) === "pending", "A read with nothing to read ended, or a writer was told its reader had gone");
    const stopped = performance.now();
    await stopping.in.recv.stop(1);
    holds("error" in await within(reading, 2_000, "A stopped read"), "A read that was stopped gave bytes");
    const took = Math.round(performance.now() - stopped);
    await settles(stopping.out.send.stopped(), "Hearing that the peer stopped reading");
    await rejects((async () => { for (let round = 0; round < 64; round++) await stopping.out.send.write(sent); })(), "Writing to a peer that stopped reading");
    kept.push(`a stop ends a read in flight at once (${took} ms), and the sender hears of it`);

    const resetting = await opened(first.out, first.in);
    await resetting.out.send.reset(1);
    await rejects(all(resetting.in.recv), "Reading a stream its sender reset");
    await rejects(resetting.out.send.write(sent), "Writing to a stream that was reset");
    kept.push("a reset reaches the reader as a failure, never as the end");

    const narrow = await pair(left, right, streams);
    const held: { out: MeshStream; in: MeshStream }[] = [];
    for (let count = 0; count < streams; count++) held.push(await opened(narrow.out, narrow.in));
    const over = outcome(narrow.out.open());
    holds(await Promise.race([over, pause(500)]) === "pending", `A peer opened more than the ${streams} streams the other side allows`);
    const one = held[0]!;
    await one.out.send.finish();
    holds(await one.in.recv.read(PIECE) === undefined, "A finished stream didn't end");
    await one.in.send.finish();
    holds(await one.out.recv.read(PIECE) === undefined, "A finished stream didn't end");
    holds("value" in await within(over, 10_000, "Opening a stream once another closed"), "A stream didn't open once another closed");
    kept.push(`an endpoint's limit of ${streams} streams holds from a connection's first stream, and frees as they close`);

    const closing = settles(narrow.in.closed(), "Hearing that the peer closed a connection");
    const waiting = outcome(narrow.in.accept());
    const cut = outcome(held[1]!.in.recv.read(PIECE));
    narrow.out.close();
    await closing;
    await settles(narrow.in.closed(), "A closed connection saying so to whoever asks later");
    holds("error" in await within(waiting, 10_000, "Accepting on a closed connection"), "A closed connection gave a stream");
    holds("error" in await within(cut, 10_000, "A read in flight on a closed connection"), "A read in flight outlived its connection");
    await rejects(narrow.out.open(), "Opening a stream on a closed connection");
    kept.push("closing a connection ends what waits on it, on both sides");

    const other = await transport.open({ secret: secret(), alpn: "pikibun/another/1", relays: "none", bind: "127.0.0.1:0", streams });
    try {
      const stray = outcome(other.connect({ key: right.key, direct: right.address().direct.filter(address => address.startsWith("127.0.0.1:")) }));
      const misdialled = await within(right.accept(), 10_000, "Another protocol's dial arriving");
      holds(misdialled !== undefined, "An open endpoint accepted nothing");
      await rejects(misdialled.accept(), "Another protocol's handshake");
      holds("error" in await within(stray, 15_000, "A dial with another protocol"), "A dial with another protocol was established");
    } finally {
      await other.close().catch(() => {});
    }
    kept.push("a dial with another protocol arrives, and its handshake is never finished");

    const refused = outcome(left.connect({ key: right.key, direct: right.address().direct.filter(address => address.startsWith("127.0.0.1:")) }));
    const incoming = await within(right.accept(), 10_000, "A connection arriving");
    holds(incoming !== undefined, "An open endpoint accepted nothing");
    incoming.refuse();
    holds("error" in await within(refused, 15_000, "A refused dial"), "A refused connection was established");
    kept.push("a refused connection is never established");

    const last = outcome(right.accept());
    await within(right.close(), 15_000, "Closing an endpoint");
    const ended = await within(last, 10_000, "Accepting on a closed endpoint");
    holds("value" in ended && ended.value === undefined, "A closed endpoint's accept didn't end with nothing");
    await rejects(right.connect({ key: left.key, direct: [...left.address().direct] }), "Dialling from a closed endpoint");
    kept.push("a closed endpoint accepts nothing more and dials nobody");
    return kept;
  } finally {
    await Promise.all([left.close().catch(() => {}), right.close().catch(() => {})]);
  }
}
