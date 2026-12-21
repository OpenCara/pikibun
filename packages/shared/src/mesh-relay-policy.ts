import type { MeshEndpoint } from "./mesh-endpoint.js";
import type { MeshLogs } from "./mesh-logs.js";
import type { MeshKeep } from "./mesh-storage.js";
import { validRelayUrl } from "./mesh.js";
import { IROH_RELAYS, normalRelay, PIKIBUN_RELAY, PUBLIC_RELAYS, relayPolicy, WORKSPACE_RELAYS_SETTING, workspaceRelaysOf, type RelayPlace, type RelayPolicy, type WorkspaceRelays } from "./mesh-relays.js";
import type { MeshRelays } from "./mesh-transport.js";

const FOLLOW_MS = 30_000;
const RETRY_MS = 5_000;
const PROBED_MS = 30_000;
const PROBE_TIMEOUT_MS = 10_000;
const UNANSWERED_CHECKS = 3;
const ONLINE_MS = 15_000;
const REFUSED_MS = 30 * 60_000;
const FAILED_MS = 60_000;
const CHANGE_MS = 5 * 60_000;
const UNREACHED_MS = 1_000;
const REFUSED_FILE = "relays-refused.json";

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

type Fallback = "none-named" | "unanswered" | "refused";

export interface WantedRelays {
  policy?: RelayPolicy;
  relays: MeshRelays;
  fallback?: Fallback;
  verify?: boolean;
}

export interface RelayFollowerOptions {
  own(): MeshRelays;
  arrange?(relays: string[]): MeshRelays;
  place?: RelayPlace;
  everyMs?: number;
  log?(line: string): void;
  report?(context: string, error: unknown): void;
  probe?(url: string): Promise<boolean>;
  onlineMs?: number;
  now?(): number;
  changeMs?: number;
  keep?: Pick<MeshKeep, "read" | "write" | "remove">;
}

