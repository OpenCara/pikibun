import { createHash, randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readFile, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { isAbsolute, join } from "node:path";
import { settingKey, settingValue, type Json } from "../../../../packages/shared/src/log-rules.js";
import {
  encodeMeshCode, invitedRoles, logDigest, meshLimits,
  type LogSummary, type MeshAddress, type MeshCode, type MeshLogRequest, type MeshRequest, type MeshResponse,
} from "../../../../packages/shared/src/mesh.js";
import { logLimits, OPERATION_ID } from "../../../../packages/shared/src/mesh-log.js";
import { USER_RULES, userLogLimits, type UserDevice, type UserLogState } from "../../../../packages/shared/src/user-log.js";
import { successorFounding, WORKSPACE_RULES, type MemberRole, type WorkspaceLogState } from "../../../../packages/shared/src/workspace-log.js";
import type { WorkspaceRole } from "../../../../packages/shared/src/types.js";
import { FailureLog, type LogLine } from "../failure-log.js";
import { createFilled, writePrivate } from "../identity.js";
import { publicKeyOfSecret, signingKey } from "./device-key.js";
import { MeshError, type MeshEndpoint } from "./endpoint.js";
import { RefusedOperation, type LogStore, type Signer } from "./log-store.js";

const PERSON_FILE = "person.json";
const FOLLOW_FILE = "follow.json";
const OFFER_MINUTES = 15;
const ANNOUNCE_TIMEOUT = 8_000;
const PULL_TIMEOUT = 30_000;
const JOIN_TIMEOUT = 60_000;
const SYNC_PEERS = 8;
const ANSWER_BUDGET = Math.floor(meshLimits.answerBytes * 0.8);
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const RECOVERY_CHARACTERS = 32;
const NAME = /^[^\x00-\x1f\x7f]{1,100}$/;

export interface Offer {
  kind: "enrol" | "join";
  expiresAt: string;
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

export interface KeptWorkspace {
  id: string;
  name: string;
  role?: WorkspaceRole;
  members: number;
  continues?: string;
  continued?: string;
  choose?: string[];
}

export async function recoverySaved(directory: string): Promise<boolean> {
  try {
    const value = JSON.parse(await readFile(join(directory, PERSON_FILE), "utf8")) as { log?: unknown };
    return typeof value?.log === "string" && OPERATION_ID.test(value.log) && (await lstat(join(directory, `recovery-${value.log}.txt`))).isFile();
  } catch {
    return false;
  }
}

export function newRecoveryCode(): string {
  const bytes = randomBytes(RECOVERY_CHARACTERS);
  const characters = Array.from(bytes, byte => CROCKFORD[byte & 31]!);
  return Array.from({ length: RECOVERY_CHARACTERS / 4 }, (_, group) => characters.slice(group * 4, group * 4 + 4).join("")).join("-");
}

export function normalRecoveryCode(text: string): string | undefined {
  const characters = text.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return characters.length === RECOVERY_CHARACTERS && [...characters].every(character => CROCKFORD.includes(character)) ? characters : undefined;
}

export async function recoverySigner(code: string): Promise<Signer> {
  const normal = normalRecoveryCode(code);
  if (!normal) throw new MeshError(400, "That isn't a recovery code: it is 32 letters and digits, in groups of four");
  const secret = createHash("sha256").update(`pikibun recovery v1\n${normal}`).digest();
  return { device: await publicKeyOfSecret(secret), key: await signingKey(secret) };
}

function shuffled<T>(items: readonly T[]): T[] {
  return items.map(item => ({ item, key: Math.random() })).sort((left, right) => left.key - right.key).map(entry => entry.item);
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, index * size + size));
}

