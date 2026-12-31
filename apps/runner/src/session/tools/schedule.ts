import { StringEnum } from "@earendil-works/pi-ai";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import { accessModes, scheduleToolActions, scheduleToolRunIns, thinkingLevels, type ScheduleToolRequest, type ScheduleToolResult } from "../../../../../packages/shared/src/types.js";
import { RunnerError } from "../../protocol.js";
import { text, type ToolContext } from "./context.js";

export function scheduleTool(context: ToolContext): ToolRegistration {
  const { binding, calls, config } = context;
  return defineTool({ name: "schedule", description: "Manage scheduled prompts: messages Pikibun sends on a cron schedule, as the session owner, so work happens on its own (a nightly check, a weekly report). Use it when the user asks to do something every hour, day or week, or at a later time. action list takes nothing and returns this session's schedules, those made from it, and the owner's other schedules in the workspace, with the owner's schedules kept in the workspace's Schedules as workspaceSchedules; create takes message (what the agent is told each time) and cron (five fields: minute hour day-of-month month day-of-week, such as '0 9 * * 1-5'; runs at least 5 minutes apart), and optionally name, time_zone (IANA, such as Europe/Berlin; UTC otherwise, so ask the user for theirs when the time of day matters), access (auto, the default: each run acts with the session's tools; read: each run only inspects), run_in (session, the default: each run prompts this session's agent, and is skipped while it is busy; child: a workspace schedule made from this session: each run starts a new session under this one, as the owner, with the message as its opening message, so this session is never prompted and its own work goes on, and it keeps running once this session is archived; workspace: a schedule kept in the workspace's Schedules (Workspaces), as one made there, tied to no session: each run starts a new session of its own on this session's host, as the owner; use it when the person asks for a schedule in the workspace rather than this session; update and delete reach it by its id, without run_in), one_shot (for child runs: true, the default, archives each new session once its run is done, unless someone sent it a message of their own; false keeps it open), model and thinking (for child and workspace runs only, refused for run_in session, and only where the workspace lets agents choose, as sessions list's childModels says: the model id, one sessions list returns, and the reasoning level each new session starts on, checked as sessions create checks them, so a light job can run on a fast model and a hard one on a capable model thinking more; left out, this session's current model and reasoning level; on update an empty string goes back to this session's; a run whose model is gone starts on this session's and says why in lastError) and enabled; update takes id, one list returns, and only the fields to change (switching run_in to session clears model and thinking; only one made from this session can switch to it; a workspace schedule stays one); delete takes id. Only the session owner's messages can use it. A run due while the agent is busy is skipped, unless it runs in a new session. The owner sees and edits this session's in the session panel's Schedules tab, and those that run in new sessions in the workspace's Schedules (Workspaces), where its owners and admins can change them too.", parameters: obj({
    action: StringEnum(scheduleToolActions), id: opt(str()), message: opt(str()), cron: opt(str()),
    time_zone: opt(str()), name: opt(str()), access: opt(StringEnum(accessModes)), run_in: opt(StringEnum(scheduleToolRunIns)), one_shot: opt(bool()),
    model: opt(str()), thinking: opt(StringEnum([...thinkingLevels, ""])), enabled: opt(bool()),
  }, { open: true }), execute: async (args, api, _call) => {
    await context.requireSessionTool("schedule");
    const attribution = await calls.actor(api, true);
    const cleared = (value: string | undefined) => value === "" ? null : value;
    const fields = Object.fromEntries(Object.entries({ scheduleId: args.id, name: args.name, cron: args.cron, timeZone: args.time_zone, content: args.message,
      access: args.access, runIn: args.run_in, oneShot: args.one_shot, modelId: cleared(args.model), thinkingLevel: cleared(args.thinking), enabled: args.enabled })
      .filter(([, value]) => value !== undefined)) as Omit<ScheduleToolRequest, "sessionId" | "actorId" | "admissionId" | "callId" | "action">;
    if (Object.values(fields).some(value => typeof value === "string" && value.includes("\0"))) throw new RunnerError(400, "Schedule fields must not contain NUL characters");
    const state = await context.metadata();
    const run = state.runs[state.toolActors[String(api.taskId)]!.runKey]!;
    if (run.initiatedBy !== binding.owner.id) throw new RunnerError(403, "Only the session owner's messages schedule prompts. Ask the owner to send this request, or to add it in the Schedules tab or the workspace's Schedules.");
    if (!run.admissionId) throw new RunnerError(403, "Scheduling needs a write message");
    await calls.check(api, "schedule", { write: args.action !== "list" });
    await context.authorize(run.initiatedBy, "write");
    const request: ScheduleToolRequest = { sessionId: binding.session.id, actorId: run.initiatedBy, admissionId: run.admissionId, callId: String(api.taskId),
      action: args.action, ...fields, ...(run.unattended ? { unattended: true } : {}) };
    const result = config.schedules ? await config.schedules(request) : await context.operations.internalBroker("schedules", request) as ScheduleToolResult;
    return text({ ...attribution, ...result });
  } });
}
