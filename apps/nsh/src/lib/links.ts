import { openUrl } from "nsh";
import { ApiError } from "../shared";

export const opensServerPages: boolean = false;

export function openServerLink(path: string): void {
  throw new ApiError(410, "gone", `Nothing serves ${path}: the app asks no Pikibun server.`);
}

export function messageLinkTarget(url: string): string | null {
  const address = url.trim();
  return /^(https?:\/\/|mailto:)/i.test(address) ? address : null;
}

export function openExternal(url: string): void {
  const address = typeof url === "string" ? messageLinkTarget(url) : null;
  if (address) void openUrl(address).catch(() => undefined);
}

export function openMessageLink(url: string): void {
  openExternal(url);
}
