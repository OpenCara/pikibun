import { base64url, fromBase64url } from "./identity.js";
import {
  carriesBody, meshLargeAnswerTypes, meshPipeRequestTypes, meshSlowRequest, parseMeshPiped, type MeshBody, type MeshPiped, type MeshRelayRequest,
  MESH_ALPN, meshEndpointRequestTypes, meshLimits, meshRequestType, meshRequestTypes, meshStreamRequestTypes, parseMeshAddress, parseMeshFrame, parseMeshRequest, parseMeshResponse, sameMeshAddress,
  validDirectAddress, validRelayUrl,
  type MeshAddress, type MeshEndpointRequest, type MeshFrame, type MeshHandledRequest, type MeshRequest, type MeshResponse,
} from "./mesh.js";
import { LOCAL_ROUTES, loopbackAddress, pathAddress } from "./mesh-network.js";
import { connectionProofLimits, newProofNonce, verifyConnectionProof, type ConnectionChallenge, type ConnectionProof } from "./mesh-proof.js";
import { relayTokens } from "./mesh-relays.js";
import type {
  MeshConnection, MeshIncoming, MeshPath, MeshRecvStream, MeshRelays, MeshSendStream, MeshStream, MeshTransport, MeshTransportEndpoint, MeshWatch,
} from "./mesh-transport.js";

export type { MeshPath, MeshRelays } from "./mesh-transport.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const REQUEST_TIMEOUT = 15_000;
const SERVE_TIMEOUT = 30_000;
const SLOW_SERVE_TIMEOUT = 5 * 60_000;
const CLOSE_TIMEOUT = 10_000;
const PATH_TIMEOUT = 2_000;
const CHECK_TIMEOUT = 4_000;
const WATCH_IDLE_TIMEOUT = 45_000;
const PIPE_IDLE_TIMEOUT = 120_000;
const ACCEPT_RETRY_MS = 1_000;
const REOPEN_WAIT = 5_000;
const REOPEN_POLL = 50;
const PROVE_TIMEOUT = 15_000;
const PROOF_MS = connectionProofLimits.seconds * 1000;
const CHALLENGE_MS = connectionProofLimits.challengeSeconds * 1000;
const RENEW_MS = connectionProofLimits.renewSeconds * 1000;
const HINT_MS = 60 * 60_000;
const HINTS = 256;
const LOCAL_DIAL_MS = 1_500;
const UNREACHED_MS = 5 * 60_000;
const PEER_CONNECTIONS = 4;
const CLOSED = 0;
const REFUSED = 1;
const NEWLINE = 10;

export const PROVE_AGAIN = "This connection's proof of its browser's key ran out: prove it again";

export type MeshReport = (context: string, error: unknown) => void;

export interface MeshAsked {
  readonly signal: AbortSignal;
  readonly connection: string;
  proven(): boolean;
  body(): Promise<unknown>;
  send(frame: MeshFrame): Promise<void>;
  raw(): MeshBody;
  pipe(head: MeshPiped, body?: MeshBody | Uint8Array): Promise<void>;
}

export type MeshEnd = Extract<MeshFrame, { type: "end" }>;

export interface MeshProver {
  readonly device: string;
  prove(challenge: ConnectionChallenge): Promise<ConnectionProof>;
}

export interface MeshConnected {
  device: string;
  connection: string;
  proven: boolean;
}

export interface MeshEndpointOptions {
  transport: MeshTransport;
  secret: Uint8Array;
  relays?: MeshRelays;
  relayToken?: string;
  bind?: string;
  loopback?: boolean;
  prover?: MeshProver;
  onAddress?(address: MeshAddress): void;
  handle?(request: MeshHandledRequest, peer: string, asked: MeshAsked): Promise<MeshResponse | void> | MeshResponse | void;
  report?: MeshReport;
  called?: "host" | "device";
  now?(): number;
}

export class MeshError extends Error {
  constructor(readonly status: number, message: string, options?: ErrorOptions) { super(message, options); }
}

export const UNKNOWN_MESH_FIELD = "Invalid mesh request";
export const unknownMeshRequest = (called: string) => `This ${called} doesn't answer that request`;
const UNKNOWN_REQUEST = /^This [a-z]+ doesn't answer that request$/;

