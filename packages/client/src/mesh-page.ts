import { ApiError } from "./api";
import { createMeshDoor, type MeshDoor } from "./mesh-api";
import type { FollowedView, MeshClient } from "./mesh-client";
import { MeshError, type MeshRelays } from "../../shared/src/mesh-endpoint";
import { validRelayUrl } from "../../shared/src/mesh";
import { choiceRelays, parseRelayChoice, relayChoiceProblem, type RelayChoice } from "../../shared/src/mesh-relays";
import type { MeshKeep } from "../../shared/src/mesh-storage";

type Answer = { ok: true; value: unknown } | { ok: false; status: number; code: string; message: string };

function pagePlace(): { browser: true; plainPage: boolean } {
  return { browser: true, plainPage: typeof location !== "undefined" && location.protocol === "http:" };
}

export function chosenRelays(value: unknown): MeshRelays | undefined {
  const choice = parseRelayChoice(value);
  if (!choice || relayChoiceProblem(choice, pagePlace())) return undefined;
  return choiceRelays(choice, pagePlace());
}

async function pageRelays(): Promise<MeshRelays> {
  let named: unknown;
  try {
    const response = await fetch(new URL("mesh.json", document.baseURI), { cache: "no-store" });
    if (!response.ok) return "default";
    named = (await response.json() as { relays?: unknown } | null)?.relays;
  } catch {
    return "default";
  }
  if (named === undefined) return "default";
  if (!Array.isArray(named) || !named.length || !named.every(validRelayUrl)) throw new Error("This page's mesh.json names its relays as a list of https:// addresses, and this one doesn't.");
  return named as string[];
}

function refusal(error: unknown): Answer {
  if (error instanceof ApiError) return { ok: false, status: error.status, code: error.code, message: error.message };
  if (error instanceof MeshError) return { ok: false, status: error.status, code: error.status === 502 || error.status === 504 ? "host_unreachable" : "refused", message: error.message };
  return { ok: false, status: 500, code: "page", message: error instanceof Error && error.message ? error.message : "The page's part of Pikibun failed." };
}

export interface MeshPageEvents {
  changed(): void;
  shown(frame: { id: number; view: FollowedView["view"]; revision: string }): void;
}

export type MeshPage = Record<"open" | "identity" | "enrol" | "found" | "recover" | "api" | "follow" | "unfollow" | "relays", (args: Record<string, unknown>) => Promise<Answer>>;

export interface MeshPagePeer { client: MeshClient; keep: MeshKeep }

export type MeshPageOpener = (name: string, relays: MeshRelays) => Promise<MeshPagePeer>;

export function openMeshPage(events: MeshPageEvents, open: MeshPageOpener): MeshPage {
  let starting: Promise<{ client: MeshClient; door: MeshDoor }> | undefined;
  const follows = new Map<number, AbortController>();
  const started = (name: string, chosen: unknown) => {
    starting ??= (async () => {
      if (!await ed25519()) throw new Error("This browser can't be one of your devices: it has no Ed25519 in WebCrypto. Chrome 137, Firefox 129 and Safari 17, or later, do.");
      const relays = chosenRelays(chosen);
      const { client } = relays ? await open(name, relays).catch(async () => open(name, await pageRelays())) : await open(name, await pageRelays());
      client.onChange(() => events.changed());
      return { client, door: createMeshDoor({ client }) };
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
      const { client } = await started(text(args.name) || "Pikibun in a browser", args.relays);
      return { device: client.device, kind: "browser", relays: client.relays() };
    }),
    relays: answered(async args => {
      const { client } = await running();
      let relays: MeshRelays;
      if (args.relays === undefined) relays = await pageRelays();
      else {
        const choice = parseRelayChoice(args.relays);
        const problem = choice ? relayChoiceProblem(choice, pagePlace()) : "That isn't a choice of relays";
        if (problem) throw new ApiError(400, "invalid_relays", problem);
        relays = choiceRelays(choice as RelayChoice, pagePlace());
      }
      const reopened = await client.useRelays(relays);
      return { reopened, relays: client.relays() };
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
