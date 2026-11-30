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
import { loadIroh } from "../../../apps/runner/src/mesh/iroh.js";
import { RunnerRuntime } from "../../../apps/runner/src/mesh/runtime.js";
import { runnerModels } from "../../../apps/runner/src/provider.js";
import { base64url, fromBase64url } from "../../shared/src/identity.js";
import { encodeMeshAddress, MESH_ALPN, type MeshAddress, type MeshModel } from "../../shared/src/mesh.js";
import { verifyOperation } from "../../shared/src/mesh-log.js";
import { userLog } from "../../shared/src/user-log.js";
import { connectionProofLimits, verifyConnectionProof, type ConnectionChallenge, type ConnectionProof } from "../src/browser-device.js";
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
    "Proves, in a real browser, that a page is a peer of Pikibun's mesh: node --import tsx packages/mesh-wasm/proof/run.ts [options]",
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

interface Proved { device: string; connection: string }

class StandIn {
  readonly proved: Proved[] = [];
  readonly refused: string[] = [];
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
        const peer = base64url(Uint8Array.from(connection.remoteId().toBytes()));
        const challenge: { nonce?: string; at?: number } = {};
        for (;;) {
          const stream = await connection.acceptBi();
          void this.#answer(stream, peer, challenge).catch(() => {});
        }
      })().catch(() => {});
    }
  }

  async #answer(stream: BiStream, peer: string, challenge: { nonce?: string; at?: number }): Promise<void> {
    const head: number[] = [];
    for (;;) {
      const chunk = await stream.recv.read(PIECE);
      const at = chunk.indexOf(10);
      head.push(...(at < 0 ? chunk : chunk.slice(0, at)));
      if (!chunk.length || at >= 0) break;
      if (head.length > PIECE) throw new Error("Too large");
    }
    const asked = JSON.parse(Buffer.from(head).toString("utf8")) as { type?: unknown; device?: unknown; signature?: unknown };
    let answer: Record<string, unknown> = { type: "error", status: 404, error: "This stand-in answers only what a host is to accept of a browser's connection key" };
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
    if (asked.type === "challenge") {
      challenge.nonce = randomBytes(16).toString("base64url");
      challenge.at = Date.now();
      answer = { type: "challenge", nonce: challenge.nonce };
    } else if (asked.type === "device") {
      const { nonce, at } = challenge;
      challenge.nonce = undefined;
      const fresh = nonce !== undefined && at !== undefined && Date.now() - at <= connectionProofLimits.challengeSeconds * 1000;
      const device = fresh ? await verifyConnectionProof({ device: asked.device, signature: asked.signature }, { connection: peer, host: this.key, nonce }) : undefined;
      if (device) {
        this.proved.push({ device, connection: peer });
        answer = { type: "ok", device };
      } else {
        this.refused.push(peer);
        answer = { type: "error", status: 403, error: "That doesn't prove a device's key for this connection" };
      }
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

async function finished(page: Page, address: string, milliseconds: number, what: string): Promise<Record<string, any>> {
  await page.goto(address);
  const report = await page.finished<Record<string, any>>("globalThis.proof", milliseconds, what);
  if (report.error || !report.done) throw new Error(`${what} failed: ${report.error ?? "it didn't finish"}\n${page.problems.join("\n")}`);
  if (page.problems.length) throw new Error(`${what} reported problems:\n${page.problems.join("\n")}`);
  return report;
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
  const host = await HostMesh.start(directory, {
    relays, name: "Proof host", ...(loopback ? { bind: "127.0.0.1:0" } : {}), syncMs: 3_600_000,
    sessions: (authority, device) => new RunnerRuntime({
      directory: join(directory, "mesh", "runner"), device,
      models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
      runner: { allowFaux: true, unsandboxed: true },
    }, authority),
  });
  cleanups.push(() => host.close());
  const hostAddress = await until(() => host.address(), address => address.relay !== undefined, "the host to reach a relay");
  const workspace = await host.logs.foundWorkspace("Proof team");
  console.log(`A host runs iroh's Node.js binding: device ${host.device}, through ${hostAddress.relay}`);

  const standIn = await StandIn.open(relays, loopback ? "127.0.0.1:0" : undefined);
  cleanups.push(() => standIn.close());
  await until(() => standIn.address(), address => address.relay !== undefined, "the stand-in to reach a relay");

  const site = await startSite({
    relays, ...(values.port ? { port: Number(values.port) } : {}),
    home: async () => `/page.html?relay=${encodeURIComponent(relayParam)}&standin=${encodeURIComponent(encodeMeshAddress(standIn.address()))}#${await host.logs.enrolCode()}`,
  });
  cleanups.push(() => site.close());
  const bytes = Number(values["bench-bytes"] ?? (relays === "default" ? 1024 * 1024 : 8 * 1024 * 1024));
  const query = `relay=${encodeURIComponent(relayParam)}&standin=${encodeURIComponent(encodeMeshAddress(standIn.address()))}`;
  const keysAddress = () => `${site.origin}/keys.html?${query}`;

  if (values.keep) {
    console.log(`Open ${site.origin}/ in a browser on this computer: each visit is enrolled by a new code.\nIts keys: ${keysAddress()}\nThe transport: ${site.origin}/transport.html?relay=${encodeURIComponent(relayParam)}\nThe logs' tests: ${site.origin}/rules.html\nStop with Ctrl-C.`);
    await new Promise<void>(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
    return 0;
  }

  const browser = await launchChrome(join(work, "chrome"), { ...(values.chrome ? { chrome: values.chrome } : {}), flags: values["system-proxy"] ? [] : ["--no-proxy-server"] });
  cleanups.push(() => browser.close());
  const { page } = browser;
  console.log(`Browser: ${browser.version}`);

  const peer = await finished(page, `${site.origin}/page.html?${query}${relays === "default" ? "" : `&own=${bytes}`}#${await host.logs.enrolCode()}`, 180_000, "The page");
  const step = (name: string) => (peer.steps as { name: string; ms: number }[]).find(item => item.name === name)?.ms;
  console.log(`✓ a page opened an endpoint (${step("Loading iroh's WebAssembly")} ms to load ${peer.wasmBytes} bytes of WebAssembly, ${step("Opening the endpoint")} ms to open, ${step("Reaching a relay")} ms to reach ${peer.address.relay})`);
  console.log(`✓ it reached the host and was answered ${peer.firstPong.sinceNavigationMs} ms after the page began to load (${step("Connecting to the host")} ms to connect), through a ${peer.firstPong.path.kind}; twenty more pings, median ${peer.pings.medianMs} ms`);
  const me = (peer.devices as { kind: string; me: boolean; until?: string }[]).find(device => device.me);
  if (peer.person !== host.person || me?.kind !== "browser") throw new Error("The page wasn't enrolled as a browser of the host's person");
  const kept = (await host.logs.me()).state.devices.find(device => device.key === peer.key);
  if (kept?.kind !== "browser" || kept.until !== me.until) throw new Error("The host's own copy of its person's log doesn't list the page as the page read it");
  console.log(`✓ it was enrolled by a code as a browser of ${peer.person}, until ${me.until}, and judged that person's log itself (${peer.personOperations} operations, ${peer.devices.length} devices)`);
  const found = (peer.workspaces as { id: string; name: string; role?: string }[]).find(item => item.id === workspace);
  if (found?.name !== "Proof team" || found.role !== "owner") throw new Error("The page didn't read the workspace's log as the host keeps it");
  const hosted = await host.sessions.hosted(workspace);
  if (!peer.sessions.created || hosted.length !== 1 || hosted[0]!.id !== peer.sessions.created.id || peer.sessions.after.length !== 1) throw new Error("The session the page started isn't the one the host keeps");
  console.log(`✓ it judged the workspace's log (${found.name}, as ${found.role}), listed its sessions (${peer.sessions.before}), started one and listed it (${peer.sessions.after[0].title})`);
  if (peer.view?.status !== 200 || !peer.watched?.frames.includes("view") || !peer.contract) throw new Error("The page didn't read or watch the session it started");
  console.log("✓ it read the session's view and watched it");
  const contract = peer.contract as {
    stopped: { settledInMs: number; writeAfter: string }; stopWhileReading: { read: string; settledInMs: number };
    resetWhileWriting: { acceptedBytes: number; write: string; settledInMs: number }; peerReset: { read: string }; refusals: Record<string, string>;
  };
  if (!contract.stopped.writeAfter.startsWith("rejected") || !contract.stopWhileReading.read.startsWith("rejected") || contract.stopWhileReading.settledInMs > 1000
    || !contract.resetWhileWriting.write.startsWith("rejected") || contract.resetWhileWriting.settledInMs > 1000 || !contract.peerReset.read.startsWith("rejected")
    || Object.values(contract.refusals).some(result => !result.startsWith("rejected"))) throw new Error(`The transport doesn't keep its contract against iroh's Node.js binding: ${JSON.stringify(contract)}`);
  console.log(`✓ against iroh's Node.js binding, a stream learns in ${contract.stopped.settledInMs} ms that its peer stopped reading, a read that waits is given up in ${contract.stopWhileReading.settledInMs} ms by a stop, `
    + `a write that waits (after ${Math.round(contract.resetWhileWriting.acceptedBytes / 1024)} KiB nobody read) in ${contract.resetWhileWriting.settledInMs} ms by a reset, and a read fails when the peer resets`);

  const pageAddress = peer.address as MeshAddress;
  const pings: number[] = [];
  let hostPath = "unknown";
  for (let index = 0; index < 5; index++) {
    const answer = await host.endpoint.ping(pageAddress, { timeoutMs: 30_000 });
    pings.push(answer.milliseconds);
    hostPath = answer.path.kind;
  }
  console.log(`✓ the host dialled the page and was answered (${pings.join(", ")} ms, through a ${hostPath})`);
  const speed = await standIn.bench(pageAddress, bytes);
  console.log(`✓ ${(bytes / 1024 / 1024).toFixed(1)} MiB each way between iroh's Node.js binding and the page, through a ${speed.path}: ${speed.toBrowserMBs} MiB/s to the browser, ${speed.fromBrowserMBs} MiB/s from it`);
  const between = peer.betweenTwoInThisPage as { thereMiBs: number; backMiBs: number; path: { kind: string } } | undefined;
  if (between) console.log(`  (between two endpoints of the page itself, through a ${between.path.kind}: ${between.thereMiBs} and ${between.backMiBs} MiB/s)`);
  const served = await page.evaluate<{ pings: number }>("globalThis.proof.served");

  const transport = await finished(page, `${site.origin}/transport.html?relay=${encodeURIComponent(relayParam)}`, 180_000, "The transport's page");
  console.log(`✓ between two endpoints of one page, the transport does what its interface says: ${(transport.cases as { name: string; ms: number }[]).map(item => `${item.name} (${item.ms} ms)`).join("; ")}`
    + `. A dial that was turned away failed after ${transport.repeatedDials.refusedInMs} ms and arrived ${transport.repeatedDials.afterRefusal} more time(s); one of another protocol, ${transport.repeatedDials.afterAnotherProtocol}`);

  const first = await finished(page, keysAddress(), 120_000, "The key's page");
  const second = await finished(page, keysAddress(), 120_000, "The key's page, loaded again");
  if (!first.supported || !first.device.created || second.device.created || first.device.publicKey !== second.device.publicKey) throw new Error("The browser's key didn't outlive the page");
  if (second.device.extractable || Object.values(second.device.exports as Record<string, string>).some(result => !result.startsWith("refused"))) throw new Error("The browser's key can be exported");
  await verifyOperation(second.operation, userLog);
  for (const keys of [first, second]) {
    const proved = standIn.proved.find(item => item.connection === keys.proof.challenge.connection);
    if (!keys.proof.verifiedHere || keys.proof.hostTook !== keys.device.publicKey || proved?.device !== keys.device.publicKey || keys.proof.challenge.connection === keys.device.publicKey) {
      throw new Error("The stand-in for a host didn't take the browser's key for the connection iroh proved");
    }
  }
  if (first.proof.challenge.connection === second.proof.challenge.connection) throw new Error("Two page loads connected with one key");
  const { challenge, proof } = second.proof as { challenge: ConnectionChallenge; proof: ConnectionProof };
  const other = base64url(randomBytes(32));
  const altered = [
    await verifyConnectionProof(proof, { ...challenge, connection: other }), await verifyConnectionProof(proof, { ...challenge, host: other }),
    await verifyConnectionProof(proof, { ...challenge, nonce: randomBytes(16).toString("base64url") }), await verifyConnectionProof({ ...proof, device: host.device }, challenge),
    await verifyConnectionProof({ ...proof, extra: true }, challenge), await verifyConnectionProof(proof, { ...challenge, nonce: "short" }),
  ];
  if (await verifyConnectionProof(proof, challenge) !== second.device.publicKey || altered.some(taken => taken !== undefined) || first.proof.again !== "error" || second.proof.again !== "error" || standIn.refused.length !== 2) {
    throw new Error("A proof was taken for another connection, host, nonce or device than it was signed for, or taken twice");
  }
  for (const keys of [first, second]) {
    const stored = keys.storage as { openedTogether: { keys: number; made: number }; exportable: string; mismatched: string };
    if (stored.openedTogether.keys !== 1 || stored.openedTogether.made !== 1 || stored.exportable !== "replaced" || stored.mismatched !== "replaced") {
      throw new Error(`The browser's storage was trusted with more than a key that can't be exported and matches its record: ${JSON.stringify(stored)}`);
    }
  }
  console.log(`✓ a key the page can't export (pkcs8, jwk and raw are refused: ${String(second.device.exports.pkcs8).replace(/^refused, /, "")}) outlived the page in IndexedDB and signed an operation Node.js verified (${second.signMs} ms a signature); six openings at once made one key, and a stored key that could be exported, or wasn't its record's, was replaced`);
  console.log(`✓ each page load connected with a key of its own, and that key was taken for the device's on a nonce the other side chose (${second.proof.roundTripsMs} ms for both requests), once, and for no other connection, host or nonce`);
  const without = second.withoutEd25519 as { supported: boolean; opening: string; verifying: string };
  if (without.supported || !/Ed25519/.test(without.opening) || !/Invalid signature/.test(without.verifying)) throw new Error("A browser without Ed25519 wasn't told so");
  console.log(`✓ with Ed25519 taken out of WebCrypto, the page makes no key ("${without.opening.slice(0, 60)}…") and refuses every operation (${without.verifying})`);

  let rules: Record<string, any> | undefined;
  if (!values["skip-rules"]) {
    rules = await finished(page, `${site.origin}/rules.html`, 600_000, "The logs' tests");
    console.log(`✓ the logs' rules: ${rules.passed} tests of tests/user-log.test.ts and tests/workspace-log.test.ts passed in the browser in ${(rules.ms / 1000).toFixed(1)} s (Ed25519: ${rules.ed25519.signMs} ms to sign, ${rules.ed25519.verifyMs} ms to verify)`);
  }

  const report = { at: new Date().toISOString(), built, browser: browser.version, relays: relays === "default" ? "default" : relays, policy: site.policy, page: { ...peer, served }, hostPings: { ms: pings, path: hostPath }, speed, transport, keys: { first, second }, rules };
  if (values.json) await writeFile(values.json, `${JSON.stringify(report, null, 2)}\n`);
  return 0;
}

let status = 1;
try { status = await main(); }
catch (error) { console.error(`✗ ${said(error)}`); }
finally { for (const cleanup of cleanups.reverse()) await Promise.resolve().then(cleanup).catch(error => console.error(`Cleaning up: ${said(error)}`)); }
process.exit(status);
