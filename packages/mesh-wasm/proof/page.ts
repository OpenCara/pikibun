import type { HostSessions } from "../../client/src/mesh-client.js";
import { decodeMeshCode, type MeshAddress, type MeshSessionSummary } from "../../shared/src/mesh.js";
import { MeshError, type MeshPath } from "../../shared/src/mesh-endpoint.js";
import type { SessionView } from "../../shared/src/types.js";
import { openBrowserPeer } from "../src/browser-peer.js";
import { loadMeshWasm } from "../src/transport.js";

interface Step { name: string; ms: number; atMs: number }

interface Report {
  userAgent: string;
  origin: string;
  secureContext: boolean;
  relays: string;
  mode: "enrol" | "again" | "expired";
  steps: Step[];
  waiting?: string;
  wasmBytes?: number;
  scriptBytes?: number;
  device?: { key: string; created: boolean; extractable: boolean; exports: Record<string, string> };
  connection?: string;
  address?: MeshAddress;
  kept?: { person?: string; workspaces: string[]; operations: number };
  firstPong?: { sinceNavigationMs: number; ms: number; path: MeshPath };
  pings?: { ms: number[]; medianMs: number; path: MeshPath };
  person?: string;
  enrolled?: boolean;
  devices?: { key: string; kind: string; name: string; until?: string; address: boolean; you: boolean }[];
  workspaces?: { id: string; name: string; role?: string; members: number }[];
  sync?: { peers: number; reached: number; added: number; attending: string[] };
  sessions?: { host: string; state: string; error?: string; before: number; creates: boolean; models: number; created?: MeshSessionSummary; after: MeshSessionSummary[] };
  view?: { status: number; entries?: number };
  followed?: { shown: number; entries: number; text: string; ms: number };
  refused?: Record<string, string>;
  renamed?: string;
  heard?: { name: string; ms: number };
  forgotten?: boolean;
  done: boolean;
  error?: string;
}

const params = new URLSearchParams(location.search);
const relayParam = params.get("relay") ?? "default";
const code = decodeMeshCode(decodeURIComponent(location.hash.slice(1)));
const report: Report = {
  userAgent: navigator.userAgent, origin: location.origin, secureContext: globalThis.isSecureContext, relays: relayParam,
  mode: code ? "enrol" : params.get("expired") ? "expired" : "again", steps: [], done: false,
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

const delay = (milliseconds: number) => new Promise<void>(resolve => { setTimeout(resolve, milliseconds); });
const said = (error: unknown) => error instanceof MeshError ? `${error.status}: ${error.message}` : error instanceof Error ? error.message : String(error);
const outcome = (work: Promise<unknown>) => work.then(() => "done", said);

async function until<T>(read: () => Promise<T> | T, done: (value: T) => boolean, what: string, milliseconds = 30_000): Promise<T> {
  const deadline = performance.now() + milliseconds;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await delay(20);
  }
}

function median(values: number[]): number {
  return [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)]!;
}

const texts = (view: SessionView) => view.entries.map(entry => entry.text).join("\n");

