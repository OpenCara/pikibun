import { encodeMeshCode } from "../../../packages/shared/src/mesh";
import { describe, expect, open, test } from "nsh/test";
import { showWork } from "./stage";
import { ORIGIN, server, signedIn, user, view, workspace } from "./fixtures";
import { openWorkspacePage, openWorkspaces } from "./places";

const bodyOf = (app: { requests(): { method: string; url: string; body?: string | null }[] }, method: string, url: string) => {
  const request = app.requests().find(item => item.method === method && item.url === url);
  return request?.body ? JSON.parse(request.body) : undefined;
};

describe("a device that is nobody's yet", () => {
  const code = encodeMeshCode({ kind: "enrol", address: { device: "h".repeat(43), relay: "https://relay.example/" }, secret: "s".repeat(32), person: "p".repeat(43) });
  const invitation = encodeMeshCode({ kind: "join", address: { device: "h".repeat(43) }, secret: "s".repeat(32), workspace: "w".repeat(43) });
  const nobody = (network: Record<string, unknown> = {}, params: Record<string, unknown> = {}) =>
    open("../TestApp.tsx", { network: server(network), host: { params: { nobody: true, ...params } } });

  test("asks whose device it is, and becomes one of a person's by a code that one of their devices shows", async () => {
    const app = await nobody({ [`POST ${ORIGIN}/api/stand-in/enrol`]: { body: {} } });
    await app.waitFor("id:enrol-form");
    expect(app.texts()).toContain("Whose device is this?");
    expect(app.shows("id:session-row-s1")).toBe(false);
    expect(app.requests().some(item => item.url.endsWith("/api/me"))).toBe(false);
    await app.type("id:enrol-code", code);
    await app.waitUntil(() => app.texts().some(text => text.includes("Shown by the device whose key starts with hhhhhhhh")));
    await app.press("id:enrol-device");
    await app.waitFor("text:Fix the flaky login test");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/stand-in/enrol`)).toEqual({ code });
  });

  test("takes neither other text nor an invitation to a workspace for a code that enrols", async () => {
    const other = await nobody();
    await other.waitFor("id:enrol-code");
    await other.type("id:enrol-code", "not a code");
    await other.waitUntil(() => other.texts().some(text => text.includes("That isn't a code that enrols a device.")));
    const invited = await nobody();
    await invited.waitFor("id:enrol-code");
    await invited.type("id:enrol-code", invitation);
    await invited.waitUntil(() => invited.texts().some(text => text.includes("That is an invitation to a workspace.")));
    expect(invited.requests().some(item => item.url.endsWith("/api/stand-in/enrol"))).toBe(false);
  });

  test("a link that opens the app with a code asks first, and says why the device wasn't enrolled", async () => {
    const app = await nobody({ [`POST ${ORIGIN}/api/stand-in/enrol`]: { status: 403, body: { error: { code: "refused", message: "That code isn't valid here, was used already, or is too old. Ask for a new one" } } } });
    await app.waitFor("id:enrol-code");
    await app.openWithUrl(`pikibun://mesh/enrol?code=${encodeURIComponent(code)}`);
    await app.waitFor("id:enrol-link-confirm");
    expect(app.shows("id:enrol-code")).toBe(false);
    expect(app.requests().some(item => item.url.endsWith("/api/stand-in/enrol"))).toBe(false);
    await app.press("id:enrol-cancel");
    await app.waitFor("id:enrol-code");
    await app.openWithUrl(`pikibun://mesh/enrol?code=${encodeURIComponent(code)}`);
    await app.waitFor("id:enrol-link-confirm");
    await app.press("id:enrol-device");
    await app.waitFor("id:enrol-problem");
    expect(app.texts().some(text => text.includes("was used already"))).toBe(true);
    expect(app.shows("id:session-row-s1")).toBe(false);
  });

  test("starts as a new person only when asked twice, and shows the recovery code until the device forgets it", async () => {
    const recovery = "0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXYZ";
    const app = await nobody({ [`POST ${ORIGIN}/api/stand-in/found`]: { body: { recoveryCode: recovery } }, [`DELETE ${ORIGIN}/api/me/recovery`]: { body: { forgotten: true } } });
    await app.waitFor("id:found-open");
    await app.press("id:found-open");
    await app.waitFor("id:found-confirm");
    expect(app.requests().some(item => item.url.endsWith("/api/stand-in/found"))).toBe(false);
    await app.press("id:found-person");
    await app.waitFor("id:recovery-code");
    expect(app.texts()).toContain(recovery);
    expect(app.shows("id:session-row-s1")).toBe(false);
    await app.press("id:recovery-forget");
    await app.waitFor("id:session-row-s1");
    expect(app.requests().some(item => item.method === "DELETE" && item.url.endsWith("/api/me/recovery"))).toBe(true);
    expect(app.texts()).not.toContain(recovery);
  });

  test("restores a person from a backup file and its passphrase, and says why a file or a passphrase didn't do", async () => {
    const sealed = JSON.stringify({ cipher: { iv: "J9oP96T-T8hD7jQT", name: "AES-GCM" }, format: "pikibun-backup", kdf: { hash: "SHA-256", iterations: 600000, name: "PBKDF2", salt: "6mzIvd03xVGgOxcVX8ltVw" }, sealed: "CB2h83HUhmqSn9sRc4oAsGHTrM8pzhxz83Cn6a_n-kBpss5pXB7D9_LXTVYL6BcI", version: 1 });
    const passphrase = "correct horse battery staple";
    const app = await nobody({
      [`POST ${ORIGIN}/api/stand-in/restore`]: (request: { body?: string | null }) => (JSON.parse(request.body ?? "{}").passphrase === passphrase ? { body: {} }
        : { status: 403, body: { error: { code: "refused", message: "That passphrase doesn't open this backup, or the file was changed after it was made" } } }),
    });
    let picked = { name: "notes.txt", data: new TextEncoder().encode("not a backup") };
    app.onPick(() => [picked]);
    await app.waitFor("id:restore-open");
    expect(app.shows("id:restore-form")).toBe(false);
    await app.press("id:restore-open");
    await app.waitFor("id:restore-form");
    await app.press("id:restore-pick");
    await app.waitFor("id:enrol-problem");
    expect(app.texts().some(text => text.includes("notes.txt: That isn't a Pikibun backup"))).toBe(true);
    picked = { name: "fay.json", data: new TextEncoder().encode(sealed) };
    await app.press("id:restore-pick");
    await app.waitFor("text:fay.json");
    await app.type("id:restore-passphrase", "the wrong passphrase");
    await app.press("id:restore-start");
    await app.waitUntil(() => app.texts().some(text => text.includes("doesn't open this backup")));
    expect(app.shows("id:session-row-s1")).toBe(false);
    await app.clear("id:restore-passphrase");
    await app.type("id:restore-passphrase", passphrase);
    await app.press("id:restore-start");
    await app.waitFor("text:Fix the flaky login test");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/stand-in/restore`)).toEqual({ sealed, passphrase: "the wrong passphrase" });
    expect(app.picks()[0]!.kind).toBe("files");
  });

  test("a browser is enrolled for seven days, and starts nobody", async () => {
    const app = await nobody({}, { browser: true });
    await app.waitFor("id:enrol-form");
    expect(app.texts().some(text => text.includes("A browser is enrolled for seven days."))).toBe(true);
    expect(app.shows("id:found-open")).toBe(false);
    expect(app.shows("id:restore-open")).toBe(false);
    expect(app.shows("id:nearby-hosts")).toBe(false);
  });

  test("finds the hosts on its networks when asked, and becomes one of a host's person's devices with that host's token", async () => {
    const nas = { device: "h".repeat(43), name: "Ada's NAS", address: { device: "h".repeat(43), direct: ["192.168.1.20:5000"] }, token: true, at: "192.168.1.20:47474", whose: "other" };
    const locked = { ...nas, device: "q".repeat(43), address: { device: "q".repeat(43) }, name: "Locked box", token: false, at: "100.101.1.2:47474" };
    const token = "abcde-fghjk-mnpqr-stvwx-yz012";
    const app = await nobody({
      [`POST ${ORIGIN}/api/stand-in/nearby`]: { body: [nas, locked] },
      [`POST ${ORIGIN}/api/stand-in/enrol-token`]: { body: {} },
    });
    await app.waitFor("id:nearby-look");
    expect(app.requests().some(item => item.url.endsWith("/api/stand-in/nearby"))).toBe(false);
    await app.type("id:nearby-named", "my-pc.tail1234.ts.net");
    await app.press("id:nearby-look");
    await app.waitFor(`id:nearby-host-${nas.device}`);
    await app.waitFor(`id:nearby-host-${locked.device}`);
    expect(app.texts()).toContain("Takes no token");
    expect(app.shows(`id:nearby-connect-${locked.device}`)).toBe(false);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/stand-in/nearby`)).toEqual({ named: ["my-pc.tail1234.ts.net"] });
    await app.press(`id:nearby-connect-${nas.device}`);
    await app.waitFor("id:nearby-token");
    await app.type("id:nearby-token", token);
    await app.press("id:nearby-token-connect");
    await app.waitFor("text:Fix the flaky login test");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/stand-in/enrol-token`)).toEqual({ address: nas.address, token });
  });

  test("says which networks it looked on where no host answered", async () => {
    const app = await nobody({ [`POST ${ORIGIN}/api/stand-in/nearby`]: { body: [] } });
    await app.waitFor("id:nearby-look");
    await app.press("id:nearby-look");
    await app.waitFor("id:nearby-none");
    expect(app.texts().some(text => text.startsWith("No host answered. Looked on 192.168.0.0/23. A host answers where it runs"))).toBe(true);
  });

  test("says why a host refused its token, and stays nobody's", async () => {
    const nas = { device: "h".repeat(43), name: "Ada's NAS", address: { device: "h".repeat(43) }, token: true, at: "192.168.1.20:47474", whose: "other" };
    const app = await nobody({
      [`POST ${ORIGIN}/api/stand-in/nearby`]: { body: [nas] },
      [`POST ${ORIGIN}/api/stand-in/enrol-token`]: { status: 403, body: { error: { code: "refused", message: "That code isn't valid here, was used already, or is too old. Ask for a new one" } } },
    });
    await app.waitFor("id:nearby-look");
    await app.press("id:nearby-look");
    await app.waitFor(`id:nearby-connect-${nas.device}`);
    await app.press(`id:nearby-connect-${nas.device}`);
    await app.type("id:nearby-token", "wrong-token-xxxxx-xxxxx-xxxxx");
    await app.press("id:nearby-token-connect");
    await app.waitFor("id:nearby-connect-problem");
    expect(app.shows("id:session-row-s1")).toBe(false);
    expect(app.shows("id:enrol-form")).toBe(true);
  });

  test("a device that was removed says so, and asks for a code again", async () => {
    const app = await open("../TestApp.tsx", { network: server(), host: { params: { removed: true } } });
    await app.waitFor("id:enrol-notice");
    expect(app.texts().some(text => text.includes("This device was removed from its person's devices."))).toBe(true);
    expect(app.shows("id:enrol-code")).toBe(true);
    expect(app.shows("id:session-row-s1")).toBe(false);
  });

  test("says why the mesh couldn't be reached, and tries again", async () => {
    let answers = false;
    const app = await open("../TestApp.tsx", { network: server({
      [`GET ${ORIGIN}/api/me`]: () => (answers ? { body: { user } } : { status: 502, body: { error: { code: "host_unreachable", message: "No host answered." } } }),
    }) });
    await app.waitFor("id:mesh-unavailable");
    expect(app.texts()).toContain("No host answered.");
    answers = true;
    await app.press("id:mesh-retry");
    await app.waitFor("id:session-row-s1");
  });
});

describe("on a phone", () => {
  test("lists sessions by workspace, archived ones on request", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn });
    await openWorkspaces(app);
    await app.waitFor("text:Fix the flaky login test");
    expect(app.texts()).toContain("Analytical Engine");
    expect(app.shows("text:Old spike")).toBe(false);
    await app.press("id:workspace-options-w1");
    await app.press("id:workspace-archived-w1");
    await app.waitFor("text:Old spike");
  });

  test("a search that matches only archived sessions keeps their workspace, to show them from", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn });
    await openWorkspaces(app);
    await app.waitFor("text:Fix the flaky login test");
    await app.type("id:session-search", "Old spike");
    await app.waitFor("id:workspace-options-w1");
    expect(app.shows("id:session-row-s2")).toBe(false);
    expect(app.shows("id:session-row-s1")).toBe(false);
    await app.press("id:workspace-options-w1");
    await app.press("id:workspace-archived-w1");
    await app.waitFor("id:session-row-s2");
  });

  test("opens a session with its transcript, and nothing in it waits for anyone to approve", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn });
    await app.press("id:session-row-s1");
    await app.waitFor("text:Why does the login test fail on CI?");
    await app.waitFor("id:composer-input");
    expect(app.shows("id:approval-approve")).toBe(false);
    expect(app.shows("id:session-approvals")).toBe(false);
  });

  test("sends a message with the session's model", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn });
    await app.press("id:session-row-s1");
    await app.waitFor("id:composer-input");
    await app.type("id:composer-input", "Please also add a regression test");
    await app.press("id:composer-send");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/submit`) !== undefined);
    const body = bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/submit`);
    expect(body.content).toBe("Please also add a regression test");
    expect(typeof body.requestId).toBe("string");
    await app.waitUntil(() => app.value("id:composer-input") === "");
  });

  test("a session's chat box offers no access choice, and its messages act whatever its last message was, naming no access", async () => {
    const app = await open("../TestApp.tsx", {
      network: server({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, access: "approval" }, revision: "r1" } } }),
      storage: signedIn,
    });
    await app.press("id:session-row-s1");
    await app.waitFor("id:chat-model");
    expect(app.shows("id:chat-access")).toBe(false);
    expect(app.texts().join(" ")).not.toContain("Read only");
    expect(app.texts().join(" ")).not.toContain("Auto-approve");
    expect(app.texts().join(" ")).not.toContain("Ask before acting");
    await app.type("id:composer-input", "Carry on");
    await app.press("id:composer-send");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/submit`) !== undefined);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s1/submit`).options?.access).toBeUndefined();
  });

  test("a bar at its foot leads to Work, the workspaces, the machines and the person's own pages, and its header to finding things and a new session", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn });
    await app.waitFor("id:session-row-s1");
    for (const id of ["open-commands", "new-session", "open-work", "open-workspaces", "open-machines", "open-you"]) expect(app.shows(`id:${id}`)).toBe(true);
    await app.press("id:open-workspaces");
    await app.waitFor("id:workspaces-page");
    await app.press("id:workspace-row-w1");
    await app.waitFor("id:workspace-page");
    expect(app.shows("id:bottom-bar")).toBe(false);
    await app.back();
    await app.waitFor("id:workspaces-page");
    await app.press("id:open-work");
    await app.waitFor("id:work");
  });

  test("starts a new session with a first message", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn });
    await app.waitFor("id:new-session");
    await app.press("id:new-session");
    await app.waitFor("text:What should we work on?");
    await app.type("id:new-message", "Add a dark mode");
    expect(app.shows("id:new-visibility")).toBe(false);
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:new-start");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/sessions`) !== undefined);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions`)).toMatchObject({ workspaceId: "w1", modelId: "m1", title: "Add a dark mode", generateTitle: true });
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions`).visibility).toBeUndefined();
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/sessions/s3/submit`) !== undefined);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s3/submit`).content).toBe("Add a dark mode");
    await app.waitUntil(() => !app.shows("id:new-message"));
    await app.waitFor("id:session-row-s1");
    expect(app.requests().some(item => item.url.startsWith(`${ORIGIN}/api/sessions/s3/view`))).toBe(false);
  });

  test("a start that ends after its page was left closes no other new-session page", async () => {
    let answer = () => {};
    const held = new Promise<void>(done => { answer = done; });
    const app = await open("../TestApp.tsx", { network: server({ [`POST ${ORIGIN}/api/sessions/s3/submit`]: async () => { await held; return { body: { submissionId: "q9", conversationId: "0", status: "queued" } }; } }), storage: signedIn });
    await app.press("id:new-session");
    await app.waitFor("id:new-message");
    await app.type("id:new-message", "Add a dark mode");
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:new-start");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/sessions/s3/submit`) !== undefined);
    await app.back();
    await app.waitFor("id:session-row-s1");
    await app.press("id:new-session");
    await app.waitFor("id:new-message");
    const listed = () => app.requests().filter(item => item.method === "GET" && item.url === `${ORIGIN}/api/sessions`).length;
    const before = listed();
    answer();
    await app.waitUntil(() => listed() > before);
    expect(app.shows("id:new-message")).toBe(true);
  });
});

