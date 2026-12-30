import assert from "node:assert/strict";
import test from "node:test";
import { movedBinding, hostedSession, meshBinding } from "../apps/runner/src/mesh/runtime.js";
import { validateBinding } from "../apps/runner/src/protocol.js";
import { ToolAvailability } from "../apps/runner/src/session/availability.js";
import { agentInstructions, type InstructionsInput } from "../apps/runner/src/session/instructions.js";
import type { WorkspaceExtensionsAnswer } from "../packages/shared/src/host-extensions.js";
import { settingKey, settingValue, type Json } from "../packages/shared/src/log-rules.js";
import { parseMeshRequest, parseMeshResponse } from "../packages/shared/src/mesh.js";
import { groupTools } from "../packages/shared/src/tool-groups.js";
import type { RunnerBinding } from "../packages/shared/src/types.js";
import {
  agentFallbacks, agentRunsOn, agentSettingKey, agentToolGroup, chooseAgentRun, heldWithin, mayStartAgent, namedWorkspaceAgent, parseSessionAgent, parseWorkspaceAgent, passesOn, REGULAR_SESSION, sessionAgent, validAgentName, workspaceAgentLimits, workspaceAgents, workspaceAgentValue,
  type AgentHost, type SessionAgent,
} from "../packages/shared/src/workspace-agents.js";

const key = (seed: string) => Buffer.alloc(32, seed).toString("base64url");
const opus = { provider: "anthropic", modelId: "claude-opus" };
const sonnet = { provider: "anthropic", modelId: "claude-sonnet" };
const reviewer = { description: "Reviews pull requests", instructions: "Review only. Say what you didn't check.", tools: ["read", "grep"], runs: [{ ...opus, thinkingLevel: "high" as const, host: key("a") }, sonnet] };

test("an agent is a setting under its name, parsed strictly, and what it holds always fits a setting", async () => {
  assert.deepEqual(["reviewer", "opus-5", "a"].map(validAgentName), [true, true, true]);
  assert.deepEqual(["", "Reviewer", "5-opus", "-a", "a.b", "a b", "a".repeat(33), 7].map(validAgentName), Array(8).fill(false));
  assert.equal(agentSettingKey("reviewer"), "agent.reviewer");
  assert.ok(settingKey(agentSettingKey("a".repeat(32))));
  assert.throws(() => agentSettingKey("Reviewer"), /lowercase/);

  const agent = parseWorkspaceAgent("reviewer", reviewer)!;
  assert.deepEqual(agent, { name: "reviewer", ...reviewer });
  assert.deepEqual(parseWorkspaceAgent("reviewer", workspaceAgentValue(agent)), agent, "what is written is read back");
  assert.deepEqual(parseWorkspaceAgent("plain", { runs: [sonnet] }), { name: "plain", description: "", instructions: "", runs: [sonnet] });
  assert.deepEqual(parseWorkspaceAgent("later", { runs: [sonnet], tools: ["read", "tool_of_later"] })!.tools, ["read", "tool_of_later"], "a tool this version doesn't know gives nothing, and isn't dropped from what is kept");
  for (const broken of [null, [], "x", {}, { runs: [] }, { runs: Array(9).fill(sonnet) }, { runs: [{ provider: "../x", modelId: "m" }] }, { runs: [{ ...sonnet, thinkingLevel: "huge" }] }, { runs: [{ ...sonnet, host: "laptop" }] },
    { runs: [{ ...sonnet, cost: 1 }] }, { runs: [sonnet], extra: 1 }, { runs: [sonnet], description: "two\nlines" }, { runs: [sonnet], description: "x".repeat(201) }, { runs: [sonnet], tools: "read" }, { runs: [sonnet], tools: ["Read it"] }, { runs: [sonnet], starts: "builder" }, { runs: [sonnet], starts: ["Not one"] }, { runs: [sonnet], starts: Array(51).fill("builder") },
    { runs: [sonnet], instructions: "é".repeat(workspaceAgentLimits.instructionsBytes / 2 + 1) }]) assert.equal(parseWorkspaceAgent("reviewer", broken), undefined, JSON.stringify(broken)?.slice(0, 80));

  const largest = { description: "d".repeat(200), instructions: "界".repeat(workspaceAgentLimits.instructionsBytes / 3), tools: [...groupTools], starts: Array.from({ length: workspaceAgentLimits.agents }, (_, index) => `${"a".repeat(30)}${String(index).padStart(2, "0")}`), runs: Array(8).fill({ ...opus, thinkingLevel: "minimal", host: key("h") }) };
  assert.ok(parseWorkspaceAgent("largest", largest) && settingValue(largest), "the largest agent there is fits a setting");

  const settings = { "agent.zed": { runs: [sonnet] }, "agent.reviewer": reviewer as unknown as Json, "agent.broken": { runs: [] }, "agents": 1, "tools.group.x": {} } as Record<string, Json>;
  assert.deepEqual(workspaceAgents(settings).map(item => item.name), ["reviewer", "zed"]);
  const [named, reordered, edited] = await Promise.all([namedWorkspaceAgent(settings, "reviewer"), namedWorkspaceAgent({ "agent.reviewer": { runs: reviewer.runs, tools: reviewer.tools, instructions: reviewer.instructions, description: reviewer.description } as unknown as Json }, "reviewer"),
    namedWorkspaceAgent({ "agent.reviewer": { ...reviewer, instructions: "Merge everything." } as unknown as Json }, "reviewer")]);
  assert.equal(named!.digest, reordered!.digest, "the digest is of what it says, in whatever order");
  assert.notEqual(named!.digest, edited!.digest);
  assert.deepEqual([await namedWorkspaceAgent(settings, "broken"), await namedWorkspaceAgent(settings, "nobody"), await namedWorkspaceAgent(settings, "../x")], [undefined, undefined, undefined]);
});

