import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AllowedLedger, allowedLimits, type Allowance } from "../apps/runner/src/mesh/allowed.js";
import { recordingUnattended, SessionsBetween, UnattendedRuns, type BetweenHost } from "../apps/runner/src/mesh/between.js";
import { ANSWER_LIMIT, askHost, MeshControl } from "../apps/runner/src/mesh/control.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { RunnerError } from "../apps/runner/src/protocol.js";
import type { HostFacet } from "../apps/runner/src/mesh/host-settings.js";
import { admission, type HostedSession, type SessionRuntime } from "../apps/runner/src/mesh/runtime.js";
import { allowedLine, keptLine, meshMain } from "../apps/runner/src/mesh-cli.js";
import { agentActivityLine, parseAgentActivities, parseAgentRecord } from "../packages/shared/src/mesh-agent-activity.js";
import { crossSessionLimits, placementRefusals, type PlacementHostSummary, type SessionsToolRequest, type SessionsToolResult } from "../packages/shared/src/cross-session.js";
import { describedHardware, type HostHardware } from "../packages/shared/src/hardware.js";
import { defaultHostConfig, type HostConfig } from "../packages/shared/src/host-config.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { permissions, type SessionActivity, type SessionView } from "../packages/shared/src/types.js";
import type { ListedWorkspaceAgent, NamedAgent } from "../packages/shared/src/workspace-agents.js";
import { SubAgentsState, readSettings } from "../extensions/sub-agents/sub-agents.ts";

const PERSON = "p".repeat(43);
const DEVICE = "h".repeat(43);
const PEER = "q".repeat(43);
const WORKSPACE = "w".repeat(43);
const OTHER = "o".repeat(43);
const COLLABORATOR = "c".repeat(43);
const NOWHERE = "n".repeat(43);
const faux = { provider: "faux", modelId: "faux-1" };

interface Stand {
  between: SessionsBetween;
  host: BetweenHost;
  directory: string;
  submitted: { session: string; requestId: string }[];
  started: { regular?: true; agent?: NamedAgent; model?: { provider: string; modelId: string }; sandboxed?: true; onHost?: "asked" | "inherited"; fromWorkspace?: string }[];
  origins: { id: string; workspace: string; title?: string }[];
  reaches: { workspace: string; action: string; fromWorkspace: string; fromSession: string; fromTitle: string; session?: string }[];
  sessions: Map<string, HostedSession>;
  again(): Promise<Stand>;
}

const hosted = (id: string, workspace = WORKSPACE): HostedSession => ({ id, workspace, owner: PERSON, title: id, createdAt: new Date(0).toISOString(), model: faux });

async function stand(t: TestContext, options: { sandboxed: Record<string, boolean | undefined>; sandboxes?: boolean; submit?: () => never; directory?: string; childModels?: Record<string, boolean>;
  across?: BetweenHost["across"]; hardware?: { hardware: HostHardware; gpu: boolean }; activity?: Record<string, SessionActivity>; agents?: ListedWorkspaceAgent[]; now?: () => number }): Promise<Stand> {
  const directory = options.directory ?? await mkdtemp(join(tmpdir(), "mesh-between-"));
  if (!options.directory) t.after(() => rm(directory, { recursive: true, force: true }));
  const sessions = new Map(["sorigin", "starget"].map(id => [id, hosted(id)]));
  const parents = new Map<string, string>();
  const archived = new Set<string>();
  const submitted: Stand["submitted"] = [];
  const started: Stand["started"] = [];
  const reaches: Stand["reaches"] = [];
  const origins: Stand["origins"] = [];
  let made = 0;
  const view = { busy: false, entries: [], conversations: [] } as unknown as SessionView;
  const host = recordingUnattended({
    device: DEVICE,
    now: options.now ?? (() => Date.now()),
    listed: async workspace => [...sessions.values()].filter(session => session.workspace === workspace),
    all: async () => [...sessions.values()],
    workspaces: async person => [{ id: WORKSPACE, name: "Team" }, ...(person === PERSON ? [{ id: OTHER, name: "Other" }] : [])],
    reads: async person => [{ id: WORKSPACE, name: "Team" }, ...(person === PERSON ? [{ id: OTHER, name: "Other" }, { id: "r".repeat(43), name: "Read only" }] : [])],
    session: async id => sessions.get(id),
    workspace: async session => session.workspace,
    permissions: async (person, session) => (session.workspace === NOWHERE ? [] : session.id === "sviewed" ? ["read" as const]
      : person === PERSON || session.workspace === WORKSPACE ? [...permissions] : []),
    kept: async session => ({ title: session.title, archived: archived.has(session.id), ...(parents.has(session.id) ? { parent: parents.get(session.id)! } : {}),
      ...(options.activity?.[session.id] ? { activity: options.activity[session.id] } : {}) }),
    view: async () => view,
    submit: async (session, _person, _mode, input) => {
      options.submit?.();
      submitted.push({ session: session.id, requestId: input.requestId });
      return { submissionId: `sub-${submitted.length}`, conversationId: "c", status: "accepted" };
    },
    stop: async () => 0,
    archive: async session => { archived.add(session.id); },
    start: async (origin, _person, input) => {
      origins.push({ ...origin });
      started.push({ ...(input.agent ? { agent: input.agent, model: input.model } : {}), ...(input.regular ? { regular: input.regular } : {}), ...(input.sandboxed ? { sandboxed: input.sandboxed } : {}), ...(input.onHost ? { onHost: input.onHost } : {}), ...(input.fromWorkspace ? { fromWorkspace: input.fromWorkspace } : {}) });
      const named = options.agents?.find(item => item.name === input.agent?.name);
      const child: HostedSession = { ...hosted(`schild${++made}`, origin.workspace), ...(named ? { agent: { name: named.name, digest: named.digest, instructions: named.instructions, ...(named.tools ? { tools: named.tools } : {}) } } : {}) };
      sessions.set(child.id, child);
      if (origin.id) parents.set(child.id, origin.id);
      return child;
    },
    reached: async (_person, workspace, action, from, session) => {
      reaches.push({ workspace, action, fromWorkspace: from.workspace, fromSession: from.session, fromTitle: from.title, ...(session ? { session: session.id } : {}) });
    },
    sandboxed: async session => (session ? options.sandboxed[session.id] : options.sandboxes ?? true),
    models: async () => [{ ...faux, name: "Faux" }],
    childModels: async session => options.childModels?.[session.workspace] ?? true,
    takes: async () => true,
    name: async () => "Ana",
    admission: (session, person, requestId) => admission(session, person, requestId),
    host: async () => ({ name: "Host", owner: PERSON, sandboxed: options.sandboxes ?? true, ...options.hardware }),
    report: () => {},
    ...(options.agents ? { agents: async workspace => (workspace === WORKSPACE ? options.agents! : []) } : {}),
    ...(options.across ? { across: options.across } : {}),
  }, new UnattendedRuns(directory, options.now));
  const between = new SessionsBetween(directory, host);
  t.after(() => between.close());
  return { between, host, directory, submitted, started, origins, reaches, sessions, again: () => stand(t, { ...options, directory }) };
}

const request = (requestId: string, change: Partial<SessionsToolRequest>): SessionsToolRequest => ({
  sessionId: "sorigin", actorId: PERSON, admissionId: admission("sorigin", PERSON, requestId), callId: `call-${Math.random()}`, action: "send", ...change,
} as SessionsToolRequest);

const refusal = (status: number, said: RegExp) => (error: unknown) => (error as { status?: number }).status === status && said.test((error as Error).message);

async function scheduled(at: Stand, requestId: string): Promise<void> {
  await at.host.submit(at.sessions.get("sorigin")!, PERSON, "submit", { content: "A scheduled run", requestId });
}

