import { effect, host, lifecycle, platform, untracked } from "nsh";
import type { FollowedView, MeshIdentity, NearbyListing } from "../../../../packages/client/src/mesh-client";
import { decodeMeshCode, type MeshAddress } from "../../../../packages/shared/src/mesh";
import type { MeshRelays } from "../../../../packages/shared/src/mesh-transport";
import { ApiError, type Api } from "../shared";
import { onClearDrafts } from "./drafts";
import { engineMesh } from "./mesh-engine";
import { forgetRetiredRelays } from "./relays";
import { inTerminal } from "./terminal";

export type { FollowedView, MeshIdentity, NearbyListing };

export interface AppMesh {
  kind: "app" | "browser";
  device: string;
  api: Api;
  identity(): Promise<MeshIdentity | undefined>;
  enrol(code: string): Promise<string>;
  found(): Promise<{ person: string; recoveryCode: string }>;
  recover(code: string, person: string, from: string): Promise<string>;
  restore?(sealed: string, passphrase: string): Promise<string>;
  nearby?(named: readonly string[]): Promise<NearbyListing[]>;
  nearbySearched?(): string[];
  enrolByToken?(address: MeshAddress, token: string): Promise<string>;
  addHost?(address: MeshAddress, token: string): Promise<string>;
  relays?(): MeshRelays;
  networkChanged?(): Promise<void>;
  forget?(): Promise<void>;
  follow(session: string, shown: (followed: FollowedView) => void, options: { from?: FollowedView; signal: AbortSignal }): Promise<{ status: number; reason: string }>;
  onChange(listener: () => void): () => void;
  onSessions?(listener: () => void): () => void;
  onRoom?(listener: () => void): () => void;
}

export type MeshOpener = (name: string) => Promise<AppMesh>;

type Answer<T> = { ok: true; value: T } | { ok: false; status: number; code: string; message: string };

export const deviceName = () => (platform.os === "web" ? "Pikibun in a browser" : `Pikibun${inTerminal ? " in a terminal" : ""} (${platform.os})`);

async function pageMesh(name: string): Promise<AppMesh> {
  if (!host.available()) throw new Error("This page came without the part of Pikibun that reaches the mesh. Load it again from where it is served.");
  const call = async <T>(what: string, args: Record<string, unknown> = {}): Promise<T> => {
    const answer = await host.call<Answer<T>>(what, args, { timeout: 0 });
    if (!answer || typeof answer !== "object") throw new Error("The page's part of Pikibun didn't answer.");
    if (!answer.ok) throw new ApiError(answer.status, answer.code, answer.message);
    return answer.value;
  };
  const opened = await call<{ device: string; kind: "app" | "browser"; relays?: MeshRelays }>("mesh.open", { name });
  const relays: MeshRelays = opened.relays ?? "default";
  const listeners = new Set<() => void>();
  const sessionListeners = new Set<() => void>();
  const roomListeners = new Set<() => void>();
  const views = new Map<number, (followed: FollowedView) => void>();
  host.on("mesh.change", () => { for (const listener of [...listeners]) listener(); });
  host.on("mesh.sessions", () => { for (const listener of [...sessionListeners]) listener(); });
  host.on("mesh.room", () => { for (const listener of [...roomListeners]) listener(); });
  host.on<{ id: number; view: FollowedView["view"]; revision: string }>("mesh.view", frame => { views.get(frame.id)?.({ view: frame.view, revision: frame.revision }); });
  let follows = 0;
  return {
    kind: opened.kind,
    device: opened.device,
    api: (path, options = {}) => call("mesh.api", { path, method: options.method ?? "GET", ...(options.body !== undefined ? { body: options.body } : {}) }),
    identity: async () => (await call<MeshIdentity | null>("mesh.identity")) ?? undefined,
    enrol: code => call("mesh.enrol", { code }),
    found: () => call("mesh.found"),
    recover: (code, person, from) => call("mesh.recover", { code, person, from }),
    forget: async () => { await call("mesh.forget"); },
    relays: () => relays,
    async follow(session, shown, options) {
      const id = ++follows;
      views.set(id, shown);
      const stop = () => { void host.call("mesh.unfollow", { id }).catch(() => undefined); };
      options.signal.addEventListener("abort", stop, { once: true });
      try {
        if (options.signal.aborted) return { status: 499, reason: "The watch was stopped" };
        return await call<{ status: number; reason: string }>("mesh.follow", { id, session, ...(options.from ? { from: options.from } : {}) });
      } finally {
        views.delete(id);
        options.signal.removeEventListener("abort", stop);
      }
    },
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onSessions(listener) {
      sessionListeners.add(listener);
      return () => { sessionListeners.delete(listener); };
    },
    onRoom(listener) {
      roomListeners.add(listener);
      return () => { roomListeners.delete(listener); };
    },
  };
}


let provided: MeshOpener | undefined;
let opening: Promise<AppMesh> | undefined;
let opened: AppMesh | undefined;

export function provideMesh(open: MeshOpener | undefined): void {
  provided = open;
  opening = undefined;
  opened = undefined;
}

onClearDrafts(() => { void opening?.then(mesh => mesh.forget?.()).catch(() => undefined); });

export function openMesh(): Promise<AppMesh> {
  if (!opening) {
    forgetRetiredRelays();
    const started = (provided ?? (platform.os === "web" ? pageMesh : engineMesh))(deviceName());
    opening = started;
    started.then(mesh => { if (opening === started) opened = mesh; }, () => { if (opening === started) opening = undefined; });
  }
  return opening;
}

export function followNetwork(): void {
  let away = untracked(lifecycle) === "background";
  effect(() => {
    if (lifecycle() === "background") {
      away = true;
      return;
    }
    if (!away) return;
    away = false;
    void opened?.networkChanged?.().catch(() => undefined);
  });
}

export const MESH_SCHEME = "pikibun";

export interface MeshLink { kind: "enrol" | "join"; code: string; device: string; relay?: string }

function linked(code: string): MeshLink | null {
  const decoded = decodeMeshCode(code);
  return decoded ? { kind: decoded.kind, code, device: decoded.address.device, ...(decoded.address.relay ? { relay: decoded.address.relay } : {}) } : null;
}

export function parseMeshLink(input: string): MeshLink | null {
  const text = input.trim();
  const plain = linked(text);
  if (plain) return plain;
  let code = /#\/(?:enrol|join)\/([^/?#\s]+)$/.exec(text)?.[1];
  if (!code) {
    try {
      const url = new URL(text);
      if (url.protocol === `${MESH_SCHEME}:` && url.host === "mesh" && (url.pathname === "/enrol" || url.pathname === "/join")) code = url.searchParams.get("code") ?? undefined;
    } catch {
      return null;
    }
  }
  if (!code) return null;
  try { return linked(decodeURIComponent(code)); } catch { return null; }
}

export function meshLink(link: Pick<MeshLink, "kind" | "code">, pageOrigin?: string): string {
  return pageOrigin ? `${pageOrigin}/#/${link.kind}/${encodeURIComponent(link.code)}` : `${MESH_SCHEME}://mesh/${link.kind}?code=${encodeURIComponent(link.code)}`;
}
