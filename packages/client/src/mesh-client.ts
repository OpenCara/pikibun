import type { WorkspaceExtension } from "../../shared/src/host-extensions";
import { hostOffer, workspaceExtensions, type LentCredential, type LentMcp, type LentModelKey, type LentSource, type OfferedBundle } from "../../shared/src/mesh-offers";
import { isPersonal, personalState } from "../../shared/src/mesh-personal";
import type { BundleKind } from "../../shared/src/mesh-bundles";
import { GITHUB_CLAIM_SETTING, githubClaim, type GithubClaim } from "../../shared/src/mesh-claims";
import { servedFromBrowserOnly, servedHostKey, servedHosts, trustedFromBrowserOnly, trustedHostKey, trustedHosts } from "../../shared/src/mesh-trust";
import { GIT_EMAIL_SETTING, GIT_NAME_SETTING, gitIdentity } from "../../shared/src/mesh-sessions";
import { workspaceNetwork, workspaceRepositories, type MeshRepository, workspaceSessionSetting, type SessionSettingName, type SessionSettings,
} from "../../shared/src/mesh-workspace";
import type { NetworkPolicy } from "../../shared/src/network";
import type { OfferAnswer, WorkspaceLogState, WorkspaceOffer } from "../../shared/src/workspace-log";
import { base64url, fromBase64url, IDENTITY_KEY } from "../../shared/src/identity";
import type { Json } from "../../shared/src/log-rules";
import type { TemplateParts } from "../../shared/src/mesh-templates";
import { findLocal, findNearby, hostToken, nearbyPlan, networkPlan, reachedAt, type NearbyAsk, type NearbyHost, type NearbyNetwork } from "../../shared/src/mesh-nearby";
import {
  decodeMeshAddress, decodeMeshCode, decodeNetworkLink, invitedRoles, isMeshSessionRequest, parseMeshAddress,
  type MeshAddress, type MeshModel, type MeshOwnAction, type MeshParcelSource, type MeshSessionAction, type MeshSessionSummary,
} from "../../shared/src/mesh";
import { askOwn, askSession, listSessions, newSessionId, startSession, watchSession, type SessionWatch, type WatchedFrame } from "../../shared/src/mesh-asks";
import { MeshEndpoint, MeshError, type MeshEnd, type MeshRelays, type MeshReport } from "../../shared/src/mesh-endpoint";
import { keySigner, newDeviceKey, randomBytes, recoverySigner, signingKey, signsAsItsDevice, type DeviceProver, type DeviceSigner, type MeshKeys } from "../../shared/src/mesh-keys";
import { LogStore } from "../../shared/src/mesh-log-store";
import { hostDescription, type HostDescription } from "../../shared/src/host-descriptions";
import { JOIN_REQUESTS_SETTING, MeshLogs, type Announced, type AskedToJoin, type DescriptionAnswer, type KeptWorkspace, type Member, type Restored, type WaitingRequest } from "../../shared/src/mesh-logs";
import { ConsoleCore } from "../../shared/src/mesh-console-core";
import type { ConsoleNetwork } from "../../shared/src/mesh-console";
import type { PeerState } from "../../shared/src/mesh-peers";
import { heldOn, workspaceKeys } from "../../shared/src/mesh-holders";
import { backupLimits, openBackup, parseBackupKeys, sealBackup, type BackupKey, type PersonBackup } from "../../shared/src/mesh-backup";
import { parseKeptPreferences, preferenceValues, type Preferences } from "../../shared/src/mesh-preferences";
import type { MeshKeep, MeshStorage } from "../../shared/src/mesh-storage";
import type { MeshTransport } from "../../shared/src/mesh-transport";
import { plainRelays, RelayFollower, relayAnswers } from "../../shared/src/mesh-relay-policy";
import { PIKIBUN_RELAY_TOKEN } from "../../shared/src/relay-token";
import { followsPolicy, relayPolicy, WORKSPACE_RELAYS_SETTING, workspaceRelaysOf, type RelayPlace, type RelayPolicy } from "../../shared/src/mesh-relays";
import type { SessionView, WorkspaceRole } from "../../shared/src/types";
import type { DeviceKind } from "../../shared/src/user-log";
import { applyViewPatch, isPatchableView, isViewPatch } from "../../shared/src/view-patch";
import type { MemberRole } from "../../shared/src/workspace-log";
import { AUTO_MODELS_SETTING, memberAutoModels, withMemberAutoModels } from "../../shared/src/auto-choice";
import { GITHUB_REACH_SETTING, githubReachOn, withGithubReach } from "../../shared/src/github-reach";
import type { NamedAgent } from "../../shared/src/workspace-agents";
import { ROOM_HOME_SETTING, roomHome, type MeshRoomAction } from "../../shared/src/workspace-room";
import { DATABASE_HOME_SETTING, databaseHome, databaseOfferName, databaseOffers, offeredDatabase, type MeshDatabaseAction } from "../../shared/src/workspace-database";

const DEVICE_FILE = "device.json";
const FIRST_SYNC_MS = 3_000;
const SYNC_MS = 5 * 60_000;
const ATTEND_MS = 30_000;
const SOON_MS = 2_000;
const RECOVERED_WAIT_MS = 3_000;
const LIST_TIMEOUT = 8_000;
const KEY_ATTEMPTS = 4;
const FOLLOW_RESTARTS = 3;
const HERE_WAIT_MS = 300;

export interface MeshClientOptions {
  transport: MeshTransport;
  storage: MeshStorage;
  name: string;
  kind?: Exclude<DeviceKind, "host">;
  secret?: Uint8Array;
  device?: DeviceProver;
  keys?: MeshKeys;
  relays?: MeshRelays;
  relayPlace?: RelayPlace;
  followRelaysMs?: number;
  relayChangeMs?: number;
  fixedRelays?: boolean;
  bind?: string;
  here?: false | { port?: number; ports?: number; ask?: NearbyAsk; timeoutMs?: number };
  syncMs?: number;
  attendMs?: number;
  background?: boolean;
  report?: MeshReport;
  now?: () => number;
}

export interface MeshDevice {
  key: string;
  kind: DeviceKind;
  name: string;
  until?: string;
  address?: MeshAddress;
  you: boolean;
}

export interface MeshIdentity {
  person: string;
  name?: string;
  github?: GithubClaim;
  git: { name?: string; email?: string };
  device: string;
  devices: MeshDevice[];
  enrolled: boolean;
  leaving: string[];
  recovery: boolean;
  recoverySaved: boolean;
}

