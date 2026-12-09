import { buildFile, compareVersions, parseWebBuild, sha256Hex, WEB_WORKER } from "./web-build.mjs";
import { installedWorker, offerOf, readKept, type Kept, type KeptCaches } from "./web-keeper.ts";

export type GuardState =
  | { kind: "starting" }
  | { kind: "unsupported" }
  | { kind: "unsigned"; note: string | null }
  | { kind: "trusting"; version: string }
  | { kind: "kept"; version: string; refused: string | null }
  | { kind: "checking"; version: string }
  | { kind: "blocked"; reason: string }
  | { kind: "unchecked"; reason: string };

export interface GuardWorker {
  scriptURL: string;
}

export interface GuardRegistration {
  installing: GuardWorker | null;
  waiting: GuardWorker | null;
  addEventListener(type: "updatefound", listener: () => void): void;
}

export interface GuardContainer {
  controller: GuardWorker | null;
  getRegistration(scope?: string): Promise<GuardRegistration | undefined>;
  register(url: string): Promise<GuardRegistration>;
  addEventListener(type: "controllerchange" | "message", listener: (event: { data?: unknown }) => void): void;
}

export interface GuardEnvironment {
  origin: string;
  publicKey: string;
  fetch(url: string, init?: RequestInit): Promise<Response>;
  caches: KeptCaches | null;
  serviceWorker: GuardContainer | null;
  show(state: GuardState): void;
  retryMs?: readonly number[];
}

const RETRY_MS = [1_000, 3_000, 9_000];

class CouldNotCheck extends Error {}

const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

export class SigningRefused extends Error {
  constructor(reason: string) {
    super(`This page signs nothing more with this browser's key: ${reason}`);
  }
}

export class WebGuard {
  private current: GuardState = { kind: "starting" };
  private kept: Kept | null = null;
  private registration: GuardRegistration | null = null;
  private startWorker: string | null = null;
  private readonly trusted = new Set<string>();
  private readonly checked = new Map<string, Promise<void>>();
  private changed = Promise.withResolvers<void>();
  readonly started: Promise<void>;

  constructor(private readonly env: GuardEnvironment) {
    this.started = this.start().catch(error => this.set({ kind: "unsigned", note: `the page couldn't tell which build it is: ${error instanceof Error ? error.message : String(error)}` }));
  }

  get state(): GuardState {
    return this.current;
  }

  async allowSigning(): Promise<void> {
    await this.started;
    for (;;) {
      const state = this.current;
      if (state.kind === "blocked" || state.kind === "unchecked") throw new SigningRefused(state.reason);
      if (state.kind !== "checking" && state.kind !== "starting") return;
      await this.changed.promise;
    }
  }

  private set(state: GuardState): void {
    if (this.current.kind === "blocked" || (this.current.kind === "unchecked" && state.kind !== "blocked")) return;
    this.current = state;
    const changed = this.changed;
    this.changed = Promise.withResolvers<void>();
    changed.resolve();
    this.env.show(state);
  }

  private keptState(): GuardState {
    return this.kept ? { kind: "kept", version: this.kept.current.version, refused: this.kept.refused?.reason ?? null } : { kind: "unsigned", note: null };
  }

  private async start(): Promise<void> {
    const { serviceWorker, caches } = this.env;
    if (!serviceWorker || !caches) {
      this.set({ kind: "unsupported" });
      return;
    }
    this.kept = await readKept({ ...this.env, caches });
    const existing = await serviceWorker.getRegistration("/").catch(() => undefined) ?? null;
    let registration = existing;
    if (!this.kept) {
      const offer = await offerOf(this.env);
      if (offer.kind === "signed") {
        this.set({ kind: "trusting", version: offer.build.version! });
        registration = await serviceWorker.register(`/${WEB_WORKER}`).catch(() => registration);
      } else {
        this.set({ kind: "unsigned", note: offer.kind === "invalid" ? offer.reason : null });
      }
    } else {
      this.set(this.keptState());
    }
    if (existing) this.startWorker = (await installedWorker({ ...this.env, caches })) ?? this.kept?.worker ?? null;
    else if (this.kept) registration = await serviceWorker.register(`/${WEB_WORKER}`).catch(() => null);
    this.registration = registration;
    serviceWorker.addEventListener("controllerchange", () => void this.reread().then(() => this.watch(serviceWorker.controller, true)));
    serviceWorker.addEventListener("message", event => {
      const data = event.data as { type?: unknown; scriptURL?: unknown; outcome?: unknown } | null;
      if (data?.type === "pikibun-web-worker" && typeof data.scriptURL === "string") this.watch({ scriptURL: data.scriptURL }, false);
      if (data?.type === "pikibun-web-build" && (data.outcome === "refused" || data.outcome === "took")) void this.reread();
    });
    if (registration) {
      registration.addEventListener("updatefound", () => this.watch(this.registration?.installing ?? null, false));
      for (const worker of [registration.installing, registration.waiting]) this.watch(worker, false);
    }
    await Promise.all(this.checked.values());
  }

