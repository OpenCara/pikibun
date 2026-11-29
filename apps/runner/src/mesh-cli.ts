import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { decodeMeshAddress, encodeMeshAddress, type MeshAddress } from "../../../packages/shared/src/mesh.js";
import { defaultStateDir } from "./connect-setup.js";
import { identityDirectory, IdentityStore } from "./identity.js";
import { processAlive } from "./lock-file.js";
import { savedDeviceKey } from "./mesh/device-key.js";
import { MeshEndpoint, MeshError, type MeshPath } from "./mesh/endpoint.js";
import { readMeshStatus } from "./mesh/host.js";
import { loadIroh } from "./mesh/iroh.js";
import { ConnectorSetupError } from "./protocol.js";

const HELP = `Usage: pikibun mesh <command> [options]

Every Pikibun host is a peer of one network, carried by iroh (https://www.iroh.computer).
A host is addressed by its device key, which is its own and which your identity signs
(see "pikibun identity --help"). Two peers talk directly where their networks allow,
and through a relay otherwise; a relay sees who talks to whom, never what.

Commands:
  status          This host's device key, the identity that signs it and, while the
                  host runs, the address other peers reach it at
  ping ADDRESS    Reach another host at the address its "pikibun mesh status" shows,
                  and say whether that went directly or through a relay

Options:
  --state-dir PATH      The host's private state (default ~/.local/share/pikibun/connector)
  --identity-dir PATH   Where your identity is kept (default ~/.local/share/pikibun/identity)
  --count N             With ping: how many times to ask, a second apart (default 4)
  --timeout SECONDS     With ping: how long to wait for each answer (default 10)
  --help                Show this help

A host uses iroh's public relays unless PIKIBUN_MESH_RELAYS, or "pikibun connect --relay",
names others: https:// addresses, or http:// for a relay without a certificate ("none"
for no relay: peers that can reach one of the host's own addresses still find it).
`;

export function reachedLine(index: number, milliseconds: number, path: MeshPath): string {
  const how = path.kind === "direct" ? "directly" : path.kind === "relay" ? "through a relay" : "by a path iroh didn't name";
  return `  ${index}: answered in ${milliseconds} ms, ${how}`;
}

function stateDirectory(given: string | undefined): string {
  if (given === undefined) return defaultStateDir();
  return resolve(given.startsWith("~/") ? join(homedir(), given.slice(2)) : given);
}

async function status(directory: string, identityDir: string | undefined, write: (text: string) => void): Promise<void> {
  let key;
  try { key = await savedDeviceKey(directory); }
  catch (error) { throw new ConnectorSetupError(`This host's device key in ${directory} can't be used: ${error instanceof Error ? error.message : String(error)}.`); }
  if (!key) {
    write(`This host has no device key yet in ${directory}: it is made when the host first starts ("pikibun connect", or the app's host).\n`);
    return;
  }
  write(`Device ${key.publicKey}\nKept in ${directory} since ${key.createdAt}\n`);
  const statement = await new IdentityStore(identityDirectory(identityDir)).device(key.publicKey);
  write(`Signed by your identity ${statement.statement.key} on ${statement.statement.issuedAt}\n`);
  const running = await readMeshStatus(directory);
  if (!running || running.address.device !== key.publicKey || !processAlive(running.pid)) {
    write("The host isn't running, so it has no address now.\n");
    return;
  }
  const { address } = running;
  write(`Address ${encodeMeshAddress(address)}\n`);
  write(address.relay ? `  through the relay ${address.relay}\n` : "  through no relay: only peers that reach one of the addresses below find it\n");
  if (address.direct?.length) write(`  directly at ${address.direct.join(", ")}\n`);
  write(`Running as process ${running.pid}; its address was last recorded on ${running.updatedAt}\n`);
}

function whole(value: string | undefined, fallback: number, name: string, maximum: number): number {
  const number = value === undefined ? fallback : /^\d{1,3}$/.test(value) ? Number(value) : 0;
  if (number < 1 || number > maximum) throw new ConnectorSetupError(`--${name} is a number from 1 to ${maximum}.`);
  return number;
}

async function ping(target: MeshAddress, count: number, timeoutMs: number, write: (text: string) => void): Promise<void> {
  if (!target.relay && !target.direct?.length) throw new ConnectorSetupError("That address names a device but neither a relay nor an address of its own, so there is nowhere to reach it.");
  const mesh = await MeshEndpoint.open({ iroh: loadIroh(), secret: randomBytes(32), relays: target.relay ? [target.relay] : "none" });
  try {
    write(`Reaching device ${target.device}${target.relay ? ` through ${target.relay}` : ""}\n`);
    let reached = 0;
    let last = "";
    for (let index = 1; index <= count; index++) {
      if (index > 1) await delay(1000);
      try {
        const answer = await mesh.ping(target, { timeoutMs });
        reached++;
        write(`${reachedLine(index, answer.milliseconds, answer.path)}\n`);
      } catch (error) {
        last = error instanceof MeshError ? error.message : "The peer couldn't be reached";
        write(`  ${index}: ${last}\n`);
      }
    }
    if (!reached) throw new ConnectorSetupError(`The host didn't answer: ${last}. Check that it is running ("pikibun mesh status" there) and that its address is the current one.`);
    write(`Answered ${reached} of ${count}.\n`);
  } finally {
    await mesh.close();
  }
}

export async function meshMain(args: string[], write: (text: string) => void = text => { process.stdout.write(text); }): Promise<void> {
  const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: {
    help: { type: "boolean" }, "state-dir": { type: "string" }, "identity-dir": { type: "string" }, count: { type: "string" }, timeout: { type: "string" },
  } });
  const [command, ...rest] = positionals;
  if (values.help || command === undefined) { write(HELP); return; }
  if (command === "status" && !rest.length) return status(stateDirectory(values["state-dir"]), values["identity-dir"], write);
  if (command === "ping" && rest.length === 1) {
    const target = decodeMeshAddress(rest[0]);
    if (!target) throw new ConnectorSetupError("That isn't a mesh address. Copy the Address line that \"pikibun mesh status\" shows on the host to reach; it starts with mesh1.");
    return ping(target, whole(values.count, 4, "count", 100), whole(values.timeout, 10, "timeout", 120) * 1000, write);
  }
  throw new ConnectorSetupError(`Unknown mesh command: ${[command, ...rest].join(" ")}. Run "pikibun mesh --help".`);
}
