import { untracked } from "nsh";
import { mediaLimits, type MediaLinkType } from "../../../../packages/shared/src/media";
import { segment } from "../shared";
import { session } from "./auth";

export interface MediaLink {
  url: string;
  path: string;
  kind: MediaLinkType["kind"];
  mimeType: string;
  expiresAt: number;
}

const REFRESH_MS = 5 * 60 * 1000;
const links = new Map<string, { expiresAt: number; value: Promise<MediaLink> }>();

export function mediaLink(sessionId: string, path: string): Promise<MediaLink> {
  const current = untracked(session);
  const key = `${current.origin}\n${current.user.id}\n${sessionId}\n${path}`;
  const cached = links.get(key);
  if (cached && cached.expiresAt - Date.now() > REFRESH_MS) return cached.value;
  const value = current.api<{ media: MediaLink }>(`/api/sessions/${segment(sessionId)}/media`, { method: "POST", body: { path } })
    .then(({ media }) => ({ ...media, url: new URL(media.url, current.origin).href }));
  const entry = { expiresAt: Date.now() + mediaLimits.linkSeconds * 1000, value };
  links.set(key, entry);
  value.then(media => { entry.expiresAt = media.expiresAt; }, () => { if (links.get(key) === entry) links.delete(key); });
  return value;
}
