import type { CompactionFailure } from "../../shared/src/types";

export const COMPACTION_FAILED_TITLE = "Context compaction failed";

const causes: Record<CompactionFailure, string> = {
  token_limit: "Pi's summary of the conversation hit its token limit, so the context could not be compacted.",
  tool_call: "Pi's summarizer tried to call a tool instead of writing a summary, so the context could not be compacted.",
  no_text: "Pi's summarizer wrote no summary, so the context could not be compacted.",
  aborted: "Compacting the conversation's context was aborted.",
};

export function compactionFailureText(failure: CompactionFailure, options: { advice?: boolean } = {}): string {
  const cause = causes[failure] ?? "The conversation's context could not be compacted.";
  if (options.advice === false) return cause;
  if (failure === "aborted") return `${cause} Send the message again to retry.`;
  const advice = `${cause} Retrying at the same reasoning level will likely fail the same way: send the next message with a lower reasoning level, or continue in a new session.`;
  if (failure !== "token_limit") return advice;
  return `${advice} If the host's connector has a pi-durable before 1.12, updating it lets the summary be as long as the model allows. Until then, the host's owner or an admin can `
    + "raise this model's reserve tokens under Settings → Hosts → the host → Setup → Advanced settings → Compaction (Pi's compaction.reserveTokens).";
}
