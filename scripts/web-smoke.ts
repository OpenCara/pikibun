import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { startStand } from "../tests/helpers/mesh-web-stand.ts";
import { buildWeb } from "./nsh.mjs";

const TIMEOUT_MS = 20_000;

function findChrome(): string {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    for (const name of names) if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (existsSync(mac)) return mac;
  throw new Error("No Chrome or Chromium found: install one, or set CHROME_BIN.");
}

class Page {
  private next = 1;
  private readonly pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private readonly listeners = new Map<string, ((params: any) => void)[]>();
  readonly problems: string[] = [];

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const waiter = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) waiter?.reject(new Error(`${message.error.message} (${message.error.code})`));
        else waiter?.resolve(message.result);
        return;
      }
      const { method, params } = message;
      for (const listener of this.listeners.get(method) ?? []) listener(params);
      if (method === "Runtime.exceptionThrown") {
        this.problems.push(`page error: ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`);
      } else if (method === "Runtime.consoleAPICalled" && params.type === "error") {
        this.problems.push(`console error: ${params.args.map((arg: any) => arg.value ?? arg.description).join(" ")}`);
      } else if (method === "Log.entryAdded" && params.entry.level === "error") {
        const { text, url } = params.entry;
        this.problems.push(`${params.entry.source}: ${text} ${url ?? ""}`.trim());
      }
    });
  }

  static async open(socketUrl: string): Promise<Page> {
    const socket = new WebSocket(socketUrl);
    await new Promise((resolve, reject) => { socket.addEventListener("open", resolve); socket.addEventListener("error", reject); });
    const page = new Page(socket);
    await Promise.all(["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"].map(method => page.send(method)));
    return page;
  }

  on(method: string, listener: (params: any) => void) {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), listener]);
  }

  async type(label: string, text: string) {
    const typed = () => this.evaluate<boolean>(`[...document.querySelectorAll("textarea, input")].some(field => field.getAttribute("aria-label") === ${JSON.stringify(label)} && field.value === ${JSON.stringify(text)})`);
    for (let attempt = 1; ; attempt++) {
      await this.click(label);
      await this.send("Input.insertText", { text });
      await new Promise(done => setTimeout(done, 500));
      if (await typed().catch(() => false)) return;
      if (attempt >= 4) throw new Error(`"${label}" never took what was typed. The page says:\n${await this.text().catch(() => "")}`);
      await this.evaluate(`(() => { for (const field of document.querySelectorAll("textarea, input")) if (field.getAttribute("aria-label") === ${JSON.stringify(label)} && field.value) { field.focus(); field.select(); } })()`).catch(() => undefined);
      await this.send("Input.insertText", { text: "" });
      await new Promise(done => setTimeout(done, 1000));
    }
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.next++;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  async evaluate<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value as T;
  }

  text(): Promise<string> {
    return this.evaluate<string>("document.body.innerText");
  }

  async goto(url: string) {
    await this.send("Page.navigate", { url });
  }

  async clickUntil(label: string, wanted: string, options: { scroll?: boolean } = {}) {
    for (let attempt = 1; ; attempt++) {
      await this.click(label, options);
      try {
        await this.waitForText(wanted, attempt < 4 ? 3_000 : TIMEOUT_MS);
        return;
      } catch (error) {
        if (attempt >= 4) throw error;
      }
    }
  }

  async waitForText(wanted: string, timeout = TIMEOUT_MS) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if ((await this.text().catch(() => "")).replace(/\s+/g, " ").includes(wanted)) return;
      await new Promise(done => setTimeout(done, 200));
    }
    throw new Error(`"${wanted}" never showed. The page says:\n${await this.text().catch(() => "")}\n${this.problems.join("\n")}`);
  }

  async click(label: string, options: { scroll?: boolean } = {}) {
    const deadline = Date.now() + TIMEOUT_MS;
    let point = await this.onScreen(label);
    while (!point && Date.now() < deadline) {
      if (options.scroll) await this.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 640, y: 400, deltaX: 0, deltaY: 400 });
      await new Promise(done => setTimeout(done, 200));
      point = await this.onScreen(label);
    }
    if (!point) throw new Error(`Nothing on screen to click says "${label}". The page says:\n${await this.text()}\n${this.problems.join("\n")}`);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    for (const type of ["mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", { type, ...point, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
    }
  }

  async dropFiles(label: string, files: string[]) {
    const point = await this.onScreen(label);
    if (!point) throw new Error(`Nothing on screen to drop on says "${label}". The page says:\n${await this.text()}`);
    const data = { items: [], files, dragOperationsMask: 1 };
    for (const type of ["dragEnter", "dragOver", "drop"]) await this.send("Input.dispatchDragEvent", { type, ...point, data });
  }

  private onScreen(label: string) {
    return this.evaluate<{ x: number; y: number } | null>(`(() => {
      const label = ${JSON.stringify(label)};
      const says = element => element.getAttribute("aria-label") === label
        || element.textContent.replace(/[^\\p{L}\\p{N}?' ]/gu, "").trim() === label;
      const points = [...document.querySelectorAll("#app *, #root *")].filter(says).map(element => {
        const rect = element.getBoundingClientRect();
        const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        const hit = rect.width > 0 && document.elementFromPoint(point.x, point.y);
        return hit && (element.contains(hit) || hit.contains(element)) ? point : null;
      }).filter(Boolean);
      return points.at(-1) ?? null;
    })()`);
  }

  close() {
    this.socket.close();
  }
}

