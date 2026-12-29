import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { askNotifications } from "../../../../packages/shared/src/mesh-asks.js";
import { MeshError, type MeshAsked, type MeshEndpoint } from "../../../../packages/shared/src/mesh-endpoint.js";
import type { MeshLogs } from "../../../../packages/shared/src/mesh-logs.js";
import { deviceStanding } from "../../../../packages/shared/src/mesh-sessions.js";
import type { MeshNotificationRequest, MeshOwnAction, MeshResponse } from "../../../../packages/shared/src/mesh.js";
import {
  activityNotification, defaultNotificationPreferences, heardPreferences, MAX_HANDLED_NOTIFICATIONS, NOTIFICATION_FEED_RETENTION_MS, notificationPath, notificationText, notificationWanted, parseNotificationPreferences, sentPreferences,
  type NotificationKind, type NotificationPayload, type NotificationPreferences,
} from "../../../../packages/shared/src/notifications.js";
import type { SessionActivity } from "../../../../packages/shared/src/types.js";
import type { UserDevice } from "../../../../packages/shared/src/user-log.js";
import { PEER_OFF } from "../../../../packages/shared/src/mesh-peers.js";
import type { FailureLog } from "../failure-log.js";
import { RunnerError } from "../protocol.js";
import type { HostedSession } from "./runtime.js";
import { StateSeal } from "./sealed.js";
import {
  allowedPushEndpoint, encryptPushPayload, generateVapidKeys, pushSubscriptionGone, readPushAnswer, vapidAuthorization, validP256Point, validVapidKeys, type PushAnswer, type VapidKeys,
} from "./web-push.js";

const STATE_FILE = "notifications.json";
const MENTION_TEXT = 200;
const FEED_LIMIT = 50;
const FEED_KEPT = 100;
const PEOPLE_KEPT = 1000;
const SUBSCRIPTIONS = 20;
const SENDER_WINDOW_MS = 24 * 60 * 60 * 1000;
const PUSH_TIMEOUT_MS = 10_000;
const TOLD_HOSTS = 8;
const TOLD_TIMEOUT_MS = 10_000;
const TOLD_WINDOW_MS = 10 * 60_000;
const TOLD_MOST = 30;
const CONTACT_ENV = "PIKIBUN_WEB_PUSH_CONTACT";
const CONTACT = "https://github.com/OpenCara/pikibun";
const FEED_CURSOR = /^[0-9a-z]{10}-[A-Za-z0-9_-]{0,12}$/;
const NOTIFICATION_ID = /^[0-9a-z]{10}-[A-Za-z0-9_-]{12}$/;
const SUBSCRIPTION_ID = /^[A-Za-z0-9_-]{16}$/;
const HOSTED_SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const LOG_ID = /^[A-Za-z0-9_-]{43}$/;
export const OWN_NOTIFICATIONS: readonly MeshOwnAction[] = ["notify-config", "notify-preferences", "notify-subscribe", "notify-unsubscribe", "notify-test"];

export interface FeedItem {
  id: string;
  kind: NotificationKind;
  session?: string;
  title: string;
  workspace: string;
  createdAt: string;
  text?: string;
  room?: string;
  taken?: true;
  log?: string;
}

export interface Mention {
  people: readonly string[];
  author: string;
  text: string;
  workspace: string;
  log: string;
}

interface Told { kind: NotificationKind; title: string; workspace: string; session?: string; room?: string; text?: string }

interface Subscription {
  id: string;
  device: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  name: string | null;
  createdAt: string;
}

interface Kept {
  vapid?: VapidKeys;
  preferences: NotificationPreferences;
  preferencesAt: string;
  subscriptions: Subscription[];
}

export type PushSend = (endpoint: string, request: { headers: Record<string, string>; body: Uint8Array<ArrayBuffer> }) => Promise<PushAnswer>;

export interface NotifiedHost {
  reads(person: string, session: HostedSession): Promise<boolean>;
  described(session: HostedSession): Promise<{ title: string; workspace: string; log: string } | undefined>;
  shares(person: string, workspace: string): Promise<string | undefined>;
  off(person: string, device: string, log: string): Promise<boolean>;
}

const fetchSend: PushSend = async (endpoint, request) => {
  const response = await fetch(endpoint, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(PUSH_TIMEOUT_MS), headers: request.headers, body: request.body });
  return readPushAnswer(response);
};

function fields(value: unknown, known: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.keys(value).every(key => known.includes(key)) ? value as Record<string, unknown> : undefined;
}

const plain = (value: unknown, most: number): string => (typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, most).trim() : "");

