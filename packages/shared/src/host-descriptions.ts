import { fromBase64url } from "./identity.js";
import type { Json } from "./log-rules.js";
import type { UserLogState } from "./user-log.js";
import type { WorkspaceLogState } from "./workspace-log.js";

export const DEVICE_DESCRIPTION_SETTING = "device-description.";
export const HOST_DESCRIPTION_SETTING = "host-description.";
export const hostDescriptionLimit = 500;

const hex = (device: string): string => Array.from(fromBase64url(device), byte => byte.toString(16).padStart(2, "0")).join("");

export const deviceDescriptionKey = (device: string): string => `${DEVICE_DESCRIPTION_SETTING}${hex(device)}`;
export const hostDescriptionKey = (device: string): string => `${HOST_DESCRIPTION_SETTING}${hex(device)}`;

export const plainDescription = (text: string): string => text.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, " ").trim();

export const validDescription = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= hostDescriptionLimit && plainDescription(value) === value;

export interface HostDescriptionDecision {
  text: string;
  owners: string | null;
}

export interface HostDescription {
  text?: string;
  from?: "owner" | "workspace";
  owners?: string;
  waiting?: true;
}

export const descriptionDecision = (text: string, owners: string | undefined): Json => ({ text, owners: owners ?? null });

export function parseDescriptionDecision(value: unknown): HostDescriptionDecision | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { text, owners } = value as Record<string, unknown>;
  return validDescription(text) && (owners === null || validDescription(owners)) ? { text, owners } : undefined;
}

export function ownersDescription(user: Pick<UserLogState, "settings"> | undefined, device: string): string | undefined {
  const value = user?.settings[deviceDescriptionKey(device)];
  return validDescription(value) ? value : undefined;
}

export function hostDescription(state: Pick<WorkspaceLogState, "settings" | "roles">, person: string, user: Pick<UserLogState, "settings"> | undefined, device: string): HostDescription {
  const owners = ownersDescription(user, device);
  const decided = parseDescriptionDecision(state.settings[hostDescriptionKey(device)]);
  const said = owners === undefined ? {} : { owners };
  if (decided && decided.text !== decided.owners) {
    return { text: decided.text, from: "workspace", ...said, ...(owners !== undefined && owners !== decided.owners && owners !== decided.text ? { waiting: true as const } : {}) };
  }
  if (owners === undefined) return {};
  if (state.roles[person] === "owner" || state.roles[person] === "admin" || decided?.text === owners) return { text: owners, from: "owner", owners };
  return { ...(decided ? { text: decided.text, from: "owner" as const } : {}), owners, waiting: true };
}
