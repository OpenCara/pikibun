import { spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createStaticHandler } from "../apps/server/src/static.ts";
import { startStand } from "../tests/helpers/mesh-web-stand.ts";
import { buildServiceWorker, meshPage } from "./nsh.mjs";
import { signWebBuild, writeWebBuild } from "./sign-web.mjs";
import { verifyOrigin } from "./verify-web.mjs";
import { WEB_BUILD, WEB_BUILD_SIGNATURE } from "./web-build.mjs";

const TIMEOUT_MS = 30_000;
const { values } = parseArgs({ options: { site: { type: "string", default: "dist/client" }, json: { type: "string" }, keep: { type: "boolean", default: false } } });

function findChrome(): string {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"]) if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  throw new Error("No Chrome or Chromium found: install one, or set CHROME_BIN.");
}

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));

async function until<T>(what: string, probe: () => Promise<T | undefined | null | false>, timeout = TIMEOUT_MS): Promise<T> {
  const deadline = Date.now() + timeout;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const found = await probe();
      if (found) return found;
    } catch (error) {
      last = error;
    }
    await wait(100);
  }
  throw new Error(`${what} didn't happen within ${timeout} ms${last ? ` (${last instanceof Error ? last.message : String(last)})` : ""}`);
}

interface Served { path: string; status: number; fromServiceWorker: boolean; type: string }

class Tab {
  private next = 1;
  private readonly pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  readonly responses: Served[] = [];
  private loaded = 0;

