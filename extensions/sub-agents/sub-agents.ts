import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionFactory, ToolCallEvent, ToolResultEvent } from "@earendil-works/pi-coding-agent";

export const subAgentsFlags = Object.freeze({
  placement: "Conditions every sub-agent's host must meet, unless the agent sets them itself: key=value pairs separated by commas or new lines, such as "
    + "\"min_free_memory_gb=4, platform=linux\". Keys: gpu (true or false), gpu_vendor, gpu_memory_gb, min_cpus, min_memory_gb, min_free_memory_gb, "
    + "min_free_disk_gb, platform, arch, hosts, avoid (hosts never to choose) and models (lists separated by |)",
  models: "Model patterns for sub-agents that name no model, separated by commas: model ids, provider/model, or globs such as anthropic/*. "
    + "The host chosen is one that offers a match; the first pattern it matches runs the sub-agent. Empty runs them on the session's own model",
  balance: "Spread sub-agents that set no conditions: one stays on the session's own host while that has room for it, and otherwise goes to the host with clearly more free CPUs and memory for each session at work. Off, they all start on the session's own host",
  "max-sub-agents": "How many sub-agents one message may start. Empty sets no limit; 0 lets the agent start none",
  notify: "Have each sub-agent's outcome sent back to the session that started it once it finishes",
  delegate: "When the agent hands work to sub-agents: when-useful (independent parts that can run at once, or that need hardware or models this host lacks) or when-asked (only when the person asks)",
});

export const DEFAULT_MAX_SUB_AGENTS = Number.POSITIVE_INFINITY;

export type Delegate = "when-useful" | "when-asked";
export type Placement = Record<string, string | number | boolean | string[]>;

export interface SubAgentsSettings {
  placement: Placement;
  ignored: string[];
  models: string[];
  balance: boolean;
  maxSubAgents: number;
  notify: boolean;
  delegate: Delegate;
}

const numberKeys = new Set(["gpu_memory_gb", "min_cpus", "min_memory_gb", "min_free_memory_gb", "min_free_disk_gb"]);
const listKeys = new Set(["hosts", "avoid", "models"]);
const textKeys = new Set(["gpu_vendor", "platform", "arch"]);
const gpuVendors = new Set(["nvidia", "amd", "intel", "apple", "microsoft", "other"]);

function flagOn(setting: unknown, fallback: boolean): boolean {
  if (typeof setting === "string") {
    const value = setting.trim().toLowerCase();
    if (["false", "off", "no", "0"].includes(value)) return false;
    if (["true", "on", "yes", "1"].includes(value)) return true;
    return fallback;
  }
  return typeof setting === "boolean" ? setting : fallback;
}

function names(text: string, separator: RegExp): string[] {
  return [...new Set(text.split(separator).map(item => item.trim()).filter(item => item && item.length <= 200 && !/[\x00-\x1f\x7f]/.test(item)))];
}

export function parsePlacementSetting(setting: unknown): { placement: Placement; ignored: string[] } {
  const placement: Placement = {};
  const ignored: string[] = [];
  const text = typeof setting === "string" ? setting : "";
  for (const entry of text.split(/[,;\n]+/).map(item => item.trim()).filter(Boolean)) {
    const match = /^([a-z_-]+)\s*[=:]\s*(.+)$/i.exec(entry);
    const key = match?.[1]!.toLowerCase().replace(/-/g, "_");
    const value = match?.[2]!.trim() ?? "";
    if (!match || !key) { ignored.push(entry); continue; }
    if (key === "gpu" && /^(true|yes|on|1|false|no|off|0)$/i.test(value)) placement.gpu = /^(true|yes|on|1)$/i.test(value);
    else if (numberKeys.has(key) && /^\d+(\.\d+)?$/.test(value) && (key !== "min_cpus" || (Number.isInteger(Number(value)) && Number(value) >= 1))) placement[key] = Number(value);
    else if (listKeys.has(key) && names(value, /\|/).length) placement[key] = names(value, /\|/).slice(0, key === "models" ? 20 : 50);
    else if (key === "gpu_vendor" && gpuVendors.has(value.toLowerCase())) placement[key] = value.toLowerCase();
    else if (textKeys.has(key) && key !== "gpu_vendor" && /^[A-Za-z0-9._-]{1,40}$/.test(value)) placement[key] = value;
    else ignored.push(entry);
  }
  if (placement.gpu === false) {
    for (const key of ["gpu_vendor", "gpu_memory_gb"]) if (key in placement) { delete placement[key]; ignored.push(key); }
  }
  return { placement, ignored };
}

export function maxSubAgents(setting: unknown): number {
  const text = typeof setting === "number" ? String(setting) : typeof setting === "string" ? setting.trim() : "";
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) return DEFAULT_MAX_SUB_AGENTS;
  return Number(text);
}

