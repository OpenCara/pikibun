import type { ConnectorInfo } from "../../shared/src/connector";
import type { HostDescription } from "../../shared/src/host-descriptions";
import type { MeshLink } from "../../shared/src/mesh-network";
import type { Workspace, WorkspaceRole } from "../../shared/src/types";

const SESSION_NAME = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.([A-Za-z0-9_-]{43})$/;

export function meshSessionName(session: string, host: string): string {
  return `${session}.${host}`;
}

export function parseMeshSessionName(name: string): { session: string; host: string } | undefined {
  const found = SESSION_NAME.exec(name);
  return found ? { session: found[1]!, host: found[2]! } : undefined;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export interface MeshDeviceRow {
  id: string;
  name: string;
  kind: "host" | "app" | "browser";
  you: boolean;
  reached: boolean;
  removable: boolean;
  expiresAt?: string;
}

export interface MeshDevices {
  devices: MeshDeviceRow[];
  enrolled: boolean;
  enrols: boolean;
  recovery: boolean;
  leaving: string[];
}

export type MeshOfferState = "offered" | "accepted" | "disabled" | "disallowed";

export interface MeshHostState {
  state: "listed" | "refused" | "unreachable" | "unaddressed" | "unasked" | "asking";
  creates: boolean;
  said?: string;
  offers?: Record<string, MeshOfferState>;
  descriptions?: Record<string, HostDescription>;
  link?: MeshLink;
}

export interface MeshOffer {
  id: string;
  name: string;
  kind: "host" | "credential" | "other";
  memberId: string;
  memberName: string;
  state: MeshOfferState;
  byName?: string;
  mine: boolean;
  host?: { id: string; name: string };
  credential?: { host: string; account: string; writes: boolean; repositories?: string[] };
  value: unknown;
}

export type MeshHost = ConnectorInfo & { mesh: MeshHostState };

export interface MeshMember {
  userId: string;
  role: WorkspaceRole;
  displayName: string;
  name?: string;
  username: null;
  githubLogin: string | null;
  devices: number;
  you: boolean;
  unconfirmed?: WorkspaceRole;
}

export type MeshWorkspace = Workspace & { members: number; first: boolean; continues?: string; successors?: string[] };

export interface MeshTold {
  told: { peers: number; reached: number };
}

export function toldText(told: { peers: number; reached: number } | undefined): string {
  if (!told || !told.peers) return "No other device was there to tell: they learn of it when they next sync.";
  return told.reached === told.peers ? `Told to ${told.peers === 1 ? "the one other device" : `all ${told.peers} devices`} it concerns.`
    : `Reached ${told.reached} of the ${told.peers} devices it concerns. The others learn of it when they next sync, and until then go by what they knew.`;
}
