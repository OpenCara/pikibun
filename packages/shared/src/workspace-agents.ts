import { sha256 } from "./crypto.js";
import { canonicalJson } from "./identity.js";
import type { Json } from "./log-rules.js";
import { DEVICE_KEY } from "./mesh-log.js";
import { toolsOff, type MemberToolGroup } from "./tool-groups.js";
import { canonicalToolNames, thinkingLevels, type ThinkingLevel } from "./types.js";

export const AGENT_SETTING = "agent.";
export const workspaceAgentLimits = Object.freeze({ agents: 50, name: 32, description: 200, instructionsBytes: 12 * 1024, runs: 8, tools: 100 });
export const REGULAR_SESSION = "*";
export const workspaceAgentNameRule = `1 to ${workspaceAgentLimits.name} lowercase letters, digits and dashes, starting with a letter`;

const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const TOOL = /^[a-z][a-z0-9_]{0,63}$/;
const PROVIDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MODEL = /^[^\x00-\x1f\x7f]{1,200}$/;
const LINE = /^[^\x00-\x1f\x7f]*$/;
const DIGEST = /^[A-Za-z0-9_-]{43}$/;
const encoder = new TextEncoder();

export interface WorkspaceAgentRun {
  provider: string;
  modelId: string;
  thinkingLevel?: ThinkingLevel;
  host?: string;
}

export interface WorkspaceAgent {
  name: string;
  description: string;
  instructions: string;
  tools?: string[];
  starts?: string[];
  runs: WorkspaceAgentRun[];
}

export interface NamedAgent {
  name: string;
  digest: string;
}

export const agentSessionRefusal = (name: string, version: boolean): string => (version
  ? `This host has a session with that ID already, started as another version of @${name}: it isn't given a task as this one`
  : `This host has a session with that ID already, which wasn't started as @${name}: it isn't given a task as one`);

export interface SessionAgent extends NamedAgent {
  instructions: string;
  tools?: string[];
  starts?: string[];
  runs?: WorkspaceAgentRun[];
}

export interface ListedWorkspaceAgent extends WorkspaceAgent {
  digest: string;
}

export interface WorkspaceAgentList {
  agents: ListedWorkspaceAgent[];
  admin: boolean;
}

export const validAgentName = (value: unknown): value is string => typeof value === "string" && NAME.test(value);

export function agentSettingKey(name: string): string {
  if (!validAgentName(name)) throw new Error(`An agent's name is ${workspaceAgentNameRule}`);
  return `${AGENT_SETTING}${name}`;
}

const only = (value: object, known: readonly string[]): boolean => Object.keys(value).every(key => known.includes(key));
const bytes = (text: string): number => encoder.encode(text).length;

function parseRun(value: unknown): WorkspaceAgentRun | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (!only(input, ["provider", "modelId", "thinkingLevel", "host"]) || typeof input.provider !== "string" || !PROVIDER.test(input.provider) || typeof input.modelId !== "string" || !MODEL.test(input.modelId)
    || (input.thinkingLevel !== undefined && !(thinkingLevels as readonly unknown[]).includes(input.thinkingLevel))
    || (input.host !== undefined && (typeof input.host !== "string" || !DEVICE_KEY.test(input.host)))) return undefined;
  return { provider: input.provider, modelId: input.modelId, ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel as ThinkingLevel } : {}),
    ...(typeof input.host === "string" ? { host: input.host } : {}) };
}

function parseRuns(value: unknown): WorkspaceAgentRun[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > workspaceAgentLimits.runs) return undefined;
  const runs = value.map(parseRun);
  return runs.some(run => !run) ? undefined : runs as WorkspaceAgentRun[];
}

function parseTools(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > workspaceAgentLimits.tools || value.some(tool => typeof tool !== "string" || !TOOL.test(tool))) return undefined;
  return canonicalToolNames(value as string[]);
}

function parseStarts(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > workspaceAgentLimits.agents || !value.every(name => name === REGULAR_SESSION || validAgentName(name))) return undefined;
  return [...new Set(value)].sort();
}

