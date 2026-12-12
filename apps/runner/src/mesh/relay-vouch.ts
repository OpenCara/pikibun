import { createHash } from "node:crypto";
import { meshLimits, type MeshAddress, type MeshRelayVouchRequest, type MeshResponse } from "../../../../packages/shared/src/mesh.js";
import { MeshError, type MeshAsked, type MeshEndpoint } from "../../../../packages/shared/src/mesh-endpoint.js";
import type { MeshLogs } from "../../../../packages/shared/src/mesh-logs.js";
import { workspaceKeys, type ListedDevice } from "../../../../packages/shared/src/mesh-holders.js";
import { normalRelay, WORKSPACE_RELAYS_SETTING, workspaceRelaysOf } from "../../../../packages/shared/src/mesh-relays.js";
import type { WorkspaceLogState } from "../../../../packages/shared/src/workspace-log.js";

export const VOUCHED_MS = 15 * 60_000;
export const VOUCH_RESEND_MS = 5 * 60_000;
const VOUCHERS_KEPT = 128;
const VOUCH_EVERY_MS = 60_000;
const VOUCH_TIMEOUT_MS = 10_000;
const NOT_SERVING_MS = 30 * 60_000;

export type RelayLogs = Pick<MeshLogs, "device" | "me" | "store">;

async function walk(logs: RelayLogs, visit: (workspace: WorkspaceLogState, person: string) => Promise<void>): Promise<void> {
  const { person } = await logs.me();
  for (const log of await logs.store.logs()) {
    if (log.kind !== "workspace") continue;
    const workspace = await logs.store.workspace(log.id).catch(() => undefined);
    if (workspace?.roles[person]) await visit(workspace, person);
  }
}

async function othersOn(logs: RelayLogs, workspace: WorkspaceLogState, person: string): Promise<ListedDevice[]> {
  const found: ListedDevice[] = [];
  for (const key of (await workspaceKeys(workspace, member => logs.store.user(member).catch(() => undefined))).values()) {
    if (key.off) continue;
    const others = key.listed.filter(item => item.person !== person);
    found.push(...others.filter(item => item.person === key.holder), ...others.filter(item => item.person !== key.holder));
  }
  return found;
}

async function addMembers(logs: RelayLogs, workspace: WorkspaceLogState, person: string, into: Set<string>): Promise<void> {
  for (const device of await othersOn(logs, workspace, person)) into.add(device.key);
}

const namesRelay = (workspace: WorkspaceLogState, relay: string): boolean =>
  workspaceRelaysOf(workspace.settings[WORKSPACE_RELAYS_SETTING]).relays.some(url => normalRelay(url) === relay);

export async function peerDevices(logs: RelayLogs): Promise<Set<string>> {
  const devices = new Set<string>([logs.device]);
  const { state } = await logs.me();
  for (const device of state.devices) devices.add(device.key);
  await walk(logs, (workspace, person) => addMembers(logs, workspace, person, devices));
  return devices;
}

export async function relayVouchers(logs: RelayLogs, relay: string): Promise<Set<string>> {
  const vouchers = new Set<string>([logs.device]);
  const { state } = await logs.me();
  for (const device of state.devices) vouchers.add(device.key);
  await walk(logs, async (workspace, person) => {
    if (namesRelay(workspace, relay)) await addMembers(logs, workspace, person, vouchers);
  });
  return vouchers;
}

export class RelayVouches {
  readonly #by = new Map<string, { at: number; devices: readonly string[] }>();

  constructor(readonly relay: string, private readonly now: () => number = Date.now) {}