export interface WorkspaceHost {
  device: string;
  name: string;
  person: string;
  owner?: string;
  address?: MeshAddress;
  yours: boolean;
  offer?: "offered" | OfferAnswer;
  description?: HostDescription;
}

export const takesSessions = (host: WorkspaceHost): boolean => host.yours || host.offer === "accepted";

export interface OwnHost {
  device: string;
  name: string;
  trusted: boolean;
  browserOnly?: true;
  address?: MeshAddress;
}

export interface HostSessions {
  host: WorkspaceHost;
  state: "listed" | "refused" | "unreachable" | "unaddressed" | "asking";
  workspace?: string;
  sessions: MeshSessionSummary[];
  creates: boolean;
  models: MeshModel[];
  archived?: number;
  agents?: true;
  version?: string;
  error?: { status: number; message: string };
}

export interface NearbyListing extends NearbyHost {
  whose: "yours" | "member" | "other";
  person?: string;
  personName?: string;
}

export interface FollowedView {
  view: SessionView;
  revision: string;
}

function requestedRelays(relays: MeshRelays | undefined): MeshRelays {
  if (relays === undefined) return "default";
  if (typeof relays === "string") return relays;
  return relays.length ? [...relays] : "none";
}

async function deviceKey(keep: MeshKeep): Promise<{ secret: Uint8Array; publicKey: string }> {
  for (let attempt = 0; attempt < KEY_ATTEMPTS; attempt++) {
    const text = await keep.read(DEVICE_FILE);
    if (text !== undefined) {
      let saved: { version?: unknown; publicKey?: unknown; secret?: unknown } | null;
      try { saved = JSON.parse(text) as { version?: unknown; publicKey?: unknown; secret?: unknown } | null; } catch { saved = null; }
      if (saved?.version !== 1 || typeof saved.publicKey !== "string" || !IDENTITY_KEY.test(saved.publicKey) || typeof saved.secret !== "string" || !IDENTITY_KEY.test(saved.secret)) {
        throw new Error("This device's key can't be read from what it keeps");
      }
      return { secret: fromBase64url(saved.secret), publicKey: saved.publicKey };
    }
    const made = await newDeviceKey();
    await keep.create(DEVICE_FILE, JSON.stringify({ version: 1, publicKey: made.publicKey, secret: base64url(made.secret), createdAt: new Date().toISOString() }));
  }
  throw new Error("The device key could not be made");
}

