import { describe, expect, open, test } from "nsh/test";
import { ORIGIN, server, sessionRecord, signedIn, view } from "./fixtures";

const asked = {
  ...view,
  busy: false,
  activity: "idle",
  queue: [],
  approvals: [],
  conversations: [{ id: "0", mode: "write" }, { id: "5", mode: "ask", actorId: "u1" }, { id: "6", mode: "ask", actorId: "u1" }],
  entries: [...view.entries,
    { id: "5:3", kind: "message", role: "user", text: "Could we wait for the cookie instead?", actorId: "u1", conversationId: "5" },
    { id: "5:4", kind: "message", role: "assistant", text: "Yes: await the login response before reading it.", conversationId: "5" },
    { id: "6:3", kind: "message", role: "user", text: "Which test runner is it?", actorId: "u1", conversationId: "6" },
    { id: "6:4", kind: "message", role: "assistant", text: "Node's own test runner.", conversationId: "6" }],
};

const desktop = (overrides: Record<string, unknown> = {}) => open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
  [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [sessionRecord] } },
  [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: asked, revision: "r1" } },
  ...overrides,
}) });

const opened = async (overrides: Record<string, unknown> = {}) => {
  const app = await desktop(overrides);
  await app.press("id:session-row-s1");
  await app.waitFor("id:composer-side-asks");
  await app.press("id:composer-side-asks");
  await app.waitFor("id:side-ask-bar");
  return app;
};

describe("a person's side asks", () => {
  test("are shown together, or one at a time, apart from the conversation", async () => {
    const app = await opened();
    await app.waitFor("text:Yes: await the login response before reading it.");
    expect(app.shows("text:Node's own test runner.")).toBe(true);
    expect(app.shows("text:Why does the login test fail on CI?")).toBe(false);
    expect(app.shows("text:Read-only · anyone who can view this session can see side asks")).toBe(true);
    await app.press("id:side-ask-pick");
    await app.press("label:Side ask 2");
    await app.waitUntil(() => !app.shows("text:Yes: await the login response before reading it."));
    expect(app.shows("text:Node's own test runner.")).toBe(true);
    await app.press("id:side-ask-back");
    await app.waitFor("text:Why does the login test fail on CI?");
    expect(app.shows("text:Node's own test runner.")).toBe(false);
  });

  test("read further up, stay where they are as the session updates", async () => {
    const long = { ...asked, entries: [...asked.entries, ...Array.from({ length: 40 }, (_, index) => ({
      id: `5:${index + 5}`, kind: "message", role: index % 2 ? "assistant" : "user", text: `Side ask line ${index}`, actorId: "u1", conversationId: "5" }))] };
    let reads = 0;
    const app = await opened({ [`GET ${ORIGIN}/api/sessions/s1/view`]: () => { reads++; return { body: { view: long, revision: "r1" } }; } });
    await app.waitFor("text:Side ask line 39");
    await app.scroll("id:transcript", -4000);
    await app.waitFor("id:jump-to-latest");
    const before = reads;
    await app.waitUntil(() => reads > before + 1, { timeout: 15_000 });
    await app.wait(500);
    expect(app.shows("id:jump-to-latest")).toBe(true);
  }, 30_000);
});
