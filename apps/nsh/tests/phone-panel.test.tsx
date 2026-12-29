import { describe, expect, open, test } from "nsh/test";
import { ORIGIN, server, signedIn, view } from "./fixtures";
import { openPart } from "./stage";

const sizes: [string, { width?: number; height?: number }][] = [
  ["phone", {}],
  ["phone landscape", { width: 932, height: 430 }],
  ["ipad", { width: 1024, height: 1366 }],
  ["ipad mini portrait", { width: 744, height: 1133 }],
];

describe("pages' headers on an iPhone", () => {
  test("are the app's own, in the page: their buttons and back work", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "ios", safeArea: { top: 47, bottom: 34 } });
    await app.waitFor("id:new-session");
    await app.press("id:open-machines");
    await app.press("id:host-row-c1");
    await app.waitFor("id:header-back");
    await app.press("id:header-back");
    await app.waitFor("id:machines-page");
    await app.press("id:open-work");
    await app.waitFor("id:session-row-s1");
    await app.press("id:session-row-s1");
    await app.waitFor("id:session-header");
    expect(app.shows("id:session-actions")).toBe(true);
    await app.press("id:session-actions");
    await app.waitFor("id:session-copy-id");
    await app.press("id:session-copy-id");
    await app.press("id:header-back");
    await app.waitFor("id:session-row-s1");
  });
});

describe("a session's panel", () => {
  test("says which account a session on its host reaches the workspace's repositories with", async () => {
    for (const [access, badge] of [["owner", "Pikibun account"], ["host", "Host's credentials"]] as const) {
      const app = await open("../TestApp.tsx", { network: server({ [`GET ${ORIGIN}/api/sessions/s1/view`]: { body: { view: { ...view, forgeAccess: access }, revision: "r1" } } }),
        storage: signedIn, platform: "ios" });
      await app.press("id:session-row-s1");
      await openPart(app, "details");
      await app.waitFor("id:session-forge-access");
      expect(app.texts().join(" ")).toContain(badge);
      app.dispose();
    }
    const plain = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "ios" });
    await plain.press("id:session-row-s1");
    await openPart(plain, "details");
    await plain.waitFor("id:panel-details");
    expect(plain.shows("id:session-forge-access")).toBe(false);
    plain.dispose();
  });
});

describe("a session's work on iOS", () => {
  for (const [name, size] of sizes) {
    test(`is a tab away, or beside the conversation where there is room (${name})`, async () => {
      const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "ios", ...size });
      await app.press("id:session-row-s1");
      await openPart(app, "details");
      await app.waitFor("id:panel-details");
      const beside = (size.width ?? 0) >= 1000;
      expect(app.shows("id:composer-input")).toBe(beside);
      expect(app.shows("id:stage-tab-chat")).toBe(!beside);
      if (!beside) {
        await app.press("id:stage-tab-chat");
        await app.waitUntil(() => !app.shows("id:session-panel"));
        expect(app.shows("id:composer-input")).toBe(true);
      }
      await openPart(app, "files");
      await app.waitFor("id:file-README.md");
    });
  }
});
