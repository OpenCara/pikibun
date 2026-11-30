import { base64url } from "../../shared/src/identity.js";
import {
  browserTransport, loadMeshWasm, type MeshConnection, type MeshIncoming, type MeshRecvStream, type MeshStream, type MeshTransportEndpoint,
} from "../src/transport.js";
import assert from "./shims/node-assert.js";

interface Report {
  userAgent: string;
  cases: { name: string; ms: number; error?: string }[];
  repeatedDials?: { refusedInMs: number; afterRefusal: number; afterAnotherProtocol: number };
  done: boolean;
  error?: string;
}

const ALPN = "pikibun/transport-test/1";
const params = new URLSearchParams(location.search);
const relays = (params.get("relay") ?? "default") === "default" ? "default" as const : params.get("relay")!.split(",");
const report: Report = { userAgent: navigator.userAgent, cases: [], done: false };
const shown = document.getElementById("report")!;
const state = document.getElementById("state")!;
Object.assign(globalThis, { proof: report });

const transport = browserTransport(loadMeshWasm({ module: new URL("./pkg/mesh_wasm.js", location.href) }));
const random = (length: number) => {
  const bytes = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += 65536) crypto.getRandomValues(bytes.subarray(offset, offset + 65536));
  return bytes;
};
const delay = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

function soon<T>(work: Promise<T>, what: string, milliseconds = 15_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), milliseconds);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function fails(work: Promise<unknown>, what: string): Promise<void> {
  await assert.rejects(soon(work, what), (error: unknown) => !(error instanceof Error && error.message.startsWith("Timed out waiting")), `${what}: by itself, and in time`);
}

async function publicKeyOfSecret(secret: Uint8Array): Promise<string> {
  const wrapped = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20, ...secret]);
  const key = await crypto.subtle.importKey("pkcs8", wrapped, { name: "Ed25519" }, true, ["sign"]);
  return (await crypto.subtle.exportKey("jwk", key)).x!;
}

async function opened(closing: (() => Promise<void>)[], secret: Uint8Array = random(32), alpn = ALPN): Promise<MeshTransportEndpoint> {
  const endpoint = await transport.open({ secret, alpn, relays });
  closing.push(() => endpoint.close());
  await soon(new Promise<void>(resolve => {
    if (endpoint.address().relay) return resolve();
    const watching = endpoint.watchAddress(() => { if (endpoint.address().relay) { void watching.stop(); resolve(); } });
  }), "a relay", 30_000);
  return endpoint;
}

async function connected(left: MeshTransportEndpoint, right: MeshTransportEndpoint): Promise<{ dialed: MeshConnection; accepted: MeshConnection }> {
  const incoming = right.accept();
  const dialing = left.connect({ key: right.key, ...right.address() });
  const accepted = await soon((await soon(incoming, "a connection arriving"))!.accept(), "its handshake");
  return { dialed: await soon(dialing, "the dialled connection"), accepted };
}

async function all(recv: MeshRecvStream, most = 64 * 1024): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for (;;) {
    const part = await soon(recv.read(most), "bytes to read");
    if (part === undefined) {
      const joined = new Uint8Array(parts.reduce((sum, item) => sum + item.length, 0));
      parts.reduce((offset, item) => { joined.set(item, offset); return offset + item.length; }, 0);
      return joined;
    }
    assert.ok(part.length >= 1 && part.length <= most, "a read gives at least one byte and at most what was asked for");
    parts.push(part);
  }
}

