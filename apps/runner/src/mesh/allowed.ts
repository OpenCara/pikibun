import { readFile } from "node:fs/promises";
import { agentHostEnvironments, agentReachActions, type AgentHostEnvironment } from "../../../../packages/shared/src/mesh-agent-activity.js";
import type { SessionRole } from "../../../../packages/shared/src/types.js";
import { writePrivate } from "../private-file.js";

const FILE_LIMIT = 8 * 1024 * 1024;
const SAVE_AFTER_MS = 2_000;

export const STARTED = "create";
export const REACHED = "reached:";

export const allowedLimits = {
  entries: 8192,
  agents: 2048,
  listed: 1024,
  keptMs: 7 * 24 * 3_600_000,
  listedMs: 90 * 24 * 3_600_000,
  clocksApartMs: 5 * 60_000,
  titleChars: 100,
} as const;

export type HostEnvironment = AgentHostEnvironment;

export interface AllowedMarks {
  hostEnvironment?: HostEnvironment;
  fromWorkspace?: string;
  fromSession?: string;
  fromTitle?: string;
}

export interface Allowed extends AllowedMarks {
  workspace: string;
  person: string;
  device?: string;
  session?: string;
  title?: string;
  action: string;
  grant?: SessionRole;
}

export interface Allowance extends Allowed {
  hour: string;
  first: string;
  last: string;
  count: number;
}

export interface RefusingChange {
  log: string;
  id: string;
  actor?: string;
  device: string;
  at: string;
}

export type RefusedReason = "device" | "member" | "role" | "owner-left";

export interface Refused extends AllowedMarks {
  workspace: string;
  person: string;
  device?: string;
  session?: string;
  action: string;
  count: number;
  first: string;
  last: string;
  reason: RefusedReason;
  change?: RefusingChange;
  noticed: string;
}

export type Verdict = "allowed" | "gone" | { reason: RefusedReason; change?: RefusingChange };

const text = (value: unknown, most = 200): value is string => typeof value === "string" && value.length > 0 && value.length <= most;
const optional = (value: unknown): boolean => value === undefined || text(value);
const marked = (item: AllowedMarks): boolean => (item.hostEnvironment === undefined || (agentHostEnvironments as readonly unknown[]).includes(item.hostEnvironment))
  && optional(item.fromWorkspace) && optional(item.fromSession) && (item.fromTitle === undefined || text(item.fromTitle, allowedLimits.titleChars));
const marks = (item: AllowedMarks): AllowedMarks => ({ ...(item.hostEnvironment ? { hostEnvironment: item.hostEnvironment } : {}), ...(item.fromWorkspace ? { fromWorkspace: item.fromWorkspace } : {}),
  ...(item.fromSession ? { fromSession: item.fromSession } : {}), ...(item.fromTitle ? { fromTitle: item.fromTitle } : {}) });

export function agentDid(item: Allowed): boolean {
  return item.action === STARTED ? item.hostEnvironment !== undefined || item.fromWorkspace !== undefined
    : item.action.startsWith(REACHED) && (agentReachActions as readonly string[]).includes(item.action.slice(REACHED.length));
}

export function askingTitle(title: string): string {
  const line = title.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
  return line.length <= allowedLimits.titleChars ? line : `${line.slice(0, allowedLimits.titleChars - 1).trimEnd()}…`;
}

function allowance(value: unknown): Allowance | undefined {
  const item = value as Partial<Allowance> | null;
  if (!item || typeof item !== "object" || !text(item.workspace) || !text(item.person) || !optional(item.device) || !optional(item.session) || !text(item.action)
    || !optional(item.grant) || (item.title !== undefined && !text(item.title, allowedLimits.titleChars)) || !marked(item) || !text(item.hour) || !text(item.first) || !text(item.last) || !Number.isSafeInteger(item.count) || item.count! < 0) return undefined;
  return item as Allowance;
}

function refused(value: unknown): Refused | undefined {
  const item = value as Partial<Refused> | null;
  if (!item || typeof item !== "object" || !text(item.workspace) || !text(item.person) || !optional(item.device) || !optional(item.session) || !text(item.action)
    || !marked(item) || !text(item.first) || !text(item.last) || !text(item.reason) || !text(item.noticed) || !Number.isSafeInteger(item.count)) return undefined;
  return item as Refused;
}

const allowanceKey = (item: Allowed, hour: string): string => JSON.stringify([item.workspace, item.person, item.device ?? "", item.session ?? "", item.action, item.grant ?? "",
  item.hostEnvironment ?? "", item.fromWorkspace ?? "", item.fromSession ?? "", hour]);
const latestFirst = (left: { last: string }, right: { last: string }): number => (left.last < right.last ? 1 : left.last > right.last ? -1 : 0);
const refusedKey = (item: Refused): string => JSON.stringify([item.workspace, item.person, item.device ?? "", item.session ?? "", item.action, item.hostEnvironment ?? "", item.fromWorkspace ?? "",
  item.fromSession ?? "", item.reason, item.change?.id ?? ""]);

export class AllowedLedger {
  readonly #entries = new Map<string, Allowance>();
  readonly #agents = new Map<string, Allowance>();
  #dropped?: string;
  readonly #listed = new Map<string, Refused>();
  #loaded?: Promise<void>;
  #timer?: NodeJS.Timeout;
  #saving: Promise<void> = Promise.resolve();
  #dirty = false;

  constructor(private readonly path: string, private readonly now: () => number = Date.now) {}

