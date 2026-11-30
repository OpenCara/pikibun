import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomPeople, randomWorkspaces } from "../apps/nsh-mesh/src/random-logs.ts";
import { HostMesh } from "../apps/runner/src/mesh/host.ts";
import { RunnerRuntime } from "../apps/runner/src/mesh/runtime.ts";
import { runnerModels } from "../apps/runner/src/provider.ts";
import { decodeMeshCode, encodeMeshCode, type MeshModel } from "../packages/shared/src/mesh.ts";
import { nshBinary, nshComponent } from "./nsh.mjs";

const app = resolve("apps/nsh-mesh");
const crate = resolve("apps/nsh/ext/pikibun-mesh");
const SESSION = "Started from Native Shell";
const model: MeshModel = { provider: "faux", modelId: "faux-1", name: "Deterministic test provider" };
const locks = [["Cargo.lock", ".nsh/rust/Cargo.lock"], ["tui.Cargo.lock", ".nsh/rust/tui/Cargo.lock"]] as const;
const components: Record<string, string> = { tui: "tui", ios: "ios", android: "android", web: "web" };

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const [, value] = args.splice(at, 2);
  if (value === undefined) throw new Error(`${name} takes a value`);
  return value;
}

function flag(args: string[], name: string): boolean {
  const at = args.indexOf(name);
  if (at >= 0) args.splice(at, 1);
  return at >= 0;
}

const normal = (text: string) => text.replace(/\r\n/g, "\n");

async function seedLocks(): Promise<void> {
  for (const [kept, used] of locks) {
    if (!existsSync(join(app, "locks", kept))) continue;
    await mkdir(dirname(join(app, used)), { recursive: true });
    await copyFile(join(app, "locks", kept), join(app, used));
  }
}

async function driftedLocks(): Promise<string[]> {
  const drifted: string[] = [];
  for (const [kept, used] of locks) {
    if (!existsSync(join(app, used))) continue;
    const pinned = existsSync(join(app, "locks", kept)) ? normal(await readFile(join(app, "locks", kept), "utf8")) : "";
    if (normal(await readFile(join(app, used), "utf8")) !== pinned) drifted.push(`apps/nsh-mesh/${used} is not apps/nsh-mesh/locks/${kept}`);
  }
  return drifted;
}

async function keepLocks(): Promise<void> {
  await mkdir(join(app, "locks"), { recursive: true });
  for (const [kept, used] of locks) if (existsSync(join(app, used))) await copyFile(join(app, used), join(app, "locks", kept));
}

async function toolchain(): Promise<string> {
  const channel = /^channel = "([0-9.]+)"$/m.exec(await readFile(join(crate, "rust-toolchain.toml"), "utf8"))?.[1];
  if (!channel) throw new Error("apps/nsh/ext/pikibun-mesh/rust-toolchain.toml names no version of Rust");
  const found = spawnSync("cargo", ["--version"], { encoding: "utf8", env: { ...process.env, RUSTUP_TOOLCHAIN: channel } });
  if (found.status !== 0 || !found.stdout.includes(` ${channel} `)) {
    throw new Error(`The mesh's Rust module is built with Rust ${channel} (rustup toolchain install ${channel} --profile minimal, from https://rustup.rs): ${(found.stderr || found.stdout || "no cargo on the PATH").trim().split("\n")[0]}`);
  }
  return channel;
}

async function nsh(args: string[], env: Record<string, string>): Promise<number> {
  const bin: string = await nshBinary();
  const child = spawn(bin, args, { cwd: app, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, NO_COLOR: "1", ...env } });
  return await new Promise<number>((done, fail) => { child.on("error", fail); child.on("exit", status => done(status ?? 1)); });
}

const args = process.argv.slice(2);
const target = option(args, "--target");
const seeds = Number(option(args, "--seeds") ?? 300);
const reach = option(args, "--reach");
const withHost = !flag(args, "--no-host");
const updateLocks = flag(args, "--update-locks");
if (!Number.isSafeInteger(seeds) || seeds < 0) throw new Error("--seeds takes a count");

