import { MeshClient } from "../../../packages/client/src/mesh-client";
import { decodeMeshCode } from "../../../packages/shared/src/mesh";
import type { MeshKeys } from "../../../packages/shared/src/mesh-keys";
import { memoryStorage } from "../../../packages/shared/src/mesh-storage";
import type { MeshRelays, MeshTransport } from "../../../packages/shared/src/mesh-transport";

export interface SharedInput {
  code: string;
  relays?: MeshRelays;
  bind?: string;
  session?: string;
}

export interface SharedBacking {
  transport: MeshTransport;
  keys: MeshKeys;
}

const short = (id: string) => `${id.slice(0, 8)}…`;
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);
const pause = (milliseconds: number) => new Promise<void>(resolve => { setTimeout(resolve, milliseconds); });

export async function sharedProof(input: SharedInput, backing: SharedBacking, say: (step: string, text: string) => void): Promise<void> {
  const reported: string[] = [];
  const client = await MeshClient.open({
    transport: backing.transport, storage: memoryStorage(), name: "Pikibun's mesh proof, with the shared client", keys: backing.keys,
    relays: input.relays ?? "default", ...(input.bind ? { bind: input.bind } : {}), background: false,
    report: (context, error) => { reported.push(`${context}: ${reason(error)}`); },
  });
  try {
    const from = decodeMeshCode(input.code.trim())?.address;
    if (!from) throw new Error("That isn't a code of the mesh");
    const pinged = await client.endpoint.ping(from);
    const person = await client.enrol(input.code.trim());
    const identity = await client.identity();
    const own = identity?.devices.find(device => device.you);
    if (!identity?.enrolled || own?.kind !== "app") throw new Error("The shared client's log doesn't list this device as an app");
    if (own.address) throw new Error("The shared client signed where this device is reached, which only a host does");
    await client.setName("Proof");
    let agreed = false;
    for (let attempt = 0; attempt < 60 && !agreed; attempt++) {
      if (attempt) await pause(200);
      if (attempt % 10 === 9) await client.sync();
      const kept = await client.logs.store.summary(person);
      const { response } = await client.endpoint.request(from, { type: "logs", logs: [person] });
      agreed = kept !== undefined && response.type === "logs" && response.summaries[person]?.digest === kept.digest;
    }
    if (!agreed) throw new Error("The host never held the person's log as the shared client does, with the operation this device signed");
    say("shared", `the mesh's own client and endpoint, over the module: the host answered a ping in ${Math.round(pinged.milliseconds)} ms, ${pinged.path.kind}; device ${short(client.device)} is an app of person ${short(person)}, one of ${identity.devices.length} devices, and the host took the operation it signed`);

    const synced = await client.sync();
    const workspaces = await client.workspaces();
    const workspace = workspaces[0];
    if (!workspace) throw new Error("The shared client keeps no workspace after it was enrolled");
    const listed = await client.sessions(workspace.id);
    const hosted = listed.find(found => found.state === "listed");
    if (!hosted?.host.address) {
      throw new Error(`No host listed its sessions: ${listed.map(found => `${found.host.name} ${found.state}${found.error ? ` (${found.error.status} ${found.error.message})` : ""}`).join(", ") || "the workspace has no host"}`);
    }
    say("kept", `${workspaces.length} workspace, "${workspace.name}", as its ${workspace.role ?? "nobody"}; synced with ${synced.reached} of ${synced.peers} peers; "${hosted.host.name}" lists ${hosted.sessions.length} sessions`);

    const model = hosted.models[0];
    if (input.session && hosted.creates && model) {
      const started = await client.start(hosted.host.address, { workspace: workspace.id, title: input.session, model: { provider: model.provider, modelId: model.modelId } });
      const seen = new AbortController();
      let views = 0;
      const end = await client.view(hosted.host.address, started.id, () => {
        views++;
        seen.abort();
      }, { brief: true, signal: seen.signal });
      if (views < 1) throw new Error(`The host showed no view of the session it started: ${end.reason}`);
      const again = (await client.sessions(workspace.id)).find(found => found.state === "listed");
      if (!again?.sessions.some(session => session.id === started.id)) throw new Error("The host doesn't list the session the shared client started");
      say("followed", `"${started.title}" started on the host, which lists ${again.sessions.length} now, and its view followed until this device stopped: ${end.reason}`);
    }
    if (reported.length) say("reported", reported.join("; "));
  } finally {
    await client.close();
  }
}