function unreferenced<T>(timer: T): T {
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

export class MeshClient {
  readonly #listeners = new Set<() => void>();
  readonly #sessionListeners = new Set<(host: string, workspace: string) => void>();
  readonly #roomListeners = new Set<(host: string, workspace: string) => void>();
  readonly #timers: ReturnType<typeof setTimeout>[] = [];
  readonly #report: MeshReport;
  #attended = new Set<string>();
  #soonest?: ReturnType<typeof setTimeout>;
  #syncing?: Promise<{ peers: number; reached: number; added: number }>;
  #version = -1;
  #background = false;
  #closed = false;
  #console?: ConsoleCore;
  readonly #own: MeshRelays;
  readonly #relays: RelayFollower;

  private constructor(readonly endpoint: MeshEndpoint, readonly logs: MeshLogs, private readonly options: MeshClientOptions, own: MeshRelays) {
    this.#report = options.report ?? (() => {});
    this.#own = own;
    this.#relays = new RelayFollower(endpoint, logs, MeshClient.#following(options, () => this.#own, (context, error) => this.#report(context, error)));
    if (options.fixedRelays) this.#relays.stop();
  }

  static #following(options: MeshClientOptions, own: () => MeshRelays, report: MeshReport): ConstructorParameters<typeof RelayFollower>[2] {
    const browser = options.kind === "browser";
    return {
      own, place: options.relayPlace ?? (browser ? { browser: true } : {}),
      ...(options.followRelaysMs ? { everyMs: options.followRelaysMs } : {}), ...(options.relayChangeMs === undefined ? {} : { changeMs: options.relayChangeMs }),
      ...(browser ? {} : { probe: (url: string) => relayAnswers(url) }),
      ...(browser || PIKIBUN_RELAY_TOKEN ? {} : { keep: options.storage.keep }),
      report,
    };
  }

  static async #starting(options: MeshClientOptions, own: MeshRelays, kept: { publicKey: string; secret: Uint8Array } | undefined, store: LogStore): Promise<MeshRelays> {
    if (!kept || options.kind === "browser" || options.fixedRelays || !plainRelays(own)) return own;
    try {
      const signer = keySigner(kept.publicKey, await signingKey(kept.secret));
      const logs = new MeshLogs(options.storage.keep, store, signer, undefined, {
        kind: options.kind ?? "app", name: options.name, ...(options.keys ? { keys: options.keys } : {}), ...(options.now ? { now: options.now } : {}),
      });
      return await RelayFollower.starting(logs, MeshClient.#following(options, () => own, () => {}));
    } catch {
      return own;
    }
  }

  static async open(options: MeshClientOptions): Promise<MeshClient> {
    const browser = options.kind === "browser";
    if (browser && !options.device) throw new Error("A browser's device key is one its page can't export: it is given as the key that signs and proves, never as a secret");
    if (options.device && (!browser || options.secret)) throw new Error("Only a browser connects with a key it proves, and its endpoint's key is made for each time it is opened");
    const kept = options.secret || options.device ? undefined : await deviceKey(options.storage.keep);
    const secret = options.device ? randomBytes(32) : options.secret ?? kept!.secret;
    const own = requestedRelays(options.relays);
    const store = new LogStore(options.storage.logs);
    const starting = await MeshClient.#starting(options, own, kept, store);
    let started: MeshClient | undefined;
    let logs: MeshLogs | undefined;
    const opening = (relays: MeshRelays) => MeshEndpoint.open({
      transport: options.transport, secret, relays, ...(options.bind ? { bind: options.bind } : {}),
      ...(options.report ? { report: options.report } : {}), ...(options.device ? { prover: options.device } : {}), called: "device",
      onAddress: () => { if (started) started.#soon(); },
      handle: (request, peer, asked) => {
        if (!logs || !started) throw new MeshError(503, "This device is still starting");
        if (isMeshSessionRequest(request)) throw new MeshError(404, "This device keeps no sessions: ask the host that runs them");
        if (request.type === "own" || request.type === "through" || request.type === "relay") throw new MeshError(404, "This device keeps no credentials: ask one of your hosts");
        if (request.type === "between" || request.type === "database" || request.type === "share") throw new MeshError(404, "This device runs no sessions: ask the host that runs them");
        if (request.type === "room") throw new MeshError(404, "This device keeps no room: ask the host that does");
        if (request.type === "room-changed") {
          started.#roomChanged(peer, request.workspace);
          return { type: "ok" };
        }
        if (request.type === "bundle" || request.type === "parcel" || request.type === "lent") throw new MeshError(404, "This device keeps nothing to give or to lend: ask a host");
        if (request.type === "notifications") throw new MeshError(404, "This device sends no notifications: the host that runs a session does");
        if (request.type === "relay-vouch") throw new MeshError(404, "This device serves no relay: a host that serves one is vouched to");
        if (request.type === "sessions-changed") {
          started.#sessionsChanged(peer, request.workspace);
          return { type: "ok" };
        }
        return logs.answer(request, peer, asked);
      },
    });
    const endpoint = starting === own ? await opening(own) : await opening(starting).catch(() => opening(own));
    try {
      if (kept && kept.publicKey !== endpoint.device) throw new Error("This device's private key doesn't match its public key");
      const signer: DeviceSigner = options.device ?? keySigner(endpoint.device, await signingKey(secret));
      if (!await signsAsItsDevice(signer)) throw new Error("This device's key doesn't sign for the key it names");
      logs = new MeshLogs(options.storage.keep, store, signer, endpoint, {
        kind: options.kind ?? "app", name: options.name, ...(options.keys ? { keys: options.keys } : {}),
        ...(options.report ? { report: options.report } : {}), ...(options.now ? { now: options.now } : {}),
        pulled: () => { if (started) started.#changed(); },
      });
      const opened = new MeshClient(endpoint, logs, options, own);
      started = opened;
      opened.#version = logs.store.version;
      if (options.background !== false) {
        opened.#start(options.syncMs ?? SYNC_MS, options.attendMs ?? ATTEND_MS);
        opened.#relays.start();
      }
      return opened;
    } catch (error) {
      await endpoint.close();
      throw error;
    }
  }

  get device(): string { return this.logs.device; }

  address(): MeshAddress { return this.endpoint.address(); }

  relays(): MeshRelays { return this.endpoint.relays(); }

  async relayPolicy(): Promise<RelayPolicy | undefined> {
    return (await this.#relays.wanted({ probe: false })).policy;
  }

  followRelays(): ReturnType<RelayFollower["check"]> {
    return this.#relays.check();
  }


  async workspaceRelays(workspace: string): Promise<{ relays: string[]; chosen: boolean; manages: boolean; hosts: { device: string; name: string; person: string; relay?: string; follows: boolean }[] }> {
    const id = await this.logs.current(workspace);
    const state = await this.logs.store.workspace(id);
    if (!state) throw new MeshError(404, "This device keeps no such workspace");
    const own = workspaceRelaysOf(state.settings[WORKSPACE_RELAYS_SETTING]);
    const policy = relayPolicy([{ workspace: id, name: id, ...own }], { local: true });
    const { person } = await this.logs.me();
    const role = state.roles[person];
    const hosts: { device: string; name: string; person: string; relay?: string; follows: boolean }[] = [];
    for (const member of Object.keys(state.roles)) {
      const user = await this.logs.store.user(member).catch(() => undefined);
      for (const device of user?.devices ?? []) {
        if (device.kind !== "host") continue;
        const relay = device.address?.relay;
        hosts.push({ device: device.key, name: device.name, person: member, ...(relay ? { relay } : {}), follows: policy ? followsPolicy(relay, policy) : true });
      }
    }
    return { relays: own.relays, chosen: own.chosen, manages: role === "owner" || role === "admin", hosts: hosts.sort((left, right) => left.name.localeCompare(right.name) || left.device.localeCompare(right.device)) };
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  onSessionsChanged(listener: (host: string, workspace: string) => void): () => void {
    this.#sessionListeners.add(listener);
    return () => { this.#sessionListeners.delete(listener); };
  }

  #sessionsChanged(host: string, workspace: string): void {
    for (const listener of [...this.#sessionListeners]) {
      try { listener(host, workspace); } catch (error) { this.#report("Telling a screen that a host's sessions changed failed", error); }
    }
  }

  onRoomChanged(listener: (host: string, workspace: string) => void): () => void {
    this.#roomListeners.add(listener);
    return () => { this.#roomListeners.delete(listener); };
  }

  #roomChanged(host: string, workspace: string): void {
    for (const listener of [...this.#roomListeners]) {
      try { listener(host, workspace); } catch (error) { this.#report("Telling a screen that a room changed failed", error); }
    }
  }

  #changed(): void {
    const version = this.logs.store.version;
    if (version === this.#version) return;
    this.#version = version;
    for (const listener of [...this.#listeners]) {
      try { listener(); } catch (error) { this.#report("Telling a listener that the logs changed failed", error); }
    }
    if (!this.#closed) void this.#relays.check();
  }

  async #adopt(relay: string | undefined): Promise<void> {
    await this.#relays.adopt(relay).catch(error => this.#report("Taking the relay a code names failed", error));
  }

  async #done<T>(work: Promise<T>): Promise<T> {
    try { return await work; } finally { this.#changed(); }
  }

  async here(): Promise<string[]> {
    const search = this.options.here ?? {};
    if (search === false || this.options.kind === "browser" || this.#closed) return [];
    const found = await findLocal(search).catch(() => []);
    return found.filter(host => this.endpoint.local(host.device, host.direct)).map(host => host.device);
  }

  #start(every: number, attend: number): void {
    void this.here();
    this.#background = true;
    const sync = () => { void this.sync().catch(() => {}); };
    const attended = () => {
      if (this.#syncing || !this.#attended.size || [...this.#attended].some(host => this.endpoint.reaches(host))) return;
      sync();
    };
    this.#timers.push(unreferenced(setTimeout(sync, Math.min(FIRST_SYNC_MS, every))), unreferenced(setInterval(sync, every)), unreferenced(setInterval(attended, attend)));
  }

  #soon(): void {
    if (this.#closed || !this.#background || this.#soonest) return;
    this.#soonest = unreferenced(setTimeout(() => {
      this.#soonest = undefined;
      void this.sync().catch(() => {});
    }, SOON_MS));
  }

  async attending(): Promise<string[]> {
    const person = await this.logs.known();
    if (!person) return [];
    const workspaces = (await this.logs.store.logs()).filter(log => log.kind === "workspace").map(log => log.id);
    return (await this.logs.peers([person, ...workspaces])).map(address => address.device).filter(host => this.endpoint.reaches(host));
  }

  async identity(): Promise<MeshIdentity | undefined> {
    const person = await this.logs.known();
    if (!person) return undefined;
    const { state } = await this.logs.me();
    const name = state.settings.name;
    return {
      person, ...(typeof name === "string" ? { name } : {}), ...(githubClaim(state.settings) ? { github: githubClaim(state.settings)! } : {}), git: gitIdentity(state.settings), device: this.device,
      devices: state.devices.map(device => ({
        key: device.key, kind: device.kind, name: device.name, ...(device.until ? { until: device.until } : {}), ...(device.address ? { address: device.address } : {}), you: device.key === this.device,
      })),
      enrolled: state.devices.some(device => device.key === this.device), leaving: [...state.leaving],
      recovery: state.recovery !== undefined, recoverySaved: await this.logs.savedRecovery(person) !== undefined,
    };
  }

  async enrol(code: string): Promise<string> {
    const decoded = decodeMeshCode(code);
    if (decoded?.kind !== "enrol") throw new MeshError(400, "That isn't a code that enrols a device: one of your devices shows one");
    await this.#adopt(decoded.address.relay);
    return this.#done((async () => {
      const person = await this.logs.enrolWith(decoded);
      await this.logs.syncWith(decoded.address).catch(error => { if (!(error instanceof MeshError)) this.#report("Fetching this person's workspaces failed", error); });
      return person;
    })());
  }

  async enrolByToken(at: MeshAddress | string, token: string): Promise<string> {
    const address = typeof at === "string" ? decodeMeshAddress(at) : parseMeshAddress(at);
    if (!address) throw new MeshError(400, "That isn't a mesh address");
    const secret = hostToken(token);
    if (!secret) throw new MeshError(400, "That isn't a host's token: \"pikibun mesh token\" on the host shows it, as five groups of five letters and digits");
    if (this.options.kind === "browser") throw new MeshError(400, "A host's token enrols a host or an app, not a browser: enrol a browser with a code from one of your devices");
    if (await this.logs.known()) throw new MeshError(409, "This device is one of a person's devices already: add the host to your devices with its token instead");
    await this.#adopt(address.relay);
    return this.#done((async () => {
      const person = await this.logs.enrolAt(address, await this.logs.tokenAt(address, secret));
      await this.logs.syncWith(address).catch(error => { if (!(error instanceof MeshError)) this.#report("Fetching this person's workspaces failed", error); });
      return person;
    })());
  }

  async addHost(at: MeshAddress | string, token: string): Promise<string> {
    const address = typeof at === "string" ? decodeMeshAddress(at) : parseMeshAddress(at);
    if (!address) throw new MeshError(400, "That isn't a mesh address");
    const secret = hostToken(token);
    if (!secret) throw new MeshError(400, "That isn't a host's token: \"pikibun mesh token\" on the host shows it, as five groups of five letters and digits");
    if (this.options.kind === "browser") throw new MeshError(400, "A browser adds no host to its person's devices: do it from the app or on the host");
    if (!await this.logs.known()) throw new MeshError(409, "This device is nobody's yet: connect to the host with its token to become one of its person's devices");
    const person = await this.#done(this.logs.adoptAt(address, secret));
    this.#soon();
    return person;
  }

  async nearby(options: {
    named?: readonly string[]; swept?: readonly string[]; networks?: readonly NearbyNetwork[]; searched?: (subnets: string[]) => void;
    ask?: NearbyAsk; port?: number; ports?: number; timeoutMs?: number; signal?: AbortSignal;
  } = {}): Promise<NearbyListing[]> {
    const plan = options.networks ? networkPlan(options.networks) : nearbyPlan((this.endpoint.address().direct ?? []).map(address => ({ address })));
    options.searched?.(plan.subnets);
    const swept = [...plan.addresses, ...(options.swept ?? [])];
    const found = await findNearby({
      swept, named: options.named ?? [], ...(options.ask ? { ask: options.ask } : {}), ...(options.port ? { port: options.port } : {}), ...(options.ports ? { ports: options.ports } : {}),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}), ...(options.signal ? { signal: options.signal } : {}),
    });
    const whose = new Map<string, { person: string; yours: boolean; name?: string }>();
    const person = await this.logs.known();
    if (person) {
      const people = new Set([person]);
      for (const workspace of await this.logs.workspaces()) for (const member of await this.logs.people(workspace.id)) people.add(member);
      for (const member of people) {
        const user = await this.logs.store.user(member).catch(() => undefined);
        const name = typeof user?.settings.name === "string" ? user.settings.name : undefined;
        for (const device of user?.devices ?? []) if (!whose.has(device.key) || member === person) whose.set(device.key, { person: member, yours: member === person, ...(name ? { name } : {}) });
      }
    }
    return found.filter(host => host.device !== this.device).map(host => {
      this.endpoint.hint(host.device, reachedAt(host));
      const known = whose.get(host.device);
      return { ...host, whose: known ? (known.yours ? "yours" : "member") : "other", ...(known && !known.yours ? { person: known.person, ...(known.name ? { personName: known.name } : {}) } : {}) };
    });
  }

  async found(): Promise<{ person: string; recoveryCode: string }> {
    if (await this.logs.known()) throw new MeshError(409, "This device is one of a person's devices already");
    return this.#done((async () => {
      const person = await this.logs.found();
      const recoveryCode = await this.logs.savedRecovery(person);
      if (!recoveryCode) throw new MeshError(409, "This device became a person's while it was making one");
      return { person, recoveryCode };
    })());
  }

  async recover(recoveryCode: string, person: string, from: string | MeshAddress): Promise<string> {
    const address = typeof from === "string" ? decodeMeshAddress(from) : from;
    if (!address) throw new MeshError(400, "That isn't a mesh address");
    await this.#adopt(address.relay);
    return this.#done((async () => {
      const recovered = await this.logs.recover(recoveryCode, person, address);
      await this.logs.syncWith(address, RECOVERED_WAIT_MS).catch(error => { if (!(error instanceof MeshError)) this.#report("Fetching this person's workspaces failed", error); });
      return recovered;
    })());
  }

  async backup(passphrase: string, recoveryCode?: string): Promise<string> {
    return (await this.sealedBackup(passphrase, recoveryCode)).sealed;
  }

  async sealedBackup(passphrase: string, recoveryCode?: string, backupKeys: readonly BackupKey[] = []): Promise<{ sealed: string; backup: PersonBackup }> {
    const made = await this.logs.backup(recoveryCode);
    const keys = parseBackupKeys(backupKeys.slice(0, backupLimits.keys)) ?? [];
    const backup = keys.length ? { ...made, backupKeys: keys } : made;
    return { sealed: await sealBackup(backup, passphrase), backup };
  }

  async preferences(): Promise<Preferences> {
    const { person } = await this.logs.me();
    return preferenceValues(await this.logs.preferences.kept(person));
  }

  async setPreferences(change: Record<string, unknown>): Promise<Preferences> {
    const { person } = await this.logs.me();
    const made = await this.logs.preferences.change(person, change, this.device, (this.options.now ?? Date.now)());
    if (made.changed) {
      this.#preferred();
      void this.sharePreferences().catch(() => undefined);
    }
    return preferenceValues(made.kept);
  }

  async sharePreferences(options: { timeoutMs?: number } = {}): Promise<{ hosts: number; reached: number }> {
    const person = await this.logs.known();
    if (!person) return { hosts: 0, reached: 0 };
    const hosts = (await this.ownHosts()).filter(host => host.address);
    const sent = await this.logs.preferences.kept(person);
    let reached = 0;
    let changed = false;
    await Promise.all(hosts.map(async host => {
      try {
        const answer = await askOwn(this.endpoint, person, host.address!, "preferences", { preferences: sent }, { timeoutMs: options.timeoutMs ?? LIST_TIMEOUT });
        if (answer.status !== 200) return;
        reached++;
        const body = answer.body && typeof answer.body === "object" ? (answer.body as { preferences?: unknown }).preferences : undefined;
        const theirs = parseKeptPreferences(body);
        if (theirs && (await this.logs.preferences.merge(person, theirs)).changed) changed = true;
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
      }
    }));
    if (changed) this.#preferred();
    return { hosts: hosts.length, reached };
  }

  #preferred(): void {
    for (const listener of [...this.#listeners]) {
      try { listener(); } catch (error) { this.#report("Telling a listener that the preferences changed failed", error); }
    }
  }

  async restore(sealed: string, passphrase: string): Promise<Restored> {
    const backup = await openBackup(sealed, passphrase);
    const restored = await this.#done(this.logs.restore(backup));
    this.#soon();
    return restored;
  }

  recoveryCode(): Promise<string | undefined> { return this.logs.savedRecovery(); }

  forgetRecoveryCode(): Promise<boolean> { return this.logs.forgetRecovery(); }

  enrolCode(enrols: "device" | "browser" = "device"): Promise<string> { return this.logs.enrolCode(enrols); }

  setName(name: string): Promise<void> { return this.#done(this.logs.set("name", name)); }

  nameDevice(device: string, name: string): Promise<void> { return this.#done(this.logs.nameDevice(device, name)); }

  describeHost(device: string, text: string | null): Promise<string | null> { return this.#done(this.logs.describeDevice(device, text)); }

  async answerDescription(workspace: string, device: string, answer: DescriptionAnswer): Promise<Announced> {
    return this.#done(this.logs.answerDescription(await this.logs.current(workspace), device, answer));
  }

  setGitIdentity(change: { name?: string | null; email?: string | null }): Promise<void> {
    return this.#done((async () => {
      if (change.name !== undefined) await this.logs.set(GIT_NAME_SETTING, change.name);
      if (change.email !== undefined) await this.logs.set(GIT_EMAIL_SETTING, change.email);
    })());
  }

  removeGithubClaim(): Promise<void> {
    return this.#done(this.logs.set(GITHUB_CLAIM_SETTING, null));
  }

  async claimedGithub(people: readonly string[]): Promise<string[]> {
    const found: string[] = [];
    for (const person of people) if (githubClaim((await this.logs.store.user(person).catch(() => undefined))?.settings)) found.push(person);
    return found;
  }

  async removeDevice(device: string, recoveryCode?: string): Promise<Announced> {
    return this.#done(this.logs.removeDevice(device, recoveryCode === undefined ? undefined : await recoverySigner(recoveryCode, this.options.keys)));
  }

  sync(): Promise<{ peers: number; reached: number; added: number }> {
    if (this.#closed) return Promise.resolve({ peers: 0, reached: 0, added: 0 });
    this.#syncing ??= (async () => {
      try {
        if (!await this.logs.known()) return { peers: 0, reached: 0, added: 0 };
        await Promise.race([this.here(), new Promise(resolve => { unreferenced(setTimeout(resolve, HERE_WAIT_MS)); })]);
        const synced = await this.logs.sync();
        this.#attended = new Set(await this.attending().catch(() => []));
        if (!this.#closed) void this.sharePreferences().catch(error => this.#report("Passing private preferences to this person's hosts failed", error));
        return synced;
      } finally {
        this.#syncing = undefined;
        this.#changed();
      }
    })();
    return this.#syncing;
  }

  workspaces(): Promise<KeptWorkspace[]> { return this.logs.workspaces(); }

  async members(workspace: string): Promise<Member[]> {
    const { person, state } = await this.logs.me();
    if (!isPersonal(workspace, person)) return this.logs.members(workspace);
    const name = state.settings.name;
    return [{ person, role: "owner", ...(typeof name === "string" ? { name } : {}), devices: state.devices.length, you: true }];
  }

  async #held(workspace: string): Promise<WorkspaceLogState> {
    const { person } = await this.logs.me();
    const state = isPersonal(workspace, person) ? personalState(person) : await this.logs.store.workspace(await this.logs.current(workspace));
    if (!state) throw new MeshError(404, "This device doesn't keep that workspace");
    return state;
  }

  async setting(workspace: string, key: string): Promise<Json | undefined> {
    return (await this.#held(workspace).catch(() => undefined))?.settings[key];
  }

  async foundWorkspace(name: string): Promise<string> {
    const workspace = await this.#done(this.logs.foundWorkspace(name));
    this.#soon();
    return workspace;
  }

  async foundCopy(name: string, parts: TemplateParts): Promise<{ workspace: string; settings: number; extensions: number }> {
    const made = await this.#done(this.logs.foundCopy(name, parts.settings, parts.extensions, true));
    this.#soon();
    return made;
  }

  async invite(workspace: string, role: WorkspaceRole = "member"): Promise<string> {
    if (!(invitedRoles as readonly string[]).includes(role)) throw new MeshError(400, `A role to invite to is one of ${invitedRoles.join(", ")}`);
    return this.logs.inviteCode(workspace, role as (typeof invitedRoles)[number]);
  }

  codeOpen(code: string): Promise<boolean> {
    const decoded = decodeMeshCode(code);
    return decoded ? this.logs.offered(decoded.secret) : Promise.resolve(false);
  }

  async join(code: string): Promise<{ workspace: string; role: WorkspaceRole }> {
    const decoded = decodeMeshCode(code);
    if (decoded?.kind !== "join") throw new MeshError(400, "That isn't an invitation to a workspace: an owner or admin of it shows one");
    await this.#adopt(decoded.address.relay);
    const joined = await this.#done(this.logs.join(decoded));
    this.#soon();
    return joined;
  }

  setRole(workspace: string, member: string, role: MemberRole): Promise<Announced> { return this.#done(this.logs.setRole(workspace, member, role)); }

  async networkView(workspace: string): Promise<ConsoleNetwork> {
    const id = await this.logs.current(workspace);
    this.#console ??= new ConsoleCore({ logs: this.logs, name: this.options.name, address: () => this.address(), ping: (address, timeoutMs) => this.endpoint.ping(address, { timeoutMs }), sync: () => this.sync() });
    const found = (await this.#console.networks()).find(item => item.id === id);
    if (!found) throw new MeshError(404, "This device keeps no such workspace, or you have no role in it");
    return found;
  }

  async setPeer(workspace: string, device: string, state: PeerState | null): Promise<Announced> {
    return this.#done(this.logs.setPeer(await this.logs.current(workspace), device, state));
  }

  async takeJoinRequests(workspace: string, on: boolean): Promise<Announced> {
    return this.#done(this.logs.setWorkspace(await this.logs.current(workspace), JOIN_REQUESTS_SETTING, on ? "on" : null));
  }

  async networkLink(workspace: string): Promise<string> { return this.logs.networkLink(await this.logs.current(workspace)); }

  async joinRequests(workspace: string): Promise<{ requests: WaitingRequest[]; asked: number; answered: number }> { return this.logs.joinRequests(await this.logs.current(workspace)); }

  async admitRequest(workspace: string, member: string, role: (typeof invitedRoles)[number]): Promise<Announced> {
    return this.#done(this.logs.admitRequest(await this.logs.current(workspace), member, role));
  }

  async refuseRequest(workspace: string, member: string): Promise<{ hosts: number; reached: number }> { return this.logs.refuseRequest(await this.logs.current(workspace), member); }

  async askToJoin(link: string): Promise<AskedToJoin> {
    const decoded = decodeNetworkLink(link);
    if (!decoded) throw new MeshError(400, "That isn't a network's link: an owner or admin of the workspace shows one, and it starts with mesh-network1.");
    const asked = await this.#done(this.logs.askToJoin(decoded));
    if (asked.state === "admitted") this.#soon();
    return asked;
  }

  async leave(workspace: string): Promise<Announced> {
    return this.setRole(workspace, (await this.logs.me()).person, "none");
  }

  rename(workspace: string, name: string): Promise<void> { return this.#done(this.logs.rename(workspace, name)); }

  setSetting(workspace: string, key: string, value: Json): Promise<Announced> { return this.#done(this.logs.setWorkspace(workspace, key, value)); }

  handOver(workspace: string, member: string, former: MemberRole = "admin"): Promise<Announced & { successor: string }> { return this.#done(this.logs.handOver(workspace, member, former)); }

  follow(workspace: string, successor: string): Promise<void> { return this.#done(this.logs.follow(workspace, successor)); }

  async hosts(workspace: string): Promise<WorkspaceHost[]> {
    const { person } = await this.logs.me();
    const state = await this.#held(workspace);
    const hosts: WorkspaceHost[] = [];
    const keys = await workspaceKeys(state, member => this.logs.store.user(member));
    for (const member of Object.keys(state.roles).sort()) {
      const user = await this.logs.store.user(member);
      const owner = user?.settings.name;
      for (const device of user?.devices ?? []) {
        if (device.kind !== "host" || !heldOn(keys, member, device.key)) continue;
        const offer = hostOffer(state, member, device.key);
        const description = hostDescription(state, member, user, device.key);
        hosts.push({
          device: device.key, name: device.name, person: member, ...(typeof owner === "string" ? { owner } : {}), ...(device.address ? { address: device.address } : {}), yours: member === person,
          ...(offer ? { offer: offer.answer ?? "offered" } : {}), ...(Object.keys(description).length ? { description } : {}),
        });
      }
    }
    return hosts;
  }

  async offers(workspace: string): Promise<WorkspaceOffer[]> {
    return (await this.#held(workspace)).offers;
  }

  async offer(workspace: string, name: string, value: Json): Promise<Announced & { offer: string }> {
    return this.#done(this.logs.offerTo(await this.logs.current(workspace), name, value));
  }

  async answerOffer(workspace: string, offer: string, answer: OfferAnswer | null): Promise<Announced> {
    return this.#done(this.logs.answerOffer(await this.logs.current(workspace), offer, answer));
  }

  async repositories(workspace: string): Promise<MeshRepository[]> {
    return workspaceRepositories((await this.#held(workspace)).settings);
  }

  async addRepository(workspace: string, repository: Omit<MeshRepository, "id">): Promise<Announced & { repository: MeshRepository }> {
    return this.#done(this.logs.addRepository(await this.logs.current(workspace), repository));
  }

  async changeRepository(workspace: string, id: string, change: { lfs?: boolean; ref?: string | null; forbidDefaultBranch?: boolean }): Promise<Announced & { repository: MeshRepository }> {
    return this.#done(this.logs.changeRepository(await this.logs.current(workspace), id, change));
  }

  async removeRepository(workspace: string, id: string): Promise<Announced> {
    return this.#done(this.logs.removeRepository(await this.logs.current(workspace), id));
  }

  async sessionSetting<Name extends SessionSettingName>(workspace: string, name: Name): Promise<SessionSettings[Name]> {
    return workspaceSessionSetting((await this.#held(workspace)).settings, name);
  }

  async setSessionSetting<Name extends SessionSettingName>(workspace: string, name: Name, change: unknown): Promise<Announced & { settings: SessionSettings[Name] }> {
    return this.#done(this.logs.setSessionSetting(await this.logs.current(workspace), name, change));
  }

  async network(workspace: string): Promise<NetworkPolicy> {
    return workspaceNetwork((await this.#held(workspace)).settings);
  }

  async setNetwork(workspace: string, policy: unknown): Promise<Announced & { policy: NetworkPolicy }> {
    return this.#done(this.logs.setNetwork(await this.logs.current(workspace), policy));
  }

  async askShare(host: MeshAddress, session: string, secret: string, action: "session" | "view"): Promise<{ status: number; body: unknown }> {
    const answer = await this.endpoint.ask(host, { type: "share", session, secret, action }, "session", { timeoutMs: 20_000 });
    return { status: answer.status, body: answer.body };
  }

  async databaseHome(workspace: string): Promise<{ device: string; member: string; name?: string; address?: MeshAddress } | undefined> {
    const state = await this.#held(workspace);
    const home = databaseHome(state);
    if (!home) return undefined;
    const device = (await this.logs.store.user(home.member))?.devices.find(item => item.key === home.device);
    return { ...home, ...(device?.name ? { name: device.name } : {}), ...(device?.address ? { address: device.address } : {}) };
  }

  async askDatabase(workspace: string, action: MeshDatabaseAction, body?: unknown, options: { timeoutMs?: number } = {}): Promise<{ status: number; body: unknown }> {
    const home = await this.databaseHome(workspace);
    if (!home) throw new MeshError(404, "This workspace keeps no database yet: a member offers one of their hosts to keep it, and an owner or admin chooses it");
    if (!home.address) throw new MeshError(502, `${home.name ?? "The host that keeps this workspace's database"} hasn't said where it is reached`);
    const { person } = await this.logs.me();
    const answer = await this.endpoint.ask(home.address, { type: "database", person, workspace: await this.logs.current(workspace), action, ...(body === undefined ? {} : { body: true as const }) }, "session",
      { timeoutMs: options.timeoutMs ?? 20_000, ...(body === undefined ? {} : { body }) });
    return { status: answer.status, body: answer.body };
  }

  async askRoom(workspace: string, action: MeshRoomAction, body: unknown, options: { timeoutMs: number; host?: WorkspaceHost }): Promise<{ status: number; body: unknown }> {
    const home = options.host?.device ?? roomHome((await this.#held(workspace)).settings)?.host;
    if (!home) throw new MeshError(404, "This workspace has no room: an owner or admin starts one");
    const host = options.host ?? (await this.hosts(workspace)).find(item => item.device === home);
    if (!host) throw new MeshError(404, "The host that kept this workspace's room is no longer one of its members' hosts");
    if (!host.address) throw new MeshError(502, `${host.name}, which keeps this workspace's room, hasn't said where it is reached`);
    const { person } = await this.logs.me();
    const answer = await this.endpoint.ask(host.address, { type: "room", person, workspace: await this.logs.current(workspace), action, ...(body === undefined ? {} : { body: true as const }) }, "session",
      { timeoutMs: options.timeoutMs, ...(body === undefined ? {} : { body }) });
    return { status: answer.status, body: answer.body };
  }

  async setRoomHome(workspace: string, device: string | null): Promise<void> {
    await this.#done(this.logs.setWorkspace(await this.logs.current(workspace), ROOM_HOME_SETTING, device === null ? null : { host: device }));
  }

  async offerDatabase(workspace: string, device: string, offered: boolean): Promise<void> {
    const { person, state: mine } = await this.logs.me();
    if (!mine.devices.some(item => item.key === device && item.kind === "host")) throw new MeshError(403, "A host is offered to keep a workspace's database by its own person: it is one of their devices");
    const id = await this.logs.current(workspace);
    const state = await this.#held(id);
    const name = databaseOfferName(device);
    const standing = state.offers.find(offer => offer.member === person && offer.name === name);
    if (!offered) {
      if (standing) await this.#done(this.logs.offerTo(id, name, null));
      return;
    }
    if (standing?.value && offeredDatabase(standing)) return;
    await this.#done(this.logs.offerTo(id, name, { kind: "database", device }));
  }

  async chooseDatabaseHome(workspace: string, device: string | null): Promise<void> {
    const id = await this.logs.current(workspace);
    if (device !== null) {
      const state = await this.#held(id);
      const offered = databaseOffers(state).find(item => item.device === device);
      if (!offered) throw new MeshError(404, "No member offered that host to keep this workspace's database");
      if (offered.offer.answer !== "accepted") await this.#done(this.logs.answerOffer(id, offered.offer.id, "accepted"));
    }
    await this.#done(this.logs.setWorkspace(id, DATABASE_HOME_SETTING, device));
  }

  async githubReach(workspace: string): Promise<boolean> {
    return githubReachOn((await this.logs.me()).state, await this.logs.current(workspace));
  }

  async setGithubReach(workspace: string, on: boolean): Promise<void> {
    const { state } = await this.logs.me();
    return this.#done(this.logs.set(GITHUB_REACH_SETTING, withGithubReach(state, await this.logs.current(workspace), on)));
  }

  async autoModels(workspace: string): Promise<string[] | null> {
    return memberAutoModels((await this.logs.me()).state, await this.logs.current(workspace));
  }

  async setAutoModels(workspace: string, models: readonly string[] | null): Promise<void> {
    const { state } = await this.logs.me();
    return this.#done(this.logs.set(AUTO_MODELS_SETTING, withMemberAutoModels(state, await this.logs.current(workspace), models)));
  }

  async ownHosts(): Promise<OwnHost[]> {
    const { state } = await this.logs.me();
    const trusted = trustedHosts(state);
    const browserOnly = trustedFromBrowserOnly(state);
    return state.devices.filter(device => device.kind === "host").map(device => ({
      device: device.key, name: device.name, trusted: trusted.includes(device.key), ...(browserOnly.includes(device.key) ? { browserOnly: true as const } : {}),
      ...(device.address ? { address: device.address } : {}),
    }));
  }

  async #ownHost(device: string): Promise<MeshAddress> {
    const host = (await this.ownHosts()).find(item => item.device === device);
    if (!host) throw new MeshError(404, "That isn't one of your hosts");
    if (!host.address) throw new MeshError(502, `${host.name} hasn't said where it is reached`);
    return host.address;
  }

  async askOwn(device: string, action: MeshOwnAction, body?: unknown, options: { timeoutMs?: number } = {}): Promise<{ status: number; body: unknown }> {
    return askOwn(this.endpoint, (await this.logs.me()).person, await this.#ownHost(device), action, body, options);
  }

  async trustHost(device: string, trusted: boolean): Promise<void> {
    if (this.options.kind === "browser") throw new MeshError(403, "A browser doesn't choose which of your hosts keep your tokens and model keys: do it from the app or one of your hosts");
    const { state } = await this.logs.me();
    if (!state.devices.some(item => item.key === device && item.kind === "host")) throw new MeshError(404, "That isn't one of your hosts");
    return this.#done(this.logs.set(trustedHostKey(device), trusted ? true : null));
  }

  async servedHosts(): Promise<string[]> {
    return servedHosts((await this.logs.me()).state);
  }

  async servedFromBrowserOnly(): Promise<string[]> {
    return servedFromBrowserOnly((await this.logs.me()).state);
  }

  async serveOn(device: string, served: boolean): Promise<void> {
    if (this.options.kind === "browser") throw new MeshError(403, "A browser doesn't choose which hosts your account's tokens serve: do it from the app or one of your hosts");
    if (served) {
      const { person } = await this.logs.me();
      let known = false;
      for (const workspace of await this.logs.workspaces()) {
        for (const member of await this.logs.people(workspace.id)) {
          if (member !== person && (await this.logs.store.user(member))?.devices.some(item => item.key === device && item.kind === "host")) known = true;
        }
      }
      if (!known) throw new MeshError(404, "That isn't a host of someone you share a workspace with");
    }
    return this.#done(this.logs.set(servedHostKey(device), served ? true : null));
  }

  async extensions(workspace: string): Promise<WorkspaceExtension[]> {
    return workspaceExtensions(await this.#held(workspace));
  }

  async offerExtension(workspace: string, extension: unknown, offered = true): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    return this.#done(this.logs.offerExtension(await this.logs.current(workspace), extension, offered));
  }

  async lendCredential(workspace: string, credential: LentCredential | { id: string }, lent: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    return this.#done(this.logs.lendCredential(await this.logs.current(workspace), credential, lent));
  }

  async lendSource(workspace: string, source: LentSource | { id: string }, lent: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    return this.#done(this.logs.lendSource(await this.logs.current(workspace), source, lent));
  }

  async lendMcp(workspace: string, mcp: LentMcp | { id: string }, lent: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    return this.#done(this.logs.lendMcp(await this.logs.current(workspace), mcp, lent));
  }

  async lendModelKey(workspace: string, key: LentModelKey | { id: string }, lent: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    return this.#done(this.logs.lendModelKey(await this.logs.current(workspace), key, lent));
  }

  async offerBundle(workspace: string, bundle: OfferedBundle | { kind: BundleKind; name: string }, offered = true): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    return this.#done(this.logs.offerBundle(await this.logs.current(workspace), bundle, offered));
  }

  async shareHost(workspace: string, device: string, shared: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    return this.#done(this.logs.shareHost(await this.logs.current(workspace), device, shared));
  }

  async sessions(workspace: string, options: { timeoutMs?: number } = {}): Promise<HostSessions[]> {
    const { person } = await this.logs.me();
    const followed = await this.logs.current(workspace);
    return Promise.all((await this.hosts(followed)).map(async (host): Promise<HostSessions> => {
      const none = { host, sessions: [], creates: false, models: [] };
      if (!host.address) return { ...none, state: "unaddressed" };
      try {
        const listed = await listSessions(this.endpoint, person, host.address, followed, { timeoutMs: options.timeoutMs ?? LIST_TIMEOUT });
        const creates = listed.creates && takesSessions(host);
        return { host, state: "listed", workspace: listed.workspace, sessions: listed.sessions, creates, models: creates ? listed.models : [] };
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
        return { ...none, state: error.status === 502 || error.status === 504 ? "unreachable" : "refused", error: { status: error.status, message: error.message } };
      }
    }));
  }

  async start(host: MeshAddress, start: { workspace: string; title: string; model: { provider: string; modelId: string }; session?: string; onHost?: true; directory?: string; name?: true; fork?: { session: string; entry: string };
    from?: MeshParcelSource; repositories?: { id: string; ref?: string }[]; agent?: NamedAgent },
    options: { timeoutMs?: number } = {}): Promise<MeshSessionSummary> {
    const { person } = await this.logs.me();
    return startSession(this.endpoint, person, host, {
      workspace: await this.logs.current(start.workspace), session: start.session ?? newSessionId(), title: start.title, model: start.model,
      ...(start.onHost ? { onHost: true as const } : {}), ...(start.onHost && start.directory ? { directory: start.directory } : {}), ...(start.name ? { name: true as const } : {}), ...(start.fork ? { fork: start.fork } : {}),
      ...(start.from ? { from: start.from } : {}), ...(start.repositories?.length ? { repositories: start.repositories } : {}), ...(start.agent ? { agent: start.agent } : {}),
    }, options);
  }

  async act(host: MeshAddress, session: string, action: MeshSessionAction, body?: unknown, options: { timeoutMs?: number } = {}): Promise<{ status: number; body: unknown }> {
    return askSession(this.endpoint, (await this.logs.me()).person, host, session, action, body, options);
  }

  async watch(host: MeshAddress, watch: SessionWatch, frame: (frame: WatchedFrame) => void | Promise<void>, options: { timeoutMs?: number; idleMs?: number; signal?: AbortSignal } = {}): Promise<MeshEnd> {
    return watchSession(this.endpoint, (await this.logs.me()).person, host, watch, frame, options);
  }

  async view(host: MeshAddress, session: string, shown: (followed: FollowedView) => void,
    options: { from?: FollowedView; brief?: boolean; timeoutMs?: number; idleMs?: number; signal?: AbortSignal } = {}): Promise<MeshEnd> {
    const { person } = await this.logs.me();
    let held = options.from;
    for (let restarts = 0; ; restarts++) {
      const lost = new AbortController();
      const stop = () => lost.abort();
      options.signal?.addEventListener("abort", stop, { once: true });
      if (options.signal?.aborted) stop();
      let stale = false;
      const restart = () => {
        stale = true;
        lost.abort();
      };
      try {
        const end = await watchSession(this.endpoint, person, host, { session, ...(held ? { since: held.revision } : {}), ...(options.brief ? { brief: true as const } : {}) }, frame => {
          if (stale || frame.type === "ping") return;
          if (frame.type === "view") {
            if (!isPatchableView(frame.view)) throw new MeshError(502, "The peer's answer wasn't understood");
            held = { view: frame.view, revision: frame.revision };
            shown(held);
            return;
          }
          const patch = frame.patch;
          if (!held || !isViewPatch(patch) || patch.base !== held.revision) return restart();
          if (patch.base === patch.revision) return;
          try { held = { view: applyViewPatch(held.view, patch), revision: patch.revision }; } catch { return restart(); }
          shown(held);
        }, { signal: lost.signal, ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}), ...(options.idleMs !== undefined ? { idleMs: options.idleMs } : {}) });
        const lapsed = end.status === 401 && !stale && restarts + 1 < FOLLOW_RESTARTS;
        if ((!stale && !lapsed) || options.signal?.aborted) return end;
        if (restarts + 1 >= FOLLOW_RESTARTS) throw new MeshError(502, "The host's changes didn't fit the view this device holds");
        if (stale) held = undefined;
      } finally {
        options.signal?.removeEventListener("abort", stop);
      }
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#relays.stop();
    for (const timer of this.#timers) clearTimeout(timer);
    clearTimeout(this.#soonest);
    this.logs.close();
    await this.endpoint.close();
    await this.#syncing?.catch(() => {});
    this.#listeners.clear();
  }
}
