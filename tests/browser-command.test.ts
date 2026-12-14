import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserGpu, browserRequest, browserShellCommand, browserTarget } from "../apps/runner/src/browser-command.js";
import { browserAt, browserEnvironment, downloadedBrowsers, hostBrowser, sandboxBrowserMount, SANDBOX_BROWSER_DIRECTORY, SANDBOX_BROWSER_DRIVER } from "../apps/runner/src/browser-toolchain.js";
import { BROWSER_DRIVER, DESKTOP_DRIVER, SERVICE_DRIVER } from "../apps/runner/src/sandbox-python.generated.js";
import { validateOperation } from "../apps/runner/src/protocol.js";
import { HostWorkspace } from "../apps/runner/src/host-workspace.js";
import { Sandbox } from "../apps/runner/src/sandbox.js";
import { BROWSER_KEPT, BROWSER_OUTPUT, parseBrowserReport } from "../packages/shared/src/browser.js";
import type { RunnerBinding } from "../packages/shared/src/types.js";
import { linuxSandboxMissing } from "./helpers/workspaces.js";

function binding(id: string): RunnerBinding {
  return {
    session: { id, workspaceId: "workspace", ownerId: "test:alice", agentVersionId: "version-1", title: "Browser", policyVersion: 1, status: "ready",
      createdAt: "2026-01-01T00:00:00Z", repositories: [] },
    owner: { id: "test:alice", githubId: null, githubLogin: "alice", displayName: "Alice", gitName: "Alice Owner", gitEmail: "alice@example.test", env: {}, githubConnected: false },
    agent: { id: "version-1", agentId: "agent", authorId: "test:alice", workspaceId: "workspace", version: 1, name: "Agent", description: "", instructions: "",
      tools: ["browser"], modelId: "model-1", createdAt: "2026-01-01T00:00:00Z" },
    model: { id: "model-1", workspaceId: "workspace", name: "Faux", provider: "faux", modelId: "faux-1" },
  };
}

const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]);

