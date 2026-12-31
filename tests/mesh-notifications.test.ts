import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { createECDH, createDecipheriv, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { chmod, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh, type HostMeshOptions } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { HostNotifications, type PushSend } from "../apps/runner/src/mesh/notifications.js";
import { FailureLog } from "../apps/runner/src/failure-log.js";
import type { MeshLogs } from "../packages/shared/src/mesh-logs.js";
import { RunnerRuntime } from "../apps/runner/src/mesh/runtime.js";
import { allowedPushEndpoint, encryptPushPayload, generateVapidKeys, vapidAuthorization, validVapidKeys } from "../apps/runner/src/mesh/web-push.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { ApiError, type Api } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { askNotifications } from "../packages/shared/src/mesh-asks.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { decodeMeshCode, parseMeshRequest, type MeshCode, type MeshModel } from "../packages/shared/src/mesh.js";
import {
  activityNotification, defaultNotificationPreferences, notificationPath, notificationText, notificationWanted, parseNotificationPreferences,
  type NotificationConfig, type NotificationDevice, type NotificationFeed, type NotificationPayload,
} from "../packages/shared/src/notifications.js";
import type { ModelDefinition, SessionRecord } from "../packages/shared/src/types.js";
import { bash, git } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const sessions = { timeout: 240_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const fauxModel: MeshModel = { provider: "faux", modelId: "faux-1", name: "Deterministic test provider" };

setTimeout(() => { process.stderr.write("tests/mesh-notifications.test.ts: still running after 360s\n"); process.exit(1); }, 360_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-notifications.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

type Host = HostMesh & { directory: string };

interface Pushed { endpoint: string; headers: Record<string, string>; body: Uint8Array }

async function host(t: TestContext, name: string, options: Pick<HostMeshOptions, "enrol"> & { serves?: boolean; push?: PushSend } = {}): Promise<Host> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-notifications-")));
  await chmod(directory, 0o700);
  const remove = () => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const mesh = await HostMesh.start(directory, {
    ...loopback, syncMs: 3_600_000, name, ...(options.enrol ? { enrol: options.enrol } : {}), ...(options.push ? { push: options.push } : {}),
    ...(options.serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, unsandboxed: true },
      }, authority),
    } : {}),
  }).catch(async (error: unknown) => {
    await remove();
    throw error;
  });
  t.after(async () => {
    await mesh.close();
    await remove();
  });
  return Object.assign(mesh, { directory });
}

interface App extends MeshDoor { client: MeshClient }

async function app(t: TestContext, name: string): Promise<App> {
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name, ...loopback, background: false });
  t.after(() => client.close());
  return { client, ...createMeshDoor({ client, askMs: 3_000 }) };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 600): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const refused = (status: number, code?: string, said?: RegExp) => (error: unknown) => error instanceof ApiError && error.status === status && (!code || error.code === code) && (!said || said.test(error.message));
const post = <T>(api: Api, path: string, body: unknown = {}) => api<T>(path, { method: "POST", body });
const invitation = (code: string) => decodeMeshCode(code) as Extract<MeshCode, { kind: "join" }>;

function pushService(gone: RegExp = /^$/): { send: PushSend; pushed: Pushed[] } {
  const pushed: Pushed[] = [];
  return {
    pushed,
    send: async (endpoint, request) => {
      pushed.push({ endpoint, headers: request.headers, body: request.body });
      return { status: gone.test(endpoint) ? 410 : 201 };
    },
  };
}

function browser(endpoint: string) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    subscription: { kind: "web", endpoint, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") }, name: "Firefox on Linux" },
    read(body: Uint8Array): NotificationPayload {
      const bytes = Buffer.from(body);
      const salt = bytes.subarray(0, 16);
      const length = bytes.readUInt8(20);
      const server = bytes.subarray(21, 21 + length);
      const sealed = bytes.subarray(21 + length);
      const shared = ecdh.computeSecret(server);
      const ikm = Buffer.from(hkdfSync("sha256", shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), server]), 32));
      const key = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
      const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
      const decipher = createDecipheriv("aes-128-gcm", key, nonce);
      decipher.setAuthTag(sealed.subarray(sealed.length - 16));
      const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
      assert.equal(plain.at(-1), 2, "a single record ends with its delimiter");
      return JSON.parse(plain.subarray(0, plain.length - 1).toString("utf8")) as NotificationPayload;
    },
  };
}

