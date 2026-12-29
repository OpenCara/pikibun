import { describe, expect, open, test } from "nsh/test";
import { plainWords, waited } from "../src/lib/work";
import { ORIGIN, signedIn, workspace } from "./fixtures";
import { ago, asks, done, everything, failed, mention, offer, request, team } from "./work-fixtures";

type Asked = { method: string; url: string; body?: string | null };
type App = Awaited<ReturnType<typeof open>>;
const bodies = (app: App, method: string, path: string) => (app.requests() as Asked[]).filter(item => item.method === method && item.url === `${ORIGIN}${path}`).map(item => JSON.parse(item.body ?? "null"));

const pick = (app: App, name: string) => app.press(`label:${name} >> nth=${app.count(`label:${name}`) - 1}`);
const desktop = { storage: signedIn, platform: "macos" as const, width: 1280, height: 1600 };
const start = (more?: Record<string, unknown>, options: Record<string, unknown> = {}) => open("../TestApp.tsx", { ...desktop, network: everything(more), ...options });
const order = (app: App) => app.texts().filter(item => ["Install Postgres", "Grace Hopper mentioned you", "Dan asks to join Analytical Engine", "Fix the flaky login test", "Bump the runtime", "Grace Hopper offers desk to Difference Engine"].includes(item));

