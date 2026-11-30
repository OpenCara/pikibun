import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { BiStream, Connection, Endpoint } from "@number0/iroh";
import { HostMesh } from "../../../apps/runner/src/mesh/host.js";
import { irohTransport, loadIroh } from "../../../apps/runner/src/mesh/iroh.js";
import { RunnerRuntime } from "../../../apps/runner/src/mesh/runtime.js";
import { runnerModels } from "../../../apps/runner/src/provider.js";
import { base64url, fromBase64url } from "../../shared/src/identity.js";
import { encodeMeshAddress, MESH_ALPN, type MeshAddress, type MeshModel } from "../../shared/src/mesh.js";
import { MeshEndpoint } from "../../shared/src/mesh-endpoint.js";
import { verifyOperation } from "../../shared/src/mesh-log.js";
import { verifyConnectionProof, type ConnectionChallenge, type ConnectionProof } from "../../shared/src/mesh-proof.js";
import { userLog } from "../../shared/src/user-log.js";
import { pkgDirectory } from "../build.mjs";
import { launchChrome, type Page } from "./chrome.js";
import { startSite } from "./site.js";

const ALPN = Array.from(new TextEncoder().encode(MESH_ALPN));
const PIECE = 64 * 1024;
const fauxModel: MeshModel = { provider: "faux", modelId: "faux-1", name: "Deterministic test provider" };

const { values } = parseArgs({
  options: {
    relay: { type: "string", default: "default" }, chrome: { type: "string" }, json: { type: "string" }, keep: { type: "boolean", default: false }, port: { type: "string" },
    "bench-bytes": { type: "string" }, "skip-rules": { type: "boolean", default: false }, "system-proxy": { type: "boolean", default: false }, help: { type: "boolean", default: false },
  },
});

if (values.help) {
  console.log([
    "Proves, in a real browser, that a page is a peer of Pikibun's mesh, through the client the app is to use: node --import tsx packages/mesh-wasm/proof/run.ts [options]",
    "  --relay default|local|URL[,URL]   iroh's public relays (default), iroh's relay started on this computer (IROH_RELAY names its binary), or relays of your own",
    "  --chrome PATH                     the Chrome or Chromium to drive (CHROME_BIN, or the one on PATH)",
    "  --json FILE                       write the whole report there",
    "  --keep [--port N]                 start the host and serve the page, for a browser you open yourself, until stopped",
    "  --bench-bytes N                   how much to move each way for the speed (1 MiB through public relays, 8 MiB otherwise)",
    "  --skip-rules                      leave out the logs' tests",
    "  --system-proxy                    let the browser use the proxy this computer is set to (it uses none otherwise)",
  ].join("\n"));
  process.exit(0);
}

const cleanups: (() => unknown)[] = [];
const said = (error: unknown) => error instanceof Error ? error.message : String(error);

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  await new Promise(done => server.close(done));
  return port;
}

async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, what: string, milliseconds = 30_000): Promise<T> {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await delay(100);
  }
}

function within<T>(work: Promise<T>, milliseconds: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} took longer than ${Math.round(milliseconds / 1000)}s`)), milliseconds);
    work.then(value => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}

async function localRelay(work: string): Promise<string> {
  const port = await freePort();
  const config = join(work, "relay.toml");
  await writeFile(config, `http_bind_addr = "127.0.0.1:${port}"\nenable_metrics = false\nenable_quic_addr_discovery = false\n`);
  const relay: ChildProcess = spawn(process.env.IROH_RELAY || "iroh-relay", ["--dev", "--config-path", config], { stdio: ["ignore", "ignore", "pipe"] });
  let output = "";
  relay.stderr!.on("data", chunk => { output = `${output}${chunk}`.slice(-4000); });
  const failed = new Promise<never>((_resolve, reject) => {
    relay.once("error", error => reject(new Error(`iroh's relay couldn't be started (${error.message}): cargo install iroh-relay --version 1.5.0 --features server --locked, or name its binary in IROH_RELAY`)));
    relay.once("exit", code => reject(new Error(`iroh's relay ended (${code}):\n${output}`)));
  });
  failed.catch(() => {});
  cleanups.push(() => { relay.kill(); });
  const address = `http://127.0.0.1:${port}`;
  await Promise.race([failed, until(() => fetch(`${address}/ping`).then(response => response.status, () => 0), status => status > 0, "iroh's relay to listen")]);
  return address;
}

