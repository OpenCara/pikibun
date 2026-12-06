import { adopt, answer, decide, fromBuild, noteWorker, offerOf, readKept, refresh, refuse, sandboxed, stage, view, workerDigest, type Kept, type KeeperEnvironment } from "./web-keeper.ts";

declare const PIKIBUN_RELEASE_KEY: string;

interface WorkerEvent extends Event {
  waitUntil(work: Promise<unknown>): void;
}

interface WorkerFetchEvent extends WorkerEvent {
  request: Request;
  respondWith(response: Promise<Response>): void;
}

interface WorkerPushEvent extends WorkerEvent {
  data: { json(): unknown } | null;
}

interface WorkerNotificationEvent extends WorkerEvent {
  notification: Notification;
}

interface WorkerMessageEvent extends WorkerEvent {
  data: unknown;
  ports: readonly MessagePort[];
}

interface WindowClientLike {
  url: string;
  focused: boolean;
  visibilityState: string;
  focus(): Promise<unknown>;
  postMessage(message: unknown): void;
}

interface WorkerScope {
  location: Location;
  registration: ServiceWorkerRegistration;
  clients: {
    matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<WindowClientLike[]>;
    openWindow(url: string): Promise<unknown>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install" | "activate", listener: (event: WorkerEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: WorkerFetchEvent) => void): void;
  addEventListener(type: "push", listener: (event: WorkerPushEvent) => void): void;
  addEventListener(type: "notificationclick", listener: (event: WorkerNotificationEvent) => void): void;
  addEventListener(type: "message", listener: (event: WorkerMessageEvent) => void): void;
}

interface PushPayload {
  title: string;
  body: string;
  origin?: string;
  path?: string;
  sessionId?: string;
  id?: string;
  kind?: string;
}

const scope = self as unknown as WorkerScope;
const REFRESH_MS = 60_000;

const env: KeeperEnvironment = {
  origin: scope.location.origin,
  publicKey: PIKIBUN_RELEASE_KEY,
  fetch: (url, init) => fetch(url, init),
  caches,
};

let keeping: Promise<Kept | null> | null = null;
let known: Kept | null | undefined;
let checkedAt = 0;
let checking: Promise<void> | null = null;

const kept = () => (keeping ??= readKept(env).then(found => (known = found)));

function keep(value: Kept | null): void {
  known = value;
  keeping = Promise.resolve(value);
}

async function tell(message: Record<string, unknown>): Promise<void> {
  for (const client of await scope.clients.matchAll({ type: "window", includeUncontrolled: true })) client.postMessage(message);
}

function check(): Promise<void> {
  checking ??= (async () => {
    try {
      const before = await kept();
      const result = await refresh(env, before);
      keep(result.kept);
      if (result.outcome === "took" || result.outcome === "refused") await tell({ type: "pikibun-web-build", outcome: result.outcome, build: view(result.kept) });
    } catch (error) {
      await tell({ type: "pikibun-web-build", outcome: "failed", reason: error instanceof Error ? error.message : String(error) });
    } finally {
      checkedAt = Date.now();
      checking = null;
    }
  })();
  return checking;
}

scope.addEventListener("install", event => {
  event.waitUntil((async () => {
    const before = await readKept(env);
    const offer = await offerOf(env);
    const decision = decide(before, offer);
    if (decision.action === "refuse" && before) {
      await refuse(env, before, decision);
      throw new Error(`This worker keeps to signed builds and isn't installed: ${decision.reason}.`);
    }
    const after = decision.action === "take" && offer.kind === "signed" ? await adopt(env, await stage(env, offer, before), before) : before;
    if (after) keep(await noteWorker(env, after, await workerDigest(env)));
    await scope.skipWaiting();
  })());
});

scope.addEventListener("activate", event => {
  keeping = null;
  known = undefined;
  event.waitUntil(Promise.all([scope.clients.claim(), kept()]));
});

scope.registration.addEventListener("updatefound", () => {
  const installing = scope.registration.installing;
  void tell({ type: "pikibun-web-worker", scriptURL: installing?.scriptURL ?? null, at: Date.now() });
});

scope.addEventListener("fetch", event => {
  const request = event.request;
  if (known === null || request.method !== "GET" || new URL(request.url).origin !== env.origin) return;
  event.respondWith((async () => {
    const found = answer(await kept(), request, env.origin);
    if (found.kind === "file") return fromBuild(env, found.build, found.file);
    if (found.kind === "sandboxed") return sandboxed(await fetch(request));
    return fetch(request);
  })());
  if (request.mode === "navigate" && Date.now() - checkedAt > REFRESH_MS) event.waitUntil(kept().then(found => (found ? check() : undefined)));
});

scope.addEventListener("message", event => {
  const data = event.data as { type?: unknown; check?: unknown } | null;
  if (data?.type !== "pikibun-web-build") return;
  event.waitUntil((async () => {
    if (data.check === true && await kept()) await check();
    const reply = { type: "pikibun-web-build", outcome: "state", build: view(await kept()) };
    if (event.ports[0]) event.ports[0].postMessage(reply);
  })());
});

function payloadOf(event: WorkerPushEvent): PushPayload | null {
  try {
    const data = event.data && event.data.json() as Partial<PushPayload> | null;
    return data && typeof data.title === "string" && typeof data.body === "string" ? data as PushPayload : null;
  } catch {
    return null;
  }
}

function safePath(path: unknown): string {
  return typeof path === "string" && path.startsWith("/#/") ? path : "/";
}

scope.addEventListener("push", event => {
  const payload = payloadOf(event);
  if (!payload || (payload.origin && payload.origin !== scope.location.origin)) return;
  const path = safePath(payload.path);
  event.waitUntil((async () => {
    const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
    const watching = Boolean(payload.sessionId) && windows.some(client => client.focused && client.visibilityState === "visible"
      && new URL(client.url).hash === path.slice(1));
    const tag = payload.sessionId ? `session:${payload.sessionId}` : `pikibun:${payload.id}`;
    await scope.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/favicon.svg",
      tag,
      renotify: !watching,
      silent: watching,
      requireInteraction: payload.kind === "approval" && !watching,
      data: { path },
    } as NotificationOptions);
    if (watching) for (const shown of await scope.registration.getNotifications({ tag })) shown.close();
  })());
});

scope.addEventListener("notificationclick", event => {
  event.notification.close();
  const path = safePath((event.notification.data as { path?: unknown } | null)?.path);
  event.waitUntil((async () => {
    const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find(client => new URL(client.url).origin === scope.location.origin);
    if (open) {
      await open.focus();
      open.postMessage({ type: "pikibun-open", path });
      return;
    }
    await scope.clients.openWindow(path);
  })());
});
