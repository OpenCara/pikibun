import { encodeMeshCode } from "../../../packages/shared/src/mesh";
import { describe, expect, open, test } from "nsh/test";
import { ORIGIN, server, sessionRecord, signedIn, view, workspace } from "./fixtures";

describe("an invite link", () => {
  const invitation = encodeMeshCode({ kind: "join", address: { device: "h".repeat(43), relay: "https://relay.example/" }, secret: "s".repeat(32), workspace: "w".repeat(43) });
  const opened = (code: string, network: Record<string, unknown> = {}) => open("../TestApp.tsx", {
    platform: "web", storage: signedIn, network: server(network),
    host: { handlers: { "page.route": `#/join/${encodeURIComponent(code)}`, "page.setRoute": null, "page.base": "https://app.example" } },
  });

  test("names the device that showed the invitation, and joins by its code, once", async () => {
    const app = await opened(invitation, { [`POST ${ORIGIN}/api/workspaces/join`]: { body: { workspaceId: "w1", role: "admin" } } });
    await app.waitFor("id:join-ask");
    expect(app.texts().some(text => text.includes("on the device whose key starts with hhhhhhhh"))).toBe(true);
    await app.press("id:join-ask");
    await app.waitFor("id:join-done");
    expect(app.texts().some(text => text.includes("You joined Analytical Engine as an admin."))).toBe(true);
    const asked = app.requests().filter(item => item.method === "POST" && item.url.endsWith("/api/workspaces/join"));
    expect(asked.map(item => JSON.parse(item.body ?? "{}"))).toEqual([{ code: invitation }]);
  });

  test("says why it didn't join, and takes neither a code that enrols a device nor other text for an invitation", async () => {
    const refused = await opened(invitation, { [`POST ${ORIGIN}/api/workspaces/join`]: { status: 403, body: { error: { code: "refused", message: "That code isn't valid here, was used already, or is too old. Ask for a new one" } } } });
    await refused.waitFor("id:join-ask");
    await refused.press("id:join-ask");
    await refused.waitFor("text:That code isn't valid here, was used already, or is too old. Ask for a new one");
    expect(refused.shows("id:join-done")).toBe(false);
    const enrols = encodeMeshCode({ kind: "enrol", address: { device: "h".repeat(43) }, secret: "s".repeat(32), person: "p".repeat(43) });
    const wrong = await opened(enrols);
    await wrong.waitFor("id:join-invalid");
    expect(wrong.texts().some(text => text.includes("This code enrols a device as its person."))).toBe(true);
    const nothing = await opened("invite-token");
    await nothing.waitFor("id:join-invalid");
    expect(nothing.shows("id:join-ask")).toBe(false);
  });
});

describe("the session list", () => {
  const teammates = { ...sessionRecord, id: "s5", ownerId: "u2", ownerName: "Grace Hopper", title: "Babbage's notes", permissions: ["read"] };
  const helped = { ...sessionRecord, id: "s6", ownerId: "u3", ownerName: "Charles Babbage", title: "Engine drawings", permissions: ["read", "ask", "write"] };
  const network = () => server({ [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [{ ...sessionRecord, ownerName: "Ada Lovelace" }, teammates, helped] } } });

  test("names the owner beside someone else's session, and finds sessions by it", async () => {
    const app = await open("../TestApp.tsx", { network: network(), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await app.waitFor("id:session-row-s5");
    expect(app.texts()).toContain("Needs you · Grace Hopper · Viewer");
    expect(app.texts()).toContain("Needs you · Charles Babbage");
    expect(app.texts().some(text => text.includes("· Ada Lovelace"))).toBe(false);
    await app.type("id:session-search", "grace");
    await app.waitUntil(() => !app.shows("id:session-row-s6"));
    expect(app.shows("id:session-row-s5")).toBe(true);
    expect(app.shows("id:session-row-s1")).toBe(false);
  });

  test("every session's page names the owner too", async () => {
    const app = await open("../TestApp.tsx", { network: network(), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await app.waitFor("id:all-sessions");
    await app.press("id:all-sessions");
    await app.waitFor("id:sessions-row-s5");
    const texts = app.texts().join("\n");
    expect(texts).toContain("Grace Hopper · Viewer · ");
    expect(texts).toContain("Yours · ");
    expect(texts).not.toContain("Workspace-visible");
  });
});

describe("private sessions on a computer", () => {
  test("each computer's private sessions are listed in the private workspace as any other, by computer, and marked offline while it is", async () => {
    const laptop = { ...sessionRecord, id: "p1", title: "Kept on my laptop", forwarded: { hostName: "Ada's laptop", online: false } };
    const desktop = { ...sessionRecord, id: "p2", title: "On the desktop", forwarded: { hostName: "Ada's desktop", online: true } };
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1280, height: 820, network: server({
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, personal: true, name: "Private" }] } },
      [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [sessionRecord, laptop, desktop] } },
    }) });
    await app.waitFor("id:session-row-p1");
    const texts = app.texts().join("\n");
    expect(texts).toContain("Ada's laptop · Offline");
    expect(texts).toContain("Ada's desktop\n");
    expect(texts).not.toContain("Bring here");
    expect(app.requests().some(item => item.url.includes("/api/portable-sessions"))).toBe(false);
  });
});

