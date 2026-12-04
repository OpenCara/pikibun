import { base64url, fromBase64url } from "./identity.js";
import type { Json } from "./log-rules.js";
import { PEER_SETTING, type SettingAuthor, type WorkspaceLogState } from "./workspace-log.js";
import type { WorkspaceRole } from "./types.js";

export { PEER_SETTING };

export const peerStates = ["inactive", "deleted"] as const;
export type PeerState = (typeof peerStates)[number];

export interface PeerEntry {
  device: string;
  state: PeerState;
  by: SettingAuthor;
  honoured: boolean;
}

const HEX_KEY = /^[0-9a-f]{64}$/;
const RANK: Record<WorkspaceRole, number> = { owner: 5, admin: 4, collaborator: 3, member: 2, viewer: 1 };

export function peerSettingKey(device: string): string {
  return `${PEER_SETTING}${Array.from(fromBase64url(device), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function peerOfKey(key: string): string | undefined {
  const hex = key.startsWith(PEER_SETTING) ? key.slice(PEER_SETTING.length) : "";
  return HEX_KEY.test(hex) ? base64url(Uint8Array.from(hex.match(/../g)!, byte => Number.parseInt(byte, 16))) : undefined;
}

export function peerValue(state: PeerState | null): Json {
  return state === null ? null : { state };
}

export function parsePeerValue(value: unknown): PeerState | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  const state = (value as { state?: unknown }).state;
  return keys.length === 1 && typeof state === "string" && (peerStates as readonly string[]).includes(state) ? state as PeerState : undefined;
}

export function outranks(workspace: WorkspaceLogState, author: SettingAuthor, person: string): boolean {
  if (author.person === person) return true;
  if (person === workspace.founder) return false;
  const mine = workspace.roles[author.person];
  if (!mine) return false;
  const acting: WorkspaceRole = author.browser && mine === "owner" ? "admin" : mine;
  const theirs = workspace.roles[person];
  if (acting === "owner") {
    if (theirs !== "owner") return true;
    const order = workspace.owners;
    const above = order.indexOf(author.person);
    const below = order.indexOf(person);
    return above >= 0 && below >= 0 && above < below;
  }
  if (acting !== "admin") return false;
  return theirs === undefined || RANK[theirs] < RANK.admin;
}

export function mayChangePeer(workspace: WorkspaceLogState, author: string, browser: boolean, person: string, device?: string): boolean {
  if (author === person) {
    const by = device === undefined ? undefined : peerSetBy(workspace, person, device);
    return by === undefined || by === person;
  }
  return outranks(workspace, { person: author, ...(browser ? { browser: true as const } : {}) }, person);
}

function standingOf(workspace: WorkspaceLogState, key: string, person: string): { state?: PeerState; by?: string } {
  let value: unknown = null;
  let setter: string | undefined;
  for (const write of workspace.peerWrites?.[key] ?? []) {
    const own = write.by.person === person;
    if (own ? setter !== undefined && setter !== person : !outranks(workspace, write.by, person)) continue;
    value = write.value;
    setter = parsePeerValue(write.value) ? write.by.person : undefined;
  }
  const state = parsePeerValue(value);
  return state ? { state, by: setter! } : {};
}

const standing = (workspace: WorkspaceLogState, key: string, person: string): PeerState | undefined => standingOf(workspace, key, person).state;

export function peerSetBy(workspace: WorkspaceLogState | undefined, person: string, device: string): string | undefined {
  return workspace ? standingOf(workspace, peerSettingKey(device), person).by : undefined;
}

export function peerEntries(workspace: WorkspaceLogState, ownerOf: (device: string) => string | undefined): PeerEntry[] {
  const entries: PeerEntry[] = [];
  for (const [key, writes] of Object.entries(workspace.peerWrites ?? {})) {
    const device = peerOfKey(key);
    const last = writes.at(-1);
    if (!device || !last) continue;
    const person = ownerOf(device);
    const honoured = person === undefined ? undefined : standing(workspace, key, person);
    const state = honoured ?? parsePeerValue(last.value);
    if (state) entries.push({ device, state, by: last.by, honoured: honoured !== undefined });
  }
  return entries.sort((left, right) => (left.device < right.device ? -1 : left.device > right.device ? 1 : 0));
}

export function peerState(workspace: WorkspaceLogState | undefined, person: string, device: string): PeerState | undefined {
  return workspace ? standing(workspace, peerSettingKey(device), person) : undefined;
}

export const peerTurnedOff = (workspace: WorkspaceLogState | undefined, person: string, device: string): boolean => peerState(workspace, person, device) !== undefined;

export const PEER_OFF = "An owner or admin of this workspace turned this device off in it: its other devices still reach it, and an owner or admin turns it on again";
