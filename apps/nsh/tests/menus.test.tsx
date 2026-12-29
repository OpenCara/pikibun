import { describe, expect, open, test } from "nsh/test";
import { ORIGIN, server, sessionRecord, signedIn, workspace } from "./fixtures";
import { openWorkspaces } from "./places";

const bodyOf = (app: { requests(): { method: string; url: string; body?: string | null }[] }, method: string, url: string) => {
  const request = app.requests().find(item => item.method === method && item.url === url);
  return request?.body ? JSON.parse(request.body) : undefined;
};
const asked = (app: { requests(): { method: string; url: string }[] }, method: string, url: string) => app.requests().some(item => item.method === method && item.url === url);

const listed = async (options: Parameters<typeof open>[1]) => {
  const app = await open("../TestApp.tsx", options);
  await openWorkspaces(app);
  return app;
};
const desktop = (overrides: Record<string, unknown> = {}) => listed({ network: server(overrides), storage: signedIn, platform: "macos", width: 1280, height: 820 });

describe("a session's right-click menu", () => {
  test("offers what its manager can do, and copies its ID and link", async () => {
    const app = await desktop();
    await app.waitFor("id:session-row-s1");
    await app.rightClick("id:session-row-s1");
    await app.waitFor("id:menu-copy-id");
    for (const item of ["menu-copy-link", "menu-rename", "menu-archive"]) expect(app.shows(`id:${item}`)).toBe(true);
    expect(app.shows("id:menu-open-tab")).toBe(false);
    expect(app.shows("id:menu-visibility")).toBe(false);
    expect(app.shows("text:Make private")).toBe(false);
    await app.press("id:menu-copy-id");
    expect(app.clipboard()).toBe("s1");
    await app.waitFor("text:Session ID copied");
    expect(app.shows("id:session-actions")).toBe(false);

    await app.rightClick("id:session-row-s1");
    await app.press("id:menu-copy-link");
    expect(app.clipboard()).toBe("s1");
    await app.waitFor("text:Link copied");
  });

  test("renames the session", async () => {
    const app = await desktop();
    await app.waitFor("id:session-row-s1");
    await app.rightClick("id:session-row-s1");
    await app.press("id:menu-rename");
    await app.waitFor("id:rename-title");
    expect(app.value("id:rename-title")).toBe(sessionRecord.title);
    await app.clear("id:rename-title");
    await app.type("id:rename-title", "Fix the login race");
    await app.press("id:rename-save");
    await app.waitUntil(() => Boolean(bodyOf(app, "PATCH", `${ORIGIN}/api/sessions/s1`)));
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/sessions/s1`)).toEqual({ title: "Fix the login race" });
    await app.waitFor("text:Session renamed");
    expect(app.shows("id:rename-title")).toBe(false);
  });

  test("archives the session once confirmed, and changes nothing when not", async () => {
    const app = await desktop({ [`POST ${ORIGIN}/api/sessions/s1/archive`]: { body: { ok: true } } });
    await app.waitFor("id:session-row-s1");
    app.onDialog(() => "Cancel");
    await app.rightClick("id:session-row-s1");
    await app.press("id:menu-archive");
    expect(asked(app, "POST", `${ORIGIN}/api/sessions/s1/archive`)).toBe(false);

    app.onDialog(dialog => (dialog.title === "Archive session?" ? "Archive" : null));
    await app.rightClick("id:session-row-s1");
    await app.press("id:menu-archive");
    await app.waitUntil(() => asked(app, "POST", `${ORIGIN}/api/sessions/s1/archive`));
    await app.waitFor("text:Session archived");
  });

  test("asks whether to archive the open sessions a session started too, and archives them only when chosen", async () => {
    const child = { ...sessionRecord, id: "s3", title: "Side task", parentSessionId: "s1" };
    const grandchild = { ...sessionRecord, id: "s4", title: "Deeper task", parentSessionId: "s3" };
    const done = { ...sessionRecord, id: "s7", title: "Done task", parentSessionId: "s1", status: "archived" };
    const app = await desktop({
      [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [sessionRecord, child, grandchild, done] } },
      [`POST ${ORIGIN}/api/sessions/s1/archive`]: { body: { session: sessionRecord, children: { archived: ["s3", "s4"], skipped: 0 } } },
    });
    await app.waitFor("id:session-row-s1");
    const titles: string[] = [];
    app.onDialog(dialog => { titles.push(dialog.title ?? ""); return "Archive this one only"; });
    await app.rightClick("id:session-row-s1");
    await app.press("id:menu-archive");
    await app.waitUntil(() => asked(app, "POST", `${ORIGIN}/api/sessions/s1/archive`));
    expect(titles).toEqual(["Archive session?"]);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/archive`)).toBe(undefined);
    await app.waitFor("text:Session archived");

    app.onDialog(() => "Archive all");
    await app.rightClick("id:session-row-s1");
    await app.press("id:menu-archive");
    await app.waitUntil(() => app.requests().filter(item => item.method === "POST" && item.url === `${ORIGIN}/api/sessions/s1/archive`).length === 2);
    const last = app.requests().filter(item => item.method === "POST" && item.url === `${ORIGIN}/api/sessions/s1/archive`).at(-1)!;
    expect(JSON.parse(last.body!)).toEqual({ children: true });
    await app.waitFor("text:Session archived with 2 sessions it started");
  });

  test("says when a host holding sessions it started wasn't reached", async () => {
    const child = { ...sessionRecord, id: "s3", title: "Side task", parentSessionId: "s1" };
    const app = await desktop({
      [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [sessionRecord, child] } },
      [`POST ${ORIGIN}/api/sessions/s1/archive`]: { body: { session: sessionRecord, children: { archived: ["s3"], skipped: 0, unreached: 1 } } },
    });
    await app.waitFor("id:session-row-s1");
    app.onDialog(() => "Archive all");
    await app.rightClick("id:session-row-s1");
    await app.press("id:menu-archive");
    await app.waitFor("text:Session archived with 1 session it started. 1 host wasn't reached: the sessions it started there stay open");
  });

  test("unarchives an archived session", async () => {
    const app = await desktop({ [`POST ${ORIGIN}/api/sessions/s2/unarchive`]: { body: { ok: true } } });
    await app.press("id:workspace-options-w1");
    await app.press("id:workspace-archived-w1");
    await app.waitFor("id:session-row-s2");
    await app.rightClick("id:session-row-s2");
    await app.waitFor("id:menu-unarchive");
    expect(app.shows("id:menu-archive")).toBe(false);
    expect(app.shows("id:menu-rename")).toBe(false);
    await app.press("id:menu-unarchive");
    await app.waitUntil(() => asked(app, "POST", `${ORIGIN}/api/sessions/s2/unarchive`));
  });

  test("offers only opening and copying to someone who doesn't manage the session", async () => {
    const team = { id: "w2", name: "Difference Engine", ownerId: "u2", role: "member" };
    const theirs = { ...sessionRecord, id: "s5", workspaceId: "w2", ownerId: "u2", title: "Babbage's notes", visibility: "workspace", permissions: ["read"] };
    const app = await desktop({
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [workspace, team] } },
      [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [sessionRecord, theirs] } },
    });
    await app.waitFor("id:session-row-s5");
    await app.rightClick("id:session-row-s5");
    await app.waitFor("id:menu-copy-id");
    expect(app.shows("id:menu-copy-link")).toBe(true);
    for (const item of ["menu-rename", "menu-archive"]) expect(app.shows(`id:${item}`)).toBe(false);
  });

  test("opens from a finger held on the row on a phone, without opening the session", async () => {
    const app = await listed({ network: server(), storage: signedIn });
    await app.waitFor("id:session-row-s1");
    await app.longPress("id:session-row-s1");
    await app.waitFor("id:menu-copy-id");
    expect(app.shows("id:menu-rename")).toBe(true);
    await expect(app.press("id:session-row-s1")).rejects.toMatchObject({ code: "ERR_NSH_TEST_COVERED" });
    expect(app.shows("id:menu-copy-id")).toBe(true);
    expect(app.shows("id:session-actions")).toBe(false);
    await app.press("id:menu-copy-id");
    expect(app.clipboard()).toBe("s1");
    await app.waitUntil(() => !app.shows("id:menu-copy-id"));

    await app.press("id:session-row-s1");
    await app.waitFor("id:session-actions");
  });

  test("a finger held on a workspace's row on a phone opens its menu without folding it", async () => {
    const app = await listed({ network: server(), storage: signedIn });
    await app.waitFor("id:workspace-row-w1");
    await app.longPress("id:workspace-row-w1");
    await app.waitFor("id:workspace-copy-id-w1");
    await expect(app.press("id:workspace-row-w1")).rejects.toMatchObject({ code: "ERR_NSH_TEST_COVERED" });
    expect(app.shows("id:session-row-s1")).toBe(true);
    expect(app.shows("text:Collapse")).toBe(true);
  });
});

