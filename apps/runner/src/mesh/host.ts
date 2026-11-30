import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { DeviceStatement, Signed } from "../../../../packages/shared/src/identity.js";
import { parseMeshAddress, validRelayUrl, type MeshAddress } from "../../../../packages/shared/src/mesh.js";
import type { LogLine } from "../failure-log.js";
import { writePrivate, type IdentityStore } from "../identity.js";
import { ConnectorSetupError } from "../protocol.js";
import { deviceKey } from "./device-key.js";
import { MeshEndpoint, type MeshRelays } from "./endpoint.js";
import { loadIroh, type Iroh } from "./iroh.js";

const STATUS_FILE = "mesh.json";
const STATUS_LIMIT = 8192;

export const MESH_RELAYS_ENV = "PIKIBUN_MESH_RELAYS";

export interface HostMeshOptions {
  relays?: MeshRelays;
  bind?: string;
  iroh?: Iroh;
}

export interface HostMeshHooks {
  onAddress?(address: MeshAddress): void;
  log?: LogLine;
}

export interface MeshStatus {
  pid: number;
  address: MeshAddress;
  updatedAt: string;
}

export function meshRelays(given?: readonly string[], env: string | undefined = process.env[MESH_RELAYS_ENV]): MeshRelays {
  const values = given?.length ? [...given] : (env ?? "").split(",").map(value => value.trim()).filter(Boolean);
  if (!values.length) return "default";
  if (values.length === 1 && values[0] === "none") return "none";
  const invalid = values.find((value): boolean => !validRelayUrl(value));
  if (invalid !== undefined) throw new ConnectorSetupError(`A relay is an https:// address (http:// for one without a certificate), or "none" for no relay at all; this isn't one: ${invalid.replace(/[^\x21-\x7e]/g, "").slice(0, 100)}`);
  return values;
}

export function meshAnnouncer(write: (line: string) => void, relays: MeshRelays = "default"): (address: MeshAddress) => void {
  let announced: string | undefined;
  return address => {
    if (!address.relay && relays !== "none" && announced === undefined) return;
    const line = `Mesh endpoint: device ${address.device}, ${address.relay ? `through the relay ${address.relay}` : "with no relay"}. "pikibun mesh status" shows its address.`;
    if (line === announced) return;
    announced = line;
    write(line);
  };
}

export async function readMeshStatus(directory: string): Promise<MeshStatus | undefined> {
  let text: string;
  try { text = await readFile(join(directory, STATUS_FILE), "utf8"); }
  catch { return undefined; }
  if (text.length > STATUS_LIMIT) return undefined;
  try {
    const value = JSON.parse(text) as { version?: unknown; pid?: unknown; address?: unknown; updatedAt?: unknown };
    const address = parseMeshAddress(value?.address);
    if (value?.version !== 1 || !Number.isSafeInteger(value.pid) || (value.pid as number) < 1 || !address || typeof value.updatedAt !== "string") return undefined;
    return { pid: value.pid as number, address, updatedAt: value.updatedAt };
  } catch {
    return undefined;
  }
}

export class HostMesh {
  #recording: Promise<void> = Promise.resolve();
  #closed = false;

  private constructor(readonly endpoint: MeshEndpoint, private readonly identity: IdentityStore, private readonly statusPath: string, private readonly hooks: HostMeshHooks) {}

  static async start(directory: string, identity: IdentityStore, options: HostMeshOptions = {}, hooks: HostMeshHooks = {}): Promise<HostMesh> {
    const key = await deviceKey(directory);
    await identity.device(key.publicKey);
    const pending: MeshAddress[] = [];
    let started: HostMesh | undefined;
    const endpoint = await MeshEndpoint.open({
      iroh: options.iroh ?? loadIroh(), secret: key.secret, ...(options.relays !== undefined ? { relays: options.relays } : {}), ...(options.bind ? { bind: options.bind } : {}),
      ...(hooks.log ? { log: hooks.log } : {}),
      onAddress: address => { if (started) started.#record(address); else pending.push(address); },
    });
    const mesh = new HostMesh(endpoint, identity, join(directory, STATUS_FILE), hooks);
    started = mesh;
    mesh.#record(pending.at(-1) ?? endpoint.address());
    await mesh.#recording;
    return mesh;
  }

  get device(): string { return this.endpoint.device; }

  address(): MeshAddress { return this.endpoint.address(); }

  statement(): Promise<Signed<DeviceStatement>> { return this.identity.device(this.endpoint.device); }

  #record(address: MeshAddress): void {
    if (this.#closed) return;
    const status = JSON.stringify({ version: 1, pid: process.pid, address, updatedAt: new Date().toISOString() });
    this.#recording = this.#recording.then(async () => {
      if (!this.#closed) await writePrivate(this.statusPath, status, "replace");
    }).catch(() => {});
    try { this.hooks.onAddress?.(address); } catch { }
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.endpoint.close();
    await this.#recording;
    await rm(this.statusPath, { force: true });
  }
}
