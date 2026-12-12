import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createStaticHandler } from "../apps/server/src/static.ts";
import { UPDATE_SIGNING_KEY } from "../packages/shared/src/update-signature.ts";
import { pagePolicy as sharedPagePolicy } from "../packages/shared/src/page-policy.ts";
import { buildServiceWorker, pagePolicy, releaseKey, webBuildVersion, withBase, writePagePolicy } from "../scripts/nsh.mjs";
import { releasePublicKey, updateMessage } from "../scripts/sign-update.mjs";
import { siteFiles, signWebBuild, webBuildDifferences, writeWebBuild } from "../scripts/sign-web.mjs";
import { describe, verifyOrigin } from "../scripts/verify-web.mjs";
import { compareVersions, parseWebBuild, parseWebPolicy, sha256Hex, verifyWebBuild, WEB_BUILD, WEB_BUILD_SIGNATURE, WEB_POLICY, webBuildMessage, webBuildText, webPolicyText } from "../scripts/web-build.mjs";

async function directory(t: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "web-build-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function fixtureSite(t: TestContext): Promise<string> {
  const site = await directory(t);
  await mkdir(join(site, "facades"));
  await writeFile(join(site, "index.html"), "<!doctype html>\n<html><head>\n<title>Pikibun</title>\n</head><body><script type=\"module\" src=\"app.0123456789.js\"></script></body></html>\n");
  await writeFile(join(site, "app.0123456789.js"), "console.log('the app');\n");
  await writeFile(join(site, "app.0123456789.js.br"), "compressed");
  await writeFile(join(site, "facades", "nsh.0123456789.js"), "export const nsh = 1;\n");
  await writeFile(join(site, "sw.js"), "self.addEventListener('install', () => {});\n");
  await writeFile(join(site, "favicon.svg"), "<svg></svg>\n");
  withBase(site);
  return site;
}

function keys(): { privateKey: KeyObject; publicKey: KeyObject; spki: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicKey, spki: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
}

test("a web build lists every file it holds with its size and SHA-256, in one written form, and its version", async t => {
  const site = await fixtureSite(t);
  const text = writeWebBuild(site, "1.2.3");
  assert.equal(await readFile(join(site, WEB_BUILD), "utf8"), text);
  const build = parseWebBuild(text);
  assert.equal(build.version, "1.2.3");
  assert.deepEqual(build.files.map(file => file.path), ["app.0123456789.js", "app.0123456789.js.br", "facades/nsh.0123456789.js", "favicon.svg", "index.html", "sw.js"]);
  const page = await readFile(join(site, "index.html"));
  assert.deepEqual(build.files.find(file => file.path === "index.html"), { path: "index.html", size: page.length, sha256: createHash("sha256").update(page).digest("hex") });
  assert.equal(webBuildText(build), text);
  assert.deepEqual(webBuildDifferences(site), []);
  assert.equal(parseWebBuild(writeWebBuild(site)).version, null, "a build without a version is a development build");
  await writeFile(join(site, WEB_BUILD_SIGNATURE), "stale\n");
  writeWebBuild(site, "1.2.4");
  assert.ok(!existsSync(join(site, WEB_BUILD_SIGNATURE)), "a manifest written again drops the old signature");
});

test("a manifest is refused unless it is in its one written form, with plain names listed once each", () => {
  const good = webBuildText({ version: "1.2.3", files: [{ path: "a.js", size: 1, sha256: "a".repeat(64) }, { path: "dir/b.js", size: 2, sha256: "b".repeat(64) }] });
  assert.doesNotThrow(() => parseWebBuild(good));
  const mangled = (change: (value: { format: string; version: unknown; files: Record<string, unknown>[] }) => unknown) => {
    const value = JSON.parse(good);
    return `${JSON.stringify(change(value) ?? value, null, 1)}\n`;
  };
  const refused: [string, string][] = [
    ["spacing", good.replace(/\n/g, "\n ")],
    ["no newline", good.trimEnd()],
    ["keys in another order", `${JSON.stringify({ version: "1.2.3", format: JSON.parse(good).format, files: JSON.parse(good).files }, null, 1)}\n`],
    ["another format", mangled(value => { value.format = "pikibun web build v2"; })],
    ["a version that isn't one", mangled(value => { value.version = "1.2"; })],
    ["a field more", mangled(value => { (value.files[0] as Record<string, unknown>).mode = 1; })],
    ["files out of order", mangled(value => { value.files.reverse(); })],
    ["a file twice", mangled(value => { value.files[1] = value.files[0]!; })],
    ["a path up", mangled(value => { value.files[0]!.path = "../a.js"; })],
    ["a hidden file", mangled(value => { value.files[0]!.path = ".env"; })],
    ["an empty segment", mangled(value => { value.files[1]!.path = "dir//b.js"; })],
    ["a rooted path", mangled(value => { value.files[0]!.path = "/a.js"; })],
    ["the manifest itself", mangled(value => { value.files[0]!.path = WEB_BUILD; })],
    ["a bad digest", mangled(value => { value.files[0]!.sha256 = "A".repeat(64); })],
    ["a negative size", mangled(value => { value.files[0]!.size = -1; })],
    ["not JSON", "{"],
  ];
  for (const [what, text] of refused) assert.throws(() => parseWebBuild(text), Error, what);
});

