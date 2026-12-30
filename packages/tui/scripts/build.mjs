#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { NSH_TUI_HOSTS, NSH_VERSION, TUI_PACKAGE_HOSTS, unpackPinned } from "../../../scripts/nsh.mjs";
import { glibcTooNew, hostFile, hostOf } from "./binary.mjs";
import { buildHost } from "./host.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repository = path.resolve(root, "..", "..");
export const APP_ID = "com.pikibun.tui";
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/;
const usage = `Usage: node packages/tui/scripts/build.mjs [--version 1.2.3] [--hosts current|all|linux-x64,...] [--built <dir> | --prebuilt] [--app <nsh build output>] [--out <dir>]

Builds the npm packages of Pikibun's terminal app into <out> (packages/tui/dist): tui/, @pikibun/tui with the launcher
and the app's bundle, and hosts/<platform>-<arch>/, @pikibun/tui-<platform>-<arch> with the terminal host for that
computer: Native Shell ${NSH_VERSION}'s, built with the mesh's module (iroh), which the app reaches its person's
devices and hosts by.

  --built <dir>   The hosts as packages/tui/scripts/host.mjs built them, each on a computer of its kind
                  (<dir>/<platform>-<arch>/nsh-tui-host). Without it, this computer's host is built here, which takes
                  the Rust toolchain, and no other host can be packed.
  --prebuilt      Native Shell's own hosts instead, checked against the SHA-256 scripts/nsh.mjs pins, and a bundle
                  that loads no module. That app starts and reaches nothing: it is for checking the packages alone.
`;

const { values } = parseArgs({
  options: {
    version: { type: "string" },
    hosts: { type: "string", default: "current" },
    app: { type: "string" },
    built: { type: "string" },
    prebuilt: { type: "boolean" },
    out: { type: "string", default: path.join(root, "dist") },
    help: { type: "boolean" },
  },
});
if (values.help) {
  process.stdout.write(usage);
  process.exit(0);
}

const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const version = values.version ?? manifest.version;
if (!VERSION.test(version)) throw new Error(`Not a semantic version: ${JSON.stringify(version)}.\n${usage}`);
const allHosts = [...TUI_PACKAGE_HOSTS];
const current = `${process.platform}-${process.arch}`;
const hosts = values.hosts === "all" ? allHosts : values.hosts === "current" ? [current] : values.hosts.split(",").map(host => host.trim()).filter(Boolean);
for (const host of hosts) if (!allHosts.includes(host)) throw new Error(`The terminal app has no package for ${host} (${allHosts.join(", ")}).`);
if (values.built && values.prebuilt) throw new Error(`--built and --prebuilt can't both be given.\n${usage}`);
const out = path.resolve(values.out);
const built = values.built ? path.resolve(values.built) : null;
if (built && (built === out || built.startsWith(`${out}${path.sep}`))) throw new Error(`--built ${built} is inside --out ${out}, which is emptied first`);
if (!built && !values.prebuilt && hosts.some(host => host !== current)) {
  throw new Error(`Only this computer's host (${current}) is built here: build the others with packages/tui/scripts/host.mjs on computers of their kind and pass --built, or --prebuilt for Native Shell's own.`);
}
rmSync(out, { recursive: true, force: true });

const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const [platformOf, archOf] = [host => host.split("-")[0], host => host.split("-")[1]];

function appBundle() {
  if (values.app) return path.resolve(values.app);
  const staging = path.join(out, ".nsh-build");
  const made = spawnSync(process.execPath, [path.join(repository, "scripts", "nsh.mjs"), "build", "App.tsx", "--release", "--out", staging],
    { cwd: repository, stdio: "inherit", env: { ...process.env, PIKIBUN_NSH_MESH: values.prebuilt ? "0" : "1" } });
  if (made.error) throw made.error;
  if (made.status !== 0) throw new Error(`nsh build exited with ${made.status}`);
  return staging;
}

async function mainPackage() {
  const target = path.join(out, "tui");
  const built = await appBundle();
  for (const needed of ["bundle.js", "capabilities.json"]) {
    if (!existsSync(path.join(built, needed))) throw new Error(`${built} has no ${needed}: is it what nsh build wrote?`);
  }
  mkdirSync(path.join(target, "app"), { recursive: true });
  for (const name of readdirSync(built)) {
    if (name.endsWith(".nshc")) continue;
    cpSync(path.join(built, name), path.join(target, "app", name), { recursive: true });
  }
  writeJson(path.join(target, "app", "app.json"), { id: APP_ID, name: "Pikibun" });
  if (!values.app) rmSync(built, { recursive: true, force: true });
  await build({
    entryPoints: [path.join(root, "src", "bin.ts")], outfile: path.join(target, "bin", "pikibun-tui.js"), bundle: true,
    platform: "node", format: "esm", target: "node18", banner: { js: "#!/usr/bin/env node" }, logLevel: "warning",
  });
  chmodSync(path.join(target, "bin", "pikibun-tui.js"), 0o755);
  const published = { ...manifest };
  delete published.scripts;
  writeJson(path.join(target, "package.json"), {
    ...published, version,
    optionalDependencies: Object.fromEntries(allHosts.map(host => [`@pikibun/tui-${host}`, version])),
  });
  cpSync(path.join(root, "README.md"), path.join(target, "README.md"));
  cpSync(path.join(repository, "LICENSE"), path.join(target, "LICENSE"));
  return target;
}