async function run(): Promise<void> {
  if (location.hash.length > 1 && code?.kind !== "enrol") throw new Error("Open this page with a browser's enrolment code after #: \"pikibun mesh enrol --browser\" on a host shows one");
  const enrolment = code?.kind === "enrol" ? code : undefined;

  const wasm = await step("Loading iroh's WebAssembly", async () => {
    const module = await loadMeshWasm({ module: new URL("./pkg/mesh_wasm.js", location.href) });
    const sizes = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    report.wasmBytes = sizes.find(item => item.name.endsWith(".wasm"))?.decodedBodySize;
    report.scriptBytes = sizes.filter(item => item.name.endsWith(".js")).reduce((sum, item) => sum + item.decodedBodySize, 0);
    return module;
  });

  const relays = relayParam === "default" ? "default" as const : relayParam.split(",");
  const peer = await step("Opening this browser's key, what it keeps and its endpoint", () => openBrowserPeer({ wasm, name: "Proof page", relays, background: false }));
  const { client, device } = peer;
  const exports: Record<string, string> = {};
  for (const format of ["pkcs8", "jwk", "raw"] as const) exports[format] = await crypto.subtle.exportKey(format, device.signingKey).then(() => "exported", error => `refused, ${said(error)}`);
  report.device = { key: device.publicKey, created: device.created, extractable: device.signingKey.extractable, exports };
  report.connection = client.address().device;
  const before = await client.identity();
  report.kept = {
    ...(before ? { person: before.person } : {}), workspaces: before ? (await client.workspaces()).map(item => item.id) : [],
    operations: (await Promise.all((await peer.storage.logs.logs()).map(log => peer.storage.logs.ids(log)))).reduce((sum, ids) => sum + ids.length, 0),
  };
  show();

  await step("Reaching a relay", async () => { report.address = await until(() => client.address(), address => address.relay !== undefined, "a relay"); });

  if (enrolment) {
    await step("The first answer from the host, on a connection that proved this browser's key", async () => {
      const answer = await client.endpoint.ping(enrolment.address, { timeoutMs: 30_000 });
      report.firstPong = { sinceNavigationMs: Math.round(performance.now()), ms: answer.milliseconds, path: answer.path };
    });
    await step("Twenty more pings", async () => {
      const ms: number[] = [];
      let path: MeshPath = { kind: "unknown" };
      for (let index = 0; index < 20; index++) {
        const began = performance.now();
        ({ path } = await client.endpoint.ping(enrolment.address));
        ms.push(Math.round((performance.now() - began) * 10) / 10);
      }
      report.pings = { ms, medianMs: median(ms), path };
    });
    await step("Enrolling as a browser, and fetching its person's log and workspaces", () => client.enrol(decodeURIComponent(location.hash.slice(1))));
  } else if (!before) {
    throw new Error("This browser keeps nobody's log: open the page with an enrolment code first");
  }

  const synced = await step("Syncing with its hosts", () => client.sync());
  report.sync = { ...synced, attending: await client.attending() };

  const identity = await step("Judging its person's log and its workspaces' logs", async () => {
    const found = await client.identity();
    if (!found) throw new Error("This browser is nobody's device after all");
    report.person = found.person;
    report.enrolled = found.enrolled;
    report.devices = found.devices.map(item => ({ key: item.key, kind: item.kind, name: item.name, ...(item.until === undefined ? {} : { until: item.until }), address: item.address !== undefined, you: item.you }));
    report.workspaces = (await client.workspaces()).map(item => ({ id: item.id, name: item.name, ...(item.role ? { role: item.role } : {}), members: item.members }));
    return found;
  });

  const workspace = report.workspaces?.find(item => item.role);
  if (!workspace) throw new Error("This browser keeps no workspace its person has a role in");
  const listed = await step("Listing the workspace's hosts and their sessions", () => client.sessions(workspace.id));
  const hosted: HostSessions | undefined = listed.find(item => item.state === "listed") ?? listed[0];
  if (!hosted?.host.address) throw new Error("The workspace has no host that signed where it is reached");
  report.sessions = {
    host: hosted.host.device, state: hosted.state, ...(hosted.error ? { error: `${hosted.error.status}: ${hosted.error.message}` } : {}),
    before: hosted.sessions.length, creates: hosted.creates, models: hosted.models.length, after: hosted.sessions,
  };
  const to = hosted.host.address;

  if (report.mode === "expired") {
    if (identity.enrolled) throw new Error("The host's log still lists this browser, whose time is up");
    report.refused = { sessions: hosted.state === "listed" ? "listed" : report.sessions.error ?? hosted.state, rename: await outcome(client.rename(workspace.id, "Signed by a removed browser")) };
    await step("Forgetting this browser's key and what it kept", () => peer.forget());
    report.forgotten = true;
    report.done = true;
    return;
  }
  if (hosted.state !== "listed") throw new Error(`The host didn't list its sessions: ${report.sessions.error ?? hosted.state}`);

  let session = hosted.sessions[0];
  if (enrolment) {
    const model = hosted.models[0];
    if (!hosted.creates || !model) throw new Error("The host takes no session from this browser's person");
    session = await step("Starting a session", () => client.start(to, { workspace: workspace.id, title: "Started from a browser", model: { provider: model.provider, modelId: model.modelId } }));
    report.sessions.created = session;
    report.sessions.after = (await client.sessions(workspace.id)).find(item => item.host.device === hosted.host.device)?.sessions ?? [];
  }
  if (!session) throw new Error("The host keeps no session to read");
  const watched = session;

  await step("Reading the session's view", async () => {
    const answer = await client.act(to, watched.id, "view", {});
    const view = (answer.body as { view?: { entries?: unknown[] } } | null)?.view;
    report.view = { status: answer.status, ...(view?.entries ? { entries: view.entries.length } : {}) };
  });

  if (enrolment) {
    await step("Sending the session a message, and following its view until the answer is there", async () => {
      const began = performance.now();
      const sent = await client.act(to, watched.id, "submit", { content: "TEST_WRITE notes.txt\nwritten from a browser", requestId: "from-a-browser" });
      if (sent.status !== 200) throw new Error(`The host didn't take the message (${sent.status})`);
      const stop = new AbortController();
      const giveUp = setTimeout(() => stop.abort(), 60_000);
      let last: SessionView | undefined;
      let frames = 0;
      try {
        await client.view(to, watched.id, followed => {
          last = followed.view;
          frames++;
          if (!followed.view.busy && /Deterministic test provider result/.test(texts(followed.view))) stop.abort();
        }, { signal: stop.signal });
      } finally {
        clearTimeout(giveUp);
      }
      if (!last || last.busy || !/Deterministic test provider result/.test(texts(last))) throw new Error("The session's answer never showed in the view this browser followed");
      report.followed = { shown: frames, entries: last.entries.length, text: texts(last).slice(0, 400), ms: Math.round(performance.now() - began) };
    });

    await step("What a browser's key may not sign, and what it may", async () => {
      const someone = "A".repeat(43);
      report.refused = {
        admin: await outcome(client.setRole(workspace.id, someone, "admin")), reserved: await outcome(client.setSetting(workspace.id, "reserved.plan", "mine")),
        handOver: await outcome(client.handOver(workspace.id, identity.person)), invite: await outcome(client.invite(workspace.id, "member")), enrolCode: await outcome(client.enrolCode()),
      };
      await client.rename(workspace.id, "Renamed from a browser");
      report.renamed = (await client.workspaces()).find(item => item.id === workspace.id)?.name;
    });

    await step("Hearing of a change the host makes, on the connection this browser opened", async () => {
      report.waiting = "host";
      show();
      const heard = await until(async () => (await client.workspaces()).find(item => item.id === workspace.id)?.name, name => /^Renamed by the host \d+$/.test(name ?? ""), "the host's change", 60_000);
      report.waiting = undefined;
      report.heard = { name: heard!, ms: Date.now() - Number(/\d+$/.exec(heard!)![0]) };
    });
  }
  report.done = true;
}

run().catch((error: unknown) => { report.error = said(error); }).finally(() => {
  state.textContent = report.error ? `Failed: ${report.error}` : "Done";
  document.title = report.error ? "failed" : "done";
  show();
});
