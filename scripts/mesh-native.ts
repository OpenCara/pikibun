import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { edgeVerdicts } from "../apps/nsh-mesh/src/crypto-check.ts";
import { randomPeople, randomWorkspaces } from "../apps/nsh-mesh/src/random-logs.ts";
import { HostMesh } from "../apps/runner/src/mesh/host.ts";
import { RunnerRuntime } from "../apps/runner/src/mesh/runtime.ts";
import { runnerModels } from "../apps/runner/src/provider.ts";
import { decodeMeshCode, encodeMeshCode, type MeshModel } from "../packages/shared/src/mesh.ts";
import { nshBinary, nshComponent, RUST_WORKSPACES, rustWorkspace } from "./nsh.mjs";

const app = resolve("apps/nsh-mesh");
const crate = resolve("apps/nsh/ext/pikibun-mesh");
const SESSION = "Started from Native Shell";
const model: MeshModel = { provider: "faux", modelId: "faux-1", name: "Deterministic test provider" };
const locks = [["Cargo.lock", "Cargo.lock"], ["tui.Cargo.lock", "tui/Cargo.lock"]] as const;
const workspaces = Object.values(RUST_WORKSPACES);
const components: Record<string, string> = { tui: "tui", ios: "ios", "ios-simulator": "ios", android: "android", web: "web" };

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
  for (const workspace of workspaces) for (const [kept, used] of locks) {
    if (!existsSync(join(app, "locks", kept))) continue;
    await mkdir(dirname(join(app, workspace, used)), { recursive: true });
    await copyFile(join(app, "locks", kept), join(app, workspace, used));
  }
}

async function driftedLocks(): Promise<string[]> {
  const drifted: string[] = [];
  for (const workspace of workspaces) for (const [kept, used] of locks) {
    if (!existsSync(join(app, workspace, used))) continue;
    const pinned = existsSync(join(app, "locks", kept)) ? normal(await readFile(join(app, "locks", kept), "utf8")) : "";
    if (normal(await readFile(join(app, workspace, used), "utf8")) !== pinned) drifted.push(`apps/nsh-mesh/${workspace}/${used} is not apps/nsh-mesh/locks/${kept}`);
  }
  return drifted;
}

async function keepLocks(workspace: string): Promise<void> {
  await mkdir(join(app, "locks"), { recursive: true });
  for (const [kept, used] of locks) if (existsSync(join(app, workspace, used))) await copyFile(join(app, workspace, used), join(app, "locks", kept));
}

async function toolchain(): Promise<string> {
  const channel = /^channel = "([0-9.]+)"$/m.exec(await readFile(join(crate, "rust-toolchain.toml"), "utf8"))?.[1];
  if (!channel) throw new Error("apps/nsh/ext/pikibun-mesh/rust-toolchain.toml names no version of Rust");
  const pinned = /^iroh = \{ version = "=([0-9.]+)"/m.exec(await readFile(join(crate, "Cargo.toml"), "utf8"))?.[1];
  const named = /^const IROH: &str = "([0-9.]+)";$/m.exec(await readFile(join(crate, "src", "lib.rs"), "utf8"))?.[1];
  if (!pinned || pinned !== named) throw new Error(`apps/nsh/ext/pikibun-mesh pins iroh ${pinned ?? "at no exact version"} in Cargo.toml and names ${named ?? "none"} in src/lib.rs`);
  const found = spawnSync("rustc", ["--version"], { encoding: "utf8", env: { ...process.env, RUSTUP_TOOLCHAIN: channel } });
  if (found.status !== 0 || !found.stdout.includes(` ${channel} `)) {
    throw new Error(`The mesh's Rust module is built with Rust ${channel} (rustup toolchain install ${channel} --profile minimal, from https://rustup.rs): ${(found.stderr || found.stdout || "no rustc on the PATH").trim().split("\n")[0]}`);
  }
  return channel;
}

async function nsh(args: string[], env: Record<string, string>): Promise<number> {
  const bin: string = await nshBinary();
  const child = spawn(bin, args, { cwd: app, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, NO_COLOR: "1", ...env } });
  return await new Promise<number>((done, fail) => { child.on("error", fail); child.on("exit", status => done(status ?? 1)); });
}

async function locked(work: () => Promise<number>, again: string, workspace: string): Promise<number> {
  await rm(join(app, workspace, "Cargo.toml"), { force: true });
  if (!updateLocks) await seedLocks();
  let status = await work();
  if (status === 0 && !existsSync(join(app, workspace, "Cargo.toml"))) {
    console.error(`Native Shell didn't build the proof's Rust in apps/nsh-mesh/${workspace}, where its crates are pinned. Find where it builds them now, and correct rustWorkspace in scripts/nsh.mjs.`);
    return 1;
  }
  if (updateLocks) await keepLocks(workspace);
  const drifted = updateLocks ? [] : await driftedLocks();
  if (drifted.length) {
    console.error(`Cargo resolved other crates than the ones pinned: ${drifted.join("; ")}. Run "pnpm test:mesh-native --update-locks${again}" and review the change.`);
    status ||= 1;
  }
  return status;
}