export class MeshLogs {
  readonly #failures: FailureLog;
  readonly #readers = new Map<string, {
    version: number;
    devices: Map<string, { full: boolean; until: string[] }>;
    views: Map<string, { summary: LogSummary; ids: string[]; only: Set<string> }>;
  }>();
  #person?: string;
  #pulling: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(readonly directory: string, readonly store: LogStore, private readonly signer: Signer, private readonly endpoint: MeshEndpoint | undefined,
    private readonly options: { name?: string; log?: LogLine; pulled?: () => void } = {}) {
    if (!isAbsolute(directory)) throw new Error("The mesh's directory must be an absolute path");
    this.#failures = new FailureLog(options.log);
  }

  get device(): string { return this.signer.device; }

  #reach(): MeshEndpoint {
    if (!this.endpoint) throw new MeshError(503, "This needs the host's endpoint, which isn't open");
    return this.endpoint;
  }

  savedPerson(): Promise<string | undefined> { return this.#savedPerson(); }

  close(): void { this.#closed = true; }

  async #path(...parts: string[]): Promise<string> {
    const folder = join(this.directory, ...parts.slice(0, -1));
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const stat = await lstat(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${folder} must be a directory`);
    if (process.platform !== "win32") await chmod(folder, 0o700);
    return join(folder, parts.at(-1)!);
  }

  async #savedPerson(): Promise<string | undefined> {
    try {
      const value = JSON.parse(await readFile(join(this.directory, PERSON_FILE), "utf8")) as { version?: unknown; log?: unknown };
      return value?.version === 1 && typeof value.log === "string" && OPERATION_ID.test(value.log) ? value.log : undefined;
    } catch {
      return undefined;
    }
  }

  recoveryPath(person: string): string { return join(this.directory, `recovery-${person}.txt`); }

  async person(): Promise<string> {
    const saved = await this.#savedPerson();
    if (saved && await this.store.user(saved)) return this.#person = saved;
    if (saved) throw new MeshError(500, "This host's own log is missing from its state directory");
    const code = newRecoveryCode();
    const recovery = await recoverySigner(code);
    const founding = await this.store.sign(this.signer, "user", {}, {
      type: "found", kind: "user", rules: USER_RULES, nonce: randomBytes(18).toString("base64url"),
      device: { kind: "host", name: this.#deviceName() }, recovery: recovery.device,
    });
    await createFilled(await this.#path(`recovery-${founding.id}.txt`), `${code}\n`);
    if (await createFilled(await this.#path(PERSON_FILE), JSON.stringify({ version: 1, log: founding.id }))) return this.#person = founding.id;
    await unlink(this.recoveryPath(founding.id)).catch(() => {});
    await this.store.forget(founding.id);
    const winner = await this.#savedPerson();
    if (!winner) throw new MeshError(500, "This host's person couldn't be recorded");
    return this.#person = winner;
  }

  #deviceName(): string {
    const name = (this.options.name ?? hostname()).replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, userLogLimits.name);
    return name || "Host";
  }

  async me(): Promise<{ person: string; state: UserLogState }> {
    const person = this.#person ?? await this.person();
    const state = await this.store.user(person);
    if (!state) throw new MeshError(500, "This host's own log is missing from its state directory");
    return { person, state };
  }

  async #workspace(log: string): Promise<WorkspaceLogState> {
    const state = await this.store.workspace(log);
    if (!state) throw new MeshError(404, "This host doesn't keep that workspace");
    return state;
  }

  async #people(log: string, state?: WorkspaceLogState): Promise<string[]> {
    const current = state ?? await this.store.workspace(log);
    if (!current) return [];
    return [...new Set([...Object.keys(current.roles), ...Object.keys(current.grants), ...await this.store.actors(log)])].sort();
  }

  async #reader(log: string, peer: string): Promise<{ full: boolean; until: string[] } | undefined> {
    let cached = this.#readers.get(log);
    if (cached?.version !== this.store.version) {
      const devices = new Map<string, { full: boolean; until: string[] }>();
      const state = await this.store.workspace(log);
      for (const person of state ? new Set([...Object.keys(state.roles), ...Object.keys(state.grants)]) : []) {
        for (const device of (await this.store.user(person))?.devices ?? []) {
          const reader = devices.get(device.key) ?? { full: false, until: [] };
          if (state!.roles[person]) reader.full = true; else if (state!.grants[person]) reader.until.push(state!.grants[person]!);
          devices.set(device.key, reader);
        }
      }
      cached = { version: this.store.version, devices, views: new Map() };
      this.#readers.set(log, cached);
    }
    return cached.devices.get(peer);
  }

  async #view(log: string, peer: string): Promise<{ summary: LogSummary; ids: string[]; only?: Set<string> } | undefined> {
    const summary = await this.store.summary(log);
    if (!summary) return undefined;
    if (summary.kind === "user") return { summary, ids: await this.store.ids(log) };
    const reader = await this.#reader(log, peer);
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

  async answer(request: MeshLogRequest, peer: string): Promise<MeshResponse> {
    if (request.type === "logs") {
      const summaries: Record<string, LogSummary> = {};
      for (const log of request.logs) {
        const view = await this.#view(log, peer);
        if (view?.ids.length) summaries[log] = view.summary;
      }
      return { type: "logs", summaries };
    }
    if (request.type === "log-ids") {
      const view = await this.#view(request.log, peer);
      if (!view) throw new MeshError(404, "This host doesn't keep that log for you");
      const from = request.after === undefined ? 0 : view.ids.findIndex(id => id > request.after!);
      const page = from < 0 ? [] : view.ids.slice(from, from + meshLimits.logIds);
      return { type: "log-ids", ids: page, more: from >= 0 && from + page.length < view.ids.length };
    }
    if (request.type === "log-ops") {
      const view = await this.#view(request.log, peer);
      if (!view) throw new MeshError(404, "This host doesn't keep that log for you");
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
      if (request.address.device !== peer) throw new MeshError(400, "That address isn't the asking device's own");
      const kept: string[] = [];
      for (const log of request.logs) if (await this.store.kind(log)) kept.push(log);
      if (kept.length) {
        void this.pull(request.address, kept).then(() => this.#fetchSuccessors([request.address])).then(() => this.confirm())
          .catch(error => this.#failures.report("Pulling a changed log failed", error)).then(() => this.options.pulled?.());
      }
      return { type: "ok" };
    }
    if (request.type === "kept") {
      const { state } = await this.me();
      if (!state.devices.some(device => device.key === peer)) throw new MeshError(403, "Only a person's own devices are told which workspaces a host keeps");
      return { type: "kept", logs: (await this.store.logs()).filter(log => log.kind === "workspace").map(log => log.id).slice(0, meshLimits.logs) };
    }
    if (request.type === "enrol") return this.#enrol(request, peer);
    return this.#admit(request, peer);
  }

  async #offer(offer: Offer): Promise<string> {
    const secret = randomBytes(24).toString("base64url");
    const name = createHash("sha256").update(secret).digest("base64url");
    await createFilled(await this.#path("offers", `${name}.json`), JSON.stringify({ version: 1, ...offer }));
    return secret;
  }

  offered(secret: string): Promise<boolean> {
    return lstat(join(this.directory, "offers", `${createHash("sha256").update(secret).digest("base64url")}.json`)).then(() => true, () => false);
  }

  async #take(secret: string, kind: Offer["kind"]): Promise<Offer> {
    const path = join(this.directory, "offers", `${createHash("sha256").update(secret).digest("base64url")}.json`);
    const refused = new MeshError(403, "That code isn't valid here, was used already, or is too old. Ask for a new one");
    let offer: Offer & { version?: unknown };
    try { offer = JSON.parse(await readFile(path, "utf8")) as Offer & { version?: unknown }; } catch { throw refused; }
    if (offer?.version !== 1 || offer.kind !== kind || typeof offer.expiresAt !== "string") throw refused;
    try { await unlink(path); } catch { throw refused; }
    if (!(Date.parse(offer.expiresAt) > Date.now())) throw refused;
    return offer;
  }

  async #enrol(request: Extract<MeshRequest, { type: "enrol" }>, peer: string): Promise<MeshResponse> {
    await this.#take(request.secret, "enrol");
    const { person } = await this.me();
    const until = request.kind === "browser" ? { until: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString() } : {};
    await this.#signed(() => this.store.sign(this.signer, "user", { log: person }, { type: "enrol", device: peer, kind: request.kind, name: request.name, ...until }));
    void this.announce([person]);
    return { type: "enrolled", person };
  }

  async #admit(request: Extract<MeshRequest, { type: "join" }>, peer: string): Promise<MeshResponse> {
    if (request.address.device !== peer) throw new MeshError(400, "That address isn't the asking device's own");
    const offer = await this.#take(request.secret, "join");
    const { person } = await this.me();
    await this.pull(request.address, [request.person]);
    const joining = await this.store.user(request.person);
    if (!joining?.devices.some(device => device.key === peer)) throw new MeshError(403, "The asking device isn't one of that person's");
    const workspace = offer.workspace!;
    const role = offer.role!;
    if (!(await this.#workspace(workspace)).roles[request.person]) {
      await this.#signed(() => this.store.sign(this.signer, "workspace", { log: workspace, actor: person }, { type: "role", member: request.person, role }));
    }
    void this.announce([workspace]);
    return { type: "joined", workspace, role };
  }

  async #signed<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) {
      if (error instanceof RefusedOperation) throw new MeshError(403, error.message);
      throw error;
    }
  }

  pull(from: MeshAddress, logs: readonly string[]): Promise<number> {
    const work = this.#pulling.then(() => this.#pull(from, [...new Set(logs)], 0));
    this.#pulling = work.catch(() => {});
    return work;
  }

  async #pull(from: MeshAddress, logs: string[], depth: number): Promise<number> {
    let added = 0;
    for (const batch of chunks(logs, meshLimits.logs)) {
      if (this.#closed || !batch.length) break;
      const { summaries } = await this.#reach().ask(from, { type: "logs", logs: batch }, "logs", { timeoutMs: PULL_TIMEOUT });
      for (const log of batch) {
        const theirs = summaries[log];
        if (theirs) added += await this.#pullLog(from, log, theirs, depth);
      }
    }
    return added;
  }

  async #pullLog(from: MeshAddress, log: string, theirs: LogSummary, depth: number): Promise<number> {
    const mine = await this.store.summary(log);
    if (mine && (mine.kind !== theirs.kind || mine.digest === theirs.digest)) return 0;
    const have = new Set(await this.store.ids(log));
    const wanted: string[] = [];
    for (let after: string | undefined, pages = 0; pages <= logLimits.operations / meshLimits.logIds + 1; pages++) {
      const page = await this.#reach().ask(from, { type: "log-ids", log, ...(after === undefined ? {} : { after }) }, "log-ids", { timeoutMs: PULL_TIMEOUT });
      for (const id of page.ids) if (!have.has(id)) wanted.push(id);
      after = page.ids.at(-1);
      if (!page.more || after === undefined) break;
    }
    const fetched: unknown[] = [];
    let queue = wanted.slice(0, logLimits.operations);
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
      if (actors.size) await this.#pull(from, [...actors], 1);
    }
    let admission = await this.store.add(log, theirs.kind, fetched);
    if (admission.people.length && depth === 0) {
      await this.#pull(from, admission.people, 1);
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

  async announce(logs: readonly string[], people: readonly string[] = []): Promise<Announced> {
    return this.#tell(await this.peers(logs, people), logs);
  }

  async #tell(peers: readonly MeshAddress[], logs: readonly string[]): Promise<Announced> {
    if (!this.endpoint || this.#closed) return { peers: 0, reached: 0 };
    const address = this.#reach().address();
    const results = await Promise.all(peers.map(peer => this.#reach().ask(peer, { type: "log-changed", logs: [...logs].slice(0, meshLimits.logs), address }, "ok", { timeoutMs: ANNOUNCE_TIMEOUT })
      .then(() => true, () => false)));
    return { peers: peers.length, reached: results.filter(Boolean).length };
  }

  async publish(address: MeshAddress): Promise<void> {
    const { person, state } = await this.me();
    const mine = state.devices.find(device => device.key === this.device);
    const reached = address.relay ? { relay: address.relay } : address.direct?.length ? { direct: [...address.direct].sort() } : {};
    const published = mine?.address ? { ...(mine.address.relay ? { relay: mine.address.relay } : {}), ...(mine.address.direct ? { direct: [...mine.address.direct].sort() } : {}) } : {};
    if (!mine || JSON.stringify(reached) === JSON.stringify(published)) return;
    await this.store.sign(this.signer, "user", { log: person }, { type: "address", ...reached });
    void this.announce([person]);
  }

  async sync(): Promise<{ peers: number; reached: number; added: number }> {
    const { person } = await this.me();
    const logs = await this.store.logs();
    const workspaces = logs.filter(log => log.kind === "workspace").map(log => log.id);
    let [peers, reached, added] = [0, 0, 0];
    const from = async (address: MeshAddress, wanted: string[]) => {
      peers++;
      try {
        added += await this.pull(address, wanted);
        reached++;
      } catch (error) {
        if (!(error instanceof MeshError)) this.#failures.report("Syncing a log failed", error);
      }
    };
    for (const address of shuffled(await this.peers([person])).slice(0, SYNC_PEERS)) {
      const theirs = await this.#reach().ask(address, { type: "kept" }, "kept", { timeoutMs: ANNOUNCE_TIMEOUT }).then(answer => answer.logs, () => []);
      await from(address, [person, ...new Set([...workspaces, ...theirs])]);
      for (const workspace of theirs) added += await this.pull(address, await this.#people(workspace)).catch(() => 0);
    }
    for (const workspace of workspaces) {
      for (const address of shuffled(await this.peers([workspace])).slice(0, SYNC_PEERS)) await from(address, [workspace, ...await this.#people(workspace)]);
    }
    await this.#fetchSuccessors();
    await this.confirm();
    return { peers, reached, added };
  }

  async confirm(): Promise<void> {
    const { person, state } = await this.me();
    const changed: string[] = [];
    if (state.devices[0]?.key === this.device) {
      for (const device of state.leaving) {
        await this.store.sign(this.signer, "user", { log: person }, { type: "remove", device, kept: {} }).then(() => changed.push(person), () => {});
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

  async enrolCode(): Promise<string> {
    const { person } = await this.me();
    const secret = await this.#offer({ kind: "enrol", expiresAt: new Date(Date.now() + OFFER_MINUTES * 60_000).toISOString() });
    return encodeMeshCode({ kind: "enrol", address: this.#reach().address(), secret, person });
  }

  async #adopt(person: string): Promise<void> {
    const state = await this.store.user(person);
    if (!state?.devices.some(device => device.key === this.device)) throw new MeshError(502, "The other device answered, but its log doesn't list this host");
    await writePrivate(await this.#path(PERSON_FILE), JSON.stringify({ version: 1, log: person }), "replace");
    this.#person = person;
    if (this.endpoint) await this.publish(this.endpoint.address()).catch(error => this.#failures.report("Recording this host's address in its person's log failed", error));
  }

  async enrolWith(code: Extract<MeshCode, { kind: "enrol" }>): Promise<string> {
    const answer = await this.#reach().ask(code.address, { type: "enrol", secret: code.secret, kind: "host", name: this.#deviceName() }, "enrolled", { timeoutMs: JOIN_TIMEOUT });
    if (answer.person !== code.person) throw new MeshError(502, "The other device enrolled this host for another person than the code names");
    await this.pull(code.address, [code.person]);
    await this.#adopt(code.person);
    return code.person;
  }

  async recover(code: string, person: string, from: MeshAddress): Promise<string> {
    const recovery = await recoverySigner(code);
    await this.pull(from, [person]);
    const state = await this.store.user(person);
    if (!state) throw new MeshError(404, "That host doesn't keep that person's log");
    if (state.recovery !== recovery.device) throw new MeshError(403, "That isn't this person's recovery code");
    if (!state.devices.some(device => device.key === this.device)) {
      await this.#signed(() => this.store.sign(recovery, "user", { log: person }, { type: "enrol", device: this.device, kind: "host", name: this.#deviceName() }));
    }
    await this.#adopt(person);
    void this.announce([person]);
    return person;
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

  async removeDevice(device: string, signer: Signer = this.signer): Promise<Announced> {
    const { person } = await this.me();
    const logs = [person, ...(await this.store.logs()).filter(log => log.kind === "workspace").map(log => log.id)];
    const peers = await this.peers(logs);
    await this.#signed(async () => this.store.sign(signer, "user", { log: person }, { type: "remove", device, kept: await this.#kept() }));
    return this.#tell(peers, logs);
  }

  async set(key: string, value: Json): Promise<void> {
    const { person } = await this.me();
    await this.#signed(() => this.store.sign(this.signer, "user", { log: person }, { type: "setting", key, value }));
    void this.announce([person]);
  }

  async #chosen(): Promise<Record<string, string>> {
    try {
      const value = JSON.parse(await readFile(join(this.directory, FOLLOW_FILE), "utf8")) as { version?: unknown; chosen?: unknown };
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
    for (const log of await this.store.logs()) {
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
    const { person } = await this.me();
    const state = await this.#workspace(workspace);
    if (state.founder !== person) throw new MeshError(403, "Only a workspace's first owner hands it over");
    if (state.successors.length) throw new MeshError(409, "This workspace was handed over already");
    let founding;
    try { founding = successorFounding(state, { founder: member, nonce: randomBytes(18).toString("base64url"), former }); }
    catch (error) { throw new MeshError(400, error instanceof Error ? error.message : "That workspace can't be handed over"); }
    const successor = await this.#signed(() => this.store.sign(this.signer, "workspace", { actor: person }, founding));
    await this.#signed(() => this.store.sign(this.signer, "workspace", { log: workspace, actor: person }, { type: "succeed", successor: successor.id }));
    return { successor: successor.id, ...await this.announce([workspace]) };
  }

  async follow(workspace: string, successor: string): Promise<void> {
    const state = await this.#workspace(workspace);
    if (!state.successors.includes(successor)) throw new MeshError(400, "That isn't one of the logs this workspace's first owner said it continues as");
    if ((await this.store.workspace(successor))?.predecessor?.log !== workspace) throw new MeshError(404, "This host doesn't keep that successor: its hosts give it only to its members");
    await writePrivate(await this.#path(FOLLOW_FILE), JSON.stringify({ version: 1, chosen: { ...await this.#chosen(), [workspace]: successor } }), "replace");
  }

  async importWorkspace(name: string, source: { server: string; workspace: string; exportedAt: string }): Promise<string> {
    const { person } = await this.me();
    if (!NAME.test(name) || !name.trim()) throw new MeshError(400, "A workspace's name is 1 to 100 characters");
    const founding = await this.store.sign(this.signer, "workspace", { actor: person }, {
      type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce: randomBytes(18).toString("base64url"), name, founder: person,
      settings: { "import.source": source },
    });
    return founding.id;
  }

  async foundWorkspace(name: string): Promise<string> {
    if (!NAME.test(name) || !name.trim()) throw new MeshError(400, "A workspace's name is 1 to 100 characters");
    const { person } = await this.me();
    const founding = await this.store.sign(this.signer, "workspace", { actor: person }, {
      type: "found", kind: "workspace", rules: WORKSPACE_RULES, nonce: randomBytes(18).toString("base64url"), name, founder: person,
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
    const { person } = await this.me();
    const mine = (await this.#workspace(workspace)).roles[person];
    if (mine !== "owner" && !(mine === "admin" && role !== "admin")) throw new MeshError(403, "Only an owner invites an admin, and only owners and admins invite anyone");
    const secret = await this.#offer({ kind: "join", workspace, role, expiresAt: new Date(Date.now() + OFFER_MINUTES * 60_000).toISOString() });
    return encodeMeshCode({ kind: "join", address: this.#reach().address(), secret, workspace });
  }

  async join(code: Extract<MeshCode, { kind: "join" }>): Promise<{ workspace: string; role: WorkspaceRole }> {
    const { person } = await this.me();
    const answer = await this.#reach().ask(code.address, { type: "join", secret: code.secret, person, address: this.#reach().address() }, "joined", { timeoutMs: JOIN_TIMEOUT });
    if (answer.workspace !== code.workspace) throw new MeshError(502, "The other host added you to another workspace than the code names");
    await this.pull(code.address, [code.workspace]);
    await this.pull(code.address, await this.#people(code.workspace));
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

  async rename(workspace: string, name: string): Promise<void> {
    if (!NAME.test(name) || !name.trim()) throw new MeshError(400, "A workspace's name is 1 to 100 characters");
    const { person } = await this.me();
    await this.#workspace(workspace);
    await this.#signed(() => this.store.sign(this.signer, "workspace", { log: workspace, actor: person }, { type: "name", name }));
    void this.announce([workspace]);
  }
}
