import { describe, expect, open, test } from "nsh/test";
import { againRoom, changedRoom, followsOn, latestRoom, mentionsIn, mentionSuggestions, olderRoom, readAgain, roomHandles, roomMarkdown, keptRoom } from "../src/lib/room";
import { threadStatus } from "../src/screens/Room";
import { host, ORIGIN, server, sessionRecord, signedIn, workspace } from "./fixtures";

const key = (letter: string) => letter.repeat(43);
const id = (letter: string) => letter.repeat(22);
const ROOM = `${ORIGIN}/api/workspaces/w1/room`;
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const members = [{ userId: "u1", displayName: "Ada Lovelace", githubLogin: "ada", role: "owner" }, { userId: "u2", displayName: "Grace Hopper", githubLogin: null, role: "member" }];
const opus = { provider: "anthropic", modelId: "claude-opus", name: "Claude Opus", thinkingLevels: ["off", "medium", "high"] };
const agents = [{ name: "reviewer", description: "Reviews pull requests", instructions: "Review only.", digest: "d", runs: [{ provider: "anthropic", modelId: "claude-opus", thinkingLevel: "high" }] }];
const desk = { ...host, id: key("b"), name: "desk", ownerId: "u2", ownerName: "Grace Hopper", models: [opus], capabilities: { ...host.capabilities, workspaceAgents: true } };
const home = { device: key("b"), name: "desk", owner: "Grace Hopper", yours: false };
const thread = { agent: "reviewer", host: key("b"), session: `s${"0".repeat(32)}`, sessionId: `s${"0".repeat(32)}.${key("b")}`, hostName: "desk" };
const talk = [
  { id: id("a"), author: "u2", at: ago(30), text: "The login test fails.\n\nhttps://ci.example.com/run/7\n\n![pixel](https://tracker.example/pixel.png) <img src=\"https://tracker.example/two.png\">" },
  { id: id("b"), author: "u1", at: ago(20), text: "@reviewer why?", replyTo: id("a"), threads: [{ ...thread, state: "started", record: { ...sessionRecord, id: thread.sessionId, title: "Why does it fail", activity: "done" } }] },
];

type Asked = { method: string; url: string; body?: string | null };
type App = Awaited<ReturnType<typeof open>>;
const asked = (app: { requests(): Asked[] }, method: string, url: string) => app.requests().filter(item => item.method === method && item.url === url).map(item => JSON.parse(item.body ?? "null"));

const network = (more: Record<string, unknown> = {}, info: Record<string, unknown> = {}) => server({
  [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, room: true }] } },
  [`GET ${ORIGIN}/api/workspaces/w1/members`]: { body: { members } },
  [`GET ${ORIGIN}/api/workspaces/w1/agents`]: { body: { agents, admin: true } },
  [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [desk] } },
  [`GET ${ROOM}`]: { body: { home, posts: true, manages: true, choices: [home], ...info } },
  [`GET ${ROOM}/messages`]: { body: { messages: talk, quoted: [], more: false, revision: "r1" } },
  [`POST ${ROOM}/messages`]: (request: Asked) => ({ body: { message: { ...JSON.parse(request.body!), author: "u1", at: ago(0) } } }),
  [`GET ${ORIGIN}/api/sessions/${thread.sessionId}/reply`]: { body: { text: "The cookie is read too early." } },
  ...more,
});

async function room(more?: Record<string, unknown>, info?: Record<string, unknown>, storage: Record<string, string> = {}): Promise<App> {
  const app = await open("../TestApp.tsx", { storage: { ...signedIn, ...storage }, platform: "macos", width: 1200, height: 800, network: network(more, info) });
  await app.press("id:workspace-room-w1");
  await app.waitFor("id:room-messages");
  return app;
}