describe("on a desktop", () => {
  test("opens a session on a page of its own, beside its work, and Back leads to Work", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "macos", width: 1200, height: 800 });
    await app.waitFor("id:new-work");
    expect(app.shows("id:new-start")).toBe(true);
    await app.press("id:session-row-s1");
    await app.waitFor("text:Why does the login test fail on CI?");
    expect(app.shows("id:session-panel")).toBe(false);
    await showWork(app);
    await app.waitFor("id:session-panel");
    expect(app.shows("id:top-bar")).toBe(false);
    await app.press("id:header-back");
    await app.waitFor("id:new-work");
    expect(app.shows("id:session-row-s1")).toBe(true);
  });

  test("the chat box keeps its controls on one line on a phone-wide window, with only the hints that warn, and wraps them with its hint on a wide one", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "macos", width: 390, height: 800 });
    await app.press("id:session-row-s1");
    await app.waitFor("id:composer-input");
    expect(app.shows("id:composer-tools")).toBe(true);
    expect(app.shows("id:composer-aside")).toBe(true);
    expect(app.shows("text:Runs as Ada Lovelace (you)")).toBe(false);
    expect(app.shows("id:composer-hint")).toBe(false);
    await app.press("id:composer-aside");
    await app.waitFor("text:Read-only · anyone who can view this session can see side asks");
    expect(app.shows("id:composer-aside")).toBe(false);
    await app.press("id:side-ask-back");
    await app.waitUntil(() => !app.shows("id:composer-hint"));
    await app.setViewport(1200, 800);
    await app.waitFor("text:Runs as Ada Lovelace (you)");
    expect(app.shows("id:composer-tools")).toBe(false);
    expect(app.shows("id:composer-aside")).toBe(true);
  });

  test("a session opened on a narrow window can show its work beside it when the window widens, and has tabs again when it narrows, with what was typed", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "macos", width: 500, height: 800 });
    await app.press("id:session-row-s1");
    await app.waitFor("text:Why does the login test fail on CI?");
    await app.type("id:composer-input", "Wait for the redirect");
    expect(app.shows("id:stage-tab-chat")).toBe(true);
    expect(app.shows("id:session-panel")).toBe(false);
    await app.setViewport(1200, 800);
    await app.waitFor("id:session-work");
    expect(app.shows("id:session-panel")).toBe(false);
    expect(app.shows("id:stage-tab-chat")).toBe(false);
    expect(app.shows("text:Why does the login test fail on CI?")).toBe(true);
    await app.setViewport(500, 800);
    await app.waitFor("id:stage-tab-chat");
    expect(app.shows("id:session-panel")).toBe(false);
    expect(app.value("id:composer-input")).toBe("Wait for the redirect");
  });

  test("opens a started session whose first message couldn't be sent, with the message waiting in its chat box", async () => {
    const app = await open("../TestApp.tsx", { network: server({ [`POST ${ORIGIN}/api/sessions/s3/submit`]: { status: 502, body: { error: "ada-mac can't be reached." } } }), storage: signedIn, platform: "macos", width: 1200, height: 800 });
    await app.waitFor("id:new-work");
    await app.type("id:new-message", "Add a dark mode");
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:new-start");
    await app.waitUntil(() => !app.shows("id:new-work"));
    await app.waitUntil(() => app.value("id:composer-input") === "Add a dark mode");
  });

  test("starts a session from Work and stays there for another, with a button that opens the one started", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "macos", width: 1200, height: 800 });
    await app.waitFor("id:new-work");
    await app.type("id:new-message", "Add a dark mode");
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:new-start");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/sessions/s3/submit`) !== undefined);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions`)).toMatchObject({ workspaceId: "w1", title: "Add a dark mode" });
    await app.waitFor("id:new-started");
    expect(app.shows("id:new-work")).toBe(true);
    expect(app.value("id:new-message")).toBe("");
    expect(app.requests().some(item => item.url.startsWith(`${ORIGIN}/api/sessions/s3/view`))).toBe(false);
    await app.press("id:new-started-open");
    await app.waitUntil(() => !app.shows("id:new-work"));
    await app.waitUntil(() => app.requests().some(item => item.url.startsWith(`${ORIGIN}/api/sessions/s3/view`)));
    await app.keyboard.press("mod+shift+o");
    await app.waitFor("id:new-work");
    expect(app.value("id:new-message")).toBe("");
  });

  test("your own pages opened from a session are a page over it, whose tabs switch in place, and Back leads to the session", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "macos", width: 1200, height: 800 });
    await app.press("id:session-row-s1");
    await app.waitFor("id:composer-input");
    await app.keyboard.press("mod+,");
    await app.waitFor("id:you-page");
    expect(app.shows("id:top-bar")).toBe(false);
    await app.press("id:you-tabs-preferences");
    await app.waitFor("id:appearance-scheme");
    await app.press("id:you-tabs-profile");
    await app.waitFor("id:profile-display-name");
    await app.press("id:header-back >> nth=0");
    await app.waitFor("id:session-header");
    await app.waitUntil(() => !app.shows("id:you-page"));
    expect(app.shows("text:Why does the login test fail on CI?")).toBe(true);
  });

  test("a workspace behind the arrow says that a mention waits in it, and so does the arrow", async () => {
    const more = ["Difference Engine", "Jacquard Loom", "Weaving"].map((name, index) => ({ id: `w${index + 2}`, name, ownerId: "u1", role: "owner" }));
    const mentionIn = (workspaceId: string) => ({ workspaceId, messageId: "m".repeat(22), author: "u2", authorName: "Grace Hopper", text: "@ada, look", at: new Date().toISOString() });
    const start = (workspaceId: string) => open("../TestApp.tsx", { network: server({ [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [workspace, ...more] } },
      [`GET ${ORIGIN}/api/waiting`]: { body: { mentions: [mentionIn(workspaceId)], requests: [], offers: [] } } }), storage: signedIn, platform: "macos", width: 1280, height: 800 });
    const app = await start("w4");
    await app.waitFor("id:place-more-waits");
    await app.press("id:place-more");
    await app.waitFor("label:Weaving, a mention waits for you");
    const shown = await start("w2");
    await shown.waitFor("label:Difference Engine, a mention waits for you");
    expect(shown.shows("id:place-more-waits")).toBe(false);
  });

  test("a phone's workspace page starts a session only where the person may", async () => {
    const guest = { id: "w2", name: "Difference Engine", ownerId: "u2", role: "viewer" };
    const app = await open("../TestApp.tsx", { network: server({ [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [workspace, guest] } } }), storage: signedIn, platform: "ios", width: 390, height: 844 });
    await openWorkspacePage(app, "people", "w2");
    expect(app.shows("id:workspace-new-session")).toBe(false);
    await app.press("id:header-back");
    await app.press("id:workspace-row-w1");
    await app.waitFor("id:workspace-new-session");
  });

  test("a bar at the top leads to Work, each workspace and the rest, and a session has none", async () => {
    const more = ["Difference Engine", "Jacquard Loom", "Weaving", "Tables"].map((name, index) => ({ id: `w${index + 2}`, name, ownerId: "u1", role: "owner" }));
    const app = await open("../TestApp.tsx", { network: server({ [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [workspace, ...more, { id: "w9", name: "Put away", ownerId: "u1", role: "owner", hidden: true }] } } }), storage: signedIn, platform: "macos", width: 1280, height: 800 });
    await app.waitFor("id:top-bar");
    for (const [id, shown] of [["w1", true], ["w2", true], ["w3", true], ["w4", false], ["w9", false]] as const) expect(app.shows(`id:place-${id}`)).toBe(shown);
    await app.press("id:place-more");
    expect(app.shows("id:place-w9")).toBe(false);
    await app.press("id:place-w5");
    await app.waitFor("id:workspace-page");
    expect(app.shows("id:place-w5")).toBe(true);
    expect(app.shows("id:place-w3")).toBe(false);
    await app.press("id:open-work");
    await app.press("id:session-row-s1");
    await app.waitFor("id:session-header");
    expect(app.shows("id:top-bar")).toBe(false);
    await app.press("id:session-commands");
    await app.waitFor("id:command-palette");
    await app.keyboard.press("escape");
    await app.waitFor("id:command-palette", { state: "gone" });
    await app.press("id:header-back");
    await app.waitFor("id:top-bar");
  });

  test("Ctrl/⌘ Shift O starts a new session, and Ctrl/⌘ , opens the settings", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "macos", width: 1200, height: 800 });
    await app.press("id:session-row-s1");
    await app.waitFor("id:composer-input");
    await app.keyboard.press("mod+shift+o");
    await app.waitFor("id:new-work");
    await app.keyboard.press("mod+,");
    await app.waitFor("id:you-page");
    expect(app.shows("id:top-bar")).toBe(true);
  });

  test("keeps its layout through an appearance change", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "macos", width: 1280, height: 820 });
    await app.waitFor("id:new-work");
    await app.press("id:session-row-s1");
    await app.waitFor("id:composer-input");
    await showWork(app);
    await app.setColorScheme("dark");
    expect(app.shows("id:session-panel")).toBe(true);
    expect(app.shows("id:composer-input")).toBe(true);
  });
});
