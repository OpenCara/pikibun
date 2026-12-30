import assert from "node:assert/strict";
import test from "node:test";
import { mentionsWaiting, type Waiting } from "../packages/client/src/mesh-waiting.js";
import { sessionTurn, workOf } from "../packages/client/src/turns.js";
import { ASIDE_BEFORE, isAside, preferenceLimits, preferenceValue, putAside } from "../packages/shared/src/mesh-preferences.js";
import type { SessionRecord } from "../packages/shared/src/types.js";
import type { RoomMessage } from "../packages/shared/src/workspace-room.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 29, 10, minute)).toISOString();
const session = (id: string, more: Partial<SessionRecord> = {}) => ({ id, workspaceId: "w", ownerId: "ana", agentVersionId: "mesh", title: id, policyVersion: 1, status: "ready", createdAt: at(0), permissions: [], ...more }) as SessionRecord;

test("whose turn a session is follows what it does, whose it is, and whether it was put aside", () => {
  const turn = (more: Partial<SessionRecord>, aside = {}) => sessionTurn(session("s", more), "ana", aside);
  assert.equal(turn({ activity: "working" }), "working");
  assert.equal(turn({ status: "provisioning" }), "working");
  assert.equal(turn({ activity: "working", ownerId: "bo" }), "working");
  assert.equal(turn({ activity: "waiting" }), "yours");
  assert.equal(turn({ activity: "waiting", parentSessionId: "p" }), "yours", "a prompt waits for a person whoever started the session");
  for (const activity of ["done", "failed", "idle"] as const) {
    assert.equal(turn({ activity, activityAt: at(5) }), "yours");
    assert.equal(turn({ activity }), "rest", "what stopped before its host said when isn't news");
    assert.equal(turn({ activity, activityAt: at(5), ownerId: "bo" }), "rest", "another member's session waits for them");
    assert.equal(turn({ activity, activityAt: at(5), parentSessionId: "p" }), "rest", "one that another session started answers that one");
    assert.equal(turn({ activity, activityAt: at(5), status: "archived" }), "rest");
    assert.equal(turn({ activity, activityAt: at(5) }, { s: at(5) }), "rest");
    assert.equal(turn({ activity, activityAt: at(6) }, { s: at(5) }), "yours", "it stops again, so it waits again");
    assert.equal(turn({ activity, activityAt: at(5) }, { [ASIDE_BEFORE]: at(5) }), "rest");
  }
  assert.equal(turn({ activity: "waiting", activityAt: at(5) }, { s: at(5) }), "yours", "a prompt is answered, not put aside");
  for (const activity of ["done", "idle"] as const) assert.equal(turn({ activity, activityAt: at(5), nextScheduledAt: at(50) }), "rest", "with a schedule to come, it goes on by itself");
  assert.equal(turn({ activity: "failed", activityAt: at(5), nextScheduledAt: at(50) }), "yours", "a failure waits for its person, schedule or not");
  assert.equal(turn({}), "rest", "a host that says nothing of what it does");
});

test("work is every workspace's, the newest first, with what waits beside sessions among them", () => {
  const waiting: Waiting = {
    mentions: [{ workspaceId: "w", messageId: "m1", author: "bo", authorName: "Bo", text: "@ana?", at: at(7) }, { workspaceId: "w", messageId: "m2", author: "bo", authorName: "Bo", text: "@ana!", at: at(3) }],
    requests: [{ workspaceId: "v", person: "cy", name: null, device: "d", at: at(9) }],
    offers: [{ workspaceId: "v", id: "o", kind: "host", name: "desk", memberId: "bo", memberName: "Bo" }],
  };
  const work = workOf([session("a", { activity: "done", activityAt: at(5) }), session("b", { activity: "working", activityAt: at(1) }), session("c", { activity: "working", activityAt: at(2) }),
    session("d", { activity: "idle" }), session("e", { status: "archived" }), session("f", { activity: "done", activityAt: at(8), workspaceId: "v" }),
    session("g", { activity: "idle", activityAt: at(6) }), session("h", { activity: "done", activityAt: at(4), nextScheduledAt: at(50) }), session("i", { activity: "idle", activityAt: at(2) })], waiting, "ana", { m2: at(3), i: at(2) });
  assert.deepEqual(work.yours.map(item => item.key), ["request:v:cy", "session:f", "mention:m1", "session:g", "session:a", "offer:v:o"]);
  assert.deepEqual([work.working.map(item => item.id), work.rest.map(item => item.id)], [["c", "b"], ["h", "i", "d"]]);
  assert.deepEqual(workOf([], null, "ana", {}), { yours: [], working: [], rest: [] });
});

test("a mention waits until the person it names writes in the room again", () => {
  const message = (id: string, author: string, more: Partial<RoomMessage> = {}): RoomMessage => ({ id, author, at: at(1), text: id, ...more });
  const ids = (...messages: RoomMessage[]) => mentionsWaiting(messages, "ana").map(item => item.id);
  assert.deepEqual(ids(message("1", "bo", { people: ["ana"] }), message("2", "bo"), message("3", "cy", { people: ["bo", "ana"] })), ["1", "3"]);
  assert.deepEqual(ids(message("1", "bo", { people: ["ana"] }), message("2", "ana"), message("3", "cy", { people: ["ana"] })), ["3"]);
  assert.deepEqual(ids(message("1", "bo", { people: ["ana"] }), message("2", "ana", { deletedAt: at(2) })), ["1"], "an answer taken back is none");
  assert.deepEqual(ids(message("1", "bo", { people: ["ana"], deletedAt: at(2) }), message("2", "ana", { people: ["ana"] })), []);
});

test("what was put aside is a bounded preference, and stays aside once the list is full", () => {
  assert.deepEqual(preferenceValue("aside", { "s1.host": at(1) }), { "s1.host": at(1) });
  for (const broken of [{ s: "yesterday" }, { "a b": at(1) }, { "": at(1) }, [at(1)], "s", Object.fromEntries(Array.from({ length: preferenceLimits.aside + 1 }, (_, index) => [`s${index}`, at(1)]))]) {
    assert.equal(preferenceValue("aside", broken), undefined, JSON.stringify(broken).slice(0, 60));
  }
  let kept: Record<string, string> = {};
  const time = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString();
  for (let index = 0; index < preferenceLimits.aside + 50; index++) kept = putAside(kept, { [`s${index}`]: time(index) });
  assert.ok(preferenceValue("aside", kept));
  for (const index of [0, 49, 51, preferenceLimits.aside + 49]) assert.ok(isAside(kept, `s${index}`, time(index)), `s${index}`);
  assert.equal(isAside(kept, "s60", time(300)), false);
  assert.deepEqual(putAside({ late: at(5) }, { a: at(1), b: at(2) }), { late: at(5), a: at(1), b: at(2) }, "putting several aside keeps what was put aside before, newer than them or not");
  const many = Object.fromEntries(Array.from({ length: preferenceLimits.aside + 20 }, (_, index) => [`m${index}`, time(index)]));
  const all = putAside({ late: time(900) }, many);
  assert.ok(preferenceValue("aside", all));
  for (const [name, when] of [...Object.entries(many), ["late", time(900)] as const]) assert.ok(isAside(all, name, when), name);
});
