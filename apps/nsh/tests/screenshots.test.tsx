import { open, test } from "nsh/test";
import type { App } from "nsh/test";
import { ORIGIN, server, signedIn, workspace } from "./fixtures";
import { showWork } from "./stage";
import { atWork, everything, machines, team } from "./work-fixtures";

const out = ".nsh/screenshots";

async function shot(app: App, name: string) {
  try {
    await app.screenshot(`${out}/${name}.png`);
  } catch (error) {
    if (!String((error as Error)?.message ?? error).includes("needs a real platform")) throw error;
  }
}

test("phone screens", async () => {
  const app = await open("../TestApp.tsx", { network: server(), host: { params: { nobody: true } }, safeArea: { top: 47, bottom: 34 } });
  await app.waitFor("id:enrol-code");
  await shot(app, "phone-enrol");
  app.dispose();

  const signed = await open("../TestApp.tsx", { network: server(), storage: signedIn, safeArea: { top: 47, bottom: 34 } });
  await signed.waitFor("id:session-row-s1");
  await shot(signed, "phone-sessions");
  await signed.press("id:session-row-s1");
  await signed.waitFor("id:composer-input");
  await shot(signed, "phone-session");
});

test("desktop, light and dark", async () => {
  const app = await open("../TestApp.tsx", { network: server(), storage: signedIn, platform: "macos", width: 1280, height: 820 });
  await app.waitFor("id:session-row-s1");
  await app.press("id:session-row-s1");
  await app.waitFor("id:composer-input");
  await app.setColorScheme("light");
  await shot(app, "desktop-session");
  await app.setColorScheme("dark");
  await shot(app, "desktop-session-dark");
  await app.press("id:header-back");
  await app.waitFor("id:new-start");
  await shot(app, "desktop-dark-new-session");
  await app.press("id:open-you");
  await app.waitFor("id:profile-display-name");
  await shot(app, "desktop-you-dark");
  await app.press("id:you-tabs-preferences");
  await app.waitFor("id:notify-finished");
  await app.setColorScheme("light");
  await shot(app, "desktop-you-preferences");
});

test("machines, on a desktop and a phone", async () => {
  const app = await open("../TestApp.tsx", { network: machines(), storage: signedIn, platform: "macos", width: 1360, height: 900 });
  await app.press("id:open-machines");
  await app.waitFor("id:host-row-c3");
  await app.setColorScheme("light");
  await shot(app, "desktop-machines");
  await app.press("id:host-row-c1");
  await app.waitFor("id:host-session-s1");
  await app.setColorScheme("dark");
  await shot(app, "desktop-machine-dark");
  app.dispose();

  const phone = await open("../TestApp.tsx", { network: machines(), storage: signedIn, safeArea: { top: 47, bottom: 34 } });
  await phone.press("id:open-machines");
  await phone.waitFor("id:host-row-c3");
  await phone.setColorScheme("light");
  await shot(phone, "phone-machines");
  await phone.press("id:host-row-c3");
  await phone.waitFor("id:shared-host");
  await shot(phone, "phone-machine-shared");
  await phone.press("id:header-back");
  await phone.press("id:open-you");
  await phone.waitFor("id:profile-display-name");
  await shot(phone, "phone-you");
});

test("work, on a desktop and a phone", async () => {
  const app = await open("../TestApp.tsx", { network: everything(), storage: signedIn, platform: "macos", width: 1280, height: 1180 });
  await app.waitFor("text:The test races the cookie. I fixed it in auth.ts.");
  await app.setColorScheme("light");
  await shot(app, "desktop-work");
  await app.press("id:turn-reply-s1");
  await app.waitFor("id:turn-s1-input");
  await app.setColorScheme("dark");
  await shot(app, "desktop-work-dark");
  app.dispose();

  const phone = await open("../TestApp.tsx", { network: everything(), storage: signedIn, safeArea: { top: 47, bottom: 34 } });
  await phone.waitFor("id:turn-session:s4");
  await phone.setColorScheme("light");
  await shot(phone, "phone-work");
});

test("a session, beside its work and on a phone", async () => {
  const app = await open("../TestApp.tsx", { network: atWork(), storage: signedIn, platform: "macos", width: 1360, height: 860 });
  await app.press("id:session-row-s1");
  await showWork(app);
  await app.waitFor("id:review-file:src/auth/login.ts");
  await app.setColorScheme("light");
  await shot(app, "desktop-session-work");
  await app.press("id:review-file:src/auth/login.ts");
  await app.waitFor("id:review-diff");
  await app.setColorScheme("dark");
  await shot(app, "desktop-session-diff-dark");
  await app.press("id:stage-expand");
  await app.waitFor("id:changes-full");
  await app.setColorScheme("light");
  await shot(app, "desktop-session-full");
  app.dispose();

  const phone = await open("../TestApp.tsx", { network: atWork(), storage: signedIn, safeArea: { top: 47, bottom: 34 } });
  await phone.press("id:session-row-s1");
  await phone.waitFor("id:composer-input");
  await phone.setColorScheme("light");
  await shot(phone, "phone-session-chat");
  await phone.press("id:stage-tab-changes");
  await phone.waitFor("id:panel-changes");
  await shot(phone, "phone-session-changes");
});

test("a workspace, and the list of them", async () => {
  const people = { [`GET ${ORIGIN}/api/workspaces/w1/members`]: { body: { members: [{ userId: "u1", displayName: "Ada Lovelace", githubLogin: "ada", role: "owner", devices: 2, you: true }, { userId: "u2", displayName: "Grace Hopper", role: "member", devices: 1 }] } },
    [`GET ${ORIGIN}/api/workspaces`]: { body: { workspaces: [{ ...workspace, room: true }, { ...team, room: true }] } } };
  const app = await open("../TestApp.tsx", { network: everything(people), storage: signedIn, platform: "macos", width: 1360, height: 860 });
  await app.press("id:place-w1");
  await app.press("id:workspace-tabs-people");
  await app.waitFor("text:Grace Hopper");
  await app.setColorScheme("light");
  await shot(app, "desktop-workspace-people");
  await app.press("id:workspace-tabs-tools");
  await app.waitFor("id:workspace-tab-sources");
  await app.setColorScheme("dark");
  await shot(app, "desktop-workspace-tools-dark");
  await app.press("id:place-more");
  await app.press("id:open-workspaces");
  await app.waitFor("id:workspaces-page");
  await app.setColorScheme("light");
  await shot(app, "desktop-workspaces");
  app.dispose();

  const phone = await open("../TestApp.tsx", { network: everything(people), storage: signedIn, safeArea: { top: 47, bottom: 34 } });
  await phone.waitFor("id:bottom-bar");
  await phone.setColorScheme("light");
  await shot(phone, "phone-work");
  await phone.press("id:open-workspaces");
  await phone.waitFor("id:workspaces-page");
  await shot(phone, "phone-workspaces");
  await phone.press("id:workspace-row-w1");
  await phone.press("id:workspace-tabs-people");
  await phone.waitFor("text:Grace Hopper");
  await shot(phone, "phone-workspace");
});
