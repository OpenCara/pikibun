import nshProcess from "process";
import { mount, signal, Storage, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { conformance } from "./src/conformance";
import { checkCrypto } from "./src/crypto-check";
import { base64url } from "../../packages/shared/src/identity";
import { keySigner, newDeviceKey, signingKey, signsAsItsDevice } from "../../packages/shared/src/mesh-keys";
import type { MeshRelays } from "../../packages/shared/src/mesh-transport";
import { meshProof } from "./src/proof";
import { randomPeople, randomWorkspaces, type RulesRun } from "./src/random-logs";
import { sharedProof } from "./src/shared-proof";
import { irohVersion, nativeTransport, publicKeyOf } from "./src/transport";

interface Given {
  code?: string;
  shared?: string;
  relays?: MeshRelays;
  bind?: string;
  session?: string;
  seeds?: number;
  expected?: { people?: string; workspaces?: string; edges?: string };
  transport?: boolean;
}

function parsed(text: string | null | undefined): Given {
  try {
    const value: unknown = JSON.parse(text || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Given : {};
  } catch {
    return {};
  }
}

async function given(): Promise<Given> {
  const stored = await Storage.getItem("proof").catch(() => null);
  return { ...parsed(nshProcess.env.PIKIBUN_MESH_PROOF), ...parsed(stored) };
}

const lines = signal<string[]>([]);
const working = signal(false);
const draft = signal("");
let busy = false;
let asked: Given = {};
const say = (step: string, text: string) => lines.update(shown => [...shown, `${step}: ${text}`]);
const frame = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

function rules(what: string, run: RulesRun, expected: string | undefined): void {
  if (expected !== undefined && expected !== run.digest) throw new Error(`${run.logs} random logs of ${what} settle here as ${run.digest}, and in Node.js as ${expected}`);
  say(what, `${run.logs} random logs, ${run.operations} operations, ${run.refused} with refusals, settled as ${run.digest} in ${run.milliseconds} ms${expected === undefined ? "" : ", as in Node.js"}`);
}

async function engine(asked: Given): Promise<void> {
  say("engine", `${nshProcess.platform} ${nshProcess.arch}, iroh ${irohVersion()}`);
  const crypto = await checkCrypto();
  say("crypto", `Ed25519 and SHA-256 in WebCrypto, ${crypto.signaturesPerSecond} signatures and ${crypto.verificationsPerSecond} verifications a second; a bare seed as PKCS#8 ${crypto.bareSeed}, a private key without its public key ${crypto.privateKeyWithoutPublic ? "imports" : "doesn't import"}, and a refusal is ${crypto.errorName === "Error" ? "a plain Error" : `a ${crypto.errorName}`}`);
  const node = asked.expected?.edges;
  say("edges", `twelve signatures that implementations of Ed25519 disagree on verify here as ${crypto.edges}${node === undefined ? "" : node === crypto.edges ? ", as in Node.js" : `, and in Node.js as ${node}`}`);
  const made = await newDeviceKey();
  if (!await signsAsItsDevice(keySigner(made.publicKey, await signingKey(made.secret)))) throw new Error("A device key the shared code made doesn't sign as its device here");
  if (base64url(publicKeyOf(made.secret)) !== made.publicKey) throw new Error("The module derives another public key than the engine made");
  say("keys", "the mesh's shared code makes a device key here and signs with it as that device, and the module derives the same public key from its secret");
  const seeds = asked.seeds ?? 0;
  if (seeds < 1) return;
  rules("people", await randomPeople(seeds, 60, frame), asked.expected?.people);
  rules("workspaces", await randomWorkspaces(seeds, 60, frame), asked.expected?.workspaces);
}

async function transport(): Promise<void> {
  const streams = 4;
  for (const kept of await conformance(nativeTransport(), streams)) say("transport", kept);
}

async function mesh(asked: Given, code: string): Promise<void> {
  await meshProof({ code, ...(asked.relays === undefined ? {} : { relays: asked.relays }), ...(asked.bind ? { bind: asked.bind } : {}), ...(asked.session ? { session: asked.session } : {}) },
    { transport: nativeTransport(), publicKeyOf }, say);
}

async function shared(asked: Given, code: string): Promise<void> {
  await sharedProof({ code, ...(asked.relays === undefined ? {} : { relays: asked.relays }), ...(asked.bind ? { bind: asked.bind } : {}), ...(asked.session ? { session: `${asked.session}, by the shared client` } : {}) },
    { transport: nativeTransport(), keys: { publicKey: secret => Promise.resolve(base64url(publicKeyOf(secret))) } }, say);
}

async function run(work: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  working.set(true);
  try {
    await work();
    say("proof", "done");
  } catch (error) {
    say("proof", `failed: ${reason(error)}`);
  } finally {
    busy = false;
    working.set(false);
  }
}

void run(async () => {
  asked = await given();
  await engine(asked);
  if (asked.transport) await transport();
  let failed: unknown;
  if (asked.shared) {
    await shared(asked, asked.shared).catch((error: unknown) => {
      failed = error;
      say("shared", `failed: ${reason(error)}`);
    });
  }
  if (asked.code) await mesh(asked, asked.code);
  else say("mesh", "no enrolment code given: paste one from \"pikibun mesh enrol\"");
  if (failed !== undefined) throw failed;
});

function App() {
  const enrol = () => {
    const code = draft().trim();
    if (!code) return;
    draft.set("");
    void run(() => mesh(asked, code));
  };
  return (
    <View class="flex-1 gap-2 p-4">
      <Text class="text-lg font-semibold">Pikibun's mesh in Native Shell</Text>
      <View class="flex-row items-center gap-2">
        <Input testID="code" value={draft()} onChange={({ value }) => draft.set(value)} onSubmit={enrol} placeholder="mesh-enrol1.…" class="flex-1 rounded-md border border-input px-3 py-2" />
        <Button testID="enrol" disabled={working() || !draft().trim()} onPress={enrol} class="rounded-md bg-primary px-4 py-2 disabled:opacity-40">
          <Text class="text-primary-foreground">Enrol</Text>
        </Button>
      </View>
      <Text testID="lines" class="text-sm">{lines().join("\n")}</Text>
    </View>
  );
}

mount(App);
