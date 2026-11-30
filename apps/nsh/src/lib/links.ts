import { openUrl } from "nsh";
import { ApiError } from "../shared";

export const opensServerPages: boolean = false;

export function openServerLink(path: string): void {
  throw new ApiError(410, "gone", `Nothing serves ${path}: the app asks no Pikibun server.`);
}

export function openExternal(url: string): void {
  void openUrl(url).catch(() => undefined);
}

export function messageLinkTarget(url: string): string | null {
  const address = url.trim();
  return /^(https?:\/\/|mailto:)/i.test(address) ? address : null;
}

export function openMessageLink(url: string): void {
  const address = messageLinkTarget(url);
  if (address) openExternal(address);
}
