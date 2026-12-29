import type { RoomMessageView, RoomView } from "../../../../packages/client/src/mesh-room";
import type { RoomMessage } from "../../../../packages/shared/src/workspace-room";
import type { SlashSuggestion } from "../shared";

export interface RoomMember { userId: string; displayName?: string; name?: string; githubLogin?: string | null; role?: string }

export interface RoomAgentName { name: string; description?: string }

export interface Handle {
  kind: "agent" | "person";
  handle: string;
  id: string;
  label: string;
  hint: string;
}

export interface Mentions { agents: string[]; people: string[] }

const NOT_IN_HANDLES = /[\s@,:;.!?()[\]{}"'`<>/\\|*]+/g;
const MENTION = /(^|[^\w@/.`-])@([^\s@,:;.!?()[\]{}"'`<>/\\|*]+)/g;
const TYPING = /(^|\s)@([^\s@,:;.!?()[\]{}"'`<>/\\|*]*)$/;
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;

export const memberName = (member: RoomMember): string => member.displayName?.trim() || member.name?.trim() || member.githubLogin || member.userId.slice(0, 8);

export function roomHandles(agents: readonly RoomAgentName[], members: readonly RoomMember[]): Handle[] {
  const handles: Handle[] = agents.map(agent => ({ kind: "agent", handle: agent.name, id: agent.name, label: `@${agent.name}`, hint: agent.description || "An agent: starts a thread" }));
  const taken = new Set(handles.map(item => item.handle.toLowerCase()));
  for (const member of members) {
    const name = memberName(member);
    const plain = (member.githubLogin || name).replace(NOT_IN_HANDLES, "") || member.userId.slice(0, 8);
    const handle = taken.has(plain.toLowerCase()) ? `${plain}-${member.userId.slice(0, 6)}` : plain;
    taken.add(handle.toLowerCase());
    handles.push({ kind: "person", handle, id: member.userId, label: `@${handle}`, hint: name });
  }
  return handles;
}

export function mentionsIn(text: string, handles: readonly Handle[]): Mentions {
  const known = new Map(handles.map(item => [item.handle.toLowerCase(), item]));
  const agents = new Set<string>();
  const people = new Set<string>();
  for (const [, , name] of text.split(CODE).map((part, index) => (index % 2 ? " ".repeat(part.length) : part)).join("").matchAll(MENTION)) {
    const found = known.get(name!.toLowerCase());
    if (found) (found.kind === "agent" ? agents : people).add(found.id);
  }
  return { agents: [...agents], people: [...people] };
}

export function mentionSuggestions(draft: string, handles: readonly Handle[]): SlashSuggestion[] {
  const typing = TYPING.exec(draft);
  if (!typing) return [];
  const partial = typing[2]!.toLowerCase();
  const found = handles.filter(item => item.handle.toLowerCase().startsWith(partial) || (partial && item.kind === "person" && item.hint.toLowerCase().includes(partial)));
  if (found.length === 1 && found[0]!.handle.toLowerCase() === partial) return [];
  const before = draft.slice(0, draft.length - typing[2]!.length);
  return found.map(item => ({ key: `${item.kind}-${item.handle}`, label: item.label, hint: item.hint, draft: `${before}${item.handle} `, runs: false }));
}

export function roomMarkdown(text: string, message: Pick<RoomMessageView, "people" | "threads">, handles: readonly Handle[]): string {
  const named = new Set([...(message.threads ?? []).map(item => item.agent.toLowerCase()),
    ...handles.filter(item => item.kind === "person" && message.people?.includes(item.id)).map(item => item.handle.toLowerCase())]);
  return text.split(CODE).map((part, index) => (index % 2 ? part : part
    .replace(MENTION, (whole: string, before: string, name: string) => (named.has(name.toLowerCase()) ? `${before}**@${name.replace(/[_~#$^=+&-]/g, "\\$&")}**` : whole))
    .replace(/([^\n])\n(?=[^\n])/g, "$1  \n"))).join("");
}

const KEPT_CHARACTERS = 200_000;

export function keptRoom(view: RoomView): RoomView {
  const messages: RoomMessageView[] = [];
  let size = 0;
  for (const message of view.messages.toReversed()) {
    const { threads, ...said } = message;
    const kept = { ...said, ...(threads ? { threads: threads.map(({ error: _error, ...thread }) => ({ ...thread, state: thread.state === "started" ? thread.state : "unknown" as const })) } : {}) };
    size += JSON.stringify(kept).length;
    if (size > KEPT_CHARACTERS) break;
    messages.unshift(kept);
  }
  const answered = new Set(messages.map(message => message.replyTo));
  return { ...view, messages, quoted: [...view.messages.slice(0, -messages.length || undefined), ...view.quoted].filter(message => answered.has(message.id) && !messages.some(item => item.id === message.id)), more: view.more || messages.length < view.messages.length };
}

export interface RoomShown {
  messages: RoomMessageView[];
  quoted: ReadonlyMap<string, RoomMessage>;
  more: boolean;
  revision: string;
}

const quotes = (list: readonly RoomMessage[], kept?: ReadonlyMap<string, RoomMessage>): ReadonlyMap<string, RoomMessage> => new Map([...(kept ?? []), ...list.map(item => [item.id, item] as const)]);

export function latestRoom(kept: RoomShown | null, page: RoomView): RoomShown {
  const first = page.messages[0]?.id;
  const at = kept && first !== undefined ? kept.messages.findIndex(item => item.id === first) : -1;
  if (at < 0) return { messages: page.messages, quoted: quotes(page.quoted), more: page.more, revision: page.revision };
  return { messages: [...kept!.messages.slice(0, at), ...page.messages], quoted: quotes(page.quoted, kept!.quoted), more: at === 0 ? page.more : kept!.more, revision: page.revision };
}

export async function readAgain(kept: RoomShown, first: string, read: (before: string) => Promise<RoomView>): Promise<RoomView | null> {
  const oldest = kept.messages[0]?.id;
  if (oldest === undefined || oldest === first) return null;
  const found: RoomView = { messages: [], quoted: [], more: true, revision: kept.revision };
  let before = first;
  while (found.more && !found.messages.some(message => message.id === oldest)) {
    const page = await read(before);
    if (!page.messages.length) break;
    found.messages.unshift(...page.messages);
    found.quoted.push(...page.quoted);
    found.more = page.more;
    before = page.messages[0]!.id;
  }
  return found;
}

export function againRoom(kept: RoomShown, older: RoomView, first: string): RoomShown {
  const at = kept.messages.findIndex(message => message.id === first);
  return at < 0 ? kept : { ...kept, messages: [...older.messages, ...kept.messages.slice(at)], quoted: quotes(older.quoted, kept.quoted), more: older.more };
}

export function olderRoom(kept: RoomShown, page: RoomView, before: string): RoomShown {
  if (kept.messages[0]?.id !== before) return kept;
  return { messages: [...page.messages, ...kept.messages], quoted: quotes(page.quoted, kept.quoted), more: page.more, revision: kept.revision };
}

export function changedRoom(kept: RoomShown, message: RoomMessage): RoomShown {
  return { ...kept, messages: kept.messages.map(item => {
    if (item.id !== message.id) return item;
    const { threads: _threads, ...changed } = message;
    return { ...changed, ...(item.threads ? { threads: item.threads } : {}) };
  }), quoted: kept.quoted.has(message.id) ? quotes([message], kept.quoted) : kept.quoted };
}

const GROUPED_MS = 5 * 60_000;

export function followsOn(message: RoomMessage, before: RoomMessageView | undefined): boolean {
  return Boolean(before && before.author === message.author && !message.replyTo && !before.threads?.length && Date.parse(message.at) - Date.parse(before.at) < GROUPED_MS);
}