export function refusedAsOlder(error: unknown): boolean {
  if (!(error instanceof Error) || !("status" in error)) return false;
  return (error.status === 400 && error.message === UNKNOWN_MESH_FIELD) || (error.status === 404 && UNKNOWN_REQUEST.test(error.message));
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

  async chunk(): Promise<Uint8Array | undefined> {
    const first = this.#chunks.shift();
    if (first) {
      this.#size -= first.length;
      return first;
    }
    if (this.#ended) return undefined;
    const chunk = await this.recv.read(meshLimits.chunkBytes);
    if (chunk?.length) return chunk;
    this.#ended = true;
    return undefined;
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
    const address = pathAddress(kind, path.address);
    return { kind, ...(typeof path.rttMs === "number" && Number.isFinite(path.rttMs) ? { rttMs: Math.round(path.rttMs) } : {}), ...(address ? { address } : {}) };
  } catch {
    return { kind: "unknown" };
  }
}

function unreferenced<T>(timer: T): T {
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

interface Link {
  readonly connection: MeshConnection;
  readonly key: string;
  readonly dialled: boolean;
  readonly loopback?: boolean;
  readonly gone: AbortController;
  watches: number;
  pipes: number;
  streams: number;
  asks: number;
  active: number;
  challenge?: { nonce: string; at: number };
  proven?: { device: string; until: number };
  proof?: { at: number; timer?: ReturnType<typeof setTimeout> };
  renewing?: Promise<void>;
  suspect?: number;
  checking?: Promise<boolean>;
}

interface Reached {
  link: Link;
  dialing?: Promise<Link>;
  reused: boolean;
}

export class MeshEndpoint {
  readonly device: string;
  readonly #links = new Map<MeshConnection, Link>();
  readonly #dialed = new Map<string, Promise<Link>>();
  readonly #hints = new Map<string, { direct: string[]; until: number }>();
  readonly #locals = new Map<string, { direct: string[]; until: number }>();
  readonly #unreachedLocally = new Map<string, number>();
  readonly #report: MeshReport;
  readonly #called: string;
  readonly #now: () => number;
  #accepted = 0;
  #handshakes = 0;
  #asking = 0;
  #answering = 0;
  #watch?: MeshWatch;
  #published?: MeshAddress;
  #closing?: Promise<void>;
  #serving: Promise<void>;
  #loopback?: MeshTransportEndpoint;
  #loopbackServing?: Promise<void>;
  #relays: MeshRelays;
  #reopening?: Promise<boolean>;
  #swapping?: Promise<void>;
  #networkChanges = 0;
  #shut = false;

  private constructor(private endpoint: MeshTransportEndpoint, private readonly options: MeshEndpointOptions, relays: MeshRelays) {
    this.device = base64url(endpoint.key);
    this.#report = options.report ?? (() => {});
    this.#called = options.called ?? "host";
    this.#now = options.now ?? clock;
    this.#relays = relays;
    this.#serving = this.#acceptLoop(endpoint);
  }

  static #relaysOf(given: MeshRelays | undefined): MeshRelays {
    const relays = given ?? "default";
    if (typeof relays === "string") return relays;
    if (!relays.every(validRelayUrl)) throw new Error("Invalid relay address");
    return relays.length ? [...relays] : "none";
  }

  static #opening(options: MeshEndpointOptions, relays: MeshRelays): Promise<MeshTransportEndpoint> {
    const tokens = relayTokens(relays, ...(options.relayToken === undefined ? [] : [options.relayToken]));
    return options.transport.open({
      secret: options.secret, alpn: MESH_ALPN, relays: typeof relays === "string" ? relays : [...relays], ...(tokens ? { tokens } : {}), ...(options.bind ? { bind: options.bind } : {}),
      streams: meshLimits.streams,
    });
  }

  static async open(options: MeshEndpointOptions): Promise<MeshEndpoint> {
    if (options.secret.length !== 32) throw new Error("A device key's secret is 32 bytes");
    const relays = MeshEndpoint.#relaysOf(options.relays);
    const mesh = new MeshEndpoint(await MeshEndpoint.#opening(options, relays), options, relays);
    if (options.loopback) await mesh.#openLoopback();
    if (options.onAddress) mesh.#watch = mesh.endpoint.watchAddress(() => mesh.#publish());
    return mesh;
  }

  async #openLoopback(): Promise<void> {
    let opened: MeshTransportEndpoint;
    try { opened = await this.options.transport.open({ secret: this.options.secret, alpn: MESH_ALPN, relays: "none", loopback: true, streams: meshLimits.streams }); }
    catch (error) {
      this.#report("Opening this endpoint on its computer's loopback addresses failed", error);
      return;
    }
    if (this.#closing || base64url(opened.key) !== this.device) {
      await opened.close().catch(() => {});
      return;
    }
    this.#loopback = opened;
    this.#loopbackServing = this.#acceptLoop(opened);
  }

  loopback(): string[] {
    if (!this.#loopback || this.#closing) return [];
    try { return [...new Set(this.#loopback.address().direct)].filter(loopbackAddress).slice(0, LOCAL_ROUTES); }
    catch { return []; }
  }

  #serves(endpoint: MeshTransportEndpoint): boolean {
    return endpoint === this.endpoint || (endpoint === this.#loopback && this.#loopback !== undefined);
  }

  relays(): MeshRelays {
    return typeof this.#relays === "string" ? this.#relays : [...this.#relays];
  }

  async online(timeoutMs: number): Promise<boolean> {
    if (this.#relays === "none") return true;
    if (this.#swapping) await this.#swapping;
    const endpoint = this.endpoint;
    if (!endpoint.online) return true;
    return endpoint.online(timeoutMs).catch(() => false);
  }

  async networkChanged(): Promise<void> {
    if (this.#closing) return;
    const change = ++this.#networkChanges;
    for (const link of this.#links.values()) {
      if (link.loopback) continue;
      link.suspect = change;
      link.checking = undefined;
    }
    if (this.#swapping) await within(this.#swapping, CLOSE_TIMEOUT).catch(() => {});
    const endpoint = this.endpoint;
    if (!endpoint.networkChanged) return;
    await within(Promise.resolve().then(() => endpoint.networkChanged!()), CLOSE_TIMEOUT)
      .catch((error: unknown) => this.#report("Telling the mesh endpoint that the network changed failed", error));
  }

  reopen(relays: MeshRelays, { waitMs = REOPEN_WAIT }: { waitMs?: number } = {}): Promise<boolean> {
    let chosen: MeshRelays;
    try { chosen = MeshEndpoint.#relaysOf(relays); }
    catch (error) { return Promise.reject(error); }
    const previous = this.#reopening ?? Promise.resolve(true);
    const reopening = previous.catch(() => false).then(() => this.#reopen(chosen, waitMs));
    this.#reopening = reopening;
    void reopening.finally(() => { if (this.#reopening === reopening) this.#reopening = undefined; }).catch(() => {});
    return reopening;
  }

  #busy(): boolean {
    if (this.#asking > 0 || this.#answering > 0) return true;
    for (const link of this.#links.values()) if (link.pipes > 0 && !link.gone.signal.aborted && !link.loopback) return true;
    return false;
  }

  async #reopen(relays: MeshRelays, waitMs: number): Promise<boolean> {
    if (this.#closing) throw new MeshError(503, "The mesh endpoint is closed");
    const deadline = clock() + waitMs;
    while (this.#busy()) {
      if (clock() >= deadline || this.#closing) return false;
      await sleep(REOPEN_POLL);
    }
    let release = () => {};
    this.#swapping = new Promise<void>(resolve => { release = resolve; });
    try {
      const old = this.endpoint;
      const previous = this.#relays;
      await this.#watch?.stop().catch(() => {});
      this.#watch = undefined;
      for (const link of [...this.#links.values()]) if (!link.loopback) this.#drop(link);
      for (const dialing of this.#dialed.values()) void dialing.then(link => this.#drop(link), () => {});
      this.#dialed.clear();
      await within(old.close(), CLOSE_TIMEOUT).catch((error: unknown) => this.#report("Closing the mesh endpoint to open it again failed", error));
      await within(this.#serving, CLOSE_TIMEOUT).catch(() => {});
      let failed: unknown;
      let next: MeshTransportEndpoint;
      try { next = await MeshEndpoint.#opening(this.options, relays); }
      catch (error) {
        failed = error;
        try { next = await MeshEndpoint.#opening(this.options, previous); }
        catch (again) {
          this.#shut = true;
          this.#report("Opening the mesh endpoint again, with the relays it had, failed", again);
          throw error;
        }
      }
      this.#shut = false;
      this.endpoint = next;
      this.#relays = failed === undefined ? relays : previous;
      this.#serving = this.#acceptLoop(next);
      if (this.options.onAddress) this.#watch = next.watchAddress(() => this.#publish());
      if (this.#closing) await next.close().catch(() => {});
      this.#publish();
      if (failed !== undefined) throw failed;
      return true;
    } finally {
      this.#swapping = undefined;
      release();
    }
  }

  address(): MeshAddress {
    const reach = this.endpoint.address();
    const direct = [...new Set(reach.direct)].filter(item => validDirectAddress(item) && !/^(?:0\.0\.0\.0|\[::\]):/.test(item)).slice(0, meshLimits.directAddresses);
    return { device: this.device, ...(reach.relay && validRelayUrl(reach.relay) ? { relay: reach.relay } : {}), ...(direct.length ? { direct } : {}) };
  }

  connected(): MeshConnected[] {
    const found: MeshConnected[] = [];
    for (const link of this.#links.values()) {
      if (link.gone.signal.aborted) continue;
      const proven = this.#proven(link);
      if (link.proven && !proven) continue;
      found.push({ device: proven ? link.proven!.device : link.key, connection: link.key, proven });
    }
    return found;
  }

  hint(device: string, direct: readonly string[], forMs = HINT_MS): void {
    const found = [...new Set(direct)].filter(item => validDirectAddress(item) && !/^(?:0\.0\.0\.0|\[::\]):/.test(item)).slice(0, meshLimits.directAddresses);
    if (!found.length || device === this.device) return;
    this.#hints.delete(device);
    this.#hints.set(device, { direct: found, until: this.#now() + forMs });
    while (this.#hints.size > HINTS) this.#hints.delete(this.#hints.keys().next().value!);
  }

  local(device: string, direct: readonly string[], forMs = HINT_MS): boolean {
    const found = [...new Set(direct)].filter(loopbackAddress).slice(0, LOCAL_ROUTES);
    if (!found.length || device === this.device || this.#unreachedNow(MeshEndpoint.#route(device, found))) return false;
    this.#locals.delete(device);
    this.#locals.set(device, { direct: found, until: this.#now() + forMs });
    while (this.#locals.size > HINTS) this.#locals.delete(this.#locals.keys().next().value!);
    return true;
  }

  static #route(device: string, direct: readonly string[]): string {
    return `${device} ${[...direct].sort().join(" ")}`;
  }

  #local(device: string): string[] {
    const route = this.#locals.get(device);
    if (!route) return [];
    if (route.until > this.#now()) return route.direct;
    this.#locals.delete(device);
    return [];
  }

  #unreachedNow(route: string): boolean {
    const until = this.#unreachedLocally.get(route);
    if (until === undefined) return false;
    if (until > this.#now()) return true;
    this.#unreachedLocally.delete(route);
    return false;
  }

  #unreached(device: string, direct: readonly string[]): void {
    const route = MeshEndpoint.#route(device, direct);
    const kept = this.#locals.get(device);
    if (kept && MeshEndpoint.#route(device, kept.direct) === route) this.#locals.delete(device);
    this.#unreachedLocally.delete(route);
    this.#unreachedLocally.set(route, this.#now() + UNREACHED_MS);
    while (this.#unreachedLocally.size > HINTS) this.#unreachedLocally.delete(this.#unreachedLocally.keys().next().value!);
  }

  async #dialLocally(key: Uint8Array, device: string, direct: string[]): Promise<MeshConnection> {
    try { return await within(this.endpoint.connect({ key, direct }), LOCAL_DIAL_MS, late => end(late)); }
    catch (error) {
      this.#unreached(device, direct);
      throw error;
    }
  }

  #hinted(device: string): string[] {
    const hint = this.#hints.get(device);
    if (!hint) return [];
    if (hint.until > this.#now()) return hint.direct;
    this.#hints.delete(device);
    return [];
  }

  async path(device: string): Promise<MeshPath | undefined> {
    let found: Link | undefined;
    for (const link of this.#links.values()) {
      if (link.gone.signal.aborted || (link.key !== device && link.proven?.device !== device)) continue;
      if (!found || link.dialled || !found.dialled) found = link;
    }
    return found ? pathOf(found.connection) : undefined;
  }

  reaches(key: string): boolean {
    for (const link of this.#links.values()) if (link.key === key && !link.gone.signal.aborted) return true;
    return false;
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

  async #acceptLoop(endpoint: MeshTransportEndpoint): Promise<void> {
    while (!this.#closing && this.#serves(endpoint)) {
      let incoming: MeshIncoming | undefined;
      try { incoming = await endpoint.accept(); }
      catch (error) {
        if (this.#closing || !this.#serves(endpoint) || (this.#swapping && endpoint === this.endpoint)) return;
        this.#report("Accepting a mesh connection failed", error);
        await sleep(ACCEPT_RETRY_MS);
        continue;
      }
      if (!incoming) return;
      const loopback = this.#loopback !== undefined && endpoint === this.#loopback;
      if (this.#closing || (this.#swapping && !loopback) || !this.#serves(endpoint) || this.options.prover || this.#handshakes >= meshLimits.connections) {
        try { incoming.refuse(); } catch { }
        continue;
      }
      this.#handshakes++;
      void this.#accept(incoming, loopback);
    }
  }

  async #accept(incoming: MeshIncoming, loopback: boolean): Promise<void> {
    let connection: MeshConnection;
    try { connection = await incoming.accept(); }
    catch { return; }
    finally { this.#handshakes--; }
    if (this.#closing || (this.#swapping && !loopback) || !this.#room(base64url(connection.peer))) return end(connection);
    this.#link(connection, false, loopback);
  }

  #room(key: string): boolean {
    const accepted = [...this.#links.values()].filter(link => !link.dialled && !link.gone.signal.aborted);
    const same = accepted.filter(link => link.key === key);
    if (same.length < PEER_CONNECTIONS && this.#accepted < meshLimits.connections) return true;
    const idlest = this.#idlest(same.length >= PEER_CONNECTIONS ? same : accepted);
    if (!idlest) return false;
    this.#drop(idlest);
    return this.#accepted < meshLimits.connections;
  }

  #idlest(links: readonly Link[]): Link | undefined {
    let found: Link | undefined;
    for (const link of links) {
      if (link.streams > 0 || link.asks > 0) continue;
      const proven = this.#proven(link);
      if (!found || (proven !== this.#proven(found) ? !proven : link.active < found.active)) found = link;
    }
    return found;
  }

  #link(connection: MeshConnection, dialled: boolean, loopback = false): Link {
    const link: Link = {
      connection, key: base64url(connection.peer), dialled, gone: new AbortController(), watches: 0, pipes: 0, streams: 0, asks: 0, active: this.#now(), ...(loopback ? { loopback } : {}),
    };
    this.#links.set(connection, link);
    if (!dialled) this.#accepted++;
    void this.#serve(link);
    return link;
  }

  #drop(link: Link): void {
    if (!this.#links.delete(link.connection)) return;
    if (!link.dialled) this.#accepted--;
    clearTimeout(link.proof?.timer);
    link.gone.abort();
    end(link.connection);
  }

  async #serve(link: Link): Promise<void> {
    let freed = () => {};
    const answered = () => {
      link.streams--;
      link.active = this.#now();
      freed();
    };
    const closed = link.connection.closed().then(() => true as const, () => true as const);
    void closed.then(() => this.#drop(link));
    try {
      link.connection.limitStreams(meshLimits.streams);
      for (;;) {
        if (link.streams >= meshLimits.streams) {
          if (await Promise.race([new Promise<false>(resolve => { freed = () => resolve(false); }), closed])) break;
          continue;
        }
        let stream: MeshStream;
        try { stream = await link.connection.accept(); } catch { break; }
        link.streams++;
        link.active = this.#now();
        void this.#answer(stream, link).then(answered, answered);
      }
    } catch (error) {
      this.#report("Serving a mesh connection failed", error);
    } finally {
      this.#drop(link);
    }
  }

  #proven(link: Link): boolean {
    return link.proven !== undefined && this.#now() < link.proven.until;
  }

  async #answer(stream: MeshStream, link: Link): Promise<void> {
    const reader = new ByteReader(stream.recv);
    const stopped = new AbortController();
    const stop = () => stopped.abort();
    link.gone.signal.addEventListener("abort", stop, { once: true });
    if (link.gone.signal.aborted) stop();
    let watching = false;
    let piping = false;
    let answering = false;
    try {
      const head = await within(reader.line(meshLimits.messageBytes), SERVE_TIMEOUT);
      const parsed = this.#parse(head?.bytes ?? new Uint8Array());
      const carries = "request" in parsed && carriesBody(parsed.request);
      const misplaced = "request" in parsed && !parsed.piped && (head?.more ?? false) !== carries ? refusal(400, carries ? "The request's body is missing" : "That request takes no body") : undefined;
      const lapsed = "request" in parsed && link.proven !== undefined && !this.#proven(link) && !(meshEndpointRequestTypes as readonly string[]).includes(parsed.request.type)
        ? refusal(401, PROVE_AGAIN) : undefined;
      const early = misplaced ?? lapsed;
      let ended = false;
      const send = async (frame: MeshFrame) => {
        if (ended) return;
        ended = frame.type === "end";
        const line = encoder.encode(`${JSON.stringify(frame)}\n`);
        if (line.length > meshLimits.sessionAnswerBytes) throw new MeshError(500, "The frame was too large to send");
        await writeBytes(stream.send, line, () => SERVE_TIMEOUT);
      };
      let piped = false;
      const exchange: MeshAsked = {
        signal: stopped.signal,
        connection: link.key,
        proven: () => this.#proven(link),
        send,
        raw: () => ({
          read: () => within(reader.chunk(), PIPE_IDLE_TIMEOUT),
          cancel: () => { void stream.recv.stop(CLOSED).catch(() => {}); },
        }),
        pipe: async (answered, carried) => {
          if (!("request" in parsed) || !parsed.piped || piped) throw new MeshError(500, "That request's answer isn't piped");
          piped = true;
          await writeBytes(stream.send, encoder.encode(`${JSON.stringify({ type: "piped", status: answered.status, headers: answered.headers })}\n`), () => SERVE_TIMEOUT);
          if (carried instanceof Uint8Array) await writeBytes(stream.send, carried, () => PIPE_IDLE_TIMEOUT);
          else if (carried) {
            try {
              for (let chunk = await carried.read(); chunk; chunk = await carried.read()) await writeBytes(stream.send, chunk, () => PIPE_IDLE_TIMEOUT);
            } catch (error) {
              carried.cancel();
              throw error;
            }
          }
        },
        body: async () => {
          if (!carries) throw new MeshError(400, "That request has no body");
          const bytes = await within(reader.rest(meshLimits.bodyBytes), SERVE_TIMEOUT);
          try { return JSON.parse(decoder.decode(bytes)) as unknown; } catch { throw new MeshError(400, "The request's body isn't JSON"); }
        },
      };
      if (parsed.piped) {
        const refused = "refusal" in parsed ? parsed.refusal : early ?? (link.pipes >= meshLimits.pipes ? refusal(429, `This ${this.#called} carries no more transfers for one connection`) : undefined);
        const said = async (answer: MeshResponse) => writeBytes(stream.send, encoder.encode(`${JSON.stringify(answer)}\n`), () => SERVE_TIMEOUT);
        if (refused) await said(refused);
        else if ("request" in parsed) {
          link.pipes++;
          piping = true;
          void stream.send.stopped().then(stop, stop);
          const answer = await this.#respond(parsed.request, link, exchange);
          if (!piped) await said(answer?.type === "error" ? answer : refusal(500, `This ${this.#called} gave no answer`));
        }
      } else if (parsed.streamed) {
        const refused = "refusal" in parsed ? parsed.refusal : early ?? (link.watches >= meshLimits.watches ? refusal(429, `This ${this.#called} holds no more watches for one connection`) : undefined);
        if (refused?.type === "error") await send({ type: "end", status: refused.status, reason: refused.error });
        else if ("request" in parsed) {
          link.watches++;
          watching = true;
          void stream.send.stopped().then(stop, stop);
          const answer = await this.#respond(parsed.request, link, exchange);
          if (answer?.type === "error") await send({ type: "end", status: answer.status, reason: answer.error });
          else await send({ type: "end", status: 200, reason: "The host ended the stream" });
        }
      } else {
        if (!link.loopback) {
          answering = true;
          this.#answering++;
        }
        const answer = "refusal" in parsed ? parsed.refusal
          : early ?? await within(this.#respond(parsed.request, link, exchange), meshSlowRequest(parsed.request) ? SLOW_SERVE_TIMEOUT : SERVE_TIMEOUT) ?? refusal(500, `This ${this.#called} gave no answer`);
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
      if (watching) link.watches--;
      if (piping) link.pipes--;
      if (answering) this.#answering--;
      link.gone.signal.removeEventListener("abort", stop);
      stopped.abort();
    }
  }

  #parse(bytes: Uint8Array): { request: MeshRequest; streamed: boolean; piped: boolean } | { refusal: MeshResponse; streamed: boolean; piped: boolean } {
    let value: unknown;
    try { value = JSON.parse(decoder.decode(bytes)); } catch { return { refusal: refusal(400, "That isn't a mesh request"), streamed: false, piped: false }; }
    const type = meshRequestType(value);
    if (!type) return { refusal: refusal(400, "That isn't a mesh request"), streamed: false, piped: false };
    const streamed = (meshStreamRequestTypes as readonly string[]).includes(type);
    const piped = (meshPipeRequestTypes as readonly string[]).includes(type);
    const request = parseMeshRequest(value);
    if (request) return { request, streamed, piped };
    return { refusal: (meshRequestTypes as readonly string[]).includes(type) ? refusal(400, UNKNOWN_MESH_FIELD) : refusal(404, unknownMeshRequest(this.#called)), streamed, piped };
  }

  async #respond(request: MeshRequest, link: Link, asked: MeshAsked): Promise<MeshResponse | void> {
    if (request.type === "ping") return { type: "pong", nonce: request.nonce };
    if (request.type === "challenge" || request.type === "device") return this.#proof(request, link);
    if (!this.options.handle) return refusal(404, unknownMeshRequest(this.#called));
    try { return await this.options.handle(request, this.#proven(link) ? link.proven!.device : link.key, asked); }
    catch (error) {
      if (error instanceof MeshError) return refusal(error.status, error.message.slice(0, 300));
      this.#report(`Answering a mesh request (${request.type}) failed`, error);
      return refusal(500, `This ${this.#called} couldn't answer`);
    }
  }

  async #proof(request: Exclude<MeshEndpointRequest, { type: "ping" }>, link: Link): Promise<MeshResponse> {
    if (link.dialled) return refusal(403, "A browser proves its key on the connection its page opened");
    if (request.type === "challenge") {
      link.challenge = { nonce: newProofNonce(), at: this.#now() };
      return { type: "challenge", nonce: link.challenge.nonce };
    }
    const challenge = link.challenge;
    link.challenge = undefined;
    if (!challenge || this.#now() - challenge.at > CHALLENGE_MS) return refusal(403, `That proof answers no nonce this ${this.#called} made for this connection in the last minute`);
    if (link.proven && link.proven.device !== request.device) return refusal(403, "This connection proved another device's key");
    const device = await verifyConnectionProof({ device: request.device, signature: request.signature }, { connection: link.key, host: this.device, nonce: challenge.nonce });
    if (!device) return refusal(403, "That doesn't prove a device's key for this connection");
    link.proven = { device, until: challenge.at + PROOF_MS };
    return { type: "ok" };
  }

  #forget(device: string, dialing: Promise<Link>): void {
    if (this.#dialed.get(device) === dialing) this.#dialed.delete(device);
  }

  async #connect(to: MeshAddress, left: () => number): Promise<Reached> {
    if (this.#swapping) await within(this.#swapping, left());
    if (this.#closing) throw new MeshError(503, "The mesh endpoint is closed");
    if (this.#shut) throw new MeshError(503, "This device's endpoint couldn't be opened again: choose its relays again, or open Pikibun again");
    const pooled = this.#dialed.get(to.device);
    if (pooled) {
      const link = await within(pooled, left()).catch((error: unknown) => {
        if (error instanceof MeshError) throw error;
        return undefined;
      });
      if (link && !link.gone.signal.aborted) return { link, dialing: pooled, reused: true };
      this.#forget(to.device, pooled);
    }
    for (const link of this.#links.values()) if (!link.dialled && link.key === to.device && !link.gone.signal.aborted) return { link, reused: true };
    const direct = [...new Set([...(to.direct ?? []), ...this.#hinted(to.device)])];
    const local = this.#local(to.device);
    if (!to.relay && !direct.length && !local.length) throw new MeshError(502, "That peer isn't connected, and its address names nowhere to reach it");
    const key = fromBase64url(to.device);
    const elsewhere = (): Promise<MeshConnection> => {
      if (!to.relay && !direct.length) throw new MeshError(502, "That peer didn't answer on this computer, and its address names nowhere else to reach it");
      return this.endpoint.connect({ key, ...(to.relay ? { relay: to.relay } : {}), direct });
    };
    const opening = local.length ? this.#dialLocally(key, to.device, local).catch(elsewhere) : elsewhere();
    const dialing = opening.then(async connection => {
      if (this.#closing) {
        end(connection);
        throw new MeshError(503, "The mesh endpoint is closed");
      }
      const link = this.#link(connection, true);
      if (this.options.prover) {
        try { await this.#renew(link); }
        catch (error) {
          this.#drop(link);
          throw error;
        }
      }
      return link;
    });
    this.#dialed.set(to.device, dialing);
    const forget = () => this.#forget(to.device, dialing);
    void dialing.then(link => {
      link.gone.signal.addEventListener("abort", forget, { once: true });
      if (link.gone.signal.aborted) forget();
    }, forget);
    try { return { link: await within(dialing, left(), link => this.#drop(link)), dialing, reused: false }; }
    catch (error) {
      forget();
      if (error instanceof MeshError) throw error.status === 504 ? new MeshError(504, "The peer couldn't be reached in time") : error;
      throw failure(error);
    }
  }

  #renew(link: Link): Promise<void> {
    link.renewing ??= this.#prove(link).finally(() => { link.renewing = undefined; });
    return link.renewing;
  }

  async #prove(link: Link): Promise<void> {
    const prover = this.options.prover;
    if (!prover) return;
    const at = clock();
    const deadline = at + PROVE_TIMEOUT;
    const left = () => deadline - clock();
    const expected = async <K extends MeshResponse["type"]>(request: MeshRequest, type: K): Promise<Extract<MeshResponse, { type: K }>> => {
      const response = await this.#converse(await within(link.connection.open(), left()), this.#payload(request, undefined), request, left, false);
      if (response.type === "error") throw new MeshError(response.status, response.error);
      if (response.type !== type) throw new MeshError(502, "The peer's answer wasn't understood");
      return response as Extract<MeshResponse, { type: K }>;
    };
    let proof: ConnectionProof;
    try {
      const { nonce } = await expected({ type: "challenge" }, "challenge");
      try { proof = await prover.prove({ connection: this.device, host: link.key, nonce }); }
      catch (error) { throw new MeshError(500, "This browser's key couldn't sign for its connection", { cause: error }); }
      await expected({ type: "device", device: proof.device, signature: proof.signature }, "ok");
    } catch (error) {
      throw failure(error);
    }
    clearTimeout(link.proof?.timer);
    link.proof = { at };
    if (link.gone.signal.aborted || this.#closing) return;
    link.proof.timer = unreferenced(setTimeout(() => {
      void this.#renew(link).catch(error => this.#report("Proving this browser's key for its connection again failed", error));
    }, RENEW_MS));
  }

  #using(link: Link): () => void {
    link.asks++;
    link.active = this.#now();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      link.asks--;
      link.active = this.#now();
    };
  }

  #alive(link: Link): Promise<boolean> {
    const change = link.suspect;
    const checking = link.checking ?? (async () => {
      const deadline = clock() + CHECK_TIMEOUT;
      const left = () => deadline - clock();
      const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)));
      const request: MeshRequest = { type: "ping", nonce };
      const done = this.#using(link);
      try {
        const stream = await within(link.connection.open(), left());
        const response = await this.#converse(stream, this.#payload(request, undefined), request, left, false);
        return response.type === "pong" && response.nonce === nonce;
      } catch {
        return false;
      } finally {
        done();
      }
    })().then(alive => {
      if (link.checking === checking) link.checking = undefined;
      if (!alive) this.#drop(link);
      else if (link.suspect === change) link.suspect = undefined;
      return alive;
    });
    link.checking = checking;
    return checking;
  }

  async #stream(address: MeshAddress, left: () => number): Promise<{ link: Link; stream: MeshStream; done: () => void }> {
    let reached = await this.#connect(address, left);
    for (let checks = 0; reached.reused && reached.link.suspect !== undefined && checks <= PEER_CONNECTIONS; checks++) {
      if (await within(this.#alive(reached.link), left())) break;
      if (reached.dialing) this.#forget(address.device, reached.dialing);
      reached = await this.#connect(address, left);
    }
    for (let attempt = 0; ; attempt++) {
      const done = this.#using(reached.link);
      try {
        if (this.options.prover && reached.link.dialled && (!reached.link.proof || clock() - reached.link.proof.at >= RENEW_MS)) await within(this.#renew(reached.link), left());
        return { link: reached.link, stream: await within(reached.link.connection.open(), left()), done };
      } catch (error) {
        done();
        if (reached.dialing) this.#forget(address.device, reached.dialing);
        if (!reached.reused || attempt > 0 || left() <= 0) throw failure(error);
        if (!reached.dialing) this.#drop(reached.link);
        reached = await this.#connect(address, left);
      }
    }
  }

  #target(to: MeshAddress): MeshAddress {
    const address = parseMeshAddress(to);
    if (!address) throw new MeshError(400, "Invalid mesh address");
    if (address.device === this.device) throw new MeshError(400, "That address is this endpoint's own");
    if (this.#closing) throw new MeshError(503, "The mesh endpoint is closed");
    return address;
  }

  #payload(request: MeshRequest, body: unknown): Uint8Array {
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
    return payload;
  }

  async #converse(stream: MeshStream, payload: Uint8Array, request: MeshRequest, left: () => number, carries: boolean): Promise<MeshResponse> {
    try {
      const sent = writeBytes(stream.send, payload, left).then(() => within(stream.send.finish(), left()));
      if (carries) await sent.catch(() => {}); else await sent;
      const limit = meshLargeAnswerTypes.includes(request.type) ? meshLimits.sessionAnswerBytes : meshLimits.answerBytes;
      const bytes = await within(new ByteReader(stream.recv).rest(limit), left());
      let response: MeshResponse | null;
      try { response = parseMeshResponse(JSON.parse(decoder.decode(bytes))); } catch { response = null; }
      if (!response) throw new MeshError(502, "The peer's answer wasn't understood");
      return response;
    } catch (error) {
      drop(stream);
      throw failure(error);
    }
  }

  async request(to: MeshAddress, request: MeshRequest, options: { timeoutMs?: number; body?: unknown } = {}): Promise<{ response: MeshResponse; path: MeshPath }> {
    this.#asking++;
    try { return await this.#request(to, request, options); }
    finally { this.#asking--; }
  }

  async #request(to: MeshAddress, request: MeshRequest, { timeoutMs = REQUEST_TIMEOUT, body }: { timeoutMs?: number; body?: unknown }): Promise<{ response: MeshResponse; path: MeshPath }> {
    const deadline = clock() + timeoutMs;
    const left = () => deadline - clock();
    const address = this.#target(to);
    const payload = this.#payload(request, body);
    const asked = async () => {
      const { link, stream, done } = await this.#stream(address, left);
      try { return { link, response: await this.#converse(stream, payload, request, left, body !== undefined) }; }
      finally { done(); }
    };
    let { link, response } = await asked();
    if (response.type === "error" && response.status === 401 && this.options.prover && link.dialled) {
      await within(this.#renew(link), left());
      ({ link, response } = await asked());
    }
    return { response, path: await pathOf(link.connection) };
  }

  async watch(to: MeshAddress, request: Extract<MeshRequest, { type: "session-watch" }>, frame: (frame: Exclude<MeshFrame, MeshEnd>) => void | Promise<void>,
    { timeoutMs = REQUEST_TIMEOUT, idleMs = WATCH_IDLE_TIMEOUT, signal }: { timeoutMs?: number; idleMs?: number; signal?: AbortSignal } = {}): Promise<MeshEnd> {
    const deadline = clock() + timeoutMs;
    const left = () => deadline - clock();
    const address = this.#target(to);
    const payload = this.#payload(request, undefined);
    for (let attempt = 0; ; attempt++) {
      const { link, stream, done } = await this.#stream(address, left);
      let frames = 0;
      let ended: MeshEnd;
      try {
        ended = await this.#watching(stream, payload, parsed => {
          frames++;
          return frame(parsed);
        }, left, idleMs, signal);
      } finally { done(); }
      if (ended.status !== 401 || frames > 0 || attempt > 0 || !this.options.prover || !link.dialled || signal?.aborted) return ended;
      await within(this.#renew(link), left());
    }
  }

  async #watching(stream: MeshStream, payload: Uint8Array, frame: (frame: Exclude<MeshFrame, MeshEnd>) => void | Promise<void>, left: () => number, idleMs: number,
    signal: AbortSignal | undefined): Promise<MeshEnd> {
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

  async pipe(to: MeshAddress, request: MeshRelayRequest, body?: MeshBody | Uint8Array, options: { timeoutMs?: number; idleMs?: number } = {}): Promise<MeshPiped & { body: MeshBody }> {
    this.#asking++;
    let counted = true;
    const done = () => {
      if (!counted) return;
      counted = false;
      this.#asking--;
    };
    try {
      const piped = await this.#pipe(to, request, body, options);
      return {
        ...piped,
        body: {
          read: async () => {
            try {
              const chunk = await piped.body.read();
              if (!chunk) done();
              return chunk;
            } catch (error) {
              done();
              throw error;
            }
          },
          cancel: () => {
            done();
            piped.body.cancel();
          },
        },
      };
    } catch (error) {
      done();
      throw error;
    }
  }

  async #pipe(to: MeshAddress, request: MeshRelayRequest, body: MeshBody | Uint8Array | undefined, { timeoutMs = REQUEST_TIMEOUT, idleMs = PIPE_IDLE_TIMEOUT }: { timeoutMs?: number; idleMs?: number }): Promise<MeshPiped & { body: MeshBody }> {
    const deadline = clock() + timeoutMs;
    const left = () => deadline - clock();
    const address = this.#target(to);
    const head = encoder.encode(`${JSON.stringify(request)}\n`);
    if (head.length > meshLimits.messageBytes) throw new MeshError(413, "The request is too large");
    const { stream, done } = await this.#stream(address, left);
    const sending = (async () => {
      await writeBytes(stream.send, head, left);
      if (body instanceof Uint8Array) await writeBytes(stream.send, body, () => idleMs);
      else if (body) for (let chunk = await body.read(); chunk; chunk = await body.read()) await writeBytes(stream.send, chunk, () => idleMs);
      await within(stream.send.finish(), idleMs);
    })();
    void sending.catch(() => {
      if (body && !(body instanceof Uint8Array)) body.cancel();
      drop(stream);
    });
    try {
      const reader = new ByteReader(stream.recv);
      const line = await within(reader.line(meshLimits.messageBytes), Math.max(left(), 1));
      let value: unknown;
      try { value = JSON.parse(decoder.decode(line?.bytes ?? new Uint8Array())); } catch { value = undefined; }
      const refused = parseMeshResponse(value);
      if (refused?.type === "error") throw new MeshError(refused.status, refused.error);
      const answered = parseMeshPiped(value);
      if (!answered) throw new MeshError(502, "The peer's answer wasn't understood");
      return {
        ...answered,
        body: {
          read: async () => {
            try {
              const chunk = await within(reader.chunk(), idleMs);
              if (!chunk) done();
              return chunk;
            } catch (error) {
              done();
              drop(stream);
              throw failure(error);
            }
          },
          cancel: () => {
            done();
            drop(stream);
          },
        },
      };
    } catch (error) {
      done();
      drop(stream);
      throw failure(error);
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
      for (const link of [...this.#links.values()]) this.#drop(link);
      for (const dialing of this.#dialed.values()) void dialing.then(link => this.#drop(link), () => {});
      this.#dialed.clear();
      await settled("closing iroh's endpoint", this.endpoint.close());
      await settled("its accept loop", this.#serving);
      await settled("closing its endpoint on its computer's loopback addresses", this.#loopback?.close());
      await settled("that endpoint's accept loop", this.#loopbackServing);
    })();
    return this.#closing;
  }
}
