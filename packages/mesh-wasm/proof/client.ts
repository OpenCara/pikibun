import { fromBase64url } from "../../shared/src/identity.js";
import { meshLimits, type MeshAddress } from "../../shared/src/mesh.js";
import type { MeshConnection, MeshStream, MeshTransportEndpoint } from "../../shared/src/mesh-transport.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const NEWLINE = 10;
const PIECE = 64 * 1024;

export function within<T>(work: Promise<T>, milliseconds: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} took longer than ${Math.round(milliseconds / 1000)}s`)), milliseconds);
    work.then(value => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}

export function dial(endpoint: MeshTransportEndpoint, to: MeshAddress, milliseconds: number): Promise<MeshConnection> {
  const connecting = endpoint.connect({ key: fromBase64url(to.device), ...(to.relay === undefined ? {} : { relay: to.relay }), direct: to.direct ?? [] });
  return within(connecting, milliseconds, "Connecting").catch((error: unknown) => {
    void connecting.then(connection => connection.close(), () => {});
    throw error;
  });
}

export async function writeAll(stream: MeshStream, bytes: Uint8Array): Promise<void> {
  for (let offset = 0; offset < bytes.length; offset += PIECE) await stream.send.write(bytes.subarray(offset, offset + PIECE));
}

async function head(stream: MeshStream, limit: number): Promise<{ line: Uint8Array; rest: number }> {
  const held: number[] = [];
  for (;;) {
    const chunk = await stream.recv.read(PIECE);
    if (!chunk) return { line: Uint8Array.from(held), rest: 0 };
    const at = chunk.indexOf(NEWLINE);
    for (const byte of at < 0 ? chunk : chunk.subarray(0, at)) held.push(byte);
    if (at >= 0) return { line: Uint8Array.from(held), rest: chunk.length - at - 1 };
    if (held.length > limit) throw new Error("The message is too large");
  }
}

async function count(stream: MeshStream, already: number): Promise<number> {
  let size = already;
  for (;;) {
    const chunk = await stream.recv.read(PIECE);
    if (!chunk) return size;
    size += chunk.length;
  }
}

export async function bench(connection: MeshConnection, bytes: number): Promise<{ bytes: number; thereMiBs: number; backMiBs: number }> {
  const stream = await connection.open();
  await writeAll(stream, encoder.encode(`${JSON.stringify({ type: "bench", bytes })}\n`));
  const piece = new Uint8Array(PIECE).fill(120);
  const sending = performance.now();
  for (let left = bytes; left > 0; left -= PIECE) await stream.send.write(piece.subarray(0, Math.min(PIECE, left)));
  await stream.send.finish();
  let received = 0;
  let first = 0;
  for (;;) {
    const chunk = await within(stream.recv.read(PIECE), 60_000, "Receiving");
    if (!chunk) break;
    if (!first) first = performance.now();
    received += chunk.length;
  }
  if (received !== bytes) throw new Error(`${received} of ${bytes} bytes came back`);
  const megabytes = bytes / (1024 * 1024);
  const rate = (milliseconds: number) => Math.round(megabytes / (milliseconds / 1000) * 100) / 100;
  return { bytes, thereMiBs: rate(first - sending), backMiBs: rate(performance.now() - first) };
}

export interface Served {
  pings: number;
  bench?: { bytes: number; downMs: number; upMs: number };
}

export async function serve(endpoint: MeshTransportEndpoint, served: Served): Promise<void> {
  for (;;) {
    const incoming = await endpoint.accept();
    if (!incoming) return;
    void (async () => {
      const connection = await incoming.accept();
      connection.limitStreams(meshLimits.streams);
      for (;;) {
        const stream = await connection.accept();
        void answer(stream, served).catch(() => {
          void stream.send.reset(1).catch(() => {});
          void stream.recv.stop(1).catch(() => {});
        });
      }
    })().catch(() => {});
  }
}

async function answer(stream: MeshStream, served: Served): Promise<void> {
  const { line, rest } = await head(stream, meshLimits.messageBytes);
  const asked = JSON.parse(decoder.decode(line)) as { type?: unknown; nonce?: unknown; bytes?: unknown };
  if (asked.type === "ping" && typeof asked.nonce === "string") {
    served.pings++;
    await writeAll(stream, encoder.encode(JSON.stringify({ type: "pong", nonce: asked.nonce })));
  } else if (asked.type === "bench" && typeof asked.bytes === "number") {
    const started = performance.now();
    const received = await count(stream, rest);
    const downMs = performance.now() - started;
    const back = new Uint8Array(PIECE).fill(120);
    const sending = performance.now();
    for (let left = asked.bytes; left > 0; left -= PIECE) await stream.send.write(back.subarray(0, Math.min(PIECE, left)));
    served.bench = { bytes: received, downMs: Math.round(downMs), upMs: Math.round(performance.now() - sending) };
  } else {
    await writeAll(stream, encoder.encode(JSON.stringify({ type: "error", status: 404, error: "This page doesn't answer that request" })));
  }
  await stream.send.finish();
}
