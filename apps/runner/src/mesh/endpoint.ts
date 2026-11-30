import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { BiStream, Connection, Endpoint, Incoming, WatchHandle } from "@number0/iroh";
import { base64url, fromBase64url } from "../../../../packages/shared/src/identity.js";
import {
  MESH_ALPN, meshLimits, meshRequestType, meshRequestTypes, parseMeshAddress, parseMeshRequest, parseMeshResponse, sameMeshAddress, validDirectAddress, validRelayUrl,
  type MeshAddress, type MeshRequest, type MeshResponse,
} from "../../../../packages/shared/src/mesh.js";
import { FailureLog, type LogLine } from "../failure-log.js";
import type { Iroh } from "./iroh.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const ALPN = Array.from(encoder.encode(MESH_ALPN));
const REQUEST_TIMEOUT = 15_000;
const SERVE_TIMEOUT = 30_000;
const CLOSE_TIMEOUT = 10_000;
const CLOSED = 0n;
const REFUSED = 1n;

export type MeshRelays = "default" | "none" | readonly string[];

export interface MeshEndpointOptions {
  iroh: Iroh;
  secret: Uint8Array;
  relays?: MeshRelays;
  bind?: string;
  onAddress?(address: MeshAddress): void;
  handle?(request: Exclude<MeshRequest, { type: "ping" }>, peer: string): Promise<MeshResponse> | MeshResponse;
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
    try {
      const peer = base64url(Uint8Array.from(connection.remoteId().toBytes()));
      connection.setMaxConcurrentBiStreams(BigInt(meshLimits.streams));
      connection.setMaxConcurrentUniStreams(0n);
      for (;;) {
        let stream: BiStream;
        try { stream = await connection.acceptBi(); } catch { break; }
        void this.#answer(stream, peer);
      }
    } catch (error) {
      this.#failures.report("Serving a mesh connection failed", error);
      end(connection);
    } finally {
      this.#accepted.delete(connection);
    }
  }

  async #answer(stream: BiStream, peer: string): Promise<void> {
    try {
      const bytes = await within(stream.recv.readToEnd(meshLimits.messageBytes), SERVE_TIMEOUT);
      let answer = encoder.encode(JSON.stringify(await within(this.#respond(Uint8Array.from(bytes), peer), SERVE_TIMEOUT)));
      if (answer.length > meshLimits.answerBytes) answer = encoder.encode(JSON.stringify(refusal(500, "The answer was too large to send")));
      await within(stream.send.writeAll(Array.from(answer)).then(() => stream.send.finish()), SERVE_TIMEOUT);
    } catch {
      void stream.send.reset(REFUSED).catch(() => {});
      void stream.recv.stop(REFUSED).catch(() => {});
    }
  }

  async #respond(bytes: Uint8Array, peer: string): Promise<MeshResponse> {
    let value: unknown;
    try { value = JSON.parse(decoder.decode(bytes)); } catch { return refusal(400, "That isn't a mesh request"); }
    const type = meshRequestType(value);
    if (!type) return refusal(400, "That isn't a mesh request");
    const request = parseMeshRequest(value);
    if (!request) return (meshRequestTypes as readonly string[]).includes(type) ? refusal(400, "Invalid mesh request") : refusal(404, "This host doesn't answer that request");
    if (request.type === "ping") return { type: "pong", nonce: request.nonce };
    if (!this.options.handle) return refusal(404, "This host doesn't answer that request");
    try { return await this.options.handle(request, peer); }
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

  async request(to: MeshAddress, request: MeshRequest, { timeoutMs = REQUEST_TIMEOUT }: { timeoutMs?: number } = {}): Promise<{ response: MeshResponse; path: MeshPath }> {
    const address = parseMeshAddress(to);
    if (!address) throw new MeshError(400, "Invalid mesh address");
    if (address.device === this.device) throw new MeshError(400, "That address is this endpoint's own");
    if (this.#closing) throw new MeshError(503, "The mesh endpoint is closed");
    const payload = Array.from(encoder.encode(JSON.stringify(request)));
    if (payload.length > meshLimits.messageBytes) throw new MeshError(413, "The request is too large");
    const deadline = performance.now() + timeoutMs;
    const left = () => deadline - performance.now();
    let dialed = await this.#connection(address, left);
    let stream: BiStream;
    try { stream = await within(dialed.connection.openBi(), left()); }
    catch (error) {
      this.#forget(address.device, dialed.dialing);
      if (!dialed.reused || left() <= 0) throw failure(error);
      dialed = await this.#connection(address, left);
      try { stream = await within(dialed.connection.openBi(), left()); }
      catch (again) {
        this.#forget(address.device, dialed.dialing);
        throw failure(again);
      }
    }
    try {
      await within(stream.send.writeAll(payload).then(() => stream.send.finish()), left());
      const bytes = await within(stream.recv.readToEnd(meshLimits.answerBytes), left());
      let response: MeshResponse | null;
      try { response = parseMeshResponse(JSON.parse(decoder.decode(Uint8Array.from(bytes)))); } catch { response = null; }
      if (!response) throw new MeshError(502, "The peer's answer wasn't understood");
      return { response, path: pathOf(dialed.connection) };
    } catch (error) {
      void stream.send.reset(REFUSED).catch(() => {});
      void stream.recv.stop(REFUSED).catch(() => {});
      throw failure(error);
    }
  }

  async ask<K extends MeshResponse["type"]>(to: MeshAddress, request: MeshRequest, expected: K, options: { timeoutMs?: number } = {}): Promise<Extract<MeshResponse, { type: K }>> {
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
