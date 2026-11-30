import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { BiStream, Connection, Endpoint, Incoming, RecvStream, SendStream, WatchHandle } from "@number0/iroh";
import { base64url, fromBase64url } from "../../../../packages/shared/src/identity.js";
import {
  MESH_ALPN, meshLimits, meshRequestType, meshRequestTypes, meshStreamRequestTypes, parseMeshAddress, parseMeshFrame, parseMeshRequest, parseMeshResponse, sameMeshAddress,
  validDirectAddress, validRelayUrl,
  type MeshAddress, type MeshFrame, type MeshRequest, type MeshResponse,
} from "../../../../packages/shared/src/mesh.js";
import { FailureLog, type LogLine } from "../failure-log.js";
import type { Iroh } from "./iroh.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const ALPN = Array.from(encoder.encode(MESH_ALPN));
const REQUEST_TIMEOUT = 15_000;
const SERVE_TIMEOUT = 30_000;
const CLOSE_TIMEOUT = 10_000;
const WATCH_IDLE_TIMEOUT = 45_000;
const CLOSED = 0n;
const REFUSED = 1n;
const NEWLINE = 10;

export type MeshRelays = "default" | "none" | readonly string[];

export interface MeshAsked {
  readonly signal: AbortSignal;
  body(): Promise<unknown>;
  send(frame: MeshFrame): Promise<void>;
}

export type MeshEnd = Extract<MeshFrame, { type: "end" }>;

export interface MeshEndpointOptions {
  iroh: Iroh;
  secret: Uint8Array;
  relays?: MeshRelays;
  bind?: string;
  onAddress?(address: MeshAddress): void;
  handle?(request: Exclude<MeshRequest, { type: "ping" }>, peer: string, asked: MeshAsked): Promise<MeshResponse | void> | MeshResponse | void;
  log?: LogLine;
}

export interface MeshPath {
  kind: "direct" | "relay" | "unknown";
  rttMs?: number;
}

export class MeshError extends Error {
  constructor(readonly status: number, message: string, options?: ErrorOptions) { super(message, options); }
}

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

function end(connection: Connection): void {
  try { connection.close(CLOSED, []); } catch { }
}

class ByteReader {
  readonly #chunks: Uint8Array[] = [];
  #size = 0;
  #ended = false;

  constructor(private readonly recv: RecvStream) {}

