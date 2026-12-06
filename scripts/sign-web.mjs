import { createHash, createPrivateKey, sign, verify } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { releasePublicKey } from "./sign-update.mjs";
import { parseWebBuild, validBuildPath, WEB_BUILD, WEB_BUILD_SIGNATURE, webBuildMessage, webBuildText } from "./web-build.mjs";

export function siteFiles(site) {
  const found = [];
  const walk = relative => {
    for (const name of readdirSync(path.join(site, relative)).sort()) {
      const inside = relative ? `${relative}/${name}` : name;
      if (!relative && (name === WEB_BUILD || name === WEB_BUILD_SIGNATURE)) continue;
      const info = lstatSync(path.join(site, inside));
      if (info.isSymbolicLink()) throw new Error(`${inside} is a link: a web build holds files and directories only`);
      if (info.isDirectory()) walk(inside);
      else if (!validBuildPath(inside)) throw new Error(`${inside} isn't a name a web build takes (plain names: letters, digits, . _ @ + -, not starting with a dot)`);
      else found.push(inside);
    }
  };
  walk("");
  return found;
}

export function webBuildOf(site, version = null) {
  const files = siteFiles(site).map(file => {
    const bytes = readFileSync(path.join(site, file));
    return { path: file, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  });
  return { version, files };
}

export function writeWebBuild(site, version = null) {
  const text = webBuildText(webBuildOf(site, version));
  parseWebBuild(text);
  writeFileSync(path.join(site, WEB_BUILD), text);
  rmSync(path.join(site, WEB_BUILD_SIGNATURE), { force: true });
  return text;
}

export function webBuildDifferences(site) {
  const listed = parseWebBuild(readFileSync(path.join(site, WEB_BUILD), "utf8"));
  const there = new Map(webBuildOf(site).files.map(file => [file.path, file]));
  const differences = [];
  for (const file of listed.files) {
    const found = there.get(file.path);
    if (!found) differences.push(`${file.path} is listed and missing`);
    else if (found.sha256 !== file.sha256 || found.size !== file.size) differences.push(`${file.path} isn't the file the manifest lists`);
    there.delete(file.path);
  }
  for (const file of there.keys()) differences.push(`${file} is there and not listed`);
  return differences;
}

export function signWebBuild(site, privateKey, publicKey) {
  const text = readFileSync(path.join(site, WEB_BUILD), "utf8");
  const build = parseWebBuild(text);
  if (build.version === null) throw new Error("This web build has no version: build it with PIKIBUN_VERSION set to the release's, such as 1.2.3, and sign that.");
  const differences = webBuildDifferences(site);
  if (differences.length) throw new Error(`${site} isn't the build its manifest lists:\n${differences.join("\n")}`);
  const message = Buffer.from(webBuildMessage(createHash("sha256").update(text).digest("hex")));
  const signature = sign(null, message, privateKey);
  if (!verify(null, message, publicKey, signature)) {
    throw new Error("The signing key doesn't match UPDATE_SIGNING_KEY in packages/shared/src/update-signature.ts: every browser would refuse this web build.");
  }
  writeFileSync(path.join(site, WEB_BUILD_SIGNATURE), `${signature.toString("base64")}\n`);
  return { version: build.version, files: build.files.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const site = path.resolve(process.argv[2] ?? "dist/client");
  const pem = process.env.APP_UPDATE_SIGNING_KEY;
  if (!pem) {
    console.error("APP_UPDATE_SIGNING_KEY is not set: the web build can't be signed, and stays unsigned.");
    process.exit(1);
  }
  try {
    const signed = signWebBuild(site, createPrivateKey(pem), releasePublicKey());
    console.log(`Signed the web build ${signed.version} in ${path.relative(process.cwd(), site) || site}: ${signed.files} files, ${WEB_BUILD_SIGNATURE} beside ${WEB_BUILD}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
