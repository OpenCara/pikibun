import { effect, signal, untracked, type Accessor } from "nsh";
import { splitToolCalls, type SessionRecord, type SessionView } from "../shared";
import { filesUnavailable } from "./Files";
import { createPanelBacks, type PanelBacks } from "./parts";

export type StageTabId = "changes" | "preview" | "files" | "details";

export const stageParts = {
  review: "changes", changes: "changes", app: "preview", browser: "preview", artifacts: "preview", files: "files", details: "details", schedules: "details", activity: "details",
} as const satisfies Record<string, StageTabId>;
export type StagePartId = keyof typeof stageParts;

export function lastShown(view: Pick<SessionView, "entries" | "tunnel"> | null): StagePartId {
  if (view?.tunnel) return "app";
  for (const entry of view?.entries.toReversed() ?? []) {
    if (entry.role !== "assistant") continue;
    const call = splitToolCalls(entry.text).calls.findLast(item => item.name === "browser" || item.name === "publish_artifact");
    if (call) return call.name === "browser" ? "browser" : "artifacts";
  }
  return "app";
}

export interface Stage {
  tab: Accessor<StageTabId>;
  part: Accessor<StagePartId>;
  working: Accessor<boolean>;
  full: Accessor<boolean>;
  setFull: (full: boolean) => void;
  show: (tab: StageTabId) => void;
  open: (part: StagePartId) => void;
  talk: () => void;
  hide: () => void;
  backs: PanelBacks;
}

export function createStage(options: { session: Accessor<SessionRecord | null>; view: Accessor<SessionView | null>; beside: Accessor<boolean> }): Stage {
  const chosen = signal<StageTabId | null>(null);
  const parts = signal<Partial<Record<StageTabId, StagePartId>>>({});
  const working = signal(false);
  const full = signal(false);
  const picked = new Set<StageTabId>();
  const usual = (tab: StageTabId): StagePartId => (tab === "changes" ? options.session()?.pullRequest ? "review" : "changes" : tab === "preview" ? lastShown(options.view()) : tab);
  const settle = (tab: StageTabId) => { if (!picked.has(tab)) parts.update(current => ({ ...current, [tab]: untracked(() => usual(tab)) })); };
  effect(() => {
    const session = options.session();
    if (!session || untracked(chosen)) return;
    const first = filesUnavailable(session, "") ? "details" : "changes";
    settle(first);
    chosen.set(first);
  });
  const tab = () => chosen() ?? "details";
  return {
    tab, working, full,
    part: () => parts()[tab()] ?? usual(tab()),
    setFull: value => full.set(value),
    show(next) {
      if (next !== untracked(chosen) || !untracked(working)) settle(next);
      chosen.set(next);
      working.set(true);
    },
    open(part) {
      const next = stageParts[part];
      picked.add(next);
      parts.update(current => ({ ...current, [next]: part }));
      chosen.set(next);
      working.set(true);
    },
    talk() { full.set(false); if (!untracked(options.beside)) working.set(false); },
    hide() { full.set(false); working.set(false); },
    backs: createPanelBacks(),
  };
}
