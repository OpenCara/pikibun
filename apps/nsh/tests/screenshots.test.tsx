import { open, test } from "nsh/test";
import type { App } from "nsh/test";
import { server, signedIn } from "./fixtures";
import { everything } from "./work-fixtures";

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
  await app.press("id:new-session");
  await app.waitFor("id:new-start");
  await shot(app, "desktop-dark-new-session");
  await app.press("id:open-settings");
  await app.waitFor("id:settings-header");
  await shot(app, "desktop-dark-settings");
  await app.setColorScheme("light");
  await shot(app, "desktop-settings");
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