describe("what a room's message says", () => {
  const handles = roomHandles(agents, [...members, { userId: "u3333333", displayName: "reviewer" }, { userId: "u4", displayName: "李 雷" }]);

  test("mentions are the agents and people it names, by a name each has alone, outside code and addresses", () => {
    expect(handles.map(item => item.label)).toEqual(["@reviewer", "@ada", "@GraceHopper", "@reviewer-u33333", "@李雷"]);
    expect(mentionsIn("@reviewer look, @Ada and @gracehopper. @李雷?", handles)).toEqual({ agents: ["reviewer"], people: ["u1", "u2", "u4"] });
    expect(mentionsIn("(@reviewer) @reviewer", handles)).toEqual({ agents: ["reviewer"], people: [] });
    for (const none of ["me@reviewer", "`@reviewer`", "```\n@reviewer\n```", "```\n@reviewer", "@reviewers", "@reviewer-u33333", "https://x.test/@reviewer", "reviewer"]) expect(mentionsIn(none, handles).agents).toEqual([]);
  });

  test("names are offered while one is typed at the end, and not once it is whole", () => {
    const offered = (draft: string) => mentionSuggestions(draft, handles).map(item => item.draft);
    expect(offered("Hi @")).toEqual(["Hi @reviewer ", "Hi @ada ", "Hi @GraceHopper ", "Hi @reviewer-u33333 ", "Hi @李雷 "]);
    expect(offered("Hi @hop")).toEqual(["Hi @GraceHopper "]);
    expect(offered("@ada")).toEqual([]);
    for (const none of ["Hi", "me@ad", "@ada then"]) expect(offered(none)).toEqual([]);
  });

  test("the mentions it carries stand out, no other @ does, and lines and code stay as typed", () => {
    const shown = (text: string) => roomMarkdown(text, { people: ["u2", "u3333333"], threads: [{ ...thread, state: "started" }] }, handles);
    expect(shown("@reviewer see @ada and @GraceHopper\nthen\n\n`@reviewer`")).toBe("**@reviewer** see @ada and **@GraceHopper**  \nthen\n\n`@reviewer`");
    expect(shown("```\na\nb @reviewer\n```\n@reviewer-u33333")).toBe("```\na\nb @reviewer\n```\n**@reviewer\\-u33333**");
  });

  test("a later page joins the earlier ones read, or replaces them where messages between are missing", () => {
    const message = (name: string) => ({ id: name, author: "u1", at: ago(1), text: name });
    const page = (names: string, more = true) => ({ messages: [...names].map(message), quoted: [], more, revision: names });
    const names = (shown: { messages: { id: string }[] }) => shown.messages.map(item => item.id).join("");
    let shown = latestRoom(null, page("cde"));
    shown = olderRoom(shown, page("ab", false), "c");
    expect([names(shown), shown.more]).toEqual(["abcde", false]);
    expect(names(olderRoom(shown, page("ab", false), "c"))).toBe("abcde");
    shown = latestRoom(shown, page("def"));
    expect([names(shown), shown.more]).toEqual(["abcdef", false]);
    expect(changedRoom(shown, { ...message("b"), text: "new" }).messages[1]!.text).toBe("new");
    shown = latestRoom(shown, page("xyz"));
    expect([names(shown), shown.more]).toEqual(["xyz", true]);
    expect(followsOn(message("b"), message("a"))).toBe(true);
    expect(followsOn({ ...message("b"), author: "u2" }, message("a"))).toBe(false);
  });

  test("messages read back are read again, as far back as they were, once the room changed", async () => {
    const message = (name: string, text = name) => ({ id: name, author: "u1", at: ago(1), text });
    const pages: Record<string, { messages: ReturnType<typeof message>[]; more: boolean }> = { e: { messages: [message("c", "new"), message("d")], more: true }, c: { messages: [message("a"), message("b")], more: true } };
    const kept = { messages: [..."bcdef"].map(name => message(name)), quoted: new Map(), more: true, revision: "r1" };
    const read: string[] = [];
    const older = await readAgain(kept, "e", async before => { read.push(before); return { ...pages[before]!, quoted: [], revision: "r2" }; });
    expect(read).toEqual(["e", "c"]);
    expect(againRoom(kept, older!, "e").messages.map(item => item.text)).toEqual(["a", "b", "new", "d", "e", "f"]);
    expect(await readAgain(kept, "b", async () => { throw new Error("not asked"); })).toBe(null);
  });

  test("what a device keeps of a page is its latest messages, with nothing that was only true then", () => {
    const messages = Array.from({ length: 40 }, (_, index) => ({ id: `m${index}`, author: "u1", at: ago(40 - index), text: "x".repeat(8_000), ...(index === 39 ? { replyTo: "m0", threads: [{ ...thread, state: "started" as const, error: "No answer", record: { ...sessionRecord, activity: "working" } as never }] } : {}) }));
    const kept = keptRoom({ messages, quoted: [], more: false, revision: "r1" });
    expect(kept.messages.length).toBe(24);
    expect([kept.messages.at(-1)!.id, kept.more, kept.quoted.map(item => item.id)]).toEqual(["m39", true, ["m0"]]);
    expect(kept.messages.at(-1)!.threads).toEqual([{ ...thread, state: "unknown" }]);
    const small = keptRoom({ messages: messages.slice(0, 2), quoted: [], more: false, revision: "r1" });
    expect([small.messages.length, small.more]).toEqual([2, false]);
  });

  test("a thread says how it goes, and can be started only once it surely wasn't", () => {
    const posted = ago(5);
    expect(threadStatus({ ...thread, state: "started" }, { ...sessionRecord, activity: "waiting" } as never, posted)).toMatchObject({ label: "Needs you", startable: false });
    expect(threadStatus({ ...thread, state: "not-started" }, undefined, posted)).toMatchObject({ label: "Not started", startable: true });
    expect(threadStatus({ ...thread, state: "not-started" }, undefined, ago(0))).toMatchObject({ label: "Starting", startable: false });
    expect(threadStatus({ ...thread, state: "not-started", error: "Refused" }, undefined, ago(0))).toMatchObject({ label: "Not started", startable: true });
    const { activity: _activity, ...cached } = sessionRecord;
    const untold = { ...sessionRecord, activity: "idle" };
    expect(threadStatus({ ...thread, state: "unknown" }, cached as never, posted).startable).toBe(false);
    expect(threadStatus({ ...thread, state: "not-started", given: true }, cached as never, posted).startable).toBe(false);
    expect(threadStatus({ ...thread, state: "started", given: true }, untold as never, posted)).toMatchObject({ label: "Idle", startable: false });
    expect(threadStatus({ ...thread, state: "unknown", given: true }, undefined, posted)).toMatchObject({ label: "Host not reached", startable: false });
    expect(threadStatus({ ...thread, state: "not-started", error: "Refused" }, untold as never, ago(0))).toMatchObject({ label: "Not started", startable: true });
    expect(threadStatus({ ...thread, state: "not-started" }, untold as never, posted)).toMatchObject({ label: "Not started", startable: true });
    expect(threadStatus({ ...thread, state: "not-started" }, untold as never, ago(0))).toMatchObject({ label: "Starting", startable: false });
    expect(threadStatus({ ...thread, state: "not-started", error: "No answer" }, { ...sessionRecord, activity: "working" } as never, posted)).toMatchObject({ label: "In progress", startable: false });
    expect(threadStatus({ ...thread, state: "unknown" }, undefined, posted)).toMatchObject({ label: "Host not reached", startable: false });
  });
});

