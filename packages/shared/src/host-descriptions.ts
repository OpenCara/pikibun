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

export interface OwnersWords {
  text: string | null;
  round: number;
}

export interface HostDescriptionDecision {
  text: string;
  owners: string | null;
  round: number;
}

export interface HostDescription {
  text?: string;
  from?: "owner" | "workspace";
  owners?: string;
  waiting?: true;
}

const round = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

export const descriptionDecision = (text: string, owners: OwnersWords): Json => ({ text, owners: owners.text, round: owners.round });

export function changedWords(before: OwnersWords, text: string | null): OwnersWords | undefined {
  if (text === before.text) return undefined;
  return { text, round: text === null ? before.round + 1 : before.round };
}

export function parseDescriptionDecision(value: unknown): HostDescriptionDecision | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { text, owners, round: made } = value as Record<string, unknown>;
  return validDescription(text) && (owners === null || validDescription(owners)) && round(made) ? { text, owners, round: made } : undefined;
}

export function ownersWords(user: Pick<UserLogState, "settings"> | undefined, device: string): OwnersWords {
  const value = user?.settings[deviceDescriptionKey(device)];
  if (!value || typeof value !== "object" || Array.isArray(value) || !round(value.round)) return { text: null, round: 0 };
  return { text: validDescription(value.text) ? value.text : null, round: value.round };
}

export function hostDescription(state: Pick<WorkspaceLogState, "settings" | "roles">, person: string, user: Pick<UserLogState, "settings"> | undefined, device: string): HostDescription {
  const words = ownersWords(user, device);
  const owners = words.text ?? undefined;
  const decided = parseDescriptionDecision(state.settings[hostDescriptionKey(device)]);
  const said = owners === undefined ? {} : { owners };
  if (decided && decided.text !== decided.owners) {
    return { text: decided.text, from: "workspace", ...said, ...(owners !== undefined && owners !== decided.owners && owners !== decided.text ? { waiting: true as const } : {}) };
  }
  if (owners === undefined) return {};
  const accepted = decided?.round === words.round ? decided.text : undefined;
  if (state.roles[person] === "owner" || state.roles[person] === "admin" || accepted === owners) return { text: owners, from: "owner", owners };
  return { ...(accepted !== undefined ? { text: accepted, from: "owner" as const } : {}), owners, waiting: true };
}