describe("the lists the device kept", () => {
  const kept = (person: string) => ({
    "pikibun.keptLists": JSON.stringify({ person, lists: { "/api/sessions": { at: 1, text: JSON.stringify({ sessions: [{ ...sessionRecord, id: "k1", title: "Kept from last time" }] }) } } }),
  });

  test("show at once while the hosts haven't answered, and give way to their answer", async () => {
    let answered = false;
    const app = await open("../TestApp.tsx", { storage: { ...signedIn, ...kept("u1") }, platform: "macos", width: 1280, height: 820, network: server({
      [`GET ${ORIGIN}/api/sessions`]: () => (answered ? { body: { sessions: [sessionRecord] } } : { status: 503, body: { error: "Not yet" } }),
    }) });
    await app.waitFor("id:session-row-k1");
    answered = true;
    await app.press("label:Try again");
    await app.waitFor("id:session-row-s1");
    expect(app.shows("id:session-row-k1")).toBe(false);
  });

  test("are another person's to nobody else", async () => {
    const app = await open("../TestApp.tsx", { storage: { ...signedIn, ...kept("someone-else") }, platform: "macos", width: 1280, height: 820, network: server({
      [`GET ${ORIGIN}/api/sessions`]: { status: 503, body: { error: "Not yet" } },
    }) });
    await app.waitFor("label:Try again");
    expect(app.shows("id:session-row-k1")).toBe(false);
  });
});

describe("a session the device kept", () => {
  const kept = (person: string, minutesAgo: number) => ({
    "pikibun.keptSessions": JSON.stringify({ person, sessions: { s1: { at: Date.now() - minutesAgo * 60_000, text: JSON.stringify({ view, revision: "r1", session: sessionRecord }) } } }),
  });
  const away = (status = 502) => server({
    [`GET ${ORIGIN}/api/sessions/s1`]: { status, body: { error: { code: status === 404 ? "not_found" : "host_unreachable", message: status === 404 ? "This host has no such session for you." : "ada-mac can't be reached." } } },
    [`GET ${ORIGIN}/api/sessions/s1/view`]: { status, body: { error: { code: status === 404 ? "not_found" : "host_unreachable", message: status === 404 ? "This host has no such session for you." : "ada-mac can't be reached." } } },
  });

  test("shows its copy while the host can't be reached, saying so and how old it is", async () => {
    const app = await open("../TestApp.tsx", { storage: { ...signedIn, ...kept("u1", 10) }, platform: "macos", width: 1280, height: 820, network: away() });
    await app.press("id:session-row-s1");
    await app.waitFor("text:Why does the login test fail on CI?");
    await app.waitFor("id:session-kept-copy");
    const texts = app.texts().join("\n");
    expect(texts).toContain("Showing the copy kept on this device");
    expect(texts).toContain("Kept copy");
    expect(texts).toContain("ada-mac can't be reached.");
    expect(app.shows("text:Unable to open session")).toBe(false);
  });

  test("shows nothing it kept more than an hour ago, or for another person", async () => {
    for (const storage of [kept("u1", 61), kept("someone-else", 10)]) {
      const app = await open("../TestApp.tsx", { storage: { ...signedIn, ...storage }, platform: "macos", width: 1280, height: 820, network: away() });
      await app.press("id:session-row-s1");
      await app.waitFor("text:Unable to open session");
      expect(app.shows("text:Why does the login test fail on CI?")).toBe(false);
      expect(app.shows("id:session-kept-copy")).toBe(false);
    }
  });

  test("forgets its copy once the host says the session isn't the person's", async () => {
    const app = await open("../TestApp.tsx", { storage: { ...signedIn, ...kept("u1", 10) }, platform: "macos", width: 1280, height: 820, network: away(404) });
    await app.press("id:session-row-s1");
    await app.waitFor("text:Unable to open session");
    await app.waitUntil(() => app.storage()["pikibun.keptSessions"] === undefined, { timeout: 10_000 });
    expect(app.shows("text:Why does the login test fail on CI?")).toBe(false);
  });

  test("is kept as the host shows it, for its person", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1280, height: 820, network: server() });
    await app.press("id:session-row-s1");
    await app.waitFor("text:Why does the login test fail on CI?");
    await app.waitUntil(() => Boolean(app.storage()["pikibun.keptSessions"]), { timeout: 15_000 });
    const stored = JSON.parse(app.storage()["pikibun.keptSessions"]!) as { person: string; sessions: Record<string, { at: number; text: string }> };
    expect(stored.person).toBe("u1");
    const copy = JSON.parse(stored.sessions.s1!.text) as { view: typeof view; session: typeof sessionRecord };
    expect(copy.view.entries.map(entry => entry.text)).toEqual(view.entries.map(entry => entry.text));
    expect(copy.session.title).toBe(sessionRecord.title);
  });
});

describe("every session", () => {
  test("lists them by workspace, searchable, and opens one", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await app.waitFor("id:all-sessions");
    await app.press("id:all-sessions");
    await app.waitFor("id:sessions-row-s1");
    expect(app.shows("id:sessions-row-s2")).toBe(false);
    expect(app.requests().some(item => item.url.includes("archived="))).toBe(false);
    await app.press("id:sessions-archived");
    await app.waitFor("id:sessions-row-s2");
    expect(app.requests().some(item => item.url.endsWith("/api/sessions?archived=all"))).toBe(true);
    await app.type("id:sessions-search", "flaky");
    await app.waitUntil(() => !app.shows("id:sessions-row-s2"));
    await app.press("id:sessions-row-s1");
    await app.waitFor("id:composer-input");
  });
});
