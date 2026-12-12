import { IDENTITY_KEY } from "./identity.js";
import { invitedRoles, type MeshAddress } from "./mesh.js";
import { consoleStatusOrder, type ConsoleAction, type ConsoleJoinRequests, type ConsoleMachine, type ConsoleNetwork, type ConsoleNetworkDevice, type ConsoleView } from "./mesh-console.js";
import { MeshError, type MeshReport } from "./mesh-endpoint.js";
import { JOIN_REQUESTS_SETTING, type Announced, type MeshLogs } from "./mesh-logs.js";
import { meshLink, type MeshLink } from "./mesh-network.js";
import type { MeshPath } from "./mesh-transport.js";
import { hostOffer } from "./mesh-offers.js";
import { mayChangePeer, parsePeerValue, peerSettingKey, peerState, peerStates, type PeerState } from "./mesh-peers.js";
import { deviceHolder, type DeviceListing, type UserLogState } from "./user-log.js";
import type { MemberRole } from "./workspace-log.js";

const PROBE_TIMEOUT_MS = 5_000;
const PROBES_AT_ONCE = 8;
const SYNC_WAIT_MS = 8_000;
const LOG_ID = /^[A-Za-z0-9_-]{43}$/;
const ROLES: readonly string[] = ["owner", "admin", "collaborator", "member", "viewer", "none"];

export interface ConsoleBacking {
  logs: MeshLogs;
  name: string;
  address(): MeshAddress;
  ping(address: MeshAddress, timeoutMs: number): Promise<{ milliseconds: number; path: MeshPath }>;
  sync(): Promise<unknown>;
  enrolled?(): Promise<{ person: string; name?: string; enrolled: boolean } | undefined>;
}

export interface ConsoleCoreOptions {
  now?: () => number;
  report?: MeshReport;
  probeTimeoutMs?: number;
  syncWaitMs?: number;
}

interface Seen {
  checked: number;
  online: boolean;
  lastSeen?: number;
  milliseconds?: number;
  link?: MeshLink;
  error?: string;
}

const iso = (time: number | undefined): string | undefined => time === undefined ? undefined : new Date(time).toISOString();

const reachable = (address: MeshAddress | undefined): address is MeshAddress => !!address && (!!address.relay || !!address.direct?.length);

const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

const managing = (role: string | undefined): boolean => role === "owner" || role === "admin";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function parseConsoleAction(value: unknown): ConsoleAction | null {
  const input = record(value);
  if (!input) return null;
  const keys = Object.keys(input);
  const only = (...names: string[]) => keys.every(key => key === "action" || names.includes(key)) && names.every(name => name in input);
  const id = (field: unknown): field is string => typeof field === "string" && LOG_ID.test(field);
  const role = (field: unknown): field is string => typeof field === "string" && ROLES.includes(field);
  if (!id(input.workspace)) return null;
  const workspace = input.workspace;
  if (input.action === "invite" && only("workspace", "role") && typeof input.role === "string" && (invitedRoles as readonly string[]).includes(input.role)) return { action: "invite", workspace, role: input.role };
  if (input.action === "role" && only("workspace", "member", "role") && id(input.member) && role(input.role)) return { action: "role", workspace, member: input.member, role: input.role };
  if (input.action === "peer" && only("workspace", "device", "state") && typeof input.device === "string" && IDENTITY_KEY.test(input.device)
    && (input.state === null || (typeof input.state === "string" && (peerStates as readonly string[]).includes(input.state)))) {
    return { action: "peer", workspace, device: input.device, state: input.state as PeerState | null };
  }
  if (input.action === "requests" && only("workspace")) return { action: "requests", workspace };
  if (input.action === "admit" && only("workspace", "member", "role") && id(input.member) && typeof input.role === "string" && (invitedRoles as readonly string[]).includes(input.role)) {
    return { action: "admit", workspace, member: input.member, role: input.role };
  }
  if (input.action === "refuse" && only("workspace", "member") && id(input.member)) return { action: "refuse", workspace, member: input.member };
  if (input.action === "join-requests" && only("workspace", "on") && typeof input.on === "boolean") return { action: "join-requests", workspace, on: input.on };
  if (input.action === "link" && only("workspace")) return { action: "link", workspace };
  return null;
}

export class ConsoleCore {
  readonly #seen = new Map<string, Seen>();
  readonly #now: () => number;
  #probing?: Promise<void>;
  #probedAt?: number;
  #syncedAt?: number;
  #closed = false;

