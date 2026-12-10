import type { JoinRequest, MeshAddress } from "./mesh.js";
import type { MeshLink } from "./mesh-network.js";
import type { PeerState } from "./mesh-peers.js";
import type { WorkspaceRole } from "./types.js";
import type { DeviceKind, DeviceListing } from "./user-log.js";

export type ConsoleMachineStatus = "online" | "offline" | "unchecked" | "unaddressed";

export interface ConsoleMachine {
  device: string;
  kind: DeviceKind;
  name: string;
  person: string;
  personName?: string;
  yours: boolean;
  console: boolean;
  workspaces: string[];
  until?: string;
  address?: MeshAddress;
  status: ConsoleMachineStatus;
  lastSeen?: string;
  checkedAt?: string;
  milliseconds?: number;
  link?: MeshLink;
  error?: string;
}

export interface ConsoleMember {
  person: string;
  name?: string;
  role: WorkspaceRole;
  devices: number;
  you: boolean;
}

export interface ConsoleNetworkHost {
  device: string;
  name: string;
  person: string;
  offer?: "offered" | "accepted" | "disabled" | "disallowed";
}

export interface ConsoleNetworkDevice {
  device: string;
  name: string;
  kind: DeviceKind;
  person: string;
  state?: PeerState;
  set?: PeerState;
  changeable: boolean;
  shared?: DeviceListing[];
  holder?: string;
}

export interface ConsoleNetwork {
  id: string;
  name: string;
  role?: WorkspaceRole;
  manages: boolean;
  members: ConsoleMember[];
  hosts: ConsoleNetworkHost[];
  devices: ConsoleNetworkDevice[];
  joinRequests: boolean;
  pendingOffers: number;
}

export interface ConsoleJoinRequest extends JoinRequest {
  hosts: string[];
}

export interface ConsoleJoinRequests {
  workspace: string;
  requests: ConsoleJoinRequest[];
  asked: number;
  answered: number;
}

export interface ConsoleSelf {
  device: string;
  name: string;
  address: MeshAddress;
  person?: string;
  personName?: string;
  enrolled: boolean;
}

export type ConsoleRelayStatus = "up" | "down" | "unchecked" | "unaddressed";

export interface ConsoleRelayRefusal {
  device: string;
  at: string;
  times: number;
}

export interface ConsoleRelay {
  url?: string;
  answering: boolean;
  status: ConsoleRelayStatus;
  checkedAt?: string;
  milliseconds?: number;
  error?: string;
  shared: string[];
  openUntil?: string;
  admitted: number;
  askedAt?: string;
  refused: ConsoleRelayRefusal[];
}

export interface ConsoleView {
  console: ConsoleSelf;
  machines: ConsoleMachine[];
  networks: ConsoleNetwork[];
  syncedAt?: string;
  probedAt?: string;
}

export type ConsoleOverview =
  | { enabled: false; reason: string }
  | ({ enabled: true; relay?: ConsoleRelay } & ConsoleView);

export type ConsoleAction =
  | { action: "invite"; workspace: string; role: string }
  | { action: "role"; workspace: string; member: string; role: string }
  | { action: "peer"; workspace: string; device: string; state: PeerState | null }
  | { action: "requests"; workspace: string }
  | { action: "admit"; workspace: string; member: string; role: string }
  | { action: "refuse"; workspace: string; member: string }
  | { action: "join-requests"; workspace: string; on: boolean }
  | { action: "link"; workspace: string };

export type ConsoleActionAnswer =
  | { overview: ConsoleOverview; code?: string; link?: string; reached?: { peers: number; reached: number } }
  | ConsoleJoinRequests;

export const RELAY_ACCESS_PATH = "/api/mesh/relay/access";
export const RELAY_OPEN_MINUTES = 15;

export const consoleStatusOrder: Record<ConsoleMachineStatus, number> = { online: 0, offline: 1, unchecked: 2, unaddressed: 3 };