test("the browser tool takes a page, actions and a server to serve, and refuses what it can't run before any card", () => {
  assert.deepEqual(browserRequest({ url: "http://localhost:5173/", actions: [{ action: "click", selector: "text=Sign in" },
    { action: "type", selector: "#email", text: "a@example.com", submit: true }, { action: "wait", ms: 500 }, { action: "screenshot", full_page: true }],
  serve: { program: "pnpm", args: ["dev", "--port", "5173"], port: 5173, directory: "./app/" }, viewport: { width: 390, height: 844 } }), {
    url: "http://localhost:5173/",
    actions: [{ action: "click", selector: "text=Sign in" }, { action: "type", selector: "#email", text: "a@example.com", submit: true },
      { action: "wait", ms: 500 }, { action: "screenshot", full_page: true }],
    viewport: { width: 390, height: 844 },
    serve: { program: "pnpm", args: ["dev", "--port", "5173"], directory: "app", port: 5173 },
  });
  assert.deepEqual(browserRequest({ serve: { program: "python3", args: ["-m", "http.server", "8000"], directory: "site", venv: ".venv", port: 8000 } }).serve,
    { program: "python3", args: ["-m", "http.server", "8000"], directory: "site", venv: ".venv", port: 8000 });
  assert.deepEqual(browserRequest({}), {});
  assert.deepEqual(browserRequest({ url: "file:///work/app/dist/index.html", actions: [{ action: "click", x: 10, y: 20 }, { action: "back" }] }).actions,
    [{ action: "click", x: 10, y: 20 }, { action: "back" }]);
  const refused: [Record<string, unknown>, RegExp][] = [
    [{ url: "javascript:alert(1)" }, /http, https or file URL/],
    [{ url: "chrome://settings" }, /http, https or file URL/],
    [{ url: "localhost:3000" }, /http, https or file URL|whole URL/],
    [{ url: "" }, /non-empty text/],
    [{ actions: [{ action: "tap", selector: "a" }] }, /action is one of/],
    [{ actions: [{ action: "click" }] }, /needs a selector, or x and y/],
    [{ actions: [{ action: "click", selector: "a", x: 1, y: 2 }] }, /not both/],
    [{ actions: [{ action: "type", selector: "#q" }] }, /needs text/],
    [{ actions: [{ action: "goto", url: "ftp://example.com" }] }, /http, https or file URL/],
    [{ actions: [{ action: "press", key: "Hyper" }] }, /a single character/],
    [{ actions: [{ action: "wait", selector: "a", ms: 10 }] }, /one of selector, text or ms/],
    [{ actions: [{ action: "wait", ms: 600_000 }] }, /from 0 to 60000/],
    [{ actions: [{ action: "evaluate", expression: "1", selector: "a" }] }, /evaluate takes expression, not selector/],
    [{ actions: Array.from({ length: 51 }, () => ({ action: "reload" })) }, /at most 50/],
    [{ serve: { program: "pnpm", args: ["dev"], port: 5173, directory: "../elsewhere" } }, /serve: directory is a path within the session's worktree/],
    [{ serve: { program: "pnpm", args: ["dev"] } }, /serve.port/],
    [{ serve: { command: "pnpm dev", port: 80 } }, /serve is \{program/],
    [{ serve: { program: "bash", args: ["-c", "pnpm dev"], port: 80 } }, /serve.program is one of the node and python tools' programs/],
    [{ serve: { program: "npm", args: ["publish"], port: 80 } }, /serve: npm publish acts on a package registry as an account/],
    [{ serve: { program: "pnpm", args: ["dev"], venv: ".venv", port: 80 } }, /serve.venv is a virtual environment, for Python's programs/],
    [{ viewport: { width: 50, height: 800 } }, /viewport.width/],
    [{ timeout_seconds: 0 }, /timeout_seconds/],
    [{ headless: false }, /not headless/],
  ];
  for (const [input, error] of refused) assert.throws(() => browserRequest(input), error, JSON.stringify(input));
});

test("the browser tool's command runs the driver with the host's Chromium and the call as JSON, quoted, in the worktree", () => {
  const browser = { driver: "/opt/pikibun/browser/pikibun-browser", chromium: "/opt/pikibun/chromium/chrome" };
  const request = browserRequest({ url: "https://example.com/it's", actions: [{ action: "click", selector: "text=More" }] });
  assert.equal(browserShellCommand(request, browser, { seconds: 600 }),
    "'/opt/pikibun/browser/pikibun-browser' '--chrome' '/opt/pikibun/chromium/chrome' '--time-limit' '600' "
    + "'{\"url\":\"https://example.com/it'\\''s\",\"actions\":[{\"action\":\"click\",\"selector\":\"text=More\"}]}' </dev/null 2>&1");
  assert.equal(browserShellCommand(browserRequest({ serve: { program: "pnpm", args: ["dev"], port: 3000 } }), browser, { seconds: 30, nodeBin: "/opt/pikibun/node/bin" }),
    "'/opt/pikibun/browser/pikibun-browser' '--chrome' '/opt/pikibun/chromium/chrome' '--time-limit' '30' '--node-bin' '/opt/pikibun/node/bin' "
    + "'{\"serve\":{\"program\":\"pnpm\",\"args\":[\"dev\"],\"port\":3000}}' </dev/null 2>&1");
  assert.doesNotMatch(browserShellCommand(browserRequest({ serve: { program: "python3", args: ["-m", "http.server"], port: 8000 } }), browser,
    { seconds: 30, nodeBin: "/opt/pikibun/node/bin" }), /--node-bin/);
  assert.equal(browserShellCommand(browserRequest({ serve: { program: "pnpm", args: ["dev"], port: 3000 } }), browser, { seconds: 30, nodeBin: "/opt/pikibun/node/bin", gpu: true }),
    "'/opt/pikibun/browser/pikibun-browser' '--chrome' '/opt/pikibun/chromium/chrome' '--time-limit' '30' '--node-bin' '/opt/pikibun/node/bin' '--gpu' "
    + "'{\"serve\":{\"program\":\"pnpm\",\"args\":[\"dev\"],\"port\":3000}}' </dev/null 2>&1");
  for (const gpu of [false, undefined]) assert.doesNotMatch(browserShellCommand(request, browser, { seconds: 30, gpu }), /--gpu/);
  assert.equal(browserGpu(true, "render"), true);
  assert.equal(browserGpu(false, "render"), false, "a GPU the host doesn't lend");
  assert.equal(browserGpu(true, "dxg"), false, "WSL's /dev/dxg: its Vulkan driver can't run ANGLE");
  assert.equal(browserGpu(true, "metal"), false, "a Mac's GPU: the macOS sandbox has no browser tool");
  assert.equal(browserGpu(true, undefined), false);
  assert.doesNotThrow(() => validateOperation({ kind: "bash", command: browserShellCommand(request, browser, { seconds: 30 }) }));
  assert.throws(() => browserShellCommand(browserRequest({ actions: Array.from({ length: 3 }, () => ({ action: "evaluate", expression: "x".repeat(3000) })) }), browser, { seconds: 30 }),
    /over 8192 characters/);
  assert.equal(browserTarget(request), "https://example.com/it's → click");
  assert.equal(browserTarget(browserRequest({ serve: { program: "pnpm", args: ["dev"], port: 3000 } })), "(the last page) → serve: pnpm dev");
});

test("a browser report is taken only as far as it has the expected shape: the worktree is the agent's to change", () => {
  const report = parseBrowserReport(JSON.stringify({
    time: "2026-11-04T20:11:52Z", url: "http://localhost:8765/", title: "Test", status: 200, text: "Hello", seconds: 1.5,
    screenshot: "browser-output/20261104-201152-305.png",
    actions: [{ action: "click", ok: true }, { action: "screenshot", ok: true, screenshot: "../../etc/passwd" }, { nonsense: true }],
    elements: [{ selector: "#name", tag: "input", text: "Your name", checked: false }, { tag: "a" }],
    console: [{ level: "error", text: "boom", source: "network" }, { level: 3 }],
    page_errors: ["Error: boom", 7],
    failed_requests: [{ url: "http://localhost:8765/missing.json", status: 404 }],
  }));
  assert.deepEqual(report, {
    time: "2026-11-04T20:11:52Z", url: "http://localhost:8765/", title: "Test", text: "Hello", status: 200, seconds: 1.5,
    screenshot: "browser-output/20261104-201152-305.png",
    actions: [{ action: "click", ok: true }, { action: "screenshot", ok: true }],
    elements: [{ selector: "#name", tag: "input", text: "Your name", checked: false }],
    console: [{ level: "error", text: "boom", source: "network" }],
    page_errors: ["Error: boom"],
    failed_requests: [{ url: "http://localhost:8765/missing.json", status: 404 }],
  });
  assert.equal(parseBrowserReport(JSON.stringify({ screenshot: "browser-output/../secret.png" }))?.screenshot, undefined);
  assert.deepEqual(parseBrowserReport(JSON.stringify({ request: { url: {}, full_page: "yes", viewport: { width: 390 },
    actions: [{ action: "type", text: null, selector: "#q" }, { action: "nonsense" }, "click"],
    serve: { program: "pnpm", args: ["dev", 5173], port: 5173, directory: ["app"] } } }))?.request, {
    actions: [{ action: "type", selector: "#q" }], serve: { program: "pnpm", port: 5173, args: ["dev"] },
  });
  assert.deepEqual(parseBrowserReport(JSON.stringify({ gpu: { in_use: true, renderer: "ANGLE (Intel, Vulkan 1.3)", note: 7, device: "/dev/dri/renderD128" } }))?.gpu,
    { in_use: true, renderer: "ANGLE (Intel, Vulkan 1.3)" });
  assert.deepEqual(parseBrowserReport(JSON.stringify({ gpu: { in_use: false, note: "software" } }))?.gpu, { in_use: false, note: "software" });
  for (const gpu of [true, "yes", { renderer: "ANGLE" }, { in_use: "yes" }]) assert.equal(parseBrowserReport(JSON.stringify({ gpu }))?.gpu, undefined);
  assert.equal(parseBrowserReport("Sandbox process failed"), undefined);
  assert.equal(parseBrowserReport("[1, 2]"), undefined);
});

test("the host's Chromium: an installation, never a wrapper script, a lone binary or the user's home", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-find-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const install = async (directory: string, name: string, marker = "icudtl.dat") => {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, name), ELF, { mode: 0o755 });
    if (marker) await writeFile(join(directory, marker), "");
    return join(directory, name);
  };
  const chrome = await install(join(root, "opt", "google", "chrome"), "chrome");
  assert.deepEqual(browserAt(chrome, { platform: "linux", home }), { executable: chrome, directory: join(root, "opt", "google", "chrome") });
  await mkdir(join(root, "bin"));
  await symlink(chrome, join(root, "bin", "google-chrome"));
  assert.equal(browserAt(join(root, "bin", "google-chrome"), { platform: "linux", home })?.executable, chrome);
  const script = join(root, "opt", "google", "chrome", "wrapper");
  await writeFile(script, "#!/bin/sh\nexec chrome \"$@\"\n", { mode: 0o755 });
  assert.equal(browserAt(script, { platform: "linux", home }), undefined);
  assert.equal(browserAt(await install(join(root, "lone"), "chrome", ""), { platform: "linux", home }), undefined);
  assert.equal(browserAt(await install(home, "chrome"), { platform: "linux", home }), undefined, "never the home, which would be mounted whole");
  await symlink(home, join(root, "linked-home"));
  assert.equal(browserAt(join(home, "chrome"), { platform: "linux", home: join(root, "linked-home") }), undefined);
  assert.equal(browserAt(join(root, "missing"), { platform: "linux", home }), undefined);
  await writeFile(join(root, "opt", "google", "chrome", "plain"), ELF, { mode: 0o644 });
  assert.equal(browserAt(join(root, "opt", "google", "chrome", "plain"), { platform: "linux", home }), undefined, "not executable");

  const cache = join(home, ".cache");
  const older = await install(join(cache, "ms-playwright", "chromium_headless_shell-1140", "chrome-linux"), "headless_shell", "headless_lib_data.pak");
  const newer = await install(join(cache, "ms-playwright", "chromium_headless_shell-1169", "chrome-headless-shell-linux64"), "chrome-headless-shell", "headless_lib_data.pak");
  const puppeteer = await install(join(cache, "puppeteer", "chrome", "linux-131.0.6778.85", "chrome-linux64"), "chrome");
  const found = downloadedBrowsers(cache);
  assert.ok(found.indexOf(newer) < found.indexOf(older) && found.includes(puppeteer));
  assert.ok(hostBrowser({ env: {}, platform: "linux", home }));
  assert.equal(hostBrowser({ env: { PIKIBUN_BROWSER: older }, platform: "linux", home })?.executable, older);
  assert.equal(hostBrowser({ env: { PIKIBUN_BROWSER: script }, platform: "linux", home }), undefined, "never another browser than the one named");
  assert.equal(hostBrowser({ env: {}, platform: "win32", home }), undefined);
  assert.equal(hostBrowser({ env: { PIKIBUN_BROWSER: chrome }, platform: "darwin", home }), undefined);
  assert.equal(browserAt(chrome, { platform: "darwin", home }), undefined);
});

test("the Linux sandbox has its browser at its own paths; a session on its host, the host's Chromium as it is, driven from the session's files", { skip: process.platform !== "linux" }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-where-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const chrome = { executable: "/opt/google/chrome/chrome", directory: "/opt/google/chrome" };
  assert.deepEqual(new Sandbox(binding("in-opt"), join(root, "opt"), undefined, { browser: chrome }).browser,
    { driver: SANDBOX_BROWSER_DRIVER, chromium: `${SANDBOX_BROWSER_DIRECTORY}/chrome` });
  assert.deepEqual(new Sandbox(binding("in-usr"), join(root, "usr"), undefined, { browser: { executable: "/usr/lib/chromium/chromium", directory: "/usr/lib/chromium" } }).browser,
    { driver: SANDBOX_BROWSER_DRIVER, chromium: "/usr/lib/chromium/chromium" });
  assert.equal(new Sandbox(binding("none"), join(root, "none"), undefined, { browser: null }).browser, undefined);
  assert.equal(new HostWorkspace(binding("host"), join(root, "host")).browser, undefined, "a host that found no Chromium");
  let found: typeof chrome | undefined = chrome;
  const host = new HostWorkspace(binding("host-chrome"), join(root, "host-chrome"), { browser: () => found });
  t.after(() => host.close());
  assert.deepEqual(host.browser, { driver: join(root, "host-chrome", "browser", "pikibun-browser"), chromium: "/opt/google/chrome/chrome",
    host: { state: join(root, "host-chrome", "browser-state"), desktop: join(root, "host-chrome", "desktop", "pikibun-desktop") } });
  await host.initialize();
  for (const [name, source] of [["browser", BROWSER_DRIVER], ["service", SERVICE_DRIVER], ["desktop", DESKTOP_DRIVER]] as const) {
    const path = join(root, "host-chrome", name, `pikibun-${name}`);
    assert.equal(await readFile(path, "utf8"), source, name);
    assert.equal((await stat(path)).mode & 0o777, 0o500, name);
  }
  found = undefined;
  assert.equal(host.browser, undefined, "the host's Chromium went away");
});