  load(): Promise<void> {
    this.#loaded ??= (async () => {
      let value: { version?: unknown; allowed?: unknown; agents?: unknown; dropped?: unknown; refused?: unknown };
      try {
        const content = await readFile(this.path, "utf8");
        if (content.length > FILE_LIMIT) return;
        value = JSON.parse(content) as typeof value;
      } catch {
        return;
      }
      if (value?.version !== 1) return;
      for (const item of Array.isArray(value.allowed) ? value.allowed.map(allowance) : []) if (item) this.#entries.set(allowanceKey(item, item.hour), item);
      const agents = Array.isArray(value.agents) ? value.agents.map(allowance) : [...this.#entries.values()].map(item => ({ ...item }));
      for (const item of agents) if (item && agentDid(item)) this.#agents.set(allowanceKey(item, item.hour), item);
      if (text(value.dropped)) this.#dropped = value.dropped;
      for (const item of Array.isArray(value.refused) ? value.refused.map(refused) : []) if (item) this.#listed.set(refusedKey(item), item);
      this.#prune();
    })();
    return this.#loaded;
  }

  #prune(): void {
    const now = this.now();
    for (const items of [this.#entries, this.#agents]) for (const [key, item] of items) if (!(Date.parse(item.last) > now - allowedLimits.keptMs)) items.delete(key);
    if (this.#dropped && !(Date.parse(this.#dropped) > now - allowedLimits.keptMs)) this.#dropped = undefined;
    for (const [key, item] of this.#listed) if (!(Date.parse(item.noticed) > now - allowedLimits.listedMs)) this.#listed.delete(key);
    const oldest = <T>(items: Map<string, T>, most: number, when: (item: T) => string): string | undefined => {
      if (items.size <= most) return undefined;
      const sorted = [...items].sort((left, right) => (when(left[1]) < when(right[1]) ? -1 : 1));
      const gone = sorted.slice(0, items.size - most);
      for (const [key] of gone) items.delete(key);
      return when(gone.at(-1)![1]);
    };
    oldest(this.#entries, allowedLimits.entries, item => item.last);
    this.#dropped = oldest(this.#agents, allowedLimits.agents, item => item.last) ?? this.#dropped;
    oldest(this.#listed, allowedLimits.listed, item => item.noticed);
  }

  #changed(): void {
    this.#dirty = true;
    if (this.#timer) return;
    this.#timer = setTimeout(() => { void this.flush(); }, SAVE_AFTER_MS);
    this.#timer.unref();
  }

  record(item: Allowed, counted = true): void {
    const at = new Date(this.now()).toISOString();
    const hour = at.slice(0, 13);
    const key = allowanceKey(item, hour);
    for (const items of agentDid(item) ? [this.#entries, this.#agents] : [this.#entries]) {
      const held = items.get(key);
      if (held) {
        held.last = at;
        if (counted) held.count++;
        if (item.fromTitle) held.fromTitle = item.fromTitle;
        if (item.title) held.title = item.title;
      } else items.set(key, { ...item, hour, first: at, last: at, count: counted ? 1 : 0 });
    }
    if (this.#entries.size > allowedLimits.entries || this.#agents.size > allowedLimits.agents) this.#prune();
    this.#changed();
  }

  entries(): Allowance[] {
    return [...this.#entries.values()].map(item => ({ ...item }));
  }

  async kept(): Promise<Allowance[]> {
    await this.load();
    this.#prune();
    return [...new Map([...this.#entries, ...this.#agents]).values()].map(item => ({ ...item })).sort(latestFirst);
  }

  async agents(): Promise<{ entries: Allowance[]; dropped?: string }> {
    await this.load();
    this.#prune();
    return { entries: [...this.#agents.values()].map(item => ({ ...item })).sort(latestFirst), ...(this.#dropped ? { dropped: this.#dropped } : {}) };
  }

  async review(judge: (item: Allowance) => Promise<Verdict>): Promise<number> {
    await this.load();
    this.#prune();
    const now = this.now();
    const noticed = new Date(now).toISOString();
    let listed = 0;
    for (const [key, item] of [...this.#entries]) {
      const verdict = await judge(item);
      if (verdict === "allowed") continue;
      this.#entries.delete(key);
      this.#changed();
      if (verdict === "gone") continue;
      const made = verdict.change ? Date.parse(verdict.change.at) : NaN;
      const since = Number.isFinite(made) && made <= now ? made - allowedLimits.clocksApartMs : -Infinity;
      if (Date.parse(item.last) < since) continue;
      const entry: Refused = {
        workspace: item.workspace, person: item.person, ...(item.device ? { device: item.device } : {}), ...(item.session ? { session: item.session } : {}), action: item.action, ...marks(item),
        count: item.count, first: item.first, last: item.last, reason: verdict.reason, ...(verdict.change ? { change: verdict.change } : {}), noticed,
      };
      const held = this.#listed.get(refusedKey(entry));
      if (held) {
        held.count += entry.count;
        if (entry.first < held.first) held.first = entry.first;
        if (entry.last > held.last) held.last = entry.last;
      } else {
        this.#listed.set(refusedKey(entry), entry);
        listed++;
      }
    }
    if (listed) this.#prune();
    return listed;
  }

  async listed(): Promise<Refused[]> {
    await this.load();
    return [...this.#listed.values()].map(item => ({ ...item })).sort(latestFirst);
  }

  async clear(): Promise<number> {
    await this.load();
    const count = this.#listed.size;
    this.#listed.clear();
    if (count) this.#changed();
    return count;
  }

  flush(): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (!this.#dirty) return this.#saving;
    this.#dirty = false;
    const content = JSON.stringify({ version: 1, allowed: [...this.#entries.values()], agents: [...this.#agents.values()], ...(this.#dropped ? { dropped: this.#dropped } : {}), refused: [...this.#listed.values()] });
    this.#saving = this.#saving.then(() => writePrivate(this.path, content, "replace")).then(() => {}, () => {});
    return this.#saving;
  }
}
