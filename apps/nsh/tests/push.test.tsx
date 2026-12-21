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

const WEB_PUSH_KEY = `B${"k".repeat(86)}`;
const browserDevice = { id: "d-browser", kind: "web", name: "Firefox on Linux", createdAt: "2026-11-20T10:00:00.000Z", current: true };
const pushSubscription = { endpoint: "https://updates.push.services.mozilla.com/wpush/v2/ada", keys: { p256dh: `B${"p".repeat(86)}`, auth: "a".repeat(22) }, name: "Firefox on Linux" };
const notificationsOnHere = { ...signedIn, [`pikibun.notifications.${user.id}`]: "on", [`pikibun.notificationDevice.${user.id}`]: browserDevice.id };

async function openBrowser(listed: boolean, storage: Record<string, string> = notificationsOnHere) {
  const asked = { subscribe: [] as unknown[], unsubscribed: 0 };
  const app = await open("../TestApp.tsx", {
    platform: "web", storage,
    network: server({
      [`GET ${ORIGIN}/api/notifications/config`]: { body: { preferences, devices: listed ? [browserDevice] : [], webPushKey: WEB_PUSH_KEY, pushesToPhones: false } },
      [`POST ${ORIGIN}/api/notifications/devices`]: { body: { device: browserDevice } },
      [`DELETE ${ORIGIN}/api/notifications/devices/${browserDevice.id}`]: { status: 404, body: { error: "None of your hosts that are up pushes to such a browser.", code: "not_found" } },
      [`GET ${ORIGIN}/api/notifications/feed*`]: { body: { notifications: [], cursor: "c1" } },
    }),
    host: { handlers: {
      "page.route": "#/", "page.setRoute": null, "page.open": null, "page.base": "https://ada.example",
      "page.notifications.support": () => ({ kind: "push", permission: "granted" }),
      "page.notifications.subscribe": (args: unknown) => { asked.subscribe.push(args); return pushSubscription; },
      "page.notifications.unsubscribe": () => { asked.unsubscribed++; return null; },
    } },
  });
  await app.waitFor("id:session-row-s1");
  return { app, asked, subscribed: () => bodies(app, "POST", `${ORIGIN}/api/notifications/devices`) };
}

describe("Web Push in a browser", () => {
  test("a browser with notifications on subscribes again with its host each time it opens, and keeps the ID it was given", async () => {
    const first = await openBrowser(true);
    await first.app.waitUntil(() => first.subscribed().length === 1);
    expect(first.subscribed()).toEqual([{ kind: "web", ...pushSubscription }]);
    expect(first.asked.subscribe).toEqual([{ webPushKey: WEB_PUSH_KEY }]);
    expect(first.app.storage()[`pikibun.notificationDevice.${user.id}`]).toBe(browserDevice.id);
    const again = await openBrowser(true, first.app.storage());
    await again.app.waitUntil(() => again.subscribed().length === 1);
    expect(again.subscribed()).toEqual([{ kind: "web", ...pushSubscription }]);
    expect([again.asked.unsubscribed, again.app.storage()[`pikibun.notifications.${user.id}`]]).toEqual([0, "on"]);
  });

  test("a browser whose saved ID its host no longer lists turns notifications off, as removed from another device", async () => {
    const { app, asked, subscribed } = await openBrowser(false);
    await app.waitUntil(() => asked.unsubscribed === 1);
    expect(subscribed()).toEqual([]);
    expect([app.storage()[`pikibun.notifications.${user.id}`], app.storage()[`pikibun.notificationDevice.${user.id}`]]).toEqual([undefined, undefined]);
  });
});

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
