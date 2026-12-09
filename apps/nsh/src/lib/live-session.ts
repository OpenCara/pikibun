import { cleanup, effect, lifecycle, signal, untracked, type Accessor } from "nsh";
import { createViewCache, startLiveSession, type SessionRecord, type SessionView, type StreamStatus, type ViewCache } from "../shared";
import { session as signedIn } from "./auth";
import { onClearDrafts } from "./drafts";
import { flushKeptViews, forgetView, keepView, keptView } from "./kept-sessions";
import { inBackground } from "./resource";

const memory = createViewCache(8);
onClearDrafts(() => memory.clear());
const person = () => untracked(signedIn).user.id;
const viewCache: ViewCache = {
  get: id => memory.get(id),
  set(id, value) { memory.set(id, value); keepView(person(), id, value); },
  delete(id) { memory.delete(id); forgetView(person(), id); },
  clear() { memory.clear(); },
  restore: id => keptView(person(), id),
};

export interface LiveSessionState {
  session: Accessor<SessionRecord | null>;
  view: Accessor<SessionView | null>;
  error: Accessor<string>;
  status: Accessor<StreamStatus>;
  kept: Accessor<number | null>;
  refresh: () => void;
  loadOlder: (conversationId: string) => Promise<void>;
  reconnect: () => void;
}

export function createLiveSession(id: string): LiveSessionState {
  const session = signal<SessionRecord | null>(null);
  const view = signal<SessionView | null>(null);
  const error = signal("");
  const status = signal<StreamStatus>("connecting");
  const kept = signal<number | null>(null);
  const revision = signal(0);
  let refreshNow = () => {};
  let loadOlderNow = async (_conversationId: string) => {};
  const visibility = new Set<() => void>();
  effect(() => {
    lifecycle();
    for (const listener of [...visibility]) listener();
    if (inBackground()) void flushKeptViews();
  });
  effect(() => {
    revision();
    const { api, mesh } = untracked(signedIn);
    status.set("connecting");
    const live = startLiveSession(id, {
      session: value => session.set(value), view: value => view.set(value), error: value => error.set(value), status: value => status.set(value), kept: value => kept.set(value),
    }, {
      api,
      follow: (name, shown, options) => mesh.follow(name, shown, options),
      hidden: inBackground,
      cache: viewCache,
      onVisibilityChange(listener) {
        visibility.add(listener);
        return () => visibility.delete(listener);
      },
    });
    refreshNow = live.refresh;
    loadOlderNow = live.loadOlder;
    cleanup(() => { live.stop(); refreshNow = () => {}; loadOlderNow = async () => {}; });
  });
  return {
    session, view, error, status, kept,
    refresh: () => refreshNow(),
    loadOlder: conversationId => loadOlderNow(conversationId),
    reconnect: () => revision.update(value => value + 1),
  };
}
