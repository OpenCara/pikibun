import type { DescribedHardware } from "./hardware.js";

export const roomLimits = {
  cpus: 2,
  memoryGb: 4,
  enough: 2,
  better: 1.5,
  leastMemoryGb: 1,
  leastDiskGb: 5,
  unknownCpus: 4,
  unknownMemoryGb: 8,
} as const;

export interface RoomHost {
  id: string;
  name: string;
  owner: string;
  activeSessions: number;
  hardware?: DescribedHardware;
}

export interface HostRoom {
  sessions: number;
  cpus: number;
  memoryGb: number;
  room: number;
  short: boolean;
  unreported?: true;
}

export interface HostChoice<T> {
  host: T;
  reason: string;
}

export function sameComputer(left: RoomHost, right: RoomHost): boolean {
  const [a, b] = [left.hardware, right.hardware];
  return left.id !== right.id && left.owner === right.owner && a !== undefined && b !== undefined && a.cpuModel !== undefined && a.cpuModel === b.cpuModel && a.cpus === b.cpus
    && ((a.wsl === true && b.platform === "win32") || (b.wsl === true && a.platform === "win32"));
}

const tenths = (value: number): number => Math.round(value * 10) / 10;

export function hostRoom(host: RoomHost, all: readonly RoomHost[] = []): HostRoom {
  const beside = all.filter(other => sameComputer(host, other));
  const at = (item: RoomHost) => (Number.isFinite(item.activeSessions) ? Math.max(0, item.activeSessions) : 0);
  const sessions = at(host) + beside.reduce((sum, other) => sum + at(other), 0) + 1;
  const hardware = host.hardware;
  const load = hardware?.load1 === undefined ? undefined : hardware.load1 + beside.reduce((sum, other) => sum + (other.hardware?.load1 ?? 0), 0);
  const freeCpus = hardware ? Math.max(0, load === undefined ? hardware.cpus / 2 : hardware.cpus - load) : roomLimits.unknownCpus;
  const freeMemoryGb = hardware ? hardware.freeMemoryGb : roomLimits.unknownMemoryGb;
  const [cpus, memoryGb] = [freeCpus / sessions, freeMemoryGb / sessions];
  return { sessions, cpus: tenths(cpus), memoryGb: tenths(memoryGb), room: Math.min(cpus / roomLimits.cpus, memoryGb / roomLimits.memoryGb),
    short: hardware !== undefined && (hardware.freeMemoryGb < roomLimits.leastMemoryGb || (hardware.freeDiskGb !== undefined && hardware.freeDiskGb < roomLimits.leastDiskGb)), ...(hardware ? {} : { unreported: true as const }) };
}

const rank = (room: HostRoom): number => (room.short ? 2 : room.unreported ? 1 : 0);

const shared = (room: HostRoom): string => room.unreported ? "it doesn't report its hardware" : `${room.cpus} free CPUs and ${room.memoryGb} GB of memory for each session at work`;

export function roomEnough(host: RoomHost, all: readonly RoomHost[] = []): boolean {
  const room = hostRoom(host, all);
  return !room.short && room.room >= roomLimits.enough;
}

export function chooseHost<T extends RoomHost>(qualified: readonly T[], self: string, all: readonly RoomHost[] = qualified): HostChoice<T> | undefined {
  const rated = qualified.map(host => ({ host, room: hostRoom(host, all) })).sort((left, right) => rank(left.room) - rank(right.room) || right.room.room - left.room.room
    || Number(right.host.id === self) - Number(left.host.id === self) || (left.host.name < right.host.name ? -1 : left.host.name > right.host.name ? 1 : 0) || (left.host.id < right.host.id ? -1 : 1));
  const best = rated[0];
  if (!best) return undefined;
  const here = rated.find(item => item.host.id === self);
  if (!here) return { host: best.host, reason: best.room.unreported ? `no host that qualifies and reports its hardware has room, and ${shared(best.room)}` : `it has the most room: ${shared(best.room)}` };
  if (best === here || (rank(here.room) === rank(best.room) && (here.room.short || here.room.room >= roomLimits.enough || best.room.room < here.room.room * roomLimits.better))) {
    return { host: here.host, reason: here.room.short ? "no host has room to spare, so it stays on this session's" : here.room.room >= roomLimits.enough ? `this session's host has room for it: ${shared(here.room)}`
      : `no other host has clearly more room than this session's: ${shared(here.room)}` };
  }
  if (best.room.unreported) return { host: best.host, reason: here.room.short
    ? `this session's host has too little free memory or disk, as has every other that qualifies and reports its hardware; ${shared(best.room)}` : "neither it nor this session's host reports its hardware, and it has fewer sessions at work" };
  return { host: best.host, reason: `it has more room than this session's host: ${shared(best.room)}, against ${here.room.short ? "too little free memory or disk there" : `${here.room.cpus} and ${here.room.memoryGb} GB there`}` };
}