class StandIn {
  readonly key: string;
  readonly #held: BiStream[] = [];

  private constructor(private readonly endpoint: Endpoint) {
    this.key = base64url(Uint8Array.from(endpoint.id().toBytes()));
    void this.#accept();
  }

  static async open(relays: "default" | string[], bind?: string): Promise<StandIn> {
    const { Endpoint, RelayMode, presetMinimal } = loadIroh();
    const builder = Endpoint.builder();
    presetMinimal(builder);
    builder.relayMode(relays === "default" ? RelayMode.defaultMode() : RelayMode.customFromUrls(relays));
    if (bind) builder.bindAddr(bind);
    builder.alpns([ALPN]);
    builder.secretKey(Array.from(randomBytes(32)));
    return new StandIn(await builder.bind());
  }

  address(): MeshAddress {
    const relay = this.endpoint.addr().relayUrl();
    return { device: this.key, ...(relay ? { relay } : {}) };
  }

  async #accept(): Promise<void> {
    for (;;) {
      const incoming = await this.endpoint.acceptNext().catch(() => null);
      if (!incoming) return;
      void (async () => {
        const connection = await (await incoming.accept()).connect();
        for (;;) {
          const stream = await connection.acceptBi();
          void this.#answer(stream).catch(() => {});
        }
      })().catch(() => {});
    }
  }

  async #answer(stream: BiStream): Promise<void> {
    const head: number[] = [];
    for (;;) {
      const chunk = await stream.recv.read(PIECE);
      const at = chunk.indexOf(10);
      head.push(...(at < 0 ? chunk : chunk.slice(0, at)));
      if (!chunk.length || at >= 0) break;
      if (head.length > PIECE) throw new Error("Too large");
    }
    const asked = JSON.parse(Buffer.from(head).toString("utf8")) as { type?: unknown };
    const answer = { type: "error", status: 404, error: "This stand-in only holds, stops and resets streams, and moves bytes" };
    if (asked.type === "sink" || asked.type === "stopper") {
      this.#held.push(stream);
      if (asked.type === "stopper") await stream.recv.stop(7n);
      return;
    }
    if (asked.type === "resetter") {
      await stream.send.writeAll(Array.from(Buffer.alloc(1000, 120)));
      await stream.send.reset(9n);
      return;
    }
    await stream.send.writeAll(Array.from(Buffer.from(JSON.stringify(answer))));
    await stream.send.finish();
  }

  async bench(to: MeshAddress, bytes: number): Promise<{ bytes: number; toBrowserMBs: number; fromBrowserMBs: number; path: string }> {
    const { EndpointAddr, EndpointId } = loadIroh();
    const connection: Connection = await within(this.endpoint.connect(new EndpointAddr(EndpointId.fromBytes(Array.from(fromBase64url(to.device))), to.relay ?? null, []), ALPN), 30_000, "Connecting to the page");
    try {
      const stream = await connection.openBi();
      await stream.send.writeAll(Array.from(Buffer.from(`${JSON.stringify({ type: "bench", bytes })}\n`)));
      const piece = Array.from(Buffer.alloc(PIECE, 120));
      const sending = performance.now();
      for (let left = bytes; left > 0; left -= PIECE) await within(stream.send.writeAll(left >= PIECE ? piece : piece.slice(0, left)), 120_000, "Sending to the page");
      await stream.send.finish();
      let received = 0;
      let first = 0;
      for (;;) {
        const chunk = await within(stream.recv.read(PIECE), 120_000, "Receiving from the page");
        if (!chunk.length) break;
        if (!first) first = performance.now();
        received += chunk.length;
      }
      const done = performance.now();
      if (received !== bytes) throw new Error(`The page sent back ${received} of ${bytes} bytes`);
      const selected = connection.paths().find(path => path.isSelected);
      const megabytes = bytes / (1024 * 1024);
      return {
        bytes, toBrowserMBs: Math.round(megabytes / ((first - sending) / 1000) * 100) / 100, fromBrowserMBs: Math.round(megabytes / ((done - first) / 1000) * 100) / 100,
        path: selected?.isRelay ? "relay" : selected?.isIp ? "direct" : "unknown",
      };
    } finally {
      connection.close(0n, []);
    }
  }

  async close(): Promise<void> {
    await within(this.endpoint.close(), 10_000, "Closing the stand-in").catch(() => {});
  }
}

