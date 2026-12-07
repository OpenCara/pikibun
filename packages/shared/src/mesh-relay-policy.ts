import type { MeshEndpoint } from "./mesh-endpoint.js";
import type { MeshLogs } from "./mesh-logs.js";
import { PUBLIC_RELAYS, relayPolicy, WORKSPACE_RELAYS_SETTING, workspaceRelaysOf, type RelayPlace, type RelayPolicy, type WorkspaceRelays } from "./mesh-relays.js";
import type { MeshRelays } from "./mesh-transport.js";

const FOLLOW_MS = 30_000;
const RETRY_MS = 5_000;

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
  return relays === "default" || (typeof relays !== "string" && named(relays) === named(PUBLIC_RELAYS));
}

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
}

export class RelayFollower {
  #timer?: ReturnType<typeof setTimeout>;
  #checking?: Promise<RelayFollowing>;
  #queued?: Promise<RelayFollowing>;
  #again = false;
  #told?: string;
  #stopped = false;
  #policy?: RelayPolicy;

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

  async wanted(): Promise<{ policy?: RelayPolicy; relays: MeshRelays }> {
    const own = this.options.own();
    const set = await workspacesRelays(this.logs);
    const policy = relayPolicy(plainRelays(own) ? set : set.filter(item => item.chosen !== false), this.options.place ?? {});
    this.#policy = policy;
    if (!policy?.relays.length) return { ...(policy ? { policy } : {}), relays: own };
    return { policy, relays: this.options.arrange ? this.options.arrange(policy.relays) : [...policy.relays] };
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
      const { policy, relays } = await this.wanted();
      if (this.#stopped || named(relays) === named(this.endpoint.relays())) {
        this.#again = false;
        return { ...(policy ? { policy } : {}), relays };
      }
      const reopened = await this.endpoint.reopen(relays);
      this.#again = !reopened;
      if (reopened) this.#tell(policy);
      return { ...(policy ? { policy } : {}), relays, reopened };
    } catch (error) {
      this.#again = true;
      this.options.report?.("Following the relays this device's workspaces name failed", error);
      return { relays: this.endpoint.relays() };
    }
  }

  #tell(policy: RelayPolicy | undefined): void {
    const line = !policy ? "No workspace of this device names relays any more: it uses those it was started with again, iroh's public relays unless it was told otherwise."
      : `It uses the relays ${policy.from.map(item => item.name).join(" and ")} name${policy.from.length === 1 ? "s" : ""}: ${policy.relays.join(", ")}.`
        + (policy.conflict ? " Those workspaces name different relays, so it is reached at whichever of them answers first, which members of the others may not be admitted to." : "")
        + (policy.unusable?.length ? ` It can't use ${policy.unusable.join(", ")}.` : "");
    if (line === this.#told) return;
    this.#told = line;
    this.options.log?.(line);
  }
}
