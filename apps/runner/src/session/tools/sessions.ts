import { StringEnum } from "@earendil-works/pi-ai";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, int, num, obj, opt, str } from "@earendil-works/pi-schema";
import { crossSessionLimits, sessionsToolActions, sessionsWriteActions, type SessionsToolRequest, type SessionsToolResult } from "../../../../../packages/shared/src/cross-session.js";
import { accessModes, thinkingLevels } from "../../../../../packages/shared/src/types.js";
import { gpuVendors, placementWireFields } from "../../../../../packages/shared/src/hardware.js";
import { RunnerError } from "../../protocol.js";
import { text, type ToolContext } from "./context.js";

const WAIT_POLL_MS = 3000;
const SESSIONS_TOOL_DESCRIPTION = "Work with this workspace's other Pikibun sessions, as the person whose message you are working on, with exactly their permissions in each session. "
  + "action list: the sessions they can see (id, title, status, activity, their permissions, parent), the models create can use, with the thinking levels each offers and the host each runs on, the hosts that answered (description: what the host is for, in words its owner or this workspace's admins wrote, where it has one; whether you may start sessions there, sandbox, active sessions: those working or waiting there now, in every workspace; and, where the host reports its hardware, gpu: whether its sessions can use a GPU, and hardware: platform, arch, CPUs, memory and free memory, free disk, GPUs), whether this workspace lets create choose models (childModels), and the workspace's agents create can name (agents, create false where this session may not start one); "
  + "in a message of the session's owner, also their workspaces on this host (workspaces, this one marked current, create false where create starts none there on this session's host), where there are others. "
  + "read {session, limit?, message_id?}: a session's latest shared-conversation entries (a failed model turn with why, as far as the host tells); with message_id, also the outcome of a message this session sent it (status, done, reply). "
  + "search {query, limit?}: look through the workspace's earlier sessions they can read for what one did or decided: the words of query (all of them; \"quoted phrases\" kept whole) in titles and shared messages, "
  + "newest sessions first, with the matching messages' entry ids and an excerpt; read a session for the whole conversation. Sessions whose host is offline, or whose readers aren't this session's, are listed as skipped. "
  + "ask {session, message, notify?}: a read-only side question to that session's agent. "
  + "send {session, message, access?, notify?}: a message to that session's agent, as if typed in its chat (access read: inspect only; left out, it acts as that session's tools allow); refused while it is busy. "
  + "Where the result says existing (its title), this session didn't start that one, so the work joins that session's own conversation: tell the person so in this turn, naming the session and why you used it rather than a new one. "
  + "wait {session, message_id, timeout_seconds?}: block until a message this session sent finishes (default 300 seconds), then return its outcome and reply. "
  + "create {message?, title?, workspace?, agent?, model?, thinking?, placement?, host_environment?, access?, notify?}: start a new session for a sub-task, as the same person, and send it message. Where childModels allows, pick the model (one list returns) and thinking level (for its opening message, which its conversation keeps) to suit the sub-task: a capable model with more thinking for hard work, a fast one with less for simple work; what you leave out, and everything where childModels is off, is this session's current model and thinking level. "
  + "agent (a name list returns under agents) starts it as that agent of the workspace, with its instructions, tools, model and thinking level, on the first of its choices that can run now, on any host list shows or the one placement hosts names: "
  + "leave out model, thinking and placement models, and send its task as message, since its thinking level goes with the opening message alone. Where this session was itself started as an agent held to some tools, a session it starts without agent is that same agent, with the same instructions and tools (the result's agent says inherited), unless list says withoutAgent regular: then it is a regular session, held to no agent's tools, on the model and host you pick. "
  + "So where withoutAgent is inherited, name an agent it may start to hand work to a session that can do more; where list shows none, starting another session doesn't help: say that an owner or admin chooses what this agent may start (Workspaces → the workspace → Agents → May start). "
  + "Without agent and placement, the new session starts on this session's host. placement {hosts: [id]} starts it on that one host (its id, as list returns it). "
  + "Any other placement has this session's host choose: among the hosts list shows that you may start sessions on and that offer the model (model, any of placement models, or else this session's model, which on the person's own hosts may go by another provider's name), "
  + "those that meet every condition, and of them by room, the free CPUs and memory there is for each session at work: this session's host while it has enough, or else the one with clearly more. placement {} sets no condition, and placement {avoid: [ids]} leaves hosts out. "
  + "Nothing reads the descriptions for you: where one fits the task, name that host in hosts, and where one says to keep off, put it in avoid. Conditions: "
  + "{models?, gpu?, gpu_vendor?, gpu_memory_gb?, min_cpus?, min_memory_gb?, min_free_memory_gb?, min_free_disk_gb?, platform?, arch?}, such as {gpu: true, min_memory_gb: 32} for a task that needs a GPU; "
  + "models are model ids, provider/model, or globs such as anthropic/*, and any match qualifies, so name one model alone to insist on it. "
  + "A host that doesn't report what a condition asks about doesn't qualify, and a sandboxed session's conditions never choose a host that runs sessions without a sandbox (name it in hosts for that). "
  + "Where no host qualifies, create is refused with what each one lacks. The result's placement names the host chosen and why. With hosts, conditions are checked against that host's hardware where it reports it. "
  + "host_environment true runs the new session directly on its host, without the sandbox, as a person can start one, in a message a person sent or one from another session or a scheduled run: "
  + "with placement hosts naming that one host (its id, as list returns it), and only where they may start sessions on that host, it accepts them, and its owner lets agents start them (Machines → the host → Configuration). "
  + "Use it only when the message you work on asked for a session on the host itself. "
  + "Left out, a session started from one that itself runs on its host stays on that host, without the sandbox, where it lands on the same host in a message its owner sent and that host's owner lets agents start sessions on it (refused where they don't); host_environment false keeps it in the sandbox. "
  + "workspace (an id list returns under workspaces) starts the new session in another workspace of the session's owner instead of this one, with that workspace's settings, on this session's host or on the one host placement hosts names (list with that workspace shows its hosts; without agent there): "
  + "only in a message the owner sent themselves (not a collaborator's, nor one from another session or a scheduled run), and only when they asked for a session there. "
  + "Sessions of the owner's other workspaces: in a message the session's owner sent themselves (not a collaborator's, nor one from another session or a scheduled run, which reach only the sessions this one started there), "
  + "list, search, read, ask, send, wait, stop and archive reach them too, with exactly the owner's permissions in each: "
  + "list and search take workspace (an id list returns under workspaces) to cover that workspace instead of this one; read, ask, send, wait, stop and archive find a session of this host by its id alone, "
  + "and one on another host with workspace naming its workspace. Reach into another workspace only when the person asked for it. "
  + "stop {session}: stop that session's current work. archive {session}: archive a session they own or, as the workspace's owner or an admin, any of its sessions. "
  + "With notify, Pikibun sends this session the outcome as a new message once the other session finishes. Delivered messages start with a line naming this session and the sender; "
  + "chains of messages stop after 3 hops and never loop back to a session they came from, except that a session can send to or ask the one that started it (its parentSessionId in list): "
  + "for a question or progress it needs before you finish, as your final reply already reaches it where it asked for notify. "
  + "Where the workspace's sessions run on several hosts, list and search cover every host that answers and lets this one act for the person (the others are listed under unreached, with why); "
  + "a session on another host has that host after a dot in its id: name it exactly so, and create starts a session on another host where placement hosts names that one host. "
  + "Involve other sessions only when the user asked for it or clearly expects it.";

