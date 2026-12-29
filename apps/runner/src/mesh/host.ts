import type { HostFacet } from "./host-settings.js";
import type { RemoteMcpTransport } from "../../../../packages/shared/src/remote-mcp.js";
import { parseHostDefaults, type HostDefaults } from "../../../../packages/shared/src/host-config.js";
import { readFile, rm } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { loopbackAddress, LOCAL_ROUTES, nearbyAnswer, nearbyLocal, type NearbyAnswer, type NearbyLocal } from "../../../../packages/shared/src/mesh-nearby.js";
import { publicRelays, type RelayPolicy } from "../../../../packages/shared/src/mesh-relays.js";
import { RelayFollower, relayAnswers, type RelayFollowing } from "../../../../packages/shared/src/mesh-relay-policy.js";
import { isMeshSessionRequest, parseMeshAddress, type MeshAddress, decodeMeshCode } from "../../../../packages/shared/src/mesh.js";
import { MeshEndpoint, MeshError, type MeshRelays } from "../../../../packages/shared/src/mesh-endpoint.js";
import { keySigner, signingKey } from "../../../../packages/shared/src/mesh-keys.js";
import type { LogStore } from "../../../../packages/shared/src/mesh-log-store.js";
import { FailureLog, stderrLine, type LogLine } from "../failure-log.js";
import { writePrivate } from "../private-file.js";
import { ImportedMembers } from "../imported-members.js";
import { ConnectorSetupError } from "../protocol.js";
import { MeshControl } from "./control.js";
import { deviceKey, savedDeviceKey } from "./device-key.js";
import { irohTransport, meshReporter, type Iroh } from "./iroh.js";
import { HostLogs, recoverySaved } from "./logs.js";
import type { ServerSessions, SessionAuthority, SessionRuntime } from "./runtime.js";
import { serveNearby, type NearbyServeOptions, type NearbyServing } from "./nearby.js";
import { ownRelayFirst, relayAdmission, serveRelay, type RelayServeOptions, type ServedRelay } from "./relay.js";
import { answerVouch, RelayVouches, RelayVouching } from "./relay-vouch.js";
import { MeshSessions } from "./sessions.js";
import type { PushSend } from "./notifications.js";
import { fileLogStore } from "./storage.js";

const STATUS_FILE = "mesh.json";
const STATUS_LIMIT = 8192;
const MESH_DIRECTORY = "mesh";
const FIRST_SYNC_MS = 3_000;
const SYNC_MS = 5 * 60_000;

export const meshDirectory = (directory: string): string => join(directory, MESH_DIRECTORY);
export const meshLogStore = (directory: string): LogStore => fileLogStore(join(directory, MESH_DIRECTORY, "logs"));

export const MESH_RELAYS_ENV = "PIKIBUN_MESH_RELAYS";
export const LOCAL_RELAYS_ENV = "PIKIBUN_MESH_LOCAL_RELAYS";

export function localRelaysAllowed(env: string | undefined = process.env[LOCAL_RELAYS_ENV]): boolean {
  return ["on", "1", "true", "yes"].includes((env ?? "").trim().toLowerCase());
}

export interface HostMeshOptions {
  relays?: MeshRelays;
  localRelays?: boolean;
  relayChangeMs?: number;
  bind?: string;
  iroh?: Iroh;
  name?: string;
  syncMs?: number;
  background?: boolean;
  sessions?(authority: SessionAuthority, device: string): SessionRuntime | Promise<SessionRuntime>;
  served?: ServerSessions;
  enrol?: string;
  host?: HostFacet;
  mcp?: RemoteMcpTransport;
  nearby?: boolean | Omit<NearbyServeOptions, "log">;
  relay?: RelayServeOptions;
  now?(): number;
  push?: PushSend;
}

export interface HostMeshHooks {
  onAddress?(address: MeshAddress): void;
  log?: LogLine;
}

export interface MeshStatus {
  pid: number;
  address: MeshAddress;
  local?: string[];
  updatedAt: string;
}

