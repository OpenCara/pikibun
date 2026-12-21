import { base64url, fromBase64url } from "./identity.js";
import type { Json } from "./log-rules.js";
import { SERVED_SETTING, TRUSTED_SETTING, type UserLogState } from "./user-log.js";

export { SERVED_SETTING, TRUSTED_SETTING };

export function trustedHostKey(device: string): string {
  return `${TRUSTED_SETTING}${Array.from(fromBase64url(device), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

function setByFullDevice(user: UserLogState | undefined, key: string): Json | undefined {
  return user?.trustWrites?.[key]?.filter(write => !write.by.browser).at(-1)?.value;
}

export function trustedHosts(user: UserLogState | undefined): string[] {
  if (!user) return [];
  return user.devices.filter(device => device.kind === "host" && setByFullDevice(user, trustedHostKey(device.key)) === true).map(device => device.key);
}

export const trustsHost = (user: UserLogState | undefined, device: string): boolean => trustedHosts(user).includes(device);

export function trustedFromBrowserOnly(user: UserLogState | undefined): string[] {
  if (!user) return [];
  const trusted = trustedHosts(user);
  return user.devices.filter(device => device.kind === "host" && !trusted.includes(device.key) && user.settings[trustedHostKey(device.key)] === true).map(device => device.key);
}

export function untrustsHost(user: UserLogState | undefined, device: string): boolean {
  if (!user) return false;
  if (user.removed[device] !== undefined) return true;
  if (!user.devices.some(item => item.key === device && item.kind === "host")) return false;
  const set = setByFullDevice(user, trustedHostKey(device));
  return set !== undefined && set !== true;
}

export function servedHostKey(device: string): string {
  return `${SERVED_SETTING}${Array.from(fromBase64url(device), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export const servesOn = (user: UserLogState | undefined, device: string): boolean => setByFullDevice(user, servedHostKey(device)) === true;

function servedDevice(key: string): string | undefined {
  const hex = key.startsWith(SERVED_SETTING) ? key.slice(SERVED_SETTING.length) : "";
  return /^[0-9a-f]{64}$/.test(hex) ? base64url(Uint8Array.from(hex.match(/../g)!, byte => Number.parseInt(byte, 16))) : undefined;
}

export function servedHosts(user: UserLogState | undefined): string[] {
  const found: string[] = [];
  for (const key of Object.keys(user?.trustWrites ?? {})) {
    const device = setByFullDevice(user, key) === true ? servedDevice(key) : undefined;
    if (device) found.push(device);
  }
  return found.sort();
}

export function servedFromBrowserOnly(user: UserLogState | undefined): string[] {
  const found: string[] = [];
  for (const [key, value] of Object.entries(user?.settings ?? {})) {
    const device = value === true && setByFullDevice(user, key) !== true ? servedDevice(key) : undefined;
    if (device) found.push(device);
  }
  return found.sort();
}