test("a site with a link, or a name a manifest doesn't take, fails the build", async t => {
  const site = await fixtureSite(t);
  await symlink(join(site, "favicon.svg"), join(site, "linked.svg"));
  assert.throws(() => siteFiles(site), /is a link/);
  await rm(join(site, "linked.svg"));
  await writeFile(join(site, ".hidden"), "x");
  assert.throws(() => siteFiles(site), /isn't a name a web build takes/);
});

test("the release signs what the browser checks: the manifest's SHA-256 under its own heading, with the key the page carries", async t => {
  const site = await fixtureSite(t);
  const text = writeWebBuild(site, "1.2.3");
  const key = keys();
  assert.deepEqual(signWebBuild(site, key.privateKey, key.publicKey), { version: "1.2.3", files: 6 });
  const signature = await readFile(join(site, WEB_BUILD_SIGNATURE), "utf8");
  assert.equal((await verifyWebBuild(text, signature, key.spki))?.version, "1.2.3");
  assert.equal(await verifyWebBuild(text, signature, keys().spki), null, "another key");
  assert.equal(await verifyWebBuild(text.replace("1.2.3", "1.2.4"), signature, key.spki), null, "a signature never carries over to another version");
  assert.equal(await verifyWebBuild(text, "AAAA", key.spki), null);
  const digest = await sha256Hex(text);
  assert.equal(webBuildMessage(digest), `pikibun web build v1\n${digest}\n`);
  const update = sign(null, Buffer.from(updateMessage(WEB_BUILD, digest)), key.privateKey).toString("base64");
  assert.equal(await verifyWebBuild(text, update, key.spki), null, "a desktop update's signature isn't a web build's");
  const unversioned = webBuildText({ version: null, files: parseWebBuild(text).files });
  const signedUnversioned = sign(null, Buffer.from(webBuildMessage(await sha256Hex(unversioned))), key.privateKey).toString("base64");
  assert.equal(await verifyWebBuild(unversioned, signedUnversioned, key.spki), null, "a signed build has a version");
});

test("the release refuses to sign a build that isn't what its manifest lists, one without a version, or with a key the page doesn't carry", async t => {
  const site = await fixtureSite(t);
  const key = keys();
  writeWebBuild(site);
  assert.throws(() => signWebBuild(site, key.privateKey, key.publicKey), /has no version/);
  writeWebBuild(site, "1.2.3");
  await writeFile(join(site, "favicon.svg"), "<svg>changed</svg>\n");
  await writeFile(join(site, "extra.js"), "1");
  await rm(join(site, "sw.js"));
  assert.throws(() => signWebBuild(site, key.privateKey, key.publicKey), /favicon\.svg isn't the file the manifest lists\nsw\.js is listed and missing\nextra\.js is there and not listed/);
  writeWebBuild(site, "1.2.3");
  assert.throws(() => signWebBuild(site, key.privateKey, releasePublicKey()), /doesn't match UPDATE_SIGNING_KEY/);
  assert.ok(!existsSync(join(site, WEB_BUILD_SIGNATURE)), "nothing is written");
});

test("versions are ordered as semantic versions, prereleases before their release", () => {
  const ordered = ["0.9.9", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.0.1", "1.10.0", "2.0.0"];
  for (let one = 0; one < ordered.length; one++) {
    for (let other = 0; other < ordered.length; other++) {
      assert.equal(compareVersions(ordered[one]!, ordered[other]!), Math.sign(one - other), `${ordered[one]} against ${ordered[other]}`);
    }
  }
  assert.throws(() => compareVersions("1.0", "1.0.0"));
  assert.equal(webBuildVersion({ PIKIBUN_VERSION: "1.2.3-beta.1" }), "1.2.3-beta.1");
  assert.equal(webBuildVersion({}), null);
  assert.throws(() => webBuildVersion({ PIKIBUN_VERSION: "v1.2.3" }), /a release's/);
});

test("the build's page names its base, as the server would, and its compressed copies say the same", async t => {
  const site = await fixtureSite(t);
  const page = await readFile(join(site, "index.html"), "utf8");
  assert.match(page, /^<!doctype html>\n<html><head>\n<base href="\/">\n<title>/);
  await writeFile(join(site, "index.html.gz"), "stale");
  await writeFile(join(site, "index.html"), page.replace('<base href="/">\n', ""));
  withBase(site);
  assert.equal(await readFile(join(site, "index.html"), "utf8"), page);
  assert.equal(gunzipSync(await readFile(join(site, "index.html.gz"))).toString(), page);
  withBase(site);
  assert.equal(await readFile(join(site, "index.html"), "utf8"), page, "once");
});

test("the service worker is built with the key it checks signatures with, the release's unless told another", async t => {
  const site = await directory(t);
  await buildServiceWorker(site);
  const built = await readFile(join(site, "sw.js"), "utf8");
  assert.equal(releaseKey(), UPDATE_SIGNING_KEY);
  assert.ok(built.includes(UPDATE_SIGNING_KEY));
  assert.ok(built.includes("pikibun-open") && built.includes("notificationclick"), "it still shows pushed notifications and opens their page");
  assert.ok(!built.includes("PIKIBUN_RELEASE_KEY"));
  const other = keys().spki;
  await buildServiceWorker(site, { publicKey: other });
  assert.ok((await readFile(join(site, "sw.js"), "utf8")).includes(other));
});

test("the build writes the page's policy beside it, the one the server sends with the page, so the signed manifest lists it", async t => {
  const site = await fixtureSite(t);
  assert.deepEqual(await pagePolicy(), sharedPagePolicy());
  await writePagePolicy(site);
  const text = await readFile(join(site, WEB_POLICY), "utf8");
  assert.equal(text, webPolicyText(sharedPagePolicy()));
  assert.deepEqual(parseWebPolicy(text), sharedPagePolicy());
  const page = await createStaticHandler(site)(new Request("https://pikibun.example/"));
  assert.equal(page.headers.get("content-security-policy"), parseWebPolicy(text)["content-security-policy"], "with no mesh.json, the policy the server sends with its page");
  assert.ok(parseWebBuild(writeWebBuild(site, "1.2.3")).files.some(file => file.path === WEB_POLICY));
});

test("a page's policy is refused unless it is in its one written form, and sets only the page's policies", () => {
  const good = webPolicyText({ "content-security-policy": "default-src 'self'", "referrer-policy": "no-referrer" });
  assert.deepEqual(parseWebPolicy(good), { "content-security-policy": "default-src 'self'", "referrer-policy": "no-referrer" });
  const policy = (headers: unknown, format = "pikibun web policy v1") => `${JSON.stringify({ format, headers }, null, 1)}\n`;
  const refused: [string, string][] = [
    ["no newline", good.trimEnd()],
    ["headers out of order", policy({ "referrer-policy": "no-referrer", "content-security-policy": "default-src 'self'" })],
    ["another format", policy({ "content-security-policy": "default-src 'self'" }, "pikibun web policy v2")],
    ["another header", policy({ "content-security-policy": "default-src 'self'", "set-cookie": "a=b" })],
    ["no content-security-policy", policy({ "referrer-policy": "no-referrer" })],
    ["a header of two lines", policy({ "content-security-policy": "default-src 'self'\r\nset-cookie: a=b" })],
    ["an empty header", policy({ "content-security-policy": "" })],
    ["a header that isn't text", policy({ "content-security-policy": 1 })],
    ["a field more", `${JSON.stringify({ format: "pikibun web policy v1", headers: { "content-security-policy": "default-src 'self'" }, relays: [] }, null, 1)}\n`],
    ["not JSON", "{"],
  ];
  for (const [what, text] of refused) assert.throws(() => parseWebPolicy(text), Error, what);
});

function served(site: string): (url: string, init?: RequestInit) => Promise<Response> {
  return async (url, init) => createStaticHandler(site)(new Request(url, init));
}

test("verify-web passes a site that serves the signed build it lists, and names each file that differs", async t => {
  const site = await fixtureSite(t);
  writeWebBuild(site, "1.2.3");
  const key = keys();
  signWebBuild(site, key.privateKey, key.publicKey);
  const origin = "https://pikibun.example";
  const passed = await verifyOrigin(`${origin}/some/page`, { publicKey: key.publicKey, fetch: served(site), version: "1.2.3", requireSigned: true });
  assert.deepEqual(passed, { origin, signed: true, version: "1.2.3", files: 6, problems: [] });
  assert.equal(describe(passed), "https://pikibun.example serves Pikibun's signed web build 1.2.3: all 6 files are the ones it lists.");

  const asked: string[] = [];
  const watched = served(site);
  await verifyOrigin(origin, { publicKey: key.publicKey, fetch: (url, init) => { asked.push(`${new URL(url).pathname} ${new Headers(init?.headers).get("service-worker") ?? ""}`.trim()); return watched(url, init); } });
  assert.ok(asked.includes("/sw.js script"), "the worker is asked for as a browser asks for it");
  assert.ok(asked.includes("/"), "and the page at the root");
  const published = await readFile(join(site, WEB_BUILD), "utf8");
  assert.deepEqual((await verifyOrigin(origin, { publicKey: key.publicKey, fetch: served(site), manifest: published })).problems, [], "the manifest published with the release");
  assert.deepEqual((await verifyOrigin(origin, { publicKey: key.publicKey, fetch: served(site), manifest: published.replace("1.2.3", "1.2.2") })).problems,
    ["https://pikibun.example serves another web-build.json than the one given"]);

  await writeFile(join(site, "favicon.svg"), "<svg>changed</svg>\n");
  await rm(join(site, "facades", "nsh.0123456789.js"));
  const changed = await verifyOrigin(origin, { publicKey: key.publicKey, fetch: served(site), version: "1.2.4" });
  assert.equal(changed.signed, true);
  assert.equal(changed.problems.length, 3);
  assert.match(changed.problems[0]!, /^facades\/nsh\.0123456789\.js: \d+ bytes with SHA-256 [0-9a-f]{64}, and the build lists 22 bytes/, "a missing file the server answers with its page");
  assert.match(changed.problems[1]!, /^favicon\.svg: 19 bytes/);
  assert.match(changed.problems[2]!, /serves web build 1\.2\.3, not 1\.2\.4/);
  assert.match(describe(changed), /doesn't pass:\n  facades/);
});

test("verify-web says a build is unsigned, and fails it only when told to; a signature by another key fails", async t => {
  const site = await fixtureSite(t);
  writeWebBuild(site);
  const origin = "https://pikibun.example";
  const key = keys();
  const unsigned = await verifyOrigin(origin, { publicKey: key.publicKey, fetch: served(site) });
  assert.deepEqual(unsigned, { origin, signed: false, version: null, files: 6, problems: [] });
  assert.equal(describe(unsigned), "https://pikibun.example serves an unsigned web build: all 6 files are the ones it lists, and nobody signed that list.");
  const required = await verifyOrigin(origin, { publicKey: key.publicKey, fetch: served(site), requireSigned: true });
  assert.deepEqual(required.problems, ["https://pikibun.example serves an unsigned web build: it has no web-build.json.sig"]);
  writeWebBuild(site, "1.2.3");
  const other = keys();
  signWebBuild(site, other.privateKey, other.publicKey);
  const foreign = await verifyOrigin(origin, { publicKey: key.publicKey, fetch: served(site) });
  assert.equal(foreign.signed, false);
  assert.match(foreign.problems[0]!, /isn't a signature of this web-build\.json by Pikibun's release key/);
  await rm(join(site, WEB_BUILD));
  const none = await verifyOrigin(origin, { publicKey: key.publicKey, fetch: served(site) });
  assert.match(none.problems[0]!, /serves no web-build\.json \(it answers with a page\)/);
});