describe("a workspace's room", () => {
  test("shows who said what, and a mentioned agent's thread with how it ended, which opens the session", async () => {
    const app = await room();
    await app.waitFor("text:Grace Hopper");
    expect(app.texts().some(item => item.startsWith("Grace Hopper: The login test fails."))).toBe(true);
    await app.waitFor("text:The cookie is read too early.");
    expect(app.texts()).toContain("Done");
    expect(app.texts()).toContain("desk");
    await app.press("text:https://ci.example.com/run/7");
    await app.waitUntil(() => app.openedUrls().includes("https://ci.example.com/run/7"));
    expect(app.requests().some(item => item.url.includes("tracker.example"))).toBe(false);
    await app.press(`id:room-thread-${thread.sessionId}`);
    await app.waitUntil(() => app.requests().some(item => item.url === `${ORIGIN}/api/sessions/${encodeURIComponent(thread.sessionId)}`));
    expect(app.shows("id:room-messages")).toBe(false);
  });

  test("sends a reply that mentions people, and gives an agent its task only once its host is trusted, asked once", async () => {
    const app = await room();
    await app.press(`id:room-menu-${id("a")}`);
    await app.press(`id:room-reply-${id("a")}`);
    await app.waitFor("id:room-replying");
    await app.type("id:room-input", "Thanks @GraceHopper");
    await app.press("id:room-send");
    await app.waitUntil(() => asked(app, "POST", `${ROOM}/messages`).length === 1);
    const [reply] = asked(app, "POST", `${ROOM}/messages`);
    expect({ ...reply, id: typeof reply.id === "string" && /^[A-Za-z0-9_-]{22}$/.test(reply.id) }).toEqual({ id: true, text: "Thanks @GraceHopper", replyTo: id("a"), people: ["u2"] });
    await app.waitUntil(() => !app.shows("id:room-replying"));

    await app.type("id:room-input", "@reviewer look at it");
    await app.waitUntil(() => app.texts().some(item => item === "@reviewer starts on desk, Grace Hopper's host · Claude Opus · High"));
    const titles: string[] = [];
    let answer = "Cancel";
    app.onDialog(dialog => { titles.push(dialog.title ?? ""); return answer; });
    await app.press("id:room-send");
    await app.waitUntil(() => titles.length === 1 && app.enabled("id:room-send"));
    expect(asked(app, "POST", `${ROOM}/messages`).length).toBe(1);
    answer = "Trust this host";
    await app.press("id:room-send");
    await app.waitUntil(() => asked(app, "POST", `${ROOM}/messages`).length === 2);
    expect(asked(app, "POST", `${ROOM}/messages`)[1]).toMatchObject({ text: "@reviewer look at it", agents: [{ agent: "reviewer", modelId: `${key("b")}/anthropic/claude-opus`, thinkingLevel: "high" }] });
    await app.waitUntil(() => app.storage()["pikibun.roomHosts"]?.includes(key("b")) === true);
    await app.type("id:room-input", "@reviewer and this");
    await app.waitUntil(() => app.enabled("id:room-send"));
    await app.press("id:room-send");
    await app.waitUntil(() => asked(app, "POST", `${ROOM}/messages`).length === 3);
    expect(titles).toEqual(["Start @reviewer on Grace Hopper's host?", "Start @reviewer on Grace Hopper's host?"]);
  });

  test("keeps what was typed when it can't be sent, and sends it again as the same message", async () => {
    let fail = true;
    const app = await room({ [`POST ${ROOM}/messages`]: (request: Asked) => (fail ? { status: 502, body: { error: "The host didn't answer" } } : { body: { message: { ...JSON.parse(request.body!), author: "u1", at: ago(0) } } }) });
    await app.type("id:room-input", "Hello");
    await app.press("id:room-send");
    await app.waitFor("text:The host didn't answer");
    fail = false;
    await app.press("id:room-send");
    await app.waitUntil(() => asked(app, "POST", `${ROOM}/messages`).length === 2);
    const [first, second] = asked(app, "POST", `${ROOM}/messages`);
    expect(second).toEqual(first);
  });

  test("gives no task to an agent that no host can run, and says why", async () => {
    const app = await room({ [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [{ ...desk, online: false }] } } });
    await app.type("id:room-input", "@reviewer look");
    await app.waitFor("text:@reviewer can't run now");
    expect(app.texts().join(" ")).toContain("desk isn't reached.");
    expect(app.enabled("id:room-send")).toBe(false);
  });

  test("lets the author start a thread that didn't, and nobody else", async () => {
    const stopped = { ...talk[1]!, threads: [{ ...thread, state: "not-started" }] };
    const start = `${ROOM}/messages/${id("b")}/threads/reviewer`;
    const listed = (message: Record<string, unknown>) => ({ [`GET ${ROOM}/messages`]: { body: { messages: [talk[0], message], quoted: [], more: false, revision: "r1" } }, [`POST ${start}`]: { body: { sessionId: thread.sessionId } } });
    const app = await room(listed(stopped), {}, { "pikibun.roomHosts": JSON.stringify([`u1 u2 ${key("b")}`]) });
    await app.waitFor("text:Not started");
    await app.press(`id:room-thread-start-${thread.sessionId}`);
    await app.waitUntil(() => asked(app, "POST", start).length === 1);
    expect(asked(app, "POST", start)[0]).toEqual({ modelId: `${key("b")}/anthropic/claude-opus`, thinkingLevel: "high" });
    const lost = await room(listed({ ...stopped, threads: [{ ...thread, state: "not-started", error: "The task wasn't taken", record: { ...sessionRecord, id: thread.sessionId, activity: "idle" } }] }), {}, { "pikibun.roomHosts": JSON.stringify([`u1 u2 ${key("b")}`]) });
    await lost.waitFor("text:The task wasn't taken");
    await lost.press(`id:room-thread-start-${thread.sessionId}`);
    await lost.waitUntil(() => asked(lost, "POST", start).length === 1);
    expect(lost.shows("id:room-messages")).toBe(true);
    const mine = { ...desk, id: key("c"), name: "ada-mac", ownerId: "u1", ownerName: "Ada Lovelace" };
    const moved = await room({ ...listed(stopped), [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [{ ...desk, online: false }, mine] } } });
    const titles: string[] = [];
    let answer = "Cancel";
    moved.onDialog(dialog => { titles.push(dialog.title ?? ""); return answer; });
    await moved.waitFor("text:Not started");
    await moved.press(`id:room-thread-start-${thread.sessionId}`);
    await moved.waitUntil(() => titles.length === 1);
    expect(asked(moved, "POST", start)).toEqual([]);
    answer = "Start it there";
    await moved.press(`id:room-thread-start-${thread.sessionId}`);
    await moved.waitUntil(() => asked(moved, "POST", start).length === 1);
    expect(titles[1]).toBe("Start @reviewer on ada-mac instead?");
    expect(asked(moved, "POST", start)[0].modelId).toBe(`${key("c")}/anthropic/claude-opus`);
    const other = await room(listed({ ...stopped, author: "u2" }));
    await other.waitFor("text:Only Grace Hopper can start it.");
    expect(other.shows(`id:room-thread-start-${thread.sessionId}`)).toBe(false);
  });

  test("lets people change their own messages, owners and admins delete any, and a viewer only read", async () => {
    const mine = `${ROOM}/messages/${id("b")}`;
    const app = await room({ [`PATCH ${mine}`]: { body: { message: { ...talk[1]!, threads: undefined, text: "@reviewer why now?", editedAt: ago(0) } } }, [`DELETE ${ROOM}/messages/${id("a")}`]: { body: { message: { id: id("a"), author: "u2", at: ago(30), text: "", deletedAt: ago(0) } } } });
    await app.press(`id:room-menu-${id("b")}`);
    await app.press(`id:room-edit-${id("b")}`);
    await app.waitFor("id:room-edit-text");
    await app.clear("id:room-edit-text");
    await app.type("id:room-edit-text", "@reviewer why now?");
    await app.press("id:room-edit-save");
    await app.waitUntil(() => app.texts().some(item => item === "Edited"));
    expect(asked(app, "PATCH", mine)).toEqual([{ text: "@reviewer why now?" }]);
    expect(app.shows(`id:room-thread-${thread.sessionId}`)).toBe(true);
    await app.press(`id:room-menu-${id("a")}`);
    expect(app.shows(`id:room-edit-${id("a")}`)).toBe(false);
    app.onDialog(dialog => (dialog.title === "Delete this message?" ? "Delete" : null));
    await app.press(`id:room-delete-${id("a")}`);
    await app.waitFor("text:This message was deleted");
    const viewer = await room({}, { posts: false, manages: false });
    await viewer.waitFor("id:room-viewer");
    expect(viewer.shows("id:room-input")).toBe(false);
    await viewer.press(`id:room-menu-${id("a")}`);
    await viewer.waitFor(`id:room-copy-${id("a")}`);
    for (const none of ["reply", "edit", "delete"]) expect(viewer.shows(`id:room-${none}-${id("a")}`)).toBe(false);
  });

  test("says whose host is off when it can't be read", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: network({ [`GET ${ROOM}/messages`]: { status: 502, body: { error: "It can't be reached." } } }) });
    await app.press("id:workspace-room-w1");
    await app.waitFor("id:room-away");
    expect(app.texts().join(" ")).toContain("It can't be reached. desk, Grace Hopper's host, keeps this room");
  });

  test("is read from what the device kept, at once and while its host is off", async () => {
    const stopped = { ...talk[1]!, threads: [{ ...thread, state: "not-started" }, { ...thread, agent: "scout", sessionId: `s9.${key("b")}`, state: "started", record: { ...sessionRecord, id: `s9.${key("b")}`, title: "Look around", activity: "working" } }] };
    const first = await room({ [`GET ${ROOM}/messages`]: { body: { messages: [talk[0], stopped], quoted: [], more: false, revision: "r1" } } });
    await first.waitFor("text:Grace Hopper");
    await first.waitUntil(() => first.storage()["pikibun.keptRooms"]?.includes("The login test fails.") === true);
    const storage = first.storage();
    let answer: (value: unknown) => void = () => undefined;
    const off = await open("../TestApp.tsx", { storage, platform: "macos", width: 1200, height: 800, network: network({ [`GET ${ROOM}/messages`]: () => new Promise(done => { answer = done; }) }) });
    await off.waitFor("text:Grace Hopper");
    await off.waitFor("id:room-checking");
    expect(off.texts().filter(item => item === "Can't tell now").length).toBe(2);
    expect(off.texts()).not.toContain("In progress");
    expect(off.texts()).toContain("Showing what this device kept. Asking desk for newer messages…");
    expect(off.shows(`id:room-thread-start-${thread.sessionId}`)).toBe(false);
    answer({ status: 502, body: { error: "It can't be reached." } });
    await off.waitFor("text:These messages may be out of date");
    expect(off.texts().join(" ")).toContain("You can write in it, and see newer messages, once that host is on.");
    expect(off.shows("id:room-checking")).toBe(false);
    expect(off.texts()).toContain("https://ci.example.com/run/7");
    const left = await open("../TestApp.tsx", { storage, platform: "macos", width: 1200, height: 800, network: network({ [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, id: "w2" }] } } }) });
    await left.waitFor("id:new-message");
    await left.waitUntil(() => !left.storage()["pikibun.keptRooms"]?.includes("The login test fails."));
  });

  test("is a page of its own on a phone, with a way back", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, width: 390, height: 844, network: network() });
    await app.press("id:workspace-room-w1");
    await app.waitFor("id:room-input");
    await app.waitFor("text:The cookie is read too early.");
  });
});

