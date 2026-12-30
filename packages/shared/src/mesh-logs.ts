import { settingKey, settingValue, type Json } from "./log-rules.js";
import {
  decodeMeshCode, encodeMeshCode, encodeNetworkLink, invitedRoles, JOIN_REQUESTS, logDigest, meshLimits, networkLinkLimits, parseJoinRequest, parseMeshAddress,
  type JoinAskState, type JoinRequest, type LogSummary, type MeshAddress, type MeshCode, type MeshLogRequest, type MeshRequest, type MeshResponse, type NetworkLink,
} from "./mesh.js";
import { MeshError, type MeshAsked, type MeshEndpoint, type MeshReport } from "./mesh-endpoint.js";
import { newRecoveryCode, randomToken, recoverySigner, sha256, type DeviceSigner, type MeshKeys } from "./mesh-keys.js";
import { backupLimits, groupedRecoveryCode, keepBackup, type BackupLog, type KeptBackup, type PersonBackup } from "./mesh-backup.js";
import { HOST_TOKEN, newHostToken, TOKEN_PROOF, tokenProof } from "./mesh-nearby.js";
import { steadyAddresses } from "./mesh-network.js";
import {
  changedWords, descriptionDecision, deviceDescriptionKey, hostDescription, hostDescriptionKey, hostDescriptionLimit, ownersWords, plainDescription, validDescription, type HostDescription,
} from "./host-descriptions.js";
import { MeshPreferences } from "./mesh-preferences.js";
import { logLimits, OPERATION_ID } from "./mesh-log.js";
import { RefusedOperation, type LogStore } from "./mesh-log-store.js";
import type { MeshKeep } from "./mesh-storage.js";
import { deviceNameKey, USER_RULES, userLogLimits, validDeviceName, type DeviceKind, type DeviceListing, type FullDeviceKind, type UserDevice, type UserLogState } from "./user-log.js";
import { base64url, canonicalJson, fromBase64url } from "./identity.js";
import { credentialOfferName, hostOffer, hostOfferName, lentCredentialValue, managesOffers, offeredCredential, type LentCredential, extensionOfferName, extensionOfferValue, starterExtensionOffers, workspaceExtensions, type OfferedExtension,
  bundleOfferName, bundleOfferValue, bundleOffers, offeredBundle, type OfferedBundle, mcpNoRoom, mcpOfferName, mcpOfferValue, offeredMcp, type LentMcp,
  offeredSource, sourceOfferName, sourceOfferValue, sourceOffers, type LentSource, modelKeyOfferName, modelKeyOfferValue, offeredModelKey, type LentModelKey,
} from "./mesh-offers.js";
import { sourceLimits } from "./sources.js";
import { bundleLimits, type BundleKind } from "./mesh-bundles.js";
import { extensionLimits, parseWorkspaceExtension } from "./host-extensions.js";
import { pikiExtensions } from "./piki-extensions.js";
import { importedExtensionOffers, importedSettings } from "./mesh-import.js";
import { copiedSettings } from "./mesh-exports.js";
import {
  meshRepositoryValue, meshWorkspaceLimits, NETWORK_SETTING, networkSettingValue, parseMeshRepository, repositorySettingKey, sameRepository, workspaceRepositories, type MeshRepository,
  sessionSettingChange, sessionSettingKey, type SessionSettingName, type SessionSettings,
} from "./mesh-workspace.js";
import { parseNetworkPolicy, type NetworkPolicy } from "./network.js";
import { mayChangePeer, PEER_OFF, peerSettingKey, peerTurnedOff, peerValue, type PeerState } from "./mesh-peers.js";
import { heldOn, workspaceKey, workspaceKeys, type WorkspaceKey } from "./mesh-holders.js";
import { successorFounding, WORKSPACE_RULES, type MemberRole, type OfferAnswer, type WorkspaceLogState, type WorkspaceOffer } from "./workspace-log.js";
import type { WorkspaceRole } from "./types.js";

const PERSON_FILE = "person.json";
const FOLLOW_FILE = "follow.json";
const ENROLLER_FILE = "enroller.json";
const HOST_TOKEN_FILE = "host-token.json";
const NAME_FILE = "name.json";
const ADOPT_TIMEOUT = 90_000;
const TOKEN_MINUTES = 15;
const OFFER_MINUTES = 15;
const BROWSER_DAYS = 7;
const ANNOUNCE_TIMEOUT = 8_000;
const PULL_TIMEOUT = 30_000;
const JOIN_TIMEOUT = 60_000;
const SYNC_PEERS = 8;
const ATTENDED_LOGS = 1024;
const KEPT_RETRY_MS = 200;
const INTRODUCE_MS = 20_000;
const INTRODUCE_RETRY_MS = 500;
const ACCEPTED_WAIT_MS = 5_000;
const EXPIRY_STAGGER_MS = 3600 * 1000;
const ANSWER_BUDGET = Math.floor(meshLimits.answerBytes * 0.8);
const NAME = /^[^\x00-\x1f\x7f]{1,100}$/;
const REQUEST_DAYS = 7;
const ASK_TIMEOUT = 15_000;
const ASKER_OPERATIONS = 1024;
const ASKER_PULLS = 16;
const ASKER_PULL_MS = 10 * 60_000;
const CLOSED = "This workspace takes no requests to join here: an owner or admin turns them on, and its link names their hosts";

export const JOIN_REQUESTS_SETTING = "join.requests";
export const SHARED_DEVICE = "Anyone can list a key in their own log, but only the key itself signs in a log it is in. The member who listed a key that isn't theirs removes it from their devices, or an owner or admin removes that member from the workspace";

export function sharedDevice(listed: readonly (DeviceListing & { name?: string })[]): string {
  const who = listed.map(item => `${item.name ? `${item.name.slice(0, 40)} (person ${item.person})` : `person ${item.person}`}, ${item.signed ? "where it has signed" : "where it hasn't"}`);
  return `More than one member's log lists that device, and the key has signed in ${listed.some(item => item.signed) ? "more than one of them" : "none of them"}, so it is taken as nobody's: ${who.join("; ")}. ${SHARED_DEVICE}`;
}

const requestsFile = (workspace: string): string => `join-requests/${workspace}.json`;

type KeptRequest = JoinRequest & { refused?: true; pulled?: true };

export interface WaitingRequest extends JoinRequest {
  hosts: string[];
}

export interface AskedToJoin {
  state: JoinAskState;
  workspace: string;
  role?: WorkspaceRole;
  host: string;
}

export interface Offer {
  kind: "enrol" | "join";
  expiresAt: string;
  token?: boolean;
  browser?: boolean;
  workspace?: string;
  role?: (typeof invitedRoles)[number];
}

export interface Member {
  person: string;
  role: WorkspaceRole;
  name?: string;
  unconfirmed?: WorkspaceRole;
  devices: number;
  you: boolean;
}

export interface Announced { peers: number; reached: number }

export interface DescribedHost {
  device: string;
  name: string;
  person: string;
  owner?: string;
  description: HostDescription;
}

export type DescriptionAnswer = { accept: string } | { text: string } | null;

function describedAs(text: string): string {
  const plain = plainDescription(text);
  if (!validDescription(plain)) throw new MeshError(400, `A host's description is 1 to ${hostDescriptionLimit} characters`);
  return plain;
}

export interface Restored { person: string; workspaces: string[]; skipped: string[]; told: Announced }

const BROWSER_RESTORES = "A browser is enrolled by a code from one of its person's devices, not from a backup";

export type MeshAsker = Pick<MeshAsked, "connection" | "proven">;

interface Pulled {
  changed: Set<string>;
  differing: Set<string>;
  missing: Set<string>;
  most?: number;
  followed?: Set<string>;
}

const listing = (device: string, browser: boolean): string => `${browser ? "browser" : "device"} ${device}`;

export interface KeptWorkspace {
  id: string;
  name: string;
  role?: WorkspaceRole;
  members: number;
  continues?: string;
  continued?: string;
  choose?: string[];
}

export interface MeshLogsOptions {
  kind: DeviceKind;
  name: string;
  keys?: MeshKeys;
  report?: MeshReport;
  pulled?: () => void;
  now?: () => number;
}

export const recoveryFile = (person: string): string => `recovery-${person}.txt`;

function shuffled<T>(items: readonly T[]): T[] {
  return items.map(item => ({ item, key: Math.random() })).sort((left, right) => left.key - right.key).map(entry => entry.item);
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, index * size + size));
}

async function offerFile(secret: string): Promise<string> {
  return `offers/${base64url(await sha256(secret))}.json`;
}