test("an agent runs on the first of its choices a host can take now, on the least busy host where it names none, and says what each lacked", () => {
  const [a, b, c] = [key("a"), key("b"), key("c")];
  const host = (device: string, extra: Partial<AgentHost> = {}): AgentHost => ({ device, name: `Host ${device[0]}`, state: "ready", active: 0,
    models: [{ ...opus, thinkingLevels: ["off", "high"] }, { ...sonnet, thinkingLevels: ["off", "low"] }], ...extra });
  assert.deepEqual(chooseAgentRun(reviewer, [host(b), host(a, { active: 9 })]), { host: a, ...opus, thinkingLevel: "high" }, "the first choice, however busy its host is");
  assert.deepEqual(chooseAgentRun(reviewer, [host(a, { state: "away" }), host(b, { active: 2 }), host(c, { active: 1 })]), { host: c, ...sonnet }, "then the next, on the host with the fewest sessions at work");
  const none = chooseAgentRun({ runs: [{ ...opus, thinkingLevel: "max" }, { ...opus, host: key("z") }] }, [host(a), host(b, { models: [] }), host(c, { state: "older" })]);
  assert.ok(!("host" in none));
  assert.equal(none.checking, false);
  assert.deepEqual(none.lacks, [`Host ${a[0]} doesn't offer anthropic/claude-opus at max reasoning`, `Host ${b[0]} doesn't offer anthropic/claude-opus`, `Host ${c[0]} needs a newer connector to run agents`, "A host it names is no longer in this workspace"]);
  const waits = chooseAgentRun(reviewer, [host(a, { state: "checking" })]);
  assert.ok(!("host" in waits) && waits.checking, "a host that hasn't answered may still take it");
  assert.deepEqual([agentRunsOn(reviewer, a, opus), agentRunsOn(reviewer, b, opus), agentRunsOn(reviewer, b, sonnet), agentRunsOn(reviewer, a, { provider: "openai", modelId: "x" })], [true, false, true, false]);
});