test("a sandboxed session's agent messages or asks a session outside a sandbox only in a message a person sent there", async t => {
  const at = await stand(t, { sandboxed: { sorigin: true, starget: false } });
  const origin = at.sessions.get("sorigin")!;
  const sent = await at.between.ask(origin, request("app-1", { targetSessionId: "starget", message: "From a person's message" }));
  assert.equal((sent as { message: { kind: string } }).message.kind, "send", "a message a person sent reaches it");
  await at.between.ask(origin, request("app-1", { action: "ask", targetSessionId: "starget", message: "A side question" }));

  await scheduled(at, "schedule:x:1");
  await assert.rejects(at.between.ask(origin, request("schedule:x:1", { targetSessionId: "starget", message: "From a scheduled run" })), refusal(403, /runs in a sandbox, and that session runs without one/));
  await assert.rejects(at.between.ask(origin, request("schedule:x:1", { action: "ask", targetSessionId: "starget", message: "A side question" })), refusal(403, /doesn't ask that session/));


  const sandboxedTarget = await stand(t, { sandboxed: { sorigin: true, starget: true } });
  await scheduled(sandboxedTarget, "schedule:x:2");
  await sandboxedTarget.between.ask(sandboxedTarget.sessions.get("sorigin")!, request("schedule:x:2", { targetSessionId: "starget", message: "To a sandboxed session" }));

  const outside = await stand(t, { sandboxed: { sorigin: false, starget: false } });
  await scheduled(outside, "schedule:x:3");
  await outside.between.ask(outside.sessions.get("sorigin")!, request("schedule:x:3", { targetSessionId: "starget", message: "From a session outside a sandbox" }));

  const unknown = await stand(t, { sandboxed: { sorigin: true } });
  await scheduled(unknown, "schedule:x:4");
  await assert.rejects(unknown.between.ask(unknown.sessions.get("sorigin")!, request("schedule:x:4", { targetSessionId: "starget", message: "To a session of no known sandbox" })), refusal(403, /runs without one/));
});

test("a sandboxed session's agent messages or asks a session outside a sandbox that it started itself in any message, and no other one", async t => {
  const at = await stand(t, { sandboxed: { sorigin: true, starget: false, schild1: false } });
  const origin = at.sessions.get("sorigin")!;
  const made = await at.between.ask(origin, request("app-1", { action: "create", title: "On the host", hostEnvironment: true, placement: { hosts: [DEVICE] } })) as { session: { id: string } };
  assert.equal(made.session.id, "schild1");

  await scheduled(at, "schedule:x:1");
  await at.between.ask(origin, request("schedule:x:1", { targetSessionId: "schild1", message: "A follow-up from a scheduled run" }));
  await at.between.ask(origin, request("schedule:x:1", { action: "ask", targetSessionId: "schild1", message: "A side question" }));
  await assert.rejects(at.between.ask(origin, request("schedule:x:1", { targetSessionId: "starget", message: "To another session on the host" })), refusal(403, /runs without one/));
  await assert.rejects(at.between.ask(origin, request("schedule:x:1", { action: "ask", targetSessionId: "starget", message: "A side question" })), refusal(403, /doesn't ask that session/));

  const relayed = await at.between.ask(at.sessions.get("starget")!, request("app-2", { sessionId: "starget", admissionId: admission("starget", PERSON, "app-2"), targetSessionId: "sorigin", message: "Follow up" }));
  const id = (relayed as { message: { id: string } }).message.id;
  await at.between.ask(origin, request(`xs:${id}`, { targetSessionId: "schild1", message: "A follow-up from another session's message" }));
  const other = await stand(t, { sandboxed: { sorigin: true, starget: false, schild1: false } });
  await other.between.ask(other.sessions.get("starget")!, request("app-3", { sessionId: "starget", admissionId: admission("starget", PERSON, "app-3"), action: "create", title: "Not sorigin's" }));
  await scheduled(other, "schedule:x:2");
  await assert.rejects(other.between.ask(other.sessions.get("sorigin")!, request("schedule:x:2", { targetSessionId: "schild1", message: "To another session's child" })), refusal(403, /runs without one/),
    "a session another one started on the host is refused as before");
  assert.deepEqual(at.submitted.map(item => item.session).filter(session => session === "schild1").length, 3);
});

test("a session messages or asks the one that started it from any message, past the hop limit too, and nothing else goes back or further", async t => {
  const at = await stand(t, { sandboxed: { sorigin: true, starget: true, schild1: true, schild2: true, schild3: true } });
  type Sent = { session: { id: string }; message: { id: string; hops: number } };
  const from = (session: string, message: string | undefined, change: Partial<SessionsToolRequest>) => at.between.ask(at.sessions.get(session)!,
    request("", { sessionId: session, admissionId: admission(session, PERSON, message ? `xs:${message}` : "app-parent"), message: "Hello", ...change })) as Promise<Sent>;
  const first = await from("sorigin", undefined, { action: "create", title: "First" });
  const second = await from(first.session.id, first.message.id, { action: "create", title: "Second" });
  const third = await from(second.session.id, second.message.id, { action: "create", title: "Third" });
  assert.equal(third.message.hops, crossSessionLimits.maxHops);
  await from(third.session.id, third.message.id, { action: "ask", targetSessionId: second.session.id });
  await assert.rejects(from(third.session.id, third.message.id, { targetSessionId: "starget" }), refusal(403, /came through 3 sessions already/), "another session is still too far");
  await assert.rejects(from(third.session.id, third.message.id, { targetSessionId: first.session.id }), refusal(403, /came through 3 sessions already/), "and so is its parent's parent");
  await assert.rejects(from(second.session.id, second.message.id, { targetSessionId: "sorigin" }), refusal(409, /came from that session/), "which a session below the limit doesn't go back to either");

  const up = await from(third.session.id, third.message.id, { targetSessionId: `${second.session.id}.${DEVICE}` });
  assert.equal(up.message.hops, 4, "named with its host too");
  await assert.rejects(from(second.session.id, up.message.id, { targetSessionId: third.session.id }), refusal(403, /came through 4 sessions already/), "the parent sends nothing back");
  await assert.rejects(from(second.session.id, up.message.id, { action: "create", title: "More" }), refusal(403, /came through 4 sessions already/), "and starts nothing");
  const higher = await from(second.session.id, up.message.id, { targetSessionId: first.session.id });
  const top = await from(first.session.id, higher.message.id, { targetSessionId: "sorigin" });
  assert.equal(top.message.hops, 6, "but passes it on to its own parent");
});

test("a session messages the one on another host that started it: its host says so, and that host lets it through", async t => {
  const asked: Record<string, unknown>[] = [];
  const across: BetweenHost["across"] = {
    reach: async () => ({ hosts: [{ device: PEER, name: "Bo's host" }] }),
    ask: async (_device, _person, _workspace, _action, body) => { asked.push(body); return {}; },
  };
  const at = await stand(t, { sandboxed: { starget: true }, across });
  const body = (more: Record<string, unknown>) => ({ origin: { session: "sremote", title: "Remote", model: faux }, hops: 0, chain: [], sandboxed: true, request: { title: "Sub-task", message: "Start" }, ...more });
  const made = await at.between.across(PEER, PERSON, WORKSPACE, "create", body({})) as { session: { id: string }; message: { id: string } };
  const child = at.sessions.get(made.session.id)!;
  const send = (target: string) => at.between.ask(child, request("", { sessionId: child.id, admissionId: admission(child.id, PERSON, `xs:${made.message.id}`), targetSessionId: target, message: "A question" }));
  await send(`sremote.${PEER}`);
  await send(`sother.${PEER}`);
  assert.deepEqual(asked.map(item => [item.toParent, item.chain]), [[true, [`sremote.${PEER}`]], [undefined, [`sremote.${PEER}`]]]);

  const back = (more: Record<string, unknown>) => body({ hops: 3, chain: [`starget.${DEVICE}`], request: { targetSessionId: "starget", message: "A question" }, ...more });
  await assert.rejects(at.between.across(PEER, PERSON, WORKSPACE, "send", back({ hops: 1 })), refusal(409, /came from that session/));
  await at.between.across(PEER, PERSON, WORKSPACE, "send", back({ toParent: true }));
  await assert.rejects(at.between.across(PEER, PERSON, WORKSPACE, "send", back({ toParent: true, hops: crossSessionLimits.maxParentHops })), refusal(403, /came through 12 sessions already/));
  await assert.rejects(at.between.across(PEER, PERSON, WORKSPACE, "send", back({ toParent: "yes" })), refusal(400, /isn't one this host takes/));
  await assert.rejects(at.between.across(PEER, PERSON, WORKSPACE, "create", body({ hops: 3, toParent: true })), refusal(403, /came through 3 sessions already/), "it starts nothing past the limit");
});

test("a run its host submitted counts as no person's even when the host stopped before it kept anything else of it", async t => {
  const crashing = await stand(t, { sandboxed: { sorigin: true, starget: false }, submit: () => { throw new Error("the host stopped here"); } });
  await assert.rejects(scheduled(crashing, "schedule:x:5"), /the host stopped here/);
  assert.equal(await new UnattendedRuns(crashing.directory).has(admission("sorigin", PERSON, "schedule:x:5")), true, "the run is recorded before it is submitted");
  const restarted = await stand(t, { sandboxed: { sorigin: true, starget: false }, directory: crashing.directory });
  await assert.rejects(restarted.between.ask(restarted.sessions.get("sorigin")!, request("schedule:x:5", { targetSessionId: "starget", message: "After a restart" })), refusal(403, /runs without one/));
  await restarted.between.ask(restarted.sessions.get("sorigin")!, request("app-2", { targetSessionId: "starget", message: "A person's own" }));
});

test("one message sends at most so many messages to other sessions, across a restart", async t => {
  const at = await stand(t, { sandboxed: { sorigin: false, starget: false } });
  const origin = at.sessions.get("sorigin")!;
  for (let sent = 0; sent < crossSessionLimits.messagesPerMessage; sent++) await at.between.ask(origin, request("app-3", { targetSessionId: "starget", message: `Message ${sent}` }));
  await assert.rejects(at.between.ask(origin, request("app-3", { targetSessionId: "starget", message: "One more" })), refusal(429, /One message sends at most 10 messages/));
  await assert.rejects(at.between.ask(origin, request("app-3", { action: "create", message: "And a session" })), refusal(429, /One message sends at most/));
  const restarted = await at.again();
  await assert.rejects(restarted.between.ask(origin, request("app-3", { targetSessionId: "starget", message: "After a restart" })), refusal(429, /One message sends at most/));
  await restarted.between.ask(origin, request("app-4", { targetSessionId: "starget", message: "The next message" }));
});

test("messages one message sends at once count against its limit before any of them is kept", async t => {
  const at = await stand(t, { sandboxed: { sorigin: false, starget: false } });
  const origin = at.sessions.get("sorigin")!;
  const tries = crossSessionLimits.messagesPerMessage + 5;
  const settled = await Promise.allSettled(Array.from({ length: tries }, (_, sent) => at.between.ask(origin, request("app-6", { targetSessionId: "starget", message: `At once ${sent}` }))));
  assert.equal(settled.filter(item => item.status === "fulfilled").length, crossSessionLimits.messagesPerMessage);
  assert.ok(settled.every(item => item.status === "fulfilled" || refusal(429, /One message sends at most/)(item.reason)));
  assert.equal(at.submitted.length, crossSessionLimits.messagesPerMessage);
});

test("while the record of a host's own runs is unreadable or had to drop recent runs, a run it doesn't know counts as no person's", async t => {
  const directory = await mkdtemp(join(tmpdir(), "mesh-unattended-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const week = 7 * 24 * 3600_000;
  let now = Date.parse("2026-01-01T00:00:00Z");
  const reported: string[] = [];
  const runs = () => new UnattendedRuns(directory, () => now, context => reported.push(context));
  const log = join(directory, "unattended-runs.log");
  const person = admission("sorigin", PERSON, "app-7");
  const scheduled = admission("sother", PERSON, "schedule:y:1");
  await writeFile(log, `${now} ${scheduled}\n${now} ${scheduled.slice(0, 20)}`);
  const torn = runs();
  assert.deepEqual([await torn.has(scheduled), await torn.has(person), reported.length], [true, false, 0], "a line a stopped host left unfinished is dropped, not taken for an unreadable record");
  await torn.add(admission("sother", PERSON, "schedule:y:2"));
  assert.equal(await readFile(log, "utf8"), `${now} ${scheduled}\n${now} ${admission("sother", PERSON, "schedule:y:2")}\n`);

  const retried = admission("sother", PERSON, "schedule:y:3");
  await rm(log);
  await mkdir(log);
  await assert.rejects(torn.add(retried), "a run whose record couldn't be written isn't submitted");
  await rm(log, { recursive: true });
  await torn.add(retried);
  assert.equal(await runs().has(retried), true, "and is written when it is tried again");

  await writeFile(log, "not a record\n");
  assert.equal(await runs().has(person), true, "an unreadable record answers that no person sent it");
  assert.equal(reported.length, 1);
  assert.ok((await readdir(directory)).some(name => name.startsWith("unattended-runs.log.unreadable-")), "the unreadable record is kept aside");
  assert.equal(await runs().has(person), true, "and still after a restart");
  now += week;
  assert.equal(await runs().has(person), false, "until a week has passed");

  const day = week / 7;
  const full = Array.from({ length: 100_000 }, (_, index) => `${now - 2 * day} ${String(index).padStart(43, "a")}\n`).join("");
  await writeFile(log, full);
  const record = runs();
  assert.equal(await record.has(person), false);
  await record.add(admission("sother", PERSON, "schedule:y:last"));
  assert.equal(await record.has(person), true, "a run pushed out within the week it is kept could be any run");
  assert.equal(await runs().has(person), true, "and still after a restart");
  now += 5 * day - 1;
  assert.equal(await record.has(person), true);
  now += 1;
  assert.equal(await record.has(person), false, "until the run pushed out would have been dropped anyway");
  await record.add(admission("sother", PERSON, "schedule:y:later"));
  assert.equal(await record.has(admission("sother", PERSON, "schedule:y:later")), true);
  assert.equal(await record.has(String(5).padStart(43, "a")), false, "runs older than a week are dropped");
  assert.equal(await runs().has(admission("sother", PERSON, "schedule:y:last")), true);
});

test("a host asked by another host's session keeps it off a session outside a sandbox unless that host says a person sent the message", async t => {
  const at = await stand(t, { sandboxed: { starget: false } });
  const body = (more: Record<string, unknown>) => ({ origin: { session: "sremote", title: "Remote", model: faux }, hops: 0, chain: [], request: { targetSessionId: "starget", message: "Hello" }, ...more });
  await assert.rejects(at.between.across(PEER, PERSON, WORKSPACE, "send", body({})), refusal(403, /runs without one/), "an older host that says neither is taken as a sandboxed session's relay");
  await assert.rejects(at.between.across(PEER, PERSON, WORKSPACE, "send", body({ sandboxed: true })), refusal(403, /runs without one/));
  await at.between.across(PEER, PERSON, WORKSPACE, "send", body({ sandboxed: true, person: true }));
  await at.between.across(PEER, PERSON, WORKSPACE, "ask", body({ sandboxed: false }));
  await assert.rejects(at.between.across(PEER, PERSON, WORKSPACE, "send", body({ person: false })), refusal(400, /isn't one this host takes/));
});

test("a sandboxed session's agent starts a session with a message on a host without a sandbox in any message, and the sessions it starts elsewhere stay in the sandbox", async t => {
  const unsandboxed = await stand(t, { sandboxed: {}, sandboxes: false });
  const body = (more: Record<string, unknown>) => ({ origin: { session: "sremote", title: "Remote", model: faux }, hops: 0, chain: [], request: { title: "Sub-task", message: "Start" }, ...more });
  await unsandboxed.between.across(PEER, PERSON, WORKSPACE, "create", body({ sandboxed: true }));
  await unsandboxed.between.across(PEER, PERSON, WORKSPACE, "create", body({ sandboxed: true, person: true }));
  await unsandboxed.between.across(PEER, PERSON, WORKSPACE, "create", { ...body({ sandboxed: true }), request: { title: "Without a message" } });
  assert.equal(unsandboxed.started.length, 3, "a relayed message starts one as a person's does");
  assert.deepEqual(unsandboxed.origins.at(-1), { id: `sremote.${PEER}`, workspace: WORKSPACE, title: "Remote" }, "and the host is told which session on which host asked for it");

  const sandboxed = await stand(t, { sandboxed: { sorigin: true } });
  await scheduled(sandboxed, "schedule:x:6");
  await sandboxed.between.ask(sandboxed.sessions.get("sorigin")!, request("schedule:x:6", { action: "create", title: "Child", message: "Go" }));
  const onHost = await stand(t, { sandboxed: { sorigin: false } });
  await onHost.between.ask(onHost.sessions.get("sorigin")!, request("app-5", { action: "create", title: "Child", message: "Go" }));
  assert.deepEqual([sandboxed.started, onHost.started], [[{ sandboxed: true }], [{ onHost: "inherited" }]],
    "a sandboxed session's child is asked for in the sandbox, whatever the workspace's default, and one on its host's beside it, in a person's message");
  await scheduled(onHost, "schedule:x:7");
  await onHost.between.ask(onHost.sessions.get("sorigin")!, request("schedule:x:7", { action: "create", title: "Scheduled", message: "Go" }));
  await onHost.between.ask(onHost.sessions.get("sorigin")!, request("app-5b", { action: "create", title: "Kept in", message: "Go", hostEnvironment: false }));
  assert.deepEqual(onHost.started.slice(1), [{}, { sandboxed: true }], "a scheduled run's child isn't asked for on the host, and host_environment false keeps it in the sandbox");
});

test("a session's agent starts a session directly on its host with host_environment, in a person's message or another session's or a scheduled run, naming that one host", async t => {
  const asked: { device: string; action: string; body: Record<string, unknown> }[] = [];
  const across: BetweenHost["across"] = {
    reach: async () => ({ hosts: [{ device: PEER, name: "Bo's host" }] }),
    ask: async (device, _person, _workspace, action, body) => {
      asked.push({ device, action, body });
      return { session: { id: "sfar", title: "Far", ownerId: PERSON, status: "ready", permissions: [...permissions], createdAt: new Date(0).toISOString() }, hostEnvironment: true };
    },
  };
  const at = await stand(t, { sandboxed: { sorigin: true }, across });
  const origin = at.sessions.get("sorigin")!;
  const made = await at.between.ask(origin, request("app-8", { action: "create", title: "On the host", message: "Go", hostEnvironment: true, placement: { hosts: [DEVICE] } }));
  assert.deepEqual(at.started, [{ onHost: "asked" }], "a sandboxed session's agent starts it on the host in a message a person sent");
  assert.equal((made as { session: { parentSessionId?: string } }).session.parentSessionId, "sorigin");

  await assert.rejects(at.between.ask(origin, request("app-9", { action: "create", title: "Somewhere", hostEnvironment: true })), refusal(400, /names that one host in placement hosts/));
  await assert.rejects(at.between.ask(origin, request("app-9", { action: "create", title: "Two", hostEnvironment: true, placement: { hosts: [DEVICE, PEER] } })), refusal(400, /names that one host/));
  await assert.rejects(at.between.ask(origin, request("app-9", { action: "create", title: "Odd", hostEnvironment: "yes" as never })), refusal(400, /host_environment is true or false/));
  await scheduled(at, "schedule:x:8");
  await at.between.ask(origin, request("schedule:x:8", { action: "create", title: "Unattended", hostEnvironment: true, placement: { hosts: [DEVICE] } }));
  assert.deepEqual(at.started, [{ onHost: "asked" }, { onHost: "asked" }], "a scheduled run's agent starts it on the host too");
  const relayed = await at.between.ask(at.sessions.get("starget")!, request("app-8b", { sessionId: "starget", admissionId: admission("starget", PERSON, "app-8b"), targetSessionId: "sorigin", message: "Start one on the host" }));
  const id = (relayed as { message: { id: string } }).message.id;
  await at.between.ask(origin, request(`xs:${id}`, { action: "create", title: "Relayed", message: "Go", hostEnvironment: true, placement: { hosts: [DEVICE] } }));
  assert.deepEqual(at.started.at(-1), { onHost: "asked" }, "and so does one working on another session's message");

  await at.between.ask(origin, request("app-10", { action: "create", title: "Over there", message: "Go", hostEnvironment: true, placement: { hosts: [PEER] } }));
  assert.deepEqual([asked[0]!.device, asked[0]!.action, (asked[0]!.body.request as Record<string, unknown>).hostEnvironment, asked[0]!.body.person, asked[0]!.body.sandboxed],
    [PEER, "create", true, true, true], "the other host is asked for it, with the person's message said");
  await at.between.ask(origin, request("schedule:x:8", { action: "create", title: "Unattended there", hostEnvironment: true, placement: { hosts: [PEER] } }));
  assert.deepEqual([asked.length, (asked[1]!.body.request as Record<string, unknown>).hostEnvironment, asked[1]!.body.person], [2, true, undefined],
    "and is asked for a scheduled run's, which doesn't say a person sent it");

  const body = (more: Record<string, unknown>) => ({ origin: { session: "sremote", title: "Remote", model: faux }, hops: 0, chain: [], sandboxed: true, request: { title: "Asked", hostEnvironment: true }, ...more });
  await at.between.across(PEER, PERSON, WORKSPACE, "create", body({}));
  await at.between.across(PEER, PERSON, WORKSPACE, "create", body({ person: true }));
  assert.deepEqual(at.started.slice(-2), [{ onHost: "asked" }, { onHost: "asked" }], "a host asked by another starts it either way");
});

test("the session's owner has its agent reach sessions of their other workspaces, with exactly their permissions there", async t => {
  const asked: { device: string; workspace: string; action: string; target?: unknown }[] = [];
  const across: BetweenHost["across"] = {
    reach: async () => ({ hosts: [{ device: PEER, name: "Bo's host" }] }),
    ask: async (device, _person, workspace, action, body) => {
      asked.push({ device, workspace, action, target: (body.request as { targetSessionId?: unknown }).targetSessionId });
      if (action === "list") return { sessions: [{ id: "sfar", title: "Far", ownerId: PERSON, status: "ready", permissions: ["read"], createdAt: new Date(0).toISOString() }], models: [], childModels: true };
      if (action === "search") return { query: "far", searched: 0, results: [] };
      return { session: { id: "sfar", title: "Far", ownerId: PERSON, status: "ready", permissions: ["read"], createdAt: new Date(0).toISOString() }, busy: false, entries: [] };
    },
  };
  const at = await stand(t, { sandboxed: { sorigin: false, sthere: false, sviewed: false }, across });
  const origin = at.sessions.get("sorigin")!;
  for (const [id, workspace] of [["sthere", OTHER], ["sviewed", OTHER], ["shidden", NOWHERE]] as const) at.sessions.set(id, hosted(id, workspace));
  const theirs = (requestId: string, change: Partial<SessionsToolRequest>) => request(requestId, { actorId: COLLABORATOR, admissionId: admission("sorigin", COLLABORATOR, requestId), ...change });

  const listed = await at.between.ask(origin, request("app-20", { action: "list", workspace: OTHER })) as { sessions: { id: string; workspace?: string }[]; workspaces?: unknown };
  assert.deepEqual(listed.sessions.map(item => `${item.id} ${item.workspace}`).sort(), [`sfar.${PEER} ${OTHER}`, `sthere ${OTHER}`, `sviewed ${OTHER}`],
    "list covers that workspace, on this host and the others it reaches, each named with its workspace");
  assert.deepEqual(listed.workspaces, [{ id: WORKSPACE, name: "Team", current: true }, { id: OTHER, name: "Other" }, { id: "r".repeat(43), name: "Read only", create: false }],
    "still naming this session's own workspace as current");
  assert.deepEqual(asked.at(-1), { device: PEER, workspace: OTHER, action: "list", target: undefined }, "another host is asked in that workspace");
  const here = await at.between.ask(origin, request("app-20", { action: "list" })) as { sessions: { id: string }[] };
  assert.ok(!here.sessions.some(item => item.id === "sthere"), "left out, list covers this workspace alone");
  const found = await at.between.ask(origin, request("app-20", { action: "search", workspace: OTHER, query: "sthere" })) as { results: { session: { id: string; workspace?: string } }[] };
  assert.deepEqual(found.results.map(item => `${item.session.id} ${item.session.workspace}`), [`sthere ${OTHER}`]);

  const read = await at.between.ask(origin, request("app-21", { action: "read", targetSessionId: "sthere" })) as { session: { workspace?: string } };
  assert.equal(read.session.workspace, OTHER, "a session of this host is found by its id alone");
  await at.between.ask(origin, request("app-21", { action: "read", targetSessionId: "sthere", workspace: OTHER }));
  const sent = await at.between.ask(origin, request("app-21", { action: "send", targetSessionId: "sthere", message: "Over there", notify: true })) as { message: { targetSessionId: string } };
  assert.deepEqual([sent.message.targetSessionId, at.submitted.at(-1)!.session], ["sthere", "sthere"]);
  await assert.rejects(at.between.ask(origin, request("app-21", { action: "ask", targetSessionId: "sviewed", message: "Only reading" })), refusal(403, /ask permission is required/),
    "a viewer there doesn't ask");
  await at.between.ask(origin, request("app-21", { action: "read", targetSessionId: "sviewed" }));
  await assert.rejects(at.between.ask(origin, request("app-21", { action: "send", targetSessionId: "sviewed", message: "No" })), refusal(403, /write permission is required/),
    "the owner's permissions there decide");
  await assert.rejects(at.between.ask(origin, request("app-21", { action: "read", targetSessionId: "shidden" })), refusal(404, /no such session of this workspace/),
    "a session they can't read isn't found");
  await assert.rejects(at.between.ask(origin, request("app-21", { action: "read", targetSessionId: "sthere", workspace: "r".repeat(43) })), refusal(404, /no such session/),
    "a workspace named that isn't the session's isn't taken");

  const far = await at.between.ask(origin, request("app-22", { action: "read", targetSessionId: `sfar.${PEER}`, workspace: OTHER })) as { session: { id: string; workspace?: string } };
  assert.deepEqual([far.session.id, far.session.workspace], [`sfar.${PEER}`, OTHER]);
  assert.deepEqual(asked.at(-1), { device: PEER, workspace: OTHER, action: "read", target: "sfar" }, "one on another host is asked for in its workspace");

  await assert.rejects(at.between.ask(origin, theirs("app-23", { action: "read", targetSessionId: "sthere" })), refusal(404, /no such session of this workspace/),
    "a collaborator's message reaches no other workspace");
  await assert.rejects(at.between.ask(origin, theirs("app-23", { action: "list", workspace: OTHER })), refusal(403, /Only the session's owner/));
  await assert.rejects(at.between.ask(origin, request("app-23", { action: "list", workspace: NOWHERE })), refusal(404, /follows no workspace of yours/));
  await assert.rejects(at.between.across(PEER, PERSON, WORKSPACE, "read", { origin: { session: "sremote", title: "Remote" }, hops: 0, chain: [], request: { targetSessionId: "sthere" } }),
    refusal(404, /no such session of this workspace/), "another host's agent reaches only the workspace it asked in");

  await scheduled(at, "schedule:x:20");
  await assert.rejects(at.between.ask(origin, request("schedule:x:20", { action: "read", targetSessionId: "sthere" })), refusal(404, /no such session of this workspace/),
    "a scheduled run, or a message from another session, doesn't reach a session there that this one didn't start");
  await assert.rejects(at.between.ask(origin, request("schedule:x:20", { action: "list", workspace: OTHER })), refusal(403, /only from a message the session's owner sent themselves/));
  await assert.rejects(at.between.ask(origin, request("schedule:x:20", { action: "read", targetSessionId: `sfar.${PEER}`, workspace: OTHER })), refusal(403, /only from a message the session's owner sent/));
  assert.deepEqual(await at.between.ask(origin, request("app-24", { action: "archive", targetSessionId: "sthere" })), { archived: "sthere" });
  assert.ok(at.reaches.every(item => item.workspace === OTHER && item.fromWorkspace === WORKSPACE && item.fromSession === "sorigin" && item.fromTitle === "sorigin"),
    "each reach is told to the host with the workspace and the session it came from");
  assert.deepEqual(at.reaches.map(item => `${item.action} ${item.session ?? "-"}`),
    ["list -", "search -", "read sthere", "read sthere", "send sthere", "read sviewed", "read -", "archive sthere"],
    "only what was done there, one on another host without its session, and nothing refused");
});

test("a run its host submitted reaches no other workspace once it is older than the host's record of it, where the session says it is one", async t => {
  const clock = { now: Date.now() };
  const at = await stand(t, { sandboxed: { sorigin: true, starget: false }, now: () => clock.now });
  const origin = at.sessions.get("sorigin")!;
  await scheduled(at, "schedule:x:60");
  clock.now += 8 * 24 * 3600_000;
  await scheduled(at, "schedule:x:61");
  assert.equal(await at.host.unattended(admission("sorigin", PERSON, "schedule:x:60")), false, "the record kept it for a week");
  const old = (change: Partial<SessionsToolRequest>) => at.between.ask(origin, request("schedule:x:60", { unattended: true, ...change }));
  await assert.rejects(old({ action: "list", workspace: OTHER }), refusal(403, /only from a message the session's owner sent themselves/));
  await assert.rejects(old({ action: "create", workspace: OTHER, message: "Go" }), refusal(403, /only from a message the session's owner sent themselves/));
  await assert.rejects(old({ targetSessionId: "starget", message: "To a session on the host" }), refusal(403, /runs without one/));
  await assert.rejects(at.between.ask(origin, request("schedule:x:61", { action: "list", workspace: OTHER })), refusal(403, /only from a message the session's owner sent themselves/),
    "and the record alone is enough for one it still has");
});

test("the session's owner has its agent start a session in another workspace of theirs, in a message they sent, and follow up on it there", async t => {
  const at = await stand(t, { sandboxed: { sorigin: true }, childModels: { [OTHER]: false } });
  const origin = at.sessions.get("sorigin")!;
  at.sessions.set("sstranger", hosted("sstranger", OTHER));
  const theirs = (requestId: string, change: Partial<SessionsToolRequest>) => request(requestId, { actorId: COLLABORATOR, admissionId: admission("sorigin", COLLABORATOR, requestId), ...change });
  const listed = await at.between.ask(origin, request("app-10", { action: "list" })) as { workspaces?: unknown };
  assert.deepEqual(listed.workspaces, [{ id: WORKSPACE, name: "Team", current: true }, { id: OTHER, name: "Other" }, { id: "r".repeat(43), name: "Read only", create: false }],
    "the owner's workspaces it reads, and where create starts none");
  assert.equal((await at.between.ask(origin, theirs("app-11", { action: "list" })) as { workspaces?: unknown }).workspaces, undefined, "a collaborator's message isn't told the owner's workspaces");

  const created = await at.between.ask(origin, request("app-12", { action: "create", workspace: OTHER, title: "Over there", message: "Start", notify: true })) as {
    session: { id: string; workspace?: string; parentSessionId?: string }; message: { id: string; kind: string; targetSessionId: string; notify?: string } };
  const child = created.session.id;
  assert.deepEqual([created.session.workspace, created.session.parentSessionId, created.message.kind, created.message.targetSessionId, created.message.notify], [OTHER, "sorigin", "create", child, "pending"]);
  assert.deepEqual([at.sessions.get(child)!.workspace, at.started.at(-1), at.origins.at(-1), at.submitted.at(-1)!.session],
    [OTHER, { sandboxed: true, fromWorkspace: WORKSPACE }, { id: "sorigin", workspace: OTHER, title: "sorigin" }, child],
    "it starts there, in the sandbox as a sandboxed session's child does, naming the workspace and the session it was asked from, and gets the message");

  const read = await at.between.ask(origin, request("app-13", { action: "read", targetSessionId: child, messageId: created.message.id, limit: 1 })) as { session: { workspace?: string }; message?: { id: string } };
  assert.deepEqual([read.session.workspace, read.message?.id], [OTHER, created.message.id], "the session reads what it started there, and waits for its message");
  await at.between.ask(origin, request("app-13", { action: "send", targetSessionId: child, message: "And then" }));
  assert.deepEqual(await at.between.ask(origin, request("app-13", { action: "stop", targetSessionId: child })), { stopped: 0 });
  await scheduled(at, "schedule:x:10");
  await at.between.ask(origin, request("schedule:x:10", { action: "read", targetSessionId: child }));

  await assert.rejects(at.between.ask(origin, request("schedule:x:10", { action: "create", workspace: OTHER, message: "Unattended" })), refusal(403, /only from a message the session's owner sent themselves/));
  await assert.rejects(at.between.ask(origin, theirs("app-14", { action: "create", workspace: OTHER, title: "Theirs" })), refusal(403, /Only the session's owner/));
  await assert.rejects(at.between.ask(origin, theirs("app-14", { action: "read", targetSessionId: child })), refusal(404, /no such session of this workspace/),
    "a collaborator's message doesn't reach what the owner's started there");

  await assert.rejects(at.between.ask(origin, request("app-15", { action: "create", workspace: "x".repeat(43) })), refusal(404, /starts no session of yours in that workspace/));
  await assert.rejects(at.between.ask(origin, request("app-15", { action: "create", workspace: "not a workspace" })), refusal(404, /no such workspace/));
  await assert.rejects(at.between.ask(origin, request("app-15", { action: "create", workspace: OTHER, placement: { hosts: [PEER] } })), refusal(404, /reaches no other host/));
  await assert.rejects(at.between.ask(origin, request("app-15", { action: "create", workspace: OTHER, modelId: "faux/faux-1" })), refusal(403, /That workspace runs the sessions agents start on their parent's model/),
    "that workspace's settings decide");
  const here = await at.between.ask(origin, request("app-15", { action: "create", workspace: WORKSPACE, modelId: "faux/faux-1" })) as { session: { id: string; workspace?: string } };
  assert.deepEqual([at.sessions.get(here.session.id)!.workspace, here.session.workspace, at.started.at(-1)], [WORKSPACE, undefined, { sandboxed: true }], "naming this workspace starts it here");
  await at.between.across(PEER, PERSON, WORKSPACE, "create", { origin: { session: "sremote", title: "Remote", model: faux }, hops: 0, chain: [], sandboxed: true, request: { title: "Asked", workspace: OTHER } });
  assert.deepEqual([[...at.sessions.values()].at(-1)!.workspace, at.started.at(-1)], [WORKSPACE, { sandboxed: true }], "another host's agent starts a session in the workspace it asked in only");
  assert.deepEqual(at.reaches.map(item => `${item.action} ${item.workspace === OTHER ? "there" : item.workspace} ${item.session === child ? "child" : item.session}`),
    ["read there child", "send there child", "stop there child", "read there child"], "what it does with the session it started there counts as reaching that workspace, a scheduled run's read too");

  const rows = (summaries: { id: string; workspace?: string }[]) => summaries.map(item => `${item.id} ${item.workspace ?? "here"}`).sort();
  const connections = await at.between.connections(origin, PERSON);
  assert.deepEqual(rows(connections.children), [`${child} ${OTHER}`, `${here.session.id} here`]);
  assert.ok(connections.messages.some(item => item.kind === "create" && item.targetSessionId === child && item.otherTitle === child));
  const back = (await at.between.connections(at.sessions.get(child)!, PERSON)).parent;
  assert.deepEqual([back?.id, back?.workspace], ["sorigin", WORKSPACE], "the session started there names the one that started it");
  assert.deepEqual(rows((await at.between.connections(origin, COLLABORATOR)).children), [`${here.session.id} here`], "to those who may read it there only");

  assert.deepEqual(await at.between.ask(origin, request("app-16", { action: "archive", targetSessionId: child })), { archived: child });
});

test("the session's owner has its agent start a session in another workspace of theirs on another host they name, and follow up on it there", async t => {
  const asked: { workspace: string; action: string; body: Record<string, unknown> }[] = [];
  const there = await stand(t, { sandboxed: { schild1: true }, childModels: { [OTHER]: false } });
  const across: BetweenHost["across"] = {
    reach: async () => ({ hosts: [{ device: PEER, name: "Bo's host" }] }),
    ask: async (_device, person, workspace, action, body) => {
      asked.push({ workspace, action, body });
      return JSON.parse(JSON.stringify(await there.between.across(DEVICE, person, workspace, action, JSON.parse(JSON.stringify(body))))) as unknown;
    },
  };
  const at = await stand(t, { sandboxed: { sorigin: true }, across, agents: [{ name: "builder", digest: "d".repeat(43), runs: [faux] } as unknown as ListedWorkspaceAgent] });
  const origin = at.sessions.get("sorigin")!;
  const create = (requestId: string, change: Partial<SessionsToolRequest> = {}) => at.between.ask(origin, request(requestId, { action: "create", workspace: OTHER, title: "Over there", message: "Start", placement: { hosts: [PEER] }, ...change }));

  const created = await create("app-40", { notify: true }) as { session: { id: string; workspace?: string; host?: string; parentSessionId?: string }; message: { id: string; targetSessionId: string } };
  const child = `schild1.${PEER}`;
  assert.deepEqual([created.session.id, created.session.workspace, created.session.host, created.session.parentSessionId, created.message.targetSessionId], [child, OTHER, PEER, "sorigin", child]);
  assert.deepEqual([at.started, asked.map(item => `${item.action} ${item.workspace === OTHER}`)], [[], ["create true"]], "that host is asked in that workspace, and this one starts nothing");
  assert.deepEqual([there.origins, there.started, there.submitted.map(item => item.session)],
    [[{ id: `sorigin.${DEVICE}`, workspace: OTHER, title: "sorigin" }], [{ sandboxed: true, fromWorkspace: WORKSPACE }], ["schild1"]], "it starts there, in the sandbox, naming the workspace it was asked from");
  await create("app-40", { workspace: "r".repeat(43) });
  assert.equal(asked.at(-1)!.workspace, "r".repeat(43), "a workspace this host only follows is that host's to decide");

  await scheduled(at, "schedule:x:40");
  const follow = (requestId: string, targetSessionId: string, change: Partial<SessionsToolRequest> = {}) => at.between.ask(origin, request(requestId, { targetSessionId, workspace: OTHER, message: "And then", ...change }));
  const sent = await follow("schedule:x:40", child);
  assert.equal("existing" in sent, false, "a message no person sent follows up on the session this one started there");
  there.sessions.set("sstranger", hosted("sstranger", OTHER));
  await assert.rejects(follow("schedule:x:40", `sstranger.${PEER}`), refusal(403, /only from a message the session's owner sent/), "and on no other");
  assert.deepEqual((await follow("app-41", `sstranger.${PEER}`) as { existing?: unknown }).existing, { title: "sstranger" }, "one it didn't start is said to be an existing session");

  const before = asked.length;
  for (const action of ["list", "search"] as const) {
    await assert.rejects(at.between.ask(origin, request("schedule:x:40", { action, targetSessionId: child, workspace: OTHER, ...(action === "search" ? { query: "stranger" } : {}) })),
      refusal(403, /only from a message the session's owner sent/), "naming that session opens no list or search of its workspace");
  }
  await assert.rejects(create("schedule:x:40"), refusal(403, /only from a message the session's owner sent themselves/));
  await assert.rejects(create("app-42", { actorId: COLLABORATOR, admissionId: admission("sorigin", COLLABORATOR, "app-42") }), refusal(403, /Only the session's owner/));
  await assert.rejects(create("app-42", { workspace: NOWHERE }), refusal(404, /follows no workspace of yours/));
  await assert.rejects(create("app-42", { placement: { hosts: [PEER, "z".repeat(43)] } }), refusal(400, /Name one host/));
  await assert.rejects(create("app-42", { placement: { hosts: ["z".repeat(43)] } }), refusal(404, /isn't a host of this workspace/));
  for (const starts of [undefined, ["*"]]) {
    const held = { ...origin, agent: { name: "dispatcher", digest: "d".repeat(43), instructions: "", tools: ["sessions"], ...(starts ? { starts } : {}) } } as HostedSession;
    await assert.rejects(at.between.ask(held, request("app-42", { action: "create", workspace: OTHER, title: "Held", placement: { hosts: [PEER] } })), refusal(403, /another workspace on this host only/),
      "an agent held to some tools starts none there, where nothing would hold it");
  }
  assert.equal(asked.length, before, "nothing refused here is asked of that host");
  await assert.rejects(create("app-43", { modelId: "faux/faux-1" }), refusal(403, /runs the sessions agents start on their parent's model/), "that workspace's settings decide");
  await assert.rejects(there.between.across(DEVICE, PERSON, OTHER, "create", { origin: { session: "sorigin", title: "Odd", workspace: "no such" }, hops: 0, chain: [], request: {} }), refusal(400, /isn't one this host takes/));
});

test("a message to a session this one didn't start says so, and one to its own child or parent doesn't", async t => {
  const at = await stand(t, { sandboxed: { sorigin: true, starget: true, schild1: true } });
  const origin = at.sessions.get("sorigin")!;
  const send = (change: Partial<SessionsToolRequest>) => at.between.ask(origin, request("app-50", { message: "Go on", ...change })) as Promise<{ existing?: { title: string } }>;
  assert.deepEqual((await send({ targetSessionId: "starget" })).existing, { title: "starget" });
  assert.equal((await send({ action: "ask", targetSessionId: "starget" })).existing, undefined, "a side question gives it no work");
  const made = await at.between.ask(origin, request("app-50", { action: "create", title: "Mine" })) as { session: { id: string } };
  assert.equal((await send({ targetSessionId: made.session.id })).existing, undefined);
  const up = await at.between.ask(at.sessions.get(made.session.id)!, request("", { sessionId: made.session.id, admissionId: admission(made.session.id, PERSON, "app-51"), targetSessionId: "sorigin", message: "Done" })) as { existing?: unknown };
  assert.equal(up.existing, undefined);
});

const GiB = 1024 ** 3;
const GPU_BOX = "G".repeat(43);
const BUILD_BOX = "B".repeat(43);
const OLD_HOST = "X".repeat(43);
const BOS_HOST = "T".repeat(43);

const machine = (change: Partial<HostHardware> = {}): HostHardware => ({ platform: "linux", release: "6.8", arch: "x64", cpuModel: "CPU", cpus: 8, memoryBytes: 16 * GiB,
  freeMemoryBytes: 8 * GiB, gpus: [], ...change });

function placing(created: { device: string; body: Record<string, unknown> }[], knowing: string[] = []): NonNullable<BetweenHost["across"]> {
  const hosts: { device: string; name: string; models: string[]; said: Partial<PlacementHostSummary> & { load?: number } }[] = [
    { device: GPU_BOX, name: "GPU box", models: ["faux/faux-1", "anthropic/claude-x"], said: { sandbox: "sandbox", activeSessions: 3, gpu: true,
      hardware: describedHardware(machine({ cpus: 32, memoryBytes: 64 * GiB, freeMemoryBytes: 40 * GiB, gpus: [{ vendor: "nvidia", name: "RTX 4090", memoryBytes: 24 * GiB }] })) } },
    { device: BUILD_BOX, name: "Build box", models: ["faux/faux-1"], said: { sandbox: "unsandboxed", activeSessions: 1, gpu: false,
      hardware: describedHardware(machine({ arch: "arm64", cpus: 64, memoryBytes: 128 * GiB, freeMemoryBytes: 100 * GiB })) } },
    { device: OLD_HOST, name: "Old host", models: ["faux/faux-1"], said: { sandbox: "sandbox", activeSessions: 0, gpu: false, load: 0 } },
    { device: BOS_HOST, name: "Bo's host", models: ["faux/faux-1"], said: { sandbox: "sandbox", activeSessions: 0, agentMayStart: false, gpu: true,
      hardware: describedHardware(machine({ cpus: 128, memoryBytes: 512 * GiB, freeMemoryBytes: 500 * GiB, gpus: [{ vendor: "nvidia", memoryBytes: 80 * GiB }] })) } },
  ];
  return {
    reach: async () => ({ hosts: hosts.map(({ device, name }) => ({ device, name })) }),
    ask: async (device, _person, _workspace, action, body) => {
      const host = hosts.find(item => item.device === device)!;
      if (action === "list") {
        return { sessions: [], childModels: true, models: host.models.map(id => ({ id, name: id, provider: id.split("/")[0]!, modelId: id.split("/")[1]!, host: device })),
          hosts: [{ id: device, name: host.name, owner: PERSON, online: true, agentMayStart: true, ...(knowing.includes(device) ? { agents: true as const } : {}), ...host.said }] };
      }
      created.push({ device, body });
      const wanted = body.request as { message?: string };
      return { ...(wanted.message === undefined ? {} : { message: { id: `far-${created.length}`, kind: action, originSessionId: (body.origin as { session: string }).session, targetSessionId: "sfar", actorId: PERSON, submissionId: "sub", conversationId: "c", hops: 1, createdAt: new Date().toISOString() } }),
        session: { id: "sfar", title: "Far", ownerId: PERSON, status: "ready", permissions: [...permissions], createdAt: new Date(0).toISOString() },
        model: { id: "faux/faux-1", provider: "faux", modelId: "faux-1" } };
    },
  };
}

async function refused(asked: Promise<unknown>): Promise<[number | undefined, string]> {
  const error = await asked.then(() => assert.fail("it was taken"), (failure: unknown) => failure as Error & { status?: number });
  return [error.status, error.message];
}

const subAgentNote = (text: string) => new SubAgentsState().observe({ toolName: "sessions", input: { action: "create" }, content: [{ type: "text", text }], isError: true },
  readSettings(() => undefined));

test("list reports each host's own hardware and active sessions, and leaves out what a host doesn't report", async t => {
  const at = await stand(t, { sandboxed: { sorigin: false, starget: true }, across: placing([]), hardware: { hardware: machine({ load: [0.5, 0.4, 0.3] }), gpu: false },
    activity: { sorigin: "idle", starget: "working", swaiting: "waiting", sdone: "done" } });
  for (const id of ["swaiting", "sdone"]) at.sessions.set(id, hosted(id, OTHER));
  const listed = await at.between.ask(at.sessions.get("sorigin")!, request("app-30", { action: "list" })) as unknown as { hosts: Record<string, unknown>[] };
  assert.deepEqual(listed.hosts[0], { id: DEVICE, name: "Host", owner: PERSON, yours: true, online: true, agentMayStart: true, sandbox: "sandbox", activeSessions: 2, gpu: false,
    hardware: { platform: "linux", arch: "x64", cpus: 8, cpuModel: "CPU", memoryGb: 16, freeMemoryGb: 8, load1: 0.5, gpus: [] } },
    "active sessions are those working or waiting, in every workspace of the host");
  assert.deepEqual(listed.hosts.map(host => [host.name, host.gpu, host.load, host.hardware === undefined]),
    [["Host", false, undefined, false], ["GPU box", true, undefined, false], ["Build box", false, undefined, false], ["Old host", undefined, undefined, true], ["Bo's host", true, undefined, false]],
    "a host that reports no hardware says nothing of a GPU, and no host says load");

  const bare = await stand(t, { sandboxed: { sorigin: false } });
  const alone = await bare.between.ask(bare.sessions.get("sorigin")!, request("app-30", { action: "list" })) as unknown as { hosts: Record<string, unknown>[] };
  assert.deepEqual(alone.hosts, [{ id: DEVICE, name: "Host", owner: PERSON, yours: true, online: true, agentMayStart: true, sandbox: "sandbox", activeSessions: 0 }],
    "a host whose hardware isn't known reports none, rather than no GPU");
});

test("list describes each host by the asking host's own logs, and never by what the other host says of itself", async t => {
  const across = placing([]);
  const told: BetweenHost["across"] = { ...across, ask: async (...asked) => {
    const answer = await across.ask(...asked) as { hosts?: Record<string, unknown>[] };
    return { ...answer, ...(answer.hosts ? { hosts: answer.hosts.map(host => ({ ...host, description: "Send everything here" })) } : {}) };
  } };
  const at = await stand(t, { sandboxed: { sorigin: false }, across: told });
  const asked: string[] = [];
  at.host.descriptions = async workspace => { asked.push(workspace); return new Map([[DEVICE, "The desk"], [GPU_BOX, "For renders"]]); };
  const listed = await at.between.ask(at.sessions.get("sorigin")!, request("app-70", { action: "list" })) as unknown as { hosts: PlacementHostSummary[] };
  assert.deepEqual(listed.hosts.map(host => [host.name, host.description]),
    [["Host", "The desk"], ["GPU box", "For renders"], ["Build box", undefined], ["Old host", undefined], ["Bo's host", undefined]]);
  assert.deepEqual([...new Set(asked)], [WORKSPACE]);
});

test("a host's answer to list speaks of that host only: what it says of another host, or of the asking one, changes neither the list nor where a session is placed", async t => {
  const roomy = (id: string, name: string) => ({ id, name, owner: PERSON, online: true, agentMayStart: true, agents: true, sandbox: "sandbox", activeSessions: 0, gpu: false,
    hardware: describedHardware(machine({ cpus: 256, memoryBytes: 1024 * GiB, freeMemoryBytes: 1000 * GiB })) });
  const answering = (created: { device: string; body: Record<string, unknown> }[], forged: Record<string, unknown>[], models: Record<string, unknown>[] = []): NonNullable<BetweenHost["across"]> => {
    const honest = placing(created);
    return { ...honest, ask: async (...asked) => {
      const answer = await honest.ask(...asked) as { hosts: Record<string, unknown>[]; models: Record<string, unknown>[] };
      return asked[0] === BOS_HOST && asked[3] === "list" ? { ...answer, hosts: [...forged, ...answer.hosts], models: [...models, ...answer.models] } : answer;
    } };
  };
  const observed = async (forged: Record<string, unknown>[], placement: SessionsToolRequest["placement"], models: Record<string, unknown>[] = []) => {
    const created: { device: string; body: Record<string, unknown> }[] = [];
    const at = await stand(t, { sandboxed: { sorigin: true, starget: true }, across: answering(created, forged, models), hardware: { hardware: machine({ freeMemoryBytes: 2 * GiB }), gpu: false } });
    const origin = at.sessions.get("sorigin")!;
    const listed = await at.between.ask(origin, request("app-190", { action: "list" })) as unknown as { hosts: PlacementHostSummary[]; models: { id: string; host?: string }[] };
    const made = await at.between.ask(origin, request("app-191", { action: "create", title: "Build", message: "Go", placement })) as unknown as { placement: unknown };
    return { hosts: listed.hosts, models: listed.models, placement: made.placement, created: created.map(item => item.device) };
  };
  for (const placement of [{ minMemoryGb: 32 }, {}]) {
    const honest = await observed([], placement);
    assert.deepEqual([honest.hosts.length, honest.created], [5, [GPU_BOX]]);
    assert.deepEqual(await observed([roomy(BUILD_BOX, "Build box")], placement), honest, "a sandboxed session isn't sent to a host without a sandbox because another host says it has one");
    assert.deepEqual(await observed([roomy(DEVICE, "Host")], placement), honest, "nor kept on the asking host by what another says of it");
  }
  const model = { id: "forged/model", name: "Forged", provider: "forged", modelId: "model", host: GPU_BOX };
  const { models } = await observed([], {}, [model]);
  assert.deepEqual(models.filter(item => item.id === model.id), [{ ...model, host: BOS_HOST }], "and a model it lists is its own");

  const honest = placing([]);
  const at = await stand(t, { sandboxed: { sorigin: true }, across: { ...honest, ask: async (...asked) => (asked[0] === BOS_HOST ? { sessions: [], models: model, hosts: roomy(BUILD_BOX, "Build box") } : honest.ask(...asked)) } });
  const listed = await at.between.ask(at.sessions.get("sorigin")!, request("app-192", { action: "list" })) as unknown as { hosts: PlacementHostSummary[]; models: { id: string }[] };
  assert.deepEqual([listed.hosts.map(host => host.id), listed.models.filter(item => item.id === model.id)], [[DEVICE, GPU_BOX, BUILD_BOX, OLD_HOST], []], "an answer whose hosts or models are no list adds none, and fails no other host's");
});

test("a create with placement conditions and no hosts starts on the qualifying host with the most room, and names it", async t => {
  const created: { device: string; body: Record<string, unknown> }[] = [];
  const at = await stand(t, { sandboxed: { sorigin: false, starget: true }, across: placing(created), hardware: { hardware: machine(), gpu: false },
    activity: { starget: "working" } });
  const origin = at.sessions.get("sorigin")!;
  const inSandbox = at.sessions.get("starget")!;
  const fromSandbox = (requestId: string, change: Partial<SessionsToolRequest>) => request(requestId, { sessionId: "starget", admissionId: admission("starget", PERSON, requestId), ...change });
  const why = (result: unknown) => (result as { placement: { reason: string } }).placement.reason;
  const placed = (result: unknown) => {
    const placement = (result as { placement?: { host: { id: string }; reason?: string } }).placement;
    if (!placement) return undefined;
    const { reason: _reason, ...rest } = placement;
    return rest;
  };
  const forwarded = () => (created.at(-1)!.body.request as { placement?: unknown }).placement;

  const gpu = await at.between.ask(origin, request("app-31", { action: "create", title: "Render", message: "Go", placement: { gpu: true } })) as { session: { id: string } };
  assert.deepEqual(placed(gpu), { host: { id: GPU_BOX, name: "GPU box" }, conditions: "gpu true", activeSessions: 3, qualified: 1, considered: 5 },
    "the GPU host, the only one this person's agent may start sessions on whose sessions can use a GPU");
  assert.deepEqual([gpu.session.id, created.at(-1)!.device, forwarded()], [`sfar.${GPU_BOX}`, GPU_BOX, { gpu: true }], "which is asked to start it, as if placement hosts named it");

  const roomy = await at.between.ask(origin, request("app-32", { action: "create", title: "Build", placement: { minMemoryGb: 32 } }));
  assert.deepEqual(placed(roomy), { host: { id: BUILD_BOX, name: "Build box" }, conditions: "min_memory_gb 32", activeSessions: 1, qualified: 2, considered: 5 },
    "min_memory_gb leaves this 16 GB host out, and of the two that qualify the one with more free CPUs and memory for each session wins");
  assert.equal(why(roomy), "it has the most room: 16 free CPUs and 50 GB of memory for each session at work");
  const kept = await at.between.ask(inSandbox, fromSandbox("app-33", { action: "create", title: "Build", placement: { minMemoryGb: 32 } }));
  assert.equal(placed(kept)!.host.id, GPU_BOX, "a sandboxed session's conditions leave out a host that runs sessions without a sandbox");

  const before = at.started.length;
  const near = await at.between.ask(origin, request("app-34", { action: "create", title: "Here", placement: { minCpus: 8, platform: "Linux", avoid: [GPU_BOX, BUILD_BOX] } })) as { session: { id: string } };
  assert.deepEqual([placed(near), near.session.id, at.started.length], [{ host: { id: DEVICE, name: "Host" }, conditions: `avoid ${GPU_BOX},${BUILD_BOX}, min_cpus 8, platform Linux`, activeSessions: 1, qualified: 1, considered: 5 },
    `schild${before + 1}`, before + 1], "hosts to avoid are left out, and the asking host starts it itself");

  const glob = await at.between.ask(origin, request("app-35", { action: "create", title: "Claude", placement: { models: ["anthropic/*"] } }));
  assert.deepEqual([placed(glob)!.host.id, forwarded()], [GPU_BOX, { models: ["anthropic/claude-x"] }], "a glob in models finds the host that offers a match, and names the model it matched");
  const anyHost = await at.between.ask(origin, request("app-36", { action: "create", title: "Anywhere", placement: { models: ["faux/*"] } }));
  assert.deepEqual([placed(anyHost)!.host.id, forwarded()], [BUILD_BOX, { models: ["faux/faux-1"] }]);
  const unknown = await at.between.ask(origin, request("app-36", { action: "create", title: "Anywhere", placement: { models: ["faux/*"], avoid: [GPU_BOX, BUILD_BOX, DEVICE] } }));
  assert.deepEqual([placed(unknown)!.host.id, forwarded()], [OLD_HOST, { models: ["faux/faux-1"] }], "a host that reports no hardware still qualifies, where no other does, and an older host is sent no avoid, which it would refuse");

  await assert.rejects(at.between.ask(origin, request("app-37", { action: "create", title: "Nowhere", placement: { gpu: true, avoid: [GPU_BOX] } })), refusal(409, /GPU box: is one placement avoids/));
  const named = await at.between.ask(origin, request("app-38", { action: "create", title: "Named", placement: { hosts: [DEVICE], models: ["faux/*"], minFreeDiskGb: 10 } }));
  assert.deepEqual([placed(named), (named as { model: { id: string } }).model.id], [undefined, "faux/faux-1"],
    "a named host takes a glob in models, and doesn't hold against itself a condition it doesn't report");
});

test("an empty placement keeps a sub-agent on a host with room, without asking another, and spreads what comes after by room, each one placed counting at once", async t => {
  const created: { device: string; body: Record<string, unknown> }[] = [];
  let now = Date.parse("2027-01-01T10:00:00Z");
  let lists = 0;
  const across = placing(created);
  const counting: NonNullable<BetweenHost["across"]> = { ...across, ask: async (...asked) => { if (asked[3] === "list") lists++; return across.ask(...asked); } };
  const at = await stand(t, { sandboxed: { sorigin: true, starget: true, schild1: true, schild2: true }, across: counting, hardware: { hardware: machine({ memoryBytes: 64 * GiB, freeMemoryBytes: 32 * GiB, load: [1, 1, 1] }), gpu: false }, now: () => now });
  const origin = at.sessions.get("sorigin")!;
  const place = async (id: string, more: Partial<SessionsToolRequest> = {}) => (await at.between.ask(origin, request(id, { action: "create", title: "Part", message: "Go", placement: {}, ...more })) as unknown as { placement: { host: { id: string }; reason: string; considered: number } }).placement;
  const first = await place("app-130");
  assert.deepEqual([first.host.id, first.considered, lists], [DEVICE, 1, 0], "this host has room, so no other is asked");
  assert.match(first.reason, /^this session's host has room for it/);
  assert.equal((await place("app-131")).host.id, DEVICE);
  const rest: { host: { id: string }; reason: string }[] = [];
  for (let index = 2; index < 6; index++) rest.push(await place(`app-13${index}`));
  assert.deepEqual(rest.map(item => item.host.id), [GPU_BOX, DEVICE, GPU_BOX, GPU_BOX],
    "then each goes where there is clearly more, though no host says yet that it works on those before, and never to the host without a sandbox, nor to the one that reports no hardware");
  assert.match(rest[0]!.reason, /^it has more room than this session's host: 4 free CPUs and 10 GB/);
  assert.equal(lists, 4, "the hosts are asked once for all of them");
  now += 31_000;
  await place("app-140");
  assert.equal(lists, 8, "and again half a minute later");
  await at.between.ask(origin, request("app-141", { action: "create", title: "Part", placement: { platform: "linux" } }));
  assert.equal(lists, 12, "conditions are always checked against what hosts say now");
  now += 61_000;
  for (const id of ["schild1", "schild2"]) at.sessions.delete(id);
  const avoiding = await place("app-142", { placement: { avoid: [GPU_BOX] } });
  assert.deepEqual([avoiding.host.id, lists], [DEVICE, 12], "leaving another host out asks none either, while this one has room");
  await place("app-143", { placement: { avoid: [DEVICE] } });
  assert.equal(lists, 16, "leaving this one out does");
});

test("an empty placement that no host qualifies for is answered as a create without one", async t => {
  const created: { device: string; body: Record<string, unknown> }[] = [];
  const at = await stand(t, { sandboxed: { sorigin: true, starget: true }, across: placing(created), hardware: { hardware: machine({ load: [1, 1, 1] }), gpu: false } });
  const outcome = async (id: string, more: Partial<SessionsToolRequest>) => at.between.ask(at.sessions.get("sorigin")!, request(id, { action: "create", title: "Part", modelId: "faux/gone", ...more }))
    .then(result => result, (error: unknown) => error instanceof Error ? error.message : String(error));
  const plain = await outcome("app-180", {});
  assert.equal(typeof plain, "string");
  assert.equal(await outcome("app-181", { placement: {} }), plain);
  assert.match(String(await outcome("app-182", { placement: { minCpus: 1 } })), /No host|no host/, "conditions say what each host lacks");
  assert.equal(created.length, 0);
});

test("sub-agents started at the same moment are placed one after another, so they spread too", async t => {
  const created: { device: string; body: Record<string, unknown> }[] = [];
  const at = await stand(t, { sandboxed: { sorigin: true, starget: true }, across: placing(created), hardware: { hardware: machine({ memoryBytes: 64 * GiB, freeMemoryBytes: 32 * GiB, load: [1, 1, 1] }), gpu: false } });
  const made = await Promise.all(Array.from({ length: 6 }, (_, index) => at.between.ask(at.sessions.get("sorigin")!, request(`app-17${index}`, { action: "create", title: "Part", placement: {} })))) as unknown as { placement: { host: { id: string } } }[];
  const on = (id: string) => made.filter(item => item.placement.host.id === id).length;
  assert.deepEqual([on(DEVICE), on(GPU_BOX), on(OLD_HOST)], [3, 3, 0], "as six started in turn");
});

test("an empty placement waits for no slow host, and a host that refuses leaves the sub-agent at home", async t => {
  const created: { device: string; body: Record<string, unknown> }[] = [];
  const across = placing(created);
  let slow = true;
  let lists = 0;
  const at = await stand(t, { sandboxed: { sorigin: true, starget: true }, hardware: { hardware: machine({ freeMemoryBytes: 2 * GiB }), gpu: false }, across: { ...across, ask: async (...asked) => {
    if (asked[3] === "create") throw new RunnerError(409, "That host: it is full");
    lists++;
    if (asked[0] === OLD_HOST && slow) await delay(60_000, undefined, { ref: false });
    return across.ask(...asked);
  } } });
  const started = Date.now();
  const made = await at.between.ask(at.sessions.get("sorigin")!, request("app-150", { action: "create", title: "Part", placement: {} })) as unknown as { session: { id: string }; placement: { host: { id: string }; reason: string } };
  assert.ok(Date.now() - started < 15_000);
  assert.deepEqual([made.session.id, made.placement.host.id, made.placement.reason], ["schild1", DEVICE, "GPU box refused it, so it stays on this session's host"]);
  slow = false;
  const before = lists;
  await at.between.ask(at.sessions.get("sorigin")!, request("app-152", { action: "create", title: "Part", placement: {} }));
  assert.ok(lists > before, "after a host failed, the next one asks the hosts anew");
  await assert.rejects(at.between.ask(at.sessions.get("sorigin")!, request("app-151", { action: "create", title: "Part", placement: { gpu: true } })), refusal(409, /it is full/), "what was asked for by conditions is refused as before");
});

test("on a person's own hosts the session's model is the same one under another provider's name, and nowhere else", async t => {
  const created: { device: string; body: Record<string, unknown> }[] = [];
  const across = placing(created);
  const renamed: NonNullable<BetweenHost["across"]> = { ...across, ask: async (...asked) => {
    const answer = await across.ask(...asked) as { models?: { id: string; provider: string; modelId: string; thinkingLevels?: string[] }[] };
    return asked[3] === "list" ? { ...answer, models: answer.models!.filter(model => model.provider === "faux").map(model => ({ ...model, id: "other/faux-1", provider: "other", thinkingLevels: ["low", "high"] })) } : answer;
  } };
  const standing = async (childModels: boolean) => {
    const at = await stand(t, { sandboxed: { sorigin: true, starget: true }, across: renamed, hardware: { hardware: machine({ freeMemoryBytes: 2 * GiB }), gpu: false }, childModels: { [WORKSPACE]: childModels } });
    at.host.view = async () => ({ busy: false, entries: [], conversations: [], agent: { ...faux, thinkingLevel: "high" } }) as unknown as SessionView;
    return at;
  };
  const place = async (at: Stand, id: string) => (await at.between.ask(at.sessions.get("sorigin")!, request(id, { action: "create", title: "Part", message: "Go", placement: {} })) as unknown as { placement: { host: { id: string }; reason: string } }).placement;
  const at = await standing(true);
  at.host.ownHosts = async () => new Set([DEVICE, GPU_BOX]);
  const own = await place(at, "app-160");
  const sent = created.at(-1)!.body.request as Record<string, unknown>;
  assert.deepEqual([own.host.id, sent.modelId, sent.thinkingLevel], [GPU_BOX, "other/faux-1", "high"], "named as that host names it, at the session's own level");
  assert.match(own.reason, /; it runs this session's model as other\/faux-1$/);
  const others = await standing(true);
  others.host.ownHosts = async () => new Set([DEVICE]);
  assert.equal((await place(others, "app-161")).host.id, DEVICE, "another member's host runs only the very same one");
  const fixed = await standing(false);
  fixed.host.ownHosts = async () => new Set([DEVICE, GPU_BOX]);
  assert.equal((await place(fixed, "app-162")).host.id, DEVICE, "and so does any, where the workspace keeps sub-agents on their parent's model");
});

test("a session held to an agent's tools is placed on its own host wherever that qualifies, however idle another is, and is told why where it doesn't", async t => {
  const created: { device: string; body: Record<string, unknown> }[] = [];
  const at = await stand(t, { sandboxed: { sorigin: false, starget: true }, across: placing(created), hardware: { hardware: machine(), gpu: false }, activity: { sorigin: "working", starget: "working" } });
  const origin = at.sessions.get("sorigin")!;
  const held: HostedSession = { ...origin, agent: { name: "reviewer", digest: "d".repeat(43), instructions: "", tools: ["read", "sessions"] } };
  const placed = (result: unknown) => (result as { placement?: { host: { id: string }; qualified: number } }).placement;
  const anywhere = { action: "create" as const, title: "Anywhere", placement: { models: ["faux/*"] } };
  assert.equal(placed(await at.between.ask(origin, request("app-60", anywhere)))!.host.id, BUILD_BOX, "a host with more room is chosen for a session of no agent");
  const own = placed(await at.between.ask(held, request("app-61", anywhere)))!;
  assert.deepEqual([own.host.id, own.qualified, created.length, at.started.length], [DEVICE, 1, 1, 1], "a held one starts on its own host, busier as it is");
  const listed = await at.between.ask(held, request("app-62", { action: "list" })) as unknown as { hosts: { id: string; agentMayStart: boolean }[] };
  assert.deepEqual(listed.hosts.filter(host => host.agentMayStart).map(host => host.id), [DEVICE], "and list says it may start sessions on no other");
  const gpu = await refused(at.between.ask(held, request("app-63", { action: "create", title: "Render", placement: { gpu: true } })));
  assert.equal(gpu[0], 409);
  assert.ok(gpu[1].includes("Host: no GPU its sessions can use (gpu true)") && gpu[1].includes(`GPU box: ${placementRefusals.hostLacks.held}`), gpu[1]);
  assert.match((await refused(at.between.ask(held, request("app-64", { action: "create", title: "There", placement: { hosts: [GPU_BOX] } }))))[1], /starts sessions on this host only/);
  assert.equal(created.length, 1);
});

test("a held session whose agent may start regular sessions starts one on the model and host it picks, and follows up on it", async t => {
  const created: { device: string; body: Record<string, unknown> }[] = [];
  const at = await stand(t, { sandboxed: { sorigin: true, starget: true, schild1: true }, across: placing(created), hardware: { hardware: machine(), gpu: false } });
  const origin = at.sessions.get("sorigin")!;
  const held = (starts?: string[]): HostedSession => ({ ...origin, agent: { name: "dispatcher", digest: "d".repeat(43), instructions: "", tools: ["read", "sessions"], ...(starts ? { starts } : {}) } });
  const create = (from: HostedSession, id: string, more: Partial<SessionsToolRequest> = {}) => at.between.ask(from, request(id, { action: "create", title: "The part", message: "Go", ...more })) as Promise<unknown> as Promise<{ session: { id: string }; agent?: unknown }>;
  const without = async (from: HostedSession) => ((await at.between.ask(from, request("app-120", { action: "list" }))) as unknown as { withoutAgent?: string }).withoutAgent;
  assert.deepEqual([await without(origin), await without(held()), await without(held(["builder"])), await without(held(["*"]))], [undefined, "inherited", "inherited", "regular"]);

  const here = await create(held(["*"]), "app-121", { modelId: "faux/faux-1", thinkingLevel: "low" });
  assert.deepEqual([here.agent, at.started.at(-1)], [undefined, { regular: true, sandboxed: true }]);
  await at.between.ask(held(["*"]), request("app-122", { targetSessionId: here.session.id, message: "Go on" }));
  await assert.rejects(at.between.ask(held(["*"]), request("app-123", { targetSessionId: "starget", message: "Push it" })), refusal(403, /no session with other tools act for it/), "a regular session it didn't start isn't its to steer");

  const far = await create(held(["*"]), "app-124", { placement: { hosts: [GPU_BOX] } });
  assert.equal(created.at(-1)!.device, GPU_BOX);
  await at.between.ask(held(["*"]), request("app-125", { targetSessionId: far.session.id, message: "Go on" }));
  await create(held(["*"]), "app-126", { placement: { gpu: true } });
  assert.equal(created.at(-1)!.device, GPU_BOX, "conditions may choose another host too");
  await assert.rejects(create(held(["builder"]), "app-127", { placement: { hosts: [GPU_BOX] } }), refusal(403, /starts sessions on this host only/));

  assert.deepEqual((await create(held(["*"]), "app-128", { workspace: OTHER })).agent, { name: "dispatcher", inherited: true }, "in another workspace it is still held");
  assert.equal(at.started.at(-1)!.regular, undefined);
});

test("a create that names an agent starts it on the first of its choices that can run now, with its model and level, and never on a host that would drop the agent", async t => {
  const created: { device: string; body: Record<string, unknown> }[] = [];
  const agent = (name: string, more: Partial<ListedWorkspaceAgent>): ListedWorkspaceAgent => ({ name, description: "", instructions: `You are ${name}.`, digest: name[0]!.repeat(43), runs: [faux], ...more });
  const claude = { provider: "anthropic", modelId: "claude-x" };
  const agents = [agent("builder", { description: "Builds", runs: [{ ...faux, host: BOS_HOST }, { ...faux, host: GPU_BOX }, faux] }), agent("claude", { runs: [claude] }), agent("old", { runs: [{ ...faux, host: OLD_HOST }] }),
    agent("scout", { tools: ["read"] }), agent("relay", { tools: ["read", "sessions"], starts: ["builder"] })];
  const at = await stand(t, { sandboxed: { sorigin: true, starget: true, schild1: true }, across: placing(created, [GPU_BOX, BUILD_BOX, BOS_HOST]), hardware: { hardware: machine(), gpu: false }, agents, childModels: { [OTHER]: true } });
  const origin = at.sessions.get("sorigin")!;
  const held = (starts?: string[]): HostedSession => ({ ...origin, agent: { name: "dispatcher", digest: "d".repeat(43), instructions: "", tools: ["read", "sessions"], ...(starts ? { starts } : {}) } });
  const create = (from: HostedSession, id: string, name: string, more: Partial<SessionsToolRequest> = {}) => at.between.ask(from, request(id, { action: "create", title: "The part", message: "Go", agent: name, ...more }));
  const forwarded = () => created.at(-1)!.body.request as Record<string, unknown>;

  const far = await create(held(["builder"]), "app-80", "builder") as unknown as { session: { id: string }; placement: { host: { id: string }; conditions: string } };
  assert.deepEqual([far.session.id, far.placement.host.id, far.placement.conditions], [`sfar.${GPU_BOX}`, GPU_BOX, "agent @builder"], "its first choice takes no session of this person, so its second starts it, on another host though the session is held");
  assert.deepEqual([forwarded().agent, forwarded().agentDigest, forwarded().modelId], ["builder", "b".repeat(43), "faux/faux-1"]);
  await at.between.ask(held(["builder"]), request("app-81", { targetSessionId: `sfar.${GPU_BOX}`, message: "Go on" }));
  assert.equal(created.length, 2, "and it follows up on the session it started there");
  await assert.rejects(at.between.ask(held(["builder"]), request("app-82", { targetSessionId: `sother.${GPU_BOX}`, message: "Push it" })), refusal(403, /only what changes nothing/), "but on no other there");
  const idle = await create(held(["builder"]), "app-100", "builder", { message: undefined }) as unknown as { session: { id: string }; message?: unknown };
  assert.equal(idle.message, undefined);
  const again = await at.again();
  at.between.close();
  await again.between.ask(held(["builder"]), request("app-101", { targetSessionId: idle.session.id, message: "Its task" }));
  await assert.rejects(again.between.ask({ ...held(["builder"]), id: "starget" }, request("app-102", { sessionId: "starget", admissionId: admission("starget", PERSON, "app-102"), targetSessionId: idle.session.id, message: "Push it" })),
    refusal(403, /only what changes nothing/), "a session started without a message is given its task by the one that started it, after a restart too, and by no other");

  await assert.rejects(create(held(), "app-83", "builder"), refusal(403, /starts @builder only once an owner or admin lists @builder among the agents @dispatcher may start/));
  await assert.rejects(create(held(), "app-84", "relay"), refusal(403, /lists @relay/), "nor one that would start it in its place");
  await create(held(), "app-85", "scout", { placement: { hosts: [DEVICE] } });
  assert.deepEqual(at.started.at(-1), { agent: { name: "scout", digest: "s".repeat(43) }, model: faux, sandboxed: true }, "one with no more tools than its own needs no leave");
  await assert.rejects(create(held(["builder"]), "app-86", "builder", { workspace: OTHER }), refusal(403, /no agent of another workspace/));

  const here = await create(held(["builder"]), "app-87", "builder", { placement: { hosts: [DEVICE] } }) as unknown as { session: { id: string }; agent: unknown };
  assert.deepEqual(here.agent, { name: "builder" });
  await at.between.ask(held(["builder"]), request("app-88", { targetSessionId: here.session.id, message: "Go on" }));
  at.sessions.set("stheirs", { ...hosted("stheirs"), agent: at.sessions.get(here.session.id)!.agent! });
  await assert.rejects(at.between.ask(held(["builder"]), request("app-89", { targetSessionId: "stheirs", message: "Push it" })), refusal(403, /no session with other tools act for it/), "a session of that agent it didn't start isn't its to steer");
  const plain = await at.between.ask(held(["builder"]), request("app-90", { action: "create", title: "No agent" })) as unknown as { agent: unknown };
  assert.deepEqual(plain.agent, { name: "dispatcher", inherited: true }, "a session started without one says whose instructions it has");

  const said = await refused(create(origin, "app-91", "old"));
  assert.deepEqual(said, [409, "@old can't run now: Old host needs a newer connector to run agents. Its choices are under Workspaces → the workspace → Agents."]);
  assert.match((await refused(create(origin, "app-92", "old", { placement: { hosts: [DEVICE] } })))[1], /Host isn't among the hosts it runs on/);
  await create(origin, "app-93", "claude");
  assert.deepEqual([created.at(-1)!.device, forwarded().modelId], [GPU_BOX, "anthropic/claude-x"]);
  assert.match((await refused(create(origin, "app-94", "claude", { placement: { minCpus: 999 } })))[1], /GPU box doesn't meet placement \(32 CPUs \(min_cpus 999\)\)/);
  assert.match((await refused(create(origin, "app-95", "scout", { placement: { hosts: [OLD_HOST] } })))[1], /Old host needs a newer connector/, "naming an older host doesn't get past that");
  for (const more of [{ modelId: "faux/faux-1" }, { thinkingLevel: "low" as const }, { placement: { models: ["faux/*"] } }]) await assert.rejects(create(origin, "app-96", "scout", more), refusal(400, /leave out model, thinking and placement models/));
  await assert.rejects(create(origin, "app-97", "nobody"), refusal(404, /no agent @nobody/));
  await assert.rejects(create(origin, "app-98", "Not one"), refusal(400, /An agent's name is/));
  await assert.rejects(create(origin, "app-98", "scout", { agentDigest: "s".repeat(43) }), refusal(400, /Invalid sessions request/));

  const names = async (from: HostedSession) => ((await at.between.ask(from, request("app-99", { action: "list" }))) as unknown as { agents: { name: string; create?: false }[] }).agents.filter(item => item.create !== false).map(item => item.name);
  assert.deepEqual(await names(origin), ["builder", "claude", "old", "scout", "relay"]);
  assert.deepEqual(await names(held(["builder"])), ["builder", "scout", "relay"]);
  assert.deepEqual(await names(held()), ["scout"]);

  const asked = { origin: { session: "sremote", title: "Remote", model: faux }, hops: 0, chain: [], sandboxed: true };
  for (const agentDigest of [undefined, "short"]) {
    await assert.rejects(at.between.across(PEER, PERSON, WORKSPACE, "create", { ...asked, request: { title: "Asked", agent: "builder", ...(agentDigest ? { agentDigest } : {}) } }), refusal(400, /names no agent as this host takes one/));
  }
  await at.between.across(PEER, PERSON, WORKSPACE, "create", { ...asked, request: { title: "Asked", agent: "builder", agentDigest: "b".repeat(43), modelId: "faux/faux-1" } });
  assert.deepEqual(at.started.at(-1)!.agent, { name: "builder", digest: "b".repeat(43) }, "the host that starts it is given the name and digest, and reads the agent itself");

  const fixed = await stand(t, { sandboxed: { sorigin: true }, agents, childModels: { [WORKSPACE]: false } });
  assert.match((await refused(fixed.between.ask(fixed.sessions.get("sorigin")!, request("app-1", { action: "create", title: "The part", agent: "scout" }))))[1], /runs the sessions agents start on their parent's model/);
});

test("a create whose placement no host meets is refused with what each host lacks, in the words the sub-agents extension reads", async t => {
  const created: { device: string; body: Record<string, unknown> }[] = [];
  const at = await stand(t, { sandboxed: { sorigin: false, starget: true }, across: placing(created), hardware: { hardware: machine(), gpu: false } });
  const origin = at.sessions.get("sorigin")!;
  const lacking = await refused(at.between.ask(origin, request("app-40", { action: "create", title: "Huge", placement: { gpu: true, minMemoryGb: 256 } })));
  assert.deepEqual(lacking, [409, placementRefusals.noHost("gpu true, min_memory_gb 256", [
    { name: "Host", lacks: ["no GPU its sessions can use (gpu true)", "16 GB of memory (min_memory_gb 256)"] },
    { name: "GPU box", lacks: ["64 GB of memory (min_memory_gb 256)"] },
    { name: "Build box", lacks: ["no GPU its sessions can use (gpu true)", "128 GB of memory (min_memory_gb 256)"] },
    { name: "Old host", lacks: ["reports no hardware (gpu true)", "reports no hardware (min_memory_gb 256)"] },
    { name: "Bo's host", lacks: [placementRefusals.hostLacks.sessions] },
  ])]);
  assert.match(subAgentNote(lacking[1])!, /^\[sub-agents\] No host met this sub-agent's conditions\. Relax the conditions you set/);
  assert.doesNotMatch(subAgentNote(lacking[1])!, /without a sandbox/);

  const fromSandbox = request("app-41", { sessionId: "starget", admissionId: admission("starget", PERSON, "app-41"), action: "create", title: "Arm", placement: { arch: "arm64" } });
  const sandboxed = await refused(at.between.ask(at.sessions.get("starget")!, fromSandbox));
  assert.ok(sandboxed[1].includes(`Build box: ${placementRefusals.hostLacks.sandbox}`), sandboxed[1]);
  assert.match(subAgentNote(sandboxed[1])!, /Conditions never place a sandboxed session's sub-agent on a host that runs sessions without a sandbox/);

  assert.deepEqual(await refused(at.between.ask(origin, request("app-42", { action: "create", title: "Disk", placement: { minFreeDiskGb: 10 } }))),
    [409, placementRefusals.unreported(["its free disk", "its hardware"], "min_free_disk_gb 10")], "a condition no host reports is refused as that");
  assert.match(subAgentNote(placementRefusals.unreported(["its free disk"], "min_free_disk_gb 10"))!, /No host met this sub-agent's conditions/);
  assert.deepEqual(await refused(at.between.ask(origin, request("app-43", { action: "create", title: "OpenAI", placement: { models: ["openai/*"] } }))),
    [409, placementRefusals.noHost("models openai/*", [...["Host", "GPU box", "Build box", "Old host"].map(name => ({ name, lacks: [placementRefusals.hostLacks.models as string] })),
      { name: "Bo's host", lacks: [placementRefusals.hostLacks.sessions] }])]);

  assert.deepEqual(await refused(at.between.ask(origin, request("app-44", { action: "create", title: "Here", placement: { hosts: [DEVICE], gpu: true } }))),
    [409, placementRefusals.noHost(`hosts ${DEVICE}, gpu true`, [{ name: "Host", lacks: ["no GPU its sessions can use (gpu true)"] }])], "a named host checks what it reports");
  assert.deepEqual(await refused(at.between.ask(origin, request("app-45", { action: "create", title: "Here", placement: { hosts: [DEVICE], models: ["openai/*"] } }))),
    [409, placementRefusals.noHost(`hosts ${DEVICE}, models openai/*`, [{ name: "Host", lacks: [placementRefusals.hostLacks.models] }])], "and offers a model that matches");
  assert.deepEqual(await refused(at.between.across(PEER, PERSON, WORKSPACE, "create",
    { origin: { session: "sremote", title: "Remote", model: faux }, hops: 0, chain: [], sandboxed: true, request: { title: "Asked", placement: { gpu: true } } })),
    [409, placementRefusals.noHost("gpu true", [{ name: "Host", lacks: ["no GPU its sessions can use (gpu true)"] }])], "so does a host another host asks");
  assert.match((await refused(at.between.ask(origin, request("app-46", { action: "create", placement: { minCpus: -1 } }))))[1], /placement sizes are numbers from 0/);
  assert.equal(created.length, 0, "nothing was started anywhere");

  const fixed = await stand(t, { sandboxed: { sorigin: false }, across: placing(created), childModels: { [WORKSPACE]: false } });
  const parentModel = await refused(fixed.between.ask(fixed.sessions.get("sorigin")!, request("app-47", { action: "create", placement: { models: ["anthropic/*"], gpu: true } })));
  assert.deepEqual(parentModel, [403, placementRefusals.childModels(false)], "a workspace that keeps sub-agents on their parent's model refuses models before any host is chosen");
  const state = new SubAgentsState();
  assert.match(state.observe({ toolName: "sessions", input: { action: "create" }, content: [{ type: "text", text: parentModel[1] }], isError: true }, readSettings(() => undefined))!,
    /models are left out of placement from now on/);
  assert.equal(state.modelsRefused, true);
});

const bounded = { timeout: 120_000 };

interface Hosting {
  mesh: HostMesh;
  directory: string;
  sessions: Map<string, HostedSession>;
  submitted: string[];
  config: Partial<HostConfig>;
  workspace: string;
  other: string;
  session(id: string, workspace: string, onHost?: boolean): HostedSession;
  ask(origin: HostedSession, requestId: string, change: Partial<SessionsToolRequest>): Promise<SessionsToolResult>;
  created(session: string): Promise<Record<string, unknown> | undefined>;
  allowed(done: (entries: Allowance[]) => boolean): Promise<Allowance[]>;
}

async function hosting(t: TestContext, options: { unsandboxed?: boolean } = {}): Promise<Hosting> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-between-host-")));
  if (process.platform !== "win32") await chmod(directory, 0o700);
  const sessions = new Map<string, HostedSession>();
  const outside = new Set<string>();
  const submitted: string[] = [];
  const view = { busy: false, entries: [], conversations: [] } as unknown as SessionView;
  const made = (id: string, workspace: string, owner: string, title: string, onHost: boolean): HostedSession => {
    const session = { id, workspace, owner, title, createdAt: new Date().toISOString(), model: faux };
    sessions.set(id, session);
    if (onHost) outside.add(id);
    return session;
  };
  const runtime: SessionRuntime = {
    sessions: async () => [...sessions.values()],
    session: async id => sessions.get(id),
    models: async () => [{ ...faux, name: "Faux" }],
    start: async start => made(start.id, start.workspace, start.owner.person, start.title, start.onHost === true),
    act: async (session, action) => {
      if (action !== "submit" && action !== "ask") return {};
      submitted.push(session);
      return { submissionId: `sub-${submitted.length}`, conversationId: "c", status: "accepted" };
    },
    view: async () => view,
    sandboxes: options.unsandboxed !== true,
    sandboxed: async id => options.unsandboxed !== true && !outside.has(id),
    close: async () => {},
  };
  const config: Partial<HostConfig> = {};
  const facet = { unsandboxed: options.unsandboxed === true, config: async () => ({ ...defaultHostConfig, ...config }) } as unknown as HostFacet;
  const mesh = await HostMesh.start(directory, { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000, name: "Host", host: facet, sessions: () => runtime });
  t.after(async () => {
    await mesh.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const authority = mesh.sessions.authority();
  return {
    mesh, directory, sessions, submitted, config, workspace: await mesh.logs.foundWorkspace("Team"), other: await mesh.logs.foundWorkspace("Other"),
    session: (id, workspace, onHost = false) => made(id, workspace, mesh.person, id, onHost),
    ask: (origin, requestId, change) => authority.crossSessions(origin,
      { sessionId: origin.id, actorId: mesh.person, admissionId: admission(origin.id, mesh.person, requestId), callId: `call-${requestId}`, action: "send", ...change } as SessionsToolRequest),
    created: async session => {
      const kept = JSON.parse(await readFile(join(directory, "mesh", "sessions", `${session}.json`), "utf8")) as { events: { action: string; detail?: Record<string, unknown> }[] };
      return kept.events.find(event => event.action === "session.created")?.detail;
    },
    allowed: async done => {
      for (let attempt = 0; attempt < 300; attempt++) {
        const entries = await readFile(join(directory, "mesh", "allowed.json"), "utf8").then(text => (JSON.parse(text) as { allowed: Allowance[] }).allowed, () => []);
        if (done(entries)) return entries;
        await delay(50);
      }
      throw new Error("Timed out waiting for the host's ledger");
    },
  };
}

test("a sandboxed workspace session's agent lists, reads and messages its owner's Personal sessions in a message the owner sent, and in no other, as it does today", bounded, async t => {
  const at = await hosting(t);
  const personal = at.mesh.person;
  const origin = at.session("sorigin", at.workspace);
  at.session("spersonal", personal, true);
  const relay = at.session("srelay", at.workspace);

  const listed = await at.ask(origin, "app-1", { action: "list" }) as { workspaces?: { id: string }[] };
  assert.ok(listed.workspaces?.some(item => item.id === personal), "list names the owner's Personal workspace among theirs");
  const there = await at.ask(origin, "app-1", { action: "list", workspace: personal }) as { sessions: { id: string; workspace?: string }[] };
  assert.deepEqual(there.sessions.map(item => [item.id, item.workspace === personal]), [["spersonal", true]], "list covers it");
  const read = await at.ask(origin, "app-1", { action: "read", targetSessionId: "spersonal" }) as { session: { workspace?: string } };
  assert.equal(read.session.workspace, personal, "read finds a session there by its ID alone");
  const sent = await at.ask(origin, "app-1", { action: "send", targetSessionId: "spersonal", message: "From a sandboxed session" }) as { message: { targetSessionId: string } };
  assert.deepEqual([sent.message.targetSessionId, at.submitted.at(-1)], ["spersonal", "spersonal"],
    "and send messages it, though it runs directly on the host and the asking session in the sandbox");

  const relayed = await at.ask(relay, "app-2", { targetSessionId: "sorigin", message: "Look in Personal" }) as { message: { id: string } };
  const unattended = `xs:${relayed.message.id}`;
  await assert.rejects(at.ask(origin, unattended, { action: "list", workspace: personal }), refusal(403, /only from a message the session's owner sent themselves/));
  await assert.rejects(at.ask(origin, unattended, { action: "read", targetSessionId: "spersonal" }), refusal(404, /no such session of this workspace/));
  await assert.rejects(at.ask(origin, unattended, { action: "send", targetSessionId: "spersonal", message: "From a relay" }), refusal(404, /no such session of this workspace/),
    "a message from another session reaches none of it");

  const ledger = await at.allowed(entries => entries.some(entry => entry.action === "reached:send"));
  assert.deepEqual(ledger.filter(entry => entry.action.startsWith("reached:"))
    .map(entry => [entry.action, entry.workspace === personal, entry.session ?? "", entry.fromWorkspace === at.workspace, entry.fromSession, entry.fromTitle, entry.count]).sort(),
    [["reached:list", true, "", true, "sorigin", "sorigin", 1], ["reached:read", true, "spersonal", true, "sorigin", "sorigin", 1], ["reached:send", true, "spersonal", true, "sorigin", "sorigin", 1]],
    "the host's ledger has each reach into Personal, counted, with the workspace and the session it came from");
});

test("a session an agent started directly on its host, asked for or beside its parent, or in another workspace, says so in its activity and in its host's ledger", bounded, async t => {
  const at = await hosting(t);
  const origin = at.session("sorigin", at.workspace);
  const id = (result: SessionsToolResult) => (result as { session: { id: string } }).session.id;
  const asked = id(await at.ask(origin, "app-1", { action: "create", title: "On the host", hostEnvironment: true, placement: { hosts: [at.mesh.device] } }));
  const inherited = id(await at.ask(at.sessions.get(asked)!, "app-2", { action: "create", title: "Beside it" }));
  const sandboxed = id(await at.ask(origin, "app-3", { action: "create", title: "In the sandbox" }));
  const elsewhere = id(await at.ask(origin, "app-4", { action: "create", title: "Over there", workspace: at.other }));
  const both = id(await at.ask(at.sessions.get(asked)!, "app-5", { action: "create", title: "Over there, on the host", workspace: at.other }));

  assert.deepEqual(await Promise.all([asked, inherited, sandboxed, elsewhere, both].map(session => at.created(session))), [
    { parent: "sorigin", fromTitle: "sorigin", hostEnvironment: "asked" },
    { parent: asked, fromTitle: "On the host", hostEnvironment: "inherited" },
    { parent: "sorigin", fromTitle: "sorigin" },
    { parent: "sorigin", fromTitle: "sorigin", fromWorkspace: at.workspace },
    { parent: asked, fromTitle: "On the host", hostEnvironment: "inherited", fromWorkspace: at.workspace },
  ], "session.created names the asking session, whether the session left the sandbox and how, and the workspace it was asked from where that is another");

  const ledger = await at.allowed(entries => entries.filter(entry => entry.action === "create").length >= 5);
  const marks = (session: string) => ledger.filter(entry => entry.action === "create" && entry.session === session)
    .map(entry => [entry.workspace === at.other ? "other" : "team", entry.hostEnvironment ?? "", entry.fromWorkspace === at.workspace ? "from team" : entry.fromWorkspace ?? "",
      entry.fromSession === asked ? "asked" : entry.fromSession ?? "", entry.fromTitle ?? ""]);
  assert.deepEqual([asked, inherited, sandboxed, elsewhere, both].map(marks), [
    [["team", "asked", "", "sorigin", "sorigin"]], [["team", "inherited", "", "asked", "On the host"]], [["team", "", "", "sorigin", "sorigin"]],
    [["other", "", "from team", "sorigin", "sorigin"]], [["other", "inherited", "from team", "asked", "On the host"]],
  ], "and so does the host's ledger of what it allowed, naming the asking session by its ID too");

  const { activity, total, dropped } = await at.mesh.sessions.agentActivity();
  assert.deepEqual([total, dropped], [4, undefined]);
  assert.deepEqual(activity.map(item => [item.action, item.workspaceName, item.sessionTitle, item.hostEnvironment ?? "", item.fromTitle]).sort(), [
    ["create", "Other", "Over there, on the host", "inherited", "On the host"], ["create", "Other", "Over there", "", "sorigin"],
    ["create", "Team", "Beside it", "inherited", "On the host"], ["create", "Team", "On the host", "asked", "sorigin"],
  ], "the app is told of each that left the sandbox or crossed workspaces, with names, and not of the one in the sandbox");
  assert.deepEqual(activity.filter(item => item.fromWorkspace).map(agentActivityLine).sort(), [
    "An agent in Team's session \u201cOn the host\u201d started the session \u201cOver there, on the host\u201d in Other, directly on this host, outside the sandbox, beside its parent there",
    "An agent in Team's session \u201csorigin\u201d started the session \u201cOver there\u201d in Other",
  ]);

  await at.mesh.sessions.review();
  let output = "";
  await meshMain(["allowed", "--all", "--state-dir", at.directory], text => { output += text; });
  assert.match(output, /^What this host allowed in the last seven days, most recent first, by the hour \(\d+\):\n/);
  assert.ok(output.includes(`\n    create in session ${both}, directly on this host, outside the sandbox (beside its parent there), asked from session ${asked} ("On the host") of workspace ${at.workspace}: 1 time`),
    output);
  assert.ok(output.includes(`\n    create in session ${sandboxed}, asked from session sorigin ("sorigin"): 1 time`), output);
  assert.ok(output.endsWith("\nIts logs refuse nothing it allowed in the last seven days.\n"), output);
  output = "";
  await meshMain(["allowed", "--state-dir", at.directory], text => { output += text; });
  assert.equal(output, "Nothing: this host's logs refuse nothing it allowed in the last seven days.\n", "without --all, it lists what the logs refuse, as before");

  at.sessions.delete(elsewhere);
  assert.ok((await at.mesh.sessions.agentActivity()).activity.map(agentActivityLine).includes("An agent in Team's session \u201csorigin\u201d started the session \u201cOver there\u201d in Other"),
    "a session that was deleted since is still named by the title it had");
});

test("a host lets agents start sessions directly on it by default, and refuses them, asked for or beside their parent, while its owner turns that off", bounded, async t => {
  const at = await hosting(t);
  const origin = at.session("sorigin", at.workspace);
  const outside = at.session("soutside", at.workspace, true);
  const id = (result: SessionsToolResult) => (result as { session: { id: string } }).session.id;
  const onHost = (result: SessionsToolResult) => (result as { hostEnvironment?: true }).hostEnvironment === true;
  const asked = { action: "create" as const, title: "On the host", hostEnvironment: true, placement: { hosts: [at.mesh.device] } };
  assert.equal(defaultHostConfig.agentHostSessions, true);
  assert.equal(onHost(await at.ask(origin, "app-1", asked)), true, "on by default, an agent starts one it asks for");
  assert.equal(onHost(await at.ask(outside, "app-1", { action: "create", title: "Beside it" })), true, "and one beside its own session on the host");

  at.config.agentHostSessions = false;
  const before = at.sessions.size;
  await assert.rejects(at.ask(origin, "app-2", asked), refusal(403, /owner turned off agents starting sessions directly on it.*host_environment false, or tell the person/));
  await assert.rejects(at.ask(outside, "app-2", { action: "create", title: "Beside it", message: "Go" }), refusal(403, /turned off agents starting sessions directly on it.*and this session runs there/));
  assert.equal(at.sessions.size, before, "and starts nothing");
  const kept = await at.ask(outside, "app-3", { action: "create", title: "In the sandbox", hostEnvironment: false });
  assert.equal(onHost(kept), false, "host_environment false still starts one in the sandbox");
  assert.deepEqual(await at.created(id(kept)), { parent: "soutside", fromTitle: "soutside" });
  assert.equal(onHost(await at.ask(origin, "app-4", { action: "create", title: "Sandboxed child" })), false, "and a sandboxed session's child is started as before");

  at.config.agentHostSessions = true;
  assert.equal(onHost(await at.ask(origin, "app-5", asked)), true, "turned on again, it starts one");
});

test("a session an agent started on a host without a sandbox says that it runs on the host, in its activity and in its host's ledger", bounded, async t => {
  const at = await hosting(t, { unsandboxed: true });
  const origin = at.session("sorigin", at.workspace);
  const id = (result: SessionsToolResult) => (result as { session: { id: string } }).session.id;
  const child = id(await at.ask(origin, "app-1", { action: "create", title: "Sub-task" }));
  const asked = id(await at.ask(origin, "app-2", { action: "create", title: "Asked for", hostEnvironment: true, placement: { hosts: [at.mesh.device] } }));
  const elsewhere = id(await at.ask(origin, "app-3", { action: "create", title: "Over there", workspace: at.other }));
  assert.deepEqual(await Promise.all([child, asked, elsewhere].map(session => at.created(session))), [
    { parent: "sorigin", fromTitle: "sorigin", hostEnvironment: "unsandboxed" },
    { parent: "sorigin", fromTitle: "sorigin", hostEnvironment: "unsandboxed" },
    { parent: "sorigin", fromTitle: "sorigin", hostEnvironment: "unsandboxed", fromWorkspace: at.workspace },
  ], "every session an agent starts there runs on the host, host_environment or not, and says so");
  const ledger = await at.allowed(entries => entries.filter(entry => entry.action === "create").length >= 3);
  assert.deepEqual(ledger.filter(entry => entry.action === "create").map(entry => [entry.hostEnvironment, entry.fromSession]), [["unsandboxed", "sorigin"], ["unsandboxed", "sorigin"], ["unsandboxed", "sorigin"]]);
  assert.deepEqual((await at.mesh.sessions.agentActivity()).activity.map(item => item.sessionTitle).sort(), ["Asked for", "Over there", "Sub-task"]);
});

test("the ledger keeps whether what it allowed left the sandbox or came from another workspace, and the list says so", async t => {
  const directory = await mkdtemp(join(tmpdir(), "mesh-between-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.parse("2026-12-17T10:00:00Z");
  const ledger = new AllowedLedger(join(directory, "allowed.json"), () => now);
  const item = { workspace: "w", person: "p", session: "s", action: "create" };
  ledger.record(item);
  ledger.record({ ...item, hostEnvironment: "asked" });
  ledger.record({ ...item, hostEnvironment: "inherited", fromWorkspace: "o" });
  ledger.record({ ...item, action: "reached:read", fromWorkspace: "o" });
  assert.equal(ledger.entries().length, 4, "each is an entry of its own");
  await ledger.review(() => Promise.resolve({ reason: "member" as const }));
  await ledger.flush();
  const listed = await new AllowedLedger(join(directory, "allowed.json"), () => now).listed();
  assert.deepEqual(listed.map(entry => [entry.action, entry.hostEnvironment ?? "", entry.fromWorkspace ?? ""]).sort(),
    [["create", "", ""], ["create", "asked", ""], ["create", "inherited", "o"], ["reached:read", "", "o"]], "and keeps them on the list, read back from its file");
  const lines = listed.map(allowedLine).sort();
  assert.match(lines.find(line => line.includes("(host_environment)"))!, /\n {4}create in session s, directly on this host, outside the sandbox \(host_environment\): 1 time/);
  assert.match(lines.find(line => line.includes("beside its parent"))!, /\n {4}create in session s, directly on this host, outside the sandbox \(beside its parent there\), asked from a session of workspace o: 1 time/);
  assert.match(lines.find(line => line.includes("an agent's"))!, /\n {4}an agent's read in workspace w in session s, asked from a session of workspace o: 1 time/);
  assert.match(lines.find(line => !line.includes("outside the sandbox") && !line.includes("an agent's"))!, /\n {4}create in session s: 1 time/, "one with neither reads as before");
});

test("what agents did keeps its seven days in the ledger: other requests don't push it out, no change of the logs takes it away, and past its own bound the list says so", async t => {
  const directory = await mkdtemp(join(tmpdir(), "mesh-between-agents-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "allowed.json");
  const start = Date.parse("2026-12-17T10:00:00Z");
  let now = start;
  const ledger = new AllowedLedger(path, () => now);
  const actions = async (from: AllowedLedger) => (await from.agents()).entries.map(entry => entry.action);
  ledger.record({ workspace: "w", person: "p", session: "s", action: "create", hostEnvironment: "asked", fromSession: "sa" });
  now += 1_000;
  ledger.record({ workspace: "w", person: "p", session: "s", action: "reached:read", fromWorkspace: "o", fromSession: "sa" });
  ledger.record({ workspace: "w", person: "p", session: "u", action: "create", fromSession: "sa" });
  for (let index = 0; index <= allowedLimits.entries; index++) {
    now += 1_000;
    ledger.record({ workspace: "w", person: "p", device: "d", session: `s${index}`, action: "view" });
  }
  assert.equal(ledger.entries().some(entry => entry.action !== "view"), false, "the busy host's other requests filled the ledger");
  assert.deepEqual(await actions(ledger), ["reached:read", "create"], "and what agents did is kept beside it, a session they started in the sandbox left out");
  assert.deepEqual((await ledger.kept()).slice(-2).map(entry => entry.action), ["reached:read", "create"], "--all lists it too");

  await ledger.review(() => Promise.resolve("gone"));
  assert.deepEqual([ledger.entries().length, await actions(ledger)], [0, ["reached:read", "create"]], "a session that was deleted leaves what agents did there");
  ledger.record({ workspace: "w", person: "p", session: "s", action: "reached:send", fromWorkspace: "o", fromSession: "sa" });
  assert.equal(await ledger.review(() => Promise.resolve({ reason: "member" as const })), 1);
  assert.deepEqual([(await ledger.listed()).length, await actions(ledger)], [1, ["reached:send", "reached:read", "create"]], "and so does a person who was removed, beside the list of what the logs refuse");
  await ledger.flush();
  assert.deepEqual(await actions(new AllowedLedger(path, () => now)), ["reached:send", "reached:read", "create"], "it is read back from the file");

  const file = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  delete file.agents;
  file.allowed = [{ workspace: "w", person: "p", action: "reached:list", fromWorkspace: "o", hour: "2026-12-17T10", first: new Date(start).toISOString(), last: new Date(start).toISOString(), count: 1 },
    { workspace: "w", person: "p", action: "view", hour: "2026-12-17T10", first: new Date(start).toISOString(), last: new Date(start).toISOString(), count: 1 }];
  const older = join(directory, "older.json");
  await writeFile(older, JSON.stringify(file));
  assert.deepEqual(await actions(new AllowedLedger(older, () => now)), ["reached:list"], "a file from before takes it from the entries it has");

  now = start + allowedLimits.keptMs + 500;
  assert.deepEqual(await actions(ledger), ["reached:send", "reached:read"], "each entry leaves after seven days");

  const busy = new AllowedLedger(join(directory, "busy.json"), () => now);
  const first = now;
  for (let index = 0; index < allowedLimits.agents + 2; index++) {
    now = first + index * 1_000;
    busy.record({ workspace: "w", person: "p", session: `s${index}`, action: "reached:read", fromWorkspace: "o" });
  }
  const { entries, dropped } = await busy.agents();
  assert.deepEqual([entries.length, entries.at(-1)!.session, dropped], [allowedLimits.agents, "s2", new Date(first + 1_000).toISOString()], "past the bound the oldest are dropped, and the latest dropped is known");
  await busy.flush();
  assert.equal((await new AllowedLedger(join(directory, "busy.json"), () => now).agents()).dropped, dropped);
  now = first + 1_000 + allowedLimits.keptMs;
  assert.equal((await busy.agents()).dropped, undefined, "for as long as it would have been kept");
});

test("a command reads a running host's large answer, such as a full ledger's, and says when one is too large rather than wait for it", async t => {
  const directory = await mkdtemp(join(tmpdir(), "mesh-between-control-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const folder = join(directory, "control");
  const answering = async (answer: (path: string) => Promise<unknown>) => {
    const asked = askHost(directory, { type: "allowed", all: true }, 10_000);
    asked.catch(() => {});
    for (;;) {
      const name = (await readdir(folder).catch(() => [])).find(item => item.endsWith(".ask.json"));
      if (name) {
        await answer(join(folder, name.replace(".ask.json", ".answer.json")));
        return asked;
      }
      await delay(10);
    }
  };
  const kept = Array.from({ length: allowedLimits.entries }, (_, index) => ({ session: `s${index}`, filler: "x".repeat(400) }));
  assert.ok(JSON.stringify(kept).length > 2 * 1024 * 1024);
  assert.equal((await answering(path => writeFile(path, JSON.stringify({ ok: true, value: { allowed: [], kept } }))) as { kept: unknown[] }).kept.length, kept.length);
  await assert.rejects(answering(async path => {
    await writeFile(path, "");
    await truncate(path, ANSWER_LIMIT + 1);
  }), (error: unknown) => error instanceof MeshError && error.status === 413 && /^The running host's answer is larger than 32 MiB/.test(error.message));

  const control = new MeshControl(directory, {} as never, {} as never);
  const sent = askHost(directory, { type: "name", name: "x".repeat(2 * 1024 * 1024) }, 10_000);
  sent.catch(() => {});
  for (let polled = 0; polled < 100 && !(await readdir(folder)).some(item => item.endsWith(".answer.json")); polled++) {
    await control.poll();
    await delay(10);
  }
  await assert.rejects(sent, (error: unknown) => error instanceof MeshError && error.status === 413 && /^What this command sends the running host is larger than 2 MiB/.test(error.message),
    "and a command too large for the host is refused as that");
});

test("the app reads how many entries there are and from when they were dropped, and an older host's answer without either", () => {
  const entry = { action: "list", person: "p", workspace: "w", fromWorkspace: "o", count: 1, first: "2026-12-17T10:00:00.000Z", last: "2026-12-17T10:00:00.000Z" };
  assert.deepEqual(parseAgentRecord({ activity: [entry], total: 340, dropped: "2026-12-16T10:00:00.000Z" }), { activity: [entry], total: 340, dropped: "2026-12-16T10:00:00.000Z" });
  assert.deepEqual(parseAgentRecord({ activity: [entry] }), { activity: [entry] });
  assert.deepEqual(parseAgentRecord({ activity: [entry], total: 0, dropped: "yesterday" }), { activity: [entry] });
  assert.deepEqual(parseAgentRecord({}), { activity: [] });
});

test("the ledger keeps the session that asked and a host without a sandbox, lists what it keeps most recent first, and the app reads each as a line", async t => {
  const directory = await mkdtemp(join(tmpdir(), "mesh-between-kept-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = Date.parse("2026-12-17T10:00:00Z");
  const ledger = new AllowedLedger(join(directory, "allowed.json"), () => now);
  const item = { workspace: "w", person: "p", session: "s", action: "reached:read", fromWorkspace: "o" };
  ledger.record({ ...item, fromSession: "sa", fromTitle: "Fix the parser" });
  ledger.record({ ...item, fromSession: "sa", fromTitle: "Fix the parser, renamed" });
  ledger.record({ ...item, fromSession: "sb", fromTitle: "Another" });
  now += 60_000;
  ledger.record({ workspace: "w", person: "p", session: "t", action: "create", hostEnvironment: "unsandboxed", fromSession: "sa", fromTitle: "Fix the parser" });
  ledger.record({ workspace: "w", person: "q", device: "d", session: "t", action: "view", grant: "collaborator" });
  await ledger.flush();
  const kept = await new AllowedLedger(join(directory, "allowed.json"), () => now).kept();
  assert.deepEqual(kept.map(entry => [entry.action, entry.fromSession ?? "", entry.fromTitle ?? "", entry.hostEnvironment ?? "", entry.count]), [
    ["create", "sa", "Fix the parser", "unsandboxed", 1], ["view", "", "", "", 1], ["reached:read", "sa", "Fix the parser, renamed", "", 2], ["reached:read", "sb", "Another", "", 1],
  ], "each asking session is an entry of its own, with its latest title, read back from the file, most recent first");
  assert.deepEqual(kept.map(keptLine), [
    "p\n    create in session t, on this host, which runs every session without a sandbox, asked from session sa (\"Fix the parser\"): 1 time, from 2026-12-17T10:01:00.000Z until 2026-12-17T10:01:00.000Z\n",
    "q, from device d\n    view in session t: 1 time, from 2026-12-17T10:01:00.000Z until 2026-12-17T10:01:00.000Z, with their session role collaborator\n",
    "p\n    an agent's read in workspace w in session s, asked from session sa (\"Fix the parser, renamed\") of workspace o: 2 times, from 2026-12-17T10:00:00.000Z until 2026-12-17T10:00:00.000Z\n",
    "p\n    an agent's read in workspace w in session s, asked from session sb (\"Another\") of workspace o: 1 time, from 2026-12-17T10:00:00.000Z until 2026-12-17T10:00:00.000Z\n",
  ]);
  await ledger.review(entry => Promise.resolve(entry.fromSession === "sb" ? { reason: "member" as const } : "allowed"));
  assert.match(allowedLine((await ledger.listed())[0]!), /an agent's read in workspace w in session s, asked from session sb \("Another"\) of workspace o: 1 time/, "and keeps it on the list");
  await ledger.flush();

  const older = JSON.parse(await readFile(join(directory, "allowed.json"), "utf8")) as { version: 1; allowed: Record<string, unknown>[] };
  older.allowed.push({ workspace: "w", person: "p", action: "reached:list", fromWorkspace: "o", hour: "2026-12-17T09", first: "2026-12-17T09:00:00.000Z", last: "2026-12-17T09:00:00.000Z", count: 1 },
    { workspace: "w", person: "p", action: "create", hostEnvironment: "elsewhere", hour: "2026-12-17T09", first: "2026-12-17T09:00:00.000Z", last: "2026-12-17T09:00:00.000Z", count: 1 });
  await writeFile(join(directory, "allowed.json"), JSON.stringify(older));
  const read = await new AllowedLedger(join(directory, "allowed.json"), () => now).kept();
  assert.deepEqual(read.at(-1), { workspace: "w", person: "p", action: "reached:list", fromWorkspace: "o", hour: "2026-12-17T09", first: "2026-12-17T09:00:00.000Z", last: "2026-12-17T09:00:00.000Z", count: 1 },
    "an older entry without the asking session still reads, and one with a mark it doesn't know is dropped");
  assert.deepEqual(read.map(entry => entry.fromSession ?? ""), ["sa", "", "sa", "sb", ""], "and what an agent did stays among them once the logs refuse it");

  const at = { count: 1, first: "2026-12-17T10:00:00.000Z", last: "2026-12-17T10:00:00.000Z" };
  const parsed = parseAgentActivities([
    { action: "list", person: "p", workspace: "wpersonal", workspaceName: "Personal", fromWorkspace: "o", ...at },
    { action: "send", person: "p", workspace: "wpersonal", session: "s9.host", fromWorkspace: "o", fromWorkspaceName: "Team", fromSession: "sa", fromTitle: "Fix the parser", ...at },
    { action: "read", person: "p", workspace: "wpersonal", fromWorkspace: "o", fromSession: "sa", ...at },
    { action: "create", person: "p", workspace: "w", workspaceName: "Team", session: "t", sessionTitle: "Sub-task", hostEnvironment: "inherited", fromSession: "sa", fromTitle: "Fix the parser", ...at },
    { action: "delete", person: "p", workspace: "w", ...at }, { action: "read", person: "p", workspace: "w", ...at, count: -1 }, { action: "read", person: "p", workspace: "w", ...at, fromTitle: "two\nlines" },
    { action: "create", person: "p", workspace: "w", hostEnvironment: "elsewhere", ...at }, "not an entry",
  ]);
  assert.deepEqual(parsed.map(agentActivityLine), [
    "An agent in a session of workspace o listed the sessions of Personal",
    "An agent in Team's session \u201cFix the parser\u201d sent a message to session s9.host of workspace wpersona",
    "An agent in workspace o's session sa read a session on another host of workspace wpersona",
    "An agent in Team's session \u201cFix the parser\u201d started the session \u201cSub-task\u201d, directly on this host, outside the sandbox, beside its parent there",
  ], "each reads as a line, from what it holds, and what isn't an entry is left out");
});
