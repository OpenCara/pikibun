import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

export const MEASURE_TEXT = "measure_text:(e,t,n,r)=>(++this.measureUses>=5e3&&(this.measureUses=0,this.measure=q()),this.measure.font=this.str(e,t),this.measure.measureText(this.str(n,r)).width)";
export const PATCHED_MEASURE_TEXT = "measure_text:(e,t,n,r)=>(++this.measureUses>=5e3&&(this.measureUses=0,this.measure=q()),__pikibunTextWidth(this.measure,this.str(e,t),this.str(n,r)))";

export const DRAWN_WIDTH = String.raw`const __pikibunInDom=new Map,__pikibunSample="The quick brown fox jumps over the lazy dog, 0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ";let __pikibunSpan=null;typeof document<"u"&&document.fonts?.addEventListener?.("loadingdone",()=>__pikibunInDom.clear());function __pikibunDomWidth(f,s){if(typeof document>"u"||!document.body)return null;if(!__pikibunSpan?.isConnected){let b=document.createElement("div");b.setAttribute("aria-hidden","true");b.style.cssText="position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;contain:strict";__pikibunSpan=document.createElement("span");__pikibunSpan.style.cssText="position:absolute;left:0;top:0;white-space:pre;letter-spacing:normal;word-spacing:normal;text-transform:none;font-kerning:auto;font-feature-settings:normal";b.append(__pikibunSpan);document.body.append(b)}__pikibunSpan.style.font=f;__pikibunSpan.textContent=s;return __pikibunSpan.getBoundingClientRect().width}function __pikibunTextWidth(c,f,s){c.font=f;let d=__pikibunInDom.get(f);if(d===void 0){let w=__pikibunDomWidth(f,__pikibunSample);if(w==null)return c.measureText(s).width;let m=c.measureText(__pikibunSample).width;d=Math.abs(w-m)>Math.max(.5,m*.002);__pikibunInDom.set(f,d)}return d&&__pikibunDomWidth(f,s)||c.measureText(s).width}`;

export const REALM_FRAME = "(document.body??document.documentElement).append(x);let d=x.contentWindow";
export const CONTROLLED_REALM_FRAME = "x.srcdoc=`<!doctype html><title></title>`,(document.body??document.documentElement).append(x);await new Promise(e=>x.addEventListener(`load`,e,{once:!0}));let d=x.contentWindow";

export function controlledRealm(source) {
  if (source.split(REALM_FRAME).length !== 2) {
    throw new Error("nsh-web-fixes: the web runtime has no single realm frame to patch. If the pinned Native Shell gives its realm a document a service worker controls, remove controlledRealm; otherwise update REALM_FRAME and CONTROLLED_REALM_FRAME.");
  }
  return source.replace(REALM_FRAME, () => CONTROLLED_REALM_FRAME);
}

const hash10 = text => createHash("sha256").update(text).digest("hex").slice(0, 10);

function only(entries, pattern, what) {
  const found = entries.filter(name => pattern.test(name));
  if (found.length !== 1) throw new Error(`nsh-web-fixes: expected one ${what}, found ${found.length}`);
  return found[0];
}

function writeWithCompressed(file, content, compressed) {
  writeFileSync(file, content);
  if (!compressed) return;
  writeFileSync(`${file}.br`, brotliCompressSync(content, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }));
  writeFileSync(`${file}.gz`, gzipSync(content, { level: 9 }));
}

function removeWithCompressed(file) {
  for (const name of [file, `${file}.br`, `${file}.gz`]) rmSync(name, { force: true });
}

export function checkStrictPage(html) {
  for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/(^|\s)src\s*=/i.test(attributes) || /(^|\s)type\s*=\s*["']?application\/json\b/i.test(attributes)) continue;
    throw new Error(`nsh-web-fixes: the page has an inline script, which its Content-Security-Policy refuses: <script${attributes}>${body.slice(0, 80)}`);
  }
  const app = /<script\b[^>]*\sid="nsh-app"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!app) throw new Error("nsh-web-fixes: the page has no #nsh-app to start");
  if (JSON.parse(app[1]).linked !== true) {
    throw new Error("nsh-web-fixes: the app's modules aren't linked to their files, so the runtime would add an import map and blob: modules, which the page's Content-Security-Policy refuses: import Native Shell's modules by name (import { x } from \"nsh\"), not whole");
  }
}

export function fixWebSite(site) {
  checkStrictPage(readFileSync(path.join(site, "index.html"), "utf8"));
  const entries = readdirSync(site);
  const loader = only(entries, /^nsh\.[0-9a-f]{10}\.js$/, "nsh.<hash>.js");
  const loaderSource = readFileSync(path.join(site, loader), "utf8");
  if (loaderSource.split(MEASURE_TEXT).length !== 2) {
    throw new Error(`nsh-web-fixes: ${loader} has no single measure_text to patch. If the pinned Native Shell measures text as the page draws it, remove scripts/nsh-web-fixes.mjs; otherwise update MEASURE_TEXT and PATCHED_MEASURE_TEXT.`);
  }
  const newLoaderSource = `${DRAWN_WIDTH}\n${loaderSource}`.replace(MEASURE_TEXT, () => PATCHED_MEASURE_TEXT);
  const newLoader = `nsh.${hash10(newLoaderSource)}.js`;
  const loaderCompressed = existsSync(path.join(site, `${loader}.br`));
  removeWithCompressed(path.join(site, loader));
  writeWithCompressed(path.join(site, newLoader), newLoaderSource, loaderCompressed);

  let referenced = false;
  for (const name of readdirSync(site)) {
    const file = path.join(site, name);
    if (!/\.(html|js|json|webmanifest)$/.test(name) || !statSync(file).isFile()) continue;
    const text = readFileSync(file, "utf8");
    if (!text.includes(loader)) continue;
    referenced = true;
    writeWithCompressed(file, text.replaceAll(loader, newLoader), existsSync(`${file}.br`));
  }
  if (!referenced) throw new Error(`nsh-web-fixes: nothing in ${site} loads ${loader}`);
  const runtime = path.join(site, only(readdirSync(site), /^browser\.[0-9a-f]{10}$/, "browser.<hash>"), "runtime.js");
  writeWithCompressed(runtime, controlledRealm(readFileSync(runtime, "utf8")), existsSync(`${runtime}.br`));
  return { loader: newLoader };
}
