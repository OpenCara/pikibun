import { describe, expect, open, test } from "nsh/test";
import { host, ORIGIN, server, signedIn, workspace } from "./fixtures";

const offline = { ...host, online: false };
const privateWorkspace = { ...workspace, name: "Private", personal: true };

function network(overrides: Record<string, unknown> = {}) {
  return server({
    [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [privateWorkspace] } },
    [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [offline] } },
    ...overrides,
  });
}

async function openSession(platform: "macos" | "ios" | "web", overrides: Record<string, unknown> = {}, storage: Record<string, string> = {}) {
  const app = await open("../TestApp.tsx", { network: network(overrides), storage: { ...signedIn, ...storage }, platform, width: 1280, height: 900 });
  await app.waitFor("id:session-row-s1");
  await app.press("id:session-row-s1");
  return app;
}

describe("a session whose host is offline", () => {
  test("elsewhere, says to start the host on that computer, with nothing to press", async () => {
    const app = await openSession("ios");
    await app.waitFor("id:session-host-offline");
    expect(app.texts().some(text => text.includes("This session runs on ada-mac, and continues once its host is online."))).toBe(true);
    expect(app.shows("id:session-host-connect")).toBe(false);
  });

  test("where it is one of this Mac's hosts, stopped, starts it from the banner", async () => {
    const app = await open("./harness/offline-host.tsx", { platform: "macos", width: 900, height: 600 });
    await app.waitFor("id:session-host-start");
    expect(app.shows("text:This Mac isn't hosting this session")).toBe(true);
    expect(app.texts().some(text => text.includes("This session runs on this Mac, whose host This Mac isn't running. Start it to continue the session."))).toBe(true);
    expect(app.shows("id:session-host-connect")).toBe(false);
    await app.press("id:session-host-start");
    await app.waitUntil(() => app.texts().includes("hosts: d1=connected"));
    expect(app.texts().some(text => text.startsWith("sent: ") && text.includes("start"))).toBe(true);
    await app.waitUntil(() => app.texts().some(text => text.includes("This Mac is online again. This session continues as soon as Pikibun reaches it.")));
    await app.wait(300);
    expect(app.shows("text:This Mac is hosting this session again")).toBe(true);
  });

  test("where it is no host of this Mac's, says so, and only opens Local hosts", async () => {
    const app = await open("./harness/offline-host.tsx", { platform: "macos", width: 900, height: 600, host: { params: { device: "d7" } } });
    await app.waitFor("id:session-host-connect");
    expect(app.shows("id:session-host-start")).toBe(false);
    expect(app.shows("text:ada-mac is offline")).toBe(true);
    expect(app.texts().some(text => text.includes("isn't one of this Mac's hosts. Open Pikibun on its computer and start its host, or run pikibun connect there."))).toBe(true);
    await app.press("id:session-host-connect");
    await app.waitUntil(() => app.texts().includes("settings opened: 1"));
  });

  test("offers nothing to press until it knows whether the host is this Mac's", async () => {
    const app = await open("./harness/offline-host.tsx", { platform: "macos", width: 900, height: 600, host: { params: { inspectMs: 800 } } });
    await app.waitFor("id:session-host-offline");
    expect(app.texts().some(text => text.includes("Checking whether that is one of this Mac's hosts"))).toBe(true);
    expect(app.shows("id:session-host-connect")).toBe(false);
    expect(app.shows("id:session-host-start")).toBe(false);
    await app.waitFor("id:session-host-start");
    expect(app.shows("id:session-host-connect")).toBe(false);
  });

  test("a host that is starting is said to be, with nothing to press", async () => {
    const app = await open("./harness/offline-host.tsx", { platform: "macos", width: 900, height: 600, host: { params: { state: "starting" } } });
    await app.waitUntil(() => app.texts().some(text => text.includes("This Mac is starting. This session runs on this Mac, and continues once the host is online.")));
    expect(app.shows("id:session-host-start")).toBe(false);
    expect(app.shows("id:session-host-connect")).toBe(false);
  });

  test("a host still stopping is started again once it has stopped", async () => {
    const app = await open("./harness/offline-host.tsx", { platform: "macos", width: 900, height: 600, host: { params: { state: "stopping" } } });
    await app.waitUntil(() => app.texts().some(text => text.includes("This Mac is stopping. Start it again once it has stopped to continue this session.")));
    expect(app.shows("id:session-host-start")).toBe(false);
  });

  test("says nothing while the host is online, nor in a workspace that isn't private", async () => {
    const online = await openSession("macos", { [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [host] } } });
    await online.waitFor("text:Why does the login test fail on CI?");
    expect(online.shows("id:session-host-offline")).toBe(false);
    const team = await openSession("macos", { [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [workspace] } } });
    await team.waitFor("text:Why does the login test fail on CI?");
    await team.wait(500);
    expect(team.shows("id:session-host-offline")).toBe(false);
  });
});
