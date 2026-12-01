import { base64url, fromBase64url } from "./identity.js";
import type { UserLogState } from "./user-log.js";

export const TRUSTED_SETTING = "trusted.";

export function trustedHostKey(device: string): string {
  return `${TRUSTED_SETTING}${Array.from(fromBase64url(device), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function trustedHosts(user: UserLogState | undefined): string[] {
  if (!user) return [];
  return user.devices.filter(device => device.kind === "host" && user.settings[trustedHostKey(device.key)] === true).map(device => device.key);
}

export const trustsHost = (user: UserLogState | undefined, device: string): boolean => trustedHosts(user).includes(device);

export const SERVED_SETTING = "served.";

export function servedHostKey(device: string): string {
  return `${SERVED_SETTING}${Array.from(fromBase64url(device), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export const servesOn = (user: UserLogState | undefined, device: string): boolean => user?.settings[servedHostKey(device)] === true;

export function servedHosts(user: UserLogState | undefined): string[] {
  const found: string[] = [];
  for (const [key, value] of Object.entries(user?.settings ?? {})) {
    const hex = value === true && key.startsWith(SERVED_SETTING) ? key.slice(SERVED_SETTING.length) : "";
    if (!/^[0-9a-f]{64}$/.test(hex)) continue;
    found.push(base64url(Uint8Array.from(hex.match(/../g)!, byte => Number.parseInt(byte, 16))));
  }
  return found.sort();
}
