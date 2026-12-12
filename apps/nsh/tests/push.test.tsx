import { describe, expect, open, test } from "nsh/test";
import { pushedRoute } from "../src/lib/notifications";
import { ORIGIN, server, signedIn, user } from "./fixtures";

type Request = { method: string; url: string; body?: string | null };
const EXPO = "https://exp.host/--/api/v2/push/getExpoPushToken";
const expoToken = (device: string) => `ExponentPushToken[${device.padEnd(22, "x")}]`;
const phone = { id: "d-phone", kind: "expo", name: "iPhone", createdAt: "2026-11-20T10:00:00.000Z", current: true };
const preferences = { approvals: true, finished: true, failed: true, details: true };

const bodies = (app: { requests(): Request[] }, method: string, url: string) =>
  app.requests().filter(item => item.method === method && item.url === url).map(item => JSON.parse(item.body ?? "{}") as Record<string, unknown>);

interface Options {
  on?: boolean;
  params?: Record<string, unknown>;
  network?: Record<string, unknown>;
  clock?: boolean;
  shown?: { id: string }[];
}

async function openPhone(options: Options = {}) {
  let permission = options.on ? "granted" : "default";
  let registered = Boolean(options.on);
  const app = await open("../TestApp.tsx", {
    platform: "ios", host: { params: { harness: "push", ...options.params } }, ...(options.clock ? { clock: {} } : {}),
    storage: { ...signedIn, ...(options.on ? { [`pikibun.notifications.${user.id}`]: "on", [`pikibun.notificationDevice.${user.id}`]: phone.id } : {}) },
    network: server({
      [`POST ${EXPO}`]: (request: Request) => ({ body: { data: { expoPushToken: expoToken((JSON.parse(request.body ?? "{}") as { deviceToken: string }).deviceToken) } } }),
      [`GET ${ORIGIN}/api/notifications/config`]: () => ({ body: { preferences, devices: registered ? [phone] : [], webPushKey: null, pushesToPhones: true } }),
      [`POST ${ORIGIN}/api/notifications/devices`]: () => { registered = true; return { status: 201, body: { device: phone } }; },
      [`DELETE ${ORIGIN}/api/notifications/devices/${phone.id}`]: () => { registered = false; return { body: { ok: true } }; },
      ...options.network,
    }),
    modules: { nsh: {
      "Notifications.permission": () => permission,
      "Notifications.requestPermission": () => (permission = "granted"),
      "Notifications.show": (notification: { id: string }) => { options.shown?.push(notification); return true; },
    } },
  });
  await app.waitFor("id:session-row-s1");
  return app;
}

async function openNotifications(app: Awaited<ReturnType<typeof openPhone>>) {
  await app.press("id:open-settings");
  await app.press("id:settings-section-notifications");
  await app.waitFor("id:notifications-device-toggle");
}

describe("pushes on iPhone", () => {
  test("a push that names no page of the app opens nothing", () => {
    expect(pushedRoute({ aps: {}, body: { path: "/#/s/s1", origin: ORIGIN } })).toEqual({ route: { name: "session", sessionId: "s1" }, origin: ORIGIN });
    expect(pushedRoute({ aps: {}, body: { path: "/#/settings/notifications" } })).toEqual({ route: { name: "settings", section: "notifications" } });
    for (const payload of [null, "x", {}, { aps: {} }, { body: "x" }, { body: {} }, { body: { path: "https://evil.example/#/s/s1" } }, { body: { path: 7 } }, { path: "/#/s/s1" }]) {
      expect(pushedRoute(payload)).toBe(null);
    }
  });

  test("a device Apple doesn't register still shows notifications while the app is open, and says why it gets none closed", async () => {
    const app = await openPhone({ params: { refuses: true } });
    await openNotifications(app);
    await app.press("id:notifications-device-toggle");
    await app.waitFor("text:Notifications are on for this device.");
    expect(app.texts().join(" ")).toContain("It can't get them while it's closed yet: no valid aps-environment entitlement string found for application");
    expect(bodies(app, "POST", `${ORIGIN}/api/notifications/devices`)).toEqual([]);
    expect(app.storage()[`pikibun.notifications.${user.id}`]).toBe("on");
  });
});
