import { defineExtension, type Extension, type Registry, type ToolRegistration } from "@earendil-works/pi-durable";
import { bundledToolDefinitions, type BrokeredToolDefinition, type ToolDefinition } from "../../../../packages/shared/src/tool-definitions.js";
import type { RemoteMcpServerSummary } from "../../../../packages/shared/src/remote-mcp.js";
import { offeredRemoteTools, type WorkspaceExtensionsAnswer } from "../../../../packages/shared/src/host-extensions.js";
import { rememberToolDefinitions } from "../defined-tools.js";
import { wholeForScripts } from "../script-output.js";

export interface SessionDefinitionsOptions {
  sessionId: string;
  windows: boolean;
  workspaceId?: string;
  ownHost?: boolean;
  config: { toolDefinitions?: () => Promise<readonly ToolDefinition[]>; extensions?: { workspace(workspaceId: string): Promise<WorkspaceExtensionsAnswer> } };
  tool(definition: ToolDefinition): ToolRegistration;
  registry(): Registry | undefined;
  toolNames(): string[];
  added(tools: ToolRegistration[], names: string[]): void;
  replaced(tools: ToolRegistration[]): void;
}

const fromServer = (definition: ToolDefinition | undefined): definition is BrokeredToolDefinition => definition?.kind === "brokered" && !!definition.inputSchema;

export class SessionDefinitions {
  #definitions: ToolDefinition[] = [];
  #extensions: Extension[] = [];
  #servers: RemoteMcpServerSummary[] = [];
  readonly #notes = new Set<string>();

  constructor(private readonly options: SessionDefinitionsOptions) {}

  get definitions(): readonly ToolDefinition[] {
    return this.#definitions;
  }

  get extensions(): readonly Extension[] {
    return this.#extensions;
  }

  get servers(): readonly RemoteMcpServerSummary[] {
    return this.#servers;
  }

  #note(name: string, what: string): void {
    const note = `${name} ${what}`;
    if (this.#notes.has(note)) return;
    this.#notes.add(note);
    process.stderr.write(`Session ${this.options.sessionId}: the tool definition ${note}.\n`);
  }

  async fetch(): Promise<readonly ToolDefinition[]> {
    const config = this.options.config;
    const fetched = config.toolDefinitions ? await config.toolDefinitions().catch(() => undefined) : undefined;
    if (fetched) rememberToolDefinitions(fetched);
    const remote = await this.remote();
    if (remote.servers) this.#servers = remote.servers;
    return [...(fetched ?? bundledToolDefinitions), ...remote.tools];
  }

  async current(name: string): Promise<BrokeredToolDefinition | undefined> {
    const found = (await this.remote()).tools.find(item => item.name === name);
    return fromServer(found) ? found : undefined;
  }

  private async remote(): Promise<{ tools: readonly ToolDefinition[]; servers?: RemoteMcpServerSummary[] }> {
    const { workspaceId, config, ownHost } = this.options;
    if (!workspaceId || !config.extensions) return { tools: [] };
    const answer = await config.extensions.workspace(workspaceId).catch(() => undefined);
    return { tools: offeredRemoteTools(answer, ownHost === true), ...(answer ? { servers: [...answer.remoteServers ?? [], ...(ownHost ? answer.ownerServers ?? [] : [])] } : {}) };
  }

  usable(definitions: readonly ToolDefinition[], own: readonly string[]): ToolDefinition[] {
    const windows = this.options.windows;
    const taken = new Set(own);
    return definitions.filter(definition => {
      if (taken.has(definition.name) || (definition.kind === "program" && windows && !definition.windowsSandbox)) return false;
      taken.add(definition.name);
      return true;
    });
  }

  async load(own: readonly string[]): Promise<ToolRegistration[]> {
    this.#definitions = this.usable(await this.fetch(), own);
    this.#extensions = [];
    return this.#definitions.map(definition => wholeForScripts(this.options.tool(definition)));
  }

  #reroute(fetched: readonly ToolDefinition[]): void {
    const moved = new Map<string, ToolRegistration>();
    this.#definitions = this.#definitions.map(had => {
      const now = fetched.find(item => item.name === had.name);
      if (!fromServer(had) || !fromServer(now) || now.route === had.route) return had;
      moved.set(now.name, wholeForScripts(this.options.tool(now)));
      return now;
    });
    if (!moved.size) return;
    this.#extensions = this.#extensions.map(extension => {
      if (!extension.tools?.some(tool => moved.has(tool.name))) return extension;
      const replaced = defineExtension({ ...extension, tools: extension.tools.map(tool => moved.get(tool.name) ?? tool) });
      this.options.registry()!.install(replaced);
      return replaced;
    });
    this.options.replaced([...moved.values()]);
  }

  async refresh(extensionTools: readonly string[] = []): Promise<void> {
    const { toolDefinitions, extensions } = this.options.config;
    if ((!toolDefinitions && !extensions) || !this.options.registry()) return;
    const fetched = await this.fetch();
    this.#reroute(fetched);
    for (const definition of fetched) {
      const had = this.#definitions.find(item => item.name === definition.name);
      const remote = fromServer(definition);
      if (had && !remote && JSON.stringify(had) !== JSON.stringify(definition)) this.#note(definition.name, "changed; the session uses it as it was until it next opens");
      else if (!had && extensionTools.includes(definition.name)) this.#note(definition.name, "is offered by one of the workspace's extensions, which keeps it");
    }
    const added = this.usable(fetched, [...this.options.toolNames(), ...extensionTools]);
    if (!added.length) return;
    const tools = added.map(definition => wholeForScripts(this.options.tool(definition)));
    const extension = defineExtension({ name: `defined-tools-${this.#extensions.length + 1}`, tools });
    this.options.registry()!.install(extension);
    this.#extensions.push(extension);
    this.#definitions.push(...added);
    this.options.added(tools, added.map(definition => definition.name));
  }
}