  constructor(private readonly backing: ConsoleBacking, private readonly options: ConsoleCoreOptions = {}) {
    this.#now = options.now ?? Date.now;
  }

  get logs(): MeshLogs { return this.backing.logs; }

  synced(): void { this.#syncedAt = this.#now(); }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#probing?.catch(() => {});
  }

  async #identity(): Promise<{ person: string; name?: string; enrolled: boolean } | undefined> {
    if (this.backing.enrolled) return this.backing.enrolled();
    const person = await this.logs.known();
    if (!person) return undefined;
    const { state } = await this.logs.me();
    const name = typeof state.settings.name === "string" ? state.settings.name : undefined;
    return { person, ...(name ? { name } : {}), enrolled: state.devices.some(device => device.key === this.logs.device) };
  }

  async refresh(): Promise<ConsoleView> {
    if (await this.logs.known()) {
      const synced = this.backing.sync().then(() => { this.#syncedAt = this.#now(); }, error => this.options.report?.("Syncing the logs failed", error));
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([synced, new Promise(resolve => { timer = setTimeout(resolve, this.options.syncWaitMs ?? SYNC_WAIT_MS); })]);
      clearTimeout(timer);
    }
    await this.probe();
    return this.view();
  }

  probe(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#probing ??= (async () => {
      try {
        const targets = (await this.machines()).filter(machine => machine.kind === "host" && !machine.console && reachable(machine.address));
        let next = 0;
        const worker = async () => {
          while (next < targets.length && !this.#closed) {
            const machine = targets[next++]!;
            await this.#ping(machine.device, machine.address!);
          }
        };
        await Promise.all(Array.from({ length: Math.min(PROBES_AT_ONCE, targets.length) }, worker));
        this.#probedAt = this.#now();
      } finally {
        this.#probing = undefined;
      }
    })();
    return this.#probing;
  }

  async #ping(device: string, address: MeshAddress): Promise<void> {
    const before = this.#seen.get(device);
    try {
      const { milliseconds, path } = await this.backing.ping(address, this.options.probeTimeoutMs ?? PROBE_TIMEOUT_MS);
      const now = this.#now();
      this.#seen.set(device, { checked: now, online: true, lastSeen: now, milliseconds, link: meshLink(path) });
    } catch (error) {
      this.#seen.set(device, {
        checked: this.#now(), online: false, error: message(error),
        ...(before?.lastSeen !== undefined ? { lastSeen: before.lastSeen } : {}), ...(before?.link ? { link: before.link } : {}),
      });
    }
  }

  async networks(): Promise<ConsoleNetwork[]> {
    const networks: ConsoleNetwork[] = [];
    const browser = this.logs.kind === "browser";
    for (const workspace of await this.logs.workspaces()) {
      if (workspace.continued || !workspace.role) continue;
      const state = await this.logs.store.workspace(workspace.id);
      if (!state) continue;
      const me = (await this.logs.me()).person;
      const manages = managing(state.roles[me]);
      const members = await this.logs.members(workspace.id);
      const hosts: ConsoleNetwork["hosts"] = [];
      const devices: ConsoleNetworkDevice[] = [];
      const users = new Map<string, UserLogState | undefined>();
      for (const member of members) users.set(member.person, await this.logs.store.user(member.person));
      const listings = new Map<string, DeviceListing[]>();
      for (const [member, user] of users) {
        for (const device of user?.devices ?? []) listings.set(device.key, [...listings.get(device.key) ?? [], { person: member, signed: device.signed === true }]);
      }
      for (const [member, user] of users) {
        for (const device of user?.devices ?? []) {
          const set = parsePeerValue(state.settings[peerSettingKey(device.key)]);
          const standing = peerState(state, member, device.key);
          const listed = listings.get(device.key) ?? [];
          const shared = listed.length > 1 ? listed : undefined;
          const holder = shared && deviceHolder(shared);
          const held = !shared || holder === member;
          devices.push({
            device: device.key, name: device.name, kind: device.kind, person: member, changeable: manages && held && mayChangePeer(state, me, browser, member, device.key),
            ...(standing ? { state: standing } : {}), ...(set && !standing ? { set } : {}), ...(shared ? { shared, ...(holder ? { holder } : {}) } : {}),
          });
          if (device.kind !== "host" || !held) continue;
          const offer = hostOffer(state, member, device.key);
          hosts.push({ device: device.key, name: device.name, person: member, ...(offer ? { offer: offer.answer ?? "offered" } : {}) });
        }
      }
      networks.push({
        id: workspace.id, name: workspace.name, role: workspace.role, manages,
        members: members.map(member => ({ person: member.person, role: member.role, devices: member.devices, you: member.you, ...(member.name ? { name: member.name } : {}) })),
        hosts, devices, joinRequests: state.settings[JOIN_REQUESTS_SETTING] === "on",
        pendingOffers: state.offers.filter(offer => !offer.answer).length,
      });
    }
    return networks.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  async machines(networks?: ConsoleNetwork[]): Promise<ConsoleMachine[]> {
    const person = await this.logs.known();
    if (!person) return [];
    const found = networks ?? await this.networks();
    const people = new Map<string, string[]>([[person, []]]);
    for (const network of found) {
      for (const member of network.members) {
        const list = people.get(member.person) ?? [];
        list.push(network.id);
        people.set(member.person, list);
      }
    }
    const machines: ConsoleMachine[] = [];
    for (const [someone, workspaces] of people) {
      const state = await this.logs.store.user(someone);
      if (!state) continue;
      const personName = typeof state.settings.name === "string" ? state.settings.name : undefined;
      for (const device of state.devices) {
        const seen = this.#seen.get(device.key);
        const self = device.key === this.logs.device;
        const addressed = reachable(device.address);
        const status = device.kind !== "host" || !addressed ? (self ? "online" : "unaddressed") : !seen ? "unchecked" : seen.online ? "online" : "offline";
        machines.push({
          device: device.key, kind: device.kind, name: device.name, person: someone, yours: someone === person, console: self, workspaces: [...workspaces],
          status, ...(personName ? { personName } : {}), ...(device.until ? { until: device.until } : {}), ...(device.address ? { address: device.address } : {}),
          ...(seen && device.kind === "host" ? {
            checkedAt: iso(seen.checked)!, ...(seen.lastSeen !== undefined ? { lastSeen: iso(seen.lastSeen)! } : {}),
            ...(seen.online && seen.milliseconds !== undefined ? { milliseconds: seen.milliseconds } : {}), ...(seen.link ? { link: seen.link } : {}),
            ...(seen.error && !seen.online ? { error: seen.error } : {}),
          } : {}),
        });
      }
    }
    return machines.sort((a, b) => Number(b.yours) - Number(a.yours) || consoleStatusOrder[a.status] - consoleStatusOrder[b.status]
      || a.name.localeCompare(b.name) || a.device.localeCompare(b.device));
  }

  async view(): Promise<ConsoleView> {
    const identity = await this.#identity();
    const networks = identity?.enrolled ? await this.networks() : [];
    const machines = identity?.enrolled ? await this.machines(networks) : [];
    return {
      console: {
        device: this.logs.device, name: this.backing.name, address: this.backing.address(), enrolled: identity?.enrolled ?? false,
        ...(identity ? { person: identity.person } : {}), ...(identity?.name ? { personName: identity.name } : {}),
      },
      machines, networks,
      ...(this.#syncedAt !== undefined ? { syncedAt: iso(this.#syncedAt)! } : {}), ...(this.#probedAt !== undefined ? { probedAt: iso(this.#probedAt)! } : {}),
    };
  }

  async #network(workspace: string): Promise<string> {
    const current = await this.logs.current(workspace);
    const state = await this.logs.store.workspace(current);
    if (!state?.roles[(await this.logs.me()).person]) throw new MeshError(404, "Your person isn't in that workspace, as this console's logs have it");
    return current;
  }

  async act(action: ConsoleAction): Promise<{ code?: string; link?: string; reached?: Announced; requests?: ConsoleJoinRequests }> {
    const workspace = await this.#network(action.workspace);
    if (action.action === "invite") return { code: await this.logs.inviteCode(workspace, action.role as (typeof invitedRoles)[number]) };
    if (action.action === "role") return { reached: await this.logs.setRole(workspace, action.member, action.role as MemberRole) };
    if (action.action === "peer") return { reached: await this.logs.setPeer(workspace, action.device, action.state) };
    if (action.action === "join-requests") return { reached: await this.logs.setWorkspace(workspace, JOIN_REQUESTS_SETTING, action.on ? "on" : null) };
    if (action.action === "link") return { link: await this.logs.networkLink(workspace) };
    if (action.action === "admit") return { reached: await this.logs.admitRequest(workspace, action.member, action.role as (typeof invitedRoles)[number]) };
    if (action.action === "refuse") await this.logs.refuseRequest(workspace, action.member);
    return { requests: { workspace, ...await this.logs.joinRequests(workspace) } };
  }
}
