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

export function servedHosts(user: UserLogState | undefined): string[] {
  const found: string[] = [];
  for (const key of Object.keys(user?.trustWrites ?? {})) {
    const hex = key.startsWith(SERVED_SETTING) && setByFullDevice(user, key) === true ? key.slice(SERVED_SETTING.length) : "";
    if (!/^[0-9a-f]{64}$/.test(hex)) continue;
    found.push(base64url(Uint8Array.from(hex.match(/../g)!, byte => Number.parseInt(byte, 16))));
  }
  return found.sort();
}
