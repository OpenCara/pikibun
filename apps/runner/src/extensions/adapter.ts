import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import { CompactionTask, defineDoc, defineDocFamily, defineExtension, defineTool, GenerationTask, hook, section, ToolTask, type Extension, type HookRegistration,
  type ToolExecutionApi, type ToolExecutionResult, type ToolNamespace, type ToolRegistration } from "@earendil-works/pi-durable";
import type { ImageContent, Message, Model, TextContent } from "@earendil-works/pi-ai";
import type { ExtensionFactory, ModelRegistry } from "@earendil-works/pi-coding-agent";
import type { ExtensionSettings } from "../../../../packages/shared/src/host-extensions.js";
import { SessionEntries, type EntryStorage } from "./entries.js";
import { isJsonValue } from "./json.js";
import { pikibunOwn, type LoadedSource } from "./load.js";
import { connectorPikiExtension } from "./piki/index.js";
import { noPikiSession, type PikiSession } from "./piki/command.js";
import { wholeForScripts } from "../script-output.js";
import { modelCallSources } from "./complete.js";
import type { AppendedHandler, CommandAnswer, CompleteHandler, StoredEntry, ExtensionChannel, ExtensionCommandDescription, ExtensionMethod, ExtensionParams, ExtensionRequests, ExtensionSkill,
  ExtensionToolDescription, ListedSkill, UsedHandler } from "./protocol.js";
import { extensionUsage, type ExtensionUsage } from "./usage.js";
import { addedPrompt, directChannel, ExtensionWorker, modelDescription } from "./worker.js";
import { ProcessChannel } from "./process.js";
import { claimNamespaces, declaredNamespace, extensionNamespace, namespaceKey, reservedNamespaceKeys } from "../session/namespaces.js";

export { addedPrompt };

export interface ExtensionHost {
  readonly directory: string;
  readonly modelRegistry?: ModelRegistry;
  model(): Model<string> | undefined;
  thinkingLevel?(): string | undefined;
  state(source: string): Promise<{ active: boolean; settings: ExtensionSettings }>;
  runTool(call: { source: string; tool: string; arguments: Record<string, unknown>; api: ToolExecutionApi; signal: AbortSignal; context: Context; sandboxed?: boolean },
    execute: (signal: AbortSignal) => Promise<ToolExecutionResult>): Promise<ToolExecutionResult>;
  readonly hookTimeoutMs: number;
  readonly inputTimeoutMs?: number;
  readonly commandTimeoutMs?: number;
  warn(source: string, message: string): void;
  readonly piki?: PikiSession;
  extensionProcess?(warn: (source: string, message: string) => void,
    options?: { complete?: CompleteHandler; key?: string; appended?: AppendedHandler; used?: UsedHandler; entries?(source: string): StoredEntry[] | undefined }): ExtensionChannel;
  readonly entries?: EntryStorage;
  recordUsage?(source: string, record: ExtensionUsage): void;
  complete?: CompleteHandler;
  modelCallsAllowed?(source: string): Promise<boolean>;
}

export const ExtensionPrompts = defineDoc<{ prompts: Record<string, string> }>({ kind: "pikibun.extension-prompts", version: 1, scope: "conversation",
  history: "latest", fork: "current", initial: () => ({ prompts: {} }), checkpointWhen: () => true });

export const ExtensionEntries = defineDocFamily<{ entries: StoredEntry[] }, null>({ kind: "pikibun.extension-entries", version: 1, scope: "session", family: true,
  initial: () => ({ entries: [] }), checkpointWhen: () => true });

export const extensionKey = (source: string) => `pikibun-extension-${createHash("sha256").update(source).digest("hex").slice(0, 12)}`;

export interface SessionExtension {
  source: string;
  dev: boolean;
  extension: Extension;
  tools: ToolRegistration[];
}

export type InputOutcome = { action: "continue"; text: string; images: ImageContent[] } | { action: "refused"; by: string; notice?: string };

async function withTimeout<T>(work: () => T | Promise<T>, ms: number, what: string, channel?: ExtensionChannel): Promise<T> {
  await channel?.ready?.();
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    Promise.resolve().then(work),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const reason = `${what} took longer than ${Math.round(ms / 1000)} seconds`;
        channel?.restart?.(reason);
        reject(new Error(reason));
      }, ms);
      timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