test("on the host, the command runs the session's driver with python3, its own state and desktop helper, and the host's Chromium", () => {
  const browser = { driver: "/data/s/sandbox/browser/pikibun-browser", chromium: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    host: { state: "/data/s/sandbox/browser-state", desktop: "/data/s/sandbox/desktop/pikibun-desktop" } };
  assert.equal(browserShellCommand(browserRequest({ url: "http://localhost:3000/" }), browser, { seconds: 600 }),
    "python3 '-I' '/data/s/sandbox/browser/pikibun-browser' '--host' '/data/s/sandbox/browser-state' '--desktop' '/data/s/sandbox/desktop/pikibun-desktop' "
    + "'--chrome' '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' '--time-limit' '600' '{\"url\":\"http://localhost:3000/\"}' </dev/null 2>&1");
});

test("on macOS, the host's Chrome, Chromium or Edge app, or one Playwright or Puppeteer downloaded, never a script or a Linux build", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-mac-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const machO = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]);
  const place = async (path: string, content: Buffer | string = machO) => {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, content, { mode: 0o755 });
    return path;
  };
  assert.equal(hostBrowser({ env: {}, platform: "darwin", home }), undefined);
  const cache = join(home, ".cache");
  const puppeteer = await place(join(cache, "puppeteer", "chrome-headless-shell", "mac_arm-131.0.6778.85", "chrome-headless-shell-mac-arm64", "chrome-headless-shell"));
  const playwright = await place(join(home, "Library", "Caches", "ms-playwright", "chromium_headless_shell-1169", "chrome-headless-shell-mac-arm64", "chrome-headless-shell"));
  const found = downloadedBrowsers(cache, join(home, "Library", "Caches", "ms-playwright"), "darwin");
  assert.ok(found.includes(puppeteer) && found.indexOf(playwright) < found.indexOf(puppeteer), found.join("\n"));
  assert.ok(!downloadedBrowsers(cache, join(home, "Library", "Caches", "ms-playwright")).some(path => path === playwright || path === puppeteer), "no macOS build is taken for Linux");
  assert.equal(hostBrowser({ env: {}, platform: "darwin", home })?.executable, playwright);
  const app = await place(join(home, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"));
  assert.deepEqual(hostBrowser({ env: {}, platform: "darwin", home }), { executable: app, directory: join(home, "Applications", "Google Chrome.app", "Contents", "MacOS") },
    "an installed app before a download");
  const script = await place(join(root, "chrome-wrapper", "chrome"), "#!/bin/sh\nexec chrome \"$@\"\n");
  assert.equal(browserAt(script, { platform: "darwin", home }), undefined);
  assert.equal(browserAt(await place(join(root, "linux", "chrome"), ELF), { platform: "darwin", home }), undefined);
  assert.equal(hostBrowser({ env: { PIKIBUN_BROWSER: script }, platform: "darwin", home }), undefined, "never another browser than the one named");
  assert.equal(browserAt(app, { platform: "win32", home }), undefined);
});

test("the Linux sandbox gives commands the Chromium installation alone, read-only, unless they see it in /usr", () => {
  assert.deepEqual(sandboxBrowserMount({ executable: "/usr/lib/chromium/chromium", directory: "/usr/lib/chromium" }), { executable: "/usr/lib/chromium/chromium" });
  assert.deepEqual(sandboxBrowserMount({ executable: "/opt/google/chrome/chrome", directory: "/opt/google/chrome" }),
    { mount: { source: "/opt/google/chrome", target: SANDBOX_BROWSER_DIRECTORY }, executable: `${SANDBOX_BROWSER_DIRECTORY}/chrome` });
  assert.equal(sandboxBrowserMount(undefined), undefined);
  assert.deepEqual(browserEnvironment("/opt/pikibun/chromium/chrome"), { CHROME_BIN: "/opt/pikibun/chromium/chrome", PUPPETEER_EXECUTABLE_PATH: "/opt/pikibun/chromium/chrome" });
  assert.deepEqual(browserEnvironment(undefined), {}, "no browser, no variables pointing nowhere");
});

