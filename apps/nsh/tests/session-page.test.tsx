import { describe, expect, open, test } from "nsh/test";
import { nextTurn, turnTitle } from "../src/components/NextTurn";
import { lastShown } from "../src/session-panel/stage";
import type { YourTurn } from "../src/shared";
import { ORIGIN, sessionRecord, signedIn, view } from "./fixtures";
import { openPart, showWork } from "./stage";
import { asks, atWork, done, failed, mention, offer, request } from "./work-fixtures";

type Asked = { method: string; url: string; body?: string | null };
type App = Awaited<ReturnType<typeof open>>;
const bodies = (app: App, method: string, path: string) => (app.requests() as Asked[]).filter(item => item.method === method && item.url === `${ORIGIN}${path}`).map(item => JSON.parse(item.body ?? "null"));
const wide = { storage: signedIn, platform: "macos" as const, width: 1360, height: 900 };
const start = async (more?: Record<string, unknown>, options: Record<string, unknown> = {}) => {
  const app = await open("../TestApp.tsx", { ...wide, network: atWork(more), ...options });
  await app.waitFor("id:session-row-s1");
  await app.press("id:session-row-s1");
  await app.waitFor("id:composer-input");
  return app;
};
const entries = [...view.entries, { id: "e4", kind: "message", role: "assistant", text: "browser({\"url\":\"http://localhost:5173\"})", conversationId: "0" }];

