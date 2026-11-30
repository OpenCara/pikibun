import { base64url } from "../../../packages/shared/src/identity";
import {
  decodeMeshCode, logDigest, MESH_ALPN, meshLimits,
  type LogSummary, type MeshAddress, type MeshRequest, type MeshResponse,
} from "../../../packages/shared/src/mesh";
import { signOperation, verifyOperation, type LogEntry, type LogKind, type LogOperation } from "../../../packages/shared/src/mesh-log";
import { resolveUser, userLog, vouching, type UserAction, type UserLogState } from "../../../packages/shared/src/user-log";
import { resolveWorkspace, workspaceLog } from "../../../packages/shared/src/workspace-log";
import { LittleClient, Refused, serve } from "./client";
import { newDeviceKey } from "./device-key";
import type { MeshRelays, MeshTransport } from "../../../packages/shared/src/mesh-transport";

export interface ProofInput {
  code: string;
  relays?: MeshRelays;
  bind?: string;
  name?: string;
  session?: string;
}

export interface ProofBacking {
  transport: MeshTransport;
  publicKeyOf(secret: Uint8Array): Uint8Array;
}

export type Say = (step: string, text: string) => void;

const short = (id: string) => `${id.slice(0, 8)}…`;
const pause = (milliseconds: number) => new Promise<void>(resolve => { setTimeout(resolve, milliseconds); });
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");

interface Pulled<A> {
  summary: LogSummary;
  ids: string[];
  entries: LogEntry<A>[];
}

async function ids(client: LittleClient, to: MeshAddress, log: string): Promise<string[]> {
  const found: string[] = [];
  for (let after: string | undefined; ;) {
    const page = await client.ask(to, { type: "log-ids", log, ...(after === undefined ? {} : { after }) }, "log-ids");
    found.push(...page.ids);
    after = page.ids.at(-1);
    if (!page.more || after === undefined) return found;
  }
}

async function pull<A>(client: LittleClient, to: MeshAddress, log: string, kind: LogKind<A>): Promise<Pulled<A>> {
  const { summaries } = await client.ask(to, { type: "logs", logs: [log] }, "logs");
  const summary = summaries[log];
  if (!summary) throw new Refused(404, "The host doesn't keep that log for this device");
  const listed = await ids(client, to, log);
  const entries: LogEntry<A>[] = [];
  let queue = listed;
  while (queue.length) {
    const answer = await client.ask(to, { type: "log-ops", log, ids: queue.slice(0, meshLimits.logOperations) }, "log-ops");
    if (!answer.entries.length) throw new Refused(502, "The host named operations it didn't give");
    for (const entry of answer.entries) entries.push(await verifyOperation(entry, kind));
    const got = new Set(entries.map(entry => entry.id));
    queue = queue.filter(id => !got.has(id));
  }
  return { summary, ids: listed, entries };
}

function answers(held: Map<string, LogEntry<UserAction>>, log: string): (request: MeshRequest) => Promise<MeshResponse> {
  return async request => {
    const sorted = [...held.keys()].sort();
    if (request.type === "logs") {
      return { type: "logs", summaries: request.logs.includes(log) ? { [log]: { kind: "user", count: sorted.length, digest: await logDigest(sorted) } } : {} };
    }
    if (request.type === "log-ids" && request.log === log) {
      const from = request.after === undefined ? 0 : sorted.findIndex(id => id > request.after!);
      const page = from < 0 ? [] : sorted.slice(from, from + meshLimits.logIds);
      return { type: "log-ids", ids: page, more: from >= 0 && from + page.length < sorted.length };
    }
    if (request.type === "log-ops" && request.log === log) return { type: "log-ops", entries: request.ids.flatMap(id => held.get(id) ?? []) };
    throw new Refused(404, "This device doesn't answer that request");
  };
}

