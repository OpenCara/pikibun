import type { MeshEndpoint } from "./mesh-endpoint.js";
import type { MeshLogs } from "./mesh-logs.js";
import { validRelayUrl } from "./mesh.js";
import { IROH_RELAYS, normalRelay, PIKIBUN_RELAY, PUBLIC_RELAYS, relayPolicy, WORKSPACE_RELAYS_SETTING, workspaceRelaysOf, type RelayPlace, type RelayPolicy, type WorkspaceRelays } from "./mesh-relays.js";
import type { MeshRelays } from "./mesh-transport.js";

const FOLLOW_MS = 30_000;
const RETRY_MS = 5_000;
const PROBED_MS = 30_000;
const PROBE_TIMEOUT_MS = 3_000;

export async function relayAnswers(url: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  const fetching = (globalThis as { fetch?: typeof fetch }).fetch;
  if (!fetching) return true;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeoutMs);
  try { return (await fetching(new URL("ping", url).href, { signal: stop.signal })).ok; }
  catch { return false; }
  finally { clearTimeout(timer); }
}

export async function workspacesRelays(logs: Pick<MeshLogs, "workspaces" | "store">): Promise<WorkspaceRelays[]> {
  const found: WorkspaceRelays[] = [];
  for (const kept of await logs.workspaces()) {
    if (kept.continued || !kept.role) continue;
    const state = await logs.store.workspace(kept.id).catch(() => undefined);
    if (!state) continue;
    const { relays, chosen } = workspaceRelaysOf(state.settings[WORKSPACE_RELAYS_SETTING]);
    found.push({ workspace: kept.id, name: kept.name, relays, chosen });
  }
  return found.sort((left, right) => left.name.localeCompare(right.name) || left.workspace.localeCompare(right.workspace));
}

const named = (relays: MeshRelays): string => JSON.stringify(relays);

export function plainRelays(relays: MeshRelays): boolean {
  return relays === "default" || (typeof relays !== "string" && (named(relays) === named(PUBLIC_RELAYS) || named(relays) === named(IROH_RELAYS)));
}

const onlyPikibun = (relays: MeshRelays): boolean => typeof relays !== "string" && relays.length === 1 && relays[0] === PIKIBUN_RELAY;

export interface RelayFollowing {
  policy?: RelayPolicy;
  relays: MeshRelays;
  reopened?: boolean;
}

export interface RelayFollowerOptions {
  own(): MeshRelays;
  arrange?(relays: string[]): MeshRelays;
  place?: RelayPlace;
  everyMs?: number;
  log?(line: string): void;
  report?(context: string, error: unknown): void;
  probe?(url: string): Promise<boolean>;
  now?(): number;
}

export class RelayFollower {
  #timer?: ReturnType<typeof setTimeout>;
  #checking?: Promise<RelayFollowing>;
  #queued?: Promise<RelayFollowing>;
  #again = false;
  #told?: string;
  #stopped = false;
  #policy?: RelayPolicy;
  #provisional?: string[];
  #probed?: { at: number; up: boolean };

  constructor(private readonly endpoint: Pick<MeshEndpoint, "relays" | "reopen">, private readonly logs: Pick<MeshLogs, "workspaces" | "store">, private readonly options: RelayFollowerOptions) {}

