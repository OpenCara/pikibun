import { describe, expect, open, test } from "nsh/test";
import { parseRoute, routeHash, sessionIdIn } from "../src/lib/page";
import { ORIGIN, server, signedIn } from "./fixtures";
import { openPart } from "./stage";

describe("the web app's addresses", () => {
  test("each route reads back from its address, as links people already have point", () => {
    expect(parseRoute("#/s/abc-123")).toEqual({ name: "session", sessionId: "abc-123" });
    expect(parseRoute("#/shared/t%2Fk")).toEqual({ name: "shared", token: "t/k" });
    expect(parseRoute("#/join/inv")).toEqual({ name: "join", token: "inv" });
    expect(parseRoute("#/w/w1/new")).toEqual({ name: "new", workspaceId: "w1" });
    expect(parseRoute("#/w/w1/room")).toEqual({ name: "workspace", workspaceId: "w1", tab: "room" });
    expect(parseRoute("#/w/w1")).toEqual({ name: "workspace", workspaceId: "w1", tab: "room" });
    expect(parseRoute("#/w/w1/tools/mcp")).toEqual({ name: "workspace", workspaceId: "w1", tab: "tools", part: "mcp" });
    expect(parseRoute("#/w/w1/tools/nothing")).toEqual({ name: "workspace", workspaceId: "w1", tab: "tools", part: "sources" });
    expect(routeHash({ name: "workspace", workspaceId: "w1", tab: "room" })).toBe("#/w/w1/room");
    expect(routeHash({ name: "workspace", workspaceId: "w1", tab: "agents", part: "agents" })).toBe("#/w/w1/agents");
    expect(routeHash({ name: "workspace", workspaceId: "w1", tab: "agents", part: "memory" })).toBe("#/w/w1/agents/memory");
    for (const old of ["#/sessions", "#/settings/workspaces", "#/workspaces"]) expect(parseRoute(old)).toEqual({ name: "workspaces" });
    expect(parseRoute("#/settings/hosts/c1")).toEqual({ name: "machine", id: "c1" });
    expect(parseRoute("#/settings/hosts")).toEqual({ name: "machines", tab: "machines" });
    expect(parseRoute("#/settings/desktop/h1")).toEqual({ name: "machines", tab: "here", id: "h1" });
    expect(parseRoute("#/settings")).toEqual({ name: "you" });
    for (const old of ["#/settings/notifications", "#/settings/appearance"]) expect(parseRoute(old)).toEqual({ name: "you", tab: "preferences" });
    expect(parseRoute("#/settings/profile")).toEqual({ name: "you", tab: "profile" });
    expect(parseRoute("#/settings/mcp-sharing")).toEqual({ name: "you", tab: "accounts" });
    expect(parseRoute("#/settings/workspaces/w1/agents")).toEqual({ name: "workspace", workspaceId: "w1", tab: "agents", part: "agents" });
    expect(parseRoute("#/settings/workspaces/w1/sources")).toEqual({ name: "workspace", workspaceId: "w1", tab: "tools", part: "sources" });
    expect(parseRoute("#/settings/workspaces/w1")).toEqual({ name: "workspace", workspaceId: "w1", tab: "settings" });
    expect(parseRoute("#/settings/profile/devices")).toEqual({ name: "you", tab: "devices" });
    expect(routeHash({ name: "you", tab: "accounts" })).toBe("#/you/accounts");
    expect(routeHash({ name: "machines", tab: "machines" })).toBe("#/machines");
    expect(parseRoute("#/machines/nothing/nothing")).toEqual({ name: "machine", id: "nothing" });
    expect(parseRoute("#/you/nothing")).toEqual({ name: "you" });
    expect(parseRoute("#/settings/hosts/c1/access")).toEqual({ name: "machine", id: "c1", tab: "access" });
    for (const old of ["#/settings/relays", "#/settings/profile/network"]) expect(parseRoute(old)).toEqual({ name: "machines", tab: "network" });
    for (const unknown of ["", "#", "#/", "#/nope", "#/s/", "#/s/%E0%A4%A"]) expect(parseRoute(unknown)).toEqual({ name: "home" });
    for (const route of [{ name: "session", sessionId: "a b" }, { name: "shared", token: "x/y" }, { name: "machine", id: "c1", tab: "setup" }, { name: "new", workspaceId: "w1" },
      { name: "machines", tab: "network" }, { name: "machines", tab: "here", id: "h1" }, { name: "you", tab: "sessions" }] as const) {
      expect(parseRoute(routeHash(route))).toEqual(route);
    }
    expect(routeHash({ name: "home" })).toBe("#/");
  });

  test("a session's ID, or a link to it, names the session; any other text doesn't", () => {
    const id = `s3f2b8c1e9d4a4c5e8f0012ab34cd56ef.${"k".repeat(43)}`;
    expect(sessionIdIn(id)).toBe(id);
    expect(sessionIdIn(`  ${id}\n`)).toBe(id);
    expect(sessionIdIn(`https://pikibun.com/#/s/${id}`)).toBe(id);
    expect(sessionIdIn("#/s/a%20b")).toBe("a b");
    for (const other of ["", "rename", "s1", "3f2b8c1e-9d4a-4c5e-8f00-12ab34cd56ef", `open ${id}`, "https://pikibun.com/#/settings/hosts", "https://pikibun.com/"]) expect(sessionIdIn(other)).toBe(null);
  });
});

