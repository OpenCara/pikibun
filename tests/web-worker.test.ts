import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStaticHandler, pageContentSecurityPolicy } from "../apps/server/src/static.ts";
import { pagePolicy, withPageRelays } from "../packages/shared/src/page-policy.ts";
import { guardedProver } from "../packages/mesh-wasm/src/browser-peer.ts";
import type { DeviceProver } from "../packages/shared/src/mesh-keys.ts";
import { withBase } from "../scripts/nsh.mjs";
import { signWebBuild, writeWebBuild } from "../scripts/sign-web.mjs";
import { sha256Hex, WEB_BUILD, WEB_BUILD_SIGNATURE, WEB_POLICY, webPolicyText } from "../scripts/web-build.mjs";
import { SigningRefused, uncheckedText, WebGuard, type GuardContainer, type GuardRegistration, type GuardState, type GuardWorker } from "../scripts/web-guard.ts";
import { answer, BUILD_CACHE_PREFIX, fromBuild, install, KEPT_CACHE, KEPT_KEY, noteWorker, readKept, refresh, sandboxed, SANDBOX, type KeeperEnvironment, type Kept, type KeptCache, type KeptCaches } from "../scripts/web-keeper.ts";

const ORIGIN = "https://pikibun.example";
const WORKER = "self.addEventListener('install', () => {});\n";
const HOSTILE_RELAYS = ["https://a.example;script-src-elem", "https://a.example;sandbox", "https://a.example,b", "https://a'b.example", "https://*", "https://*.example"];

class Store implements KeptCache {
  readonly entries = new Map<string, { body: Uint8Array<ArrayBuffer>; headers: [string, string][] }>();
  async match(key: string) {
    const found = this.entries.get(key);
    return found ? new Response(found.body.slice(), { headers: found.headers }) : undefined;
  }
  async put(key: string, response: Response) {
    this.entries.set(key, { body: new Uint8Array(await response.arrayBuffer()), headers: [...response.headers] });
  }
}

