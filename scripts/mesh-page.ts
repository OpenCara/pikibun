import { openMeshPage as open, type MeshPage, type MeshPageEvents } from "../packages/client/src/mesh-page";
import { openBrowserPeer } from "../packages/mesh-wasm/src/browser-peer";

export function openMeshPage(events: MeshPageEvents): MeshPage {
  return open(events, async (name, relays) => {
    const peer = await openBrowserPeer({ wasm: { module: new URL("mesh_wasm.js", document.baseURI) }, name, relays });
    return { client: peer.client, keep: peer.storage.keep };
  });
}
