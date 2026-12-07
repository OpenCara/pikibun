import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

export const REALM_FRAME = "(document.body??document.documentElement).append(b);let d=b.contentWindow";
export const CONTROLLED_REALM_FRAME = "b.srcdoc=`<!doctype html><title></title>`,(document.body??document.documentElement).append(b);await new Promise(e=>b.addEventListener(`load`,e,{once:!0}));let d=b.contentWindow";

export const WHOLE_RUNTIME = "import*as e from\"nsh:rt\";";
export const RUNTIME_PROLOGUE = "e.target?.(`";
export const FACADE_HOST = "const host=globalThis.__nsh_browser_realm.modules;\n";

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

const STATEMENT = /import\s*(?:([\w$]+)\s*,?\s*)?(?:\*\s*as\s+([\w$]+)|\{([^}]*)\})?\s*from\s*"([^"]+)"\s*;?|import\s*"([^"]+)"\s*;?/y;

export function importBlock(code) {
  const statements = [];
  STATEMENT.lastIndex = 0;
  let at = 0;
  for (let found = STATEMENT.exec(code); found; found = STATEMENT.exec(code)) {
    const [text, defaulted, namespace, named, from, bare] = found;
    const names = (named ?? "").split(",").map(part => part.trim()).filter(Boolean).map(part => part.split(/\s+as\s+/)[0].replace(/^"(.*)"$/, "$1"));
    statements.push({ start: found.index, end: found.index + text.length, specifier: from ?? bare, names: [...(defaulted ? ["default"] : []), ...names], namespace: namespace ?? null });
    at = STATEMENT.lastIndex;
  }
  return { statements, body: at };
}

export function facade(specifier, names) {
  const key = JSON.stringify(specifier);
  const values = names.map((name, index) => [`e${index}`, `host.get(${key})[${JSON.stringify(name)}]`]);
  const exported = names.map((name, index) => `let ${values[index][0]}=${values[index][1]};export{${values[index][0]} as ${JSON.stringify(name)}};\n`).join("");
  const updates = values.map(([binding, value]) => `${binding}=${value};`).join("");
  return `${FACADE_HOST}${exported}${updates ? `globalThis.__nsh_browser_realm.watch(()=>{${updates}});\n` : ""}`;
}

export function linkedCode(code, natives) {
  if (code.split(WHOLE_RUNTIME).length !== 2 || !code.startsWith(WHOLE_RUNTIME)) {
    throw new Error("nsh-web-fixes: the app's code doesn't start by importing nsh:rt whole, as Native Shell 0.8.1's bundler writes it (longbridge/nsh#4085). If the pinned Native Shell links the app itself, remove linkApp; otherwise update WHOLE_RUNTIME.");
  }
  const { statements, body } = importBlock(code);
  if (!code.startsWith(RUNTIME_PROLOGUE, body) || !new RegExp(`^e\\.target\\?\\.\\(\`[^\`]*\`\\),e\\.setup\\(`).test(code.slice(body))) {
    throw new Error("nsh-web-fixes: the app's code doesn't call nsh:rt's target and setup right after its imports. Update RUNTIME_PROLOGUE, or remove linkApp if Native Shell links the app itself.");
  }
  const wanted = new Map();
  for (const statement of statements) {
    if (!natives.has(statement.specifier)) throw new Error(`nsh-web-fixes: the app imports ${statement.specifier}, which is no native module of the page`);
    if (statement.namespace && (statement.specifier !== "nsh:rt" || statement.namespace !== "e")) {
      throw new Error(`nsh-web-fixes: the app takes ${statement.specifier} whole (import * as ${statement.namespace}), which no facade can stand for: import it by name`);
    }
    const names = wanted.get(statement.specifier) ?? new Set();
    for (const name of statement.namespace ? ["target", "setup"] : statement.names) names.add(name);
    wanted.set(statement.specifier, names);
  }
  for (const [, specifier] of code.slice(body).matchAll(/\bimport\(\s*[`"']([^`"'$]+)[`"']\s*\)/g)) {
    if (natives.has(specifier)) throw new Error(`nsh-web-fixes: the app loads ${specifier} with import(), which no facade can stand for: import it by name`);
  }
  const facades = new Map();
  for (const [specifier, names] of wanted) {
    const text = facade(specifier, [...names].sort());
    facades.set(specifier, { file: `facades/${specifier.replace(/[^A-Za-z0-9]/g, "-")}.${hash10(text)}.js`, text });
  }
  let linked = "";
  let at = 0;
  for (const statement of statements) {
    const text = code.slice(statement.start, statement.end);
    const quoted = `"${statement.specifier}"`;
    linked += code.slice(at, statement.start) + text.slice(0, text.lastIndexOf(quoted)) + `"./${facades.get(statement.specifier).file}"` + text.slice(text.lastIndexOf(quoted) + quoted.length);
    at = statement.end;
  }
  return { code: linked + code.slice(at), facades: [...facades.values()] };
}

export function linkApp(site) {
  const index = path.join(site, "index.html");
  const html = readFileSync(index, "utf8");
  const found = APP_JSON.exec(html);
  if (!found) throw new Error("nsh-web-fixes: the page has no #nsh-app to start");
  const app = JSON.parse(found[2]);
  if (app.linked === true) {
    throw new Error("nsh-web-fixes: Native Shell links the app's modules to their files itself again (longbridge/nsh#4092): remove linkApp and its row in docs/design/upstream-workarounds.md");
  }
  if (Object.keys(app.chunks ?? {}).length || (app.entryChunks ?? []).length) throw new Error("nsh-web-fixes: linkApp links an app of one module, and this one has chunks");
  const natives = new Set(["nsh:rt", ...Object.keys(app.nativeExports ?? {})]);
  const original = path.join(site, app.code);
  const compressed = existsSync(`${original}.br`);
  const { code, facades } = linkedCode(readFileSync(original, "utf8"), natives);
  for (const { file, text } of facades) {
    mkdirSync(path.dirname(path.join(site, file)), { recursive: true });
    writeWithCompressed(path.join(site, file), text, compressed);
  }
  const named = `app.${hash10(code)}.js`;
  removeWithCompressed(original);
  writeWithCompressed(path.join(site, named), code, compressed);
  const linkedJson = JSON.stringify({ ...app, code: named, linked: true }).replaceAll("</", "<\\/");
  const page = html.replace(APP_JSON, (_, open, __, close) => `${open}${linkedJson}${close}`).replaceAll(app.code, named);
  writeWithCompressed(index, page, existsSync(`${index}.br`));
  for (const name of readdirSync(site)) {
    const file = path.join(site, name);
    if (name === "index.html" || !/\.(html|js|json|webmanifest)$/.test(name) || !statSync(file).isFile()) continue;
    const text = readFileSync(file, "utf8");
    if (text.includes(app.code)) writeWithCompressed(file, text.replaceAll(app.code, named), existsSync(`${file}.br`));
  }
  return { code: named, facades: facades.map(item => item.file) };
}

export function fixWebSite(site) {
  const linked = linkApp(site);
  checkStrictPage(readFileSync(path.join(site, "index.html"), "utf8"));
  const runtime = path.join(site, only(readdirSync(site), /^browser\.[0-9a-f]{10}$/, "browser.<hash>"), "runtime.js");
  writeWithCompressed(runtime, controlledRealm(readFileSync(runtime, "utf8")), existsSync(`${runtime}.br`));
  return linked;
}
