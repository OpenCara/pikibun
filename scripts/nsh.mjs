#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fixWebSite } from "./nsh-web-fixes.mjs";
import { writeWebBuild } from "./sign-web.mjs";
import { releasePublicKey } from "./sign-update.mjs";
import { validVersion, WEB_POLICY, WEB_WORKER, webPolicyText } from "./web-build.mjs";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

export const NSH_VERSION = "v0.11.1";
export const NSH_COMMIT = "9b9260cd8ce04e797729e424c6188f79715bce85";
export const NSH_ASSET_SHA256 = Object.freeze({
  "nsh-linux-x86_64.tar.gz": "2458511b198e31e2c561a5ca4ac34bc84d0f4bcf3359eff6980d3c23385087b5",
  "nsh-linux-arm64.tar.gz": "e5e0d2682134d42f060d3e081e18db92f96632b795269995d5ddeb85867a2e23",
  "nsh-macos-arm64.tar.gz": "d9256eac09a4ace10a65efadf1b0251a7bd8da655676c7fa828d42bcad7ecbbd",
  "nsh-macos-x86_64.tar.gz": "e55aea7dc651340f83a15d0a3e35955ccd40bd8e31e25bb5a3bed71bae8aa607",
  "nsh-windows-x86_64.zip": "1fd76c6694523373cdcc0e7fdc9c9c18d3e8d4e8bd88e7c925d0a51134435be6",
  "nsh-windows-arm64.zip": "b78a87133f4de4ce191f59957b5bffda5e6de70e1ff722b3b099801c599d24d2",
  "nsh-web.tar.gz": "ff93fe790e0443219fe157598dee6bf35bc5cd7c7b6cfbd9a352f2ad72d613f3",
  "nsh-android.tar.gz": "551749d79b656a8e786e6e30d475a055b6c01798676589b17dfd4e08494f8f89",
  "nsh-ios-macos-arm64.tar.gz": "f831c0ef7d4abc1e9619432a9b701cb08bd5f7d8763855e6d8228b1c2fc07784",
  "nsh-tui-linux-x86_64.tar.gz": "5da0da737282608a38e81f6d7162939106625d81b8b5511d0a2549a561b8a813",
  "nsh-tui-linux-arm64.tar.gz": "4f5a44ecf080ffe9bfb01585f97e2d5513e7ee1da2d41f85b617e5b777219971",
  "nsh-tui-macos-arm64.tar.gz": "350665eb1539e8753733a0ca23972d3a6a6b9fe0b893b51d39cc23c420556c8f",
  "nsh-tui-macos-x86_64.tar.gz": "8e3ccccb262537c19918e69e3da8325a850a72205aa76950a2e80fc70fb4af38",
  "nsh-tui-windows-x86_64.tar.gz": "6021f10c92cb3bea0382e6b510656faf82042d964517a07157220b90313110c8",
  "nsh-tui-windows-arm64.tar.gz": "a076e9586157ee45a7a0c37e1c97d897d3d519dcaecdf060ecfa0ac62424fe14",
});

export const NSH_TUI_HOSTS = Object.freeze({
  "linux-x64": "nsh-tui-linux-x86_64.tar.gz",
  "linux-arm64": "nsh-tui-linux-arm64.tar.gz",
  "darwin-arm64": "nsh-tui-macos-arm64.tar.gz",
  "darwin-x64": "nsh-tui-macos-x86_64.tar.gz",
  "win32-x64": "nsh-tui-windows-x86_64.tar.gz",
  "win32-arm64": "nsh-tui-windows-arm64.tar.gz",
});

export const TUI_PACKAGE_HOSTS = Object.freeze(["linux-x64", "linux-arm64", "darwin-arm64", "win32-x64"]);

