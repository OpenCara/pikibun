import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../packages/client/src/api.js";
import { createViewCache, liveTiming, startLiveSession, stillKept, type CachedView, type LiveSessionDependencies, type ViewCache, type WatchEnd } from "../packages/client/src/live-session.js";
import type { SessionRecord, SessionView } from "../packages/shared/src/types.js";

const record = { id: "s1", title: "Fix the flaky login test", workspaceId: "w1" } as SessionRecord;
const view = (text: string) => ({ sessionId: "s1", entries: [{ id: "e1", kind: "message", role: "user", text, conversationId: "0" }], conversations: [{ id: "0" }] }) as unknown as SessionView;
const minutes = (count: number) => count * 60_000;

interface Watch { shown: (followed: { view: SessionView; revision: string }) => void; end: (value: WatchEnd) => void; fail: (reason: unknown) => void }

function started(options: { cache?: ViewCache; api?: () => Promise<unknown> } = {}) {
  const shown = { session: [] as (SessionRecord | null)[], view: [] as (SessionView | null)[], errors: [] as string[], kept: [] as (number | null)[] };
  const watches: Watch[] = [];
  const dependencies: LiveSessionDependencies = {
    api: (() => (options.api ?? (() => Promise.reject(new ApiError(502, "host_unreachable", "ada-mac can't be reached."))))()) as LiveSessionDependencies["api"],
    follow: (_session, show) => new Promise<WatchEnd>((end, fail) => { watches.push({ shown: show, end, fail }); }),
    hidden: () => false,
    onVisibilityChange: () => () => {},
    ...(options.cache ? { cache: options.cache } : {}),
  };
  const live = startLiveSession("s1", {
    session: value => shown.session.push(value), view: value => shown.view.push(value), error: value => { if (value) shown.errors.push(value); }, status: () => {},
    kept: value => shown.kept.push(value),
  }, dependencies);
  return { live, shown, watches };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test("a copy is kept for an hour after its host last confirmed it", () => {
  let now = 1_000_000_000;
  const cache = createViewCache(8, liveTiming.keptMs, () => now);
  cache.set("s1", { view: view("kept"), at: now });
  now += minutes(59);
  assert.equal(cache.get("s1")?.view.entries[0]?.text, "kept");
  now += minutes(2);
  assert.equal(cache.get("s1"), undefined, "an hour later it is gone");
  assert.equal(stillKept({ view: view("later"), at: now + minutes(10) }, now), undefined, "and one stamped in the future isn't trusted");
  assert.equal(liveTiming.keptMs, minutes(60));
});

test("a session opened while its host can't be reached shows the copy kept, with its record and when it was confirmed", async () => {
  const cache = createViewCache();
  const at = Date.now() - minutes(5);
  cache.set("s1", { view: view("kept"), revision: "r1", session: record, at });
  const { live, shown } = started({ cache });
  await settle();
  assert.deepEqual(shown.session, [record]);
  assert.equal(shown.view.at(-1)?.entries[0]?.text, "kept");
  assert.deepEqual(shown.kept, [at]);
  assert.deepEqual(shown.errors, ["ada-mac can't be reached."]);
  live.stop();
});

test("a copy from the device's storage is shown when nothing newer came, and gives way to the host's view", async () => {
  const at = Date.now() - minutes(20);
  let restore: (value: CachedView | undefined) => void = () => {};
  const sets: CachedView[] = [];
  const cache: ViewCache = {
    get: () => undefined, set: (_id, value) => { sets.push(value); }, delete: () => {}, clear: () => {},
    restore: () => new Promise(resolve => { restore = resolve; }),
  };
  const { live, shown, watches } = started({ cache, api: () => Promise.resolve({ session: record }) });
  restore({ view: view("kept"), revision: "r1", session: record, at });
  await settle();
  assert.equal(shown.view.at(-1)?.entries[0]?.text, "kept");
  assert.equal(shown.kept.at(-1), at);
  watches[0]!.shown({ view: view("live"), revision: "r2" });
  assert.equal(shown.view.at(-1)?.entries[0]?.text, "live");
  assert.equal(shown.kept.at(-1), null, "a view from the host is no kept copy");
  assert.equal(sets.at(-1)?.view.entries[0]?.text, "live");
  assert.equal(sets.at(-1)?.session?.id, "s1", "the record is kept with the view");
  assert.ok((sets.at(-1)?.at ?? 0) >= Date.now() - 1000);
  live.stop();

  let late: (value: CachedView | undefined) => void = () => {};
  const second = started({ cache: { ...cache, restore: () => new Promise(resolve => { late = resolve; }) } });
  second.watches[0]!.shown({ view: view("live"), revision: "r2" });
  late({ view: view("kept"), at });
  await settle();
  assert.equal(second.shown.view.at(-1)?.entries[0]?.text, "live", "a copy that comes after the host's view isn't shown");
  second.live.stop();

  const third = started({ cache: { ...cache, restore: () => Promise.resolve({ view: view("old"), at: Date.now() - minutes(61) }) } });
  await settle();
  assert.deepEqual(third.shown.view, [], "nor one kept more than an hour ago");
  third.live.stop();
});

test("a host that stops answering restamps the copy, so it is kept an hour from then", async () => {
  const cache = createViewCache();
  const { live, watches } = started({ cache, api: () => Promise.resolve({ session: record }) });
  watches[0]!.shown({ view: view("live"), revision: "r1" });
  cache.set("s1", { ...cache.get("s1")!, at: Date.now() - minutes(50) });
  watches[0]!.end({ status: 502, reason: "ada-mac can't be reached." });
  await settle();
  assert.ok((cache.get("s1")?.at ?? 0) >= Date.now() - 1000);
  live.stop();
});

test("a refusal forgets the kept copy", async () => {
  const cache = createViewCache();
  cache.set("s1", { view: view("kept"), session: record, at: Date.now() });
  const { shown } = started({ cache, api: () => Promise.reject(new ApiError(404, "not_found", "This host has no such session for you.")) });
  await settle();
  assert.equal(cache.get("s1"), undefined);
  assert.deepEqual([shown.session.at(-1), shown.view.at(-1), shown.kept.at(-1)], [null, null, null]);
});