  get policy(): RelayPolicy | undefined { return this.#policy; }

  start(): void {
    if (this.#stopped || this.#timer) return;
    const tick = () => {
      this.#timer = setTimeout(() => { void this.#settled(this.check()).finally(() => { if (!this.#stopped) tick(); }); }, this.#again ? RETRY_MS : this.options.everyMs ?? FOLLOW_MS);
      (this.#timer as { unref?(): void }).unref?.();
    };
    void this.#settled(this.check()).finally(() => { if (!this.#stopped) tick(); });
  }

  async #settled(pass: Promise<RelayFollowing>): Promise<void> {
    await pass.catch(() => undefined);
    for (let next = this.#queued ?? this.#checking; next; next = this.#queued ?? this.#checking) await next.catch(() => undefined);
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  async adopt(relay: string | undefined): Promise<void> {
    const url = relay && validRelayUrl(relay) ? relay : relay ? normalRelay(relay) : undefined;
    if (!url || this.options.place?.browser || !plainRelays(this.options.own())) return;
    this.#provisional = [normalRelay(url) ?? url];
    await this.check();
  }

  async wanted(): Promise<{ policy?: RelayPolicy; relays: MeshRelays; fallback?: "none-named" | "unanswered" }> {
    const own = this.options.own();
    const plain = plainRelays(own) && !this.options.place?.browser;
    const set = await workspacesRelays(this.logs);
    const policy = relayPolicy(plain ? set : set.filter(item => item.chosen !== false), this.options.place ?? {});
    this.#policy = policy;
    if (policy?.relays.length) {
      this.#provisional = undefined;
      const relays = this.options.arrange ? this.options.arrange(policy.relays) : [...policy.relays];
      return plain && policy.from.every(item => item.chosen === false) ? { policy, ...await this.#answered(relays) } : { policy, relays };
    }
    const kept = policy ? { policy } : {};
    if (!plain) return { ...kept, relays: own };
    if (set.length && set.every(item => item.chosen && !item.relays.length)) return { ...kept, relays: [...IROH_RELAYS], fallback: "none-named" };
    if (this.#provisional) return { ...kept, relays: [...this.#provisional] };
    return { ...kept, ...await this.#answered(own === "default" ? own : [...PUBLIC_RELAYS]) };
  }

  async #answered(relays: MeshRelays): Promise<{ relays: MeshRelays; fallback?: "unanswered" }> {
    if (!this.options.probe || !onlyPikibun(relays)) return { relays };
    const now = this.options.now?.() ?? Date.now();
    if (!this.#probed || now - this.#probed.at >= PROBED_MS) this.#probed = { at: now, up: await this.options.probe(PIKIBUN_RELAY).catch(() => false) };
    return this.#probed.up ? { relays } : { relays: [...IROH_RELAYS], fallback: "unanswered" };
  }

  check(): Promise<RelayFollowing> {
    if (this.#checking) {
      this.#queued ??= this.#checking.catch(() => undefined).then(() => { this.#queued = undefined; return this.check(); });
      return this.#queued;
    }
    this.#checking = this.#check().finally(() => { this.#checking = undefined; });
    return this.#checking;
  }

  async #check(): Promise<RelayFollowing> {
    try {
      const { policy, relays, fallback } = await this.wanted();
      if (this.#stopped || named(relays) === named(this.endpoint.relays())) {
        this.#again = false;
        return { ...(policy ? { policy } : {}), relays };
      }
      const reopened = await this.endpoint.reopen(relays);
      this.#again = !reopened;
      if (reopened) this.#tell(policy, relays, fallback);
      return { ...(policy ? { policy } : {}), relays, reopened };
    } catch (error) {
      this.#again = true;
      this.options.report?.("Following the relays this device's workspaces name failed", error);
      return { relays: this.endpoint.relays() };
    }
  }

  #tell(policy: RelayPolicy | undefined, relays: MeshRelays, fallback?: "none-named" | "unanswered"): void {
    const shown = typeof relays === "string" ? (relays === "none" ? "no relay" : "iroh's public relays") : relays.join(", ");
    const line = fallback === "unanswered" ? `relay.pikibun.com doesn't answer: it uses iroh's public relays until it does.`
      : fallback === "none-named" ? "Its workspaces name no relay: it uses iroh's public relays."
      : !policy?.relays.length ? `No workspace of this device names relays: it uses ${shown}.`
      : `It uses the relays ${policy.from.map(item => item.name).join(" and ")} name${policy.from.length === 1 ? "s" : ""}: ${policy.relays.join(", ")}.`
        + (policy.conflict ? " Those workspaces name different relays, so it is reached at whichever of them answers first, which members of the others may not be admitted to." : "")
        + (policy.unusable?.length ? ` It can't use ${policy.unusable.join(", ")}.` : "");
    if (line === this.#told) return;
    this.#told = line;
    this.options.log?.(line);
  }
}
