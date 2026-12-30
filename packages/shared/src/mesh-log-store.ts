import type { Refusal } from "./log-rules.js";
import { logDigest, logKinds, type LogKindName, type LogSummary } from "./mesh.js";
import type { DeviceSigner } from "./mesh-keys.js";
import { logLimits, LogTooLarge, OPERATION_ID, operationId, parseOperation, signOperation, verifyOperation, type LogEntry, type LogKind, type LogOperation } from "./mesh-log.js";
import type { LogStorage } from "./mesh-storage.js";
import { followPerson, judgeUser, userLog, vouching, type ChainedLog, type FollowedPerson, type PersonChain, type UserAction, type UserFounding, type UserLogState } from "./user-log.js";
import { UnknownRules } from "./log-rules.js";
import { judgeWorkspace, workspaceLog, type WorkspaceAction, type WorkspaceLogState } from "./workspace-log.js";

export type AnyAction = UserAction | WorkspaceAction;
export type AnyEntry = LogEntry<AnyAction>;

const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const PENDING_LIMIT = 1024;
const kinds: Record<LogKindName, LogKind<AnyAction>> = { user: userLog, workspace: workspaceLog };

interface Judged {
  version: number;
  counted: Set<string>;
  idle: Set<string>;
  waiting: string[];
  reasons: Map<string, Refusal>;
  user?: UserLogState;
  workspace?: WorkspaceLogState;
}

interface Held {
  kind: LogKindName;
  entries: Map<string, AnyEntry>;
  stamp: string;
  judged?: Judged;
  digest?: string;
}

export interface Admission {
  added: string[];
  refused: { id: string; reason: Refusal | "invalid" }[];
  waiting: string[];
  missing: string[];
  people: string[];
}

export class RefusedOperation extends Error {
  constructor(readonly reason: Refusal | "invalid" | "waiting") {
    super(reason === "unauthorised" || reason === "founder" || reason === "overridden" ? "This device, or the person it acts for, may not make that change"
      : reason === "device" ? "This device isn't one its person's log vouches for"
        : reason === "browser" ? "A browser's key doesn't make that change: use one of your other devices"
          : reason === "quota" ? "This person has made as many offers, or changes to their own role, as this workspace takes from one member: an owner hands the workspace over to start a new log"
            : "That change can't be made");
  }
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export class LogStore {
  readonly #held = new Map<string, Held>();
  readonly #pending = new Map<string, Map<string, AnyEntry>>();
  readonly #people = new Map<string, { version: number; followed: Promise<FollowedPerson | undefined> }>();
  #version = 0;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: LogStorage) {}

  async #read(log: string, id: string, kind?: LogKindName): Promise<{ kind: LogKindName; entry: AnyEntry } | undefined> {
    try {
      const text = await this.storage.read(log, id);
      if (text === undefined) return undefined;
      const value = recordOf(JSON.parse(text));
      const action = recordOf(recordOf(value?.operation)?.action);
      const found = kind ?? (logKinds as readonly unknown[]).find(name => name === action?.kind) as LogKindName | undefined;
      if (!value || !found || typeof value.signature !== "string" || !SIGNATURE.test(value.signature)) return undefined;
      const operation = parseOperation(value.operation, kinds[found]);
      return await operationId(operation) === id ? { kind: found, entry: { id, operation, signature: value.signature } } : undefined;
    } catch {
      return undefined;
    }
  }