  private async reread(): Promise<void> {
    if (!this.env.caches) return;
    const kept = await readKept({ ...this.env, caches: this.env.caches });
    if (!kept || this.current.kind === "checking" || this.current.kind === "blocked" || this.current.kind === "unchecked") return;
    this.kept = kept;
    this.set(this.keptState());
  }

  watch(worker: GuardWorker | null, controlling: boolean): void {
    if (!worker || !this.kept) return;
    const key = `${controlling ? "controlling" : "installing"} ${worker.scriptURL}`;
    if (this.checked.has(key)) return;
    const check = this.check(worker, controlling).finally(() => this.checked.delete(key));
    this.checked.set(key, check);
  }

  private async check(worker: GuardWorker, controlling: boolean): Promise<void> {
    const kept = this.kept;
    if (this.current.kind === "blocked" || this.current.kind === "unchecked" || !kept) return;
    this.set({ kind: "checking", version: kept.current.version });
    const waits = this.env.retryMs ?? RETRY_MS;
    for (let attempt = 0; ; attempt++) {
      try {
        await this.checkOnce(kept, worker, controlling);
        return;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (!(error instanceof CouldNotCheck)) {
          this.set({ kind: "blocked", reason: `the browser took a new ${WEB_WORKER}, and this page couldn't check it: ${reason}` });
          return;
        }
        if (attempt >= waits.length) {
          this.set({ kind: "unchecked", reason: `the browser took a new ${WEB_WORKER}, and this page couldn't check it: ${reason}` });
          return;
        }
        await pause(waits[attempt]!);
      }
    }
  }

  private async checkOnce(kept: Kept, worker: GuardWorker, controlling: boolean): Promise<void> {
    const url = new URL(worker.scriptURL);
    if (url.origin !== this.env.origin || url.pathname !== `/${WEB_WORKER}`) {
      this.set({ kind: "blocked", reason: `the site registered another service worker, ${url.pathname}, than Pikibun's ${WEB_WORKER}` });
      return;
    }
    const unanswered = (error: unknown) => new CouldNotCheck(error instanceof Error ? error.message : String(error));
    let response: Response;
    try { response = await this.env.fetch(url.href, { cache: "no-store", redirect: "error" }); } catch (error) { throw unanswered(error); }
    if (response.status >= 500) throw new CouldNotCheck(`the site answered ${response.status} for ${WEB_WORKER}`);
    if (!response.ok) throw new Error(`the site answered ${response.status} for ${WEB_WORKER}`);
    let bytes: Uint8Array<ArrayBuffer>;
    try { bytes = new Uint8Array(await response.arrayBuffer()); } catch (error) { throw unanswered(error); }
    const got = await sha256Hex(bytes);
    if (this.startWorker && got === this.startWorker) {
      this.set({ kind: "blocked", reason: `the browser took a new ${WEB_WORKER}, and the site gave this page the one this browser already had: it serves the browser other code than it shows` });
      return;
    }
    if (this.trusted.has(got)) {
      if (controlling) this.startWorker = got;
      this.set(this.keptState());
      return;
    }
    const signed = new Set<string>();
    const keptWorker = buildFile(parseWebBuild(kept.current.text), WEB_WORKER);
    if (keptWorker) signed.add(keptWorker.sha256);
    const offer = await offerOf(this.env);
    if (offer.kind === "signed" && compareVersions(offer.build.version!, kept.current.version) >= 0) {
      const listed = buildFile(offer.build, WEB_WORKER);
      if (listed) signed.add(listed.sha256);
    }
    if (!signed.has(got) && offer.kind === "unreachable") throw new CouldNotCheck(`the signed build to check it against wasn't there: ${offer.reason}`);
    if (!signed.has(got)) {
      this.set({ kind: "blocked", reason: `the site replaced Pikibun's ${WEB_WORKER} with one that no signed build at least as new as ${kept.current.version} lists` });
      return;
    }
    this.trusted.add(got);
    if (controlling) this.startWorker = got;
    this.set(this.keptState());
  }
}