describe("a session's page", () => {
  test("offers the replies its last message suggests, and sends the one pressed once", async () => {
    const asking = { id: "e5", kind: "message", role: "assistant", text: "Shall I merge it?", conversationId: "0", replies: ["Yes, merge it", "/compact"] };
    const shown = { ...view, entries: [...view.entries, asking], approvals: [], busy: false, queue: [], activity: "done" };
    const app = await start({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: shown, revision: "r1" } }, [`POST ${ORIGIN}/api/sessions/s1/submit`]: { body: { submissionId: "q", conversationId: "0", status: "queued" } } });
    await app.type("id:composer-input", "Half a thought");
    await app.waitFor("id:suggested-replies-0");
    expect(app.shows("id:suggested-replies-1")).toBe(false);
    await app.press("id:suggested-replies-0");
    await app.waitUntil(() => !app.shows("id:suggested-replies"));
    expect(bodies(app, "POST", "/api/sessions/s1/submit").map(body => body.content)).toEqual(["Yes, merge it"]);
    expect(app.value("id:composer-input")).toBe("Half a thought");
  });

  test("a side ask after the shared messages doesn't keep the next suggestions away", async () => {
    let sent = false;
    const said = (id: string, conversationId: string, replies: string[]) => ({ id, kind: "message", role: "assistant", text: "Shall I?", conversationId, replies });
    const shown = () => ({ ...view, conversations: [{ id: "0", mode: "write" }, { id: "1", mode: "ask", actorId: "u1" }], approvals: [], busy: false, queue: [], activity: "done",
      entries: [...view.entries, said("0:5", "0", ["Yes, merge it"]), ...(sent ? [said("0:8", "0", ["Yes, release it"])] : []), said("1:2", "1", ["Aside"])] });
    const app = await start({ [`GET ${ORIGIN}/api/sessions/s1/view*`]: () => ({ body: { view: shown(), revision: sent ? "r2" : "r1" } }), [`GET ${ORIGIN}/api/sessions/s1/view`]: () => ({ body: { view: shown(), revision: sent ? "r2" : "r1" } }),
      [`POST ${ORIGIN}/api/sessions/s1/submit`]: () => { sent = true; return { body: { submissionId: "q", conversationId: "0", status: "queued" } }; } });
    await app.waitFor("text:Yes, merge it");
    await app.press("id:suggested-replies-0");
    await app.waitFor("text:Yes, release it");
    expect(app.shows("id:suggested-replies-0")).toBe(true);
  });

  test("starts with the conversation alone, and shows and hides its work beside it", async () => {
    const app = await start();
    await app.waitFor("label:Show the work");
    expect(app.shows("id:session-panel")).toBe(false);
    expect(app.shows("id:stage-tabs")).toBe(false);
    expect((app.requests() as Asked[]).some(item => item.url.includes("/changes"))).toBe(false);
    await app.type("id:composer-input", "Looks right");
    await app.press("id:session-work");
    await app.waitFor("id:review-file:src/auth/login.ts");
    expect(app.shows("id:composer-input")).toBe(true);
    await app.press("label:Hide the work");
    await app.waitUntil(() => !app.shows("id:session-panel"));
    expect(app.shows("id:stage-resize")).toBe(false);
    expect(app.value("id:composer-input")).toBe("Looks right");
    await app.press("id:session-work");
    await app.press("id:stage-expand");
    await app.waitFor("id:changes-full");
    await app.press("id:session-work");
    await app.waitFor("id:composer-input");
    expect(app.shows("id:session-panel")).toBe(false);
  });

  test("shows its changes beside the conversation, and gives them the window and back without losing what is open or typed", async () => {
    const app = await start();
    await showWork(app);
    await app.waitFor("id:review-file:src/auth/login.ts");
    expect(app.shows("id:stage-tab-chat")).toBe(false);
    expect(app.shows("id:stage-part-changes")).toBe(false);
    await app.type("id:composer-input", "Looks right");
    await app.press("id:review-file:src/auth/redirect.ts");
    await app.waitFor("id:review-diff");
    await app.press("id:stage-expand");
    await app.waitFor("id:changes-full");
    expect(app.shows("id:composer-input")).toBe(false);
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:changes-full"));
    expect(app.value("id:composer-input")).toBe("Looks right");
    expect(app.shows("label:src/auth/redirect.ts, Added")).toBe(true);
    await app.keyboard.press("escape");
    await app.waitFor("id:review-tree");
    expect(app.shows("id:session-header")).toBe(true);
  });

  test("a viewer, who can't see its files, gets its details", async () => {
    const theirs = { ...sessionRecord, ownerId: "u2", permissions: ["read", "ask"], viewable: true };
    const app = await start({ [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: theirs } } });
    await showWork(app);
    await app.waitFor("id:panel-details");
    expect((app.requests() as Asked[]).some(item => item.url.includes("/changes"))).toBe(false);
  });

  test("Preview opens on what the agent looked at last", async () => {
    const app = await start({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, approvals: [], busy: false, queue: [], entries }, revision: "r1" } } });
    await showWork(app);
    await app.press("id:stage-tab-preview");
    await app.waitFor("id:panel-browser");
    await openPart(app, "artifacts");
    await app.waitFor("id:panel-artifacts");
    await app.press("id:stage-tab-files");
    await app.waitFor("id:panel-files");
    await app.press("id:stage-tab-preview");
    await app.waitFor("id:panel-artifacts");
  });

  test("asking to merge writes the message, and leaves sending it to the person", async () => {
    const merging = { ...done, viewable: true };
    const app = await start({ [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [done, asks] } }, [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: merging } } });
    await showWork(app);
    await app.waitFor("id:panel-review");
    await app.press("id:stage-ask-merge");
    expect(app.value("id:composer-input")).toBe("Merge #7 once its checks pass.");
    expect(app.shows("id:session-panel")).toBe(true);
    expect(bodies(app, "POST", "/api/sessions/s1/submit")).toEqual([]);
  });

  test("asking to merge leaves the side asks, so that it is sent to the conversation", async () => {
    const app = await start({ [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [done, asks] } }, [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: { ...done, viewable: true } } } });
    await showWork(app);
    await app.waitFor("id:panel-review");
    await app.press("id:composer-aside");
    await app.waitFor("id:side-ask-bar");
    await app.press("id:stage-ask-merge");
    await app.waitUntil(() => !app.shows("id:side-ask-bar"));
    await app.press("id:composer-send");
    await app.waitUntil(() => bodies(app, "POST", "/api/sessions/s1/submit").length === 1);
    expect(bodies(app, "POST", "/api/sessions/s1/ask")).toEqual([]);
  });

  test("the full window ends where the work no longer fits beside the conversation", async () => {
    const app = await start();
    await showWork(app);
    await app.press("id:stage-expand");
    await app.waitFor("id:changes-full");
    await app.setViewport(820, 900);
    await app.waitFor("id:stage-tab-chat");
    expect(app.shows("id:changes-full")).toBe(false);
    await app.press("id:stage-tab-changes");
    await app.waitFor("id:review-back");
    expect(app.shows("id:review-revisions")).toBe(false);
    await app.press("id:review-back");
    await app.waitFor("id:review-tree");
  });

  test("an action says how it went while the work is in front, and a chat command brings the conversation back", async () => {
    const app = await start({ [`POST ${ORIGIN}/api/sessions/s1/archive`]: { status: 409, body: { error: "The session is busy" } } }, { platform: "macos", width: 820, height: 900 });
    await app.press("id:stage-tab-changes");
    await app.waitFor("id:panel-changes");
    app.onDialog(() => "Archive");
    await app.press("id:session-actions");
    await app.press("id:session-archive");
    await app.waitFor("text:The session is busy");
    expect(app.shows("id:panel-changes")).toBe(true);
    await app.keyboard.press("mod+k");
    await app.type("id:palette-input", "side asks");
    await app.press("id:palette-command-chat-side-ask");
    await app.waitFor("id:side-ask-bar");
    expect(app.shows("id:composer-input")).toBe(true);
  });

  test("Changes opens on a pull request that came after the page did", async () => {
    const { pullRequest, ...before } = done;
    let record: Record<string, unknown> = { ...before, viewable: true };
    const app = await start({ [`GET ${ORIGIN}/api/sessions/s1`]: () => ({ body: { session: record } }), [`GET ${ORIGIN}/api/sessions/s1/pull-request`]: { status: 502, body: { error: "Not now" } } }, { platform: "android", width: 390, height: 844 });
    record = { ...record, pullRequest };
    await app.press("id:session-actions");
    app.onDialog(() => null);
    await app.press("id:session-rename");
    await app.type("id:rename-title", " again");
    await app.press("id:rename-save");
    await app.waitUntil(() => !app.shows("id:rename-title"));
    await app.waitFor("text:#7");
    await app.press("id:stage-tab-changes");
    await app.waitFor("id:panel-review");
  });

  test("on a phone its tabs start with Chat, and what is typed stays while its work is looked at", async () => {
    const app = await start({}, { platform: "android", width: 390, height: 844 });
    await app.type("id:composer-input", "Looks right");
    await app.press("id:stage-tab-changes");
    await app.waitFor("id:panel-changes");
    expect(app.shows("id:composer-input")).toBe(false);
    await app.back();
    await app.waitFor("id:composer-input");
    expect(app.value("id:composer-input")).toBe("Looks right");
    await app.back();
    await app.waitFor("id:your-turn");
  });
});

