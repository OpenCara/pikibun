import type { AppMesh, FollowedView, MeshIdentity, MeshOpener, NearbyListing } from "../../src/lib/mesh";
import { provideMesh } from "../../src/lib/mesh";
import { ApiError, type Api } from "../../src/shared";
import { choiceRelays, publicRelays } from "../../../../packages/shared/src/mesh-relays";
import type { MeshRelays } from "../../../../packages/shared/src/mesh-transport";
import { ORIGIN, user } from "../fixtures";

export const DEVICE = "d".repeat(43);
export const OTHER_DEVICE = "e".repeat(43);

export interface StandIn {
  enrolled?: boolean;
  removed?: boolean;
  recoverySaved?: boolean;
  kind?: AppMesh["kind"];
  identity?: Partial<MeshIdentity>;
  busy?: boolean;
}

const WATCH_MS = 1500;
const SESSION = /^\/api\/sessions\/([^/?]+)(\/[^?]*)?(?:\?.*)?$/;
const GONE = [401, 403, 404];

async function answer<T>(path: string, request: Parameters<Api>[1] = {}): Promise<T> {
  const method = request.method ?? "GET";
  const sends = request.body !== undefined;
  const response = await fetch(`${ORIGIN}${path}`, {
    method, headers: { ...request.headers, Accept: "application/json", ...(sends ? { "Content-Type": "application/json" } : {}) },
    ...(request.signal ? { signal: request.signal } : {}), ...(sends ? { body: JSON.stringify(request.body) } : {}),
  });
  const text = response.status === 204 ? "" : await response.text();
  let body: unknown;
  try { body = text ? JSON.parse(text) : undefined; }
  catch { throw new ApiError(response.status, "REQUEST_FAILED", `The stand-in for the mesh answered something other than JSON (HTTP ${response.status}).`); }
  if (response.ok) return body as T;
  const error = (body as { error?: unknown } | undefined)?.error;
  const shaped = error && typeof error === "object" ? error as { code?: unknown; message?: unknown } : undefined;
  const message = typeof error === "string" ? error : typeof shaped?.message === "string" ? shaped.message : `HTTP ${response.status}`;
  throw new ApiError(response.status, typeof shaped?.code === "string" ? shaped.code : "REQUEST_FAILED", message);
}

export function standInMesh(options: StandIn = {}): MeshOpener {
  return async () => {
    let enrolled = options.enrolled ?? true;
    let saved = options.recoverySaved ?? false;
    const listeners = new Set<() => void>();
    const changed = () => { for (const listener of [...listeners]) listener(); };
    const follows = new Map<string, Set<() => void>>();
    const loaded = new Map<string, number>();
    const again = (session: string) => { for (const fetchAgain of [...(follows.get(session) ?? [])]) fetchAgain(); };
    const api: Api = async <T>(path: string, request: Parameters<Api>[1] = {}) => {
      const found = SESSION.exec(path);
      const method = request.method ?? "GET";
      try {
        const answered = await answer<T>(path, request);
        if (method === "DELETE" && path === "/api/me/recovery") saved = false;
        return answered;
      } finally {
        if (found && follows.has(found[1]!)) {
          if (method !== "GET") again(found[1]!);
          else if (!found[2]) {
            const times = (loaded.get(found[1]!) ?? 0) + 1;
            loaded.set(found[1]!, times);
            if (times > 1) again(found[1]!);
          }
        }
      }
    };
    const identity = (): MeshIdentity => ({
      person: user.id, name: user.displayName, git: {}, device: DEVICE, enrolled, leaving: [], recovery: true, recoverySaved: saved,
      devices: [{ key: DEVICE, kind: options.kind ?? "app", name: "This device", you: true }, { key: OTHER_DEVICE, kind: "host", name: "ada-mac", you: false }],
      ...options.identity,
    });
    const browser = options.kind === "browser";
    let relays: MeshRelays = browser ? "default" : publicRelays();
    const mesh: AppMesh = {
      kind: options.kind ?? "app",
      device: DEVICE,
      api,
      relays: () => relays,
      async useRelays(choice) {
        await answer("/api/stand-in/relays", { method: "POST", body: { choice: choice ?? null } });
        if (options.busy) return false;
        relays = choice ? choiceRelays(choice, { browser }) : browser ? "default" : publicRelays();
        return true;
      },
      identity: async () => (enrolled || options.removed ? identity() : undefined),
      async enrol(code) {
        await answer("/api/stand-in/enrol", { method: "POST", body: { code } });
        enrolled = true;
        changed();
        return user.id;
      },
      async found() {
        const made = await answer<{ recoveryCode: string }>("/api/stand-in/found", { method: "POST" });
        enrolled = true;
        saved = true;
        changed();
        return { person: user.id, recoveryCode: made.recoveryCode };
      },
      async recover(code, person, from) {
        await answer("/api/stand-in/recover", { method: "POST", body: { code, person, from } });
        enrolled = true;
        changed();
        return person;
      },
      async follow(session, shown, { signal }) {
        if (signal.aborted) return { status: 499, reason: "The watch was stopped" };
        let last = "";
        const show = async () => {
          const found = await answer<FollowedView>(`/api/sessions/${encodeURIComponent(session)}/view`);
          const text = JSON.stringify(found);
          if (text === last || signal.aborted) return;
          last = text;
          shown({ view: found.view, revision: found.revision ?? "r1" });
        };
        try { await show(); }
        catch (error) {
          if (error instanceof ApiError) return { status: error.status, reason: error.message };
          throw error;
        }
        return new Promise(resolve => {
          const mine = follows.get(session) ?? new Set<() => void>();
          follows.set(session, mine);
          const end = (status: number, reason: string) => {
            clearInterval(looking);
            mine.delete(fetchAgain);
            if (!mine.size) { follows.delete(session); loaded.delete(session); }
            signal.removeEventListener("abort", stopped);
            resolve({ status, reason });
          };
          const stopped = () => end(499, "The watch was stopped");
          const fetchAgain = () => {
            void show().catch(error => {
              if (error instanceof ApiError && GONE.includes(error.status)) end(error.status, error.message);
            });
          };
          mine.add(fetchAgain);
          const looking = setInterval(fetchAgain, WATCH_MS);
          signal.addEventListener("abort", stopped, { once: true });
        });
      },
      onChange(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
    if (mesh.kind !== "browser") {
      mesh.restore = async (sealed, passphrase) => {
        await answer("/api/stand-in/restore", { method: "POST", body: { sealed, passphrase } });
        enrolled = true;
        changed();
        return user.id;
      };
      mesh.nearby = named => answer<NearbyListing[]>("/api/stand-in/nearby", { method: "POST", body: { named } });
      mesh.nearbySearched = () => ["192.168.0.0/23"];
      mesh.enrolByToken = async (address, token) => {
        await answer("/api/stand-in/enrol-token", { method: "POST", body: { address, token } });
        enrolled = true;
        changed();
        return user.id;
      };
      mesh.addHost = async (address, token) => {
        await answer("/api/stand-in/add-host", { method: "POST", body: { address, token } });
        changed();
        return user.id;
      };
    }
    return mesh;
  };
}

export function provideStandIn(options: StandIn = {}): void {
  provideMesh(standInMesh(options));
}