async function prebuiltHost(host, file) {
  const partial = path.join(out, `.${host}.partial`);
  await unpackPinned(NSH_TUI_HOSTS[host], partial, `the terminal host for ${host}`);
  const runtime = path.join(partial, "nsh", "runtime", "tui");
  const binary = ["nsh-tui-host", "nsh-tui-host.exe"].find(name => existsSync(path.join(runtime, name)));
  if (!binary) throw new Error(`${NSH_TUI_HOSTS[host]} holds no nsh/runtime/tui/nsh-tui-host`);
  if (hostFile(host) !== binary) throw new Error(`${NSH_TUI_HOSTS[host]} holds ${binary}, where ${hostFile(host)} was expected for ${host}`);
  cpSync(path.join(runtime, binary), file);
  rmSync(partial, { recursive: true, force: true });
}

function builtHost(host, file, from) {
  const made = path.join(from, host, hostFile(host));
  if (!existsSync(made)) throw new Error(`${made} isn't there: packages/tui/scripts/host.mjs builds it on a computer of its kind (${host}).`);
  const kind = hostOf(made);
  if (kind !== host) throw new Error(`${made} is built for ${kind ?? "a computer this doesn't know"}, not for ${host}`);
  const tooNew = host.startsWith("linux-") ? glibcTooNew(made) : null;
  if (tooNew) throw new Error(tooNew);
  cpSync(made, file);
}

async function hostPackage(host, from) {
  const target = path.join(out, "hosts", host);
  const file = path.join(target, "bin", hostFile(host));
  mkdirSync(path.dirname(file), { recursive: true });
  if (from) builtHost(host, file, from);
  else await prebuiltHost(host, file);
  chmodSync(file, 0o755);
  const what = from
    ? `Native Shell ${NSH_VERSION}'s nsh-tui-host, built with Pikibun's mesh module (iroh)`
    : `Native Shell ${NSH_VERSION}'s nsh-tui-host`;
  writeJson(path.join(target, "package.json"), {
    name: `@pikibun/tui-${host}`, version,
    description: `The terminal host of Pikibun's terminal app (@pikibun/tui) for ${host}: ${what}.`,
    license: "Apache-2.0", homepage: manifest.homepage, repository: manifest.repository,
    os: [platformOf(host)], cpu: [archOf(host)], files: ["bin", "README.md", "LICENSE"], preferUnplugged: true,
  });
  const origin = from
    ? `\`nsh-tui-host\`, built from the crates of [Native Shell](https://github.com/longbridge/nsh) ${NSH_VERSION}, under the Apache License 2.0 (LICENSE), with Pikibun's mesh module, which carries [iroh](https://github.com/n0-computer/iroh) (MIT or Apache License 2.0)`
    : `\`nsh-tui-host\` from [Native Shell](https://github.com/longbridge/nsh) ${NSH_VERSION}, as Native Shell publishes it, under the Apache License 2.0 (LICENSE)`;
  writeFileSync(path.join(target, "README.md"), `# @pikibun/tui-${host}\n\nThe terminal host that [@pikibun/tui](https://www.npmjs.com/package/@pikibun/tui) runs Pikibun's app in on ${host}: ${origin}. Install @pikibun/tui, not this package: npm picks this one for the computer it installs on.\n`);
  cpSync(path.join(root, "NSH-LICENSE"), path.join(target, "LICENSE"));
  return target;
}

const made = [await mainPackage()];
const from = values.prebuilt || !hosts.length ? null : built ?? path.join(out, ".hosts");
if (from && !built) buildHost(from);
for (const host of hosts) made.push(await hostPackage(host, from));
if (from && !built) rmSync(from, { recursive: true, force: true });
console.error(`Pikibun's terminal app ${version}, with Native Shell ${NSH_VERSION}${values.prebuilt ? ", which reaches nothing (--prebuilt)" : ""}:\n${made.map(dir => `  ${path.relative(process.cwd(), dir) || dir}`).join("\n")}`);