const feedTime = (at: number) => Math.max(0, Math.floor(at)).toString(36).padStart(10, "0");

function keptSubscription(value: unknown): Subscription | undefined {
  const item = fields(value, ["id", "device", "endpoint", "p256dh", "auth", "name", "createdAt"]);
  if (!item || typeof item.id !== "string" || !SUBSCRIPTION_ID.test(item.id) || typeof item.device !== "string" || !LOG_ID.test(item.device) || typeof item.endpoint !== "string"
    || !allowedPushEndpoint(item.endpoint) || typeof item.p256dh !== "string" || !validP256Point(item.p256dh) || typeof item.auth !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(item.auth)
    || (item.name !== null && typeof item.name !== "string") || typeof item.createdAt !== "string") return undefined;
  return { id: item.id, device: item.device, endpoint: item.endpoint, p256dh: item.p256dh, auth: item.auth, name: item.name === null ? null : plain(item.name, 100) || null, createdAt: item.createdAt };
}

export class HostNotifications {
  readonly #feeds = new Map<string, FeedItem[]>();
  readonly #activities = new Map<string, SessionActivity>();
  readonly #senders = new Map<string, { person: string; at: number }>();
  readonly #told = new Map<string, number[]>();
  readonly #send: PushSend;
  readonly #contact: string;
  #kept?: Promise<Kept>;
  #saving: Promise<unknown> = Promise.resolve();

  constructor(private readonly directory: string, private readonly logs: MeshLogs, private readonly endpoint: MeshEndpoint | undefined, private readonly now: () => number,
    private readonly failures: FailureLog, private readonly host: NotifiedHost, send?: PushSend) {
    this.#send = send ?? fetchSend;
    const contact = process.env[CONTACT_ENV]?.trim();
    this.#contact = contact && /^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(contact) ? contact : CONTACT;
  }