describe("in a browser", () => {
  test("a share link opens the read-only page, which says so where the link opens no session", async () => {
    const gone = await open("../TestApp.tsx", {
      platform: "web",
      network: server({ [`GET ${ORIGIN}/api/shared?token=share-token`]: { status: 404, body: { error: "This link doesn't open a session.", code: "not_found" } } }),
      host: { handlers: { "page.route": "#/shared/share-token", "page.setRoute": null, "page.open": null } },
    });
    await gone.waitFor("id:shared-session");
    await gone.waitFor("text:This link doesn't work");

    const app = await open("../TestApp.tsx", {
      platform: "web",
      network: server({
        [`GET ${ORIGIN}/api/shared?token=live`]: { body: { session: { title: "Fix the widget", ownerName: "Ana", status: "ready", createdAt: "2026-12-01T10:00:00.000Z" } } },
        [`GET ${ORIGIN}/api/shared/view?token=live`]: { body: { view: { busy: false, entries: [{ id: "e1", role: "user", kind: "pi.user", text: "Make the widget blue", createdAt: "2026-12-01T10:00:01.000Z" }] } } },
      }),
      host: { handlers: { "page.route": "#/shared/live", "page.setRoute": null, "page.open": null } },
    });
    await app.waitFor("text:Fix the widget");
    await app.waitFor("text:Make the widget blue");
    expect(app.shows("text:Read-only")).toBe(true);
  });

  test("a link to chosen messages says how many it shares, and that it isn't the whole session", async () => {
    const app = await open("../TestApp.tsx", {
      platform: "web",
      network: server({
        [`GET ${ORIGIN}/api/shared?token=some`]: { body: { session: { title: "Fix the widget", ownerName: "Ana", status: "ready", createdAt: "2026-12-01T10:00:00.000Z",
          excerpt: { messages: 2, createdAt: "2026-12-02T10:00:00.000Z" } } } },
        [`GET ${ORIGIN}/api/shared/view?token=some`]: { body: { view: { busy: false, entries: [
          { id: "0:1", role: "user", kind: "pi.user", text: "Make the widget blue", createdAt: "2026-12-01T10:00:01.000Z" },
          { id: "0:2", role: "assistant", kind: "pi.assistant", text: "It is blue now.", createdAt: "2026-12-01T10:00:02.000Z" },
        ] } } },
      }),
      host: { handlers: { "page.route": "#/shared/some", "page.setRoute": null, "page.open": null } },
    });
    await app.waitFor("text:It is blue now.");
    expect(app.shows("text:2 messages shared by Ana")).toBe(true);
    expect(app.shows("id:shared-excerpt")).toBe(true);
    expect(app.shows("text:Live")).toBe(false);
  });
});

