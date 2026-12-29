import { effect, lifecycle, signal, untracked, type Accessor } from "nsh";
import { errorMessage, waits } from "../shared";
import { session } from "./auth";
import { keptLists, type KeptStore } from "./kept-lists";

export const inBackground = () => untracked(lifecycle) === "background";

export interface Resource<T> {
  data: Accessor<T | null>;
  loading: Accessor<boolean>;
  error: Accessor<string>;
  waits: Accessor<boolean>;
  refresh: () => Promise<void>;
  replace: (value: T) => void;
}

export interface ResourceOptions<T> {
  kept?: boolean | Accessor<string | null>;
  store?: KeptStore;
  keeps?: (value: T) => T;
  held?: boolean;
  complete?: (value: T) => boolean;
  merge?: (next: T, previous: T) => T;
}

export function createResource<T>(path: Accessor<string | null>, pollMs?: Accessor<number | undefined> | number, options: ResourceOptions<T> = {}): Resource<T> {
  const data = signal<T | null>(null);
  const store = options.store ?? keptLists;
  const keptAs = typeof options.kept === "function" ? options.kept : options.kept ? path : () => null;
  const loading = signal(false);
  const error = signal("");
  const refused = signal(false);
  const revision = signal(0);
  let previousPath: string | null | undefined;
  let answeredPath: string | null | undefined;
  let replacements = 0;
  let waiting: { revision: number; done: () => void }[] = [];
  const settle = (upTo: number) => {
    const done = waiting.filter(item => item.revision <= upTo);
    waiting = waiting.filter(item => item.revision > upTo);
    for (const item of done) item.done();
  };
  effect(() => {
    const current = path();
    const run = revision();
    const interval = typeof pollMs === "function" ? pollMs() : pollMs;
    const { api } = untracked(session);
    const controller = new AbortController();
    const keptPath = untracked(keptAs);
    const person = untracked(session).user.id;
    if (previousPath !== current) {
      const first = previousPath === undefined;
      previousPath = current;
      answeredPath = undefined;
      if (!options.held || !current) data.set(null);
      if (current && keptPath && (first || !options.held)) {
        void store.read<T>(person, keptPath).then(value => {
          if (value !== undefined && previousPath === current && answeredPath !== current && untracked(data) === null) data.set(value);
        });
      }
    }
    error.set("");
    if (!current) {
      loading.set(false);
      settle(run);
      return () => controller.abort();
    }
    loading.set(true);
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      const replaced = replacements;
      try {
        const result = await api<T>(current, { signal: controller.signal });
        if (!controller.signal.aborted && replaced === replacements) {
          answeredPath = current;
          const previous = untracked(data);
          data.set(previous !== null && options.merge ? options.merge(result, previous) : result);
          error.set("");
          refused.set(false);
          if (keptPath && (options.complete?.(result) ?? true)) store.keep(person, keptPath, options.keeps ? options.keeps(result) : result);
        }
      } catch (reason) {
        if (!controller.signal.aborted) { error.set(errorMessage(reason)); refused.set(waits(reason)); }
      } finally {
        pending = false;
        if (!controller.signal.aborted) { loading.set(false); settle(run); }
      }
    };
    void load();
    if (!interval) return () => controller.abort();
    const timer = setInterval(() => { if (!inBackground() && !untracked(refused)) void load(); }, interval);
    return () => { controller.abort(); clearInterval(timer); };
  });
  let wasActive = untracked(lifecycle) !== "background";
  effect(() => {
    const active = lifecycle() !== "background";
    if (active && !wasActive && pollMs) revision.update(value => value + 1);
    wasActive = active;
  });
  return {
    data, loading, error, waits: refused,
    refresh: () => new Promise<void>(done => {
      const next = untracked(revision) + 1;
      waiting.push({ revision: next, done });
      revision.set(next);
    }),
    replace: value => { replacements++; data.set(value); error.set(""); },
  };
}

export function refreshWhenTold(refresh: () => Promise<void>): () => void {
  let refreshing = false;
  let stale = false;
  return () => {
    if (inBackground()) return;
    if (refreshing) { stale = true; return; }
    refreshing = true;
    void (async () => {
      try {
        do {
          stale = false;
          await refresh();
        } while (stale && !inBackground());
      } finally {
        refreshing = false;
      }
    })();
  };
}

export interface Action {
  busy: Accessor<boolean>;
  error: Accessor<string>;
  notice: Accessor<string>;
  run: (task: () => Promise<void>, notice?: string | (() => string)) => Promise<boolean>;
  clear: () => void;
}

export function createAction(): Action {
  const busy = signal(false);
  const error = signal("");
  const notice = signal("");
  let running = false;
  return {
    busy, error, notice,
    async run(task, success = "") {
      if (running) return false;
      running = true;
      busy.set(true);
      error.set("");
      notice.set("");
      try {
        await task();
        notice.set(typeof success === "function" ? success() : success);
        return true;
      } catch (reason) {
        error.set(errorMessage(reason));
        return false;
      } finally {
        running = false;
        busy.set(false);
      }
    },
    clear() { error.set(""); notice.set(""); },
  };
}
