import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { StringEnum } from "@earendil-works/pi-ai";
import { defineTool, type ToolExecutionResult, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { computerActCommands, computerCommands, computerHelp, computerLimits, computerLookedAfter, computerOwnWords, computerReadCommands, computerRequest, computerUnavailableText, type ComputerRequest } from "../../../../../packages/shared/src/computer.js";
import { EXTENSION_ARGUMENTS_SHOWN, type ExtensionToolOperation } from "../../../../../packages/shared/src/types.js";
import { ComputerWindows, desktopBusy, desktopTurns, envelopeOf, lookResult, type DesktopHolder } from "../../computer-desktop.js";
import { runComputer, type ComputerAnswer } from "../../computer-driver.js";
import { CONNECTOR_ENVIRONMENT } from "../../connector-environment.js";
import { conversationImageLimits, prepareImage } from "../../images.js";
import { RunnerError } from "../../protocol.js";
import { commandText, type ToolContext } from "./context.js";

const description = "See and control the desktop of the session's host, the computer its owner uses, with agent-desktop: apps and windows, through the system's accessibility tree. "
  + `command is one of agent-desktop's and args its arguments as a list, without a shell. To look: ${computerReadCommands.join(", ")}. To act: ${computerActCommands.join(", ")}. `
  + "Work in a loop: list-windows for the window's id; snapshot [\"--window-id\", \"<id>\", \"-i\", \"--compact\"] for its elements as JSON, each with a ref such as @s8f3k2p9:e8; "
  + "act on a ref, such as click [\"@s8f3k2p9:e8\"], type [\"@s8f3k2p9:e3\", \"text\"], set-value or select. The answer to an action on a window has after: the window as it is then, with new refs, so check there that it worked "
  + "and act on those refs next. Where after says unseen, or the change takes longer, look yourself (wait, then snapshot). look: false leaves after out, for one of several quick steps whose result you check at the end. "
  + "find [\"--window-id\", \"<id>\", \"--role\", \"button\", \"--name\", \"Save\"] looks for one element, wait [\"--window\", \"<title>\"] waits, press [\"ctrl+s\", \"--app\", \"<app>\"] sends keys, "
  + "launch [\"<app>\"] starts an app, and screenshot [\"--window-id\", \"<id>\"] answers with the image, for what the tree doesn't say. Any command with args [\"--help\"] lists its options. "
  + "Commands work in the background, without moving the pointer or taking the focus from the person; headed: true lets one use the real pointer, keyboard and focus, which interrupts them: "
  + "only where the background way was refused (POLICY_DENIED) and the task needs it. Retry a failed command only where its error.disposition.retry is safe, and after one that is delivered_unverified see in after whether it worked rather than repeat it. "
  + "One session at a time acts on the desktop: while another one's message is at work there, an action is refused, and looking still works. "
  + "It works only for the host's owner, in a session of theirs that runs on the host itself, and only for a message they sent themselves or a schedule whose prompt they wrote.";

export function computerEnvironment(base: NodeJS.ProcessEnv, privateNames: readonly string[] = []): NodeJS.ProcessEnv {
  const excluded = new Set(privateNames.map(name => name.toUpperCase()));
  return Object.fromEntries(Object.entries(base).filter(([name]) => !CONNECTOR_ENVIRONMENT.test(name) && !excluded.has(name.toUpperCase())));
}

const SETTLE_MS = 300;
const LOOK_SECONDS = 20;

async function lookAfter(target: string[], run: (request: ComputerRequest, seconds: number) => Promise<ComputerAnswer>, windows: ComputerWindows, signal: AbortSignal | undefined): Promise<Record<string, unknown>> {
  try {
    await delay(SETTLE_MS, undefined, signal ? { signal } : {});
    const request: ComputerRequest = { command: "snapshot", args: [...target, "-i", "--compact"], headed: false };
    const answer = await run(request, LOOK_SECONDS);
    const envelope = envelopeOf(answer.text);
    windows.note(request, envelope);
    return lookResult(envelope, answer.text.length);
  } catch (error) {
    return { unseen: `The window wasn't read after this: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function desktopHolder(context: ToolContext, taskId: string): Promise<DesktopHolder> {
  const { id, title, workspaceId } = context.binding.session;
  const run = (await context.metadata()).toolActors[taskId]?.runKey ?? "";
  return { session: id, workspace: workspaceId, title, run, working: async () => ["admitting", "running"].includes((await context.metadata()).runs[run]?.status ?? "") };
}

export function computerTool(context: ToolContext): ToolRegistration {
  const { calls, hostCommands } = context;
  const windows = new ComputerWindows();
  return defineTool({ name: "computer", description, executionMode: "sequential",
    parameters: obj({
      command: StringEnum([...computerCommands]),
      args: opt(arr(str(), { maxItems: computerLimits.arguments })),
      headed: opt(bool()),
      look: opt(bool()),
      timeout_seconds: opt(int({ minimum: computerLimits.timeoutSeconds.min, maximum: computerLimits.timeoutSeconds.max })),
    }),
    execute: async (args, api, call): Promise<ToolExecutionResult> => {
      await context.requireSessionTool("computer");
      let request: ComputerRequest;
      try { request = computerRequest({ command: args.command, ...(args.args ? { args: args.args } : {}), ...(args.headed !== undefined ? { headed: args.headed } : {}) }); }
      catch (error) { throw new RunnerError(400, `${error instanceof Error ? error.message : "Invalid computer call"}. Nothing ran.`); }
      const attribution = await calls.actor(api, true);
      const { ownerId, connectorOwnerId } = hostCommands.session;
      if (!connectorOwnerId || ownerId !== connectorOwnerId || attribution.initiatedBy !== connectorOwnerId) {
        throw new RunnerError(403, `${computerUnavailableText("owner")} Nothing ran.`);
      }
      await calls.check(api, "computer", { write: true });
      if (!await calls.ownWords(api)) throw new RunnerError(403, computerOwnWords);
      const unavailable = context.computerUnavailable();
      const driver = unavailable ? undefined : context.computerDriver();
      if (!driver) throw new RunnerError(400, `${computerUnavailableText(unavailable ?? "missing")} Nothing ran.`);
      const acts = (computerActCommands as readonly string[]).includes(request.command) && !computerHelp(request.args);
      const holder = await desktopHolder(context, String(api.taskId));
      if (acts) {
        const busy = await desktopTurns.take(holder);
        if (busy) throw new RunnerError(409, desktopBusy(busy, holder.workspace));
      }
      const { limits } = await calls.commandOptions(args.timeout_seconds ?? computerLimits.timeoutSeconds.default);
      const json = JSON.stringify(request);
      const operation: ExtensionToolOperation = { kind: "extension.tool", source: "piki:computer", tool: "computer",
        arguments: json.length > EXTENSION_ARGUMENTS_SHOWN ? `${json.slice(0, EXTENSION_ARGUMENTS_SHOWN)}…` : json, digest: createHash("sha256").update(json).digest("hex") };
      const record = await context.operations.run(attribution.initiatedBy, operation, String(api.taskId), { hostChecked: true }, call.abortSignal);
      if (record.status !== "executing") throw new RunnerError(409, record.result ?? "The call didn't run.");
      const settle = async (status: "executed" | "failed", result: string) => {
        await context.mutate(meta => { Object.assign(meta.approvals[record.id]!, { status, result: context.wholeResults.kept(record.id, result) }); });
        context.wholeResults.whole({ ...record, status, result });
      };
      const run = (item: ComputerRequest, seconds: number) => runComputer(driver, item, { cwd: context.sandbox.worktree, env: computerEnvironment(process.env, context.config.privateEnvironment), seconds, signal: call.abortSignal });
      let answer: ComputerAnswer;
      try {
        await calls.recheck(attribution);
        answer = await run(request, limits.seconds);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await settle("failed", message).catch(() => {});
        throw new RunnerError(error instanceof RunnerError ? error.status : 409, message);
      }
      const envelope = envelopeOf(answer.text);
      windows.note(request, envelope);
      if (acts && args.look !== false && envelope && computerLookedAfter.includes(request.command)) {
        const target = windows.target(request, envelope);
        if (target) answer = { ...answer, text: JSON.stringify({ ...envelope, after: await lookAfter(target, run, windows, call.abortSignal) }) };
      }
      if (acts) desktopTurns.used(holder);
      const status = answer.ok ? "executed" : "failed";
      await settle(status, answer.text);
      const shown = await commandText(context, { ...record, status, result: answer.text }, api, "computer");
      if (!answer.image) return shown;
      const prepared = await prepareImage(answer.image, await conversationImageLimits(api));
      return { output: [...shown.output!, "image" in prepared ? { type: "image", data: prepared.image.data, mimeType: prepared.image.mimeType } : { type: "text", text: prepared.error }] };
    } });
}
