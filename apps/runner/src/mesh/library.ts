import { randomBytes } from "node:crypto";
import { bundleOfferName, bundleOfferValue, offeredBundle, type OfferedBundle } from "../../../../packages/shared/src/mesh-offers.js";
import { SealedRecords, validOrigin, type RemovedRecords } from "./personal-records.js";

export const LIBRARY_DIRECTORY = "library";
export const LIBRARY_ID = /^[0-9a-f]{16}$/;
export const libraryLimits = Object.freeze({ items: 80, fileBytes: 64 * 1024, removed: 512, removedDays: 90 });

export interface LibraryItem extends OfferedBundle {
  id: string;
  addedAt: string;
  origin?: string;
}

export interface LibrarySummary extends OfferedBundle {
  id: string;
  addedAt: string;
}

export class LibraryFull extends Error {}

function parsed(id: string, value: unknown): LibraryItem | undefined {
  if (!LIBRARY_ID.test(id) || !value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { version, id: named, addedAt, origin, ...rest } = value as Record<string, unknown>;
  if ((version !== undefined && version !== 1) || named !== id || typeof addedAt !== "string" || addedAt.length > 40 || !Number.isFinite(Date.parse(addedAt))
    || (origin !== undefined && !validOrigin(origin)) || (rest.kind !== "skill" && rest.kind !== "plugin")) return undefined;
  let name: string;
  try { name = bundleOfferName(rest.kind, String(rest.name)); } catch { return undefined; }
  const bundle = offeredBundle({ name, value: rest as never });
  return bundle ? { id, ...bundle, addedAt, ...(origin !== undefined ? { origin: origin as string } : {}) } : undefined;
}

export function parseLibrary(value: unknown): LibraryItem[] | undefined {
  if (!Array.isArray(value) || value.length > libraryLimits.items) return undefined;
  const found = value.map(item => parsed(typeof (item as { id?: unknown } | null)?.id === "string" ? (item as { id: string }).id : "", item));
  return found.every(item => item !== undefined) ? found as LibraryItem[] : undefined;
}

export const librarySummary = (item: LibraryItem): LibrarySummary => ({
  id: item.id, kind: item.kind, name: item.name, description: item.description, digest: item.digest, bytes: item.bytes,
  skills: item.skills.map(skill => ({ ...skill })), addedAt: item.addedAt,
});

const same = (left: Pick<OfferedBundle, "kind" | "name">, right: Pick<OfferedBundle, "kind" | "name">) =>
  left.kind === right.kind && left.name.toLowerCase() === right.name.toLowerCase();

const newer = (left: LibraryItem, right: LibraryItem) => left.addedAt > right.addedAt || (left.addedAt === right.addedAt && left.id > right.id);

export class HostLibrary {
  readonly #records: SealedRecords<LibraryItem>;

  constructor(mesh: string) {
    this.#records = new SealedRecords(mesh, LIBRARY_DIRECTORY, {
      id: LIBRARY_ID, limits: { records: libraryLimits.items, fileBytes: libraryLimits.fileBytes, removed: libraryLimits.removed, removedDays: libraryLimits.removedDays },
      parse: parsed, order: (left, right) => (left.kind !== right.kind ? (left.kind === "skill" ? -1 : 1) : left.name < right.name ? -1 : left.name > right.name ? 1 : 0),
    });
  }

  list(): Promise<LibraryItem[]> {
    return this.#records.list();
  }

  async has(digest: string): Promise<boolean> {
    return (await this.list()).some(item => item.digest === digest);
  }

  removed(now: () => number = Date.now): Promise<RemovedRecords> {
    return this.#records.removed(now);
  }

  async merge(theirs: readonly LibraryItem[], removed: RemovedRecords, now: () => number = Date.now): Promise<{ added: string[]; removed: string[] }> {
    const superseded = await this.#records.serial(async () => {
      const gone = { ...await this.#records.tombstones.read(now), ...removed };
      const coming = theirs.filter(item => gone[item.id] === undefined);
      const dropped: string[] = [];
      for (const item of await this.list()) {
        if (coming.some(other => other.id !== item.id && same(other, item) && newer(other, item)) && await this.#records.drop(item.id, now)) dropped.push(item.id);
      }
      return dropped;
    });
    const merged = await this.#records.merge(theirs, removed, now);
    const replaced = await this.#records.serial(async () => {
      const kept = await this.list();
      const dropped: string[] = [];
      for (const item of kept) {
        if (kept.some(other => other.id !== item.id && same(other, item) && newer(other, item)) && await this.#records.drop(item.id, now)) dropped.push(item.id);
      }
      return dropped;
    });
    return { added: merged.added.filter(id => !replaced.includes(id)), removed: [...superseded, ...merged.removed, ...replaced] };
  }

  add(bundle: OfferedBundle, now: () => number = Date.now, origin?: string): Promise<LibraryItem> {
    const value = bundleOfferValue(bundle) as unknown as OfferedBundle;
    return this.#records.serial(async () => {
      const kept = await this.list();
      const replaced = kept.filter(item => same(item, value));
      if (!replaced.length && kept.length >= libraryLimits.items) throw new LibraryFull(`A person's library holds at most ${libraryLimits.items} skills and plugins`);
      const latest = replaced.reduce((at, item) => (item.addedAt > at ? item.addedAt : at), "");
      const stamp = new Date(now()).toISOString();
      const addedAt = latest && stamp <= latest ? new Date(Date.parse(latest) + 1).toISOString() : stamp;
      for (const item of replaced) await this.#records.drop(item.id, now);
      return this.#records.write({ id: randomBytes(8).toString("hex"), ...value, addedAt, ...(origin !== undefined ? { origin } : {}) }, "create");
    });
  }

  remove(id: string, now: () => number = Date.now): Promise<boolean> {
    return this.#records.remove(id, now);
  }
}