export const RETIRED_RELAYS = "A host's relays are no longer chosen where it runs: it uses the relays its workspaces' owners and admins name (Workspaces → the workspace → Network → Relays, or \"pikibun mesh relays WORKSPACE RELAY\"), relay.pikibun.com unless they chose others. The relays given here are ignored.";

export function meshRelays(given?: readonly string[], env: string | undefined = process.env[MESH_RELAYS_ENV], warn?: (line: string) => void): MeshRelays {
  const values = given?.length ? [...given] : (env ?? "").split(",").map(value => value.trim()).filter(Boolean);
  if (values.length === 1 && values[0] === "none") return "none";
  if (values.length && !(values.length === 1 && (values[0] === "public" || values[0] === "iroh"))) warn?.(RETIRED_RELAYS);
  return publicRelays();
}

export const RECOVERY_REMINDER = "This computer still keeps your identity's recovery code. Write it down (\"pikibun mesh recovery\"), then delete it here (\"pikibun mesh recovery --forget\").";

export function meshAnnouncer(write: (line: string) => void, relays: MeshRelays = "default", directory?: string): (address: MeshAddress) => void {
  let announced: string | undefined;
  let reminded = false;
  return address => {
    if (directory && !reminded) {
      reminded = true;
      void recoverySaved(meshDirectory(directory)).then(saved => { if (saved) write(RECOVERY_REMINDER); });
    }
    if (!address.relay && relays !== "none" && announced === undefined) return;
    const line = `Mesh endpoint: device ${address.device}, ${address.relay ? `through the relay ${address.relay}` : "with no relay"}. "pikibun mesh status" shows its address.`;
    if (line === announced) return;
    announced = line;
    write(line);
  };
}

export async function readMeshStatus(directory: string): Promise<MeshStatus | undefined> {
  let text: string;
  try { text = await readFile(join(directory, STATUS_FILE), "utf8"); }
  catch { return undefined; }
  if (text.length > STATUS_LIMIT) return undefined;
  try {
    const value = JSON.parse(text) as { version?: unknown; pid?: unknown; address?: unknown; local?: unknown; updatedAt?: unknown };
    const address = parseMeshAddress(value?.address);
    if (value?.version !== 1 || !Number.isSafeInteger(value.pid) || (value.pid as number) < 1 || !address || typeof value.updatedAt !== "string") return undefined;
    const local = Array.isArray(value.local) ? value.local.filter(loopbackAddress).slice(0, LOCAL_ROUTES) : [];
    return { pid: value.pid as number, address, ...(local.length ? { local } : {}), updatedAt: value.updatedAt };
  } catch {
    return undefined;
  }
}

export class AnotherPerson extends ConnectorSetupError {}

export async function hostIdentity(directory: string): Promise<{ device: string; person?: string; name?: string } | undefined> {
  const key = await savedDeviceKey(directory);
  if (!key) return undefined;
  const logs = new HostLogs(meshDirectory(directory), meshLogStore(directory), keySigner(key.publicKey, await signingKey(key.secret)), undefined);
  const person = await logs.savedPerson();
  if (!person) return { device: key.publicKey };
  const name = (await logs.store.user(person).catch(() => undefined))?.settings.name;
  return { device: key.publicKey, person, ...(typeof name === "string" && name.trim() ? { name: name.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 100) } : {}) };
}

async function enrolled(logs: HostLogs, given: string, report: (context: string, error: unknown) => void): Promise<void> {
  const code = decodeMeshCode(given);
  if (code?.kind !== "enrol") throw new ConnectorSetupError("That isn't a code that enrols a device.");
  const known = await logs.known();
  if (known !== undefined && known !== code.person) {
    throw new AnotherPerson("This host is a device of another identity already: it has its own logs and may run sessions for it. Start it as it is, or give it a state directory of its own.");
  }
  if (known === undefined) {
    await logs.enrolWith(code);
    await logs.syncWith(code.address).catch(error => { if (!(error instanceof MeshError)) report("Fetching this person's workspaces failed", error); });
  }
  await logs.enrolledBy(code.address);
}

