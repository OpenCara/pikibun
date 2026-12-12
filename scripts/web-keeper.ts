import { validRelayUrl } from "../packages/shared/src/mesh.ts";
import { MOST_NAMED_RELAYS } from "../packages/shared/src/mesh-relays.ts";
import { PAGE_RELAYS_FILE, pageRelaysOf, withPageRelays } from "../packages/shared/src/page-policy.ts";
import { buildFile, compareVersions, parseWebBuild, parseWebPolicy, POLICY_HEADERS, precompressed, sha256Hex, verifyWebBuild, WEB_BUILD, WEB_BUILD_SIGNATURE, WEB_POLICY, WEB_WORKER, type WebBuild, type WebBuildFile } from "./web-build.mjs";

export const KEPT_CACHE = "pikibun-web";
export const KEPT_KEY = "/__pikibun/web-build";
export const BUILD_CACHE_PREFIX = "pikibun-web-build-";
export const PAGE = "index.html";
export const PAGE_HEADERS = POLICY_HEADERS;
export const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-downloads";

export interface KeptCache {
  match(request: string): Promise<Response | undefined>;
  put(request: string, response: Response): Promise<void>;
}

export interface KeptCaches {
  open(name: string): Promise<KeptCache>;
  delete(name: string): Promise<boolean>;
  keys(): Promise<string[]>;
}

export interface KeeperEnvironment {
  origin: string;
  publicKey: string;
  fetch(url: string, init?: RequestInit): Promise<Response>;
  caches: KeptCaches;
  now?: () => number;
}

export interface KeptBuild {
  text: string;
  signature: string;
  sha: string;
  version: string;
  cache: string;
  headers: Record<string, string>;
}

export interface Refusal {
  reason: string;
  version: string | null;
  at: number;
}

export interface Kept {
  current: KeptBuild;
  previous: KeptBuild | null;
  refused: Refusal | null;
  worker: string | null;
  relays: string[];
}

export interface KeptView {
  version: string;
  sha: string;
  worker: string | null;
  refused: Refusal | null;
}

export type Offer =
  | { kind: "signed"; build: WebBuild; text: string; signature: string; sha: string }
  | { kind: "unsigned"; version: string | null }
  | { kind: "none" }
  | { kind: "invalid"; reason: string }
  | { kind: "unreachable"; reason: string };

export type Decision =
  | { action: "take" }
  | { action: "keep" }
  | { action: "none" }
  | { action: "refuse"; reason: string; version: string | null };

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8",
  wasm: "application/wasm", json: "application/json; charset=utf-8", webmanifest: "application/manifest+json", map: "application/json",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", txt: "text/plain; charset=utf-8",
};

