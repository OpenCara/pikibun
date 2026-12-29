import { Storage } from "nsh";
import { onClearDrafts } from "./drafts";

interface Kept {
  person: string;
  lists: Record<string, { at: number; text: string }>;
}

export interface KeptStore {
  read<T>(person: string, path: string): Promise<T | undefined>;
  keep(person: string, path: string, value: unknown): void;
  retain(person: string, stays: (path: string) => boolean): void;
}

function parse(raw: string | null): Kept | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<Kept> | null;
    if (!value || typeof value.person !== "string" || !value.lists || typeof value.lists !== "object") return null;
    const lists: Kept["lists"] = {};
    for (const [path, item] of Object.entries(value.lists)) {
      if (item && typeof item.text === "string" && typeof item.at === "number") lists[path] = { at: item.at, text: item.text };
    }
    return { person: value.person, lists };
  } catch {
    return null;
  }
}

export function createKeptStore(key: string, most: { lists: number; characters: number }): KeptStore {
  let held: Kept | null = null;
  let reading: Promise<void> | undefined;
  let writing: Promise<unknown> = Promise.resolve();

  async function loaded(): Promise<Kept | null> {
    reading ??= Storage.getItem(key).then(raw => { held ??= parse(raw); }, () => undefined);
    await reading;
    return held;
  }

  function save(kept: Kept): void {
    held = kept;
    const saved = JSON.stringify(kept);
    writing = writing.then(() => Storage.setItem(key, saved)).catch(() => undefined);
  }

  onClearDrafts(() => {
    held = null;
    reading = Promise.resolve();
    writing = writing.then(() => Storage.removeItem(key)).catch(() => undefined);
  });

  return {
    async read<T>(person: string, path: string) {
      const found = await loaded();
      const item = found?.person === person ? found.lists[path] : undefined;
      if (!item) return undefined;
      try { return JSON.parse(item.text) as T; } catch { return undefined; }
    },
    keep(person, path, value) {
      let text: string;
      try { text = JSON.stringify(value); } catch { return; }
      if (text.length > most.characters) return;
      void loaded().then(found => {
        const kept = found?.person === person ? found : { person, lists: {} };
        if (kept.lists[path]?.text === text) return;
        kept.lists[path] = { at: Date.now(), text };
        const newest = Object.entries(kept.lists).sort(([, left], [, right]) => right.at - left.at);
        let size = 0;
        kept.lists = Object.fromEntries(newest.filter(([, item], index) => {
          size += item.text.length;
          return index < most.lists && size <= most.characters;
        }));
        save(kept);
      });
    },
    retain(person, stays) {
      void loaded().then(found => {
        if (!found) return;
        const lists = found.person === person ? Object.fromEntries(Object.entries(found.lists).filter(([path]) => stays(path))) : {};
        if (Object.keys(lists).length !== Object.keys(found.lists).length) save({ person, lists });
      });
    },
  };
}

export const keptLists = createKeptStore("pikibun.keptLists", { lists: 24, characters: 1_500_000 });
export const keptRooms = createKeptStore("pikibun.keptRooms", { lists: 10, characters: 1_000_000 });