describe("the first page of a workspace with a room", () => {
  const two = [{ ...workspace, room: true, members: 2 }, { ...workspace, id: "w2", name: "Difference Engine", members: 2 }];
  const listed = (workspaces: unknown[]) => ({ [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces } }, [`GET ${ORIGIN}/api/workspaces/w2/*`]: { status: 404, body: { error: "None" } } });
  const start = (storage: Record<string, string> = {}, more: Record<string, unknown> = {}, workspaces: unknown[] = two, options: Record<string, unknown> = {}) =>
    open("../TestApp.tsx", { storage: { ...signedIn, ...storage }, platform: "macos", width: 1200, height: 800, network: network({ ...listed(workspaces), ...more }), ...options });

  test("is its room, when the app opens on the workspace used last", async () => {
    const first = await start();
    await first.waitFor("id:room-messages");
    expect(first.storage()["pikibun.lastWorkspace"]).toBe("w1");
    await first.press("id:new-session");
    await first.waitFor("id:new-message");
    expect(first.shows("id:room-messages")).toBe(false);
    const other = await start({ "pikibun.lastWorkspace": "w2" });
    await other.waitFor("id:new-message");
    expect(other.shows("id:room-messages")).toBe(false);
    const gone = await start({ "pikibun.lastWorkspace": "w9" }, {}, [{ ...two[0], hidden: true }, two[1]]);
    await gone.waitFor("id:new-message");
    expect(gone.shows("id:room-messages")).toBe(false);
  });

  test("is not put before the page an address names", async () => {
    const page = (route: string) => ({ platform: "web", host: { handlers: { "page.route": route, "page.base": "", "page.setRoute": null, "page.open": null } } });
    const named = await start({}, {}, two, page("#/s/s1"));
    await named.waitFor("id:composer-input");
    expect(named.shows("id:room-messages")).toBe(false);
    const home = await start({}, {}, two, page("#/"));
    await home.waitFor("id:room-messages");
  });

  test("is opened by its row in the sidebar, which folds it once it is shown", async () => {
    const app = await start({ "pikibun.lastWorkspace": "w2" });
    await app.waitFor("id:new-message");
    await app.press("id:workspace-row-w1");
    await app.waitFor("id:room-messages");
    expect(app.shows("id:session-row-s1")).toBe(true);
    await app.press("id:workspace-row-w1");
    await app.waitUntil(() => !app.shows("id:session-row-s1"));
    expect(app.shows("id:room-messages")).toBe(true);
    const phone = await start({}, {}, two, { platform: "ios", width: 390, height: 844 });
    await phone.waitFor("id:workspace-row-w1");
    expect(phone.shows("id:room-messages")).toBe(false);
    await phone.longPress("id:workspace-row-w1");
    await phone.press("id:workspace-fold-w1");
    await phone.waitUntil(() => !phone.shows("id:session-row-s1"));
    await phone.press("id:workspace-row-w1");
    await phone.waitFor("id:room-messages");
    await phone.press("id:header-back");
    await phone.waitFor("id:workspace-row-w1");
    expect(phone.shows("id:session-row-s1")).toBe(false);
  });

  test("tells an owner or admin of one without a room that they can start it, until told not to", async () => {
    const alone = [{ ...two[1], id: "w1", name: "Analytical Engine" }];
    const app = await start({}, {}, alone);
    await app.waitFor("id:room-hint");
    await app.press("id:room-hint-dismiss");
    await app.waitUntil(() => !app.shows("id:room-hint"));
    expect(JSON.parse(app.storage()["pikibun.roomHints"]!)).toEqual(["w1"]);
    const told = await start({ "pikibun.roomHints": "[\"w1\"]" }, {}, alone);
    await told.waitFor("id:new-message");
    expect(told.shows("id:room-hint")).toBe(false);
    for (const none of [{ ...alone[0], role: "member" }, { ...alone[0], members: 1 }]) {
      const other = await start({}, {}, [none]);
      await other.waitFor("id:new-message");
      expect(other.shows("id:room-hint")).toBe(false);
    }
    const starts = await start({}, {}, alone);
    await starts.waitFor("id:room-hint-start");
    await starts.press("id:room-hint-start");
    await starts.waitFor("id:workspace-room");
  });
});