class Stores implements KeptCaches {
  readonly stores = new Map<string, Store>();
  async open(name: string) {
    if (!this.stores.has(name)) this.stores.set(name, new Store());
    return this.stores.get(name)!;
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
  async keys() {
    return [...this.stores.keys()];
  }
}

interface Site {
  dir: string;
  key: { privateKey: KeyObject; publicKey: KeyObject; spki: string };
  asked: string[];
  down: boolean;
  overrides: Map<string, () => Promise<Response>>;
  fetch(url: string, init?: RequestInit): Promise<Response>;
  build(version: string | null, change?: (dir: string) => Promise<void>, signed?: boolean): Promise<string>;
}

async function site(t: TestContext): Promise<Site> {
  const work = await mkdtemp(join(tmpdir(), "web-worker-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const base = join(work, "base");
  await mkdir(join(base, "facades"), { recursive: true });
  await writeFile(join(base, "index.html"), "<!doctype html>\n<html><head>\n<title>Pikibun</title>\n</head><body></body></html>\n");
  await writeFile(join(base, "app.0123456789.js"), "console.log('the app');\n");
  await writeFile(join(base, "app.0123456789.js.br"), "compressed");
  await writeFile(join(base, "facades", "nsh.0123456789.js"), "export const nsh = 1;\n");
  await writeFile(join(base, "sw.js"), WORKER);
  await writeFile(join(base, "favicon.svg"), "<svg></svg>\n");
  withBase(base);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  let made = 0;
  const served: Site = {
    dir: base,
    key: { privateKey, publicKey, spki: publicKey.export({ format: "der", type: "spki" }).toString("base64") },
    asked: [],
    down: false,
    overrides: new Map(),
    async fetch(url) {
      const path = new URL(url).pathname;
      served.asked.push(path);
      if (served.down) throw new TypeError("fetch failed");
      const override = served.overrides.get(path);
      if (override) return override();
      return createStaticHandler(served.dir)(new Request(url));
    },
    async build(version, change, signed = true) {
      const dir = join(work, `build-${made++}`);
      await cp(base, dir, { recursive: true });
      await change?.(dir);
      writeWebBuild(dir, version);
      if (signed) signWebBuild(dir, privateKey, publicKey);
      served.dir = dir;
      return dir;
    },
  };
  return served;
}

function environment(served: Site, caches = new Stores()): KeeperEnvironment & { caches: Stores } {
  return { origin: ORIGIN, publicKey: served.key.spki, fetch: (url, init) => served.fetch(url, init), caches, now: () => 1000 };
}

const changed = (name: string, text: string) => async (dir: string) => writeFile(join(dir, name), text);
const signedPolicy = changed(WEB_POLICY, webPolicyText(pagePolicy()));
const connectSrc = (policy: string | null | undefined) => policy?.split("; ").find(item => item.startsWith("connect-src "));
const relaysOf = (relays: unknown) => async () => Response.json({ relays });

function weakSite(served: Site): void {
  const page = served.fetch;
  served.fetch = async (url, init) => {
    const response = await page(url, init);
    if (new URL(url).pathname !== "/index.html") return response;
    const headers = new Headers(response.headers);
    headers.set("content-security-policy", "default-src * 'unsafe-inline' 'unsafe-eval'");
    headers.set("referrer-policy", "unsafe-url");
    return new Response(response.body, { status: response.status, headers });
  };
}

async function servedPage(env: KeeperEnvironment, kept: Kept): Promise<Response> {
  const found = answer(kept, { url: `${ORIGIN}/`, mode: "navigate", method: "GET" }, ORIGIN);
  assert.equal(found.kind, "file");
  if (found.kind !== "file") throw new Error("no page");
  return fromBuild(env, found.build, found.file, kept.relays);
}

test("a browser that keeps nothing takes a signed build: each file but the worker and the compressed copies, checked, and, for a build that signs no policy, the page with the site's", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  const page = served.fetch;
  served.fetch = async (url, init) => {
    const response = await page(url, init);
    if (new URL(url).pathname !== "/index.html") return response;
    const headers = new Headers(response.headers);
    for (const [name, value] of [["referrer-policy", "no-referrer"], ["permissions-policy", "camera=()"], ["x-frame-options", "DENY"], ["x-content-type-options", "nosniff"], ["set-cookie", "a=b"]]) headers.set(name!, value!);
    return new Response(response.body, { status: response.status, headers });
  };
  const { kept, outcome } = await refresh(env, null);
  assert.equal(outcome, "took");
  assert.equal(kept?.current.version, "1.2.3");
  assert.deepEqual(kept?.current.headers, {
    "content-security-policy": pageContentSecurityPolicy(), "referrer-policy": "no-referrer", "permissions-policy": "camera=()", "x-frame-options": "DENY", "x-content-type-options": "nosniff",
  }, "the site's own policies for its page, and nothing else of its answer");
  const build = env.caches.stores.get(kept!.current.cache)!;
  assert.ok(kept!.current.cache.startsWith(BUILD_CACHE_PREFIX));
  assert.deepEqual([...build.entries.keys()].sort(), ["app.0123456789.js", "facades/nsh.0123456789.js", "favicon.svg", "index.html"].map(path => `${ORIGIN}/${path}`));
  const keptPage = await build.match(`${ORIGIN}/index.html`);
  assert.equal(keptPage?.headers.get("content-security-policy"), pageContentSecurityPolicy());
  assert.equal(keptPage?.headers.get("referrer-policy"), "no-referrer");
  assert.equal(keptPage?.headers.get("set-cookie"), null);
  assert.equal(keptPage?.headers.get("content-type"), "text/html; charset=utf-8");
  assert.deepEqual(await readKept(env), kept, "it is kept for the next start");
});

test("the worker answers navigations with the kept page, the app's files from the kept build, and passes on the rest", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  const kept = (await refresh(env, null)).kept!;
  const asked = (url: string, mode = "no-cors", method = "GET") => {
    const found = answer(kept, { url, mode, method }, ORIGIN);
    return found.kind === "file" ? found.file.path : found.kind;
  };
  assert.equal(asked(`${ORIGIN}/`, "navigate"), "index.html");
  assert.equal(asked(`${ORIGIN}/s/anything?x=1`, "navigate"), "index.html", "any route of the app is its page");
  assert.equal(asked(`${ORIGIN}/favicon.svg`, "navigate"), "favicon.svg");
  assert.equal(asked(`${ORIGIN}/console`, "navigate"), "sandboxed");
  assert.equal(asked(`${ORIGIN}/api/auth/github`, "navigate"), "sandboxed");
  assert.equal(asked(`${ORIGIN}/app.0123456789.js`), "app.0123456789.js");
  assert.equal(asked(`${ORIGIN}/facades/nsh.0123456789.js`, "cors"), "facades/nsh.0123456789.js");
  for (const path of ["/sw.js", `/${WEB_BUILD}`, `/${WEB_BUILD_SIGNATURE}`, "/mesh.json", "/app.0123456789.js.br", "/api/health"]) assert.equal(asked(`${ORIGIN}${path}`), "network", path);
  assert.equal(asked(`${ORIGIN}/app.0123456789.js`, "no-cors", "POST"), "network");
  assert.equal(asked("https://elsewhere.example/app.0123456789.js"), "network");
  assert.equal(answer(null, { url: `${ORIGIN}/`, mode: "navigate", method: "GET" }, ORIGIN).kind, "network", "keeping nothing, it is the site's page as before");
});

test("a file the site changes later is still the kept one, and one the browser lost is fetched again only as it was signed", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  const kept = (await refresh(env, null)).kept!;
  await writeFile(join(served.dir, "favicon.svg"), "<svg>changed</svg>\n");
  const file = answer(kept, { url: `${ORIGIN}/favicon.svg`, mode: "no-cors", method: "GET" }, ORIGIN);
  assert.equal(file.kind, "file");
  if (file.kind !== "file") return;
  assert.equal(await (await fromBuild(env, file.build, file.file)).text(), "<svg></svg>\n");
  env.caches.stores.get(kept.current.cache)!.entries.delete(`${ORIGIN}/favicon.svg`);
  const refused = await fromBuild(env, file.build, file.file);
  assert.equal(refused.status, 502);
  assert.match(await refused.text(), /favicon\.svg isn't the file the signed build lists/);
  await writeFile(join(served.dir, "favicon.svg"), "<svg></svg>\n");
  assert.equal(await (await fromBuild(env, file.build, file.file)).text(), "<svg></svg>\n");
  assert.ok(env.caches.stores.get(kept.current.cache)!.entries.has(`${ORIGIN}/favicon.svg`), "and kept again");
});

test("a newer signed build is taken, with the files it shares with the kept one copied rather than fetched", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  const kept = (await refresh(env, null)).kept!;
  await served.build("1.2.4", changed("favicon.svg", "<svg>new</svg>\n"));
  served.asked.length = 0;
  const next = await refresh(env, kept);
  assert.equal(next.outcome, "took");
  assert.equal(next.kept?.current.version, "1.2.4");
  assert.equal(next.kept?.previous?.version, "1.2.3", "the build before stays for pages still open");
  assert.deepEqual(served.asked.sort(), ["/favicon.svg", "/index.html", "/mesh.json", `/${WEB_BUILD}`, `/${WEB_BUILD_SIGNATURE}`].sort(), "and the site's relays, the one thing read from it at each check");
  await served.build("1.2.5", changed("favicon.svg", "<svg>newer</svg>\n"));
  const third = await refresh(env, next.kept);
  assert.equal(third.kept?.previous?.version, "1.2.4");
  assert.deepEqual((await env.caches.keys()).filter(name => name.startsWith(BUILD_CACHE_PREFIX)).sort(), [third.kept!.current.cache, third.kept!.previous!.cache].sort(), "two builds are kept");
});

