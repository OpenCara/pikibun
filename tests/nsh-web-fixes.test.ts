import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTROLLED_REALM_FRAME, REALM_FRAME, checkStrictPage, controlledRealm, fixWebSite } from "../scripts/nsh-web-fixes.mjs";

const app = (fields: Record<string, unknown> = {}) => JSON.stringify({ id: "com.pikibun.app", code: "app.0123456789.js", chunks: {}, entryChunks: [], linked: true, runtime: "./nsh.a68e9a58ad.js", ...fields });
const page = (json: string) => `<link rel="modulepreload" href="./nsh.a68e9a58ad.js">\n`
  + `<script type="application/json" id="nsh-fetch">["nsh.a55fa82a4c.wasm","${JSON.parse(json).code}"]</script>\n<script src="nsh-prefetch.4e97bd2e90.js"></script>\n`
  + `<script type="application/json" id="nsh-app">${json}</script>\n`
  + `<script type="module" src="nsh-start.40ff64d01a.js"></script>`;

const RUNTIME = `async run(){try{b=document.createElement(\`iframe\`),b.hidden=!0,b.setAttribute(\`aria-hidden\`,\`true\`),${REALM_FRAME},m;}catch{}}`;

async function site(t: test.TestContext, { json = app(), runtime = RUNTIME } = {}) {
  const root = await mkdtemp(join(tmpdir(), "nsh-site-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "browser.991ab24c49"));
  await writeFile(join(root, "browser.991ab24c49", "runtime.js"), runtime);
  await writeFile(join(root, "index.html"), page(json));
  return root;
}

test("a page Native Shell linked is left as it is, but for the runtime's realm frame", async t => {
  const root = await site(t);
  fixWebSite(root);
  assert.equal(await readFile(join(root, "index.html"), "utf8"), page(app()), "since 0.9.0 Native Shell links the app's modules to their files itself (longbridge/nsh#4092)");
  assert.equal(await readFile(join(root, "browser.991ab24c49", "runtime.js"), "utf8"), RUNTIME.replace(REALM_FRAME, CONTROLLED_REALM_FRAME), "the runtime's realm is a srcdoc frame");
});

test("a page Native Shell left unlinked fails the build, before anything is patched", async t => {
  const root = await site(t, { json: app({ linked: false }) });
  assert.throws(() => fixWebSite(root), /aren't linked to their files/);
  assert.equal(await readFile(join(root, "browser.991ab24c49", "runtime.js"), "utf8"), RUNTIME);
});

test("the app's realm is a frame of its own document, which a service worker controls, and the runtime waits for it", async t => {
  const patched = controlledRealm(RUNTIME);
  assert.match(patched, /b\.srcdoc=`<!doctype html><title><\/title>`,\(document\.body\?\?document\.documentElement\)\.append\(b\);await new Promise\(e=>b\.addEventListener\(`load`,e,\{once:!0\}\)\);let d=b\.contentWindow/);
  assert.throws(() => controlledRealm(patched), /no single realm frame/, "patched once");
  const root = await site(t, { runtime: "runtime" });
  assert.throws(() => fixWebSite(root), /no single realm frame/, "a runtime without the frame it patches fails the build");
});

test("a page the strict script policy would stop fails the build", () => {
  const linked = page(app());
  assert.doesNotThrow(() => checkStrictPage(linked));
  assert.throws(() => checkStrictPage(page(app({ linked: false }))), /aren't linked to their files/, "an import map and blob: modules");
  assert.throws(() => checkStrictPage(`${linked}<script>const fetches = new Map();</script>`), /inline script/);
  assert.throws(() => checkStrictPage(`${linked}<script type="module">import "./x.js";</script>`), /inline script/);
  assert.throws(() => checkStrictPage("<script src=\"nsh-start.40ff64d01a.js\"></script>"), /no #nsh-app/);
  for (const look of [' data-src="x.js"', ' data-type="application/json"']) {
    assert.throws(() => checkStrictPage(`${linked}<script${look}>alert(1)</script>`), /inline script/, `${look} is no src or type`);
  }
  assert.throws(() => checkStrictPage(linked.replace('id="nsh-app"', 'data-id="nsh-app"')), /no #nsh-app/);
});
