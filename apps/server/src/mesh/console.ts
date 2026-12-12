import { isAbsolute, join } from 'node:path';
import { MeshClient } from '../../../../packages/client/src/mesh-client.js';
import { MeshError, type MeshRelays, type MeshReport } from '../../../../packages/shared/src/mesh-endpoint.js';
import { validRelayUrl } from '../../../../packages/shared/src/mesh.js';
import { publicRelays } from '../../../../packages/shared/src/mesh-relays.js';
import type { MeshTransport } from '../../../../packages/shared/src/mesh-transport.js';
import { ConsoleCore } from '../../../../packages/shared/src/mesh-console-core.js';
import type { ConsoleAction, ConsoleActionAnswer, ConsoleOverview } from '../../../../packages/shared/src/mesh-console.js';
import { workspaceKeys } from '../../../../packages/shared/src/mesh-holders.js';
import { FileKeep, FileLogStorage } from '../../../runner/src/mesh/storage.js';
import { RelayShares } from './relay-share.js';

const PROBE_MS = 60_000;
const FIRST_PROBE_MS = 5_000;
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

export interface MeshConsoleLike {
  overview(): Promise<ConsoleOverview>;
  enrol(code: string): Promise<{ person: string }>;
  refresh(): Promise<ConsoleOverview>;
  act(action: ConsoleAction): Promise<ConsoleActionAnswer>;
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

export class MeshConsole implements MeshConsoleLike {
  readonly #timers: ReturnType<typeof setTimeout>[] = [];
  readonly #now: () => number;
  readonly #core: ConsoleCore;
  #admitted?: { at: number; devices: Promise<Set<string>> };

  private constructor(readonly client: MeshClient, private readonly options: MeshConsoleOptions, private readonly relay: RelayShares) {
    this.#now = options.now ?? Date.now;
    this.#core = new ConsoleCore({
      logs: client.logs, name: options.name, address: () => client.address(),
      ping: (address, timeoutMs) => client.endpoint.ping(address, { timeoutMs }),
      sync: () => client.sync(),
      enrolled: async () => {
        const identity = await client.identity();
        return identity && { person: identity.person, enrolled: identity.enrolled, ...(identity.name ? { name: identity.name } : {}) };
      },
    }, {
      ...(options.now ? { now: options.now } : {}), ...(options.report ? { report: options.report } : {}),
      ...(options.probeTimeoutMs ? { probeTimeoutMs: options.probeTimeoutMs } : {}), ...(options.syncWaitMs ? { syncWaitMs: options.syncWaitMs } : {}),
    });
  }

  static async open(options: MeshConsoleOptions): Promise<MeshConsole> {
    if (!isAbsolute(options.directory)) throw new Error('MESH_DIR must be an absolute path');
    const client = await MeshClient.open({
      transport: options.transport,
      storage: { keep: new FileKeep(options.directory), logs: new FileLogStorage(join(options.directory, 'logs')) },
      name: options.name, kind: 'app', fixedRelays: true,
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
    this.#core.synced();
    void this.probe().catch(() => {});
    return { person };
  }

  async refresh(): Promise<ConsoleOverview> {
    await Promise.all([this.#core.refresh(), this.relay.ping(this.options.probeTimeoutMs ?? 5_000)]);
    return this.overview();
  }

  async act(action: ConsoleAction): Promise<ConsoleActionAnswer> {
    const done = await this.#core.act(action);
    if (done.requests) return done.requests;
    this.#admitted = undefined;
    return { overview: await this.overview(), ...(done.code ? { code: done.code } : {}), ...(done.link ? { link: done.link } : {}), ...(done.reached ? { reached: done.reached } : {}) };
  }

  async relayAdmits(device: string): Promise<boolean> {
    const admitted = device === this.device || this.relay.isOpen() || (await this.#relayDevices()).has(device);
    this.relay.asked(device, admitted);
    return admitted;
  }

  async shareRelay(workspace: string, shared: boolean): Promise<ConsoleOverview> {
    if (shared && !(await this.#core.networks()).some(network => network.id === workspace)) throw new MeshError(404, "The console's person isn't in that workspace");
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
        const state = await this.client.logs.store.workspace(workspace.id);
        if (state) {
          for (const key of (await workspaceKeys(state, person => this.client.logs.store.user(person))).values()) if (!key.off) found.add(key.key);
          continue;
        }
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

  async probe(): Promise<void> {
    await Promise.all([this.#core.probe(), this.relay.ping(this.options.probeTimeoutMs ?? 5_000)]);
  }

  async overview(): Promise<ConsoleOverview> {
    const view = await this.#core.view();
    return {
      enabled: true, ...view,
      relay: this.relay.overview(view.console.enrolled ? (await this.#relayDevices().catch(() => new Set<string>())).size : 0),
    };
  }

  async close(): Promise<void> {
    for (const timer of this.#timers) clearTimeout(timer);
    await this.#core.close();
    await this.client.close();
  }
}
