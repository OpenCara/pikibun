import { base64url, fromBase64url } from "../../../packages/shared/src/identity";
import {
  meshLimits, parseMeshAddress, parseMeshFrame, parseMeshRequest, parseMeshResponse, validDirectAddress, validRelayUrl,
  type MeshAddress, type MeshFrame, type MeshRequest, type MeshResponse,
} from "../../../packages/shared/src/mesh";
import type { MeshConnection, MeshPath, MeshRecvStream, MeshSendStream, MeshStream, MeshTransportEndpoint } from "../../../packages/shared/src/mesh-transport";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const NEWLINE = 10;
const DONE = 0;
const GIVEN_UP = 1;

export class Refused extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function within<T>(work: Promise<T>, milliseconds: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Refused(504, `${what} took longer than ${Math.round(milliseconds / 100) / 10}s`)), Math.max(0, milliseconds));
    work.then(value => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}

function joined(chunks: readonly Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function readAll(recv: MeshRecvStream, limit: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await recv.read(meshLimits.chunkBytes);
    if (!chunk) return joined(chunks, size);
    size += chunk.length;
    if (size > limit) throw new Refused(413, "The message is too large");
    chunks.push(chunk);
  }
}

async function writeAll(send: MeshSendStream, bytes: Uint8Array): Promise<void> {
  for (let offset = 0; offset < bytes.length; offset += meshLimits.chunkBytes) await send.write(bytes.subarray(offset, offset + meshLimits.chunkBytes));
}

function give(stream: MeshStream): void {
  void stream.send.reset(GIVEN_UP).catch(() => {});
  void stream.recv.stop(GIVEN_UP).catch(() => {});
}

export interface Watched {
  frames: number;
  end: Extract<MeshFrame, { type: "end" }>;
}

export class LittleClient {
  readonly #dialed = new Map<string, Promise<MeshConnection>>();
  readonly device: string;

  constructor(readonly endpoint: MeshTransportEndpoint) {
    this.device = base64url(endpoint.key);
  }