function signedBy(authorization: string | undefined, endpoint: string): string {
  const found = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=([A-Za-z0-9_-]+)$/.exec(authorization ?? "");
  assert.ok(found, `a VAPID authorization: ${authorization}`);
  const [, header, claims, signature, key] = found;
  const point = Buffer.from(key!, "base64url");
  const publicKey = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") } });
  assert.ok(verify("sha256", Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url")), "signed by the key it names");
  const said = JSON.parse(Buffer.from(claims!, "base64url").toString("utf8")) as { aud: string; exp: number; sub: string };
  assert.equal(said.aud, new URL(endpoint).origin);
  assert.match(said.sub, /^(https:|mailto:)/);
  return key!;
}

test("what a session's activity tells of, in which words, and what a preference lets through", () => {
  assert.equal(activityNotification("working", "done"), "finished");
  assert.equal(activityNotification("working", "failed"), "failed");
  assert.equal(activityNotification("waiting", "done"), "finished");
  assert.equal(activityNotification("working", "waiting"), "approval");
  assert.equal(activityNotification(undefined, "done"), null, "a host that starts finds a session done and tells nobody");
  assert.equal(activityNotification("idle", "done"), null);
  assert.equal(activityNotification("done", "done"), null);
  assert.equal(activityNotification("working", "idle"), null, "a stopped run tells nobody");
  assert.deepEqual(notificationText("finished", true, { title: "Fix  the\nparser", workspace: "Team" }), { title: "Fix the parser", body: "Finished · Team" });
  assert.deepEqual(notificationText("finished", false, { title: "Fix the parser", workspace: "Team" }), { title: "Pikibun", body: "A session finished." });
  assert.deepEqual(notificationText("mention", true, { title: "Ana", workspace: "Team", text: "Look  at\nthis" }), { title: "Ana mentioned you", body: "Team · Look at this" });
  assert.equal(notificationPath({ workspaceId: "w/1" }), "/#/w/w%2F1/room");
  assert.deepEqual(notificationText("test", true), { title: "Pikibun", body: "Notifications work on this device." });
  assert.equal(notificationWanted("finished", { ...defaultNotificationPreferences, finished: false }), false);
  assert.equal(notificationWanted("test", { approvals: false, finished: false, failed: false, mentions: false, details: false }), true);
  assert.deepEqual(parseNotificationPreferences({ finished: false }), { ...defaultNotificationPreferences, finished: false });
  assert.equal(parseNotificationPreferences({ finished: "no" }), null);
  assert.equal(parseNotificationPreferences({ sound: true }), null);

  const person = "P".repeat(43);
  for (const request of [{ type: "notifications", person, action: "feed", body: true }, { type: "notifications", person, action: "push", body: true }, { type: "notifications", person, action: "handled", body: true }]) {
    assert.deepEqual(parseMeshRequest(request), request);
  }
  for (const invalid of [{ type: "notifications", person, action: "send" }, { type: "notifications", person: "short", action: "feed" }, { type: "notifications", person, action: "feed", body: false },
    { type: "notifications", person, action: "feed", more: 1 }]) assert.equal(parseMeshRequest(invalid), null, JSON.stringify(invalid));
});

test("a device turned off in a workspace is told nothing of its sessions: not in its feed, and not by a host that is off there", async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-notifications-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const [person, phone, laptop, other, offLog, onLog] = ["p", "a", "l", "o", "x", "y"].map(seed => seed.repeat(43));
  const devices = [{ key: phone!, kind: "app" }, { key: laptop!, kind: "host" }, { key: other!, kind: "host" }];
  const logs = { device: laptop, me: async () => ({ person, state: { devices } }), store: { user: async () => ({ devices, settings: {} }) } } as unknown as MeshLogs;
  const off = (device: string, log: string) => log === offLog && (device === phone || device === other);
  const notifications = new HostNotifications(join(directory, "mesh"), logs, undefined, Date.now, new FailureLog(() => {}), {
    reads: async () => true,
    described: async session => ({ title: session.title, workspace: session.workspace === offLog ? "Off" : "On", log: session.workspace }),
    shares: async (_person, workspace) => (workspace === offLog ? "Off" : "On"),
    off: async (_person, device, log) => off(device, log),
  });
  const asked = (body: unknown) => ({ proven: () => false, body: async () => body }) as never;
  const answered = async (request: unknown, device: string, body: unknown) => await notifications.answer(request as never, device, asked(body)) as { status: number; body: unknown };
  type Fed = { notifications: { workspace: string; log?: unknown }[]; cursor: string };
  const feed = async (device: string, after?: string) => (await answered({ type: "notifications", person, action: "feed", body: true }, device, after ? { after } : {})).body as Fed;
  const cursors = { phone: (await feed(phone!)).cursor, laptop: (await feed(laptop!)).cursor };
  for (const log of [offLog, onLog]) {
    const session = { id: `s${log.slice(0, 8)}`, workspace: log!, owner: person!, title: `In ${log!.slice(0, 1)}`, createdAt: new Date().toISOString(), model: { provider: "faux", modelId: "faux-1" } };
    notifications.activity(session, "working");
    notifications.activity(session, "done");
  }
  await until(async () => (await feed(laptop!, cursors.laptop)).notifications.length, count => count === 2, "both sessions in the feed");
  assert.deepEqual((await feed(phone!, cursors.phone)).notifications.map(item => item.workspace), ["On"], "a device turned off in a workspace reads none of its notifications in the feed");
  assert.equal((await feed(phone!, cursors.phone)).notifications[0]!.log, undefined, "and the feed says nothing of which log it was");
  const push = (log: string) => answered({ type: "notifications", person, action: "push", body: true }, other!, { workspace: log, session: "s1", kind: "finished", title: "Done" });
  assert.deepEqual([(await push(offLog!)).status, (await push(onLog!)).status], [403, 200], "a host turned off in a workspace tells this one of none of its sessions");
});

test("a host's Web Push is signed with its own key and readable only by the browser it is for", () => {
  const keys = generateVapidKeys();
  assert.ok(validVapidKeys(keys));
  assert.ok(!validVapidKeys({ publicKey: generateVapidKeys().publicKey, privateKey: keys.privateKey }), "a private key with another's public key is no key pair");
  const endpoint = "https://fcm.googleapis.com/fcm/send/abc";
  const reader = browser(endpoint);
  const payload: NotificationPayload = { id: "0000000000-aaaaaaaaaaaa", kind: "finished", title: "Fix the parser", body: "Finished · Team", sessionId: "s1.h", createdAt: new Date().toISOString(), path: "/#/s/s1.h" };
  const sealed = encryptPushPayload(new TextEncoder().encode(JSON.stringify(payload)), reader.subscription.keys.p256dh, reader.subscription.keys.auth);
  assert.deepEqual(reader.read(sealed), payload);
  assert.throws(() => browser(endpoint).read(sealed), "another browser's keys open nothing");
  assert.equal(signedBy(vapidAuthorization(endpoint, "https://example.com", keys), endpoint), keys.publicKey);
  for (const allowed of [endpoint, "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/abc", "https://wns2-par02p.notify.windows.com/w/?token=x"]) assert.ok(allowedPushEndpoint(allowed), allowed);
  for (const refusedEndpoint of ["http://fcm.googleapis.com/x", "https://127.0.0.1/push", "https://push.example.com/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x"]) {
    assert.ok(!allowedPushEndpoint(refusedEndpoint), refusedEndpoint);
  }
});

test("someone a message in a room mentions is told by the room's host: in their feed, and in a browser with no Pikibun open, through their own host", sessions, async t => {
  const boxPushes = pushService();
  const laptop = await host(t, "Laptop");
  await laptop.logs.set("name", "Ana");
  const box = await host(t, "Bo's box", { push: boxPushes.send });
  await box.logs.set("name", "Bo");
  const ws = await laptop.logs.foundWorkspace("Team");
  await box.logs.join(invitation(await laptop.logs.inviteCode(ws, "member")));
  await until(() => laptop.logs.members(ws), found => found.length === 2, "Bo joining");
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await laptop.logs.enrolCode());
  await bo.client.enrol(await box.logs.enrolCode());
  await until(async () => { await laptop.sync(); return laptop.logs.store.user(box.person); }, user => Boolean(user?.devices.find(device => device.key === box.device)?.address), "the laptop knowing where Bo's host is");
  const room = `/api/workspaces/${ws}/room`;
  const reaches = (from: App) => until(async () => { await from.client.sync(); return from.client.hosts(ws).catch(() => []); }, found => found.some(item => item.device === laptop.device && item.address), "an app knowing where the laptop is");
  await reaches(ana);
  await ana.api(room, { method: "PUT", body: { host: laptop.device } });
  await until(async () => { await box.sync(); await bo.client.sync(); return bo.api<{ workspaces: { id: string; room?: true }[] }>("/api/workspaces"); }, found => found.workspaces.some(item => item.id === ws && item.room), "Bo's phone hearing of the room");
  await reaches(bo);
  const boBrowser = browser("https://updates.push.services.mozilla.com/wpush/v2/bo");
  await post(bo.api, "/api/notifications/devices", boBrowser.subscription);
  const feed = async (from: App, after: string) => (await from.api<NotificationFeed>(`/api/notifications/feed?after=${encodeURIComponent(after)}`)).notifications;
  const cursors = { ana: (await ana.api<NotificationFeed>("/api/notifications/feed")).cursor, bo: (await bo.api<NotificationFeed>("/api/notifications/feed")).cursor };
  const say = (text: string, people?: string[]) => post(ana.api, `${room}/messages`, { id: randomBytes(16).toString("base64url"), text, ...(people ? { people } : {}) });

  await say("Nobody in particular");
  await say("@Bo can you\nlook? token=abc123456789", [box.person, laptop.person]);
  await until(async () => boxPushes.pushed.length, count => count === 1, "Bo's own host, told by the room's, pushing to his browser");
  const told = boBrowser.read(boxPushes.pushed[0]!.body);
  assert.deepEqual([told.kind, told.title, told.workspaceId, told.sessionId, told.path], ["mention", "Ana mentioned you", ws, undefined, `/#/w/${ws}/room`], "pressing it opens the room");
  assert.match(told.body, /^Team · @Bo can you look\? /);
  assert.ok(!told.body.includes("abc123456789") && told.body.includes("[redacted]"), "a secret in the message goes no further");
  assert.deepEqual((await feed(bo, cursors.bo)).map(item => [item.kind, item.title, item.workspaceId]), [["mention", "Ana mentioned you", ws]], "and his open apps read it from the room's host");
  assert.deepEqual(await feed(ana, cursors.ana), [], "one who mentions themselves is told nothing");

  await bo.api("/api/notifications/preferences", { method: "PUT", body: { details: false } });
  await say("@Bo again", [box.person]);
  await until(async () => boxPushes.pushed.length, count => count === 2, "the second mention");
  const quiet = boBrowser.read(boxPushes.pushed[1]!.body);
  assert.deepEqual([quiet.title, quiet.body], ["Pikibun", "Someone mentioned you in a workspace's room."], "without details, neither who nor what");

  await bo.api("/api/notifications/preferences", { method: "PUT", body: { mentions: false } });
  type Said = { preferences: Record<string, unknown>; mentions?: unknown };
  const config = async () => await box.sessions.notifications.perform("notify-config", undefined, box.device) as Said;
  assert.deepEqual([Object.keys((await config()).preferences).sort(), (await config()).mentions], [["approvals", "details", "failed", "finished"], false], "the switch goes beside the others, which an older app parses strictly");
  await box.sessions.notifications.perform("notify-preferences", { preferences: { approvals: true, finished: false, failed: true, details: false }, at: new Date(Date.now() + 1_000).toISOString() }, box.device);
  assert.deepEqual([(await config()).preferences.finished, (await config()).mentions], [false, false], "an older app changes its own switches and leaves this one");
  await say("@Bo once more", [box.person]);
  await delay(1_000);
  assert.equal(boxPushes.pushed.length, 2, "turned off, nothing is pushed");

  const ask = bo.client.askOwn.bind(bo.client);
  const given: Record<string, unknown>[] = [];
  bo.client.askOwn = (async (...asked: Parameters<typeof ask>) => {
    if (asked[1] === "notify-preferences") given.push(asked[2] as Record<string, unknown>);
    const answer = await ask(...asked);
    if (asked[1] !== "notify-config") return answer;
    const { mentions: _mentions, ...older } = answer.body as Record<string, unknown>;
    return { ...answer, body: older };
  }) as typeof ask;
  await delay(1_100);
  await bo.api("/api/notifications/preferences", { method: "PUT", body: { failed: false } });
  assert.deepEqual([given.length > 0, given.some(sent => "mentions" in sent), (await config()).preferences.failed], [true, false, false], "a host whose config names no switch for mentions is given what it knows, and asked once");

  bo.client.askOwn = ask;
  const attic = await host(t, "Bo's attic", { enrol: await box.logs.enrolCode() });
  await until(async () => { await bo.client.sync(); return bo.client.ownHosts(); }, hosts => hosts.length === 2 && hosts.every(item => item.address), "Bo's phone knowing his second host");
  const later = new Date(Date.now() + 60_000).toISOString();
  await attic.sessions.notifications.perform("notify-preferences", { preferences: { approvals: true, finished: true, failed: false, details: true }, at: later }, attic.device);
  bo.client.askOwn = (async (...given: Parameters<typeof ask>) => {
    const answer = await ask(...given);
    if (given[0] !== attic.device || given[1] !== "notify-config") return answer;
    const { mentions: _mentions, ...older } = answer.body as Record<string, unknown>;
    return { ...answer, body: older };
  }) as typeof ask;
  assert.deepEqual((await bo.api<NotificationConfig>("/api/notifications/config")).preferences, { approvals: true, finished: true, failed: false, mentions: false, details: true }, "an older host's newer choices are taken, and the switch it doesn't know from one that does");
  await until(config, said => said.preferences.finished === true, "the other host being given them");
  assert.equal((await config()).mentions, false, "without turning mentions on again");

  const push = (body: Record<string, unknown>) => askNotifications(laptop.endpoint, laptop.person, box.address(), "push", { workspace: ws, title: "Ana", ...body }).then(answer => answer.status);
  assert.deepEqual([await push({ kind: "mention", text: "Hi" }), await push({ kind: "mention" }), await push({ kind: "mention", text: "Hi", session: "s1" }), await push({ kind: "finished", text: "Hi", session: "s1" })], [200, 400, 400, 400]);
});

