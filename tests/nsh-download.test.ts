import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import {
  checkAsset, commandTarget, componentAsset, linksMesh, MESH_SHIM, meshCargoLock, NSH_ASSET_SHA256, NSH_CLI_HOSTS, NSH_COMPONENTS, NSH_MESH_MODULE, NSH_TARGET_MODULES, NSH_TUI_HOST, NSH_TUI_HOSTS, NSH_VERSION,
  nshComponent, release, releaseAsset, rustWorkspace, targetComponent, targetLock, targetManifest, tuiHostAsKept,
} from "../scripts/nsh.mjs";

const url = `https://github.com/longbridge/nsh/releases/download/${NSH_VERSION}/nsh-linux-x86_64.tar.gz`;

function mockFetch(t: TestContext, reply: (url: URL) => Response) {
  t.mock.method(globalThis, "fetch", async (input: URL | string) => {
    const request = new URL(input);
    if (request.pathname.includes('/releases/tags/')) return Response.json({ assets: [
      { name: 'nsh-linux-x86_64.tar.gz', url: 'https://api.github.com/repos/longbridge/nsh/releases/assets/2' },
    ] });
    return reply(request);
  });
}

test("release downloads retry gateway failures with a fresh asset URL, through the release API", async t => {
  const requested: URL[] = [];
  const bytes = new Uint8Array([31, 139, 8, 0]);
  mockFetch(t, (input: URL) => {
    requested.push(input);
    return requested.length === 1 ? new Response("Gateway timeout", { status: 504 }) : new Response(bytes);
  });
  assert.deepEqual(await releaseAsset(url, { delayMs: 0 }), Buffer.from(bytes));
  assert.equal(requested.length, 2);
  assert.equal(requested[0]!.search, "");
  assert.ok(requested[1]!.searchParams.has("_pikibun_retry"));
  assert.equal(requested[1]!.hostname, 'api.github.com', 'retry uses the official release API instead of the failed browser gateway');
});

test("failed release responses exhaust bounded retries", async t => {
  let calls = 0;
  mockFetch(t, () => { calls++; return new Response("Unavailable", { status: 503 }); });
  await assert.rejects(releaseAsset(url, { attempts: 2, delayMs: 0 }), /HTTP 503/);
  assert.equal(calls, 2);
});

test("each platform's Native Shell download is checked against the SHA-256 pinned beside its version, never the release's own", () => {
  assert.equal(NSH_VERSION, "v0.11.1", "a new version pins new digests: update NSH_ASSET_SHA256 with it");
  assert.deepEqual(Object.keys(NSH_ASSET_SHA256).sort(), [
    "nsh-android.tar.gz", "nsh-ios-macos-arm64.tar.gz", "nsh-linux-arm64.tar.gz", "nsh-linux-x86_64.tar.gz", "nsh-macos-arm64.tar.gz", "nsh-macos-x86_64.tar.gz",
    "nsh-tui-linux-arm64.tar.gz", "nsh-tui-linux-x86_64.tar.gz", "nsh-tui-macos-arm64.tar.gz", "nsh-tui-macos-x86_64.tar.gz",
    "nsh-tui-windows-arm64.tar.gz", "nsh-tui-windows-x86_64.tar.gz",
    "nsh-web.tar.gz", "nsh-windows-arm64.zip", "nsh-windows-x86_64.zip",
  ]);
  for (const digest of Object.values(NSH_ASSET_SHA256)) assert.match(digest, /^[0-9a-f]{64}$/);
  const bytes = Buffer.from("not Native Shell");
  assert.throws(() => checkAsset("nsh-linux-x86_64.tar.gz", bytes), /does not match the SHA-256 pinned/);
  assert.throws(() => checkAsset("nsh-freebsd.tar.gz", bytes), /No SHA-256 is pinned/);
});

