import { MeshClient } from "../../client/src/mesh-client.js";
import type { MeshReport } from "../../shared/src/mesh-endpoint.js";
import type { MeshRelays } from "../../shared/src/mesh-transport.js";
import { BrowserDevice } from "./browser-device.js";
import { browserStorage, type BrowserStorage } from "./browser-storage.js";
import { browserTransport, loadMeshWasm, type MeshWasm, type MeshWasmSource } from "./transport.js";

export interface BrowserPeerOptions {
  wasm: MeshWasmSource | MeshWasm | Promise<MeshWasm>;
  name: string;
  relays?: MeshRelays;
  database?: string;
  background?: boolean;
  syncMs?: number;
  report?: MeshReport;
}

export interface BrowserPeer {
  client: MeshClient;
  device: BrowserDevice;
  storage: BrowserStorage;
  close(): Promise<void>;
  forget(): Promise<void>;
}

function source(value: BrowserPeerOptions["wasm"]): value is MeshWasmSource {
  return typeof value === "object" && value !== null && "module" in value;
}

export async function openBrowserPeer(options: BrowserPeerOptions): Promise<BrowserPeer> {
  const kept = options.database === undefined ? {} : { database: options.database };
  const device = await BrowserDevice.open(kept);
  const storage = browserStorage(kept);
  try {
    const client = await MeshClient.open({
      transport: browserTransport(source(options.wasm) ? loadMeshWasm(options.wasm) : options.wasm), storage, name: options.name, kind: "browser", device: device.prover(),
      ...(options.relays === undefined ? {} : { relays: options.relays }), ...(options.background === undefined ? {} : { background: options.background }),
      ...(options.syncMs === undefined ? {} : { syncMs: options.syncMs }), ...(options.report ? { report: options.report } : {}),
    });
    return {
      client, device, storage,
      close: async () => {
        await client.close();
        storage.close();
      },
      forget: async () => {
        await client.close();
        await storage.clear();
        storage.close();
        await device.forget();
      },
    };
  } catch (error) {
    storage.close();
    throw error;
  }
}