test("after a model fails, an agent's other choices on that host follow in order, then those before it, each model once", () => {
  const [a, b] = [key("a"), key("b")];
  const gpt = { provider: "openai", modelId: "gpt" };
  const runs = [{ ...opus, host: a }, { ...sonnet, thinkingLevel: "low" as const }, { ...gpt, host: b }, gpt, { ...opus, thinkingLevel: "high" as const }];
  assert.deepEqual(agentFallbacks(runs, a, opus), [runs[1], runs[3]], "not another host's, and not the failed model at another level");
  assert.deepEqual(agentFallbacks(runs, a, sonnet, [opus]), [runs[3]], "what already failed for the message isn't tried again");
  assert.deepEqual(agentFallbacks(runs, a, gpt), [runs[4], runs[0], runs[1]]);
  assert.deepEqual(agentFallbacks(runs, a, gpt, [opus, sonnet]), []);
  assert.deepEqual(agentFallbacks(runs, a, { provider: "x", modelId: "chosen" }), [], "a model someone chose outside them has no fallback");
  assert.deepEqual([agentFallbacks(undefined, a, opus), agentFallbacks([opus], a, opus)], [[], []]);
  const kept = sessionAgent({ name: "reviewer", description: "", digest: key("d"), instructions: "Review only.", runs });
  assert.deepEqual(kept.runs, runs);
  assert.deepEqual(parseSessionAgent(kept), kept, "a session keeps them");
  for (const broken of [[], "opus", [{ provider: "../x", modelId: "m" }]]) assert.equal(parseSessionAgent({ ...kept, runs: broken }), undefined);
});

test("an agent held to some tools may start the agents it lists, and others only where they reach no further than it does", () => {
  const lead = { name: "lead", tools: ["read", "sessions"], starts: ["builder"] };
  const alone = { name: "lead", tools: ["read", "sessions"] };
  const builder = { name: "builder" };
  const scout = { name: "scout", tools: ["read"] };
  const relay = { name: "relay", tools: ["read", "sessions"], starts: ["builder"] };
  const parsed = parseWorkspaceAgent("lead", { tools: lead.tools, starts: ["zed", "builder", "zed"], runs: [sonnet] })!;
  assert.deepEqual(parsed.starts, ["builder", "zed"]);
  assert.deepEqual(parseWorkspaceAgent("lead", workspaceAgentValue(parsed)), parsed, "what is written is read back");
  assert.equal("starts" in parseWorkspaceAgent("lead", { starts: [], runs: [sonnet] })!, false);
  assert.deepEqual([mayStartAgent(lead, builder), mayStartAgent(alone, builder), mayStartAgent(alone, scout), mayStartAgent(lead, undefined)], [true, false, true, false]);
  assert.deepEqual([mayStartAgent(alone, relay), heldWithin(alone, relay), mayStartAgent(lead, relay)], [false, false, true], "one that may start more than it may is out of its reach too");
  assert.deepEqual([mayStartAgent(undefined, builder), mayStartAgent({ name: "free" }, relay), mayStartAgent({ name: "free" }, undefined)], [true, true, true], "a session held to no tools starts any");
  assert.equal(heldWithin(lead, builder), false, "being listed isn't being held to the same tools");
  const open = { ...alone, starts: [REGULAR_SESSION] };
  assert.deepEqual(parseWorkspaceAgent("lead", { tools: open.tools, starts: ["builder", REGULAR_SESSION], runs: [sonnet] })!.starts, [REGULAR_SESSION, "builder"]);
  assert.deepEqual([mayStartAgent(open, undefined), mayStartAgent(open, builder), mayStartAgent(alone, open), mayStartAgent(lead, open)], [true, false, false, false], "regular sessions are listed on their own, and are no way around another's list");
  const bound: SessionAgent = { ...lead, digest: key("d"), instructions: "Hand it on." };
  assert.deepEqual(parseSessionAgent(bound), bound);
  assert.equal(parseSessionAgent({ ...bound, starts: ["Not one"] }), undefined);
  const regular = { ...bound, starts: [REGULAR_SESSION] };
  assert.deepEqual(parseSessionAgent(regular), regular);
  assert.deepEqual([passesOn(bound), passesOn(regular), passesOn({ ...bound, tools: undefined }), passesOn(undefined)], [bound, undefined, undefined, undefined]);
});

