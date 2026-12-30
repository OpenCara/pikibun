import { cleanup, effect, signal, untracked, type Signal } from "nsh";
import { restoredDraft } from "../shared";

const drafts = new Map<string, string>();
const open = new Map<string, { content: Signal<string>; users: number }>();

const clearers = new Set<() => void>();
export function onClearDrafts(clear: () => void) {
  clearers.add(clear);
}

export function clearDrafts() {
  drafts.clear();
  open.clear();
  for (const clear of clearers) clear();
}

export const newSessionDraftId = (workspaceId: string) => `new:${workspaceId}`;

function keep(sessionId: string, text: string) {
  if (text) drafts.set(sessionId, text);
  else drafts.delete(sessionId);
}

export function saveDraft(sessionId: string, text: string) {
  keep(sessionId, text);
  open.get(sessionId)?.content.set(text);
}

export function readDraft(sessionId: string): string {
  return drafts.get(sessionId) ?? "";
}

export function forgetSentDraft(sessionId: string, sent: string) {
  if (drafts.get(sessionId) === sent) drafts.delete(sessionId);
  open.get(sessionId)?.content.update(current => (current === sent ? "" : current));
}

export function restoreDraft(sessionId: string, text: string) {
  if (!text.trim()) return;
  const shown = open.get(sessionId);
  saveDraft(sessionId, restoredDraft(shown ? untracked(shown.content) : readDraft(sessionId), text));
}

export function createDraft(sessionId: string): Signal<string> {
  const shared = open.get(sessionId) ?? { content: signal(readDraft(sessionId)), users: 0 };
  shared.users += 1;
  open.set(sessionId, shared);
  cleanup(() => {
    shared.users -= 1;
    if (!shared.users && open.get(sessionId) === shared) open.delete(sessionId);
  });
  effect(() => keep(sessionId, shared.content()));
  return shared.content;
}
