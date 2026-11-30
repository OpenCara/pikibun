import { base64url, fromBase64url } from "./identity.js";
import {
  MESH_ALPN, meshLimits, meshRequestType, meshRequestTypes, meshStreamRequestTypes, parseMeshAddress, parseMeshFrame, parseMeshRequest, parseMeshResponse, sameMeshAddress,
  validDirectAddress, validRelayUrl,
  type MeshAddress, type MeshFrame, type MeshRequest, type MeshResponse,
} from "./mesh.js";
import type {
  MeshConnection, MeshIncoming, MeshPath, MeshRecvStream, MeshRelays, MeshSendStream, MeshStream, MeshTransport, MeshTransportEndpoint, MeshWatch,
} from "./mesh-transport.js";

export type { MeshPath, MeshRelays } from "./mesh-transport.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const REQUEST_TIMEOUT = 15_000;
const SERVE_TIMEOUT = 30_000;
const CLOSE_TIMEOUT = 10_000;
const PATH_TIMEOUT = 2_000;
const WATCH_IDLE_TIMEOUT = 45_000;
const ACCEPT_RETRY_MS = 1_000;
const CLOSED = 0;
const REFUSED = 1;
const NEWLINE = 10;

export type MeshReport = (context: string, error: unknown) => void;

export interface MeshAsked {
  readonly signal: AbortSignal;
  body(): Promise<unknown>;
  send(frame: MeshFrame): Promise<void>;
}

export type MeshEnd = Extract<MeshFrame, { type: "end" }>;

export interface MeshEndpointOptions {
  transport: MeshTransport;
  secret: Uint8Array;
  relays?: MeshRelays;
  bind?: string;
  onAddress?(address: MeshAddress): void;
  handle?(request: Exclude<MeshRequest, { type: "ping" }>, peer: string, asked: MeshAsked): Promise<MeshResponse | void> | MeshResponse | void;
  report?: MeshReport;
  called?: "host" | "device";
}

export class MeshError extends Error {
  constructor(readonly status: number, message: string, options?: ErrorOptions) { super(message, options); }
}

const clock = (): number => (typeof performance === "undefined" ? Date.now() : performance.now());

const sleep = (milliseconds: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, milliseconds); });

function within<T>(work: Promise<T>, milliseconds: number, late?: (value: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      void work.then(value => late?.(value), () => {});
      reject(new MeshError(504, "The peer didn't answer in time"));
    }, Math.max(0, milliseconds));
    work.then(value => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}

function failure(error: unknown): MeshError {
  return error instanceof MeshError ? error : new MeshError(502, "The peer couldn't be reached, or closed the connection", { cause: error });
}

function refusal(status: number, error: string): MeshResponse {
  return { type: "error", status, error };
}

function end(connection: MeshConnection): void {
  try { connection.close(); } catch { }
}

class ByteReader {
  readonly #chunks: Uint8Array[] = [];
  #size = 0;
  #ended = false;

  constructor(private readonly recv: MeshRecvStream) {}

  async #fill(): Promise<Uint8Array | undefined> {
    if (this.#ended) return undefined;
    const chunk = await this.recv.read(meshLimits.chunkBytes);
    if (!chunk?.length) {
      this.#ended = true;
      return undefined;
    }
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    return chunk;
  }

