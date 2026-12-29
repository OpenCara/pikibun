import { isAside } from "../../shared/src/mesh-preferences";
import type { SessionRecord } from "../../shared/src/types";
import type { Waiting, WaitingMention, WaitingOffer, WaitingRequest } from "./mesh-waiting";

export type Turn = "yours" | "working" | "rest";

type Aside = Readonly<Record<string, string>>;

export function sessionTurn(session: Pick<SessionRecord, "id" | "ownerId" | "status" | "activity" | "activityAt" | "nextScheduledAt" | "parentSessionId">, person: string, aside: Aside): Turn {
  if (session.status === "archived") return "rest";
  if (session.status === "provisioning" || session.activity === "working") return "working";
  if (session.ownerId !== person) return "rest";
  if (session.activity === "waiting") return "yours";
  if ((session.activity !== "done" && session.activity !== "failed") || !session.activityAt || session.parentSessionId) return "rest";
  if (session.activity === "done" && session.nextScheduledAt) return "rest";
  return isAside(aside, session.id, session.activityAt) ? "rest" : "yours";
}

export type YourTurn =
  | { kind: "session"; key: string; at: string; workspaceId: string; session: SessionRecord }
  | { kind: "mention"; key: string; at: string; workspaceId: string; mention: WaitingMention }
  | { kind: "request"; key: string; at: string; workspaceId: string; request: WaitingRequest }
  | { kind: "offer"; key: string; at: string; workspaceId: string; offer: WaitingOffer };

export interface Work {
  yours: YourTurn[];
  working: SessionRecord[];
  rest: SessionRecord[];
}

const newest = (left: { at: string; key: string }, right: { at: string; key: string }) => (left.at > right.at ? -1 : left.at < right.at ? 1 : left.key < right.key ? -1 : 1);
const since = (session: SessionRecord) => session.activityAt ?? session.createdAt;

export function workOf(sessions: readonly SessionRecord[], waiting: Waiting | null, person: string, aside: Aside): Work {
  const turns: Record<Turn, SessionRecord[]> = { yours: [], working: [], rest: [] };
  for (const session of sessions) if (session.status !== "archived") turns[sessionTurn(session, person, aside)].push(session);
  const bySince = (list: SessionRecord[]) => list.sort((left, right) => newest({ at: since(left), key: left.id }, { at: since(right), key: right.id }));
  const yours: YourTurn[] = [
    ...turns.yours.map((session): YourTurn => ({ kind: "session", key: `session:${session.id}`, at: since(session), workspaceId: session.workspaceId, session })),
    ...(waiting?.mentions ?? []).filter(mention => !isAside(aside, mention.messageId, mention.at))
      .map((mention): YourTurn => ({ kind: "mention", key: `mention:${mention.messageId}`, at: mention.at, workspaceId: mention.workspaceId, mention })),
    ...(waiting?.requests ?? []).map((request): YourTurn => ({ kind: "request", key: `request:${request.workspaceId}:${request.person}`, at: request.at, workspaceId: request.workspaceId, request })),
    ...(waiting?.offers ?? []).map((offer): YourTurn => ({ kind: "offer", key: `offer:${offer.workspaceId}:${offer.id}`, at: "", workspaceId: offer.workspaceId, offer })),
  ];
  return { yours: yours.sort(newest), working: bySince(turns.working), rest: bySince(turns.rest) };
}