const chromium = process.env.PIKIBUN_TEST_BROWSER ? browserAt(process.env.PIKIBUN_TEST_BROWSER) : hostBrowser();
const python = spawnSync("sh", ["-c", "command -v python3"], { encoding: "utf8" }).stdout?.trim() ?? "";

test("the driver opens a served page, runs the actions, and leaves a screenshot and a report it prunes", { skip: (!chromium && "no Chromium on this host (PIKIBUN_TEST_BROWSER names one)") || (!python && "python3 is not installed") }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-driver-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const worktree = join(root, "worktree");
  const home = join(root, "sessions", "0".repeat(64), "home");
  await mkdir(join(worktree, "site"), { recursive: true });
  await mkdir(join(home, ".tmp"), { recursive: true });
  await writeFile(join(worktree, "site", "index.html"), `<!doctype html><title>Test app</title><h2>Greet</h2>
<form onsubmit="event.preventDefault(); document.getElementById('out').textContent = 'Hi ' + document.getElementById('name').value; console.log('submitted')">
<label>Name <input id="name" placeholder="Your name"></label><select id="color"><option value="r">Red</option><option value="g">Green</option></select>
<button type="submit">Greet</button></form><p id="out"></p><a href="/second.html">Second page</a>
<script>console.error('loaded with an error'); fetch('/missing.json')</script>`);
  await writeFile(join(worktree, "site", "second.html"), "<!doctype html><title>Second</title><p>Arrived</p>");
  await mkdir(join(worktree, BROWSER_OUTPUT));
  for (let index = 0; index < BROWSER_KEPT; index++) {
    const stamp = `20000101-0000${String(index).padStart(2, "0")}-000`;
    await writeFile(join(worktree, BROWSER_OUTPUT, `${stamp}.json`), JSON.stringify({ url: "about:blank" }));
    await writeFile(join(worktree, BROWSER_OUTPUT, `${stamp}.png`), "");
  }
  const driver = join(root, "pikibun-browser");
  await writeFile(driver, BROWSER_DRIVER);
  await chmod(driver, 0o700);
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const request = browserRequest({
    serve: { program: "python3", args: ["-m", "http.server", String(port), "--bind", "127.0.0.1"], port, directory: "site" }, url: `http://127.0.0.1:${port}/`,
    actions: [{ action: "type", selector: "#name", text: "Ada" }, { action: "select", selector: "#color", value: "Green" },
      { action: "click", selector: "text=Greet" }, { action: "evaluate", expression: "document.getElementById('out').textContent" },
      { action: "screenshot" }, { action: "click", selector: "text=Second page" }, { action: "click", selector: "#missing" }, { action: "reload" }],
  });
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(python, ["-I", driver, "--chrome", chromium!.executable, "--time-limit", "90", JSON.stringify(request)],
      { cwd: worktree, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: join(home, ".tmp") } });
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; });
    child.stderr.on("data", chunk => { text += chunk; });
    child.on("error", reject);
    child.on("close", () => resolve(text));
  });
  const report = parseBrowserReport(output);
  assert.ok(report, output);
  const { elements: _elements, ...said } = report;
  const detail = JSON.stringify(said, null, 1);
  assert.deepEqual(report.actions?.map(item => [item.action, item.ok]), [["type", true], ["select", true], ["click", true], ["evaluate", true], ["screenshot", true], ["click", true], ["click", false]], detail);
  assert.equal(report.title, "Second", detail);
  assert.equal(report.url, `http://127.0.0.1:${port}/second.html`, detail);
  assert.equal(report.status, 200, detail);
  assert.match(report.text ?? "", /Arrived/, detail);
  assert.equal(report.actions?.[3]?.value, "Hi Ada");
  assert.match(report.error ?? "", /action 7 \(click\) failed: no element matches #missing/);
  assert.equal(report.skipped, 1);
  assert.ok(report.console?.some(entry => entry.level === "error" && entry.text === "loaded with an error"));
  assert.ok(report.failed_requests?.some(entry => entry.status === 404 && entry.url.endsWith("/missing.json")));
  assert.match(report.serve_output ?? "", /GET \/ HTTP/);
  for (const path of [report.screenshot!, report.actions![4]!.screenshot!]) {
    assert.deepEqual((await readFile(join(worktree, path))).subarray(0, 8), Buffer.from("89504e470d0a1a0a", "hex"), path);
  }
  const files = await readdir(join(worktree, BROWSER_OUTPUT));
  assert.equal(files.filter(name => name.endsWith(".json")).length, BROWSER_KEPT);
  assert.ok(!files.includes("20000101-000000-000.json") && !files.includes("20000101-000000-000.png"), "the oldest call's files are gone");
  assert.deepEqual(parseBrowserReport(await readFile(join(worktree, report.report!), "utf8"))?.request, request);

  const again = await new Promise<string>(resolve => {
    const child = spawn(python, ["-I", driver, "--chrome", chromium!.executable, "--time-limit", "60", "{}"], { cwd: worktree, env: { PATH: process.env.PATH ?? "", HOME: home, TMPDIR: join(home, ".tmp") } });
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; });
    child.on("close", () => resolve(text));
  });
  const reopened = parseBrowserReport(again);
  assert.equal(reopened?.reopened, `http://127.0.0.1:${port}/second.html`);
  assert.match(reopened?.error ?? "", /ERR_CONNECTION_REFUSED.*only within the same call, started with serve/);
});

test("a Chromium that starts but never answers is reported with what it printed, not as a page with no title", { skip: !python && "python3 is not installed" }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-silent-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const driver = join(root, "pikibun-browser");
  await writeFile(driver, BROWSER_DRIVER);
  await chmod(driver, 0o700);
  const silent = join(root, "chromium");
  await writeFile(silent, "#!/bin/sh\necho 'stuck before DevTools' >&2\nexec sleep 60\n");
  await chmod(silent, 0o700);
  const temporary = join(root, "tmp");
  await mkdir(temporary);
  const output = await new Promise<string>(resolve => {
    const child = spawn(python, ["-I", driver, "--chrome", silent, "--time-limit", "8", JSON.stringify({ url: "about:blank" })],
      { cwd: root, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, TMPDIR: temporary } });
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; });
    child.on("close", () => resolve(text));
  });
  const report = parseBrowserReport(output);
  assert.ok(report, output);
  assert.match(report.error ?? "", /^Chromium did not answer within \d+ seconds of starting: stuck before DevTools/, output);
});

