import { fromBase64url } from "./identity.js";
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
