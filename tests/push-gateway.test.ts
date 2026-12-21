import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createDecipheriv, createECDH, generateKeyPairSync, hkdfSync, randomBytes, verify, type KeyObject } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, constants, type IncomingHttpHeaders, type ServerHttp2Session } from "node:http2";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app } from "../apps/server/src/index.js";
import { ConfigurationError, pushConfig } from "../apps/server/src/config.js";
import { addressKey, counted, PushGateway, pushLimits, type Window } from "../apps/server/src/push/gateway.js";
import { clientAddress } from "../apps/server/src/forwarded.js";
import { ApnsProvider, FcmProvider, PUSH_ALERT, type PushMessage, type PushOutcome, type PushProvider, type PushTarget } from "../apps/server/src/push/providers.js";
import { PUSH_BODY_BYTES } from "../apps/server/src/push/web-push.js";
import type { Env } from "../apps/server/src/types.js";
import {
  allowedPushEndpoint, encryptPushPayload, generateVapidKeys, PUSH_GATEWAYS_ENV, pushGatewayEndpoint, pushGateways, pushSubscriptionGone, readPushAnswer, vapidAuthorization, type VapidKeys,
} from "../apps/runner/src/mesh/web-push.js";
import { HostNotifications, type PushSend } from "../apps/runner/src/mesh/notifications.js";
import { FailureLog } from "../apps/runner/src/failure-log.js";
import type { MeshLogs } from "../packages/shared/src/mesh-logs.js";
import { testDatabase } from "./helpers/accounts.js";

const ORIGIN = "https://push.example";
const APNS_TOKEN = "a1".repeat(32);
const FCM_TOKEN = "fcm-token:APA91b" + "x".repeat(40);

class Recorder implements PushProvider {
  readonly sent: { target: PushTarget; message: PushMessage }[] = [];
  next: PushOutcome = { kind: "sent" };
  async send(target: PushTarget, message: PushMessage): Promise<PushOutcome> {
    this.sent.push({ target, message });
    return this.next;
  }
}

function phone() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { ecdh, p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
}

function decrypt(record: Uint8Array, receiver: ReturnType<typeof phone>): string {
  const bytes = Buffer.from(record);
  const salt = bytes.subarray(0, 16);
  const idLength = bytes[20]!;
  const sender = bytes.subarray(21, 21 + idLength);
  const shared = receiver.ecdh.computeSecret(sender);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), receiver.ecdh.getPublicKey(), sender]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, Buffer.from(receiver.auth, "base64url"), info, 32));
  const key = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const sealed = bytes.subarray(21 + idLength);
  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--;
  assert.equal(plain[end], 2, "the last record ends with its delimiter");
  return plain.subarray(0, end).toString("utf8");
}

async function gateway(t: TestContext, providers = { apns: new Recorder(), fcm: new Recorder() }, now = () => Date.now()) {
  const { db, sqlite, setBeforeQuery } = await testDatabase();
  t.after(() => db.close());
  const push = new PushGateway({ providers, now });
  const env: Env = { DB: db, APP_ORIGIN: ORIGIN, PUSH: push };
  const call = (method: string, path: string, init: { headers?: Record<string, string>; body?: BodyInit; json?: unknown } = {}) => app.request(`${ORIGIN}${path}`, {
    method,
    headers: { ...(init.json === undefined ? {} : { "Content-Type": "application/json" }), ...init.headers },
    body: init.json === undefined ? init.body : JSON.stringify(init.json),
  }, env);
  const subscribe = async (json: Record<string, unknown>) => {
    const answer = await call("POST", "/push/subscriptions", { json });
    return { status: answer.status, body: await answer.json() as { id?: string; endpoint?: string; code?: string; error?: string } };
  };
  return { providers, push, env, sqlite, setBeforeQuery, call, subscribe };
}

function pushRequest(endpoint: string, vapid: VapidKeys, receiver: ReturnType<typeof phone>, text: string, extra: Record<string, string> = {}, nowSeconds?: number) {
  return {
    headers: {
      Authorization: vapidAuthorization(endpoint, "mailto:ops@example.com", vapid, nowSeconds), "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream", TTL: "14400", Urgency: "normal", ...extra,
    },
    body: encryptPushPayload(new TextEncoder().encode(text), receiver.p256dh, receiver.auth),
  };
}

