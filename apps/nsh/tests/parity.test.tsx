import { describe, expect, open, test } from "nsh/test";
import { homedir } from "os";
import { host, ORIGIN, server, sessionRecord, signedIn, view, workspace } from "./fixtures";
import { openWorkspaces, showWorkspacePage } from "./places";
import { withLinks } from "../src/components/Composer";

type Recorded = { requests(): { method: string; url: string; body?: string | null }[] };
const bodyOf = (app: Recorded, method: string, url: string) => {
  const request = app.requests().find(item => item.method === method && item.url.endsWith(url));
  return request?.body ? JSON.parse(request.body) : undefined;
};

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

const capableHost = { ...host, hostSessions: true, capabilities: { ...host.capabilities, chatImages: true, fileUploads: true } };

describe("a session's view", () => {
  test("warns that its host lacks some of the workspace's extensions, and leaves out the ones the host is fetching", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, extensions: { running: [], missing: ["npm:pi-team@1.0.0"], fetching: ["npm:pi-web-access@0.46.0"] } }, revision: "r1" } },
    }) });
    await app.press("id:session-row-s1");
    await app.waitFor("id:session-missing-extensions");
    expect(app.shows("text:An extension is missing on this host")).toBe(true);
    expect(app.texts().some(item => item.startsWith("This workspace runs npm:pi-team@1.0.0, which ada-mac doesn't have at that version"))).toBe(true);
    expect(app.texts().some(item => item.includes("pi-web-access"))).toBe(false);
    expect(app.texts().some(item => item.includes("The host's owner installs it from the workspace's Extensions") && !item.includes("connector"))).toBe(true);
    await app.press("text:Dismiss");
    await app.waitUntil(() => !app.shows("id:session-missing-extensions"));
  });

  test("says a missing extension of Pikibun's own comes with a newer connector, not from pikibun extensions", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, extensions: { running: [], missing: ["npm:pi-team@1.0.0", "piki:glab"] } }, revision: "r1" } },
    }) });
    await app.press("id:session-row-s1");
    await app.waitFor("id:session-missing-extensions");
    const said = app.texts().find(item => item.startsWith("This workspace runs npm:pi-team@1.0.0, piki:glab")) ?? "";
    expect(said).toContain("The host's owner installs npm:pi-team@1.0.0 from the workspace's Extensions, or with pikibun extensions on the host.");
    expect(said).toContain("piki:glab comes with newer connectors: the host's owner updates its connector (npx pikibun@latest connect).");
  });

  test("links to its pull request and says when it's read-only", async () => {
    const pull = { url: "https://github.com/OpenCara/pikibun/pull/12", number: 12, state: "open" };
    const frozen = { ...sessionRecord, frozen: true, pullRequest: pull };
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [frozen] } },
      [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: frozen } },
    }) });
    await app.press("id:session-row-s1");
    await app.waitFor("id:session-pull-request");
    expect(app.shows("text:PR #12 · Open")).toBe(true);
    await app.waitFor("id:session-frozen");
    await app.press("id:session-pull-request");
    await app.waitUntil(() => app.openedUrls().includes(pull.url));
  });

  test("opens nothing a host gives as an address that isn't a web address", async () => {
    const lying = { ...sessionRecord, pullRequest: { url: "javascript:alert(document.domain)", number: 12, state: "open" } };
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [lying] } },
      [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: lying } },
    }) });
    await app.press("id:session-row-s1");
    await app.waitFor("id:session-pull-request");
    await app.press("id:session-pull-request");
    await app.press("id:session-pull-request");
    expect(app.openedUrls()).toEqual([]);
  });

  test("shows how full its context is, what it cost and its prompt-cache hit rate by the chat box", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server() });
    await app.press("id:session-row-s1");
    await app.waitFor("id:usage-line");
    expect(app.shows("text:42% of 200K · $1.84 · cache 97%")).toBe(true);
    expect(app.shows("label:Session: context 42% full, $1.84 spent, 97% of the last request's prompt from the cache")).toBe(true);
    expect(app.shows("id:queue-line")).toBe(true);
    app.dispose();
    const idle = { ...view, busy: false, activity: "idle", queue: [], context: undefined, usage: { ...view.usage, last: undefined } };
    const quiet = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: idle, revision: "r1" } },
    }) });
    await quiet.press("id:session-row-s1");
    await quiet.waitFor("text:$1.84 · cache 85%");
    expect(quiet.shows("id:queue-line")).toBe(false);
    quiet.dispose();
    const empty = { ...idle, usage: { ...view.usage, last: { input: 0, cacheRead: 0, cacheWrite: 0 } } };
    const unasked = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: empty, revision: "r1" } },
    }) });
    await unasked.press("id:session-row-s1");
    await unasked.waitFor("label:Session: $1.84 spent, 85% of the session's prompt from the cache");
  });

  test("takes a queued message of yours back into the chat box to edit", async () => {
    const queued = { ...view, withdrawable: true, queue: [...view.queue, { submissionId: "q5", actorId: "u1", mode: "write", status: "queued" }] };
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: queued, revision: "r1" } },
      [`POST ${ORIGIN}/api/sessions/s1/withdraw`]: { body: { content: "Also cover the logout test", mode: "write" } },
    }) });
    await app.press("id:session-row-s1");
    await app.waitFor("id:queue-line");
    await app.press("id:queue-line");
    await app.waitFor("id:queue-edit");
    await app.press("id:queue-edit");
    await app.waitUntil(() => app.value("id:composer-input") === "Also cover the logout test");
    expect(bodyOf(app, "POST", "/api/sessions/s1/withdraw")).toEqual({ submissionId: "q5" });
  });

  test("with auto mode on, Auto in the model menu leaves each message's model and reasoning to the host's evaluator", async () => {
    const opus = { provider: "anthropic", modelId: "claude-opus", name: "Claude Opus", thinkingLevels: ["off", "low", "medium", "high"] };
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/auto-mode`]: { body: { enabled: true } },
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [{ ...host, models: [...host.models, opus] }] } },
    }) });
    await app.press("id:session-row-s1");
    await app.waitFor("id:chat-model");
    await app.press("id:chat-model");
    await app.waitFor("text:A model on this session's host judges each message and picks the model and reasoning for it, as Anthropic's model guide suggests");
    await app.press("text:Auto");
    await app.waitUntil(() => !app.shows("id:chat-reasoning"));
    await app.type("id:composer-input", "Now redesign the queue across the whole codebase");
    await app.press("id:composer-send");
    await app.waitUntil(() => bodyOf(app, "POST", "/api/sessions/s1/submit") !== undefined);
    expect(bodyOf(app, "POST", "/api/sessions/s1/submit").options).toEqual({ auto: true });
    expect(app.requests().some(request => request.method === "POST" && request.url.endsWith("/auto-mode"))).toBe(false);
    expect(app.storage()["pikibun.lastChat"]).toBeUndefined();
  });

  test("sends a picked image with a message", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } },
    }) });
    app.onPick(() => [{ name: "screenshot.png", type: "image/png", data: PNG }]);
    await app.press("id:session-row-s1");
    await app.waitFor("id:composer-attach");
    await app.press("id:composer-attach");
    await app.waitFor("id:composer-attach-photos");
    await app.press("id:composer-attach-photos");
    await app.waitFor("id:attachment-image-0");
    expect(app.picks()[0]).toMatchObject({ kind: "images", multiple: true, maxDimension: 1568 });
    await app.type("id:composer-input", "What's wrong on this page?");
    await app.press("id:composer-send");
    await app.waitUntil(() => bodyOf(app, "POST", "/api/sessions/s1/submit") !== undefined);
    const body = bodyOf(app, "POST", "/api/sessions/s1/submit");
    expect(body.content).toBe("What's wrong on this page?");
    expect(body.images).toEqual([{ mimeType: "image/png", data: base64(PNG) }]);
    await app.waitUntil(() => !app.shows("id:attachment-image-0"));
  });
});

describe("a new session", () => {
  const environment = (app: { texts(): string[] }) => (app.texts().includes("On host") ? "host" : app.texts().includes("Sandbox") ? "sandbox" : "none");

  test("runs on its host by default where the host takes sessions on it, in any workspace, with no warning", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } },
    }) });
    await app.press("id:new-session");
    await app.waitFor("id:new-environment");
    expect(environment(app)).toBe("host");
    expect(app.shows("id:new-on-host")).toBe(false);
    expect(app.texts().join(" ")).not.toContain("without the sandbox");
    await app.type("id:new-message", "Profile the GPU build");
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:new-start");
    await app.waitUntil(() => bodyOf(app, "POST", "/api/sessions") !== undefined);
    expect(bodyOf(app, "POST", "/api/sessions")).toMatchObject({ workspaceId: "w1", hostEnvironment: true });
  });

  test("started as one of the workspace's agents runs on the first of its choices a host can take, and says why where none can", async () => {
    const key = (letter: string) => letter.repeat(43);
    const opus = { provider: "anthropic", modelId: "claude-opus", name: "Claude Opus", thinkingLevels: ["off", "medium", "high"] };
    const run = { provider: "anthropic", modelId: "claude-opus", thinkingLevel: "high" };
    const agents = [{ name: "reviewer", description: "Reviews pull requests", instructions: "Review only.", digest: "d", runs: [{ ...run, host: key("a") }, run] }];
    const on = (letter: string, name: string, extra: Record<string, unknown> = {}) => ({ ...host, id: key(letter), name, models: [...host.models, opus], capabilities: { ...host.capabilities, workspaceAgents: true }, ...extra });
    const start = async (connectors: ReturnType<typeof on>[]) => {
      const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
        [`GET ${ORIGIN}/api/workspaces/w1/agents`]: { body: { agents, admin: false } },
        [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors } },
        [`GET ${ORIGIN}/api/workspaces/w1/models`]: { body: { models: connectors.flatMap(item => item.models.map(model => ({ id: `${item.id}/${model.provider}/${model.modelId}`, workspaceId: "w1", name: model.name, connectorId: item.id, provider: model.provider, modelId: model.modelId }))) } },
      }) });
      await app.press("id:new-session");
      await app.waitFor("id:new-agent");
      expect(app.shows("id:chat-model")).toBe(true);
      await app.press("id:new-agent");
      await app.waitFor("text:@reviewer");
      await app.press("text:@reviewer");
      await app.waitUntil(() => !app.shows("id:chat-model"));
      await app.type("id:new-message", "Review #12");
      return app;
    };
    const app = await start([on("a", "laptop", { online: false }), on("b", "desk"), on("c", "old-box", { capabilities: host.capabilities })]);
    await app.waitUntil(() => app.texts().includes("Claude Opus · High") && app.enabled("id:new-start"));
    expect(app.enabled("id:new-host")).toBe(false);
    await app.press("id:new-start");
    await app.waitUntil(() => bodyOf(app, "POST", "/api/sessions/s3/submit") !== undefined);
    expect(bodyOf(app, "POST", "/api/sessions")).toMatchObject({ workspaceId: "w1", agent: "reviewer", modelId: `${key("b")}/anthropic/claude-opus` });
    expect(bodyOf(app, "POST", "/api/sessions/s3/submit")).toMatchObject({ content: "Review #12", options: { model: { provider: "anthropic", modelId: "claude-opus" }, thinkingLevel: "high" } });
    expect(app.storage()["pikibun.lastChat"]).toBeUndefined();
    app.dispose();
    const none = await start([on("a", "laptop", { online: false }), on("c", "old-box", { capabilities: host.capabilities })]);
    await none.waitFor("text:@reviewer can't run now");
    expect(none.texts().join(" ")).toContain("laptop isn't reached. old-box needs a newer connector to run agents");
    expect(none.enabled("id:new-start")).toBe(false);
  });

  test("on its host works in the directory of the host its owner names, where the host lets them choose one", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [{ ...capableHost, capabilities: { ...capableHost.capabilities, hostDirectories: true } }] } },
    }) });
    await app.press("id:new-session");
    await app.waitFor("id:new-host-directory-input");
    await app.type("id:new-message", "Fix the flaky test");
    await app.type("id:new-host-directory-input", "projects/app");
    await app.waitUntil(() => app.texts().some(item => item.startsWith("The working directory is an absolute path")));
    expect(app.enabled("id:new-start")).toBe(false);
    await app.clear("id:new-host-directory-input");
    await app.type("id:new-host-directory-input", "~/projects/app");
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:new-start");
    await app.waitUntil(() => bodyOf(app, "POST", "/api/sessions") !== undefined);
    expect(bodyOf(app, "POST", "/api/sessions")).toMatchObject({ workspaceId: "w1", hostEnvironment: true, hostDirectory: "~/projects/app" });
    app.dispose();
    const older = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } },
    }) });
    await older.press("id:new-session");
    await older.waitFor("id:new-environment");
    expect(older.shows("id:new-host-directory-input")).toBe(false);
  });

  test("on its host browses the host's folders to choose its directory, where the host lists them", async () => {
    const at = (path: string) => `GET ${ORIGIN}/api/connectors/c1/directories?path=${encodeURIComponent(path)}`;
    const home = { path: "/home/ada", parent: "/home", home: "/home/ada", truncated: false, usable: false,
      entries: [{ name: "projects", path: "/home/ada/projects" }] };
    const projects = { path: "/home/ada/projects", parent: "/home/ada", home: "/home/ada", truncated: false, usable: true,
      entries: [{ name: "app", path: "/home/ada/projects/app" }] };
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [{ ...capableHost, capabilities: { ...capableHost.capabilities, hostDirectories: true, hostDirectoryBrowser: true } }] } },
      [at("~")]: { body: { directories: home } },
      [at("/home/ada/projects")]: { body: { directories: projects } },
    }) });
    await app.press("id:new-session");
    await app.waitFor("id:new-host-directory-browse");
    await app.press("id:new-host-directory-browse");
    await app.waitFor("id:host-directory-projects");
    expect(app.enabled("id:host-directory-choose")).toBe(false);
    expect(app.texts().join(" ")).toContain("holds Pikibun's own storage");
    await app.press("id:host-directory-projects");
    await app.waitFor("id:host-directory-app");
    await app.waitUntil(() => app.enabled("id:host-directory-choose"));
    await app.press("id:host-directory-choose");
    await app.waitUntil(() => !app.shows("id:host-directory-picker"));
    await app.type("id:new-message", "Fix the flaky test");
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:new-start");
    await app.waitUntil(() => bodyOf(app, "POST", "/api/sessions") !== undefined);
    expect(bodyOf(app, "POST", "/api/sessions")).toMatchObject({ hostEnvironment: true, hostDirectory: "/home/ada/projects" });
    app.dispose();
    const older = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [{ ...capableHost, capabilities: { ...capableHost.capabilities, hostDirectories: true } }] } },
    }) });
    await older.press("id:new-session");
    await older.waitFor("id:new-host-directory-input");
    expect(older.shows("id:new-host-directory-browse")).toBe(false);
  });

  test("among personal sessions always runs on its host, with no sandbox to choose and no workspace settings", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, name: "Personal", personal: true }] } },
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } },
    }) });
    await app.press("id:new-session");
    await app.waitFor("text:ada-mac");
    expect(app.shows("id:new-environment")).toBe(false);
    expect(app.shows("id:new-workspace-settings")).toBe(false);
    await app.type("id:new-message", "Profile the GPU build");
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:new-start");
    await app.waitUntil(() => bodyOf(app, "POST", "/api/sessions") !== undefined);
    expect(bodyOf(app, "POST", "/api/sessions")).toMatchObject({ workspaceId: "w1", hostEnvironment: true });
  });

  test("runs in the sandbox once that is chosen, and where the host takes no sessions on it", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } },
    }) });
    await app.press("id:new-session");
    await app.waitFor("id:new-environment");
    await app.press("id:new-environment");
    await app.press("text:Sandbox");
    await app.waitUntil(() => environment(app) === "sandbox");
    await app.type("id:new-message", "Try this pull request from a stranger");
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:new-start");
    await app.waitUntil(() => bodyOf(app, "POST", "/api/sessions") !== undefined);
    expect(bodyOf(app, "POST", "/api/sessions").hostEnvironment).toBeUndefined();
    app.dispose();
    const sandboxed = await open("../TestApp.tsx", { storage: signedIn, network: server() });
    await sandboxed.press("id:new-session");
    await sandboxed.waitFor("id:new-message");
    await sandboxed.type("id:new-message", "Profile the GPU build");
    await sandboxed.waitUntil(() => sandboxed.enabled("id:new-start"));
    expect(sandboxed.shows("id:new-environment")).toBe(false);
    await sandboxed.press("id:new-start");
    await sandboxed.waitUntil(() => bodyOf(sandboxed, "POST", "/api/sessions") !== undefined);
    expect(bodyOf(sandboxed, "POST", "/api/sessions").hostEnvironment).toBeUndefined();
  });

  test("a session on someone else's unsandboxed host says so, on a phone in one line until its details are opened; on your own host it says nothing", async () => {
    const details = (app: { texts(): string[] }) => app.texts().some(item => item.includes("directly on the host owner's machine"));
    const theirs = { ...sessionRecord, connectorOwnerId: "u2", hostUnsandboxed: true, viewable: true };
    const phone = await open("../TestApp.tsx", { storage: signedIn, network: server({ [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: theirs } } }) });
    await phone.press("id:session-row-s1");
    await phone.waitFor("id:session-unsandboxed-host");
    expect(phone.texts()).toContain("Unsandboxed host");
    expect(details(phone)).toBe(false);
    await phone.press("id:session-unsandboxed-host-toggle");
    await phone.waitUntil(() => details(phone));
    await phone.press("id:session-unsandboxed-host-toggle");
    await phone.waitUntil(() => !details(phone));
    phone.dispose();
    const desktop = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800,
      network: server({ [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: theirs } } }) });
    await desktop.press("id:session-row-s1");
    await desktop.waitFor("id:session-unsandboxed-host");
    expect(details(desktop)).toBe(true);
    expect(desktop.shows("id:session-unsandboxed-host-toggle")).toBe(false);
    desktop.dispose();
    for (const own of [{ ...sessionRecord, hostUnsandboxed: true, viewable: true }, { ...sessionRecord, hostUnsandboxed: true, hostEnvironment: true, viewable: true },
      { ...theirs, hostEnvironment: true }]) {
      const quiet = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800,
        network: server({ [`GET ${ORIGIN}/api/sessions/s1`]: { body: { session: own } } }) });
      await quiet.press("id:session-row-s1");
      await quiet.waitFor("id:composer-input");
      await quiet.waitUntil(() => quiet.requests().some(request => request.url === `${ORIGIN}/api/sessions/s1`));
      await new Promise(resolve => setTimeout(resolve, 200));
      expect(quiet.shows("id:session-unsandboxed-host")).toBe(false);
      expect(quiet.texts().join(" ")).not.toContain("Runs on the host");
      quiet.dispose();
    }
  });

  test("on someone else's host runs in the sandbox by default, until its host is chosen for it", async () => {
    const theirs = { ...capableHost, ownerId: "u2", ownerName: "grace", name: "grace-box" };
    const hosts = { [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [theirs] } } };
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server(hosts) });
    await app.press("id:new-session");
    await app.waitFor("id:new-environment");
    expect(environment(app)).toBe("sandbox");
    await app.press("id:new-trust");
    await app.type("id:new-message", "Profile the GPU build");
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:new-start");
    await app.waitUntil(() => bodyOf(app, "POST", "/api/sessions") !== undefined);
    expect(bodyOf(app, "POST", "/api/sessions").hostEnvironment).toBeUndefined();
    app.dispose();
    const chosen = await open("../TestApp.tsx", { storage: signedIn, network: server(hosts) });
    await chosen.press("id:new-session");
    await chosen.waitFor("id:new-environment");
    await chosen.press("id:new-environment");
    await chosen.press("text:On this host");
    await chosen.waitUntil(() => environment(chosen) === "host");
    await chosen.waitUntil(() => chosen.storage()["pikibun.onHostHosts"] === JSON.stringify(["c1"]));
    chosen.dispose();
    const remembered = await open("../TestApp.tsx", { storage: { ...signedIn, "pikibun.onHostHosts": JSON.stringify(["c1"]) }, network: server(hosts) });
    await remembered.press("id:new-session");
    await remembered.waitFor("id:new-environment");
    await remembered.waitUntil(() => environment(remembered) === "host");
  });

  test("remembers the sandbox for a host it was chosen on, until the host is chosen again", async () => {
    const hosts = { [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } } };
    const first = await open("../TestApp.tsx", { storage: signedIn, network: server(hosts) });
    await first.press("id:new-session");
    await first.waitFor("id:new-environment");
    await first.press("id:new-environment");
    await first.press("text:Sandbox");
    await first.waitUntil(() => first.storage()["pikibun.sandboxedHosts"] === JSON.stringify(["c1"]));
    first.dispose();
    const next = await open("../TestApp.tsx", { storage: { ...signedIn, "pikibun.sandboxedHosts": JSON.stringify(["c1", "another-host"]) }, network: server(hosts) });
    await next.press("id:new-session");
    await next.waitFor("id:new-environment");
    await next.waitUntil(() => environment(next) === "sandbox");
    await next.press("id:new-environment");
    await next.press("text:On this host");
    await next.waitUntil(() => environment(next) === "host");
    await next.waitUntil(() => next.storage()["pikibun.sandboxedHosts"] === JSON.stringify(["another-host"]));
    expect(next.storage()["pikibun.onHostHosts"]).toBe(JSON.stringify([]));
  });

  test("keeps the sandbox chosen while the host listing refreshes", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, clock: {}, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } },
    }) });
    await app.press("id:new-session");
    await app.waitFor("id:new-environment");
    await app.press("id:new-environment");
    await app.press("text:Sandbox");
    await app.waitUntil(() => environment(app) === "sandbox");
    const polls = () => app.requests().filter(request => request.url === `${ORIGIN}/api/workspaces/w1/connectors`).length;
    const before = polls();
    await app.clock!.runFor(25_000);
    expect(polls()).toBeGreaterThan(before);
    expect(environment(app)).toBe("sandbox");
  });

  test("keeps trusting another member's host while the host listing refreshes", async () => {
    const shared = { ...host, ownerId: "u2", ownerName: "grace", name: "grace-mac" };
    const app = await open("../TestApp.tsx", { storage: signedIn, clock: {}, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [shared] } },
    }) });
    await app.press("id:new-session");
    await app.waitFor("id:new-trust");
    await app.press("id:new-trust");
    await app.type("id:new-message", "Run the benchmarks");
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.clock!.runFor(25_000);
    expect(app.enabled("id:new-start")).toBe(true);
  });

  test("keeps its unsent first message when another page opens in between", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server() });
    await app.press("id:new-session");
    await app.waitFor("id:new-message");
    await app.type("id:new-message", "Half a thought");
    await app.back();
    await app.waitFor("id:session-row-s1");
    await app.press("id:new-session");
    await app.waitUntil(() => app.value("id:new-message") === "Half a thought");
  });

  test("offers no Auto where the workspace hasn't turned auto mode on", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server() });
    await app.press("id:new-session");
    await app.waitFor("id:chat-model");
    await app.press("id:chat-model");
    await app.waitFor("text:Claude Sonnet");
    expect(app.texts().join(" ")).not.toContain("judges each message");
    expect(app.requests().some(request => request.method === "POST" && request.url.endsWith("/auto-mode"))).toBe(false);
  });

  test("a host still being asked is said to be checked, not offline, and a host that answered is chosen before it", async () => {
    const asking = { ...host, online: false, mesh: { state: "asking", creates: false } };
    const shared = { ...host, id: "c2", ownerId: "u2", ownerName: "grace", name: "grace-box", workspaceIds: ["w1"] };
    const checking = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [asking] } },
      [`GET ${ORIGIN}/api/workspaces/w1/models`]: { body: { models: [], asking: ["c1"] } },
    }) });
    await checking.press("id:new-session");
    await checking.waitFor("text:Checking ada-mac");
    expect(checking.texts().join(" ")).not.toContain("No host takes sessions");
    expect(checking.texts().join(" ")).not.toContain("must reconnect");

    const answered = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [asking, shared] } },
      [`GET ${ORIGIN}/api/workspaces/w1/models`]: { body: { models: [
        { id: "m3", workspaceId: "w1", name: "Claude Sonnet", connectorId: "c2", provider: "anthropic", modelId: "claude-sonnet" },
      ], asking: ["c1"] } },
    }) });
    await answered.press("id:new-session");
    await answered.waitFor("id:new-host");
    await answered.waitUntil(() => answered.texts().some(line => line.includes("grace-box")));
    expect(answered.texts().join(" ")).not.toContain("Checking ada-mac");
  });

  test("a host still being checked is asked again every two seconds, and shows as soon as it answers", async () => {
    const asking = { ...host, online: false, mesh: { state: "asking", creates: false } };
    let answered = false;
    const app = await open("../TestApp.tsx", { storage: signedIn, clock: {}, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: () => ({ body: { connectors: [answered ? host : asking] } }),
      [`GET ${ORIGIN}/api/workspaces/w1/models`]: () => (answered ? { body: { models: [
        { id: "m1", workspaceId: "w1", name: "Claude Sonnet", connectorId: "c1", provider: "anthropic", modelId: "claude-sonnet" },
      ] } } : { body: { models: [], asking: ["c1"] } }),
    }) });
    await app.press("id:new-session");
    await app.waitFor("text:Checking ada-mac");
    answered = true;
    await app.clock!.runFor(3_000);
    await app.waitUntil(() => !app.texts().join(" ").includes("Checking ada-mac"));
  });

  test("with auto mode on, the member still picks the host and Auto leaves the first message's model to the host's evaluator", async () => {
    const opus = { provider: "anthropic", modelId: "claude-opus", name: "Claude Opus", thinkingLevels: ["off", "low", "medium", "high"] };
    const own = { ...host, models: [...host.models, opus] };
    const shared = { ...host, id: "c2", ownerId: "u2", ownerName: "grace", name: "grace-box" };
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/auto-mode`]: { body: { enabled: true } },
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [own, shared] } },
      [`GET ${ORIGIN}/api/workspaces/w1/models`]: { body: { models: [
        { id: "m1", workspaceId: "w1", name: "Claude Sonnet", connectorId: "c1", provider: "anthropic", modelId: "claude-sonnet" },
        { id: "m2", workspaceId: "w1", name: "Claude Opus", connectorId: "c1", provider: "anthropic", modelId: "claude-opus" },
        { id: "m3", workspaceId: "w1", name: "Claude Sonnet", connectorId: "c2", provider: "anthropic", modelId: "claude-sonnet" },
      ] } },
    }) });
    await app.press("id:new-session");
    await app.waitFor("id:new-host");
    await app.press("id:new-host");
    await app.waitFor("text:grace-box");
    expect(app.texts()).not.toContain("Auto");
    await app.press("text:ada-mac >> nth=1");
    await app.press("id:chat-model");
    await app.waitFor("text:A model on the host judges each message and picks the model and reasoning for it, as Anthropic's model guide suggests");
    await app.press("text:Auto");
    await app.waitUntil(() => !app.shows("id:chat-reasoning"));
    expect(app.storage()["pikibun.lastAuto"]).toBe(JSON.stringify({ host: false, model: true }));
    await app.type("id:new-message", "Refactor the runner");
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:new-start");
    await app.waitUntil(() => bodyOf(app, "POST", "/api/sessions/s3/submit") !== undefined);
    expect(bodyOf(app, "POST", "/api/sessions")).toMatchObject({ workspaceId: "w1" });
    expect(bodyOf(app, "POST", "/api/sessions/s3/submit").options).toEqual({ auto: true });
    expect(app.requests().some(request => request.method === "POST" && request.url.endsWith("/auto-mode"))).toBe(false);
    expect(app.storage()["pikibun.lastChat"]).toBeUndefined();
  });

  test("warns that the chosen host lacks some of the workspace's extensions, and still starts the session", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { admin: true, extensions: [
        { source: "npm:pi-web-access@0.46.0", enabled: true, tools: "automatic", settings: {} }, { source: "npm:pi-team@1.0.0", enabled: true, tools: "automatic", settings: {} },
        { source: "npm:pi-off@1.0.0", enabled: false, tools: "automatic", settings: {} }, { source: "piki:git", enabled: true, tools: "automatic", settings: {} },
      ], hosts: [{ id: "c1", name: "ada-mac", ownerId: "u1", ownerName: "ada", availability: {
        "npm:pi-web-access@0.46.0": { status: "auto-cache" }, "npm:pi-team@1.0.0": { status: "missing" }, "npm:pi-off@1.0.0": { status: "missing" }, "piki:git": { status: "installed" },
      } }] } },
    }) });
    await app.press("id:new-session");
    await app.waitFor("id:new-missing-extensions");
    expect(app.shows("text:ada-mac lacks an extension of this workspace")).toBe(true);
    expect(app.texts().some(item => item.startsWith("npm:pi-team@1.0.0: a session started there runs without it"))).toBe(true);
    expect(app.texts().some(item => item.includes("pi-web-access") || item.includes("pi-off"))).toBe(false);
    await app.waitUntil(() => app.enabled("id:new-start"));
  });

  test("warns before a session starts on a model with a small context window, and still starts it", async () => {
    const small = { ...host, role: "owner", models: [{ ...host.models[0]!, contextWindow: 32_000, compactsAt: 0 }] };
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({ [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [small] } } }) });
    await app.press("id:new-session");
    await app.waitFor("id:new-small-window");
    expect(app.shows("text:Claude Sonnet has a small context window")).toBe(true);
    expect(app.texts().some(item => item.startsWith("32K-token window · compacts from the start. A session's instructions and tools take a good part of that"))).toBe(true);
    await app.waitUntil(() => app.enabled("id:new-start"));
    await app.press("id:chat-model");
    await app.waitFor("text:anthropic · 32K-token window");
    app.dispose();
    const roomy = { ...host, role: "owner", models: [{ ...host.models[0]!, contextWindow: 200_000, compactsAt: 150_848 }] };
    const fine = await open("../TestApp.tsx", { storage: signedIn, network: server({ [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [roomy] } } }) });
    await fine.press("id:new-session");
    await fine.waitUntil(() => fine.enabled("id:new-start"));
    expect(fine.shows("id:new-small-window")).toBe(false);
  });

  test("opens its host's details from the link under the chat box, and closes them again", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server() });
    await app.press("id:new-session");
    await app.waitFor("id:new-host-details");
    expect(app.shows("id:new-host-details-panel")).toBe(false);
    await app.press("id:new-host-details");
    await app.waitFor("id:new-host-details-panel");
    await app.press("id:new-host-details");
    await app.waitUntil(() => !app.shows("id:new-host-details-panel"));
  });
});