export function parseWorkspaceAgent(name: string, value: unknown): WorkspaceAgent | undefined {
  if (!validAgentName(name) || !value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (!only(input, ["description", "instructions", "tools", "starts", "runs"])) return undefined;
  const { description = "", instructions = "" } = input;
  if (typeof description !== "string" || description.length > workspaceAgentLimits.description || !LINE.test(description)
    || typeof instructions !== "string" || instructions.includes("\0") || bytes(instructions) > workspaceAgentLimits.instructionsBytes) return undefined;
  const tools = input.tools === undefined ? undefined : parseTools(input.tools);
  if (input.tools !== undefined && !tools) return undefined;
  const starts = input.starts === undefined ? undefined : parseStarts(input.starts);
  if (input.starts !== undefined && !starts) return undefined;
  const runs = parseRuns(input.runs);
  if (!runs) return undefined;
  return { name, description, instructions, ...(tools ? { tools } : {}), ...(starts?.length ? { starts } : {}), runs };
}

export function workspaceAgentValue(agent: Omit<WorkspaceAgent, "name">): Json {
  return {
    ...(agent.description ? { description: agent.description } : {}), ...(agent.instructions ? { instructions: agent.instructions } : {}), ...(agent.tools ? { tools: [...agent.tools] } : {}),
    ...(agent.starts?.length ? { starts: [...agent.starts] } : {}),
    runs: agent.runs.map(run => ({ provider: run.provider, modelId: run.modelId, ...(run.thinkingLevel ? { thinkingLevel: run.thinkingLevel } : {}), ...(run.host ? { host: run.host } : {}) })),
  };
}

export function workspaceAgentChange(name: string, change: Readonly<Record<string, unknown>>): Json {
  const { description, instructions, tools, starts, runs } = change;
  if (typeof instructions === "string" && bytes(instructions) > workspaceAgentLimits.instructionsBytes) throw new Error(`An agent's instructions are at most ${workspaceAgentLimits.instructionsBytes / 1024} KiB.`);
  if (!Array.isArray(runs) || !runs.length || runs.length > workspaceAgentLimits.runs) throw new Error(`An agent runs on 1 to ${workspaceAgentLimits.runs} choices of a model, in order.`);
  const agent = parseWorkspaceAgent(name, { ...(description === undefined ? {} : { description }), ...(instructions === undefined ? {} : { instructions }), ...(tools === undefined || tools === null ? {} : { tools }),
    ...(starts === undefined || starts === null ? {} : { starts }), runs });
  if (!agent) throw new Error(`An agent has a description of one line, at most ${workspaceAgentLimits.description} characters, its instructions, the tools it is held to where it is held to some, the names of the agents it may start (${REGULAR_SESSION} for regular sessions), and its choices of a model, each with a reasoning level and a host where one is wanted.`);
  return workspaceAgentValue(agent);
}

export function workspaceAgents(settings: Readonly<Record<string, Json>>): WorkspaceAgent[] {
  return Object.entries(settings).flatMap(([key, value]) => (key.startsWith(AGENT_SETTING) ? parseWorkspaceAgent(key.slice(AGENT_SETTING.length), value) ?? [] : []))
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

export const workspaceAgentDigest = (value: Json): Promise<string> => sha256(`pikibun workspace agent v1\n${canonicalJson(value)}`);

export async function namedWorkspaceAgent(settings: Readonly<Record<string, Json>>, name: string): Promise<ListedWorkspaceAgent | undefined> {
  const value = validAgentName(name) ? settings[agentSettingKey(name)] : undefined;
  const agent = value === undefined ? undefined : parseWorkspaceAgent(name, value);
  return agent ? { ...agent, digest: await workspaceAgentDigest(value!) } : undefined;
}

export function parseNamedAgent(value: unknown): NamedAgent | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  return only(input, ["name", "digest"]) && validAgentName(input.name) && typeof input.digest === "string" && DIGEST.test(input.digest) ? { name: input.name, digest: input.digest } : undefined;
}

export function parseSessionAgent(value: unknown): SessionAgent | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { instructions, tools: listed, starts: startable, runs: choices, ...named } = value as Record<string, unknown>;
  const agent = parseNamedAgent(named);
  const tools = listed === undefined ? undefined : parseTools(listed);
  const starts = startable === undefined ? undefined : parseStarts(startable);
  if (startable !== undefined && !starts) return undefined;
  const runs = choices === undefined ? undefined : parseRuns(choices);
  if (choices !== undefined && !runs) return undefined;
  if (!agent || typeof instructions !== "string" || instructions.includes("\0") || bytes(instructions) > workspaceAgentLimits.instructionsBytes || (listed !== undefined && !tools)) return undefined;
  return { ...agent, instructions, ...(tools ? { tools } : {}), ...(starts?.length ? { starts } : {}), ...(runs ? { runs } : {}) };
}

export const sessionAgent = (agent: ListedWorkspaceAgent): SessionAgent =>
  ({ name: agent.name, digest: agent.digest, instructions: agent.instructions, ...(agent.tools ? { tools: [...agent.tools] } : {}),
    ...(agent.starts?.length ? { starts: [...agent.starts] } : {}), ...(agent.runs.length > 1 ? { runs: agent.runs.map(run => ({ ...run })) } : {}) });

export function agentToolGroup(agent: Pick<SessionAgent, "name" | "tools"> | undefined): MemberToolGroup | undefined {
  const off = agent?.tools ? toolsOff(agent.tools) : [];
  return off.length ? { name: `@${agent!.name}`, off } : undefined;
}

