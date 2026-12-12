import { Storage } from "nsh";
import { onClearDrafts } from "./drafts";

const KEY = "pikibun.keptLists";
const MOST_LISTS = 24;
const MOST_CHARACTERS = 1_500_000;

interface KeptLists {
  person: string;
  lists: Record<string, { at: number; text: string }>;
}

let held: KeptLists | null = null;
let reading: Promise<void> | undefined;
let writing: Promise<unknown> = Promise.resolve();

function parse(raw: string | null): KeptLists | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<KeptLists> | null;
    if (!value || typeof value.person !== "string" || !value.lists || typeof value.lists !== "object") return null;
    const lists: KeptLists["lists"] = {};
    for (const [path, item] of Object.entries(value.lists)) {
      if (item && typeof item.text === "string" && typeof item.at === "number") lists[path] = { at: item.at, text: item.text };
    }
    return { person: value.person, lists };
  } catch {
    return null;
  }
}

async function loaded(): Promise<KeptLists | null> {
  reading ??= Storage.getItem(KEY).then(raw => { held ??= parse(raw); }, () => undefined);
  await reading;
  return held;
}

export async function keptList<T>(person: string, path: string): Promise<T | undefined> {
  const found = await loaded();
  const item = found?.person === person ? found.lists[path] : undefined;
  if (!item) return undefined;
  try { return JSON.parse(item.text) as T; } catch { return undefined; }
}

export function keepList(person: string, path: string, value: unknown): void {
  let text: string;
  try { text = JSON.stringify(value); } catch { return; }
  if (text.length > MOST_CHARACTERS) return;
  void loaded().then(found => {
    const kept = found?.person === person ? found : { person, lists: {} };
    if (kept.lists[path]?.text === text) return;
    kept.lists[path] = { at: Date.now(), text };
    const newest = Object.entries(kept.lists).sort(([, left], [, right]) => right.at - left.at);
    let size = 0;
    kept.lists = Object.fromEntries(newest.filter(([, item], index) => {
      size += item.text.length;
      return index < MOST_LISTS && size <= MOST_CHARACTERS;
    }));
    held = kept;
    const saved = JSON.stringify(kept);
    writing = writing.then(() => Storage.setItem(KEY, saved)).catch(() => undefined);
  });
}

onClearDrafts(() => {
  held = null;
  reading = Promise.resolve();
  writing = writing.then(() => Storage.removeItem(KEY)).catch(() => undefined);
});