describe("the workspaces' page", () => {
  test("lists every workspace, starts a session in one without any and opens a workspace", async () => {
    const second = { id: "w2", name: "Difference Engine", ownerId: "u1", role: "owner" };
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [workspace, second] } },
      [`GET ${ORIGIN}/api/workspaces/w2/models`]: { body: { models: [] } },
      [`GET ${ORIGIN}/api/workspaces/w2/connectors`]: { body: { connectors: [] } },
      [`GET ${ORIGIN}/api/workspaces/w2/repositories`]: { body: { repositories: [], required: true, sources: 0 } },
      [`GET ${ORIGIN}/api/workspaces/w2/attachments`]: { body: { settings: { maxFileBytes: 10485760 } } },
    }) });
    await openWorkspaces(app);
    await app.waitFor("id:workspace-start-w2");
    await app.press("id:workspace-start-w2");
    await app.waitFor("id:new-add-source");
    expect(app.shows("text:Difference Engine")).toBe(true);
    expect(app.texts().join(" ")).toContain("Sessions need at least one source");
    expect(app.texts().join(" ")).not.toContain("Pair your own Pi");
    await openWorkspaces(app);
    await app.press("id:workspace-row-w1");
    await showWorkspacePage(app, "sources");
    await app.waitUntil(() => app.requests().some(request => request.url === `${ORIGIN}/api/workspaces/w1/sources`));
  });

  test("with no workspace yet, the home offers to create one", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [] } },
      [`GET ${ORIGIN}/api/sessions`]: { body: { sessions: [] } },
    }) });
    await app.waitFor("text:Welcome to Pikibun");
    await app.press("id:home-new-workspace");
    await app.waitFor("id:new-workspace-name");
  });
});