describe("a workspace's room in its settings", () => {
  test("is started by an owner or admin on a host they choose, and closed", async () => {
    let kept: unknown = null;
    const info = () => ({ body: { home: kept, posts: true, manages: true, choices: [home] } });
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 900, network: network({
      [`GET ${ROOM}`]: info, [`PUT ${ROOM}`]: (request: Asked) => { kept = JSON.parse(request.body!).host ? home : null; return info(); },
    }) });
    await app.press("id:workspace-room-w1");
    await app.waitFor("text:Analytical Engine has no room yet");
    await app.press("id:room-choose-host");
    await app.waitFor(`id:workspace-room-choose-${key("b")}`);
    const said: string[] = [];
    app.onDialog(dialog => { said.push(`${dialog.title} ${dialog.message ?? ""}`); return dialog.title === "Close the room?" ? "Close it" : "Start the room"; });
    await app.press(`id:workspace-room-choose-${key("b")}`);
    await app.waitFor("text:Kept by desk");
    expect(asked(app, "PUT", ROOM)).toEqual([{ host: key("b") }]);
    expect(said[0]).toContain("Keep the room on desk?");
    expect(said[0]).toContain("Grace Hopper, its owner, can read them");
    await app.press("id:workspace-room-close");
    await app.waitFor("id:workspace-room-none");
    expect(asked(app, "PUT", ROOM)[1]).toEqual({ host: null });
  });

  test("says how its host keeps the messages, and lets an owner or admin encrypt them where the host's keychain is on", async () => {
    let kept = { encrypted: false, keychain: true, messages: 1204, bytes: 2_202_009 };
    const settings = async (more: Record<string, unknown> = {}, info: Record<string, unknown> = {}) => {
      const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 900, network: network({ [`GET ${ROOM}/storage`]: () => ({ body: kept }),
        [`PUT ${ROOM}/storage`]: (request: Asked) => { kept = { ...kept, encrypted: JSON.parse(request.body!).encrypted }; return { body: kept }; }, ...more }, info) });
      await app.press("id:workspace-options-w1");
      await app.press("id:workspace-settings-w1");
      await app.waitFor("id:workspace-room-storage");
      return app;
    };
    const app = await settings();
    await app.waitUntil(() => app.texts().some(item => item.startsWith("1,204 messages, 2.1 MB. They are plain text in a file on desk's disk.")));
    await app.press("id:workspace-room-encrypt");
    await app.waitUntil(() => app.texts().some(item => item.includes("encrypted on desk's disk, with a key its keychain protects")));
    app.onDialog(dialog => (dialog.title === "Keep the room as plain text?" ? "Stop encrypting" : null));
    await app.press("id:workspace-room-encrypt");
    await app.waitUntil(() => asked(app, "PUT", `${ROOM}/storage`).length === 2);
    expect(asked(app, "PUT", `${ROOM}/storage`)).toEqual([{ encrypted: true }, { encrypted: false }]);
    kept = { ...kept, encrypted: false, keychain: false };
    const open2 = await settings();
    await open2.waitUntil(() => open2.texts().some(item => item.includes("pikibun mesh keychain on")));
    expect(open2.enabled("id:workspace-room-encrypt")).toBe(false);
    kept = { ...kept, encrypted: true };
    const beside = await settings({}, { manages: false });
    await beside.waitUntil(() => beside.texts().some(item => item.includes("the key lies beside it")));
    expect(beside.shows("id:workspace-room-encrypt")).toBe(false);
    const off = await settings({ [`GET ${ROOM}/storage`]: { status: 502, body: { error: "No answer." } } });
    await off.waitUntil(() => off.texts().some(item => item.startsWith("desk can't be asked now")));
  });

  test("isn't offered to members to start", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 900, network: network({ [`GET ${ROOM}`]: { body: { home: null, posts: true, manages: false, choices: [] } } }) });
    await app.press("id:workspace-room-w1");
    await app.waitFor("text:Analytical Engine has no room yet");
    expect(app.shows("id:room-choose-host")).toBe(false);
  });
});
