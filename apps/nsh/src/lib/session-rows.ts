import type { SessionRecord } from "../shared";

export function shortAge(value: string, now = Date.now()): string {
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return "";
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 10_080) return `${Math.floor(minutes / 1440)}d`;
  const date = new Date(time);
  return `${date.getDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getMonth()]}`;
}

export function sessionOwnerLabel(item: Pick<SessionRecord, "ownerId" | "ownerName" | "permissions">, userId: string): string {
  if (item.ownerId === userId) return "";
  const viewer = Boolean(item.permissions?.length) && item.permissions!.every(permission => permission === "read");
  const owner = item.ownerName?.trim();
  return owner ? `${owner}${viewer ? " · Viewer" : ""}` : viewer ? "Viewer" : "Shared";
}

export function forwardedLabel(item: Pick<SessionRecord, "forwarded">, severalComputers: boolean): string {
  const forwarded = item.forwarded;
  if (!forwarded) return "";
  return [...(severalComputers ? [forwarded.hostName] : []), ...(forwarded.online ? [] : ["Offline"])].join(" · ");
}

export function matchesSession(item: Pick<SessionRecord, "title" | "ownerName">, needle: string): boolean {
  return !needle || item.title.toLowerCase().includes(needle) || Boolean(item.ownerName?.toLowerCase().includes(needle));
}