test("the CLI is pinned for every platform the terminal app ships a host for, as Native Shell 0.9 publishes it for each", () => {
  assert.deepEqual(Object.keys(NSH_CLI_HOSTS).sort(), Object.keys(NSH_TUI_HOSTS).sort());
  for (const asset of Object.values(NSH_CLI_HOSTS)) assert.ok(NSH_ASSET_SHA256[asset], `${asset} is pinned`);
  assert.equal(release("linux-x64"), "nsh-linux-x86_64.tar.gz");
  assert.equal(release("darwin-x64"), "nsh-macos-x86_64.tar.gz");
  assert.equal(release("win32-arm64"), "nsh-windows-arm64.zip");
  assert.equal(release("freebsd-x64"), null, "elsewhere an nsh on the PATH, or NSH_BIN");
});

test("every pinned component's archive has a pinned SHA-256, and a command's --target adds the one it needs", () => {
  for (const component of Object.values(NSH_COMPONENTS)) {
    for (const asset of component.asset ? [component.asset] : Object.values(component.assets ?? {})) assert.ok(NSH_ASSET_SHA256[asset], `${asset} is pinned`);
  }
  assert.equal(targetComponent(["run", "App.tsx", "--target", "tui"]), "tui");
  assert.equal(targetComponent(["package", "App.tsx", "--target", "web", "--out", "x"]), "web");
  assert.equal(targetComponent(["run", "--target=android"]), "android");
  assert.equal(targetComponent(["package", "App.tsx", "--target", "catalyst"]), "ios");
  assert.equal(targetComponent(["package", "App.tsx", "--target", "macos"]), null, "this platform's own runtime comes with the CLI");
  assert.equal(targetComponent(["test"]), null);
  assert.equal(targetComponent(["run", "--target", "macos", "--", "--target", "web"]), null, "what follows -- is the app's");
});

test("only the builds with a share sheet link nsh-extra: the app lists no module, and those builds add the pinned one", () => {
  const manifest = readFileSync(new URL("../apps/nsh/nsh.json", import.meta.url), "utf8");
  assert.equal(JSON.parse(manifest).dependencies, undefined, "a Rust module listed in nsh.json makes every target, the web's too, build with the Rust toolchain");
  assert.equal(JSON.parse(manifest).capabilities.notifications, true, "nsh-extra's push needs the notifications capability");
  assert.equal(JSON.parse(manifest).capabilities.share, true, "nsh-extra's share checks the share capability");
  assert.deepEqual(Object.keys(NSH_TARGET_MODULES), ["ios", "macos", "android"], "the platforms nsh-extra's share sheet shows on, but the web's, where the page downloads the file");
  assert.deepEqual(NSH_TARGET_MODULES.macos, NSH_TARGET_MODULES.ios, "one module set, so one kept Cargo lock");
  assert.deepEqual(NSH_TARGET_MODULES.android, NSH_TARGET_MODULES.ios);
  assert.equal(commandTarget(["package", "App.tsx", "--target", "ios", "--out", "x"]), "ios");
  assert.equal(commandTarget(["run", "--target=catalyst"]), "catalyst", "Mac Catalyst has no remote notifications");
  assert.equal(commandTarget(["test"]), null);
  const modules = NSH_TARGET_MODULES.ios!;
  for (const module of Object.values(modules)) {
    assert.equal(`v${module.version}`, NSH_VERSION, "nsh-extra is released with nsh, and built by the nsh that builds the app");
    assert.match(module.sha256, /^[0-9a-f]{64}$/);
  }
  const built = JSON.parse(targetManifest(manifest, modules));
  assert.deepEqual(built.dependencies, { "nsh-extra": { version: `=${NSH_VERSION.slice(1)}`, features: ["push", "share"] } });
  assert.deepEqual({ ...built, dependencies: undefined }, { ...JSON.parse(manifest), dependencies: undefined }, "nothing else of the app changes");
  assert.throws(() => targetManifest(JSON.stringify(built), modules), /already lists nsh-extra/);
  assert.deepEqual(JSON.parse(targetLock(modules)).packages, [{ name: "nsh-extra", version: NSH_VERSION.slice(1), source: "crates.io",
    checksum: `sha256-${modules["nsh-extra"]!.sha256}`, dir: `nsh-extra/${NSH_VERSION.slice(1)}`, module: "nsh-extra" }]);
});

