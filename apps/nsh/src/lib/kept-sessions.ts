import { Storage } from "nsh";
import { keptLongEnough, stillKept, type CachedView } from "../shared";
import { onClearDrafts } from "./drafts";

const KEY = "pikibun.keptSessions";
const MOST_SESSIONS = 6;
const MOST_CHARACTERS = 1_000_000;
const WRITE_AFTER_MS = 5_000;

interface KeptSessions {
  person: string;
  sessions: Record<string, { at: number; text: string }>;
}

let held: KeptSessions | null = null;
let reading: Promise<void> | undefined;
let writing: Promise<unknown> = Promise.resolve();
let saved: string | null | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const pending = new Map<string, { person: string; value: CachedView | null }>();

function parse(raw: string | null): KeptSessions | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<KeptSessions> | null;
    if (!value || typeof value.person !== "string" || !value.sessions || typeof value.sessions !== "object") return null;
    const sessions: KeptSessions["sessions"] = {};
    for (const [id, item] of Object.entries(value.sessions)) {
      if (item && typeof item.text === "string" && typeof item.at === "number" && keptLongEnough(item.at)) sessions[id] = { at: item.at, text: item.text };
    }
    return { person: value.person, sessions };
  } catch {
    return null;
  }
}

async function loaded(): Promise<KeptSessions | null> {
  reading ??= Storage.getItem(KEY).then(raw => {
    saved = raw;
    if (held) return;
    held = parse(raw);
    if (raw && JSON.stringify(held) !== raw) schedule();
  }, () => undefined);
  await reading;
  return held;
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
  const found = await loaded();
  const item = found?.person === person ? found.sessions[id] : undefined;
  return item ? unpacked(item.text, item.at) : undefined;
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

export async function flushKeptViews(): Promise<void> {
  if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
  const found = await loaded();
  const changes = [...pending];
  pending.clear();
  let kept = found;
  for (const [id, { person, value }] of changes) {
    if (kept?.person !== person) kept = { person, sessions: {} };
    delete kept.sessions[id];
    if (!value) continue;
    let text: string;
    try { text = JSON.stringify({ view: value.view, ...(value.revision ? { revision: value.revision } : {}), ...(value.session ? { session: value.session } : {}) }); } catch { continue; }
    if (text.length <= MOST_CHARACTERS) kept.sessions[id] = { at: value.at ?? Date.now(), text };
  }
  if (kept) {
    const now = Date.now();
    let size = 0;
    const newest = Object.entries(kept.sessions)
      .filter(([, item]) => keptLongEnough(item.at, now))
      .sort(([, left], [, right]) => right.at - left.at);
    kept.sessions = Object.fromEntries(newest.filter(([, item], index) => {
      size += item.text.length;
      return index < MOST_SESSIONS && size <= MOST_CHARACTERS;
    }));
  }
  held = kept;
  const text = kept && Object.keys(kept.sessions).length ? JSON.stringify(kept) : null;
  if (text === saved) return;
  saved = text;
  writing = writing.then(() => (text === null ? Storage.removeItem(KEY) : Storage.setItem(KEY, text))).catch(() => undefined);
  await writing;
}

onClearDrafts(() => {
  if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
  pending.clear();
  held = null;
  saved = null;
  reading = Promise.resolve();
  writing = writing.then(() => Storage.removeItem(KEY)).catch(() => undefined);
});
