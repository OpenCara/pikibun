import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

export const REALM_FRAME = "(document.body??document.documentElement).append(b);let d=b.contentWindow";
export const CONTROLLED_REALM_FRAME = "b.srcdoc=`<!doctype html><title></title>`,(document.body??document.documentElement).append(b);await new Promise(e=>b.addEventListener(`load`,e,{once:!0}));let d=b.contentWindow";

export function controlledRealm(source) {
  if (source.split(REALM_FRAME).length !== 2) {
    throw new Error("nsh-web-fixes: the web runtime has no single realm frame to patch. If the pinned Native Shell gives its realm a document a service worker controls, remove controlledRealm; otherwise update REALM_FRAME and CONTROLLED_REALM_FRAME.");
  }
  return source.replace(REALM_FRAME, () => CONTROLLED_REALM_FRAME);
}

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

const APP_JSON = /(<script\b[^>]*\sid="nsh-app"[^>]*>)([\s\S]*?)(<\/script>)/i;

export function checkStrictPage(html) {
  for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/(^|\s)src\s*=/i.test(attributes) || /(^|\s)type\s*=\s*["']?application\/json\b/i.test(attributes)) continue;
    throw new Error(`nsh-web-fixes: the page has an inline script, which its Content-Security-Policy refuses: <script${attributes}>${body.slice(0, 80)}`);
  }
  const app = APP_JSON.exec(html);
  if (!app) throw new Error("nsh-web-fixes: the page has no #nsh-app to start");
  if (JSON.parse(app[2]).linked !== true) {
    throw new Error("nsh-web-fixes: the app's modules aren't linked to their files, so the runtime would add an import map and blob: modules, which the page's Content-Security-Policy refuses: import Native Shell's modules by name (import { x } from \"nsh\"), not whole");
  }
}

export function fixWebSite(site) {
  checkStrictPage(readFileSync(path.join(site, "index.html"), "utf8"));
  const runtime = path.join(site, only(readdirSync(site), /^browser\.[0-9a-f]{10}$/, "browser.<hash>"), "runtime.js");
  writeWithCompressed(runtime, controlledRealm(readFileSync(runtime, "utf8")), existsSync(`${runtime}.br`));
}
