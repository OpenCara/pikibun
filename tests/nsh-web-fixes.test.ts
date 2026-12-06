import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTROLLED_REALM_FRAME, DRAWN_WIDTH, MEASURE_TEXT, PATCHED_MEASURE_TEXT, REALM_FRAME, checkStrictPage, controlledRealm, fixWebSite } from "../scripts/nsh-web-fixes.mjs";

const LOADER = `import(\`./browser.991ab24c49/runtime.js\`);const imports={nsh:{${MEASURE_TEXT},measure_numeric_text:()=>0}};`;
const page = (loader: string, linked = true) => `<link rel="modulepreload" href="./${loader}">\n`
  + `<script type="application/json" id="nsh-fetch">["app.0123456789.js"]</script>\n<script src="nsh-prefetch.4e97bd2e90.js"></script>\n`
  + `<script type="application/json" id="nsh-app">{"code":"app.0123456789.js","runtime":"./${loader}","linked":${linked}}</script>\n`
  + `<script type="module" src="nsh-start.40ff64d01a.js"></script>`;

const RUNTIME = `async run(){try{x=document.createElement(\`iframe\`),x.hidden=!0,${REALM_FRAME},h;}catch{}}`;

async function site(t: test.TestContext, loader = LOADER, runtime = RUNTIME) {
  const root = await mkdtemp(join(tmpdir(), "nsh-site-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "browser.991ab24c49"));
  await writeFile(join(root, "browser.991ab24c49", "runtime.js"), runtime);
  await writeFile(join(root, "nsh.89070fe10a.js"), loader);
  await writeFile(join(root, "nsh.89070fe10a.js.br"), "stale");
  await writeFile(join(root, "index.html"), page("nsh.89070fe10a.js"));
  return root;
}

test("text is measured as the page draws it, in a renamed loader", async t => {
  const root = await site(t);
  const { loader } = fixWebSite(root);
  const names = await readdir(root);
  assert.ok(!names.includes("nsh.89070fe10a.js") && !names.includes("nsh.89070fe10a.js.br"));
  assert.match(loader, /^nsh\.[0-9a-f]{10}\.js$/);
  assert.ok(existsSync(join(root, `${loader}.br`)) && existsSync(join(root, `${loader}.gz`)));
  assert.equal(await readFile(join(root, "index.html"), "utf8"), page(loader));
  assert.equal(await readFile(join(root, loader), "utf8"), `${DRAWN_WIDTH}\n${LOADER.replace(MEASURE_TEXT, PATCHED_MEASURE_TEXT)}`);
  assert.equal(await readFile(join(root, "browser.991ab24c49", "runtime.js"), "utf8"), RUNTIME.replace(REALM_FRAME, CONTROLLED_REALM_FRAME), "the runtime's realm is a srcdoc frame");
});

test("the app's realm is a frame of its own document, which a service worker controls, and the runtime waits for it", async t => {
  const patched = controlledRealm(RUNTIME);
  assert.match(patched, /x\.srcdoc=`<!doctype html><title><\/title>`,\(document\.body\?\?document\.documentElement\)\.append\(x\);await new Promise\(e=>x\.addEventListener\(`load`,e,\{once:!0\}\)\);let d=x\.contentWindow/);
  assert.throws(() => controlledRealm(patched), /no single realm frame/, "patched once");
  const root = await site(t, LOADER, "runtime");
  assert.throws(() => fixWebSite(root), /no single realm frame/, "a runtime without the frame it patches fails the build");
});

test("a page the strict script policy would stop fails the build", async t => {
  assert.doesNotThrow(() => checkStrictPage(page("nsh.89070fe10a.js")));
  assert.throws(() => checkStrictPage(page("nsh.89070fe10a.js", false)), /aren't linked to their files/, "an import map and blob: modules");
  assert.throws(() => checkStrictPage(`${page("nsh.89070fe10a.js")}<script>const fetches = new Map();</script>`), /inline script/);
  assert.throws(() => checkStrictPage(`${page("nsh.89070fe10a.js")}<script type="module">import "./x.js";</script>`), /inline script/);
  assert.throws(() => checkStrictPage("<script src=\"nsh-start.40ff64d01a.js\"></script>"), /no #nsh-app/);
  for (const look of [' data-src="x.js"', ' data-type="application/json"']) {
    assert.throws(() => checkStrictPage(`${page("nsh.89070fe10a.js")}<script${look}>alert(1)</script>`), /inline script/, `${look} is no src or type`);
  }
  assert.throws(() => checkStrictPage(page("nsh.89070fe10a.js").replace('id="nsh-app"', 'data-id="nsh-app"')), /no #nsh-app/);
  const root = await site(t);
  await writeFile(join(root, "index.html"), page("nsh.89070fe10a.js", false));
  assert.throws(() => fixWebSite(root), /aren't linked/);
});

test("a loader without the measure_text it patches fails the build", async t => {
  const root = await site(t, "import(`./browser.991ab24c49/runtime.js`)");
  assert.throws(() => fixWebSite(root), /no single measure_text/);
});

function textWidth(drawn: (font: string, text: string) => number, measured: (font: string, text: string) => number, { body = true } = {}) {
  type Node = {
    style: Record<string, string>; textContent: string; isConnected: boolean;
    setAttribute(): void; append(child: Node): void; getBoundingClientRect(): { width: number };
  };
  const spans: Node[] = [];
  const fontListeners: (() => void)[] = [];
  const element = (): Node => {
    const node: Node = {
      style: {}, textContent: "", isConnected: false,
      setAttribute() {},
      append(child) { child.isConnected = true; },
      getBoundingClientRect: () => ({ width: drawn(node.style.font ?? "", node.textContent) }),
    };
    spans.push(node);
    return node;
  };
  const document = {
    createElement: element,
    body: body ? { append(child: Node) { child.isConnected = true; } } : null,
    fonts: { addEventListener: (type: string, listener: () => void) => type === "loadingdone" && fontListeners.push(listener) },
  };
  const width = new Function("document", `${DRAWN_WIDTH};return __pikibunTextWidth;`)(document);
  const context = { font: "", measureText(text: string) { return { width: measured(this.font, text) }; } };
  return { measure: (font: string, text: string) => width(context, font, text) as number, context, fontsLoaded: () => fontListeners.forEach(f => f()), spans };
}

const SYSTEM = "400 15px -apple-system, BlinkMacSystemFont, sans-serif";
const CODE = "400 13px monospace, -apple-system, BlinkMacSystemFont, sans-serif";

test("text in a font the canvas measures as the page draws it is measured on the canvas", () => {
  const page = textWidth((_, text) => text.length * 7, (_, text) => text.length * 7);
  assert.equal(page.measure(SYSTEM, "repositories"), 84);
  assert.equal(page.context.font, SYSTEM);
  page.spans.at(-1)!.textContent = "";
  assert.equal(page.measure(SYSTEM, "and"), 21);
  assert.equal(page.spans.at(-1)!.textContent, "");
});

test("text in a font the canvas measures narrower than the page draws it is measured as the page draws it", () => {
  const inDom: string[] = [];
  const drawn = (font: string, text: string) => {
    if (!text.startsWith("The quick")) inDom.push(text);
    return text.length * (font === SYSTEM ? 8 : 7.8);
  };
  const measured = (font: string, text: string) => text.length * (font === SYSTEM ? 7.2 : 7.8);
  const page = textWidth(drawn, measured);
  assert.equal(page.measure(SYSTEM, "If the answer is "), 17 * 8);
  assert.equal(page.measure(CODE, "10.x"), 4 * 7.8);
  assert.equal(page.measure(SYSTEM, "repositories"), 12 * 8);
  assert.deepEqual(inDom, ["If the answer is ", "repositories"], "only the system font's text is drawn to be measured");
});

test("a difference within half a pixel or 0.2% keeps the canvas", () => {
  const page = textWidth((_, text) => text.length * 7 + 0.4, (_, text) => text.length * 7);
  assert.equal(page.measure(SYSTEM, "and"), 21);
});

test("before the page has a body the canvas measures, and the font is decided later", () => {
  const page = textWidth((_, text) => text.length * 8, (_, text) => text.length * 7, { body: false });
  assert.equal(page.measure(SYSTEM, "and"), 21);
  assert.equal(page.spans.length, 0);
});

test("a font that loads decides each font again", () => {
  let loaded = false;
  const page = textWidth((_, text) => text.length * (loaded ? 8 : 7), (_, text) => text.length * 7);
  assert.equal(page.measure(SYSTEM, "and"), 21);
  loaded = true;
  assert.equal(page.measure(SYSTEM, "and"), 21, "decided until a font loads");
  page.fontsLoaded();
  assert.equal(page.measure(SYSTEM, "and"), 24);
});
