import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MeshClient } from '../../../../packages/client/src/mesh-client.js';
import { MeshError, type MeshRelays, type MeshReport } from '../../../../packages/shared/src/mesh-endpoint.js';
import { validRelayUrl, type MeshAddress } from '../../../../packages/shared/src/mesh.js';
import { meshLink, type MeshLink } from '../../../../packages/shared/src/mesh-network.js';
import { publicRelays } from '../../../../packages/shared/src/mesh-relays.js';
import type { MeshTransport } from '../../../../packages/shared/src/mesh-transport.js';
import {
  consoleStatusOrder, type ConsoleMachine, type ConsoleNetwork, type ConsoleOverview,
} from '../../../../packages/shared/src/mesh-console.js';
import { FileKeep, FileLogStorage } from '../../../runner/src/mesh/storage.js';
import { RelayShares } from './relay-share.js';

const PROBE_MS = 60_000;
const PROBE_TIMEOUT_MS = 5_000;
const PROBES_AT_ONCE = 8;
const FIRST_PROBE_MS = 5_000;
const SYNC_WAIT_MS = 8_000;
const ADMITTED_MS = 5_000;

export interface MeshConsoleOptions {
  directory: string;
  name: string;
  transport: MeshTransport;
  relays?: MeshRelays;
  bind?: string;
  probeMs?: number;
  probeTimeoutMs?: number;
  syncMs?: number;
  syncWaitMs?: number;
  background?: boolean;
  report?: MeshReport;
  now?: () => number;
  relay?: { url?: string; answering: boolean };
  fetch?: typeof fetch;
  admittedMs?: number;
}

interface Seen {
  checked: number;
  online: boolean;
  lastSeen?: number;
  milliseconds?: number;
  link?: MeshLink;
  error?: string;
}

export interface MeshConsoleLike {
  overview(): Promise<ConsoleOverview>;
  enrol(code: string): Promise<{ person: string }>;
  refresh(): Promise<ConsoleOverview>;
  relayAdmits(device: string): Promise<boolean>;
  shareRelay(workspace: string, shared: boolean): Promise<ConsoleOverview>;
  openRelay(minutes: number): Promise<ConsoleOverview>;
}

export function consoleRelays(value: string | undefined): MeshRelays {
  const values = (value ?? '').split(',').map(item => item.trim()).filter(Boolean);
  if (!values.length || (values.length === 1 && values[0] === 'public')) return publicRelays();
  if (values.length === 1 && values[0] === 'none') return 'none';
  if (values.length === 1 && values[0] === 'iroh') return 'default';
  const invalid = values.find(item => !validRelayUrl(item));
  if (invalid !== undefined) throw new Error(`MESH_RELAYS: ${invalid} isn't a relay's address (https://, or http:// for one without a certificate), "none", "iroh" or "public"`);
  return values;
}

const iso = (time: number | undefined): string | undefined => time === undefined ? undefined : new Date(time).toISOString();

const reachable = (address: MeshAddress | undefined): address is MeshAddress => !!address && (!!address.relay || !!address.direct?.length);

const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

export class MeshConsole implements MeshConsoleLike {
  readonly #seen = new Map<string, Seen>();
  readonly #timers: ReturnType<typeof setTimeout>[] = [];
  readonly #now: () => number;
  #probing?: Promise<void>;
  #probedAt?: number;
  #syncedAt?: number;
  #closed = false;
  #admitted?: { at: number; devices: Promise<Set<string>> };

  private constructor(readonly client: MeshClient, private readonly options: MeshConsoleOptions, private readonly relay: RelayShares) {
    this.#now = options.now ?? Date.now;
  }