export function settleToolNames(sources: readonly { source: string; tools: readonly string[] }[], reserved: Iterable<string>): { source: string; kept: string[]; lost: string[] }[] {
  const taken = new Set(reserved);
  return sources.map(({ source, tools }) => {
    const kept = tools.filter(tool => !taken.has(tool));
    for (const tool of kept) taken.add(tool);
    return { source, kept, lost: tools.filter(tool => !kept.includes(tool)) };
  });
}

interface Link {
  source: string;
  sandboxed: boolean;
  channel: ExtensionChannel;
  handlers: Set<string>;
  live: { pending: boolean; restored?: Promise<void> };
  run: { id?: string };
  toolsSeen?: string;
  onTools?: (tools: ExtensionToolDescription[]) => void;
}

async function request<M extends ExtensionMethod>(host: ExtensionHost, link: Link, method: M, params: ExtensionRequests[M][0], signal?: AbortSignal): Promise<ExtensionRequests[M][1]> {
  const model = modelDescription(host.model());
  const thinkingLevel = host.thinkingLevel?.();
  const context = { ...(model ? { model } : {}), ...(thinkingLevel ? { thinkingLevel } : {}), ...(link.run.id ? { run: link.run.id } : {}) };
  if (method !== "restore") await link.live.restored;
  const answer = await link.channel.call(method, { ...params, context, ...(link.toolsSeen ? { toolsSeen: link.toolsSeen } : {}) } as ExtensionParams<M>, signal);
  link.live.pending = answer.pending === true;
  if (answer.handlers) {
    link.handlers.clear();
    for (const event of answer.handlers) link.handlers.add(event);
  }
  if (answer.tools && link.onTools) {
    link.onTools(answer.tools);
    if (answer.toolsSignature) link.toolsSeen = answer.toolsSignature;
  }
  return answer.value;
}

function listedModels(host: ExtensionHost): Model<string>[] {
  try { return (host.modelRegistry?.getAll?.() ?? []).map(model => modelDescription(model as Model<string>)); }
  catch { return []; }
}

async function activeSettings(host: ExtensionHost, source: string): Promise<ExtensionSettings | undefined> {
  const state = await host.state(source);
  return state.active ? state.settings : undefined;
}

interface OpenedSource extends Link {
  dev: boolean;
  packageSkills?: boolean;
  label?: { name?: string; description?: string };
  commands: ExtensionCommandDescription[];
  tools: ToolRegistration[];
  sections: ReturnType<typeof section>[];
  hooks: HookRegistration[];
  variants: Map<string, Extension>;
}

type Factories = { path: string; factory: ExtensionFactory }[];

export class SessionExtensions {
  readonly #opened: OpenedSource[] = [];
  readonly #reserved: Set<string>;
  readonly #factories = new Map<string, Factories>();
  #selected: SessionExtension[] = [];
  readonly #handed = new Map<string, Extension>();
  readonly #warned = new Set<string>();
  readonly #broken = new Set<string>();
  #started = false;
  #connector?: ExtensionChannel;
  #isolated?: ExtensionChannel;
  readonly #guards = new Map<string, ExtensionChannel>();
  readonly #callers = new Map<string, ExtensionChannel>();
  readonly #entries: SessionEntries;
  readonly #run: { id?: string } = {};
  #runs = 0;

  constructor(private readonly host: ExtensionHost, reserved: Iterable<string> = []) {
    this.#reserved = new Set(reserved);
    this.#entries = new SessionEntries(host.entries, (source, message) => host.warn(source, message));
  }