  dialled(): Promise<MeshConnection>[] { return [...this.#dialed.values()]; }

  address(): MeshAddress {
    const { relay, direct } = this.endpoint.address();
    const own = [...new Set(direct)].filter(item => validDirectAddress(item) && !/^(?:0\.0\.0\.0|\[::\]):/.test(item)).slice(0, meshLimits.directAddresses);
    const address = parseMeshAddress({ device: this.device, ...(relay && validRelayUrl(relay) ? { relay } : {}), ...(own.length ? { direct: own } : {}) });
    if (!address) throw new Error("This endpoint's address isn't one the mesh takes");
    return address;
  }

  #connection(to: MeshAddress): Promise<MeshConnection> {
    let dialing = this.#dialed.get(to.device);
    if (!dialing) {
      dialing = this.endpoint.connect({ key: fromBase64url(to.device), ...(to.relay ? { relay: to.relay } : {}), direct: to.direct ?? [] });
      this.#dialed.set(to.device, dialing);
      const forget = () => { if (this.#dialed.get(to.device) === dialing) this.#dialed.delete(to.device); };
      void dialing.then(connection => connection.closed().then(forget), forget);
    }
    return dialing;
  }

  async held(to: MeshAddress, tries: number, milliseconds = 1_500): Promise<number> {
    const connection = await within(this.#connection(to), 15_000, "Reaching the peer");
    let open = 0;
    let counting = true;
    const streams: MeshStream[] = [];
    for (let attempt = 0; attempt < tries; attempt++) {
      void connection.open().then(async stream => {
        if (!counting) return give(stream);
        streams.push(stream);
        await stream.send.write(Uint8Array.of(123));
        if (counting) open++;
      }).catch(() => {});
    }
    await new Promise<void>(resolve => { setTimeout(resolve, milliseconds); });
    counting = false;
    for (const stream of streams) give(stream);
    return open;
  }

  async request(to: MeshAddress, request: MeshRequest, { body, timeoutMs = 15_000 }: { body?: unknown; timeoutMs?: number } = {}): Promise<{ response: MeshResponse; path: MeshPath }> {
    const deadline = performance.now() + timeoutMs;
    const left = () => deadline - performance.now();
    const connection = await within(this.#connection(to), left(), "Reaching the peer");
    const stream = await within(connection.open(), left(), "Opening a stream");
    try {
      const head = encoder.encode(JSON.stringify(request));
      const carried = body === undefined ? undefined : encoder.encode(JSON.stringify(body));
      const payload = new Uint8Array(head.length + (carried ? carried.length + 1 : 0));
      payload.set(head);
      if (carried) {
        payload[head.length] = NEWLINE;
        payload.set(carried, head.length + 1);
      }
      await within(writeAll(stream.send, payload).then(() => stream.send.finish()), left(), "Sending the request");
      const limit = request.type === "session" || request.type === "session-create" ? meshLimits.sessionAnswerBytes : meshLimits.answerBytes;
      const bytes = await within(readAll(stream.recv, limit), left(), "The peer's answer");
      let response: MeshResponse | null;
      try { response = parseMeshResponse(JSON.parse(decoder.decode(bytes))); } catch { response = null; }
      if (!response) throw new Refused(502, "The peer's answer wasn't understood");
      return { response, path: await connection.path() };
    } catch (error) {
      give(stream);
      throw error;
    }
  }

  async ask<K extends MeshResponse["type"]>(to: MeshAddress, request: MeshRequest, expected: K, options: { body?: unknown; timeoutMs?: number } = {}): Promise<Extract<MeshResponse, { type: K }>> {
    const { response } = await this.request(to, request, options);
    if (response.type === "error") throw new Refused(response.status, response.error);
    if (response.type !== expected) throw new Refused(502, `The peer answered ${response.type} where ${expected} was asked`);
    return response as Extract<MeshResponse, { type: K }>;
  }

  async watch(to: MeshAddress, request: Extract<MeshRequest, { type: "session-watch" }>, enough: (frame: MeshFrame) => boolean, timeoutMs = 30_000): Promise<Watched> {
    const deadline = performance.now() + timeoutMs;
    const left = () => deadline - performance.now();
    const connection = await within(this.#connection(to), left(), "Reaching the peer");
    const stream = await within(connection.open(), left(), "Opening a stream");
    try {
      await within(writeAll(stream.send, encoder.encode(JSON.stringify(request))).then(() => stream.send.finish()), left(), "Sending the request");
      let pending: Uint8Array = new Uint8Array(0);
      let frames = 0;
      for (;;) {
        const at = pending.indexOf(NEWLINE);
        if (at < 0) {
          const chunk = await within(stream.recv.read(meshLimits.chunkBytes), left(), "The stream's next frame");
          if (!chunk) throw new Refused(502, "The peer closed the stream without saying why");
          pending = joined([pending, chunk], pending.length + chunk.length);
          continue;
        }
        const line = pending.subarray(0, at);
        pending = pending.slice(at + 1);
        let frame: MeshFrame | null;
        try { frame = parseMeshFrame(JSON.parse(decoder.decode(line))); } catch { frame = null; }
        if (!frame) throw new Refused(502, "The peer's frame wasn't understood");
        if (frame.type === "end") return { frames, end: frame };
        frames++;
        if (enough(frame)) {
          const reading = stream.recv.read(meshLimits.chunkBytes).then(() => "read" as const, () => "stopped" as const);
          const started = performance.now();
          await stream.recv.stop(DONE);
          const outcome = await within(reading, 2_000, "Stopping a read in flight");
          return { frames, end: { type: "end", status: 499, reason: `The asker stopped watching, and its read in flight ended (${outcome}) ${Math.round(performance.now() - started)} ms later` } };
        }
      }
    } catch (error) {
      give(stream);
      throw error;
    }
  }
}

export interface Served {
  requests: string[];
  stop(): void;
}

export function serve(endpoint: MeshTransportEndpoint, answer: (request: MeshRequest, peer: string) => Promise<MeshResponse> | MeshResponse, dialled: Promise<MeshConnection>[] = []): Served {
  const served: Served = { requests: [], stop() { serving = false; } };
  let serving = true;
  const answerStream = async (stream: MeshStream, peer: string) => {
    try {
      const bytes = await within(readAll(stream.recv, meshLimits.messageBytes), 30_000, "A peer's request");
      let response: MeshResponse;
      try {
        const request = parseMeshRequest(JSON.parse(decoder.decode(bytes)));
        if (!request) response = { type: "error", status: 400, error: "Invalid mesh request" };
        else {
          served.requests.push(request.type);
          response = request.type === "ping" ? { type: "pong", nonce: request.nonce } : await answer(request, peer);
        }
      } catch (error) {
        response = error instanceof Refused ? { type: "error", status: error.status, error: error.message.slice(0, 300) } : { type: "error", status: 500, error: "This device couldn't answer" };
      }
      await writeAll(stream.send, encoder.encode(JSON.stringify(response)));
      await stream.send.finish();
    } catch {
      give(stream);
    }
  };
  const serveConnection = async (connection: MeshConnection) => {
    const peer = base64url(connection.peer);
    connection.limitStreams(meshLimits.streams);
    while (serving) {
      let stream: MeshStream;
      try { stream = await connection.accept(); } catch { return; }
      void answerStream(stream, peer);
    }
  };
  for (const dialling of dialled) void dialling.then(serveConnection, () => {});
  void (async () => {
    while (serving) {
      const incoming = await endpoint.accept().catch(() => undefined);
      if (!incoming) return;
      if (!serving) {
        incoming.refuse();
        return;
      }
      void incoming.accept().then(serveConnection, () => {});
    }
  })();
  return served;
}
