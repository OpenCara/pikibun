import { describe, expect, open, test } from "nsh/test";
import { defaultHostConfig } from "../../../packages/shared/src/host-config";
import { host, ORIGIN, server, signedIn, toolGroups, workspace } from "./fixtures";
import { openWorkspacePage, openWorkspaces, showWorkspacePage } from "./places";
import type { WorkspacePageId } from "../src/lib/workspace-tabs";
import { sharesOf } from "./harness/share";
import { environmentText, parseEnvironment } from "../src/settings/Profile";

const bodyOf = (app: { requests(): { method: string; url: string; body?: string | null }[] }, method: string, url: string) => {
  const request = app.requests().find(item => item.method === method && item.url === url);
  return request?.body ? JSON.parse(request.body) : undefined;
};

async function openSettings(section: string, overrides: Record<string, unknown> = {}, options: Partial<Parameters<typeof open>[1]> = {}) {
  const app = await open("../TestApp.tsx", { network: server(overrides), storage: signedIn, platform: "macos", width: 1280, height: 820, ...options });
  await app.waitFor("id:session-row-s1");
  if (section === "workspaces") return app;
  if (section === "hosts") await app.press("id:open-machines");
  else {
    await app.press("id:open-you");
    await app.press(`id:you-tabs-${section === "profile" ? "profile" : "preferences"}`);
  }
  return app;
}

type Pressing = { waitFor(target: string): Promise<unknown>; press(target: string): Promise<unknown> };

async function openTab(app: Pressing, prefix: "profile" | "host", tab: string) {
  if (prefix === "profile" && (tab === "network" || tab === "defaults")) {
    await app.press("id:open-machines");
    await app.press(`id:machines-tabs-${tab}`);
    await app.waitFor(`id:machines-tab-${tab}`);
    return;
  }
  if (prefix === "profile") {
    await app.press(`id:you-tabs-${tab}`);
    await app.waitFor(`id:you-tab-${tab}`);
    return;
  }
  await app.waitFor(`id:${prefix}-tabs-${tab}`);
  await app.press(`id:${prefix}-tabs-${tab}`);
  await app.waitFor(`id:${prefix}-tab-${tab}`);
}

async function find(app: Pressing & { type(target: string, text: string): Promise<unknown> }, query: string) {
  await app.waitFor("id:open-commands");
  await app.press("id:open-commands");
  await app.waitFor("id:palette-input");
  await app.type("id:palette-input", query);
}

async function openAdvanced(app: Pressing, group: string) {
  await app.waitFor(`id:${group}-toggle`);
  await app.press(`id:${group}-toggle`);
}

async function openRelays(overrides: Record<string, unknown> = {}, options: Partial<Parameters<typeof open>[1]> = {}) {
  const app = await openSettings("profile", overrides, options);
  await openTab(app, "profile", "network");
  return app;
}