const STAND_IN_CHROMIUM = `#!/usr/bin/env python3
import json
import os
import sys
import time

mode = os.environ.get('STAND_IN_GPU', 'hardware')
with open(os.environ['STAND_IN_STARTS'], 'a') as starts:
    starts.write(json.dumps(sys.argv[1:]) + '\\n')
lent = '--use-angle=vulkan' in sys.argv
if lent and mode == 'exits':
    sys.stderr.write('vulkan: no device\\n')
    sys.exit(1)
if lent and mode == 'silent':
    time.sleep(60)
renderer = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver-5.0.0)'
webgl = 'unavailable_software'
if lent:
    renderer = 'ANGLE (Intel, Vulkan 1.3.255 (Intel(R) Xe Graphics (TGL GT2) (0x00009A49)), Intel open-source Mesa driver)'
    webgl = 'unavailable_software' if mode == 'blocked' else 'enabled'
    if mode == 'none':
        renderer, webgl = '', 'disabled_off'
    if mode == 'software':
        renderer = 'ANGLE (Mesa, Vulkan 1.3.255 (llvmpipe (LLVM 17.0.6, 256 bits) (0x00000000)), llvmpipe)'
buffer = b''
while True:
    chunk = os.read(3, 65536)
    if not chunk:
        break
    buffer += chunk
    while b'\\0' in buffer:
        raw, buffer = buffer.split(b'\\0', 1)
        message = json.loads(raw)
        method = message['method']
        result = {}
        if method == 'Target.getTargets':
            result = {'targetInfos': [{'type': 'page', 'targetId': 'page'}]}
        elif method == 'Target.attachToTarget':
            result = {'sessionId': 'session'}
        elif method == 'Page.getFrameTree':
            result = {'frameTree': {'frame': {'id': 'frame'}}}
        elif method == 'SystemInfo.getInfo':
            result = {'gpu': {'auxAttributes': {'glRenderer': renderer}, 'featureStatus': {'webgl': webgl}}}
        elif method == 'Runtime.evaluate':
            described = {'text': '', 'textTruncated': False, 'elements': [], 'size': {'width': 1, 'height': 1}}
            result = {'result': {'value': described if 'describe(' in message['params']['expression'] else 'about:blank'}}
        elif method == 'Page.captureScreenshot':
            result = {'data': ''}
        deaf = lent and mode == 'deaf' and method == 'Target.getTargets'
        if deaf:
            os.close(3)
        os.write(4, json.dumps({'id': message['id'], 'result': result}).encode() + b'\\0')
        if deaf:
            time.sleep(2)
            sys.exit(1)
        if method == 'Browser.close':
            sys.exit(0)
`;

test("with the host's GPU lent, the driver starts Chromium on ANGLE's Vulkan and keeps it only if it renders on hardware; otherwise, and without one, today's flags",
  { skip: !python && "python3 is not installed" }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-gpu-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const driver = join(root, "pikibun-browser");
  await writeFile(driver, BROWSER_DRIVER);
  await chmod(driver, 0o700);
  const standIn = join(root, "chromium");
  await writeFile(standIn, STAND_IN_CHROMIUM);
  await chmod(standIn, 0o700);
  const temporary = join(root, "tmp");
  await mkdir(temporary);
  const gpuFlags = ["--enable-gpu", "--ignore-gpu-blocklist", "--use-gl=angle", "--use-angle=vulkan", "--enable-features=Vulkan", "--disable-vulkan-surface", "--enable-unsafe-webgpu"];
  let runs = 0;
  const call = async (mode: string, lent: boolean, seconds = 30) => {
    const starts = join(root, `starts-${runs++}`);
    const output = await new Promise<string>(resolve => {
      const child = spawn(python, ["-I", driver, "--chrome", standIn, "--time-limit", String(seconds), ...(lent ? ["--gpu"] : []), "{}"],
        { cwd: root, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, TMPDIR: temporary, STAND_IN_GPU: mode, STAND_IN_STARTS: starts } });
      let text = "";
      child.stdout.on("data", chunk => { text += chunk; });
      child.stderr.on("data", chunk => { text += chunk; });
      child.on("close", () => resolve(text));
    });
    const report = parseBrowserReport(output);
    assert.ok(report, output);
    assert.equal(report.error, undefined, output);
    return { report, starts: (await readFile(starts, "utf8")).trim().split("\n").map(line => JSON.parse(line) as string[]) };
  };

  const without = await call("hardware", false);
  assert.equal(without.starts.length, 1);
  const software = without.starts[0]!;
  assert.ok(software.includes("--disable-gpu") && software.includes("--headless=new") && software.at(-1) === "about:blank", software.join(" "));
  for (const flag of gpuFlags) assert.ok(!software.includes(flag), `${flag} without a lent GPU`);
  assert.equal(without.report.gpu, undefined, "nothing is said of a GPU the host doesn't lend");

  const lent = await call("hardware", true);
  assert.equal(lent.starts.length, 1);
  assert.ok(!lent.starts[0]!.includes("--disable-gpu"));
  assert.deepEqual(lent.starts[0]!.filter(flag => !gpuFlags.includes(flag)), software.filter(flag => flag !== "--disable-gpu"), "the other flags are as they were");
  assert.deepEqual(lent.starts[0]!.filter(flag => gpuFlags.includes(flag)), gpuFlags);
  assert.deepEqual(lent.report.gpu, { in_use: true, renderer: "ANGLE (Intel, Vulkan 1.3.255 (Intel(R) Xe Graphics (TGL GT2) (0x00009A49)), Intel open-source Mesa driver)" });

  const reasons: [string, RegExp, number?][] = [["none", /its GPU process did not start/], ["software", /it found no driver for the GPU, only ANGLE \(Mesa.*llvmpipe/],
    ["blocked", /WebGL was unavailable_software on ANGLE \(Intel/], ["exits", /the browser closed: vulkan: no device/], ["deaf", /it stopped taking commands \(Broken pipe\)/], ["silent", /Chromium did not answer within \d+ seconds of starting|it did not answer within 3 seconds/, 14]];
  for (const [mode, reason, seconds] of reasons) {
    const fallen = await call(mode, true, seconds);
    assert.equal(fallen.starts.length, 2, mode);
    assert.ok(fallen.starts[0]!.includes("--use-angle=vulkan"), mode);
    assert.deepEqual(fallen.starts[1], software, `${mode}: the second start is the one a host without a GPU gets`);
    assert.equal(fallen.report.gpu?.in_use, false, mode);
    assert.equal(fallen.report.gpu?.renderer, undefined, mode);
    assert.match(fallen.report.gpu?.note ?? "", reason, mode);
    assert.match(fallen.report.gpu?.note ?? "", /^Chromium could not render with the GPU the host lends \(.*\), so this call rendered in software, as on a host that lends none\./s, mode);
    assert.equal(fallen.report.url, "about:blank", mode);
  }
});

