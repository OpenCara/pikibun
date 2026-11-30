import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export function findChrome(given?: string): string {
  if (given) return given;
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"];
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    for (const name of names) if (directory && existsSync(join(directory, name))) return join(directory, name);
  }
  const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (existsSync(mac)) return mac;
  throw new Error("No Chrome or Chromium found: install one, name it with --chrome, or set CHROME_BIN");
}

interface Waiter {
  resolve(value: Record<string, unknown>): void;
  reject(error: Error): void;
}

export class Page {
  #next = 1;
  readonly #pending = new Map<number, Waiter>();
  readonly problems: string[] = [];

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data)) as { id?: number; error?: { message: string; code: number }; result?: Record<string, unknown>; method?: string; params?: Record<string, any> };
      if (message.id) {
        const waiter = this.#pending.get(message.id);
        this.#pending.delete(message.id);
        if (message.error) waiter?.reject(new Error(`${message.error.message} (${message.error.code})`));
        else waiter?.resolve(message.result ?? {});
        return;
      }
      const { method, params } = message;
      if (method === "Runtime.exceptionThrown") this.problems.push(`page error: ${params?.exceptionDetails.exception?.description ?? params?.exceptionDetails.text}`);
      else if (method === "Runtime.consoleAPICalled" && params?.type === "error") this.problems.push(`console error: ${(params.args as { value?: unknown; description?: string }[]).map(item => item.value ?? item.description).join(" ")}`);
      else if (method === "Log.entryAdded" && params?.entry.level === "error") this.problems.push(`${params.entry.source}: ${params.entry.text} ${params.entry.url ?? ""}`.trim());
    });
  }

  static async open(address: string): Promise<Page> {
    const socket = new WebSocket(address);
    await new Promise((resolve, reject) => { socket.addEventListener("open", resolve); socket.addEventListener("error", reject); });
    const page = new Page(socket);
    await Promise.all(["Page.enable", "Runtime.enable", "Log.enable"].map(method => page.send(method)));
    return page;
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const id = this.#next++;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.#pending.set(id, { resolve, reject }));
  }

  async evaluate<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value as T;
  }

  async goto(address: string): Promise<void> {
    this.problems.length = 0;
    await this.send("Page.navigate", { url: address });
  }

  async finished<T>(read: string, milliseconds: number, what: string): Promise<T> {
    const deadline = Date.now() + milliseconds;
    for (;;) {
      const title = await this.evaluate<string>("document.title").catch(() => "");
      if (title === "done" || title === "failed") return this.evaluate<T>(read);
      if (Date.now() > deadline) {
        const said = await this.evaluate<string>("document.body?.innerText ?? ''").catch(() => "");
        throw new Error(`${what} didn't finish in ${Math.round(milliseconds / 1000)}s. The page says:\n${said.slice(0, 4000)}\n${this.problems.join("\n")}`);
      }
      await delay(200);
    }
  }

  close(): void {
    this.socket.close();
  }
}

export async function launchChrome(profile: string, options: { chrome?: string; flags?: readonly string[] } = {}): Promise<{ version: string; page: Page; close(): Promise<void> }> {
  const chrome: ChildProcess = spawn(findChrome(options.chrome), [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-dev-shm-usage",
    "--window-size=1280,800", ...(process.env.CI ? ["--no-sandbox"] : []), ...(options.flags ?? []), "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const browserSocket = await new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error(`Chrome did not start:\n${output}`)), 30_000);
    chrome.once("error", reject);
    chrome.once("exit", code => reject(new Error(`Chrome exited with ${code}:\n${output}`)));
    chrome.stderr!.on("data", chunk => {
      output += chunk;
      const found = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (found) { clearTimeout(timer); resolve(found[1]!); }
    });
  });
  const debugging = `http://${new URL(browserSocket).host}`;
  const version = ((await (await fetch(`${debugging}/json/version`)).json()) as { Browser: string }).Browser;
  const targets = await (await fetch(`${debugging}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const target = targets.find(item => item.type === "page");
  if (!target) throw new Error("Chrome opened no page");
  const page = await Page.open(target.webSocketDebuggerUrl);
  return {
    version, page,
    close: async () => {
      page.close();
      if (chrome.exitCode !== null || chrome.signalCode !== null) return;
      const exited = new Promise(done => chrome.once("exit", done));
      chrome.kill();
      await Promise.race([exited, delay(5000)]);
      if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill("SIGKILL");
    },
  };
}