  async #load(): Promise<Kept> {
    this.#kept ??= (async () => {
      const kept: Kept = { preferences: { ...defaultNotificationPreferences }, preferencesAt: new Date(0).toISOString(), subscriptions: [] };
      const text = await readFile(join(this.directory, STATE_FILE), "utf8").catch(() => undefined);
      if (text === undefined) return kept;
      const opened = await StateSeal.for(dirname(this.directory)).open(STATE_FILE, text);
      try {
        const input = JSON.parse(opened) as Record<string, unknown> | null;
        if (input?.version !== 1) return kept;
        if (validVapidKeys(input.vapid)) kept.vapid = { publicKey: input.vapid.publicKey, privateKey: input.vapid.privateKey };
        const preferences = parseNotificationPreferences(input.preferences);
        if (preferences && typeof input.preferencesAt === "string" && Number.isFinite(Date.parse(input.preferencesAt))) {
          kept.preferences = preferences;
          kept.preferencesAt = input.preferencesAt;
        }
        for (const item of Array.isArray(input.subscriptions) ? input.subscriptions.slice(-SUBSCRIPTIONS) : []) {
          const subscription = keptSubscription(item);
          if (subscription && !kept.subscriptions.some(other => other.endpoint === subscription.endpoint)) kept.subscriptions.push(subscription);
        }
      } catch { }
      return kept;
    })();
    return this.#kept;
  }

  async #save(change: (kept: Kept) => void): Promise<Kept> {
    const done = this.#saving.then(async () => {
      const kept = await this.#load();
      change(kept);
      await StateSeal.for(dirname(this.directory)).write(join(this.directory, STATE_FILE), JSON.stringify({ version: 1, ...kept }), "replace");
      return kept;
    });
    this.#saving = done.catch(() => {});
    return done;
  }

  async #vapid(): Promise<VapidKeys> {
    const kept = await this.#load();
    if (kept.vapid) return kept.vapid;
    return (await this.#save(next => { next.vapid ??= generateVapidKeys(); })).vapid!;
  }

  sent(session: string, person: string): void {
    this.#senders.set(session, { person, at: this.now() });
    if (this.#senders.size > 4096) for (const [id, sender] of this.#senders) if (this.now() - sender.at > SENDER_WINDOW_MS) this.#senders.delete(id);
  }

  activity(session: HostedSession, activity: SessionActivity): void {
    const previous = this.#activities.get(session.id);
    this.#activities.set(session.id, activity);
    const kind = activityNotification(previous, activity);
    if (!kind) return;
    void this.#notify(session, kind).catch(error => this.failures.report(`Session ${session.id}: telling its people that it ${kind === "approval" ? "waits for them" : kind} failed`, error));
  }

  async mentioned(mention: Mention): Promise<void> {
    const people = [...new Set(mention.people)].filter(person => person !== mention.author);
    if (!people.length) return;
    const title = plain((await this.logs.store.user(mention.author))?.settings.name, 60) || "A member";
    for (const person of people) {
      const item = this.#record(person, "mention", { title, workspace: mention.workspace, text: plain(mention.text, MENTION_TEXT), room: mention.log, log: mention.log });
      void this.#push(person, item, mention.log).catch(error => this.failures.report("Pushing a mention in a room failed", error));
    }
  }

  async #notify(session: HostedSession, kind: Exclude<NotificationKind, "mention" | "test">): Promise<void> {
    const described = await this.host.described(session);
    if (!described) return;
    const sender = this.#senders.get(session.id);
    const people = [...new Set([session.owner, ...(sender && this.now() - sender.at < SENDER_WINDOW_MS ? [sender.person] : [])])];
    for (const person of people) {
      if (!await this.host.reads(person, session)) continue;
      const item = this.#record(person, kind, { session: session.id, title: described.title, workspace: described.workspace, log: described.log });
      void this.#push(person, item, described.log).catch(error => this.failures.report(`Session ${session.id}: pushing a notification failed`, error));
    }
  }

  #record(person: string, kind: NotificationKind, about: { session?: string; title: string; workspace: string; text?: string; room?: string; log?: string }): FeedItem {
    const at = this.now();
    const item: FeedItem = { id: `${feedTime(at)}-${randomBytes(9).toString("base64url")}`, kind, ...(about.session ? { session: about.session } : {}), title: about.title, workspace: about.workspace,
      createdAt: new Date(at).toISOString(), ...(about.text ? { text: about.text } : {}), ...(about.room ? { room: about.room } : {}), ...(about.log ? { log: about.log } : {}) };
    const feed = (this.#feeds.get(person) ?? []).filter(kept => at - Date.parse(kept.createdAt) < NOTIFICATION_FEED_RETENTION_MS);
    feed.push(item);
    this.#feeds.delete(person);
    this.#feeds.set(person, feed.slice(-FEED_KEPT));
    if (this.#feeds.size > PEOPLE_KEPT) this.#feeds.delete(this.#feeds.keys().next().value!);
    return item;
  }

  async #push(person: string, item: FeedItem, workspace: string): Promise<void> {
    const me = await this.logs.me();
    if (person === me.person) await this.#pushOwn({ kind: item.kind, title: item.title, workspace: item.workspace, ...(item.session ? { session: `${item.session}.${this.logs.device}` } : {}), ...(item.room ? { room: item.room } : {}), ...(item.text ? { text: item.text } : {}) }, workspace);
    if (!this.endpoint || (!item.session && !item.room)) return;
    const hosts: UserDevice[] = [];
    for (const device of (await this.logs.store.user(person))?.devices ?? []) {
      if (device.kind === "host" && device.key !== this.logs.device && device.address && !await this.host.off(person, device.key, workspace)) hosts.push(device);
    }
    hosts.splice(TOLD_HOSTS);
    await Promise.all(hosts.map(async device => {
      try {
        await askNotifications(this.endpoint!, me.person, device.address!, "push", { workspace, kind: item.kind, title: item.title, ...(item.session ? { session: item.session } : { text: item.text ?? "" }) }, { timeoutMs: TOLD_TIMEOUT_MS });
      } catch (error) {
        if (!(error instanceof MeshError)) throw error;
      }
    }));
  }

  async #pushOwn({ kind, title, workspace, session, room, text: said }: Told, log?: string): Promise<number> {
    const kept = await this.#load();
    if (!kept.subscriptions.length || !notificationWanted(kind, kept.preferences)) return 0;
    const at = this.now();
    const text = notificationText(kind, kept.preferences.details, session || room ? { title, workspace, ...(said ? { text: said } : {}) } : undefined);
    const about = { ...(session ? { sessionId: session } : {}), ...(room ? { workspaceId: room } : {}) };
    const payload: NotificationPayload = {
      id: `${feedTime(at)}-${randomBytes(9).toString("base64url")}`, kind, ...text, ...about, createdAt: new Date(at).toISOString(), path: notificationPath(about),
    };
    return this.#deliver(payload, log);
  }

  async #deliver(payload: NotificationPayload, log?: string): Promise<number> {
    const kept = await this.#load();
    const me = await this.logs.me();
    const keys = await this.#vapid();
    const gone = new Set<string>();
    const body = new TextEncoder().encode(JSON.stringify(payload));
    const sent = await Promise.all(kept.subscriptions.map(async subscription => {
      if (deviceStanding(me.state, subscription.device, this.now()) !== "enrolled") {
        gone.add(subscription.id);
        return false;
      }
      if (log && await this.host.off(me.person, subscription.device, log)) return false;
      try {
        const answer = await this.#send(subscription.endpoint, {
          headers: {
            Authorization: vapidAuthorization(subscription.endpoint, this.#contact, keys, Math.floor(this.now() / 1000)), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
            TTL: payload.kind === "approval" ? "86400" : "14400", Urgency: payload.kind === "approval" ? "high" : "normal",
            ...(payload.sessionId ? { Topic: createHash("sha256").update(payload.sessionId).digest("base64url").slice(0, 32) } : {}),
          },
          body: encryptPushPayload(body, subscription.p256dh, subscription.auth),
        });
        if (pushSubscriptionGone(subscription.endpoint, answer)) gone.add(subscription.id);
        return answer.status >= 200 && answer.status < 300;
      } catch (error) {
        this.failures.report("Sending a Web Push failed", error);
        return false;
      }
    }));
    if (gone.size) await this.#save(next => { next.subscriptions = next.subscriptions.filter(item => !gone.has(item.id)); });
    return sent.filter(Boolean).length;
  }

  async answer(request: MeshNotificationRequest, peer: string, asked: MeshAsked): Promise<MeshResponse> {
    const user = await this.logs.store.user(request.person);
    if (deviceStanding(user, peer, this.now(), asked.proven()) !== "enrolled") throw new MeshError(403, "This host's copy of that person's log doesn't list this device as theirs");
    const body = request.body ? await asked.body() : {};
    try {
      return { type: "session", status: 200, body: await this.#answer(request, peer, body, user!.devices.find(device => device.key === peer)!.kind) };
    } catch (error) {
      if (!(error instanceof RunnerError)) throw error;
      return { type: "session", status: error.status, body: { error: error.message } };
    }
  }

  async #answer(request: MeshNotificationRequest, peer: string, body: unknown, kind: string): Promise<unknown> {
    if (request.action === "feed") {
      const input = fields(body, ["after"]);
      if (!input || (input.after !== undefined && (typeof input.after !== "string" || !FEED_CURSOR.test(input.after)))) throw new RunnerError(400, "A feed is read after a cursor it gave");
      const feed = (this.#feeds.get(request.person) ?? []).filter(item => this.now() - Date.parse(item.createdAt) < NOTIFICATION_FEED_RETENTION_MS);
      if (input.after === undefined) return { notifications: [], cursor: feed.at(-1)?.id ?? `${feedTime(this.now())}-` };
      const after = input.after;
      const window = feed.filter(item => item.id > after).slice(0, FEED_LIMIT);
      const notifications: Omit<FeedItem, "taken" | "log">[] = [];
      for (const { taken: _taken, log, ...item } of window) if (!log || !await this.host.off(request.person, peer, log)) notifications.push(item);
      return { notifications, cursor: window.at(-1)?.id ?? after };
    }
    if (request.action === "handled") {
      const ids = fields(body, ["ids"])?.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > MAX_HANDLED_NOTIFICATIONS || ids.some(id => typeof id !== "string" || !NOTIFICATION_ID.test(id))) throw new RunnerError(400, "Name the notifications taken by their IDs");
      const taken: string[] = [];
      for (const item of this.#feeds.get(request.person) ?? []) {
        if (!ids.includes(item.id) || item.taken) continue;
        item.taken = true;
        taken.push(item.id);
      }
      return { handled: taken };
    }
    if (kind !== "host") throw new RunnerError(403, "Only a host tells another host of a notification");
    const input = fields(body, ["workspace", "session", "kind", "title", "text"]);
    const mention = input?.kind === "mention" && input.session === undefined && typeof input.text === "string";
    const activity = (input?.kind === "approval" || input?.kind === "finished" || input?.kind === "failed") && input.text === undefined && typeof input.session === "string" && HOSTED_SESSION.test(input.session);
    if (!input || typeof input.workspace !== "string" || !LOG_ID.test(input.workspace) || (!mention && !activity) || typeof input.title !== "string") {
      throw new RunnerError(400, "A notification names its workspace, what happened, and the session with its title, or who mentioned the person and what they wrote");
    }
    const workspace = await this.host.shares(request.person, input.workspace);
    if (workspace === undefined) throw new RunnerError(403, "This host's person shares no such workspace with that host's");
    if (await this.host.off(request.person, peer, input.workspace)) throw new RunnerError(403, PEER_OFF);
    const recent = (this.#told.get(peer) ?? []).filter(at => this.now() - at < TOLD_WINDOW_MS);
    if (recent.length >= TOLD_MOST) throw new RunnerError(429, "That host told this one of too many notifications lately");
    this.#told.set(peer, [...recent, this.now()]);
    if (this.#told.size > PEOPLE_KEPT) this.#told.delete(this.#told.keys().next().value!);
    const told: Told = mention ? { kind: "mention", title: plain(input.title, 60) || "A member", workspace, room: input.workspace, text: plain(input.text, MENTION_TEXT) }
      : { kind: input.kind as NotificationKind, title: plain(input.title, 200) || "Untitled session", workspace, session: `${input.session as string}.${peer}` };
    return { web: await this.#pushOwn(told, input.workspace) };
  }

  handles(action: MeshOwnAction): boolean {
    return OWN_NOTIFICATIONS.includes(action);
  }

  async perform(action: MeshOwnAction, body: unknown, peer: string): Promise<unknown> {
    if (action === "notify-config") {
      const kept = await this.#load();
      return { webPushKey: (await this.#vapid()).publicKey, ...sentPreferences(kept.preferences), preferencesAt: kept.preferencesAt, devices: kept.subscriptions.map(item => ({ id: item.id, kind: "web", name: item.name, createdAt: item.createdAt, device: item.device })) };
    }
    if (action === "notify-preferences") {
      const input = fields(body, ["preferences", "mentions", "at"]);
      const preferences = input && heardPreferences(input);
      if (!input || !preferences || typeof input.at !== "string" || !Number.isFinite(Date.parse(input.at))) throw new RunnerError(400, "Preferences are which events to tell of, and whether to show sessions' titles, with when they were chosen");
      const kept = await this.#save(next => {
        if (Date.parse(input.at as string) < Date.parse(next.preferencesAt)) return;
        next.preferences = heardPreferences(input, next.preferences) ?? preferences;
        next.preferencesAt = new Date(Date.parse(input.at as string)).toISOString();
      });
      return { ...sentPreferences(kept.preferences), preferencesAt: kept.preferencesAt };
    }
    if (action === "notify-subscribe") {
      const input = fields(body, ["endpoint", "keys", "name"]);
      const keys = fields(input?.keys, ["p256dh", "auth"]);
      const p256dh = typeof keys?.p256dh === "string" ? keys.p256dh.replace(/=+$/, "") : "";
      const auth = typeof keys?.auth === "string" ? keys.auth.replace(/=+$/, "") : "";
      if (!input || typeof input.endpoint !== "string") throw new RunnerError(400, "A browser is told of notifications through its push subscription: its endpoint and keys");
      if (!allowedPushEndpoint(input.endpoint)) throw new RunnerError(400, "This browser's push service isn't one a host sends to");
      if (!validP256Point(p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(auth)) throw new RunnerError(400, "That subscription's keys aren't a browser's");
      const endpoint = input.endpoint;
      const name = plain(input.name, 100) || null;
      await this.#vapid();
      let id = "";
      const kept = await this.#save(next => {
        const before = next.subscriptions.find(item => item.endpoint === endpoint && item.device === peer);
        const made: Subscription = before ? { ...before, p256dh, auth, name } : { id: randomBytes(12).toString("base64url"), device: peer, endpoint, p256dh, auth, name, createdAt: new Date(this.now()).toISOString() };
        id = made.id;
        next.subscriptions = before ? next.subscriptions.map(item => (item === before ? made : item)) : [...next.subscriptions.filter(item => item.endpoint !== endpoint), made].slice(-SUBSCRIPTIONS);
      });
      const device = kept.subscriptions.find(item => item.id === id)!;
      return { device: { id: device.id, kind: "web", name: device.name, createdAt: device.createdAt, device: device.device } };
    }
    if (action === "notify-unsubscribe") {
      const id = fields(body, ["id"])?.id;
      if (typeof id !== "string" || !SUBSCRIPTION_ID.test(id)) throw new RunnerError(400, "A browser's subscription is removed by its ID");
      if (!(await this.#load()).subscriptions.some(item => item.id === id)) throw new RunnerError(404, "This host sends no notifications to such a browser");
      await this.#save(next => { next.subscriptions = next.subscriptions.filter(item => item.id !== id); });
      return { removed: true };
    }
    const input = fields(body, ["feed"]);
    if (!input || (input.feed !== undefined && typeof input.feed !== "boolean")) throw new RunnerError(400, "A test is sent, and kept in the feed or not");
    const { person } = await this.logs.me();
    const item = input.feed === true ? this.#record(person, "test", { title: "", workspace: "" }) : undefined;
    const web = await this.#pushOwn({ kind: "test", title: "", workspace: "" });
    return { web, ...(item ? { notification: item } : {}) };
  }
}
