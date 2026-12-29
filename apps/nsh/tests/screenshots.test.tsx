import { open, test } from "nsh/test";
import type { App } from "nsh/test";
import { server, signedIn } from "./fixtures";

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