export function contentType(path: string): string {
  return CONTENT_TYPES[/\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

const fileUrl = (origin: string, path: string) => `${origin}/${path}`;

export function keptFile(build: WebBuild, path: string): boolean {
  if (path === WEB_WORKER || !buildFile(build, path)) return false;
  return !(precompressed(path) && buildFile(build, path.replace(/\.(br|gz)$/, "")));
}

export function outsideBuild(path: string): boolean {
  return path === "api" || path.startsWith("api/") || path === "console" || path.startsWith("console/");
}

export function signaturePresent(response: Response): boolean {
  return response.ok && !(response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html");
}

async function text(response: Response): Promise<string> {
  return new TextDecoder("utf-8", { fatal: true }).decode(await response.arrayBuffer());
}

export async function offerOf(env: Pick<KeeperEnvironment, "origin" | "publicKey" | "fetch">): Promise<Offer> {
  const get = (name: string) => env.fetch(fileUrl(env.origin, name), { cache: "no-store", redirect: "error" });
  const unreachable = (error: unknown): Offer => ({ kind: "unreachable", reason: `the site didn't answer: ${error instanceof Error ? error.message : String(error)}` });
  let manifest: Response;
  try { manifest = await get(WEB_BUILD); } catch (error) { return unreachable(error); }
  if (manifest.status >= 500) return { kind: "unreachable", reason: `the site answered ${manifest.status}` };
  if (!manifest.ok || !(manifest.headers.get("content-type") ?? "").includes("json")) return { kind: "none" };
  let written: string;
  try { written = await text(manifest); } catch { return { kind: "invalid", reason: `its ${WEB_BUILD} isn't text` }; }
  let build: WebBuild;
  try { build = parseWebBuild(written); } catch (error) { return { kind: "invalid", reason: error instanceof Error ? error.message : String(error) }; }
  if (build.version === null) return { kind: "unsigned", version: null };
  let signature: Response;
  try { signature = await get(WEB_BUILD_SIGNATURE); } catch (error) { return unreachable(error); }
  if (signature.status >= 500) return { kind: "unreachable", reason: `the site answered ${signature.status}` };
  if (!signaturePresent(signature)) return { kind: "unsigned", version: build.version };
  const signed = await text(signature).catch(() => "");
  const verified = await verifyWebBuild(written, signed, env.publicKey);
  if (!verified) return { kind: "invalid", reason: `its ${WEB_BUILD_SIGNATURE} isn't a signature of ${build.version ? `build ${build.version}` : "this build"} by Pikibun's release key` };
  return { kind: "signed", build: verified, text: written, signature: signed.trim(), sha: await sha256Hex(written) };
}

export async function siteRelays(env: Pick<KeeperEnvironment, "origin" | "fetch">): Promise<string[] | null> {
  let response: Response;
  try { response = await env.fetch(fileUrl(env.origin, PAGE_RELAYS_FILE), { cache: "no-store", redirect: "error" }); } catch { return null; }
  if (response.status === 404 || response.status === 410) return [];
  if (!response.ok) return null;
  try { return pageRelaysOf(await text(response)); } catch { return []; }
}

export function keptRelays(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(validRelayUrl).slice(0, MOST_NAMED_RELAYS) : [];
}

export function decide(kept: Kept | null, offer: Offer): Decision {
  if (offer.kind === "unreachable") return { action: "keep" };
  if (!kept) return offer.kind === "signed" ? { action: "take" } : { action: "none" };
  switch (offer.kind) {
    case "signed":
      if (offer.sha === kept.current.sha) return { action: "keep" };
      if (compareVersions(offer.build.version!, kept.current.version) < 0) {
        return { action: "refuse", reason: `the site serves build ${offer.build.version}, older than build ${kept.current.version} which this browser keeps`, version: offer.build.version };
      }
      return { action: "take" };
    case "unsigned":
      return { action: "refuse", reason: `the site serves a build that isn't signed${offer.version ? ` (it says ${offer.version})` : ""}`, version: offer.version };
    case "none":
      return { action: "refuse", reason: `the site serves no ${WEB_BUILD}`, version: null };
    case "invalid":
      return { action: "refuse", reason: offer.reason, version: null };
  }
}

function keptBuildOf(value: unknown): KeptBuild | null {
  const build = value as Partial<KeptBuild> | null;
  if (!build || typeof build.text !== "string" || typeof build.signature !== "string" || typeof build.sha !== "string" || typeof build.version !== "string"
    || typeof build.cache !== "string" || !build.cache.startsWith(BUILD_CACHE_PREFIX) || !build.headers || typeof build.headers !== "object"
    || !Object.entries(build.headers).every(([name, value]) => PAGE_HEADERS.includes(name) && typeof value === "string")) return null;
  return { text: build.text, signature: build.signature, sha: build.sha, version: build.version, cache: build.cache, headers: { ...build.headers } };
}

async function stillSigned(build: KeptBuild | null, publicKey: string): Promise<KeptBuild | null> {
  if (!build) return null;
  const verified = await verifyWebBuild(build.text, build.signature, publicKey);
  return verified && verified.version === build.version && await sha256Hex(build.text) === build.sha ? build : null;
}

export async function readKept(env: Pick<KeeperEnvironment, "origin" | "publicKey" | "caches">): Promise<Kept | null> {
  let value: { current?: unknown; previous?: unknown; refused?: unknown; worker?: unknown; relays?: unknown } | null;
  try {
    if (!(await env.caches.keys()).includes(KEPT_CACHE)) return null;
    const found = await (await env.caches.open(KEPT_CACHE)).match(fileUrl(env.origin, KEPT_KEY.slice(1)));
    value = found ? await found.json() as typeof value : null;
  } catch {
    return null;
  }
  const current = await stillSigned(keptBuildOf(value?.current), env.publicKey);
  if (!current) return null;
  const refused = value?.refused as Partial<Refusal> | null | undefined;
  return {
    current,
    previous: await stillSigned(keptBuildOf(value?.previous), env.publicKey),
    refused: refused && typeof refused.reason === "string" && typeof refused.at === "number"
      ? { reason: refused.reason, version: typeof refused.version === "string" ? refused.version : null, at: refused.at } : null,
    worker: typeof value?.worker === "string" && /^[0-9a-f]{64}$/.test(value.worker) ? value.worker : null,
    relays: keptRelays(value?.relays),
  };
}

async function writeKept(env: Pick<KeeperEnvironment, "origin" | "caches">, kept: Kept): Promise<void> {
  await (await env.caches.open(KEPT_CACHE)).put(fileUrl(env.origin, KEPT_KEY.slice(1)), new Response(JSON.stringify(kept), { headers: { "content-type": "application/json" } }));
}

export function view(kept: Kept | null): KeptView | null {
  if (!kept) return null;
  const build = parseWebBuild(kept.current.text);
  return { version: kept.current.version, sha: kept.current.sha, worker: buildFile(build, WEB_WORKER)?.sha256 ?? null, refused: kept.refused };
}

function fileResponse(path: string, bytes: Uint8Array<ArrayBuffer>, headers: Record<string, string> | null): Response {
  return new Response(bytes, { headers: { ...headers, "content-type": contentType(path) } });
}

function pageHeaders(response: Response): Record<string, string> {
  return Object.fromEntries(PAGE_HEADERS.flatMap(name => { const value = response.headers.get(name); return value === null ? [] : [[name, value]]; }));
}

async function checked(file: WebBuildFile, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  return bytes.length === file.size && await sha256Hex(bytes) === file.sha256;
}

async function pool<T>(items: T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

async function fetched(env: Pick<KeeperEnvironment, "origin" | "fetch">, file: WebBuildFile): Promise<{ bytes: Uint8Array<ArrayBuffer>; headers: Record<string, string> }> {
  const response = await env.fetch(fileUrl(env.origin, file.path), { cache: "no-store", redirect: "error" });
  if (!response.ok) throw new Error(`${file.path}: the site answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!await checked(file, bytes)) throw new Error(`${file.path} isn't the file the signed build lists`);
  return { bytes, headers: pageHeaders(response) };
}

export async function stage(env: KeeperEnvironment, offer: Extract<Offer, { kind: "signed" }>, kept: Kept | null): Promise<KeptBuild> {
  const page = buildFile(offer.build, PAGE);
  if (!page) throw new Error(`The signed build has no ${PAGE}`);
  const name = `${BUILD_CACHE_PREFIX}${offer.sha.slice(0, 32)}`;
  const cache = await env.caches.open(name);
  const known = new Map<string, { cache: string; path: string }>();
  for (const build of [kept?.previous, kept?.current]) {
    if (!build || build.cache === name) continue;
    for (const file of parseWebBuild(build.text).files) known.set(file.sha256, { cache: build.cache, path: file.path });
  }
  try {
    const { bytes, headers } = await fetched(env, page);
    await cache.put(fileUrl(env.origin, PAGE), fileResponse(PAGE, bytes, headers));
    const wanted = offer.build.files.filter(file => file.path !== PAGE && keptFile(offer.build, file.path));
    await pool(wanted, 6, async file => {
      const key = fileUrl(env.origin, file.path);
      const there = await cache.match(key);
      if (there && await checked(file, new Uint8Array(await there.arrayBuffer()))) return;
      const same = known.get(file.sha256);
      const copied = same ? await (await env.caches.open(same.cache)).match(fileUrl(env.origin, same.path)) : undefined;
      const copiedBytes = copied ? new Uint8Array(await copied.arrayBuffer()) : null;
      const bytes = copiedBytes && await checked(file, copiedBytes) ? copiedBytes : (await fetched(env, file)).bytes;
      await cache.put(key, fileResponse(file.path, bytes, null));
    });
    const staged = { text: offer.text, signature: offer.signature, sha: offer.sha, version: offer.build.version!, cache: name, headers };
    return { ...staged, headers: await signedPolicy(env, staged) ?? headers };
  } catch (error) {
    if (name !== kept?.current.cache && name !== kept?.previous?.cache) await env.caches.delete(name);
    throw error;
  }
}

export async function adopt(env: KeeperEnvironment, staged: KeptBuild, kept: Kept | null): Promise<Kept> {
  const previous = kept && kept.current.cache !== staged.cache ? kept.current : kept?.previous ?? null;
  const next: Kept = { current: staged, previous: previous?.cache === staged.cache ? null : previous, refused: null, worker: kept?.worker ?? null, relays: kept?.relays ?? [] };
  await writeKept(env, next);
  const keep = new Set([next.current.cache, next.previous?.cache]);
  for (const name of await env.caches.keys()) if (name.startsWith(BUILD_CACHE_PREFIX) && !keep.has(name)) await env.caches.delete(name);
  return next;
}

export async function refuse(env: KeeperEnvironment, kept: Kept, decision: Extract<Decision, { action: "refuse" }>): Promise<Kept> {
  const next: Kept = { ...kept, refused: { reason: decision.reason, version: decision.version, at: (env.now ?? Date.now)() } };
  await writeKept(env, next);
  return next;
}

export async function workerDigest(env: Pick<KeeperEnvironment, "origin" | "fetch">): Promise<string | null> {
  try {
    const response = await env.fetch(fileUrl(env.origin, WEB_WORKER), { cache: "no-store", redirect: "error" });
    return response.ok ? await sha256Hex(new Uint8Array(await response.arrayBuffer())) : null;
  } catch {
    return null;
  }
}

const INSTALLED_KEY = "/__pikibun/installed-worker";

export async function installedWorker(env: Pick<KeeperEnvironment, "origin" | "caches">): Promise<string | null> {
  try {
    if (!(await env.caches.keys()).includes(KEPT_CACHE)) return null;
    const found = await (await env.caches.open(KEPT_CACHE)).match(fileUrl(env.origin, INSTALLED_KEY.slice(1)));
    const worker = found ? (await found.json() as { worker?: unknown }).worker : null;
    return typeof worker === "string" && /^[0-9a-f]{64}$/.test(worker) ? worker : null;
  } catch {
    return null;
  }
}

async function noteInstalled(env: KeeperEnvironment, worker: string | null): Promise<void> {
  if (worker === null) return;
  await (await env.caches.open(KEPT_CACHE)).put(fileUrl(env.origin, INSTALLED_KEY.slice(1)), new Response(JSON.stringify({ worker }), { headers: { "content-type": "application/json" } }));
}

export async function noteWorker(env: KeeperEnvironment, kept: Kept, worker: string | null): Promise<Kept> {
  const next: Kept = { ...kept, worker };
  await writeKept(env, next);
  return next;
}

async function withRelays(env: KeeperEnvironment, kept: Kept | null, relays: string[] | null): Promise<Kept | null> {
  if (!kept || relays === null || relays.join(" ") === kept.relays.join(" ")) return kept;
  const next: Kept = { ...kept, relays };
  await writeKept(env, next);
  return next;
}

export type Refreshed = { kept: Kept | null; outcome: "took" | "kept" | "none" | "refused"; reason?: string };

export async function install(env: KeeperEnvironment): Promise<Kept | null> {
  const before = await readKept(env);
  const [offer, relays] = await Promise.all([offerOf(env), siteRelays(env)]);
  if (offer.kind === "unreachable" && !before) throw new Error(`This worker can't tell whether the site's build is signed, and isn't installed: ${offer.reason}.`);
  const decision = decide(before, offer);
  if (decision.action === "refuse" && before) {
    await refuse(env, before, decision);
    throw new Error(`This worker keeps to signed builds and isn't installed: ${decision.reason}.`);
  }
  const after = decision.action === "take" && offer.kind === "signed" ? await adopt(env, await stage(env, offer, before), before) : before;
  const script = await workerDigest(env);
  await noteInstalled(env, script);
  return after ? noteWorker(env, { ...after, relays: relays ?? after.relays }, script ?? after.worker) : null;
}

export async function refresh(env: KeeperEnvironment, kept: Kept | null): Promise<Refreshed> {
  const [offer, relays] = await Promise.all([offerOf(env), siteRelays(env)]);
  const decision = decide(kept, offer);
  if (decision.action === "take" && offer.kind === "signed") {
    const taken = await adopt(env, await stage(env, offer, kept), kept);
    return { kept: await withRelays(env, kept ? taken : await noteWorker(env, taken, await installedWorker(env)), relays), outcome: "took" };
  }
  if (decision.action === "refuse" && kept) return { kept: await withRelays(env, await refuse(env, kept, decision), relays), outcome: "refused", reason: decision.reason };
  if (kept?.refused && offer.kind === "signed" && offer.sha === kept.current.sha) {
    const next: Kept = { ...kept, refused: null };
    await writeKept(env, next);
    return { kept: await withRelays(env, next, relays), outcome: "kept" };
  }
  return { kept: await withRelays(env, kept, relays), outcome: decision.action === "none" ? "none" : "kept" };
}

export type Answer = { kind: "network" } | { kind: "sandboxed" } | { kind: "file"; build: KeptBuild; file: WebBuildFile };

export function answer(kept: Kept | null, request: { url: string; method: string; mode: string }, origin: string): Answer {
  if (!kept || request.method !== "GET") return { kind: "network" };
  const url = new URL(request.url);
  if (url.origin !== origin) return { kind: "network" };
  let path: string;
  try { path = decodeURIComponent(url.pathname.slice(1)); } catch { return { kind: "network" }; }
  if (path === WEB_BUILD || path === WEB_BUILD_SIGNATURE || path === WEB_WORKER) return { kind: "network" };
  const builds = [kept.current, kept.previous].filter((build): build is KeptBuild => build !== null).map(build => ({ build, listed: parseWebBuild(build.text) }));
  const current = builds[0]!;
  if (request.mode === "navigate") {
    if (path && keptFile(current.listed, path)) return { kind: "file", build: current.build, file: buildFile(current.listed, path)! };
    if (outsideBuild(path)) return { kind: "sandboxed" };
    return { kind: "file", build: current.build, file: buildFile(current.listed, PAGE)! };
  }
  for (const { build, listed } of builds) if (keptFile(listed, path)) return { kind: "file", build, file: buildFile(listed, path)! };
  return { kind: "network" };
}

async function keptResponse(env: Pick<KeeperEnvironment, "origin" | "fetch" | "caches">, build: KeptBuild, file: WebBuildFile): Promise<Response> {
  const cache = await env.caches.open(build.cache);
  const key = fileUrl(env.origin, file.path);
  const found = await cache.match(key);
  if (found) return found;
  const { bytes } = await fetched(env, file);
  await cache.put(key, fileResponse(file.path, bytes, file.path === PAGE ? build.headers : null));
  return fileResponse(file.path, bytes, file.path === PAGE ? build.headers : null);
}

export async function signedPolicy(env: Pick<KeeperEnvironment, "origin" | "fetch" | "caches">, build: KeptBuild): Promise<Record<string, string> | null> {
  const listed = buildFile(parseWebBuild(build.text), WEB_POLICY);
  if (!listed) return null;
  const bytes = new Uint8Array(await (await keptResponse(env, build, listed)).arrayBuffer());
  if (!await checked(listed, bytes)) throw new Error(`${WEB_POLICY} isn't the file the signed build lists`);
  return parseWebPolicy(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export function servedPolicy(policy: Readonly<Record<string, string>>, relays: readonly string[]): Record<string, string> {
  const csp = policy["content-security-policy"];
  return csp === undefined ? { ...policy } : { ...policy, "content-security-policy": withPageRelays(csp, relays) };
}

export async function fromBuild(env: KeeperEnvironment, build: KeptBuild, file: WebBuildFile, relays: readonly string[] = []): Promise<Response> {
  try {
    const response = await keptResponse(env, build, file);
    if (file.path !== PAGE) return response;
    const policy = await signedPolicy(env, build);
    if (!policy) return response;
    return new Response(response.body, { headers: { ...servedPolicy(policy, relays), "content-type": contentType(PAGE) } });
  } catch (error) {
    return new Response(`Pikibun's signed build ${build.version} has ${file.path}, and this browser couldn't get it back as it was signed: ${error instanceof Error ? error.message : String(error)}`,
      { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
}

export function sandboxed(response: Response): Response {
  if (response.type === "opaqueredirect" || response.type === "opaque" || response.type === "error") return response;
  const headers = new Headers(response.headers);
  headers.append("content-security-policy", SANDBOX);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
