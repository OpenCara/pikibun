export interface SessionLink {
  url: string;
  createdAt: string;
}

export interface SessionExcerptLink extends SessionLink {
  id: string;
  messages: number;
}

export const excerptLimits = Object.freeze({ messages: 200, links: 50 });

export const EXCERPT_ID = /^[A-Za-z0-9_-]{12}$/;
export const EXCERPT_ENTRY = /^\d{1,15}:\d{1,15}$/;

interface ExcerptEntry { id: string; role: string; conversationId?: string }

export function excerptEntries<T extends ExcerptEntry>(entries: readonly T[], chosen: ReadonlySet<string>): T[] {
  const kept: T[] = [];
  let answering: string | undefined;
  for (const entry of entries) {
    if (chosen.has(entry.id)) {
      kept.push(entry);
      answering = entry.role === "assistant" ? entry.conversationId ?? "" : undefined;
    } else if (answering !== undefined && entry.role === "toolResult" && (entry.conversationId ?? "") === answering) {
      kept.push(entry);
    } else {
      answering = undefined;
    }
  }
  return kept;
}

export function excerptRequest(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > excerptLimits.messages) return null;
  if (!value.every(item => typeof item === "string" && EXCERPT_ENTRY.test(item))) return null;
  const unique = [...new Set(value as string[])];
  return unique.length === value.length ? unique : null;
}

declare module "./types.js" {
  interface SessionRecord {
    linkShared?: boolean;
  }
}