test("on the host, the driver keeps Chromium's own sandbox and the session's own profile, refuses a port another program has, and says when Chromium's sandbox can't start",
  { skip: (process.platform === "win32" && "Windows hosts run no browser") || (!python && "python3 is not installed") }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-on-host-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const driver = join(root, "pikibun-browser");
  await writeFile(driver, BROWSER_DRIVER);
  await chmod(driver, 0o700);
  const standIn = join(root, "chromium");
  await writeFile(standIn, STAND_IN_CHROMIUM);
  await chmod(standIn, 0o700);
  const home = join(root, "home");
  await mkdir(home);
  const state = join(root, "state");
  let runs = 0;
  const call = async (chrome: string, host: boolean, request: object = {}) => {
    const starts = join(root, `starts-${runs++}`);
    const output = await new Promise<string>(resolve => {
      const child = spawn(python, ["-I", driver, ...(host ? ["--host", state, "--desktop", join(root, "no-desktop")] : []), "--chrome", chrome, "--time-limit", "30", JSON.stringify(request)],
        { cwd: root, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, STAND_IN_GPU: "hardware", STAND_IN_STARTS: starts } });
      let text = "";
      child.stdout.on("data", chunk => { text += chunk; });
      child.stderr.on("data", chunk => { text += chunk; });
      child.on("close", () => resolve(text));
    });
    const report = parseBrowserReport(output);
    assert.ok(report, output);
    const started = await readFile(starts, "utf8").then(text => text.trim().split("\n").map(line => JSON.parse(line) as string[]), () => []);
    return { report, starts: started };
  };

  const sandboxed = await call(standIn, false);
  assert.ok(sandboxed.starts[0]!.includes("--no-sandbox"), "in the Linux sandbox, which is the boundary, Chromium's own sandbox is off");
  assert.ok(sandboxed.starts[0]!.includes(`--user-data-dir=${join(home, ".cache", "pikibun-browser", "profile")}`));
  const homeBefore = (await readdir(home, { recursive: true })).sort();
  const onHost = await call(standIn, true);
  assert.equal(onHost.report.error, undefined, JSON.stringify(onHost.report));
  assert.ok(!onHost.starts[0]!.includes("--no-sandbox"), onHost.starts[0]!.join(" "));
  assert.deepEqual(onHost.starts[0]!.filter(flag => !flag.startsWith("--user-data-dir=")), sandboxed.starts[0]!.filter(flag => flag !== "--no-sandbox" && !flag.startsWith("--user-data-dir=")),
    "the other flags are as they were");
  assert.ok(onHost.starts[0]!.includes(`--user-data-dir=${join(state, "pikibun-browser", "profile")}`), "the session's own profile, never one in the owner's home");
  assert.deepEqual((await readdir(home, { recursive: true })).sort(), homeBefore, "the run on the host left the home as it was");

  const taken = createServer(socket => socket.end());
  await new Promise<void>(resolve => taken.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => taken.close(() => resolve())));
  const port = (taken.address() as AddressInfo).port;
  const busy = await call(standIn, true, { serve: { program: "python3", args: ["-m", "http.server", String(port)], port }, url: `http://127.0.0.1:${port}/` });
  assert.match(busy.report.error ?? "", new RegExp(`^port ${port} already answers on this host before serve starts: another program listens there`));
  assert.deepEqual(busy.starts, [], "no Chromium started for a page another program serves");

  const refusing = join(root, "refusing");
  await writeFile(refusing, "#!/bin/sh\necho '[0101/000000.000000:FATAL:zygote_host_impl_linux.cc(127)] No usable sandbox! Update your kernel.' >&2\nexit 1\n");
  await chmod(refusing, 0o700);
  assert.match((await call(refusing, true)).report.error ?? "", /No usable sandbox!.*\(Chromium couldn't start its own sandbox, which confines the pages it opens on the host: on Ubuntu 23\.10/s);
  assert.doesNotMatch((await call(refusing, false)).report.error ?? "", /couldn't start its own sandbox/, "in the Linux sandbox there is no such advice");
});

const STAND_IN_PROXIED_CHROMIUM = `#!/usr/bin/env python3
import json
import os
import sys

with open(os.environ['STAND_IN_STARTS'], 'a') as starts:
    starts.write(json.dumps(sys.argv[1:]) + '\\n')
log = open(os.environ['STAND_IN_LOG'], 'a')

def emit(message):
    os.write(4, json.dumps(message).encode() + b'\\0')

buffer = b''
while True:
    chunk = os.read(3, 65536)
    if not chunk:
        break
    buffer += chunk
    while b'\\0' in buffer:
        raw, buffer = buffer.split(b'\\0', 1)
        message = json.loads(raw)
        log.write(json.dumps(message) + '\\n')
        log.flush()
        method = message['method']
        result = {}
        if method == 'Target.getTargets':
            result = {'targetInfos': [{'type': 'page', 'targetId': 'page'}]}
        elif method == 'Target.attachToTarget':
            result = {'sessionId': 'session'}
        elif method == 'Page.getFrameTree':
            result = {'frameTree': {'frame': {'id': 'frame'}}}
        elif method == 'Runtime.evaluate':
            described = {'text': '', 'textTruncated': False, 'elements': [], 'size': {'width': 1, 'height': 1}}
            result = {'result': {'value': described if 'describe(' in message['params']['expression'] else 'about:blank'}}
        elif method == 'Page.captureScreenshot':
            result = {'data': ''}
        emit({'id': message['id'], 'result': result})
        if method == 'Fetch.enable':
            emit({'method': 'Fetch.requestPaused', 'params': {'requestId': 'paused'}})
            emit({'method': 'Fetch.authRequired', 'params': {'requestId': 'proxied', 'authChallenge': {'source': 'Proxy'}}})
            emit({'method': 'Fetch.authRequired', 'params': {'requestId': 'proxied', 'authChallenge': {'source': 'Proxy'}}})
            emit({'method': 'Fetch.authRequired', 'params': {'requestId': 'site', 'authChallenge': {'source': 'Server'}}})
        if method == 'Browser.close':
            sys.exit(0)
`;

test("Chromium gets the proxy without its credentials, which answer the proxy's challenge over CDP, once a request; a site's own challenge is left to Chromium",
  { skip: !python && "python3 is not installed" }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-proxy-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const driver = join(root, "pikibun-browser");
  await writeFile(driver, BROWSER_DRIVER);
  await chmod(driver, 0o700);
  const standIn = join(root, "chromium");
  await writeFile(standIn, STAND_IN_PROXIED_CHROMIUM);
  await chmod(standIn, 0o700);
  let runs = 0;
  const call = async (proxy: string) => {
    const starts = join(root, `starts-${runs}`);
    const log = join(root, `log-${runs++}`);
    const output = await new Promise<string>(resolve => {
      const child = spawn(python, ["-I", driver, "--chrome", standIn, "--time-limit", "30", JSON.stringify({ url: "about:blank" })],
        { cwd: root, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, HTTPS_PROXY: proxy, STAND_IN_STARTS: starts, STAND_IN_LOG: log } });
      let text = "";
      child.stdout.on("data", chunk => { text += chunk; });
      child.stderr.on("data", chunk => { text += chunk; });
      child.on("close", () => resolve(text));
    });
    const report = parseBrowserReport(output);
    assert.ok(report, output);
    assert.equal(report.error, undefined, output);
    const flags = JSON.parse((await readFile(starts, "utf8")).trim()) as string[];
    const sent = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line) as { method: string; params: Record<string, unknown>; sessionId?: string });
    return { flags, sent };
  };

  const credentialed = await call("http://pikibun:p%40ss%3Aword@127.0.0.1:41234");
  assert.deepEqual(credentialed.flags.filter(flag => flag.startsWith("--proxy-server")), ["--proxy-server=http://127.0.0.1:41234"]);
  assert.ok(!credentialed.flags.some(flag => flag.includes("pikibun:") || flag.includes("p%40ss") || flag.includes("p@ss")), "no credentials on Chromium's command line");
  const fetchCalls = credentialed.sent.filter(message => message.method.startsWith("Fetch."));
  assert.ok(fetchCalls.every(message => message.sessionId === undefined), "at the browser target, for every page, frame and worker");
  assert.deepEqual(fetchCalls.map(message => [message.method, message.params]), [
    ["Fetch.enable", { handleAuthRequests: true, patterns: [{ urlPattern: "*" }] }],
    ["Fetch.continueRequest", { requestId: "paused" }],
    ["Fetch.continueWithAuth", { requestId: "proxied", authChallengeResponse: { response: "ProvideCredentials", username: "pikibun", password: "p@ss:word" } }],
    ["Fetch.continueWithAuth", { requestId: "proxied", authChallengeResponse: { response: "CancelAuth" } }],
    ["Fetch.continueWithAuth", { requestId: "site", authChallengeResponse: { response: "Default" } }],
  ]);

  const bare = await call("http://127.0.0.1:41234");
  assert.deepEqual(bare.flags.filter(flag => flag.startsWith("--proxy-server")), ["--proxy-server=http://127.0.0.1:41234"]);
  assert.deepEqual(bare.sent.filter(message => message.method.startsWith("Fetch.")), [], "a proxy without credentials needs no interception");
});