let status = 1;
let host: HostMesh | undefined;
let directory: string | undefined;
try {
  const rust = await toolchain();
  const started = Date.now();
  const people = await randomPeople(seeds);
  const workspaces = await randomWorkspaces(seeds);
  console.log(`Node.js settled ${seeds} random logs of people as ${people.digest} and of workspaces as ${workspaces.digest}, in ${Date.now() - started} ms.`);
  const proof: Record<string, unknown> = { seeds, sockets: withHost, expected: { people: people.digest, workspaces: workspaces.digest } };
  const serves = process.platform !== "win32";
  const test = (more: string[], given: Record<string, unknown>) => nsh(["test", ...more, ...(target ? ["--target", target] : []), ...args], { PIKIBUN_MESH_PROOF: JSON.stringify(given), RUSTUP_TOOLCHAIN: rust });
  if (target && components[target]) await nshComponent(components[target]);
  if (!updateLocks) await seedLocks();
  status = target ? 0 : await nsh(["check"], { RUSTUP_TOOLCHAIN: rust });
  if (status === 0) status = await test(target ? ["tests/proof.test.tsx"] : [], proof);
  if (updateLocks) await keepLocks();
  const drifted = updateLocks ? [] : await driftedLocks();
  if (drifted.length) {
    console.error(`Cargo resolved other crates than the ones pinned: ${drifted.join("; ")}. Run "pnpm test:mesh-native --update-locks${target ? ` --target ${target}` : ""}" and review the change.`);
    status ||= 1;
  }
  if (withHost && status === 0) {
    directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-native-")));
    await chmod(directory, 0o700);
    const home = directory;
    host = await HostMesh.start(home, {
      relays: "none", bind: reach ? `0.0.0.0:0` : "127.0.0.1:0", name: "The proof's host", syncMs: 3_600_000,
      ...(serves ? {
        sessions: (authority, device) => new RunnerRuntime({
          directory: join(home, "mesh", "runner"), device,
          models: { manifest: () => Promise.resolve([model]), resolve: chosen => Promise.resolve({ models: runnerModels(chosen, true), provider: chosen.provider, modelId: chosen.modelId }) },
          runner: { allowFaux: true, unsandboxed: true },
        }, authority),
      } : {}),
    });
    const workspace = await host.logs.foundWorkspace("Proof team");
    let code = await host.logs.enrolCode();
    if (reach) {
      const decoded = decodeMeshCode(code);
      if (decoded?.kind !== "enrol") throw new Error("The host made no enrolment code");
      const port = decoded.address.direct?.[0]?.split(":").at(-1);
      code = encodeMeshCode({ ...decoded, address: { device: decoded.address.device, direct: [`${reach}:${port}`] } });
    }
    console.log(`A Pikibun host with iroh's Node.js binding listens at ${JSON.stringify(host.address())}, as person ${host.person}, with the workspace ${workspace}.`);
    status = await test(["tests/proof.test.tsx", "--filter", "reaches a Pikibun host"], { ...proof, code, relays: "none", ...(reach ? {} : { bind: "127.0.0.1:0" }), ...(serves ? { session: SESSION } : {}) });
    if (status !== 0) throw new Error("The app's proof against the host failed");
    const { state } = await host.logs.me();
    const device = state.devices.find(item => item.kind === "app");
    if (!device) throw new Error("The host's own log lists no app device after the proof");
    if (!device.address) throw new Error("The host's log doesn't say where the app is reached: it never took the operation the app signed");
    const hosted = await host.sessions.hosted(workspace);
    if (serves && !hosted.some(session => session.title === SESSION)) throw new Error("The host keeps no session the app started");
    console.log(`The host's log lists the app ${device.key} ("${device.name}"), reached at ${JSON.stringify(device.address)}${serves ? `, and the host keeps ${hosted.length} session of that workspace` : ""}.`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  status ||= 1;
} finally {
  await host?.close().catch(() => {});
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
process.exit(status);
