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
  const copy = JSON.stringify({ view, revision: "r1", session: sessionRecord });
  const index = (person: string, minutesAgo: number, shelf = "storage") => ({
    "pikibun.keptSessions": JSON.stringify({ person, shelf, sessions: { s1: { at: Date.now() - minutesAgo * 60_000, bytes: copy.length, hash: "00000000" } } }),
  });
  const kept = (person: string, minutesAgo: number) => ({ ...index(person, minutesAgo), "pikibun.keptSession.s1": copy });
  const FOLDER = "/data/pikibun/kept-sessions";
  const files = (seed: Record<string, string> = {}) => {
    const held = new Map(Object.entries(seed));
    const missing = (path: string) => Object.assign(new Error(`ENOENT: no such file or directory, ${path}`), { code: "ENOENT" });
    const module = {
      mkdir: () => undefined,
      writeFile: (path: string, text: string) => { held.set(path, text); },
      readFile: (path: string) => { const text = held.get(path); if (text === undefined) throw missing(path); return text; },
      rename: (from: string, to: string) => { const text = held.get(from); if (text === undefined) throw missing(from); held.delete(from); held.set(to, text); },
      unlink: (path: string) => { if (!held.delete(path)) throw missing(path); },
      readdir: (path: string) => [...held.keys()].filter(name => name.startsWith(`${path}/`)).map(name => name.slice(path.length + 1)),
    };
    return { held, modules: { "fs/promises": module, process: { "default.dataDir": "/data/pikibun" } } };
  };
  const page = (seed: Record<string, string> = {}) => {
    const held = new Map(Object.entries(seed));
    return { held, host: { handlers: {
      "page.route": "#/", "page.setRoute": null, "page.base": "https://app.example",
      "page.kept.ids": () => [...held.keys()],
      "page.kept.read": (args: { id: string }) => held.get(args.id) ?? null,
      "page.kept.write": (args: { id: string; text: string }) => { held.set(args.id, args.text); return null; },
      "page.kept.remove": (args: { id: string }) => { held.delete(args.id); return null; },
    } } };
  };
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
    await app.waitUntil(() => app.storage()["pikibun.keptSessions"] === undefined && app.storage()["pikibun.keptSession.s1"] === undefined, { timeout: 10_000 });
    expect(app.shows("text:Why does the login test fail on CI?")).toBe(false);
  });

  test("is kept in the app's storage as the host shows it, for its person, where the app has nowhere roomier", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1280, height: 820, network: server() });
    await app.press("id:session-row-s1");
    await app.waitFor("text:Why does the login test fail on CI?");
    await app.waitUntil(() => Boolean(app.storage()["pikibun.keptSession.s1"]), { timeout: 15_000 });
    const stored = JSON.parse(app.storage()["pikibun.keptSessions"]!) as { person: string; shelf: string; sessions: Record<string, { at: number; bytes: number }> };
    expect([stored.person, stored.shelf]).toEqual(["u1", "storage"]);
    expect(stored.sessions.s1!.bytes).toBeGreaterThan(0);
    const kept = JSON.parse(app.storage()["pikibun.keptSession.s1"]!) as { view: typeof view; session: typeof sessionRecord };
    expect(kept.view.entries.map(entry => entry.text)).toEqual(view.entries.map(entry => entry.text));
    expect(kept.session.title).toBe(sessionRecord.title);
  });

  test("is kept without sudo's prompt, and without the revision that would call the copy current", async () => {
    const sudo = { id: "prompt1", prompt: "Password:", command: "sudo -A true", requestedAt: "2026-11-06T09:10:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" };
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1280, height: 820,
      network: server({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, sudo }, revision: "r1" } } }) });
    await app.press("id:session-row-s1");
    await app.waitFor("id:sudo-prompt");
    await app.waitUntil(() => Boolean(app.storage()["pikibun.keptSession.s1"]), { timeout: 15_000 });
    const kept = JSON.parse(app.storage()["pikibun.keptSession.s1"]!) as { view: { sudo?: unknown }; revision?: string };
    expect([kept.view.sudo, kept.revision]).toEqual([undefined, undefined]);
  });

  test("is kept in a file under the app's data folder where it has one, shown from there, and nothing else is kept there", async () => {
    const disk = files({ [`${FOLDER}/left-over.json`]: copy, [`${FOLDER}/s9.json.abc.tmp`]: "partial" });
    const online = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1280, height: 820, network: server(), modules: disk.modules });
    await online.press("id:session-row-s1");
    await online.waitFor("text:Why does the login test fail on CI?");
    await online.waitUntil(() => disk.held.has(`${FOLDER}/s1.json`), { timeout: 15_000 });
    await online.waitUntil(() => Boolean(online.storage()["pikibun.keptSessions"]), { timeout: 5_000 });
    expect([...disk.held.keys()].sort()).toEqual([`${FOLDER}/s1.json`]);
    expect(online.storage()["pikibun.keptSession.s1"]).toBeUndefined();
    expect((JSON.parse(online.storage()["pikibun.keptSessions"]!) as { shelf: string }).shelf).toBe("files");

    const again = files(Object.fromEntries(disk.held));
    const offline = await open("../TestApp.tsx", { storage: online.storage(), platform: "macos", width: 1280, height: 820, network: away(), modules: again.modules });
    await offline.press("id:session-row-s1");
    await offline.waitFor("text:Why does the login test fail on CI?");
    await offline.waitFor("id:session-kept-copy");
  });

  test("is kept in the browser's IndexedDB on the web, through the page, and shown from there", async () => {
    const browser = page();
    const online = await open("../TestApp.tsx", { storage: signedIn, platform: "web", width: 1280, height: 820, network: server(), host: browser.host });
    await online.press("id:session-row-s1");
    await online.waitFor("text:Why does the login test fail on CI?");
    await online.waitUntil(() => browser.held.has("s1"), { timeout: 15_000 });
    expect(online.storage()["pikibun.keptSession.s1"]).toBeUndefined();

    const again = page(Object.fromEntries(browser.held));
    await online.waitUntil(() => Boolean(online.storage()["pikibun.keptSessions"]), { timeout: 5_000 });
    const offline = await open("../TestApp.tsx", { storage: online.storage(), platform: "web", width: 1280, height: 820, network: away(), host: again.host });
    await offline.press("id:session-row-s1");
    await offline.waitFor("text:Why does the login test fail on CI?");
    await offline.waitFor("id:session-kept-copy");
  });

  test("from an hour ago is dropped from the data folder when the app next reads it", async () => {
    const disk = files({ [`${FOLDER}/s1.json`]: copy });
    const app = await open("../TestApp.tsx", { storage: { ...signedIn, ...index("u1", 61, "files") }, platform: "macos", width: 1280, height: 820, network: away(), modules: disk.modules });
    await app.press("id:session-row-s1");
    await app.waitFor("text:Unable to open session");
    await app.waitUntil(() => !disk.held.has(`${FOLDER}/s1.json`), { timeout: 10_000 });
    await app.waitUntil(() => app.storage()["pikibun.keptSessions"] === undefined, { timeout: 10_000 });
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

  const posted = (app: { requests(): { method: string; url: string; body?: string | null }[] }, id: string) =>
    app.requests().filter(item => item.method === "POST" && item.url === `${ORIGIN}/api/sessions/${id}/archive`);
  const allSessions = async (network: Record<string, unknown>) => {
    const app = await open("../TestApp.tsx", { network: server(network), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await app.waitFor("id:all-sessions");
    await app.press("id:all-sessions");
    await app.waitFor("id:sessions-row-s1");
    return app;
  };

  test("selects several sessions the person manages and archives them at once, keeping the ones that failed selected", async () => {
    const mine = { ...sessionRecord, id: "s3", title: "Tidy the docs" };
    const theirs = { ...sessionRecord, id: "s5", ownerId: "u2", ownerName: "Grace Hopper", title: "Babbage's notes", permissions: ["read"] };
    const app = await allSessions({
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, ownerId: "u2", role: "member" }] } },
      [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [sessionRecord, mine, theirs] } },
      [`POST ${ORIGIN}/api/sessions/s1/archive`]: { body: { ok: true } },
      [`POST ${ORIGIN}/api/sessions/s3/archive`]: { status: 409, body: { error: { code: "busy", message: "The session is busy" } } },
    });
    await app.press("id:sessions-select");
    await app.waitFor("id:sessions-selection");
    expect(app.shows("id:sessions-check-s1")).toBe(true);
    expect(app.shows("id:sessions-check-s5")).toBe(false);
    await app.press("id:sessions-row-s5");
    expect(app.shows("id:composer-input")).toBe(false);
    await app.press("id:sessions-row-s1");
    await app.press("id:sessions-check-s3");
    await app.waitFor("text:2 selected");

    app.onDialog(() => "Cancel");
    await app.press("id:sessions-archive-selected");
    expect(posted(app, "s1").length + posted(app, "s3").length).toBe(0);

    app.onDialog(dialog => (dialog.title === "Archive 2 sessions?" ? "Archive" : null));
    await app.press("id:sessions-archive-selected");
    await app.waitFor("text:1 session archived. 1 session wasn't archived: The session is busy");
    expect(posted(app, "s1").length).toBe(1);
    expect(posted(app, "s5").length).toBe(0);
    expect(app.shows("id:sessions-selection")).toBe(true);
    expect(app.texts()).toContain("1 selected");
    await app.press("id:sessions-select-cancel");
    await app.waitUntil(() => !app.shows("id:sessions-selection"));
    expect(app.shows("id:sessions-check-s1")).toBe(false);
  });

  test("folds a workspace's sessions, and while selecting, its checkbox selects or clears every session in it that's shown", async () => {
    const mine = { ...sessionRecord, id: "s3", title: "Tidy the docs" };
    const app = await allSessions({ [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [sessionRecord, mine] } } });
    expect(app.shows("id:sessions-workspace-check-w1")).toBe(false);
    await app.press("id:sessions-workspace-w1");
    await app.waitUntil(() => !app.shows("id:sessions-row-s1"));
    expect(app.shows("id:sessions-workspace-count-w1")).toBe(true);
    await app.press("id:sessions-workspace-w1");
    await app.waitFor("id:sessions-row-s1");

    await app.press("id:sessions-select");
    await app.press("id:sessions-workspace-check-w1");
    await app.waitFor("text:2 selected");
    await app.press("id:sessions-check-s3");
    await app.waitFor("text:1 selected");
    await app.press("id:sessions-workspace-check-w1");
    await app.waitFor("text:2 selected");
    await app.press("id:sessions-workspace-check-w1");
    await app.waitFor("text:Select sessions to archive");
    await app.press("id:sessions-select-all");
    await app.waitFor("text:2 selected");
    await app.press("id:sessions-workspace-w1");
    await app.waitFor("text:Select sessions to archive");
    expect(app.shows("id:sessions-workspace-check-w1")).toBe(false);
  });

  test("asks about the open sessions the selected ones started, and archives a selected child through its selected parent", async () => {
    const child = { ...sessionRecord, id: "s3", title: "Side task", parentSessionId: "s1" };
    const other = { ...sessionRecord, id: "s4", title: "Other side task", parentSessionId: "s1" };
    const app = await allSessions({
      [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [sessionRecord, child, other] } },
      [`POST ${ORIGIN}/api/sessions/s1/archive`]: { body: { session: sessionRecord, children: { archived: ["s3", "s4"], skipped: 0 } } },
    });
    await app.press("id:sessions-select");
    await app.press("id:sessions-select-all");
    await app.waitFor("text:3 selected");
    await app.press("id:sessions-check-s4");
    await app.waitFor("text:2 selected");
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(`${dialog.title}`); return dialog.title === "Archive 2 sessions?" ? "Archive all" : null; });
    await app.press("id:sessions-archive-selected");
    await app.waitFor("text:2 sessions archived with 1 session they started");
    expect(asked).toEqual(["Archive 2 sessions?"]);
    expect(posted(app, "s1").map(item => JSON.parse(item.body ?? "{}"))).toEqual([{ children: true }]);
    expect(posted(app, "s3").length).toBe(0);
    expect(app.shows("id:sessions-selection")).toBe(false);
  });

  test("a selected child its parent's archive didn't reach, or whose parent failed, is archived on its own, and what stays open is said", async () => {
    const child = { ...sessionRecord, id: "s3", title: "Side task", parentSessionId: "s1" };
    const other = { ...sessionRecord, id: "s4", title: "Other side task", parentSessionId: "s1" };
    const both = async (parent: unknown) => {
      const app = await allSessions({
        [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [sessionRecord, child, other] } },
        [`POST ${ORIGIN}/api/sessions/s1/archive`]: parent,
        [`POST ${ORIGIN}/api/sessions/s3/archive`]: { body: { session: child, children: { archived: [], skipped: 0 } } },
      });
      await app.press("id:sessions-select");
      await app.press("id:sessions-check-s1");
      await app.press("id:sessions-check-s3");
      app.onDialog(dialog => (dialog.title === "Archive 2 sessions?" ? "Archive all" : null));
      await app.press("id:sessions-archive-selected");
      return app;
    };

    const unreached = await both({ body: { session: sessionRecord, children: { archived: [], skipped: 1, unreached: 1 } } });
    await unreached.waitFor("text:2 sessions archived. 1 you don't manage stays open. 1 host wasn't reached: the sessions they started there stay open");
    expect(posted(unreached, "s3").length).toBe(1);
    expect(posted(unreached, "s1").length).toBe(1);
    unreached.dispose();

    const failed = await both({ status: 409, body: { error: { code: "busy", message: "The session is busy" } } });
    await failed.waitFor("text:1 session archived. 1 session wasn't archived: The session is busy");
    expect(posted(failed, "s3").length).toBe(1);
    expect(failed.texts()).toContain("1 selected");
    expect(failed.shows("id:sessions-selection")).toBe(true);
  });
});