  async #load(log: string): Promise<Held | undefined> {
    if (!OPERATION_ID.test(log)) return undefined;
    let stamp: string | undefined;
    try { stamp = await this.storage.stamp(log); } catch { stamp = undefined; }
    if (stamp === undefined) {
      this.#held.delete(log);
      return undefined;
    }
    let held = this.#held.get(log);
    if (held?.stamp === stamp) return held;
    if (!held) {
      const founding = await this.#read(log, log);
      if (!founding || founding.entry.operation.log !== undefined) return undefined;
      held = { kind: founding.kind, entries: new Map([[log, founding.entry]]), stamp: "" };
    }
    let changed = held.stamp === "";
    for (const id of await this.storage.ids(log)) {
      if (!OPERATION_ID.test(id) || held.entries.has(id)) continue;
      const read = await this.#read(log, id, held.kind);
      if (!read || read.entry.operation.log !== log) continue;
      held.entries.set(id, read.entry);
      changed = true;
    }
    held.stamp = stamp;
    if (changed) this.#changed(log, held);
    return held;
  }

  #changed(log: string, held: Held): void {
    this.#held.set(log, held);
    held.digest = undefined;
    this.#version++;
  }

  async #judge(log: string, kind: LogKindName, entries: Map<string, AnyEntry>): Promise<Judged> {
    const version = this.#version;
    if (kind === "user") {
      const judged = judgeUser(log, entries.values() as Iterable<LogEntry<UserAction>>);
      return { version, counted: judged.counted, idle: judged.idle, waiting: judged.state.waiting, reasons: new Map(judged.state.refused.map(item => [item.id, item.reason])), user: judged.state };
    }
    const people = new Map<string, UserLogState | undefined>();
    for (const entry of entries.values()) {
      const actor = entry.operation.actor;
      if (actor !== undefined && !people.has(actor)) people.set(actor, await this.user(actor).catch(() => undefined));
    }
    const judged = judgeWorkspace(log, entries.values() as Iterable<LogEntry<WorkspaceAction>>, vouching(person => people.get(person), log));
    return { version, counted: judged.counted, idle: judged.idle, waiting: judged.state.waiting, reasons: new Map(judged.state.refused.map(item => [item.id, item.reason])), workspace: judged.state };
  }

  async #judged(log: string): Promise<{ held: Held; judged: Judged } | undefined> {
    const held = await this.#load(log);
    if (!held) return undefined;
    if (held.judged?.version !== this.#version) held.judged = await this.#judge(log, held.kind, held.entries);
    return { held, judged: held.judged };
  }

  get version(): number { return this.#version; }

  async kind(log: string): Promise<LogKindName | undefined> { return (await this.#load(log))?.kind; }

  async userLog(log: string): Promise<UserLogState | undefined> { return (await this.#judged(log))?.judged.user; }

  async #chained(log: string): Promise<ChainedLog | null | undefined> {
    const held = await this.#load(log);
    const founding = held?.entries.get(log);
    if (!held || !founding) return undefined;
    if (held.kind !== "user") return null;
    let state: UserLogState | undefined;
    try { state = await this.userLog(log); } catch (error) { if (!(error instanceof UnknownRules)) throw error; }
    return { log, first: founding.operation.device, founding: founding.operation.action as UserFounding, ...(state ? { state } : {}) };
  }

  async #followed(person: string): Promise<FollowedPerson | undefined> {
    const cached = this.#people.get(person);
    if (cached) {
      let failed = false;
      const known = await cached.followed.catch(() => { failed = true; return undefined; });
      const chain = known?.chain;
      for (const log of chain ? [...chain.logs, ...chain.missing ?? [], ...chain.contested ?? [], ...chain.unknown ?? []] : [person]) await this.#load(log);
      if (!failed && this.#people.get(person) === cached && cached.version === this.#version) return known;
    }
    const current = this.#people.get(person);
    if (current && current !== cached && current.version === this.#version) return current.followed;
    const version = this.#version;
    const followed = (async () => {
      if ((await this.#load(person))?.kind !== "user") return undefined;
      await this.userLog(person);
      return followPerson(person, log => this.#chained(log));
    })();
    if (this.#people.size > 4096) this.#people.clear();
    this.#people.set(person, { version, followed });
    followed.catch(() => { if (this.#people.get(person)?.followed === followed) this.#people.delete(person); });
    return followed;
  }

  async chain(person: string): Promise<PersonChain | undefined> { return (await this.#followed(person))?.chain; }

  async user(person: string): Promise<UserLogState | undefined> { return (await this.#followed(person))?.state; }

  async workspace(log: string): Promise<WorkspaceLogState | undefined> { return (await this.#judged(log))?.judged.workspace; }

  async logs(): Promise<{ id: string; kind: LogKindName }[]> {
    let names: string[];
    try { names = await this.storage.logs(); } catch { return []; }
    const found: { id: string; kind: LogKindName }[] = [];
    for (const id of [...names].sort()) {
      const kind = await this.kind(id);
      if (kind) found.push({ id, kind });
    }
    return found;
  }

  async summary(log: string): Promise<LogSummary | undefined> {
    const held = await this.#load(log);
    if (!held) return undefined;
    held.digest ??= await logDigest(held.entries.keys());
    return { kind: held.kind, count: held.entries.size, digest: held.digest };
  }

  async ids(log: string): Promise<string[]> { return [...((await this.#load(log))?.entries.keys() ?? [])].sort(); }

  async entries(log: string, ids?: readonly string[]): Promise<AnyEntry[]> {
    const held = await this.#load(log);
    if (!held) return [];
    return ids ? ids.flatMap(id => held.entries.get(id) ?? []) : [...held.entries.values()];
  }

  async ancestry(log: string, ids: readonly string[]): Promise<Set<string>> {
    const held = await this.#load(log);
    const found = new Set<string>();
    const stack = ids.filter(id => held?.entries.has(id));
    while (stack.length) {
      const id = stack.pop()!;
      if (found.has(id)) continue;
      found.add(id);
      for (const parent of held!.entries.get(id)?.operation.seen ?? []) if (!found.has(parent)) stack.push(parent);
    }
    return found;
  }

  async actors(log: string): Promise<string[]> {
    const held = await this.#load(log);
    return held ? [...new Set([...held.entries.values()].flatMap(entry => entry.operation.actor ?? []))].sort() : [];
  }

  async counted(log: string): Promise<Set<string>> { return new Set((await this.#judged(log))?.judged.counted); }

  async heads(log: string): Promise<string[]> {
    const found = await this.#judged(log);
    if (!found) return [];
    const { held, judged } = found;
    const seen = new Set<string>();
    const stack = [...judged.counted];
    while (stack.length) {
      for (const parent of held.entries.get(stack.pop()!)?.operation.seen ?? []) {
        if (seen.has(parent)) continue;
        seen.add(parent);
        stack.push(parent);
      }
    }
    return [...judged.counted].filter(id => !seen.has(id)).sort().slice(0, logLimits.seen);
  }

  add(log: string, kind: LogKindName, given: readonly unknown[]): Promise<Admission> {
    const work = this.#queue.then(() => this.#add(log, kind, given));
    this.#queue = work.catch(() => {});
    return work;
  }

  async #add(log: string, kind: LogKindName, given: readonly unknown[]): Promise<Admission> {
    if (!OPERATION_ID.test(log)) throw new Error("Invalid log");
    const held = await this.#load(log);
    if (held && held.kind !== kind) throw new Error("That log is of another kind");
    const refused: Admission["refused"] = [];
    const fresh = new Map<string, AnyEntry>(this.#pending.get(log));
    for (const value of given) {
      try {
        const entry = await verifyOperation(value, kinds[kind]);
        if ((entry.operation.log ?? entry.id) !== log) throw new Error("Another log's operation");
        if (!held?.entries.has(entry.id)) fresh.set(entry.id, entry);
      } catch {
        const id = recordOf(value)?.id;
        refused.push({ id: typeof id === "string" && OPERATION_ID.test(id) ? id : "", reason: "invalid" });
      }
    }
    const candidates = new Map<string, AnyEntry>([...(held?.entries ?? []), ...fresh]);
    const park = (waiting: Iterable<string>) => {
      const parked = new Map<string, AnyEntry>();
      for (const id of waiting) if (fresh.has(id) && parked.size < PENDING_LIMIT) parked.set(id, fresh.get(id)!);
      if (parked.size) this.#pending.set(log, parked); else this.#pending.delete(log);
      return [...parked.keys()].sort();
    };
    if (!candidates.has(log)) return { added: [], refused, waiting: park(fresh.keys()), missing: [log], people: [] };
    if (candidates.size > logLimits.operations) throw new LogTooLarge(candidates.size);

    const judged = await this.#judge(log, kind, candidates);
    const waiting = new Set(judged.waiting);
    const keep = new Set<string>();
    const stack = [...fresh.keys()].filter(id => !waiting.has(id) && judged.counted.has(id) && !judged.idle.has(id));
    while (stack.length) {
      const id = stack.pop()!;
      if (keep.has(id) || !fresh.has(id) || waiting.has(id)) continue;
      keep.add(id);
      stack.push(...fresh.get(id)!.operation.seen);
    }
    const depth = new Map<string, number>();
    const depthOf = (start: string): number => {
      const path = [start];
      while (path.length) {
        const id = path.at(-1)!;
        const parents = fresh.get(id)!.operation.seen.filter(parent => keep.has(parent));
        const unknown = parents.find(parent => !depth.has(parent));
        if (unknown !== undefined) { path.push(unknown); continue; }
        depth.set(id, 1 + Math.max(0, ...parents.map(parent => depth.get(parent)!)));
        path.pop();
      }
      return depth.get(start)!;
    };
    const ordered = [...keep].sort((left, right) => depthOf(left) - depthOf(right) || (left < right ? -1 : 1));
    if (ordered.length) {
      const next: Held = held ?? { kind, entries: new Map(), stamp: "" };
      for (const id of ordered) {
        const entry = fresh.get(id)!;
        await this.storage.write(log, id, JSON.stringify(entry));
        next.entries.set(id, entry);
      }
      const stamp = await this.storage.stamp(log);
      next.stamp = stamp !== undefined && next.entries.size === (await this.storage.ids(log)).length ? stamp : "stale";
      next.judged = undefined;
      this.#changed(log, next);
    }
    for (const id of fresh.keys()) if (!keep.has(id) && !waiting.has(id)) refused.push({ id, reason: judged.reasons.get(id) ?? "unauthorised" });
    const missing = new Set<string>();
    for (const id of waiting) for (const parent of candidates.get(id)?.operation.seen ?? []) if (!candidates.has(parent)) missing.add(parent);
    const people: string[] = [];
    if (kind === "workspace") {
      for (const actor of new Set([...candidates.values()].flatMap(entry => entry.operation.actor ?? []))) {
        if (!await this.kind(actor)) people.push(actor);
        else people.push(...(await this.chain(actor).catch(() => undefined))?.missing ?? []);
      }
    }
    return { added: ordered, refused, waiting: park(waiting), missing: [...missing].sort(), people: [...new Set(people)].sort() };
  }

  async sign<A extends AnyAction>(signer: DeviceSigner, kind: LogKindName, target: { log?: string; actor?: string }, action: A): Promise<LogEntry<A>> {
    const seen = target.log ? await this.heads(target.log) : [];
    if (target.log && !seen.length) throw new Error("This device doesn't hold that log");
    const operation: LogOperation<AnyAction> = {
      ...(target.log ? { log: target.log } : {}), ...(target.actor ? { actor: target.actor } : {}),
      device: signer.device, seen, at: new Date().toISOString(), action,
    };
    const entry = await signOperation(message => signer.sign(message), operation, kinds[kind]);
    const admission = await this.add(target.log ?? entry.id, kind, [entry]);
    if (!admission.added.includes(entry.id)) throw new RefusedOperation(admission.refused.find(item => item.id === entry.id)?.reason ?? "waiting");
    return entry as LogEntry<A>;
  }

  forget(log: string): Promise<void> {
    const work = this.#queue.then(() => this.#forget(log));
    this.#queue = work.catch(() => {});
    return work;
  }

  async #forget(log: string): Promise<void> {
    if (!OPERATION_ID.test(log)) return;
    await this.storage.forget(log);
    this.#held.delete(log);
    this.#pending.delete(log);
    this.#version++;
  }
}