export const NSH_COMPONENTS = Object.freeze({
  web: { asset: "nsh-web.tar.gz", paths: ["runtime/web"] },
  android: {
    asset: "nsh-android.tar.gz",
    paths: ["runtime/android/release/classes.dex", "runtime/android/release/lib", "runtime/android/dev/classes.dex", "runtime/android/dev/lib"],
  },
  ios: { asset: "nsh-ios-macos-arm64.tar.gz", paths: ["runtime/ios"], host: "darwin-arm64" },
  tui: { assets: NSH_TUI_HOSTS, paths: ["runtime/tui"] },
});
const TARGET_COMPONENTS = { web: "web", android: "android", ios: "ios", catalyst: "ios", tui: "tui" };

const NSH_EXTRA = Object.freeze({
  "nsh-extra": Object.freeze({ version: NSH_VERSION.slice(1), features: Object.freeze(["push", "share"]), sha256: "78432060202d5ba4550e82b8ba8d3aa49426f0127b4e47877ad4d79166eca066" }),
});

export const NSH_TARGET_MODULES = Object.freeze({ ios: NSH_EXTRA, macos: NSH_EXTRA, android: NSH_EXTRA });

export const NSH_MESH_MODULE = Object.freeze({ name: "pikibun-mesh", version: "0.0.0", path: "ext/pikibun-mesh" });
export const NSH_TUI_HOST = Object.freeze({ workspace: "tui", crate: "tui/tui-host", package: "nsh-app-pikibun-mesh-tui-host", module: "../../ext/pikibun-mesh" });

export function linksMesh(args, env = process.env) {
  if (commandTarget(args) === "web") return false;
  if (args[0] === "package") return true;
  return env.PIKIBUN_NSH_MESH === "1" && ["test", "run", "build"].includes(args[0] ?? "");
}

export const RUST_WORKSPACES = Object.freeze({ shared: ".nsh/rust", describing: ".nsh/rust-describe" });
const DESKTOP_TARGETS = { darwin: "macos", linux: "linux", win32: "windows" };

export function rustWorkspace(args, host = platform()) {
  const target = commandTarget(args);
  const here = target === null || target === DESKTOP_TARGETS[host];
  return args[0] === "test" || (args[0] === "run" && here) ? RUST_WORKSPACES.shared : RUST_WORKSPACES.describing;
}

export function meshCargoLock(args, host = platform()) {
  const target = commandTarget(args);
  const workspace = rustWorkspace(args, host);
  if (target === "tui") return { kept: `${NSH_TUI_HOST.workspace}/Cargo.lock`, used: `${workspace}/tui/Cargo.lock` };
  return { kept: `locks/${NSH_TARGET_MODULES[target ?? ""] ? "extra." : ""}Cargo.lock`, used: `${workspace}/Cargo.lock` };
}