function howManyLine(settings: SubAgentsSettings): string[] {
  return Number.isFinite(settings.maxSubAgents)
    ? [`- How many: at most ${settings.maxSubAgents} sub-agent${settings.maxSubAgents === 1 ? "" : "s"} per message.`]
    : [];
}

export function readSettings(flag: (name: string) => unknown): SubAgentsSettings {
  const { placement, ignored } = parsePlacementSetting(flag("placement"));
  const delegate = typeof flag("delegate") === "string" && String(flag("delegate")).trim().toLowerCase() === "when-asked" ? "when-asked" : "when-useful";
  return { placement, ignored, models: names(typeof flag("models") === "string" ? String(flag("models")) : "", /[,|\n]+/).slice(0, 20),
    balance: flagOn(flag("balance"), true), maxSubAgents: maxSubAgents(flag("max-sub-agents")), notify: flagOn(flag("notify"), true), delegate };
}

export function placementText(placement: Placement): string {
  return Object.entries(placement).map(([key, value]) => `${key}=${Array.isArray(value) ? value.join("|") : String(value)}`).join(", ");
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export class SubAgentsState {
  started = 0;
  modelsRefused = false;
  readonly #pending = new Set<string>();

  newMessage(): void {
    this.started = 0;
    this.#pending.clear();
  }

  prepare(input: Record<string, unknown>, settings: SubAgentsSettings, callId = ""): { block?: string } {
    if (input.action !== "create") return {};
    if (settings.maxSubAgents === 0) return { block: "This workspace's sub-agents setting (max-sub-agents 0) lets no message start sub-agents: do the work in this session." };
    if (this.started + this.#pending.size >= settings.maxSubAgents) {
      return { block: `This message already started ${this.started} sub-agents${this.#pending.size ? ` and is starting ${this.#pending.size} more` : ""}, the most the workspace's max-sub-agents allows. `
        + "Collect their results (sessions wait or read), then do the rest in this session or in a later message." };
    }
    if (input.host_environment !== true) {
      const given = record(input.placement) ? { ...input.placement } : undefined;
      const namesModel = [input.model, input.agent].some(value => typeof value === "string" && value !== "");
      const defaults: Placement = { ...settings.placement };
      if (namesModel || this.modelsRefused || (given && "models" in given)) delete defaults.models;
      const merged: Record<string, unknown> = { ...defaults, ...given };
      if (Array.isArray(defaults.avoid) && given && Array.isArray(given.avoid)) merged.avoid = [...new Set([...defaults.avoid as unknown[], ...given.avoid as unknown[]])].slice(0, 50);
      if (!namesModel && !this.modelsRefused && !("models" in merged) && settings.models.length) merged.models = [...settings.models];
      if (given || Object.keys(merged).length || settings.balance) input.placement = merged;
    }
    if (settings.notify && typeof input.message === "string" && input.notify === undefined) input.notify = true;
    this.#pending.add(callId);
    return {};
  }

  observe(call: { toolName: string; toolCallId?: string; input: Record<string, unknown>; content: readonly { type: string; text?: string }[]; isError: boolean },
    settings: SubAgentsSettings): string | undefined {
    if (call.toolName !== "sessions" || call.input.action !== "create") return undefined;
    this.#pending.delete(call.toolCallId ?? "");
    const text = call.content.map(item => item.type === "text" ? item.text ?? "" : "").join("\n");
    if (call.isError) {
      if (/runs the sessions agents start on their parent's model/.test(text) && !this.modelsRefused) {
        this.modelsRefused = true;
        return "[sub-agents] This workspace runs sub-agents on this session's own model, so models are left out of placement from now on: call create again.";
      }
      if (/No host qualifies for placement|No host reports/.test(text)) {
        const defaults = placementText(settings.placement);
        return `[sub-agents] No host met this sub-agent's conditions${defaults ? ` (the workspace adds ${defaults} to every sub-agent)` : ""}. `
          + "Relax the conditions you set (sessions list shows each host's hardware and active sessions), name a host in placement hosts, do the work in this session, or tell the person what it needs."
          + (/without a sandbox/.test(text) ? " Conditions never place a sandboxed session's sub-agent on a host that runs sessions without a sandbox: name such a host in placement hosts "
            + "only where the message you work on asks for one." : "");
      }
      return undefined;
    }
    this.started++;
    let result: Record<string, unknown> = {};
    const first = call.content.find(item => item.type === "text")?.text ?? "";
    try { const parsed: unknown = JSON.parse(first); if (record(parsed)) result = parsed; } catch { }
    const session = record(result.session) ? result.session : {};
    const placement = record(result.placement) ? result.placement : undefined;
    const host = placement && record(placement.host) ? placement.host : undefined;
    const message = record(result.message) ? result.message : undefined;
    const agent = record(result.agent) && result.agent.inherited !== true ? String(result.agent.name ?? "") : "";
    const where = host && agent ? ` as @${agent} on host ${String(host.name ?? host.id)}, by the agent's own choices` : host ? ` on host ${String(host.name ?? host.id)}${typeof placement!.reason === "string" ? ` (${placement!.reason})` : ""}` : "";
    const left = settings.maxSubAgents - this.started;
    const collect = message
      ? (call.input.notify === true ? `It reports back when it finishes; meanwhile carry on, and before you answer, collect its result with sessions wait {session: "${String(session.id ?? "")}", message_id: "${String(message.id ?? "")}"}.`
        : `Collect its result with sessions wait {session: "${String(session.id ?? "")}", message_id: "${String(message.id ?? "")}"} before you answer.`)
      : "It has no task yet: send it one with sessions send.";
    return `[sub-agents] Sub-agent ${String(session.id ?? "")} started${where}. ${collect}`
      + (!Number.isFinite(left) ? "" : left > 0 ? ` ${left} more may start in this message.` : " No more may start in this message.");
  }
}

export function subAgentsPrompt(settings: SubAgentsSettings, state: Pick<SubAgentsState, "modelsRefused">): string {
  if (settings.maxSubAgents === 0) return "## Sub-agents\n\nThis workspace lets no message start sub-agent sessions: do the work in this session.";
  const defaults = placementText(state.modelsRefused ? Object.fromEntries(Object.entries(settings.placement).filter(([key]) => key !== "models")) : settings.placement);
  const models = !state.modelsRefused && settings.models.length ? settings.models.join(", ") : "";
  const lines = [
    "## Sub-agents",
    "",
    "With the sessions tool you can hand sub-tasks to sub-agents: new sessions you start with sessions create {title, message, agent?, placement?, model?, thinking?}, each on the host that suits its task. "
      + "Without the sessions tool (the workspace adds it as Other sessions), none of this applies.",
    whenLine(settings),
    "- Where: before the first create, read the hosts sessions list shows. A host's description says what it is for: where one fits the task, name that host in placement hosts (its id); where one says to keep off, put its id in placement avoid. Nothing else reads descriptions. "
      + (settings.balance ? "Otherwise leave it to this session's host: a sub-agent stays here while there is room, and goes to a host with clearly more free CPUs and memory for each session at work once there isn't. "
        : "A sub-agent with no placement conditions otherwise starts on this session's host. ")
      + "Another host has none of the files here outside the repositories, and runs the sub-agent in its sandbox: name this session's host in hosts for work that needs what is on it. "
      + "Conditions narrow the choice to the hosts you may start sessions on that offer the sub-agent's model and meet every one, and the one with the most room is chosen the same way: "
      + `{gpu: true} for rendering, ML or CUDA work, min_cpus and min_memory_gb for heavy builds, min_free_disk_gb for large data, platform and arch for platform-specific work${state.modelsRefused ? "" : ", models for the models a task may run on (a strong one for hard work, a fast one for simple work; any match qualifies, so name one alone to insist on it)"}. `
      + "sessions list shows each host's hardware as it reports it, and its active sessions; a host that doesn't report what a condition asks about doesn't qualify. The result names the host chosen and why, and a refusal says what each host lacks.",
    ...(state.modelsRefused ? [] : ["- As whom: agent names one of the workspace's agents (sessions list shows them under agents, create false where this session may not start one). It brings its own instructions, tools, model and hosts, so leave out model, thinking and placement models. "
      + "A session started as an agent held to some tools starts others as that same agent unless it names one, or sessions list says withoutAgent regular: then one it starts without agent is a regular session, on the model you pick. To hand on work it can't do itself, it starts one of those, or names an agent it may start."]),
    ...(defaults || models ? [`- This workspace's defaults, added to each create that leaves them out (yours win${settings.placement.avoid ? ", but hosts to avoid add up" : ""}): ${[
      defaults ? `conditions ${defaults}` : "", models ? `models ${models} for sub-agents that name no model` : "",
    ].filter(Boolean).join("; ")}.`] : []),
    ...howManyLine(settings),
    "- Each sub-agent starts knowing nothing of this conversation: its message carries the whole task: the goal, the repository and branch to work on, the files concerned, the constraints, what to report back and when it is done. Have each work on a branch of its own where several change one repository.",
    settings.notify
      ? "- Collecting: each reports back to this session when it finishes (notify). Carry on with your own part meanwhile; before you answer, collect every result with sessions wait {session, message_id} (or read), check it, and bring the results together. Stop sub-agents no longer needed."
      : "- Collecting: wait for each with sessions wait {session, message_id}, or read it, before you answer; check each result and bring them together. Stop sub-agents no longer needed.",
  ];
  return lines.join("\n");
}

function whenLine(settings: SubAgentsSettings): string {
  return settings.delegate === "when-asked"
    ? "- When: only when the person asks for work to be split up or run elsewhere."
    : "- When: split work into sub-agents where its parts are independent and can run at once (a module each, a test matrix, research on several questions), or where a part needs hardware or a model this session's host lacks (a GPU, more memory or CPUs, another platform, a stronger or cheaper model). Keep small or tightly coupled work in this session, and involve sub-agents only where the person would expect it.";
}

export const SUB_AGENTS_SKILL = "sub-agents";
export const SUB_AGENTS_SKILL_DESCRIPTION = "How this workspace hands sub-tasks to sub-agents, sessions started with the sessions tool: when to split work, where each one runs "
  + "(placement, models and the workspace's defaults), what its message must hold, and how to collect results. Read it before you call sessions create.";

type PromptState = Parameters<typeof subAgentsPrompt>[1];

export function subAgentsSkill(settings: SubAgentsSettings, state: PromptState): string {
  const body = subAgentsPrompt(settings, state).replace(/^## Sub-agents\n/, "# Sub-agents\n");
  return `---\nname: ${SUB_AGENTS_SKILL}\ndescription: ${JSON.stringify(SUB_AGENTS_SKILL_DESCRIPTION)}\n---\n\n${body}\n`;
}

export function subAgentsRule(settings: SubAgentsSettings, state: PromptState): string {
  if (settings.maxSubAgents === 0) return subAgentsPrompt(settings, state);
  return [
    "## Sub-agents",
    "",
    "With the sessions tool you can hand sub-tasks to sub-agents: new sessions you start with sessions create. "
      + "Without the sessions tool (the workspace adds it as Other sessions), none of this applies.",
    whenLine(settings),
    ...howManyLine(settings),
    `- How: before you call sessions create, read the ${SUB_AGENTS_SKILL} skill (listed with the skills) for where each one runs, what its message must hold `
      + "and how to collect the results.",
  ].join("\n");
}

function skillListed(event: unknown, name: string): boolean {
  const skills = (event as { systemPromptOptions?: { skills?: unknown } } | undefined)?.systemPromptOptions?.skills;
  return Array.isArray(skills) && skills.some(item => (item as { name?: unknown } | null)?.name === name);
}

class SkillFolder {
  #directory: string | undefined;

  write(name: string, content: string): string {
    this.#directory ??= mkdtempSync(join(tmpdir(), "pi-sub-agents-"));
    const folder = join(this.#directory, name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), content);
    return folder;
  }

  remove(): void {
    if (this.#directory) rmSync(this.#directory, { recursive: true, force: true });
    this.#directory = undefined;
  }
}

export const subAgentsExtension: ExtensionFactory = pi => {
  pi.registerFlag("placement", { type: "string", default: "", description: subAgentsFlags.placement });
  pi.registerFlag("models", { type: "string", default: "", description: subAgentsFlags.models });
  pi.registerFlag("balance", { type: "boolean", default: true, description: subAgentsFlags.balance });
  pi.registerFlag("max-sub-agents", { type: "string", default: "", description: subAgentsFlags["max-sub-agents"] });
  pi.registerFlag("notify", { type: "boolean", default: true, description: subAgentsFlags.notify });
  pi.registerFlag("delegate", { type: "string", default: "when-useful", description: subAgentsFlags.delegate });
  const settings = () => readSettings(name => pi.getFlag(name));
  const state = new SubAgentsState();

  const skill = new SkillFolder();

  pi.on("resources_discover", () => {
    const current = settings();
    if (current.maxSubAgents === 0) return undefined;
    try { return { skillPaths: [skill.write(SUB_AGENTS_SKILL, subAgentsSkill(current, state))] }; }
    catch { return undefined; }
  });

  pi.on("session_shutdown", () => { skill.remove(); });

  pi.on("before_agent_start", event => {
    state.newMessage();
    const current = settings();
    return { systemPrompt: `${event.systemPrompt}\n\n${skillListed(event, SUB_AGENTS_SKILL) ? subAgentsRule(current, state) : subAgentsPrompt(current, state)}` };
  });

  pi.on("tool_call", (event: ToolCallEvent) => {
    if (event.toolName !== "sessions" || !record(event.input)) return undefined;
    const { block } = state.prepare(event.input as Record<string, unknown>, settings(), event.toolCallId);
    return block ? { block: true, reason: block } : undefined;
  });

  pi.on("tool_result", (event: ToolResultEvent) => {
    const note = state.observe({ toolName: event.toolName, toolCallId: event.toolCallId, input: (event.input ?? {}) as Record<string, unknown>, content: event.content ?? [],
      isError: event.isError === true }, settings());
    if (!note) return undefined;
    return { content: [...(event.content ?? []), { type: "text" as const, text: note }] };
  });
};
