import { base64url } from "../../shared/src/identity.js";
import { vouching } from "../../shared/src/user-log.js";
import { decodeMeshAddress, decodeMeshCode, MESH_ALPN, type MeshAddress, type MeshModel, type MeshSessionSummary } from "../../shared/src/mesh.js";
import { verifyOperation, type LogEntry } from "../../shared/src/mesh-log.js";
import { resolveUser, userLog, type UserAction, type UserLogState } from "../../shared/src/user-log.js";
import { resolveWorkspace, workspaceLog, type WorkspaceAction } from "../../shared/src/workspace-log.js";
import { browserTransport, loadMeshWasm, type MeshConnection, type MeshPath, type MeshTransportEndpoint } from "../src/transport.js";
import { ask, bench, dial, serve, watch, within, writeAll } from "./client.js";

interface Step { name: string; ms: number; atMs: number }

interface Report {
  userAgent: string;
  origin: string;
  secureContext: boolean;
  relays: string;
  steps: Step[];
  wasmBytes?: number;
  key?: string;
  address?: MeshAddress;
  host?: MeshAddress;
  firstPong?: { sinceNavigationMs: number; path: MeshPath };
  pings?: { ms: number[]; medianMs: number; path: MeshPath };
  person?: string;
  devices?: { key: string; kind: string; name: string; until?: string; me: boolean }[];
  personOperations?: number;
  workspaces?: { id: string; name: string; role?: string; operations: number }[];
  sessions?: { before: number; creates: boolean; models: MeshModel[]; created?: MeshSessionSummary; after: MeshSessionSummary[] };
  view?: { status: number; title?: string; entries?: number };
  watched?: { frames: string[] };
  contract?: {
    stopped: { settledInMs: number; writeAfter: string };
    stopWhileReading: { read: string; settledInMs: number };
    resetWhileWriting: { acceptedBytes: number; write: string; settledInMs: number };
    peerReset: { read: string };
    refusals: Record<string, string>;
  };
  betweenTwoInThisPage?: { bytes: number; thereMiBs: number; backMiBs: number; path: MeshPath };
  served: { pings: number; bench?: { bytes: number; downMs: number; upMs: number } };
  done: boolean;
  error?: string;
}

const params = new URLSearchParams(location.search);
const relayParam = params.get("relay") ?? "default";
const report: Report = {
  userAgent: navigator.userAgent, origin: location.origin, secureContext: globalThis.isSecureContext, relays: relayParam, steps: [], served: { pings: 0 }, done: false,
};
const shown = document.getElementById("report")!;
const state = document.getElementById("state")!;

Object.assign(globalThis, { proof: report });

function show(): void {
  shown.textContent = JSON.stringify(report, null, 2);
}

async function step<T>(name: string, work: () => Promise<T>): Promise<T> {
  state.textContent = name;
  const started = performance.now();
  try { return await work(); }
  finally {
    report.steps.push({ name, ms: Math.round(performance.now() - started), atMs: Math.round(performance.now()) });
    show();
  }
}

async function fetchLog<A>(connection: MeshConnection, log: string, kind: typeof userLog | typeof workspaceLog): Promise<LogEntry<A>[]> {
  const ids: string[] = [];
  for (let after: string | undefined; ;) {
    const page = await ask(connection, { type: "log-ids", log, ...(after === undefined ? {} : { after }) }, "log-ids");
    ids.push(...page.ids);
    if (!page.more || !page.ids.length) break;
    after = page.ids.at(-1);
  }
  const entries: LogEntry<A>[] = [];
  const wanted = new Set(ids);
  while (wanted.size) {
    const answer = await ask(connection, { type: "log-ops", log, ids: [...wanted].slice(0, 256) }, "log-ops");
    if (!answer.entries.length) throw new Error("The host sent none of the operations it listed");
    for (const entry of answer.entries) {
      const verified = await verifyOperation(entry, kind as never) as LogEntry<A>;
      wanted.delete(verified.id);
      entries.push(verified);
    }
  }
  return entries;
}