describe("a file attached to a message", () => {
  test("is uploaded into the worktree, and the message says where", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } },
      [`POST ${ORIGIN}/api/sessions/s1/uploads`]: { body: { received: 6, path: "attachments/notes.txt" } },
    }) });
    await app.press("id:session-row-s1");
    await app.waitFor("id:composer-input");
    await app.paste("id:composer-input", { files: ["tests/assets/notes.txt"] });
    await app.waitFor("id:attachment-file");
    expect(app.shows("text:notes.txt")).toBe(true);
    await app.press("id:composer-send");
    await app.waitUntil(() => bodyOf(app, "POST", "/api/sessions/s1/submit") !== undefined);
    expect(bodyOf(app, "POST", "/api/sessions/s1/uploads")).toMatchObject({ name: "notes.txt", size: 6, offset: 0, data: base64(new TextEncoder().encode("hello\n")) });
    expect(bodyOf(app, "POST", "/api/sessions/s1/submit").content).toBe("Attached file, uploaded into the session worktree:\n- attachments/notes.txt (6 bytes)");
  });

  test("picked in the system's picker on a desktop: an image goes with the message, any other file into the worktree", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } },
    }) });
    app.onPick(() => [
      { name: "report.pdf", type: "application/pdf", data: new TextEncoder().encode("%PDF-1.7") },
      { name: "screenshot.png", data: PNG },
      { name: "huge.log", data: new Uint8Array(10 * 1024 * 1024 + 1) },
    ]);
    await app.press("id:session-row-s1");
    await app.waitFor("label:Attach files");
    await app.press("id:composer-attach");
    await app.waitFor("id:attachment-file");
    expect(app.picks()[0]).toMatchObject({ kind: "files", multiple: true });
    expect(app.shows("text:report.pdf")).toBe(true);
    expect(app.shows("id:attachment-image-0")).toBe(true);
    expect(app.texts().join(" ")).toContain("can't be attached in this workspace");
  });

  test("dropped on a desktop from outside the home folder, the app reads it, though it may read no folder on its own", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } },
    }) });
    await app.press("id:session-row-s1");
    await app.waitFor("label:Attach files");
    await app.dropFiles("id:composer", ["file:///etc/hosts"]);
    await app.waitFor("id:attachment-file");
    expect(app.shows("text:hosts")).toBe(true);
    expect(app.shows("id:composer-notice")).toBe(false);
  });

  test("a link dragged out of a browser onto the chat box goes into the message after what was typed, and attaches nothing", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, platform: "macos", width: 1200, height: 800, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } },
    }) });
    await app.press("id:session-row-s1");
    await app.waitFor("label:Attach files");
    await app.type("id:composer-input", "Read this");
    await app.dropFiles("id:composer", ["https://example.com/notes?page=2"]);
    await app.waitUntil(() => app.value("id:composer-input") === "Read this https://example.com/notes?page=2");
    expect(app.shows("id:attachment-file")).toBe(false);
    await app.dropFiles("id:composer", ["https://example.org/a", "https://example.org/b"]);
    await app.waitUntil(() => app.value("id:composer-input") === "Read this https://example.com/notes?page=2 https://example.org/a https://example.org/b");
  });

  test("on a phone, Files opens the document picker", async () => {
    const app = await open("../TestApp.tsx", { storage: signedIn, network: server({
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [capableHost] } },
    }) });
    app.onPick(() => [{ name: "notes.txt", type: "text/plain", data: new TextEncoder().encode("hello\n") }]);
    await app.press("id:session-row-s1");
    await app.waitFor("id:composer-attach");
    await app.press("id:composer-attach");
    await app.waitFor("id:composer-attach-files");
    await app.press("id:composer-attach-files");
    await app.waitFor("id:attachment-file");
    expect(app.picks()[0]).toMatchObject({ kind: "files" });
    expect(app.shows("text:notes.txt")).toBe(true);
  });
});

