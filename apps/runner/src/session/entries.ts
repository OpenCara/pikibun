import type { EntryRecord } from "@earendil-works/pi-durable";
import { entryImageLimits } from "../../../../packages/shared/src/entry-images.js";
import { splitSuggestedReplies } from "../../../../packages/shared/src/suggested-replies.js";
import type { SessionView } from "../../../../packages/shared/src/types.js";
import { modelFailureCause } from "../model-failure.js";
import type { ModelFallback, Run } from "./state.js";
import { autoChoiceText } from "../../../../packages/shared/src/auto-dispatch.js";

export const CRASHED_TEXT = "Stopped: the host crashed repeatedly while working on this message. Send it again to retry.";

export function entryView(entry: EntryRecord, branch: number, actorId?: string): SessionView["entries"][number] {
  const messages = entry.model ?? [];
  const calls = messages.flatMap(message => message.role !== "assistant" ? []
    : message.content.flatMap(block => block.type === "toolCall" ? [{ id: callId(block.id), name: block.name }] : []));
  const result = toolResultOf(messages);
  let replies: string[] = [];
  const text = messages.flatMap(message => {
    if (typeof message.content === "string") return [message.content];
    const last = message.role === "assistant" && message.stopReason === "stop" ? message.content.at(-1) : undefined;
    const said = (block: { text: string }) => {
      if (block !== last) return block.text;
      const split = splitSuggestedReplies(block.text);
      replies = split.replies;
      return split.text;
    };
    return (message.content ?? []).flatMap(block => block.type === "text" ? [said(block)] : block.type === "toolCall" ? [`${block.name}(${JSON.stringify(block.arguments)})`] : block.type === "image" ? [`[image ${block.mimeType}]`] : []);
  }).join("\n");
  const images = entryImages(entry).slice(0, entryImageLimits.images).map(image => ({ mimeType: image.mimeType }));
  const failed = messages.find(message => message.role === "assistant" && message.stopReason === "error");
  const status = failed?.role === "assistant" ? Number(/^(\d{3})\b/.exec(failed.errorMessage ?? "")?.[1]) : NaN;
  const cause = failed?.role === "assistant" ? modelFailureCause(failed.errorMessage) : undefined;
  const error = failed?.role === "assistant" ? {
    provider: String(failed.provider).slice(0, 128), modelId: String(failed.model).slice(0, 256), ...(status >= 100 && status <= 599 ? { status } : {}),
    ...(cause ? { cause } : {}),
  } : undefined;
  const durations = messages.flatMap(message => (message.role === "assistant" || message.role === "toolResult") && message.durationMs !== undefined ? [message.durationMs] : []);
  const durationMs = durations.length ? durations.reduce((total, value) => total + value, 0) : undefined;
  return { id: `${branch}:${entry.id}`, kind: entry.kind, role: messages[0]?.role ?? "system", text, ...(actorId ? { actorId } : {}), conversationId: String(branch),
    ...(error ? { error } : {}), ...(durationMs !== undefined ? { durationMs } : {}),
    ...(images.length ? { images } : {}), ...(calls.length ? { toolCalls: calls } : {}), ...(result ? { toolResult: result } : {}),
    ...(replies.length ? { replies } : {}) };
}

function callId(id: unknown): string {
  return String(id).slice(0, 256);
}

function toolResultOf(messages: NonNullable<EntryRecord["model"]>): SessionView["entries"][number]["toolResult"] {
  const message = messages.find(item => item.role === "toolResult");
  if (!message) return undefined;
  const { toolCallId, toolName, isError } = message as unknown as { toolCallId?: unknown; toolName?: unknown; isError?: unknown };
  const result = {
    ...(typeof toolCallId === "string" && toolCallId ? { callId: callId(toolCallId) } : {}),
    ...(typeof toolName === "string" && toolName ? { tool: toolName.slice(0, 128) } : {}),
    ...(isError === true ? { error: true as const } : {}),
  };
  return Object.keys(result).length ? result : undefined;
}

export function entryImages(entry: EntryRecord): { mimeType: string; data: string }[] {
  return (entry.model ?? []).flatMap(message => typeof message.content === "string" ? []
    : (message.content ?? []).flatMap(block => block.type === "image" ? [{ mimeType: block.mimeType, data: block.data }] : []));
}

export function endView(run: Run, branch: number): SessionView["entries"][number] | undefined {
  if (run.failure) return failureView(run, branch);
  if (run.stopped) return { id: `${branch}:stopped:${run.key}`, kind: "workspace.run-stopped", role: "system", text: "Stopped", actorId: run.stopped.by, conversationId: String(branch) };
  if (run.crashed) return { id: `${branch}:crashed:${run.key}`, kind: "workspace.run-crashed", role: "system", text: CRASHED_TEXT, conversationId: String(branch) };
  if (run.modelGone) return { id: `${branch}:crashed:${run.key}`, kind: "workspace.run-crashed", role: "system", text: `Stopped: ${run.modelGone}`, conversationId: String(branch) };
  return undefined;
}

export function autoView(run: Run, branch: number): SessionView["entries"][number] {
  return { id: `${branch}:auto:${run.key}`, kind: "workspace.run-auto", role: "system", text: autoChoiceText(run.auto!), actorId: run.initiatedBy, conversationId: String(branch) };
}

export function fallbackView(run: Run, { from, to, after }: ModelFallback, branch: number): SessionView["entries"][number] {
  return { id: `${branch}:fallback:${run.key}:${after}`, kind: "workspace.run-fallback", role: "system",
    text: `${from.provider}/${from.modelId} failed. Continuing with ${to.provider}/${to.modelId}, the agent's next choice.`, actorId: run.initiatedBy, conversationId: String(branch) };
}

export function refusedView(run: Run, branch: number): SessionView["entries"][number] {
  return { id: `${branch}:refused:${run.key}`, kind: "workspace.run-refused", role: "system", text: run.refused!.notice, actorId: run.initiatedBy, conversationId: String(branch) };
}

export function commandView(run: Run, branch: number): SessionView["entries"][number] {
  return { id: `${branch}:command:${run.key}`, kind: "workspace.run-command", role: "system", text: `/${run.command!.name}: ${run.commandOutcome ?? run.command!.notice}`, actorId: run.initiatedBy,
    conversationId: String(branch) };
}

export function failureView(run: Run, branch: number): SessionView["entries"][number] {
  const { provider, modelId, compaction, cause, compacting } = run.failure!;
  return { id: `${branch}:failure:${run.key}`, kind: "workspace.run-failure", role: "assistant", text: "", actorId: run.initiatedBy, conversationId: String(branch),
    error: { ...(provider ? { provider } : {}), ...(modelId ? { modelId } : {}), ...(compaction ? { compaction } : {}), ...(cause ? { cause } : {}),
      ...(compacting ? { compacting } : {}) } };
}