export async function meshProof(input: ProofInput, backing: ProofBacking, say: Say): Promise<void> {
  const code = decodeMeshCode(input.code.trim());
  if (code?.kind !== "enrol") throw new Error("That isn't an enrolment code (\"pikibun mesh enrol\" shows one)");
  const host = code.address;
  const key = await newDeviceKey();
  if (base64url(backing.publicKeyOf(key.secret)) !== key.publicKey) throw new Error("The module and the engine derive different public keys from one secret");
  const endpoint = await backing.transport.open({ secret: key.secret, alpn: MESH_ALPN, relays: input.relays ?? "default", ...(input.bind ? { bind: input.bind } : {}), streams: meshLimits.streams });
  try {
    if (base64url(endpoint.key) !== key.publicKey) throw new Error("The endpoint's key isn't the device key it was opened with");
    const client = new LittleClient(endpoint);
    const relayed = (input.relays ?? "default") !== "none";
    for (let waited = 0; relayed && !client.address().relay && waited < 20_000; waited += 250) await pause(250);
    const found = client.address();
    const own: MeshAddress = found.relay ? { device: found.device, relay: found.relay } : found;
    say("endpoint", `device ${short(key.publicKey)}, ${found.relay ? `at the relay ${found.relay}` : relayed ? "which reached no relay in 20 seconds" : "with no relay"}, ${found.direct?.length ?? 0} addresses of its own`);

    const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const started = performance.now();
    const pinged = await client.request(host, { type: "ping", nonce });
    if (pinged.response.type !== "pong" || pinged.response.nonce !== nonce) throw new Error("The host answered another ping");
    say("ping", `the host ${short(host.device)} answered in ${Math.round(performance.now() - started)} ms, ${pinged.path.kind}`);

    const tried = meshLimits.streams * 3;
    const open = await client.held(host, tried);
    say("streams", open > meshLimits.streams
      ? `the host's iroh let this device hold ${open} of ${tried} streams open at once, though the host asks it for at most ${meshLimits.streams} once it has accepted a connection`
      : `the host's iroh held this device to ${open} streams at once, of ${tried} it tried to open`);

    const enrolled = await client.ask(host, { type: "enrol", secret: code.secret, kind: "app", name: input.name ?? "Pikibun's mesh proof" }, "enrolled");
    if (enrolled.person !== code.person) throw new Error("The host enrolled this device for another person than the code names");
    say("enrol", `this device is an app of person ${short(code.person)}`);

    const person = await pull(client, host, code.person, userLog);
    if (await logDigest(person.ids) !== person.summary.digest) throw new Error("The person's log changed while it was fetched");
    const state = resolveUser(code.person, person.entries);
    if (state.devices.find(device => device.key === key.publicKey)?.kind !== "app") throw new Error("The person's log doesn't list this device as an app");
    say("log", `${person.entries.length} operations of the person's log verified, ${state.devices.length} devices, this one an app`);

    const held = new Map(person.entries.map(entry => [entry.id, entry]));
    const served = serve(endpoint, answers(held, code.person), client.dialled());
    const noted: UserAction = { type: "setting", key: "proof.signed", value: nonce };
    const operation: LogOperation<UserAction> = { log: code.person, device: key.publicKey, seen: [...state.heads].sort(), at: new Date().toISOString(), action: noted };
    const signed = await signOperation(key.signing, operation, userLog);
    held.set(signed.id, signed);
    await client.ask(host, { type: "log-changed", logs: [code.person], address: own }, "ok");
    let taken = false;
    for (let attempt = 0; attempt < 100 && !taken; attempt++) {
      taken = (await ids(client, host, code.person)).includes(signed.id);
      if (!taken) await pause(100);
    }
    served.stop();
    if (!taken) throw new Error(`The host never took the operation this device signed (it asked this device: ${served.requests.join(", ") || "nothing"})`);
    const after = await pull(client, host, code.person, userLog);
    const settled: UserLogState = resolveUser(code.person, after.entries);
    if (settled.settings["proof.signed"] !== nonce) throw new Error("The host took the operation, but its log doesn't hold what this device signed");
    if (settled.devices.find(device => device.key === key.publicKey)?.address) throw new Error("The person's log says where an app is reached, which only a host signs");
    say("signed", `the host asked this device ${served.requests.join(", ")} on the connection it had opened, and took the operation it signed`);

    const kept = await client.ask(host, { type: "kept" }, "kept");
    if (!kept.logs.length) {
      say("workspace", "the host keeps no workspace");
      return;
    }
    const workspace = kept.logs[0]!;
    const log = await pull(client, host, workspace, workspaceLog);
    const team = resolveWorkspace(workspace, log.entries, vouching(asked => asked === code.person ? settled : undefined, workspace));
    say("workspace", `"${team.name}": ${log.entries.length} operations verified, this person is its ${team.roles[code.person] ?? "nobody"}`);

    const listed = await client.ask(host, { type: "sessions", person: code.person, workspace }, "sessions");
    say("sessions", `${listed.sessions.length} in "${team.name}"${listed.sessions.length ? `: ${listed.sessions.map(session => session.title).join(", ")}` : ""}; ${listed.creates ? `this device may start one, with ${listed.models.length} models` : "this device may start none here"}`);

    const model = listed.models[0];
    if (!input.session || !listed.creates || !model) return;
    const session = `s${hex(crypto.getRandomValues(new Uint8Array(16)))}`;
    const created = await client.ask(host, { type: "session-create", person: code.person, workspace, session, title: input.session, model: { provider: model.provider, modelId: model.modelId } }, "session");
    if (created.status >= 300) throw new Refused(created.status, `The host didn't start the session: ${JSON.stringify(created.body).slice(0, 200)}`);
    const again = await client.ask(host, { type: "sessions", person: code.person, workspace }, "sessions");
    if (!again.sessions.some(item => item.id === session && item.title === input.session)) throw new Error("The host doesn't list the session it started");
    say("started", `"${input.session}" on the host, which lists ${again.sessions.length} now`);

    const watched = await client.watch(host, { type: "session-watch", person: code.person, session, brief: true }, frame => frame.type === "view");
    say("watched", `${watched.frames} frames of its view; ${watched.end.reason}`);
  } finally {
    await endpoint.close().catch(() => {});
  }
}