const NO_ENDPOINT: Pick<MeshEndpoint, "relays" | "reopen"> = {
  relays: () => { throw new Error("No endpoint is open yet"); },
  reopen: () => Promise.reject(new Error("No endpoint is open yet")),
};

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
  #probing?: Promise<{ at: number; up: boolean }>;
  #unanswered = 0;
  #refusedUntil?: number;
  #refusalRead = false;
  #verified = false;
  #failed?: { relays: string; until: number; waitMs: number };
  #changedAt?: number;
  #held?: { until: number };
  #heldTold?: string;

  constructor(private readonly endpoint: Pick<MeshEndpoint, "relays" | "reopen"> & Partial<Pick<MeshEndpoint, "online">>, private readonly logs: Pick<MeshLogs, "workspaces" | "store">,
    private readonly options: RelayFollowerOptions) {}

  get policy(): RelayPolicy | undefined { return this.#policy; }

  static async starting(logs: Pick<MeshLogs, "workspaces" | "store">, options: RelayFollowerOptions): Promise<MeshRelays> {
    try { return (await new RelayFollower(NO_ENDPOINT, logs, options).wanted({ probe: false })).relays; }
    catch { return options.own(); }
  }

  start(): void {
    if (this.#stopped || this.#timer) return;
    const tick = () => {
      const wait = this.#again || this.#doubting() ? RETRY_MS : this.options.everyMs ?? FOLLOW_MS;
      const held = this.#held ? Math.max(0, this.#held.until - this.#now()) : wait;
      this.#timer = setTimeout(() => { void this.#settled(this.check()).finally(() => { if (!this.#stopped) tick(); }); }, Math.min(wait, held));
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

  async wanted({ probe = true }: { probe?: boolean } = {}): Promise<WantedRelays> {
    const own = this.options.own();
    const plain = plainRelays(own) && !this.options.place?.browser;
    const set = await workspacesRelays(this.logs);
    const policy = relayPolicy(plain ? set : set.filter(item => item.chosen !== false), this.options.place ?? {});
    this.#policy = policy;
    if (policy?.relays.length) {
      this.#provisional = undefined;
      const relays = this.options.arrange ? this.options.arrange(policy.relays) : [...policy.relays];
      return plain && policy.from.every(item => item.chosen === false) ? { policy, ...await this.#answered(relays, probe) } : { policy, relays };
    }
    const kept = policy ? { policy } : {};
    if (!plain) return { ...kept, relays: own };
    if (set.length && set.every(item => item.chosen && !item.relays.length)) return { ...kept, relays: [...IROH_RELAYS], fallback: "none-named" };
    if (this.#provisional) return { ...kept, relays: [...this.#provisional] };
    return { ...kept, ...await this.#answered(own === "default" ? own : [...PUBLIC_RELAYS], probe) };
  }

  async #refusal(): Promise<number | undefined> {
    if (this.#refusalRead || !this.options.keep) return this.#refusedUntil;
    this.#refusalRead = true;
    try {
      const kept = JSON.parse(await this.options.keep.read(REFUSED_FILE) ?? "null") as { version?: unknown; until?: unknown } | null;
      if (kept?.version === 1 && typeof kept.until === "number" && Number.isFinite(kept.until) && this.#refusedUntil === undefined) {
        this.#refusedUntil = Math.min(kept.until, this.#now() + REFUSED_MS);
      }
    } catch { }
    return this.#refusedUntil;
  }

  #refused(until: number): void {
    this.#refusedUntil = until;
    this.#refusalRead = true;
    void this.options.keep?.write(REFUSED_FILE, JSON.stringify({ version: 1, until })).catch(error => this.options.report?.("Keeping that relay.pikibun.com refused this device failed", error));
  }

  #admitted(): void {
    if (this.#refusedUntil === undefined) return;
    this.#refusedUntil = undefined;
    void this.options.keep?.remove(REFUSED_FILE).catch(() => false);
  }

  async #answered(relays: MeshRelays, probe: boolean): Promise<{ relays: MeshRelays; fallback?: Fallback; verify?: boolean }> {
    if (!this.options.probe || !onlyPikibun(relays)) return { relays };
    const now = this.#now();
    const refusedUntil = await this.#refusal();
    if (refusedUntil !== undefined && now < refusedUntil) return { relays: [...IROH_RELAYS], fallback: "refused" };
    if (!probe) return { relays, verify: true };
    const fresh = this.#doubting() ? RETRY_MS : PROBED_MS;
    const probed = this.#probing || !this.#probed || now - this.#probed.at >= fresh ? await this.#ask(this.options.probe, now) : this.#probed;
    if (probed.up) return { relays, verify: true };
    return this.#doubting() ? { relays } : { relays: [...IROH_RELAYS], fallback: "unanswered" };
  }

  #ask(probe: (url: string) => Promise<boolean>, now: number): Promise<{ at: number; up: boolean }> {
    this.#probing ??= probe(PIKIBUN_RELAY).catch(() => false).then(up => {
      this.#probed = { at: now, up };
      this.#unanswered = up ? 0 : this.#unanswered + 1;
      return this.#probed;
    }).finally(() => { this.#probing = undefined; });
    return this.#probing;
  }

  #doubting(): boolean {
    if (this.#unanswered < 1 || this.#unanswered >= UNANSWERED_CHECKS) return false;
    try { return onlyPikibun(this.endpoint.relays()); }
    catch { return false; }
  }

  #now(): number { return this.options.now?.() ?? Date.now(); }

  async #online(timeoutMs = this.options.onlineMs ?? ONLINE_MS): Promise<boolean> {
    return this.endpoint.online ? this.endpoint.online(timeoutMs) : true;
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
      for (let pass = 0; ; pass++) {
        const { policy, relays, fallback, verify } = await this.wanted();
        this.#held = undefined;
        const kept = policy ? { policy } : {};
        let reopened: boolean | undefined;
        if (this.#stopped) {
          this.#again = false;
          return { ...kept, relays };
        }
        if (named(relays) === named(this.endpoint.relays())) {
          this.#again = false;
        } else if (this.#failed?.relays === named(relays) && this.#now() < this.#failed.until) {
          this.#again = false;
          return { ...kept, relays: this.endpoint.relays(), reopened: false };
        } else if (!fallback && await this.#holding(relays)) {
          this.#again = false;
          return { ...kept, relays: this.endpoint.relays(), reopened: false };
        } else {
          this.#verified = false;
          try { reopened = await this.endpoint.reopen(relays); }
          catch (error) {
            this.#changed();
            const waitMs = this.#failed?.relays === named(relays) ? Math.min(this.#failed.waitMs * 2, REFUSED_MS) : Math.max(FAILED_MS, this.options.changeMs ?? CHANGE_MS);
            this.#failed = { relays: named(relays), until: this.#now() + waitMs, waitMs };
            this.#again = false;
            this.options.report?.(`Opening this device's endpoint again with ${typeof relays === "string" ? relays : relays.join(", ")} failed: it keeps the relays it has, and tries those again in ${Math.round(waitMs / 60_000)} minute${waitMs === 60_000 ? "" : "s"}`, error);
            return { ...kept, relays: this.endpoint.relays(), reopened: false };
          }
          if (reopened) {
            this.#failed = undefined;
            this.#changed();
          }
          this.#again = !reopened;
          if (!reopened) return { ...kept, relays, reopened };
        }
        if (verify && !this.#verified && pass === 0) {
          if (await this.#online()) {
            this.#verified = true;
            this.#admitted();
          } else {
            this.#refused(this.#now() + REFUSED_MS);
            continue;
          }
        }
        if (reopened) this.#tell(policy, relays, fallback);
        return { ...kept, relays, ...(reopened === undefined ? {} : { reopened }) };
      }
    } catch (error) {
      this.#again = true;
      this.options.report?.("Following the relays this device's workspaces name failed", error);
      return { relays: this.endpoint.relays() };
    }
  }

  #changed(): void {
    if (!this.#provisional) this.#changedAt = this.#now();
  }

  async #holding(relays: MeshRelays): Promise<boolean> {
    const changeMs = this.options.changeMs ?? CHANGE_MS;
    if (this.#changedAt === undefined || this.#now() >= this.#changedAt + changeMs) return false;
    if (!await this.#online(UNREACHED_MS)) return false;
    const until = this.#changedAt + changeMs;
    this.#held = { until };
    const key = named(relays);
    if (this.#heldTold !== key) {
      this.#heldTold = key;
      this.options.log?.(`The relays its workspaces name changed again within ${Math.round(changeMs / 60_000)} minutes of the last change: it keeps the relays it has until then, so that its connections aren't dropped at every change.`);
    }
    return true;
  }

  #tell(policy: RelayPolicy | undefined, relays: MeshRelays, fallback?: Fallback): void {
    const shown = typeof relays === "string" ? (relays === "none" ? "no relay" : "iroh's public relays") : relays.join(", ");
    const line = fallback === "unanswered" ? `relay.pikibun.com doesn't answer: it uses iroh's public relays until it does.`
      : fallback === "refused" ? `relay.pikibun.com didn't let it on (it admits Pikibun's own releases, by the token they carry): it uses iroh's public relays, and tries relay.pikibun.com again in ${REFUSED_MS / 60_000} minutes.`
      : fallback === "none-named" ? "Its workspaces name no relay: it uses iroh's public relays."
      : policy?.unusable?.length && !policy.relays.length ? `It can't use the relays its workspaces name (${policy.unusable.join(", ")}): it uses ${shown}.`
      : !policy?.relays.length ? `No workspace of this device names relays: it uses ${shown}.`
      : `It uses the relays ${policy.from.map(item => item.name).join(" and ")} name${policy.from.length === 1 ? "s" : ""}: ${policy.relays.join(", ")}.`
        + (policy.conflict ? " Those workspaces name different relays, so it is reached at whichever of them answers first. A relay a member's host serves carries the members of all of them, which a host vouches for there; another relay may not let the members of the others through." : "")
        + (policy.unusable?.length ? ` It can't use ${policy.unusable.join(", ")}.` : "")
        + (policy.unnamed?.length ? ` ${policy.unnamed.join(" and ")} name${policy.unnamed.length === 1 ? "s" : ""} no relay: ${policy.unnamed.length === 1 ? "its" : "their"} members reach it through these relays, where those let them through, or directly.` : "");
    if (line === this.#told) return;
    this.#told = line;
    this.options.log?.(line);
  }
}