describe("Work", () => {
  test("lists what waits for you from every workspace, the newest first, then what agents work on and what rests", async () => {
    const app = await start();
    await app.waitFor("id:turn-session:s1");
    await app.waitFor("text:The test races the cookie. I fixed it in auth.ts.");
    const listed = order(app);
    expect(listed.slice(-6)).toEqual(["Install Postgres", "Grace Hopper mentioned you", "Dan asks to join Analytical Engine", "Fix the flaky login test", "Bump the runtime", "Grace Hopper offers desk to Difference Engine"]);
    expect(app.texts()).toContain("Waiting 1 h");
    expect(app.texts()).toContain("Working 12 min");
    expect(app.shows("id:work-row-s6")).toBe(true);
    expect(app.shows("id:work-row-s7")).toBe(true);
    expect(app.shows("id:turn-session:s7")).toBe(false);
    expect(app.shows("id:work-count")).toBe(true);
    await app.press("id:work-place");
    await pick(app, "Analytical Engine");
    await app.waitUntil(() => !app.shows("id:turn-session:s4"));
    expect(app.shows("id:turn-session:s1")).toBe(true);
  });

  test("a session is answered from the list, and leaves it at once", async () => {
    const app = await start({ [`POST ${ORIGIN}/api/sessions/s1/submit`]: { body: { submissionId: "q", conversationId: "0", status: "queued" } } });
    await app.press("id:turn-reply-s1");
    await app.type("id:turn-s1-input", "Merge it.");
    await app.press("id:turn-s1-send");
    await app.waitUntil(() => !app.shows("id:turn-session:s1"));
    const [sent] = bodies(app, "POST", "/api/sessions/s1/submit");
    expect(sent.content).toBe("Merge it.");
    expect(typeof sent.requestId).toBe("string");
    expect(app.shows("id:work-row-s1")).toBe(true);
  });

  test("a refused answer keeps what was typed, and is sent again as the same request", async () => {
    let refused = true;
    const app = await start({ [`POST ${ORIGIN}/api/sessions/s1/submit`]: () => (refused ? { status: 502, body: { error: "ada-mac can't be reached." } } : { body: { submissionId: "q", conversationId: "0", status: "queued" } }) });
    await app.press("id:turn-reply-s1");
    await app.type("id:turn-s1-input", "Merge it.");
    await app.press("id:turn-s1-send");
    await app.waitFor("text:ada-mac can't be reached.");
    refused = false;
    await app.press("id:turn-s1-send");
    await app.waitUntil(() => !app.shows("id:turn-session:s1"));
    const [first, second] = bodies(app, "POST", "/api/sessions/s1/submit");
    expect(second).toEqual(first);
  });

  test("one put aside rests until it stops again, and is kept for the person's other devices", async () => {
    let sessions = [done, failed];
    const app = await start({ [`GET ${ORIGIN}/api/sessions`]: () => ({ body: { sessions } }) });
    await app.press("id:turn-aside-s1");
    await app.waitUntil(() => !app.shows("id:turn-session:s1"));
    expect(app.shows("id:work-row-s1")).toBe(true);
    expect(bodies(app, "PUT", "/api/me/preferences").at(-1)).toEqual({ aside: { s1: done.activityAt } });
    sessions = [{ ...done, activityAt: ago(1) }, failed];
    await app.press("id:open-settings");
    await app.press("id:settings-back");
    const again = await start({ [`GET ${ORIGIN}/api/sessions`]: { body: { sessions } }, [`GET ${ORIGIN}/api/me/preferences`]: { body: { preferences: { aside: { s1: done.activityAt, s5: failed.activityAt } } } } });
    await again.waitFor("id:turn-session:s1");
    await again.waitUntil(() => !again.shows("id:turn-session:s5"));
  });

  test("a refused put-aside brings it back and says why", async () => {
    const app = await start({ [`PUT ${ORIGIN}/api/me/preferences`]: { status: 500, body: { error: "Couldn't write." } } });
    await app.press("id:turn-aside-s1");
    await app.waitUntil(() => bodies(app, "PUT", "/api/me/preferences").length === 1);
    await app.waitFor("text:Couldn't write.");
    expect(app.shows("id:turn-session:s1")).toBe(true);
  });

  test("everything but what must be answered is put aside at once", async () => {
    const app = await start();
    await app.waitFor("id:turn-session:s1");
    await app.press("id:work-aside-all");
    await app.waitUntil(() => !app.shows("id:turn-session:s1") && !app.shows("id:turn-session:s5"));
    expect(app.shows(`id:turn-mention:${mention.messageId}`)).toBe(false);
    for (const stays of ["session:s4", `request:w1:${request.person}`, `offer:w2:${offer.id}`]) expect(app.shows(`id:turn-${stays}`)).toBe(true);
    expect(bodies(app, "PUT", "/api/me/preferences").at(-1)).toEqual({ aside: { all: mention.at } });
  });

  test("a mention is answered in its room, a request and an offer where they are", async () => {
    let waiting = { mentions: [mention], requests: [request], offers: [offer] };
    const app = await start({
      [`GET ${ORIGIN}/api/waiting`]: () => ({ body: waiting }),
      [`POST ${ORIGIN}/api/workspaces/w2/room/messages`]: { body: { message: {} } },
      [`POST ${ORIGIN}/api/workspaces/w1/network/requests/${request.person}`]: () => { waiting = { ...waiting, requests: [] }; return { body: { told: [] } }; },
      [`PUT ${ORIGIN}/api/workspaces/w2/offers/${offer.id}`]: () => { waiting = { ...waiting, offers: [] }; return { body: { told: [] } }; },
    });
    await app.press(`id:turn-reply-${mention.messageId}`);
    await app.type(`id:turn-${mention.messageId}-input`, "Yes.");
    await app.press(`id:turn-${mention.messageId}-send`);
    await app.waitUntil(() => !app.shows(`id:turn-mention:${mention.messageId}`));
    const [said] = bodies(app, "POST", "/api/workspaces/w2/room/messages");
    expect([said.text, said.replyTo]).toEqual(["Yes.", mention.messageId]);
    expect(app.texts().join(" ")).toContain("nobody has checked it");
    await app.press(`id:turn-admit-${request.person}`);
    await app.waitUntil(() => !app.shows(`id:turn-request:w1:${request.person}`));
    expect(bodies(app, "POST", `/api/workspaces/w1/network/requests/${request.person}`)).toEqual([{ role: "member" }]);
    await app.press(`id:turn-accept-${offer.id}`);
    await app.waitUntil(() => !app.shows(`id:turn-offer:w2:${offer.id}`));
    expect(bodies(app, "PUT", `/api/workspaces/w2/offers/${offer.id}`)).toEqual([{ answer: "accepted" }]);
  });

  test("a hidden workspace is left out until it is picked, and a session with no known time says none", async () => {
    const { activityAt: _at, ...untimed } = asks;
    const app = await start({ [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [workspace, { ...team, hidden: true }] } }, [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [untimed] } },
      [`GET ${ORIGIN}/api/waiting`]: { body: { mentions: [], requests: [], offers: [] } } });
    await app.waitFor("id:your-turn-none");
    expect(app.shows("id:work-count")).toBe(false);
    await app.press("id:work-place");
    await pick(app, "Difference Engine");
    await app.waitFor("id:turn-session:s4");
    expect(app.texts().some(item => item.startsWith("Waiting"))).toBe(false);
    await app.press("id:turn-answer-s4");
    await app.waitUntil(() => (app.requests() as Asked[]).some(item => item.url.startsWith(`${ORIGIN}/api/sessions/s4`)));
  });

  test("leads a phone's list with what waits, a few at a time", async () => {
    const app = await start({}, { platform: "ios", width: 390, height: 1600 });
    await app.waitFor("id:turn-session:s4");
    expect(app.shows("id:turn-session:s1")).toBe(false);
    await app.press("id:your-turn-more");
    await app.waitFor("id:turn-session:s1");
    expect(app.shows("id:session-search")).toBe(true);
  });
});

describe("what a row says", () => {
  test("an agent's words are plain", () => {
    expect(plainWords("## Done\n\n- It reads [`auth.ts`](https://x.test) **too early**\n1. Wait\n\n```ts\nconst a = 1;\n```\n> quoted")).toBe("Done It reads auth.ts too early Wait quoted");
    expect(plainWords("snake_case and 2 * 3 stay")).toBe("snake_case and 2 * 3 stay");
  });
  test("a wait is told in its largest unit", () => {
    const at = Date.parse("2026-12-29T12:00:00.000Z");
    const before = (minutes: number) => waited(new Date(at - minutes * 60_000).toISOString(), at);
    expect([0, 1, 59, 60, 1439, 1440, 4000].map(before)).toEqual(["just now", "1 min", "59 min", "1 h", "23 h", "1 day", "2 days"]);
    expect(waited("", at)).toBe("");
  });
});
