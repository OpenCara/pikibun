import test from "node:test";
import assert from "node:assert/strict";
import { choosableEntry, copyText, excerptText, messageCut, resendText, restoredDraft, rewindable } from "../packages/client/src/message-actions.js";
import { excerptEntries, excerptLimits, excerptRequest } from "../packages/shared/src/sharing.js";
import type { EntryView } from "../packages/shared/src/types.js";

function entry(role: string, text: string, id = "3:12"): EntryView {
  return { id, kind: `pi.${role}`, role, text, conversationId: "3" };
}

test("a conversation goes back, or forks, just before a user message or just after a final reply, never inside a turn", () => {
  assert.deepEqual(messageCut(entry("user", "Fix the build")), { entryId: "3:12", before: true });
  assert.deepEqual(messageCut(entry("assistant", "Done: the build passes.")), { entryId: "3:12", before: false });
  assert.equal(messageCut(entry("assistant", 'Let me look.\nread_file({"path":"a.ts"})')), undefined);
  assert.equal(messageCut(entry("assistant", 'bash({"command":"ls"})')), undefined);
  assert.deepEqual(messageCut(entry("assistant", '```\nbash({"command":"ls"})\n```')), { entryId: "3:12", before: false });
  for (const role of ["toolResult", "system"]) assert.equal(messageCut(entry(role, "output")), undefined);
  assert.equal(messageCut(entry("system", "Stopped", "3:stopped:key")), undefined);
  assert.equal(messageCut(entry("assistant", "", "3:failure:key")), undefined);
  assert.equal(rewindable({ rewindable: true }), true);
  assert.equal(rewindable({}), false, "older hosts don't offer it");
});

test("copying a message takes what it says, and sending one again leaves its images' lines out", () => {
  assert.equal(copyText(entry("assistant", 'Checked it.\nbash({"command":"npm test"})')), "Checked it.");
  assert.equal(copyText(entry("user", "  keep my spacing  ")), "  keep my spacing  ");
  assert.equal(copyText(entry("assistant", 'read_file({"path":"a"})')), "");
  assert.equal(resendText(entry("user", "What is in this screenshot?\n[image image/png]\n[image image/jpeg]")), "What is in this screenshot?");
  assert.equal(resendText(entry("user", "[image] is not an image line")), "[image] is not an image line");
});

test("messages chosen to share are the host's user messages and replies, and copy together under who said each", () => {
  assert.equal(choosableEntry(entry("user", "Fix the build")), true);
  assert.equal(choosableEntry(entry("assistant", 'bash({"command":"ls"})')), true, "a reply that only calls tools is shared with its calls");
  for (const role of ["toolResult", "system"]) assert.equal(choosableEntry(entry(role, "output")), false, "a tool's output goes with its call");
  assert.equal(choosableEntry(entry("assistant", "", "3:failure:key")), false, "nor what the host never kept");
  const speaker = (item: EntryView) => (item.role === "user" ? "ana" : "Agent");
  assert.equal(excerptText([entry("user", "Fix the build")], speaker), "Fix the build", "one message copies as it says");
  assert.equal(excerptText([entry("user", "Fix the build"), entry("assistant", 'Looking.\nbash({"command":"ls"})'), entry("assistant", 'read_file({"path":"a"})')], speaker),
    "ana:\n\nFix the build\n\n---\n\nAgent:\n\nLooking.", "several, each under who said it, without the tool calls or what says nothing");
  assert.equal(excerptText([entry("assistant", 'read_file({"path":"a"})')], speaker), "");
});

test("a link of chosen messages shows them, each reply with its tools' output, and asks for each message once", () => {
  const shown = [entry("user", "Fix it", "0:1"), entry("assistant", 'bash({"command":"ls"})', "0:2"), entry("toolResult", "a.ts", "0:3"),
    entry("assistant", "Done.", "0:4"), entry("user", "Thanks", "0:5"), entry("toolResult", "stray", "0:6")];
  const ids = (chosen: string[]) => excerptEntries(shown, new Set(chosen)).map(item => item.id);
  assert.deepEqual(ids(["0:2"]), ["0:2", "0:3"], "a reply's tool output comes with it");
  assert.deepEqual(ids(["0:4", "0:1"]), ["0:1", "0:4"], "in the conversation's order");
  assert.deepEqual(ids(["0:5"]), ["0:5"], "a user message brings no output after it");
  assert.deepEqual(ids(["9:9"]), []);
  assert.deepEqual(excerptRequest(["0:1", "0:4"]), ["0:1", "0:4"]);
  for (const wrong of [[], ["0:1", "0:1"], ["0:stopped:key"], [1], "0:1", Array.from({ length: excerptLimits.messages + 1 }, (_, index) => `0:${index}`)]) {
    assert.equal(excerptRequest(wrong), null, JSON.stringify(wrong).slice(0, 40));
  }
});

test("a message handed back to the chat box, on the web and on mobile alike, goes below what is typed there", () => {
  assert.equal(restoredDraft("", "Fix the flaky test"), "Fix the flaky test");
  assert.equal(restoredDraft("and update the docs", "Fix the flaky test"), "and update the docs\n\nFix the flaky test");
  assert.equal(restoredDraft("  \n", "Fix the flaky test"), "Fix the flaky test");
  assert.equal(restoredDraft("and update the docs", ""), "and update the docs");
  assert.equal(restoredDraft("and update the docs", resendText(entry("user", "[image image/png]"))), "and update the docs");
  assert.equal(restoredDraft("", ""), "");
});