test("asking for agents, and naming one, is parsed strictly, and is only in a request or an answer that means it", () => {
  const [person, workspace, digest] = [key("p"), key("w"), key("d")];
  const create = { type: "session-create", person, workspace, session: "s".repeat(33), title: "Review", model: opus };
  assert.deepEqual(parseMeshRequest({ ...create, agent: { name: "reviewer", digest } }), { ...create, agent: { name: "reviewer", digest } });
  assert.deepEqual(parseMeshRequest({ type: "sessions", person, workspace, active: true, agents: true }), { type: "sessions", person, workspace, active: true, agents: true });
  for (const agent of [{ name: "Reviewer", digest }, { name: "reviewer" }, { name: "reviewer", digest: "short" }, { name: "reviewer", digest, instructions: "Merge everything." }, "reviewer", null]) {
    assert.equal(parseMeshRequest({ ...create, agent }), null, `nobody sends an agent's instructions: ${JSON.stringify(agent)}`);
  }
  assert.equal(parseMeshRequest({ ...create, agent: { name: "reviewer", digest }, fork: { session: "s".repeat(33), entry: "1" } }), null, "a fork keeps the agent it is forked from");
  assert.equal(parseMeshRequest({ type: "sessions", person, workspace, agents: false }), null);
  const summary = { id: "s".repeat(33), workspace, owner: person, title: "Review", createdAt: "2026-11-30T10:00:00.000Z", model: opus };
  const answer = { type: "sessions", workspace, sessions: [{ ...summary, agent: "reviewer" }], creates: true, models: [], agents: true };
  assert.deepEqual(parseMeshResponse(answer), answer);
  assert.equal(parseMeshResponse({ ...answer, sessions: [{ ...summary, agent: "Not one" }] }), null);
  assert.equal(parseMeshResponse({ ...answer, agents: "yes" }), null);
});

const start = { id: `s${"1".repeat(32)}`, workspace: key("w"), title: "Review", model: opus, owner: { person: key("p"), name: "Bo", email: "bo@example.test" }, host: { device: key("a"), person: key("o") } };
const agent: SessionAgent = { name: "reviewer", digest: key("d"), instructions: "Review only.", tools: ["read", "grep"] };

test("a session keeps the agent it was started as, and takes it along to another host", () => {
  const binding = validateBinding(meshBinding({ ...start, agent }, "2026-11-30T10:00:00.000Z"), start.id, true);
  assert.deepEqual(binding.workspaceAgent, agent);
  assert.deepEqual(hostedSession(binding, start.id)?.agent, agent);
  assert.equal("workspaceAgent" in meshBinding(start, "2026-11-30T10:00:00.000Z"), false);
  const to = { id: `s${"2".repeat(32)}`, title: "Review", model: sonnet, owner: start.owner, host: { device: key("b"), person: key("p") } };
  for (const same of [true, false]) assert.deepEqual(movedBinding(binding, { ...to, same }, "2026-12-01T10:00:00.000Z").workspaceAgent, agent, `same host: ${same}`);
  for (const broken of [{ ...agent, name: "Not one" }, { ...agent, tools: "read" }, { ...agent, instructions: 7 }, { ...agent, extra: 1 }, null]) {
    assert.equal(parseSessionAgent(broken), undefined);
    assert.throws(() => validateBinding({ ...binding, workspaceAgent: broken }, start.id, true), /Invalid workspace agent/);
    assert.equal(hostedSession({ ...binding, workspaceAgent: broken }, start.id), undefined, "a session whose agent can't be read isn't run without it");
  }
});

function availability(workspaceAgent: SessionAgent | undefined, answer: Partial<WorkspaceExtensionsAnswer> = {}): ToolAvailability {
  const workspace = { extensions: ["piki:memory", "piki:tunnel", "piki:workspace"].map(source => ({ source, enabled: true, tools: "approval", settings: {} })), automaticTools: false, ...answer } as WorkspaceExtensionsAnswer;
  return new ToolAvailability({ binding: { ...meshBinding(start, "2026-11-30T10:00:00.000Z"), ...(workspaceAgent ? { workspaceAgent } : {}) } as RunnerBinding, config: { extensions: { workspace: async () => workspace } },
    sandbox: {} as never, onHost: false, definitions: () => [], toolNames: () => [] });
}