interface PageReport extends Record<string, any> { done: boolean; error?: string }

async function finished(page: Page, address: string, milliseconds: number, what: string, waits: Record<string, () => Promise<unknown>> = {}): Promise<PageReport> {
  await page.goto(address);
  const answered = new Set<string>();
  const deadline = Date.now() + milliseconds;
  for (;;) {
    const waiting = await page.evaluate<string>("document.title === 'done' || document.title === 'failed' ? ':' + document.title : globalThis.proof?.waiting ?? ''").catch(() => "");
    if (waiting.startsWith(":")) break;
    if (waiting && waits[waiting] && !answered.has(waiting)) {
      answered.add(waiting);
      await waits[waiting]!();
    }
    if (Date.now() > deadline) break;
    await delay(100);
  }
  const report = await page.finished<PageReport>("globalThis.proof", Math.max(1_000, deadline - Date.now()), what);
  if (report.error || !report.done) throw new Error(`${what} failed: ${report.error ?? "it didn't finish"}\n${page.problems.join("\n")}`);
  if (page.problems.length) throw new Error(`${what} reported problems:\n${page.problems.join("\n")}`);
  return report;
}

function check(held: unknown, what: string): asserts held {
  if (!held) throw new Error(what);
}

async function main(): Promise<number> {
  if (!existsSync(join(pkgDirectory, "mesh_wasm_bg.wasm"))) throw new Error("iroh's WebAssembly isn't built: node packages/mesh-wasm/build.mjs");
  const built = JSON.parse(await readFile(join(pkgDirectory, "built.json"), "utf8")) as Record<string, unknown>;
  const work = await realpath(await mkdtemp(join(tmpdir(), "mesh-wasm-proof-")));
  await chmod(work, 0o700);
  cleanups.push(() => rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  const local = values.relay === "local";
  const relays: "default" | string[] = values.relay === "default" ? "default" : local ? [await localRelay(work)] : values.relay!.split(",");
  const loopback = relays !== "default" && relays.every(relay => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(relay));
  const relayParam = relays === "default" ? "default" : relays.join(",");
  console.log(`Relays: ${relays === "default" ? "iroh's public ones" : relays.join(", ")}`);

  const directory = join(work, "host");
  await mkdir(directory, { mode: 0o700 });
  const ahead = { ms: 0 };
  const host = await HostMesh.start(directory, {
    relays, name: "Proof host", ...(loopback ? { bind: "127.0.0.1:0" } : {}), syncMs: 3_600_000, now: () => Date.now() + ahead.ms,
    sessions: (authority, device) => new RunnerRuntime({
      directory: join(directory, "mesh", "runner"), device,
      models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
      runner: { allowFaux: true, unsandboxed: true },
    }, authority),
  });
  cleanups.push(() => host.close());
  const hostAddress = await until(() => host.address(), address => address.relay !== undefined, "the host to reach a relay");
  await until(async () => (await host.logs.me()).state.devices[0]?.address, address => address?.relay !== undefined, "the host to sign where it is reached");
  const workspace = await host.logs.foundWorkspace("Proof team");
  console.log(`A host runs iroh's Node.js binding: device ${host.device}, through ${hostAddress.relay}`);

  const standIn = await StandIn.open(relays, loopback ? "127.0.0.1:0" : undefined);
  cleanups.push(() => standIn.close());
  await until(() => standIn.address(), address => address.relay !== undefined, "the stand-in to reach a relay");

  const query = `relay=${encodeURIComponent(relayParam)}`;
  const site = await startSite({ relays, ...(values.port ? { port: Number(values.port) } : {}), home: async () => `/page.html?${query}#${await host.logs.enrolCode("browser")}` });
  cleanups.push(() => site.close());
  const bytes = Number(values["bench-bytes"] ?? (relays === "default" ? 1024 * 1024 : 8 * 1024 * 1024));
  const transportAddress = `${site.origin}/transport.html?${query}&standin=${encodeURIComponent(encodeMeshAddress(standIn.address()))}${relays === "default" ? "" : `&own=${bytes}`}`;

  if (values.keep) {
    console.log(`Open ${site.origin}/ in a browser on this computer: the first visit is enrolled by a new code, and ${site.origin}/page.html?${query} opens it again with the key and the logs it kept.\n`
      + `Its keys and its storage: ${site.origin}/keys.html\nThe transport: ${transportAddress}\nThe logs' tests: ${site.origin}/rules.html\nStop with Ctrl-C.`);
    const answering = setInterval(() => {
      void (async () => {
        if ((await host.logs.workspaces()).find(item => item.id === workspace)?.name === "Renamed from a browser") await host.logs.rename(workspace, `Renamed by the host ${Date.now()}`);
      })().catch(() => {});
    }, 500);
    await new Promise<void>(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
    clearInterval(answering);
    return 0;
  }

  const browser = await launchChrome(join(work, "chrome"), { ...(values.chrome ? { chrome: values.chrome } : {}), flags: values["system-proxy"] ? [] : ["--no-proxy-server"] });
  cleanups.push(() => browser.close());
  const { page } = browser;
  console.log(`Browser: ${browser.version}`);

  const named = async () => (await host.logs.workspaces()).find(item => item.id === workspace)?.name;
  const peer = await finished(page, `${site.origin}/page.html?${query}#${await host.logs.enrolCode("browser")}`, 240_000, "The page", {
    host: async () => {
      await until(named, name => name === "Renamed from a browser", "what the browser signed to reach the host");
      await host.logs.rename(workspace, `Renamed by the host ${Date.now()}`);
    },
  });
  const step = (report: PageReport, name: string) => (report.steps as { name: string; ms: number }[]).find(item => item.name.startsWith(name))?.ms;
  const downloaded = Number(peer.wasmBytes) + Number(peer.scriptBytes);
  console.log(`✓ a page opened the mesh's client (${step(peer, "Loading iroh's WebAssembly")} ms to load ${peer.wasmBytes} bytes of WebAssembly beside ${peer.scriptBytes} bytes of JavaScript, `
    + `${step(peer, "Opening this browser's key")} ms to make its key and open its storage and endpoint, ${step(peer, "Reaching a relay")} ms to reach ${peer.address.relay})`);
  check(peer.device.created && !peer.device.extractable && Object.values(peer.device.exports as Record<string, string>).every(result => result.startsWith("refused")), "The page's device key can be exported");
  check(peer.connection !== peer.device.key && peer.address.device === peer.connection, "The page's endpoint was opened with its device key");
  console.log(`✓ it reached the host and was answered ${peer.firstPong.sinceNavigationMs} ms after the page began to load (${peer.firstPong.ms} ms to connect, prove its key and be answered), through a ${peer.firstPong.path.kind}; twenty more pings, median ${peer.pings.medianMs} ms`);
  const proven = host.endpoint.connected().find(item => item.connection === peer.connection);
  check(proven?.proven && proven.device === peer.device.key, "The host didn't take the page's device key for the key iroh proved for its connection");
  const me = (peer.devices as { key: string; kind: string; you: boolean; until?: string; address: boolean }[]).find(device => device.you);
  check(peer.person === host.person && me?.kind === "browser" && me.key === peer.device.key && peer.enrolled, "The page wasn't enrolled as a browser of the host's person");
  const state = (await host.logs.me()).state;
  const kept = state.devices.find(device => device.key === peer.device.key);
  check(kept?.kind === "browser" && kept.until === me.until && kept.address === undefined && !state.devices.some(device => device.key === peer.connection), "The host's own copy of its person's log doesn't list the page's device key, and only that, as the page read it");
  console.log(`✓ it was enrolled by a code as a browser of ${peer.person}, until ${me.until}, by a key it can't export (${String(peer.device.exports.pkcs8).replace(/^refused, /, "")}) that signed for the key its endpoint was opened with; the host's log lists the device key, with no address`);
  const found = (peer.workspaces as { id: string; name: string; role?: string }[]).find(item => item.id === workspace);
  check(found?.role === "owner" && peer.sync.reached >= 1 && (peer.sync.attending as string[]).includes(host.device), "The page didn't read the workspace's log as the host keeps it, or keeps no connection to the host it synced with");
  const hosted = await host.sessions.hosted(workspace);
  check(peer.sessions.created && hosted.length === 1 && hosted[0]!.id === peer.sessions.created.id && peer.sessions.after.length === 1, "The session the page started isn't the one the host keeps");
  console.log(`✓ it synced and judged its person's and the workspace's logs, kept in IndexedDB (as ${found.role}), listed the workspace's hosts and their sessions (${peer.sessions.before}), started one and listed it (${peer.sessions.after[0].title})`);
  const written = await readFile(join(directory, "mesh", "runner", "sessions", peer.sessions.created.id, "sandbox", "worktree", "notes.txt"), "utf8").catch(() => undefined);
  check(peer.view?.status === 200 && written === "written from a browser" && /TEST_WRITE notes\.txt/.test(peer.followed.text), "The page didn't read the session's view, or the message it sent didn't run");
  console.log(`✓ it read the session's view, sent it a message and followed the view by what changed until the answer was there (${peer.followed.shown} views in ${peer.followed.ms} ms); the host wrote the file the message asked for`);
  const refused = peer.refused as Record<string, string>;
  check(/^403: .*browser's key/.test(refused.admin!) && /^403: .*browser's key/.test(refused.reserved!) && /^400: /.test(refused.handOver!) && /^400: /.test(refused.invite!) && /^400: /.test(refused.enrolCode!),
    `A browser's key was let do more than a browser's may: ${JSON.stringify(refused)}`);
  check(peer.renamed === "Renamed from a browser" && /^Renamed by the host/.test(peer.heard.name), "A change didn't cross between the page and the host");
  console.log(`✓ from the browser, its person (an owner) appointed no admin, set no reserved key, handed nothing over and showed no code; a name it signed reached the host, and one the host signed reached the page ${peer.heard.ms} ms later, on the connection the page had opened`);
  await undialled(relays, loopback, host.address(), peer.address as MeshAddress);
  console.log("✓ and its endpoint turned away a peer that dialled it by its relay: nobody dials a browser");

  const again = await finished(page, `${site.origin}/page.html?${query}&again=1`, 120_000, "The page, opened again");
  check(!again.device.created && again.device.key === peer.device.key && again.connection !== peer.connection, "The page didn't find its key again, or connected with the same key twice");
  check(again.kept.person === host.person && (again.kept.workspaces as string[]).includes(workspace) && again.kept.operations > 0, "The page didn't keep its logs");
  check(again.sessions.state === "listed" && again.sessions.before === 1 && again.view?.status === 200, "The page, opened again, wasn't answered for the session it had started");
  console.log(`✓ opened again, it found its key and ${again.kept.operations} operations of its logs in IndexedDB, connected with another key, proved the same device and read the session it had started`);

  ahead.ms = 8 * 24 * 3600 * 1000;
  await host.sync();
  const later = (await host.logs.me()).state;
  check(!later.devices.some(device => device.key === peer.device.key) && later.removedBrowsers.includes(peer.device.key) && later.removed[peer.device.key]?.[workspace]?.length, "The host didn't remove the browser whose time was up, keeping what it had seen");
  const counted = await host.logs.store.counted(workspace);
  const signed = (await host.logs.store.entries(workspace)).filter(entry => entry.operation.device === peer.device.key);
  check(signed.length >= 1 && signed.every(entry => counted.has(entry.id)), "What the browser signed before its time was up no longer counts");
  const expired = await finished(page, `${site.origin}/page.html?${query}&expired=1`, 120_000, "The page, opened after its time was up");
  check(expired.enrolled === false && expired.sessions.state === "refused" && /^403: /.test(expired.refused.rename) && expired.forgotten, `A browser whose time was up was still answered: ${JSON.stringify(expired.refused)}`);
  console.log(`✓ eight days on by the host's clock, the host removed the browser in its person's log, keeping what it had seen; the page learned of it, was refused (${expired.sessions.error}) and forgot its key`);
  ahead.ms = 0;

  const transport = await finished(page, transportAddress, 300_000, "The transport's page");
  const against = transport.againstTheBinding as { stopped: { settledInMs: number }; stopWhileReading: { settledInMs: number }; resetWhileWriting: { acceptedBytes: number; settledInMs: number } };
  console.log(`✓ the WebAssembly transport keeps the contract iroh's Node.js binding is held to (tests/helpers/mesh-transport-contract.ts): ${(transport.cases as { name: string; ms: number }[]).map(item => `${item.name} (${item.ms} ms)`).join("; ")}`);
  console.log(`✓ against iroh's Node.js binding, a stream learns in ${against.stopped.settledInMs} ms that its peer stopped reading, a read that waits is given up in ${against.stopWhileReading.settledInMs} ms by a stop, `
    + `and a write that waits (after ${Math.round(against.resetWhileWriting.acceptedBytes / 1024)} KiB nobody read) in ${against.resetWhileWriting.settledInMs} ms by a reset`);
  const speed = await standIn.bench(transport.address as MeshAddress, bytes);
  console.log(`✓ ${(bytes / 1024 / 1024).toFixed(1)} MiB each way between iroh's Node.js binding and the page, through a ${speed.path}: ${speed.toBrowserMBs} MiB/s to the browser, ${speed.fromBrowserMBs} MiB/s from it`);
  const between = transport.betweenTwoInThisPage as { thereMiBs: number; backMiBs: number; path: { kind: string } } | undefined;
  if (between) console.log(`  (between two endpoints of the page itself, through a ${between.path.kind}: ${between.thereMiBs} and ${between.backMiBs} MiB/s)`);

  const keysAddress = `${site.origin}/keys.html`;
  const first = await finished(page, keysAddress, 120_000, "The key's page");
  const second = await finished(page, keysAddress, 120_000, "The key's page, loaded again");
  check(first.supported && first.device.created && !second.device.created && first.device.publicKey === second.device.publicKey, "The browser's key didn't outlive the page");
  check(!second.device.extractable && Object.values(second.device.exports as Record<string, string>).every(result => result.startsWith("refused")), "The browser's key can be exported");
  await verifyOperation(second.operation, userLog);
  const { challenge, proof } = second.proof as { challenge: ConnectionChallenge; proof: ConnectionProof };
  const other = base64url(randomBytes(32));
  const altered = [
    await verifyConnectionProof(proof, { ...challenge, connection: other }), await verifyConnectionProof(proof, { ...challenge, host: other }),
    await verifyConnectionProof(proof, { ...challenge, nonce: randomBytes(16).toString("base64url") }), await verifyConnectionProof({ ...proof, device: host.device }, challenge),
    await verifyConnectionProof({ ...proof, extra: true }, challenge), await verifyConnectionProof(proof, { ...challenge, nonce: "short" }),
  ];
  check(await verifyConnectionProof(proof, challenge) === second.device.publicKey && second.proof.verifiedHere && second.proof.signsAsItsDevice && altered.every(taken => taken === undefined),
    "A proof the page signed was taken for another connection, host, nonce or device than it was signed for");
  for (const keys of [first, second]) {
    const stored = keys.storage as { openedTogether: { keys: number; made: number }; exportable: string; mismatched: string; upgraded: string; held: { whileHeld: string; afterwards: string; pastItsWait: string } };
    check(stored.held.whileHeld === "waiting" && stored.held.afterwards === "kept,keys,logs,operations" && /held by another page/.test(stored.held.pastItsWait),
      `A database another page holds at its earlier form wasn't waited for, or was waited for without end: ${JSON.stringify(stored.held)}`);
    check(stored.openedTogether.keys === 1 && stored.openedTogether.made === 1 && stored.exportable === "replaced" && stored.mismatched === "replaced" && stored.upgraded === "kept",
      `The browser's storage was trusted with more than a key that can't be exported and matches its record: ${JSON.stringify(stored)}`);
    check(keys.kept.twoAtOnce && keys.kept.operations === 40, `IndexedDB didn't keep what two connections wrote at once: ${JSON.stringify(keys.kept)}`);
  }
  console.log(`✓ a key the page can't export outlived the page in IndexedDB and signed an operation Node.js verified (${second.signMs} ms a signature, ${second.proof.proveMs} ms a connection's proof); six openings at once made one key, a stored key that could be exported, or wasn't its record's, was replaced, and a key kept by the earlier form of the database was found`);
  console.log(`✓ IndexedDB keeps a device's logs and its few things as files and memory do (the cases of tests/helpers/mesh-storage-contract.ts, ${second.kept.contractMs} ms), also for two connections that write at once`);
  const without = second.withoutEd25519 as { supported: boolean; opening: string; verifying: string };
  check(!without.supported && /Ed25519/.test(without.opening) && /Invalid signature/.test(without.verifying), "A browser without Ed25519 wasn't told so");
  console.log(`✓ with Ed25519 taken out of WebCrypto, the page makes no key ("${without.opening.slice(0, 60)}…") and refuses every operation (${without.verifying})`);

  let rules: PageReport | undefined;
  if (!values["skip-rules"]) {
    rules = await finished(page, `${site.origin}/rules.html`, 600_000, "The logs' tests");
    console.log(`✓ the logs' rules: ${rules.passed} tests of tests/user-log.test.ts and tests/workspace-log.test.ts passed in the browser in ${(rules.ms / 1000).toFixed(1)} s (Ed25519: ${rules.ed25519.signMs} ms to sign, ${rules.ed25519.verifyMs} ms to verify)`);
  }

  console.log(`The page downloads ${downloaded} bytes as the proof serves it: ${built.wasmBytes} of WebAssembly (${built.wasmGzipBytes} gzipped, ${built.wasmBrotliBytes} with Brotli), ${built.glueBytes} of its JavaScript, `
    + `and ${site.client.bytes} of the client, the endpoint and the rules (${site.client.minifiedBytes} minified, ${site.client.minifiedGzipBytes} minified and gzipped).`);
  const report = {
    at: new Date().toISOString(), built, client: site.client, browser: browser.version, relays: relays === "default" ? "default" : relays, policy: site.policy,
    page: peer, again, expired, speed, transport, keys: { first, second }, rules,
  };
  if (values.json) await writeFile(values.json, `${JSON.stringify(report, null, 2)}\n`);
  return 0;
}

async function undialled(relays: "default" | string[], loopback: boolean, host: MeshAddress, page: MeshAddress): Promise<void> {
  const stranger = await MeshEndpoint.open({ transport: irohTransport(), secret: randomBytes(32), relays, ...(loopback ? { bind: "127.0.0.1:0" } : {}) });
  try {
    await until(() => stranger.address(), address => address.relay !== undefined, "a third endpoint to reach a relay");
    await stranger.ping(host, { timeoutMs: 30_000 });
    const answered = await stranger.ping(page, { timeoutMs: 10_000 }).then(() => true, () => false);
    if (answered) throw new Error("The page's endpoint answered a peer that dialled it: a browser is to be dialled by nobody");
  } finally {
    await stranger.close();
  }
}

let status = 1;
try { status = await main(); }
catch (error) { console.error(`✗ ${said(error)}`); }
finally { for (const cleanup of cleanups.reverse()) await Promise.resolve().then(cleanup).catch(error => console.error(`Cleaning up: ${said(error)}`)); }
process.exit(status);
