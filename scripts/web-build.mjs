export const WEB_BUILD = "web-build.json";
export const WEB_BUILD_SIGNATURE = "web-build.json.sig";
export const WEB_BUILD_FORMAT = "pikibun web build v1";
export const WEB_WORKER = "sw.js";
export const WEB_POLICY = "web-policy.json";
export const WEB_POLICY_FORMAT = "pikibun web policy v1";
export const POLICY_HEADERS = Object.freeze(["content-security-policy", "referrer-policy", "permissions-policy", "x-frame-options", "x-content-type-options"]);

const SHA256 = /^[0-9a-f]{64}$/;
const SEGMENT = /^[A-Za-z0-9_@+-][A-Za-z0-9._@+-]{0,199}$/;
const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_FILES = 10_000;
const MAX_SIZE = 2 ** 32;
const encoder = new TextEncoder();

export function validBuildPath(path) {
  return typeof path === "string" && path.length <= 1000 && path !== WEB_BUILD && path !== WEB_BUILD_SIGNATURE
    && path.split("/").every(segment => SEGMENT.test(segment));
}

export function validVersion(version) {
  return typeof version === "string" && version.length <= 64 && VERSION.test(version);
}

export function webBuildText(build) {
  const files = [...build.files].sort((one, other) => (one.path < other.path ? -1 : one.path > other.path ? 1 : 0))
    .map(file => ({ path: file.path, size: file.size, sha256: file.sha256 }));
  return `${JSON.stringify({ format: WEB_BUILD_FORMAT, version: build.version ?? null, files }, null, 1)}\n`;
}

export function parseWebBuild(text) {
  if (typeof text !== "string" || text.length > 4_000_000) throw new Error("A web build's manifest is text of at most 4 MB");
  let value;
  try { value = JSON.parse(text); } catch { throw new Error("A web build's manifest is JSON"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("A web build's manifest is an object");
  if (Object.keys(value).join(",") !== "format,version,files") throw new Error("A web build's manifest has format, version and files, in that order, and nothing else");
  if (value.format !== WEB_BUILD_FORMAT) throw new Error(`A web build's manifest is of the format "${WEB_BUILD_FORMAT}"`);
  if (value.version !== null && !validVersion(value.version)) throw new Error("A web build's version is a version such as 1.2.3 or 1.2.3-beta.1, or null");
  if (!Array.isArray(value.files) || value.files.length > MAX_FILES) throw new Error(`A web build lists at most ${MAX_FILES} files`);
  let previous = "";
  for (const file of value.files) {
    if (!file || typeof file !== "object" || Object.keys(file).join(",") !== "path,size,sha256") throw new Error("A web build's file has a path, a size and a SHA-256");
    if (!validBuildPath(file.path)) throw new Error(`A web build's file has a path of plain names: ${String(file.path).slice(0, 80)}`);
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_SIZE) throw new Error(`${file.path} has no size a web build takes`);
    if (typeof file.sha256 !== "string" || !SHA256.test(file.sha256)) throw new Error(`${file.path} has no SHA-256`);
    if (file.path <= previous) throw new Error("A web build lists its files once each, in order");
    previous = file.path;
  }
  const build = { format: value.format, version: value.version, files: value.files };
  if (webBuildText(build) !== text) throw new Error("A web build's manifest is in its one written form");
  return build;
}

export function webPolicyText(headers) {
  const ordered = Object.fromEntries(POLICY_HEADERS.filter(name => Object.hasOwn(headers, name)).map(name => [name, headers[name]]));
  return `${JSON.stringify({ format: WEB_POLICY_FORMAT, headers: ordered }, null, 1)}\n`;
}

export function parseWebPolicy(text) {
  if (typeof text !== "string" || text.length > 64_000) throw new Error(`A web build's ${WEB_POLICY} is text of at most 64 KB`);
  let value;
  try { value = JSON.parse(text); } catch { throw new Error(`A web build's ${WEB_POLICY} is JSON`); }
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).join(",") !== "format,headers") throw new Error(`A web build's ${WEB_POLICY} has format and headers, in that order, and nothing else`);
  if (value.format !== WEB_POLICY_FORMAT) throw new Error(`A web build's ${WEB_POLICY} is of the format "${WEB_POLICY_FORMAT}"`);
  const headers = value.headers;
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) throw new Error(`A web build's ${WEB_POLICY} has its headers as an object`);
  for (const [name, header] of Object.entries(headers)) {
    if (!POLICY_HEADERS.includes(name)) throw new Error(`A web build's ${WEB_POLICY} sets only ${POLICY_HEADERS.join(", ")}, not ${name.slice(0, 80)}`);
    if (typeof header !== "string" || !header || header.length > 16_000 || /[\x00-\x1f\x7f]/.test(header)) throw new Error(`A web build's ${WEB_POLICY} has ${name} as one line of text`);
  }
  if (typeof headers["content-security-policy"] !== "string") throw new Error(`A web build's ${WEB_POLICY} sets content-security-policy`);
  if (webPolicyText(headers) !== text) throw new Error(`A web build's ${WEB_POLICY} is in its one written form`);
  return { ...headers };
}

export function webBuildMessage(sha256) {
  if (typeof sha256 !== "string" || !SHA256.test(sha256)) throw new Error("Invalid web build digest");
  return `${WEB_BUILD_FORMAT}\n${sha256}\n`;
}

export function buildFile(build, path) {
  return build.files.find(file => file.path === path);
}

export async function sha256Hex(bytes) {
  const data = typeof bytes === "string" ? encoder.encode(bytes) : bytes;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function base64Bytes(text) {
  const clean = typeof text === "string" ? text.trim() : "";
  if (!clean || clean.length % 4 !== 0 || !BASE64.test(clean)) return null;
  try { return Uint8Array.from(atob(clean), character => character.charCodeAt(0)); } catch { return null; }
}

export async function verifyWebBuild(text, signature, publicKey) {
  let build;
  try { build = parseWebBuild(text); } catch { return null; }
  if (build.version === null) return null;
  const signed = base64Bytes(signature);
  const key = base64Bytes(publicKey);
  if (!signed || signed.length !== 64 || !key) return null;
  try {
    const message = encoder.encode(webBuildMessage(await sha256Hex(text)));
    const imported = await crypto.subtle.importKey("spki", key, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, imported, signed, message) ? build : null;
  } catch {
    return null;
  }
}

function identifiers(pre) {
  return pre === undefined ? [] : pre.split(".");
}

export function compareVersions(one, other) {
  const left = VERSION.exec(one);
  const right = VERSION.exec(other);
  if (!left || !right) throw new Error(`Not versions: ${one}, ${other}`);
  for (const index of [1, 2, 3]) {
    const difference = Number(left[index]) - Number(right[index]);
    if (difference) return difference < 0 ? -1 : 1;
  }
  const [mine, theirs] = [identifiers(left[4]), identifiers(right[4])];
  if (!mine.length || !theirs.length) return mine.length === theirs.length ? 0 : mine.length ? -1 : 1;
  for (let index = 0; index < Math.max(mine.length, theirs.length); index++) {
    const [a, b] = [mine[index], theirs[index]];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    if (a === b) continue;
    const [numberA, numberB] = [/^[0-9]+$/.test(a), /^[0-9]+$/.test(b)];
    if (numberA && numberB) return Number(a) < Number(b) ? -1 : 1;
    if (numberA !== numberB) return numberA ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

export function precompressed(path) {
  return /\.(br|gz)$/.test(path);
}