describe("local files a desktop hands over", () => {
  const staged = async () => {
    const folder = `${homedir()}/.cache/pikibun-nsh-test-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const app = await open("./harness/home/attach.tsx", { platform: "macos", width: 800, height: 600, host: { params: { folder } } });
    await app.waitFor("id:clean-up");
    return { app, url: (name: string) => `file://${folder.split("/").map(encodeURIComponent).join("/")}/${name}` };
  };

  test("dropped on the chat box, an image goes with the message and any other file into the worktree", async () => {
    const { app, url } = await staged();
    expect(app.shows("label:Attach files")).toBe(true);
    await app.dropFiles("id:composer", [url("notes.txt"), url("dot.png")]);
    await app.waitFor("id:attachment-file");
    expect(app.shows("id:attachment-image-0")).toBe(true);
    expect(app.shows("text:notes.txt")).toBe(true);
    expect(app.shows("id:composer-notice")).toBe(false);
    await app.press("id:clean-up");
    await app.waitUntil(() => !app.shows("id:clean-up"));
  });

  test("copied in a file manager and pasted, says what it couldn't attach", async () => {
    const { app, url } = await staged();
    await app.paste("id:composer-input", { uris: [url("large.txt")] });
    await app.waitFor("id:composer-notice");
    expect(app.texts()).toContain("A file larger than 1 KB can't be attached in this workspace.");
    await app.paste("id:composer-input", { uris: [url("missing.txt")] });
    await app.waitFor("text:Couldn't read missing.txt.");
    await app.dropFiles("id:composer", ["file://server/share/notes.txt"]);
    await app.waitFor("text:Only files on this computer can be attached.");
    expect(app.shows("id:attachment-file")).toBe(false);
    await app.press("id:clean-up");
    await app.waitUntil(() => !app.shows("id:clean-up"));
  });

});

test("links dropped on the chat box are put after the draft, a space apart, and only web links", () => {
  expect(withLinks("", ["https://example.com/"])).toBe("https://example.com/");
  expect(withLinks("See ", ["https://example.com/"])).toBe("See https://example.com/");
  expect(withLinks("See", ["https://a.example/", "http://b.example/x"])).toBe("See https://a.example/ http://b.example/x");
  expect(withLinks("First line\n", ["https://example.com/"])).toBe("First line\nhttps://example.com/");
  expect(withLinks("Kept", ["javascript:alert(1)", "file:///etc/passwd", "https://bad example/"])).toBe("Kept");
  expect(withLinks("Kept", [])).toBe("Kept");
});
