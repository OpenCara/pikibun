import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const TARGET = "wasm32-unknown-unknown";
const NAME = "mesh_wasm";

export const pkgDirectory = join(here, "pkg");

function pinned() {
  const manifest = readFileSync(join(here, "Cargo.toml"), "utf8");
  const bindgen = /^wasm-bindgen = "=([0-9.]+)"$/m.exec(manifest)?.[1];
  const iroh = /^iroh = \{ version = "=([0-9.]+)"/m.exec(manifest)?.[1];
  const rust = /^channel = "([0-9.]+)"$/m.exec(readFileSync(join(here, "rust-toolchain.toml"), "utf8"))?.[1];
  if (!bindgen || !iroh || !rust) throw new Error("packages/mesh-wasm pins iroh and wasm-bindgen in Cargo.toml and Rust in rust-toolchain.toml");
  return { bindgen, iroh, rust };
}

function run(program, args, what) {
  const result = spawnSync(program, args, { cwd: here, stdio: "inherit" });
  if (result.error) throw new Error(`${what}: ${program} couldn't be started (${result.error.message})`);
  if (result.status !== 0) throw new Error(`${what} failed (${program} ended ${result.status ?? result.signal})`);
}

export function buildMeshWasm({ quiet = false } = {}) {
  const pins = pinned();
  const cargo = process.env.CARGO || "cargo";
  const bindgen = process.env.WASM_BINDGEN || "wasm-bindgen";
  let version;
  try { version = execFileSync(bindgen, ["--version"], { encoding: "utf8" }).trim(); }
  catch { version = ""; }
  if (version !== `wasm-bindgen ${pins.bindgen}`) {
    throw new Error(`packages/mesh-wasm needs wasm-bindgen ${pins.bindgen}, the version its crate pins${version ? `, and found ${version}` : ""}: `
      + `cargo install wasm-bindgen-cli --version ${pins.bindgen} --locked (or name it in WASM_BINDGEN)`);
  }
  run(cargo, ["build", "--release", "--locked", "--target", TARGET, ...(quiet ? ["--quiet"] : [])], "Compiling iroh to WebAssembly");
  rmSync(pkgDirectory, { recursive: true, force: true });
  mkdirSync(pkgDirectory, { recursive: true });
  run(bindgen, ["--target", "web", "--no-typescript", "--remove-name-section", "--remove-producers-section", "--out-dir", pkgDirectory, "--out-name", NAME,
    join(here, "target", TARGET, "release", "pikibun_mesh_wasm.wasm")], "Generating the WebAssembly module's JavaScript");
  const wasm = readFileSync(join(pkgDirectory, `${NAME}_bg.wasm`));
  const glue = statSync(join(pkgDirectory, `${NAME}.js`)).size;
  const built = {
    iroh: pins.iroh, wasmBindgen: pins.bindgen, rust: pins.rust,
    wasmBytes: wasm.length, wasmGzipBytes: gzipSync(wasm, { level: 9 }).length, wasmBrotliBytes: brotliCompressSync(wasm).length, glueBytes: glue,
  };
  writeFileSync(join(pkgDirectory, "built.json"), `${JSON.stringify(built, null, 2)}\n`);
  return built;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const built = buildMeshWasm();
    const kib = bytes => `${(bytes / 1024).toFixed(0)} KiB`;
    console.log(`iroh ${built.iroh} for a browser: ${kib(built.wasmBytes)} of WebAssembly (${kib(built.wasmGzipBytes)} gzipped, ${kib(built.wasmBrotliBytes)} with Brotli) and ${kib(built.glueBytes)} of JavaScript, in ${pkgDirectory}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
