import { base64url } from "../../shared/src/identity.js";
import { decodeMeshAddress, MESH_ALPN, type MeshAddress } from "../../shared/src/mesh.js";
import type { MeshPath, MeshTransportEndpoint } from "../../shared/src/mesh-transport.js";
import { delay, fails, random, soon, transportContract } from "../../../tests/helpers/mesh-transport-contract.js";
import { browserTransport, loadMeshWasm } from "../src/transport.js";
import { bench, dial, serve, within, writeAll, type Served } from "./client.js";
import assert from "./shims/node-assert.js";
import test, { registered } from "./shims/node-test.js";

interface Report {
  userAgent: string;
  cases: { name: string; ms: number; error?: string }[];
  againstTheBinding?: {
    stopped: { settledInMs: number };
    stopWhileReading: { settledInMs: number };
    resetWhileWriting: { acceptedBytes: number; settledInMs: number };
  };
  betweenTwoInThisPage?: { bytes: number; thereMiBs: number; backMiBs: number; path: MeshPath };
  address?: MeshAddress;
  served: Served;
  done: boolean;
  error?: string;
}

const params = new URLSearchParams(location.search);
const relays = (params.get("relay") ?? "default") === "default" ? "default" as const : params.get("relay")!.split(",");
const standIn = decodeMeshAddress(params.get("standin"));
const own = Number(params.get("own") ?? 0);
const report: Report = { userAgent: navigator.userAgent, cases: [], served: { pings: 0 }, done: false };
const shown = document.getElementById("report")!;
const state = document.getElementById("state")!;
Object.assign(globalThis, { proof: report });

const module = () => loadMeshWasm({ module: new URL("./pkg/mesh_wasm.js", location.href) });
const transport = browserTransport(module());

async function reached(endpoint: MeshTransportEndpoint): Promise<string> {
  await soon(new Promise<void>(resolve => {
    if (endpoint.address().relay) return resolve();
    const watching = endpoint.watchAddress(() => {
      if (!endpoint.address().relay) return;
      void watching.stop();
      resolve();
    });
  }), "a relay", 30_000);
  return endpoint.address().relay!;
}

transportContract({ name: "iroh in WebAssembly", transport, relays, path: "relay", stopsAtOnce: true, limitsStreams: true });

test("an endpoint in a browser refuses what a browser can't do: no relay, an address to listen on, a key that isn't 32 bytes, and a plain relay from a page served over HTTPS", async () => {
  const options = { secret: random(32), alpn: MESH_ALPN };
  await assert.rejects(transport.open({ ...options, relays: "none" }), /only through a relay/);
  await assert.rejects(transport.open({ ...options, relays: [] }), /only through a relay/);
  await assert.rejects(transport.open({ ...options, relays, bind: "127.0.0.1:0" }), /can't choose where its endpoint listens/);
  await assert.rejects(transport.open({ ...options, secret: random(31), relays }), /32 bytes/);
  await assert.rejects(transport.open({ ...options, relays, streams: 1.5 }), /whole number/);
  await assert.rejects(browserTransport(module(), { protocol: "https:" }).open({ ...options, relays: ["http://relay.example"] }), /a relay with a certificate/);
});

if (standIn) {
  test("against iroh's Node.js binding, a stream learns that its peer stopped reading, and a stop and a reset give up the read and the write in flight", async t => {
    const endpoint = await transport.open({ secret: random(32), alpn: MESH_ALPN, relays });
    t.after(() => endpoint.close());
    await reached(endpoint);
    const other = await dial(endpoint, standIn, 30_000);
    const piece = new Uint8Array(64 * 1024).fill(120);
    const head = (type: string) => new TextEncoder().encode(`${JSON.stringify({ type })}\n`);

    const stopping = await other.open();
    const stopped = stopping.send.stopped();
    await writeAll(stopping, head("stopper"));
    let began = performance.now();
    await soon(stopped, "learning that the peer stopped reading", 5_000);
    const stoppedInMs = Math.round(performance.now() - began);
    await fails((async () => { for (;;) await stopping.send.write(piece); })(), "writing to a peer that stopped reading");

    const sinking = await other.open();
    await writeAll(sinking, head("sink"));
    let acceptedBytes = 0;
    let writing = sinking.send.write(piece);
    for (;;) {
      const taken = await Promise.race([writing.then(() => true), delay(500).then(() => false)]);
      if (!taken) break;
      acceptedBytes += piece.length;
      assert.ok(acceptedBytes <= 256 * 1024 * 1024, "a peer that reads nothing makes a write wait");
      writing = sinking.send.write(piece);
    }
    void writing.catch(() => {});
    began = performance.now();
    void sinking.send.reset(1);
    await fails(soon(writing, "a write in flight being given up by a reset", 1_000), "a write that was reset");
    const resetInMs = Math.round(performance.now() - began);

    const quiet = await other.open();
    await writeAll(quiet, head("sink"));
    const reading = quiet.recv.read(64 * 1024);
    void reading.catch(() => {});
    assert.equal(await Promise.race([reading.then(() => "settled", () => "settled"), delay(500).then(() => "waiting")]), "waiting", "a read waits on a stream nobody writes to");
    began = performance.now();
    void quiet.recv.stop(1);
    await fails(soon(reading, "a read in flight being given up by a stop", 1_000), "a read that was stopped");
    const stopInMs = Math.round(performance.now() - began);
    void quiet.send.reset(1);

    const resetting = await other.open();
    await writeAll(resetting, head("resetter"));
    await resetting.send.finish();
    await fails((async () => { for (let reads = 0; reads < 64; reads++) if (await within(resetting.recv.read(64 * 1024), 5_000, "Reading a stream the peer reset") === undefined) return; })(), "a read of a stream the peer reset");
    other.close();
    report.againstTheBinding = { stopped: { settledInMs: stoppedInMs }, stopWhileReading: { settledInMs: stopInMs }, resetWhileWriting: { acceptedBytes, settledInMs: resetInMs } };
  });
}

async function run(): Promise<void> {
  for (const item of registered) {
    state.textContent = item.name;
    const began = performance.now();
    let error: string | undefined;
    try { await item.run(); } catch (thrown) { error = thrown instanceof Error ? thrown.message : String(thrown); }
    report.cases.push({ name: item.name, ms: Math.round(performance.now() - began), ...(error === undefined ? {} : { error }) });
    shown.textContent = JSON.stringify(report, null, 2);
  }
  const failed = report.cases.filter(item => item.error);
  if (failed.length) throw new Error(failed.map(item => `${item.name}: ${item.error}`).join("; ").slice(0, 2000));

  state.textContent = "Opening an endpoint for iroh's Node.js binding to dial";
  const serving = await transport.open({ secret: random(32), alpn: MESH_ALPN, relays });
  report.address = { device: base64url(serving.key), relay: await reached(serving) };
  void serve(serving, report.served);
  if (own > 0) {
    state.textContent = "Moving bytes between two endpoints of this page";
    const second = await transport.open({ secret: random(32), alpn: MESH_ALPN, relays });
    try {
      await reached(second);
      const between = await dial(second, report.address, 30_000);
      report.betweenTwoInThisPage = { ...await bench(between, own), path: await between.path() };
      between.close();
    } finally {
      await second.close();
    }
  }
  report.done = true;
}

run().catch((error: unknown) => { report.error = error instanceof Error ? error.message : String(error); }).finally(() => {
  state.textContent = report.error ? `Failed: ${report.error}` : "Done";
  shown.textContent = JSON.stringify(report, null, 2);
  document.title = report.error ? "failed" : "done";
});
