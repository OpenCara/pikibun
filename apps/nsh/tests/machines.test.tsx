import { describe, expect, open, test } from "nsh/test";
import { ORIGIN, signedIn } from "./fixtures";
import { attic, desk, machines, studio } from "./work-fixtures";

type App = Awaited<ReturnType<typeof open>>;
const desktop = { storage: signedIn, platform: "macos" as const, width: 1280, height: 1600 };
const start = async (more?: Record<string, unknown>, options: Record<string, unknown> = {}): Promise<App> => {
  const app = await open("../TestApp.tsx", { ...desktop, network: machines(more), ...options });
  await app.press("id:open-machines");
  await app.waitFor("id:host-row-c3");
  return app;
};

describe("Machines", () => {
  test("says what runs where, whose each machine is, and what it keeps", async () => {
    const app = await start();
    await app.waitFor("text:Yours, shared with Analytical Engine and Difference Engine");
    await app.waitFor("text:Keeps Analytical Engine's room, so leave it on");
    expect(app.shows("id:machine-session-s1")).toBe(true);
    expect(app.shows("id:machine-session-s6")).toBe(true);
    expect(app.shows("text:Yours, shared with nobody")).toBe(true);
    expect(app.shows("text:1 session sleeps until it is on")).toBe(true);
    expect(app.shows("id:machine-session-s5")).toBe(false);
    await app.press("id:machine-session-s6");
    await app.waitFor("id:session-header");
    await app.press("id:header-back");
    await app.waitFor("id:machines-page");
  });

  test("says which pikibun each machine runs and which is older than the newest release known, and of a member's machine what any workspace was told", async () => {
    const told = { ...desk, version: "0.75.0" };
    const app = await start({
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...studio, version: "0.74.0" }, attic, { ...desk, connectedWorkspaceIds: ["w1", "w2"] }] } },
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [studio, desk] } },
      [`GET ${ORIGIN}/api/workspaces/w2/connectors`]: { body: { connectors: [studio, told] } },
    });
    await app.waitFor("text:pikibun 0.74.0, older than 0.75.0");
    await app.waitFor("text:pikibun 0.75.0");
    expect(app.shows("id:host-row-c2-version")).toBe(false);
    await app.press("id:host-row-c1");
    await app.waitFor("id:host-version");
    await app.waitFor("text:Older than pikibun 0.75.0, the newest release this app knows of. Update with npx pikibun@latest connect");
    await app.press("id:hosts-back");
    await app.press("id:host-row-c3");
    await app.waitFor("id:shared-host-version");
    await app.waitFor("text:The newest release this app knows of");
  });

  test("an own machine that is on and doesn't say its version shows it as unknown, and a member's shows that only owners and admins are told", async () => {
    const app = await start();
    await app.waitFor("text:pikibun version unknown");
    await app.press("id:host-row-c1");
    await app.waitFor("text:Connectors from 0.23 and older don't report it. Update with npx pikibun@latest connect");
    await app.press("id:hosts-back");
    await app.press("id:host-row-c3");
    await app.waitFor("text:Shown to a workspace's owners and admins, by connectors that tell it");
  });

  test("lists a machine shared through two workspaces once, naming both", async () => {
    const app = await start();
    await app.waitFor("text:Grace Hopper's, shared with Analytical Engine and Difference Engine");
    expect(app.count("id:machine-c3")).toBe(1);
    expect(app.shows("text:Nothing shared with you")).toBe(false);
  });

  test("a workspace whose machines can't be read is named, beside the ones that were", async () => {
    const app = await start({ [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { status: 502, body: { error: "studio-mac can't be reached." } } });
    await app.waitFor("text:Unable to load hosts for Analytical Engine");
    expect(app.shows("text:Grace Hopper's, shared with Difference Engine")).toBe(true);
  });

  test("lists the models offered by the machines that are on, and where", async () => {
    const app = await start();
    await app.press("text:Models you can use now");
    await app.waitFor("text:Qwen Coder");
    await app.waitFor("text:On desk");
    expect(app.shows("text:On attic-mini")).toBe(false);
  });

  test("a machine's page starts with what it does, keeps the tab it was left at, and goes back to the list", async () => {
    const app = await start();
    await app.press("id:host-row-c1");
    await app.waitFor("id:host-session-s1");
    await app.waitFor("text:Keeps Analytical Engine's room");
    expect(app.shows("id:top-bar")).toBe(true);
    await app.press("id:host-tabs-models");
    await app.waitFor("id:host-tab-models");
    await app.press("id:hosts-back");
    await app.press("id:host-row-c1");
    await app.waitFor("id:host-tab-models");
    await app.press("id:host-tabs-overview");
    await app.press("id:host-session-s1");
    await app.waitFor("id:session-header");
  });

  test("a machine of one's own is opened by its address without asking the workspaces who shares what", async () => {
    const app = await open("../TestApp.tsx", { network: machines(), storage: signedIn, platform: "web", width: 1280, height: 820,
      host: { handlers: { "page.route": "#/settings/hosts/c1/models", "page.setRoute": null, "page.open": null, "page.base": null } } });
    await app.waitFor("id:host-tab-models");
    expect(app.requests().some(item => item.url.endsWith("/api/workspaces/w2/connectors"))).toBe(false);
  });

  test("someone else's machine shows what it is and asks for nothing only its owner may see", async () => {
    const app = await start();
    await app.press("id:host-row-c3");
    await app.waitFor("id:shared-host");
    await app.waitFor("text:Grace Hopper runs it, and only Grace Hopper changes its settings. It is shared with Analytical Engine, Difference Engine.");
    expect(app.shows("id:host-tabs")).toBe(false);
    expect(app.shows("id:host-trust-c3")).toBe(true);
    expect(app.requests().some(item => item.url.includes("/api/connectors/c3"))).toBe(false);
  });

  test("an address that names no machine says so once every workspace answered", async () => {
    const app = await open("../TestApp.tsx", { network: machines(), storage: signedIn, platform: "web", width: 1280, height: 820,
      host: { handlers: { "page.route": "#/machines/gone", "page.setRoute": null, "page.open": null, "page.base": null } } });
    await app.waitFor("text:Machine not found");
  });

  test("on a phone a machine is a page over the list, and stays one while the window widens and narrows", async () => {
    const app = await start({}, { platform: "ios", width: 390, height: 844 });
    await app.press("id:host-row-c1");
    await app.waitFor("id:host-session-s1");
    expect(app.shows("id:bottom-bar")).toBe(false);
    expect(app.shows("id:hosts-back")).toBe(false);
    await app.setViewport(1200, 800);
    await app.waitFor("id:top-bar");
    await app.waitFor("id:hosts-back");
    await app.setViewport(390, 844);
    await app.waitFor("id:header-back");
    await app.press("id:header-back");
    await app.waitFor("id:bottom-bar");
    await app.waitFor("id:machines-page");
  });
});

