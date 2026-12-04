import type { MeshAddress } from "./mesh.js";
import type { MeshLink } from "./mesh-network.js";
import type { WorkspaceRole } from "./types.js";
import type { DeviceKind } from "./user-log.js";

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

export interface ConsoleNetwork {
  id: string;
  name: string;
  role?: WorkspaceRole;
  members: ConsoleMember[];
  hosts: ConsoleNetworkHost[];
  pendingOffers: number;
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

export type ConsoleOverview =
  | { enabled: false; reason: string }
  | {
    enabled: true;
    console: ConsoleSelf;
    machines: ConsoleMachine[];
    networks: ConsoleNetwork[];
    relay?: ConsoleRelay;
    syncedAt?: string;
    probedAt?: string;
  };

export const RELAY_ACCESS_PATH = "/api/mesh/relay/access";
export const RELAY_OPEN_MINUTES = 15;

export const consoleStatusOrder: Record<ConsoleMachineStatus, number> = { online: 0, offline: 1, unchecked: 2, unaddressed: 3 };