function sessionId(): string {
  return `s${[...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)]!;
}

async function ping(connection: MeshConnection): Promise<number> {
  const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const started = performance.now();
  const answer = await ask(connection, { type: "ping", nonce }, "pong");
  if (answer.nonce !== nonce) throw new Error("The host answered another ping");
  return Math.round((performance.now() - started) * 10) / 10;
}

const outcome = (work: Promise<unknown>) => work.then(() => "resolved", (error: unknown) => `rejected, ${error instanceof Error ? error.message : String(error)}`.slice(0, 160));

async function contract(endpoint: MeshTransportEndpoint, standIn: MeshAddress, secret: Uint8Array): Promise<NonNullable<Report["contract"]>> {
  const other = await dial(endpoint, standIn, 30_000);
  const piece = new Uint8Array(64 * 1024).fill(120);
  const head = (type: string) => new TextEncoder().encode(`${JSON.stringify({ type })}\n`);

  const stopping = await other.open();
  const stopped = stopping.send.stopped();
  await writeAll(stopping, head("stopper"));
  let began = performance.now();
  await within(stopped, 5_000, "Learning that the peer stopped reading");
  const settledInMs = Math.round(performance.now() - began);
  const writeAfter = await outcome(stopping.send.write(piece));

  const sinking = await other.open();
  await writeAll(sinking, head("sink"));
  let acceptedBytes = 0;
  let resetWhileWriting: NonNullable<Report["contract"]>["resetWhileWriting"] | undefined;
  while (!resetWhileWriting) {
    const writing = sinking.send.write(piece);
    const taken = await Promise.race([writing.then(() => true), new Promise<false>(resolve => setTimeout(() => resolve(false), 500))]);
    if (taken) {
      acceptedBytes += piece.length;
      if (acceptedBytes > 256 * 1024 * 1024) throw new Error("A peer that reads nothing never made a write wait");
      continue;
    }
    began = performance.now();
    void sinking.send.reset(1);
    const write = await within(outcome(writing), 5_000, "A waiting write that was reset");
    resetWhileWriting = { acceptedBytes, write, settledInMs: Math.round(performance.now() - began) };
  }

  const quiet = await other.open();
  await writeAll(quiet, head("sink"));
  const reading = outcome(quiet.recv.read(64 * 1024));
  if (await Promise.race([reading, new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 500))]) !== undefined) throw new Error("A read settled on a stream nobody wrote to");
  began = performance.now();
  void quiet.recv.stop(1);
  const stopWhileReading = { read: await within(reading, 5_000, "A waiting read that was stopped"), settledInMs: Math.round(performance.now() - began) };
  void quiet.send.reset(1);

  const resetting = await other.open();
  await writeAll(resetting, head("resetter"));
  await resetting.send.finish();
  let read = "ended";
  for (let reads = 0; reads < 64 && read === "ended"; reads++) {
    const chunk = await within(resetting.recv.read(64 * 1024).then(bytes => bytes ?? null, (error: unknown) => error instanceof Error ? error : new Error(String(error))), 5_000, "Reading a stream the peer reset");
    if (chunk instanceof Error) read = `rejected, ${chunk.message}`.slice(0, 160);
    else if (chunk === null) break;
  }
  other.close();

  const transport = browserTransport(loadMeshWasm({ module: new URL("./pkg/mesh_wasm.js", location.href) }));
  const options = { secret, alpn: MESH_ALPN };
  return {
    stopped: { settledInMs, writeAfter }, stopWhileReading, resetWhileWriting, peerReset: { read },
    refusals: {
      noRelay: await outcome(transport.open({ ...options, relays: "none" })),
      bind: await outcome(transport.open({ ...options, relays: "default", bind: "127.0.0.1:0" })),
      shortSecret: await outcome(transport.open({ ...options, secret: secret.subarray(0, 31), relays: "default" })),
      plainRelayFromHttps: await outcome(browserTransport(loadMeshWasm({ module: new URL("./pkg/mesh_wasm.js", location.href) }), { protocol: "https:" }).open({ ...options, relays: ["http://relay.example"] })),
    },
  };
}

async function run(): Promise<void> {
  const code = decodeMeshCode(decodeURIComponent(location.hash.slice(1)));
  if (code?.kind !== "enrol") throw new Error("Open this page with an enrolment code after #: \"pikibun mesh enrol\" on a host shows one");
  report.host = code.address;

  const wasm = await step("Loading iroh's WebAssembly", async () => {
    const module = await loadMeshWasm({ module: new URL("./pkg/mesh_wasm.js", location.href) });
    const entry = performance.getEntriesByType("resource").find(item => item.name.endsWith(".wasm")) as PerformanceResourceTiming | undefined;
    if (entry) report.wasmBytes = entry.decodedBodySize;
    return module;
  });

  const secret = crypto.getRandomValues(new Uint8Array(32));
  const relays = relayParam === "default" ? "default" as const : relayParam === "host" ? [code.address.relay ?? ""] : relayParam.split(",");
  const endpoint: MeshTransportEndpoint = await step("Opening the endpoint", () => browserTransport(wasm).open({ secret, alpn: MESH_ALPN, relays }));
  report.key = base64url(endpoint.key);
  void serve(endpoint, report.served);

  await step("Reaching a relay", () => within(new Promise<void>(resolve => {
    const reached = () => {
      const { relay } = endpoint.address();
      if (!relay) return false;
      report.address = { device: report.key!, relay };
      resolve();
      return true;
    };
    if (reached()) return;
    const watching = endpoint.watchAddress(() => { if (reached()) void watching.stop(); });
  }), 30_000, "Reaching a relay"));

  const connection = await step("Connecting to the host", () => dial(endpoint, code.address, 30_000));
  if (base64url(connection.peer) !== code.address.device) throw new Error("iroh connected to another key than the code names");

  await step("The first ping", async () => {
    await ping(connection);
    report.firstPong = { sinceNavigationMs: Math.round(performance.now()), path: await connection.path() };
  });
  await step("Twenty more pings", async () => {
    const ms: number[] = [];
    for (let index = 0; index < 20; index++) ms.push(await ping(connection));
    report.pings = { ms, medianMs: median(ms), path: await connection.path() };
  });

  const person = await step("Enrolling as a browser", async () => {
    const answer = await ask(connection, { type: "enrol", secret: code.secret, kind: "browser", name: "Proof page" }, "enrolled");
    if (answer.person !== code.person) throw new Error("The host enrolled this browser for another person than the code names");
    return answer.person;
  });
  report.person = person;

  const people = new Map<string, UserLogState>();
  await step("Fetching and judging the person's log", async () => {
    const entries = await fetchLog<UserAction>(connection, person, userLog);
    const judged = resolveUser(person, entries);
    people.set(person, judged);
    report.personOperations = entries.length;
    report.devices = judged.devices.map(device => ({ key: device.key, kind: device.kind, name: device.name, ...(device.until === undefined ? {} : { until: device.until }), me: device.key === report.key }));
    const mine = judged.devices.find(device => device.key === report.key);
    if (mine?.kind !== "browser" || !mine.until) throw new Error("The person's log doesn't list this page's key as a browser with an expiry");
  });

  const workspaces = await step("Fetching and judging the workspaces' logs", async () => {
    const kept = await ask(connection, { type: "kept" }, "kept");
    const found: NonNullable<Report["workspaces"]> = [];
    for (const log of kept.logs) {
      const entries = await fetchLog<WorkspaceAction>(connection, log, workspaceLog);
      for (const actor of new Set(entries.map(entry => entry.operation.actor!))) {
        if (!people.has(actor)) people.set(actor, resolveUser(actor, await fetchLog<UserAction>(connection, actor, userLog)));
      }
      const judged = resolveWorkspace(log, entries, vouching(actor => people.get(actor), log));
      found.push({ id: log, name: judged.name, ...(judged.roles[person] ? { role: judged.roles[person] } : {}), operations: entries.length });
    }
    report.workspaces = found;
    return found;
  });

  const workspace = workspaces.find(item => item.role);
  if (!workspace) throw new Error("The host keeps no workspace this person has a role in");
  await step("Listing, starting and listing the workspace's sessions", async () => {
    const before = await ask(connection, { type: "sessions", person, workspace: workspace.id }, "sessions");
    report.sessions = { before: before.sessions.length, creates: before.creates, models: before.models, after: before.sessions };
    const model = before.models[0];
    if (!before.creates || !model) return;
    const made = await ask(connection, { type: "session-create", person, workspace: workspace.id, session: sessionId(), title: "Started from a browser", model: { provider: model.provider, modelId: model.modelId } },
      "session", { timeoutMs: 60_000 });
    const created = (made.body as { session?: MeshSessionSummary } | null)?.session;
    if (made.status > 201 || !created) throw new Error(`The host didn't start a session (${made.status})`);
    const after = await ask(connection, { type: "sessions", person, workspace: workspace.id }, "sessions");
    report.sessions = { ...report.sessions, created, after: after.sessions };
  });

  const session = report.sessions?.created;
  if (session) {
    await step("Reading the session's view", async () => {
      const answer = await ask(connection, { type: "session", person, session: session.id, action: "view", body: true }, "session", { body: {}, timeoutMs: 30_000 });
      const view = (answer.body as { view?: { title?: string; entries?: unknown[] } } | null)?.view;
      report.view = { status: answer.status, ...(view?.title === undefined ? {} : { title: view.title }), ...(view?.entries ? { entries: view.entries.length } : {}) };
    });
    await step("Watching the session", async () => {
      const frames: string[] = [];
      await watch(connection, { type: "session-watch", person, session: session.id }, frame => { frames.push(frame.type); return frame.type === "view"; });
      report.watched = { frames };
    });
  }

  const standIn = decodeMeshAddress(params.get("standin"));
  if (standIn) await step("The transport's contract, against iroh's Node.js binding", async () => { report.contract = await contract(endpoint, standIn, secret); });

  const own = Number(params.get("own") ?? 0);
  if (own > 0) {
    await step("Moving bytes between two endpoints of this page", async () => {
      const second = await browserTransport(wasm).open({ secret: crypto.getRandomValues(new Uint8Array(32)), alpn: MESH_ALPN, relays });
      try {
        const between = await dial(second, report.address!, 30_000);
        report.betweenTwoInThisPage = { ...await bench(between, own), path: await between.path() };
        between.close();
      } finally {
        await second.close();
      }
    });
  }
  report.done = true;
}

run().catch((error: unknown) => { report.error = error instanceof Error ? `${error.message}` : String(error); }).finally(() => {
  state.textContent = report.error ? `Failed: ${report.error}` : "Done";
  document.title = report.error ? "failed" : "done";
  show();
});
