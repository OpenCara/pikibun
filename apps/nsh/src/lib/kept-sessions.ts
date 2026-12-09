import { Storage } from "nsh";
import { keptLongEnough, stillKept, type CachedView } from "../shared";
import { onClearDrafts } from "./drafts";
import { chooseShelf, forgetStoredViews, keptId, utf8Bytes, type KeptShelf, type ShelfKind } from "./kept-shelves";

const KEY = "pikibun.keptSessions";
const WRITE_AFTER_MS = 5_000;

interface Entry {
  at: number;
  bytes: number;
  hash: string;
}

interface KeptIndex {
  person: string;
  shelf: ShelfKind;
  sessions: Record<string, Entry>;
}

let chosen: Promise<KeptShelf> | undefined;
let held: KeptIndex | null = null;
let reading: Promise<void> | undefined;
let saved: string | null | undefined;
let turn: Promise<unknown> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;
const pending = new Map<string, { person: string; value: CachedView | null }>();

const shelf = (): Promise<KeptShelf> => (chosen ??= chooseShelf().catch(error => { chosen = undefined; throw error; }));

export function useShelf(made: KeptShelf | undefined): void {
  chosen = made ? Promise.resolve(made) : undefined;
  held = null;
  reading = undefined;
  saved = undefined;
  pending.clear();
}

function hashed(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function parse(raw: string | null, kind: ShelfKind, now = Date.now()): KeptIndex | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<KeptIndex> | null;
    if (!value || typeof value.person !== "string" || value.shelf !== kind || !value.sessions || typeof value.sessions !== "object") return null;
    const sessions: KeptIndex["sessions"] = {};
    for (const [id, item] of Object.entries(value.sessions)) {
      if (keptId(id) && item && typeof item.at === "number" && typeof item.bytes === "number" && typeof item.hash === "string" && keptLongEnough(item.at, now)) {
        sessions[id] = { at: item.at, bytes: item.bytes, hash: item.hash };
      }
    }
    return { person: value.person, shelf: kind, sessions };
  } catch {
    return null;
  }
}

async function loaded(): Promise<{ index: KeptIndex | null; shelf: KeptShelf }> {
  const kept = await shelf();
  reading ??= (async () => {
    const raw = await Storage.getItem(KEY).catch(() => null);
    saved = raw;
    held ??= parse(raw, kept.kind);
    if (raw && JSON.stringify(held) !== raw) schedule();
    if (kept.kind !== "storage") await forgetStoredViews();
    for (const id of await kept.ids().catch(() => [])) {
      if (!held?.sessions[id]) await kept.remove(id).catch(() => undefined);
    }
  })().catch(() => undefined);
  await reading;
  return { index: held, shelf: kept };
}

function unpacked(text: string, at: number): CachedView | undefined {
  try {
    const value = JSON.parse(text) as Partial<CachedView> | null;
    if (!value || !value.view || typeof value.view !== "object" || !Array.isArray(value.view.entries)) return undefined;
    return stillKept({
      view: value.view, at,
      ...(typeof value.revision === "string" ? { revision: value.revision } : {}),
      ...(value.session && typeof value.session === "object" && typeof value.session.id === "string" ? { session: value.session } : {}),
    });
  } catch {
    return undefined;
  }
}

export async function keptView(person: string, id: string): Promise<CachedView | undefined> {
  const waiting = pending.get(id);
  if (waiting?.person === person) return waiting.value ? stillKept(waiting.value) : undefined;
  try {
    const { index, shelf: kept } = await loaded();
    const entry = index?.person === person ? index.sessions[id] : undefined;
    if (!entry || !keptLongEnough(entry.at)) return undefined;
    const text = await kept.read(id).catch(() => undefined);
    return text ? unpacked(text, entry.at) : undefined;
  } catch {
    return undefined;
  }
}

function schedule(delay = WRITE_AFTER_MS): void {
  if (timer !== undefined) {
    if (delay > 0) return;
    clearTimeout(timer);
  }
  timer = setTimeout(() => { timer = undefined; void flushKeptViews(); }, delay);
}

export function keepView(person: string, id: string, value: CachedView): void {
  pending.set(id, { person, value });
  schedule();
}

export function forgetView(person: string, id: string): void {
  pending.set(id, { person, value: null });
  schedule(0);
}

async function emptied(kept: KeptShelf): Promise<void> {
  for (const id of await kept.ids().catch(() => [])) await kept.remove(id).catch(() => undefined);
}

function packed(value: CachedView): string | undefined {
  try { return JSON.stringify({ view: value.view, ...(value.revision ? { revision: value.revision } : {}), ...(value.session ? { session: value.session } : {}) }); } catch { return undefined; }
}

async function flushNow(): Promise<void> {
  const mine = generation;
  const { index: found, shelf: kept } = await loaded();
  if (mine !== generation) return;
  const changes = [...pending];
  pending.clear();
  let index = found;
  for (const [id, { person, value }] of changes) {
    if (!keptId(id)) continue;
    if (index?.person !== person) {
      if (index) await emptied(kept);
      index = { person, shelf: kept.kind, sessions: {} };
    }
    const text = value ? packed(value) : undefined;
    const bytes = text ? utf8Bytes(text) : 0;
    if (!value || !text || bytes > kept.most.each) {
      if (index.sessions[id]) {
        delete index.sessions[id];
        await kept.remove(id);
      }
      continue;
    }
    const hash = hashed(text);
    const before = index.sessions[id];
    if (!before || before.hash !== hash || before.bytes !== bytes) {
      try { await kept.write(id, text); }
      catch {
        delete index.sessions[id];
        await kept.remove(id);
        continue;
      }
    }
    if (mine !== generation) return;
    index.sessions[id] = { at: value.at ?? Date.now(), bytes, hash };
  }
  if (index) {
    const now = Date.now();
    let size = 0;
    const newest = Object.entries(index.sessions).sort(([, left], [, right]) => right.at - left.at);
    const staying: KeptIndex["sessions"] = {};
    for (const [position, [id, entry]] of newest.entries()) {
      size += entry.bytes;
      if (position < kept.most.sessions && size <= kept.most.bytes && keptLongEnough(entry.at, now)) staying[id] = entry;
      else await kept.remove(id);
    }
    index.sessions = staying;
  }
  if (mine !== generation) return;
  held = index;
  const text = index && Object.keys(index.sessions).length ? JSON.stringify(index) : null;
  if (text === saved) return;
  saved = text;
  await (text === null ? Storage.removeItem(KEY) : Storage.setItem(KEY, text)).catch(() => undefined);
}

export function flushKeptViews(): Promise<void> {
  if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
  const next = turn.then(flushNow, flushNow).catch(() => undefined);
  turn = next;
  return next;
}

onClearDrafts(() => {
  generation++;
  if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
  pending.clear();
  held = null;
  saved = null;
  reading = Promise.resolve();
  turn = turn.then(async () => {
    await Storage.removeItem(KEY).catch(() => undefined);
    await forgetStoredViews();
    await emptied(await shelf());
  }).catch(() => undefined);
});