export class HostMesh {
  readonly #failures: FailureLog;
  #recording: Promise<void> = Promise.resolve();
  #closed = false;
  #control?: MeshControl;
  #timers: NodeJS.Timeout[] = [];
  #syncing?: Promise<unknown>;
  #introducing?: Promise<unknown>;
  #introduceAgain = false;
  #warnUnintroduced = false;
  #runtime?: SessionRuntime;
  #nearby?: NearbyServing;
  #relay?: ServedRelay;
  #relays?: RelayFollower;
  #vouching?: RelayVouching;

  private constructor(readonly endpoint: MeshEndpoint, readonly logs: HostLogs, readonly sessions: MeshSessions, readonly person: string, private readonly statusPath: string,
    private readonly hooks: HostMeshHooks) {
    this.#failures = new FailureLog(hooks.log);
  }

  static async start(directory: string, options: HostMeshOptions = {}, hooks: HostMeshHooks = {}): Promise<HostMesh> {
    const key = await deviceKey(directory);
    const pending: MeshAddress[] = [];
    let started: HostMesh | undefined;
    let logs: HostLogs | undefined;
    let sessions: MeshSessions | undefined;
    let imported: ImportedMembers | undefined;
    let admits: ((device: string) => Promise<boolean>) | undefined;
    const served = options.relay ? await serveRelay(meshDirectory(directory), options.relay,
      device => device === key.publicKey ? Promise.resolve(true) : admits ? admits(device) : Promise.resolve(false), hooks.log) : undefined;
    const vouches = served?.access === "members" ? new RelayVouches(served.url, options.now) : undefined;
    const relays = served ? ownRelayFirst(served.url, options.relays) : options.relays;
    const endpoint = await MeshEndpoint.open({
      transport: irohTransport(options.iroh), secret: key.secret, ...(relays !== undefined ? { relays } : {}), ...(options.bind ? { bind: options.bind } : {}),
      ...(options.nearby ? { loopback: true } : {}),
      report: meshReporter(hooks.log), ...(options.now ? { now: options.now } : {}),
      onAddress: address => { if (started) started.#record(address); else pending.push(address); },
      handle: (request, peer, asked) => {
        if (!logs || !sessions || !imported || !started) throw new MeshError(503, "This host is still starting");
        if (isMeshSessionRequest(request)) return sessions.answer(request, peer, asked);
        if (request.type === "own") return sessions.own.answer(request, peer, asked);
        if (request.type === "notifications") return sessions.notifications.answer(request, peer, asked);
        if (request.type === "through") return sessions.through(request, peer, asked);
        if (request.type === "relay") return sessions.relay(request, peer, asked);
        if (request.type === "bundle") return sessions.bundle(request, peer, asked);
        if (request.type === "parcel") return sessions.parcel(request, peer, asked);
        if (request.type === "lent") return sessions.lent(request, peer, asked);
        if (request.type === "between") return sessions.between(request, peer, asked);
        if (request.type === "database") return sessions.database(request, peer, asked);
        if (request.type === "room") return sessions.room(request, peer, asked);
        if (request.type === "room-changed") throw new MeshError(404, "A host keeps a room, or asks the one that does: it isn't told when one changes");
        if (request.type === "share") return sessions.shareLink(request);
        if (request.type === "sessions-changed") throw new MeshError(404, "A host asks the hosts that run sessions for them: it isn't told when they change");
        if (request.type === "relay-vouch") return answerVouch(logs, vouches, request, peer, asked);
        const answering = logs;
        return request.type === "join" ? imported.joining(request, () => answering.answer(request, peer, asked)) : logs.answer(request, peer, asked);
      },
    }).catch(async (error: unknown) => {
      await served?.close();
      throw error;
    });
    let runtime: SessionRuntime | undefined;
    try {
      const reviewing: { sessions?: MeshSessions; relays?: RelayFollower; vouching?: RelayVouching } = {};
      logs = new HostLogs(meshDirectory(directory), meshLogStore(directory), keySigner(key.publicKey, await signingKey(key.secret)), endpoint,
        { ...(options.name ? { name: options.name } : {}), ...(hooks.log ? { log: hooks.log } : {}), ...(options.now ? { now: options.now } : {}),
          pulled: () => { void reviewing.sessions?.review(); void reviewing.sessions?.own.sync(); void reviewing.relays?.check(); void reviewing.vouching?.vouch(); } });
      const failures = new FailureLog(hooks.log);
      if (options.enrol !== undefined) await enrolled(logs, options.enrol, (context, error) => failures.report(context, error));
      const person = await logs.person();
      await logs.nameSelf().catch(error => failures.report("Recording this host's name in its person's log failed", error));
      imported = new ImportedMembers(logs, (context, error) => failures.report(context, error));
      sessions = new MeshSessions(meshDirectory(directory), logs, endpoint,
        { ...(hooks.log ? { log: hooks.log } : {}), ...(options.now ? { now: options.now } : {}), ...(options.served ? { served: options.served } : {}), ...(options.host ? { host: options.host } : {}), ...(options.mcp ? { mcp: options.mcp } : {}),
          ...(options.push ? { push: options.push } : {}) });
      reviewing.sessions = sessions;
      if (served) {
        admits = relayAdmission(logs, join(meshDirectory(directory), "offers"), { ...(options.now ? { now: options.now } : {}), ...(vouches ? { vouches } : {}) });
        (hooks.log ?? stderrLine)(`Serving iroh's relay at ${served.url} beside this host, ${served.access === "everyone" ? "for anyone" : "for the devices of its person and of its workspaces' members"}; this host uses it first.`);
      }
      if (options.sessions) {
        runtime = await options.sessions(sessions.authority(), key.publicKey);
        await sessions.serve(runtime);
      }
      const mesh = new HostMesh(endpoint, logs, sessions, person, join(directory, STATUS_FILE), hooks);
      mesh.#runtime = runtime;
      mesh.#relay = served;
      const own = relays ?? "default";
      mesh.#relays = new RelayFollower(endpoint, logs, {
        own: () => own,
        place: { local: options.localRelays ?? localRelaysAllowed(), ...(served ? { trusted: [served.url] } : {}) },
        ...(options.relayChangeMs === undefined ? {} : { changeMs: options.relayChangeMs }),
        arrange: chosen => (served && chosen.includes(served.url) ? ownRelayFirst(served.url, chosen) : chosen),
        log: hooks.log ?? stderrLine, probe: url => relayAnswers(url),
        report: (context, error) => mesh.#failures.report(context, error),
      });
      reviewing.relays = mesh.#relays;
      mesh.#vouching = new RelayVouching(endpoint, logs, { ...(options.now ? { now: options.now } : {}), report: (context, error) => mesh.#failures.report(context, error) });
      reviewing.vouching = mesh.#vouching;
      started = mesh;
      if (options.background === false) await mesh.#relays.check();
      if (options.background !== false) void runtime?.resume?.().catch(error => mesh.#failures.report("Resuming the mesh's sessions failed", error));
      mesh.#warnUnintroduced = options.enrol !== undefined;
      mesh.#record(pending.at(-1) ?? endpoint.address());
      await mesh.#recording;
      if (options.nearby) await mesh.#serveNearby(options.nearby === true ? {} : options.nearby, options.name);
      if (options.background !== false) {
        mesh.#background(directory, options.syncMs ?? SYNC_MS);
        mesh.#relays.start();
        mesh.#vouching.start();
      }
      return mesh;
    } catch (error) {
      await endpoint.close();
      await served?.close();
      await runtime?.close().catch(() => {});
      throw error;
    }
  }