test("a session's host tells its owner and its latest sender: in their feeds, and by Web Push from its own key and from their own hosts", sessions, async t => {
  const laptopPushes = pushService(/gone/);
  const serverPushes = pushService();
  const boxPushes = pushService();
  const laptop = await host(t, "Laptop", { serves: true, push: laptopPushes.send });
  await laptop.logs.set("name", "Ana");
  const server = await host(t, "Server", { push: serverPushes.send, enrol: await laptop.logs.enrolCode() });
  const box = await host(t, "Bo's box", { push: boxPushes.send });
  await box.logs.set("name", "Bo");
  const ws = await laptop.logs.foundWorkspace("Team");
  await box.logs.join(invitation(await laptop.logs.inviteCode(ws, "collaborator")));
  await until(() => laptop.logs.members(ws), found => found.length === 2, "Bo joining");
  await laptop.sessions.share(ws, true);
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await laptop.logs.enrolCode());
  await bo.client.enrol(await box.logs.enrolCode());
  await until(async () => { await ana.client.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 2 && hosts.every(item => item.address), "Ana's phone knowing where both her hosts are");
  await until(async () => { await bo.client.sync(); return bo.client.workspaces(); }, found => found.some(item => item.id === ws), "Bo's phone holding the workspace");
  await until(async () => { await laptop.sync(); return laptop.logs.store.user(box.person); }, user => Boolean(user?.devices.find(device => device.key === box.device)?.address), "the laptop knowing where Bo's host is");
  await until(async () => { await laptop.sync(); return laptop.logs.store.user(laptop.person); }, user => Boolean(user?.devices.find(device => device.key === server.device)?.address), "the laptop knowing where Ana's server is");

  const config = await ana.api<NotificationConfig>("/api/notifications/config");
  assert.deepEqual([config.preferences, config.devices, config.pushesToPhones, typeof config.webPushKey], [defaultNotificationPreferences, [], false, "string"]);
  const kept = JSON.parse(await readFile(join(laptop.directory, "mesh", "notifications.json"), "utf8")) as { vapid: { publicKey: string } };
  assert.equal(config.webPushKey, kept.vapid.publicKey, "the browser subscribes with the key of the first of its person's hosts");

  const anaBrowser = browser("https://fcm.googleapis.com/fcm/send/ana-browser");
  const registered = (await post<{ device: NotificationDevice }>(ana.api, "/api/notifications/devices", anaBrowser.subscription)).device;
  assert.deepEqual([registered.kind, registered.name, registered.current], ["web", "Firefox on Linux", true]);
  const again = (await post<{ device: NotificationDevice }>(ana.api, "/api/notifications/devices", { ...anaBrowser.subscription, name: "Firefox again" })).device;
  assert.deepEqual([again.id, again.name, again.createdAt], [registered.id, "Firefox again", registered.createdAt], "a browser that subscribes again keeps its ID, so the one it saved stays good");
  const anaOther = browser("https://web.push.apple.com/ana-other");
  const { kind: _web, ...subscribed } = anaOther.subscription;
  const onServer = await ana.client.askOwn(server.device, "notify-subscribe", subscribed);
  assert.equal(onServer.status, 200, JSON.stringify(onServer.body));
  assert.deepEqual((await ana.api<NotificationConfig>("/api/notifications/config")).devices.map(device => [device.id, device.current]).sort(),
    [[registered.id, true], [(onServer.body as { device: { id: string } }).device.id, true]].sort(), "the browsers each of her hosts pushes to");
  await assert.rejects(post(ana.api, "/api/notifications/devices", { kind: "expo", token: "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]", name: "iPhone" }), refused(501, "refused", /Nothing pushes to the iPhone/));
  await assert.rejects(post(ana.api, "/api/notifications/devices", { ...anaBrowser.subscription, endpoint: "https://push.example.com/elsewhere" }), refused(400, "refused", /push service isn't one a host sends to/));
  const boBrowser = browser("https://updates.push.services.mozilla.com/wpush/v2/bo");
  await post(bo.api, "/api/notifications/devices", boBrowser.subscription);

  let anaCursor = (await ana.api<NotificationFeed>("/api/notifications/feed")).cursor;
  let boCursor = (await bo.api<NotificationFeed>("/api/notifications/feed")).cursor;
  const models = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length > 0, "the laptop offering its models");
  const session = (await post<{ session: SessionRecord }>(ana.api, "/api/sessions", { workspaceId: ws, modelId: models.models[0]!.id, title: "Watched work" })).session;
  await post(ana.api, `/api/sessions/${session.id}/submit`, { content: "TEST_HOLD 1200", requestId: "first" });

  await until(async () => laptopPushes.pushed.length, count => count >= 1, "the laptop pushing to Ana's browser once the run finished");
  await until(async () => serverPushes.pushed.length, count => count >= 1, "and her server, told by the laptop");
  const first = anaBrowser.read(laptopPushes.pushed[0]!.body);
  assert.deepEqual([first.kind, first.title, first.body, first.sessionId, first.path], ["finished", "Watched work", "Finished · Team", session.id, `/#/s/${encodeURIComponent(session.id)}`]);
  assert.equal(laptopPushes.pushed[0]!.endpoint, anaBrowser.subscription.endpoint);
  assert.equal(signedBy(laptopPushes.pushed[0]!.headers.Authorization, anaBrowser.subscription.endpoint), config.webPushKey, "the laptop signs with its own key");
  assert.deepEqual([laptopPushes.pushed[0]!.headers["Content-Encoding"], laptopPushes.pushed[0]!.headers.TTL], ["aes128gcm", "14400"]);
  const told = anaOther.read(serverPushes.pushed[0]!.body);
  assert.deepEqual([told.kind, told.title, told.sessionId], ["finished", "Watched work", session.id], "her server, told by the laptop, pushes to the browser that subscribed with its key");
  assert.notEqual(signedBy(serverPushes.pushed[0]!.headers.Authorization, anaOther.subscription.endpoint), config.webPushKey, "with a key of its own");
  assert.equal(boxPushes.pushed.length, 0, "Bo neither owns the session nor sent it anything");

  const anaFeed = await ana.api<NotificationFeed>(`/api/notifications/feed?after=${encodeURIComponent(anaCursor)}`);
  assert.deepEqual(anaFeed.notifications.map(item => [item.kind, item.title, item.body, item.sessionId]), [["finished", "Watched work", "Finished · Team", session.id]]);
  anaCursor = anaFeed.cursor;
  assert.deepEqual((await ana.api<NotificationFeed>(`/api/notifications/feed?after=${encodeURIComponent(anaCursor)}`)).notifications, [], "a cursor moves past what was read");
  assert.deepEqual((await bo.api<NotificationFeed>(`/api/notifications/feed?after=${encodeURIComponent(boCursor)}`)).notifications, []);
  const taken = await post<{ handled: string[] }>(ana.api, "/api/notifications/handled", { ids: [anaFeed.notifications[0]!.id] });
  assert.deepEqual(taken.handled, [anaFeed.notifications[0]!.id]);
  assert.deepEqual((await post<{ handled: string[] }>(ana.api, "/api/notifications/handled", { ids: [anaFeed.notifications[0]!.id] })).handled, [], "a notification is taken once");

  await post(bo.api, `/api/sessions/${session.id}/submit`, { content: "TEST_HOLD 1200", requestId: "second" });
  await until(async () => boxPushes.pushed.length, count => count >= 1, "Bo's host pushing to his browser once the run he sent finished");
  const boTold = boBrowser.read(boxPushes.pushed[0]!.body);
  assert.deepEqual([boTold.kind, boTold.title, boTold.body, boTold.sessionId], ["finished", "Watched work", "Finished · Team", session.id]);
  await until(async () => laptopPushes.pushed.length, count => count >= 2, "and the laptop to Ana's, as the session's owner");
  const boFeed = await bo.api<NotificationFeed>(`/api/notifications/feed?after=${encodeURIComponent(boCursor)}`);
  assert.deepEqual(boFeed.notifications.map(item => [item.kind, item.sessionId]), [["finished", session.id]]);
  boCursor = boFeed.cursor;
  anaCursor = (await ana.api<NotificationFeed>(`/api/notifications/feed?after=${encodeURIComponent(anaCursor)}`)).cursor;

  const changed = await ana.api<{ preferences: typeof defaultNotificationPreferences }>("/api/notifications/preferences", { method: "PUT", body: { finished: false } });
  assert.deepEqual(changed.preferences, { ...defaultNotificationPreferences, finished: false });
  assert.deepEqual((await ana.api<NotificationConfig>("/api/notifications/config")).preferences, changed.preferences, "kept by her hosts");
  await assert.rejects(ana.api("/api/notifications/preferences", { method: "PUT", body: { sound: true } }), refused(400, "invalid_input"));
  const [laptopBefore, serverBefore] = [laptopPushes.pushed.length, serverPushes.pushed.length];
  const raw = (await askNotifications(ana.client.endpoint, laptop.person, laptop.address(), "feed", {})).body as { cursor: string };
  await post(ana.api, `/api/sessions/${session.id}/submit`, { content: "TEST_HOLD 1200", requestId: "third" });
  await until(async () => ((await askNotifications(ana.client.endpoint, laptop.person, laptop.address(), "feed", { after: raw.cursor })).body as NotificationFeed).notifications, found => found.length === 1, "the third run's notification in the laptop's feed");
  await delay(1_000);
  assert.deepEqual([laptopPushes.pushed.length, serverPushes.pushed.length], [laptopBefore, serverBefore], "a finished session is pushed to nobody who turned that off");
  assert.deepEqual((await ana.api<NotificationFeed>(`/api/notifications/feed?after=${encodeURIComponent(anaCursor)}`)).notifications, [], "nor shown by the app");
  assert.deepEqual((await bo.api<NotificationFeed>(`/api/notifications/feed?after=${encodeURIComponent(boCursor)}`)).notifications, [], "and Bo sent nothing this time");

  const goneBrowser = browser("https://fcm.googleapis.com/fcm/send/gone");
  const goneDevice = (await post<{ device: NotificationDevice }>(ana.api, "/api/notifications/devices", goneBrowser.subscription)).device;
  const tested = await post<{ delivered: { web: number; expo: number } }>(ana.api, "/api/notifications/test");
  assert.deepEqual(tested.delivered, { web: 2, expo: 0 }, "a test goes to each browser of hers, from the host it subscribed with");
  const testFeed = await ana.api<NotificationFeed>(`/api/notifications/feed?after=${encodeURIComponent(anaCursor)}`);
  assert.deepEqual(testFeed.notifications.map(item => [item.kind, item.body]), [["test", "Notifications work on this device."]]);
  const devices = (await ana.api<NotificationConfig>("/api/notifications/config")).devices;
  assert.ok(!devices.some(device => device.id === goneDevice.id), "a browser its push service no longer knows is forgotten");
  const serverDevice = (onServer.body as { device: { id: string } }).device.id;
  assert.deepEqual(await ana.api(`/api/notifications/devices/${serverDevice}`, { method: "DELETE" }), { ok: true });
  assert.deepEqual((await ana.api<NotificationConfig>("/api/notifications/config")).devices.map(device => device.id), [registered.id]);
  await assert.rejects(ana.api(`/api/notifications/devices/${serverDevice}`, { method: "DELETE" }), refused(404, "not_found"));

  await assert.rejects(askNotifications(bo.client.endpoint, laptop.person, laptop.address(), "feed", {}), (error: unknown) => error instanceof MeshError && error.status === 403, "a feed is its person's devices' alone");
  const status = (asked: Promise<{ status: number }>) => asked.then(answer => answer.status, (error: unknown) => (error instanceof MeshError ? error.status : 0));
  const fromAnApp = await askNotifications(bo.client.endpoint, box.person, laptop.address(), "push", { workspace: ws, session: "s1", kind: "finished", title: "Spoofed" });
  assert.deepEqual([fromAnApp.status, (fromAnApp.body as { error: string }).error], [403, "Only a host tells another host of a notification"]);
  assert.equal(await status(askNotifications(box.endpoint, box.person, laptop.address(), "push", { workspace: "W".repeat(43), session: "s1", kind: "finished", title: "Spoofed" })), 403,
    "a host tells of sessions only in a workspace both people are in");
  await assert.rejects(bo.client.askOwn(laptop.device, "notify-config"), (error: unknown) => error instanceof MeshError && error.status === 404, "another person's host isn't one of Bo's");
  assert.equal(serverPushes.pushed.length, serverBefore + 1, "nothing was pushed for those");

  const tell = () => status(askNotifications(box.endpoint, box.person, laptop.address(), "push", { workspace: ws, session: "s1", kind: "finished", title: "Again" }));
  const answers: number[] = [];
  for (let index = 0; index < 31; index++) answers.push(await tell());
  assert.deepEqual([answers.slice(0, 30).every(code => code === 200), answers[30]], [true, 429], "a fellow member's host tells another host of at most thirty notifications in ten minutes");

  await laptop.sessions.notifications.perform("notify-preferences", { preferences: defaultNotificationPreferences, at: "2020-01-01T00:00:00.000Z" }, laptop.device);
  await server.sessions.notifications.perform("notify-preferences", { preferences: { ...defaultNotificationPreferences, failed: false }, at: new Date(Date.now() + 60_000).toISOString() }, server.device);
  assert.deepEqual((await ana.api<NotificationConfig>("/api/notifications/config")).preferences, { ...defaultNotificationPreferences, failed: false }, "the newest choice wins");
  await until(async () => ((await laptop.sessions.notifications.perform("notify-config", undefined, laptop.device)) as NotificationConfig).preferences.failed, failed => failed === false,
    "a host that missed a change being given it");
});
