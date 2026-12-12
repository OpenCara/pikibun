import { peerTurnedOff } from "./mesh-peers.js";
import { deviceHolder, type DeviceListing, type UserDevice, type UserLogState } from "./user-log.js";
import type { WorkspaceLogState } from "./workspace-log.js";

export type PersonLogs = (person: string) => Promise<UserLogState | undefined>;

export type ListedDevice = UserDevice & { person: string };

export interface WorkspaceKey {
  key: string;
  listed: ListedDevice[];
  listings: DeviceListing[];
  holder?: string;
  off: boolean;
}

const listers = (state: WorkspaceLogState): string[] => Object.keys(state.roles).sort();

function judged(state: WorkspaceLogState, key: string, listed: ListedDevice[]): WorkspaceKey {
  const listings = listed.map(item => ({ person: item.person, signed: item.signed === true }));
  const holder = deviceHolder(listings);
  const off = holder ? peerTurnedOff(state, holder, key) : listings.some(item => peerTurnedOff(state, item.person, key));
  return { key, listed, listings, ...(holder ? { holder } : {}), off };
}

export async function workspaceKey(state: WorkspaceLogState, user: PersonLogs, key: string): Promise<WorkspaceKey> {
  const listed: ListedDevice[] = [];
  for (const person of listers(state)) {
    const device = (await user(person))?.devices.find(item => item.key === key);
    if (device) listed.push({ ...device, person });
  }
  return judged(state, key, listed);
}

export async function workspaceKeys(state: WorkspaceLogState, user: PersonLogs): Promise<Map<string, WorkspaceKey>> {
  const listed = new Map<string, ListedDevice[]>();
  for (const person of listers(state)) {
    for (const device of (await user(person))?.devices ?? []) listed.set(device.key, [...listed.get(device.key) ?? [], { ...device, person }]);
  }
  return new Map([...listed].map(([key, items]) => [key, judged(state, key, items)]));
}

export const heldOn = (keys: ReadonlyMap<string, WorkspaceKey>, person: string, key: string): boolean => {
  const found = keys.get(key);
  return found?.holder === person && !found.off;
};

export async function workspaceHostOf(state: WorkspaceLogState, user: PersonLogs, key: string): Promise<string | undefined> {
  const found = await workspaceKey(state, user, key);
  return found.listed.some(item => item.person === found.holder && item.kind === "host") ? found.holder : undefined;
}
