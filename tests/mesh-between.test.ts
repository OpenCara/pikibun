import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordingUnattended, SessionsBetween, UnattendedRuns, type BetweenHost } from "../apps/runner/src/mesh/between.js";
import { admission, type HostedSession } from "../apps/runner/src/mesh/runtime.js";
import { crossSessionLimits, type SessionsToolRequest } from "../packages/shared/src/cross-session.js";
import { permissions, type SessionView } from "../packages/shared/src/types.js";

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
  started: { sandboxed?: true; onHost?: "asked" | "inherited" }[];
  sessions: Map<string, HostedSession>;
  again(): Promise<Stand>;
}

const hosted = (id: string, workspace = WORKSPACE): HostedSession => ({ id, workspace, owner: PERSON, title: id, createdAt: new Date(0).toISOString(), model: faux });

async function stand(t: TestContext, options: { sandboxed: Record<string, boolean | undefined>; sandboxes?: boolean; submit?: () => never; directory?: string; childModels?: Record<string, boolean>;
  across?: BetweenHost["across"] }): Promise<Stand> {
  const directory = options.directory ?? await mkdtemp(join(tmpdir(), "mesh-between-"));
  if (!options.directory) t.after(() => rm(directory, { recursive: true, force: true }));
  const sessions = new Map(["sorigin", "starget"].map(id => [id, hosted(id)]));
  const parents = new Map<string, string>();
  const archived = new Set<string>();
  const submitted: Stand["submitted"] = [];
  const started: Stand["started"] = [];
  let made = 0;
  const view = { busy: false, entries: [], conversations: [] } as unknown as SessionView;
  const host = recordingUnattended({
    device: DEVICE,
    now: () => Date.now(),
    listed: async workspace => [...sessions.values()].filter(session => session.workspace === workspace),
    all: async () => [...sessions.values()],
    workspaces: async person => [{ id: WORKSPACE, name: "Team" }, ...(person === PERSON ? [{ id: OTHER, name: "Other" }] : [])],
    reads: async person => [{ id: WORKSPACE, name: "Team" }, ...(person === PERSON ? [{ id: OTHER, name: "Other" }, { id: "r".repeat(43), name: "Read only" }] : [])],
    session: async id => sessions.get(id),
    workspace: async session => session.workspace,
    permissions: async (person, session) => (session.workspace === NOWHERE ? [] : session.id === "sviewed" ? ["read" as const]
      : person === PERSON || session.workspace === WORKSPACE ? [...permissions] : []),
    kept: async session => ({ title: session.title, archived: archived.has(session.id), ...(parents.has(session.id) ? { parent: parents.get(session.id)! } : {}) }),
    view: async () => view,
    submit: async (session, _person, _mode, input) => {
      options.submit?.();
      submitted.push({ session: session.id, requestId: input.requestId });
      return { submissionId: `sub-${submitted.length}`, conversationId: "c", status: "accepted" };
    },
    stop: async () => 0,
    archive: async session => { archived.add(session.id); },
    start: async (origin, _person, input) => {
      started.push({ ...(input.sandboxed ? { sandboxed: input.sandboxed } : {}), ...(input.onHost ? { onHost: input.onHost } : {}) });
      const child = hosted(`schild${++made}`, origin.workspace);
      sessions.set(child.id, child);
      if (origin.id) parents.set(child.id, origin.id);
      return child;
    },
    sandboxed: async session => (session ? options.sandboxed[session.id] : options.sandboxes ?? true),
    models: async () => [{ ...faux, name: "Faux" }],
    childModels: async session => options.childModels?.[session.workspace] ?? true,
    takes: async () => true,
    name: async () => "Ana",
    admission: (session, person, requestId) => admission(session, person, requestId),
    host: async () => ({ name: "Host", owner: PERSON, sandboxed: options.sandboxes ?? true }),
    report: () => {},
    ...(options.across ? { across: options.across } : {}),
  }, new UnattendedRuns(directory));
  const between = new SessionsBetween(directory, host);
  t.after(() => between.close());
  return { between, host, directory, submitted, started, sessions, again: () => stand(t, { ...options, directory }) };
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
  assert.deepEqual([at.sessions.get(child)!.workspace, at.started.at(-1), at.submitted.at(-1)!.session], [OTHER, { sandboxed: true }, child],
    "it starts there, in the sandbox as a sandboxed session's child does, and gets the message");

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
  await assert.rejects(at.between.ask(origin, request("app-15", { action: "create", workspace: OTHER, placement: { hosts: [PEER] } })), refusal(400, /starts on this session's host/));
  await assert.rejects(at.between.ask(origin, request("app-15", { action: "create", workspace: OTHER, modelId: "faux/faux-1" })), refusal(403, /That workspace runs the sessions agents start on their parent's model/),
    "that workspace's settings decide");
  const here = await at.between.ask(origin, request("app-15", { action: "create", workspace: WORKSPACE, modelId: "faux/faux-1" })) as { session: { id: string; workspace?: string } };
  assert.deepEqual([at.sessions.get(here.session.id)!.workspace, here.session.workspace], [WORKSPACE, undefined], "naming this workspace starts it here");
  await at.between.across(PEER, PERSON, WORKSPACE, "create", { origin: { session: "sremote", title: "Remote", model: faux }, hops: 0, chain: [], sandboxed: true, request: { title: "Asked", workspace: OTHER } });
  assert.equal([...at.sessions.values()].at(-1)!.workspace, WORKSPACE, "another host's agent starts a session in the workspace it asked in only");

  const rows = (summaries: { id: string; workspace?: string }[]) => summaries.map(item => `${item.id} ${item.workspace ?? "here"}`).sort();
  const connections = await at.between.connections(origin, PERSON);
  assert.deepEqual(rows(connections.children), [`${child} ${OTHER}`, `${here.session.id} here`]);
  assert.ok(connections.messages.some(item => item.kind === "create" && item.targetSessionId === child && item.otherTitle === child));
  const back = (await at.between.connections(at.sessions.get(child)!, PERSON)).parent;
  assert.deepEqual([back?.id, back?.workspace], ["sorigin", WORKSPACE], "the session started there names the one that started it");
  assert.deepEqual(rows((await at.between.connections(origin, COLLABORATOR)).children), [`${here.session.id} here`], "to those who may read it there only");

  assert.deepEqual(await at.between.ask(origin, request("app-16", { action: "archive", targetSessionId: child })), { archived: child });
});