describe("your own pages", () => {
  test("say on Devices that the recovery code isn't written down, until it is forgotten here", async () => {
    let kept = true;
    const app = await open("../TestApp.tsx", { ...desktop, network: machines({
      [`GET ${ORIGIN}/api/me/recovery`]: () => ({ body: { made: true, kept } }),
      [`DELETE ${ORIGIN}/api/me/recovery`]: () => { kept = false; return { body: { ok: true } }; },
    }) });
    await app.press("id:open-you");
    await app.waitFor("label:Devices, your recovery code isn't written down yet");
    await app.press("id:you-tabs-devices");
    await app.press("id:recovery-forget");
    await app.waitFor("label:Devices");
  });

  test("open over a session, and lead on to a machine and back", async () => {
    const app = await open("../TestApp.tsx", { ...desktop, network: machines() });
    await app.press("id:session-row-s6");
    await app.waitFor("id:session-header");
    await app.keyboard.press("mod+,");
    await app.waitFor("id:you-page");
    await app.keyboard.press("mod+k");
    await app.type("id:palette-input", "relays in use");
    await app.press("id:palette-setting-machines-network-relays-in-use");
    await app.waitFor("id:machines-tab-network");
    await app.back();
    await app.waitFor("id:you-page");
    await app.back();
    await app.waitFor("id:session-header");
  });
});
