import { describe, expect, open, test } from "nsh/test";
import { ORIGIN, server, sessionRecord, signedIn, view } from "./fixtures";

const idle = {
  ...view,
  entries: [
    { id: "0:1", kind: "message", role: "user", text: "Why does the login test fail on CI?", actorId: "u1", conversationId: "0" },
    { id: "0:2", kind: "message", role: "assistant", text: "The test races the session cookie.", conversationId: "0", durationMs: 4200 },
    { id: "0:3", kind: "message", role: "user", text: "Fix it, then.", actorId: "u1", conversationId: "0" },
  ],
  approvals: [],
  busy: false,
  activity: "idle",
  queue: [],
};

const LINK = "https://pikibun.com/#/shared/excerpt-token";

const bodyOf = (app: { requests(): { method: string; url: string; body?: string | null }[] }, method: string, url: string) => {
  const request = app.requests().find(item => item.method === method && item.url === url);
  return request?.body ? JSON.parse(request.body) : undefined;
};

const desktop = (overrides: Record<string, unknown> = {}) => open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
  [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: idle, revision: "r1" } },
  [`POST ${ORIGIN}/api/sessions/s1/link/excerpts`]: { body: { excerpt: { id: "AbCdEfGhIjKl", url: LINK, createdAt: "2026-12-01T10:00:00.000Z", messages: 2 } } },
  ...overrides,
}) });

describe("sharing chosen messages", () => {
  test("a message's share action starts choosing with it, and the owner shares the chosen ones by a link of their own", async () => {
    const app = await desktop();
    app.onDialog(dialog => (dialog.title === "Share 2 messages by link?" ? "Create link" : null));
    await app.press("id:session-row-s1");
    await app.waitFor("id:message-share-0-2");
    await app.press("id:message-share-0-2");
    await app.waitFor("id:message-selection");
    await app.waitFor("text:1 message chosen");
    expect(app.shows("id:composer-input")).toBe(false);
    await app.press("id:message-choose-0-1");
    await app.waitFor("text:2 messages chosen");
    await app.press("id:message-selection-link");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/link/excerpts`) !== undefined);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/link/excerpts`)).toEqual({ entries: ["0:1", "0:2"] });
    await app.waitFor("text:Link copied. Anyone who has it can view these 2 messages. Turn it off in the session's details.");
    expect(app.clipboard()).toBe(LINK);
    expect(app.shows("id:message-selection")).toBe(false);
    expect(app.shows("id:composer-input")).toBe(true);
  });

  test("chosen messages copy together, each under who said it, in the conversation's order", async () => {
    const app = await desktop();
    await app.press("id:session-row-s1");
    await app.waitFor("id:message-share-0-3");
    await app.press("id:message-share-0-3");
    await app.waitFor("id:message-choose-0-2");
    await app.press("id:message-choose-0-2");
    await app.waitFor("text:2 messages chosen");
    await app.press("id:message-selection-copy");
    await app.waitFor("text:2 messages copied");
    expect(app.clipboard()).toBe("Agent:\n\nThe test races the session cookie.\n\n---\n\nada:\n\nFix it, then.");
  });

  test("choosing is cancelled without sharing anything", async () => {
    const app = await desktop();
    await app.press("id:session-row-s1");
    await app.waitFor("id:message-share-0-1");
    await app.press("id:message-share-0-1");
    await app.waitFor("id:message-selection-all");
    await app.press("id:message-selection-all");
    await app.waitFor("text:3 messages chosen");
    await app.press("id:message-selection-cancel");
    await app.waitFor("id:composer-input");
    expect(app.shows("id:message-selection")).toBe(false);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/link/excerpts`)).toBeUndefined();
  });

  test("someone who isn't the owner copies chosen messages, but makes no link", async () => {
    const app = await desktop({ [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: { ...sessionRecord, ownerId: "u2", permissions: ["read", "ask", "write"], viewable: true } } } });
    await app.press("id:session-row-s1");
    await app.waitFor("id:message-share-0-2");
    await app.press("id:message-share-0-2");
    await app.waitFor("id:message-selection-copy");
    expect(app.shows("id:message-selection-link")).toBe(false);
    expect(app.shows("text:Only the session's owner shares messages by link. Copy them to share them yourself.")).toBe(true);
  });
});