describe("asking aside", () => {
  const answer = { [`POST ${ORIGIN}/api/sessions/s1/ask`]: { body: { submissionId: "q", conversationId: "5", status: "queued" } } };

  test("sends what is typed as a question, shows its answer apart, and leads back", async () => {
    const app = await start(answer);
    await app.type("id:composer-input", "Why not poll?");
    await app.press("id:composer-aside");
    await app.waitFor("id:side-ask-bar");
    const [sent] = bodies(app, "POST", "/api/sessions/s1/ask");
    expect(sent.content).toBe("Why not poll?");
    expect(bodies(app, "POST", "/api/sessions/s1/submit")).toEqual([]);
    expect(app.shows("text:Why does the login test fail on CI?")).toBe(false);
    expect(app.shows("id:composer-aside")).toBe(false);
    await app.press("id:side-ask-back");
    await app.waitFor("text:Why does the login test fail on CI?");
    expect(app.value("id:composer-input")).toBe("");
  });

  test("is all that someone who may only read and ask can send", async () => {
    const theirs = { ...sessionRecord, ownerId: "u2", permissions: ["read", "ask"], viewable: true };
    const app = await start({ ...answer, [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: theirs } } });
    expect(app.shows("text:Why does the login test fail on CI?")).toBe(true);
    expect(app.shows("id:composer-aside")).toBe(false);
    await app.type("id:composer-input", "Why not poll?");
    await app.press("id:composer-send");
    await app.waitUntil(() => bodies(app, "POST", "/api/sessions/s1/ask").length === 1);
    expect(bodies(app, "POST", "/api/sessions/s1/submit")).toEqual([]);
  });
});

