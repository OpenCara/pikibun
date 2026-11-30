import { openMeshPage as open, type MeshPage, type MeshPageEvents } from "../packages/client/src/mesh-page";
import { browserTransport, loadMeshWasm } from "../packages/mesh-wasm/src/transport";
import type { MeshTransport } from "../packages/shared/src/mesh-transport";

export function openMeshPage(events: MeshPageEvents): MeshPage {
  return open(events, () => browserTransport(loadMeshWasm({ module: new URL("mesh_wasm.js", document.baseURI) })) as unknown as MeshTransport);
}
