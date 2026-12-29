import { ApiError } from "./api";
import { createMeshDoor, type MeshDoor } from "./mesh-api";
import type { FollowedView, MeshClient } from "./mesh-client";
import { MeshError, type MeshRelays } from "../../shared/src/mesh-endpoint";
import { validRelayUrl } from "../../shared/src/mesh";
import { MOST_NAMED_RELAYS, PUBLIC_RELAYS } from "../../shared/src/mesh-relays";
import type { MeshKeep } from "../../shared/src/mesh-storage";

type Answer = { ok: true; value: unknown } | { ok: false; status: number; code: string; message: string };

async function pageRelays(): Promise<MeshRelays> {
  let named: unknown;
  try {
    const response = await fetch(new URL("mesh.json", document.baseURI), { cache: "no-store" });
    if (!response.ok) return [...PUBLIC_RELAYS];
    named = (await response.json() as { relays?: unknown } | null)?.relays;
  } catch {
    return [...PUBLIC_RELAYS];
  }
  if (named === undefined) return [...PUBLIC_RELAYS];
  if (!Array.isArray(named) || !named.length || !named.every(validRelayUrl)) throw new Error("This page's mesh.json names its relays as a list of https:// addresses, and this one doesn't.");
  return (named as string[]).slice(0, MOST_NAMED_RELAYS);
}

function refusal(error: unknown): Answer {
  if (error instanceof ApiError) return { ok: false, status: error.status, code: error.code, message: error.message };
  if (error instanceof MeshError) return { ok: false, status: error.status, code: error.status === 502 || error.status === 504 ? "host_unreachable" : "refused", message: error.message };
  return { ok: false, status: 500, code: "page", message: error instanceof Error && error.message ? error.message : "The page's part of Pikibun failed." };
}

export interface MeshPageEvents {
  changed(): void;
  sessions?(): void;
  room?(): void;
  shown(frame: { id: number; view: FollowedView["view"]; revision: string }): void;
}

export type MeshPage = Record<"open" | "identity" | "enrol" | "found" | "recover" | "api" | "follow" | "unfollow" | "forget", (args: Record<string, unknown>) => Promise<Answer>>;

export interface MeshPagePeer { client: MeshClient; keep: MeshKeep }

export type MeshPageOpener = (name: string, relays: MeshRelays) => Promise<MeshPagePeer>;

export function openMeshPage(events: MeshPageEvents, open: MeshPageOpener): MeshPage {
  let starting: Promise<{ client: MeshClient; door: MeshDoor }> | undefined;
  const follows = new Map<number, AbortController>();
  const started = (name: string) => {
    starting ??= (async () => {
      if (!await ed25519()) throw new Error("This browser can't be one of your devices: it has no Ed25519 in WebCrypto. Chrome 137, Firefox 129 and Safari 17, or later, do.");
      const { client } = await open(name, await pageRelays());
      client.onChange(() => events.changed());
      const door = createMeshDoor({ client });
      door.onSessions(() => events.sessions?.());
      door.onRoom(() => events.room?.());
      return { client, door };
    })();
    starting.catch(() => { starting = undefined; });
    return starting;
  };
  const running = () => starting ?? Promise.reject(new Error("The page's part of Pikibun wasn't started."));
  const answered = (work: (args: Record<string, unknown>) => Promise<unknown>) => async (args: Record<string, unknown>): Promise<Answer> => {
    try { return { ok: true, value: await work(args ?? {}) }; } catch (error) { return refusal(error); }
  };
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return {
    open: answered(async args => {
      const { client } = await started(text(args.name) || "Pikibun in a browser");
      return { device: client.device, kind: "browser", relays: client.relays() };
    }),
    identity: answered(async () => (await (await running()).client.identity()) ?? null),
    enrol: answered(async args => (await running()).client.enrol(text(args.code))),
    found: answered(async () => (await running()).client.found()),
    recover: answered(async args => (await running()).client.recover(text(args.code), text(args.person), text(args.from))),
    api: answered(async args => (await running()).door.api(text(args.path), { method: text(args.method) || "GET", ...(args.body !== undefined ? { body: args.body } : {}) })),
    follow: answered(async args => {
      const id = Number(args.id);
      const stop = new AbortController();
      follows.set(id, stop);
      try {
        const end = await (await running()).door.follow(text(args.session), followed => events.shown({ id, view: followed.view, revision: followed.revision }),
          { signal: stop.signal, ...(args.from ? { from: args.from as FollowedView } : {}) });
        return { status: end.status, reason: end.reason };
      } finally {
        follows.delete(id);
      }
    }),
    unfollow: answered(async args => {
      follows.get(Number(args.id))?.abort();
      return null;
    }),
    forget: answered(async () => {
      await (await running()).door.forget();
      return null;
    }),
  };
}

async function ed25519(): Promise<boolean> {
  try {
    await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    return true;
  } catch {
    return false;
  }
}
