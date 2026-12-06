import { openMeshPage as open, type MeshPage, type MeshPageEvents } from "../packages/client/src/mesh-page";
import { openBrowserPeer } from "../packages/mesh-wasm/src/browser-peer";
import { domNotice, WebGuard } from "./web-guard.ts";

declare const PIKIBUN_RELEASE_KEY: string;

const secure = typeof isSecureContext === "boolean" && isSecureContext;

export const webGuard = new WebGuard({
  origin: location.origin,
  publicKey: PIKIBUN_RELEASE_KEY,
  fetch: (url, init) => fetch(url, init),
  caches: secure && typeof caches !== "undefined" ? caches : null,
  serviceWorker: secure && "serviceWorker" in navigator ? navigator.serviceWorker : null,
  show: domNotice(document),
});

export function openMeshPage(events: MeshPageEvents): MeshPage {
  return open(events, async (name, relays) => {
    await webGuard.allowSigning();
    const peer = await openBrowserPeer({ wasm: { module: new URL("mesh_wasm.js", document.baseURI) }, name, relays, guard: () => webGuard.allowSigning() });
    return { client: peer.client, keep: peer.storage.keep };
  });
}