export function placementRequest(value: unknown): SessionsToolRequest["placement"] | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RunnerError(400, "placement is an object of conditions");
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    const field = (placementWireFields as Record<string, string>)[key];
    if (!field) throw new RunnerError(400, `placement takes no ${key}; it takes ${Object.keys(placementWireFields).join(", ")}`);
    result[field] = item;
  }
  return result as SessionsToolRequest["placement"];
}

export function sessionsTool(context: ToolContext): ToolRegistration {
  const { binding, calls, config } = context;
  return defineTool({ name: "sessions", description: SESSIONS_TOOL_DESCRIPTION,
    executionMode: "sequential", parameters: obj({
    action: StringEnum(sessionsToolActions), session: opt(str()), message: opt(str()),
    access: opt(StringEnum(accessModes)), notify: opt(bool()), title: opt(str()), agent: opt(str()), model: opt(str()),
    thinking: opt(StringEnum(thinkingLevels)), message_id: opt(str()),
    placement: opt(obj({
      hosts: opt(arr(str())), avoid: opt(arr(str())), models: opt(arr(str())), gpu: opt(bool()), gpu_vendor: opt(StringEnum(gpuVendors)), gpu_memory_gb: opt(num({ minimum: 0 })),
      min_cpus: opt(int({ minimum: 1 })), min_memory_gb: opt(num({ minimum: 0 })), min_free_memory_gb: opt(num({ minimum: 0 })), min_free_disk_gb: opt(num({ minimum: 0 })),
      platform: opt(str()), arch: opt(str()),
    })),
    host_environment: opt(bool()),
    workspace: opt(str()),
    limit: opt(int({ minimum: 1, maximum: crossSessionLimits.readEntries })),
    query: opt(str({ maxLength: crossSessionLimits.queryChars })),
    timeout_seconds: opt(int({ minimum: 1, maximum: crossSessionLimits.waitSeconds })),
  }, { open: true }), execute: async (args, api) => {
    await context.requireSessionTool("sessions");
    const attribution = await calls.actor(api, true);
    const fields = Object.fromEntries(Object.entries({ targetSessionId: args.session, message: args.message, access: args.access, notify: args.notify, title: args.title, agent: args.agent?.replace(/^@/, ""),
      modelId: args.model, thinkingLevel: args.thinking, placement: placementRequest(args.placement), hostEnvironment: args.host_environment, workspace: args.workspace, messageId: args.message_id,
      limit: args.limit, query: args.query })
      .filter(([, value]) => value !== undefined)) as
      Omit<SessionsToolRequest, "sessionId" | "actorId" | "admissionId" | "callId" | "action">;
    if (Object.values(fields).some(value => typeof value === "string" && value.includes("\0"))) throw new RunnerError(400, "Sessions tool fields must not contain NUL characters");
    const wait = args.action === "wait";
    if (wait && (fields.targetSessionId === undefined || fields.messageId === undefined)) throw new RunnerError(400, "wait takes session and message_id, as ask, send or create returned them");
    if (!wait && args.timeout_seconds !== undefined) throw new RunnerError(400, "Only wait takes timeout_seconds");
    const state = await context.metadata();
    const run = state.runs[state.toolActors[String(api.taskId)]!.runKey]!;
    if (!run.admissionId) throw new RunnerError(403, "The sessions tool needs a write message");
    const request = { action: wait ? "read" as const : args.action as Exclude<typeof args.action, "wait">,
      ...(wait ? { targetSessionId: fields.targetSessionId, messageId: fields.messageId, limit: 1, ...(fields.workspace !== undefined ? { workspace: fields.workspace } : {}) } : fields) };
    await calls.check(api, "sessions", { write: sessionsWriteActions.includes(args.action) });
    await context.authorize(run.initiatedBy, "write");
    const base = { sessionId: binding.session.id, actorId: run.initiatedBy, admissionId: run.admissionId, callId: String(api.taskId), ...(run.unattended ? { unattended: true as const } : {}) };
    const broker = async (): Promise<SessionsToolResult> => {
      const result = config.crossSessions ? await config.crossSessions({ ...base, ...request }) : await context.operations.internalBroker("sessions", { ...base, ...request }) as SessionsToolResult;
      if (!("consent" in result)) return result;
      throw new RunnerError(403, `${result.reason} The session's owner can let content pass between sessions whose readers differ under the session's Details. Nothing was sent or read.`);
    };
    if (!wait) return text({ ...attribution, ...await broker() });
    const checkpoint = api.checkpoint as { deadline?: unknown } | undefined;
    if (api.wake !== undefined && !Number.isFinite(checkpoint?.deadline)) throw new RunnerError(500, "This wait lost its place; call wait again");
    const deadline = api.wake === undefined ? api.now() + (args.timeout_seconds ?? crossSessionLimits.defaultWaitSeconds) * 1000 : checkpoint!.deadline as number;
    const result = await broker();
    const done = "outcome" in result && result.outcome?.done === true;
    if (done || api.now() + WAIT_POLL_MS > deadline) {
      const { entries: _entries, ...shown } = result as Extract<SessionsToolResult, { entries: unknown }>;
      return text({ ...attribution, ...shown, ...(done ? {} : { timedOut: true }) });
    }
    return { kind: "sleep", checkpoint: { deadline }, until: api.now() + WAIT_POLL_MS };
  } });
}
