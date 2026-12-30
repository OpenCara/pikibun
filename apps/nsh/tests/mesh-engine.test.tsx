import nshProcess from "process";
import { expect, open, test } from "nsh/test";

interface Asked { built?: true; code?: string; workspace?: string; host?: string; said?: string; answer?: string }

const asked = JSON.parse(nshProcess.env.PIKIBUN_MESH_APP || "{}") as Asked;
const live = asked.code ? test : test.skip;
const first = asked.built ? test : test.skip;

first("the app itself, built with iroh, opens on the screen that asks whose device it is, and not on one that says it has no way onto the mesh", async () => {
  const app = await open("../App.tsx", { network: "live", width: 1200, height: 800 });
  await app.waitFor("id:enrol-code", { timeout: 120_000 });
  expect(app.texts()).toContain("Whose device is this?");
  expect(app.shows("id:mesh-unavailable")).toBe(false);
}, 420_000);

live("the app itself, with iroh linked, is enrolled by a host's code, shows its person's workspace and host, and starts a session whose answer it follows where the host starts one", async () => {
  const app = await open("../App.tsx", { network: "live", width: 1200, height: 800 });
  await app.waitFor("id:enrol-code", { timeout: 120_000 });
  expect(app.texts()).toContain("Whose device is this?");
  await app.type("id:enrol-code", asked.code!);
  await app.waitUntil(() => app.texts().some(text => text.includes("Shown by the device whose key starts with")), { timeout: 30_000 });
  await app.press("id:enrol-device");
  await app.waitFor("id:new-message", { timeout: 120_000 });
  await app.waitUntil(() => app.texts().some(text => text.includes(asked.workspace!)), { timeout: 60_000 });
  await app.waitUntil(() => app.texts().some(text => text.includes(asked.host!)), { timeout: 60_000 });
  if (!asked.said || !asked.answer) return;
  await app.type("id:new-message", asked.said);
  await app.press("id:new-start");
  await app.waitFor("id:new-started-open", { timeout: 120_000 });
  await app.press("id:new-started-open");
  await app.waitUntil(() => app.texts().some(text => text.includes(asked.answer!)), { timeout: 120_000 });
  expect(app.texts().some(text => text.includes(asked.said!))).toBe(true);
}, 420_000);