describe("on a device", () => {
  test("there is no page: the app opens at home and asks the host nothing", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn });
    await app.waitFor("id:session-row-s1");
    expect(app.requests().every(request => request.url.startsWith(ORIGIN))).toBe(true);
  });

  test("your own pages keep the theme chosen there", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn });
    await app.press("id:open-you");
    await app.waitFor("id:you-page");
    await app.press("id:you-tabs-preferences");
    await app.waitFor("id:appearance-scheme");
    await app.press("text:Dark");
    expect(app.storage()["pikibun.appearance"]).toBe("dark");
    await app.press("text:Pikibun");
    expect(app.storage()["pikibun.appearance"]).toBe("pikibun");
    app.dispose();
    const again = await open("../TestApp.tsx", { network: server(), storage: { ...signedIn, "pikibun.appearance": "pikibun" } });
    await again.press("id:open-you");
    await again.press("id:you-tabs-preferences");
    await again.waitFor("id:appearance-scheme");
    expect(again.shows("text:Pikibun")).toBe(true);
  });

  test("theme and language: a person's private preferences, taken from their other devices and given to them", async () => {
    const puts = (app: { requests(): { method: string; url: string; body?: string | null }[] }) =>
      app.requests().filter(item => item.method === "PUT" && item.url === `${ORIGIN}/api/me/preferences`).map(item => JSON.parse(item.body ?? "{}"));
    const theirs = await open("../TestApp.tsx", { network: server({ [`GET ${ORIGIN}/api/me/preferences`]: { body: { preferences: { theme: "pikibun", language: "ja" } } } }), storage: signedIn });
    await theirs.waitUntil(() => theirs.storage()["pikibun.appearance"] === "pikibun" && theirs.storage()["pikibun.language"] === "ja");
    expect(puts(theirs)).toEqual([]);
    theirs.dispose();
    const cleared = await open("../TestApp.tsx", { network: server({ [`GET ${ORIGIN}/api/me/preferences`]: { body: { preferences: { theme: null } } } }),
      storage: { ...signedIn, "pikibun.appearance": "dark" } });
    await cleared.waitUntil(() => cleared.storage()["pikibun.appearance"] === undefined);
    cleared.dispose();
    const mine = await open("../TestApp.tsx", { network: server(), storage: { ...signedIn, "pikibun.appearance": "dark" } });
    await mine.waitUntil(() => puts(mine).length > 0);
    expect(puts(mine)).toEqual([{ theme: "dark" }]);
    await mine.press("id:open-you");
    await mine.press("id:you-tabs-preferences");
    await mine.waitFor("id:appearance-shared");
    await mine.press("text:Light");
    await mine.waitUntil(() => puts(mine).length > 1);
    expect(puts(mine)[1]).toEqual({ theme: "light" });
  });

  test("the host, model and reasoning a person chats with last are a private preference, which their other devices start new sessions with", async () => {
    const puts = (app: { requests(): { method: string; url: string; body?: string | null }[] }) =>
      app.requests().filter(item => item.method === "PUT" && item.url === `${ORIGIN}/api/me/preferences`).map(item => JSON.parse(item.body ?? "{}"));
    const chat = { connectorId: "c1", provider: "anthropic", modelId: "claude-sonnet", thinkingLevel: "high" };
    const theirs = await open("../TestApp.tsx", { network: server({ [`GET ${ORIGIN}/api/me/preferences`]: { body: { preferences: { chat } } } }), storage: signedIn });
    await theirs.waitUntil(() => theirs.storage()["pikibun.lastChat"] !== undefined);
    expect(JSON.parse(theirs.storage()["pikibun.lastChat"]!)).toEqual(chat);
    await theirs.press("id:new-session");
    await theirs.waitFor("id:chat-reasoning");
    await theirs.waitFor("text:High");
    expect(puts(theirs)).toEqual([]);
    theirs.dispose();
    const mine = await open("../TestApp.tsx", { network: server(), storage: signedIn });
    await mine.press("id:new-session");
    await mine.waitFor("text:What should we work on?");
    await mine.type("id:new-message", "Add a dark mode");
    await mine.waitUntil(() => mine.enabled("id:new-start"));
    await mine.press("id:new-start");
    await mine.waitUntil(() => puts(mine).some(item => item.chat));
    expect(puts(mine).find(item => item.chat)).toEqual({ chat: { connectorId: "c1", provider: "anthropic", modelId: "claude-sonnet" } });
  });

  test("language: the device's first, chosen in Preferences, kept on the device", async () => {
    const chinese = await open("../TestApp.tsx", { network: server(), storage: signedIn, locale: "zh-CN" });
    await chinese.press("id:open-you");
    await chinese.waitFor("text:偏好设置");
    chinese.dispose();
    const traditional = await open("../TestApp.tsx", { network: server(), storage: signedIn, locale: "zh-TW" });
    await traditional.press("id:open-you");
    await traditional.waitFor("text:偏好設定");
    traditional.dispose();
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn });
    await app.press("id:open-you");
    await app.press("id:you-tabs-preferences");
    await app.waitFor("id:appearance-language");
    expect(app.shows("text:Display language")).toBe(true);
    await app.press("id:appearance-language");
    await app.press("text:日本語");
    await app.waitFor("text:表示言語");
    expect(app.storage()["pikibun.language"]).toBe("ja");
    app.dispose();
    const again = await open("../TestApp.tsx", { network: server(), storage: { ...signedIn, "pikibun.language": "ko" } });
    await again.press("id:open-you");
    await again.waitFor("text:환경설정");
    await again.press("id:you-tabs-preferences");
    await again.press("id:appearance-language");
    await again.press("text:English");
    await again.waitFor("text:Display language");
    expect(again.storage()["pikibun.language"]).toBe("en");
  });

  test("a session's panel opens from its header, one tab at a time", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "macos", width: 1200, height: 800 });
    await app.press("id:session-row-s1");
    await openPart(app, "details");
    await app.waitFor("id:panel-overview");
    await openPart(app, "files");
    await app.waitFor("id:panel-files");
  });
});
