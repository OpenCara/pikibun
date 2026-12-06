import { createHash, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { releasePublicKey } from "./sign-update.mjs";
import { parseWebBuild, validVersion, WEB_BUILD, WEB_BUILD_SIGNATURE, WEB_WORKER, webBuildMessage } from "./web-build.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const html = response => (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html");

async function pool(items, width, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

export async function verifyOrigin(origin, { publicKey = releasePublicKey(), fetch = globalThis.fetch, version = null, requireSigned = false, manifest: expected = null, concurrency = 8 } = {}) {
  const site = new URL(origin);
  if (site.protocol !== "https:" && site.protocol !== "http:") throw new Error(`${origin} isn't an http:// or https:// address`);
  const root = site.origin;
  const report = { origin: root, signed: false, version: null, files: 0, problems: [] };
  const get = (path, headers = {}) => fetch(`${root}/${path}`, { cache: "no-store", redirect: "manual", headers });
  let manifest;
  try { manifest = await get(WEB_BUILD); } catch (error) {
    report.problems.push(`${root} didn't answer: ${error instanceof Error ? error.message : String(error)}`);
    return report;
  }
  if (!manifest.ok || html(manifest)) {
    report.problems.push(`${root} serves no ${WEB_BUILD} (${manifest.ok ? "it answers with a page" : `HTTP ${manifest.status}`}): a web build from before builds had one, or not Pikibun's`);
    return report;
  }
  const text = await manifest.text();
  let build;
  try { build = parseWebBuild(text); } catch (error) {
    report.problems.push(`${root}/${WEB_BUILD} isn't a web build's manifest: ${error instanceof Error ? error.message : String(error)}`);
    return report;
  }
  report.version = build.version;
  if (expected !== null && expected !== text) report.problems.push(`${root} serves another ${WEB_BUILD} than the one given`);
  const signature = await get(WEB_BUILD_SIGNATURE);
  if (signature.ok && !html(signature)) {
    const signed = Buffer.from((await signature.text()).trim(), "base64");
    const message = Buffer.from(webBuildMessage(sha256(text)));
    report.signed = build.version !== null && signed.length === 64 && verify(null, message, publicKey, signed);
    if (!report.signed) report.problems.push(`${root}/${WEB_BUILD_SIGNATURE} isn't a signature of this ${WEB_BUILD} by Pikibun's release key (UPDATE_SIGNING_KEY)`);
  } else if (requireSigned) {
    report.problems.push(`${root} serves an unsigned web build: it has no ${WEB_BUILD_SIGNATURE}`);
  }
  if (version !== null && build.version !== version) report.problems.push(`${root} serves web build ${build.version ?? "with no version"}, not ${version}`);
  const differs = (where, bytes, file) => (bytes.length !== file.size || sha256(bytes) !== file.sha256
    ? `${where}: ${bytes.length} bytes with SHA-256 ${sha256(bytes)}, and the build lists ${file.size} bytes with ${file.sha256}` : null);
  await pool(build.files, concurrency, async file => {
    let response;
    try {
      response = await get(file.path.split("/").map(encodeURIComponent).join("/"), file.path === WEB_WORKER ? { "Service-Worker": "script" } : {});
    } catch (error) {
      report.problems.push(`${file.path}: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!response.ok) {
      report.problems.push(`${file.path}: HTTP ${response.status}`);
      return;
    }
    const problem = differs(file.path, Buffer.from(await response.arrayBuffer()), file);
    if (problem) report.problems.push(problem);
    else report.files++;
  });
  const page = build.files.find(file => file.path === "index.html");
  if (page) {
    const response = await get("").catch(() => null);
    const problem = !response ? "/: no answer" : !response.ok ? `/: HTTP ${response.status}` : differs("/ (the page at the root)", Buffer.from(await response.arrayBuffer()), page);
    if (problem) report.problems.push(problem);
  } else {
    report.problems.push(`The build lists no index.html`);
  }
  report.problems.sort();
  return report;
}

export function describe(report) {
  const what = report.signed ? `Pikibun's signed web build ${report.version}` : `an unsigned web build${report.version ? ` that says it is ${report.version}` : ""}`;
  if (!report.problems.length) {
    return `${report.origin} serves ${what}: all ${report.files} files are the ones it lists${report.signed ? "" : ", and nobody signed that list"}.`;
  }
  return `${report.origin}${report.version !== null || report.files ? ` serves ${what}, and` : ""} doesn't pass:\n${report.problems.map(problem => `  ${problem}`).join("\n")}`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { version: { type: "string" }, "require-signed": { type: "boolean", default: false }, manifest: { type: "string" } } });
  if (positionals.length !== 1 || (values.version !== undefined && !validVersion(values.version))) {
    console.error("node scripts/verify-web.mjs https://origin [--version 1.2.3] [--require-signed] [--manifest web-build.json]");
    process.exit(2);
  }
  try {
    const report = await verifyOrigin(positionals[0], {
      version: values.version ?? null, requireSigned: values["require-signed"], manifest: values.manifest === undefined ? null : readFileSync(values.manifest, "utf8"),
    });
    console.log(describe(report));
    process.exitCode = report.problems.length ? 1 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
