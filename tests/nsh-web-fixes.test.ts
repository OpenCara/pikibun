import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTROLLED_REALM_FRAME, FACADE_HOST, REALM_FRAME, RUNTIME_PROLOGUE, WHOLE_RUNTIME, checkStrictPage, controlledRealm, facade, fixWebSite, importBlock, linkApp, linkedCode,
} from "../scripts/nsh-web-fixes.mjs";

const APP = "app.0123456789.js";
const CODE = `${WHOLE_RUNTIME}import{append as t,text as r}from"nsh:rt";import{mount as i,platform as O}from"nsh";import qe from"process";`
  + `${RUNTIME_PROLOGUE}0.8.1\`),e.setup(null,null,null,null,\`{}\`),i(()=>t(r(qe.platform)));`
  + "async function share(){try{let{Share:e}=await import(`nsh-extra`);return e}catch{return null}}";
const NATIVES = { nsh: ["mount", "platform"], process: ["default"] };
const app = (fields: Record<string, unknown> = {}) => JSON.stringify({ id: "com.pikibun.app", code: APP, chunks: {}, entryChunks: [], nativeExports: NATIVES, runtime: "./nsh.a68e9a58ad.js", ...fields });
const page = (json: string) => `<link rel="modulepreload" href="./nsh.a68e9a58ad.js">\n`
  + `<script type="application/json" id="nsh-fetch">["nsh.a55fa82a4c.wasm","${JSON.parse(json).code}"]</script>\n<script src="nsh-prefetch.4e97bd2e90.js"></script>\n`
  + `<script type="application/json" id="nsh-app">${json}</script>\n`
  + `<script type="module" src="nsh-start.40ff64d01a.js"></script>`;

const RUNTIME = `async run(){try{b=document.createElement(\`iframe\`),b.hidden=!0,b.setAttribute(\`aria-hidden\`,\`true\`),${REALM_FRAME},m;}catch{}}`;

