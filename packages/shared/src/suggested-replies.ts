export const suggestedReplyLimits = Object.freeze({ replies: 2, characters: 80 });

const OPEN = "<suggested_replies>";
const CLOSE = "</suggested_replies>";
const UNSHOWN = /[\p{Cc}\p{Zl}\p{Zp}\u{E0100}-\u{E01EF}]|(?![\u200C\u200D])\p{Cf}/u;

export function offeredReplies(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const replies = value.flatMap(item => (typeof item === "string" ? [item.trim()] : []))
    .filter(item => item !== "" && item.length <= suggestedReplyLimits.characters && !item.startsWith("/") && !UNSHOWN.test(item));
  return [...new Set(replies)].slice(0, suggestedReplyLimits.replies);
}

export function splitSuggestedReplies(text: string): { text: string; replies: string[] } {
  const said = text.trimEnd();
  const at = said.lastIndexOf(OPEN);
  if (at < 0 || !said.endsWith(CLOSE)) return { text, replies: [] };
  const lines = said.slice(at + OPEN.length, -CLOSE.length).split("\n");
  return { text: said.slice(0, at).trimEnd(), replies: offeredReplies(lines.map(line => line.trim().replace(/^(?:[-*•]|\d[.)])\s+/, ""))) };
}

export const suggestedRepliesInstructions = "When you end your turn needing the person's answer or go-ahead, offer the one or two replies they would most likely send, "
  + `as the very last thing in your message, one a line:\n${OPEN}\nYes, merge it\nWait, I'll review it first\n${CLOSE}\n`
  + "The chat takes this block out of your message and shows each line as a button that sends exactly that text as the person's next message. "
  + `Write each in their words and language, as plain text of at most ${suggestedReplyLimits.characters} characters that is clear on its own. `
  + "Your message must read complete without the block: ask the question in it, say there what a yes would do, and don't mention the buttons. "
  + "Leave the block out when you need nothing from the person, when only they can word the answer, and when the work goes on without them.";