  vouch(voucher: string, devices: readonly string[]): void {
    this.#by.delete(voucher);
    this.#by.set(voucher, { at: this.now(), devices: [...devices] });
    while (this.#by.size > VOUCHERS_KEPT) this.#by.delete(this.#by.keys().next().value!);
  }

  vouched(vouchers: ReadonlySet<string>): Set<string> {
    const now = this.now();
    const found = new Set<string>();
    for (const [voucher, entry] of this.#by) {
      if (now - entry.at >= VOUCHED_MS) {
        this.#by.delete(voucher);
        continue;
      }
      if (vouchers.has(voucher)) for (const device of entry.devices) found.add(device);
    }
    return found;
  }

  get vouchers(): number { return this.#by.size; }
}

export async function answerVouch(logs: RelayLogs, vouches: RelayVouches | undefined, request: MeshRelayVouchRequest, peer: string, asked?: Pick<MeshAsked, "connection">): Promise<MeshResponse> {
  if (!vouches) throw new MeshError(404, "This host serves no relay that asks it whom to carry");
  if (normalRelay(request.relay) !== vouches.relay) throw new MeshError(404, "This host serves no relay at that address");
  if (asked && asked.connection !== peer) throw new MeshError(403, "A device vouches for whom a relay carries with its own endpoint's key");
  if (!(await relayVouchers(logs, vouches.relay)).has(peer)) {
    throw new MeshError(403, "Only this host's person's devices, and the devices of the members of a workspace that names this relay, vouch for whom it carries");
  }
  vouches.vouch(peer, request.devices);
  return { type: "ok" };
}

export interface VouchTarget {
  device: string;
  relay: string;
  address: MeshAddress;
}

export async function vouchTargets(logs: RelayLogs): Promise<VouchTarget[]> {
  const { person, state } = await logs.me();
  const relays = new Set<string>();
  const devices = [...state.devices];
  await walk(logs, async workspace => {
    const named = workspaceRelaysOf(workspace.settings[WORKSPACE_RELAYS_SETTING]);
    if (!named.chosen) return;
    for (const url of named.relays) {
      const relay = normalRelay(url);
      if (relay) relays.add(relay);
    }
    devices.push(...await othersOn(logs, workspace, person));
  });
  if (!relays.size) return [];
  const targets = new Map<string, VouchTarget>();
  for (const device of devices) {
    const relay = device.address?.relay === undefined ? undefined : normalRelay(device.address.relay);
    if (device.kind !== "host" || device.key === logs.device || !relay || !relays.has(relay) || targets.has(device.key)) continue;
    targets.set(device.key, { device: device.key, relay, address: { ...device.address!, device: device.key } });
  }
  return [...targets.values()];
}

export interface RelayVouchingOptions {
  now?(): number;
  everyMs?: number;
  report?(context: string, error: unknown): void;
}

export class RelayVouching {
  readonly #sent = new Map<string, { digest: string; at: number }>();
  readonly #waiting = new Map<string, number>();
  #running?: Promise<number>;
  #queued?: Promise<number>;
  #timer?: ReturnType<typeof setInterval>;
  #stopped = false;

  constructor(private readonly endpoint: Pick<MeshEndpoint, "ask">, private readonly logs: RelayLogs, private readonly options: RelayVouchingOptions = {}) {}

  start(): void {
    if (this.#timer || this.#stopped) return;
    void this.vouch();
    this.#timer = setInterval(() => { void this.vouch(); }, this.options.everyMs ?? VOUCH_EVERY_MS);
    (this.#timer as { unref?(): void }).unref?.();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  vouch(): Promise<number> {
    if (this.#stopped) return Promise.resolve(0);
    if (this.#running) {
      this.#queued ??= this.#running.catch(() => 0).then(() => { this.#queued = undefined; return this.vouch(); });
      return this.#queued;
    }
    this.#running = this.#vouch().catch(error => { this.options.report?.("Vouching for this host's peers to its workspaces' relays failed", error); return 0; })
      .finally(() => { this.#running = undefined; });
    return this.#running;
  }

  async #vouch(): Promise<number> {
    const now = this.options.now?.() ?? Date.now();
    if (!await this.logs.me().then(() => true, () => false)) return 0;
    const targets = await vouchTargets(this.logs);
    const named = new Set(targets.map(target => target.device));
    for (const device of [...this.#sent.keys()]) if (!named.has(device)) this.#sent.delete(device);
    for (const device of [...this.#waiting.keys()]) if (!named.has(device)) this.#waiting.delete(device);
    if (!targets.length) return 0;
    const devices = [...await peerDevices(this.logs)].slice(0, meshLimits.relayVouched);
    let told = 0;
    await Promise.all(targets.map(async target => {
      const until = this.#waiting.get(target.device);
      if (until !== undefined && now < until) return;
      const digest = createHash("sha256").update(target.relay).update("\n").update(devices.join(",")).digest("base64url");
      const sent = this.#sent.get(target.device);
      if (sent?.digest === digest && now - sent.at < VOUCH_RESEND_MS) return;
      try {
        await this.endpoint.ask(target.address, { type: "relay-vouch", relay: target.relay, devices }, "ok", { timeoutMs: VOUCH_TIMEOUT_MS });
        this.#sent.set(target.device, { digest, at: now });
        this.#waiting.delete(target.device);
        told++;
      } catch (error) {
        this.#sent.delete(target.device);
        if (error instanceof MeshError && error.status === 404) this.#waiting.set(target.device, now + NOT_SERVING_MS);
        else if (error instanceof MeshError && error.status === 403) this.#waiting.set(target.device, now + VOUCH_RESEND_MS);
      }
    }));
    return told;
  }
}
