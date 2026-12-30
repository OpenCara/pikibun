import assert from "node:assert/strict";
import test from "node:test";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { entryView } from "../apps/runner/src/session/entries.js";
import { suggestedReplies } from "../packages/client/src/message-actions.js";
import { redactEntry } from "../packages/shared/src/redaction.js";
import { offeredReplies, splitSuggestedReplies } from "../packages/shared/src/suggested-replies.js";
import type { EntryView, SessionView } from "../packages/shared/src/types.js";

const block = (...lines: string[]) => `<suggested_replies>\n${lines.join("\n")}\n</suggested_replies>`;

test("the block at a message's end becomes its replies, and leaves the text", () => {
  assert.deepEqual(splitSuggestedReplies(`Merge #7?\n\n${block("- Yes, merge it", "2. Wait")}\n`), { text: "Merge #7?", replies: ["Yes, merge it", "Wait"] });
  const quoted = `Write ${block("Yes")} at the end.`;
  assert.deepEqual(splitSuggestedReplies(quoted), { text: quoted, replies: [] });
  assert.deepEqual(splitSuggestedReplies("Done."), { text: "Done.", replies: [] });
  assert.deepEqual(splitSuggestedReplies(`Done.\n${block()}`), { text: "Done.", replies: [] });
});

test("a reply is short, plain and no command, and there are two at most", () => {
  assert.deepEqual(offeredReplies(["/compact", "x".repeat(81), "Yes\u202Eon", "Yes\u{E0041}", "Yes\u00AD", "Yes\u200E", "a\nb", " Yes ", "Yes", 3, "No", "Maybe"]), ["Yes", "No"]);
  assert.deepEqual(offeredReplies(["\u{1F469}\u200D\u{1F4BB} Go", "می\u200Cخواهم"]).length, 2);
  assert.deepEqual(offeredReplies("Yes"), []);
});

test("a host's entry gives the replies of a finished message only, and none that holds a secret", () => {
  const entry = (stopReason: string) => ({ id: 4, kind: "pi.assistant", model: [{ role: "assistant", stopReason, content: [{ type: "text", text: `Merge?\n${block("Yes")}` }] }] }) as unknown as EntryRecord;
  const finished = entryView(entry("stop"), 0);
  assert.deepEqual([finished.text, finished.replies], ["Merge?", ["Yes"]]);
  assert.equal(entryView(entry("aborted"), 0).replies, undefined);
  assert.deepEqual(redactEntry({ ...finished, replies: ["Yes", `Use ghp_${"a1B2".repeat(9)}`] }).replies, ["Yes"]);
});

test("they are offered while that message is the shared conversation's last, and nothing runs", () => {
  const said = (id: string, role: string, conversationId: string, replies?: string[]): EntryView => ({ id, kind: "message", role, text: "Merge?", conversationId, ...(replies ? { replies } : {}) });
  const view = { busy: false, conversations: [{ id: "0", mode: "write" }, { id: "1", mode: "ask" }], entries: [said("0:1", "assistant", "0", ["Yes"]), said("1:2", "assistant", "1", ["Aside"])] } as unknown as SessionView;
  assert.deepEqual(suggestedReplies(view), ["Yes"]);
  assert.deepEqual(suggestedReplies({ ...view, busy: true }), []);
  assert.deepEqual(suggestedReplies({ ...view, entries: [...view.entries, said("0:3", "user", "0")] }), []);
});