test("a desktop the browser serves gets a secret made for this call, which Chromium holds as a cookie of the desktop's loopback address before it opens the page",
  { skip: !python && "python3 is not installed" }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-desktop-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const driver = join(root, "pikibun-browser");
  await writeFile(driver, BROWSER_DRIVER);
  await chmod(driver, 0o700);
  const standIn = join(root, "chromium");
  await writeFile(standIn, STAND_IN_PROXIED_CHROMIUM);
  await chmod(standIn, 0o700);
  const desktop = join(root, "fake-desktop");
  await writeFile(desktop, `import os, sys, http.server
port = int(sys.argv[sys.argv.index('--port') + 1])
with open(os.environ['FAKE_DESKTOP_LOG'], 'w') as log:
    log.write(os.environ.get('PIKIBUN_DESKTOP_SECRET', ''))
http.server.HTTPServer(('127.0.0.1', port), http.server.BaseHTTPRequestHandler).serve_forever()
`);
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const seen = join(root, "secret.txt");
  const log = join(root, "log");
  const request = { serve: { program: "python3", args: ["gui.py"], port, desktop: { width: 1280, height: 800 } }, url: `http://localhost:${port}/` };
  const output = await new Promise<string>(resolve => {
    const child = spawn(python, ["-I", driver, "--desktop", desktop, "--chrome", standIn, "--time-limit", "30", JSON.stringify(request)],
      { cwd: root, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, STAND_IN_STARTS: join(root, "starts"), STAND_IN_LOG: log, FAKE_DESKTOP_LOG: seen,
        PIKIBUN_DESKTOP_SECRET: "the-browser-own-environment-secret" } });
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; });
    child.stderr.on("data", chunk => { text += chunk; });
    child.on("close", () => resolve(text));
  });
  const report = parseBrowserReport(output);
  assert.ok(report, output);
  assert.equal(report.error, undefined, output);
  const secret = await readFile(seen, "utf8");
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/, "256 random bits made at this start, never one the driver inherited");
  const sent = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line) as { method: string; params: Record<string, unknown>; sessionId?: string });
  const cookies = sent.filter(message => message.method === "Network.setCookie");
  assert.deepEqual(cookies.map(message => message.params), ["localhost", "127.0.0.1"].map(host => ({ name: "pikibun_desktop", value: secret, url: `http://${host}:${port}/`, path: "/",
    httpOnly: true, sameSite: "Strict" })), "cookies of the desktop's own address, which no other site is sent");
  assert.ok(cookies.every(message => message.sessionId === "session"));
  const navigated = sent.findIndex(message => message.method === "Page.navigate");
  assert.ok(navigated > sent.indexOf(cookies.at(-1)!), "before the page opens");
  assert.deepEqual(sent[navigated]!.params, { url: `http://localhost:${port}/` }, "the address the agent gave, with no secret in it");
  assert.ok(!output.includes(secret), "and the report never shows it");
});

test("a served app's process that ignores SIGTERM is killed once its group outlives the grace, even after the app's own process has gone",
  { skip: (process.platform !== "linux" && "it reads /proc") || (!python && "python3 is not installed"), timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-stubborn-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const driver = join(root, "pikibun-browser");
  await writeFile(driver, BROWSER_DRIVER);
  await chmod(driver, 0o700);
  const standIn = join(root, "chromium");
  await writeFile(standIn, STAND_IN_CHROMIUM);
  await chmod(standIn, 0o700);
  const marker = `stubborn-${process.pid}-${Date.now()}`;
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const app = "import http.server, subprocess, sys\n"
    + "subprocess.Popen([sys.executable, '-c', 'import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(120)', sys.argv[2]])\n"
    + "http.server.HTTPServer(('127.0.0.1', int(sys.argv[1])), http.server.SimpleHTTPRequestHandler).serve_forever()\n";
  const request = { serve: { program: "python3", args: ["-c", app, String(port), marker], port }, url: "about:blank" };
  const stubborn = async () => {
    for (const pid of await readdir("/proc").catch(() => [] as string[])) {
      if (/^\d+$/.test(pid) && (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).split("\0").includes(marker)) {
        const state = (await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "")).split(") ")[1]?.[0];
        if (state && state !== "Z") return pid;
      }
    }
    return undefined;
  };
  t.after(async () => { const pid = await stubborn(); if (pid) process.kill(Number(pid), "SIGKILL"); });
  const output = await new Promise<string>(resolve => {
    const child = spawn(python, ["-I", driver, "--chrome", standIn, "--time-limit", "30", JSON.stringify(request)],
      { cwd: root, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, STAND_IN_GPU: "hardware", STAND_IN_STARTS: join(root, "starts") } });
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; });
    child.on("close", () => resolve(text));
  });
  assert.equal(parseBrowserReport(output)?.error, undefined, output);
  let left = await stubborn();
  for (let attempt = 0; attempt < 50 && left; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    left = await stubborn();
  }
  assert.equal(left, undefined, "the process that ignored SIGTERM didn't outlive the call");
});