test("a phone subscribes with its token and the pushing host's VAPID key, and gets an address on the gateway", async t => {
  const g = await gateway(t);
  const host = generateVapidKeys();
  const made = await g.subscribe({ platform: "apns", token: APNS_TOKEN, key: host.publicKey });
  assert.equal(made.status, 201);
  assert.match(made.body.id!, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(made.body.endpoint, `${ORIGIN}/push/${made.body.id}`);
  assert.equal(allowedPushEndpoint(made.body.endpoint!, ["push.example"]), true, "a host that names this gateway sends to the address");
  const again = await g.subscribe({ platform: "apns", token: APNS_TOKEN, key: `${host.publicKey}=`, sandbox: true });
  assert.deepEqual([again.status, again.body.id], [200, made.body.id], "the same token and key are one subscription, whose sandbox follows the latest");
  assert.equal(g.sqlite.prepare("SELECT sandbox FROM push_subscriptions WHERE id = ?").get(made.body.id!)!.sandbox, 1);
  const other = await g.subscribe({ platform: "fcm", token: FCM_TOKEN, key: generateVapidKeys().publicKey });
  assert.equal(other.status, 201);
  assert.notEqual(other.body.id, made.body.id);

  for (const [body, code] of [
    [{ platform: "web", token: APNS_TOKEN, key: host.publicKey }, "invalid_input"],
    [{ platform: "apns", token: "not hex", key: host.publicKey }, "invalid_token"],
    [{ platform: "fcm", token: "short", key: host.publicKey }, "invalid_token"],
    [{ platform: "apns", token: APNS_TOKEN, key: "A".repeat(87) }, "invalid_key"],
    [{ platform: "fcm", token: FCM_TOKEN, key: host.publicKey, sandbox: true }, "invalid_input"],
    [{ platform: "apns", token: APNS_TOKEN }, "invalid_input"],
    [{ platform: "apns", token: APNS_TOKEN, key: host.publicKey, more: 1 }, "invalid_input"],
  ] as const) assert.equal((await g.subscribe(body as Record<string, unknown>)).body.code, code, JSON.stringify(body));

  const appleOnly = await gateway(t, { apns: new Recorder() } as never);
  assert.equal((await appleOnly.subscribe({ platform: "fcm", token: FCM_TOKEN, key: host.publicKey })).body.code, "platform_unavailable");
  const health = await (await appleOnly.call("GET", "/api/health")).json() as { pushGateway?: unknown };
  assert.deepEqual(health.pushGateway, ["apns"]);

  const { db } = await testDatabase();
  t.after(() => db.close());
  const off = await app.request(`${ORIGIN}/push/subscriptions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ platform: "apns", token: APNS_TOKEN, key: host.publicKey }) }, { DB: db, APP_ORIGIN: ORIGIN });
  assert.deepEqual([off.status, (await off.json() as { code: string }).code], [503, "push_gateway_off"], "a server that is no gateway now takes no subscription, and says to try later");
  assert.equal((await (await app.request(`${ORIGIN}/api/health`, {}, { DB: db, APP_ORIGIN: ORIGIN })).json() as { pushGateway?: unknown }).pushGateway, false);
});

test("a device keeps a bounded number of subscriptions, and the gateway takes few new ones a minute", async t => {
  let clock = Date.parse("2026-12-12T00:00:00Z");
  const g = await gateway(t, undefined, () => clock);
  for (let index = 0; index < pushLimits.subscriptionsPerToken; index++) {
    assert.equal((await g.subscribe({ platform: "apns", token: APNS_TOKEN, key: generateVapidKeys().publicKey })).status, 201);
  }
  assert.equal((await g.subscribe({ platform: "apns", token: APNS_TOKEN, key: generateVapidKeys().publicKey })).body.code, "too_many_subscriptions");
  let created = pushLimits.subscriptionsPerToken + 1;
  let refused = 0;
  for (let index = 0; refused === 0 && index < pushLimits.createdPerMinute + 5; index++) {
    const made = await g.subscribe({ platform: "apns", token: randomBytes(32).toString("hex"), key: generateVapidKeys().publicKey });
    if (made.status === 429) refused++;
    else created++;
  }
  assert.equal(created, pushLimits.createdPerMinute);
  clock += 60_000;
  assert.equal((await g.subscribe({ platform: "apns", token: randomBytes(32).toString("hex"), key: generateVapidKeys().publicKey })).status, 201, "a minute later it takes more");
});

test("a host's push reaches the phone's provider as the ciphertext the host sent, which the phone alone opens", async t => {
  const g = await gateway(t);
  const host = generateVapidKeys();
  const receiver = phone();
  const { endpoint, id } = (await g.subscribe({ platform: "apns", token: APNS_TOKEN, key: host.publicKey, sandbox: true })).body;
  const notification = JSON.stringify({ title: "Session finished", url: "/#/s/abc.def" });
  const request = pushRequest(endpoint!, host, receiver, notification, { Urgency: "high", Topic: "c2Vzc2lvbi10b3BpYw" });
  const answer = await g.call("POST", `/push/${id}`, request);
  assert.equal(answer.status, 201, await answer.clone().text());
  assert.match(answer.headers.get("location")!, new RegExp(`^${ORIGIN}/push/${id}/messages/[A-Za-z0-9_-]+$`));
  const [sent] = g.providers.apns.sent;
  assert.deepEqual(sent!.target, { token: APNS_TOKEN, sandbox: true });
  assert.deepEqual([sent!.message.ttl, sent!.message.urgency, sent!.message.topic], [14400, "high", "c2Vzc2lvbi10b3BpYw"]);
  assert.deepEqual(Buffer.from(sent!.message.ciphertext), Buffer.from(request.body), "forwarded as it came");
  assert.equal(decrypt(sent!.message.ciphertext, receiver), notification, "the phone's key opens it");
  assert.notEqual(g.sqlite.prepare("SELECT pushed_at FROM push_subscriptions WHERE id = ?").get(id!)!.pushed_at, null);
  assert.equal(g.providers.fcm.sent.length, 0);

  const long = await g.call("POST", `/push/${id}`, pushRequest(endpoint!, host, receiver, "x", { TTL: String(400 * 24 * 3600) }));
  assert.equal(long.status, 201);
  assert.equal(g.providers.apns.sent[1]!.message.ttl, 28 * 24 * 3600, "a TTL is cut to four weeks, as APNs keeps a push");
});

test("the gateway takes a push only signed by the subscription's key, for itself, recently, and encrypted", async t => {
  const g = await gateway(t);
  const host = generateVapidKeys();
  const receiver = phone();
  const { endpoint, id } = (await g.subscribe({ platform: "fcm", token: FCM_TOKEN, key: host.publicKey })).body;
  const post = async (request: { headers: Record<string, string>; body: BodyInit }) => {
    const answer = await g.call("POST", `/push/${id}`, request);
    return { status: answer.status, code: answer.status === 201 ? "" : (await answer.json() as { code: string }).code };
  };
  const good = () => pushRequest(endpoint!, host, receiver, "hello");
  const withHeaders = (headers: Record<string, string | undefined>) => {
    const request = good();
    const merged = { ...request.headers, ...headers };
    return { ...request, headers: Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined)) as Record<string, string> };
  };
  assert.deepEqual(await post(withHeaders({ Authorization: undefined })), { status: 401, code: "vapid_required" });
  assert.deepEqual(await post(withHeaders({ Authorization: "WebPush abc" })), { status: 401, code: "vapid_required" });
  assert.deepEqual(await post(pushRequest(endpoint!, generateVapidKeys(), receiver, "hello")), { status: 403, code: "vapid_mismatch" }, "another host's key");
  const forged = vapidAuthorization(endpoint!, "mailto:x@example.com", generateVapidKeys()).replace(/k=.*$/, `k=${host.publicKey}`);
  assert.deepEqual(await post(withHeaders({ Authorization: forged })), { status: 401, code: "vapid_signature" }, "a token another key signed, claiming the subscription's key");
  assert.deepEqual(await post(pushRequest("https://elsewhere.example/push/x", host, receiver, "hello")), { status: 401, code: "vapid_audience" });
  assert.deepEqual(await post(pushRequest(endpoint!, host, receiver, "hello", {}, Math.floor(Date.now() / 1000) - 13 * 3600)), { status: 401, code: "vapid_expired" });
  const [head, claims] = vapidAuthorization(endpoint!, "mailto:x@example.com", host).match(/t=([^,]+)/)![1]!.split(".");
  assert.deepEqual(await post(withHeaders({ Authorization: `vapid t=${head}.${claims}, k=${host.publicKey}` })), { status: 401, code: "vapid_invalid" });
  assert.deepEqual(await post(withHeaders({ "Content-Encoding": "aesgcm" })), { status: 415, code: "encoding_unsupported" });
  assert.deepEqual(await post(withHeaders({ TTL: undefined })), { status: 400, code: "ttl_required" });
  assert.deepEqual(await post(withHeaders({ Urgency: "urgent" })), { status: 400, code: "urgency_invalid" });
  assert.deepEqual(await post(withHeaders({ Topic: "not a topic!" })), { status: 400, code: "topic_invalid" });
  assert.deepEqual(await post({ ...good(), body: new Uint8Array(PUSH_BODY_BYTES + 1) }), { status: 413, code: "push_too_large" });
  assert.deepEqual(await post({ ...good(), body: new Uint8Array(50) }), { status: 400, code: "push_invalid" });
  assert.equal(g.providers.fcm.sent.length, 0, "nothing refused was forwarded");
  assert.deepEqual(await post(good()), { status: 201, code: "" });
  assert.equal((await g.call("POST", `/push/${"A".repeat(43)}`, good())).status, 404);
  assert.equal((await g.call("POST", "/push/short", good())).status, 404);
});

test("a device its provider says is gone is forgotten, and the host told so; a failure is the provider's", async t => {
  const g = await gateway(t);
  const host = generateVapidKeys();
  const receiver = phone();
  const { endpoint, id } = (await g.subscribe({ platform: "apns", token: APNS_TOKEN, key: host.publicKey })).body;
  g.providers.apns.next = { kind: "failed", reason: "TooManyRequests" };
  const failed = await g.call("POST", `/push/${id}`, pushRequest(endpoint!, host, receiver, "a"));
  assert.equal(failed.status, 502);
  assert.match((await failed.json() as { error: string }).error, /TooManyRequests/);
  g.providers.apns.next = { kind: "gone", reason: "Unregistered" };
  assert.equal((await g.call("POST", `/push/${id}`, pushRequest(endpoint!, host, receiver, "a"))).status, 410, "a host forgets a subscription on 410");
  assert.equal(g.sqlite.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get()!.n, 0);
  const after = await g.call("POST", `/push/${id}`, pushRequest(endpoint!, host, receiver, "a"));
  assert.deepEqual([after.status, (await after.json() as { code: string }).code], [404, "no_subscription"], "and a push to it afterwards is told there is none");
});

test("a server that is no push gateway now answers 503, which a host keeps subscriptions through, and never 404 or 410", async t => {
  const g = await gateway(t);
  const host = generateVapidKeys();
  const receiver = phone();
  const { endpoint, id } = (await g.subscribe({ platform: "apns", token: APNS_TOKEN, key: host.publicKey })).body;
  g.env.PUSH = undefined;
  for (const [method, path, init] of [
    ["POST", `/push/${id}`, pushRequest(endpoint!, host, receiver, "a")],
    ["POST", `/push/${"A".repeat(43)}`, pushRequest(endpoint!, host, receiver, "a")],
    ["DELETE", `/push/${id}`, {}],
    ["POST", "/push/subscriptions", { json: { platform: "apns", token: APNS_TOKEN, key: host.publicKey } }],
  ] as const) {
    const answer = await g.call(method, path, init);
    assert.deepEqual([answer.status, (await answer.json() as { code: string }).code], [503, "push_gateway_off"], `${method} ${path}`);
  }
  assert.equal(g.sqlite.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get()!.n, 1, "nothing was removed while it was off");
  assert.equal(g.providers.apns.sent.length, 0);
  g.env.PUSH = g.push;
  assert.equal((await g.call("POST", `/push/${id}`, pushRequest(endpoint!, host, receiver, "a"))).status, 201, "turned on again, it pushes to the same address");
});

test("a host forgets a gateway's subscription only on its 410 or its no_subscription, and a browser's on its push service's 404 or 410", async () => {
  const id = "C".repeat(43);
  const gateways = pushGateways(undefined);
  const atGateway = `https://push.pikibun.com/push/${id}`;
  const atBrowser = "https://fcm.googleapis.com/fcm/send/abc";
  assert.deepEqual([pushGatewayEndpoint(atGateway, gateways), pushGatewayEndpoint(atBrowser, gateways), pushGatewayEndpoint(`https://push.team.example/push/${id}`, gateways)], [true, false, false]);
  for (const [answer, gone] of [
    [{ status: 410 }, true], [{ status: 404, code: "no_subscription" }, true], [{ status: 404 }, false], [{ status: 404, code: "not_found" }, false],
    [{ status: 503, code: "push_gateway_off" }, false], [{ status: 502 }, false], [{ status: 429 }, false], [{ status: 201 }, false],
  ] as const) assert.equal(pushSubscriptionGone(atGateway, answer, gateways), gone, `a gateway's ${JSON.stringify(answer)}`);
  for (const [answer, gone] of [[{ status: 410 }, true], [{ status: 404 }, true], [{ status: 503 }, false], [{ status: 201 }, false]] as const) {
    assert.equal(pushSubscriptionGone(atBrowser, answer, gateways), gone, `a push service's ${JSON.stringify(answer)}`);
  }
  assert.deepEqual(await readPushAnswer(Response.json({ error: "There is no such subscription.", code: "no_subscription" }, { status: 404 })), { status: 404, code: "no_subscription" });
  assert.deepEqual(await readPushAnswer(new Response("<html>Not Found</html>", { status: 404, headers: { "Content-Type": "text/html" } })), { status: 404 }, "a proxy's page says no code");
  assert.deepEqual(await readPushAnswer(Response.json({ code: "no_subscription", more: "x".repeat(5000) }, { status: 404 })), { status: 404 }, "a long answer isn't read through");
  assert.deepEqual(await readPushAnswer(Response.json({ code: ["no_subscription"] }, { status: 404 })), { status: 404 });
  assert.deepEqual(await readPushAnswer(Response.json({ code: "no_subscription" }, { status: 503 })), { status: 503 }, "only a 404's answer is read");
});

test("a host keeps a phone's subscription through a gateway that is off or a bare 404 at its address, and forgets it when the gateway says it is gone", async t => {
  const previous = process.env[PUSH_GATEWAYS_ENV];
  process.env[PUSH_GATEWAYS_ENV] = new URL(ORIGIN).hostname;
  t.after(() => { if (previous === undefined) delete process.env[PUSH_GATEWAYS_ENV]; else process.env[PUSH_GATEWAYS_ENV] = previous; });
  const g = await gateway(t);
  const directory = await mkdtemp(join(tmpdir(), "push-gateway-host-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "mesh"));
  const [person, device, laptop] = ["p", "a", "l"].map(seed => seed.repeat(43)) as [string, string, string];
  const devices = [{ key: device, kind: "app" }, { key: laptop, kind: "host" }];
  const logs = { device: laptop, me: async () => ({ person, state: { devices } }), store: { user: async () => ({ devices, settings: {} }) } } as unknown as MeshLogs;
  const browserEndpoint = "https://fcm.googleapis.com/fcm/send/ana-browser";
  let browserStatus = 201;
  let atGateway: (() => Response) | undefined;
  const send: PushSend = async (endpoint, request) => {
    if (endpoint === browserEndpoint) return { status: browserStatus };
    return readPushAnswer(atGateway?.() ?? await app.request(endpoint, { method: "POST", headers: request.headers, body: request.body }, g.env));
  };
  const notifications = new HostNotifications(join(directory, "mesh"), logs, undefined, Date.now, new FailureLog(() => {}),
    { reads: async () => true, described: async () => undefined, shares: async () => undefined, off: async () => false }, send);
  const config = async () => await notifications.perform("notify-config", undefined, device) as { webPushKey: string; devices: { id: string }[] };
  const listed = async () => (await config()).devices.map(item => item.id).sort();
  const pushed = async () => (await notifications.perform("notify-test", {}, device) as { web: number }).web;
  const keep = async (endpoint: string) => {
    const receiver = phone();
    return (await notifications.perform("notify-subscribe", { endpoint, keys: { p256dh: receiver.p256dh, auth: receiver.auth }, name: "Phone" }, device) as { device: { id: string } }).device.id;
  };
  const { webPushKey } = await config();
  const onGateway = async (platform: "apns" | "fcm", token: string) => (await g.subscribe({ platform, token, key: webPushKey })).body as { id: string; endpoint: string };
  const kept = await onGateway("apns", APNS_TOKEN);
  const removed = await onGateway("apns", "b2".repeat(32));
  const unregistered = await onGateway("fcm", FCM_TOKEN);
  const ids = { kept: await keep(kept.endpoint), removed: await keep(removed.endpoint), unregistered: await keep(unregistered.endpoint), browser: await keep(browserEndpoint) };
  const all = Object.values(ids).sort();
  assert.equal(await pushed(), 4, "the gateway takes the host's pushes for each phone, as a push service does for the browser");
  assert.deepEqual([g.providers.apns.sent.length, g.providers.fcm.sent.length], [2, 1]);

  g.env.PUSH = undefined;
  assert.equal(await pushed(), 1, "a gateway that is off delivers nothing");
  assert.deepEqual(await listed(), all, "and its phones are kept");
  g.env.PUSH = g.push;
  for (const page of [
    () => new Response("<html><body>404 Not Found</body></html>", { status: 404, headers: { "Content-Type": "text/html" } }),
    () => new Response(null, { status: 404 }),
    () => Response.json({ error: "This server is no push gateway.", code: "not_found" }, { status: 404 }),
  ]) {
    atGateway = page;
    assert.equal(await pushed(), 1);
    assert.deepEqual(await listed(), all, "a 404 at a gateway's address that isn't the gateway's no_subscription forgets no phone");
  }
  atGateway = undefined;

  browserStatus = 404;
  assert.equal(await pushed(), 3, "the gateway is back");
  assert.deepEqual(await listed(), [ids.kept, ids.removed, ids.unregistered].sort(), "a browser's push service's 404 still forgets the browser");

  assert.equal((await g.call("DELETE", `/push/${removed.id}`)).status, 204);
  g.providers.fcm.next = { kind: "gone", reason: "UNREGISTERED" };
  assert.equal(await pushed(), 1);
  assert.deepEqual(await listed(), [ids.kept], "a subscription the gateway has no more (no_subscription), or whose device is gone (410), is forgotten");
  assert.equal(await pushed(), 1, "and the phone it still has is pushed to");
});

test("one address makes a bounded number of subscriptions an hour, an IPv6 network counting as one", async t => {
  let clock = Date.parse("2026-12-12T00:00:00Z");
  const g = await gateway(t, undefined, () => clock);
  const fresh = () => ({ platform: "apns", token: randomBytes(32).toString("hex"), key: generateVapidKeys().publicKey });
  g.env.CLIENT_ADDRESS = "203.0.113.9";
  for (let index = 0; index < pushLimits.createdPerAddress; index++) assert.equal((await g.subscribe(fresh())).status, 201);
  const refused = await g.subscribe(fresh());
  assert.deepEqual([refused.status, refused.body.code], [429, "rate_limited"]);
  g.env.CLIENT_ADDRESS = "203.0.113.10";
  assert.equal((await g.subscribe(fresh())).status, 201, "another address has its own");
  g.env.CLIENT_ADDRESS = "2001:db8:1:2::1";
  for (let index = 0; index < pushLimits.createdPerAddress; index++) assert.equal((await g.subscribe(fresh())).status, 201);
  g.env.CLIENT_ADDRESS = "2001:db8:1:2:abcd::7";
  assert.equal((await g.subscribe(fresh())).status, 429, "an IPv6 /64 is one address");
  g.env.CLIENT_ADDRESS = "203.0.113.9";
  const known = await g.subscribe({ platform: "apns", token: APNS_TOKEN, key: generateVapidKeys().publicKey });
  assert.equal(known.status, 429);
  clock += pushLimits.addressWindowMs;
  assert.equal((await g.subscribe(fresh())).status, 201, "an hour later it takes more");
  const windows = new Map<string, Window>();
  for (let index = 0; index < pushLimits.tracked + 50; index++) assert.equal(counted(windows, `k${index}`, clock, pushLimits.addressWindowMs, 1), true);
  assert.equal(windows.size, pushLimits.tracked, "with every window still live, the oldest gives way");
  assert.equal(windows.has("k0"), false);
  assert.equal(counted(windows, `k${pushLimits.tracked + 49}`, clock, pushLimits.addressWindowMs, 1), false, "the newest keep counting");
  assert.equal(addressKey("2001:DB8:0001:0002:0:0:0:1"), "2001:db8:1:2::/64");
  assert.equal(addressKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(addressKey("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(addressKey("198.51.100.4"), "198.51.100.4");
});

test("a subscription that neither its phone nor a push renewed in 30 days is removed, and one being made twice at once is one", async t => {
  let clock = Date.parse("2026-12-12T00:00:00Z");
  const g = await gateway(t, undefined, () => clock);
  const host = generateVapidKeys();
  const receiver = phone();
  const quiet = (await g.subscribe({ platform: "apns", token: APNS_TOKEN, key: generateVapidKeys().publicKey })).body.id!;
  const renewed = (await g.subscribe({ platform: "apns", token: APNS_TOKEN, key: host.publicKey })).body;
  const pushed = (await g.subscribe({ platform: "fcm", token: FCM_TOKEN, key: host.publicKey })).body;
  clock += 20 * 24 * 3600_000;
  assert.equal((await g.subscribe({ platform: "apns", token: APNS_TOKEN, key: host.publicKey })).status, 200, "the phone subscribing again renews it");
  assert.equal((await g.call("POST", `/push/${pushed.id}`, pushRequest(pushed.endpoint!, host, receiver, "a", {}, Math.floor(clock / 1000)))).status, 201, "and so does a push");
  clock += 11 * 24 * 3600_000;
  await g.subscribe({ platform: "fcm", token: `${FCM_TOKEN}2`, key: host.publicKey });
  const ids = (g.sqlite.prepare("SELECT id FROM push_subscriptions").all() as { id: string }[]).map(row => row.id);
  assert.equal(ids.includes(quiet), false, "31 days unseen: removed");
  assert.equal(ids.includes(renewed.id!), true);
  assert.equal(ids.includes(pushed.id!), true);

  const key = generateVapidKeys().publicKey;
  let raced = false;
  g.setBeforeQuery(sql => {
    if (raced || !/^INSERT INTO push_subscriptions/.test(sql)) return;
    raced = true;
    g.sqlite.prepare("INSERT INTO push_subscriptions (id, platform, token, vapid_key, sandbox, created_at, seen_at) VALUES (?, 'apns', ?, ?, 0, 'x', 'x')").run("R".repeat(43), APNS_TOKEN, key);
  });
  const made = await g.subscribe({ platform: "apns", token: APNS_TOKEN, key });
  g.setBeforeQuery();
  assert.equal(raced, true);
  assert.deepEqual([made.status, made.body.id], [200, "R".repeat(43)], "the second of two at once gets the first's address, not an error");
});

test("the client's address is the socket's, or the last hop the trusted proxy added", () => {
  const request = (remoteAddress: string | undefined, forwardedFor?: string) => ({ socket: { remoteAddress }, headers: forwardedFor === undefined ? {} : { "x-forwarded-for": forwardedFor } }) as never;
  assert.equal(clientAddress(request("198.51.100.7"), false), "198.51.100.7");
  assert.equal(clientAddress(request("::ffff:198.51.100.7"), false), "198.51.100.7");
  assert.equal(clientAddress(request("10.0.0.2", "1.2.3.4, 203.0.113.5"), false), "10.0.0.2", "a header is believed only behind a trusted proxy");
  assert.equal(clientAddress(request("10.0.0.2", "1.2.3.4, 203.0.113.5"), true), "203.0.113.5", "whose own hop is the last, whatever the client wrote before it");
  assert.equal(clientAddress(request("10.0.0.2"), true), "10.0.0.2");
  assert.equal(clientAddress(request(undefined), false), undefined);
});

test("a subscription takes a bounded number of pushes, and its address removes it", async t => {
  let clock = Date.parse("2026-12-12T00:00:00Z");
  const g = await gateway(t, undefined, () => clock);
  const host = generateVapidKeys();
  const receiver = phone();
  const { endpoint, id } = (await g.subscribe({ platform: "fcm", token: FCM_TOKEN, key: host.publicKey })).body;
  const nowSeconds = () => Math.floor(clock / 1000);
  for (let index = 0; index < pushLimits.pushesPerWindow; index++) {
    assert.equal((await g.call("POST", `/push/${id}`, pushRequest(endpoint!, host, receiver, "a", {}, nowSeconds()))).status, 201);
  }
  assert.equal((await g.call("POST", `/push/${id}`, pushRequest(endpoint!, host, receiver, "a", {}, nowSeconds()))).status, 429);
  clock += pushLimits.windowMs;
  assert.equal((await g.call("POST", `/push/${id}`, pushRequest(endpoint!, host, receiver, "a", {}, nowSeconds()))).status, 201);
  assert.equal((await g.call("DELETE", `/push/${id}`)).status, 204);
  assert.equal((await g.call("DELETE", `/push/${id}`)).status, 404);
});

test("hosts send to the four browsers' push services, push.pikibun.com, and the gateways their operator names", () => {
  const id = "B".repeat(43);
  assert.deepEqual(pushGateways(undefined), ["push.pikibun.com"]);
  assert.deepEqual(pushGateways(" https://Push.Team.example/ , bad name, push.pikibun.com,"), ["push.pikibun.com", "push.team.example"]);
  assert.equal(allowedPushEndpoint(`https://push.pikibun.com/push/${id}`, pushGateways(undefined)), true);
  assert.equal(allowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc", []), true, "the browsers' services stay");
  for (const refused of [
    `https://push.team.example/push/${id}`, `http://push.pikibun.com/push/${id}`, `https://push.pikibun.com:8443/push/${id}`,
    `https://push.pikibun.com/push/${id}?to=elsewhere`, `https://push.pikibun.com/other/${id}`, `https://push.pikibun.com/push/short`,
    `https://user@push.pikibun.com/push/${id}`, `https://evil.push.pikibun.com.example/push/${id}`,
  ]) assert.equal(allowedPushEndpoint(refused, pushGateways(undefined)), false, refused);
  assert.equal(allowedPushEndpoint(`https://push.team.example/push/${id}`, pushGateways("push.team.example")), true);
});

function jwtParts(token: string) {
  const [head, claims, signature] = token.split(".");
  return { head: JSON.parse(Buffer.from(head!, "base64url").toString()), claims: JSON.parse(Buffer.from(claims!, "base64url").toString()), signed: `${head}.${claims}`, signature: Buffer.from(signature!, "base64url") };
}

test("APNs: an alert the phone's extension opens, sent over HTTP/2 with a provider token, and Apple's answers read", async t => {
  const answers: { status: number; reason?: string }[] = [];
  const seen: { headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer();
  server.on("stream", (stream, headers) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      seen.push({ headers, body: Buffer.concat(chunks).toString() });
      const answer = answers.shift() ?? { status: 200 };
      stream.respond({ [constants.HTTP2_HEADER_STATUS]: answer.status, "content-type": "application/json" });
      stream.end(answer.reason ? JSON.stringify({ reason: answer.reason }) : undefined);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const sessions = new Set<ServerHttp2Session>();
  server.on("session", session => sessions.add(session));
  t.after(() => new Promise<void>(resolve => {
    for (const session of sessions) session.destroy();
    server.close(() => resolve());
  }));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  let clock = Date.parse("2026-12-12T00:00:00Z");
  const apns = new ApnsProvider({ keyId: "ABCDE12345", teamId: "TEAM123456", topic: "com.pikibun.app", key: privateKey, origins: { production: origin, sandbox: origin }, now: () => clock });
  const message: PushMessage = { ciphertext: new Uint8Array([1, 2, 3, 250]), ttl: 3600, urgency: "normal", topic: "topic1" };

  assert.deepEqual(await apns.send({ token: APNS_TOKEN, sandbox: false }, message), { kind: "sent" });
  const first = seen[0]!;
  assert.equal(first.headers[":path"], `/3/device/${APNS_TOKEN}`);
  assert.deepEqual([first.headers["apns-topic"], first.headers["apns-push-type"], first.headers["apns-priority"], first.headers["apns-collapse-id"]], ["com.pikibun.app", "alert", "10", "topic1"]);
  assert.equal(first.headers["apns-expiration"], String(Math.floor(clock / 1000) + 3600));
  assert.deepEqual(JSON.parse(first.body), { aps: { alert: PUSH_ALERT, "mutable-content": 1, sound: "default" }, pikibun: { v: 1, p: Buffer.from(message.ciphertext).toString("base64url") } });
  const token = jwtParts(String(first.headers.authorization).replace(/^bearer /, ""));
  assert.deepEqual(token.head, { alg: "ES256", kid: "ABCDE12345" });
  assert.deepEqual(token.claims, { iss: "TEAM123456", iat: Math.floor(clock / 1000) });
  assert.equal(verify("sha256", Buffer.from(token.signed), { key: publicKey, dsaEncoding: "ieee-p1363" }, token.signature), true);

  answers.push({ status: 410, reason: "Unregistered" }, { status: 400, reason: "BadDeviceToken" }, { status: 400, reason: "BadPriority" }, { status: 429, reason: "TooManyRequests" });
  assert.deepEqual(await apns.send({ token: APNS_TOKEN, sandbox: false }, { ...message, urgency: "low", ttl: 0 }), { kind: "gone", reason: "Unregistered" });
  assert.deepEqual([seen[1]!.headers["apns-priority"], seen[1]!.headers["apns-expiration"]], ["5", "0"]);
  assert.deepEqual(await apns.send({ token: APNS_TOKEN, sandbox: true }, message), { kind: "gone", reason: "BadDeviceToken" });
  assert.deepEqual(await apns.send({ token: APNS_TOKEN, sandbox: true }, message), { kind: "failed", reason: "BadPriority" });
  assert.deepEqual(await apns.send({ token: APNS_TOKEN, sandbox: true }, message), { kind: "failed", reason: "TooManyRequests" });
  assert.equal(seen[4]!.headers.authorization, first.headers.authorization, "the provider token is kept between pushes");
  clock += 41 * 60_000;
  await apns.send({ token: APNS_TOKEN, sandbox: false }, message);
  assert.notEqual(seen[5]!.headers.authorization, first.headers.authorization, "and made again after 40 minutes, inside Apple's hour");
  answers.push({ status: 403, reason: "ExpiredProviderToken" });
  await apns.send({ token: APNS_TOKEN, sandbox: false }, message);
  clock += 1000;
  await apns.send({ token: APNS_TOKEN, sandbox: false }, message);
  assert.notEqual(seen[7]!.headers.authorization, seen[6]!.headers.authorization, "a token Apple calls expired is made again at once");

  const probe = createNetServer();
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
  const closed = `http://127.0.0.1:${(probe.address() as AddressInfo).port}`;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const nowhere = new ApnsProvider({ keyId: "ABCDE12345", teamId: "TEAM123456", topic: "com.pikibun.app", key: privateKey, origins: { production: closed, sandbox: closed } });
  const unreachable = await nowhere.send({ token: APNS_TOKEN, sandbox: false }, message);
  assert.equal(unreachable.kind, "failed");
  assert.match((unreachable as { reason: string }).reason, /couldn't be reached.*ECONNREFUSED/, "a connection refused fails at once, not at the timeout");
  await Promise.all([apns.close(), nowhere.close()]);
});

test("FCM: a data message with the ciphertext, sent with a service account's token, and Google's answers read", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const calls: { url: string; init: RequestInit }[] = [];
  const replies: Response[] = [];
  let clock = Date.parse("2026-12-12T00:00:00Z");
  const fake: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), init: init! });
    if (String(url).endsWith("/token")) return Response.json({ access_token: `access-${calls.length}`, expires_in: 3600 });
    return replies.shift() ?? Response.json({ name: "projects/p/messages/1" });
  };
  const fcm = new FcmProvider({ projectId: "pikibun-app", clientEmail: "push@pikibun-app.iam.gserviceaccount.com", key: privateKey, fetch: fake, tokenUrl: "https://oauth.example/token", now: () => clock });
  const message: PushMessage = { ciphertext: new Uint8Array([9, 8, 7]), ttl: 600, urgency: "high", topic: "t1" };
  assert.deepEqual(await fcm.send({ token: FCM_TOKEN, sandbox: false }, message), { kind: "sent" });
  const grant = new URLSearchParams(String(calls[0]!.init.body));
  assert.equal(grant.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const assertion = jwtParts(grant.get("assertion")!);
  assert.deepEqual(assertion.claims, { iss: "push@pikibun-app.iam.gserviceaccount.com", scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth.example/token", iat: clock / 1000, exp: clock / 1000 + 3600 });
  assert.equal(verify("sha256", Buffer.from(assertion.signed), publicKey as KeyObject, assertion.signature), true);
  assert.equal(calls[1]!.url, "https://fcm.googleapis.com/v1/projects/pikibun-app/messages:send");
  assert.equal((calls[1]!.init.headers as Record<string, string>).authorization, "Bearer access-1");
  assert.deepEqual(JSON.parse(String(calls[1]!.init.body)), { message: { token: FCM_TOKEN, data: { pikibun: "1", p: "CQgH" }, android: { priority: "HIGH", ttl: "600s", collapse_key: "t1" } } });

  replies.push(Response.json({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }, { status: 404 }),
    Response.json({ error: { status: "NOT_FOUND" } }, { status: 404 }),
    Response.json({ error: { status: "INVALID_ARGUMENT", details: [{ errorCode: "INVALID_ARGUMENT" }] } }, { status: 400 }),
    Response.json({ error: { status: "UNAUTHENTICATED" } }, { status: 401 }));
  assert.deepEqual(await fcm.send({ token: FCM_TOKEN, sandbox: false }, { ...message, urgency: "normal", topic: undefined }), { kind: "gone", reason: "UNREGISTERED" });
  assert.deepEqual(JSON.parse(String(calls[2]!.init.body)).message.android, { priority: "NORMAL", ttl: "600s" });
  assert.deepEqual(await fcm.send({ token: FCM_TOKEN, sandbox: false }, message), { kind: "failed", reason: "NOT_FOUND" },
    "a 404 that isn't the token's, such as a wrong project, forgets no phone");
  assert.deepEqual(await fcm.send({ token: FCM_TOKEN, sandbox: false }, message), { kind: "failed", reason: "INVALID_ARGUMENT" });
  assert.equal(calls.filter(call => call.url.endsWith("/token")).length, 1, "the access token is kept until it nears its end");
  assert.deepEqual(await fcm.send({ token: FCM_TOKEN, sandbox: false }, message), { kind: "failed", reason: "UNAUTHENTICATED" });
  await fcm.send({ token: FCM_TOKEN, sandbox: false }, message);
  assert.equal(calls.filter(call => call.url.endsWith("/token")).length, 2, "Google refusing it gets a new one");

  const refusing = new FcmProvider({ projectId: "p", clientEmail: "e", key: privateKey, fetch: async () => Response.json({ error: "invalid_grant" }, { status: 400 }) });
  assert.deepEqual(await refusing.send({ token: FCM_TOKEN, sandbox: false }, message), { kind: "failed", reason: "Google refused the service account (400)" });
});

test("the push gateway is configured by HUB_PUSH with APNs, FCM or both, and refuses half a configuration", async t => {
  const directory = await mkdtemp(join(tmpdir(), "push-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "pem", type: "pkcs8" });
  const otherCurve = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey.export({ format: "pem", type: "pkcs8" });
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" });
  const files = { p8: join(directory, "AuthKey.p8"), p384: join(directory, "p384.p8"), account: join(directory, "account.json"), notAccount: join(directory, "other.json") };
  await writeFile(files.p8, ec);
  await writeFile(files.p384, otherCurve);
  await writeFile(files.account, JSON.stringify({ type: "service_account", project_id: "pikibun-app", client_email: "push@pikibun-app.iam.gserviceaccount.com", private_key: rsa }));
  await writeFile(files.notAccount, JSON.stringify({ type: "authorized_user" }));
  const apnsEnv = { APNS_KEY_FILE: files.p8, APNS_KEY_ID: "ABCDE12345", APNS_TEAM_ID: "TEAM123456" };
  const https = "https://push.example";

  assert.equal(pushConfig({}, https), undefined);
  const both = pushConfig({ HUB_PUSH: "on", ...apnsEnv, FCM_SERVICE_ACCOUNT_FILE: files.account }, https)!;
  assert.deepEqual([both.apns?.topic, both.apns?.keyId, both.fcm?.projectId, both.fcm?.clientEmail], ["com.pikibun.app", "ABCDE12345", "pikibun-app", "push@pikibun-app.iam.gserviceaccount.com"]);
  assert.equal(pushConfig({ HUB_PUSH: "on", ...apnsEnv, APNS_TOPIC: "dev.team.pikibun" }, https)!.apns!.topic, "dev.team.pikibun");
  for (const [env, message] of [
    [{ HUB_PUSH: "yes" }, /HUB_PUSH must be/],
    [{ ...apnsEnv }, /set HUB_PUSH=on/],
    [{ FCM_SERVICE_ACCOUNT_FILE: files.account }, /set HUB_PUSH=on/],
    [{ HUB_PUSH: "on" }, /needs APNs .* or FCM/],
    [{ HUB_PUSH: "on", APNS_KEY_FILE: files.p8 }, /together/],
    [{ HUB_PUSH: "on", ...apnsEnv, APNS_KEY_ID: "short" }, /ten letters and digits/],
    [{ HUB_PUSH: "on", ...apnsEnv, APNS_TOPIC: "not a bundle" }, /bundle ID/],
    [{ HUB_PUSH: "on", ...apnsEnv, APNS_KEY_FILE: files.p384 }, /P-256/],
    [{ HUB_PUSH: "on", ...apnsEnv, APNS_KEY_FILE: join(directory, "missing.p8") }, /APNS_KEY_FILE/],
    [{ HUB_PUSH: "on", FCM_SERVICE_ACCOUNT_FILE: files.notAccount }, /service account's JSON key/],
  ] as [NodeJS.ProcessEnv, RegExp][]) assert.throws(() => pushConfig(env, https), (error: unknown) => error instanceof ConfigurationError && message.test(error.message), JSON.stringify(env));
  assert.throws(() => pushConfig({ HUB_PUSH: "on", ...apnsEnv }, "http://localhost:8787"), /https APP_ORIGIN/);
});
