import { describe, expect, open, test } from "nsh/test";
import { ORIGIN, server, sessionRecord, signedIn, view } from "./fixtures";

const lines = (session: string, count: number) => Array.from({ length: count }, (_, index) => ({
  id: `${session}:${index}`, kind: "message", role: index % 2 ? "assistant" : "user", text: `${session} line ${index}`, actorId: "u1", conversationId: "0" }));
const settled = { ...view, busy: false, activity: "idle", queue: [], approvals: [] };
const other = { ...sessionRecord, id: "s3", title: "Tidy the README", createdAt: "2026-11-05T09:00:00.000Z", activity: "idle" };

const desktop = () => open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
  [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [{ ...sessionRecord, activity: "idle" }, other] } },
  [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...settled, entries: lines("First", 40) }, revision: "r1" } },
  [`GET ${ORIGIN}/api/sessions/s3`]: { body: { session: { ...other, viewable: true } } },
  [`GET ${ORIGIN}/api/sessions/s3/view`]: { body: { view: { ...settled, sessionId: "s3", entries: lines("Second", 40) }, revision: "r1" } },
}) });

describe("a session's scroll position", () => {
  test("is where one left it on coming back, not the bottom", async () => {
    const app = await desktop();
    await app.waitFor("id:session-row-s1");
    await app.press("id:session-row-s1");
    await app.waitFor("text:First line 39");
    await app.scroll("id:transcript", -4000);
    await app.waitFor("id:jump-to-latest");
    await app.wait(300);

    await app.press("id:header-back");
    await app.press("id:session-row-s3");
    await app.waitFor("text:Second line 39");
    expect(app.shows("id:jump-to-latest")).toBe(false);

    await app.press("id:header-back");
    await app.press("id:session-row-s1");
    await app.waitFor("text:First line 0");
    await app.wait(300);
    expect(app.shows("id:jump-to-latest")).toBe(true);
  }, 30_000);

  test("is the bottom again for a session left at its bottom", async () => {
    const app = await desktop();
    await app.waitFor("id:session-row-s1");
    await app.press("id:session-row-s1");
    await app.waitFor("text:First line 39");
    await app.press("id:header-back");
    await app.press("id:session-row-s3");
    await app.waitFor("text:Second line 39");
    await app.press("id:header-back");
    await app.press("id:session-row-s1");
    await app.waitFor("text:First line 39");
    await app.wait(300);
    expect(app.shows("id:jump-to-latest")).toBe(false);
  }, 30_000);
});
