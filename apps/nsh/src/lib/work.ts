import { cleanup, computed, context, signal, untracked, type Accessor } from "nsh";
import { EVERYTHING_ASIDE, putAside, type Preferences } from "../../../../packages/shared/src/mesh-preferences";
import { workOf, type Waiting, type Work, type YourTurn } from "../shared";
import type { AppData } from "./app-data";
import { session } from "./auth";
import { createResource, refreshWhenTold } from "./resource";

type Aside = Record<string, string>;

export interface WorkData {
  work: Accessor<Work>;
  listed: (workspaceId: string) => boolean;
  count: Accessor<number>;
  aside: Accessor<Aside>;
  followAside: (value: Aside | null | undefined) => void;
  putAside: (item: YourTurn) => Promise<void>;
  putEverythingAside: () => Promise<void>;
  sent: (item: YourTurn) => void;
  refresh: () => Promise<void>;
}

export const WorkContext = context<WorkData | null>(null);

export const maySetAside = (item: YourTurn): boolean => item.kind === "mention" || (item.kind === "session" && item.session.activity !== "waiting");

export const asideName = (item: YourTurn): string | null => (item.kind === "session" ? item.session.id : item.kind === "mention" ? item.mention.messageId : null);

export function createWork(data: AppData): WorkData {
  const { user, mesh, api } = untracked(session);
  const waiting = createResource<Waiting>(() => "/api/waiting", 60_000, { kept: true });
  const told = refreshWhenTold(waiting.refresh);
  for (const stop of [mesh.onChange(told), mesh.onRoom?.(told)]) if (stop) cleanup(stop);
  const aside = signal<Aside>({});
  const answered = signal<Aside>({});
  const hidden = computed(() => new Set(data.workspaces().filter(item => item.hidden && !item.personal).map(item => item.id)));
  const listed = (workspaceId: string) => !hidden().has(workspaceId);
  let writes = 0;
  let writing = 0;
  const sessions = computed(() => data.sessions().map(item => (item.activityAt && answered()[item.id] === item.activityAt ? { ...item, activity: "working" as const } : item)));
  const found = computed(() => {
    const said = waiting.data();
    return workOf(sessions(), said && { ...said, mentions: said.mentions.filter(item => !answered()[item.messageId]) }, user.id, aside());
  });
  async function keep(next: Aside): Promise<void> {
    const before = untracked(aside);
    const write = ++writes;
    aside.set(next);
    writing++;
    try {
      const { preferences } = await api<{ preferences: Preferences }>("/api/me/preferences", { method: "PUT", body: { aside: next } });
      if (write === writes) aside.set(preferences.aside ?? next);
    } catch (reason) {
      if (write === writes) aside.set(before);
      throw reason;
    } finally {
      writing--;
    }
  }
  return {
    work: found,
    listed,
    count: computed(() => found().yours.filter(item => listed(item.workspaceId)).length),
    aside,
    followAside(value) { if (!writing) aside.set(value ?? {}); },
    async putAside(item) {
      const name = asideName(item);
      if (name) await keep(putAside(untracked(aside), name, item.at));
    },
    async putEverythingAside() {
      const latest = untracked(() => found().yours.filter(item => maySetAside(item) && listed(item.workspaceId))).map(item => item.at).sort().at(-1);
      if (latest) await keep(putAside(untracked(aside), EVERYTHING_ASIDE, latest));
    },
    sent(item) {
      const name = asideName(item);
      if (name) answered.update(current => ({ ...current, [name]: item.at }));
    },
    refresh: async () => { await Promise.all([waiting.refresh(), data.refreshSessions()]); },
  };
}

export function useWork(): WorkData {
  const value = WorkContext();
  if (!value) throw new Error("useWork must be used inside the signed-in shell");
  return value;
}

const LINK = /!?\[([^\]]*)\]\([^)]*\)/g;

export function plainWords(markdown: string): string {
  return markdown.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(LINK, "$1").replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
}

export function waited(at: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (Number.isNaN(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h`;
  const days = Math.floor(minutes / 1440);
  return days === 1 ? "1 day" : `${days} days`;
}
