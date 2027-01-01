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
    expect(app.shows("id:session-row-s6")).toBe(true);
    expect(app.shows("id:session-row-s7")).toBe(true);
    expect(app.shows("id:turn-session:s7")).toBe(false);
    expect(app.shows("id:work-count")).toBe(true);
    await app.press("id:work-place");
    await pick(app, "Analytical Engine");
    await app.waitUntil(() => !app.shows("id:turn-session:s4"));
    expect(app.shows("id:turn-session:s1")).toBe(true);
  });

  test("what was said opens in full in its row, as Markdown, and closes again", async () => {
    const reply = `## What I found\n\n${"The cookie is read too early. ".repeat(40)}\n\n\`\`\`ts\nawait redirected();\n\`\`\`\n\nThe very end.`;
    const asked = { ...mention, text: "@ada which of these?\n\n- **1 October**\n- 1 November" };
    const app = await start({ [`GET ${ORIGIN}/api/sessions/s1/reply?at=*`]: { body: { text: reply } }, [`GET ${ORIGIN}/api/waiting`]: { body: { mentions: [asked], requests: [], offers: [] } } });
    await app.waitFor("id:turn-expand-s1");
    expect((app.requests() as Asked[]).some(item => item.url.includes("/api/sessions/s1/reply?") && item.url.endsWith("&full=1"))).toBe(true);
    expect(app.shows("id:turn-message-s1")).toBe(false);
    expect(app.shows("label:Copy code")).toBe(false);
    await app.press("id:turn-expand-s1");
    await app.waitFor("id:turn-message-s1");
    await app.waitFor("label:Copy code");
    expect(app.shows("id:turn-s1-input")).toBe(true);
    await app.press("label:Copy code");
    expect(app.shows("id:turn-message-s1")).toBe(true);
    await app.press("id:turn-message-s1", { position: { x: 2, y: 2 } });
    await app.waitUntil(() => !app.shows("id:turn-message-s1"));
    await app.press(`id:turn-expand-${mention.messageId}`);
    await app.waitFor(`id:turn-message-${mention.messageId}`);
    expect(app.shows("id:turn-message-s1")).toBe(false);
  });

  test("messages open in full stay as they are drawn while the lists behind them are read again", async () => {
    const text = Array.from({ length: 40 }, (_, index) => `- item **${index}**`).join("\n");
    const app = await start({ [`GET ${ORIGIN}/api/sessions/s1/reply?at=*`]: { body: { text } }, [`GET ${ORIGIN}/api/waiting`]: { body: { mentions: [{ ...mention, text }], requests: [], offers: [] } } }, { clock: {} });
    for (const id of ["s1", mention.messageId]) {
      await app.press(`id:turn-expand-${id}`);
      await app.waitFor(`id:turn-message-${id}`);
    }
    const reads = (path: string) => (app.requests() as Asked[]).filter(item => item.url.startsWith(`${ORIGIN}${path}`)).length;
    const before = { mounted: app.workCounts().mountItems, waiting: reads("/api/waiting"), reply: reads("/api/sessions/s1/reply") };
    await app.clock!.runFor(60_000);
    expect(reads("/api/waiting")).toBeGreaterThan(before.waiting);
    expect(reads("/api/sessions/s1/reply")).toBeGreaterThan(before.reply);
    expect(app.workCounts().mountItems - before.mounted).toBeLessThan(100);
    for (const id of ["s1", mention.messageId]) expect(app.shows(`id:turn-message-${id}`)).toBe(true);
  });

  test("a message with no plain words, only a code block, still has something to press", async () => {
    const app = await start({ [`GET ${ORIGIN}/api/sessions/s1/reply?at=*`]: { body: { text: "```\nnpm run migrate\n```" } } });
    await app.waitFor("text:Open message");
    await app.press("text:Open message");
    await app.waitFor("id:turn-message-s1");
    expect(app.shows("text:Open message")).toBe(false);
  });

  test("a short message, which its row shows whole, has nothing to open", async () => {
    const app = await start({ [`GET ${ORIGIN}/api/sessions/s1/reply?at=*`]: { body: { text: "All done." } } });
    await app.waitFor("text:All done.");
    expect(app.shows("id:turn-expand-s1")).toBe(false);
    expect(app.shows("id:turn-expand-s4")).toBe(false);
    expect(app.shows(`id:turn-expand-${mention.messageId}`)).toBe(false);
  });

  test("Put aside, the suggested replies and the chat box share a line, and the chat box goes under them on a phone", async () => {
    const at = (app: App, id: string) => app.layout(`id:${id}`)!;
    const middle = (app: App, id: string) => at(app, id).y + at(app, id).height / 2;
    const wide = await start();
    await wide.waitFor("id:turn-s1-suggested-1");
    const line = ["turn-aside-s1", "turn-s1-suggested-0", "turn-s1-suggested-1", "turn-s1-input", "turn-s1-send"];
    for (const id of line) expect(Math.abs(middle(wide, id) - middle(wide, line[0]!))).toBeLessThan(4);
    for (const [index, id] of line.slice(1).entries()) expect(at(wide, id).x).toBeGreaterThan(at(wide, line[index]!).x);
    const phone = await start({}, { platform: "ios", width: 390, height: 1600 });
    await phone.waitFor("id:turn-s1-suggested-1");
    expect(at(phone, "turn-s1-input").y).toBeGreaterThan(at(phone, "turn-s1-suggested-1").y + at(phone, "turn-s1-suggested-1").height);
    expect(at(phone, "turn-s1-send").x + at(phone, "turn-s1-send").width).toBeLessThan(390);
  });

  test("long suggested replies wrap inside their row, whole, on a phone and on a desktop, and are sent as they read", async () => {
    const latin = "Yes, merge it once the checks pass, then delete the branch and tell the channel";
    const chinese = "先合并这个改动，".repeat(10);
    for (const size of [{ platform: "ios" as const, width: 320, height: 1600 }, { platform: "macos" as const, width: 1280, height: 1600 }]) {
      for (const replies of [[chinese], [latin, chinese]]) {
        const app = await start({
          [`GET ${ORIGIN}/api/sessions/s1/reply?at=*`]: { body: { text: "Shall I?", replies } },
          [`POST ${ORIGIN}/api/sessions/s1/submit`]: { body: { submissionId: "q", conversationId: "0", status: "queued" } },
        }, size);
        const last = replies.length - 1;
        await app.waitFor(`id:turn-s1-suggested-${last}`);
        const card = app.layout("id:your-turn-list")!;
        for (const [index, reply] of replies.entries()) {
          const button = app.layout(`id:turn-s1-suggested-${index}`)!;
          const label = app.layout(`text:${reply}`)!;
          expect(button.x + button.width).toBeLessThan(card.x + card.width);
          expect(label.x + label.width).toBeLessThan(button.x + button.width);
          expect(label.y + label.height).toBeLessThan(button.y + button.height);
          if (size.width === 320) expect(label.height).toBeGreaterThan(30);
        }
        await app.press(`id:turn-s1-suggested-${last}`);
        await app.waitUntil(() => !app.shows("id:turn-session:s1"));
        expect(bodies(app, "POST", "/api/sessions/s1/submit")[0].content).toBe(chinese);
      }
    }
  });

  test("a session is answered from the list, and leaves it at once", async () => {
    const app = await start({ [`POST ${ORIGIN}/api/sessions/s1/submit`]: { body: { submissionId: "q", conversationId: "0", status: "queued" } } });
    await app.type("id:turn-s1-input", "Merge it.");
    await app.press("id:turn-s1-send");
    await app.waitUntil(() => !app.shows("id:turn-session:s1"));
    const [sent] = bodies(app, "POST", "/api/sessions/s1/submit");
    expect(sent.content).toBe("Merge it.");
    expect(typeof sent.requestId).toBe("string");
    expect(app.shows("id:session-row-s1")).toBe(true);
  });

  test("a refused answer keeps what was typed, and is sent again as the same request", async () => {
    let refused = true;
    const app = await start({ [`POST ${ORIGIN}/api/sessions/s1/submit`]: () => (refused ? { status: 502, body: { error: "ada-mac can't be reached." } } : { body: { submissionId: "q", conversationId: "0", status: "queued" } }) });
    await app.type("id:turn-s1-input", "Merge it.");
    await app.press("id:turn-s1-send");
    await app.waitFor("text:ada-mac can't be reached.");
    refused = false;
    await app.press("id:turn-s1-send");
    await app.waitUntil(() => !app.shows("id:turn-session:s1"));
    const [first, second] = bodies(app, "POST", "/api/sessions/s1/submit");
    expect(second).toEqual(first);
  });

  test("a suggested reply is sent by one press, as it reads, and leaves what is typed", async () => {
    let refused = true;
    const app = await start({ [`POST ${ORIGIN}/api/sessions/s1/submit`]: () => (refused ? { status: 502, body: { error: "ada-mac can't be reached." } } : { body: { submissionId: "q", conversationId: "0", status: "queued" } }) });
    await app.type("id:turn-s1-input", "Half a thought");
    await app.press("id:turn-s1-suggested-1");
    await app.waitFor("text:ada-mac can't be reached.");
    expect(app.value("id:turn-s1-input")).toBe("Half a thought");
    refused = false;
    await app.press("id:turn-s1-suggested-1");
    await app.waitUntil(() => !app.shows("id:turn-session:s1"));
    const [first, second] = bodies(app, "POST", "/api/sessions/s1/submit");
    expect(first.content).toBe("Wait, I'll review it first");
    expect(second).toEqual(first);
    await app.press("id:session-row-s1");
    await app.waitFor("id:composer-input");
    expect(app.value("id:composer-input")).toBe("Half a thought");
    expect(app.shows("id:turn-s5-suggested")).toBe(false);
  });

  test("what is typed in the list and in the session is one draft", async () => {
    const app = await start();
    await app.type("id:turn-s1-input", "Merge it");
    await app.press("id:session-row-s1");
    await app.waitFor("id:composer-input");
    expect(app.value("id:composer-input")).toBe("Merge it");
    await app.type("id:composer-input", " once CI passes.");
    await app.press("id:header-back");
    await app.waitFor("id:turn-s1-input");
    expect(app.value("id:turn-s1-input")).toBe("Merge it once CI passes.");
  });

  test("one put aside rests until it stops again, and is kept for the person's other devices", async () => {
    let sessions = [done, failed];
    const app = await start({ [`GET ${ORIGIN}/api/sessions`]: () => ({ body: { sessions } }) });
    await app.press("id:turn-aside-s1");
    await app.waitUntil(() => !app.shows("id:turn-session:s1"));
    await app.waitFor("id:session-row-s1");
    expect(bodies(app, "PUT", "/api/me/preferences").at(-1)).toEqual({ aside: { s1: done.activityAt } });
    sessions = [{ ...done, activityAt: ago(1) }, failed];
    await app.press("id:open-you");
    await app.press("id:open-work");
    const again = await start({ [`GET ${ORIGIN}/api/sessions`]: { body: { sessions } }, [`GET ${ORIGIN}/api/me/preferences`]: { body: { preferences: { aside: { s1: done.activityAt, s5: failed.activityAt } } } } });
    await again.waitFor("id:turn-session:s1");
    await again.waitUntil(() => !again.shows("id:turn-session:s5"));
  });

  test("a session you started waits for you once someone stops it, until you put it aside, and one with a schedule to come rests", async () => {
    const stopped = { ...done, id: "s8", title: "Rename the flag", activity: "idle", activityAt: ago(3) };
    const scheduled = { ...done, id: "s9", title: "Watch the release", activityAt: ago(6), nextScheduledAt: ago(-30) };
    const replies = Object.fromEntries(["s8", "s9"].map(id => [`GET ${ORIGIN}/api/sessions/${id}/reply?at=*`, { body: { text: null } }]));
    const app = await start({ [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [stopped, scheduled] } }, ...replies });
    await app.waitFor("id:turn-session:s8");
    await app.waitFor("id:session-row-s9");
    expect(app.shows("id:turn-session:s9")).toBe(false);
    await app.press("id:turn-aside-s8");
    await app.waitUntil(() => !app.shows("id:turn-session:s8"));
    await app.waitFor("id:session-row-s8");
    expect(bodies(app, "PUT", "/api/me/preferences").at(-1)).toEqual({ aside: { s8: stopped.activityAt } });
  });

  test("a refused put-aside brings it back and says why", async () => {
    const app = await start({ [`PUT ${ORIGIN}/api/me/preferences`]: { status: 500, body: { error: "Couldn't write." } } });
    await app.press("id:turn-aside-s1");
    await app.waitUntil(() => bodies(app, "PUT", "/api/me/preferences").length === 1);
    await app.waitFor("text:Couldn't write.");
    expect(app.shows("id:turn-session:s1")).toBe(true);
  });

  test("everything listed but what must be answered is put aside at once, and what was put aside before stays so", async () => {
    const newer = { ...done, id: "s8", title: "Rename the flag", activityAt: ago(2) };
    const app = await start({ [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [done, asks, failed, newer] } } });
    await app.press("id:turn-aside-s8");
    await app.waitUntil(() => !app.shows("id:turn-session:s8"));
    await app.press("id:work-aside-all");
    await app.waitUntil(() => !app.shows("id:turn-session:s1") && !app.shows("id:turn-session:s5"));
    expect(app.shows("id:turn-session:s8")).toBe(false);
    expect(app.shows(`id:turn-mention:${mention.messageId}`)).toBe(false);
    for (const stays of ["session:s4", `request:w1:${request.person}`, `offer:w2:${offer.id}`]) expect(app.shows(`id:turn-${stays}`)).toBe(true);
    expect(bodies(app, "PUT", "/api/me/preferences").at(-1)).toEqual({ aside: { s8: newer.activityAt, s1: done.activityAt, s5: failed.activityAt, [mention.messageId]: mention.at } });
  });

  test("putting all aside in one workspace leaves the others' waiting", async () => {
    const more = ["s8", "s9"].map(id => ({ ...done, id, title: `Task ${id}` }));
    const app = await start({ [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [done, failed, ...more] } } });
    await app.waitFor("id:turn-session:s9");
    await app.press("id:work-place");
    await pick(app, "Analytical Engine");
    await app.press("id:work-aside-all");
    await app.waitFor("id:your-turn");
    await app.waitUntil(() => !app.shows("id:turn-session:s1"));
    expect(Object.keys(bodies(app, "PUT", "/api/me/preferences").at(-1).aside).sort()).toEqual(["s1", "s5", "s8", "s9"]);
    await app.press("id:work-place");
    await pick(app, "All workspaces");
    await app.waitFor(`id:turn-mention:${mention.messageId}`);
  });

  test("an answer that names someone tells them, as the room's own chat box does", async () => {
    const app = await start({
      [`GET ${ORIGIN}/api/workspaces/w2/agents`]: { body: { agents: [{ name: "reviewer", description: "", instructions: "Review.", digest: "d", runs: [] }], admin: true } },
      [`GET ${ORIGIN}/api/workspaces/w2/members`]: { body: { members: [{ userId: "u1", displayName: "Ada Lovelace", githubLogin: "ada", role: "owner" }, { userId: "u3", displayName: "Carol", role: "member" }] } },
      [`POST ${ORIGIN}/api/workspaces/w2/room/messages`]: { body: { message: {} } },
    });
    await app.type(`id:turn-${mention.messageId}-input`, "@Carol can you take this? @reviewer isn't started.");
    await app.press(`id:turn-${mention.messageId}-send`);
    await app.waitUntil(() => bodies(app, "POST", "/api/workspaces/w2/room/messages").length === 1);
    const [said] = bodies(app, "POST", "/api/workspaces/w2/room/messages");
    expect([said.people, said.agents]).toEqual([["u3"], undefined]);
  });

  test("every offer can be refused, and says how that is undone", async () => {
    const offers = [offer, { ...offer, id: "b".repeat(43), kind: "database", name: "a host for the workspace's database" }];
    const app = await start({
      [`GET ${ORIGIN}/api/waiting`]: { body: { mentions: [], requests: [], offers } },
      ...Object.fromEntries(offers.map(item => [`PUT ${ORIGIN}/api/workspaces/w2/offers/${item.id}`, { body: { told: [] } }])),
    });
    const said: string[] = [];
    app.onDialog(dialog => { said.push(dialog.message ?? ""); return "Refuse"; });
    for (const item of offers) {
      await app.press(`id:turn-disallow-${item.id}`);
      await app.waitUntil(() => bodies(app, "PUT", `/api/workspaces/w2/offers/${item.id}`).length === 1);
      expect(bodies(app, "PUT", `/api/workspaces/w2/offers/${item.id}`)).toEqual([{ answer: "disallowed" }]);
    }
    expect(said[0]).toContain("has to take the offer back and make it again");
    expect(said[1]).toContain("still choose it on its page");
  });

  test("a mention is answered in its room, a request and an offer where they are", async () => {
    let waiting = { mentions: [mention], requests: [request], offers: [offer] };
    const app = await start({
      [`GET ${ORIGIN}/api/waiting`]: () => ({ body: waiting }),
      [`POST ${ORIGIN}/api/workspaces/w2/room/messages`]: { body: { message: {} } },
      [`POST ${ORIGIN}/api/workspaces/w1/network/requests/${request.person}`]: () => { waiting = { ...waiting, requests: [] }; return { body: { told: [] } }; },
      [`PUT ${ORIGIN}/api/workspaces/w2/offers/${offer.id}`]: () => { waiting = { ...waiting, offers: [] }; return { body: { told: [] } }; },
    });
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

  test("shows twelve that wait, and the rest when asked", async () => {
    const many = Array.from({ length: 14 }, (_, index) => ({ ...done, id: `m${index}`, title: `Task ${index}`, activityAt: ago(index + 1) }));
    const app = await start({ [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: many } }, [`GET ${ORIGIN}/api/waiting`]: { body: { mentions: [], requests: [], offers: [] } } });
    await app.waitFor("id:turn-session:m11");
    expect(app.shows("id:turn-session:m12")).toBe(false);
    await app.press("id:your-turn-more");
    await app.waitFor("id:turn-session:m13");
  });

  test("is a phone's first page too, with a line that leads to describing new work", async () => {
    const app = await start({}, { platform: "ios", width: 390, height: 1600 });
    await app.waitFor("id:turn-session:s4");
    expect(app.shows("id:bottom-bar")).toBe(true);
    expect(app.shows("id:new-message")).toBe(false);
    await app.press("id:new-work-open");
    await app.waitFor("id:new-message");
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