async function launchChrome(profile: string): Promise<{ chrome: ChildProcess; page: Page }> {
  const chrome = spawn(findChrome(), [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-gpu", "--disable-dev-shm-usage", "--no-proxy-server", "--window-size=1280,800", ...(process.env.CI ? ["--no-sandbox"] : []), "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const browserSocket = await new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error(`Chrome did not start:\n${output}`)), TIMEOUT_MS);
    chrome.once("error", reject);
    chrome.once("exit", code => reject(new Error(`Chrome exited with ${code}:\n${output}`)));
    chrome.stderr!.on("data", chunk => {
      output += chunk;
      const found = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (found) { clearTimeout(timer); resolve(found[1]!); }
    });
  });
  const targets = await (await fetch(`http://${new URL(browserSocket).host}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const target = targets.find(item => item.type === "page");
  if (!target) throw new Error("Chrome opened no page.");
  return { chrome, page: await Page.open(target.webSocketDebuggerUrl) };
}

const work = resolve(await mkdtemp(join(tmpdir(), "pikibun-web-smoke-")));
const cleanups: (() => unknown)[] = [];
let failed = false;
try {
  console.log("Building the client for the web…");
  await buildWeb(join(work, "web"));
  const stand = await startStand({ site: join(work, "web"), policy: true });
  cleanups.push(() => stand.close());
  const { origin } = stand;
  const asked = async <T>(path: string): Promise<T> => await (await fetch(`${origin}${path}`)).json() as T;
  interface StandState { devices: { kind: string; name: string }[]; hosted: { title: string }[] }

  const { chrome, page } = await launchChrome(join(work, "chrome"));
  cleanups.unshift(async () => {
    page.close();
    if (chrome.exitCode !== null || chrome.signalCode !== null) return;
    const exited = new Promise(done => chrome.once("exit", done));
    chrome.kill();
    await Promise.race([exited, new Promise(done => setTimeout(done, 5000))]);
    if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill("SIGKILL");
  });

  await page.goto(`${origin}/`);
  await page.waitForText("Whose device is this?");
  await page.waitForText("A browser is enrolled for seven days.");
  console.log("✓ a page that is nobody's device asks for a code, and asks no Pikibun server anything");

  const { code } = await asked<{ code: string }>("/stand/enrol");
  await page.goto(`${origin}/#/enrol/${encodeURIComponent(code)}`);
  await page.waitForText("Enrol this device?");
  await page.click("Enrol this device");
  await page.waitForText("Host details", 60_000);
  const enrolled = await asked<StandState>("/stand/state");
  if (!enrolled.devices.some(device => device.kind === "browser")) throw new Error(`The host's log lists no browser after the page was enrolled: ${JSON.stringify(enrolled.devices)}`);
  await page.waitForText("Analytical Engine");
  console.log("✓ a link with a code enrols the page as a browser of its person, through iroh in WebAssembly and a relay, and their workspace shows");

  const waitForAddress = async (wanted: string) => {
    const deadline = Date.now() + TIMEOUT_MS;
    let hash = "";
    while (Date.now() < deadline) {
      hash = await page.evaluate<string>("location.hash");
      if (hash === wanted) return;
      await new Promise(done => setTimeout(done, 100));
    }
    throw new Error(`The address is ${hash}, not ${wanted}.`);
  };
  await page.clickUntil("Machines", "Your machines");
  await waitForAddress("#/machines");
  await page.clickUntil("Defaults", "Command time limit");
  await waitForAddress("#/machines/defaults");
  await page.clickUntil("Work", "Host details");
  await waitForAddress("#/");
  await page.evaluate("location.hash = '#/settings/appearance'");
  await page.waitForText("System follows");
  await waitForAddress("#/you/preferences");
  await page.clickUntil("Work", "Host details");
  await waitForAddress("#/");
  await new Promise(done => setTimeout(done, 1000));
  if ((await page.text()).includes("System follows") || await page.evaluate<string>("location.hash") !== "#/") {
    throw new Error("Work, from the person's own pages, came back to them.");
  }
  console.log("✓ the places opened in the app follow the address, an old address of the settings opens the page that has them, and Work leaves them");

  await page.evaluate("location.hash = '#/s/smoke-first'");
  await waitForAddress("#/s/smoke-first");
  await page.evaluate("location.hash = '#/s/smoke-second'");
  await waitForAddress("#/s/smoke-second");
  await page.evaluate("history.back()");
  await waitForAddress("#/s/smoke-first");
  await new Promise(done => setTimeout(done, 1000));
  if (await page.evaluate<string>("location.hash") !== "#/s/smoke-first") throw new Error("Back from a typed session address didn't stay on the one before.");
  console.log("✓ Back goes to the session address typed before");
  await page.evaluate("location.hash = '#/'");
  await page.waitForText("Host details");
  await waitForAddress("#/");
  console.log("✓ the home's address, from a session's, shows the home");

  await page.goto(`${origin}/#/settings/profile/devices`);
  await page.waitForText("Devices");
  await page.waitForText("Stand host");
  console.log("✓ an address opens the person's devices, listed from their log");
  await page.evaluate("location.hash = '#/'");
  await page.waitForText("Host details");

  await page.goto(`${origin}/#/`);
  await page.evaluate("location.reload()");
  await page.waitForText("Host details", 60_000);
  console.log("✓ the page opened again is still the same device: it kept its key and its logs");
  const said = "TEST_IDENTITY from the smoke test";
  await page.waitForText("Deterministic test provider", 60_000);
  await new Promise(done => setTimeout(done, 1000));
  await page.type("Describe a task, or start without one", said);
  await new Promise(done => setTimeout(done, 500));
  await page.clickUntil("Start session", "Session started");
  await waitForAddress("#/");
  await page.clickUntil("Open session", "Live");
  await page.waitForText(said, 60_000);
  await page.waitForText("This is not an LLM.", 60_000);
  const hosted = await asked<StandState>("/stand/state");
  if (hosted.hosted.length !== 1) throw new Error(`The host keeps ${hosted.hosted.length} sessions after the page started one`);
  console.log("✓ a session started from the page runs on the host, and its model's answer arrives by the host's watch");

  const keptInBrowser = () => page.evaluate<string[]>(`new Promise((resolve, reject) => {
    const opening = indexedDB.open("pikibun-kept-sessions", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore("views");
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const database = opening.result;
      const reading = database.transaction("views").objectStore("views").getAll();
      reading.onsuccess = () => { database.close(); resolve(reading.result.filter(text => typeof text === "string")); };
      reading.onerror = () => { database.close(); reject(reading.error); };
    };
  })`);
  for (const until = Date.now() + TIMEOUT_MS; !(await keptInBrowser()).some(text => text.includes(said));) {
    if (Date.now() > until) throw new Error("The page kept no copy of the session it showed in the browser's IndexedDB.");
    await new Promise(done => setTimeout(done, 1000));
  }
  console.log("✓ the page keeps the session it showed in the browser's IndexedDB, past the app's 5 MB of storage");

  await page.evaluate("location.hash = '#/'");
  await page.waitForText("Host details");
  const file = join(work, "notes.txt");
  const image = join(work, "pixel.png");
  await writeFile(file, "hello from the smoke test\n");
  await writeFile(image, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64"));
  let picking = file;
  await page.send("Page.setInterceptFileChooserDialog", { enabled: true });
  page.on("Page.fileChooserOpened", ({ backendNodeId }) => void page.send("DOM.setFileInputFiles", { files: [picking], backendNodeId }));
  await new Promise(done => setTimeout(done, 1000));
  await page.clickUntil("Attach files", "notes.txt");
  picking = image;
  const pictured = () => page.evaluate<boolean>(`Boolean(document.querySelector('[aria-label="Remove image 1"]'))`);
  for (let attempt = 1; !await pictured(); attempt++) {
    if (attempt > 4) throw new Error(`The picked image never showed. The page says:\n${await page.text()}`);
    await page.click("Attach files");
    for (const until = Date.now() + (attempt < 4 ? 3_000 : TIMEOUT_MS); Date.now() < until && !await pictured();) await new Promise(done => setTimeout(done, 200));
  }
  console.log("✓ a file and an image picked in the browser's own chooser are attached to the first message");

  const dropped = join(work, "dropped-notes.md");
  await writeFile(dropped, "# dropped from the smoke test\n");
  await page.dropFiles("Attach files", [dropped]);
  await page.waitForText("dropped-notes.md");
  console.log("✓ a file dragged in from the system and dropped on the chat box is attached too");

  const worker = await page.evaluate<{ status: number; type: string; text: string }>(
    "fetch('/sw.js').then(async response => ({ status: response.status, type: response.headers.get('content-type') ?? '', text: await response.text() }))");
  if (worker.status !== 200 || !worker.type.includes("javascript") || !worker.text.includes("pikibun-open")) {
    throw new Error(`The service worker isn't served: ${worker.status} ${worker.type}`);
  }
  console.log("✓ the service worker is served beside the page");

  if (page.problems.length) throw new Error(`The page reported problems:\n${page.problems.join("\n")}`);
  console.log("✓ no page errors, policy violations or console errors");
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : error);
} finally {
  for (const cleanup of cleanups) await cleanup();
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(error => console.warn(`Could not remove ${work}: ${error}`));
}
process.exit(failed ? 1 : 0);
