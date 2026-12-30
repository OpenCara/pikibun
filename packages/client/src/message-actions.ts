import type { EntryView, SessionView } from "../../shared/src/types";
import { splitToolCalls } from "../../shared/src/transcript";
import { offeredReplies } from "../../shared/src/suggested-replies";
import { withoutImageLines } from "../../shared/src/entry-images";

export type MessageCut = { entryId: string; before: boolean };

const HOST_ENTRY = /^\d{1,15}:\d{1,15}$/;

export function messageCut(entry: EntryView): MessageCut | undefined {
  if (!HOST_ENTRY.test(entry.id)) return undefined;
  if (entry.role === "user") return { entryId: entry.id, before: true };
  if (entry.role !== "assistant" || splitToolCalls(entry.text).calls.length > 0) return undefined;
  return { entryId: entry.id, before: false };
}

export function rewindable(view: Pick<SessionView, "rewindable">): boolean {
  return view.rewindable === true;
}

export function resendText(entry: EntryView): string {
  return withoutImageLines(entry.text).trim();
}

export function restoredDraft(draft: string, text: string): string {
  if (!text.trim()) return draft;
  return draft.trim() ? `${draft}\n\n${text}` : text;
}

export function copyText(entry: EntryView): string {
  return entry.role === "assistant" ? splitToolCalls(entry.text).prose.trim() : entry.text;
}

export function lastSharedEntry(view: Pick<SessionView, "entries" | "conversations">): EntryView | undefined {
  const shared = new Set(view.conversations.filter(item => item.mode === "write").map(item => item.id));
  return view.entries.findLast(entry => entry.conversationId === undefined || shared.has(entry.conversationId));
}

export function suggestedReplies(view: Pick<SessionView, "entries" | "conversations" | "busy">): string[] {
  if (view.busy) return [];
  const last = lastSharedEntry(view);
  return last?.role === "assistant" ? offeredReplies(last.replies) : [];
}

export function choosableEntry(entry: EntryView): boolean {
  return HOST_ENTRY.test(entry.id) && (entry.role === "user" || entry.role === "assistant");
}

export function excerptText(entries: readonly EntryView[], speaker: (entry: EntryView) => string): string {
  const said = entries.flatMap(entry => {
    const text = copyText(entry).trim();
    return text ? [{ entry, text }] : [];
  });
  if (said.length === 1) return said[0]!.text;
  return said.map(item => `${speaker(item.entry)}:\n\n${item.text}`).join("\n\n---\n\n");
}