describe("Work", () => {
  test("a session's row has the same right-click menu, waiting for one or not", async () => {
    const app = await open("../TestApp.tsx", { network: server({ [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [sessionRecord, { ...sessionRecord, id: "s3", title: "Tidy the docs", activity: "idle" }] } } }), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    for (const id of ["s1", "s3"]) {
      await app.waitFor(`id:session-row-${id}`);
      await app.rightClick(`id:session-row-${id}`);
      await app.waitFor("id:menu-rename");
      await app.press("id:menu-copy-id");
      expect(app.clipboard()).toBe(id);
    }
    await app.waitFor("text:Session ID copied");
  });
});

describe("a workspace's right-click menu", () => {
  test("has its options: a new session, folding it and its ID", async () => {
    const app = await desktop();
    await app.waitFor("id:workspace-row-w1");
    await app.rightClick("id:workspace-row-w1");
    await app.waitFor("id:workspace-copy-id-w1");
    for (const item of ["workspace-menu-new-w1", "workspace-fold-w1"]) expect(app.shows(`id:${item}`)).toBe(true);
    expect(app.shows("text:Collapse")).toBe(true);
    await app.press("id:workspace-copy-id-w1");
    expect(app.clipboard()).toBe("w1");
    await app.waitFor("text:Workspace ID copied");

    await app.rightClick("id:workspace-row-w1");
    await app.press("id:workspace-fold-w1");
    await app.waitUntil(() => !app.shows("id:session-row-s1"));
    await app.rightClick("id:workspace-row-w1");
    await app.waitFor("text:Expand");
    await app.press("id:workspace-fold-w1");
    await app.waitFor("id:session-row-s1");
  });

  test("its options button offers the same", async () => {
    const app = await desktop();
    await app.waitFor("id:workspace-options-w1");
    await app.press("id:workspace-options-w1");
    await app.waitFor("id:workspace-copy-id-w1");
    expect(app.shows("id:workspace-fold-w1")).toBe(true);
  });

  test("selects several of its sessions the person manages and archives them at once, keeping the failed ones selected", async () => {
    const mine = { ...sessionRecord, id: "s3", title: "Tidy the docs" };
    const theirs = { ...sessionRecord, id: "s5", ownerId: "u2", ownerName: "Grace Hopper", title: "Babbage's notes", permissions: ["read"] };
    const app = await desktop({
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, ownerId: "u2", role: "member" }] } },
      [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [sessionRecord, mine, theirs] } },
      [`POST ${ORIGIN}/api/sessions/s1/archive`]: { body: { ok: true } },
      [`POST ${ORIGIN}/api/sessions/s3/archive`]: { status: 409, body: { error: { code: "busy", message: "The session is busy" } } },
    });
    await app.waitFor("id:workspace-options-w1");
    expect(app.shows("id:session-list-selection")).toBe(false);
    await app.press("id:workspace-options-w1");
    await app.waitFor("text:Select sessions");
    await app.press("id:workspace-select-w1");
    await app.waitFor("id:session-list-selection");
    expect(app.shows("id:session-check-s1")).toBe(true);
    expect(app.shows("id:session-check-s5")).toBe(false);
    await app.press("id:session-row-s1");
    expect(app.shows("id:composer-input")).toBe(false);
    await app.press("id:session-check-s3");
    await app.waitFor("text:2 selected");
    await app.press("id:session-list-select-all");
    await app.waitFor("text:Select in Analytical Engine");
    await app.press("id:session-list-select-all");
    await app.waitFor("text:2 selected");

    app.onDialog(dialog => (dialog.title === "Archive 2 sessions?" ? "Archive" : null));
    await app.press("id:session-list-archive-selected");
    await app.waitFor("text:1 session archived. 1 session wasn't archived: The session is busy");
    expect(app.requests().filter(item => item.method === "POST" && item.url === `${ORIGIN}/api/sessions/s1/archive`).length).toBe(1);
    expect(asked(app, "POST", `${ORIGIN}/api/sessions/s5/archive`)).toBe(false);
    expect(app.texts()).toContain("1 selected");

    await app.press("id:workspace-options-w1");
    await app.waitFor("text:Stop selecting");
    await app.press("id:workspace-select-w1");
    await app.waitUntil(() => !app.shows("id:session-list-selection"));
    expect(app.shows("id:session-check-s3")).toBe(false);
  });
});
