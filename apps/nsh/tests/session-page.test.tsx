import { describe, expect, open, test } from "nsh/test";
import { nextTurn, turnTitle } from "../src/components/NextTurn";
import { lastShown } from "../src/session-panel/stage";
import type { YourTurn } from "../src/shared";
import { ORIGIN, sessionRecord, signedIn, view } from "./fixtures";
import { openPart } from "./stage";
import { asks, atWork, done, failed, mention, offer, request } from "./work-fixtures";

type Asked = { method: string; url: string; body?: string | null };
type App = Awaited<ReturnType<typeof open>>;
const bodies = (app: App, method: string, path: string) => (app.requests() as Asked[]).filter(item => item.method === method && item.url === `${ORIGIN}${path}`).map(item => JSON.parse(item.body ?? "null"));
const wide = { storage: signedIn, platform: "macos" as const, width: 1360, height: 900 };
const start = async (more?: Record<string, unknown>, options: Record<string, unknown> = {}) => {
  const app = await open("../TestApp.tsx", { ...wide, network: atWork(more), ...options });
  await app.waitFor("id:turn-session:s4");
  if (!app.shows("id:turn-open-s1")) await app.press("id:your-turn-more");
  await app.press("id:turn-open-s1");
  await app.waitFor("id:composer-input");
  return app;
};
const entries = [...view.entries, { id: "e4", kind: "message", role: "assistant", text: "browser({\"url\":\"http://localhost:5173\"})", conversationId: "0" }];

describe("a session's page", () => {
  test("shows its changes beside the conversation, and gives them the window and back without losing what is open or typed", async () => {
    const app = await start();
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
    await app.waitFor("id:panel-details");
    expect((app.requests() as Asked[]).some(item => item.url.includes("/changes"))).toBe(false);
  });

  test("Preview opens on what the agent looked at last", async () => {
    const app = await start({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, approvals: [], busy: false, queue: [], entries }, revision: "r1" } } });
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
    await app.waitFor("id:panel-review");
    await app.press("id:stage-ask-merge");
    expect(app.value("id:composer-input")).toBe("Merge #7 once its checks pass.");
    expect(bodies(app, "POST", "/api/sessions/s1/submit")).toEqual([]);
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
