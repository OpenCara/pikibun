import { fromBase64url } from "../../shared/src/identity.js";
import { meshLimits, parseMeshFrame, parseMeshResponse, type MeshAddress, type MeshFrame, type MeshRequest, type MeshResponse } from "../../shared/src/mesh.js";
import type { MeshConnection, MeshStream, MeshTransportEndpoint } from "../src/transport.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const NEWLINE = 10;
const PIECE = 64 * 1024;

export class Refused extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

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

export class Reader {
  #held: Uint8Array[] = [];
  #ended = false;

  constructor(private readonly stream: MeshStream) {}

  async #fill(): Promise<boolean> {
    if (this.#ended) return false;
    const chunk = await this.stream.recv.read(PIECE);
    if (!chunk) {
      this.#ended = true;
      return false;
    }
    this.#held.push(chunk);
    return true;
  }

  #joined(): Uint8Array {
    const joined = new Uint8Array(this.#held.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of this.#held) {
      joined.set(chunk, offset);
      offset += chunk.length;
    }
    this.#held = joined.length ? [joined] : [];
    return joined;
  }

  async line(limit: number): Promise<Uint8Array | undefined> {
    for (;;) {
      const joined = this.#joined();
      const at = joined.indexOf(NEWLINE);
      if (at >= 0) {
        this.#held = at + 1 < joined.length ? [joined.subarray(at + 1)] : [];
        return joined.subarray(0, at);
      }
      if (joined.length > limit) throw new Refused(413, "The message is too large");
      if (!await this.#fill()) {
        this.#held = [];
        return joined.length ? joined : undefined;
      }
    }
  }

  async rest(limit: number): Promise<Uint8Array> {
    let size = this.#held.reduce((sum, chunk) => sum + chunk.length, 0);
    while (await this.#fill()) {
      size += this.#held.at(-1)!.length;
      if (size > limit) throw new Refused(413, "The message is too large");
    }
    const joined = this.#joined();
    this.#held = [];
    return joined;
  }

  async count(): Promise<number> {
    let size = this.#held.reduce((sum, chunk) => sum + chunk.length, 0);
    this.#held = [];
    for (;;) {
      const chunk = this.#ended ? undefined : await this.stream.recv.read(PIECE);
      if (!chunk) return size;
      size += chunk.length;
    }
  }
}

function payload(request: { type: string }, body: unknown): Uint8Array {
  const head = encoder.encode(JSON.stringify(request));
  if (body === undefined) return head;
  const carried = encoder.encode(JSON.stringify(body));
  const bytes = new Uint8Array(head.length + 1 + carried.length);
  bytes.set(head);
  bytes[head.length] = NEWLINE;
  bytes.set(carried, head.length + 1);
  return bytes;
}

export async function exchange(connection: MeshConnection, asked: { type: string }, options: { body?: unknown; timeoutMs?: number; limit?: number } = {}): Promise<unknown> {
  const stream = await within(connection.open(), options.timeoutMs ?? 15_000, "Opening a stream");
  const work = (async () => {
    await writeAll(stream, payload(asked, options.body));
    await stream.send.finish();
    return JSON.parse(decoder.decode(await new Reader(stream).rest(options.limit ?? meshLimits.answerBytes))) as unknown;
  })();
  try { return await within(work, options.timeoutMs ?? 15_000, `The request ${asked.type}`); }
  catch (error) {
    void stream.send.reset(1).catch(() => {});
    void stream.recv.stop(1).catch(() => {});
    throw error;
  }
}

export async function request(connection: MeshConnection, asked: MeshRequest, options: { body?: unknown; timeoutMs?: number } = {}): Promise<MeshResponse> {
  const large = asked.type === "session" || asked.type === "session-create";
  const response = parseMeshResponse(await exchange(connection, asked, { ...options, limit: large ? meshLimits.sessionAnswerBytes : meshLimits.answerBytes }));
  if (!response) throw new Error(`The host's answer to ${asked.type} wasn't understood`);
  return response;
}

export async function ask<K extends MeshResponse["type"]>(connection: MeshConnection, asked: MeshRequest, expected: K, options: { body?: unknown; timeoutMs?: number } = {}): Promise<Extract<MeshResponse, { type: K }>> {
  const response = await request(connection, asked, options);
  if (response.type === "error") throw new Refused(response.status, response.error);
  if (response.type !== expected) throw new Error(`The host answered ${asked.type} with ${response.type}`);
  return response as Extract<MeshResponse, { type: K }>;
}

export async function watch(connection: MeshConnection, asked: Extract<MeshRequest, { type: "session-watch" }>, frame: (frame: MeshFrame) => boolean, timeoutMs = 20_000): Promise<{ stoppedInMs: number }> {
  const stream = await within(connection.open(), timeoutMs, "Opening a stream");
  await writeAll(stream, payload(asked, undefined));
  await stream.send.finish();
  const reader = new Reader(stream);
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const line = await within(reader.line(meshLimits.sessionAnswerBytes), Math.max(0, deadline - performance.now()), "A watched session's next frame");
    if (!line) throw new Error("The host closed the watch without saying why");
    const parsed = parseMeshFrame(JSON.parse(decoder.decode(line)));
    if (!parsed) throw new Error("A watched session's frame wasn't understood");
    if (parsed.type === "end") throw new Refused(parsed.status, parsed.reason);
    if (frame(parsed)) break;
  }
  const reading = stream.recv.read(PIECE).then(() => "read", () => "rejected");
  const started = performance.now();
  await stream.recv.stop(0);
  await within(reading, 5_000, "Stopping a watch whose read is in flight");
  return { stoppedInMs: Math.round(performance.now() - started) };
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

export async function serve(endpoint: MeshTransportEndpoint, served: { pings: number; bench?: { bytes: number; downMs: number; upMs: number } }): Promise<void> {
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

async function answer(stream: MeshStream, served: { pings: number; bench?: { bytes: number; downMs: number; upMs: number } }): Promise<void> {
  const reader = new Reader(stream);
  const head = await reader.line(meshLimits.messageBytes);
  const asked = JSON.parse(decoder.decode(head ?? new Uint8Array())) as { type?: unknown; nonce?: unknown; bytes?: unknown };
  if (asked.type === "ping" && typeof asked.nonce === "string") {
    served.pings++;
    await writeAll(stream, encoder.encode(JSON.stringify({ type: "pong", nonce: asked.nonce })));
  } else if (asked.type === "bench" && typeof asked.bytes === "number") {
    const started = performance.now();
    const received = await reader.count();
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