describe("Next", () => {
  const session = (record: typeof asks | typeof done | typeof failed): YourTurn => ({ kind: "session", key: record.id, at: "", workspaceId: "w1", session: record as never });

  test("goes round what waits, and names it", () => {
    const items = [session(asks), session(done), session(failed)];
    expect([nextTurn(items, "s4"), nextTurn(items, "s1"), nextTurn(items, "s5"), nextTurn(items, "s0")].map(item => item && turnTitle(item))).toEqual([done.title, failed.title, asks.title, asks.title]);
    expect(nextTurn([session(done)], "s1")).toBe(undefined);
    expect(nextTurn([], "s1")).toBe(undefined);
    expect(turnTitle({ kind: "mention", key: "", at: "", workspaceId: "w2", mention })).toBe("Grace Hopper mentioned you");
    expect(turnTitle({ kind: "request", key: "", at: "", workspaceId: "w1", request })).toBe("Dan asks to join");
    expect(turnTitle({ kind: "offer", key: "", at: "", workspaceId: "w2", offer: offer as never })).toBe("Grace Hopper offers desk");
  });

  test("takes the place of the session it is pressed on, and Back still leads to Work", async () => {
    const record = { ...failed, viewable: true };
    const app = await start({ [`GET ${ORIGIN}/api/sessions/s5`]: { body: { session: record } }, [`GET ${ORIGIN}/api/sessions/s5/view`]: { body: { view: { ...view, sessionId: "s5", approvals: [], busy: false, queue: [], activity: "failed", entries: [] }, revision: "r1" } } });
    await app.waitFor("label:Next: Bump the runtime");
    await app.keyboard.press("mod+j");
    await app.waitUntil(() => app.texts().includes(failed.title) && !app.shows("text:Why does the login test fail on CI?"));
    await app.press("id:header-back");
    await app.waitFor("id:work");
  });

  test("a session put aside from its page is no longer next", async () => {
    const app = await start();
    await app.press("id:session-actions");
    await app.press("id:session-aside");
    await app.waitUntil(() => bodies(app, "PUT", "/api/me/preferences").some(item => item.aside?.s1 === done.activityAt));
    await app.press("id:session-actions");
    await app.waitFor("id:session-copy-id");
    expect(app.shows("id:session-aside")).toBe(false);
  });
});

test("what a session showed last is its app, or the last page or artifact its agent made", () => {
  const said = (text: string) => ({ id: text, kind: "message", role: "assistant", text }) as never;
  const page = said("Looking.\nbrowser({\"url\":\"http://localhost\"})");
  const chart = said("publish_artifact({\"name\":\"chart\"})");
  expect(lastShown({ entries: [page, chart] })).toBe("artifacts");
  expect(lastShown({ entries: [chart, page, said("Done.")] })).toBe("browser");
  expect(lastShown({ entries: [chart], tunnel: {} as never })).toBe("app");
  expect(lastShown(null)).toBe("app");
});
