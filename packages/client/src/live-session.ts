import type { EntryView, SessionRecord, SessionView } from "../../shared/src/types";
import { transcriptPage } from "../../shared/src/transcript-display";
import { ApiError, errorMessage, segment } from "./api";
import { carryEarlier, firstHeld, withEarlier, type EarlierEntries } from "./transcript-pages";

export type StreamStatus = "connecting" | "online" | "reconnecting" | "offline";

export const activeStatuses = ["queued", "admitting", "running"];

export const liveTiming = {
  firstBackoffMs: 2_000,
  maxBackoffMs: 60_000,
} as const;

export interface LiveSessionHandlers {
  session(session: SessionRecord | null): void;
  view(view: SessionView | null): void;
  error(message: string): void;
  status(status: StreamStatus): void;
}

export interface CachedView {
  view: SessionView;
  revision?: string;
}

export interface ViewCache {
  get(sessionId: string): CachedView | undefined;
  set(sessionId: string, value: CachedView): void;
  delete(sessionId: string): void;
  clear(): void;
}

export function createViewCache(limit = 8): ViewCache {
  const views = new Map<string, CachedView>();
  return {
    get(sessionId) {
      const value = views.get(sessionId);
      if (value) { views.delete(sessionId); views.set(sessionId, value); }
      return value;
    },
    set(sessionId, value) {
      views.delete(sessionId);
      views.set(sessionId, value);
      for (const oldest of views.keys()) {
        if (views.size <= limit) break;
        views.delete(oldest);
      }
    },
    delete(sessionId) { views.delete(sessionId); },
    clear() { views.clear(); },
  };
}

export interface WatchEnd {
  status: number;
  reason: string;
}

export interface LiveSessionDependencies {
  api<T>(path: string, options: { signal: AbortSignal }): Promise<T>;
  follow(session: string, shown: (followed: { view: SessionView; revision: string }) => void, options: { from?: { view: SessionView; revision: string }; signal: AbortSignal }): Promise<WatchEnd>;
  hidden(): boolean;
  onVisibilityChange(listener: () => void): () => void;
  cache?: ViewCache;
}

export interface LiveSession {
  refresh(): void;
  loadOlder(conversationId: string): Promise<void>;
  stop(): void;
}

const STOPPED = 499;

export function startLiveSession(id: string, handlers: LiveSessionHandlers, dependencies: LiveSessionDependencies): LiveSession {
  const controller = new AbortController();
  const base = `/api/sessions/${segment(id)}`;
  const cached = dependencies.cache?.get(id);
  let current: SessionView | null = cached?.view ?? null;
  let revision: string | undefined = cached?.revision;
  let earlier: EarlierEntries = new Map();
  let watching: AbortController | undefined;
  let cancelRetry = () => {};
  let failures = 0;
  let loading = false;
  let again = false;
  let refused = false;
  const reading = new Map<string, Promise<void>>();
  const running = () => !refused && !controller.signal.aborted;

  function showView(view: SessionView, at: string | undefined) {
    earlier = carryEarlier(earlier, current, view);
    current = view;
    revision = at;
    dependencies.cache?.set(id, { view, ...(at ? { revision: at } : {}) });
    handlers.view(withEarlier(view, earlier));
    handlers.error("");
  }

  function refuse(reason: string) {
    refused = true;
    current = null;
    revision = undefined;
    earlier = new Map();
    dependencies.cache?.delete(id);
    watching?.abort();
    cancelRetry();
    handlers.session(null);
    handlers.view(null);
    handlers.error(reason);
    handlers.status("offline");
  }

  async function load(): Promise<void> {
    if (!running()) return;
    if (loading) { again = true; return; }
    loading = true;
    try {
      const found = await dependencies.api<{ session: SessionRecord }>(base, { signal: controller.signal });
      if (running()) handlers.session(found.session);
    } catch (reason) {
      if (!running()) return;
      if (reason instanceof ApiError && [401, 403, 404].includes(reason.status)) refuse(errorMessage(reason));
      else handlers.error(errorMessage(reason));
    } finally {
      loading = false;
      if (again && running()) { again = false; void load(); }
    }
  }

  function retry() {
    cancelRetry();
    if (!running() || dependencies.hidden()) return;
    failures++;
    handlers.status("reconnecting");
    const timer = setTimeout(watch, Math.min(liveTiming.maxBackoffMs, liveTiming.firstBackoffMs * 2 ** (failures - 1)));
    cancelRetry = () => clearTimeout(timer);
  }

  function watch() {
    cancelRetry();
    if (!running() || dependencies.hidden() || watching) return;
    const mine = new AbortController();
    watching = mine;
    const stop = () => mine.abort();
    controller.signal.addEventListener("abort", stop, { once: true });
    const from = current && revision ? { view: current, revision } : undefined;
    dependencies.follow(id, followed => {
      if (watching !== mine || !running()) return;
      failures = 0;
      handlers.status("online");
      showView(followed.view, followed.revision);
    }, { ...(from ? { from } : {}), signal: mine.signal }).then(end => {
      if (watching !== mine) return;
      watching = undefined;
      if (!running() || end.status === STOPPED) return;
      if (end.status === 401 || end.status === 403 || end.status === 404) return refuse(end.reason);
      handlers.error(end.reason);
      retry();
    }, reason => {
      if (watching !== mine) return;
      watching = undefined;
      if (!running() || mine.signal.aborted) return;
      if (reason instanceof ApiError && [401, 403, 404].includes(reason.status)) return refuse(errorMessage(reason));
      handlers.error(errorMessage(reason));
      retry();
    }).finally(() => controller.signal.removeEventListener("abort", stop));
  }

  async function readOlder(conversationId: string): Promise<void> {
    const view = current;
    const conversation = view?.conversations?.find(item => item.id === conversationId);
    const left = (conversation?.olderEntries ?? 0) - (earlier.get(conversationId)?.length ?? 0);
    const before = view && firstHeld(view, earlier, conversationId);
    if (!running() || !view || left <= 0 || !before) return;
    const query = `conversation=${encodeURIComponent(conversationId)}&before=${encodeURIComponent(before)}&limit=${transcriptPage.size}`;
    try {
      const page = await dependencies.api<{ entries: EntryView[]; older: number }>(`${base}/entries?${query}`, { signal: controller.signal });
      if (!running() || !current || firstHeld(current, earlier, conversationId) !== before || !Array.isArray(page?.entries)) return;
      const next = new Map(earlier);
      next.set(conversationId, [...page.entries, ...(earlier.get(conversationId) ?? [])]);
      earlier = next;
      handlers.view(withEarlier(current, earlier));
    } catch (reason) {
      if (running()) handlers.error(errorMessage(reason));
    }
  }

  const stopVisibility = dependencies.onVisibilityChange(() => {
    if (!running()) return;
    if (dependencies.hidden()) {
      cancelRetry();
      const mine = watching;
      watching = undefined;
      mine?.abort();
      return;
    }
    void load();
    watch();
  });
  if (current) handlers.view(current);
  void load();
  watch();

  return {
    refresh() {
      void load();
      if (!watching) { failures = 0; watch(); }
    },
    loadOlder(conversationId) {
      let pending = reading.get(conversationId);
      if (!pending) {
        pending = readOlder(conversationId).finally(() => reading.delete(conversationId));
        reading.set(conversationId, pending);
      }
      return pending;
    },
    stop() {
      controller.abort();
      watching?.abort();
      cancelRetry();
      stopVisibility();
    },
  };
}