  get device(): string { return this.endpoint.device; }

  async hostDefaults(): Promise<HostDefaults> {
    return parseHostDefaults((await this.logs.preferences.kept(await this.logs.person())).hostDefaults?.value) ?? {};
  }

  get nearbyPort(): number | undefined { return this.#nearby?.port; }

  get relay(): ServedRelay | undefined { return this.#relay; }

  followRelays(): Promise<RelayFollowing> {
    return this.#relays!.check();
  }

  vouchToRelays(): Promise<number> {
    return this.#vouching!.vouch();
  }

  get relayPolicy(): RelayPolicy | undefined { return this.#relays?.policy; }

  address(): MeshAddress { return this.endpoint.address(); }

  async #serveNearby(options: Omit<NearbyServeOptions, "log">, fallback: string | undefined): Promise<void> {
    try {
      this.#nearby = await serveNearby(() => this.nearbyAnswer(fallback), { ...options, ...(this.hooks.log ? { log: this.hooks.log } : {}) }, () => this.localAnswer());
    } catch (error) {
      this.#failures.report("Answering the devices on this host's networks failed", error);
    }
  }

  async nearbyAnswer(fallback?: string): Promise<NearbyAnswer> {
    const { state } = await this.logs.me();
    const name = state.devices.find(device => device.key === this.device)?.name ?? fallback ?? hostname();
    return nearbyAnswer({ device: this.device, name, address: this.endpoint.address(), token: await this.logs.takesToken() });
  }

  loopback(): string[] { return this.endpoint.loopback(); }

  localAnswer(): NearbyLocal | undefined {
    return nearbyLocal(this.device, this.endpoint.loopback());
  }

  #background(directory: string, every: number): void {
    this.#control = new MeshControl(meshDirectory(directory), this.logs, this.sessions, this.hooks.log);
    this.#control.start();
    const first = setTimeout(() => { void this.sync(); }, Math.min(FIRST_SYNC_MS, every));
    const repeated = setInterval(() => { void this.sync(); }, every);
    first.unref();
    repeated.unref();
    this.#timers.push(first, repeated);
  }

  sync(): Promise<unknown> {
    if (this.#closed) return Promise.resolve();
    this.#syncing ??= this.logs.sync().catch(error => this.#failures.report("Syncing the mesh's logs failed", error)).then(() => this.sessions.review())
      .finally(() => { this.#syncing = undefined; });
    return this.#syncing;
  }

  #record(address: MeshAddress): void {
    if (this.#closed) return;
    const local = this.endpoint.loopback();
    const status = JSON.stringify({ version: 1, pid: process.pid, address, ...(local.length ? { local } : {}), updatedAt: new Date().toISOString() });
    this.#recording = this.#recording.then(async () => {
      if (this.#closed) return;
      await writePrivate(this.statusPath, status, "replace");
      await this.logs.publish(address).catch(error => this.#failures.report("Recording this host's address in its person's log failed", error));
      this.#introduce();
    }).catch(() => {});
    try { this.hooks.onAddress?.(address); } catch { }
  }

  #introduce(): void {
    if (this.#closed) return;
    if (this.#introducing) {
      this.#introduceAgain = true;
      return;
    }
    this.#introduceAgain = false;
    const warn = this.#warnUnintroduced;
    this.#warnUnintroduced = false;
    this.#introducing = this.logs.introduce().then(told => {
      if (!told && warn && !this.#closed) (this.hooks.log ?? stderrLine)("The device whose code enrolled this host didn't take the address it is reached at, so it may show this host offline: keep that device open, or run pikibun mesh join with a new code from it.");
    }, error => this.#failures.report("Telling the device that enrolled this host where it is reached failed", error)).finally(() => {
      this.#introducing = undefined;
      if (this.#introduceAgain) this.#introduce();
    });
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#relays?.stop();
    this.#vouching?.stop();
    this.#control?.stop();
    for (const timer of this.#timers) clearTimeout(timer);
    this.logs.close();
    await this.#nearby?.close();
    await this.sessions.close();
    await this.endpoint.close();
    await this.#relay?.close();
    await this.#recording;
    await this.#syncing;
    await this.#introducing;
    await this.#runtime?.close().catch(error => this.#failures.report("Closing the mesh's sessions failed", error));
    await rm(this.statusPath, { force: true });
  }
}