test("a component asked for by name is added or the request fails, never skipped quietly", async t => {
  const previous = process.env.NSH_BIN;
  process.env.NSH_BIN = "/usr/local/bin/nsh";
  t.after(() => { if (previous === undefined) delete process.env.NSH_BIN; else process.env.NSH_BIN = previous; });
  await nshComponent("web");
  await assert.rejects(nshComponent("web", { required: true }), /can't be added here: NSH_BIN names another nsh/);
  await assert.rejects(nshComponent("gpui"), /No Native Shell component gpui is pinned/);
});

test("the terminal host is pinned for each platform the TUI package ships, and picked by the machine's own", () => {
  assert.deepEqual(Object.keys(NSH_TUI_HOSTS).sort(), ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"]);
  assert.equal(componentAsset(NSH_COMPONENTS.tui!, "linux-x64"), "nsh-tui-linux-x86_64.tar.gz");
  assert.equal(componentAsset(NSH_COMPONENTS.tui!, "darwin-arm64"), "nsh-tui-macos-arm64.tar.gz");
  assert.equal(componentAsset(NSH_COMPONENTS.tui!, "freebsd-x64"), null);
  assert.equal(componentAsset(NSH_COMPONENTS.web!, "freebsd-x64"), "nsh-web.tar.gz", "a single archive serves every machine");
});

test("the mesh's module is linked into every package but the web's, and into a test, a run or a bundle only where told to", async () => {
  const told = { PIKIBUN_NSH_MESH: "1" };
  for (const target of ["macos", "windows", "linux", "android", "ios"]) assert.equal(linksMesh(["package", "App.tsx", "--target", target], {}), true, `a package for ${target} that didn't carry iroh would reach nothing`);
  for (const args of [["test", "tests/mesh-engine.test.tsx"], ["test", "tests/terminal.test.tsx", "--target", "tui"], ["build", "App.tsx", "--release"], ["run", "--target", "linux"]]) {
    assert.equal(linksMesh(args, told), true, args.join(" "));
    assert.equal(linksMesh(args, {}), false, `${args.join(" ")}: the app's own tests stand in for the mesh, and need no Rust`);
  }
  for (const env of [told, {}]) assert.equal(linksMesh(["package", "App.tsx", "--target", "web"], env), false, "a page reaches the mesh through iroh in WebAssembly, not through this module");
  assert.equal(linksMesh(["check"], told), false);
  const manifest = readFileSync(new URL("../apps/nsh/nsh.json", import.meta.url), "utf8");
  assert.equal(JSON.parse(manifest).dependencies, undefined, "the app's manifest lists no module: scripts/nsh.mjs adds them");
  const modules = { ...NSH_TARGET_MODULES.ios, [NSH_MESH_MODULE.name]: NSH_MESH_MODULE };
  const built = JSON.parse(targetManifest(manifest, modules));
  assert.deepEqual(built.dependencies["pikibun-mesh"], { path: "ext/pikibun-mesh" });
  assert.ok(built.dependencies["nsh-extra"].version.startsWith("="));
  assert.deepEqual(JSON.parse(targetLock({ [NSH_MESH_MODULE.name]: NSH_MESH_MODULE })).packages, [{ name: "pikibun-mesh", version: "0.0.0", path: "ext/pikibun-mesh", module: "pikibun-mesh" }]);
  assert.deepEqual(["windows", "linux", null, "ios-simulator", "tui", "ios", "macos", "android"].map(target => meshCargoLock(["package", ...(target ? ["--target", target] : [])]).kept),
    ["locks/Cargo.lock", "locks/Cargo.lock", "locks/Cargo.lock", "locks/Cargo.lock", "tui/Cargo.lock", "locks/extra.Cargo.lock", "locks/extra.Cargo.lock", "locks/extra.Cargo.lock"],
    "the crates a build resolves are pinned by a lock file of its kind: the targets with nsh-extra share one");
  for (const target of ["windows", "tui", "ios"]) assert.match(readFileSync(new URL(`../apps/nsh/${meshCargoLock(["package", "--target", target]).kept}`, import.meta.url), "utf8"), /name = "iroh"\nversion = "1\.6\.0"/);
  const extra = readFileSync(new URL("../apps/nsh/locks/extra.Cargo.lock", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.ok(extra.includes(`name = "nsh-extra"\nversion = "${NSH_VERSION.slice(1)}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${NSH_TARGET_MODULES.ios!["nsh-extra"]!.sha256}"`),
    "the lock takes the crate the pinned SHA-256 names");
  for (const lock of ["locks/Cargo.lock", "locks/extra.Cargo.lock", "tui/Cargo.lock"]) {
    assert.match(readFileSync(new URL(`../apps/nsh/${lock}`, import.meta.url), "utf8").replace(/\r\n/g, "\n"), new RegExp(`name = "nsh-core"\nversion = "${NSH_VERSION.slice(1).replaceAll(".", "\\.")}"`), `${lock} builds with the pinned Native Shell`);
  }
  const unlinked = readFileSync(new URL("../apps/nsh/src/lib/mesh-module.ts", import.meta.url), "utf8");
  assert.ok(!unlinked.includes("import(") && MESH_SHIM.includes(`import("pikibun-mesh")`), "the app as it is checked in imports no module; a linked build's does, by name");
});

test("a build's kept lock goes where Native Shell builds that command's Rust: a package's workspace is not a test's", () => {
  for (const target of ["macos", "windows", "linux", "android", "ios"]) {
    assert.equal(meshCargoLock(["package", "App.tsx", "--target", target]).used, ".nsh/rust-describe/Cargo.lock", `a package for ${target}: since 0.9.0 (longbridge/nsh#4857) its crates are resolved apart from a test's`);
  }
  assert.equal(meshCargoLock(["test", "tests/mesh-engine.test.tsx"]).used, ".nsh/rust/Cargo.lock");
  assert.equal(meshCargoLock(["test", "tests/terminal.test.tsx", "--target", "tui"]).used, ".nsh/rust/tui/Cargo.lock");
  assert.equal(rustWorkspace(["build", "App.tsx", "--release"]), ".nsh/rust-describe");
  assert.equal(rustWorkspace(["run"], "linux"), ".nsh/rust");
  assert.equal(rustWorkspace(["run", "--target", "linux"], "linux"), ".nsh/rust");
  assert.equal(rustWorkspace(["run", "--target", "ios"], "darwin"), ".nsh/rust-describe", "a host for another device shares no build with the describing program");
});

test("the terminal host the releases build is the one Native Shell writes for the app, with the module by a path of its own", () => {
  const kept = readFileSync(new URL(`../apps/nsh/${NSH_TUI_HOST.crate}/Cargo.toml`, import.meta.url), "utf8");
  assert.match(kept, new RegExp(`^name = "${NSH_TUI_HOST.package}"$`, "m"));
  assert.ok(kept.includes(`app_pikibun_mesh = { package = "pikibun-mesh", path = "${NSH_TUI_HOST.module}" }`));
  for (const name of ["nsh-tui-host", "nsh-platform-tui", "nsh-core", "nsh-base"]) assert.match(kept, new RegExp(`^${name} = \\{ version = "=${NSH_VERSION.slice(1).replaceAll(".", "\\.")}"`, "m"), `${name} at the pinned Native Shell`);
  const written = kept.replace(NSH_TUI_HOST.module, "/home/someone/pikibun/apps/nsh/ext/pikibun-mesh").replaceAll("\n", "\r\n");
  assert.equal(tuiHostAsKept(written), kept, "what Native Shell writes on any computer compares equal to what is kept");
  assert.notEqual(tuiHostAsKept(written.replace("nsh-core", "nsh-kernel")), kept);
  const workspace = readFileSync(new URL(`../apps/nsh/${NSH_TUI_HOST.workspace}/Cargo.toml`, import.meta.url), "utf8");
  assert.match(workspace, /^members = \["tui-host"\]$/m);
  assert.match(readFileSync(new URL(`../apps/nsh/${NSH_TUI_HOST.crate}/main.rs`, import.meta.url), "utf8"), /nsh_tui_host::main_with_options/);
});