async function packaged(platform: string, rust: string): Promise<number> {
  if (components[platform]) await nshComponent(components[platform], { required: true });
  const out = resolve(option(args, "--out") ?? join(app, ".nsh", "packages", platform));
  await rm(out, { recursive: true, force: true });
  const began = Date.now();
  const status = await locked(() => nsh(["package", "App.tsx", "--target", platform, "--out", out, ...args], { RUSTUP_TOOLCHAIN: rust }), ` --package ${platform}`, rustWorkspace(["package"]));
  if (status !== 0) return status;
  console.log(`Packaged for ${platform} in ${Math.round((Date.now() - began) / 1000)} s. Its files of 1 MiB and more:`);
  for (const entry of await readdir(out, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const { size } = await stat(path);
    if (size >= 1024 * 1024) console.log(`  ${String(size).padStart(10)}  ${path.slice(out.length + 1)}`);
  }
  return 0;
}

const args = process.argv.slice(2);
const target = option(args, "--target");
const platform = option(args, "--package");
const seeds = Number(option(args, "--seeds") ?? 300);
const reach = option(args, "--reach");
const relays = option(args, "--relays") ?? "none";
const relayed = relays === "none" || relays === "default" ? relays : relays.split(",");
const withHost = !flag(args, "--no-host");
const appProof = flag(args, "--app");
const updateLocks = flag(args, "--update-locks");
if (!Number.isSafeInteger(seeds) || seeds < 0) throw new Error("--seeds takes a count");

async function hosted(name: string, relaying: typeof relayed): Promise<{ host: HostMesh; directory: string }> {
  const home = await realpath(await mkdtemp(join(tmpdir(), "mesh-native-")));
  await chmod(home, 0o700);
  const starting = HostMesh.start(home, {
    relays: relaying, bind: reach ? `0.0.0.0:0` : "127.0.0.1:0", name, syncMs: 3_600_000,
    sessions: (authority, device) => new RunnerRuntime({
      directory: join(home, "mesh", "runner"), device,
      models: { manifest: () => Promise.resolve([model]), resolve: chosen => Promise.resolve({ models: runnerModels(chosen, true), provider: chosen.provider, modelId: chosen.modelId }) },
      runner: { allowFaux: true, unsandboxed: true },
    }, authority),
  });
  return { host: await Promise.race([starting, new Promise<never>((_, reject) => { setTimeout(() => reject(new Error("The proof's host didn't start in 60 seconds")), 60_000).unref(); })]), directory: home };
}

async function appItself(rust: string): Promise<number> {
  const started = await hosted("The app's host", relayed);
  try {
    await started.host.logs.set("name", "Ada");
    const workspace = await started.host.logs.foundWorkspace("Analytical Engine");
    await started.host.sessions.share(workspace, true);
    const script = join(resolve("scripts"), "nsh.mjs");
    const tested = (file: string, given: Record<string, unknown>): Promise<number> => {
      const child = spawn(process.execPath, [script, "test", file, ...(target ? ["--target", target] : []), ...args], {
        stdio: ["ignore", "inherit", "inherit"],
        env: { ...process.env, NO_COLOR: "1", PIKIBUN_NSH_MESH: "1", RUSTUP_TOOLCHAIN: rust, PIKIBUN_MESH_APP: JSON.stringify(given), ...(updateLocks ? { PIKIBUN_NSH_UPDATE_LOCKS: "1" } : {}) },
      });
      return new Promise<number>((done, fail) => { child.on("error", fail); child.on("exit", code => done(code ?? 1)); });
    };
    const built = await tested("tests/mesh-engine.test.tsx", { built: true });
    if (built !== 0) return built;
    const stored = await tested("tests/mesh-storage.test.tsx", {});
    if (stored !== 0) return stored;
    const code = await started.host.logs.enrolCode();
    const said = "TEST_IDENTITY from the app on Native Shell";
    const starts = process.platform !== "win32";
    const given = { code, workspace: "Analytical Engine", host: "The app's host", ...(starts ? { said, answer: "This is not an LLM." } : {}) };
    const ended = await tested("tests/mesh-engine.test.tsx", given);
    if (ended !== 0) return ended;
    const { person, state } = await started.host.logs.me();
    const apps = state.devices.filter(item => item.kind === "app");
    if (apps.length !== 1) throw new Error(`The host's log lists ${apps.length} app devices after the app's own proof, where the app enrolled itself once`);
    if (!starts) {
      console.log(`The app itself enrolled as ${apps[0]!.key} ("${apps[0]!.name}") and showed its person's workspace and host. A host on Windows starts no session without its sandbox, so none was started.`);
      return 0;
    }
    const kept = await started.host.sessions.hosted(person);
    if (kept.length !== 1) throw new Error(`The host keeps ${kept.length} of its person's personal sessions, where the app started one there, the first place it offers`);
    if ((await started.host.sessions.hosted(workspace)).length) throw new Error("The host keeps a session of the workspace, where the app started it among its person's personal sessions");
    console.log(`The app itself enrolled as ${apps[0]!.key} ("${apps[0]!.name}") and started "${kept[0]!.title}" among its person's personal sessions on the host.`);
    return 0;
  } finally {
    await started.host.close().catch(() => {});
    await rm(started.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

let status = 1;
let host: HostMesh | undefined;
let directory: string | undefined;
try {
  const rust = await toolchain();
  if (appProof) process.exit(await appItself(rust));
  if (platform) process.exit(await packaged(platform, rust));
  const started = Date.now();
  const people = await randomPeople(seeds);
  const workspaces = await randomWorkspaces(seeds);
  console.log(`Node.js settled ${seeds} random logs of people as ${people.digest} and of workspaces as ${workspaces.digest}, in ${Date.now() - started} ms.`);
  const edges = await edgeVerdicts();
  console.log(`Node.js verifies twelve signatures that implementations of Ed25519 disagree on as ${edges}.`);
  const proof: Record<string, unknown> = { seeds, sockets: withHost, expected: { people: people.digest, workspaces: workspaces.digest, edges } };
  const starts = process.platform !== "win32";
  const test = (more: string[], given: Record<string, unknown>) => nsh(["test", ...more, ...(target ? ["--target", target] : []), ...args], { PIKIBUN_MESH_PROOF: JSON.stringify(given), RUSTUP_TOOLCHAIN: rust });
  if (target && components[target]) await nshComponent(components[target]);
  status = await locked(async () => (target ? 0 : await nsh(["check"], { RUSTUP_TOOLCHAIN: rust })) || await test(target ? ["tests/proof.test.tsx"] : [], proof), target ? ` --target ${target}` : "", rustWorkspace(["test"]));
  if (withHost && status === 0) {
    directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-native-")));
    await chmod(directory, 0o700);
    const home = directory;
    const starting = HostMesh.start(home, {
      relays: relayed, bind: reach ? `0.0.0.0:0` : "127.0.0.1:0", name: "The proof's host", syncMs: 3_600_000,
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(home, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([model]), resolve: chosen => Promise.resolve({ models: runnerModels(chosen, true), provider: chosen.provider, modelId: chosen.modelId }) },
        runner: { allowFaux: true, unsandboxed: true },
      }, authority),
    });
    host = await Promise.race([starting, new Promise<never>((_, reject) => { setTimeout(() => reject(new Error("The proof's host didn't start in 60 seconds")), 60_000).unref(); })]);
    const workspace = await host.logs.foundWorkspace("Proof team");
    for (let waited = 0; relays !== "none" && !host.address().relay; waited += 250) {
      if (waited >= 30_000) throw new Error("The host reached no relay in 30 seconds");
      await new Promise(resolve => { setTimeout(resolve, 250); });
    }
    const running = host;
    const offered = async () => {
      const code = await running.logs.enrolCode();
      const decoded = decodeMeshCode(code);
      if (decoded?.kind !== "enrol") throw new Error("The host made no enrolment code");
      const port = decoded.address.direct?.[0]?.split(":").at(-1);
      if (decoded.address.relay) return encodeMeshCode({ ...decoded, address: { device: decoded.address.device, relay: decoded.address.relay } });
      return reach ? encodeMeshCode({ ...decoded, address: { device: decoded.address.device, direct: [`${reach}:${port}`] } }) : code;
    };
    const [code, shared] = [await offered(), await offered()];
    console.log(`A Pikibun host with iroh's Node.js binding listens at ${JSON.stringify(host.address())}, as person ${host.person}, with the workspace ${workspace}.`);
    status = await test(["tests/proof.test.tsx", "--filter", "reaches a Pikibun host"], { ...proof, code, shared, relays: relayed, ...(reach || relays !== "none" ? {} : { bind: "127.0.0.1:0" }), ...(starts ? { session: SESSION } : {}) });
    if (status !== 0) throw new Error("The app's proof against the host failed");
    const { state } = await host.logs.me();
    const devices = state.devices.filter(item => item.kind === "app");
    if (devices.length !== 2) throw new Error(`The host's own log lists ${devices.length} app devices after the proof, where the app enrolled two`);
    if (devices.some(device => device.address)) throw new Error("The host's log says where an app is reached, which only a host signs");
    if (state.settings["proof.signed"] === undefined || state.settings.name !== "Proof") throw new Error("The host's log lacks an operation the app signed: it never took it");
    const hosted = await host.sessions.hosted(workspace);
    for (const title of starts ? [SESSION, `${SESSION}, by the shared client`] : []) {
      if (!hosted.some(session => session.title === title)) throw new Error(`The host keeps no session "${title}", which the app started`);
    }
    console.log(`The host's log lists the app's two devices, ${devices.map(device => `${device.key} ("${device.name}") `).join(" and ")}, with what each signed, and the host keeps ${hosted.length} sessions of that workspace.`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  status ||= 1;
} finally {
  await host?.close().catch(() => {});
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
process.exit(status);