const cases: [string, (closing: (() => Promise<void>)[]) => Promise<void>][] = [
  ["an endpoint in a browser is addressed by its key, and reaches another through a relay by an address alone", async closing => {
    const secret = random(32);
    const [left, right] = await Promise.all([opened(closing, secret), opened(closing)]);
    assert.ok(left.key instanceof Uint8Array && left.key.length === 32);
    assert.equal(base64url(left.key), await publicKeyOfSecret(secret), "the endpoint's key is the public half of the secret it was given");
    const reach = right.address();
    assert.ok(reach.relay && /^https?:\/\//.test(reach.relay), "its address is its relay's");
    assert.deepEqual([...reach.direct], [], "and it has no address of its own");

    const { dialed, accepted } = await connected(left, right);
    assert.deepEqual(dialed.peer, right.key);
    assert.deepEqual(accepted.peer, left.key, "the side that accepts learns the key that dialled");
    accepted.limitStreams(16);
    const path = await dialed.path();
    assert.equal(path.kind, "relay");
    assert.ok(path.rttMs === undefined || path.rttMs >= 0);

    const watch = left.watchAddress(() => {});
    await soon(watch.stop(), "the address watch stopping");

    const learning = accepted.closed();
    dialed.close();
    await soon(dialed.closed(), "the closed connection saying so");
    await soon(learning, "the other side learning of it");
    await soon(accepted.closed(), "a connection that closed saying so to whoever asks later");
    await fails(accepted.accept(), "a closed connection giving no stream");
    await fails(dialed.open(), "a closed connection opening no stream");
  }],
  ["a stream is written, finished, read to its end, reset and stopped as the interface says", async closing => {
    const [left, right] = await Promise.all([opened(closing), opened(closing)]);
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
    const sent = random(200_000);
    for (let offset = 0; offset < sent.length; offset += 64 * 1024) await whole.asker.send.write(sent.subarray(offset, offset + 64 * 1024));
    await whole.asker.send.finish();
    assert.deepEqual(await all(whole.answerer.recv, 10_000), sent, "what was written arrives whole and in order, then the end");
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

    const waiting = await exchange();
    const pending = waiting.answerer.recv.read(10);
    void pending.catch(() => {});
    await delay(100);
    await waiting.answerer.recv.stop(1);
    await fails(soon(pending, "a read in flight being given up by a stop", 1_000), "a read that was stopped");

    const cut = await exchange();
    const reading = cut.answerer.recv.read(10);
    void reading.catch(() => {});
    accepted.close();
    await fails(reading, "a read in flight ending with its connection");
    await fails(cut.asker.send.write(new Uint8Array(64 * 1024)).then(() => cut.asker.send.finish()).then(() => all(cut.asker.recv)), "a stream of a closed connection");
  }],
  ["an endpoint turns a connection away, finishes no handshake of another protocol, and accepts nothing once it is closed", async closing => {
    const [left, right, other] = await Promise.all([opened(closing), opened(closing), opened(closing, random(32), "pikibun/another/1")]);
    let next = right.accept();
    const arrival = async (what: string): Promise<MeshIncoming | undefined> => {
      const incoming = await soon(next, what);
      next = right.accept();
      return incoming;
    };
    const repeated = async (): Promise<number> => {
      for (let count = 0; ; count++) {
        const again = await Promise.race([next, delay(500).then(() => "nothing" as const)]);
        if (again === "nothing" || count === 8) return count;
        again?.refuse();
        next = right.accept();
      }
    };

    const dialing = left.connect({ key: right.key, ...right.address() });
    void dialing.catch(() => {});
    (await arrival("a connection arriving"))!.refuse();
    const began = performance.now();
    await fails(soon(dialing, "the refusal reaching the dialler", 10_000), "a refused connection never opening");
    const refusedInMs = Math.round(performance.now() - began);
    const afterRefusal = await repeated();

    const stray = other.connect({ key: right.key, ...right.address() });
    void stray.catch(() => {});
    const misdialled = await arrival("another protocol's dial arriving");
    await fails(misdialled!.accept(), "another protocol's handshake");
    await other.close();
    await fails(stray, "a dial ending with its endpoint");
    report.repeatedDials = { refusedInMs, afterRefusal, afterAnotherProtocol: await repeated() };

    await right.close();
    assert.equal(await soon(next, "accepting ending with the endpoint"), undefined, "a closed endpoint has no next connection");
    assert.equal(await soon(right.accept(), "accepting on a closed endpoint"), undefined);
  }],
];

async function run(): Promise<void> {
  for (const [name, work] of cases) {
    state.textContent = name;
    const closing: (() => Promise<void>)[] = [];
    const began = performance.now();
    let error: string | undefined;
    try { await work(closing); } catch (thrown) { error = thrown instanceof Error ? thrown.message : String(thrown); }
    await Promise.all(closing.map(close => soon(close(), "an endpoint closing").catch(() => {})));
    report.cases.push({ name, ms: Math.round(performance.now() - began), ...(error === undefined ? {} : { error }) });
    shown.textContent = JSON.stringify(report, null, 2);
  }
  const failed = report.cases.filter(item => item.error);
  if (failed.length) throw new Error(failed.map(item => `${item.name}: ${item.error}`).join("; ").slice(0, 2000));
  report.done = true;
}

run().catch((error: unknown) => { report.error = error instanceof Error ? error.message : String(error); }).finally(() => {
  state.textContent = report.error ? `Failed: ${report.error}` : "Done";
  shown.textContent = JSON.stringify(report, null, 2);
  document.title = report.error ? "failed" : "done";
});
