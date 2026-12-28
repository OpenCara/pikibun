import { askOwn } from "../../../../../packages/shared/src/mesh-asks.js";
import { MeshError, type MeshEndpoint } from "../../../../../packages/shared/src/mesh-endpoint.js";
import type { MeshLogs } from "../../../../../packages/shared/src/mesh-logs.js";
import { mcpPrefix } from "../../../../../packages/shared/src/mesh-offers.js";
import { remoteMcpLimits } from "../../../../../packages/shared/src/remote-mcp.js";
import type { FailureLog } from "../../failure-log.js";
import type { HostMcp } from "./store.js";

const LISTED_MS = 60_000;
const ASK_TIMEOUT = 20_000;

export interface OwnMcpServer { id: string; name: string; prefix: string }

export interface PersonalMcpOptions {
  store: HostMcp;
  logs: MeshLogs;
  endpoint?: MeshEndpoint;
  now: () => number;
  failures: FailureLog;
  patience: () => Promise<unknown>;
}

function used(servers: unknown): OwnMcpServer[] {
  const found: OwnMcpServer[] = [];
  for (const item of Array.isArray(servers) ? servers.slice(0, remoteMcpLimits.connections) as unknown[] : []) {
    const { id, name, ownSessions } = (item ?? {}) as { id?: unknown; name?: unknown; ownSessions?: unknown };
    if (ownSessions !== true || typeof id !== "string" || !/^[0-9a-f]{16}$/.test(id) || typeof name !== "string" || !name || name.length > remoteMcpLimits.name || /[\x00-\x1f\x7f]/.test(name)) continue;
    const prefix = mcpPrefix(name);
    if (prefix) found.push({ id, name, prefix });
  }
  return found;
}

export class PersonalMcp {
  #elsewhere = new Map<string, OwnMcpServer[]>();
  #at = -Infinity;
  #asking?: Promise<void>;

  constructor(private readonly options: PersonalMcpOptions) {}

  async servers(): Promise<OwnMcpServer[]> {
    const here = used(await this.options.store.list());
    await this.#refreshed();
    const found = new Map<string, OwnMcpServer>();
    const elsewhere = [...this.#elsewhere].sort(([left], [right]) => (left < right ? -1 : 1)).flatMap(([, servers]) => servers);
    for (const server of [...here, ...elsewhere]) if (!found.has(server.prefix)) found.set(server.prefix, server);
    return [...found.values()].slice(0, remoteMcpLimits.servers);
  }

  async #refreshed(): Promise<void> {
    if (!this.options.endpoint || this.options.now() - this.#at < LISTED_MS) return;
    this.#asking ??= this.#ask().catch(error => { this.options.failures.report("Asking your other hosts which MCP servers your sessions use failed", error); })
      .finally(() => { this.#at = this.options.now(); this.#asking = undefined; });
    await Promise.race([this.#asking, this.options.patience()]);
  }

  async #ask(): Promise<void> {
    const { endpoint, logs } = this.options;
    const me = await logs.me();
    const hosts = me.state.devices.filter(device => device.kind === "host" && device.key !== logs.device && device.address);
    const known = this.#elsewhere;
    const found = await Promise.all(hosts.map(async (device): Promise<[string, OwnMcpServer[]]> => {
      try {
        const answer = await askOwn(endpoint!, me.person, device.address!, "mcp", undefined, { timeoutMs: ASK_TIMEOUT });
        if (answer.status === 200) return [device.key, used((answer.body as { servers?: unknown } | null)?.servers)];
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
      }
      return [device.key, known.get(device.key) ?? []];
    }));
    this.#elsewhere = new Map(found);
  }
}
