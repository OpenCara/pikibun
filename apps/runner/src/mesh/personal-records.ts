import { lstat, mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writePrivate } from "../private-file.js";
import { StateSeal } from "./sealed.js";

export type RemovedRecords = Record<string, string>;

export const REMOVED_FILE = "removed.json";
const DEVICE = /^[A-Za-z0-9_-]{43}$/;
const DAY_MS = 86_400_000;

export const validOrigin = (value: unknown): value is string => typeof value === "string" && DEVICE.test(value);

export interface TombstoneLimits { removed: number; removedDays: number }

export function parseTombstones(value: unknown, name: RegExp, most: number): RemovedRecords | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > most || entries.some(([id, at]) => !name.test(id) || typeof at !== "string" || at.length > 40 || !Number.isFinite(Date.parse(at)))) return undefined;
  return Object.fromEntries(entries) as RemovedRecords;
}

export class Tombstones {
  constructor(private readonly directory: string, private readonly name: RegExp, private readonly limits: TombstoneLimits) {}

  parse(value: unknown): RemovedRecords | undefined {
    return parseTombstones(value, this.name, this.limits.removed);
  }

  async read(now: () => number): Promise<RemovedRecords> {
    let kept: RemovedRecords = {};
    try { kept = this.parse((JSON.parse(await readFile(join(this.directory, REMOVED_FILE), "utf8")) as { removed?: unknown } | null)?.removed) ?? {}; } catch { }
    const oldest = now() - this.limits.removedDays * DAY_MS;
    return Object.fromEntries(Object.entries(kept).filter(([, at]) => Date.parse(at) > oldest));
  }

  async add(ids: RemovedRecords, now: () => number): Promise<void> {
    if (!Object.keys(ids).length) return;
    const all = Object.entries({ ...ids, ...await this.read(now) }).sort(([, left], [, right]) => (left < right ? 1 : -1)).slice(0, this.limits.removed);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writePrivate(join(this.directory, REMOVED_FILE), JSON.stringify({ version: 1, removed: Object.fromEntries(all) }), "replace");
  }
}

export interface RecordKind<T extends { id: string; origin?: string }> {
  readonly id: RegExp;
  readonly limits: TombstoneLimits & { records: number; fileBytes: number };
  parse(id: string, value: unknown): T | undefined;
  order(left: T, right: T): number;
  changedAt?(record: T): string;
}

export interface Merged { added: string[]; replaced: string[]; removed: string[] }

export class Serial {
  #turn: Promise<unknown> = Promise.resolve();

  run<T>(change: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(change, change);
    this.#turn = done.catch(() => undefined);
    return done;
  }
}

export class SealedRecords<T extends { id: string; origin?: string }> {
  readonly directory: string;
  readonly tombstones: Tombstones;
  readonly #seal: StateSeal;
  readonly #serial = new Serial();

  constructor(mesh: string, name: string, private readonly kind: RecordKind<T>) {
    this.directory = join(mesh, name);
    this.#seal = StateSeal.for(dirname(mesh));
    this.tombstones = new Tombstones(this.directory, kind.id, kind.limits);
  }

  serial<R>(change: () => Promise<R>): Promise<R> {
    return this.#serial.run(change);
  }

  #path(id: string): string {
    return join(this.directory, `${id}.json`);
  }

  async list(): Promise<T[]> {
    let names: string[];
    try { names = await readdir(this.directory); } catch { return []; }
    const found: T[] = [];
    for (const name of names.sort()) {
      if (!name.endsWith(".json") || name === REMOVED_FILE) continue;
      const kept = await this.get(name.slice(0, -5));
      if (kept) found.push(kept);
    }
    return found.sort(this.kind.order);
  }

  async get(id: string): Promise<T | undefined> {
    if (!this.kind.id.test(id)) return undefined;
    try {
      const path = this.#path(id);
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size > this.kind.limits.fileBytes) return undefined;
      return this.kind.parse(id, JSON.parse(await this.#seal.read(path)));
    } catch {
      return undefined;
    }
  }

  removed(now: () => number = Date.now): Promise<RemovedRecords> {
    return this.tombstones.read(now);
  }

  async write(record: T, mode: "create" | "replace" = "replace"): Promise<T> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.#seal.write(this.#path(record.id), JSON.stringify({ version: 1, ...record }), mode);
    return record;
  }

  async drop(id: string, now: () => number): Promise<boolean> {
    if (!this.kind.id.test(id) || !(await lstat(this.#path(id)).then(stat => stat.isFile(), () => false))) return false;
    await this.tombstones.add({ [id]: new Date(now()).toISOString() }, now);
    try {
      await unlink(this.#path(id));
    } catch {
      return false;
    }
    return true;
  }

  insert(record: T): Promise<T> {
    return this.serial(async () => {
      if ((await this.list()).length >= this.kind.limits.records) throw new RecordsFull();
      return this.write(record, "create");
    });
  }

  remove(id: string, now: () => number = Date.now): Promise<boolean> {
    return this.serial(() => this.drop(id, now));
  }

  merge(theirs: readonly T[], removed: RemovedRecords, now: () => number = Date.now, keep?: (mine: T, theirs: T) => T, admits?: () => Promise<boolean>): Promise<Merged> {
    return this.serial(async () => {
      if (admits && !await admits()) return { added: [], replaced: [], removed: [] };
      const gone = { ...await this.tombstones.read(now), ...removed };
      const mine = await this.list();
      await this.tombstones.add(removed, now);
      const dropped: string[] = [];
      for (const kept of mine) {
        if (gone[kept.id] === undefined) continue;
        await unlink(this.#path(kept.id)).catch(() => {});
        dropped.push(kept.id);
      }
      const added: string[] = [];
      const replaced: string[] = [];
      let count = mine.length - dropped.length;
      const changed = this.kind.changedAt;
      for (const record of theirs) {
        if (gone[record.id] !== undefined) continue;
        const current = mine.find(item => item.id === record.id);
        if (current) {
          if (!changed || changed(record) <= changed(current)) continue;
          await this.write(keep ? keep(current, record) : record);
          replaced.push(record.id);
          continue;
        }
        if (count >= this.kind.limits.records) continue;
        await this.write(record);
        added.push(record.id);
        count++;
      }
      return { added, replaced, removed: dropped };
    });
  }

  keepOnly(origin: string): Promise<string[]> {
    return this.serial(async () => {
      const dropped: string[] = [];
      for (const kept of await this.list()) {
        if (kept.origin === undefined || kept.origin === origin) continue;
        await unlink(this.#path(kept.id)).catch(() => {});
        dropped.push(kept.id);
      }
      return dropped;
    });
  }
}

export class RecordsFull extends Error {}