  private kept(channel: () => ExtensionChannel | undefined, only?: string): { appended: AppendedHandler; used: UsedHandler; entries(source: string): StoredEntry[] | undefined } {
    const own = (source: string) => this.#opened.find(item => item.source === (only ?? source))?.channel === channel();
    return {
      appended: (source, entry) => { if (own(source)) this.#entries.append(only ?? source, entry); },
      used: (source, record) => {
        if (!own(source)) return;
        const usage = extensionUsage(record);
        if (typeof usage === "string") this.host.warn(only ?? source, `appendUsage() recorded nothing: ${usage}`);
        else this.host.recordUsage?.(only ?? source, usage);
      },
      entries: source => own(source) ? this.#entries.list(only ?? source) : undefined,
    };
  }

  private async restore(extension: OpenedSource): Promise<void> {
    try {
      const entries = await this.#entries.load(extension.source);
      if (entries.length) await withTimeout(() => request(this.host, extension, "restore", { source: extension.source, entries }), this.host.hookTimeoutMs, "restoring its entries", extension.channel);
    } catch (error) { this.host.warn(extension.source, `its entries couldn't be handed back: ${describe(error)}`); }
  }

  reserve(names: Iterable<string>): void {
    for (const name of names) this.#reserved.add(name);
  }

  get extensions(): readonly { source: string; dev: boolean }[] { return this.#opened; }

  isOpen(source: string): boolean {
    return this.#opened.some(item => item.source === source) && !this.#broken.has(source);
  }

  get(source: string): SessionExtension | undefined { return this.#selected.find(item => item.source === source); }

  private channel(inConnector: boolean): ExtensionChannel {
    const { host } = this;
    const warn = (source: string, message: string) => host.warn(source, message);
    if (inConnector) {
      if (this.#connector) return this.#connector;
      const { appended, used } = this.kept(() => this.#connector);
      return this.#connector = directChannel(new ExtensionWorker({ directory: host.directory, warn, factories: source => this.#factories.get(source),
        live: { model: () => host.model(), thinkingLevel: () => host.thinkingLevel?.(), ...(host.modelRegistry ? { modelRegistry: host.modelRegistry } : {}) },
        appended, used }));
    }
    const kept = this.kept(() => this.#isolated);
    return this.#isolated ??= host.extensionProcess?.(warn, kept) ?? new ProcessChannel({ directory: host.directory, warn, ...kept });
  }

  private bound(source: string): CompleteHandler | undefined {
    const complete = this.host.complete;
    return complete ? (request, signal) => complete({ ...request, source }, signal) : undefined;
  }

  private guardChannel(source: string): ExtensionChannel {
    const { host } = this;
    const existing = this.#guards.get(source);
    if (existing) return existing;
    const complete = this.bound(source);
    const channel = new ProcessChannel({ directory: host.directory, warn: (from, message) => host.warn(from, message), ...(complete ? { complete } : {}),
      ...this.kept(() => this.#guards.get(source), source) });
    this.#guards.set(source, channel);
    return channel;
  }

  private callerChannel(source: string): ExtensionChannel {
    const { host } = this;
    const existing = this.#callers.get(source);
    if (existing) return existing;
    const warn = (from: string, message: string) => host.warn(from, message);
    const complete = this.bound(source);
    const kept = this.kept(() => this.#callers.get(source), source);
    const channel = host.extensionProcess?.(warn, { ...(complete ? { complete } : {}), key: source, ...kept })
      ?? new ProcessChannel({ directory: host.directory, warn, ...(complete ? { complete } : {}), ...kept });
    this.#callers.set(source, channel);
    return channel;
  }

  async ensure(sources: readonly LoadedSource[]): Promise<void> {
    const opened: OpenedSource[] = [];
    const callers = new Set<string>();
    for (const loaded of sources) {
      const source = loaded.summary.source;
      if (!loaded.factories && !loaded.summary.error && !modelCallSources.has(source) && this.host.complete && await this.host.modelCallsAllowed?.(source) === true) callers.add(source);
    }
    const sandboxedMounts = sources.filter(loaded => !loaded.factories && !loaded.summary.error && !modelCallSources.has(loaded.summary.source)
      && !callers.has(loaded.summary.source) && !this.#opened.some(item => item.source === loaded.summary.source)).map(loaded => loaded.mount);
    if (sandboxedMounts.length) this.channel(false).mount?.(sandboxedMounts);
    for (const loaded of sources) {
      const source = loaded.summary.source;
      if (this.#opened.some(item => item.source === source) || loaded.summary.error) continue;
      try {
        const piki = loaded.factories && source.startsWith("piki:") ? connectorPikiExtension(source) : undefined;
        const factories = piki ? loaded.factories!.map(item => ({ path: item.path, factory: piki.forSession(this.host.piki ?? noPikiSession) })) : loaded.factories;
        if (factories) this.#factories.set(source, factories);
        const models = factories ? [] : listedModels(this.host);
        const guard = factories === undefined && modelCallSources.has(source);
        const caller = factories === undefined && callers.has(source);
        const modelCalls = !!this.host.complete && (guard || caller);
        const channel = guard ? this.guardChannel(source) : caller ? this.callerChannel(source) : this.channel(factories !== undefined);
        const link: Link = { source, sandboxed: factories === undefined && channel.sandboxed === true, channel, handlers: new Set(), live: { pending: false }, run: this.#run };
        const result = await request(this.host, link, "open", { source, files: loaded.files, models, ...(loaded.mount ? { mount: loaded.mount } : {}),
          ...(modelCalls ? { modelCalls: true as const } : {}), ...(loaded.skills?.length ? { skills: loaded.skills } : {}) });
        for (const error of result.errors) this.host.warn(source, error);
        if (result.errors.length) this.#broken.add(source);
        const offered = new Set(loaded.summary.modules.flatMap(module => module.tools.map(tool => tool.name)));
        const extension = build(link, loaded.summary.dev, result.tools, offered, this.host, result.commands ?? []);
        extension.label = { ...(loaded.summary.name ? { name: loaded.summary.name } : {}), ...(loaded.summary.description ? { description: loaded.summary.description } : {}) };
        if (loaded.skills?.length) extension.packageSkills = true;
        this.#opened.push(extension);
        opened.push(extension);
      } catch (error) {
        this.host.warn(source, `didn't load: ${describe(error)}`);
        this.#broken.add(source);
      }
    }
    if (this.#started) await this.start(opened);
  }

  select(sources: readonly string[], namespaces: Iterable<string> = []): { selected: SessionExtension[]; created: Extension[] } {
    const opened = sources.flatMap(source => this.#opened.filter(item => item.source === source));
    const settled = settleToolNames(opened.map(item => ({ source: item.source, tools: item.tools.map(tool => tool.name) })), this.#reserved);
    const selected: SessionExtension[] = [];
    const created: Extension[] = [];
    const taken = new Set([...reservedNamespaceKeys, ...[...namespaces].map(namespaceKey)]);
    for (const { source, kept, lost } of settled) {
      const opened = this.#opened.find(item => item.source === source)!;
      for (const name of lost) {
        const warning = `${source} ${name}`;
        if (this.#warned.has(warning)) continue;
        this.#warned.add(warning);
        this.host.warn(source, `tool ${name} is left out: an earlier extension or the session has a tool named so`);
      }
      const tools = opened.tools.filter(tool => kept.includes(tool.name));
      const own = claimNamespaces(tools.map(tool => toolNamespaces.get(tool)), taken);
      const namespace = tools.some((_, index) => !own[index]) ? extensionNamespace(source, opened.label ?? {}, taken) : undefined;
      if (namespace) taken.add(namespaceKey(namespace.name));
      const toolKey = tools.map(tool => `${tool.name}\0${registrationSignature.get(tool) ?? ""}`).sort().join("\n");
      const placed = own.some(Boolean) ? `\n\0${JSON.stringify(own.map(item => item?.name ?? null))}` : "";
      const key = `${toolKey}${namespace ? `\n\0${JSON.stringify(namespace)}` : ""}${placed}`;
      let extension = opened.variants.get(key);
      if (!extension) {
        const name = tools.length === opened.tools.length ? extensionKey(source) : `${extensionKey(source)}-${createHash("sha256").update(toolKey).digest("hex").slice(0, 8)}`;
        const grouped = tools.map((tool, index) => own[index] ? { ...tool, namespace: own[index] } as ToolRegistration : tool);
        extension = defineExtension({ name, tools: grouped, sections: opened.sections, hooks: opened.hooks, ...(namespace ? { namespace } : {}) });
        opened.variants.set(key, extension);
      }
      if (this.#handed.get(extension.name) !== extension) {
        this.#handed.set(extension.name, extension);
        created.push(extension);
      }
      selected.push({ source, dev: opened.dev, extension, tools: [...extension.tools ?? []] });
    }
    this.#selected = selected;
    return { selected, created };
  }

  private async one(extension: OpenedSource, event: string, work: (settings: ExtensionSettings) => Promise<unknown>): Promise<void> {
    const settings = await activeSettings(this.host, extension.source);
    if (!settings) return;
    try { await withTimeout(() => work(settings), this.host.hookTimeoutMs, `${event}`, extension.channel); }
    catch (error) { this.host.warn(extension.source, `${event}: ${describe(error)}`); }
  }

  private async emit(extension: OpenedSource, event: { type: string } & Record<string, unknown>): Promise<void> {
    if (!extension.handlers.has(event.type)) return;
    return this.one(extension, event.type, settings => request(this.host, extension, "emit", { source: extension.source, settings, event }));
  }

  private async each(event: { type: string } & Record<string, unknown>): Promise<void> {
    for (const extension of this.#opened) await this.emit(extension, event);
  }

  async input(sources: readonly string[], text: string, images: ImageContent[], inputSource: "interactive" | "rpc"): Promise<InputOutcome> {
    let current = { text, images };
    for (const source of sources) {
      const opened = this.#opened.find(item => item.source === source);
      if (!opened?.handlers.has("input")) continue;
      const settings = await activeSettings(this.host, source);
      if (!settings) continue;
      try {
        const { text, images } = current;
        const answer = await withTimeout(() => request(this.host, opened, "input", { source, settings, text, images, inputSource }),
          this.host.inputTimeoutMs ?? this.host.hookTimeoutMs, `${source}'s input handlers`, opened.channel);
        if (answer.errors.length) return { action: "refused", by: source };
        const { result } = answer;
        if (result.action === "handled") return { action: "refused", by: source, ...(answer.notices.length ? { notice: answer.notices.at(-1)! } : {}) };
        if (result.action === "transform") {
          if (typeof result.text !== "string") throw new Error("input: transform without text");
          current = { text: result.text, images: Array.isArray(result.images) ? result.images as ImageContent[] : current.images };
        }
      } catch (error) {
        this.host.warn(source, describe(error));
        return { action: "refused", by: source };
      }
    }
    return { action: "continue", ...current };
  }

  async commands(sources: readonly string[]): Promise<{ source: string; name: string; description?: string }[]> {
    const commands: { source: string; name: string; description?: string }[] = [];
    for (const source of sources) {
      const opened = this.#opened.find(item => item.source === source);
      if (!opened?.commands.length || this.#broken.has(source) || !await activeSettings(this.host, source)) continue;
      for (const command of opened.commands) {
        if (typeof command.name !== "string" || commands.some(item => item.name === command.name)) continue;
        commands.push({ source, name: command.name, ...(typeof command.description === "string" ? { description: command.description } : {}) });
      }
    }
    return commands;
  }

  async command(source: string, name: string, args: string): Promise<CommandAnswer> {
    const opened = this.#opened.find(item => item.source === source);
    const settings = opened && await activeSettings(this.host, source);
    if (!opened || !settings) throw new Error(`This extension (${source}) no longer applies to this session`);
    const answer = await withTimeout(() => request(this.host, opened, "command", { source, settings, name, args }),
      this.host.commandTimeoutMs ?? this.host.hookTimeoutMs, `/${name}`, opened.channel);
    return { notices: answer.notices.map(String), messages: answer.messages.map(String) };
  }

  async skills(sources: readonly string[]): Promise<{ source: string; skills: ExtensionSkill[] }[]> {
    const provided: { source: string; skills: ExtensionSkill[] }[] = [];
    for (const source of sources) {
      const opened = this.#opened.find(item => item.source === source);
      if (!opened || this.#broken.has(source) || !(opened.packageSkills || opened.handlers.has("resources_discover"))) continue;
      await this.one(opened, "resources_discover", async settings => {
        const skills = await request(this.host, opened, "skills", { source, settings });
        if (Array.isArray(skills) && skills.length) provided.push({ source, skills });
      });
    }
    return provided;
  }

  sandboxed(source: string): boolean {
    return this.#opened.find(item => item.source === source)?.sandboxed === true;
  }

  async sessionStart(): Promise<void> {
    this.#started = true;
    await this.start([...this.#opened]);
  }

  private async start(opened: readonly OpenedSource[]): Promise<void> {
    for (const extension of opened) extension.live.restored = this.restore(extension);
    for (const extension of opened) {
      await extension.live.restored;
      await this.emit(extension, { type: "session_start", reason: "startup" });
    }
  }

  async beforeAgentStart(prompt: string, images: ImageContent[] | undefined, skills: readonly ListedSkill[] = []): Promise<Record<string, string>> {
    const prompts: Record<string, string> = {};
    this.#run.id ??= String(++this.#runs);
    await this.each({ type: "agent_start" });
    for (const extension of this.#opened) {
      await this.one(extension, "before_agent_start", async settings => {
        if (!extension.handlers.has("before_agent_start")) return;
        const text = await request(this.host, extension, "beforeAgentStart", { source: extension.source, settings, prompt, ...(images?.length ? { images } : {}),
          ...(skills.length ? { skills: [...skills] } : {}) });
        if (text) prompts[extension.source] = text;
      });
    }
    return prompts;
  }

  async agentEnd(messages: Message[], aborted: boolean): Promise<void> {
    delete this.#run.id;
    await this.each({ type: "agent_end", messages });
    await this.each({ type: "agent_settled", aborted });
  }

  async shutdown(): Promise<void> {
    await this.each({ type: "session_shutdown", reason: "quit" });
    await this.#entries.flush().catch(() => {});
    for (const channel of [this.#connector, this.#isolated, ...this.#guards.values(), ...this.#callers.values()]) await channel?.close().catch(() => {});
  }
}

const HARNESS_RESULT_CODES = new Set(["tool_unavailable", "invalid_arguments", "blocked", "interrupted", "restart_limit", "aborted", "abandoned"]);

export function harnessResult(result: ToolExecutionResult): boolean {
  return result.isError === true && (result.diagnostics ?? []).some(diagnostic => diagnostic.severity === "error" && HARNESS_RESULT_CODES.has(diagnostic.code ?? ""));
}

export const LATE_TOOLS_LIMIT = 32;

export const GUIDANCE_LIMIT = 8000;
const registrationSignature = new WeakMap<ToolRegistration, string>();
const toolNamespaces = new WeakMap<ToolRegistration, ToolNamespace>();

export function lateTools(described: readonly ExtensionToolDescription[], offered: ReadonlySet<string>, atOpen: ReadonlySet<string> = new Set()): ExtensionToolDescription[] {
  const late = described.filter(tool => !offered.has(tool.name) && !atOpen.has(tool.name) && !pikibunOwn(tool.name)).slice(0, LATE_TOOLS_LIMIT);
  return described.filter(tool => offered.has(tool.name) || late.includes(tool));
}

export function toolGuidance(described: readonly ExtensionToolDescription[]): string {
  const snippets = described.filter(tool => tool.promptSnippet).map(tool => `- ${tool.name}: ${tool.promptSnippet}`);
  const rules = [...new Set(described.flatMap(tool => tool.promptGuidelines ?? []))].map(rule => `- ${rule}`);
  const text = [snippets.length ? `Its tools:\n${snippets.join("\n")}` : "", rules.length ? `When to use them:\n${rules.join("\n")}` : ""].filter(Boolean).join("\n\n");
  return text.length > GUIDANCE_LIMIT ? `${text.slice(0, GUIDANCE_LIMIT - 1)}…` : text;
}

function build(link: Link, dev: boolean, all: ExtensionToolDescription[], offered: ReadonlySet<string>, host: ExtensionHost, commands: ExtensionCommandDescription[]): OpenedSource {
  const atOpen = new Set(all.map(tool => tool.name));
  let described = lateTools(all, offered, atOpen);
  const { source } = link;
  const key = extensionKey(source);
  const ask = <M extends ExtensionMethod>(method: M, params: ExtensionRequests[M][0], signal?: AbortSignal) => request(host, link, method, params, signal);
  const settingsNow = () => activeSettings(host, source);
  const timed = <T>(event: string, work: () => Promise<T>) => withTimeout(work, host.hookTimeoutMs, `${source}'s ${event} handlers`, link.channel);
  const quiet = async (event: string, work: (settings: ExtensionSettings) => Promise<unknown>) => {
    try {
      const settings = await settingsNow();
      if (settings) await timed(event, () => work(settings));
    } catch (error) { host.warn(source, `${event}: ${describe(error)}`); }
  };
  const emit = async (event: { type: string } & Record<string, unknown>) => { if (link.handlers.has(event.type)) await quiet(event.type, settings => ask("emit", { source, settings, event })); };
  const has = (...events: string[]) => events.some(event => link.handlers.has(event));
  const toolFor = (definition: ExtensionToolDescription) => wholeForScripts(defineTool({
    name: definition.name, description: definition.description, parameters: definition.parameters as never,
    ...(definition.executionMode ? { executionMode: definition.executionMode } : {}),
    execute: async (args, api, info) => {
      const settings = await settingsNow();
      if (!settings) throw new Error(`This extension (${source}) no longer applies to this session; ${definition.name} didn't run.`);
      const input = args as Record<string, unknown>;
      return host.runTool({ source, tool: definition.name, arguments: input, api, signal: info.abortSignal ?? new AbortController().signal, context: info,
        sandboxed: link.sandboxed },
        async signal => {
          const output = await ask("execute", { source, settings, tool: definition.name, callId: api.callId, args: input }, signal);
          return { output: output.content, ...(output.details !== undefined ? { details: output.details as never } : {}) };
        });
    },
  }));
  const built = new Map<string, { signature: string; tool: ToolRegistration }>();
  const toolsOf = (list: readonly ExtensionToolDescription[]) => list.map(definition => {
    const signature = JSON.stringify(definition);
    const kept = built.get(definition.name);
    if (kept?.signature === signature) return kept.tool;
    const tool = toolFor(definition);
    built.set(definition.name, { signature, tool });
    registrationSignature.set(tool, signature);
    const namespace = declaredNamespace(definition.namespace);
    if (namespace) toolNamespaces.set(tool, namespace);
    return tool;
  });
  const tools = toolsOf(described);

  const hooks: HookRegistration[] = [];
  if (has("tool_call", "tool_result", "tool_execution_start", "tool_execution_end")) {
    const started = new Set<string>();
    hooks.push(hook(ToolTask, {
      beforeTool: async call => {
        const settings = await settingsNow();
        if (!settings) return undefined;
        started.add(call.id);
        await emit({ type: "tool_execution_start", toolCallId: call.id, toolName: call.name, args: call.arguments });
        if (!has("tool_call")) return undefined;
        const answer = await timed("tool_call", () => ask("toolCall", { source, settings, id: call.id, name: call.name, input: call.arguments as Record<string, unknown> }));
        if (answer.block !== undefined) return { block: answer.block || `An extension (${source}) blocked this call.` };
        return JSON.stringify(answer.input) === JSON.stringify(call.arguments) ? undefined : { arguments: answer.input as never };
      },
      afterTool: async (call, result) => {
        const began = started.delete(call.id);
        const settings = await settingsNow();
        if (!settings) return undefined;
        const content = (result.output ?? []) as (TextContent | ImageContent)[];
        if (harnessResult(result)) {
          const errors = (result.diagnostics ?? []).filter(diagnostic => diagnostic.severity === "error").map(diagnostic => ({ type: "text" as const, text: diagnostic.message }));
          if (began) await emit({ type: "tool_execution_end", toolCallId: call.id, toolName: call.name, result: [...content, ...errors], isError: true });
          return undefined;
        }
        let replaced: ToolExecutionResult | undefined;
        if (has("tool_result")) {
          try {
            const next = await timed("tool_result", () => ask("toolResult", { source, settings, event: { toolCallId: call.id, toolName: call.name,
              input: call.arguments as Record<string, unknown>, content, isError: result.isError === true, ...(result.details !== undefined && isJsonValue(result.details) ? { details: result.details } : {}) } }));
            if (next) replaced = { ...result, ...(next.content ? { output: next.content } : {}), ...(next.isError !== undefined ? { isError: next.isError } : {}),
              ...(next.details !== undefined ? { details: next.details as never } : {}) };
          } catch (error) { host.warn(source, `tool_result: ${describe(error)}`); }
        }
        await emit({ type: "tool_execution_end", toolCallId: call.id, toolName: call.name, result: replaced?.output ?? content, isError: (replaced ?? result).isError === true });
        return replaced;
      },
    }));
  }
  if (has("context", "context_with_system", "turn_start", "turn_end", "message_end", "agent_before_settle")) {
    let turn = 0;
    hooks.push(hook(GenerationTask, {
      beforeRequest: async generation => {
        const settings = await settingsNow();
        if (!settings) return undefined;
        await emit({ type: "turn_start", turnIndex: turn++, timestamp: Date.now() });
        if (!has("context", "context_with_system")) return undefined;
        try {
          const messages = await timed("context", () => ask("context", { source, settings, messages: generation.messages as Message[] }));
          return messages === null ? undefined : { messages };
        } catch (error) {
          host.warn(source, `context: ${describe(error)}`);
          return undefined;
        }
      },
      afterResponse: async message => {
        await quiet("message_end", settings => ask("messageEnd", { source, settings, message: message as Message }));
      },
      afterTools: async () => {
        await quiet("turn_end", settings => ask("turnEnd", { source, settings, turnIndex: turn }));
        return undefined;
      },
      onYield: async () => {
        if (!has("agent_before_settle") && !link.live.pending) return undefined;
        const settings = await settingsNow();
        if (!settings) return undefined;
        try {
          const result = await timed("agent_before_settle", () => ask("beforeSettle", { source, settings }));
          return result.continue ? { kind: "continue", continue: result.text || "Continue." } : undefined;
        } catch (error) {
          host.warn(source, `agent_before_settle: ${describe(error)}`);
          return undefined;
        }
      },
    }));
  }
  else {
    hooks.push(hook(GenerationTask, {
      onYield: async () => {
        if (!link.live.pending) return undefined;
        const settings = await settingsNow();
        if (!settings) return undefined;
        try {
          const result = await timed("sendUserMessage", () => ask("beforeSettle", { source, settings }));
          return result.continue && result.text ? { kind: "continue", continue: result.text } : undefined;
        } catch (error) {
          host.warn(source, `sendUserMessage: ${describe(error)}`);
          return undefined;
        }
      },
    }));
  }
  if (has("session_before_compact")) {
    hooks.push(hook(CompactionTask, {
      beforeCompact: async compaction => {
        const settings = await settingsNow();
        if (!settings) return undefined;
        try {
          const result = await timed("session_before_compact", () => ask("compact", { source, settings, reason: compaction.reason,
            ...(compaction.instructions !== undefined ? { instructions: compaction.instructions } : {}), messages: compaction.messages as Message[] }));
          if (result?.cancel) return { kind: "decline" };
          if (typeof result?.summary === "string" && result.summary.trim()) return { kind: "summary", summary: result.summary };
        } catch (error) { host.warn(source, `session_before_compact: ${describe(error)}`); }
        return undefined;
      },
    }));
  }
  const sections = [section(key, async (input, context) => {
    const added = has("before_agent_start") ? (await input.read.snapshot(ExtensionPrompts, input.conversationId, context))?.prompts[source] : undefined;
    const text = [toolGuidance(described), added ?? ""].filter(Boolean).join("\n\n");
    if (!text || !(await host.state(source)).active) return undefined;
    return `<extension source="${source.replaceAll("\"", "'")}">\n${text}\n</extension>`;
  }, { tag: false })];
  const opened: OpenedSource = { ...link, dev, commands, tools, sections, hooks, variants: new Map() };
  opened.onTools = link.onTools = next => {
    described = lateTools(next, offered, atOpen);
    opened.tools = toolsOf(described);
  };
  return opened;
}