export const BLOCKED_TITLE = "This page has stopped signing as you";
export const REFUSED_TITLE = "This browser keeps Pikibun's signed build";
export const UNCHECKED_TITLE = "This page has paused signing as you";

export function uncheckedText(reason: string): string {
  return `${reason[0]!.toUpperCase()}${reason.slice(1)}. Pikibun's page keeps to builds signed with Pikibun's release key, and it couldn't check the code the site now gives this browser, `
    + "so it signs nothing more with this browser's key on this page. A dropped connection while the site updates does this: load the page again. "
    + "If it happens again, tell whoever runs this site, and use Pikibun from another device meanwhile.";
}

export function blockedText(reason: string): string {
  return `${reason[0]!.toUpperCase()}${reason.slice(1)}. Pikibun's page keeps to builds signed with Pikibun's release key, and the site now serves this browser code that isn't one. `
    + "That code may already have used this browser's key, which is how this browser acts as you. This page won't sign anything more with it. "
    + "Close this page and don't use this site in this browser. From another of your devices, remove this browser (Settings, Profile, Devices).";
}

export function refusedText(version: string, reason: string): string {
  return `This browser runs Pikibun ${version}, the signed build it took before: ${reason}, which it refused. `
    + "If the site's people changed it on purpose, a browser that never kept a signed build of this site takes what it serves.";
}

export function domNotice(document: Document): (state: GuardState) => void {
  let shown: HTMLElement | null = null;
  let dismissed = "";
  return state => {
    shown?.remove();
    shown = null;
    if (state.kind !== "blocked" && state.kind !== "unchecked" && !(state.kind === "kept" && state.refused) && !(state.kind === "unsigned" && state.note)) return;
    const blocking = state.kind === "blocked" || state.kind === "unchecked";
    const body = state.kind === "blocked" ? blockedText(state.reason)
      : state.kind === "unchecked" ? uncheckedText(state.reason)
      : state.kind === "kept" ? refusedText(state.version, state.refused!)
      : `This site's build says it is signed, and its signature isn't Pikibun's: ${(state as { note: string }).note}. This page runs as any unsigned build does.`;
    if (!blocking && body === dismissed) return;
    const box = document.createElement("div");
    box.setAttribute("role", blocking ? "alertdialog" : "status");
    box.setAttribute("aria-modal", blocking ? "true" : "false");
    box.dataset.pikibunWebBuild = state.kind;
    box.style.cssText = blocking
      ? "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(127,29,29,0.96);color:#fff;font:16px/1.5 system-ui,sans-serif"
      : "position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483647;padding:12px 16px;border-radius:8px;background:#713f12;color:#fff;font:14px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,0.3)";
    const inner = document.createElement("div");
    inner.style.cssText = "max-width:40em";
    const title = document.createElement("strong");
    title.textContent = state.kind === "blocked" ? BLOCKED_TITLE : state.kind === "unchecked" ? UNCHECKED_TITLE : REFUSED_TITLE;
    title.style.cssText = `display:block;margin-bottom:8px;font-size:${blocking ? "22px" : "15px"}`;
    const text = document.createElement("p");
    text.style.cssText = "margin:0";
    text.textContent = body;
    inner.append(title, text);
    if (!blocking) {
      const close = document.createElement("button");
      close.textContent = "Dismiss";
      close.style.cssText = "margin-top:8px;padding:4px 12px;border:1px solid #fff;border-radius:6px;background:transparent;color:#fff;font:inherit;cursor:pointer";
      close.addEventListener("click", () => { dismissed = body; box.remove(); });
      inner.append(close);
    }
    box.append(inner);
    (document.body ?? document.documentElement).append(box);
    shown = box;
  };
}