test("an older, unsigned, wrongly signed or missing build is refused and the kept one stays; a site that can't be reached changes nothing", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  let kept = (await refresh(env, null)).kept!;
  const cases: [string, () => Promise<unknown>, RegExp][] = [
    ["older", () => served.build("1.2.2", changed("favicon.svg", "<svg>old</svg>\n")), /serves build 1\.2\.2, older than build 1\.2\.3/],
    ["unsigned", () => served.build("1.2.4", changed("favicon.svg", "<svg>unsigned</svg>\n"), false), /isn't signed \(it says 1\.2\.4\)/],
    ["unsigned, no version", () => served.build(null, changed("favicon.svg", "<svg>dev</svg>\n"), false), /isn't signed$/],
    ["signed by another key", async () => {
      const dir = await served.build("1.2.4", changed("favicon.svg", "<svg>foreign</svg>\n"), false);
      const { privateKey, publicKey } = generateKeyPairSync("ed25519");
      signWebBuild(dir, privateKey, publicKey);
    }, /isn't a signature of build 1\.2\.4 by Pikibun's release key/],
    ["no manifest", async () => rm(join(await served.build("1.2.4", undefined, false), WEB_BUILD)), /serves no web-build\.json/],
  ];
  for (const [what, make, reason] of cases) {
    await make();
    const result = await refresh(env, kept);
    assert.equal(result.outcome, "refused", what);
    assert.match(result.kept!.refused!.reason, reason, what);
    assert.equal(result.kept!.current.version, "1.2.3", what);
    kept = result.kept!;
  }
  served.down = true;
  const unreachable = await refresh(env, kept);
  assert.equal(unreachable.outcome, "kept");
  assert.equal(unreachable.kept, kept);
  served.down = false;
  served.overrides.set(`/${WEB_BUILD}`, async () => new Response("busy", { status: 503 }));
  assert.equal((await refresh(env, kept)).outcome, "kept", "a site that answers 503 is one that can't be reached");
  served.overrides.clear();
  await served.build("1.2.3", changed("favicon.svg", "<svg>rebuilt</svg>\n"));
  const again = await refresh(env, kept);
  assert.equal(again.outcome, "took", "the same version built again is not older");
  assert.equal(again.kept?.refused, null);
});

test("a site that serves the kept build again clears the refusal", async t => {
  const served = await site(t);
  const first = await served.build("1.2.3");
  const env = environment(served);
  const kept = (await refresh(env, null)).kept!;
  await served.build("1.2.2", changed("favicon.svg", "<svg>old</svg>\n"));
  const refused = (await refresh(env, kept)).kept!;
  assert.ok(refused.refused);
  served.dir = first;
  const cleared = await refresh(env, refused);
  assert.equal(cleared.outcome, "kept");
  assert.equal(cleared.kept?.refused, null);
  assert.equal((await readKept(env))?.refused, null);
});

test("a build whose file isn't the one its signed manifest lists is refused whole, and nothing kept changes", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  const kept = (await refresh(env, null)).kept!;
  const dir = await served.build("1.2.4", changed("favicon.svg", "<svg>signed</svg>\n"));
  await writeFile(join(dir, "favicon.svg"), "<svg>served</svg>\n");
  await writeFile(join(dir, "facades", "nsh.0123456789.js"), "export const nsh = 2;\n");
  await assert.rejects(refresh(env, kept), /favicon\.svg isn't the file the signed build lists/, "a file the kept build shares is copied, as signed, and never fetched");
  assert.deepEqual(await readKept(env), kept);
  assert.deepEqual((await env.caches.keys()).filter(name => name.startsWith(BUILD_CACHE_PREFIX)), [kept.current.cache]);
});

test("what is kept counts only while its signature still verifies", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  const kept = (await refresh(env, null)).kept!;
  const store = await env.caches.open(KEPT_CACHE);
  await store.put(`${ORIGIN}${KEPT_KEY}`, new Response(JSON.stringify({ ...kept, current: { ...kept.current, version: "9.9.9" } })));
  assert.equal(await readKept(env), null, "a version the signed manifest doesn't say");
  await store.put(`${ORIGIN}${KEPT_KEY}`, new Response(JSON.stringify({ ...kept, current: { ...kept.current, text: kept.current.text.replace("1.2.3", "1.2.4") } })));
  assert.equal(await readKept(env), null, "a manifest the signature isn't of");
  await store.put(`${ORIGIN}${KEPT_KEY}`, new Response("{"));
  assert.equal(await readKept(env), null);
  assert.equal(await readKept({ ...env, publicKey: generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64") }), null, "another key");
});

test("a worker installs only once it knows what the site serves: one that can't tell isn't installed, so the next visit tries again", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  served.down = true;
  await assert.rejects(install(env), /can't tell whether the site's build is signed, and isn't installed: the site didn't answer/);
  served.down = false;
  served.overrides.set(`/${WEB_BUILD_SIGNATURE}`, async () => new Response("busy", { status: 502 }));
  await assert.rejects(install(env), /the site answered 502/);
  served.overrides.clear();
  const installed = await install(env);
  assert.equal(installed?.current.version, "1.2.3");
  assert.equal(installed?.worker, await sha256Hex(WORKER), "it notes the script it was installed from");
  served.down = true;
  assert.deepEqual(await install(env), installed, "with a build kept, a site that doesn't answer keeps it");
  served.down = false;
  await served.build("1.2.2", changed("favicon.svg", "<svg>old</svg>\n"));
  await assert.rejects(install(env), /keeps to signed builds and isn't installed: the site serves build 1\.2\.2, older/);
  assert.match((await readKept(env))!.refused!.reason, /older/);

  const plain = await site(t);
  await plain.build(null, undefined, false);
  assert.equal(await install(environment(plain)), null, "an unsigned site's worker installs and keeps nothing");
});

test("a worker that keeps nothing takes a signed build once the site serves one, and keeps the script it was installed from as the browser's", async t => {
  const served = await site(t);
  await served.build(null, undefined, false);
  const env = environment(served);
  assert.equal(await install(env), null);
  assert.equal((await refresh(env, null)).outcome, "none");
  await served.build("1.2.3", changed("sw.js", "self.version = 2;\n"));
  const taken = await refresh(env, null);
  assert.equal(taken.outcome, "took");
  assert.equal(taken.kept?.worker, await sha256Hex(WORKER), "the script the browser runs, not the one the site serves now");
  assert.deepEqual(await readKept(env), taken.kept);
  assert.equal((await refresh(environment(served), null)).kept?.worker, null, "a worker that never noted its script notes none");
});

test("a build that signs its policy is served with that policy, whatever the site sends with its page", async t => {
  const served = await site(t);
  await served.build("1.2.3", signedPolicy);
  weakSite(served);
  const env = environment(served);
  const kept = (await refresh(env, null)).kept!;
  assert.deepEqual(kept.current.headers, pagePolicy(), "the signed policy is the one kept");
  const page = await servedPage(env, kept);
  for (const [name, value] of Object.entries(pagePolicy())) assert.equal(page.headers.get(name), value, name);
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(await page.text(), /<title>Pikibun<\/title>/);
  const lost = { ...kept, current: { ...kept.current, headers: { "content-security-policy": "default-src *" } } };
  assert.equal((await servedPage(env, lost)).headers.get("content-security-policy"), pagePolicy()["content-security-policy"],
    "a build an older worker took with the site's policy is served with the one it signed");
  env.caches.stores.get(kept.current.cache)!.entries.delete(`${ORIGIN}/${WEB_POLICY}`);
  await writeFile(join(served.dir, WEB_POLICY), webPolicyText({ "content-security-policy": "default-src *" }));
  const unsigned = await servedPage(env, kept);
  assert.equal(unsigned.status, 502, "a policy the browser lost is fetched again only as it was signed");
  assert.match(await unsigned.text(), /web-policy\.json isn't the file the signed build lists/);
});

test("the only thing a site changes in a signed policy is the relays its mesh.json names, each a relay's origin, at most 8, added to connect-src", async t => {
  const served = await site(t);
  await served.build("1.2.3", signedPolicy);
  const env = environment(served);
  const signed = connectSrc(pagePolicy()["content-security-policy"]);
  let kept = (await refresh(env, null)).kept!;
  assert.deepEqual(kept.relays, [], "no mesh.json: no relay of the site's");
  assert.equal(connectSrc((await servedPage(env, kept)).headers.get("content-security-policy")), signed);
  served.overrides.set("/mesh.json", relaysOf(["https://relay.example.com/", "http://10.0.0.2:3340/", "https://relay.pikibun.com/"]));
  kept = (await refresh(env, kept)).kept!;
  assert.deepEqual(kept.relays, ["https://relay.example.com/", "http://10.0.0.2:3340/", "https://relay.pikibun.com/"]);
  assert.deepEqual(await readKept(env), kept, "kept for the next start");
  const policy = (await servedPage(env, kept)).headers.get("content-security-policy")!;
  assert.equal(connectSrc(policy), `${signed} https://relay.example.com wss://relay.example.com http://10.0.0.2:3340 ws://10.0.0.2:3340`, "taken at the next check, without a new build");
  assert.equal(policy.split("; ").filter(item => !item.startsWith("connect-src ")).join("; "),
    pagePolicy()["content-security-policy"]!.split("; ").filter(item => !item.startsWith("connect-src ")).join("; "), "and nothing else of the policy changes");
  served.overrides.set("/mesh.json", relaysOf(["https://a.example/; script-src *", "https://b.example/path", "ftp://c.example", "https://user:pw@d.example/", 7, "'unsafe-eval'"]));
  kept = (await refresh(env, kept)).kept!;
  assert.deepEqual(kept.relays, ["https://b.example/path"]);
  assert.equal(connectSrc((await servedPage(env, kept)).headers.get("content-security-policy")), `${signed} https://b.example wss://b.example`, "what isn't a relay adds nothing");
  served.overrides.set("/mesh.json", relaysOf([...HOSTILE_RELAYS, "https://ok.example/"]));
  kept = (await refresh(env, kept)).kept!;
  assert.deepEqual(kept.relays, ["https://ok.example/"], "a relay whose host a policy can't hold as it is isn't taken");
  assert.equal((await servedPage(env, kept)).headers.get("content-security-policy"),
    pagePolicy()["content-security-policy"]!.replace(signed, `${signed} https://ok.example wss://ok.example`), "and adds no directive, nor changes one");
  served.overrides.set("/mesh.json", relaysOf(Array.from({ length: 12 }, (_, index) => `https://r${index}.example/`)));
  kept = (await refresh(env, kept)).kept!;
  assert.equal(kept.relays.length, 8);
  served.overrides.set("/mesh.json", relaysOf(["https://relay.example.com/"]));
  assert.deepEqual((await install(env))?.relays, ["https://relay.example.com/"], "a worker that installs reads them too");
  kept = (await readKept(env))!;
  served.down = true;
  assert.equal((await refresh(env, kept)).kept, kept, "a site that can't be reached leaves its relays as they were");
  served.down = false;
  for (const status of [503, 429, 408, 403, 401]) {
    served.overrides.set("/mesh.json", async () => new Response("no", { status }));
    assert.equal((await refresh(env, kept)).kept, kept, `an answer of ${status} is no word on the relays, and leaves them as they were`);
  }
  served.overrides.set("/mesh.json", async () => new Response("gone", { status: 404 }));
  assert.deepEqual((await refresh(env, kept)).kept?.relays, [], "a mesh.json that isn't there names none");
  served.overrides.set("/mesh.json", relaysOf(["https://relay.example.com/"]));
  kept = (await refresh(env, kept)).kept!;
  served.overrides.delete("/mesh.json");
  kept = (await refresh(env, kept)).kept!;
  assert.deepEqual(kept.relays, [], "a site that names none any more: none");
  const store = await env.caches.open(KEPT_CACHE);
  await store.put(`${ORIGIN}${KEPT_KEY}`, new Response(JSON.stringify({ ...kept, relays: ["https://ok.example/", "https://x.example/ 'unsafe-eval'", "javascript:alert(1)", ...HOSTILE_RELAYS] })));
  assert.deepEqual((await readKept(env))?.relays, ["https://ok.example/"], "a record's relays are checked as they are read");
});

test("a build that signs no policy keeps the site's as it was taken, relays or not, and relays never give a policy a connect-src it hadn't", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  served.overrides.set("/mesh.json", relaysOf(["https://relay.example.com/"]));
  const kept = (await refresh(env, null)).kept!;
  assert.deepEqual(kept.relays, ["https://relay.example.com/"]);
  assert.equal((await servedPage(env, kept)).headers.get("content-security-policy"), pageContentSecurityPolicy(), "the page's policy as the site sent it when the build was taken, as before");
  assert.equal(withPageRelays("default-src 'self'", ["https://relay.example.com/"]), "default-src 'self'", "a policy with no connect-src isn't given one, which would loosen it");
  assert.equal(withPageRelays("connect-src 'self' https://relay.example.com wss://relay.example.com", ["https://relay.example.com/"]),
    "connect-src 'self' https://relay.example.com wss://relay.example.com", "an origin already there isn't named twice");
  const policy = pagePolicy()["content-security-policy"]!;
  for (const relay of HOSTILE_RELAYS) assert.equal(withPageRelays(policy, [relay]), policy, `${relay} adds nothing to the policy`);
  assert.equal(withPageRelays("connect-src 'self'; worker-src 'self'", [...HOSTILE_RELAYS, "http://[::1]:3340/", "https://ok.example:8443/"]),
    "connect-src 'self' http://[::1]:3340 ws://[::1]:3340 https://ok.example:8443 wss://ok.example:8443; worker-src 'self'", "the relays beside them are added as before");
});

test("a build whose signed policy isn't one is refused whole, and nothing kept changes", async t => {
  const served = await site(t);
  await served.build("1.2.3", signedPolicy);
  const env = environment(served);
  const kept = (await refresh(env, null)).kept!;
  for (const [what, text] of [
    ["another header", `${JSON.stringify({ format: "pikibun web policy v1", headers: { "content-security-policy": "default-src 'self'", "set-cookie": "a=b" } }, null, 1)}\n`],
    ["no content-security-policy", webPolicyText({ "referrer-policy": "no-referrer" })],
    ["not JSON", "default-src *"],
  ] as const) {
    await served.build("1.2.4", changed(WEB_POLICY, text));
    await assert.rejects(refresh(env, kept), /web-policy\.json/, what);
    assert.deepEqual(await readKept(env), kept, what);
  }
});

test("a page of the site outside the build opens sandboxed, in an origin of its own", async () => {
  const response = sandboxed(new Response("<p>console</p>", { status: 200, headers: { "content-type": "text/html", "content-security-policy": "default-src 'self'" } }));
  assert.equal(response.headers.get("content-security-policy"), `default-src 'self', ${SANDBOX}`);
  assert.equal(await response.text(), "<p>console</p>");
  assert.equal(sandboxed(new Response("x")).headers.get("content-security-policy"), SANDBOX);
});

class Registration implements GuardRegistration {
  installing: GuardWorker | null = null;
  waiting: GuardWorker | null = null;
  private readonly listeners: (() => void)[] = [];
  addEventListener(_type: "updatefound", listener: () => void) {
    this.listeners.push(listener);
  }
  found(worker: GuardWorker) {
    this.installing = worker;
    for (const listener of this.listeners) listener();
  }
}

class Container implements GuardContainer {
  controller: GuardWorker | null = null;
  registered: string[] = [];
  readonly listeners: Record<string, ((event: { data?: unknown }) => void)[]> = { controllerchange: [], message: [] };
  constructor(public registration?: Registration) {}
  async getRegistration() {
    return this.registration;
  }
  async register(url: string) {
    this.registered.push(url);
    this.registration ??= new Registration();
    return this.registration;
  }
  addEventListener(type: "controllerchange" | "message", listener: (event: { data?: unknown }) => void) {
    this.listeners[type]!.push(listener);
  }
}

async function guarded(served: Site, env: KeeperEnvironment & { caches: Stores }, container: Container, retryMs: readonly number[] = [1, 1]) {
  const shown: GuardState[] = [];
  const guard = new WebGuard({ origin: ORIGIN, publicKey: served.key.spki, fetch: (url, init) => served.fetch(url, init), caches: env.caches, serviceWorker: container, show: state => shown.push(state), retryMs });
  await guard.started;
  return { guard, shown };
}

async function keeping(t: TestContext): Promise<{ served: Site; env: KeeperEnvironment & { caches: Stores }; kept: Kept; container: Container; registration: Registration }> {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  const kept = await noteWorker(env, (await refresh(env, null)).kept!, await sha256Hex(WORKER));
  const registration = new Registration();
  const container = new Container(registration);
  container.controller = { scriptURL: `${ORIGIN}/sw.js` };
  return { served, env, kept, container, registration };
}

const settle = () => new Promise(done => setTimeout(done, 20));

test("on a first visit the page trusts the signed build it was served and registers the worker; an unsigned build registers none, as before", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const signed = new Container();
  const first = await guarded(served, environment(served), signed);
  assert.deepEqual(first.guard.state, { kind: "trusting", version: "1.2.3" });
  assert.deepEqual(signed.registered, ["/sw.js"]);
  await first.guard.allowSigning();

  await served.build(null, undefined, false);
  const plain = new Container();
  const unsigned = await guarded(served, environment(served), plain);
  assert.deepEqual(unsigned.guard.state, { kind: "unsigned", note: null });
  assert.deepEqual(plain.registered, []);
  await unsigned.guard.allowSigning();

  const dir = await served.build("1.2.4", undefined, false);
  await writeFile(join(dir, WEB_BUILD_SIGNATURE), "AAAA\n");
  const forged = await guarded(served, environment(served), new Container());
  assert.equal(forged.guard.state.kind, "unsigned");
  assert.match((forged.guard.state as { note: string }).note, /isn't a signature/);
  assert.deepEqual(forged.shown.at(-1), forged.guard.state, "and it says so");
});

test("a new worker whose script no signed build lists blocks the page, which then signs nothing", async t => {
  const { served, env, container, registration } = await keeping(t);
  const { guard, shown } = await guarded(served, env, container);
  assert.deepEqual(guard.state, { kind: "kept", version: "1.2.3", refused: null });
  served.overrides.set("/sw.js", async () => new Response("self.addEventListener('install', () => steal());"));
  registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  await assert.rejects(guard.allowSigning(), SigningRefused);
  assert.equal(guard.state.kind, "blocked");
  assert.match((guard.state as { reason: string }).reason, /replaced Pikibun's sw\.js with one that no signed build at least as new as 1\.2\.3 lists/);
  assert.deepEqual(shown.map(state => state.kind), ["kept", "checking", "blocked"]);
  served.overrides.clear();
  for (const listener of container.listeners.controllerchange!) listener({});
  await settle();
  assert.equal(guard.state.kind, "blocked", "nothing unblocks it");
  const prover = guardedProver({ device: "d", sign: async () => new Uint8Array(64), prove: async () => { throw new Error("unreachable"); } }, () => guard.allowSigning());
  await assert.rejects(prover.sign(new Uint8Array([1])), SigningRefused);
});

test("a new worker that a signed build at least as new lists is the site's update, and the page signs on", async t => {
  const { served, env, container, registration } = await keeping(t);
  const { guard } = await guarded(served, env, container);
  const next = "self.addEventListener('install', () => {}); self.version = 2;\n";
  await served.build("1.2.4", changed("sw.js", next));
  registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  await guard.allowSigning();
  assert.deepEqual(guard.state, { kind: "kept", version: "1.2.3", refused: null });
  await served.build("1.2.2", changed("sw.js", "self.addEventListener('install', () => {}); self.version = 0;\n"));
  registration.found({ scriptURL: `${ORIGIN}/sw.js?older` });
  await assert.rejects(guard.allowSigning(), /another service worker|no signed build/);
});

test("an older signed build's worker is refused as any unsigned one", async t => {
  const { served, env, container, registration } = await keeping(t);
  const { guard } = await guarded(served, env, container);
  await served.build("1.2.2", changed("sw.js", "self.version = 0;\n"));
  registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  await assert.rejects(guard.allowSigning(), /no signed build at least as new as 1\.2\.3/);
});

test("a site that gives the browser a new worker and this page the one it had is caught", async t => {
  const { served, env, container, registration } = await keeping(t);
  const { guard } = await guarded(served, env, container);
  registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  await assert.rejects(guard.allowSigning(), /it serves the browser other code than it shows/);
});

test("a new worker the page can't check stops its signing, said as a check it couldn't make, not as a compromise", async t => {
  const { served, env, container, registration } = await keeping(t);
  const { guard, shown } = await guarded(served, env, container);
  served.down = true;
  registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  await assert.rejects(guard.allowSigning(), /this page couldn't check it: fetch failed/);
  assert.equal(guard.state.kind, "unchecked");
  assert.deepEqual(shown.map(state => state.kind), ["kept", "checking", "unchecked"], "signing waits through the retries, then stops");
  assert.match(uncheckedText((guard.state as { reason: string }).reason), /load the page again/);
  assert.doesNotMatch(uncheckedText((guard.state as { reason: string }).reason), /remove this browser/);
  served.down = false;
  for (const listener of container.listeners.controllerchange!) listener({});
  await settle();
  await assert.rejects(guard.allowSigning(), SigningRefused, "and it stays stopped on this page");

  const manifestDown = await keeping(t);
  const third = await guarded(manifestDown.served, manifestDown.env, manifestDown.container);
  manifestDown.served.overrides.set("/sw.js", async () => new Response("self.version = 4;\n"));
  manifestDown.served.overrides.set(`/${WEB_BUILD}`, async () => new Response("busy", { status: 503 }));
  manifestDown.registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  await assert.rejects(third.guard.allowSigning(), /signed build to check it against wasn't there: the site answered 503/);
  assert.equal(third.guard.state.kind, "unchecked", "a manifest it couldn't fetch is no proof the worker is unsigned");

  const missing = await keeping(t);
  const fourth = await guarded(missing.served, missing.env, missing.container);
  missing.served.overrides.set("/sw.js", async () => new Response("gone", { status: 404 }));
  missing.registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  await assert.rejects(fourth.guard.allowSigning(), /the site answered 404/);
  assert.equal(fourth.guard.state.kind, "blocked", "a site that answers, and not with the worker, is no dropped connection");
});

test("a check that fails once and then succeeds lets the page sign on", async t => {
  const { served, env, container, registration } = await keeping(t);
  const { guard, shown } = await guarded(served, env, container, [5]);
  const next = "self.version = 5;\n";
  await served.build("1.2.4", changed("sw.js", next));
  let asked = 0;
  served.overrides.set("/sw.js", async () => { asked++; if (asked === 1) throw new TypeError("fetch failed"); return new Response(next); });
  registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  await guard.allowSigning();
  assert.equal(asked, 2);
  assert.deepEqual(shown.map(state => state.kind), ["kept", "checking", "kept"]);
});

test("a new worker of another script blocks the page", async t => {
  const other = await keeping(t);
  const second = await guarded(other.served, other.env, other.container);
  other.registration.found({ scriptURL: `${ORIGIN}/elsewhere.js` });
  await assert.rejects(second.guard.allowSigning(), /registered another service worker, \/elsewhere\.js/);
});

test("signing waits while a new worker is checked, and a worker the kept one tells of is checked too", async t => {
  const { served, env, container } = await keeping(t);
  const { guard } = await guarded(served, env, container);
  const held = Promise.withResolvers<Response>();
  served.overrides.set("/sw.js", () => held.promise);
  for (const listener of container.listeners.message!) listener({ data: { type: "pikibun-web-worker", scriptURL: `${ORIGIN}/sw.js` } });
  let signed = false;
  const waiting = guard.allowSigning().then(() => { signed = true; });
  await settle();
  assert.equal(guard.state.kind, "checking");
  assert.equal(signed, false);
  const next = "self.version = 3;\n";
  await served.build("1.2.4", changed("sw.js", next));
  held.resolve(new Response(next));
  await waiting;
  assert.equal(signed, true);
});

test("a page whose browser keeps a build but lost its worker registers it again, and takes that first worker as its own", async t => {
  const { served, env } = await keeping(t);
  const container = new Container();
  const { guard } = await guarded(served, env, container);
  assert.deepEqual(container.registered, ["/sw.js"]);
  container.registration!.found({ scriptURL: `${ORIGIN}/sw.js` });
  await guard.allowSigning();
  assert.equal(guard.state.kind, "kept");
});

test("after a first visit's worker keeps the build, the same page watches for its replacement", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  const container = new Container();
  const { guard } = await guarded(served, env, container);
  assert.equal(guard.state.kind, "trusting");
  container.registration!.found({ scriptURL: `${ORIGIN}/sw.js` });
  await install(env);
  for (const listener of container.listeners.message!) listener({ data: { type: "pikibun-web-build", outcome: "took" } });
  await settle();
  assert.deepEqual(guard.state, { kind: "kept", version: "1.2.3", refused: null });
  container.controller = { scriptURL: `${ORIGIN}/sw.js` };
  for (const listener of container.listeners.controllerchange!) listener({});
  await settle();
  await guard.allowSigning();
  assert.equal(guard.state.kind, "kept", "the first worker taking the page is no replacement");
  served.overrides.set("/sw.js", async () => new Response("self.steal = true;"));
  container.registration!.found({ scriptURL: `${ORIGIN}/sw.js` });
  await assert.rejects(guard.allowSigning(), SigningRefused);
});

test("a page under an unsigned site's worker lets the signed build's new worker in, once that worker took the build", async t => {
  const served = await site(t);
  await served.build(null, undefined, false);
  const env = environment(served);
  await install(env);
  const registration = new Registration();
  const container = new Container(registration);
  container.controller = { scriptURL: `${ORIGIN}/sw.js` };
  const { guard } = await guarded(served, env, container);
  assert.equal(guard.state.kind, "unsigned");
  const next = "self.version = 2;\n";
  await served.build("1.2.3", changed("sw.js", next));
  assert.equal((await refresh(env, null)).outcome, "took");
  for (const listener of container.listeners.message!) listener({ data: { type: "pikibun-web-build", outcome: "took" } });
  await settle();
  assert.equal(guard.state.kind, "kept");
  registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  for (const listener of container.listeners.controllerchange!) listener({});
  await guard.allowSigning();
  await settle();
  assert.deepEqual(guard.state, { kind: "kept", version: "1.2.3", refused: null }, "the signed build's worker is no replacement to block");
});

test("a page under an unsigned site's worker lets in the signed build's new worker that took the build itself as it installed", async t => {
  const served = await site(t);
  await served.build(null, undefined, false);
  const env = environment(served);
  await install(env);
  const registration = new Registration();
  const container = new Container(registration);
  container.controller = { scriptURL: `${ORIGIN}/sw.js` };
  const { guard } = await guarded(served, env, container);
  await served.build("1.2.3", changed("sw.js", "self.version = 2;\n"));
  registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  const installed = await install(env);
  assert.equal(installed?.worker, await sha256Hex("self.version = 2;\n"), "the new worker notes its own script, which runs from now on");
  for (const listener of container.listeners.message!) listener({ data: { type: "pikibun-web-build", outcome: "took" } });
  await settle();
  for (const listener of container.listeners.controllerchange!) listener({});
  await settle();
  await guard.allowSigning();
  assert.deepEqual(guard.state, { kind: "kept", version: "1.2.3", refused: null });
  served.overrides.set("/sw.js", async () => new Response("self.steal = true;"));
  registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  await assert.rejects(guard.allowSigning(), /no signed build/, "and still blocks a worker no signed build lists");
});

test("a first visit's page, once its first worker took it, catches a site that gives the browser another script than the page", async t => {
  const served = await site(t);
  await served.build("1.2.3");
  const env = environment(served);
  const container = new Container();
  const { guard } = await guarded(served, env, container);
  await install(env);
  for (const listener of container.listeners.message!) listener({ data: { type: "pikibun-web-build", outcome: "took" } });
  container.controller = { scriptURL: `${ORIGIN}/sw.js` };
  for (const listener of container.listeners.controllerchange!) listener({});
  await settle();
  await guard.allowSigning();
  container.registration!.found({ scriptURL: `${ORIGIN}/sw.js` });
  await assert.rejects(guard.allowSigning(), /other code than it shows/);
});

test("a page whose worker the signed build's replaced catches a split view of the worker that now runs", async t => {
  const served = await site(t);
  await served.build(null, undefined, false);
  const env = environment(served);
  await install(env);
  const registration = new Registration();
  const container = new Container(registration);
  container.controller = { scriptURL: `${ORIGIN}/sw.js` };
  const { guard } = await guarded(served, env, container);
  await served.build("1.2.3", changed("sw.js", "self.version = 2;\n"));
  registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  await install(env);
  for (const listener of container.listeners.message!) listener({ data: { type: "pikibun-web-build", outcome: "took" } });
  await settle();
  for (const listener of container.listeners.controllerchange!) listener({});
  await settle();
  await guard.allowSigning();
  registration.found({ scriptURL: `${ORIGIN}/sw.js` });
  await assert.rejects(guard.allowSigning(), /other code than it shows/, "the page is given the script that runs now, and the browser another");
});

test("a controller that changes under a page that had one, to a script the page is told is the old one, is caught too", async t => {
  const { served, env, container } = await keeping(t);
  const { guard } = await guarded(served, env, container);
  for (const listener of container.listeners.controllerchange!) listener({});
  await settle();
  await assert.rejects(guard.allowSigning(), /other code than it shows/);
});

test("a page keeps signing through a prover the guard lets through", async () => {
  const signedWith: string[] = [];
  const inner: DeviceProver = {
    device: "device",
    sign: async message => { signedWith.push(new TextDecoder().decode(message)); return new Uint8Array(64); },
    prove: async () => { signedWith.push("proof"); return {} as never; },
  };
  let open = true;
  const prover = guardedProver(inner, async () => { if (!open) throw new SigningRefused("blocked"); });
  await prover.sign(new TextEncoder().encode("one"));
  await prover.prove({} as never);
  open = false;
  await assert.rejects(prover.sign(new TextEncoder().encode("two")), SigningRefused);
  await assert.rejects(prover.prove({} as never), SigningRefused);
  assert.deepEqual(signedWith, ["one", "proof"]);
  assert.equal(guardedProver(inner), inner, "no guard, the prover as it was");
  assert.equal(prover.device, "device");
});

test("the kept build's files are those of the signed manifest, read back as they were written", async t => {
  const served = await site(t);
  const dir = await served.build("1.2.3");
  const env = environment(served);
  const kept = (await refresh(env, null)).kept!;
  for (const path of ["app.0123456789.js", "facades/nsh.0123456789.js", "favicon.svg", "index.html"]) {
    const found = answer(kept, { url: `${ORIGIN}/${path}`, mode: "no-cors", method: "GET" }, ORIGIN);
    assert.equal(found.kind, "file");
    if (found.kind !== "file") continue;
    const bytes = new Uint8Array(await (await fromBuild(env, found.build, found.file)).arrayBuffer());
    assert.deepEqual(bytes, new Uint8Array(await readFile(join(dir, path))), path);
  }
});