type Reach = Pick<SessionAgent, "name" | "tools" | "starts">;

export function heldWithin(agent: Reach | undefined, other: Reach | undefined): boolean {
  const off = agentToolGroup(agent)?.off;
  if (!off) return true;
  const theirs = agentToolGroup(other)?.off ?? [];
  return off.every(tool => theirs.includes(tool)) && (other?.starts ?? []).every(name => agent?.starts?.includes(name));
}

export const handsOn = (agent: SessionAgent | undefined): SessionAgent | undefined => (agentToolGroup(agent) ? agent : undefined);

export const mayStartAgent = (agent: Reach | undefined, other: Reach | undefined): boolean =>
  agent?.starts?.includes(other?.name ?? REGULAR_SESSION) === true || heldWithin(agent, other);

export const passesOn = (agent: SessionAgent | undefined): SessionAgent | undefined => (mayStartAgent(agent, undefined) ? undefined : handsOn(agent));

export const handOnRefusal = (agent: Pick<SessionAgent, "name">, what: string): string =>
  `This session was started as @${agent.name}, which is held to some tools, so ${what}. Do it in this session with the tools it has, or ask a person to.`;

export function agentInstructionsText(agent: Pick<SessionAgent, "name" | "instructions">): string {
  return `This session was started as @${agent.name}, one of this workspace's agents. The workspace's owners and admins wrote these instructions for it. `
    + `Follow them where they don't conflict with the rules this session runs by, which come first:\n\n${agent.instructions.trim()}`;
}

export const agentRunsOn = (agent: Pick<WorkspaceAgent, "runs">, device: string, model: { provider: string; modelId: string }): boolean =>
  agent.runs.some(run => run.provider === model.provider && run.modelId === model.modelId && (run.host === undefined || run.host === device));

type AgentModel = Pick<WorkspaceAgentRun, "provider" | "modelId">;

export function agentFallbacks(runs: readonly WorkspaceAgentRun[] | undefined, device: string | undefined, failed: AgentModel, tried: readonly AgentModel[] = []): WorkspaceAgentRun[] {
  const same = (left: AgentModel, right: AgentModel) => left.provider === right.provider && left.modelId === right.modelId;
  const here = (runs ?? []).filter(run => run.host === undefined || run.host === device);
  const at = here.findIndex(run => same(run, failed));
  return at < 0 ? [] : [...here.slice(at + 1), ...here.slice(0, at)].filter(run => !same(run, failed) && !tried.some(model => same(run, model)));
}

export interface AgentHost {
  device: string;
  name: string;
  state: "ready" | "checking" | "away" | "refuses" | "older";
  models: readonly { provider: string; modelId: string; thinkingLevels?: readonly ThinkingLevel[] }[];
  active: number;
  lacks?: string;
}

export type AgentChoice =
  | { host: string; provider: string; modelId: string; thinkingLevel?: ThinkingLevel }
  | { checking: boolean; lacks: string[] };

const stateLacks: Record<Exclude<AgentHost["state"], "ready">, string> = {
  checking: "hasn't answered yet", away: "isn't reached", refuses: "takes no session of yours in this workspace", older: "needs a newer connector to run agents",
};

function runLacks(run: WorkspaceAgentRun, host: AgentHost): string | undefined {
  if (host.state !== "ready") return stateLacks[host.state];
  if (host.lacks) return host.lacks;
  const model = host.models.find(item => item.provider === run.provider && item.modelId === run.modelId);
  if (!model) return `doesn't offer ${run.provider}/${run.modelId}`;
  return run.thinkingLevel && !(model.thinkingLevels ?? ["off"]).includes(run.thinkingLevel) ? `doesn't offer ${run.provider}/${run.modelId} at ${run.thinkingLevel} reasoning` : undefined;
}

export function chooseAgentRun(agent: Pick<WorkspaceAgent, "runs">, hosts: readonly AgentHost[]): AgentChoice {
  const lacks: string[] = [];
  let checking = false;
  for (const run of agent.runs) {
    const named = run.host === undefined ? hosts : hosts.filter(host => host.device === run.host);
    const judged = named.map(host => ({ host, lacks: runLacks(run, host) }));
    const chosen = judged.filter(item => item.lacks === undefined).sort((left, right) => left.host.active - right.host.active)[0];
    if (chosen) return { host: chosen.host.device, provider: run.provider, modelId: run.modelId, ...(run.thinkingLevel ? { thinkingLevel: run.thinkingLevel } : {}) };
    if (judged.some(item => item.host.state === "checking")) checking = true;
    if (run.host !== undefined && !named.length) lacks.push("A host it names is no longer in this workspace");
    for (const item of judged) lacks.push(`${item.host.name} ${item.lacks!}`);
  }
  return { checking, lacks: [...new Set(lacks)] };
}