  static async open(options: MeshConsoleOptions): Promise<MeshConsole> {
    if (!isAbsolute(options.directory)) throw new Error('MESH_DIR must be an absolute path');
    const client = await MeshClient.open({
      transport: options.transport,
      storage: { keep: new FileKeep(options.directory), logs: new FileLogStorage(join(options.directory, 'logs')) },
      name: options.name, kind: 'app',
      ...(options.relays !== undefined ? { relays: options.relays } : {}), ...(options.bind ? { bind: options.bind } : {}),
      ...(options.syncMs ? { syncMs: options.syncMs } : {}), ...(options.report ? { report: options.report } : {}), ...(options.now ? { now: options.now } : {}),
      background: options.background !== false,
    });
    let relay: RelayShares;
    try {
      relay = await RelayShares.open({
        directory: options.directory, answering: options.relay?.answering ?? false, ...(options.relay?.url ? { url: options.relay.url } : {}),
        ...(options.now ? { now: options.now } : {}), ...(options.fetch ? { fetch: options.fetch } : {}),
      });
    } catch (error) {
      await client.close();
      throw error;
    }
    const opened = new MeshConsole(client, options, relay);
    if (options.background !== false) {
      const every = options.probeMs ?? PROBE_MS;
      const probe = () => { void opened.probe().catch(error => options.report?.('Checking which hosts answer failed', error)); };
      opened.#timers.push(setTimeout(probe, Math.min(FIRST_PROBE_MS, every)), setInterval(probe, every));
      for (const timer of opened.#timers) timer.unref?.();
    }
    return opened;
  }

  get device(): string { return this.client.device; }

  async enrol(code: string): Promise<{ person: string }> {
    const person = await this.client.enrol(code);
    this.#syncedAt = this.#now();
    void this.probe().catch(() => {});
    return { person };
  }

  async refresh(): Promise<ConsoleOverview> {
    if (await this.client.logs.known()) {
      const synced = this.client.sync().then(() => { this.#syncedAt = this.#now(); }, error => this.options.report?.('Syncing the logs failed', error));
      await Promise.race([synced, delay(this.options.syncWaitMs ?? SYNC_WAIT_MS, undefined, { ref: false })]);
    }
    await this.probe();
    return this.overview();
  }

  async relayAdmits(device: string): Promise<boolean> {
    const admitted = device === this.device || this.relay.isOpen() || (await this.#relayDevices()).has(device);
    this.relay.asked(device, admitted);
    return admitted;
  }

  async shareRelay(workspace: string, shared: boolean): Promise<ConsoleOverview> {
    if (shared && !(await this.#networks()).some(network => network.id === workspace)) throw new MeshError(404, "The console's person isn't in that workspace");
    await this.relay.share(workspace, shared);
    this.#admitted = undefined;
    return this.overview();
  }

  async openRelay(minutes: number): Promise<ConsoleOverview> {
    await this.relay.open(minutes);
    return this.overview();
  }

  #relayDevices(): Promise<Set<string>> {
    const now = this.#now();
    if (this.#admitted && now - this.#admitted.at < (this.options.admittedMs ?? ADMITTED_MS)) return this.#admitted.devices;
    const devices = (async () => {
      const found = new Set<string>([this.device]);
      const shared = new Set(this.relay.sharing.workspaces);
      if (!shared.size || !await this.client.logs.known()) return found;
      for (const workspace of await this.client.workspaces()) {
        if (!shared.has(workspace.id) || workspace.continued || !workspace.role) continue;
        for (const member of await this.client.members(workspace.id)) {
          for (const device of (await this.client.logs.store.user(member.person))?.devices ?? []) found.add(device.key);
        }
      }
      return found;
    })();
    const entry = { at: now, devices };
    this.#admitted = entry;
    devices.catch(() => { if (this.#admitted === entry) this.#admitted = undefined; });
    return devices;
  }

  probe(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#probing ??= (async () => {
      try {
        const [machines] = await Promise.all([this.#machines(), this.relay.ping(this.options.probeTimeoutMs ?? PROBE_TIMEOUT_MS)]);
        const targets = machines.filter(machine => machine.kind === 'host' && !machine.console && reachable(machine.address));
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
      const { milliseconds, path } = await this.client.endpoint.ping(address, { timeoutMs: this.options.probeTimeoutMs ?? PROBE_TIMEOUT_MS });
      const now = this.#now();
      this.#seen.set(device, { checked: now, online: true, lastSeen: now, milliseconds, link: meshLink(path) });
    } catch (error) {
      this.#seen.set(device, {
        checked: this.#now(), online: false, error: message(error),
        ...(before?.lastSeen !== undefined ? { lastSeen: before.lastSeen } : {}), ...(before?.link ? { link: before.link } : {}),
      });
    }
  }

  async #networks(): Promise<ConsoleNetwork[]> {
    const networks: ConsoleNetwork[] = [];
    for (const workspace of await this.client.workspaces()) {
      if (workspace.continued || !workspace.role) continue;
      const [members, hosts, offers] = await Promise.all([this.client.members(workspace.id), this.client.hosts(workspace.id), this.client.offers(workspace.id)]);
      networks.push({
        id: workspace.id, name: workspace.name, role: workspace.role,
        members: members.map(member => ({ person: member.person, role: member.role, devices: member.devices, you: member.you, ...(member.name ? { name: member.name } : {}) })),
        hosts: hosts.map(host => ({ device: host.device, name: host.name, person: host.person, ...(host.offer ? { offer: host.offer } : {}) })),
        pendingOffers: offers.filter(offer => !offer.answer).length,
      });
    }
    return networks.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  async #machines(networks?: ConsoleNetwork[]): Promise<ConsoleMachine[]> {
    const person = await this.client.logs.known();
    if (!person) return [];
    const found = networks ?? await this.#networks();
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
      const state = await this.client.logs.store.user(someone);
      if (!state) continue;
      const personName = typeof state.settings.name === 'string' ? state.settings.name : undefined;
      for (const device of state.devices) {
        const seen = this.#seen.get(device.key);
        const self = device.key === this.device;
        const addressed = reachable(device.address);
        const status = device.kind !== 'host' || !addressed ? (self ? 'online' : 'unaddressed') : !seen ? 'unchecked' : seen.online ? 'online' : 'offline';
        machines.push({
          device: device.key, kind: device.kind, name: device.name, person: someone, yours: someone === person, console: self, workspaces: [...workspaces],
          status, ...(personName ? { personName } : {}), ...(device.until ? { until: device.until } : {}), ...(device.address ? { address: device.address } : {}),
          ...(seen && device.kind === 'host' ? {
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

  async overview(): Promise<ConsoleOverview> {
    const identity = await this.client.identity();
    const networks = identity?.enrolled ? await this.#networks() : [];
    const machines = identity?.enrolled ? await this.#machines(networks) : [];
    return {
      enabled: true,
      console: {
        device: this.device, name: this.options.name, address: this.client.address(), enrolled: identity?.enrolled ?? false,
        ...(identity ? { person: identity.person } : {}), ...(identity?.name ? { personName: identity.name } : {}),
      },
      machines, networks,
      relay: this.relay.overview(identity?.enrolled ? (await this.#relayDevices().catch(() => new Set<string>())).size : 0),
      ...(this.#syncedAt !== undefined ? { syncedAt: iso(this.#syncedAt)! } : {}), ...(this.#probedAt !== undefined ? { probedAt: iso(this.#probedAt)! } : {}),
    };
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const timer of this.#timers) clearTimeout(timer);
    await this.#probing?.catch(() => {});
    await this.client.close();
  }
}