test("in the Linux sandbox, the driver runs the host's Chromium, given read-only, with the session's own files", { skip: linuxSandboxMissing() ?? ((!chromium && "no Chromium on this host (PIKIBUN_TEST_BROWSER names one)") || undefined) }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-sandbox-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sandbox = new Sandbox(binding("browser-sandbox"), join(root, "session"), undefined, { browser: chromium! });
  t.after(() => sandbox.close());
  await sandbox.initialize();
  const authorize = async () => {};
  const run = (command: string) => sandbox.execute({ kind: "bash", command }, false, authorize, { allowTestShell: true });
  await sandbox.writeFile("site/index.html", `<!doctype html><title>Sandboxed app</title><h2>Greet</h2>
<form onsubmit="event.preventDefault(); document.getElementById('out').textContent = 'Hi ' + document.getElementById('name').value">
<input id="name"><button type="submit">Greet</button></form><p id="out"></p>`, authorize);
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const request = browserRequest({ serve: { program: "python3", args: ["-m", "http.server", String(port), "--bind", "127.0.0.1"], port, directory: "site" }, url: `http://127.0.0.1:${port}/`,
    actions: [{ action: "type", selector: "#name", text: "Ada" }, { action: "click", selector: "text=Greet" }, { action: "evaluate", expression: "document.getElementById('out').textContent" }] });
  const output = await run(browserShellCommand(request, sandbox.browser!, { seconds: 30, nodeBin: sandbox.nodeBin }));
  const report = parseBrowserReport(output.trim());
  assert.ok(report && !report.error, output.slice(0, 4000));
  assert.equal(report.title, "Sandboxed app");
  assert.equal(report.actions?.[2]?.value, "Hi Ada");
  const screenshot = await sandbox.readContent(report.screenshot!, authorize);
  assert.ok("image" in screenshot && screenshot.mimeType === "image/png");
  await assert.rejects(run(`touch ${SANDBOX_BROWSER_DRIVER}`));
  assert.equal((await run("printf '%s|%s' \"$CHROME_BIN\" \"$PUPPETEER_EXECUTABLE_PATH\"")).trim(), `${sandbox.browser!.chromium}|${sandbox.browser!.chromium}`,
    "scripts that start a browser themselves find the same one");
  if (sandbox.browser!.chromium.startsWith(`${SANDBOX_BROWSER_DIRECTORY}/`)) {
    await assert.rejects(run(`touch ${SANDBOX_BROWSER_DIRECTORY}/written`));
    assert.match(await run(`ls ${SANDBOX_BROWSER_DIRECTORY}`), /icudtl\.dat|\.pak/);
    await assert.rejects(run(`ls ${chromium!.directory}`), "the host's own path to it isn't there");
  }
});

test("a stopped browser call leaves nothing running: the sandbox ends Chromium and the served app with the command", { skip: linuxSandboxMissing() ?? ((!chromium && "no Chromium on this host (PIKIBUN_TEST_BROWSER names one)") || undefined) }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-stop-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sandbox = new Sandbox(binding("browser-stop"), join(root, "session"), undefined, { browser: chromium! });
  t.after(() => sandbox.close());
  await sandbox.initialize();
  const authorize = async () => {};
  await sandbox.writeFile("site/index.html", "<!doctype html><title>Long</title>", authorize);
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const request = browserRequest({ serve: { program: "python3", args: ["-m", "http.server", String(port), "--bind", "127.0.0.1"], port, directory: "site" },
    url: `http://127.0.0.1:${port}/`, actions: [{ action: "wait", ms: 60_000 }] });
  const ours = async () => {
    const found: string[] = [];
    for (const pid of await readdir("/proc").catch(() => [] as string[])) {
      if (!/^\d+$/.test(pid)) continue;
      const command = (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).split("\0").join(" ");
      if ([`http.server ${port}`, `127.0.0.1:${port}`, `${sandbox.home}/`].some(marker => command.includes(marker))) found.push(`${pid}: ${command.slice(0, 200)}`);
    }
    return found;
  };
  const controller = new AbortController();
  const running = sandbox.execute({ kind: "program", tool: "browser", command: browserShellCommand(request, sandbox.browser!, { seconds: 120 }) }, false, authorize,
    { allowTestShell: true, signal: controller.signal });
  for (let attempt = 0; attempt < 200 && !(await ours()).some(line => line.includes(`http.server ${port}`)); attempt++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok((await ours()).length, "the call started");
  controller.abort();
  await assert.rejects(running, /Command stopped/);
  let left = await ours();
  for (let attempt = 0; attempt < 50 && left.length; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    left = await ours();
  }
  assert.deepEqual(left, [], "nothing of the call outlives it");
});

test("on the host, a browser call drives the host's Chromium with its own sandbox, and one stopped leaves neither Chromium nor the served app running",
  { skip: (process.platform !== "linux" && "it reads /proc") || (!chromium && "no Chromium on this host (PIKIBUN_TEST_BROWSER names one)") || (!python && "python3 is not installed") || undefined, timeout: 120_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pikibun-browser-host-stop-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const host = new HostWorkspace(binding("browser-host-stop"), join(root, "session"), { browser: () => chromium! });
  t.after(() => host.close());
  await host.initialize();
  const authorize = async () => {};
  await host.writeFile("site/index.html", "<!doctype html><title>On the host</title><h1>Host</h1>", authorize);
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const serve = { program: "python3", args: ["-m", "http.server", String(port), "--bind", "127.0.0.1"], port, directory: "site" };
  const output = await host.execute({ kind: "program", tool: "browser", command: browserShellCommand(browserRequest({ serve, url: `http://127.0.0.1:${port}/` }), host.browser!, { seconds: 60 }) },
    false, authorize);
  const report = parseBrowserReport(output.trim());
  assert.ok(report && !report.error, output.slice(0, 4000));
  assert.equal(report.title, "On the host");
  assert.ok("image" in await host.readContent(report.screenshot!, authorize));

  const state = host.browser!.host!.state;
  const ours = async () => {
    const found: string[] = [];
    for (const pid of await readdir("/proc").catch(() => [] as string[])) {
      if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
      const command = (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).split("\0").join(" ");
      if ([`http.server ${port}`, state, "groups = set()"].some(marker => command.includes(marker))) found.push(`${pid}: ${command.slice(0, 200)}`);
    }
    return found;
  };
  const controller = new AbortController();
  const running = host.execute({ kind: "program", tool: "browser", command: browserShellCommand(browserRequest({ serve, url: `http://127.0.0.1:${port}/`,
    actions: [{ action: "wait", ms: 60_000 }] }), host.browser!, { seconds: 120 }) }, false, authorize, { signal: controller.signal });
  for (let attempt = 0; attempt < 200 && !(await ours()).some(line => line.includes("--user-data-dir")); attempt++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok((await ours()).some(line => line.includes(`http.server ${port}`)), "the call started");
  controller.abort();
  await assert.rejects(running, /Command stopped/);
  let left = await ours();
  for (let attempt = 0; attempt < 100 && left.length; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    left = await ours();
  }
  assert.deepEqual(left, [], "nothing of the call outlives it");
});