  async #fill(): Promise<Uint8Array | undefined> {
    if (this.#ended) return undefined;
    const chunk = Uint8Array.from(await this.recv.read(meshLimits.chunkBytes));
    if (!chunk.length) {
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

async function writeBytes(send: SendStream, bytes: Uint8Array, milliseconds: () => number): Promise<void> {
  for (let offset = 0; offset < bytes.length; offset += meshLimits.chunkBytes) {
    await within(send.writeAll(Array.from(bytes.subarray(offset, offset + meshLimits.chunkBytes))), milliseconds());
  }
}

function drop(stream: BiStream): void {
  void stream.send.reset(REFUSED).catch(() => {});
  void stream.recv.stop(REFUSED).catch(() => {});
}

function pathOf(connection: Connection): MeshPath {
  try {
    const selected = connection.paths().find(path => path.isSelected);
    if (!selected) return { kind: "unknown" };
    return { kind: selected.isRelay ? "relay" : selected.isIp ? "direct" : "unknown", rttMs: Math.round(selected.rttMs) };
  } catch {
    return { kind: "unknown" };
  }
}

export class MeshEndpoint {
  readonly device: string;
  readonly #accepted = new Set<Connection>();
  readonly #dialed = new Map<string, Promise<Connection>>();
  readonly #failures: FailureLog;
  readonly #serving: Promise<void>;
  #handshakes = 0;
  #watch?: WatchHandle;
  #published?: MeshAddress;
  #closing?: Promise<void>;

  private constructor(private readonly iroh: Iroh, private readonly endpoint: Endpoint, private readonly options: MeshEndpointOptions) {
    this.device = base64url(Uint8Array.from(endpoint.id().toBytes()));
    this.#failures = new FailureLog(options.log);
    this.#serving = this.#acceptLoop();
  }

  static async open(options: MeshEndpointOptions): Promise<MeshEndpoint> {
    if (options.secret.length !== 32) throw new Error("A device key's secret is 32 bytes");
    const { Endpoint, RelayMode, presetMinimal } = options.iroh;
    const relays = options.relays ?? "default";
    if (typeof relays !== "string" && !relays.every(validRelayUrl)) throw new Error("Invalid relay address");
    const builder = Endpoint.builder();
    presetMinimal(builder);
    builder.relayMode(relays === "default" ? RelayMode.defaultMode() : relays === "none" || !relays.length ? RelayMode.disabled() : RelayMode.customFromUrls([...relays]));
    if (options.bind) builder.bindAddr(options.bind);
    builder.alpns([ALPN]);
    builder.secretKey(Array.from(options.secret));
    const mesh = new MeshEndpoint(options.iroh, await builder.bind(), options);
    if (options.onAddress) mesh.#watch = mesh.endpoint.watchAddr(() => mesh.#publish());
    return mesh;
  }

  address(): MeshAddress {
    const address = this.endpoint.addr();
    const relay = address.relayUrl();
    const direct = [...new Set(address.directAddresses())].filter(item => validDirectAddress(item) && !/^(?:0\.0\.0\.0|\[::\]):/.test(item)).slice(0, meshLimits.directAddresses);
    return { device: this.device, ...(relay && validRelayUrl(relay) ? { relay } : {}), ...(direct.length ? { direct } : {}) };
  }

  #publish(): void {
    if (this.#closing) return;
    let address: MeshAddress;
    try { address = this.address(); } catch { return; }
    if (sameMeshAddress(address, this.#published)) return;
    this.#published = address;
    try { this.options.onAddress?.(address); }
    catch (error) { this.#failures.report("Publishing the mesh address failed", error); }
  }

  async #acceptLoop(): Promise<void> {
    while (!this.#closing) {
      let incoming: Incoming | null;
      try { incoming = await this.endpoint.acceptNext(); }
      catch (error) {
        if (this.#closing || this.endpoint.isClosed()) return;
        this.#failures.report("Accepting a mesh connection failed", error);
        await delay(1000);
        continue;
      }
      if (!incoming) return;
      if (this.#closing || this.#accepted.size + this.#handshakes >= meshLimits.connections) {
        void incoming.refuse().catch(() => {});
        continue;
      }
      this.#handshakes++;
      void this.#accept(incoming);
    }
  }

  async #accept(incoming: Incoming): Promise<void> {
    let connection: Connection;
    try { connection = await (await incoming.accept()).connect(); }
    catch { return; }
    finally { this.#handshakes--; }
    if (this.#closing) return end(connection);
    this.#accepted.add(connection);
    const held = { watches: 0, gone: new AbortController() };
    try {
      const peer = base64url(Uint8Array.from(connection.remoteId().toBytes()));
      connection.setMaxConcurrentBiStreams(BigInt(meshLimits.streams));
      connection.setMaxConcurrentUniStreams(0n);
      for (;;) {
        let stream: BiStream;
        try { stream = await connection.acceptBi(); } catch { break; }
        void this.#answer(stream, peer, held);
      }
    } catch (error) {
      this.#failures.report("Serving a mesh connection failed", error);
      end(connection);
    } finally {
      held.gone.abort();
      this.#accepted.delete(connection);
    }
  }

  async #answer(stream: BiStream, peer: string, held: { watches: number; gone: AbortController }): Promise<void> {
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
        const refused = "refusal" in parsed ? parsed.refusal : misplaced ?? (held.watches >= meshLimits.watches ? refusal(429, "This host holds no more watches for one connection") : undefined);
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
          : misplaced ?? await within(this.#respond(parsed.request, peer, exchange), SERVE_TIMEOUT) ?? refusal(500, "This host gave no answer");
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
    return { refusal: (meshRequestTypes as readonly string[]).includes(type) ? refusal(400, "Invalid mesh request") : refusal(404, "This host doesn't answer that request"), streamed };
  }

  async #respond(request: MeshRequest, peer: string, asked: MeshAsked): Promise<MeshResponse | void> {
    if (request.type === "ping") return { type: "pong", nonce: request.nonce };
    if (!this.options.handle) return refusal(404, "This host doesn't answer that request");
    try { return await this.options.handle(request, peer, asked); }
    catch (error) {
      if (error instanceof MeshError) return refusal(error.status, error.message.slice(0, 300));
      this.#failures.report(`Answering a mesh request (${request.type}) failed`, error);
      return refusal(500, "This host couldn't answer");
    }
  }

  #forget(device: string, dialing: Promise<Connection>): void {
    if (this.#dialed.get(device) === dialing) this.#dialed.delete(device);
  }

  async #connection(to: MeshAddress, left: () => number): Promise<{ connection: Connection; dialing: Promise<Connection>; reused: boolean }> {
    const pooled = this.#dialed.get(to.device);
    if (pooled) {
      const connection = await within(pooled, left()).catch((error: unknown) => {
        if (error instanceof MeshError) throw error;
        return undefined;
      });
      if (connection && connection.closeReason() === null) return { connection, dialing: pooled, reused: true };
      this.#forget(to.device, pooled);
    }
    const { EndpointAddr, EndpointId } = this.iroh;
    const dialing = this.endpoint.connect(new EndpointAddr(EndpointId.fromBytes(Array.from(fromBase64url(to.device))), to.relay ?? null, to.direct ?? []), ALPN);
    this.#dialed.set(to.device, dialing);
    const forget = () => this.#forget(to.device, dialing);
    void dialing.then(connection => connection.closed().then(forget, forget), forget);
    try { return { connection: await within(dialing, left(), end), dialing, reused: false }; }
    catch (error) {
      forget();
      throw error instanceof MeshError ? new MeshError(504, "The peer couldn't be reached in time") : failure(error);
    }
  }

  async #open(to: MeshAddress, request: MeshRequest, body: unknown, left: () => number): Promise<{ stream: BiStream; connection: Connection; payload: Uint8Array }> {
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
    try { return { stream: await within(dialed.connection.openBi(), left()), connection: dialed.connection, payload }; }
    catch (error) {
      this.#forget(address.device, dialed.dialing);
      if (!dialed.reused || left() <= 0) throw failure(error);
      dialed = await this.#connection(address, left);
      try { return { stream: await within(dialed.connection.openBi(), left()), connection: dialed.connection, payload }; }
      catch (again) {
        this.#forget(address.device, dialed.dialing);
        throw failure(again);
      }
    }
  }

  async request(to: MeshAddress, request: MeshRequest, { timeoutMs = REQUEST_TIMEOUT, body }: { timeoutMs?: number; body?: unknown } = {}): Promise<{ response: MeshResponse; path: MeshPath }> {
    const deadline = performance.now() + timeoutMs;
    const left = () => deadline - performance.now();
    const { stream, connection, payload } = await this.#open(to, request, body, left);
    try {
      const sent = writeBytes(stream.send, payload, left).then(() => within(stream.send.finish(), left()));
      if (body === undefined) await sent; else await sent.catch(() => {});
      const limit = request.type === "session" || request.type === "session-create" ? meshLimits.sessionAnswerBytes : meshLimits.answerBytes;
      const bytes = await within(new ByteReader(stream.recv).rest(limit), left());
      let response: MeshResponse | null;
      try { response = parseMeshResponse(JSON.parse(decoder.decode(bytes))); } catch { response = null; }
      if (!response) throw new MeshError(502, "The peer's answer wasn't understood");
      return { response, path: pathOf(connection) };
    } catch (error) {
      drop(stream);
      throw failure(error);
    }
  }

  async watch(to: MeshAddress, request: Extract<MeshRequest, { type: "session-watch" }>, frame: (frame: Exclude<MeshFrame, MeshEnd>) => void | Promise<void>,
    { timeoutMs = REQUEST_TIMEOUT, idleMs = WATCH_IDLE_TIMEOUT, signal }: { timeoutMs?: number; idleMs?: number; signal?: AbortSignal } = {}): Promise<MeshEnd> {
    const deadline = performance.now() + timeoutMs;
    const left = () => deadline - performance.now();
    const { stream, payload } = await this.#open(to, request, undefined, left);
    const stopped = Promise.withResolvers<undefined>();
    const stop = () => stopped.resolve(undefined);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    try {
      await writeBytes(stream.send, payload, left);
      await within(stream.send.finish(), left());
      const reader = new ByteReader(stream.recv);
      for (;;) {
        const reading = within(reader.line(meshLimits.sessionAnswerBytes), idleMs);
        void reading.catch(() => {});
        const line = await Promise.race([reading, stopped.promise.then(() => "stopped" as const)]);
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
    const nonce = randomBytes(16).toString("base64url");
    const started = performance.now();
    const { response, path } = await this.request(to, { type: "ping", nonce }, options);
    if (response.type === "error") throw new MeshError(response.status, response.error);
    if (response.type !== "pong" || response.nonce !== nonce) throw new MeshError(502, "The peer answered another ping");
    return { milliseconds: Math.round(performance.now() - started), path };
  }

  close(): Promise<void> {
    this.#closing ??= (async () => {
      const settled = async (what: string, work: Promise<unknown> | undefined) => {
        if (!work) return;
        try { await within(work, CLOSE_TIMEOUT); }
        catch (error) { if (error instanceof MeshError) this.#failures.report(`Closing the mesh endpoint: ${what} didn't finish within ${CLOSE_TIMEOUT / 1000}s`, error); }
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