async function site(t: test.TestContext, { code = CODE, json = app(), runtime = RUNTIME } = {}) {
  const root = await mkdtemp(join(tmpdir(), "nsh-site-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "browser.991ab24c49"));
  await writeFile(join(root, "browser.991ab24c49", "runtime.js"), runtime);
  await writeFile(join(root, APP), code);
  await writeFile(join(root, `${APP}.br`), "stale");
  await writeFile(join(root, `${APP}.gz`), "stale");
  await writeFile(join(root, "index.html"), page(json));
  return root;
}

const appOf = (html: string) => JSON.parse(/<script\b[^>]*\sid="nsh-app"[^>]*>([\s\S]*?)<\/script>/.exec(html)![1]!) as { code: string; linked?: boolean; nativeExports: unknown };

test("the app's modules are linked to facade files, so the page needs no import map or blob: module, and its code takes a new name", async t => {
  const root = await site(t);
  const { code, facades } = fixWebSite(root);
  const names = await readdir(root);
  assert.ok(!names.includes(APP) && !names.includes(`${APP}.br`) && !names.includes(`${APP}.gz`), "the unlinked code is gone, compressed too");
  assert.match(code, /^app\.[0-9a-f]{10}\.js$/);
  assert.ok(existsSync(join(root, `${code}.br`)) && existsSync(join(root, `${code}.gz`)));
  const html = await readFile(join(root, "index.html"), "utf8");
  assert.deepEqual(appOf(html), { ...JSON.parse(app()), code, linked: true });
  assert.ok(html.includes(`["nsh.a55fa82a4c.wasm","${code}"]`) && !html.includes(APP), "what the page fetches first is the linked code");
  assert.doesNotThrow(() => checkStrictPage(html));
  assert.deepEqual(facades.map(file => file.replace(/\.[0-9a-f]{10}\.js$/, "")).sort(), ["facades/nsh", "facades/nsh-rt", "facades/process"]);
  const linked = await readFile(join(root, code), "utf8");
  const facadeOf = (prefix: string) => facades.find(file => file.startsWith(`facades/${prefix}.`))!;
  assert.ok(linked.startsWith(`import*as e from"./${facadeOf("nsh-rt")}";import{append as t,text as r}from"./${facadeOf("nsh-rt")}";import{mount as i,platform as O}from"./${facadeOf("nsh")}";import qe from"./${facadeOf("process")}";`));
  assert.equal(linked.slice(linked.indexOf(RUNTIME_PROLOGUE)), CODE.slice(CODE.indexOf(RUNTIME_PROLOGUE)), "nothing but the imports' sources changes");
  assert.ok(linked.includes("import(`nsh-extra`)"), "a module the web doesn't link stays as the app names it, and its import() fails where it is asked for");
  assert.equal(await readFile(join(root, facadeOf("nsh-rt")), "utf8"), facade("nsh:rt", ["append", "setup", "target", "text"]));
  assert.equal(await readFile(join(root, facadeOf("process")), "utf8"), facade("process", ["default"]));
  assert.equal(await readFile(join(root, "browser.991ab24c49", "runtime.js"), "utf8"), RUNTIME.replace(REALM_FRAME, CONTROLLED_REALM_FRAME), "the runtime's realm is a srcdoc frame");
});

test("a facade exports its module's names, read from the realm's modules as the app starts and again when a later gate registers them", () => {
  assert.equal(facade("process", ["default"]), `${FACADE_HOST}let e0=host.get("process")["default"];export{e0 as "default"};\nglobalThis.__nsh_browser_realm.watch(()=>{e0=host.get("process")["default"];});\n`);
  assert.equal(facade("nsh", []), FACADE_HOST);
});

test("the import block is read as the bundler writes it: by name, default, whole and for effects only", () => {
  const { statements, body } = importBlock(`import*as e from"nsh:rt";import qe,{a as b,"c d" as f}from"x";import"y";e.target?.()`);
  assert.deepEqual(statements.map(({ specifier, names, namespace }) => ({ specifier, names, namespace })), [
    { specifier: "nsh:rt", names: [], namespace: "e" }, { specifier: "x", names: ["default", "a", "c d"], namespace: null }, { specifier: "y", names: [], namespace: null },
  ]);
  assert.equal(body, `import*as e from"nsh:rt";import qe,{a as b,"c d" as f}from"x";import"y";`.length);
});

test("the build fails where the app isn't shaped as linkApp links it", () => {
  const natives = new Set(["nsh:rt", "nsh", "process", "nsh/desktop"]);
  assert.doesNotThrow(() => linkedCode(CODE, natives));
  assert.throws(() => linkedCode(CODE.replace(WHOLE_RUNTIME, "import{setup as e}from\"nsh:rt\";"), natives), /doesn't start by importing nsh:rt whole/, "Native Shell's own fix (longbridge/nsh#4092) makes this patch unneeded");
  assert.throws(() => linkedCode(CODE.replace(RUNTIME_PROLOGUE, "e.other?.(`"), natives), /doesn't call nsh:rt's target and setup/);
  assert.throws(() => linkedCode(CODE, new Set(["nsh:rt", "nsh"])), /imports process, which is no native module of the page/);
  assert.throws(() => linkedCode(CODE.replace("import qe from\"process\";", "import*as qe from\"process\";"), natives), /takes process whole/);
  assert.throws(() => linkedCode(`${CODE}import(\`nsh/desktop\`).then(m=>m.Window);`, natives), /loads nsh\/desktop with import\(\)/);
});

test("a page Native Shell links itself, or an app with chunks, fails the build so the patch is looked at again", async t => {
  const linked = await site(t, { json: app({ linked: true }) });
  assert.throws(() => linkApp(linked), /links the app's modules to their files itself again \(longbridge\/nsh#4092\)/);
  const chunked = await site(t, { json: app({ chunks: { "./Later.js": "Later.0123456789.js" } }) });
  assert.throws(() => linkApp(chunked), /has chunks/);
});

test("the app's realm is a frame of its own document, which a service worker controls, and the runtime waits for it", async t => {
  const patched = controlledRealm(RUNTIME);
  assert.match(patched, /b\.srcdoc=`<!doctype html><title><\/title>`,\(document\.body\?\?document\.documentElement\)\.append\(b\);await new Promise\(e=>b\.addEventListener\(`load`,e,\{once:!0\}\)\);let d=b\.contentWindow/);
  assert.throws(() => controlledRealm(patched), /no single realm frame/, "patched once");
  const root = await site(t, { runtime: "runtime" });
  assert.throws(() => fixWebSite(root), /no single realm frame/, "a runtime without the frame it patches fails the build");
});

test("a page the strict script policy would stop fails the build", () => {
  const linked = page(app({ linked: true }));
  assert.doesNotThrow(() => checkStrictPage(linked));
  assert.throws(() => checkStrictPage(page(app())), /aren't linked to their files/, "an import map and blob: modules");
  assert.throws(() => checkStrictPage(`${linked}<script>const fetches = new Map();</script>`), /inline script/);
  assert.throws(() => checkStrictPage(`${linked}<script type="module">import "./x.js";</script>`), /inline script/);
  assert.throws(() => checkStrictPage("<script src=\"nsh-start.40ff64d01a.js\"></script>"), /no #nsh-app/);
  for (const look of [' data-src="x.js"', ' data-type="application/json"']) {
    assert.throws(() => checkStrictPage(`${linked}<script${look}>alert(1)</script>`), /inline script/, `${look} is no src or type`);
  }
  assert.throws(() => checkStrictPage(linked.replace('id="nsh-app"', 'data-id="nsh-app"')), /no #nsh-app/);
});