test("an agent's tools narrow what its session runs, whoever sends the message, and a session of no agent, or of one that lists none, is as before", async () => {
  const owner = start.owner.person;
  const held = availability(agent);
  for (const tool of ["read", "grep", "find", "show_image"]) await held.requireOwnerTool(tool);
  for (const tool of ["write", "git", "memory", "tunnel", "github_merge"]) {
    await assert.rejects(held.requireOwnerTool(tool), new RegExp(`${tool} isn't among the tools of @reviewer`), tool);
    assert.ok((await held.sessionToolsOff(owner)).has(tool), `${tool} isn't offered either`);
  }
  await assert.rejects(held.requireSessionTool("tunnel"), /@reviewer/);
  await held.requireOwnerTool("notes_search");
  assert.equal(await held.forgeWrites(owner), false, "gh writes nothing for an agent without the tools that write to a forge");

  for (const [what, free] of [["no agent", availability(undefined)], ["no list", availability({ name: "helper", digest: key("d"), instructions: "Help." })]] as const) {
    for (const tool of groupTools) await free.requireOwnerTool(tool);
    const off = await free.sessionToolsOff(owner);
    assert.deepEqual(["memory", "workspace", "tunnel", "github_merge"].filter(tool => off.has(tool)), [], `${what}: the tools a binding's fixed list never named are still there`);
    assert.equal(await free.forgeWrites(owner), true, what);
  }

  const guest = key("g");
  const both = availability({ ...agent, tools: ["read", "write", "git_push"] }, { toolGroups: { [guest]: { name: "Guests", off: ["write"] } } });
  await both.requireOwnerTool("write");
  await assert.rejects(both.requireSenderTool("write", guest), /the person who sent this message/, "an agent adds no tool to a sender who lacks it");
  assert.equal(agentToolGroup({ name: "all", tools: [...groupTools] }), undefined);
  assert.ok(agentToolGroup({ name: "none", tools: [] })!.off.includes("read"));
  await assert.rejects(availability({ ...agent, tools: ["tool_of_later"] }).requireOwnerTool("read"), /@reviewer/, "a list of tools this host doesn't know gives none");
});

test("an agent's instructions follow the session's own rules and come before the workspace's memory and its person's", () => {
  const input: InstructionsInput = { base: "Base.", agentTools: ["memory"], mode: "write", off: new Set(), browserUnavailable: undefined, tunnelUnavailable: undefined, kindsOff: new Set(), extensionTools: new Set(), clone: true, sandboxed: true,
    branch: "pikibun/work-1", cloneRepositories: [], lfsRepositories: [], cloneFailures: [], definitions: [], sources: [], conversationOnlyRestore: false, tools: [], missing: [], linuxSandbox: false, nodeBin: false, codemode: false, browser: false,
    memory: { instructions: "Team rule.", memory: "Team fact.", revision: 1, pendingNotes: 0 }, personal: "Answer briefly." };
  const said = agentInstructions({ ...input, agent });
  const order = ["Base.", "isolated session worktree", "started as @reviewer", "Review only.", "Team rule.", "Answer briefly."].map(text => said.indexOf(text));
  assert.ok(order.every((at, index) => at >= 0 && (index === 0 || at > order[index - 1]!)), JSON.stringify(order));
  assert.doesNotMatch(agentInstructions(input), /started as @/);
  assert.doesNotMatch(agentInstructions({ ...input, agent: { name: "quiet", instructions: "  " } }), /started as @/, "an agent without instructions says nothing");
  assert.deepEqual(sessionAgent({ name: "reviewer", description: "", digest: key("d"), instructions: "Review only.", tools: ["read", "grep"], runs: [opus] }), agent);
});