describe("settings", () => {
  test("Workspaces exports a workspace for every member, which the app saves in its data folder and offers to share", async () => {
    const made = { format: "pikibun-mesh-workspace-export", version: 1, workspace: { id: "w1", name: "Analytical Engine" } };
    const written: [string, string][] = [];
    const app = await openSettings("workspaces", { [`GET ${ORIGIN}/api/workspaces/w1/export`]: { body: { export: made, name: "pikibun-workspace-analytical-engine-w1.json" } } }, {
      host: { params: { share: "shared" } },
      modules: {
        "fs/promises": { mkdir: () => undefined, writeFile: (path: string, text: string) => { written.push([path, text]); } },
        process: { "default.dataDir": "/data/pikibun" },
      },
    });
    await openWorkspacePage(app, "settings");
    await openAdvanced(app, "workspace-settings-advanced");
    await app.waitFor("id:workspace-export");
    await app.press("id:workspace-export-button");
    await app.waitFor("text:Saved as /data/pikibun/exports/pikibun-workspace-analytical-engine-w1.json, and shared.");
    expect(written.map(([path, text]) => [path, JSON.parse(text)])).toEqual([["/data/pikibun/exports/pikibun-workspace-analytical-engine-w1.json", made]]);
    expect(sharesOf(app)).toEqual([{ title: "pikibun-workspace-analytical-engine-w1.json", files: ["/data/pikibun/exports/pikibun-workspace-analytical-engine-w1.json"] }]);
  });

  test("Workspaces says why an export couldn't be written, and that a share sheet that failed leaves it saved", async () => {
    const made = { format: "pikibun-mesh-workspace-export", version: 1, workspace: { id: "w1", name: "Analytical Engine" } };
    let full = true;
    const app = await openSettings("workspaces", { [`GET ${ORIGIN}/api/workspaces/w1/export`]: { body: { export: made, name: "pikibun-workspace-analytical-engine-w1.json" } } }, {
      host: { params: { share: "broken" } },
      modules: {
        "fs/promises": { mkdir: () => undefined, writeFile: () => { if (full) throw new Error("ENOSPC: no space left on device"); } },
        process: { "default.dataDir": "/data/pikibun" },
      },
    });
    await openWorkspacePage(app, "settings");
    await openAdvanced(app, "workspace-settings-advanced");
    await app.press("id:workspace-export-button");
    await app.waitUntil(() => app.texts().some(text => text.includes("no space left on device")));
    full = false;
    await app.press("id:workspace-export-button");
    await app.waitFor("text:Saved as /data/pikibun/exports/pikibun-workspace-analytical-engine-w1.json.");
  });

  test("on a computer without a share sheet, Workspaces' export goes where its reader chooses: nowhere when they cancel, and to the app's data folder where no dialog opens", async () => {
    const made = { format: "pikibun-mesh-workspace-export", version: 1, workspace: { id: "w1", name: "Analytical Engine" } };
    const name = "pikibun-workspace-analytical-engine-w1.json";
    const written: [string, string][] = [];
    const asked: unknown[] = [];
    let answer: string | null | Error = "C:\\Users\\ada\\Desktop\\engine.json";
    const app = await openSettings("workspaces", { [`GET ${ORIGIN}/api/workspaces/w1/export`]: { body: { export: made, name } } }, {
      platform: "windows",
      modules: {
        "fs/promises": { mkdir: () => undefined, writeFile: (path: string, text: string) => { written.push([path, text]); } },
        process: { "default.dataDir": "C:\\data" },
        "nsh/desktop": { "FileDialog.saveFile": (options: unknown) => { asked.push(options); if (answer instanceof Error) throw answer; return answer; } },
      },
    });
    await openWorkspacePage(app, "settings");
    await openAdvanced(app, "workspace-settings-advanced");
    await app.waitFor("id:workspace-export");
    await app.press("id:workspace-export-button");
    await app.waitFor("text:Saved as C:\\Users\\ada\\Desktop\\engine.json.");
    expect(asked).toEqual([{ fileName: name, filters: [{ name: "JSON", extensions: ["json"] }] }]);
    expect(written.map(([path, text]) => [path, JSON.parse(text)])).toEqual([["C:\\Users\\ada\\Desktop\\engine.json", made]]);
    answer = null;
    await app.press("id:workspace-export-button");
    await app.waitFor(`text:${name} wasn't saved.`);
    expect(written.length).toBe(1);
    answer = new Error("no dialog here");
    await app.press("id:workspace-export-button");
    await app.waitFor(`text:Saved as C:\\data\\exports\\${name}.`);
    expect(written.length).toBe(2);
  });

  const PASSPHRASE = "correct horse battery staple";
  const made = { backup: "{\"format\":\"pikibun-backup\"}\n", name: "pikibun-backup-2026-12-03.json", madeAt: "2026-12-03T10:00:00.000Z", bytes: 29, holds: { workspaces: 1, people: 2, preferences: true, backupKeys: 2 } };

  test("Profile's backup is sealed with a passphrase typed twice, handed to the share sheet, and says how to keep one in an account", async () => {
    const app = await openSettings("profile", { [`POST ${ORIGIN}/api/me/backup`]: { body: made } }, { host: { params: { share: "shared" } } });
    await openTab(app, "profile", "devices");
    await app.waitFor("id:backup-passphrase");
    expect(app.shows("id:backup-recovery-code")).toBe(false);
    expect(app.shows("id:backup-account")).toBe(true);
    await app.waitUntil(() => app.texts().some(text => text.includes("None of your hosts is signed in to an account service.")));
    expect(app.shows("id:backup-keep")).toBe(false);
    await app.type("id:backup-passphrase", "short");
    await app.waitFor("id:backup-problem");
    expect(app.texts().some(text => text.includes("at least 12 characters"))).toBe(true);
    await app.clear("id:backup-passphrase");
    await app.type("id:backup-passphrase", PASSPHRASE);
    await app.type("id:backup-passphrase-again", "another passphrase");
    await app.waitUntil(() => app.texts().some(text => text.includes("The two passphrases differ.")));
    await app.clear("id:backup-passphrase-again");
    await app.type("id:backup-passphrase-again", PASSPHRASE);
    await app.waitUntil(() => !app.shows("id:backup-problem"));
    await app.press("id:backup-make");
    await app.waitUntil(() => app.texts().some(text => text.includes("was handed to where you chose")));
    expect(app.texts().some(text => text.includes("A backup of your recovery code and your log, 1 workspace with 2 other members, your private preferences, the backup keys of your hosts that open the session backups they saved in a folder or a bucket was made."))).toBe(true);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/me/backup`)).toEqual({ passphrase: PASSPHRASE });
    expect(sharesOf(app).length).toBe(1);
    const shared = sharesOf(app)[0]!;
    expect(shared.title).toBe("pikibun-backup-2026-12-03.json");
    expect(shared.files?.length ? shared.files[0]!.endsWith("pikibun-backup-2026-12-03.json") : shared.text === made.backup).toBe(true);
  });

  test("Profile's backup is kept in the account a host of the person is signed in to, and replaces the one there only once asked", async () => {
    const signedInAccount = (backup: { size: number; savedAt: string } | null) => ({ body: { account: { host: "h1", hostName: "Laptop", origin: "https://accounts.example", expiresAt: "2026-12-31T00:00:00.000Z",
      user: { id: "password:ada", username: "ada" }, backup }, hosts: 1, unreachable: [] } });
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/backup/account`]: signedInAccount({ size: 2048, savedAt: "2026-12-01T10:00:00.000Z" }),
      [`POST ${ORIGIN}/api/me/backup/account`]: { body: { origin: "https://accounts.example", size: 3000, savedAt: "2026-12-03T10:00:00.000Z" } },
    });
    await openTab(app, "profile", "devices");
    await app.waitFor("id:backup-keep");
    expect(app.texts().some(text => text.includes("In your account at https://accounts.example"))).toBe(true);
    expect(app.texts().some(text => text.includes("Through Laptop, signed in as ada."))).toBe(true);
    await app.type("id:backup-passphrase", PASSPHRASE);
    await app.type("id:backup-passphrase-again", PASSPHRASE);
    app.onDialog(() => "Cancel");
    await app.press("id:backup-keep");
    await app.waitUntil(() => app.dialogs().length > 0);
    expect(app.dialogs()[0]!.title).toBe("Replace the backup your account keeps?");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/me/backup/account`)).toBeUndefined();
    app.onDialog(dialog => (dialog.title === "Replace the backup your account keeps?" ? "Replace it" : null));
    await app.press("id:backup-keep");
    await app.waitUntil(() => app.texts().some(text => text.includes("https://accounts.example keeps your backup now")));
    expect(bodyOf(app, "POST", `${ORIGIN}/api/me/backup/account`)).toEqual({ host: "h1", passphrase: PASSPHRASE, replace: true });
  });

  test("Replacing the account's backup names the hosts whose backup keys the new one would leave out, and leaves them out only once confirmed", async () => {
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/backup/account`]: { body: { account: { host: "h1", hostName: "Laptop", origin: "https://accounts.example", expiresAt: null, user: { username: "ada" },
        backup: { size: 2048, savedAt: "2026-12-01T10:00:00.000Z" } }, hosts: 3, unreachable: [] } },
      [`GET ${ORIGIN}/api/me/backup/keys`]: { body: { keys: 1, unanswered: [{ device: "h2", name: "Desk" }, { device: "h3", name: "Attic" }], leftOut: [{ device: "h2", name: "Desk" }], unclaimed: 1 } },
      [`POST ${ORIGIN}/api/me/backup/account`]: { body: { origin: "https://accounts.example", size: 3000, savedAt: "2026-12-03T10:00:00.000Z" } },
    });
    await openTab(app, "profile", "devices");
    await app.waitFor("id:backup-keep");
    await app.type("id:backup-passphrase", PASSPHRASE);
    await app.type("id:backup-passphrase-again", PASSPHRASE);
    app.onDialog(() => "Cancel");
    await app.press("id:backup-keep");
    await app.waitUntil(() => app.dialogs().length > 0);
    const asked = app.dialogs()[0]!;
    expect(asked.title).toBe("Replace it, maybe without the backup key of Desk?");
    expect(asked.message).toContain("It may hold no backup key of Desk, which didn't answer, and none of your hosts that did says it holds its key");
    expect(asked.message).toContain("It holds 1 backup key whose host your hosts weren't told, which may be its: a host that is gone for good is removed under Devices");
    expect(asked.message).toContain("Attic didn't answer, and its key is held by your hosts that did.");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/me/backup/account`)).toBeUndefined();
    app.onDialog(dialog => (dialog.title === "Replace it, maybe without the backup key of Desk?" ? "Replace it" : null));
    await app.press("id:backup-keep");
    await app.waitUntil(() => app.texts().some(text => text.includes("https://accounts.example keeps your backup now")));
    expect(bodyOf(app, "POST", `${ORIGIN}/api/me/backup/account`)).toEqual({ host: "h1", passphrase: PASSPHRASE, replace: true, leaveOut: ["h2"] });
  });

  test("Profile's backup keeps nothing in an account whose backup couldn't be read, and says why", async () => {
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/backup/account`]: { body: { account: { host: "h1", hostName: "Laptop", origin: "https://accounts.example", expiresAt: null, user: { username: "ada" }, backup: null, backupError: "Unavailable" }, hosts: 1, unreachable: [] } },
    });
    await openTab(app, "profile", "devices");
    await app.waitFor("id:backup-keep");
    expect(app.texts().some(text => text.includes("Whether it keeps a backup couldn't be read (Unavailable), so this device keeps none there until it can."))).toBe(true);
    await app.type("id:backup-passphrase", PASSPHRASE);
    await app.type("id:backup-passphrase-again", PASSPHRASE);
    await app.waitUntil(() => app.enabled("id:backup-make"));
    expect(app.enabled("id:backup-keep")).toBe(false);
  });

  test("Profile's backup that couldn't be saved is offered to copy, so that nothing has to be typed again", async () => {
    const app = await open("../TestApp.tsx", {
      network: server({ [`POST ${ORIGIN}/api/me/backup`]: { body: made } }), storage: signedIn, platform: "macos", width: 1280, height: 820,
      host: { params: { share: "broken" } },
    });
    await app.waitFor("id:session-row-s1");
    await app.press("id:open-you");
    await app.press("id:you-tabs-profile");
    await openTab(app, "profile", "devices");
    await app.waitFor("id:backup-passphrase");
    await app.type("id:backup-passphrase", PASSPHRASE);
    await app.type("id:backup-passphrase-again", PASSPHRASE);
    await app.press("id:backup-make");
    await app.waitFor("id:backup-copy");
    expect(app.texts().some(text => text.includes("Saving pikibun-backup-2026-12-03.json failed (the share sheet broke)"))).toBe(true);
    await app.press("id:backup-copy");
    await app.waitUntil(() => app.clipboard() === made.backup);
  });

  test("on a computer without a share sheet, Profile's backup is saved where its person chooses, and offered to copy when they choose no place", async () => {
    const written: [string, string][] = [];
    let answer: string | null = null;
    const app = await openSettings("profile", { [`POST ${ORIGIN}/api/me/backup`]: { body: made } }, {
      platform: "linux",
      modules: {
        "fs/promises": { mkdir: () => undefined, writeFile: (path: string, text: string) => { written.push([path, text]); } },
        process: { "default.dataDir": "/data/pikibun" },
        "nsh/desktop": { "FileDialog.saveFile": () => answer },
      },
    });
    const make = async () => {
      await app.type("id:backup-passphrase", PASSPHRASE);
      await app.type("id:backup-passphrase-again", PASSPHRASE);
      await app.press("id:backup-make");
    };
    await openTab(app, "profile", "devices");
    await app.waitFor("id:backup-passphrase");
    await make();
    await app.waitFor("id:backup-copy");
    expect(app.texts().some(text => text.includes("wasn't saved, as no place was chosen for it"))).toBe(true);
    expect(written).toEqual([]);
    answer = "/media/usb/ada.json";
    await make();
    await app.waitUntil(() => app.texts().some(text => text.includes("was saved as /media/usb/ada.json. Keep it somewhere that isn't this device.")));
    expect(app.shows("id:backup-copy")).toBe(false);
    expect(written).toEqual([["/media/usb/ada.json", made.backup]]);
  });

  test("Profile's backup asks for the recovery code where the device keeps none, and keeps the file where nothing shares it, or offers it to copy", async () => {
    const code = "0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXYZ";
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/backup`]: { body: { recovery: true, kept: false, workspaces: 1, preferences: false } },
      [`POST ${ORIGIN}/api/me/backup`]: { body: made },
    });
    await openTab(app, "profile", "devices");
    await app.waitFor("id:backup-recovery-code");
    await app.type("id:backup-passphrase", PASSPHRASE);
    await app.type("id:backup-passphrase-again", PASSPHRASE);
    await app.type("id:backup-recovery-code", code);
    await app.press("id:backup-make");
    await app.waitUntil(() => app.texts().some(text => text.includes("was written to this app's data folder") || text.includes("copy it, and keep it as a file")));
    expect(bodyOf(app, "POST", `${ORIGIN}/api/me/backup`)).toEqual({ passphrase: PASSPHRASE, recoveryCode: code });
    expect(sharesOf(app)).toEqual([]);
    expect(app.shows("id:backup-copy")).toBe(app.texts().some(text => text.includes("copy it, and keep it as a file")));
  });

  test("Your pages save the name others read and what your sessions are told, each for itself, with accounts and devices on their own tabs", async () => {
    const app = await openSettings("profile");
    await app.waitFor("id:you-tab-profile");
    expect(app.shows("id:devices")).toBe(false);
    expect(app.shows("id:connected-accounts")).toBe(false);
    expect(app.shows("id:app-platform")).toBe(false);
    await openTab(app, "profile", "accounts");
    await app.waitFor("id:git-accounts");
    expect(app.shows("id:document-accounts")).toBe(true);
    await openTab(app, "profile", "devices");
    await app.waitFor("text:Ada's iPhone");
    expect(app.shows("id:recovery")).toBe(true);
    expect(app.shows("id:backup")).toBe(true);
    await openTab(app, "profile", "profile");
    await app.waitFor("id:profile-display-name");
    await app.clear("id:profile-display-name");
    await app.type("id:profile-display-name", "Countess Ada");
    await app.clear("id:profile-git-email");
    await app.type("id:profile-git-email", "countess@example.com");
    await app.press("id:profile-save");
    await app.waitFor("text:Saved. Everyone you share a workspace with reads your name and what your commits are made with.");
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/me`)).toEqual({ displayName: "Countess Ada", gitName: "Ada", gitEmail: "countess@example.com" });
    await openTab(app, "profile", "sessions");
    await app.type("id:profile-environment", "APP_TEAM=analytical\nAPP_EMPTY=");
    await app.type("id:profile-instructions", "Answer in verse.");
    await app.press("id:session-defaults-save");
    await app.waitFor("text:Saved. Your hosts give them to the sessions they run for you, and nobody else sees them.");
    expect(JSON.parse(app.requests().filter(item => item.method === "PATCH" && item.url === `${ORIGIN}/api/me`).at(-1)!.body!)).toEqual({ env: { APP_TEAM: "analytical", APP_EMPTY: "" }, instructions: "Answer in verse." });
    await app.type("id:profile-environment", "\nnot a pair");
    await app.press("id:session-defaults-save");
    await app.waitFor("text:Line 3 isn't NAME=value.");
  });

  test("a person's environment is written and read as one NAME=value a line", () => {
    expect(parseEnvironment("APP_A=1\n\nAPP_B=x=y\n")).toEqual({ APP_A: "1", APP_B: "x=y" });
    expect(parseEnvironment("APP_A=1\r\nAPP_B=2\r\n")).toEqual({ APP_A: "1", APP_B: "2" });
    expect(parseEnvironment("constructor=1")).toEqual({ constructor: "1" });
    expect(environmentText({ APP_A: "1", APP_B: "x=y" })).toBe("APP_A=1\nAPP_B=x=y");
    expect(() => parseEnvironment("APP_A=1\nAPP_A=2")).toThrow("APP_A is set twice.");
    expect(() => parseEnvironment("=1")).toThrow("Line 1 isn't NAME=value.");
  });

  test("Devices shows a code that enrols a host or an app, and another that enrols a browser, each with the links that work for it", async () => {
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/devices`]: { body: { devices: [
        { id: "d1", name: "Ada's iPhone", kind: "app", you: true, reached: true, removable: true },
      ], enrolled: true, enrols: true, recovery: true, leaving: [] } },
      [`POST ${ORIGIN}/api/me/devices/codes`]: { body: { code: "mesh-enrol1.fixture", expiresAt: "2099-01-01T00:00:00.000Z" } },
      [`POST ${ORIGIN}/api/codes/open`]: { body: { open: true } },
    }, { platform: "web", host: { handlers: { "page.route": "#/", "page.setRoute": null, "page.open": null, "page.base": "https://ada.example" } } });
    await openTab(app, "profile", "devices");
    await app.waitFor("id:enrol-browser-code-start");
    await app.press("id:enrol-browser-code-start");
    await app.waitFor("id:enrol-code-code");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/me/devices/codes`)).toEqual({ enrols: "browser" });
    await app.waitFor("id:enrol-code-link");
    expect(app.texts().some(text => text.includes("enrolled for seven days"))).toBe(true);
    await app.press("id:enrol-code-close");
    await app.waitFor("id:enrol-code-start");
    await app.press("id:enrol-code-start");
    await app.waitFor("id:enrol-code-code");
    const asked = app.requests().filter(item => item.method === "POST" && item.url === `${ORIGIN}/api/me/devices/codes`).map(item => JSON.parse(item.body ?? "null"));
    expect(asked).toEqual([{ enrols: "browser" }, { enrols: "device" }]);
    expect(app.shows("id:enrol-code-link")).toBe(false);
    expect(app.texts().some(text => text.includes("It enrols no browser"))).toBe(true);
  });

  test("a browser's code shown where the app has no page offers no link nor QR code, only the code to paste", async () => {
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/devices`]: { body: { devices: [
        { id: "d1", name: "Ada's Mac", kind: "app", you: true, reached: true, removable: true },
      ], enrolled: true, enrols: true, recovery: true, leaving: [] } },
      [`POST ${ORIGIN}/api/me/devices/codes`]: { body: { code: "mesh-enrol1.fixture", expiresAt: "2099-01-01T00:00:00.000Z" } },
      [`POST ${ORIGIN}/api/codes/open`]: { body: { open: true } },
    });
    await openTab(app, "profile", "devices");
    await app.waitFor("id:enrol-browser-code-start");
    await app.press("id:enrol-browser-code-start");
    await app.waitFor("id:enrol-code-code");
    expect(app.shows("id:enrol-code-link")).toBe(false);
    expect(app.shows("id:enrol-code-qr")).toBe(false);
    expect(app.texts().some(text => text.startsWith("In the browser to enrol, open Pikibun's page and paste the code."))).toBe(true);
    expect(app.texts().some(text => text.includes("scan this"))).toBe(false);
  });

  test("Machines' Network tab shows the person as a network by their ID, with which of their hosts this device reaches, and the relays this device uses", async () => {
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/devices`]: { body: { devices: [
        { id: "d1", name: "Ada's iPhone", kind: "app", you: true, reached: true, removable: true },
        { id: "c1", name: "ada-mac", kind: "host", you: false, reached: true, removable: true },
        { id: "c9", name: "ada-pi", kind: "host", you: false, reached: false, removable: true },
      ], enrolled: true, enrols: true, recovery: true, leaving: [] } },
      [`GET ${ORIGIN}/api/relays/workspaces`]: { body: { policy: null, inUse: "default" } },
    });
    await openTab(app, "profile", "network");
    await app.waitFor("id:profile-network-device-ada-mac");
    expect(app.shows("id:profile-display-name")).toBe(false);
    expect(app.texts().join(" ")).toContain("Network ID");
    await app.waitUntil(() => app.texts().some(text => text.startsWith("Online · Host")));
    expect(app.texts().some(text => text.startsWith("Hasn't said where it is reached · Host"))).toBe(true);
    expect(app.texts().some(text => text.startsWith("This device · App"))).toBe(true);
    await app.waitFor("text:1 of 2 reached from this device");
    await app.waitFor("id:relays-summary");
    await app.waitFor("id:relays-in-use");
    expect(app.shows("id:relays-hosts")).toBe(true);
  });

  test("Preferences show this app's version and platform, and an old link to Relays opens Machines' Network tab", async () => {
    const app = await openSettings("appearance");
    await app.waitFor("id:appearance-this-app");
    expect(app.shows("id:app-platform")).toBe(true);
    app.dispose();
    const linked = await open("../TestApp.tsx", {
      platform: "web", network: server(), storage: signedIn,
      host: { handlers: { "page.route": "#/settings/relays", "page.setRoute": null, "page.open": null, "page.base": null } },
    });
    await linked.waitFor("id:machines-tab-network");
    await linked.waitFor("id:relays-summary");
  });

  test("Finding a setting opens Machines' Network tab", async () => {
    const app = await openSettings("appearance");
    await app.waitFor("id:appearance-scheme");
    await find(app, "your network");
    await app.press("id:palette-setting-machines-network-your-network");
    await app.waitFor("id:machines-tab-network");
  });

  test("Profile signs in to GitHub by a code its host asks GitHub for, and shows the account the host keeps", async () => {
    let checks = 0;
    const github = { id: "0123456789abcdef", provider: "github", host: "github.com", organization: "", login: "ada", createdAt: "2026-12-05T00:00:00.000Z" };
    const signIn = { id: "h1.00000000000000000000000000000001", userCode: "ABCD-1234", verificationUri: "https://github.com/login/device", expiresAt: "2099-01-01T00:00:00.000Z", interval: 1 };
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/git/accounts`]: () => ({ body: { accounts: checks > 1 ? [github] : [] } }),
      [`POST ${ORIGIN}/api/git/accounts/github/device`]: { body: { signIn } },
      [`POST ${ORIGIN}/api/git/accounts/github/device/${encodeURIComponent(signIn.id)}`]: () => (++checks > 1 ? { body: { status: "connected", account: github } } : { body: { status: "pending", interval: 1 } }),
    });
    await openTab(app, "profile", "accounts");
    await app.waitFor("id:github-account");
    await app.waitFor("text:github.com · Not connected");
    await app.press("id:connect-github");
    await app.waitFor("id:github-sign-in-sheet");
    await app.waitFor("text:ABCD-1234");
    await app.press("id:github-sign-in-open");
    expect(app.openedUrls()).toContain("https://github.com/login/device");
    await app.waitFor("text:github.com · @ada · connected");
    expect(checks).toBe(2);
    expect(app.shows("id:disconnect-github")).toBe(true);
    expect(app.requests().some(request => request.url.endsWith("/api/auth/github"))).toBe(false);
  });

  test("Profile signs in to a document provider on one of the person's hosts, and finishes with the pasted address where the page couldn't come back", async () => {
    const page = "https://www.dropbox.com/oauth2/authorize?client_id=dropbox-app&state=s1";
    const redirect = "http://127.0.0.1:38421/callback";
    let accounts: unknown[] = [];
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/source-accounts`]: () => ({ body: { accounts, oauth: ["dropbox"] } }),
      [`POST ${ORIGIN}/api/source-accounts/dropbox/sign-in`]: { body: { signIn: { url: page, redirect, expiresAt: "2099-01-01T00:10:00.000Z", connectorId: "d1", connectorName: "Studio Mac" } } },
      [`POST ${ORIGIN}/api/source-accounts/sign-in/finish`]: () => {
        accounts = [{ provider: "dropbox", method: "oauth", name: "ana@example.com", createdAt: "2026-12-01T00:00:00.000Z", connectorId: "d1", connectorName: "Studio Mac" }];
        return { body: { account: accounts[0] } };
      },
    });
    await openTab(app, "profile", "accounts");
    await app.waitFor("id:document-accounts");
    await app.press("id:document-sign-in-dropbox");
    await app.waitFor("id:document-sign-in");
    expect(app.openedUrls()).toContain(page);
    await app.waitFor("text:Signing in to Dropbox on Studio Mac");
    await app.type("id:document-sign-in-address", `${redirect}?code=abc&state=s1`);
    await app.press("id:document-sign-in-finish");
    await app.waitUntil(() => !app.shows("id:document-sign-in"));
    expect(bodyOf(app, "POST", `${ORIGIN}/api/source-accounts/sign-in/finish`)).toEqual({ connectorId: "d1", address: `${redirect}?code=abc&state=s1` });
    await app.waitFor("text:ana@example.com · signed in");
    await app.waitFor("text:Signed in to Dropbox.");
  });

  const keptServer = { id: "0123456789abcdef", name: "Linear", url: "https://mcp.linear.app/mcp", signIn: "token", headerNames: ["Authorization"], ownSessions: true,
    tools: [{ name: "list_issues", description: "Lists issues.", readOnly: false }, { name: "add_issue", description: "Adds one.", readOnly: false }],
    discoveredAt: "2026-12-20T10:00:00.000Z", createdAt: "2026-12-20T10:00:00.000Z", connectorId: "d1", connectorName: "Studio Mac" };

  test("Profile adds a remote MCP server for the person's own sessions, says which of its tools only read, stops using it, and removes it once confirmed", async () => {
    let mine: typeof keptServer | undefined;
    const path = `${ORIGIN}/api/mcp-connections/${keptServer.id}`;
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/mcp-connections`]: () => ({ body: { connections: mine ? [mine] : [], hosts: [] } }),
      [`POST ${ORIGIN}/api/mcp-connections`]: () => { mine = keptServer; return { body: { connection: mine } }; },
      [`PUT ${path}/own-sessions`]: (request: { body?: string | null }) => { mine = { ...mine!, ownSessions: JSON.parse(request.body ?? "{}").on }; return { body: { connection: mine } }; },
      [`PUT ${path}/read-only`]: (request: { body?: string | null }) => {
        const reads = JSON.parse(request.body ?? "{}").tools as string[];
        mine = { ...mine!, tools: mine!.tools.map(tool => ({ ...tool, readOnly: reads.includes(tool.name) })) };
        return { body: { connection: mine } };
      },
      [`DELETE ${path}`]: () => { mine = undefined; return { body: { removed: true, withdrawn: 0 } }; },
    });
    await openTab(app, "profile", "accounts");
    await app.waitFor("id:own-mcp-servers");
    await app.waitFor("text:No remote MCP servers");
    await app.press("id:own-mcp-add");
    await app.waitFor("id:mcp-server-sheet");
    expect(app.shows("text:OAuth with a code")).toBe(false);
    await app.type("id:mcp-server-name", "Linear");
    await app.type("id:mcp-server-url", "https://mcp.linear.app/mcp");
    await app.press("text:Token");
    await app.type("id:mcp-server-token", "secret");
    await app.press("id:mcp-server-save");
    await app.waitFor("id:own-mcp-0123456789abcdef");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/mcp-connections`)).toEqual({ name: "Linear", url: "https://mcp.linear.app/mcp", signIn: { method: "token", token: "secret" }, ownSessions: true });
    await app.waitFor("text:In your sessions");
    await app.waitUntil(() => app.texts().join(" ").includes("signs in with Authorization · 2 tools · kept by Studio Mac"));

    await app.press("text:Linear");
    await app.press("id:own-mcp-reads-0123456789abcdef-list_issues");
    await app.waitFor("text:list_issues now runs in Read-only messages too.");
    expect(bodyOf(app, "PUT", `${path}/read-only`)).toEqual({ tools: ["list_issues"] });
    await app.press("id:own-mcp-use-0123456789abcdef");
    await app.waitFor("text:Your sessions no longer use Linear.");
    expect(bodyOf(app, "PUT", `${path}/own-sessions`)).toEqual({ on: false });
    await app.waitFor("text:Kept");

    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(dialog.title ?? ""); return "Remove"; });
    await app.press("id:own-mcp-remove-0123456789abcdef");
    await app.waitFor("text:No remote MCP servers");
    expect(asked).toEqual(["Remove Linear?"]);
  });

  test("Profile signs in to a remote MCP server with OAuth on the host that keeps it, and finishes with the pasted address where the page couldn't come back", async () => {
    const page = "https://linear.app/oauth/authorize?state=s1";
    const redirect = "http://127.0.0.1:50123/callback";
    const { discoveredAt: _listed, ...unsigned } = { ...keptServer, signIn: "none", headerNames: [], tools: [] };
    let mine: unknown[] = [];
    const path = `${ORIGIN}/api/mcp-connections/${keptServer.id}`;
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/mcp-connections`]: () => ({ body: { connections: mine, hosts: [] } }),
      [`POST ${ORIGIN}/api/mcp-connections`]: () => { mine = [unsigned]; return { body: { connection: unsigned } }; },
      [`POST ${path}/sign-in`]: { body: { url: page, redirect, expiresAt: "2099-01-01T00:10:00.000Z" } },
      [`POST ${path}/sign-in/finish`]: () => { mine = [{ ...keptServer, signIn: "oauth", headerNames: [] }]; return { body: { connection: mine[0] } }; },
    });
    await openTab(app, "profile", "accounts");
    await app.waitFor("id:own-mcp-servers");
    await app.press("id:own-mcp-add");
    await app.waitFor("id:mcp-server-sheet");
    await app.type("id:mcp-server-name", "Linear");
    await app.type("id:mcp-server-url", "https://mcp.linear.app/mcp");
    await app.press("id:mcp-server-own-sessions");
    await app.press("id:mcp-server-save");
    await app.waitFor("id:mcp-sign-in");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/mcp-connections`)).toEqual({ name: "Linear", url: "https://mcp.linear.app/mcp", signIn: { method: "oauth" }, ownSessions: false });
    expect(app.openedUrls()).toContain(page);
    await app.waitFor("text:Signing in to Linear on Studio Mac");
    await app.waitUntil(() => app.texts().join(" ").includes("not signed in to yet"));
    await app.type("id:mcp-sign-in-address", `${redirect}?code=abc&state=s1`);
    await app.press("id:mcp-sign-in-finish");
    await app.waitUntil(() => !app.shows("id:mcp-sign-in"));
    expect(bodyOf(app, "POST", `${path}/sign-in/finish`)).toEqual({ address: `${redirect}?code=abc&state=s1` });
    await app.waitFor("text:Signed in to Linear.");
    await app.waitUntil(() => app.texts().join(" ").includes("signed in with OAuth · 2 tools"));
  });

  test("Profile's Accounts keeps a model key on the person's hosts, lends it to a workspace once confirmed, and forgets it", async () => {
    const at = "2026-12-13T10:00:00.000Z";
    const providers = [{ id: "anthropic", name: "Anthropic" }, { id: "openai", name: "OpenAI" }];
    const hosts = [{ id: "d1", name: "Studio Mac", trusted: true, reached: true }];
    let keys: unknown[] = [];
    let lent = "none";
    const mine = () => ({ id: "0123456789abcdef", provider: "openai", name: "Work", kind: "api", hint: "wxyz", models: ["gpt-5*"], createdAt: at, hosts: ["d1"],
      workspaces: [{ id: "w1", name: workspace.name, state: lent }] });
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/model-keys`]: () => ({ body: { keys, providers, hosts } }),
      [`POST ${ORIGIN}/api/me/model-keys`]: () => { keys = [mine()]; return { body: { key: mine() } }; },
      [`PUT ${ORIGIN}/api/workspaces/w1/model-keys/0123456789abcdef`]: () => { lent = "accepted"; keys = [mine()]; return { body: { lent: { offered: true, accepted: true } } }; },
      [`DELETE ${ORIGIN}/api/me/model-keys/0123456789abcdef`]: () => { keys = []; return { body: { ok: true, removed: 1 } }; },
    });
    await openTab(app, "profile", "accounts");
    await app.waitFor("id:model-keys-empty");
    await app.press("id:model-key-add");
    await app.waitFor("id:model-key-sheet");
    await app.press("id:model-key-provider");
    await app.press("text:OpenAI");
    await app.type("id:model-key-value", "sk-proj-abcdwxyz");
    await app.type("id:model-key-name", "Work");
    await app.type("id:model-key-models", "gpt-5*");
    await app.press("id:model-key-save");
    await app.waitFor("id:model-key-0123456789abcdef");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/me/model-keys`)).toEqual({ provider: "openai", key: "sk-proj-abcdwxyz", name: "Work", models: ["gpt-5*"] });
    await app.waitUntil(() => app.texts().join(" ").includes("OpenAI · …wxyz · gpt-5* · kept by Studio Mac"));

    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(dialog.title ?? ""); return dialog.title?.startsWith("Lend ") ? "Lend" : dialog.title === "Forget model key" ? "Forget" : null; });
    await app.press("id:model-key-lend-0123456789abcdef");
    await app.waitFor("id:model-key-lend-sheet");
    await app.press("id:model-key-lend-toggle-0123456789abcdef-w1");
    await app.waitFor(`text:Work is offered to ${workspace.name}.`);
    expect(asked).toEqual([`Lend Work to ${workspace.name}?`]);
    expect(app.requests().some(item => item.method === "PUT" && item.url === `${ORIGIN}/api/workspaces/w1/model-keys/0123456789abcdef`)).toBe(true);
    await app.waitFor("text:Lent: its members' sessions on your hosts run on it");
    await app.press("text:Done");

    await app.press("id:model-key-remove-0123456789abcdef");
    await app.waitFor("id:model-keys-empty");
    expect(asked).toEqual([`Lend Work to ${workspace.name}?`, "Forget model key"]);
    expect(app.requests().some(item => item.method === "DELETE" && item.url === `${ORIGIN}/api/me/model-keys/0123456789abcdef`)).toBe(true);
  });

  test("Profile's library adds a pasted SKILL.md, lists the person's skills and plugins, and removes one once confirmed", async () => {
    const plugin = { id: "1111111111111111", kind: "plugin", name: "kit", description: "2 skills: lint, test", skills: [{ name: "lint", description: "Lints." }, { name: "test", description: "Tests." }] };
    const notes = { id: "2222222222222222", kind: "skill", name: "notes", description: "Keeps notes.", skills: [{ name: "notes", description: "Keeps notes." }] };
    let items: unknown[] = [plugin];
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/library`]: () => ({ body: { items, host: "ada-mac" } }),
      [`POST ${ORIGIN}/api/me/library`]: () => { items = [notes, plugin]; return { body: { item: notes } }; },
      [`DELETE ${ORIGIN}/api/me/library/1111111111111111`]: () => { items = [notes]; return { body: { ok: true, removed: 1 } }; },
    });
    await openTab(app, "profile", "sessions");
    await app.waitFor("id:library-item-kit");
    await app.waitFor("text:Plugin: lint, test");
    await app.press("id:library-add");
    const text = "---\nname: notes\ndescription: Keeps notes.\n---\nWrite it down.";
    await app.type("id:library-text", text);
    await app.press("id:library-save");
    await app.waitFor("id:library-item-notes");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/me/library`)).toEqual({ text });
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(dialog.title ?? ""); return dialog.title === "Remove kit" ? "Remove" : null; });
    await app.press("id:library-remove-kit");
    await app.waitUntil(() => !app.shows("id:library-item-kit"));
    expect(asked).toEqual(["Remove kit"]);
    expect(app.shows("id:library-item-notes")).toBe(true);
  });

  test("Profile's host defaults are a private preference, set a setting at a time and cleared back to each host's own", async () => {
    let preferences: Record<string, unknown> = { hostDefaults: { previewMiB: 25 } };
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/preferences`]: () => ({ body: { preferences } }),
      [`PUT ${ORIGIN}/api/me/preferences`]: (request: { body?: string | null }) => { preferences = { ...preferences, ...JSON.parse(request.body ?? "{}") }; return { body: { preferences } }; },
    });
    await openTab(app, "profile", "defaults");
    await app.waitFor("id:profile-host-defaults");
    await app.waitFor("text:25 MB");
    await app.press("id:profile-host-time-limit");
    await app.press("text:No limit");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/me/preferences`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/me/preferences`)).toEqual({ hostDefaults: { previewMiB: 25, commandTimeoutUnlimited: true } });
    await app.waitFor("text:No limit");
    await app.press("id:profile-host-preview");
    await app.press("text:Each host's own >> nth=3");
    await app.waitUntil(() => app.requests().filter(item => item.method === "PUT").length === 2);
    expect(JSON.parse(app.requests().filter(item => item.method === "PUT")[1]!.body ?? "{}")).toEqual({ hostDefaults: { commandTimeoutUnlimited: true } });
    await app.press("id:profile-host-time-limit");
    await app.press("text:Each host's own >> nth=4");
    await app.waitUntil(() => app.requests().filter(item => item.method === "PUT").length === 3);
    expect(JSON.parse(app.requests().filter(item => item.method === "PUT")[2]!.body ?? "{}")).toEqual({ hostDefaults: null });
  });

  test("a Claude subscription's token is kept as a subscription, which the app offers to lend to no workspace", async () => {
    const key = { id: "fedcba9876543210", provider: "anthropic", name: "Claude Max", kind: "subscription", hint: "abcd", createdAt: "2026-12-13T10:00:00.000Z", hosts: ["d1"],
      workspaces: [{ id: "w1", name: workspace.name, state: "none" }] };
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/model-keys`]: { body: { keys: [key], providers: [{ id: "anthropic", name: "Anthropic" }], hosts: [{ id: "d1", name: "Studio Mac", trusted: true, reached: true }] } },
    });
    await openTab(app, "profile", "accounts");
    await app.waitFor("id:model-key-fedcba9876543210");
    await app.waitFor("text:Subscription");
    expect(app.shows("id:model-key-lend-fedcba9876543210")).toBe(false);
    await app.press("id:model-key-add");
    await app.press("id:model-key-provider");
    await app.press("text:Anthropic");
    await app.type("id:model-key-value", "sk-ant-oat01-token");
    await app.waitFor("id:model-key-subscription");
  });

  test("Profile's Accounts says which hosts keep each Git token, and trusts a host of yours with your tokens once you confirm, or stops trusting one at once", async () => {
    let trusted = ["d1"];
    const hosts = () => [{ id: "d1", name: "Studio Mac", trusted: trusted.includes("d1"), reached: true }, { id: "d2", name: "build-vm", trusted: trusted.includes("d2"), reached: false }];
    const azure = { id: "0123456789abcdef", provider: "azure-devops", host: "dev.azure.com", organization: "", login: "shiningpie", createdAt: "2026-12-12T10:00:00.000Z", hosts: ["d1"] };
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/git/accounts`]: () => ({ body: { accounts: [azure], hosts: hosts() } }),
      [`PUT ${ORIGIN}/api/trusted-hosts/d2`]: () => { trusted = [...trusted, "d2"]; return { body: { ok: true } }; },
      [`DELETE ${ORIGIN}/api/trusted-hosts/d1`]: () => { trusted = trusted.filter(id => id !== "d1"); return { body: { ok: true } }; },
    });
    await openTab(app, "profile", "accounts");
    await app.waitFor("id:git-account-0123456789abcdef");
    await app.waitUntil(() => app.texts().join(" ").includes("shiningpie · kept by Studio Mac"));
    await app.waitFor("id:token-host-d2");
    await app.waitFor("text:Not trusted: keeps only the tokens and keys given to it, and passes them to no other host · not reached now");
    await app.waitFor("text:Trusted: keeps the same tokens and model keys as the other hosts you trust");

    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(`${dialog.title}: ${dialog.message}`); return asked.length === 1 ? "Cancel" : "Trust host"; });
    await app.press("id:token-host-toggle-d2");
    await app.waitUntil(() => asked.length === 1);
    expect(asked[0]).toContain("Trust build-vm with your tokens?");
    expect(asked[0]).toContain("Whoever controls build-vm can read them while they are valid.");
    expect(app.requests().some(item => item.method === "PUT")).toBe(false);
    await app.press("id:token-host-toggle-d2");
    await app.waitUntil(() => app.requests().some(item => item.method === "PUT" && item.url === `${ORIGIN}/api/trusted-hosts/d2`));
    await app.waitFor("text:build-vm now keeps the tokens and model keys of the other host you trust.");

    await app.press("id:token-host-toggle-d1");
    await app.waitUntil(() => app.requests().some(item => item.method === "DELETE" && item.url === `${ORIGIN}/api/trusted-hosts/d1`));
    await app.waitFor("text:Studio Mac no longer gets your tokens. It forgets the ones another host gave it.");
    expect(asked.length).toBe(2);
  });

  test("a host's Access tab trusts it with your tokens once you confirm, and an admin of someone else's host isn't offered that", async () => {
    let trusted: string[] = [];
    const theirs = { ...host, id: "c2", ownerId: "u2", ownerName: "grace", name: "grace-box", role: "admin", connectedWorkspaceIds: ["w1"] };
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"] }, theirs] } },
      [`GET ${ORIGIN}/api/trusted-hosts`]: () => ({ body: { hosts: trusted.map(connectorId => ({ connectorId, trustedAt: "" })) } }),
      [`PUT ${ORIGIN}/api/trusted-hosts/c1`]: () => { trusted = ["c1"]; return { body: { ok: true } }; },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "access");
    await app.waitFor("id:host-token-trust");
    await app.waitFor("text:Not trusted: keeps only the tokens and keys given to it, and passes them to no other host");
    app.onDialog(dialog => (dialog.title === "Trust ada-mac with your tokens?" ? "Trust host" : null));
    await app.press("id:host-token-trust-toggle");
    await app.waitUntil(() => app.requests().some(item => item.method === "PUT" && item.url === `${ORIGIN}/api/trusted-hosts/c1`));
    await app.waitFor("text:ada-mac is trusted. Trust another of your hosts too: trusted hosts pass your tokens to each other.");
    await app.waitFor("text:Trusted: keeps the same tokens and model keys as the other hosts you trust");

    await app.press("id:hosts-back");
    await app.press("id:host-row-c2");
    await openTab(app, "host", "access");
    await app.waitFor("id:host-sharing");
    expect(app.shows("id:host-token-trust")).toBe(false);
  });

  test("in a browser, trusting a host with your tokens or with your account is shown and not offered, with where to do it", async () => {
    const theirs = { ...host, id: "c2", ownerId: "u2", ownerName: "grace", name: "grace-box" };
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"] }] } },
      [`GET ${ORIGIN}/api/trusted-hosts`]: { body: { hosts: [] } },
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [host, theirs] } },
      [`GET ${ORIGIN}/api/served-hosts`]: { body: { hosts: [] } },
    }, { host: { params: { browser: true } } });
    await app.waitFor("id:hosts-shared");
    await app.press("id:host-row-c2");
    await app.waitFor("text:Off: your account's tokens never reach this host · set from the app or one of your hosts, not a browser");
    expect(app.enabled("id:host-trust-toggle-c2")).toBe(false);

    await app.press("id:hosts-back");
    await app.press("id:host-row-c1");
    await openTab(app, "host", "access");
    await app.waitFor("text:Not trusted: keeps only the tokens and keys given to it, and passes them to no other host · set from the app or one of your hosts, not a browser");
    expect(app.enabled("id:host-token-trust-toggle")).toBe(false);
    expect(app.requests().some(item => item.method === "PUT" || item.method === "DELETE")).toBe(false);
  });

  test("a host trusted only from a browser says so, with what to do if it ran the connector 0.66.0, and the app confirms it in one press under Accounts and on the machine's page", async () => {
    let trusted: string[] = [];
    let served: string[] = [];
    const theirs = { ...host, id: "c2", ownerId: "u2", ownerName: "grace", name: "grace-box" };
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/git/accounts`]: () => ({ body: { accounts: [], hosts: [{ id: "c1", name: "ada-mac", trusted: trusted.includes("c1"), reached: true, ...(trusted.length ? {} : { browserOnly: true }) }] } }),
      [`PUT ${ORIGIN}/api/trusted-hosts/c1`]: () => { trusted = ["c1"]; return { body: { ok: true } }; },
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"] }] } },
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [host, theirs] } },
      [`GET ${ORIGIN}/api/served-hosts`]: () => ({ body: { hosts: served.map(connectorId => ({ connectorId })), ...(served.length ? {} : { browserOnly: [{ connectorId: "c2" }] }) } }),
      [`PUT ${ORIGIN}/api/served-hosts/c2`]: () => { served = ["c2"]; return { body: { ok: true } }; },
    });
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(dialog.title ?? ""); return null; });
    await openTab(app, "profile", "accounts");
    await app.waitFor("id:token-host-c1");
    await app.waitFor("text:Trusted only from a browser, which your hosts no longer count: confirm it here, and it keeps the same tokens and model keys as the other hosts you trust");
    await app.waitFor("id:token-hosts-browser-only");
    expect(app.texts().join(" ")).toContain("if it ran that version, it may have forgotten the tokens and model keys your other hosts gave it, and withdrawn the ones you had lent to workspaces");
    expect(app.shows("id:token-host-toggle-c1")).toBe(false);
    await app.press("id:token-hosts-browser-only-docs");
    await app.waitUntil(() => app.openedUrls().includes("https://github.com/OpenCara/pikibun/blob/main/docs/hosts.md#hosts-trusted-only-from-a-browser"));
    await app.press("id:token-host-confirm-c1");
    await app.waitUntil(() => app.requests().some(item => item.method === "PUT" && item.url === `${ORIGIN}/api/trusted-hosts/c1`));
    await app.waitFor("text:ada-mac is trusted. Trust another of your hosts too: trusted hosts pass your tokens to each other.");
    await app.waitFor("text:Trusted: keeps the same tokens and model keys as the other hosts you trust");
    await app.waitUntil(() => !app.shows("id:token-hosts-browser-only"));
    expect(app.shows("id:token-host-confirm-c1")).toBe(false);

    await app.press("id:open-machines");
    await app.waitFor("id:hosts-shared");
    await app.waitFor("id:hosts-shared-browser-only");
    await app.press("id:host-row-c2");
    await app.waitFor("text:Trusted only from a browser, which your hosts no longer count: confirm it here, and your sessions here push and write with your account");
    expect(app.shows("id:host-trust-toggle-c2")).toBe(false);
    await app.press("id:host-trust-confirm-c2");
    await app.waitUntil(() => app.requests().some(item => item.method === "PUT" && item.url === `${ORIGIN}/api/served-hosts/c2`));
    await app.waitFor("text:Your sessions on grace-box now push and write with your account.");
    await app.waitFor("text:Your sessions here push and write with your account");
    expect(app.enabled("id:host-trust-toggle-c2")).toBe(true);
    expect(asked).toEqual([]);
  });

  test("a host's Access tab says it is trusted only from a browser, and the app confirms it there", async () => {
    let trusted: string[] = [];
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"] }] } },
      [`GET ${ORIGIN}/api/trusted-hosts`]: () => ({ body: { hosts: trusted.map(connectorId => ({ connectorId, trustedAt: "" })), ...(trusted.length ? {} : { browserOnly: [{ connectorId: "c1" }] }) } }),
      [`PUT ${ORIGIN}/api/trusted-hosts/c1`]: () => { trusted = ["c1"]; return { body: { ok: true } }; },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "access");
    await app.waitFor("text:Trusted only from a browser, which your hosts no longer count: confirm it here, and it keeps the same tokens and model keys as the other hosts you trust");
    await app.waitFor("id:host-token-trust-browser-only");
    await app.press("id:host-token-trust-confirm");
    await app.waitUntil(() => app.requests().some(item => item.method === "PUT" && item.url === `${ORIGIN}/api/trusted-hosts/c1`));
    await app.waitFor("text:Trusted: keeps the same tokens and model keys as the other hosts you trust");
    await app.waitFor("id:host-token-trust-toggle");
    expect(app.shows("id:host-token-trust-browser-only")).toBe(false);
  });

  test("in a browser, a host trusted only from a browser says to confirm it from the app or one of your hosts, and Accounts lists your hosts without asking them for what a browser isn't given", async () => {
    const theirs = { ...host, id: "c2", ownerId: "u2", ownerName: "grace", name: "grace-box" };
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/devices`]: { body: { devices: [{ id: "d1", name: "This browser", kind: "browser", you: true, reached: true, removable: true },
        { id: "c1", name: "ada-mac", kind: "host", you: false, reached: true, removable: false }, { id: "c3", name: "build-vm", kind: "host", you: false, reached: false, removable: false }],
        enrolled: true, enrols: false, recovery: true, leaving: [] } },
      [`GET ${ORIGIN}/api/trusted-hosts`]: { body: { hosts: [{ connectorId: "c3", trustedAt: "" }], browserOnly: [{ connectorId: "c1" }] } },
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"] }] } },
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [host, theirs] } },
      [`GET ${ORIGIN}/api/served-hosts`]: { body: { hosts: [], browserOnly: [{ connectorId: "c2" }] } },
    }, { host: { params: { browser: true } } });
    await openTab(app, "profile", "accounts");
    await app.waitFor("id:accounts-not-in-browser");
    await app.waitFor("text:Your Git accounts, model keys, document accounts and MCP servers aren't shown in a browser: your hosts answer that only to the Pikibun app and to each other. Use the app, or pikibun mesh on a host.");
    await app.waitFor("id:token-host-c1");
    await app.waitFor("text:Trusted only from a browser, which your hosts no longer count: confirm it from the app or one of your hosts, and it keeps the same tokens and model keys as the other hosts you trust");
    await app.waitFor("text:Trusted: keeps the same tokens and model keys as the other hosts you trust · not reached now · set from the app or one of your hosts, not a browser");
    expect(app.shows("id:token-host-d1")).toBe(false);
    expect(app.enabled("id:token-host-toggle-c1")).toBe(false);
    expect(app.shows("id:token-host-confirm-c1")).toBe(false);
    await app.waitFor("id:token-hosts-browser-only");
    await app.press("id:accounts-not-in-browser-app");
    await app.waitUntil(() => app.openedUrls().includes("https://github.com/OpenCara/pikibun/releases/latest"));
    const asked = (path: string) => app.requests().some(item => item.url.startsWith(`${ORIGIN}${path}`));
    expect(["/api/git/accounts", "/api/me/model-keys", "/api/source-accounts", "/api/mcp-connections"].filter(asked)).toEqual([]);

    await app.press("id:open-machines");
    await app.waitFor("id:hosts-shared-browser-only");
    await app.press("id:host-row-c2");
    await app.waitFor("text:Trusted only from a browser, which your hosts no longer count: confirm it from the app or one of your hosts, and your sessions here push and write with your account");
    expect(app.enabled("id:host-trust-toggle-c2")).toBe(false);
    expect(app.shows("id:host-trust-confirm-c2")).toBe(false);
    expect(app.requests().some(item => item.method === "PUT" || item.method === "DELETE")).toBe(false);
  });

  test("in a browser, what a browser's key isn't answered is shown disabled or left out, with why and where to get the app, and isn't asked of the hosts", async () => {
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], config: defaultHostConfig, disabledModels: [] }] } },
    }, { host: { params: { browser: true } } });
    await openTab(app, "profile", "sessions");
    await app.waitFor("id:library-not-in-browser");
    await app.waitFor("text:Your library isn't shown in a browser: your hosts answer that only to the Pikibun app and to each other. Use the app, or pikibun mesh on a host.");
    await app.waitFor("id:templates-not-in-browser");
    expect(app.enabled("id:library-add")).toBe(false);
    expect(app.enabled("id:template-add")).toBe(false);
    expect(app.shows("id:library-empty")).toBe(false);
    expect(app.shows("id:templates-empty")).toBe(false);
    await app.press("id:library-not-in-browser-app");
    await app.waitUntil(() => app.openedUrls().includes("https://github.com/OpenCara/pikibun/releases/latest"));

    await openTab(app, "profile", "devices");
    await app.waitFor("text:A backup isn't kept in your account from a browser: your hosts answer that only to the Pikibun app and to each other. Use the app, or pikibun mesh on a host.");

    await app.press("id:open-machines");
    await app.press("id:host-row-c1");
    await openTab(app, "host", "models");
    await app.waitFor("id:host-models-not-in-browser");
    expect(app.enabled("label:Enabled")).toBe(false);
    await openTab(app, "host", "setup");
    await app.waitFor("id:host-configuration-not-in-browser");
    await app.waitFor("text:A host's configuration isn't changed from a browser: your hosts answer that only to the Pikibun app and to each other. Use the app, or pikibun mesh on a host.");
    expect(app.enabled("id:host-command-time-limit")).toBe(false);
    await app.waitFor("id:host-extensions-not-in-browser");
    const asked = (path: string) => app.requests().some(item => item.url.startsWith(`${ORIGIN}${path}`));
    expect(["/api/me/library", "/api/me/templates", "/api/me/backup/account", "/api/connectors/c1/former-sessions", "/api/connectors/c1/agent-activity"].filter(asked)).toEqual([]);
    expect(app.requests().some(item => item.method !== "GET")).toBe(false);
  });

  test("the palette finds a setting by its name, on the person's pages or on each workspace's tabs, and opens where it is", async () => {
    const app = await openSettings("appearance");
    await app.waitFor("id:appearance-scheme");
    await find(app, "recovery code");
    await app.waitFor("id:palette-setting-you-devices-recovery-code");
    expect(app.texts()).toContain("You · Devices");
    await app.press("id:palette-setting-you-devices-recovery-code");
    await app.waitFor("id:you-tab-devices");
    await app.waitFor("id:recovery");
    await find(app, "tool groups");
    await app.waitFor("id:palette-setting-workspace-w1-tool-groups");
    expect(app.texts()).toContain("Analytical Engine · Who can use what");
    await app.submit("id:palette-input");
    await app.waitFor("id:workspace-tab-access");
    await app.waitFor("id:workspace-tool-groups");
    await find(app, "analytical members");
    await app.waitFor("id:palette-setting-workspace-w1-members");
    expect(app.shows("id:palette-setting-workspace-w1")).toBe(false);
    await app.clear("id:palette-input");
    await app.type("id:palette-input", "analytical");
    await app.waitFor("id:palette-setting-workspace-w1");
    expect(app.shows("id:palette-setting-workspace-w1-members")).toBe(false);
    await app.clear("id:palette-input");
    await app.type("id:palette-input", "no such thing");
    await app.waitFor("text:No command, setting or session matches");
  });

  test("Advanced settings keep a tab's uncommon settings folded and unloaded until opened, naming what they hold", async () => {
    const app = await openSettings("workspaces");
    await openWorkspacePage(app, "settings");
    await app.waitFor("id:workspace-settings-advanced-toggle");
    expect(app.texts()).toContain("Presets · Attachments · Prompt cache · Build caches · Archived sessions · Data export");
    expect(app.shows("id:workspace-cache-warming")).toBe(false);
    expect(app.requests().some(item => item.url.endsWith("/api/workspaces/w1/cache-warming"))).toBe(false);
    await app.press("id:workspace-settings-advanced-toggle");
    await app.waitFor("id:workspace-cache-warming");
    await app.waitFor("id:workspace-packing");
    await app.waitUntil(() => app.requests().some(item => item.url.endsWith("/api/workspaces/w1/cache-warming")));
    await app.press("id:workspace-settings-advanced-toggle");
    await app.waitUntil(() => !app.shows("id:workspace-cache-warming"));
    expect(app.shows("id:workspace-room")).toBe(true);
  });

  test("the palette opens Advanced settings where the setting found is folded, and none on a page that folds nothing away", async () => {
    const app = await openSettings("appearance");
    await find(app, "prompt cache analytical");
    await app.press("id:palette-setting-workspace-w1-prompt-cache");
    await app.waitFor("id:workspace-cache-warming");
    await find(app, "relays analytical");
    await app.press("id:palette-setting-workspace-w1-relays");
    await app.waitFor("id:workspace-tab-network");
    await app.waitFor("id:workspace-relays");
    await showWorkspacePage(app, "settings");
    await app.waitFor("id:workspace-settings-advanced-toggle");
    expect(app.shows("id:workspace-cache-warming")).toBe(false);
    await find(app, "hosts' defaults");
    await app.press("id:palette-setting-machines-defaults-your-hosts-defaults");
    await app.waitFor("id:profile-host-defaults");
    await find(app, "person");
    await app.press("id:palette-setting-you-profile-person");
    await app.waitFor("id:profile-person");
  });

  test("a workspace has a page of its own, on the tab it was left at, and the person's own pages list none", async () => {
    const second = { id: "w2", name: "Difference Engine", ownerId: "u1", role: "owner" };
    const app = await openSettings("workspaces", { [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [workspace, second] } }, [`GET ${ORIGIN}/api/workspaces/w2/room`]: { body: { home: null, posts: true, manages: true, choices: [] } } });
    await openWorkspacePage(app, "memory");
    await app.press("id:place-w2");
    await app.waitFor("text:Difference Engine has no room yet");
    await app.press("id:place-w1");
    await app.waitFor("id:workspace-tab-memory");
    await app.press("id:open-you");
    await app.waitFor("id:you-page");
    expect(app.shows("id:workspace-page")).toBe(false);
  });

  test("on a phone, the palette finds settings too, and the result opens its page", async () => {
    const app = await open("../TestApp.tsx", { network: server(), storage: signedIn });
    await find(app, "dark");
    await app.press("id:palette-setting-you-preferences-dark-mode");
    await app.waitFor("id:appearance-scheme");
  });

  test("Notifications saves what to be told about", async () => {
    const app = await openSettings("notifications");
    await app.waitFor("id:notify-finished");
    await app.press("id:notify-finished");
    await app.waitUntil(() => Boolean(bodyOf(app, "PUT", `${ORIGIN}/api/notifications/preferences`)));
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/notifications/preferences`)).toEqual({ finished: true });
  });

  test("Hosts lists the hosts, opens one's page, goes back, and says how a host becomes one of a person's devices", async () => {
    const app = await openSettings("hosts");
    await app.waitFor("id:host-row-c1");
    await app.press("id:host-row-c1");
    await app.waitFor("id:host-detail");
    expect(app.texts()).toContain("ada-mac");
    const tabs: Record<string, string[]> = {
      overview: ["host-danger", "host-overview-advanced"],
      models: ["host-models"],
      access: ["host-sharing", "host-access-advanced"],
      setup: ["host-configuration", "host-extensions"],
    };
    const advanced: Record<string, string[]> = { overview: ["host-details"], access: ["host-admins"] };
    const everyPart = Object.values(tabs).flat();
    for (const [tab, parts] of Object.entries(tabs)) {
      await openTab(app, "host", tab);
      for (const part of parts) await app.waitFor(`id:${part}`);
      for (const part of everyPart.filter(item => !parts.includes(item))) expect(app.shows(`id:${part}`)).toBe(false);
      for (const part of advanced[tab] ?? []) expect(app.shows(`id:${part}`)).toBe(false);
      if (!advanced[tab]) continue;
      await openAdvanced(app, `host-${tab}-advanced`);
      for (const part of advanced[tab]) await app.waitFor(`id:${part}`);
    }
    await app.press("id:hosts-back");
    await app.waitFor("id:host-row-c1");
    await app.press("id:pair-host");
    await app.waitFor("id:pair-host-sheet");
    await app.waitFor("id:pair-command");
    expect(app.texts().some(text => text.includes("It becomes yours by a code one of your devices shows, or, on this device's network, by its token"))).toBe(true);
    expect(app.requests().some(item => item.url.endsWith("/api/connectors/pairings"))).toBe(false);
  });

  test("Hosts lists the hosts on this device's networks, and adds another identity's to yours with its token", async () => {
    const mine = { device: "m".repeat(43), name: "ada-mac", address: { device: "m".repeat(43) }, token: true, at: "192.168.1.10:47474", whose: "yours" };
    const friend = { device: "f".repeat(43), name: "Bob's box", address: { device: "f".repeat(43) }, token: true, at: "192.168.1.11:47474", whose: "member", person: "b".repeat(43), personName: "Bob" };
    const spare = { device: "s".repeat(43), name: "Spare", address: { device: "s".repeat(43), direct: ["10.147.17.5:4000"] }, token: true, at: "10.147.17.5:47474", whose: "other" };
    const token = "abcde-fghjk-mnpqr-stvwx-yz012";
    const app = await openSettings("hosts", {
      [`POST ${ORIGIN}/api/stand-in/nearby`]: { body: [mine, friend, spare] },
      [`POST ${ORIGIN}/api/stand-in/add-host`]: { body: {} },
    });
    await app.waitFor("id:hosts-nearby");
    await app.press("id:nearby-look");
    await app.waitFor(`id:nearby-host-${spare.device}`);
    expect(app.texts().some(text => text.startsWith("LAN · At 192.168.1.10:47474"))).toBe(true);
    expect(app.texts()).toContain("Yours");
    expect(app.texts()).toContain("Bob's");
    expect(app.shows(`id:nearby-connect-${mine.device}`)).toBe(false);
    expect(app.shows(`id:nearby-connect-${friend.device}`)).toBe(false);
    await app.press(`id:nearby-connect-${spare.device}`);
    await app.waitFor("id:nearby-token");
    expect(app.texts().some(text => text.includes("run pikibun mesh join with it on Spare"))).toBe(true);
    await app.type("id:nearby-token", token);
    await app.press("id:nearby-token-connect");
    await app.waitFor("id:nearby-connected");
    expect(app.texts()).toContain("Spare is one of your hosts now.");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/stand-in/add-host`)).toEqual({ address: spare.address, token });
    expect(app.shows(`id:nearby-connect-${spare.device}`)).toBe(false);
  });

  test("Hosts says which network each connected host is reached on, and whether directly or through a relay", async () => {
    const lan = { ...host, mesh: { state: "listed", creates: true, link: { method: "direct", network: "lan", address: "192.168.1.20:41234", rttMs: 3 } } };
    const relayed = { ...host, id: "c2", name: "far-box", mesh: { state: "listed", creates: true, link: { method: "relay", network: "internet", address: "https://relay.pikibun.com/", rttMs: 84 } } };
    const away = { ...host, id: "c3", name: "away-box", online: false, mesh: { state: "unreachable", creates: false, link: { method: "direct", network: "lan" } } };
    const office = { ...host, id: "c4", name: "office-box", mesh: { state: "listed", creates: true, link: { method: "relay", network: "lan", address: "http://192.168.1.2:3340/" } } };
    const app = await openSettings("hosts", { [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [lan, relayed, away, office] } } });
    await app.waitFor("id:host-row-c3");
    const texts = () => app.texts().join("\n");
    expect(texts()).toContain("LAN · Direct, 3 ms");
    expect(texts()).toContain("Internet · Relay through relay.pikibun.com (Pikibun's, public), 84 ms");
    expect(app.shows("id:public-relay-note")).toBe(false);
    expect(app.texts()).toContain("Offline");
    await app.press("id:host-row-c1");
    await app.waitFor("id:host-network");
    expect(app.texts()).toContain("LAN");
    expect(app.texts()).toContain("Direct, 3 ms");
    expect(texts()).toContain("Straight to the host at 192.168.1.20:41234");
    await app.press("id:hosts-back");
    await app.press("id:host-row-c2");
    await app.waitFor("id:host-connection");
    expect(app.texts()).toContain("Internet");
    expect(texts()).toContain("Through Pikibun's public relay relay.pikibun.com");
    expect(texts()).toContain("Pikibun runs it for everyone, the relay a workspace uses unless its owners and admins choose others");
    expect(texts()).toContain("Over the internet, to the relay and from it to the host");
    await app.press("id:hosts-back");
    await app.press("id:host-row-c4");
    await app.waitFor("id:host-network");
    expect(texts()).toContain("The relay's address is on a local network");
    expect(texts()).not.toContain("Over the internet, to the relay");
    await app.press("id:hosts-back");
    await app.press("id:host-row-c3");
    await app.waitFor("id:host-detail");
    expect(app.shows("id:host-network")).toBe(false);
  });

  test("Hosts names iroh's public relay a host is reached through, and a quiet note points to where relays are chosen", async () => {
    const relayed = { ...host, id: "c2", name: "far-box", mesh: { state: "listed", creates: true, link: { method: "relay", network: "internet", address: "https://euc1-1.relay.n0.iroh.link./", rttMs: 40 } } };
    const office = { ...host, id: "c4", name: "office-box", mesh: { state: "listed", creates: true, link: { method: "relay", network: "internet", address: "https://relay.pikibun.com/", rttMs: 20 } } };
    const app = await openSettings("hosts", { [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [relayed, office] } } });
    await app.waitFor("id:public-relay-note");
    const texts = () => app.texts().join("\n");
    expect(texts()).toContain("Internet · Relay through euc1-1.relay.n0.iroh.link (iroh's, public), 40 ms");
    expect(texts()).toContain("Internet · Relay through relay.pikibun.com (Pikibun's, public), 20 ms");
    expect(texts()).toContain("far-box is reached through iroh's public relays");
    expect(texts()).not.toContain("office-box is reached");
    await app.press("id:host-row-c2");
    await app.waitFor("id:host-connection");
    expect(texts()).toContain("Through iroh's public relay euc1-1.relay.n0.iroh.link");
    expect(texts()).toContain("iroh's makers run it for everyone");
    await app.press("id:hosts-back");
    await app.waitFor("id:public-relay-settings");
    await app.press("id:public-relay-settings");
    await app.waitFor("id:machines-tab-network");
    await app.waitFor("id:relays-host-c2");
    expect(texts()).toContain("iroh's public relay euc1-1.relay.n0.iroh.link");
    expect(texts()).toContain("Pikibun's public relay relay.pikibun.com");
  });

  test("Relays shows what this device uses and which workspaces name it, and offers no choice of its own: a workspace's owners and admins choose", async () => {
    const app = await openRelays({}, { storage: { ...signedIn, "pikibun.relays": JSON.stringify({ iroh: false, named: ["https://relay.example.com/"] }) } });
    await app.waitFor("id:relays-workspaces-none");
    const texts = () => app.texts().join("\n");
    await app.waitUntil(() => texts().includes("None of your workspaces names relays: this device uses relay.pikibun.com, or iroh's public relays where its workspaces removed it or it doesn't answer."));
    expect(texts()).toContain("Workspaces → the workspace → Network → Relays");
    for (const retired of ["id:relays-save", "id:relays-mode-named", "id:relays-default", "id:relays-url"]) expect(app.shows(retired)).toBe(false);
    await app.waitUntil(() => app.storage()["pikibun.relays"] === undefined);
  });

  test("Relays says what this device uses now, iroh's while relay.pikibun.com doesn't answer, and not only what its workspaces name", async () => {
    const app = await openRelays({
      [`GET ${ORIGIN}/api/relays/workspaces`]: { body: { policy: { relays: ["https://relay.pikibun.com/"], conflict: false,
        from: [{ workspace: "w1", name: "Analytical Engine", relays: ["https://relay.pikibun.com/"], chosen: false }] },
        inUse: ["https://aps1-1.relay.n0.iroh.link./", "https://euc1-1.relay.n0.iroh.link./", "https://use1-1.relay.n0.iroh.link./", "https://usw1-1.relay.n0.iroh.link./"] } },
    });
    await app.waitFor("id:relays-workspaces");
    const texts = () => app.texts().join("\n");
    await app.waitUntil(() => texts().includes("iroh's public relays, in place of the relays your workspaces name, which don't answer or this device hasn't taken yet"));
    expect(texts()).toContain("Analytical Engine names relay.pikibun.com: this device uses them once they answer, and others meanwhile.");
    expect(texts()).not.toContain("relay.pikibun.com: this device uses them.");
  });

  test("Relays says when the device's workspaces name the relays it uses", async () => {
    const app = await openRelays({
      [`GET ${ORIGIN}/api/relays/workspaces`]: { body: { policy: { relays: ["https://relay.example.com/", "https://relay.pikibun.com/"], conflict: true,
        from: [{ workspace: "w1", name: "Analytical Engine", relays: ["https://relay.example.com/"] }, { workspace: "w2", name: "Difference Engine", relays: ["https://relay.pikibun.com/"] }] } } },
    });
    await app.waitFor("id:relays-workspaces");
    const texts = () => app.texts().join("\n");
    expect(texts()).toContain("Analytical Engine, Difference Engine name relay.example.com, relay.pikibun.com: this device uses them.");
    expect(texts()).toContain("Those workspaces name different relays");
  });

  test("Relays says which workspaces name no relay beside those that do, and which relays this device can't use", async () => {
    const app = await openRelays({
      [`GET ${ORIGIN}/api/relays/workspaces`]: { body: { policy: { relays: ["https://relay.example.com/"], conflict: false, unnamed: ["Difference Engine"], unusable: ["http://192.168.1.5:3340/"],
        from: [{ workspace: "w1", name: "Analytical Engine", relays: ["https://relay.example.com/", "http://192.168.1.5:3340/"] }] } } },
    });
    await app.waitFor("id:relays-workspaces");
    const texts = () => app.texts().join("\n");
    expect(texts()).toContain("Difference Engine names no relay: its members reach this device through these relays, where those let them through, or directly.");
    expect(texts()).toContain("This device can't use 192.168.1.5:3340.");
  });

  test("Workspaces names relay.pikibun.com by default, and lets an owner replace it, or go back to it, once confirmed, and shows which hosts aren't on them yet", async () => {
    let named: string[] | null = null;
    const puts: (string[] | null)[] = [];
    const view = () => ({ relays: named ?? ["https://relay.pikibun.com/"], chosen: named !== null, manages: true,
      hosts: [{ device: "c1", name: "ada-mac", person: "u1", relay: "https://euc1-1.relay.n0.iroh.link./", follows: false }] });
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/relays`]: () => ({ body: view() }),
      [`PUT ${ORIGIN}/api/workspaces/w1/relays`]: (request: { body?: string | null }) => {
        const asked = JSON.parse(request.body ?? "{}") as { relays: string[] | null };
        named = asked.relays;
        puts.push(asked.relays);
        return { body: view() };
      },
    });
    await openWorkspacePage(app, "network");
    await app.waitFor("id:workspace-relays");
    const texts = () => app.texts().join("\n");
    await app.waitUntil(() => texts().includes("Pikibun's public relay relay.pikibun.com, the default"));
    expect(app.enabled("id:workspace-relays-save")).toBe(false);
    expect(app.shows("id:workspace-relays-clear")).toBe(false);
    await app.type("id:workspace-relays-add", "https://euc1-1.relay.n0.iroh.link");
    await app.waitUntil(() => texts().includes("iroh's public relays, which a workspace doesn't name"));
    expect(app.enabled("id:workspace-relays-add-button")).toBe(false);
    await app.clear("id:workspace-relays-add");
    await app.press("id:workspace-relay-remove-relay.pikibun.com");
    await app.waitUntil(() => app.enabled("id:workspace-relays-save"));
    await app.type("id:workspace-relays-add", "relay.example.com");
    await app.press("id:workspace-relays-add-button");
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(dialog.title ?? ""); return asked.length === 1 ? "Cancel" : dialog.title?.startsWith("Name these relays") ? "Name them" : "Use the default"; });
    await app.press("id:workspace-relays-save");
    await app.waitUntil(() => asked.length === 1);
    expect(puts).toEqual([]);
    await app.press("id:workspace-relays-save");
    await app.waitUntil(() => puts.length === 1);
    expect(asked).toEqual(["Name these relays for Analytical Engine?", "Name these relays for Analytical Engine?"]);
    expect(puts).toEqual([["https://relay.example.com/"]]);
    await app.waitUntil(() => texts().includes("1 host isn't on this workspace's relays yet"));
    expect(texts()).toContain("Not on these relays");
    expect(texts()).toContain("the private relay relay.example.com");
    await app.waitFor("id:workspace-relays-clear");
    await app.press("id:workspace-relays-clear");
    await app.waitUntil(() => puts.length === 2);
    expect(asked.at(-1)).toBe("Use the default relay for Analytical Engine?");
    expect(puts.at(-1)).toBeNull();
    await app.waitUntil(() => texts().includes("Pikibun's public relay relay.pikibun.com, the default"));
  });

  test("Workspaces lets an owner remove relay.pikibun.com and name no relay, once confirmed", async () => {
    let named: string[] | null = null;
    const puts: (string[] | null)[] = [];
    const view = () => ({ relays: named ?? ["https://relay.pikibun.com/"], chosen: named !== null, manages: true, hosts: [] });
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/relays`]: () => ({ body: view() }),
      [`PUT ${ORIGIN}/api/workspaces/w1/relays`]: (request: { body?: string | null }) => {
        named = (JSON.parse(request.body ?? "{}") as { relays: string[] | null }).relays;
        puts.push(named);
        return { body: view() };
      },
    });
    await openWorkspacePage(app, "network");
    await app.waitFor("id:workspace-relays");
    const texts = () => app.texts().join("\n");
    await app.waitUntil(() => texts().includes("relay.pikibun.com, the default"));
    await app.press("id:workspace-relay-remove-relay.pikibun.com");
    await app.waitUntil(() => app.enabled("id:workspace-relays-save"));
    expect(texts()).toContain("Name no relay");
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(dialog.title ?? ""); return "Name none"; });
    await app.press("id:workspace-relays-save");
    await app.waitUntil(() => puts.length === 1);
    expect(asked).toEqual(["Name no relay for Analytical Engine?"]);
    expect(puts).toEqual([[]]);
    await app.waitUntil(() => texts().includes("None named: its members' devices use iroh's public relays"));
  });

  test("Relays in a browser says it uses its page's relays where no workspace names any", async () => {
    const app = await openRelays({}, { host: { params: { browser: true } } });
    await app.waitFor("id:relays-workspaces-none");
    await app.waitUntil(() => app.texts().join("\n").includes("None of your workspaces names relays: this device uses the relays its page names, or relay.pikibun.com."));
  });

  test("a host's owner renames it from its page", async () => {
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner" }] } },
      [`PATCH ${ORIGIN}/api/connectors/c1`]: { body: { connector: { ...host, name: "Studio Mac" } } },
    });
    await app.press("id:host-row-c1");
    await app.waitFor("id:host-rename");
    await app.press("id:host-rename");
    await app.waitFor("id:host-rename-name");
    await app.clear("id:host-rename-name");
    await app.type("id:host-rename-name", " Studio Mac ");
    await app.press("id:host-rename-save");
    await app.waitFor("text:Host renamed");
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1`)).toEqual({ name: "Studio Mac" });
  });

  test("a host's owner describes it on its page", async () => {
    let owners: string | undefined;
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: () => ({ body: { connectors: [{ ...host, role: "owner", mesh: { state: "listed", creates: true, ...(owners ? { descriptions: { w1: { text: owners, from: "owner", owners } } } : {}) } }] } }),
      [`PATCH ${ORIGIN}/api/connectors/c1`]: () => { owners = "Runs the long builds"; return { body: { ok: true } }; },
    });
    await app.press("id:host-row-c1");
    await app.waitFor("id:host-describe");
    await app.press("id:host-describe");
    await app.waitFor("id:host-describe-text");
    await app.type("id:host-describe-text", " Runs the long builds ");
    await app.press("id:host-describe-save");
    await app.waitFor("text:Runs the long builds");
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1`)).toEqual({ description: "Runs the long builds" });
  });

  test("a workspace's owner accepts a host's description or writes the workspace's own, and a member only reads them", async () => {
    const path = `${ORIGIN}/api/workspaces/w1/connectors/c2/description`;
    let said: Record<string, unknown> = { owners: "Has two GPUs", waiting: true };
    const connectors = () => ({ body: { connectors: [{ ...host, id: "c2", ownerId: "u2", ownerName: "grace", name: "grace-box", mesh: { state: "listed", creates: true, descriptions: { w1: said } } }] } });
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: connectors,
      [`PUT ${path}`]: (request: { body?: string }) => {
        const body = JSON.parse(request.body ?? "{}") as { accept?: string; text?: string };
        said = { text: body.accept ?? body.text, from: body.accept ? "owner" : "workspace", owners: "Has two GPUs" };
        return { body: { told: { peers: 1, reached: 1 } } };
      },
    });
    await openWorkspacePage(app, "network");
    await app.waitFor("id:workspace-host-accept-c2");
    await app.waitFor("text:grace · No description");
    await app.press("id:workspace-host-accept-c2");
    await app.waitFor("text:grace · Has two GPUs");
    expect(bodyOf(app, "PUT", path)).toEqual({ accept: "Has two GPUs" });
    expect(app.shows("id:workspace-host-accept-c2")).toBe(false);
    await app.press("id:workspace-host-describe-c2");
    await app.waitFor("id:workspace-host-text");
    await app.clear("id:workspace-host-text");
    await app.type("id:workspace-host-text", "For renders only");
    await app.press("id:workspace-host-save");
    await app.waitFor("text:grace · For renders only");
    await app.waitFor("text:Workspace's own");
    const written = app.requests().filter(item => item.method === "PUT").length;
    await app.press("id:workspace-host-describe-c2");
    await app.waitFor("id:workspace-host-text");
    await app.press("id:workspace-host-save");
    await app.waitUntil(() => !app.shows("id:workspace-host-text"));
    expect(app.requests().filter(item => item.method === "PUT").length).toBe(written);

    said = { owners: "Has two GPUs", waiting: true };
    const member = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, ownerId: "u2", role: "member" }] } },
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: connectors,
    });
    await openWorkspacePage(member, "network");
    await member.waitFor("id:workspace-host-waiting-c2");
    expect(member.shows("id:workspace-host-accept-c2")).toBe(false);
    expect(member.shows("id:workspace-host-describe-c2")).toBe(false);
  });

  test("a workspace's owners and admins see which pikibun each of its hosts runs, which is older than the newest one known, and members don't", async () => {
    const connectors = { body: { connectors: [
      { ...host, id: "c2", ownerId: "u2", ownerName: "grace", name: "grace-box", version: "0.70.0", mesh: { state: "listed", creates: true } },
      { ...host, id: "c3", ownerId: "u3", ownerName: "alan", name: "alan-box", version: "0.75.0", mesh: { state: "listed", creates: true } },
      { ...host, id: "c4", ownerId: "u4", ownerName: "edsger", name: "edsger-box", mesh: { state: "listed", creates: true } },
    ] } };
    const app = await openSettings("workspaces", { [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: connectors });
    await openWorkspacePage(app, "network");
    await app.waitFor("id:workspace-host-version-c2");
    await app.waitFor("text:pikibun 0.70.0, older than 0.75.0");
    await app.waitFor("id:workspace-host-version-c4");
    await app.waitFor("text:pikibun version unknown");

    const member = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, ownerId: "u2", role: "member" }] } },
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: connectors,
    });
    await openWorkspacePage(member, "network");
    await member.waitFor("id:workspace-host-c2");
    expect(member.shows("id:workspace-host-version-c2")).toBe(false);
  });

  test("a host's sharing lists every workspace with a toggle that offers the host to it or, once confirmed, withdraws that, and says where an offer waits for an answer", async () => {
    const second = { id: "w2", name: "Difference Engine", ownerId: "u1", role: "owner" };
    const third = { id: "w3", name: "Loom Room", ownerId: "u2", role: "member" };
    const fourth = { id: "w4", name: "Mill", ownerId: "u2", role: "member" };
    let offers: Record<string, string> = { w4: "disallowed" };
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ id: "w0", name: "Private", ownerId: "u1", role: "owner", personal: true }, workspace, second, third, fourth] } },
      [`GET ${ORIGIN}/api/connectors`]: () => ({ body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w0", "w1"], mesh: { state: "listed", creates: true, offers } }] } }),
      [`PUT ${ORIGIN}/api/connectors/c1/shares/w2`]: { body: { shared: { offered: true, accepted: true } } },
      [`PUT ${ORIGIN}/api/connectors/c1/shares/w3`]: () => { offers = { ...offers, w3: "offered" }; return { body: { shared: { offered: true, accepted: false } } }; },
      [`DELETE ${ORIGIN}/api/connectors/c1/shares/w1`]: { body: { shared: { offered: false, accepted: false } } },
    }, { clock: {} });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "access");
    await app.waitFor("id:host-sharing");
    for (const id of ["w0", "w1", "w2", "w3", "w4"]) await app.waitFor(`id:host-share-${id}`);
    await app.waitFor("text:Shared with 1 of 4");
    expect(app.shows("id:host-share-toggle-w0")).toBe(false);
    await app.waitFor("text:Offered, and disallowed by its owners and admins");

    await app.waitFor("text:Off: your use only");
    await app.press("id:host-share-toggle-w2");
    await app.waitUntil(() => app.requests().some(item => item.method === "PUT" && item.url === `${ORIGIN}/api/connectors/c1/shares/w2`));
    await app.waitFor("text:Shared with Difference Engine. Session permissions are unchanged; personal Pi history is not imported.");
    await app.press("id:host-share-toggle-w3");
    await app.waitFor("text:Offered to Loom Room. Its members start sessions here once one of its owners or admins accepts the offer.");
    await app.waitFor("text:Offered: waiting for one of its owners or admins to accept");

    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(dialog.title ?? ""); return asked.length === 1 ? "Cancel" : "Stop sharing"; });
    await app.press("id:host-share-toggle-w1");
    await app.waitUntil(() => asked.length === 1);
    expect(asked[0]).toBe("Stop sharing with Analytical Engine?");
    expect(app.requests().some(item => item.method === "DELETE")).toBe(false);
    await app.press("id:host-share-toggle-w1");
    await app.waitUntil(() => app.requests().some(item => item.method === "DELETE" && item.url === `${ORIGIN}/api/connectors/c1/shares/w1`));
    await app.waitFor("text:Stopped sharing with Analytical Engine. Your private connection remains available.");
  });

  test("a host's models show their context window and where Pi compacts them, in its Models and in Compaction's Per model", async () => {
    const config = { commandTimeoutSeconds: 30, gpu: false, gitCredentials: false, repositoryCache: "off", hostSessions: false, compaction: {}, builtinExtensions: [], requiredExtensions: [],
      browser: { source: "auto" }, serviceLifetimeSeconds: 3600, tunnel: { source: "auto" }, fakeIpTunnels: false, buildCaches: "off", buildCacheGiB: 20, modelExtensions: [] };
    const sonnet = { ...host.models[0]!, contextWindow: 200_000, compactsAt: 150_848 };
    const local = { provider: "ollama", modelId: "qwen", name: "Qwen", contextWindow: 32_768 };
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, models: [sonnet, local], role: "owner", connectedWorkspaceIds: ["w1"], config,
        capabilities: { ...host.capabilities, hostConfig: true, compactionConfig: true } }] } },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "models");
    await app.waitFor("text:anthropic / claude-sonnet · 200K-token window · compacts at about 151K");
    expect(app.shows("text:ollama / qwen · 32.8K-token window · compaction off")).toBe(true);
    await openTab(app, "host", "setup");
    expect(app.shows("id:host-compaction")).toBe(false);
    await openAdvanced(app, "host-setup-advanced");
    await app.waitFor("text:Per model");
    await app.press("text:Per model");
    await app.waitFor("text:anthropic / claude-sonnet · 200K-token window · compacts at about 151K");
  });

  test("a host without Chromium offers its owner a chat on it, in their private workspace, that installs one", async () => {
    const config = { commandTimeoutSeconds: 30, gpu: false, gitCredentials: false, repositoryCache: "off", hostSessions: false, compaction: {}, builtinExtensions: [], requiredExtensions: [],
      browser: { source: "auto" }, serviceLifetimeSeconds: 3600, tunnel: { source: "auto" }, fakeIpTunnels: false, buildCaches: "off", buildCacheGiB: 20, commandTimeoutUnlimited: false, modelExtensions: [], cacheWarming: true, extensionFiles: [], ownerForgeAccess: false, previewMiB: 10 };
    const browser = { source: "piki:browser", dev: false, description: "A headless Chromium", modules: [] };
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ id: "w0", name: "Private", ownerId: "u1", role: "owner", personal: true }, workspace] } },
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0", config, capabilities: { ...host.capabilities, extensions: true } }] } },
      [`GET ${ORIGIN}/api/connectors/c1/extensions`]: { body: { role: "owner", automaticTools: false, requests: [], workspaces: [],
        report: { installed: [browser], remoteInstalls: true, browser: { source: "auto", state: "missing" }, tunnel: { source: "auto", state: "ready" } } } },
      [`GET ${ORIGIN}/api/workspaces/w0/models`]: { body: { models: [{ id: "m0", workspaceId: "w0", name: "Claude Sonnet", connectorId: "c1", provider: "anthropic", modelId: "claude-sonnet" }] } },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await app.waitFor("text:piki:browser");
    await app.press("text:piki:browser");
    await app.waitFor("id:install-chat-browser");
    await app.press("id:install-chat-browser");
    await app.waitUntil(() => Boolean(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s3/submit`)));
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions`)).toEqual({ workspaceId: "w0", modelId: "m0", title: "Install chromium on ada-mac" });
    expect(bodyOf(app, "POST", `${ORIGIN}/api/sessions/s3/submit`).content).toContain("the browser tool's chromium");
    await app.waitFor("text:Add a dark mode");
  });

  test("a host of the mesh lists its extensions and what its workspaces lack, installs one at once, and shows the settings its connector fixes read-only", async () => {
    const config = { commandTimeoutSeconds: 30, gpu: false, gitCredentials: false, repositoryCache: "off", hostSessions: false, compaction: {}, builtinExtensions: [], requiredExtensions: [],
      browser: { source: "auto" }, serviceLifetimeSeconds: 3600, tunnel: { source: "auto" }, fakeIpTunnels: false, buildCaches: "off", buildCacheGiB: 20, modelExtensions: [] };
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0", config, capabilities: { ...host.capabilities, extensions: true } }] } },
      [`GET ${ORIGIN}/api/connectors/c1/extensions`]: { body: { role: "owner", automaticTools: false, requests: [], fixed: true, autoCache: true, workspaces: [{ id: "w1", name: "Analytical Engine", shared: true, extensions: [
        { source: "npm:pi-team@1.0.0", availability: { status: "missing" } }, { source: "npm:pi-web-access@0.46.0", availability: { status: "auto-cache" } }] }],
        report: { installed: [], remoteInstalls: true, autoCache: true } } },
      [`POST ${ORIGIN}/api/connectors/c1/extensions/requests`]: { body: { done: true } },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await app.waitFor("text:npm:pi-team@1.0.0");
    expect(app.shows("text:Fetched on first use")).toBe(true);
    expect(app.shows("id:host-auto-cache")).toBe(false);
    expect(app.texts().some(item => item.includes("Set by this host's connector"))).toBe(true);
    expect(app.texts().some(item => item.startsWith("Where an extension runs in the session's sandbox, its tools run for anyone who may send the session messages"))).toBe(true);
    expect(app.texts().some(item => item.includes("tools") && item.includes("pikibun connect's flags"))).toBe(false);
    await app.press("text:Install");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/connectors/c1/extensions/requests`) !== undefined);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/connectors/c1/extensions/requests`)).toEqual({ action: "install", source: "npm:pi-team@1.0.0" });
    await app.waitFor("text:Installed: sessions on this host run it from their next message.");
  });

  test("a host's owner marks an installed extension as providing models once they confirm what it runs as, and unmarks one the host lacks", async () => {
    const config = { commandTimeoutSeconds: 30, gpu: false, gitCredentials: false, repositoryCache: "off", hostSessions: false, compaction: {}, builtinExtensions: [], requiredExtensions: [],
      browser: { source: "auto" }, serviceLifetimeSeconds: 3600, tunnel: { source: "auto" }, fakeIpTunnels: false, buildCaches: "off", buildCacheGiB: 20, modelExtensions: ["npm:pi-gone@1.0.0"] };
    const installed = { source: "npm:pi-provider@1.0.0", dev: false, description: "Models from a proxy",
      modules: [{ path: "index.ts", tools: [], events: [], flags: [], noops: [], ignored: ["provider proxy"] }] };
    const routes = (role: "owner" | "admin", capabilities: Record<string, unknown>) => ({
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role, connectedWorkspaceIds: ["w1"], version: "0.40.0", config, capabilities: { ...host.capabilities, extensions: true, ...capabilities } }] } },
      [`GET ${ORIGIN}/api/connectors/c1/extensions`]: { body: { role, automaticTools: false, requests: [], workspaces: [], report: { installed: [installed], remoteInstalls: true } } },
      [`PATCH ${ORIGIN}/api/connectors/c1/config`]: { body: { config } },
    });
    const patched = (app: Parameters<typeof bodyOf>[0]) => app.requests().filter(item => item.method === "PATCH" && item.url === `${ORIGIN}/api/connectors/c1/config`).map(item => JSON.parse(item.body ?? "{}"));
    const app = await openSettings("hosts", routes("owner", { extensionModels: true }));
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await app.waitFor("text:npm:pi-provider@1.0.0");
    await app.waitFor("text:npm:pi-gone@1.0.0");
    expect(app.texts().join(" ")).toContain("Marked to provide models, but not installed here at that version");
    await app.press("text:npm:pi-provider@1.0.0");
    await app.waitFor("id:provide-models-npm:pi-provider@1.0.0");
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(`${dialog.title}: ${dialog.message}`); return "Cancel"; });
    await app.press("id:provide-models-npm:pi-provider@1.0.0");
    await app.waitUntil(() => asked.length === 1);
    expect(asked[0]).toContain("Let npm:pi-provider@1.0.0 provide models?");
    expect(asked[0]).toContain("as your OS user and outside any sandbox");
    expect(patched(app)).toEqual([]);
    app.onDialog(dialog => (dialog.title === "Let npm:pi-provider@1.0.0 provide models?" ? "Provide models" : null));
    await app.press("id:provide-models-npm:pi-provider@1.0.0");
    await app.waitUntil(() => patched(app).length === 1);
    expect(patched(app)).toEqual([{ modelExtensions: ["npm:pi-gone@1.0.0", "npm:pi-provider@1.0.0"] }]);
    await app.press("text:Unmark");
    await app.waitUntil(() => patched(app).length === 2);
    expect(patched(app)[1]).toEqual({ modelExtensions: [] });

    const refusing = await openSettings("hosts", routes("owner", {}));
    await refusing.press("id:host-row-c1");
    await openTab(refusing, "host", "setup");
    await refusing.waitFor("text:npm:pi-provider@1.0.0");
    await refusing.press("text:npm:pi-provider@1.0.0");
    await refusing.waitFor("text:Provide models (not with this host's connector)");
    await expect(refusing.press("id:provide-models-npm:pi-provider@1.0.0")).rejects.toThrow(/is disabled/);
    expect(patched(refusing)).toEqual([]);

    const admin = await openSettings("hosts", routes("admin", { extensionModels: true }));
    await admin.press("id:host-row-c1");
    await openTab(admin, "host", "setup");
    await admin.waitFor("text:npm:pi-provider@1.0.0");
    await admin.press("text:npm:pi-provider@1.0.0");
    await admin.waitFor("text:Not supported: provider proxy");
    expect(admin.shows("id:provide-models-npm:pi-provider@1.0.0")).toBe(false);
    expect(admin.shows("text:Unmark")).toBe(false);
  });

  test("a host's owner shares a host file with an extension, prefilled for pi-web-access, once they confirm who reads it, and stops sharing it", async () => {
    const config = { commandTimeoutSeconds: 30, gpu: false, gitCredentials: false, repositoryCache: "off", hostSessions: false, compaction: {}, builtinExtensions: [], requiredExtensions: [],
      browser: { source: "auto" }, serviceLifetimeSeconds: 3600, tunnel: { source: "auto" }, fakeIpTunnels: false, buildCaches: "off", buildCacheGiB: 20, modelExtensions: [], cacheWarming: true,
      extensionFiles: [{ extension: "npm:other", path: "~/other.json", target: "other.json" }] };
    const installed = { source: "npm:pi-web-access@0.46.0", dev: false, description: "Web search", modules: [] };
    const routes = (role: "owner" | "admin", scoped = false) => ({
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role, connectedWorkspaceIds: ["w1"], version: "0.40.0", config,
        capabilities: { ...host.capabilities, extensions: true, ...(scoped ? { extensionFileWorkspaces: true } : {}) } }] } },
      [`GET ${ORIGIN}/api/connectors/c1/extensions`]: { body: { role, automaticTools: false, requests: [], workspaces: [{ id: "w1", name: "Analytical Engine", shared: true, extensions: [] }],
        report: { installed: [installed], remoteInstalls: true } } },
      [`PATCH ${ORIGIN}/api/connectors/c1/config`]: { body: { config } },
    });
    const patched = (app: Parameters<typeof bodyOf>[0]) => app.requests().filter(item => item.method === "PATCH" && item.url === `${ORIGIN}/api/connectors/c1/config`).map(item => JSON.parse(item.body ?? "{}"));
    const app = await openSettings("hosts", routes("owner"));
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await app.waitFor("id:host-extension-files");
    await app.waitFor("text:~/other.json");
    expect(app.texts().some(item => item.includes("in every sandboxed session on this host, in every workspace, until its connector is updated"))).toBe(true);
    await app.press("id:share-extension-file");
    await app.waitFor("id:extension-file-target");
    expect(app.shows("id:extension-file-workspace-w1")).toBe(false);
    expect(app.texts().some(item => item.startsWith("This host's connector predates choosing who gets the file"))).toBe(true);
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(`${dialog.title}: ${dialog.message}`); return dialog.title?.startsWith("Share ") ? "Share" : null; });
    await app.press("text:Share");
    await app.waitUntil(() => patched(app).length === 1);
    expect(asked[0]).toContain("Share ~/.pi/agent/web-search.json with npm:pi-web-access?");
    expect(asked[0]).toContain("The agent's own commands can't");
    expect(patched(app)).toEqual([{ extensionFiles: [config.extensionFiles[0], { extension: "npm:pi-web-access", path: "~/.pi/agent/web-search.json", target: ".config/pi/web-search.json" }] }]);
    await app.press("text:Stop sharing");
    await app.waitUntil(() => patched(app).length === 2);
    expect(patched(app)[1]).toEqual({ extensionFiles: [] });

    const admin = await openSettings("hosts", routes("admin"));
    await admin.press("id:host-row-c1");
    await openTab(admin, "host", "setup");
    await admin.waitFor("text:npm:pi-web-access@0.46.0");
    expect(admin.shows("id:host-extension-files")).toBe(false);
    expect(admin.shows("text:~/other.json")).toBe(false);
  });

  test("a host's owner keeps a shared file to their own sessions, or names the workspaces whose sessions get it, where the host's connector takes them", async () => {
    const config = { commandTimeoutSeconds: 30, gpu: false, gitCredentials: false, repositoryCache: "off", hostSessions: false, compaction: {}, builtinExtensions: [], requiredExtensions: [],
      browser: { source: "auto" }, serviceLifetimeSeconds: 3600, tunnel: { source: "auto" }, fakeIpTunnels: false, buildCaches: "off", buildCacheGiB: 20, modelExtensions: [], cacheWarming: true,
      extensionFiles: [{ extension: "npm:other", path: "~/other.json", target: "other.json" }, { extension: "npm:team", path: "~/team.json", target: "team.json", workspaces: ["w1"] }] };
    const installed = { source: "npm:pi-web-access@0.46.0", dev: false, description: "Web search", modules: [] };
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0", config,
        capabilities: { ...host.capabilities, extensions: true, extensionFileWorkspaces: true } }] } },
      [`GET ${ORIGIN}/api/connectors/c1/extensions`]: { body: { role: "owner", automaticTools: false, requests: [], workspaces: [{ id: "w1", name: "Analytical Engine", shared: true, extensions: [] }],
        report: { installed: [installed], remoteInstalls: true } } },
      [`PATCH ${ORIGIN}/api/connectors/c1/config`]: { body: { config } },
    });
    const patched = () => app.requests().filter(item => item.method === "PATCH" && item.url === `${ORIGIN}/api/connectors/c1/config`).map(item => JSON.parse(item.body ?? "{}"));
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await app.waitFor("text:~/team.json");
    expect(app.texts().some(item => item.endsWith("at ~/other.json in its sandbox, in your own sessions only"))).toBe(true);
    expect(app.texts().some(item => item.endsWith("at ~/team.json in its sandbox, in every session of Analytical Engine, members' included"))).toBe(true);
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(`${dialog.title}: ${dialog.message}`); return dialog.title?.startsWith("Share ") ? "Share" : null; });

    await app.press("id:share-extension-file");
    await app.waitFor("id:extension-file-workspace-w1");
    expect(app.texts()).toContain("None ticked: only your own sessions on this host get it, in any workspace");
    await app.press("text:Share");
    await app.waitUntil(() => patched().length === 1);
    expect(asked[0]).toContain("In your own sandboxed sessions on");
    expect(patched()[0]).toEqual({ extensionFiles: [...config.extensionFiles, { extension: "npm:pi-web-access", path: "~/.pi/agent/web-search.json", target: ".config/pi/web-search.json" }] });

    await app.press("id:share-extension-file");
    await app.waitFor("id:extension-file-workspace-w1");
    await app.press("id:extension-file-workspace-w1");
    await app.waitFor("text:Every sandboxed session of these workspaces gets it, members' included, so their messages use what it holds");
    await app.press("text:Share");
    await app.waitUntil(() => patched().length === 2);
    expect(asked[1]).toContain("of Analytical Engine, members' included");
    expect(patched()[1]).toEqual({ extensionFiles: [...config.extensionFiles,
      { extension: "npm:pi-web-access", path: "~/.pi/agent/web-search.json", target: ".config/pi/web-search.json", workspaces: ["w1"] }] });
  });

  test("a host's browser setup keeps what is being typed while its status refreshes", async () => {
    const app = await open("./harness/tool-setup.tsx", {});
    await app.press("text:This path");
    await app.waitFor("text:Chromium executable");
    await app.type("id:browser-path", "/opt/chromium/chrome");
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(app.shows("text:Chromium executable")).toBe(true);
    expect(app.value("id:browser-path")).toBe("/opt/chromium/chrome");
  });

  test("each page of a workspace has what it says", async () => {
    const app = await openSettings("workspaces");
    const has: [WorkspacePageId, string[]][] = [
      ["agents", ["workspace-agents", "workspace-agents-advanced"]], ["schedules", ["workspace-schedules"]], ["memory", ["workspace-memory", "workspace-database"]],
      ["sources", ["workspace-sources", "workspace-sources-advanced"]], ["mcp", ["workspace-mcp-servers"]], ["extensions", ["workspace-extensions"]], ["access", ["workspace-github-reach"]],
      ["people", ["workspace-members", "invite-member"]], ["network", ["workspace-mesh-network", "workspace-network"]], ["settings", ["workspace-room", "workspace-settings-advanced"]],
    ];
    await openWorkspacePage(app, "room");
    for (const [page, parts] of has) {
      await showWorkspacePage(app, page);
      for (const part of parts) await app.waitFor(`id:${part}`);
      for (const [other, others] of has) if (other !== page) for (const part of others) expect(app.shows(`id:${part}`)).toBe(false);
    }
  });

  test("a workspace's page leads to its sessions in Work, and starts one in it", async () => {
    const second = { id: "w2", name: "Difference Engine", ownerId: "u1", role: "owner" };
    const app = await openSettings("workspaces", { [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [workspace, second] } } });
    await openWorkspacePage(app, "people", "w2");
    await app.press("id:workspace-sessions");
    await app.waitFor("id:your-turn-none");
    expect(app.shows("id:session-row-s1")).toBe(false);
    await app.press("id:open-work");
    await app.waitFor("id:session-row-s1");
    await app.press("id:place-w2");
    await app.press("id:workspace-sessions");
    await app.waitUntil(() => !app.shows("id:session-row-s1"));
    await app.press("id:open-commands");
    await app.press("id:palette-command-work");
    await app.waitFor("id:session-row-s1");
    await app.press("id:place-w2");
    await app.press("id:workspace-new-session");
    await app.waitFor("id:new-work");
    expect(app.count("text:Difference Engine")).toBe(2);
  });

  test("Workspaces adds a repository by any URL, switching to the account of its host, without listing the account's repositories", async () => {
    const url = "https://gitlab.com/group/project/-/tree/main";
    const lookup = `${ORIGIN}/api/git/accounts/g2/repositories?path=${encodeURIComponent(url)}`;
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/git/accounts`]: { body: { accounts: [
        { id: "github", provider: "github", host: "github.com", organization: "", login: "ada", createdAt: null },
        { id: "g2", provider: "gitlab", host: "gitlab.com", organization: "", login: "ada-gl", createdAt: "2026-01-01T00:00:00.000Z" },
      ] } },
      [`GET ${lookup}`]: { body: { repositories: [{ id: "42", fullName: "group/project", defaultBranch: "main", private: false }], truncated: false } },
      [`POST ${ORIGIN}/api/workspaces/w1/repositories`]: { status: 201, body: { repository: { id: "r2", workspaceId: "w1", provider: "gitlab", host: "gitlab.com",
        repositoryId: "42", fullName: "group/project", ref: "main", private: false, createdAt: "2026-01-01T00:00:00.000Z", forbidDefaultBranchPush: false, lfs: false, readAs: "members" } } },
    });
    await openWorkspacePage(app, "sources");
    await app.waitFor("id:add-repository");
    await app.press("id:add-repository");
    await app.waitFor("id:repository-url");
    await app.type("id:repository-url", url);
    await app.press("text:Look up");
    await app.waitFor("text:group/project");
    expect(app.texts().join(" ")).toContain("Public · default branch main");
    await app.press("text:Bind repository");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/workspaces/w1/repositories`) !== undefined);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/workspaces/w1/repositories`)).toEqual({ provider: "gitlab", host: "gitlab.com", repositoryId: "42", fullName: "group/project" });
    expect(app.requests().some(item => /\/api\/git\/accounts\/[^/]+\/repositories$/.test(item.url))).toBe(false);
  });

  test("Workspaces matches an SSH remote to the account of its server, whose HTTPS host has a port", async () => {
    const remote = "git@git.example.com:octo/tools.git";
    const lookup = `${ORIGIN}/api/git/accounts/ghe/repositories?path=${encodeURIComponent(remote)}`;
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/git/accounts`]: { body: { accounts: [
        { id: "github", provider: "github", host: "github.com", organization: "", login: "ada", createdAt: null },
        { id: "ghe", provider: "github-enterprise", host: "git.example.com:8443", organization: "", login: "ada", createdAt: "2026-01-01T00:00:00.000Z" },
      ] } },
      [`GET ${lookup}`]: { body: { repositories: [{ id: "7", fullName: "octo/tools", defaultBranch: "main", private: true }], truncated: false } },
    });
    await openWorkspacePage(app, "sources");
    await app.waitFor("id:add-repository");
    await app.press("id:add-repository");
    await app.waitFor("id:repository-url");
    await app.type("id:repository-url", remote);
    await app.press("text:Look up");
    await app.waitFor("text:octo/tools");
    expect(app.texts().join(" ")).not.toContain("No connected account reads");
  });

  test("Workspaces lets an admin choose when hosts keep the workspace's prompt caches warm", async () => {
    const app = await openSettings("workspaces", {
      [`PUT ${ORIGIN}/api/workspaces/w1/cache-warming`]: { body: { settings: { mode: "streaming" } } },
    });
    await openWorkspacePage(app, "settings");
    await openAdvanced(app, "workspace-settings-advanced");
    await app.waitFor("id:cache-warming-mode");
    expect(app.texts().join(" ")).toContain("Working and waiting");
    await app.press("id:cache-warming-mode");
    await app.press("text:While working");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/cache-warming`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/cache-warming`)).toEqual({ mode: "streaming" });
  });

  test("Workspaces lets each member turn off their own GitHub reach beyond the workspace's repositories, which starts on", async () => {
    const app = await openSettings("workspaces", {
      [`PUT ${ORIGIN}/api/workspaces/w1/github-reach`]: { body: { settings: { anyRepository: false } } },
    });
    await openWorkspacePage(app, "access");
    await app.waitFor("id:github-reach-any");
    expect(app.texts().join(" ")).toContain("Your own messages in your sessions reach every repository your GitHub account can");
    await app.press("id:github-reach-any");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/github-reach`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/github-reach`)).toEqual({ anyRepository: false });
  });

  test("Workspaces shows a workspace as a network by its ID, with which hosts answer: an owner turns a member's device off in it, and takes requests to join by its link", async () => {
    const app = await openSettings("workspaces", {
      [`PUT ${ORIGIN}/api/workspaces/w1/network/devices/d1`]: { body: { told: { peers: 1, reached: 1 } } },
      [`PUT ${ORIGIN}/api/workspaces/w1/network/requests`]: { body: { told: { peers: 1, reached: 1 } } },
    });
    await openWorkspacePage(app, "network");
    await app.waitFor("id:workspace-mesh-network");
    await app.waitFor("id:network-device-Laptop");
    expect(app.texts().join(" ")).toContain("Network ID");
    await app.waitUntil(() => app.texts().some(text => text.startsWith("Online · Host")));
    expect(app.texts().some(text => text.startsWith("Not reached from here · Host"))).toBe(true);
    await app.press("label:Actions for Laptop");
    await app.press("text:Turn off here");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/network/devices/d1`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/network/devices/d1`)).toEqual({ state: "inactive" });
    await app.press("id:network-requests-toggle");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/network/requests`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/network/requests`)).toEqual({ on: true });
  });

  test("Workspaces says who lists a key that more than one member's log lists, where it has signed, and whose it is taken as", async () => {
    const shared = [{ person: "u1", signed: true }, { person: "u2", signed: false }];
    const tied = [{ person: "u1", signed: false }, { person: "u2", signed: false }];
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/members`]: { body: { members: [{ userId: "u1", githubLogin: "ada", displayName: "Ada", role: "owner" }, { userId: "u2", githubLogin: "eve", displayName: "Eve", role: "admin" }] } },
      [`GET ${ORIGIN}/api/workspaces/w1/network`]: { body: { network: { id: "w1", name: "Analytical Engine", role: "owner", manages: true, members: [], hosts: [], joinRequests: false, pendingOffers: 0, devices: [
        { device: "d1", name: "Laptop", kind: "host", person: "u1", changeable: true, shared, holder: "u1" },
        { device: "d1", name: "Not mine", kind: "host", person: "u2", changeable: false, shared, holder: "u1" },
        { device: "d2", name: "Phone", kind: "app", person: "u1", changeable: false, shared: tied },
      ] } } },
    });
    await openWorkspacePage(app, "network");
    await app.waitFor("id:network-device-Not mine");
    const shown = app.texts().join(" ");
    expect(shown).toContain("Listed by Ada, where the key has signed; Eve, where it hasn't · taken as Ada's");
    expect(shown).toContain("Listed by Ada, where it hasn't; Eve, where it hasn't · taken as nobody's: an owner or admin removes the member who listed a key that isn't theirs");
    expect(app.shows("label:Actions for Laptop")).toBe(true);
    expect(app.shows("label:Actions for Not mine")).toBe(false);
  });

  test("Workspaces shows who asks to join by the start of their ID, with the name they chose marked as not verified", async () => {
    const person = "hal45678abcdefghijklmnopqrstuvwxyz0123456789";
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/network`]: { body: { network: { id: "w1", name: "Analytical Engine", role: "owner", manages: true, members: [], hosts: [], joinRequests: true, pendingOffers: 0, devices: [] } } },
      [`GET ${ORIGIN}/api/workspaces/w1/network/requests`]: { body: { workspace: "w1", asked: 1, answered: 1, requests: [{ person, device: "dev12345xyz", at: "2026-12-01T10:00:00.000Z", name: "Ada Lovelace", hosts: ["c1"] }] } },
    });
    await openWorkspacePage(app, "network");
    await app.press("id:network-requests");
    await app.waitFor(`id:network-request-${person}`);
    const shown = app.texts().join(" ");
    expect(shown).toContain("Ada Lovelace (hal45678)");
    expect(shown).toContain("A name they chose, not verified");
    expect(shown).toContain("from device dev12345");
  });

  test("Hosts lets a member trust a host another member shared with their own account, once they confirm, and take that back", async () => {
    const theirs = { ...host, id: "c2", ownerId: "u2", ownerName: "grace", name: "grace-box", capabilities: { ...host.capabilities, unsandboxed: true } };
    let trusted = false;
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors: [host, theirs] } },
      [`GET ${ORIGIN}/api/served-hosts`]: () => ({ body: { hosts: trusted ? [{ connectorId: "c2", trustedAt: "2026-11-27T10:00:00.000Z" }] : [] } }),
      [`PUT ${ORIGIN}/api/served-hosts/c2`]: () => { trusted = true; return { body: { hosts: [{ connectorId: "c2", trustedAt: "2026-11-27T10:00:00.000Z" }] } }; },
      [`DELETE ${ORIGIN}/api/served-hosts/c2`]: () => { trusted = false; return { body: { hosts: [] } }; },
    });
    await app.waitFor("id:hosts-shared");
    await app.press("id:host-row-c2");
    await app.waitFor("id:host-trust-c2");
    expect(app.shows("id:host-trust-c1")).toBe(false);
    await app.waitFor("text:Off: your account's tokens never reach this host");

    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(`${dialog.title}: ${dialog.message}`); return asked.length === 1 ? "Cancel" : "Trust host"; });
    await app.press("id:host-trust-toggle-c2");
    await app.waitUntil(() => asked.length === 1);
    expect(asked[0]).toContain("Trust grace-box with your account?");
    expect(asked[0]).toContain("grace can read it while it is valid");
    expect(asked[0]).toContain("This host runs without a sandbox.");
    expect(asked[0]).toContain("reach your sessions on the workspace's other hosts, as you");
    expect(app.requests().some(item => item.method === "PUT")).toBe(false);
    await app.press("id:host-trust-toggle-c2");
    await app.waitUntil(() => app.requests().some(item => item.method === "PUT" && item.url === `${ORIGIN}/api/served-hosts/c2`));
    await app.waitFor("text:Your sessions on grace-box now push and write with your account.");
    await app.waitFor("text:Your sessions here push and write with your account");

    await app.press("id:host-trust-toggle-c2");
    await app.waitUntil(() => app.requests().some(item => item.method === "DELETE" && item.url === `${ORIGIN}/api/served-hosts/c2`));
    await app.waitFor("text:grace-box no longer receives your account's tokens.");
    expect(asked.length).toBe(2);
  });

  const lentServer = { id: "o1", connectionId: "0123456789abcdef", name: "Linear", prefix: "linear", origin: "https://mcp.linear.app", memberId: "u2", memberName: "Grace", state: "offered", mine: false, used: false };

  test("Workspaces lists the MCP servers members lend, and an owner accepts one once confirmed, turns it off and on, and disallows it", async () => {
    let state = "offered";
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/mcp-servers`]: () => ({ body: { servers: [{ ...lentServer, state, used: state === "accepted", ...(state === "offered" ? {} : { byName: "Ada" }) }], answers: true } }),
      [`PUT ${ORIGIN}/api/workspaces/w1/offers/o1`]: (request: { body?: string | null }) => { state = JSON.parse(request.body ?? "{}").answer; return { body: { ok: true } }; },
    });
    const answers = () => app.requests().filter(item => item.method === "PUT").map(item => JSON.parse(item.body!).answer);
    const titles: string[] = [];
    let agrees = false;
    app.onDialog(dialog => { titles.push(`${dialog.title} ${dialog.message}`); return agrees ? dialog.title!.split(" ")[0]! : "Cancel"; });
    await openWorkspacePage(app, "mcp");
    await app.waitFor("id:mcp-lent-linear");
    expect(app.texts()).toContain("Linear · linear_");
    expect(app.texts().join(" ")).toContain("mcp.linear.app · lent by Grace\nWaiting for an owner or admin to accept it");
    expect(app.shows("id:mcp-take-back-linear")).toBe(false);
    await app.press("id:mcp-accept-linear");
    await app.waitUntil(() => titles.length === 1);
    expect(titles[0]).toContain("Accept Linear? Every member's sessions here then have its tools and call them with Grace's account on mcp.linear.app");
    expect(answers()).toEqual([]);
    agrees = true;
    await app.press("id:mcp-accept-linear");
    await app.waitFor("text:Accepted. Sessions have Linear's tools from their next message.");
    await app.waitFor("text:On");
    expect(app.texts().join(" ")).toContain("Every member's sessions have its tools and call them with Grace's account");
    await app.press("id:mcp-turn-off-linear");
    await app.waitUntil(() => app.texts().join(" ").includes("Turned off by Ada: no session has its tools"));
    await app.press("text:Turn on");
    await app.waitFor("id:mcp-turn-off-linear");
    await app.press("id:mcp-disallow-linear");
    await app.waitFor("text:Disallowed");
    expect(app.shows("id:mcp-disallow-linear")).toBe(false);
    expect(answers()).toEqual(["accepted", "disabled", "accepted", "disallowed"]);
  });

  test("Workspaces shows a member the MCP servers lent, says when one isn't used, and offers them no answer to give", async () => {
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/mcp-servers`]: { body: { answers: false, servers: [{ ...lentServer, state: "accepted" }, { ...lentServer, id: "o2", name: "Notes", prefix: "notes", state: "disallowed" },
        { ...lentServer, id: "o3", connectionId: "fedcba9876543210", name: "Docs", prefix: "docs", mine: true }] } },
    });
    await openWorkspacePage(app, "mcp");
    await app.waitFor("id:mcp-lent-linear");
    await app.waitFor("text:Not used");
    expect(app.texts().join(" ")).toContain("another server here starts its tools with linear_ too");
    expect(app.shows("id:mcp-lent-notes")).toBe(false);
    for (const button of ["accept", "turn-off", "disallow"]) for (const prefix of ["linear", "docs"]) expect(app.shows(`id:mcp-${button}-${prefix}`)).toBe(false);
    expect(app.shows("id:mcp-take-back-linear")).toBe(false);
    expect(app.shows("id:mcp-take-back-docs")).toBe(true);
  });

  test("a member lends one of their MCP servers from the workspace's Tools once confirmed, which waits for an owner or admin, and takes it back", async () => {
    let lent = false;
    const path = `${ORIGIN}/api/workspaces/w1/mcp-servers/${keptServer.id}`;
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/mcp-connections`]: { body: { connections: [keptServer], hosts: [] } },
      [`GET ${ORIGIN}/api/workspaces/w1/mcp-servers`]: () => ({ body: { servers: lent ? [{ ...lentServer, mine: true }] : [], answers: false } }),
      [`PUT ${path}`]: () => { lent = true; return { body: { lent: { offered: true, accepted: false }, prefix: "linear" } }; },
      [`DELETE ${path}`]: () => { lent = false; return { body: { ok: true } }; },
    });
    await openWorkspacePage(app, "mcp");
    await app.waitFor("text:No remote MCP servers");
    await app.press("id:mcp-lend-mine");
    await app.waitFor(`id:mcp-lend-${keptServer.id}`);
    expect(app.texts()).toContain("Linear · mcp.linear.app");
    expect(app.texts()).toContain("Not lent · kept by Studio Mac");
    const titles: string[] = [];
    app.onDialog(dialog => { titles.push(dialog.title ?? ""); return dialog.title!.startsWith("Lend") ? "Lend" : "Take back"; });
    await app.press(`id:mcp-lend-toggle-${keptServer.id}`);
    await app.waitFor(`text:Linear is offered to ${workspace.name}: an owner or admin accepts it.`);
    await app.press("text:Done");
    await app.waitFor("id:mcp-take-back-linear");
    expect(app.texts().join(" ")).toContain("lent by you");
    await app.press("id:mcp-take-back-linear");
    await app.waitFor("text:No remote MCP servers");
    expect(titles).toEqual([`Lend Linear to ${workspace.name}?`, "Take back Linear?"]);
  });

  test("a member with no MCP server of their own is sent from the workspace's Tools to their own Accounts to add one", async () => {
    const app = await openSettings("workspaces");
    await openWorkspacePage(app, "mcp");
    await app.waitFor("text:No remote MCP servers");
    await app.press("id:mcp-lend-mine");
    await app.waitFor("text:No remote MCP servers of yours");
    await app.press("id:mcp-lend-accounts");
    await app.waitFor("id:you-tab-accounts");
    await app.waitFor("id:own-mcp-servers");
  });

  test("Workspaces adds an MCP server on a host of the person's and lends it, then signs in to it, and keeps one it couldn't lend", async () => {
    const page = "https://linear.app/oauth/authorize?state=s1";
    const redirect = "http://127.0.0.1:50123/callback";
    const connection = `${ORIGIN}/api/mcp-connections/${keptServer.id}`;
    let servers: unknown[] = [{ ...lentServer, id: "o9", name: "Notes", prefix: "notes", state: "accepted", used: true }];
    let kept: Record<string, unknown> = { ...keptServer, error: "it refused the sign-in" };
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/mcp-servers`]: () => ({ body: { servers, answers: true } }),
      [`GET ${ORIGIN}/api/mcp-connections`]: () => ({ body: { connections: [kept], hosts: [] } }),
      [`POST ${ORIGIN}/api/mcp-connections`]: () => ({ body: { connection: kept } }),
      [`PUT ${ORIGIN}/api/workspaces/w1/mcp-servers/${keptServer.id}`]: () => {
        servers = [...servers, { ...lentServer, mine: true, state: "accepted", used: true }];
        return { body: { lent: { offered: true, accepted: true }, prefix: "linear" } };
      },
      [`POST ${connection}/sign-in`]: { body: { url: page, redirect, expiresAt: "2099-01-01T00:10:00.000Z" } },
      [`POST ${connection}/sign-in/finish`]: () => { kept = { ...keptServer, signIn: "oauth" }; return { body: { connection: kept } }; },
    });
    const asked = (method: string) => app.requests().filter(item => item.method === method && item.url.includes("mcp")).length;
    await openWorkspacePage(app, "mcp");
    await app.waitFor("id:mcp-lent-notes");
    await app.press("id:mcp-add-server");
    await app.waitFor("id:mcp-server-sheet");
    await app.type("id:mcp-server-name", "Notes!");
    await app.type("id:mcp-server-url", "https://mcp.linear.app/mcp");
    await app.press("id:mcp-server-save");
    await app.waitFor("text:This workspace has a server whose tools start with notes_ already: give this one another name.");
    expect(asked("POST")).toBe(0);
    await app.clear("id:mcp-server-name");
    await app.type("id:mcp-server-name", "Linear");
    await app.press("id:mcp-server-save");
    await app.waitUntil(() => app.texts().join(" ").includes("Studio Mac keeps Linear, but its tools couldn't be listed, so it isn't lent here: it refused the sign-in."));
    expect(app.shows("id:mcp-server-sheet")).toBe(false);
    expect(asked("PUT")).toBe(0);

    kept = { ...keptServer, signIn: "none", tools: [], discoveredAt: undefined };
    await app.press("id:mcp-add-server");
    await app.waitFor("id:mcp-server-sheet");
    await app.type("id:mcp-server-name", "Linear");
    await app.type("id:mcp-server-url", "https://mcp.linear.app/mcp");
    await app.press("id:mcp-server-save");
    await app.waitFor("id:mcp-sign-in");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/mcp-connections`)).toEqual({ name: "Linear", url: "https://mcp.linear.app/mcp", signIn: { method: "oauth" }, ownSessions: false });
    expect(asked("PUT")).toBe(1);
    expect(app.openedUrls()).toContain(page);
    await app.waitFor("text:Not signed in");
    expect(app.texts().join(" ")).toContain("no session has its tools until you sign in to it");
    await app.press("text:Cancel");
    await app.waitUntil(() => !app.shows("id:mcp-sign-in"));
    await app.press("id:mcp-lent-sign-in-linear");
    await app.waitFor("id:mcp-sign-in");
    await app.type("id:mcp-sign-in-address", `${redirect}?code=abc&state=s1`);
    await app.press("id:mcp-sign-in-finish");
    await app.waitFor("text:Signed in to Linear.");
    expect(app.shows("id:mcp-sign-in")).toBe(false);
    await app.waitUntil(() => !app.shows("text:Not signed in"));
    expect(app.shows("id:mcp-lent-sign-in-linear")).toBe(false);
  });

  test("Workspaces keeps no new MCP server on a host while the workspace has as many as its sessions use", async () => {
    const servers = Array.from({ length: 8 }, (_, index) => ({ ...lentServer, id: `o${index}`, name: `S${index}`, prefix: `s${index}`, state: "accepted", used: true }));
    const app = await openSettings("workspaces", { [`GET ${ORIGIN}/api/workspaces/w1/mcp-servers`]: { body: { servers, answers: true } } });
    await openWorkspacePage(app, "mcp");
    await app.waitFor("id:mcp-lent-s7");
    await app.press("id:mcp-add-server");
    await app.waitFor("id:mcp-server-sheet");
    await app.type("id:mcp-server-name", "Linear");
    await app.type("id:mcp-server-url", "https://mcp.linear.app/mcp");
    await app.press("id:mcp-server-save");
    await app.waitFor("text:This workspace has 8 servers already, the most its sessions use: have one turned off first.");
    expect(app.requests().some(item => item.method === "POST" && item.url.includes("mcp"))).toBe(false);
  });

  test("in a browser, Workspaces lists the MCP servers lent and answers them, and says why it lends none", async () => {
    const app = await openSettings("workspaces", { [`GET ${ORIGIN}/api/workspaces/w1/mcp-servers`]: { body: { servers: [lentServer], answers: true } } }, { host: { params: { browser: true } } });
    await openWorkspacePage(app, "mcp");
    await app.waitFor("id:mcp-accept-linear");
    await app.waitFor("id:mcp-not-in-browser");
    expect(app.enabled("id:mcp-lend-mine")).toBe(false);
    expect(app.enabled("id:mcp-add-server")).toBe(false);
    expect(app.requests().some(item => item.url.startsWith(`${ORIGIN}/api/mcp-connections`))).toBe(false);
  });

  test("Workspaces shows the workspace's memory and the notes agents proposed, and an admin adds one to the memory as they save it", async () => {
    const app = await openSettings("workspaces", {
      [`PUT ${ORIGIN}/api/workspaces/w1/memory`]: { body: { memory: { instructions: "Use pnpm.", memory: "- The login test races the cookie.\n- Retry the login test once before failing it.\n",
        revision: 3, updatedBy: "u1", updatedAt: "2026-11-06T09:00:00.000Z" }, notes: [], pendingNotes: 0, enabled: true, admin: true } },
    });
    await openWorkspacePage(app, "memory");
    await app.waitFor("id:workspace-memory-text");
    expect(app.value("id:workspace-memory-instructions")).toBe("Use pnpm.");
    expect(app.value("id:workspace-memory-text")).toBe("- The login test races the cookie.");
    expect(app.texts().join(" ")).toContain("Retry the login test once before failing it.");
    expect(app.shows("id:workspace-memory-save")).toBe(false);
    await app.press("text:Add to memory");
    await app.waitFor("id:workspace-memory-save");
    expect(app.value("id:workspace-memory-text")).toBe("- The login test races the cookie.\n- Retry the login test once before failing it.\n");
    expect(app.texts().join(" ")).toContain("Save, adding 1 note");
    await app.press("id:workspace-memory-save");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/memory`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/memory`)).toEqual({ revision: 2,
      memory: "- The login test races the cookie.\n- Retry the login test once before failing it.\n", accept: ["n1"] });
  });

  test("Workspaces lets an admin keep the memory in one of the workspace's repositories, with a branch and a folder", async () => {
    const app = await openSettings("workspaces", {
      [`PUT ${ORIGIN}/api/workspaces/w1/memory-store`]: { body: { settings: { repository: "r1", branch: "memory", folder: "docs/agents" } } },
    });
    await openWorkspacePage(app, "memory");
    await app.waitFor("id:workspace-memory-text");
    await app.waitFor("id:workspace-memory-store-choice");
    expect(app.texts().join(" ")).toContain("The workspace's database");
    expect(app.shows("id:workspace-memory-store-save")).toBe(false);
    await app.press("id:workspace-memory-store-choice");
    await app.press("text:OpenCara/pikibun");
    await app.waitFor("id:workspace-memory-store-folder");
    expect(app.value("id:workspace-memory-store-folder")).toBe(".pikibun");
    await app.type("id:workspace-memory-store-branch", "memory");
    await app.clear("id:workspace-memory-store-folder");
    await app.type("id:workspace-memory-store-folder", "../up");
    await app.waitUntil(() => app.texts().some(text => text.includes("A folder is names of letters")));
    expect(app.enabled("id:workspace-memory-store-save")).toBe(false);
    await app.clear("id:workspace-memory-store-folder");
    await app.type("id:workspace-memory-store-folder", "docs/agents");
    await app.waitUntil(() => app.enabled("id:workspace-memory-store-save"));
    await app.press("id:workspace-memory-store-save");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/memory-store`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/memory-store`)).toEqual({ repository: "r1", branch: "memory", folder: "docs/agents" });
  });

  test("Workspaces shows where a repository keeps the memory instead of an editor and notes, and an admin moves it back to the database", async () => {
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/memory`]: { body: { memory: { instructions: "", memory: "", revision: 0, updatedBy: null, updatedAt: null }, notes: [], pendingNotes: 0, enabled: true, admin: true,
        repository: { name: "github.com/OpenCara/pikibun", ref: null, folder: ".pikibun" } } },
      [`GET ${ORIGIN}/api/workspaces/w1/memory-store`]: { body: { settings: { repository: "r1", branch: null, folder: ".pikibun" } } },
      [`PUT ${ORIGIN}/api/workspaces/w1/memory-store`]: { body: { settings: { repository: null, branch: null, folder: ".pikibun" } } },
    });
    await openWorkspacePage(app, "memory");
    await app.waitUntil(() => app.texts().some(text => text.includes("reads .pikibun/instructions.md and .pikibun/memory.md from github.com/OpenCara/pikibun, on its default branch")));
    expect(app.shows("id:workspace-memory-text")).toBe(false);
    expect(app.shows("text:Proposed notes")).toBe(false);
    expect(app.value("id:workspace-memory-store-folder")).toBe(".pikibun");
    await app.press("id:workspace-memory-store-choice");
    await app.press("text:The workspace's database");
    await app.waitFor("id:workspace-memory-store-save");
    expect(app.shows("id:workspace-memory-store-folder")).toBe(false);
    await app.press("id:workspace-memory-store-save");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/memory-store`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/memory-store`)).toEqual({ repository: null });
  });

  test("Workspaces shows each role's tools and creates a tool group with the tools an admin picks", async () => {
    const app = await openSettings("workspaces");
    await openWorkspacePage(app, "access");
    await app.waitFor("id:workspace-tool-groups");
    await app.waitFor("id:workspace-member-tools");
    expect(app.texts().join(" ")).toContain("Members (role)");
    expect(app.texts().join(" ")).toContain("All but: Push to other branches, open pull requests");
    await app.press("id:new-tool-group");
    await app.waitFor("id:tool-group-editor");
    await app.type("id:tool-group-name", "Releasers");
    for (const tool of ["read", "git", "git_push", "github_merge"]) await app.press(`id:tool-${tool}`);
    await app.press("id:tool-group-save");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/workspaces/w1/tool-groups`) !== undefined);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/workspaces/w1/tool-groups`)).toEqual({ name: "Releasers", tools: ["read", "git", "git_push", "github_merge"] });
  });

  test("Agents are added with a fallback and only the tools picked, changed and renamed, and read by members who don't manage them", async () => {
    const key = (letter: string) => letter.repeat(43);
    const opus = { provider: "anthropic", modelId: "claude-opus", name: "Claude Opus", thinkingLevels: ["off", "high"] };
    const sonnet = { provider: "anthropic", modelId: "claude-sonnet", name: "Claude Sonnet", thinkingLevels: ["off", "low"] };
    const connectors = [{ ...host, id: key("a"), models: [opus, sonnet] }, { ...host, id: key("b"), name: "build-box", ownerId: "u2", ownerName: "grace", models: [sonnet], workspaceIds: [] }];
    const reviewer = { name: "reviewer", description: "Reviews pull requests", instructions: "Review only.", tools: ["read", "grep", "tool_of_later"], digest: "d", runs: [{ provider: "anthropic", modelId: "claude-opus", thinkingLevel: "high", host: key("a") }] };
    const network = { [`GET ${ORIGIN}/api/workspaces/w1/connectors`]: { body: { connectors } }, [`GET ${ORIGIN}/api/workspaces/w1/agents`]: { body: { agents: [reviewer], admin: true } },
      [`POST ${ORIGIN}/api/workspaces/w1/agents`]: { body: { agents: [reviewer], admin: true } }, [`PUT ${ORIGIN}/api/workspaces/w1/agents/reviewer`]: { body: { agents: [reviewer], admin: true } } };
    const app = await openSettings("workspaces", network);
    await openWorkspacePage(app, "agents");
    await app.waitFor("id:agent-reviewer");
    await app.waitUntil(() => app.texts().some(item => item.startsWith("Claude Opus, high reasoning, on ada-mac")));
    await app.press("id:new-agent");
    await app.waitFor("id:agent-editor");
    expect(app.enabled("id:agent-save")).toBe(false);
    await app.type("id:agent-name", "Fixer");
    await app.waitUntil(() => app.texts().some(item => item.startsWith("A name is 1 to 32 lowercase letters")));
    await app.clear("id:agent-name");
    await app.type("id:agent-name", "fixer");
    await app.type("id:agent-instructions", "Fix it.");
    const pick = async (id: string, option: string) => { await app.press(`id:${id}`); await app.waitFor(`text:${option}`); await app.press(`text:${option}`); };
    await pick("agent-run-model-0", "Claude Opus");
    await pick("agent-run-level-0", "High");
    await app.press("id:agent-run-add");
    await app.waitFor("id:agent-run-1");
    expect(app.enabled("id:agent-save")).toBe(false);
    await pick("agent-run-model-1", "Claude Sonnet");
    await pick("agent-run-host-1", "build-box");
    await app.press("id:agent-every-tool");
    await app.waitFor("id:agent-tools-note");
    await app.press("id:tool-github_merge");
    await app.press("id:agent-start-reviewer");
    await app.press("id:agent-start-regular");
    await app.waitUntil(() => app.enabled("id:agent-save"));
    await app.press("id:agent-save");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/workspaces/w1/agents`) !== undefined);
    const added = bodyOf(app, "POST", `${ORIGIN}/api/workspaces/w1/agents`);
    expect({ ...added, tools: undefined }).toEqual({ name: "fixer", description: "", instructions: "Fix it.", tools: undefined, starts: ["*", "reviewer"],
      runs: [{ provider: "anthropic", modelId: "claude-opus", thinkingLevel: "high" }, { provider: "anthropic", modelId: "claude-sonnet", host: key("b") }] });
    expect(added.tools.includes("git_push")).toBe(true);
    expect(added.tools.includes("github_merge")).toBe(false);

    await app.waitUntil(() => !app.shows("id:agent-editor"));
    await app.press("id:agent-menu-reviewer");
    await app.waitFor("id:agent-edit-reviewer");
    await app.press("id:agent-edit-reviewer");
    await app.waitFor("id:agent-editor");
    expect(app.value("id:agent-name")).toBe("reviewer");
    await app.press("id:tool-write");
    await app.press("id:agent-save");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/agents/reviewer`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/agents/reviewer`)).toEqual({ description: "Reviews pull requests", instructions: "Review only.", tools: ["read", "grep", "write", "tool_of_later"], runs: reviewer.runs });

    await app.waitUntil(() => !app.shows("id:agent-editor"));
    await app.press("id:agent-menu-reviewer");
    await app.waitFor("id:agent-edit-reviewer");
    await app.press("id:agent-edit-reviewer");
    await app.waitFor("id:agent-editor");
    await app.clear("id:agent-name");
    expect(app.enabled("id:agent-save")).toBe(false);
    await app.type("id:agent-name", "critic");
    await app.press("id:agent-save");
    const changes = () => app.requests().filter(item => item.method === "PUT" && item.url === `${ORIGIN}/api/workspaces/w1/agents/reviewer`);
    await app.waitUntil(() => changes().length === 2);
    expect(JSON.parse(changes()[1]!.body!)).toEqual({ name: "critic", description: "Reviews pull requests", instructions: "Review only.", tools: reviewer.tools, runs: reviewer.runs });
    app.dispose();

    const member = await openSettings("workspaces", { ...network, [`GET ${ORIGIN}/api/workspaces/w1/agents`]: { body: { agents: [reviewer], admin: false } } });
    await openWorkspacePage(member, "agents");
    await member.waitFor("id:agent-reviewer");
    expect(member.shows("id:new-agent")).toBe(false);
    expect(member.shows("id:agent-menu-reviewer")).toBe(false);
  });

  test("Hosts lets the owner share build caches by role once confirmed, with a size limit in GiB", async () => {
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0",
        capabilities: { ...host.capabilities, hostConfig: true, buildCaches: true } }] } },
      [`PATCH ${ORIGIN}/api/connectors/c1/config`]: { body: { ok: true } },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await app.waitFor("id:host-command-time-limit");
    expect(app.shows("id:host-build-caches")).toBe(false);
    await openAdvanced(app, "host-configuration-advanced");
    await app.waitFor("id:host-build-caches");
    expect(app.shows("id:host-build-cache-gib")).toBe(false);
    await app.press("text:By role");
    await app.waitFor("id:host-build-cache-gib");
    await app.clear("id:host-build-cache-gib");
    await app.type("id:host-build-cache-gib", "0");
    await app.waitFor("text:The build caches' size limit is a whole number of GiB from 1 to 10000.");
    await app.clear("id:host-build-cache-gib");
    await app.type("id:host-build-cache-gib", "50");
    await app.waitUntil(() => !app.shows("text:The build caches' size limit is a whole number of GiB from 1 to 10000."));
    await app.press("id:host-configuration-advanced-toggle");
    await app.waitUntil(() => !app.shows("id:host-build-caches"));
    expect(app.shows("id:host-config-save")).toBe(true);
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(dialog.title ?? ""); return "Cancel"; });
    await app.press("id:host-config-save");
    await app.waitUntil(() => asked.length === 1);
    expect(asked).toEqual(["Share build caches between people on this host?"]);
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`)).toBeUndefined();
    app.onDialog(dialog => (dialog.title === "Share build caches between people on this host?" ? "Share caches" : null));
    await app.press("id:host-config-save");
    await app.waitUntil(() => bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`) !== undefined);
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`)).toEqual({ buildCaches: "workspace", buildCacheGiB: 50 });
  });

  test("Hosts list the sessions the previous version left, and their owner brings the chosen ones into a workspace once confirmed", async () => {
    const former = (session: string, title: string, workspace: string, extra: Record<string, unknown> = {}) => ({
      session, title, createdAt: "2026-11-20T10:00:00.000Z", workspace, member: "github:1", model: { provider: "anthropic", modelId: "claude-sonnet" }, outcome: "brings", ...extra,
    });
    const listed = [
      former("f1", "Fix the parser", "old-team-0001"), former("f2", "Draft the release notes", "old-team-0001"),
      former("f3", "Bo's review", "old-team-0001", { member: "github:2", outcome: "stays", reason: "it was another member's on that Pikibun server" }),
      former("f4", "A spike", "old-play-0002"),
    ];
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ id: "w2", name: "Difference Engine", ownerId: "u2", role: "viewer" }, workspace] } },
      [`GET ${ORIGIN}/api/connectors/c1/former-sessions`]: { body: { sessions: listed, more: 0, directory: "/Users/ada/.local/share/pikibun/connector/runner" } },
      [`POST ${ORIGIN}/api/connectors/c1/former-sessions`]: (request: { body?: string | null }) => {
        const asked = JSON.parse(request.body ?? "{}") as { sessionIds: string[] };
        return { body: { workspaceId: "w1", name: "Analytical Engine", sessions: listed.filter(item => asked.sessionIds.includes(item.session)).map(item => ({ ...item, outcome: "brought" })) } };
      },
    });
    await app.press("id:host-row-c1");
    await app.waitFor("id:host-former-f1");
    expect(app.texts().join(" ")).toContain("Stays: it was another member's on that Pikibun server");
    expect(app.texts()).toContain("3 to bring");
    await app.press("id:host-former-from");
    await app.press("text:Workspace old-team (3)");
    await app.waitUntil(() => !app.shows("id:host-former-f4"));
    await app.press("id:host-former-all");
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(dialog.title ?? ""); return dialog.title === "Bring 2 sessions into Analytical Engine?" ? "Bring" : "Cancel"; });
    await app.press("id:host-former-bring");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/connectors/c1/former-sessions`) !== undefined);
    expect(asked).toEqual(["Bring 2 sessions into Analytical Engine?"]);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/connectors/c1/former-sessions`)).toEqual({ workspaceId: "w1", sessionIds: ["f1", "f2"] });
    await app.waitFor("text:Brought 2 sessions into Analytical Engine.");
    app.dispose();

    const none = await openSettings("hosts");
    await none.press("id:host-row-c1");
    await none.waitFor("id:host-danger");
    await none.waitUntil(() => none.requests().some(item => item.url === `${ORIGIN}/api/connectors/c1/former-sessions`));
    await none.waitUntil(() => !none.shows("id:host-former"));
    expect(none.shows("id:host-tab-overview")).toBe(true);
  });

  test("Hosts list what agents did there outside the sandbox or across workspaces, a readable line each, and say when the host's connector is too old to", async () => {
    const at = { first: "2026-11-20T10:00:00.000Z", last: "2026-11-20T10:20:00.000Z" };
    const asking = { fromSession: "s1", fromTitle: "Fix the flaky login test" };
    const activity = [
      { action: "read", person: "u1", personName: "Ada", workspace: "pw", workspaceName: "Personal", session: "s9", sessionTitle: "Notes", fromWorkspace: "w1",
        fromWorkspaceName: "Analytical Engine", ...asking, count: 2, ...at },
      { action: "create", person: "u1", personName: "Ada", workspace: "w1", workspaceName: "Analytical Engine", session: "s4", sessionTitle: "Run the benchmarks", hostEnvironment: "asked",
        ...asking, count: 1, ...at },
      { action: "create", person: "u2", workspace: "w1", workspaceName: "Analytical Engine", session: "s5", hostEnvironment: "unsandboxed", ...asking, count: 1, ...at },
      { action: "list", person: "u1", personName: "Ada", workspace: "pw", workspaceName: "Personal", fromWorkspace: "w1", fromWorkspaceName: "Analytical Engine", count: 3, ...at },
    ];
    const app = await openSettings("hosts", { [`GET ${ORIGIN}/api/connectors/c1/agent-activity`]: { body: { activity } } });
    await app.press("id:host-row-c1");
    await app.waitFor("id:host-agents-entry");
    const texts = app.texts();
    expect(texts).toContain("An agent in Analytical Engine's session \u201cFix the flaky login test\u201d read the session \u201cNotes\u201d of Personal");
    expect(texts).toContain("An agent in Analytical Engine's session \u201cFix the flaky login test\u201d started the session \u201cRun the benchmarks\u201d, directly on this host, outside the sandbox, as it asked (host_environment)");
    expect(texts).toContain("An agent in Analytical Engine's session \u201cFix the flaky login test\u201d started session s5 on this host, which runs every session without a sandbox");
    expect(texts).toContain("An agent in a session of Analytical Engine listed the sessions of Personal");
    expect(texts.some(item => item.startsWith("For Ada \u00b7 twice \u00b7 "))).toBe(true);
    expect(texts.some(item => item.startsWith("For u2 \u00b7 once \u00b7 "))).toBe(true);
    expect(texts).toContain("4 in seven days");
    expect(texts.some(item => item.includes("{"))).toBe(false);
    app.dispose();

    const openWith = async (body: Record<string, unknown>) => {
      const opened = await openSettings("hosts", { [`GET ${ORIGIN}/api/connectors/c1/agent-activity`]: { body } });
      await opened.press("id:host-row-c1");
      await opened.waitFor("id:host-agents-entry");
      return opened;
    };
    const more = await openWith({ activity, total: 340 });
    expect(more.texts()).toContain("340 in seven days");
    expect(more.texts()).toContain("The 4 most recent of 340");
    expect(more.shows("id:host-agents-dropped")).toBe(false);
    more.dispose();
    const dropped = await openWith({ activity, total: 4, dropped: "2026-11-19T10:00:00.000Z" });
    expect(dropped.texts()).toContain("The latest 4");
    expect(dropped.shows("id:host-agents-dropped")).toBe(true);
    expect(dropped.shows("id:host-agents-more")).toBe(false);
    dropped.dispose();
    const cut = await openWith({ activity: Array.from({ length: 200 }, (_, index) => ({ ...activity[3], first: new Date(Date.parse(at.first) - index * 60_000).toISOString() })) });
    expect(cut.texts()).toContain("200 or more in seven days");
    cut.dispose();

    const none = await openSettings("hosts");
    await none.press("id:host-row-c1");
    await none.waitFor("text:Nothing in the last seven days");
    none.dispose();

    const older = await openSettings("hosts", { [`GET ${ORIGIN}/api/connectors/c1/agent-activity`]: { status: 409,
      body: { error: "ada-mac runs a connector that doesn't list what agents did there yet: update it with npx pikibun@latest connect." } } });
    await older.press("id:host-row-c1");
    await older.waitFor("text:ada-mac runs a connector that doesn't list what agents did there yet: update it with npx pikibun@latest connect.");
  });

  test("Hosts say how many sessions were brought before a later batch failed", async () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ session: `f${index}`, title: `Session ${index}`, createdAt: "2026-11-20T10:00:00.000Z", workspace: "old-team-0001",
      member: "github:1", model: { provider: "anthropic", modelId: "claude-sonnet" }, outcome: "brings" }));
    let posts = 0;
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors/c1/former-sessions`]: { body: { sessions: many, more: 0, directory: "/Users/ada/.local/share/pikibun/connector/runner" } },
      [`POST ${ORIGIN}/api/connectors/c1/former-sessions`]: (request: { body?: string | null }) => {
        posts++;
        if (posts > 1) return { status: 504, body: { error: "ada-mac didn't answer in time." } };
        const asked = JSON.parse(request.body ?? "{}") as { sessionIds: string[] };
        return { body: { workspaceId: "w1", name: "Analytical Engine", sessions: many.filter(item => asked.sessionIds.includes(item.session)).map(item => ({ ...item, outcome: "brought" })) } };
      },
    });
    await app.press("id:host-row-c1");
    await app.waitFor("id:host-former-f0");
    await app.press("id:host-former-all");
    app.onDialog(dialog => (dialog.title === "Bring 12 sessions into Analytical Engine?" ? "Bring" : "Cancel"));
    await app.press("id:host-former-bring");
    await app.waitFor("text:ada-mac didn't answer in time. Before that, 10 sessions had been brought into Analytical Engine.");
    expect(posts).toBe(2);
  });

  test("Hosts start with an hour's command time limit, and their owner lifts it with No limit or sets a time again", async () => {
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0",
        capabilities: { ...host.capabilities, hostConfig: true } }] } },
      [`PATCH ${ORIGIN}/api/connectors/c1/config`]: { body: { ok: true } },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await app.waitFor("id:host-command-time-limit");
    expect(app.texts()).toContain("1 hour");
    await app.press("id:host-command-time-limit");
    await app.press("text:No limit");
    await app.press("id:host-config-save");
    await app.waitUntil(() => bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`) !== undefined);
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`)).toEqual({ commandTimeoutUnlimited: true });
  });

  test("a host's settings say which it follows from its owner's profile, and Follow profile drops the ones it keeps of its own", async () => {
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0",
        capabilities: { ...host.capabilities, hostConfig: true }, profileSettings: { follows: ["previewMiB"], overrides: ["commandTimeoutSeconds", "commandTimeoutUnlimited", "cacheWarming"] } }] } },
      [`PATCH ${ORIGIN}/api/connectors/c1/config`]: { body: { ok: true } },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await app.waitFor("id:host-profile-defaults");
    expect(app.texts()).toContain("Follows your profile for the preview size limit. Keeps its own command time limit, prompt cache warming instead of your profile's.");
    await app.press("id:host-profile-follow");
    await app.waitUntil(() => bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`) !== undefined);
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`)).toEqual({ commandTimeoutSeconds: null, commandTimeoutUnlimited: null, cacheWarming: null });
  });

  test("Hosts let their owner turn prompt cache warming off, and show admins the owner's choice read-only", async () => {
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0",
        capabilities: { ...host.capabilities, hostConfig: true } }] } },
      [`PATCH ${ORIGIN}/api/connectors/c1/config`]: { body: { ok: true } },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await openAdvanced(app, "host-configuration-advanced");
    await app.waitFor("id:host-cache-warming-allow");
    await app.press("id:host-cache-warming-allow");
    await app.press("id:host-config-save");
    await app.waitUntil(() => bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`) !== undefined);
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`)).toEqual({ cacheWarming: false });
    app.dispose();

    const admin = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, ownerId: "u9", ownerName: "grace", role: "admin", connectedWorkspaceIds: ["w1"], version: "0.40.0",
        config: { ...defaultHostConfig, cacheWarming: false }, capabilities: { ...host.capabilities, hostConfig: true } }] } },
    });
    await admin.press("id:host-row-c1");
    await openTab(admin, "host", "setup");
    await openAdvanced(admin, "host-configuration-advanced");
    await admin.waitFor("id:host-cache-warming");
    expect(admin.shows("id:host-cache-warming-allow")).toBe(false);
    expect(admin.texts().join(" ")).toContain("Only the host's owner changes this");
  });

  test("Hosts let their owner set the preview size limit, 10 MB by default, and show admins and older connectors what applies", async () => {
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.59.0",
        config: { ...defaultHostConfig }, capabilities: { ...host.capabilities, hostConfig: true } }] } },
      [`PATCH ${ORIGIN}/api/connectors/c1/config`]: { body: { ok: true } },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await openAdvanced(app, "host-configuration-advanced");
    await app.waitFor("id:host-preview-size-select");
    expect(app.texts()).toContain("10 MB");
    await app.press("id:host-preview-size-select");
    await app.press("text:50 MB");
    await app.press("id:host-config-save");
    await app.waitUntil(() => bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`) !== undefined);
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`)).toEqual({ previewMiB: 50 });
    app.dispose();

    const admin = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, ownerId: "u9", ownerName: "grace", role: "admin", connectedWorkspaceIds: ["w1"], version: "0.59.0",
        config: { ...defaultHostConfig, previewMiB: 25 }, capabilities: { ...host.capabilities, hostConfig: true } }] } },
    });
    await admin.press("id:host-row-c1");
    await openTab(admin, "host", "setup");
    await openAdvanced(admin, "host-configuration-advanced");
    await admin.waitFor("id:host-preview-size");
    expect(admin.shows("id:host-preview-size-select")).toBe(false);
    expect(admin.texts()).toContain("25 MB");
    admin.dispose();

    const { previewMiB: _left, ...older } = defaultHostConfig;
    const old = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.58.0",
        config: older, capabilities: { ...host.capabilities, hostConfig: true } }] } },
    });
    await old.press("id:host-row-c1");
    await openTab(old, "host", "setup");
    await openAdvanced(old, "host-configuration-advanced");
    await old.waitFor("id:host-preview-size");
    expect(old.shows("id:host-preview-size-select")).toBe(false);
    expect(old.texts().join(" ")).toContain("This host's connector predates this setting");
  });

  test("Hosts let their owner use their Pikibun account in their own host sessions, and show admins the owner's choice read-only", async () => {
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0",
        capabilities: { ...host.capabilities, hostConfig: true } }] } },
      [`PATCH ${ORIGIN}/api/connectors/c1/config`]: { body: { ok: true } },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await openAdvanced(app, "host-configuration-advanced");
    await app.waitFor("id:host-owner-forge-access-use");
    await app.press("id:host-owner-forge-access-use");
    await app.press("id:host-config-save");
    await app.waitUntil(() => bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`) !== undefined);
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`)).toEqual({ ownerForgeAccess: true });
    app.dispose();

    const admin = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, ownerId: "u9", ownerName: "grace", role: "admin", connectedWorkspaceIds: ["w1"], version: "0.40.0",
        config: { ...defaultHostConfig, ownerForgeAccess: true }, capabilities: { ...host.capabilities, hostConfig: true } }] } },
    });
    await admin.press("id:host-row-c1");
    await openTab(admin, "host", "setup");
    await openAdvanced(admin, "host-configuration-advanced");
    await admin.waitFor("id:host-owner-forge-access");
    expect(admin.shows("id:host-owner-forge-access-use")).toBe(false);
  });

  test("Hosts let their owner turn off agents starting sessions directly on the host, on by default, and say an older connector predates it", async () => {
    const app = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0",
        config: { ...defaultHostConfig }, capabilities: { ...host.capabilities, hostConfig: true } }] } },
      [`PATCH ${ORIGIN}/api/connectors/c1/config`]: { body: { ok: true } },
    });
    await app.press("id:host-row-c1");
    await openTab(app, "host", "setup");
    await app.waitFor("id:host-agent-sessions-allow");
    await app.press("id:host-agent-sessions-allow");
    await app.press("id:host-config-save");
    await app.waitUntil(() => bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`) !== undefined);
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`)).toEqual({ agentHostSessions: false });
    app.dispose();

    const { agentHostSessions: _left, ...older } = defaultHostConfig;
    const old = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0",
        config: older, capabilities: { ...host.capabilities, hostConfig: true } }] } },
    });
    await old.press("id:host-row-c1");
    await openTab(old, "host", "setup");
    await old.waitFor("id:host-agent-sessions");
    expect(old.shows("id:host-agent-sessions-allow")).toBe(false);
    expect(old.texts().join(" ")).toContain("Older connector");
  });

  test("Profile saves a workspace as a template and removes one once confirmed, and a new workspace starts as a copy of one", async () => {
    const kept = { id: "0123456789abcdef", name: "Team defaults", addedAt: "2026-12-13T12:00:00.000Z", from: { workspace: workspace.id, name: workspace.name },
      settings: ["agent.notes"], extensions: [{ source: "piki:git", enabled: true }] };
    let templates: unknown[] = [];
    const app = await openSettings("profile", {
      [`GET ${ORIGIN}/api/me/templates`]: () => ({ body: { templates, host: "ada-mac" } }),
      [`POST ${ORIGIN}/api/me/templates`]: () => { templates = [kept]; return { body: { template: kept } }; },
      [`DELETE ${ORIGIN}/api/me/templates/0123456789abcdef`]: () => { templates = []; return { body: { ok: true, removed: 1 } }; },
    });
    await openTab(app, "profile", "sessions");
    await app.waitFor("id:templates-empty");
    await app.press("id:template-add");
    await app.press("id:template-workspace");
    await app.press(`text:${workspace.name} >> nth=1`);
    await app.type("id:template-name", "Team defaults");
    await app.press("id:template-save");
    await app.waitFor("id:template-item-Team defaults");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/me/templates`)).toEqual({ workspace: workspace.id, name: "Team defaults" });
    expect(app.texts()).toContain(`From ${workspace.name}: 1 setting and 1 extension`);
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(dialog.title ?? ""); return dialog.title === "Remove Team defaults" ? "Remove" : null; });
    await app.press("id:template-remove-Team defaults");
    await app.waitFor("id:templates-empty");
    expect(asked).toEqual(["Remove Team defaults"]);
    app.dispose();

    const fresh = await openSettings("workspaces", { [`GET ${ORIGIN}/api/me/templates`]: { body: { templates: [kept], host: "ada-mac" } } });
    await openWorkspaces(fresh);
    await fresh.waitFor("id:new-workspace");
    await fresh.press("id:new-workspace");
    await fresh.type("id:new-workspace-name", "Lab");
    await fresh.press("id:new-workspace-preset");
    await fresh.press("text:Your template: Team defaults");
    await fresh.waitUntil(() => fresh.texts().join(" ").includes(`A copy of your template Team defaults, saved from ${workspace.name}: 1 setting and 1 extension`));
    await fresh.press("id:new-workspace-create");
    await fresh.waitUntil(() => bodyOf(fresh, "POST", `${ORIGIN}/api/workspaces`) !== undefined);
    expect(bodyOf(fresh, "POST", `${ORIGIN}/api/workspaces`)).toEqual({ name: "Lab", template: "0123456789abcdef" });
  });

  test("a new workspace starts as the preset chosen for it, and an existing one takes a preset once confirmed", async () => {
    const app = await openSettings("workspaces", {
      [`POST ${ORIGIN}/api/workspaces/w1/preset`]: { body: { preset: "locked" } },
    });
    await openWorkspaces(app);
    await app.waitFor("id:new-workspace");
    await app.press("id:new-workspace");
    await app.type("id:new-workspace-name", "Vault");
    expect(app.texts().join(" ")).toContain("Ready to work: any public host");
    await app.press("id:new-workspace-preset");
    await app.press("text:Locked down");
    await app.waitUntil(() => app.texts().join(" ").includes("No network beyond the workspace's repositories"));
    await app.press("id:new-workspace-create");
    await app.waitUntil(() => bodyOf(app, "POST", `${ORIGIN}/api/workspaces`) !== undefined);
    expect(bodyOf(app, "POST", `${ORIGIN}/api/workspaces`)).toEqual({ name: "Vault", preset: "locked" });
    app.dispose();

    const existing = await openSettings("workspaces", { [`POST ${ORIGIN}/api/workspaces/w1/preset`]: { body: { preset: "locked" } } });
    await openWorkspacePage(existing, "settings");
    expect(existing.shows("id:workspace-presets")).toBe(false);
    await openAdvanced(existing, "workspace-settings-advanced");
    await existing.waitFor("id:workspace-presets");
    const asked: string[] = [];
    existing.onDialog(dialog => { asked.push(dialog.title ?? ""); return "Cancel"; });
    await existing.press("id:workspace-preset-locked");
    await existing.waitUntil(() => asked.length === 1);
    expect(asked).toEqual(["Apply Locked down to Analytical Engine?"]);
    expect(bodyOf(existing, "POST", `${ORIGIN}/api/workspaces/w1/preset`)).toBeUndefined();
    existing.onDialog(() => "Apply preset");
    await existing.press("id:workspace-preset-locked");
    await existing.waitUntil(() => bodyOf(existing, "POST", `${ORIGIN}/api/workspaces/w1/preset`) !== undefined);
    expect(bodyOf(existing, "POST", `${ORIGIN}/api/workspaces/w1/preset`)).toEqual({ preset: "locked" });
    await existing.waitFor("text:Locked down applied. See Agents for the network access, GitHub reach and extensions it set.");
  });

  test("Extensions shows each one in a line, opens to its whole description, and filters by name, source or tool", async () => {
    const on = (source: string) => ({ source, enabled: true, tools: "automatic", settings: {} });
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { admin: true, hosts: [],
        extensions: ["piki:git", "piki:node", "piki:python", "piki:schedule", "piki:sessions", "piki:workspace", "piki:gh", "npm:cc-safety-net@2.7.2"].map(on) } },
      [`DELETE ${ORIGIN}/api/workspaces/w1/extensions?source=piki%3Anode`]: { body: { extensions: [] } },
    });
    await openWorkspacePage(app, "extensions");
    await app.waitFor("id:extensions-filter");
    await app.waitFor("id:session-tools-node");
    expect(app.texts().join(" ")).not.toContain("each call checked as a command is");
    await app.type("id:extensions-filter", "git_push");
    await app.waitUntil(() => !app.shows("id:session-tools-node"));
    expect(app.shows("id:session-tools-git")).toBe(true);
    await app.clear("id:extensions-filter");
    await app.type("id:extensions-filter", "safety");
    await app.waitUntil(() => !app.shows("id:session-tools-git"));
    expect(app.texts()).toContain("npm:cc-safety-net@2.7.2");
    await app.clear("id:extensions-filter");
    await app.type("id:extensions-filter", "no such thing");
    await app.waitFor("id:extensions-filter-empty");
    await app.clear("id:extensions-filter");
    await app.type("id:extensions-filter", "node");
    await app.waitFor("id:session-tools-node");
    await app.press("text:Node.js · piki:node");
    await app.waitUntil(() => app.texts().join(" ").includes("each call checked as a command is"));
    await app.press("id:session-tools-remove-node");
    await app.waitUntil(() => app.requests().some(item => item.method === "DELETE" && item.url.endsWith("source=piki%3Anode")));
  });

  test("a mesh host's owner trusts its fake-IP proxy, sandboxed or not, once they confirm, and the host is told", async () => {
    const config = { commandTimeoutSeconds: 30, gpu: false, gitCredentials: false, repositoryCache: "off", hostSessions: false, compaction: {}, builtinExtensions: [], requiredExtensions: [],
      browser: { source: "auto" }, serviceLifetimeSeconds: 3600, tunnel: { source: "auto" }, fakeIpTunnels: false, buildCaches: "off", buildCacheGiB: 20, commandTimeoutUnlimited: false, modelExtensions: [], cacheWarming: true, extensionFiles: [], ownerForgeAccess: false, previewMiB: 10 };
    for (const unsandboxed of [false, true]) {
      const app = await openSettings("hosts", {
        [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0", config,
          capabilities: { ...host.capabilities, hostConfig: true, fakeIpTunnels: true, ...(unsandboxed ? { unsandboxed: true } : {}) } }] } },
        [`PATCH ${ORIGIN}/api/connectors/c1/config`]: { body: { config: { ...config, fakeIpTunnels: true } } },
      });
      const asked: string[] = [];
      app.onDialog(dialog => { asked.push(dialog.message ?? ""); return "Trust it"; });
      await app.press("id:host-row-c1");
      await openTab(app, "host", "setup");
      await openAdvanced(app, "host-configuration-advanced");
      await app.waitFor("id:host-fake-ip");
      expect(app.texts().join(" ")).toContain("remote MCP servers this host keeps");
      await app.press("id:host-fake-ip-trust");
      await app.press("id:host-config-save");
      await app.waitUntil(() => Boolean(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`)));
      expect(bodyOf(app, "PATCH", `${ORIGIN}/api/connectors/c1/config`)).toEqual({ fakeIpTunnels: true });
      expect(asked[0]).toContain("Git LFS files it downloads for sessions");
      expect(asked[0]).toContain(unsandboxed ? "A workspace's network policy applies to neither." : "are reached through them too: the network policy applies to neither.");
      expect(asked[0]).toContain(unsandboxed ? "Without this, neither reaches such addresses." : "remote MCP servers and Git LFS downloads don't reach them at all");
      expect(app.texts().join(" ")).toContain(unsandboxed ? "A workspace's network policy applies to neither." : "the network policy applies to neither.");
    }
  });

  test("Workspaces shows which host keeps the database, offers one of yours, and lets an owner choose one a member offered, once confirmed", async () => {
    const mineKey = "M".repeat(43);
    const theirsKey = "T".repeat(43);
    let home: { device: string; name: string; owner: string } | null = null;
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/database-home`]: () => ({ body: { home, offered: [{ device: theirsKey, name: "grace-box", owner: "grace", offered: true }],
        mine: [{ device: mineKey, name: "ada-mac", owner: "ada", offered: false }], admin: true } }),
      [`PUT ${ORIGIN}/api/workspaces/w1/database-home`]: (request: { body?: string }) => {
        const body = JSON.parse(request.body ?? "{}") as { home?: string };
        if (body.home) home = { device: body.home, name: "grace-box", owner: "grace" };
        return { body: { ok: true } };
      },
    });
    await openWorkspacePage(app, "memory");
    await app.waitFor("id:workspace-database-home");
    await app.waitFor("text:No host keeps it yet");
    await app.press(`id:workspace-database-offer-${mineKey}`);
    await app.waitUntil(() => app.requests().some(item => item.method === "PUT" && item.url === `${ORIGIN}/api/workspaces/w1/database-home`));
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/database-home`)).toEqual({ offer: { device: mineKey, offered: true } });
    const asked: string[] = [];
    app.onDialog(dialog => { asked.push(dialog.title ?? ""); return "Keep it there"; });
    await app.press(`id:workspace-database-choose-${theirsKey}`);
    await app.waitFor("text:Kept by grace-box");
    expect(asked).toEqual(["Keep this workspace's database on grace-box?"]);
  });

  test("Hosts says a connector predates build caches, and shows admins the owner's choice read-only", async () => {
    const config = { commandTimeoutSeconds: 30, gpu: false, gitCredentials: false, repositoryCache: "off", hostSessions: false, compaction: {}, builtinExtensions: [], requiredExtensions: [],
      browser: { source: "auto" }, serviceLifetimeSeconds: 3600, tunnel: { source: "auto" }, fakeIpTunnels: false, buildCaches: "owner", buildCacheGiB: 64, commandTimeoutUnlimited: false, modelExtensions: [], cacheWarming: true, extensionFiles: [], ownerForgeAccess: false, previewMiB: 10 };
    const older = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, role: "owner", connectedWorkspaceIds: ["w1"], version: "0.40.0", capabilities: { ...host.capabilities, hostConfig: true } }] } },
    });
    await older.press("id:host-row-c1");
    await openTab(older, "host", "setup");
    await openAdvanced(older, "host-configuration-advanced");
    await older.waitFor("id:host-build-caches");
    expect(older.texts().join(" ")).toContain("Only sandboxed Linux and macOS hosts offer it");
    expect(older.shows("text:By role")).toBe(false);

    const admin = await openSettings("hosts", {
      [`GET ${ORIGIN}/api/connectors`]: { body: { connectors: [{ ...host, ownerId: "u9", ownerName: "grace", role: "admin", connectedWorkspaceIds: ["w1"], version: "0.40.0", config,
        capabilities: { ...host.capabilities, hostConfig: true, buildCaches: true } }] } },
    });
    await admin.press("id:host-row-c1");
    await openTab(admin, "host", "setup");
    await openAdvanced(admin, "host-configuration-advanced");
    await admin.waitFor("id:host-build-caches");
    expect(admin.shows("text:By role")).toBe(false);
    expect(admin.shows("id:host-build-cache-gib")).toBe(false);
    expect(admin.texts().join(" ")).toContain("64 GiB");
  });

  test("Workspaces lists build caches, names a deleted writer group, and adds and edits caches with the variable checked", async () => {
    const stamp = "2026-11-20T10:00:00.000Z";
    const ccache = { name: "ccache", env: "CCACHE_DIR", writerGroups: ["gone"], createdAt: stamp, updatedAt: stamp };
    const list = { caches: [ccache], admin: true, limits: { caches: 16, writerGroups: 16 } };
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/build-caches`]: { body: list },
      [`GET ${ORIGIN}/api/workspaces/w1/tool-groups`]: { body: { ...toolGroups, groups: [{ id: "g1", name: "Builders", tools: ["read", "write"], createdAt: stamp, updatedAt: stamp }] } },
      [`PUT ${ORIGIN}/api/workspaces/w1/build-caches/gradle`]: { status: 201, body: list },
      [`PUT ${ORIGIN}/api/workspaces/w1/build-caches/ccache`]: { body: list },
      [`DELETE ${ORIGIN}/api/workspaces/w1/build-caches/ccache`]: { body: { ...list, caches: [] } },
    });
    await openWorkspacePage(app, "settings");
    await openAdvanced(app, "workspace-settings-advanced");
    await app.waitFor("id:build-cache-ccache");
    await app.waitUntil(() => app.texts().join(" ").includes("CCACHE_DIR · Shared by the workspace's owner and: deleted group"));

    await app.press("id:new-build-cache");
    await app.waitFor("id:build-cache-editor");
    await app.type("id:build-cache-name", "ccache");
    await app.waitFor("text:This workspace already has a build cache named ccache");
    await app.clear("id:build-cache-name");
    await app.type("id:build-cache-name", "gradle");
    await app.type("id:build-cache-env", "PATH");
    await app.waitFor("text:PATH is a variable the sandbox or the tools set themselves; name another");
    await app.press("id:build-cache-save");
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/build-caches/gradle`)).toBeUndefined();
    await app.clear("id:build-cache-env");
    await app.type("id:build-cache-env", "CCACHE_DIR");
    await app.waitFor("text:The build cache ccache already uses CCACHE_DIR");
    await app.clear("id:build-cache-env");
    await app.type("id:build-cache-env", "GRADLE_BUILD_CACHE");
    await app.press("id:build-cache-group-g1");
    await app.press("id:build-cache-save");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/build-caches/gradle`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/build-caches/gradle`)).toEqual({ env: "GRADLE_BUILD_CACHE", writerGroups: ["g1"] });
    await app.waitUntil(() => !app.shows("id:build-cache-editor"));

    await app.press("id:build-cache-actions-ccache");
    await app.press("text:Edit");
    await app.waitFor("id:build-cache-editor");
    expect(app.shows("id:build-cache-name")).toBe(false);
    await app.waitFor("id:build-cache-group-gone");
    await app.press("id:build-cache-group-gone");
    await app.waitFor("text:With no writer groups left, every admin and collaborator who can write files shares this cache's copy.");
    expect(app.shows("id:build-cache-group-gone")).toBe(true);
    await app.press("id:build-cache-group-gone");
    await app.waitUntil(() => !app.texts().join(" ").includes("With no writer groups left"));
    await app.press("id:build-cache-group-gone");
    await app.waitFor("text:With no writer groups left, every admin and collaborator who can write files shares this cache's copy.");
    await app.press("id:build-cache-save");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/build-caches/ccache`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/build-caches/ccache`)).toEqual({ env: "CCACHE_DIR", writerGroups: [] });
    await app.waitUntil(() => !app.shows("id:build-cache-editor"));

    app.onDialog(dialog => (dialog.title === "Delete ccache?" ? "Delete cache" : null));
    await app.press("id:build-cache-actions-ccache");
    await app.press("text:Delete");
    await app.waitUntil(() => app.requests().some(item => item.method === "DELETE" && item.url === `${ORIGIN}/api/workspaces/w1/build-caches/ccache`));
    await app.waitFor("text:ccache deleted.");
  });

  test("personal sessions, which are in no workspace, have no page, and stay in the list", async () => {
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, name: "Personal", personal: true }, { id: "w3", name: "Shared", ownerId: "u9", role: "admin" }] } },
    });
    await app.waitFor("id:place-w3");
    expect(app.shows("id:place-w1")).toBe(false);
    await openWorkspaces(app);
    await app.waitFor("id:session-row-s1");
    await app.press("id:workspace-row-w1");
    await app.waitUntil(() => !app.shows("id:session-row-s1"));
    expect(app.shows("id:workspace-page")).toBe(false);
  });

  test("Workspaces shows members the build caches without letting them change any", async () => {
    const stamp = "2026-11-20T10:00:00.000Z";
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/build-caches`]: { body: { caches: [{ name: "turbo", env: "TURBO_CACHE_DIR", writerGroups: [], createdAt: stamp, updatedAt: stamp }],
        admin: false, limits: { caches: 16, writerGroups: 16 } } },
    });
    await openWorkspacePage(app, "settings");
    await openAdvanced(app, "workspace-settings-advanced");
    await app.waitFor("id:build-cache-turbo");
    expect(app.texts().join(" ")).toContain("TURBO_CACHE_DIR · Shared by owners, admins and collaborators who can write files");
    expect(app.shows("id:new-build-cache")).toBe(false);
    expect(app.shows("id:build-cache-actions-turbo")).toBe(false);
  });

  test("Extensions adds auto mode as one of Pikibun's features, which needs no host", async () => {
    const autoMode = { source: "piki:auto-mode", enabled: true, tools: "automatic", settings: {} };
    const app = await openSettings("workspaces", {
      [`PUT ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { extensions: [autoMode] } },
    });
    await openWorkspacePage(app, "extensions");
    await app.waitFor("id:workspace-extensions");
    await app.press("text:Add extension");
    await app.waitFor("text:Pikibun features");
    await app.press("text:Auto mode");
    await app.waitUntil(() => app.texts().some(item => item.startsWith("Adds Auto to the host and model dropdowns") && item.endsWith("Set its settings with Edit once added.")));
    await app.press("text:Save");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/extensions`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/extensions`)).toMatchObject({ source: "piki:auto-mode", enabled: true });
  });

  test("Extensions lists auto mode without hosts to install it on", async () => {
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { admin: true, extensions: [{ source: "piki:auto-mode", enabled: true, tools: "automatic", settings: {} }],
        hosts: [{ id: "c1", name: "ada-mac", ownerId: "u1", ownerName: "ada" }] } },
    });
    await openWorkspacePage(app, "extensions");
    await app.waitFor("text:Auto mode · piki:auto-mode");
    expect(app.texts().join(" ")).toContain("Runs in Pikibun itself: hosts install nothing");
    expect(app.texts().join(" ")).not.toContain("0 of 1 host");
  });

  test("Extensions limits the models auto mode may choose with its models setting", async () => {
    const autoMode = { source: "piki:auto-mode", enabled: true, tools: "automatic", settings: {} };
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { admin: true, extensions: [autoMode], hosts: [] } },
      [`PUT ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { extensions: [{ ...autoMode, settings: { models: "anthropic/claude-sonnet-*" } }] } },
    });
    await openWorkspacePage(app, "extensions");
    await app.waitFor("text:Auto mode · piki:auto-mode");
    await app.press("text:Auto mode · piki:auto-mode");
    await app.waitFor("id:auto-mode-models");
    expect(app.texts().join(" ")).toContain("Auto chooses among every model the session's host offers");
    await app.press("text:Edit");
    await app.waitFor("id:extension-setting-models");
    await app.type("id:extension-setting-models", "anthropic/claude-sonnet-*");
    await app.press("text:Save");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/extensions`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/extensions`)).toMatchObject({ source: "piki:auto-mode", settings: { models: "anthropic/claude-sonnet-*" } });
  });

  const autoModels = {
    [`GET ${ORIGIN}/api/workspaces/w1/auto-mode`]: { body: { enabled: true } },
    [`GET ${ORIGIN}/api/workspaces/w1/models`]: { body: { models: [
      { id: "m1", workspaceId: "w1", name: "Claude Sonnet", connectorId: "c1", provider: "anthropic", modelId: "claude-sonnet" },
      { id: "m2", workspaceId: "w1", name: "Claude Opus", connectorId: "c1", provider: "anthropic", modelId: "claude-opus" },
      { id: "m3", workspaceId: "w1", name: "Claude Opus", connectorId: "c2", provider: "anthropic", modelId: "claude-opus" },
      { id: "m4", workspaceId: "w1", name: "GPT-5", connectorId: "c1", provider: "openai", modelId: "gpt-5" },
    ] } },
  };

  test("Your Auto models stays hidden while auto mode is off", async () => {
    const app = await openSettings("workspaces");
    await openWorkspacePage(app, "agents");
    await app.waitFor("id:workspace-agents");
    expect(app.shows("id:workspace-auto-models")).toBe(false);
    expect(app.requests().some(item => item.url.endsWith("/auto-mode/models"))).toBe(false);
  });

  test("Your Auto models lets a member keep only some of the models the workspace lets Auto choose", async () => {
    const app = await openSettings("workspaces", {
      ...autoModels,
      [`GET ${ORIGIN}/api/workspaces/w1/auto-mode/models`]: { body: { settings: { selected: null, workspace: ["anthropic/*"] } } },
      [`PUT ${ORIGIN}/api/workspaces/w1/auto-mode/models`]: { body: { settings: { selected: ["anthropic/claude-opus", "anthropic/claude-sonnet"], workspace: ["anthropic/*"] } } },
    });
    await openWorkspacePage(app, "agents");
    await app.waitFor("id:workspace-auto-models");
    await app.waitFor("id:auto-model-anthropic/claude-opus");
    expect(app.shows("id:auto-model-openai/gpt-5")).toBe(false);
    expect(app.texts().join(" ")).toContain("Auto chooses among every model the workspace allows it (anthropic/*)");
    await app.press("id:auto-models-every-toggle");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/auto-mode/models`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/auto-mode/models`)).toEqual({ models: ["anthropic/claude-opus", "anthropic/claude-sonnet"] });
  });

  test("Your Auto models unchecks a model and keeps the ones no host offers now", async () => {
    const app = await openSettings("workspaces", {
      ...autoModels,
      [`GET ${ORIGIN}/api/workspaces/w1/auto-mode/models`]: { body: { settings: { selected: ["anthropic/claude-opus", "anthropic/claude-sonnet", "google/gemini"], workspace: null } } },
      [`PUT ${ORIGIN}/api/workspaces/w1/auto-mode/models`]: { body: { settings: { selected: ["anthropic/claude-sonnet", "google/gemini"], workspace: null } } },
    });
    await openWorkspacePage(app, "agents");
    await app.waitFor("id:auto-model-anthropic/claude-opus");
    expect(app.texts().join(" ")).toContain("Auto chooses only among the 3 models you keep below");
    await app.waitFor("id:auto-models-missing");
    expect(app.texts().join(" ")).toContain("no host here offers it to you now: google/gemini.");
    await app.press("id:auto-model-toggle-anthropic/claude-opus");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/auto-mode/models`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/auto-mode/models`)).toEqual({ models: ["anthropic/claude-sonnet", "google/gemini"] });
  });

  test("Extensions shows a models setting with nothing readable in it as allowing no model, as Auto treats it", async () => {
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { admin: true, hosts: [],
        extensions: [{ source: "piki:auto-mode", enabled: true, tools: "automatic", settings: { models: "x".repeat(201) } }] } },
    });
    await openWorkspacePage(app, "extensions");
    await app.waitFor("text:Auto mode · piki:auto-mode");
    await app.press("text:Auto mode · piki:auto-mode");
    await app.waitFor("id:auto-mode-models");
    expect(app.texts().join(" ")).toContain("Auto chooses only among: none it can read.");
  });

  test("Extensions warns that Sub-agents does nothing while Other sessions is off, and adds it from there", async () => {
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { admin: true, hosts: [], extensions: [
        { source: "piki:sub-agents", enabled: true, tools: "automatic", settings: {} }, { source: "piki:sessions", enabled: false, tools: "automatic", settings: {} }] } },
      [`PUT ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { extensions: [] } },
    });
    await openWorkspacePage(app, "extensions");
    await app.waitFor("text:Sub-agents · piki:sub-agents");
    expect(app.texts().join(" ")).toContain("Does nothing without Other sessions, which is off here");
    await app.press("text:Sub-agents · piki:sub-agents");
    await app.waitFor("id:needs-sessions");
    await app.press("text:Add Other sessions");
    await app.waitUntil(() => bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/extensions`) !== undefined);
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/extensions`)).toEqual({ source: "piki:sessions", enabled: true, tools: "automatic", settings: {} });
  });

  test("Extensions manages every extension in one panel and saves the changes together", async () => {
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { admin: true, hosts: [], extensions: [
        { source: "npm:cc-safety-net@2.7.2", enabled: true, tools: "automatic", settings: { mode: "strict" } },
        { source: "piki:node", enabled: true, tools: "automatic", settings: {} }] } },
      [`PUT ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { extensions: [] } },
      [`DELETE ${ORIGIN}/api/workspaces/w1/extensions?source=piki%3Anode`]: { body: { extensions: [] } },
    });
    await openWorkspacePage(app, "extensions");
    await app.waitFor("id:manage-extensions");
    await app.press("id:manage-extensions");
    await app.waitFor("id:extensions-manager");
    await app.press("id:manage-npm:cc-safety-net@2.7.2");
    await app.press("id:manage-piki:node");
    await app.waitFor("text:Save 2 changes");
    await app.press("id:extensions-manager-save");
    await app.waitUntil(() => app.requests().some(item => item.method === "DELETE" && item.url.endsWith("source=piki%3Anode")));
    expect(bodyOf(app, "PUT", `${ORIGIN}/api/workspaces/w1/extensions`)).toEqual({ source: "npm:cc-safety-net@2.7.2", enabled: false, tools: "automatic", settings: { mode: "strict" } });
    await app.waitFor("text:2 changes saved. Sessions pick them up from their next message.");
  });

  test("Extensions says that adding Sub-agents adds Other sessions too", async () => {
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/extensions`]: { body: { admin: true, hosts: [], extensions: [{ source: "piki:sessions", enabled: false, tools: "automatic", settings: {} }] } },
    });
    await openWorkspacePage(app, "extensions");
    await app.waitFor("id:workspace-extensions");
    await app.press("text:Add extension");
    await app.waitFor("text:Workflows");
    await app.press("text:Sub-agents");
    await app.waitUntil(() => app.texts().some(item => item.startsWith("It works through Other sessions (piki:sessions), off here: adding it adds that too")));
  });

  test("a new workspace is created and its first session starts there", async () => {
    const app = await openSettings("workspaces");
    await openWorkspaces(app);
    await app.waitFor("id:new-workspace");
    await app.press("id:new-workspace");
    await app.type("id:new-workspace-name", "Difference Engine");
    await app.press("id:new-workspace-create");
    await app.waitFor("id:new-work");
    expect(bodyOf(app, "POST", `${ORIGIN}/api/workspaces`)).toEqual({ name: "Difference Engine" });
  });

  test("Workspace schedules start a new session each run, on a model chosen for them, trusting another member's host only when told to", async () => {
    const models = [{ id: "m1", name: "Claude Sonnet", provider: "anthropic", modelId: "claude-sonnet", host: "c1" },
      { id: "m2", name: "Claude Opus", provider: "anthropic", modelId: "claude-opus", thinkingLevels: ["off", "low", "high"], host: "c2", foreignHost: true }];
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/schedules`]: { body: { schedules: [], canCreate: true, admin: false, models } },
      [`POST ${ORIGIN}/api/workspaces/w1/schedules`]: { status: 201, body: { schedule: { id: "sc1" } } },
    });
    await openWorkspacePage(app, "schedules");
    await app.waitFor("id:workspace-schedules");
    await app.waitFor("text:No schedules");
    await app.press("id:workspace-schedule-new");
    await app.type("id:schedule-content", "Triage the new issues");
    await app.press("id:schedule-model");
    await app.press("text:Claude Opus");
    await app.waitFor("id:schedule-trust");
    await app.press("id:schedule-thinking");
    await app.press("text:High");
    await app.press("id:schedule-trust");
    await app.press("id:schedule-save");
    await app.waitUntil(() => Boolean(bodyOf(app, "POST", `${ORIGIN}/api/workspaces/w1/schedules`)));
    expect(bodyOf(app, "POST", `${ORIGIN}/api/workspaces/w1/schedules`)).toMatchObject({ content: "Triage the new issues", modelId: "m2", thinkingLevel: "high",
      trustedConnectorId: "c2", oneShot: true, access: "auto" });
  });

  test("Workspace schedules show whom each runs as, and tell an admin that changing someone else's makes it theirs", async () => {
    const schedule = { id: "sc2", workspaceId: "w1", sessionId: null, ownerId: "u2", ownerName: "Grace Hopper", name: "Nightly", cron: "0 3 * * *", timeZone: "UTC",
      content: "Run the nightly checks", access: "auto", runIn: "child", oneShot: true, modelId: "m1", enabled: true, nextRunAt: "2099-01-01T03:00:00.000Z",
      lastRunAt: null, lastSubmissionId: null, lastSessionId: null, lastError: null, createdBy: "u2", createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z", canManage: true };
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/schedules`]: { body: { schedules: [schedule], canCreate: true, admin: true,
        models: [{ id: "m1", name: "Claude Sonnet", provider: "anthropic", modelId: "claude-sonnet", host: "c1" }] } },
      [`PATCH ${ORIGIN}/api/workspaces/w1/schedules/sc2`]: { body: { schedule: { ...schedule, ownerId: "u1" } } },
    });
    await openWorkspacePage(app, "schedules");
    await app.waitFor("id:schedule-sc2");
    expect(app.texts().join(" ")).toContain("runs as Grace Hopper");
    expect(app.texts().join(" ")).not.toContain("Run the nightly checks");
    await app.press("text:Pause");
    await app.waitUntil(() => Boolean(bodyOf(app, "PATCH", `${ORIGIN}/api/workspaces/w1/schedules/sc2`)));
    expect(bodyOf(app, "PATCH", `${ORIGIN}/api/workspaces/w1/schedules/sc2`)).toEqual({ enabled: false });
    await app.press("text:Edit");
    await app.waitFor("id:schedule-takeover");
    expect(app.texts().join(" ")).toContain("This schedule runs as Grace Hopper. Saving a change makes it yours");
    expect(app.value("id:schedule-content")).toBe("Run the nightly checks");
    expect(app.texts().join(" ")).not.toContain("choose a model for it");
  });

  test("a workspace schedule made from a session keeps that session's model while the session's owner runs it, and asks for one of anyone else", async () => {
    const base = { workspaceId: "w1", sessionId: null, originSessionId: "s9", cron: "0 3 * * *", timeZone: "UTC", content: "Triage", access: "auto", runIn: "child",
      oneShot: true, enabled: true, nextRunAt: null, lastRunAt: null, lastSubmissionId: null, lastSessionId: null, lastError: null, createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z", canManage: true };
    const mine = { ...base, id: "sc3", name: "Mine", ownerId: "u1", originOwnerId: "u1", createdBy: "u1" };
    const theirs = { ...base, id: "sc4", name: "Theirs", ownerId: "u2", ownerName: "Grace Hopper", originOwnerId: "u2", createdBy: "u2" };
    const app = await openSettings("workspaces", {
      [`GET ${ORIGIN}/api/workspaces/w1/schedules`]: { body: { schedules: [mine, theirs], canCreate: true, admin: true,
        models: [{ id: "m1", name: "Claude Sonnet", provider: "anthropic", modelId: "claude-sonnet", host: "c1" }] } },
      [`PATCH ${ORIGIN}/api/workspaces/w1/schedules/sc3`]: { body: { schedule: mine } },
    });
    await openWorkspacePage(app, "schedules");
    await app.waitFor("id:schedule-sc3");
    expect(app.texts().join(" ")).toContain("on its session's model");
    await app.press("text:Edit >> nth=0");
    await app.waitFor("id:schedule-form");
    expect(app.texts().join(" ")).toContain("Its session's model");
    await app.press("id:schedule-save");
    await app.waitUntil(() => Boolean(bodyOf(app, "PATCH", `${ORIGIN}/api/workspaces/w1/schedules/sc3`)));
    expect(Object.keys(bodyOf(app, "PATCH", `${ORIGIN}/api/workspaces/w1/schedules/sc3`))).not.toContain("modelId");
    await app.waitFor("id:schedule-sc4");
    await app.press("text:Edit >> nth=1");
    await app.waitFor("id:schedule-takeover");
    expect(app.texts().join(" ")).toContain("which isn't yours: choose a model for it");
    expect(app.texts().join(" ")).not.toContain("Its session's model");
  });
});