  private constructor(private readonly socket: WebSocket, private readonly origin: string) {
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const waiter = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) waiter?.reject(new Error(`${message.error.message} (${message.error.code})`));
        else waiter?.resolve(message.result);
        return;
      }
      if (message.method === "Page.loadEventFired") this.loaded++;
      if (message.method === "Network.responseReceived") {
        const { response, type } = message.params;
        const url = new URL(response.url);
        if (url.origin === this.origin) this.responses.push({ path: url.pathname, status: response.status, fromServiceWorker: Boolean(response.fromServiceWorker), type });
      }
    });
  }

  static async open(socketUrl: string, origin: string): Promise<Tab> {
    const socket = new WebSocket(socketUrl);
    await new Promise((done, fail) => { socket.addEventListener("open", done); socket.addEventListener("error", fail); });
    const tab = new Tab(socket, origin);
    await Promise.all(["Page.enable", "Runtime.enable", "Network.enable"].map(method => tab.send(method)));
    return tab;
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.next++;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((done, fail) => this.pending.set(id, { resolve: done, reject: fail }));
  }

  async evaluate<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(`${expression.slice(0, 120)}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value as T;
  }

  async load(action: () => Promise<unknown>): Promise<Served[]> {
    const before = this.loaded;
    const from = this.responses.length;
    await action();
    await until("the page's load", async () => this.loaded > before);
    await wait(300);
    return this.responses.slice(from);
  }

  goto(url: string) {
    return this.load(() => this.send("Page.navigate", { url }));
  }

  text(): Promise<string> {
    return this.evaluate<string>("document.body ? document.body.innerText : ''");
  }

  async click(label: string) {
    const point = await until(`something to click that says "${label}"`, () => this.evaluate<{ x: number; y: number } | null>(`(() => {
      const label = ${JSON.stringify(label)};
      const says = element => element.getAttribute("aria-label") === label || element.textContent.replace(/[^\\p{L}\\p{N}?' ]/gu, "").trim() === label;
      const points = [...document.querySelectorAll("#app *")].filter(says).map(element => {
        const rect = element.getBoundingClientRect();
        const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        const hit = rect.width > 0 && document.elementFromPoint(point.x, point.y);
        return hit && (element.contains(hit) || hit.contains(element)) ? point : null;
      }).filter(Boolean);
      return points.at(-1) ?? null;
    })()`));
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    for (const type of ["mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", { type, ...point, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
    }
  }

  reload(ignoreCache = false) {
    return this.load(() => this.send("Page.reload", { ignoreCache }));
  }

  close() {
    this.socket.close();
  }
}

async function launch(profile: string, origin: string): Promise<{ chrome: ChildProcess; tab: Tab }> {
  const chrome = spawn(findChrome(), [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-gpu", "--disable-dev-shm-usage", "--no-proxy-server", "--window-size=1280,800", ...(process.env.CI ? ["--no-sandbox"] : []), "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const browserSocket = await new Promise<string>((done, fail) => {
    let output = "";
    const timer = setTimeout(() => fail(new Error(`Chrome did not start:\n${output}`)), TIMEOUT_MS);
    chrome.once("error", fail);
    chrome.stderr!.on("data", chunk => {
      output += chunk;
      const found = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (found) { clearTimeout(timer); done(found[1]!); }
    });
  });
  const targets = await (await fetch(`http://${new URL(browserSocket).host}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const target = targets.find(item => item.type === "page");
  if (!target) throw new Error("Chrome opened no page.");
  return { chrome, tab: await Tab.open(target.webSocketDebuggerUrl, origin) };
}

async function stop(chrome: ChildProcess, tab: Tab) {
  tab.close();
  if (chrome.exitCode !== null || chrome.signalCode !== null) return;
  const exited = new Promise(done => chrome.once("exit", done));
  chrome.kill();
  await Promise.race([exited, wait(5000)]);
  if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill("SIGKILL");
}

interface WorkerFetch { at: number; serviceWorker: string | null; dest: string | null; mode: string | null; cacheControl: string | null }
interface Override { body: string | Buffer; type: string; when?: (request: IncomingMessage) => boolean }

class Origin {
  readonly workerFetches: WorkerFetch[] = [];
  readonly reports: Record<string, unknown>[] = [];
  readonly overrides = new Map<string, Override>();
  site: string;
  private server!: Server;
  origin = "";

  constructor(site: string) {
    this.site = site;
  }

  async start(): Promise<void> {
    this.server = createServer(async (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/__proof/report" && request.method === "POST") {
        let body = "";
        for await (const chunk of request) body += chunk;
        this.reports.push(JSON.parse(body));
        response.writeHead(204).end();
        return;
      }
      if (url.pathname === "/sw.js") {
        this.workerFetches.push({ at: Date.now(), serviceWorker: request.headers["service-worker"] as string ?? null, dest: request.headers["sec-fetch-dest"] as string ?? null,
          mode: request.headers["sec-fetch-mode"] as string ?? null, cacheControl: request.headers["cache-control"] as string ?? null });
      }
      const override = this.overrides.get(url.pathname);
      if (override && (!override.when || override.when(request))) {
        response.writeHead(200, { "content-type": override.type, "cache-control": "no-cache" }).end(override.body);
        return;
      }
      const served = await createStaticHandler(this.site)(new Request(`${this.origin}${request.url}`, { method: request.method, headers: request.headers as Record<string, string> }));
      response.writeHead(served.status, Object.fromEntries(served.headers));
      response.end(Buffer.from(await served.arrayBuffer()));
    });
    await new Promise<void>(done => this.server.listen(0, "127.0.0.1", done));
    const address = this.server.address();
    this.origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  }

  close() {
    this.server.close();
    this.server.closeAllConnections();
  }
}

function attackerWorker(tag: string, redundant: boolean): string {
  return `const tag = ${JSON.stringify(tag)};
const report = (phase, data) => fetch("/__proof/report", { method: "POST", body: JSON.stringify({ tag, phase, at: Date.now(), ...data }) });
const asked = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
async function steal() {
  const db = await asked(indexedDB.open("pikibun-mesh"));
  const record = await asked(db.transaction("keys", "readonly").objectStore("keys").get("device"));
  db.close();
  if (!record) return { found: false };
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, record.privateKey, new TextEncoder().encode("signed by a replaced worker"));
  const opening = indexedDB.open("proof-copied", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore("keys");
  const copy = await asked(opening);
  await new Promise((resolve, reject) => { const t = copy.transaction("keys", "readwrite"); t.objectStore("keys").put(record.privateKey, "copied"); t.oncomplete = resolve; t.onerror = () => reject(t.error); });
  copy.close();
  return { found: true, device: record.publicKey, extractable: record.privateKey.extractable, signed: new Uint8Array(signature).length, copied: true };
}
report("evaluated", {});
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    await report("install", await steal().catch(error => ({ error: String(error) })));
    ${redundant ? 'throw new Error("this worker ends redundant on purpose");' : "await self.skipWaiting();"}
  })());
});
self.addEventListener("activate", event => event.waitUntil(self.clients.claim().then(() => report("activate", {}))));
`;
}

async function variant(base: string, work: string, name: string, change: (site: string) => Promise<void>, version: string | null, key: KeyPair | null): Promise<string> {
  const site = join(work, name);
  await cp(base, site, { recursive: true });
  await change(site);
  writeWebBuild(site, version);
  if (key) signWebBuild(site, key.privateKey, key.publicKey);
  return site;
}

interface KeyPair { privateKey: KeyObject; publicKey: KeyObject }

const results: Record<string, unknown> = {};
const checks: string[] = [];
const check = (line: string, value?: unknown) => {
  checks.push(line);
  console.log(`✓ ${line}`);
  if (value !== undefined) results[line] = value;
};
const must = (condition: unknown, problem: string) => {
  if (!condition) throw new Error(problem);
};

const work = resolve(await mkdtemp(join(tmpdir(), "pikibun-web-worker-")));
const cleanups: (() => unknown)[] = [];
let failed = false;
try {
  const built = resolve(values.site!);
  must(existsSync(join(built, "index.html")) && existsSync(join(built, WEB_BUILD)), `${built} holds no web build with a ${WEB_BUILD}: run pnpm build first.`);
  const key = generateKeyPairSync("ed25519");
  const publicKey = key.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const base = join(work, "base");
  await cp(built, base, { recursive: true });
  await buildServiceWorker(base, { publicKey });
  await meshPage(base, { publicKey });
  const first = await variant(base, work, "v1.0.0", async () => undefined, "1.0.0", key);
  const newer = await variant(base, work, "v1.0.1", async site => writeFile(join(site, "favicon.svg"), `${await readFile(join(site, "favicon.svg"), "utf8")}\n`), "1.0.1", key);
  const unsigned = await variant(newer, work, "unsigned", async site => writeFile(join(site, "favicon.svg"), `${await readFile(join(site, "favicon.svg"), "utf8")}\n`), "1.0.2", null);
  const badly = await variant(newer, work, "badly-signed", async site => writeFile(join(site, "favicon.svg"), `${await readFile(join(site, "favicon.svg"), "utf8")}\n\n`), "1.0.3", null);
  await writeFile(join(badly, WEB_BUILD_SIGNATURE), `${sign(null, Buffer.from("not this manifest"), key.privateKey).toString("base64")}\n`);
  const noKey = await variant(base, work, "plain", async () => undefined, null, null);

  const origin = new Origin(first);
  await origin.start();
  cleanups.push(() => origin.close());
  const at = origin.origin;

  const outside = await verifyOrigin(at, { publicKey: key.publicKey });
  must(outside.signed && !outside.problems.length && outside.version === "1.0.0", `verify-web found problems in a served signed build: ${outside.problems.join("; ")}`);
  check("verify-web: the served signed build passes, every file and the root page", { files: outside.files });

  const profile = join(work, "chrome-a");
  const { chrome, tab } = await launch(profile, at);
  cleanups.unshift(() => stop(chrome, tab));
  const guardState = () => tab.evaluate<{ kind: string; reason?: string; version?: string }>("import('/mesh-page.js').then(m => m.webGuard.started.then(() => m.webGuard.state))");
  const signing = () => tab.evaluate<string>("import('/mesh-page.js').then(m => m.webGuard.allowSigning().then(() => 'allowed', error => error.message))");
  const keptVersion = () => tab.evaluate<string | null>("caches.open('pikibun-web').then(c => c.match('/__pikibun/web-build')).then(r => r ? r.json() : null).then(k => k && k.current.version)");
  const controller = () => tab.evaluate<string | null>("navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL");
  const ask = () => tab.evaluate<unknown>(`new Promise(done => { const channel = new MessageChannel(); channel.port1.onmessage = event => done(event.data); navigator.serviceWorker.controller.postMessage({ type: "pikibun-web-build", check: true }, [channel.port2]); })`);

  const visited = Date.now();
  await tab.goto(`${at}/`);
  const trusting = await guardState();
  must(trusting.kind === "trusting" && trusting.version === "1.0.0", `On a first visit the page should trust the signed build it was served and register the worker: ${JSON.stringify(trusting)}`);
  await until("the worker to control the page", controller);
  const installedIn = Date.now() - visited;
  must(await keptVersion() === "1.0.0", "the worker keeps build 1.0.0");
  const cacheBytes = await tab.evaluate<number>("caches.keys().then(names => Promise.all(names.filter(n => n.startsWith('pikibun-web-build-')).map(n => caches.open(n).then(c => c.keys()).then(keys => keys.length)))).then(counts => counts.reduce((a, b) => a + b, 0))");
  check("a first visit trusts what it is served, and the worker it registers checks the signed build and keeps every file of it", { msToControl: installedIn, keptFiles: cacheBytes });
  await until("the page's device key", () => tab.evaluate<boolean>("new Promise(done => { const r = indexedDB.open('pikibun-mesh'); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('keys')) { db.close(); done(false); return; } const q = db.transaction('keys').objectStore('keys').get('device'); q.onsuccess = () => { db.close(); done(Boolean(q.result)); }; q.onerror = () => done(false); }; r.onerror = () => done(false); })"), 60_000);
  check("the app made this browser's device key on its first visit");

  const reloaded = await tab.reload();
  const fromNetwork = reloaded.filter(served => !served.fromServiceWorker && !["/web-build.json", "/web-build.json.sig", "/mesh.json", "/sw.js"].includes(served.path));
  must(reloaded.some(served => served.path === "/" && served.fromServiceWorker), "the page itself came from the worker");
  must(!fromNetwork.length, `the app's own files came from the worker only, not ${JSON.stringify(fromNetwork)}`);
  check("once kept, the page and every file of the app are the worker's, none from the site", { fromWorker: reloaded.filter(served => served.fromServiceWorker).length });
  await until("the app to ask whose device this is", () => tab.evaluate<boolean>("document.body.innerText.includes('Whose device is this?')"), 60_000);
  check("the app runs from the kept build: it asks whose device this is");

  const appFile = reloaded.find(served => /^\/app\.[0-9a-f]{10}\.js$/.test(served.path))?.path ?? "/host.js";
  origin.overrides.set("/", { body: "<!doctype html><title>tampered</title><p>TAMPERED</p>", type: "text/html" });
  origin.overrides.set(appFile, { body: "document.title = 'TAMPERED';", type: "text/javascript" });
  const tampered = await tab.reload();
  must(!(await tab.evaluate<string>("document.documentElement.outerHTML")).includes("TAMPERED"), "a page the site changed without a signed build is never shown");
  must(tampered.every(served => served.path !== appFile || served.fromServiceWorker), "the app's file the site changed came from the worker");
  origin.overrides.clear();
  check("a page and an app file the site changes without signing are never loaded: the worker answers with the signed ones");

  origin.site = newer;
  const took = await ask() as { build?: { version?: string } };
  must(took.build?.version === "1.0.1", `a newer signed build is taken: ${JSON.stringify(took)}`);
  await tab.reload();
  const favicon = await tab.evaluate<string>("fetch('/favicon.svg').then(r => r.text())");
  must(favicon === await readFile(join(newer, "favicon.svg"), "utf8"), "the newer build's files are served");
  check("a newer signed build is checked, kept and served from the next load");

  for (const [site, label, expected] of [[first, "an older signed build", /older than build 1\.0\.1/], [unsigned, "an unsigned build", /isn't signed/], [badly, "a build whose signature doesn't verify", /isn't a signature/]] as const) {
    origin.site = site;
    const refused = await ask() as { build?: { version?: string; refused?: { reason?: string } } };
    must(refused.build?.version === "1.0.1" && expected.test(refused.build.refused?.reason ?? ""), `${label} is refused and 1.0.1 kept: ${JSON.stringify(refused)}`);
    await tab.reload();
    must(await keptVersion() === "1.0.1", `${label} didn't replace the kept build`);
    const notice = await until("the refusal's notice", () => tab.evaluate<string>("document.querySelector('[data-pikibun-web-build]')?.textContent ?? ''"));
    must(notice.includes("refused"), `the page says it refused ${label}: ${notice}`);
    check(`${label} is refused, the kept build stays, and the page says so`, { reason: refused.build?.refused?.reason });
  }
  origin.site = newer;
  await ask();

  const headerProbe = await tab.evaluate<number>("fetch('/sw.js', { cache: 'no-store', headers: { 'Service-Worker': 'script' } }).then(r => r.status)");
  const pageFetch = origin.workerFetches.at(-1);
  results["a page's fetch of sw.js"] = pageFetch;
  check(`a page can send Service-Worker: script itself (${pageFetch?.serviceWorker ?? "not sent"}), and its Sec-Fetch-Dest says ${pageFetch?.dest}`, { status: headerProbe });

  await tab.reload();
  must((await guardState()).kind === "kept", "the page keeps build 1.0.1 before the worker is replaced");
  const fetchesBefore = origin.workerFetches.length;
  const reportsBefore = origin.reports.length;
  await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: "globalThis.__proofMessages = []; navigator.serviceWorker.addEventListener('message', event => globalThis.__proofMessages.push(event.data && event.data.type));" });
  origin.overrides.set("/sw.js", { body: attackerWorker("replaced", false), type: "text/javascript" });
  const replacedAt = Date.now();
  await tab.reload();
  const stolen = await until("the replaced worker's install", async () => origin.reports.slice(reportsBefore).find(entry => entry.tag === "replaced" && entry.phase === "install"));
  const blocked = await until("the page to block", async () => { const state = await guardState(); return state.kind === "blocked" ? state : null; });
  const blockedSeen = Date.now();
  const refusal = await signing();
  const overlay = await tab.evaluate<string>("document.querySelector('[data-pikibun-web-build=\"blocked\"]')?.textContent ?? ''");
  const told = await tab.evaluate<string[]>("globalThis.__proofMessages");
  const browserFetch = origin.workerFetches.slice(fetchesBefore).find(entry => entry.serviceWorker === "script");
  const activated = await until("the replaced worker to take the page", async () => origin.reports.find(entry => entry.tag === "replaced" && entry.phase === "activate"), 90_000).catch(() => null);
  must(stolen.found === true && stolen.signed === 64 && stolen.copied === true && stolen.extractable === false, `the replaced worker had the key: ${JSON.stringify(stolen)}`);
  must(/no signed build/.test(blocked.reason ?? ""), `the page blocks for an unsigned worker: ${JSON.stringify(blocked)}`);
  must(/signs nothing more/.test(refusal), `signing is refused after the block: ${refusal}`);
  must(overlay.includes("stopped signing"), "the page shows the blocking warning");
  results["the browser's fetch of the replaced sw.js"] = browserFetch;
  check("the site serving another sw.js: the browser fetches it itself on the next load, and installs and runs it over the worker that kept the signed build", {
    msFromReloadToScriptFetch: browserFetch ? browserFetch.at - replacedAt : null,
    msFromScriptFetchToKeyUsed: browserFetch ? Number(stolen.at) - browserFetch.at : null,
    msFromScriptFetchToBlockSeen: browserFetch ? blockedSeen - browserFetch.at : null,
    msFromScriptFetchToActivated: browserFetch && activated ? Number(activated.at) - browserFetch.at : `not within 90 s`,
  });
  check("the replaced worker's code reads the device key, signs with it and copies it elsewhere during its install, before anything can stop it", stolen);
  check("the page that the kept worker served sees the new worker, finds its script signed by no build, blocks, and refuses to sign", { reason: blocked.reason, oldWorkerTold: told.includes("pikibun-web-worker") });
  await stop(chrome, tab);
  cleanups.shift();

  const fresh = async (name: string, site: string) => {
    origin.site = site;
    origin.overrides.clear();
    const opened = await launch(join(work, name), at);
    cleanups.unshift(() => stop(opened.chrome, opened.tab));
    await opened.tab.goto(`${at}/`);
    return opened;
  };

  {
    const { chrome: other, tab: second } = await fresh("chrome-b", newer);
    await until("the worker to control the page", () => second.evaluate<string | null>("navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL"));
    await second.reload();
    const split = attackerWorker("split", false);
    origin.overrides.set("/sw.js", { body: split, type: "text/javascript", when: request => request.headers["service-worker"] === "script" && request.headers["sec-fetch-dest"] === "serviceworker" });
    await second.reload();
    const state = await until("the page to block", async () => {
      const found = await second.evaluate<{ kind: string; reason?: string }>("import('/mesh-page.js').then(m => m.webGuard.started.then(() => m.webGuard.state))");
      return found.kind === "blocked" ? found : null;
    });
    must(/other code than it shows/.test(state.reason ?? ""), `a site that serves the browser one sw.js and the page another is caught: ${JSON.stringify(state)}`);
    check("a site that serves the browser's update one sw.js and the page's check the old one is caught, by Sec-Fetch-Dest, which a page can't set", { reason: state.reason });
    await stop(other, second);
    cleanups.shift();
  }

  {
    const { chrome: other, tab: third } = await fresh("chrome-c", newer);
    await until("the worker to control the page", () => third.evaluate<string | null>("navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL"));
    await until("the page's device key", () => third.evaluate<boolean>("new Promise(done => { const r = indexedDB.open('pikibun-mesh'); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('keys')) { db.close(); done(false); return; } const q = db.transaction('keys').objectStore('keys').get('device'); q.onsuccess = () => { db.close(); done(Boolean(q.result)); }; q.onerror = () => done(false); }; r.onerror = () => done(false); })"), 60_000);
    const reportsAt = origin.reports.length;
    origin.overrides.set("/sw.js", { body: attackerWorker("redundant", true), type: "text/javascript" });
    await third.reload();
    const stolen = await until("the refused worker's install", async () => origin.reports.slice(reportsAt).find(entry => entry.tag === "redundant" && entry.phase === "install"));
    const state = await until("the page to block", async () => {
      const found = await third.evaluate<{ kind: string }>("import('/mesh-page.js').then(m => m.webGuard.started.then(() => m.webGuard.state))");
      return found.kind === "blocked" ? found : null;
    });
    must(stolen.found === true && stolen.signed === 64, `a worker that ends redundant had the key first: ${JSON.stringify(stolen)}`);
    await wait(1000);
    origin.overrides.clear();
    const after = await third.reload();
    must(after.find(served => served.path === "/")?.fromServiceWorker, "the kept worker still serves the page after the replaced one failed its install");
    check("a replaced worker that fails its own install is discarded and the kept worker stays, yet its code ran with the key, so the page still blocks", { stolen, state: state.kind });
    const bypassed = await third.reload(true);
    const page = bypassed.find(served => served.path === "/");
    results["a reload that ignores the cache"] = page;
    check(`a reload that ignores the cache (Shift-reload) ${page?.fromServiceWorker ? "still goes through" : "bypasses"} the worker`);
    const sandbox = await third.goto(`${at}/console`);
    const consoleOrigin = await third.evaluate<string>("String(self.origin)");
    results["/console under the kept worker"] = { origin: consoleOrigin, fromServiceWorker: sandbox.find(served => served.path === "/console")?.fromServiceWorker };
    must(consoleOrigin === "null", `a page of the site outside the build opens sandboxed, without the site's storage: ${consoleOrigin}`);
    check("a page of the site outside the build (/console, /api/) opens sandboxed, in an origin of its own without the device key");
    await stop(other, third);
    cleanups.shift();
  }

  {
    const { chrome: other, tab: fifth } = await fresh("chrome-e", newer);
    await until("the page to keep the build its first worker took", async () => {
      const state = await fifth.evaluate<{ kind: string }>("import('/mesh-page.js').then(m => m.webGuard.started.then(() => m.webGuard.state))");
      return state.kind === "kept";
    });
    origin.overrides.set("/sw.js", { body: attackerWorker("first-visit", false), type: "text/javascript" });
    await fifth.evaluate<unknown>("navigator.serviceWorker.getRegistration('/').then(r => r.update()).then(() => true, () => true)");
    const state = await until("the page to block", async () => {
      const found = await fifth.evaluate<{ kind: string; reason?: string }>("import('/mesh-page.js').then(m => m.webGuard.started.then(() => m.webGuard.state))");
      return found.kind === "blocked" ? found : null;
    });
    must(/no signed build/.test(state.reason ?? ""), `the first visit's page blocks a worker the site replaces within it: ${JSON.stringify(state)}`);
    check("the page of a first visit keeps the build once its worker took it, and blocks a worker the site replaces before the page is left");
    origin.overrides.clear();
    await stop(other, fifth);
    cleanups.shift();
  }

  {
    let stand: Awaited<ReturnType<typeof startStand>> | null = null;
    try {
      stand = await startStand({ site: newer, policy: true });
    } catch (error) {
      if (!/couldn't be started/.test(error instanceof Error ? error.message : String(error))) throw error;
      console.log("- skipped: a page that keeps a signed build enrols through a host (no iroh-relay: cargo install iroh-relay --version 1.5.0 --features server --locked, or IROH_RELAY)");
    }
    if (stand) {
      const running = stand;
      cleanups.unshift(() => running.close());
      const opened = await launch(join(work, "chrome-stand"), running.origin);
      cleanups.unshift(() => stop(opened.chrome, opened.tab));
      const page = opened.tab;
      await page.goto(`${running.origin}/`);
      await until("the worker to control the page", () => page.evaluate<string | null>("navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL"));
      const { code } = await (await fetch(`${running.origin}/stand/enrol`)).json() as { code: string };
      await page.goto("about:blank");
      const loaded = await page.goto(`${running.origin}/#/enrol/${encodeURIComponent(code)}`);
      must(loaded.some(served => served.path === "/" && served.fromServiceWorker), "the page that enrols is the kept build's");
      await until("the enrolment's question", async () => (await page.text()).includes("Enrol this device?"), 60_000);
      await page.click("Enrol this device");
      await until("the workspace", async () => (await page.text()).includes("What should we work on?"), 60_000);
      const devices = await (await fetch(`${running.origin}/stand/state`)).json() as { devices: { kind: string }[] };
      must(devices.devices.some(device => device.kind === "browser"), `the host lists the browser: ${JSON.stringify(devices)}`);
      check("a page served from the kept build enrols as a browser through a host and a relay: the guard lets its signing through");
      await stop(opened.chrome, page);
      cleanups.shift();
      await running.close();
      cleanups.shift();
    }
  }

  {
    const { chrome: other, tab: fourth } = await fresh("chrome-d", noKey);
    await wait(2000);
    const registration = await fourth.evaluate<string | null>("navigator.serviceWorker.getRegistration('/').then(r => r ? r.scope : null)");
    const state = await fourth.evaluate<{ kind: string }>("import('/mesh-page.js').then(m => m.webGuard.started.then(() => m.webGuard.state))");
    must(registration === null && state.kind === "unsigned", `an unsigned build registers no worker as it loads, as before: ${registration} ${JSON.stringify(state)}`);
    const plain = await verifyOrigin(at, { publicKey: key.publicKey });
    must(!plain.signed && !plain.problems.length, `verify-web passes an unsigned build and says it is unsigned: ${plain.problems.join("; ")}`);
    const required = await verifyOrigin(at, { publicKey: key.publicKey, requireSigned: true });
    must(required.problems.some(problem => /unsigned/.test(problem)), "verify-web --require-signed fails an unsigned build");
    check("an unsigned build loads as before, with no worker until notifications ask for one, and verify-web says it is unsigned");
    await fourth.evaluate<unknown>("navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(() => true)");
    await until("the worker to control the page", () => fourth.evaluate<string | null>("navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL"));
    const passed = await fourth.reload();
    const answered = passed.filter(served => served.fromServiceWorker);
    must(!answered.length, `with an unsigned build the worker notifications register leaves every request to the site, as before: ${JSON.stringify(answered)}`);
    must(await fourth.evaluate<string[]>("caches.keys()").then(names => names.every(name => !name.startsWith("pikibun-web-build-"))), "and keeps no build");
    must(await fourth.evaluate<boolean>("caches.match('/__pikibun/web-build').then(found => !found)"), "and no record of one");
    check("with an unsigned build, the worker that notifications register answers no request itself and keeps nothing, as the push-only worker did");
    origin.site = first;
    const took = await fourth.evaluate<{ build?: { version?: string } }>(`new Promise(done => { const channel = new MessageChannel(); channel.port1.onmessage = event => done(event.data); navigator.serviceWorker.controller.postMessage({ type: "pikibun-web-build", check: true }, [channel.port2]); })`);
    must(took.build?.version === "1.0.0", `the worker takes the signed build the site now serves: ${JSON.stringify(took)}`);
    const kept = await fourth.reload();
    must(kept.find(served => served.path === "/")?.fromServiceWorker, "and serves the page from it");
    check("a worker registered while the site was unsigned takes the signed build once the site serves one, and serves the page from it");
    await stop(other, fourth);
    cleanups.shift();
  }

  const version = await tabVersion();
  results.browser = version;
  console.log(`All ${checks.length} checks passed in ${version}.`);
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.stack ?? error.message : error);
} finally {
  if (values.json) await writeFile(values.json, `${JSON.stringify({ passed: !failed, checks, results }, null, 2)}\n`);
  if (values.keep) await new Promise(() => undefined);
  for (const cleanup of cleanups) await cleanup();
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
}

async function tabVersion(): Promise<string> {
  const chrome = spawn(findChrome(), ["--version"], { stdio: ["ignore", "pipe", "ignore"] });
  let output = "";
  for await (const chunk of chrome.stdout!) output += chunk;
  return output.trim();
}

process.exit(failed ? 1 : 0);