  #take(count: number, skip = 0): Uint8Array {
    const taken = new Uint8Array(count);
    let filled = 0;
    let left = count + skip;
    while (left > 0) {
      const first = this.#chunks[0]!;
      const used = Math.min(first.length, left);
      const kept = Math.min(used, count - filled);
      taken.set(first.subarray(0, kept), filled);
      filled += kept;
      left -= used;
      if (used === first.length) this.#chunks.shift(); else this.#chunks[0] = first.subarray(used);
    }
    this.#size -= count + skip;
    return taken;
  }

  async line(limit: number): Promise<{ bytes: Uint8Array; more: boolean } | undefined> {
    let scanned = 0;
    for (let index = 0; ; index++) {
      if (index === this.#chunks.length && !await this.#fill()) return this.#size ? { bytes: this.#take(this.#size), more: false } : undefined;
      const at = this.#chunks[index]!.indexOf(NEWLINE);
      if (at >= 0) {
        if (scanned + at > limit) throw new MeshError(413, "The message is too large");
        return { bytes: this.#take(scanned + at, 1), more: true };
      }
      scanned += this.#chunks[index]!.length;
      if (scanned > limit) throw new MeshError(413, "The message is too large");
    }
  }

  async rest(limit: number): Promise<Uint8Array> {
    if (this.#size > limit) throw new MeshError(413, "The message is too large");
    while (await this.#fill()) if (this.#size > limit) throw new MeshError(413, "The message is too large");
    return this.#take(this.#size);
  }
}

async function writeBytes(send: MeshSendStream, bytes: Uint8Array, milliseconds: () => number): Promise<void> {
  for (let offset = 0; offset < bytes.length; offset += meshLimits.chunkBytes) {
    await within(send.write(bytes.subarray(offset, offset + meshLimits.chunkBytes)), milliseconds());
  }
}

function drop(stream: MeshStream): void {
  void stream.send.reset(REFUSED).catch(() => {});
  void stream.recv.stop(REFUSED).catch(() => {});
}

async function pathOf(connection: MeshConnection): Promise<MeshPath> {
  try {
    const path = await within(connection.path(), PATH_TIMEOUT);
    const kind = path.kind === "direct" || path.kind === "relay" ? path.kind : "unknown";
    return { kind, ...(typeof path.rttMs === "number" && Number.isFinite(path.rttMs) ? { rttMs: Math.round(path.rttMs) } : {}) };
  } catch {
    return { kind: "unknown" };
  }
}

export class MeshEndpoint {
  readonly device: string;
  readonly #accepted = new Set<MeshConnection>();
  readonly #dialed = new Map<string, Promise<MeshConnection>>();
  readonly #gone = new WeakSet<MeshConnection>();
  readonly #report: MeshReport;
  readonly #called: string;
  readonly #serving: Promise<void>;
  #handshakes = 0;
  #watch?: MeshWatch;
  #published?: MeshAddress;
  #closing?: Promise<void>;

  private constructor(private readonly endpoint: MeshTransportEndpoint, private readonly options: MeshEndpointOptions) {
    this.device = base64url(endpoint.key);
    this.#report = options.report ?? (() => {});
    this.#called = options.called ?? "host";
    this.#serving = this.#acceptLoop();
  }

  static async open(options: MeshEndpointOptions): Promise<MeshEndpoint> {
    if (options.secret.length !== 32) throw new Error("A device key's secret is 32 bytes");
    const relays = options.relays ?? "default";
    if (typeof relays !== "string" && !relays.every(validRelayUrl)) throw new Error("Invalid relay address");
    const mesh = new MeshEndpoint(await options.transport.open({
      secret: options.secret, alpn: MESH_ALPN, relays: typeof relays === "string" ? relays : relays.length ? [...relays] : "none", ...(options.bind ? { bind: options.bind } : {}),
      streams: meshLimits.streams,
    }), options);
    if (options.onAddress) mesh.#watch = mesh.endpoint.watchAddress(() => mesh.#publish());
    return mesh;
  }

  address(): MeshAddress {
    const reach = this.endpoint.address();
    const direct = [...new Set(reach.direct)].filter(item => validDirectAddress(item) && !/^(?:0\.0\.0\.0|\[::\]):/.test(item)).slice(0, meshLimits.directAddresses);
    return { device: this.device, ...(reach.relay && validRelayUrl(reach.relay) ? { relay: reach.relay } : {}), ...(direct.length ? { direct } : {}) };
  }

  #publish(): void {
    if (this.#closing) return;
    let address: MeshAddress;
    try { address = this.address(); } catch { return; }
    if (sameMeshAddress(address, this.#published)) return;
    this.#published = address;
    try { this.options.onAddress?.(address); }
    catch (error) { this.#report("Publishing the mesh address failed", error); }
  }

  async #acceptLoop(): Promise<void> {
    while (!this.#closing) {
      let incoming: MeshIncoming | undefined;
      try { incoming = await this.endpoint.accept(); }
      catch (error) {
        if (this.#closing) return;
        this.#report("Accepting a mesh connection failed", error);
        await sleep(ACCEPT_RETRY_MS);
        continue;
      }
      if (!incoming) return;
      if (this.#closing || this.#accepted.size + this.#handshakes >= meshLimits.connections) {
        try { incoming.refuse(); } catch { }
        continue;
      }
      this.#handshakes++;
      void this.#accept(incoming);
    }
  }

  async #accept(incoming: MeshIncoming): Promise<void> {
    let connection: MeshConnection;
    try { connection = await incoming.accept(); }
    catch { return; }
    finally { this.#handshakes--; }
    if (this.#closing) return end(connection);
    this.#accepted.add(connection);
    const held = { watches: 0, gone: new AbortController() };
    let answering = 0;
    let freed = () => {};
    const answered = () => {
      answering--;
      freed();
    };
    const closed = connection.closed().then(() => true as const, () => true as const);
    try {
      const peer = base64url(connection.peer);
      connection.limitStreams(meshLimits.streams);
      for (;;) {
        if (answering >= meshLimits.streams) {
          if (await Promise.race([new Promise<false>(resolve => { freed = () => resolve(false); }), closed])) break;
          continue;
        }
        let stream: MeshStream;
        try { stream = await connection.accept(); } catch { break; }
        answering++;
        void this.#answer(stream, peer, held).then(answered, answered);
      }
    } catch (error) {
      this.#report("Serving a mesh connection failed", error);
      end(connection);
    } finally {
      held.gone.abort();
      this.#accepted.delete(connection);
    }
  }

  async #answer(stream: MeshStream, peer: string, held: { watches: number; gone: AbortController }): Promise<void> {
    const reader = new ByteReader(stream.recv);
    const stopped = new AbortController();
    const stop = () => stopped.abort();
    held.gone.signal.addEventListener("abort", stop, { once: true });
    let watching = false;
    try {
      const head = await within(reader.line(meshLimits.messageBytes), SERVE_TIMEOUT);
      const parsed = this.#parse(head?.bytes ?? new Uint8Array());
      const carries = "request" in parsed && parsed.request.type === "session" && parsed.request.body === true;
      const misplaced = "request" in parsed && (head?.more ?? false) !== carries ? refusal(400, carries ? "The request's body is missing" : "That request takes no body") : undefined;
      let ended = false;
      const send = async (frame: MeshFrame) => {
        if (ended) return;
        ended = frame.type === "end";
        const line = encoder.encode(`${JSON.stringify(frame)}\n`);
        if (line.length > meshLimits.sessionAnswerBytes) throw new MeshError(500, "The frame was too large to send");
        await writeBytes(stream.send, line, () => SERVE_TIMEOUT);
      };
      const exchange: MeshAsked = {
        signal: stopped.signal,
        send,
        body: async () => {
          if (!carries) throw new MeshError(400, "That request has no body");
          const bytes = await within(reader.rest(meshLimits.bodyBytes), SERVE_TIMEOUT);
          try { return JSON.parse(decoder.decode(bytes)) as unknown; } catch { throw new MeshError(400, "The request's body isn't JSON"); }
        },
      };
      if (parsed.streamed) {
        const refused = "refusal" in parsed ? parsed.refusal : misplaced ?? (held.watches >= meshLimits.watches ? refusal(429, `This ${this.#called} holds no more watches for one connection`) : undefined);
        if (refused?.type === "error") await send({ type: "end", status: refused.status, reason: refused.error });
        else if ("request" in parsed) {
          held.watches++;
          watching = true;
          void stream.send.stopped().then(stop, stop);
          const answer = await this.#respond(parsed.request, peer, exchange);
          if (answer?.type === "error") await send({ type: "end", status: answer.status, reason: answer.error });
          else await send({ type: "end", status: 200, reason: "The host ended the stream" });
        }
      } else {
        const answer = "refusal" in parsed ? parsed.refusal
          : misplaced ?? await within(this.#respond(parsed.request, peer, exchange), SERVE_TIMEOUT) ?? refusal(500, `This ${this.#called} gave no answer`);
        const limit = answer.type === "session" ? meshLimits.sessionAnswerBytes : meshLimits.answerBytes;
        let bytes = encoder.encode(JSON.stringify(answer));
        if (bytes.length > limit) bytes = encoder.encode(JSON.stringify(refusal(500, "The answer was too large to send")));
        await writeBytes(stream.send, bytes, () => SERVE_TIMEOUT);
      }
      await within(stream.send.finish(), SERVE_TIMEOUT);
      void stream.recv.stop(CLOSED).catch(() => {});
    } catch {
      drop(stream);
    } finally {
      if (watching) held.watches--;
      held.gone.signal.removeEventListener("abort", stop);
      stopped.abort();
    }
  }

  #parse(bytes: Uint8Array): { request: MeshRequest; streamed: boolean } | { refusal: MeshResponse; streamed: boolean } {
    let value: unknown;
    try { value = JSON.parse(decoder.decode(bytes)); } catch { return { refusal: refusal(400, "That isn't a mesh request"), streamed: false }; }
    const type = meshRequestType(value);
    if (!type) return { refusal: refusal(400, "That isn't a mesh request"), streamed: false };
    const streamed = (meshStreamRequestTypes as readonly string[]).includes(type);
    const request = parseMeshRequest(value);
    if (request) return { request, streamed };
    return { refusal: (meshRequestTypes as readonly string[]).includes(type) ? refusal(400, "Invalid mesh request") : refusal(404, `This ${this.#called} doesn't answer that request`), streamed };
  }

  async #respond(request: MeshRequest, peer: string, asked: MeshAsked): Promise<MeshResponse | void> {
    if (request.type === "ping") return { type: "pong", nonce: request.nonce };
    if (!this.options.handle) return refusal(404, `This ${this.#called} doesn't answer that request`);
    try { return await this.options.handle(request, peer, asked); }
    catch (error) {
      if (error instanceof MeshError) return refusal(error.status, error.message.slice(0, 300));
      this.#report(`Answering a mesh request (${request.type}) failed`, error);
      return refusal(500, `This ${this.#called} couldn't answer`);
    }
  }

  #forget(device: string, dialing: Promise<MeshConnection>): void {
    if (this.#dialed.get(device) === dialing) this.#dialed.delete(device);
  }

  async #connection(to: MeshAddress, left: () => number): Promise<{ connection: MeshConnection; dialing: Promise<MeshConnection>; reused: boolean }> {
    const pooled = this.#dialed.get(to.device);
    if (pooled) {
      const connection = await within(pooled, left()).catch((error: unknown) => {
        if (error instanceof MeshError) throw error;
        return undefined;
      });
      if (connection && !this.#gone.has(connection)) return { connection, dialing: pooled, reused: true };
      this.#forget(to.device, pooled);
    }
    const dialing = this.endpoint.connect({ key: fromBase64url(to.device), ...(to.relay ? { relay: to.relay } : {}), direct: to.direct ?? [] });
    this.#dialed.set(to.device, dialing);
    const forget = () => this.#forget(to.device, dialing);
    void dialing.then(connection => {
      const gone = () => { this.#gone.add(connection); forget(); };
      void connection.closed().then(gone, gone);
    }, forget);
    try { return { connection: await within(dialing, left(), end), dialing, reused: false }; }
    catch (error) {
      forget();
      throw error instanceof MeshError ? new MeshError(504, "The peer couldn't be reached in time") : failure(error);
    }
  }

  async #open(to: MeshAddress, request: MeshRequest, body: unknown, left: () => number): Promise<{ stream: MeshStream; connection: MeshConnection; payload: Uint8Array }> {
    const address = parseMeshAddress(to);
    if (!address) throw new MeshError(400, "Invalid mesh address");
    if (address.device === this.device) throw new MeshError(400, "That address is this endpoint's own");
    if (this.#closing) throw new MeshError(503, "The mesh endpoint is closed");
    const head = encoder.encode(JSON.stringify(request));
    if (head.length > meshLimits.messageBytes) throw new MeshError(413, "The request is too large");
    const carried = body === undefined ? undefined : encoder.encode(JSON.stringify(body));
    if (carried && carried.length > meshLimits.bodyBytes) throw new MeshError(413, "The request's body is too large");
    const payload = new Uint8Array(head.length + (carried ? carried.length + 1 : 0));
    payload.set(head);
    if (carried) {
      payload[head.length] = NEWLINE;
      payload.set(carried, head.length + 1);
    }
    let dialed = await this.#connection(address, left);
    try { return { stream: await within(dialed.connection.open(), left()), connection: dialed.connection, payload }; }
    catch (error) {
      this.#forget(address.device, dialed.dialing);
      if (!dialed.reused || left() <= 0) throw failure(error);
      dialed = await this.#connection(address, left);
      try { return { stream: await within(dialed.connection.open(), left()), connection: dialed.connection, payload }; }
      catch (again) {
        this.#forget(address.device, dialed.dialing);
        throw failure(again);
      }
    }
  }

  async request(to: MeshAddress, request: MeshRequest, { timeoutMs = REQUEST_TIMEOUT, body }: { timeoutMs?: number; body?: unknown } = {}): Promise<{ response: MeshResponse; path: MeshPath }> {
    const deadline = clock() + timeoutMs;
    const left = () => deadline - clock();
    const { stream, connection, payload } = await this.#open(to, request, body, left);
    try {
      const sent = writeBytes(stream.send, payload, left).then(() => within(stream.send.finish(), left()));
      if (body === undefined) await sent; else await sent.catch(() => {});
      const limit = request.type === "session" || request.type === "session-create" ? meshLimits.sessionAnswerBytes : meshLimits.answerBytes;
      const bytes = await within(new ByteReader(stream.recv).rest(limit), left());
      let response: MeshResponse | null;
      try { response = parseMeshResponse(JSON.parse(decoder.decode(bytes))); } catch { response = null; }
      if (!response) throw new MeshError(502, "The peer's answer wasn't understood");
      return { response, path: await pathOf(connection) };
    } catch (error) {
      drop(stream);
      throw failure(error);
    }
  }

  async watch(to: MeshAddress, request: Extract<MeshRequest, { type: "session-watch" }>, frame: (frame: Exclude<MeshFrame, MeshEnd>) => void | Promise<void>,
    { timeoutMs = REQUEST_TIMEOUT, idleMs = WATCH_IDLE_TIMEOUT, signal }: { timeoutMs?: number; idleMs?: number; signal?: AbortSignal } = {}): Promise<MeshEnd> {
    const deadline = clock() + timeoutMs;
    const left = () => deadline - clock();
    const { stream, payload } = await this.#open(to, request, undefined, left);
    let stop = () => {};
    const stopped = new Promise<"stopped">(resolve => { stop = () => resolve("stopped"); });
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    try {
      await writeBytes(stream.send, payload, left);
      await within(stream.send.finish(), left());
      const reader = new ByteReader(stream.recv);
      for (;;) {
        const reading = within(reader.line(meshLimits.sessionAnswerBytes), idleMs);
        void reading.catch(() => {});
        const line = await Promise.race([reading, stopped]);
        if (line === "stopped") {
          drop(stream);
          return { type: "end", status: 499, reason: "The asker stopped watching" };
        }
        if (!line) throw new MeshError(502, "The peer closed the stream without saying why");
        let parsed: MeshFrame | null;
        try { parsed = parseMeshFrame(JSON.parse(decoder.decode(line.bytes))); } catch { parsed = null; }
        if (!parsed) throw new MeshError(502, "The peer's answer wasn't understood");
        if (parsed.type === "end") {
          void stream.recv.stop(CLOSED).catch(() => {});
          return parsed;
        }
        await frame(parsed);
      }
    } catch (error) {
      drop(stream);
      throw failure(error);
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }

  async ask<K extends MeshResponse["type"]>(to: MeshAddress, request: MeshRequest, expected: K, options: { timeoutMs?: number; body?: unknown } = {}): Promise<Extract<MeshResponse, { type: K }>> {
    const { response } = await this.request(to, request, options);
    if (response.type === "error") throw new MeshError(response.status, response.error);
    if (response.type !== expected) throw new MeshError(502, "The peer's answer wasn't understood");
    return response as Extract<MeshResponse, { type: K }>;
  }

  async ping(to: MeshAddress, options: { timeoutMs?: number } = {}): Promise<{ milliseconds: number; path: MeshPath }> {
    const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const started = clock();
    const { response, path } = await this.request(to, { type: "ping", nonce }, options);
    if (response.type === "error") throw new MeshError(response.status, response.error);
    if (response.type !== "pong" || response.nonce !== nonce) throw new MeshError(502, "The peer answered another ping");
    return { milliseconds: Math.round(clock() - started), path };
  }

  close(): Promise<void> {
    this.#closing ??= (async () => {
      const settled = async (what: string, work: Promise<unknown> | undefined) => {
        if (!work) return;
        try { await within(work, CLOSE_TIMEOUT); }
        catch (error) { if (error instanceof MeshError) this.#report(`Closing the mesh endpoint: ${what} didn't finish within ${CLOSE_TIMEOUT / 1000}s`, error); }
      };
      await settled("stopping its address watch", this.#watch?.stop());
      for (const connection of this.#accepted) end(connection);
      for (const dialing of this.#dialed.values()) void dialing.then(end, () => {});
      this.#dialed.clear();
      await settled("closing iroh's endpoint", this.endpoint.close());
      await settled("its accept loop", this.#serving);
    })();
    return this.#closing;
  }
}