export class MeshLogs {
  readonly #report: MeshReport;
  readonly #now: () => number;
  readonly #self: string;
  readonly #readers = new Map<string, {
    version: number;
    devices: Map<string, { full: boolean; until: string[] }>;
    off: Set<string>;
    views: Map<string, { summary: LogSummary; ids: string[]; only: Set<string> }>;
  }>();
  readonly #user = (person: string): Promise<UserLogState | undefined> => this.store.user(person);
  readonly #attending = new Map<string, { device: string; logs: Set<string> }>();
  readonly #requesting = new Map<string, Promise<void>>();
  readonly #askerPulls = new Map<string, number[]>();
  #person?: string;
  #pulling: Promise<unknown> = Promise.resolve();
  #closed = false;

  readonly preferences: MeshPreferences;

  constructor(readonly keep: MeshKeep, readonly store: LogStore, private readonly signer: DeviceSigner, private readonly endpoint: MeshEndpoint | undefined,
    private readonly options: MeshLogsOptions) {
    this.#report = options.report ?? (() => {});
    this.#now = options.now ?? Date.now;
    this.preferences = new MeshPreferences(keep, this.#now);
    this.#self = options.kind === "host" ? "host" : "device";
  }

  get device(): string { return this.signer.device; }

  get kind(): DeviceKind { return this.options.kind; }

  get reachable(): boolean { return this.endpoint !== undefined; }

  address(): MeshAddress { return this.#reach().address(); }

  ping(address: MeshAddress, timeoutMs: number): ReturnType<MeshEndpoint["ping"]> { return this.#reach().ping(address, { timeoutMs }); }

  #reach(): MeshEndpoint {
    if (!this.endpoint) throw new MeshError(503, `This needs the ${this.#self}'s endpoint, which isn't open`);
    return this.endpoint;
  }

  #missing(): MeshError {
    return new MeshError(500, this.options.kind === "host" ? "This host's own log is missing from its state directory" : "This device's own log is missing from what it keeps");
  }

  #full(refusal: string): FullDeviceKind {
    if (this.options.kind === "browser") throw new MeshError(400, refusal);
    return this.options.kind;
  }

  savedPerson(): Promise<string | undefined> { return this.#savedPerson(); }

  close(): void { this.#closed = true; }

  async #savedPerson(): Promise<string | undefined> {
    try {
      const value = JSON.parse(await this.keep.read(PERSON_FILE) ?? "null") as { version?: unknown; log?: unknown } | null;
      return value?.version === 1 && typeof value.log === "string" && OPERATION_ID.test(value.log) ? value.log : undefined;
    } catch {
      return undefined;
    }
  }

  async known(): Promise<string | undefined> {
    const saved = await this.#savedPerson();
    if (!saved) return undefined;
    if (!await this.store.user(saved)) throw this.#missing();
    return this.#person = saved;
  }

  async found(): Promise<string> {
    const kind = this.#full("A browser founds no person: one of its person's devices enrols it, by a code");
    const code = newRecoveryCode();
    const recovery = await recoverySigner(code, this.options.keys);
    const founding = await this.store.sign(this.signer, "user", {}, {
      type: "found", kind: "user", rules: USER_RULES, nonce: randomToken(18),
      device: { kind, name: this.#deviceName() }, recovery: recovery.device,
    });
    await this.keep.create(recoveryFile(founding.id), `${code}\n`);
    if (await this.keep.create(PERSON_FILE, JSON.stringify({ version: 1, log: founding.id }))) return this.#person = founding.id;
    await this.keep.remove(recoveryFile(founding.id));
    await this.store.forget(founding.id);
    const winner = await this.#savedPerson();
    if (!winner) throw new MeshError(500, `This ${this.#self}'s person couldn't be recorded`);
    return this.#person = winner;
  }

  async person(): Promise<string> {
    return await this.known() ?? this.found();
  }

  async savedRecovery(person?: string): Promise<string | undefined> {
    const whose = person ?? await this.#savedPerson();
    const code = whose === undefined ? undefined : await this.keep.read(recoveryFile(whose));
    return code?.trim() || undefined;
  }

  async forgetRecovery(person?: string): Promise<boolean> {
    const whose = person ?? await this.#savedPerson();
    return whose !== undefined && this.keep.remove(recoveryFile(whose));
  }

  #deviceName(): string {
    const name = this.options.name.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, userLogLimits.name);
    return name || (this.options.kind === "host" ? "Host" : this.options.kind === "app" ? "App" : "Browser");
  }

  async #mine(): Promise<string> {
    if (this.options.kind === "host") return this.person();
    const known = await this.known();
    if (!known) throw new MeshError(409, "This device is nobody's yet: enrol it with a code from one of your devices");
    return known;
  }

  async me(): Promise<{ person: string; state: UserLogState; log: string }> {
    const person = this.#person ?? await this.#mine();
    const state = await this.store.user(person);
    if (!state) throw this.#missing();
    return { person, state, log: state.log };
  }

  async #peopleLogs(workspace: string): Promise<string[]> {
    const logs: string[] = [];
    for (const person of await this.people(workspace)) logs.push(...await this.#chainLogs(person));
    return [...new Set(logs)];
  }

  async #chainLogs(person: string): Promise<string[]> {
    const chain = await this.store.chain(person).catch(() => undefined);
    return chain ? [...chain.logs, ...chain.missing ?? [], ...chain.contested ?? [], ...chain.unknown ?? []] : [person];
  }

  async #accept(person: string, address?: MeshAddress): Promise<{ log: string; id: string } | undefined> {
    const state = await this.store.user(person);
    if (!state?.awaiting?.some(device => device.key === this.device)) return undefined;
    const at = address ?? this.endpoint?.address();
    const reached = this.options.kind === "host" && at ? this.#reached(at) : {};
    const entry = await this.#signed(() => this.store.sign(this.signer, "user", { log: state.log }, Object.keys(reached).length ? { type: "address", ...reached } : { type: "accept" }));
    void this.announce([...new Set([person, state.log])]);
    return { log: state.log, id: entry.id };
  }

  async #heldBy(at: MeshAddress, log: string, id: string): Promise<boolean> {
    const deadline = Date.now() + ACCEPTED_WAIT_MS;
    for (;;) {
      if (await this.#holds(at, log, id)) return true;
      if (this.#closed || Date.now() >= deadline) return false;
      await new Promise(resolve => { setTimeout(resolve, INTRODUCE_RETRY_MS); });
    }
  }

  #reached(address: MeshAddress): { relay?: string; direct?: string[] } {
    const steady = steadyAddresses(address.direct ?? []);
    return address.relay ? { relay: address.relay, ...(steady.length ? { direct: steady } : {}) } : address.direct?.length ? { direct: [...address.direct].sort() } : {};
  }

  async #workspace(log: string): Promise<WorkspaceLogState> {
    const state = await this.store.workspace(log);
    if (!state) throw new MeshError(404, `This ${this.#self} doesn't keep that workspace`);
    return state;
  }

  async people(log: string, state?: WorkspaceLogState): Promise<string[]> {
    const current = state ?? await this.store.workspace(log);
    if (!current) return [];
    return [...new Set([...Object.keys(current.roles), ...Object.keys(current.grants), ...await this.store.actors(log)])].sort();
  }

  async #readersOf(log: string): Promise<{ version: number; devices: Map<string, { full: boolean; until: string[] }>; off: Set<string>; views: Map<string, { summary: LogSummary; ids: string[]; only: Set<string> }> }> {
    let cached = this.#readers.get(log);
    if (cached?.version !== this.store.version) {
      const devices = new Map<string, { full: boolean; until: string[] }>();
      const off = new Set<string>();
      const state = await this.store.workspace(log);
      const keys = state ? await workspaceKeys(state, this.#user) : new Map<string, WorkspaceKey>();
      for (const person of state ? new Set([...Object.keys(state.roles), ...Object.keys(state.grants)]) : []) {
        for (const device of (await this.store.user(person))?.devices ?? []) {
          const held = keys.get(device.key);
          if (held ? held.off : peerTurnedOff(state!, person, device.key)) {
            off.add(device.key);
            continue;
          }
          const listed = listing(device.key, device.kind === "browser");
          const reader = devices.get(listed) ?? { full: false, until: [] };
          if (state!.roles[person]) reader.full = true; else if (state!.grants[person]) reader.until.push(state!.grants[person]!);
          devices.set(listed, reader);
        }
      }
      for (const key of off) {
        devices.delete(listing(key, false));
        devices.delete(listing(key, true));
      }
      cached = { version: this.store.version, devices, off, views: new Map() };
      this.#readers.set(log, cached);
    }
    return cached;
  }

  async #reader(log: string, peer: string, proven: boolean): Promise<{ full: boolean; until: string[] } | undefined> {
    return (await this.#readersOf(log)).devices.get(listing(peer, proven));
  }

  async #turnedOff(log: string, peer: string): Promise<boolean> {
    return await this.store.kind(log) === "workspace" && (await this.#readersOf(log)).off.has(peer);
  }

  async #own(peer: string, proven: boolean): Promise<boolean> {
    const person = this.#person ?? await this.#savedPerson();
    const state = person === undefined ? undefined : await this.store.user(person).catch(() => undefined);
    return state?.devices.some(device => device.key === peer && (device.kind === "browser") === proven) ?? false;
  }

  #attend(connection: string, device: string, logs: readonly string[]): void {
    if (!logs.length) return;
    let attending = this.#attending.get(connection);
    if (attending?.device !== device) {
      attending = { device, logs: new Set() };
      this.#attending.set(connection, attending);
    }
    for (const log of logs) if (attending.logs.size < ATTENDED_LOGS) attending.logs.add(log);
  }

  #attendants(logs: readonly string[], but?: string): MeshAddress[] {
    if (!this.endpoint || this.#closed || !this.#attending.size) return [];
    const open = new Map(this.endpoint.connected().map(item => [item.connection, item.device]));
    const found: MeshAddress[] = [];
    for (const [connection, attending] of this.#attending) {
      if (open.get(connection) !== attending.device) this.#attending.delete(connection);
      else if (connection !== but && logs.some(log => attending.logs.has(log))) found.push({ device: connection });
    }
    return found;
  }

  async #view(log: string, peer: string, proven: boolean): Promise<{ summary: LogSummary; ids: string[]; only?: Set<string> } | undefined> {
    const summary = await this.store.summary(log);
    if (!summary) return undefined;
    if (summary.kind === "user") return { summary, ids: await this.store.ids(log) };
    const reader = await this.#reader(log, peer, proven);
    if (!reader) return undefined;
    if (reader.full) return { summary, ids: await this.store.ids(log) };
    const views = this.#readers.get(log)!.views;
    const key = [...reader.until].sort().join(",");
    let view = views.get(key);
    if (!view) {
      const only = await this.store.ancestry(log, reader.until);
      const ids = [...only].sort();
      view = { summary: { kind: summary.kind, count: Math.max(1, ids.length), digest: await logDigest(ids) }, ids, only };
      views.set(key, view);
    }
    return view;
  }

  async answer(request: MeshLogRequest, peer: string, asker?: MeshAsker): Promise<MeshResponse> {
    const proven = asker?.proven() ?? false;
    const connection = asker?.connection ?? peer;
    if (request.type === "logs") {
      const summaries: Record<string, LogSummary> = {};
      for (const log of request.logs) {
        const view = await this.#view(log, peer, proven);
        if (view?.ids.length) summaries[log] = view.summary;
      }
      if (asker) this.#attend(connection, peer, Object.keys(summaries));
      return { type: "logs", summaries };
    }
    if (request.type === "log-ids") {
      const view = await this.#view(request.log, peer, proven);
      if (!view) throw new MeshError(404, `This ${this.#self} doesn't keep that log for you`);
      const from = request.after === undefined ? 0 : view.ids.findIndex(id => id > request.after!);
      const page = from < 0 ? [] : view.ids.slice(from, from + meshLimits.logIds);
      return { type: "log-ids", ids: page, more: from >= 0 && from + page.length < view.ids.length };
    }
    if (request.type === "log-ops") {
      const view = await this.#view(request.log, peer, proven);
      if (!view) throw new MeshError(404, `This ${this.#self} doesn't keep that log for you`);
      const entries: unknown[] = [];
      let size = 0;
      for (const entry of await this.store.entries(request.log, request.ids.filter(id => !view.only || view.only.has(id)))) {
        size += JSON.stringify(entry).length * 2;
        if (entries.length && size > ANSWER_BUDGET) break;
        entries.push(entry);
      }
      return { type: "log-ops", entries };
    }
    if (request.type === "log-changed") {
      if (request.address.device !== connection) throw new MeshError(400, "That address isn't the asking device's own");
      const from: MeshAddress = proven ? { device: connection } : request.address;
      const own = await this.#own(peer, proven);
      const wanted: string[] = [];
      let awaited: Set<string> | undefined;
      for (const log of request.logs) {
        const kept = own || await this.store.kind(log) !== undefined || (awaited ??= await this.#awaited()).has(log);
        if (kept && !await this.#turnedOff(log, peer)) wanted.push(log);
      }
      if (wanted.length) {
        const attend = async () => {
          if (asker) for (const log of wanted) if ((await this.#view(log, peer, proven))?.ids.length) this.#attend(connection, peer, [log]);
        };
        void this.pull(from, wanted).then(() => own ? this.#pullPeople(from, wanted) : undefined).then(attend).then(() => this.#fetchSuccessors([from])).then(() => this.confirm())
          .catch(error => this.#report("Pulling a changed log failed", error)).then(() => this.options.pulled?.());
      }
      return { type: "ok" };
    }
    if (request.type === "kept") {
      const own = await this.#own(peer, proven);
      const kept: string[] = [];
      for (const log of await this.store.logs()) {
        if (log.kind === "workspace" && kept.length < meshLimits.logs && (own || await this.#reader(log.id, peer, proven))) kept.push(log.id);
      }
      if (!own && !kept.length) throw new MeshError(403, `Only a person's own devices, and the devices of its workspaces' members, are told which workspaces a ${this.#self} keeps`);
      return { type: "kept", logs: kept };
    }
    if (request.type === "enrol") return this.#enrol(request, peer, proven);
    if (request.type === "adopt") return this.#adopted(request, peer, proven);
    if (request.type === "host-token") return this.#tokenAnswer(request.proof, peer, proven);
    if (request.type === "join-ask") return this.#asked(request, peer, proven ? { device: connection } : request.address, connection, proven);
    if (request.type === "join-asks" || request.type === "join-refuse") return this.#requests(request, peer, proven);
    return this.#admit(request, peer, proven ? { device: connection } : request.address, connection, proven);
  }

  async #awaited(): Promise<Set<string>> {
    const found = new Set<string>();
    for (const log of await this.store.logs()) {
      if (log.kind === "user") for (const successor of (await this.store.chain(log.id).catch(() => undefined))?.missing ?? []) found.add(successor);
    }
    return found;
  }

  async #pullPeople(from: MeshAddress, logs: readonly string[]): Promise<void> {
    for (const log of logs) if (await this.store.kind(log) === "workspace") await this.pull(from, await this.#peopleLogs(log)).catch(() => 0);
  }

  async #offer(offer: Offer): Promise<string> {
    const secret = randomToken(24);
    await this.keep.create(await offerFile(secret), JSON.stringify({ version: 1, ...offer }));
    return secret;
  }

  async offered(secret: string): Promise<boolean> {
    return await this.keep.read(await offerFile(secret)).catch(() => undefined) !== undefined;
  }

  async #savedToken(): Promise<{ token?: string; expiresAt?: string; off?: true; expired?: true } | undefined> {
    if (this.options.kind !== "host") return undefined;
    try {
      const value = JSON.parse(await this.keep.read(HOST_TOKEN_FILE) ?? "null") as { version?: unknown; token?: unknown; off?: unknown; expiresAt?: unknown } | null;
      if (value?.version !== 1) return undefined;
      if (value.off === true) return { off: true };
      if (typeof value.token !== "string" || !HOST_TOKEN.test(value.token)) return undefined;
      if (value.expiresAt === undefined) return { token: value.token };
      if (typeof value.expiresAt !== "string" || !(Date.parse(value.expiresAt) > this.#now())) return { expired: true };
      return { token: value.token, expiresAt: value.expiresAt };
    } catch {
      return undefined;
    }
  }

  #tokenFile(keep: boolean): string {
    const now = this.#now();
    return JSON.stringify({ version: 1, token: newHostToken(), createdAt: new Date(now).toISOString(), ...(keep ? {} : { expiresAt: new Date(now + TOKEN_MINUTES * 60_000).toISOString() }) });
  }

  async hostTokenInfo(make = false): Promise<{ token: string; expiresAt?: string } | undefined> {
    if (this.options.kind !== "host") throw new MeshError(400, "Only a host has a token");
    const saved = await this.#savedToken();
    if (saved?.token || saved?.off || !make) return saved?.token ? { token: saved.token, ...(saved.expiresAt ? { expiresAt: saved.expiresAt } : {}) } : undefined;
    if (saved?.expired) await this.keep.write(HOST_TOKEN_FILE, this.#tokenFile(false));
    else await this.keep.create(HOST_TOKEN_FILE, this.#tokenFile(false));
    const made = await this.#savedToken();
    return made?.token ? { token: made.token, ...(made.expiresAt ? { expiresAt: made.expiresAt } : {}) } : undefined;
  }

  async hostToken(make = false): Promise<string | undefined> {
    return (await this.hostTokenInfo(make))?.token;
  }

  async takesToken(): Promise<boolean> {
    return this.options.kind === "host" && (await this.#savedToken())?.off !== true;
  }

  async setHostToken(change: "new" | "off", options: { keep?: boolean } = {}): Promise<string | undefined> {
    if (this.options.kind !== "host") throw new MeshError(400, "Only a host has a token");
    await this.keep.write(HOST_TOKEN_FILE, change === "off" ? JSON.stringify({ version: 1, off: true, at: new Date(this.#now()).toISOString() }) : this.#tokenFile(options.keep === true));
    return (await this.#savedToken())?.token;
  }

  async hostTokenCode(token: string): Promise<string> {
    const { person } = await this.me();
    return encodeMeshCode({ kind: "enrol", address: this.#reach().address(), secret: token, person });
  }

  async #tokenIs(secret: string, peer: string): Promise<{ token: string; expiresAt?: string } | undefined> {
    if (!HOST_TOKEN.test(secret) && !TOKEN_PROOF.test(secret)) return undefined;
    const saved = await this.#savedToken();
    const token = saved?.token;
    if (token === undefined) return undefined;
    const expected = HOST_TOKEN.test(secret) ? token : await tokenProof(token, this.device, peer, "asker");
    return base64url(await sha256(expected)) === base64url(await sha256(secret)) ? { token, ...(saved?.expiresAt === undefined ? {} : { expiresAt: saved.expiresAt }) } : undefined;
  }

  async #tokenAnswer(proof: string, peer: string, proven: boolean): Promise<MeshResponse> {
    if (this.options.kind !== "host") throw new MeshError(404, `A ${this.#self} has no token: only a host has one`);
    if (proven) throw new MeshError(403, "A host's token is for a host or an app, not a browser");
    const token = (await this.#savedToken())?.token;
    if (!TOKEN_PROOF.test(proof) || token === undefined || !await this.#tokenIs(proof, peer)) throw new MeshError(403, "That isn't this host's token, or its token was turned off");
    return { type: "host-token", proof: await tokenProof(token, this.device, peer, "host") };
  }

  async tokenAt(address: MeshAddress, token: string): Promise<string> {
    const proof = await tokenProof(token, address.device, this.device, "asker");
    const answer = await this.#reach().ask(address, { type: "host-token", proof }, "host-token", { timeoutMs: ANNOUNCE_TIMEOUT });
    if (answer.proof !== await tokenProof(token, address.device, this.device, "host")) {
      throw new MeshError(502, "That host doesn't know this token: it isn't the host the token is from, whatever name it gave");
    }
    return proof;
  }

  async #take(secret: string, kind: Offer["kind"], peer: string): Promise<Offer> {
    const matched = kind === "enrol" ? await this.#tokenIs(secret, peer) : undefined;
    if (matched) {
      if (matched.expiresAt !== undefined && !await this.keep.remove(HOST_TOKEN_FILE).catch(() => false)) {
        throw new MeshError(403, "That token was used already: a host's token enrols one device. Run pikibun mesh token on the host for another");
      }
      return { kind, expiresAt: new Date(this.#now() + 60_000).toISOString(), token: true };
    }
    const name = await offerFile(secret);
    const refused = new MeshError(403, "That code isn't valid here, was used already, or is too old. Ask for a new one");
    let offer: (Offer & { version?: unknown }) | null;
    try { offer = JSON.parse(await this.keep.read(name) ?? "null") as (Offer & { version?: unknown }) | null; } catch { throw refused; }
    if (offer?.version !== 1 || offer.kind !== kind || typeof offer.expiresAt !== "string") throw refused;
    if (!await this.keep.remove(name).catch(() => false)) throw refused;
    if (!(Date.parse(offer.expiresAt) > this.#now())) throw refused;
    return offer;
  }

  async #enrol(request: Extract<MeshRequest, { type: "enrol" }>, peer: string, proven: boolean): Promise<MeshResponse> {
    if ((request.kind === "browser") !== proven) {
      throw new MeshError(403, proven ? "A connection that proved a browser's key enrols that browser, and nothing else" : "A browser is enrolled on a connection that proved its key, which this one didn't");
    }
    const offer = await this.#take(request.secret, "enrol", peer);
    if (offer.token && proven) throw new MeshError(403, "A host's token enrols a host or an app, not a browser. Ask one of your devices for a code that enrols a browser");
    if ((offer.browser === true) !== proven) {
      throw new MeshError(403, proven ? "That code enrols a host or an app, not a browser. Ask for one that enrols a browser: in the app, You → Devices → Enrol a browser; on a host, pikibun mesh enrol --browser" : "That code enrols a browser, and nothing else. Ask for one that enrols a host or an app");
    }
    const { person, log } = await this.me();
    const until = request.kind === "browser" ? { until: new Date(this.#now() + BROWSER_DAYS * 24 * 3600 * 1000).toISOString() } : {};
    await this.#signed(() => this.store.sign(this.signer, "user", { log }, { type: "enrol", device: peer, kind: request.kind, name: request.name, ...until }));
    void this.announce([...new Set([person, log])]);
    return { type: "enrolled", person };
  }

  async #admit(request: Extract<MeshRequest, { type: "join" }>, peer: string, from: MeshAddress, connection: string, proven: boolean): Promise<MeshResponse> {
    if (request.address.device !== connection) throw new MeshError(400, "That address isn't the asking device's own");
    const offer = await this.#take(request.secret, "join", peer);
    const { person } = await this.me();
    await this.pull(from, [request.person]);
    const joining = await this.store.user(request.person);
    if (!joining?.devices.some(device => device.key === peer && (device.kind === "browser") === proven)) throw new MeshError(403, "The asking device isn't one of that person's");
    const workspace = offer.workspace!;
    const role = offer.role!;
    if (!(await this.#workspace(workspace)).roles[request.person]) {
      await this.#signed(() => this.store.sign(this.signer, "workspace", { log: workspace, actor: person }, { type: "role", member: request.person, role }));
    }
    void this.announce([workspace]);
    return { type: "joined", workspace, role };
  }

  async #savedRequests(workspace: string): Promise<{ kept: KeptRequest[]; expired: KeptRequest[] }> {
    let saved: { version?: unknown; requests?: unknown } | null;
    try { saved = JSON.parse(await this.keep.read(requestsFile(workspace)) ?? "null") as { version?: unknown; requests?: unknown } | null; } catch { saved = null; }
    if (saved?.version !== 1 || !Array.isArray(saved.requests)) return { kept: [], expired: [] };
    const oldest = this.#now() - REQUEST_DAYS * 24 * 3600 * 1000;
    const all = saved.requests.flatMap((item: unknown) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const { refused, pulled, ...rest } = item as Record<string, unknown>;
      const request = parseJoinRequest(rest);
      return request ? [{ ...request, ...(refused === true ? { refused: true as const } : {}), ...(pulled === true ? { pulled: true as const } : {}) }] : [];
    });
    return { kept: all.filter(item => Date.parse(item.at) > oldest).slice(0, JOIN_REQUESTS), expired: all.filter(item => Date.parse(item.at) <= oldest) };
  }

  async #keptRequests(workspace: string): Promise<KeptRequest[]> {
    const { kept, expired } = await this.#savedRequests(workspace);
    if (!expired.length) return kept;
    await this.#keepRequests(workspace, kept);
    for (const item of expired) if (item.pulled) await this.#forgetAsker(item.person);
    return kept;
  }

  async #forgetAsker(person: string): Promise<void> {
    if (person === this.#person || person === await this.#savedPerson().catch(() => undefined)) return;
    for (const log of await this.store.logs()) {
      if (log.kind !== "workspace") continue;
      if ((await this.people(log.id)).includes(person)) return;
      if ((await this.#savedRequests(log.id)).kept.some(item => item.person === person && !item.refused)) return;
    }
    await this.store.forget(person);
  }

  #askerPull(workspace: string): boolean {
    const now = this.#now();
    const recent = (this.#askerPulls.get(workspace) ?? []).filter(at => now - at < ASKER_PULL_MS);
    if (recent.length >= ASKER_PULLS) {
      this.#askerPulls.set(workspace, recent);
      return false;
    }
    this.#askerPulls.set(workspace, [...recent, now]);
    while (this.#askerPulls.size > ATTENDED_LOGS) this.#askerPulls.delete(this.#askerPulls.keys().next().value!);
    return true;
  }

  async #keepRequests(workspace: string, requests: readonly KeptRequest[]): Promise<void> {
    if (requests.length) await this.keep.write(requestsFile(workspace), JSON.stringify({ version: 1, requests }));
    else await this.keep.remove(requestsFile(workspace));
  }

  async #asked(request: Extract<MeshRequest, { type: "join-ask" }>, peer: string, from: MeshAddress, connection: string, proven: boolean): Promise<MeshResponse> {
    if (request.address.device !== connection) throw new MeshError(400, "That address isn't the asking device's own");
    const workspace = request.workspace;
    const state = await this.store.workspace(workspace);
    if (!state) throw new MeshError(404, `This ${this.#self} keeps no such workspace`);
    if (state.successors.length) {
      const current = await this.current(workspace);
      const next = current !== workspace ? current : state.successors.join(" or ");
      throw new MeshError(409, `That workspace continues as ${next}, which its first owner handed it to: ask one of its owners or admins for its new link`);
    }
    if (await this.deviceOff(state, request.person, peer)) throw new MeshError(403, PEER_OFF);
    const { person } = await this.me();
    const mine = state.roles[person];
    const open = (mine === "owner" || mine === "admin") && state.settings[JOIN_REQUESTS_SETTING] === "on";
    const listed = async () => (await this.store.user(request.person))?.devices.some(device => device.key === peer && (device.kind === "browser") === proven) ?? false;
    let pulled = false;
    if (!await listed()) {
      if (!open) throw new MeshError(403, CLOSED);
      const had = await this.store.kind(request.person) !== undefined;
      await this.#serialised(workspace, async () => {
        const kept = (await this.#keptRequests(workspace)).filter(item => !state.roles[item.person]);
        if (!kept.some(item => item.person === request.person) && kept.length >= JOIN_REQUESTS) {
          throw new MeshError(429, "This workspace has as many requests to join waiting as a host keeps: ask again later");
        }
        if (!had && !this.#askerPull(workspace)) throw new MeshError(429, "This host has fetched as many logs of people asking to join this workspace as it does in ten minutes: ask again later");
      });
      try { await this.pull(from, [request.person], { changed: new Set(), differing: new Set(), missing: new Set(), most: ASKER_OPERATIONS }); }
      catch (error) {
        if (!had) await this.#forgetAsker(request.person);
        throw error;
      }
      pulled = !had && await this.store.kind(request.person) !== undefined;
      if (!await listed()) {
        if (pulled) await this.#forgetAsker(request.person);
        throw new MeshError(403, "The asking device isn't one of that person's, or that person's log is longer than a host fetches for a request to join");
      }
    }
    try { return await this.#waitFor(request, state, peer, open, pulled); }
    catch (error) {
      if (pulled) await this.#forgetAsker(request.person);
      throw error;
    }
  }

  async #waitFor(request: Extract<MeshRequest, { type: "join-ask" }>, state: WorkspaceLogState, peer: string, open: boolean, pulled: boolean): Promise<MeshResponse> {
    const workspace = request.workspace;
    const answered = await this.#serialised(workspace, async () => {
      const kept = (await this.#keptRequests(workspace)).filter(item => !state.roles[item.person]);
      const role = state.roles[request.person];
      const existing = kept.find(item => item.person === request.person);
      if (role || existing?.refused) {
        await this.#keepRequests(workspace, kept.filter(item => item.person !== request.person));
        return role ? { state: "admitted" as const, role } : { state: "refused" as const };
      }
      if (existing) return { state: "waiting" as const };
      return undefined;
    });
    if (answered) {
      if (answered.state === "refused" && pulled) await this.#forgetAsker(request.person);
      return { type: "join-asked", workspace, ...answered };
    }
    if (!open) throw new MeshError(403, CLOSED);
    const asking = (await this.store.user(request.person))!;
    const name = typeof asking.settings.name === "string" ? asking.settings.name.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 100) : "";
    await this.#serialised(workspace, async () => {
      const kept = (await this.#keptRequests(workspace)).filter(item => !state.roles[item.person]);
      if (kept.some(item => item.person === request.person)) return;
      if (kept.length >= JOIN_REQUESTS) throw new MeshError(429, "This workspace has as many requests to join waiting as a host keeps: ask again later");
      await this.#keepRequests(workspace, [...kept, { person: request.person, device: peer, at: new Date(this.#now()).toISOString(), ...(name ? { name } : {}), ...(pulled ? { pulled: true as const } : {}) }]);
    });
    return { type: "join-asked", workspace, state: "waiting" };
  }

  async #requests(request: Extract<MeshRequest, { type: "join-asks" | "join-refuse" }>, peer: string, proven: boolean): Promise<MeshResponse> {
    const workspace = await this.current(request.workspace);
    const state = await this.store.workspace(workspace);
    let manager: string | undefined;
    let off = false;
    for (const [member, role] of Object.entries(state?.roles ?? {})) {
      if ((role !== "owner" && role !== "admin") || !(await this.store.user(member))?.devices.some(device => device.key === peer && (device.kind === "browser") === proven)) continue;
      if (await this.deviceOff(state, member, peer)) off = true;
      else manager = member;
    }
    if (off && !manager) throw new MeshError(403, PEER_OFF);
    if (!state || !manager) throw new MeshError(403, "Only the devices of a workspace's owners and admins are told who asked to join it");
    return this.#serialised(workspace, async () => {
      const kept = (await this.#keptRequests(workspace)).filter(item => !state.roles[item.person]);
      if (request.type === "join-refuse") {
        const at = new Date(this.#now()).toISOString();
        await this.#keepRequests(workspace, kept.map(item => item.person === request.person ? { ...item, at, refused: true as const } : item));
        if (kept.some(item => item.person === request.person && item.pulled)) await this.#forgetAsker(request.person);
      } else await this.#keepRequests(workspace, kept);
      const requests: JoinRequest[] = kept.filter(item => !item.refused && (request.type !== "join-refuse" || item.person !== request.person))
        .map(item => ({ person: item.person, device: item.device, at: item.at, ...(item.name ? { name: item.name } : {}) }));
      return { type: "join-asks" as const, workspace, requests };
    });
  }

  #serialised<T>(workspace: string, work: () => Promise<T>): Promise<T> {
    const done = (this.#requesting.get(workspace) ?? Promise.resolve()).then(work, work);
    const settled = done.then(() => {}, () => {});
    this.#requesting.set(workspace, settled);
    void settled.then(() => { if (this.#requesting.get(workspace) === settled) this.#requesting.delete(workspace); });
    return done;
  }

  async #adopted(request: Extract<MeshRequest, { type: "adopt" }>, peer: string, proven: boolean): Promise<MeshResponse> {
    if (this.options.kind !== "host") throw new MeshError(404, `A ${this.#self} isn't added to anyone's devices by a token: only a host is`);
    if (proven) throw new MeshError(403, "A browser adds no host to its person's devices");
    const code = decodeMeshCode(request.code);
    if (code?.kind !== "enrol" || code.address.device !== peer) throw new MeshError(400, "That code isn't one the asking device showed");
    if (!await this.#tokenIs(request.secret, peer)) throw new MeshError(403, "That isn't this host's token, or its token was turned off");
    const { person, state } = await this.me();
    if (person === code.person) {
      this.#settleAdoption(code.address);
      return { type: "enrolled", person };
    }
    if (state.devices.some(device => device.key !== this.device)) {
      throw new MeshError(409, "This host's identity has other devices, which would lose it. Enrol your device as one of that identity's with the host's token instead, or run pikibun mesh join on the host");
    }
    for (const log of await this.store.logs()) {
      if (log.kind !== "workspace") continue;
      const workspace = await this.store.workspace(log.id);
      if (workspace?.roles[person] && (await this.people(log.id, workspace)).some(other => other !== person && workspace.roles[other])) {
        throw new MeshError(409, `This host's identity is in the workspace ${workspace.name} with other people, who would lose it. Run pikibun mesh join on the host if that is meant`);
      }
    }
    const joined = await this.enrolWith(code);
    await this.enrolledBy(code.address);
    await this.keep.remove(HOST_TOKEN_FILE).catch(error => this.#report("Removing this host's token after it joined another identity failed", error));
    this.#settleAdoption(code.address);
    return { type: "enrolled", person: joined };
  }

  #settleAdoption(from: MeshAddress): void {
    void this.syncWith(from).catch(error => { if (!(error instanceof MeshError)) throw error; })
      .then(() => this.introduce(from))
      .catch(error => this.#report("Fetching the workspaces of the identity this host joined failed", error));
  }

  async #signed<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) {
      if (error instanceof RefusedOperation) throw new MeshError(403, error.message);
      throw error;
    }
  }

  pull(from: MeshAddress, logs: readonly string[], pulled: Pulled = { changed: new Set(), differing: new Set(), missing: new Set() }): Promise<number> {
    const work = this.#pulling.then(async () => {
      try { return await this.#pull(from, [...new Set(logs)], 0, pulled); }
      finally { if (pulled.changed.size) void this.#tell(this.#attendants([...pulled.changed], from.device), [...pulled.changed]).catch(() => {}); }
    });
    this.#pulling = work.catch(() => {});
    return work;
  }

  async #pull(from: MeshAddress, logs: string[], depth: number, pulled: Pulled): Promise<number> {
    let added = 0;
    for (const batch of chunks(logs, meshLimits.logs)) {
      if (this.#closed || !batch.length) break;
      const { summaries } = await this.#reach().ask(from, { type: "logs", logs: batch }, "logs", { timeoutMs: PULL_TIMEOUT });
      for (const log of batch) {
        const theirs = summaries[log];
        if (!theirs || (pulled.most !== undefined && (theirs.kind !== "user" || theirs.count > pulled.most))) {
          if (depth === 0) pulled.missing.add(log);
          continue;
        }
        const got = await this.#pullLog(from, log, theirs, depth, pulled);
        added += got;
        if (got) pulled.changed.add(log);
        if (depth === 0 && (await this.store.summary(log))?.digest !== theirs.digest) pulled.differing.add(log);
        if (theirs.kind === "user") added += await this.#follow(from, log, depth, pulled);
      }
    }
    return added;
  }

  async #follow(from: MeshAddress, log: string, depth: number, pulled: Pulled): Promise<number> {
    const followed = pulled.followed ??= new Set();
    followed.add(log);
    const next = (await this.#chainLogs(log)).filter(other => !followed.has(other));
    for (const other of next) followed.add(other);
    return next.length && !this.#closed ? this.#pull(from, next, depth + 1, pulled) : 0;
  }

  async #pullLog(from: MeshAddress, log: string, theirs: LogSummary, depth: number, pulled: Pulled): Promise<number> {
    const mine = await this.store.summary(log);
    if (mine && (mine.kind !== theirs.kind || mine.digest === theirs.digest)) return 0;
    const have = new Set(await this.store.ids(log));
    const wanted: string[] = [];
    const most = Math.min(logLimits.operations, pulled.most ?? logLimits.operations);
    for (let after: string | undefined, pages = 0; pages <= most / meshLimits.logIds + 1; pages++) {
      const page = await this.#reach().ask(from, { type: "log-ids", log, ...(after === undefined ? {} : { after }) }, "log-ids", { timeoutMs: PULL_TIMEOUT });
      for (const id of page.ids) if (!have.has(id)) wanted.push(id);
      after = page.ids.at(-1);
      if (!page.more || after === undefined) break;
    }
    const fetched: unknown[] = [];
    let queue = wanted.slice(0, most);
    while (queue.length) {
      const asked = queue.slice(0, meshLimits.logOperations);
      const { entries } = await this.#reach().ask(from, { type: "log-ops", log, ids: asked }, "log-ops", { timeoutMs: PULL_TIMEOUT });
      const got = new Set(entries.map(entry => (entry as { id?: unknown }).id).filter((id): id is string => typeof id === "string"));
      const left = queue.filter(id => !got.has(id));
      if (left.length === queue.length) break;
      fetched.push(...entries);
      queue = left;
    }
    if (!fetched.length) return 0;
    if (theirs.kind === "workspace" && depth === 0) {
      const actors = new Set<string>();
      for (const entry of fetched) {
        const actor = (entry as { operation?: { actor?: unknown } }).operation?.actor;
        if (typeof actor === "string" && OPERATION_ID.test(actor)) actors.add(actor);
      }
      if (actors.size) await this.#pull(from, [...actors], 1, pulled);
    }
    let admission = await this.store.add(log, theirs.kind, fetched);
    if (admission.people.length && depth === 0) {
      await this.#pull(from, admission.people, 1, pulled);
      admission = await this.store.add(log, theirs.kind, fetched);
    }
    return admission.added.length;
  }

  async peers(logs: readonly string[], people: readonly string[] = []): Promise<MeshAddress[]> {
    const found = new Map<string, MeshAddress>();
    const add = (devices: readonly UserDevice[] | undefined) => {
      for (const device of devices ?? []) if (device.address && device.key !== this.device) found.set(device.key, device.address);
    };
    for (const person of people) add((await this.store.user(person))?.devices);
    for (const log of logs) {
      const kind = await this.store.kind(log);
      if (kind === "user") add((await this.store.user(log))?.devices);
      if (kind !== "workspace") continue;
      const state = await this.store.workspace(log);
      for (const person of Object.keys(state?.roles ?? {})) add((await this.store.user(person))?.devices);
    }
    return [...found.values()];
  }

  async audience(logs: readonly string[], people: readonly string[] = []): Promise<MeshAddress[]> {
    const found = new Map((await this.peers(logs, people)).map(address => [address.device, address]));
    for (const address of this.#attendants([...logs, ...people])) if (!found.has(address.device)) found.set(address.device, address);
    return [...found.values()];
  }

  async announce(logs: readonly string[], people: readonly string[] = []): Promise<Announced> {
    return this.#tell(await this.audience(logs, people), logs);
  }

  async #tell(peers: readonly MeshAddress[], logs: readonly string[]): Promise<Announced> {
    if (!this.endpoint || this.#closed || !peers.length) return { peers: 0, reached: 0 };
    const address = this.#reach().address();
    const results = await Promise.all(peers.map(peer => this.#reach().ask(peer, { type: "log-changed", logs: [...logs].slice(0, meshLimits.logs), address }, "ok", { timeoutMs: ANNOUNCE_TIMEOUT })
      .then(() => true, () => false)));
    return { peers: peers.length, reached: results.filter(Boolean).length };
  }

  async publish(address: MeshAddress): Promise<void> {
    if (this.options.kind !== "host") return;
    const { person, state, log } = await this.me();
    if (state.awaiting?.some(device => device.key === this.device)) {
      await this.#accept(person, address);
      return;
    }
    const mine = state.devices.find(device => device.key === this.device);
    const reached = this.#reached(address);
    const published = mine?.address ? { ...(mine.address.relay ? { relay: mine.address.relay } : {}), ...(mine.address.direct ? { direct: [...mine.address.direct].sort() } : {}) } : {};
    if (!mine || JSON.stringify(reached) === JSON.stringify(published)) return;
    await this.store.sign(this.signer, "user", { log }, { type: "address", ...reached });
    void this.announce([...new Set([person, log])]);
  }

  async sync(): Promise<{ peers: number; reached: number; added: number }> {
    const { person } = await this.me();
    const logs = await this.store.logs();
    const workspaces = logs.filter(log => log.kind === "workspace").map(log => log.id);
    let [peers, reached, added] = [0, 0, 0];
    const from = async (address: MeshAddress, wanted: string[], own: boolean) => {
      peers++;
      const pulled: Pulled = { changed: new Set(), differing: new Set(), missing: new Set() };
      try {
        added += await this.pull(address, wanted, pulled);
        reached++;
      } catch (error) {
        if (!(error instanceof MeshError)) this.#report("Syncing a log failed", error);
        return;
      }
      if (this.options.kind === "host") return;
      const offered = new Set(pulled.differing);
      if (own) for (const log of pulled.missing) if (await this.store.kind(log)) offered.add(log);
      if (offered.size) await this.#tell([address], [...offered]);
    };
    const own = async (address: MeshAddress) => {
      const theirs = await this.#reach().ask(address, { type: "kept" }, "kept", { timeoutMs: ANNOUNCE_TIMEOUT }).then(answer => answer.logs, () => []);
      await from(address, [...await this.#chainLogs(person), ...new Set([...workspaces, ...theirs])], true);
      for (const workspace of theirs) added += await this.pull(address, await this.#peopleLogs(workspace)).catch(() => 0);
    };
    const waiting = (await this.store.chain(person).catch(() => undefined))?.missing?.length;
    const mine = shuffled(waiting ? await this.#listedIn(person) : await this.peers([person])).slice(0, SYNC_PEERS);
    for (const address of mine) await own(address);
    if (waiting) await this.#fetchSuccessors();
    const accepted = await this.#accept(person).catch(error => { this.#report(`Accepting this ${this.#self}'s listing in its person's current log failed`, error); return undefined; });
    if (accepted) {
      for (const address of shuffled(await this.peers([person])).slice(0, SYNC_PEERS)) if (await this.#heldBy(address, accepted.log, accepted.id)) await own(address);
    }
    for (const workspace of workspaces) {
      for (const address of shuffled(await this.peers([workspace])).slice(0, SYNC_PEERS)) await from(address, [workspace, ...await this.#peopleLogs(workspace)], false);
    }
    await this.#fetchSuccessors();
    await this.confirm();
    await this.expire();
    return { peers, reached, added };
  }

  async expire(): Promise<string[]> {
    if (this.options.kind === "browser" || this.#closed) return [];
    const { state } = await this.me();
    const full = state.devices.filter(device => device.kind !== "browser");
    const place = [...full.filter(device => device.kind === "host"), ...full.filter(device => device.kind === "app")].findIndex(device => device.key === this.device);
    if (place < 0) return [];
    const due = this.#now() - place * EXPIRY_STAGGER_MS;
    const removed: string[] = [];
    for (const device of state.devices) {
      if (device.kind !== "browser" || device.until === undefined || !(Date.parse(device.until) <= due)) continue;
      await this.removeDevice(device.key).then(() => removed.push(device.key), error => { if (!(error instanceof MeshError)) this.#report("Removing a browser whose time is up failed", error); });
    }
    return removed;
  }

  async syncWith(address: MeshAddress, waitMs = 0): Promise<number> {
    const { person } = await this.me();
    const workspaces = (await this.store.logs()).filter(log => log.kind === "workspace").map(log => log.id);
    const waited = Date.now() + waitMs;
    let theirs: string[] = [];
    for (;;) {
      const kept = await this.#reach().ask(address, { type: "kept" }, "kept", { timeoutMs: ANNOUNCE_TIMEOUT }).then(answer => answer.logs, (error: unknown) => error);
      if (Array.isArray(kept)) theirs = kept;
      if (Array.isArray(kept) || !(kept instanceof MeshError) || kept.status !== 403 || this.#closed || Date.now() >= waited) break;
      await new Promise(resolve => { setTimeout(resolve, KEPT_RETRY_MS); });
    }
    let added = await this.pull(address, [...await this.#chainLogs(person), ...new Set([...workspaces, ...theirs])]);
    for (const workspace of new Set([...workspaces, ...theirs])) added += await this.pull(address, await this.#peopleLogs(workspace)).catch(() => 0);
    if (!await this.#own(address.device, false)) {
      for (const workspace of theirs) {
        const state = workspaces.includes(workspace) ? undefined : await this.store.workspace(workspace).catch(() => undefined);
        if (state && !state.roles[person] && !state.grants[person]) await this.store.forget(workspace);
      }
    }
    await this.#fetchSuccessors([address]);
    return added;
  }

  async confirm(): Promise<void> {
    const { person, state, log: own } = await this.me();
    if (state.awaiting?.some(device => device.key === this.device)) await this.#accept(person).catch(error => this.#report(`Accepting this ${this.#self}'s listing in its person's current log failed`, error));
    const changed: string[] = [];
    if (state.devices[0]?.key === this.device) {
      for (const device of state.leaving) {
        await this.store.sign(this.signer, "user", { log: own }, { type: "remove", device, kept: {} }).then(() => changed.push(person, own), () => {});
      }
    }
    for (const log of await this.store.logs()) {
      if (log.kind !== "workspace") continue;
      const workspace = await this.store.workspace(log.id);
      if (!workspace || workspace.founder !== person) continue;
      for (const member of Object.keys(workspace.unconfirmed)) {
        const role: MemberRole = workspace.roles[member] ?? "none";
        await this.store.sign(this.signer, "workspace", { log: log.id, actor: person }, { type: "role", member, role }).then(() => changed.push(log.id), () => {});
      }
    }
    if (changed.length) void this.announce([...new Set(changed)]);
  }

  async enrolCode(enrols: "device" | "browser" = "device"): Promise<string> {
    this.#full("A browser's key enrols no other device, and a browser shows no code");
    const { person } = await this.me();
    const secret = await this.#offer({ kind: "enrol", expiresAt: new Date(this.#now() + OFFER_MINUTES * 60_000).toISOString(), ...(enrols === "browser" ? { browser: true } : {}) });
    return encodeMeshCode({ kind: "enrol", address: this.#reach().address(), secret, person });
  }

  async #adopt(person: string): Promise<void> {
    await this.#accept(person);
    const state = await this.store.user(person);
    if (!state?.devices.some(device => device.key === this.device)) throw new MeshError(502, `The other device answered, but its log doesn't list this ${this.#self}`);
    await this.keep.write(PERSON_FILE, JSON.stringify({ version: 1, log: person }));
    this.#person = person;
    if (this.endpoint) await this.publish(this.endpoint.address()).catch(error => this.#report(`Recording this ${this.#self}'s address in its person's log failed`, error));
  }

  async enrolWith(code: Extract<MeshCode, { kind: "enrol" }>): Promise<string> {
    return this.enrolAt(code.address, code.secret, code.person);
  }

  async enrolAt(address: MeshAddress, secret: string, expected?: string): Promise<string> {
    const answer = await this.#reach().ask(address, { type: "enrol", secret, kind: this.options.kind, name: this.#deviceName() }, "enrolled", { timeoutMs: JOIN_TIMEOUT });
    if (expected !== undefined && answer.person !== expected) throw new MeshError(502, `The other device enrolled this ${this.#self} for another person than the code names`);
    await this.pull(address, [answer.person]);
    await this.#adopt(answer.person);
    return answer.person;
  }

  async adoptAt(address: MeshAddress, token: string): Promise<string> {
    const { person } = await this.me();
    const proof = await this.tokenAt(address, token);
    const code = await this.enrolCode();
    let answer: Extract<MeshResponse, { type: "enrolled" }>;
    try { answer = await this.#reach().ask(address, { type: "adopt", secret: proof, code }, "enrolled", { timeoutMs: ADOPT_TIMEOUT }); }
    finally { await this.keep.remove(await offerFile(decodeMeshCode(code)!.secret)).catch(() => false); }
    if (answer.person !== person) throw new MeshError(502, "The host answered that it is another person's device than yours");
    await this.pull(address, [person]).catch(() => 0);
    return person;
  }

  async enrolledBy(address: MeshAddress): Promise<void> {
    await this.keep.write(ENROLLER_FILE, JSON.stringify({ version: 1, address }));
  }

  async #enroller(): Promise<MeshAddress | undefined> {
    try {
      const value = JSON.parse(await this.keep.read(ENROLLER_FILE) ?? "null") as { version?: unknown; address?: unknown } | null;
      return value?.version === 1 ? parseMeshAddress(value.address) ?? undefined : undefined;
    } catch {
      return undefined;
    }
  }

  async introduce(given?: MeshAddress, timeoutMs = INTRODUCE_MS): Promise<boolean> {
    if (given) await this.enrolledBy(given);
    const to = given ?? await this.#enroller();
    if (!to) return true;
    const { person, log } = await this.me();
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const signed = (await this.store.entries(log)).filter(entry => entry.operation.device === this.device && entry.operation.action.type === "address").at(-1)?.id;
      if (signed && await this.#holds(to, log, signed)) return true;
      if (this.#closed || Date.now() >= deadline) return false;
      if (signed) await this.#tell([to], [...new Set([person, log])]).catch(() => undefined);
      await new Promise(resolve => { setTimeout(resolve, INTRODUCE_RETRY_MS); });
    }
  }

  async #holds(at: MeshAddress, log: string, id: string): Promise<boolean> {
    let after: string | undefined;
    for (;;) {
      const page = await this.#reach().ask(at, { type: "log-ids", log, ...(after === undefined ? {} : { after }) }, "log-ids", { timeoutMs: ANNOUNCE_TIMEOUT }).catch(() => undefined);
      if (!page) return false;
      if (page.ids.includes(id)) return true;
      if (!page.more || !page.ids.length) return false;
      after = page.ids.at(-1);
    }
  }

  async recover(code: string, person: string, from: MeshAddress): Promise<string> {
    const kind = this.#full("A browser is enrolled by a code from one of its person's devices, not by their recovery code");
    const recovery = await recoverySigner(code, this.options.keys);
    await this.pull(from, [person]);
    const state = await this.store.user(person);
    if (!state) throw new MeshError(404, "That host doesn't keep that person's log");
    await this.#recovered(recovery, person, state, kind);
    void this.#tell([...new Map([...await this.audience([person]), from].map(address => [address.device, address])).values()], [person]);
    return person;
  }

  async #recovered(recovery: DeviceSigner, person: string, state: UserLogState, kind: FullDeviceKind): Promise<void> {
    if (state.recovery !== recovery.device) throw new MeshError(403, "That isn't this person's recovery code");
    if (!state.devices.some(device => device.key === this.device) && !state.awaiting?.some(device => device.key === this.device)) {
      await this.#signed(() => this.store.sign(recovery, "user", { log: state.log }, { type: "enrol", device: this.device, kind, name: this.#deviceName() }));
    }
    await this.#adopt(person);
  }

  async #dropUnused(former: string): Promise<void> {
    const state = await this.store.user(former);
    if (!state || state.devices.length !== 1 || state.devices[0]!.key !== this.device) return;
    for (const log of await this.store.logs()) {
      if (log.kind !== "workspace") continue;
      const workspace = await this.store.workspace(log.id);
      if (workspace && (workspace.founder === former || workspace.roles[former] || workspace.grants[former])) return;
    }
    await this.store.forget(former);
    await this.keep.remove(recoveryFile(former));
  }

  async backup(recoveryCode?: string): Promise<PersonBackup> {
    const { person, state } = await this.me();
    if (!state.recovery) throw new MeshError(409, "Your identity has no recovery code, and a backup is restored by it");
    const code = recoveryCode ?? await this.savedRecovery(person);
    if (!code) throw new MeshError(409, `This ${this.#self} keeps no copy of your recovery code: give it`);
    if ((await recoverySigner(code, this.options.keys)).device !== state.recovery) throw new MeshError(403, "That isn't your recovery code");
    const workspaces: string[] = [];
    for (const log of await this.store.logs()) {
      if (log.kind !== "workspace") continue;
      const workspace = await this.store.workspace(log.id);
      if (workspace && (workspace.roles[person] || workspace.grants[person])) workspaces.push(log.id);
    }
    const people = new Set([person]);
    for (const workspace of workspaces) {
      for (const member of await this.people(workspace)) if (await this.store.kind(member) === "user") people.add(member);
    }
    if (people.size + workspaces.length > backupLimits.logs) throw new MeshError(413, `A backup holds at most ${backupLimits.logs} logs, and yours would hold ${people.size + workspaces.length}`);
    const logs: BackupLog[] = [];
    for (const log of people) logs.push({ log, kind: "user", entries: await this.store.entries(log) });
    for (const log of workspaces) logs.push({ log, kind: "workspace", entries: await this.store.entries(log) });
    const preferences = await this.preferences.kept(person);
    return {
      person, recoveryCode: groupedRecoveryCode(code), madeAt: new Date(this.#now()).toISOString(), madeBy: this.device, logs,
      ...(Object.keys(preferences).length ? { preferences } : {}),
    };
  }

  async restore(backup: PersonBackup): Promise<Restored> {
    this.#full(BROWSER_RESTORES);
    const kept = await keepBackup(this.store, backup, this.options.keys);
    const restored = await this.restored(backup.recoveryCode, backup.person, kept);
    if (backup.preferences) await this.preferences.merge(backup.person, backup.preferences);
    return restored;
  }

  async restored(code: string, person: string, kept: KeptBackup): Promise<Restored> {
    const kind = this.#full(BROWSER_RESTORES);
    const state = await this.store.user(person);
    if (!state) throw new MeshError(404, `This ${this.#self} doesn't keep that person's log`);
    const former = await this.#savedPerson();
    await this.#recovered(await recoverySigner(code, this.options.keys), person, state, kind);
    if (former !== undefined && former !== person) await this.#dropUnused(former);
    const workspaces: string[] = [];
    for (const log of kept.workspaces) if ((await this.store.workspace(log))?.roles[person]) workspaces.push(log);
    const told = await this.announce([person, ...workspaces]);
    return { person, workspaces, skipped: kept.skipped, told };
  }

  async #kept(): Promise<Record<string, string[]>> {
    const kept: Record<string, string[]> = {};
    for (const log of await this.store.logs()) {
      if (log.kind !== "workspace" || Object.keys(kept).length >= userLogLimits.keptLogs) continue;
      const heads = await this.store.heads(log.id);
      if (heads.length) kept[log.id] = heads;
    }
    return kept;
  }

  async removeDevice(device: string, signer: DeviceSigner = this.signer): Promise<Announced> {
    const { person, log: own } = await this.me();
    const logs = [...new Set([person, own]), ...(await this.store.logs()).filter(log => log.kind === "workspace").map(log => log.id)];
    const peers = await this.audience(logs);
    await this.#signed(async () => this.store.sign(signer, "user", { log: own }, { type: "remove", device, kept: await this.#kept() }));
    return this.#tell(peers, logs);
  }

  async set(key: string, value: Json): Promise<void> {
    const { person, log } = await this.me();
    await this.#signed(() => this.store.sign(this.signer, "user", { log }, { type: "setting", key, value }));
    void this.announce([...new Set([person, log])]);
  }

  async nameDevice(device: string, name: string): Promise<void> {
    const { state } = await this.me();
    const listed = state.devices.find(item => item.key === device);
    if (!listed) throw new MeshError(404, "That isn't one of your devices");
    const next = name.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
    if (!validDeviceName(next)) throw new MeshError(400, `A device's name is 1 to ${userLogLimits.name} characters`);
    if (next !== listed.name) await this.set(deviceNameKey(device), next);
  }

  async describeDevice(device: string, text: string | null): Promise<string | null> {
    const { state } = await this.me();
    if (!state.devices.some(item => item.key === device && item.kind === "host")) throw new MeshError(403, "A host is described by its own person: it is one of their devices");
    const next = text === null || !plainDescription(text) ? null : describedAs(text);
    const changed = changedWords(ownersWords(state, device), next);
    if (changed) await this.set(deviceDescriptionKey(device), { ...changed });
    return next;
  }

  async describedHosts(workspace: WorkspaceLogState): Promise<DescribedHost[]> {
    const keys = await workspaceKeys(workspace, this.#user);
    const found: DescribedHost[] = [];
    for (const person of Object.keys(workspace.roles).sort()) {
      const user = await this.store.user(person);
      const owner = user?.settings.name;
      for (const device of user?.devices ?? []) {
        if (device.kind !== "host" || !heldOn(keys, person, device.key)) continue;
        found.push({ device: device.key, name: device.name, person, ...(typeof owner === "string" ? { owner } : {}), description: hostDescription(workspace, person, user, device.key) });
      }
    }
    return found;
  }

  async answerDescription(workspace: string, device: string, answer: DescriptionAnswer): Promise<Announced> {
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    if (!managesOffers(state, person)) throw new MeshError(403, "Only a workspace's owners and admins accept or replace a host's description in it");
    const host = (await this.describedHosts(state)).find(item => item.device === device);
    if (answer === null) {
      if (state.settings[hostDescriptionKey(device)] === undefined) return { peers: 0, reached: 0 };
      return this.setWorkspace(workspace, hostDescriptionKey(device), null);
    }
    if (!host) throw new MeshError(404, "No member of that workspace has that host");
    const owners = ownersWords(await this.store.user(host.person), device);
    if ("text" in answer) return this.setWorkspace(workspace, hostDescriptionKey(device), descriptionDecision(describedAs(answer.text), owners));
    if (owners.text === null) throw new MeshError(404, "That host's owner gave it no description to accept");
    if (answer.accept !== owners.text) throw new MeshError(409, "That host's owner changed its description since: read it again, then accept it");
    return this.setWorkspace(workspace, hostDescriptionKey(device), descriptionDecision(owners.text, owners));
  }

  async nameSelf(): Promise<boolean> {
    if (this.options.kind !== "host") return false;
    const { state } = await this.me();
    const listed = state.devices.find(item => item.key === this.device);
    if (!listed) return false;
    const given = this.#deviceName();
    const last = await this.#lastName();
    const renamed = given !== (last ?? listed.name) && given !== listed.name;
    if (renamed) await this.nameDevice(this.device, given);
    if (last !== given) await this.keep.write(NAME_FILE, JSON.stringify({ version: 1, name: given }));
    return renamed;
  }

  async #lastName(): Promise<string | undefined> {
    try {
      const value = JSON.parse(await this.keep.read(NAME_FILE) ?? "null") as { version?: unknown; name?: unknown } | null;
      return value?.version === 1 && typeof value.name === "string" ? value.name : undefined;
    } catch {
      return undefined;
    }
  }

  async #chosen(): Promise<Record<string, string>> {
    try {
      const value = JSON.parse(await this.keep.read(FOLLOW_FILE) ?? "null") as { version?: unknown; chosen?: unknown } | null;
      const chosen = value?.version === 1 && value.chosen && typeof value.chosen === "object" ? value.chosen as Record<string, unknown> : {};
      return Object.fromEntries(Object.entries(chosen).filter((entry): entry is [string, string] => OPERATION_ID.test(entry[0]) && typeof entry[1] === "string" && OPERATION_ID.test(entry[1])));
    } catch {
      return {};
    }
  }

  async #successorsOf(workspace: string, state: WorkspaceLogState): Promise<{ named: string[]; kept: string[] }> {
    const kept: string[] = [];
    for (const successor of state.successors) {
      if ((await this.store.workspace(successor))?.predecessor?.log === workspace) kept.push(successor);
    }
    return { named: state.successors, kept };
  }

  async #fetchSuccessors(from?: readonly MeshAddress[]): Promise<void> {
    if (!this.endpoint || this.#closed) return;
    const logs = await this.store.logs();
    for (const log of logs) {
      if (log.kind !== "user" || this.#closed) continue;
      const missing = (await this.store.chain(log.id).catch(() => undefined))?.missing;
      if (!missing?.length) continue;
      for (const address of from ?? shuffled(await this.#keepersOf(log.id, logs)).slice(0, SYNC_PEERS)) {
        await this.pull(address, missing).catch(() => 0);
        if (!(await this.store.chain(log.id).catch(() => undefined))?.missing?.length) break;
      }
    }
    for (const log of logs) {
      const state = log.kind === "workspace" ? await this.store.workspace(log.id) : undefined;
      for (const successor of state?.successors ?? []) {
        if (await this.store.kind(successor)) continue;
        for (const address of from ?? shuffled(await this.peers([log.id])).slice(0, SYNC_PEERS)) {
          await this.pull(address, [successor]).catch(() => 0);
          const fetched = await this.store.workspace(successor).catch(() => undefined);
          if (fetched && fetched.predecessor?.log !== log.id) await this.store.forget(successor);
          if (fetched) break;
        }
      }
    }
  }

  async #keepersOf(person: string, logs: readonly { id: string; kind: string }[]): Promise<MeshAddress[]> {
    const mine = this.#person ?? await this.#savedPerson();
    const shared: string[] = [];
    for (const log of logs) {
      if (log.kind === "workspace" && (await this.people(log.id)).includes(person)) shared.push(log.id);
    }
    const found = new Map((await this.peers(shared, mine === undefined ? [person] : [person, mine])).map(address => [address.device, address]));
    for (const address of await this.#listedIn(person)) if (!found.has(address.device)) found.set(address.device, address);
    return [...found.values()];
  }

  async #listedIn(person: string): Promise<MeshAddress[]> {
    const found = new Map<string, MeshAddress>();
    for (const log of await this.#chainLogs(person)) {
      for (const device of (await this.store.userLog(log).catch(() => undefined))?.devices ?? []) {
        if (device.address && device.key !== this.device && !found.has(device.key)) found.set(device.key, device.address);
      }
    }
    return [...found.values()];
  }

  async workspaces(): Promise<KeptWorkspace[]> {
    const { person } = await this.me();
    const chosen = await this.#chosen();
    const found = new Map<string, KeptWorkspace>();
    const followed = new Map<string, string>();
    for (const log of await this.store.logs()) {
      if (log.kind !== "workspace") continue;
      const state = await this.store.workspace(log.id);
      if (!state) continue;
      const item: KeptWorkspace = { id: log.id, name: state.name, ...(state.roles[person] ? { role: state.roles[person] } : {}), members: Object.keys(state.roles).length };
      const { named, kept } = await this.#successorsOf(log.id, state);
      const next = chosen[log.id] !== undefined && kept.includes(chosen[log.id]!) ? chosen[log.id] : named.length === 1 ? kept[0] : undefined;
      if (next) followed.set(log.id, next); else if (named.length > 1) item.choose = named;
      found.set(log.id, item);
    }
    for (const [old, next] of followed) {
      found.get(old)!.continued = next;
      const successor = found.get(next);
      if (successor) successor.continues = old;
    }
    return [...found.values()];
  }

  async current(workspace: string): Promise<string> {
    const all = new Map((await this.workspaces()).map(item => [item.id, item]));
    let at = workspace;
    for (let steps = 0; steps < all.size && all.get(at)?.continued; steps++) at = all.get(at)!.continued!;
    return at;
  }

  async handOver(workspace: string, member: string, former: MemberRole): Promise<Announced & { successor: string }> {
    this.#full("A browser's key hands no workspace over: use one of your other devices");
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    if (state.founder !== person) throw new MeshError(403, "Only a workspace's first owner hands it over");
    if (state.successors.length) throw new MeshError(409, "This workspace was handed over already");
    let founding;
    try { founding = successorFounding(state, { founder: member, nonce: randomToken(18), former }); }
    catch (error) { throw new MeshError(400, error instanceof Error ? error.message : "That workspace can't be handed over"); }
    const successor = await this.#signed(() => this.store.sign(this.signer, "workspace", { actor: person }, founding));
    await this.#signed(() => this.store.sign(this.signer, "workspace", { log: workspace, actor: person }, { type: "succeed", successor: successor.id }));
    return { successor: successor.id, ...await this.announce([workspace]) };
  }

  async follow(workspace: string, successor: string): Promise<void> {
    const state = await this.#workspace(workspace);
    if (!state.successors.includes(successor)) throw new MeshError(400, "That isn't one of the logs this workspace's first owner said it continues as");
    if ((await this.store.workspace(successor))?.predecessor?.log !== workspace) throw new MeshError(404, `This ${this.#self} doesn't keep that successor: its hosts give it only to its members`);
    await this.keep.write(FOLLOW_FILE, JSON.stringify({ version: 1, chosen: { ...await this.#chosen(), [workspace]: successor } }));
  }

  async importWorkspace(name: string, source: { server: string; workspace: string; exportedAt: string }, sections: Readonly<Record<string, unknown>> = {}): Promise<string> {
    const { person } = await this.me();
    if (!NAME.test(name) || !name.trim()) throw new MeshError(400, "A workspace's name is 1 to 100 characters");
    const imported = importedSettings(sections);
    const founding = await this.store.sign(this.signer, "workspace", { actor: person }, {
      type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce: randomToken(18), name, founder: person,
      settings: { ...imported.settings, "import.source": source },
      offers: imported.extensions.length ? importedExtensionOffers(imported.extensions, person, () => randomToken(32)) : starterExtensionOffers(person, () => randomToken(32)),
    });
    return founding.id;
  }

  async foundCopy(name: string, settings: Readonly<Record<string, Json>>, extensions: (OfferedExtension & { enabled: boolean })[], own = false): Promise<{ workspace: string; settings: number; extensions: number }> {
    this.#full("A browser's key founds no workspace from an export: use one of your other devices");
    if (!NAME.test(name) || !name.trim()) throw new MeshError(400, "A workspace's name is 1 to 100 characters");
    const { person } = await this.me();
    const { founding, later } = copiedSettings(settings);
    const made = await this.#signed(() => this.store.sign(this.signer, "workspace", { actor: person }, {
      type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce: randomToken(18), name, founder: person,
      ...(Object.keys(founding).length ? { settings: founding } : {}), offers: importedExtensionOffers(extensions, person, () => randomToken(32), own),
    }));
    for (const [key, value] of later) await this.#signed(() => this.store.sign(this.signer, "workspace", { log: made.id, actor: person }, { type: "setting", key, value }));
    return { workspace: made.id, settings: Object.keys(founding).length + later.length, extensions: extensions.length };
  }

  async foundWorkspace(name: string): Promise<string> {
    if (!NAME.test(name) || !name.trim()) throw new MeshError(400, "A workspace's name is 1 to 100 characters");
    const { person } = await this.me();
    const founding = await this.store.sign(this.signer, "workspace", { actor: person }, {
      type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce: randomToken(18), name, founder: person, offers: starterExtensionOffers(person, () => randomToken(32)),
    });
    return founding.id;
  }

  async members(workspace: string): Promise<Member[]> {
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    const order = new Map(state.owners.map((owner, place) => [owner, place]));
    const rank = (role: WorkspaceRole) => ["owner", "admin", "collaborator", "member", "viewer"].indexOf(role);
    const members: Member[] = [];
    for (const [member, role] of Object.entries(state.roles)) {
      const user = await this.store.user(member);
      const name = user?.settings.name;
      members.push({ person: member, role, ...(typeof name === "string" ? { name } : {}), ...(state.unconfirmed[member] ? { unconfirmed: state.unconfirmed[member] } : {}), devices: user?.devices.length ?? 0, you: member === person });
    }
    return members.sort((left, right) => rank(left.role) - rank(right.role) || (order.get(left.person) ?? 0) - (order.get(right.person) ?? 0) || (left.person < right.person ? -1 : 1));
  }

  async inviteCode(workspace: string, role: (typeof invitedRoles)[number]): Promise<string> {
    this.#full("A browser shows no code, as nobody dials one: invite from one of your other devices");
    const { person } = await this.me();
    const mine = (await this.#workspace(workspace)).roles[person];
    if (mine !== "owner" && !(mine === "admin" && role !== "admin")) throw new MeshError(403, "Only an owner invites an admin, and only owners and admins invite anyone");
    const secret = await this.#offer({ kind: "join", workspace, role, expiresAt: new Date(this.#now() + OFFER_MINUTES * 60_000).toISOString() });
    return encodeMeshCode({ kind: "join", address: this.#reach().address(), secret, workspace });
  }

  async join(code: Extract<MeshCode, { kind: "join" }>): Promise<{ workspace: string; role: WorkspaceRole }> {
    const { person } = await this.me();
    const answer = await this.#reach().ask(code.address, { type: "join", secret: code.secret, person, address: this.#reach().address() }, "joined", { timeoutMs: JOIN_TIMEOUT });
    if (answer.workspace !== code.workspace) throw new MeshError(502, "The other host added you to another workspace than the code names");
    await this.pull(code.address, [code.workspace]);
    await this.pull(code.address, await this.#peopleLogs(code.workspace));
    const role = (await this.store.workspace(code.workspace))?.roles[person];
    if (!role) throw new MeshError(502, "The other host answered, but its log doesn't list you as a member");
    return { workspace: code.workspace, role };
  }

  async setRole(workspace: string, member: string, role: MemberRole): Promise<Announced> {
    const { person } = await this.me();
    await this.#workspace(workspace);
    await this.#signed(() => this.store.sign(this.signer, "workspace", { log: workspace, actor: person }, { type: "role", member, role }));
    return this.announce([workspace], [member]);
  }

  async setWorkspace(workspace: string, key: string, value: Json): Promise<Announced> {
    if (!settingKey(key) || !settingValue(value)) throw new MeshError(400, "A setting is a key of lowercase words joined by dots, with JSON of at most 16 KiB");
    const { person } = await this.me();
    await this.#workspace(workspace);
    await this.#signed(() => this.store.sign(this.signer, "workspace", { log: workspace, actor: person }, { type: "setting", key, value }));
    return this.announce([workspace]);
  }

  async deviceKey(workspace: string, device: string): Promise<WorkspaceKey> {
    return workspaceKey(await this.#workspace(workspace), this.#user, device);
  }

  async deviceListings(workspace: string, device: string): Promise<DeviceListing[]> {
    return (await this.deviceKey(workspace, device)).listings;
  }

  async devicePeople(workspace: string, device: string): Promise<string[]> {
    return (await this.deviceListings(workspace, device)).map(item => item.person);
  }

  async deviceOff(state: WorkspaceLogState | undefined, person: string, device: string): Promise<boolean> {
    if (!state?.peerWrites?.[peerSettingKey(device)]?.length) return false;
    if ((await this.store.user(person))?.devices.some(item => item.key === device)) return peerTurnedOff(state, person, device);
    return (await workspaceKey(state, this.#user, device)).off;
  }

  async deviceOwner(workspace: string, device: string): Promise<string | undefined> {
    return (await this.deviceKey(workspace, device)).holder;
  }

  async setPeer(workspace: string, device: string, state: PeerState | null): Promise<Announced> {
    const { person } = await this.me();
    const current = await this.#workspace(workspace);
    const mine = current.roles[person];
    if (mine !== "owner" && mine !== "admin") throw new MeshError(403, "Only a workspace's owners and admins turn its devices off and on");
    const { listings: listed, holder: owner } = await this.deviceKey(workspace, device);
    if (!owner && listed.length > 1) {
      const named = await Promise.all(listed.map(async item => {
        const name = (await this.store.user(item.person))?.settings.name;
        return { ...item, ...(typeof name === "string" ? { name } : {}) };
      }));
      throw new MeshError(409, sharedDevice(named));
    }
    if (!owner) throw new MeshError(404, "No member of that workspace has that device");
    if (!mayChangePeer(current, person, this.options.kind === "browser", owner, device)) {
      throw new MeshError(403, "Only someone above a device's person turns it off or on: an admin for a collaborator's, a member's or a viewer's, an owner for an admin's or a later owner's, and nobody for the first owner's. A device's own person doesn't turn it on over someone above them");
    }
    return this.setWorkspace(workspace, peerSettingKey(device), peerValue(state));
  }

  async networkLink(workspace: string): Promise<string> {
    const state = await this.#workspace(workspace);
    const hosts: MeshAddress[] = [];
    const add = (address: MeshAddress | undefined) => {
      if (address && (address.relay || address.direct?.length) && hosts.length < networkLinkLimits.hosts && !hosts.some(item => item.device === address.device)) hosts.push(address);
    };
    if (this.options.kind === "host" && this.endpoint && ["owner", "admin"].includes(state.roles[(await this.me()).person] ?? "")) add(this.endpoint.address());
    const keys = await workspaceKeys(state, this.#user);
    for (const member of [...state.owners, ...Object.keys(state.roles).filter(item => state.roles[item] === "admin").sort()]) {
      for (const device of (await this.store.user(member))?.devices ?? []) if (device.kind === "host" && heldOn(keys, member, device.key)) add(device.address);
    }
    if (!hosts.length) throw new MeshError(409, "No host of this workspace's owners and admins says where it is reached, so a link would lead nowhere");
    const link: NetworkLink = { workspace, hosts };
    return encodeNetworkLink(link);
  }

  async askToJoin(link: NetworkLink): Promise<AskedToJoin> {
    const { person } = await this.me();
    let refusal: unknown;
    let waiting: AskedToJoin | undefined;
    let refused: AskedToJoin | undefined;
    let moved: MeshError | undefined;
    for (const host of link.hosts) {
      if (host.device === this.device) continue;
      let answer: Extract<MeshResponse, { type: "join-asked" }>;
      try { answer = await this.#reach().ask(host, { type: "join-ask", workspace: link.workspace, person, address: this.#reach().address() }, "join-asked", { timeoutMs: ASK_TIMEOUT }); }
      catch (error) {
        if (!(error instanceof MeshError)) throw error;
        if (error.status === 409) moved = error;
        refusal = refusal instanceof MeshError && refusal.status < 500 ? refusal : error;
        continue;
      }
      if (answer.state === "admitted") {
        const role = await this.#admittedTo(host, link.workspace, answer.workspace, person).catch((error: unknown) => {
          if (!(error instanceof MeshError)) throw error;
          return undefined;
        });
        if (role) {
          void this.announce([person]);
          return { state: "admitted", workspace: answer.workspace, role, host: host.device };
        }
        refusal = new MeshError(502, "A host the link names said you were let in, but not into the link's workspace, or its log doesn't list you");
        continue;
      }
      const named = answer.workspace === link.workspace;
      const found: AskedToJoin = { state: answer.state, workspace: named ? answer.workspace : link.workspace, host: host.device };
      if (answer.state === "waiting") { if (!waiting || named) waiting = found; }
      else if (!refused || named) refused = found;
    }
    if (moved) throw moved;
    if (waiting) return waiting;
    if (refused) return refused;
    if (refusal instanceof MeshError) throw refusal;
    throw new MeshError(409, "That link names no host but this one");
  }

  async #admittedTo(host: MeshAddress, asked: string, named: string, person: string): Promise<WorkspaceRole | undefined> {
    if (named !== asked) return undefined;
    const kept = await this.store.kind(asked);
    await this.pull(host, [asked]);
    const state = await this.store.workspace(asked);
    if (!state?.roles[person]) {
      if (!kept) await this.store.forget(asked);
      return undefined;
    }
    await this.pull(host, await this.#peopleLogs(asked));
    return state.roles[person];
  }

  async #managers(workspace: string): Promise<MeshAddress[]> {
    const state = await this.#workspace(workspace);
    const found = new Map<string, MeshAddress>();
    for (const [member, role] of Object.entries(state.roles)) {
      if (role !== "owner" && role !== "admin") continue;
      for (const device of (await this.store.user(member))?.devices ?? []) {
        if (device.kind === "host" && device.key !== this.device && device.address) found.set(device.key, device.address);
      }
    }
    return [...found.values()];
  }

  async joinRequests(workspace: string): Promise<{ requests: WaitingRequest[]; asked: number; answered: number }> {
    const state = await this.#workspace(workspace);
    const mine = state.roles[(await this.me()).person];
    if (mine !== "owner" && mine !== "admin") throw new MeshError(403, "Only the owners and admins of a workspace are told who asked to join it");
    const merged = new Map<string, WaitingRequest>();
    const add = (host: string, requests: readonly JoinRequest[]) => {
      for (const request of requests) {
        if (state.roles[request.person]) continue;
        const known = merged.get(request.person);
        if (!known) merged.set(request.person, { ...request, hosts: [host] });
        else {
          known.hosts.push(host);
          if (request.at < known.at) merged.set(request.person, { ...request, hosts: known.hosts });
        }
      }
    };
    let answered = 0;
    if (this.options.kind === "host") {
      const own = await this.#requests({ type: "join-asks", workspace }, this.device, false).catch(() => undefined);
      if (own?.type === "join-asks") add(this.device, own.requests);
    }
    const hosts = this.endpoint ? await this.#managers(workspace) : [];
    await Promise.all(hosts.map(async host => {
      try {
        const answer = await this.#reach().ask(host, { type: "join-asks", workspace }, "join-asks", { timeoutMs: ANNOUNCE_TIMEOUT });
        answered++;
        add(host.device, answer.requests);
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
      }
    }));
    const requests = [...merged.values()].map(request => ({ ...request, hosts: [...new Set(request.hosts)].sort() }))
      .sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : left.person < right.person ? -1 : 1));
    return { requests, asked: hosts.length, answered };
  }

  async admitRequest(workspace: string, member: string, role: (typeof invitedRoles)[number]): Promise<Announced> {
    const state = await this.#workspace(workspace);
    if (state.roles[member]) throw new MeshError(409, "That person is a member already");
    const { requests } = await this.joinRequests(workspace);
    const request = requests.find(item => item.person === member);
    if (!request) throw new MeshError(404, "Nobody by that ID is waiting to join this workspace: they may have been let in or refused already, or their request expired");
    if (!await this.store.user(member)) {
      const hosts = await this.#managers(workspace);
      for (const host of hosts.filter(item => request.hosts.includes(item.device))) {
        if (await this.pull(host, [member]).then(() => this.store.user(member)).catch(() => undefined)) break;
      }
      if (!await this.store.user(member)) throw new MeshError(502, "The host that keeps the request didn't give that person's log: try again while it is up");
    }
    return this.setRole(workspace, member, role);
  }

  async refuseRequest(workspace: string, member: string): Promise<{ hosts: number; reached: number }> {
    const { requests } = await this.joinRequests(workspace);
    const request = requests.find(item => item.person === member);
    if (!request) throw new MeshError(404, "Nobody by that ID is waiting to join this workspace");
    let reached = 0;
    if (request.hosts.includes(this.device) && this.options.kind === "host") {
      await this.#requests({ type: "join-refuse", workspace, person: member }, this.device, false);
      reached++;
    }
    const hosts = (await this.#managers(workspace)).filter(host => request.hosts.includes(host.device));
    await Promise.all(hosts.map(host => this.#reach().ask(host, { type: "join-refuse", workspace, person: member }, "join-asks", { timeoutMs: ANNOUNCE_TIMEOUT })
      .then(() => { reached++; }, (error: unknown) => { if (!(error instanceof MeshError)) throw error; })));
    return { hosts: request.hosts.length, reached };
  }

  async offerTo(workspace: string, name: string, value: Json): Promise<Announced & { offer: string }> {
    if (!settingKey(name) || !settingValue(value)) throw new MeshError(400, "An offer has a name of lowercase words joined by dots, and JSON of at most 16 KiB");
    const { person } = await this.me();
    await this.#workspace(workspace);
    const entry = await this.#signed(() => this.store.sign(this.signer, "workspace", { log: workspace, actor: person }, { type: "offer", name, value }));
    return { ...await this.announce([workspace]), offer: entry.id };
  }

  async answerOffer(workspace: string, offer: string, value: OfferAnswer | null): Promise<Announced> {
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    const answered = state.offers.find(item => item.id === offer);
    if (!answered) throw new MeshError(404, "That workspace has no such offer: it was withdrawn or changed, or its member left");
    const mcp = value === "accepted" ? offeredMcp(answered) : undefined;
    const refusal = mcp && mcpNoRoom(state, mcp);
    if (refusal) throw new MeshError(409, refusal);
    await this.#signed(() => this.store.sign(this.signer, "workspace", { log: workspace, actor: person }, { type: "answer", offer, value }));
    return this.announce([workspace]);
  }

  async #offerOwn(workspace: string, standing: WorkspaceOffer | undefined, name: string, value: Json | null): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    if (!state.roles[person]) throw new MeshError(404, `This ${this.#self} keeps no such workspace, or you have no role in it`);
    if (value === null) {
      if (standing) await this.offerTo(workspace, standing.name, null);
      return { workspace, offered: false, accepted: false };
    }
    const same = standing !== undefined && canonicalJson(standing.value) === canonicalJson(value);
    const offer = same ? standing.id : (await this.offerTo(workspace, name, value)).offer;
    if (same && standing.answer === "accepted") return { workspace, offered: true, accepted: true };
    if (!managesOffers(state, person)) return { workspace, offered: true, accepted: false };
    await this.answerOffer(workspace, offer, "accepted");
    return { workspace, offered: true, accepted: true };
  }

  async shareHost(workspace: string, device: string, shared: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    const { person, state: mine } = await this.me();
    if (!mine.devices.some(item => item.key === device && item.kind === "host")) throw new MeshError(403, "A host is offered to a workspace by its own person: it is one of their devices");
    const state = await this.#workspace(workspace);
    return this.#offerOwn(workspace, hostOffer(state, person, device), hostOfferName(device), shared ? { kind: "host", device } : null);
  }

  async offerExtension(workspace: string, extension: unknown, offered = true): Promise<{ workspace: string; offered: boolean; accepted: boolean; extension?: OfferedExtension }> {
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    const input = extension && typeof extension === "object" && !Array.isArray(extension) ? extension as Record<string, unknown> : {};
    let parsed;
    try { parsed = parseWorkspaceExtension({ source: input.source, tools: input.tools ?? "automatic", settings: input.settings ?? {}, ...(input.integrity === undefined ? {} : { integrity: input.integrity }), enabled: true }); }
    catch (error) { throw new MeshError(400, error instanceof Error ? error.message : "That isn't an extension"); }
    const name = extensionOfferName(parsed.source);
    const standing = state.offers.find(offer => offer.member === person && offer.name === name);
    if (!offered) return this.#offerOwn(workspace, standing, name, null);
    const made: OfferedExtension = { source: parsed.source, tools: parsed.tools, settings: parsed.settings, ...(parsed.integrity ? { integrity: parsed.integrity } : {}) };
    if (!standing && workspaceExtensions(state).length >= extensionLimits.workspace + pikiExtensions.length) throw new MeshError(409, `A workspace has at most ${extensionLimits.workspace} extensions beside Pikibun's own`);
    return { ...await this.#offerOwn(workspace, standing, name, extensionOfferValue(made)), extension: made };
  }

  async offerBundle(workspace: string, bundle: OfferedBundle | { kind: BundleKind; name: string }, offered = true): Promise<{ workspace: string; offered: boolean; accepted: boolean; bundle?: OfferedBundle }> {
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    let name: string;
    try { name = bundleOfferName(bundle.kind, bundle.name); }
    catch (error) { throw new MeshError(400, error instanceof Error ? error.message : "That isn't a skill or a plugin"); }
    const standing = state.offers.find(offer => offer.member === person && offer.name === name);
    if (!offered) return this.#offerOwn(workspace, standing, name, null);
    if (!("digest" in bundle)) throw new MeshError(400, "A skill or a plugin is offered with the digest of its files");
    const value = bundleOfferValue(bundle);
    const made = offeredBundle({ name, value });
    if (!made) throw new MeshError(400, "That isn't a skill or a plugin a workspace can be offered");
    if (!standing && bundleOffers(state).filter(item => state.roles[item.offer.member]).length >= 4 * bundleLimits.skills) throw new MeshError(409, `A workspace is offered at most ${4 * bundleLimits.skills} skills and plugins`);
    return { ...await this.#offerOwn(workspace, standing, name, value), bundle: made };
  }

  async lendCredential(workspace: string, credential: LentCredential | { id: string }, lent: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    const name = credentialOfferName(credential.id);
    const standing = state.offers.find(offer => offer.member === person && offer.name === name);
    if (!lent) return this.#offerOwn(workspace, standing, name, null);
    if (!("host" in credential)) throw new MeshError(400, "A credential is lent with what it is for");
    const { id: _id, ...described } = credential;
    const value = lentCredentialValue(described);
    if (!offeredCredential({ id: "", member: person, name, value })) throw new MeshError(400, "That isn't a credential a workspace can be lent");
    return this.#offerOwn(workspace, standing, name, value);
  }

  async lendSource(workspace: string, source: LentSource | { id: string }, lent: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    const name = sourceOfferName(source.id);
    const standing = state.offers.find(offer => offer.member === person && offer.name === name);
    if (!lent) return this.#offerOwn(workspace, standing, name, null);
    if (!("provider" in source)) throw new MeshError(400, "A document is lent with what it is and where it is");
    const { id: _id, ...described } = source;
    const value = sourceOfferValue(described);
    if (!offeredSource({ name, value })) throw new MeshError(400, "That isn't a document a workspace can be lent");
    if (!standing && sourceOffers(state).filter(item => state.roles[item.offer.member]).length >= 2 * sourceLimits.documents) throw new MeshError(409, `A workspace is offered at most ${2 * sourceLimits.documents} documents`);
    return this.#offerOwn(workspace, standing, name, value);
  }

  async lendMcp(workspace: string, mcp: LentMcp | { id: string }, lent: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    const name = mcpOfferName(mcp.id);
    const standing = state.offers.find(offer => offer.member === person && offer.name === name);
    if (!lent) return this.#offerOwn(workspace, standing, name, null);
    if (!("prefix" in mcp)) throw new MeshError(400, "An MCP server is lent with its name and the prefix its tools take");
    const { id: _id, ...described } = mcp;
    const value = mcpOfferValue(described);
    if (!offeredMcp({ name, value })) throw new MeshError(400, "That isn't an MCP server a workspace can be lent");
    const refusal = mcpNoRoom(state, mcp);
    if (refusal) throw new MeshError(409, refusal);
    return this.#offerOwn(workspace, standing, name, value);
  }

  async lendModelKey(workspace: string, key: LentModelKey | { id: string }, lent: boolean): Promise<{ workspace: string; offered: boolean; accepted: boolean }> {
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    const name = modelKeyOfferName(key.id);
    const standing = state.offers.find(offer => offer.member === person && offer.name === name);
    if (!lent) return this.#offerOwn(workspace, standing, name, null);
    if (!("provider" in key)) throw new MeshError(400, "A model key is lent with its provider and its name");
    const { id: _id, ...described } = key;
    const value = modelKeyOfferValue(described);
    if (!offeredModelKey({ name, value })) throw new MeshError(400, "That isn't a model key a workspace can be lent");
    return this.#offerOwn(workspace, standing, name, value);
  }

  async addRepository(workspace: string, repository: Omit<MeshRepository, "id">): Promise<Announced & { repository: MeshRepository }> {
    const state = await this.#workspace(workspace);
    const id = [...fromBase64url(randomToken(8))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    const added = parseMeshRepository(id, meshRepositoryValue(repository));
    if (!added) throw new MeshError(400, "That isn't a repository: it has a provider, the host it is on and its name there");
    const listed = workspaceRepositories(state.settings);
    if (listed.some(other => sameRepository(other, added))) throw new MeshError(409, "That repository is one of this workspace's already");
    if (listed.length >= meshWorkspaceLimits.repositories) throw new MeshError(409, `A workspace has at most ${meshWorkspaceLimits.repositories} repositories`);
    return { ...await this.setWorkspace(workspace, repositorySettingKey(id), meshRepositoryValue(added)), repository: added };
  }

  async changeRepository(workspace: string, id: string, change: { lfs?: boolean; ref?: string | null; forbidDefaultBranch?: boolean }): Promise<Announced & { repository: MeshRepository }> {
    const found = workspaceRepositories((await this.#workspace(workspace)).settings).find(item => item.id === id);
    if (!found) throw new MeshError(404, "That workspace has no such repository");
    const { id: _id, lfs, ref, forbidDefaultBranchPush, ...kept } = found;
    const next = {
      ...kept, ...((change.lfs ?? lfs === true) ? { lfs: true as const } : {}), ...((change.forbidDefaultBranch ?? forbidDefaultBranchPush === true) ? { forbidDefaultBranchPush: true as const } : {}),
      ...(change.ref === null ? {} : change.ref !== undefined ? { ref: change.ref } : ref !== undefined ? { ref } : {}),
    };
    const changed = parseMeshRepository(id, meshRepositoryValue(next));
    if (!changed) throw new MeshError(400, "That isn't a branch or tag a repository is read at");
    return { ...await this.setWorkspace(workspace, repositorySettingKey(id), meshRepositoryValue(changed)), repository: changed };
  }

  async removeRepository(workspace: string, id: string): Promise<Announced> {
    if (!workspaceRepositories((await this.#workspace(workspace)).settings).some(item => item.id === id)) throw new MeshError(404, "That workspace has no such repository");
    return this.setWorkspace(workspace, repositorySettingKey(id), null);
  }

  async setSessionSetting<Name extends SessionSettingName>(workspace: string, name: Name, change: unknown): Promise<Announced & { settings: SessionSettings[Name] }> {
    const state = await this.#workspace(workspace);
    let next;
    try { next = sessionSettingChange(state.settings, name, change); }
    catch (error) { throw new MeshError(400, error instanceof Error ? error.message : "Invalid setting"); }
    return { ...await this.setWorkspace(workspace, sessionSettingKey(name), next.value), settings: next.settings as SessionSettings[Name] };
  }

  async setNetwork(workspace: string, policy: unknown): Promise<Announced & { policy: NetworkPolicy }> {
    let parsed: NetworkPolicy;
    try { parsed = parseNetworkPolicy(policy); }
    catch (error) { throw new MeshError(400, error instanceof Error ? error.message : "Invalid network policy"); }
    return { ...await this.setWorkspace(workspace, NETWORK_SETTING, networkSettingValue(parsed)), policy: parsed };
  }

  async rename(workspace: string, name: string): Promise<void> {
    if (!NAME.test(name) || !name.trim()) throw new MeshError(400, "A workspace's name is 1 to 100 characters");
    const { person } = await this.me();
    await this.#workspace(workspace);
    await this.#signed(() => this.store.sign(this.signer, "workspace", { log: workspace, actor: person }, { type: "name", name }));
    void this.announce([workspace]);
  }
}