export function tuiHostAsKept(manifest) {
  return manifest.replace(/\r\n/g, "\n").replace(/^(app_pikibun_mesh = \{ package = "pikibun-mesh", path = ")[^"]*(" \})$/m, (_, before, after) => `${before}${NSH_TUI_HOST.module}${after}`);
}

export function componentAsset(component, host = `${platform()}-${arch()}`) {
  return component.asset ?? component.assets?.[host] ?? null;
}

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = path.join(repository, "apps", "nsh");

export const NSH_CLI_HOSTS = Object.freeze({
  "linux-x64": "nsh-linux-x86_64.tar.gz",
  "linux-arm64": "nsh-linux-arm64.tar.gz",
  "darwin-arm64": "nsh-macos-arm64.tar.gz",
  "darwin-x64": "nsh-macos-x86_64.tar.gz",
  "win32-x64": "nsh-windows-x86_64.zip",
  "win32-arm64": "nsh-windows-arm64.zip",
});

export function release(host = `${platform()}-${arch()}`) {
  return NSH_CLI_HOSTS[host] ?? null;
}

const apiAssets = new Map();

async function apiAsset(source) {
  if (!apiAssets.has(source.pathname)) {
    const metadata = await fetch(`https://api.github.com/repos/longbridge/nsh/releases/tags/${NSH_VERSION}`, {
      headers: { Accept: 'application/vnd.github+json', 'Cache-Control': 'no-cache' },
    });
    if (!metadata.ok) throw new Error(`Release metadata: HTTP ${metadata.status}`);
    const release = await metadata.json();
    for (const asset of release.assets || []) {
      if (/^https:\/\/api\.github\.com\/repos\/longbridge\/nsh\/releases\/assets\/[0-9]+$/.test(asset.url)) {
        apiAssets.set(`/longbridge/nsh/releases/download/${NSH_VERSION}/${asset.name}`, asset.url);
      }
    }
  }
  const url = apiAssets.get(source.pathname);
  if (!url) throw new Error(`No API asset for ${source.pathname}`);
  return new URL(url);
}

export async function releaseAsset(url, { attempts = 4, delayMs = 2000 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const source = new URL(url);
      const viaApi = attempt % 2 === 0 && source.origin === 'https://github.com'
        && source.pathname.startsWith(`/longbridge/nsh/releases/download/${NSH_VERSION}/`);
      const request = viaApi ? await apiAsset(source) : source;
      if (attempt > 1) request.searchParams.set('_pikibun_retry', `${Date.now()}-${attempt}`);
      const response = await fetch(request, { headers: { 'Cache-Control': 'no-cache', ...(viaApi ? { Accept: 'application/octet-stream' } : {}) } });
      if (!response.ok) throw new Error(`downloading ${new URL(url).pathname}: HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt === attempts) throw error;
      console.error(`Release download attempt ${attempt}/${attempts} failed: ${error.message}; retrying`);
      await new Promise(resolve => setTimeout(resolve, delayMs * attempt));
    }
  }
}

function pinnedDigest(asset) {
  const expected = NSH_ASSET_SHA256[asset];
  if (!expected) throw new Error(`No SHA-256 is pinned for ${asset} of Native Shell ${NSH_VERSION}: add it to NSH_ASSET_SHA256 in scripts/nsh.mjs.`);
  return expected;
}

export function checkAsset(asset, bytes) {
  const expected = pinnedDigest(asset);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected) throw new Error(`${asset} does not match the SHA-256 pinned for Native Shell ${NSH_VERSION} (${actual} != ${expected})`);
}

export async function unpackPinned(asset, partial, what) {
  pinnedDigest(asset);
  console.error(`Downloading Native Shell ${NSH_VERSION} (${asset}, ${what}, once)…`);
  const bytes = await releaseAsset(`https://github.com/longbridge/nsh/releases/download/${NSH_VERSION}/${asset}`);
  checkAsset(asset, bytes);
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  const archive = path.join(partial, asset);
  writeFileSync(archive, bytes);
  const untar = spawnSync("tar", [asset.endsWith(".zip") ? "-xf" : "-xzf", archive, "-C", partial], { stdio: "inherit" });
  if (untar.status !== 0) throw new Error(`extracting ${asset} failed`);
  rmSync(archive);
}

async function download(asset, directory) {
  const partial = `${directory}.partial`;
  await unpackPinned(asset, partial, "the CLI and this platform's runtime");
  rmSync(directory, { recursive: true, force: true });
  renameSync(partial, directory);
}

const distribution = () => path.join(repository, ".cache", "nsh", NSH_VERSION, "nsh");

export async function nshComponent(name, { required = false } = {}) {
  const component = NSH_COMPONENTS[name];
  if (!component) throw new Error(`No Native Shell component ${name} is pinned (${Object.keys(NSH_COMPONENTS).join(", ")}).`);
  const skipped = process.env.NSH_BIN ? "NSH_BIN names another nsh, which adds its own components"
    : !release() ? `no Native Shell CLI is pinned for ${platform()}-${arch()}`
    : component.host && component.host !== `${platform()}-${arch()}` ? `it is published for ${component.host} only`
    : !componentAsset(component) ? `it is published for ${Object.keys(component.assets).join(", ")} only`
    : "";
  if (skipped) {
    if (required) throw new Error(`The pinned ${name} component can't be added here: ${skipped}.`);
    return;
  }
  const root = distribution();
  const record = path.join("components", `${name}.json`);
  if ([record, ...component.paths].every(item => existsSync(path.join(root, item)))) return;
  const partial = path.join(root, `.component-${name}.partial`);
  try {
    const asset = componentAsset(component);
    await unpackPinned(asset, partial, `its ${name} runtime`);
    for (const item of [...component.paths, record]) {
      const from = path.join(partial, "nsh", item);
      if (!existsSync(from)) throw new Error(`${asset} holds no nsh/${item.split(path.sep).join("/")}`);
      const to = path.join(root, item);
      rmSync(to, { recursive: true, force: true });
      mkdirSync(path.dirname(to), { recursive: true });
      renameSync(from, to);
    }
  } finally {
    rmSync(partial, { recursive: true, force: true });
  }
}

export function commandTarget(args) {
  const end = args.indexOf("--");
  const own = end < 0 ? args : args.slice(0, end);
  const at = own.findIndex(argument => argument === "--target" || argument.startsWith("--target="));
  if (at < 0) return null;
  return (own[at].startsWith("--target=") ? own[at].slice("--target=".length) : own[at + 1]) ?? null;
}

export function targetComponent(args) {
  return TARGET_COMPONENTS[commandTarget(args)] ?? null;
}

export function targetManifest(text, modules) {
  const manifest = JSON.parse(text);
  const taken = Object.keys(modules).filter(name => manifest.dependencies?.[name]);
  if (taken.length) throw new Error(`apps/nsh/nsh.json already lists ${taken.join(", ")}: scripts/nsh.mjs adds it for the targets that need it (NSH_TARGET_MODULES).`);
  manifest.dependencies = { ...manifest.dependencies,
    ...Object.fromEntries(Object.entries(modules).map(([name, module]) => [name, module.path ? { path: module.path } : { version: `=${module.version}`, features: [...module.features] }])) };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function targetLock(modules) {
  return `${JSON.stringify({ version: 2, packages: Object.entries(modules).map(([name, module]) => (module.path
    ? { name, version: module.version, path: module.path, module: name }
    : { name, version: module.version, source: "crates.io", checksum: `sha256-${module.sha256}`, dir: `${name}/${module.version}`, module: name })) }, null, 2)}\n`;
}

function sameJson(one, other) {
  try { return JSON.stringify(JSON.parse(one)) === JSON.stringify(JSON.parse(other)); } catch { return false; }
}

export const MESH_SHIM = `import type { NativeMesh } from "./mesh-engine";

export const loadNativeMesh = (): Promise<{ Mesh?: NativeMesh }> => import("${NSH_MESH_MODULE.name}") as Promise<{ Mesh?: NativeMesh }>;
`;

const sameText = (one, other) => one.replace(/\r\n/g, "\n") === other.replace(/\r\n/g, "\n");

export function meshToolchain() {
  const crate = path.join(app, NSH_MESH_MODULE.path);
  const channel = /^channel = "([0-9.]+)"$/m.exec(readFileSync(path.join(crate, "rust-toolchain.toml"), "utf8"))?.[1];
  if (!channel) throw new Error("apps/nsh/ext/pikibun-mesh/rust-toolchain.toml names no version of Rust");
  const found = spawnSync("rustc", ["--version"], { encoding: "utf8", env: { ...process.env, RUSTUP_TOOLCHAIN: channel } });
  if (found.status !== 0 || !found.stdout.includes(` ${channel} `)) {
    throw new Error(`The mesh's Rust module is built with Rust ${channel} (rustup toolchain install ${channel} --profile minimal, from https://rustup.rs): ${(found.stderr || found.stdout || "no rustc on the PATH").trim().split("\n")[0]}`);
  }
  return channel;
}

async function withTargetModules(args, mesh, work) {
  const target = commandTarget(args);
  const modules = { ...NSH_TARGET_MODULES[target], ...(mesh ? { [NSH_MESH_MODULE.name]: NSH_MESH_MODULE } : {}) };
  if (!Object.keys(modules).length) return work();
  const cargo = mesh ? meshCargoLock(args) : null;
  const workspace = cargo ? path.join(app, path.dirname(cargo.used)) : null;
  const updating = process.env.PIKIBUN_NSH_UPDATE_LOCKS === "1";
  const linked = path.join(app, ".nsh", "modules.json");
  const names = JSON.stringify(Object.keys(modules).sort());
  if (!existsSync(linked) || readFileSync(linked, "utf8") !== names) {
    for (const directory of Object.values(RUST_WORKSPACES)) rmSync(path.join(app, directory), { recursive: true, force: true });
    mkdirSync(path.dirname(linked), { recursive: true });
    writeFileSync(linked, names);
  }
  if (mesh) {
    process.env.RUSTUP_TOOLCHAIN = meshToolchain();
    rmSync(path.join(workspace, "Cargo.toml"), { force: true });
    const kept = path.join(app, cargo.kept);
    if (existsSync(kept) && !updating) {
      mkdirSync(path.dirname(path.join(app, cargo.used)), { recursive: true });
      cpSync(kept, path.join(app, cargo.used));
    } else if (!updating) {
      throw new Error(`apps/nsh/${cargo.kept} pins the crates this target is built with, and isn't there. Build once with PIKIBUN_NSH_UPDATE_LOCKS=1 and review what it writes.`);
    }
  }
  for (const [name, module] of Object.entries(modules)) {
    if (module.path) continue;
    const crate = await releaseAsset(`https://static.crates.io/crates/${name}/${name}-${module.version}.crate`);
    const actual = createHash("sha256").update(crate).digest("hex");
    if (actual !== module.sha256) throw new Error(`${name} ${module.version} on crates.io does not match the SHA-256 pinned in NSH_TARGET_MODULES (${actual} != ${module.sha256})`);
  }
  const manifest = path.join(app, "nsh.json");
  const lock = path.join(app, "nsh.lock");
  const shim = path.join(app, "src", "lib", "mesh-module.ts");
  const original = readFileSync(manifest, "utf8");
  const unlinked = readFileSync(shim, "utf8");
  const pinned = targetLock(modules);
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    writeFileSync(manifest, original);
    if (mesh) writeFileSync(shim, unlinked);
    rmSync(lock, { force: true });
  };
  const interrupted = () => { restore(); process.exit(130); };
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  try {
    writeFileSync(manifest, targetManifest(original, modules));
    if (mesh) writeFileSync(shim, MESH_SHIM);
    writeFileSync(lock, pinned);
    console.error(`Building ${target ? `for ${target}` : "the headless runner"} with ${Object.entries(modules).map(([name, module]) => (module.path ? `${name} (${module.path})` : `${name} ${module.version} (${module.features.join(", ")})`)).join(", ")}: this is built with the Rust toolchain (https://rustup.rs).`);
    const status = work();
    const locked = existsSync(lock) ? readFileSync(lock, "utf8") : "";
    if (status === 0 && !sameJson(locked, pinned)) {
      console.error(`Native Shell locked other modules than scripts/nsh.mjs pins for ${target} (NSH_TARGET_MODULES, NSH_MESH_MODULE):\n${locked}`);
      return 1;
    }
    if (status === 0 && workspace && !existsSync(path.join(workspace, "Cargo.toml"))) {
      console.error(`Native Shell didn't build this app's Rust in apps/nsh/${path.dirname(cargo.used)}, where apps/nsh/${cargo.kept} pins its crates, so nothing pinned them. Find where it builds them now, and correct rustWorkspace in scripts/nsh.mjs.`);
      return 1;
    }
    if (cargo && existsSync(path.join(app, cargo.used))) {
      const kept = path.join(app, cargo.kept);
      const resolved = readFileSync(path.join(app, cargo.used), "utf8");
      if (updating) {
        mkdirSync(path.dirname(kept), { recursive: true });
        writeFileSync(kept, resolved.replace(/\r\n/g, "\n"));
      } else if (!sameText(resolved, readFileSync(kept, "utf8"))) {
        console.error(`Cargo resolved other crates than apps/nsh/${cargo.kept} pins. Build again with PIKIBUN_NSH_UPDATE_LOCKS=1 and review the change.`);
        return status || 1;
      }
    }
    const written = path.join(app, rustWorkspace(args), "tui", "tui-host");
    if (mesh && target === "tui" && existsSync(path.join(written, "main.rs"))) {
      const files = [["Cargo.toml", tuiHostAsKept(readFileSync(path.join(written, "Cargo.toml"), "utf8"))], ["main.rs", readFileSync(path.join(written, "main.rs"), "utf8").replace(/\r\n/g, "\n")]];
      for (const [name, text] of files) {
        const kept = path.join(app, NSH_TUI_HOST.crate, name);
        if (updating) writeFileSync(kept, text);
        else if (!existsSync(kept) || !sameText(text, readFileSync(kept, "utf8"))) {
          console.error(`Native Shell writes another terminal host than apps/nsh/${NSH_TUI_HOST.crate}/${name} holds, which the released hosts are built from. Build again with PIKIBUN_NSH_UPDATE_LOCKS=1 and review the change.`);
          return status || 1;
        }
      }
    }
    return status;
  } finally {
    restore();
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
  }
}

export async function nshBinary() {
  if (process.env.NSH_BIN) return process.env.NSH_BIN;
  const asset = release();
  if (asset) {
    const bin = path.join(distribution(), "bin", platform() === "win32" ? "nsh.exe" : "nsh");
    if (!existsSync(bin)) await download(asset, path.dirname(distribution()));
    return bin;
  }
  const found = spawnSync("nsh", ["--version"], { encoding: "utf8" });
  if (found.status === 0) {
    if (!found.stdout.includes(NSH_VERSION.slice(1))) console.error(`warning: ${found.stdout.trim()} on PATH; the client is built with ${NSH_VERSION}.`);
    return "nsh";
  }
  throw new Error(`Install Native Shell ${NSH_VERSION} (https://nsh.dev/docs/installation) or set NSH_BIN.`);
}

function run(bin, args) {
  const result = spawnSync(bin, args, { cwd: app, stdio: "inherit", env: { ...process.env, NO_COLOR: process.env.NO_COLOR ?? "1" } });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export const releaseKey = () => releasePublicKey().export({ format: "der", type: "spki" }).toString("base64");

export function webBuildVersion(env = process.env) {
  const version = env.PIKIBUN_VERSION?.trim() || null;
  if (version !== null && !validVersion(version)) throw new Error(`PIKIBUN_VERSION is ${version}: a web build's version is a release's, such as 1.2.3 or 1.2.3-beta.1`);
  return version;
}

export function withBase(site) {
  const index = path.join(site, "index.html");
  const html = readFileSync(index, "utf8");
  if (/<base\s[^>]*\bhref\s*=/i.test(html)) return;
  if (!/<head>/i.test(html)) throw new Error("The web build's index.html has no <head> to put its <base> in");
  const based = html.replace(/<head>/i, '<head>\n<base href="/">');
  writeFileSync(index, based);
  if (existsSync(`${index}.br`)) writeFileSync(`${index}.br`, brotliCompressSync(based, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }));
  if (existsSync(`${index}.gz`)) writeFileSync(`${index}.gz`, gzipSync(based, { level: 9 }));
}

export async function buildServiceWorker(site, { publicKey = releaseKey() } = {}) {
  const { build } = await import("esbuild");
  await build({
    absWorkingDir: repository, entryPoints: [path.join("scripts", "web-worker.ts")], outfile: path.join(site, WEB_WORKER),
    bundle: true, platform: "browser", format: "iife", target: "es2022", minify: true, legalComments: "none", logLevel: "warning",
    define: { PIKIBUN_RELEASE_KEY: JSON.stringify(publicKey) },
  });
}

export async function pagePolicy() {
  const { build } = await import("esbuild");
  const { outputFiles } = await build({
    absWorkingDir: repository, entryPoints: [path.join("packages", "shared", "src", "page-policy.ts")],
    bundle: true, platform: "neutral", format: "esm", target: "es2022", write: false, logLevel: "warning",
  });
  const policy = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
  return policy.pagePolicy();
}

export async function writePagePolicy(site) {
  writeFileSync(path.join(site, WEB_POLICY), webPolicyText(await pagePolicy()));
}

export async function buildWeb(out = path.join(repository, "dist", "client"), { publicKey = releaseKey(), version = webBuildVersion() } = {}) {
  const bin = await nshBinary();
  await nshComponent("web");
  const staging = path.join(repository, "dist", ".nsh-web");
  rmSync(staging, { recursive: true, force: true });
  const status = run(bin, ["package", "App.tsx", "--target", "web", "--out", staging]);
  if (status !== 0) throw new Error(`nsh package exited with ${status}`);
  const [site] = readdirSync(staging);
  if (!site || !existsSync(path.join(staging, site, "index.html"))) throw new Error(`nsh package wrote no site into ${staging}`);
  fixWebSite(path.join(staging, site));
  withBase(path.join(staging, site));
  cpSync(path.join(app, "web", "favicon.svg"), path.join(staging, site, "favicon.svg"));
  await buildServiceWorker(path.join(staging, site), { publicKey });
  await meshPage(path.join(staging, site), { publicKey });
  cpSync(path.join(app, "src", "assets", "model-viewer.js"), path.join(staging, site, "model-viewer.js"));
  await writePagePolicy(path.join(staging, site));
  writeWebBuild(path.join(staging, site), version);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(path.dirname(out), { recursive: true });
  cpSync(path.join(staging, site), out, { recursive: true });
  rmSync(staging, { recursive: true, force: true });
  console.error(`The web app is in ${path.relative(repository, out) || out}, ${version ? `build ${version}` : "with no version"}, unsigned: ${version ? "node scripts/sign-web.mjs signs it with the release key (APP_UPDATE_SIGNING_KEY)" : "a release build sets PIKIBUN_VERSION, and the release signs it"}.`);
}

export const MESH_WASM_FILES = Object.freeze(["mesh_wasm.js", "mesh_wasm_bg.wasm"]);

export async function meshPage(site, { publicKey = releaseKey() } = {}) {
  const [{ build }, { buildMeshWasm, pkgDirectory }] = await Promise.all([import("esbuild"), import("../packages/mesh-wasm/build.mjs")]);
  await build({
    absWorkingDir: repository, entryPoints: [path.join("scripts", "mesh-page.ts")], outfile: path.join(site, "mesh-page.js"),
    bundle: true, platform: "browser", format: "esm", target: "es2022", minify: true, legalComments: "none", logLevel: "warning",
    define: { PIKIBUN_RELEASE_KEY: JSON.stringify(publicKey) },
  });
  if (!MESH_WASM_FILES.every(name => existsSync(path.join(pkgDirectory, name)))) buildMeshWasm({ quiet: true });
  for (const name of MESH_WASM_FILES) cpSync(path.join(pkgDirectory, name), path.join(site, name));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [first, ...rest] = process.argv.slice(2);
  try {
    if (first === "--build-web") await buildWeb(rest[0] ? path.resolve(rest[0]) : undefined);
    else if (first === "--component") {
      await nshBinary();
      for (const name of rest) await nshComponent(name, { required: true });
    } else {
      const args = [first, ...rest].filter(argument => argument !== undefined);
      const bin = await nshBinary();
      const component = targetComponent(args);
      if (component) await nshComponent(component);
      process.exitCode = await withTargetModules(args, linksMesh(args), () => run(bin, args));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
