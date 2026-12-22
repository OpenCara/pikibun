import { untracked } from "nsh";
import type { MediaLinkType } from "../../../../packages/shared/src/media";
import { segment } from "../shared";
import { session } from "./auth";

export interface MediaLink {
  url: string;
  path: string;
  kind: MediaLinkType["kind"];
  mimeType: string;
}

export interface HeldMediaLink extends MediaLink {
  release(): void;
}

export interface MediaLinkOptions {
  entry?: string;
  fresh?: boolean;
  download?: boolean;
}

export async function mediaLink(sessionId: string, path: string, options: MediaLinkOptions = {}): Promise<HeldMediaLink> {
  const { api } = untracked(session);
  const route = `/api/sessions/${segment(sessionId)}/media`;
  const body = { path, ...(options.entry !== undefined ? { entry: options.entry } : {}), ...(options.fresh ? { fresh: true } : {}), ...(options.download ? { download: true } : {}) };
  const { media } = await api<{ media: MediaLink }>(route, { method: "POST", body });
  let held = true;
  return {
    url: media.url, path: media.path, kind: media.kind, mimeType: media.mimeType,
    release() {
      if (!held) return;
      held = false;
      api(`${route}/release`, { method: "POST", body: { url: media.url } }).catch(() => undefined);
    },
  };
}

export async function withMediaLink<T>(sessionId: string, path: string, use: (link: MediaLink) => Promise<T>, options: MediaLinkOptions & { releaseAfterMs?: number } = {}): Promise<T> {
  const { releaseAfterMs, ...asked } = options;
  const link = await mediaLink(sessionId, path, asked);
  try {
    return await use(link);
  } finally {
    if (releaseAfterMs) setTimeout(() => link.release(), releaseAfterMs);
    else link.release();
  }
}

export function showMediaLink<T>(sessionId: string, path: string, options: MediaLinkOptions, prepare: (link: MediaLink) => T | Promise<T>,
  shown: (value: T) => void, failed: (reason: unknown) => void): () => void {
  let live = true;
  let held: HeldMediaLink | undefined;
  mediaLink(sessionId, path, options).then(async link => {
    if (!live) {
      link.release();
      return;
    }
    held = link;
    const value = await prepare(link);
    if (live) shown(value);
  }).catch(reason => { if (live) failed(reason); });
  return () => {
    live = false;
    held?.release();
  };
}
