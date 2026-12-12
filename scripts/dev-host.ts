import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createConnector } from "../apps/runner/src/connector.js";
import { createFauxLocalModels } from "../apps/runner/src/local-pi.js";
import { meshRelays } from "../apps/runner/src/mesh/host.js";
import { encodeMeshAddress } from "../packages/shared/src/mesh.js";

const { values } = parseArgs({ options: { relay: { type: "string", multiple: true }, bind: { type: "string" }, workspace: { type: "string", default: "Dev" } } });
const repository = fileURLToPath(new URL("../", import.meta.url));
const temporary = await realpath(await mkdtemp(join(tmpdir(), "pikibun-dev-host-")));
const host = createConnector({
  dataDir: join(temporary, "host"), localModels: createFauxLocalModels(), allowFaux: true, unsandboxed: true,
  mesh: { relays: meshRelays(values.relay, undefined, line => { process.stderr.write(`${line}\n`); }), ...(values.bind ? { bind: values.bind } : {}), name: "Dev host" },
});

async function shutdown(): Promise<void> {
  await host.stop().catch(() => {});
  await rm(temporary, { recursive: true, force: true });
}

try {
  await host.start();
  const mesh = host.mesh!;
  const workspace = await mesh.logs.foundWorkspace(values.workspace!);
  const code = await mesh.logs.enrolCode();
  const details = { person: mesh.person, device: mesh.device, address: encodeMeshAddress(mesh.address()), workspace, enrolCode: code, stateDir: join(temporary, "host") };
  await mkdir(join(repository, ".local"), { recursive: true });
  await writeFile(join(repository, ".local", "dev-host.json"), `${JSON.stringify(details, null, 2)}\n`, { mode: 0o600 });
  console.log(`A host for developing the apps is serving Pikibun's network, unsandboxed, with the deterministic fixture model (not an LLM).
  Device    ${mesh.device}
  Workspace ${values.workspace} (${workspace})
A code that makes an app one of its person's devices, good for 15 minutes and one use:

${code}

Enter it on the app's first screen, or run this script again for another. Details are in .local/dev-host.json.
Ctrl-C stops the host and deletes its data.`);
  await new Promise<void>(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
} finally {
  await shutdown();
}
process.exit(0);
