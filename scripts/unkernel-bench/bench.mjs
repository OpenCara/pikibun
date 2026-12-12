import { createKernel, fetchDistro, directBackend } from "unkernel";
import { smpKernelFromBundle } from "./node_modules/unkernel/dist/_chunks/cli-imports.mjs";
import { readFileSync, writeFileSync } from "node:fs";

const DISTRO = process.env.DISTRO ?? "debian";
const CPUS = Number(process.env.CPUS ?? 1);
const pkg = JSON.parse(readFileSync(new URL("./node_modules/unkernel/package.json", import.meta.url), "utf8"));
const label = `${DISTRO} ${CPUS}cpu`;
const results = { version: pkg.version, distro: DISTRO, cpus: CPUS, setup: {}, bench: {} };

const t0 = performance.now();
const distro = await fetchDistro(DISTRO);
let opts = { distro, memoryMiB: 3072, net: directBackend() };
if (CPUS > 1) {
  const bytes = readFileSync(new URL("./node_modules/unkernel/dist/unkernel.wasm", import.meta.url));
  const smp = await smpKernelFromBundle(bytes);
  if (!smp) throw new Error("no SMP kernel in the bundle");
  opts = { distro, memoryMiB: 3072, cpus: CPUS, worker: true, kernel: await WebAssembly.compile(smp), net: { kind: "net", backend: { kind: "direct" } } };
}
const vm = await createKernel(opts);
const first = await vm.exec("true", []);
results.setup.boot = +((performance.now() - t0) / 1000).toFixed(2);
console.log(`[${label}] unkernel ${pkg.version}, booted in ${results.setup.boot}s (exit ${first.exitCode}), nproc:`, (await vm.exec("nproc", [])).stdout.trim());

async function sh(cmd, user) {
  const s = performance.now();
  const r = await vm.exec("sh", ["-c", cmd], user ? { user } : {});
  const secs = +((performance.now() - s) / 1000).toFixed(2);
  return { secs, code: r.exitCode, out: (r.stdout + r.stderr).trim() };
}
async function step(group, name, cmd, user) {
  const r = await sh(cmd, user);
  results[group][name] = r.code === 0 ? r.secs : `${r.secs} (exit ${r.code})`;
  console.log(`[${label}] ${group.padEnd(5)} ${String(r.secs).padStart(8)}s  ${name}${r.code ? `  EXIT ${r.code}: ${r.out.split("\n").slice(-4).join(" | ").slice(0, 400)}` : ""}`);
}

if (DISTRO === "alpine") {
  await step("setup", "enable community repo", "sed -n 1p /etc/apk/repositories | sed s/main/community/ >> /etc/apk/repositories", "root");
  await step("setup", "apk add git python3 nodejs npm", "apk add -q --no-progress git python3 nodejs npm", "root");
} else {
  await step("setup", "apt-get update", "apt-get update -qq", "root");
  await step("setup", "apt-get install git python3", "DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git python3 >/dev/null", "root");
  await step("setup", "node shim install (official glibc build)", "node -e 0 && node --version");
}
await sh("node --version && npm --version && git --version && python3 --version").then((r) => console.log(`[${label}] versions: ${r.out.replace(/\n/g, ", ")}`));

await step("bench", "fork 500 subshells", "i=0; while [ $i -lt 500 ]; do ( : ); i=$((i+1)); done");
await step("bench", "exec /bin/true x200", "i=0; while [ $i -lt 200 ]; do /bin/true; i=$((i+1)); done");
await step("bench", "shell loop 300k", "i=0; while [ $i -lt 300000 ]; do i=$((i+1)); done");
await step("bench", "seq 300k | sort -rn", "seq 300000 | sort -rn > /tmp/sorted");
await step("bench", "gzip+gunzip sorted", "gzip -c /tmp/sorted | gunzip -c > /dev/null");
await step("bench", "sha256 64 MiB", "head -c 67108864 /dev/zero | sha256sum");
await step("bench", "4x sha256 64 MiB in parallel", "for i in 1 2 3 4; do (head -c 67108864 /dev/zero | sha256sum >/dev/null) & done; wait");
await step("bench", "python3 -c pass", "python3 -c pass");
await step("bench", "python3 sum(range(10M))", "python3 -c 'print(sum(range(10_000_000)))'");
await step("bench", "node -e 0", "node -e 0");
await step("bench", "node loop 100M", "node -e 'let s=0; for (let i=0;i<1e8;i++) s+=i; console.log(s)'");
await step("bench", "npm --version", "npm --version");
await step("bench", "git clone sindresorhus/is", "rm -rf /tmp/is && git clone -q --depth 1 https://github.com/sindresorhus/is.git /tmp/is");
await step("bench", "git clone expressjs/express", "rm -rf /tmp/ex && git clone -q --depth 1 https://github.com/expressjs/express.git /tmp/ex");
await step("bench", "git status (express)", "cd /tmp/ex && git status --short | wc -l");
await step("bench", "npm install cold (is, 531 pkgs)", "cd /tmp/is && npm install --no-audit --no-fund --ignore-scripts --loglevel=error");
await step("bench", "npm install warm cache", "cd /tmp/is && rm -rf node_modules && npm install --no-audit --no-fund --ignore-scripts --loglevel=error");
await step("bench", "npm install --offline", "cd /tmp/is && rm -rf node_modules && npm install --offline --no-audit --no-fund --ignore-scripts --loglevel=error");
await step("bench", "npx tsc --version", "cd /tmp/is && npx tsc --version");
await step("bench", "tsc --noEmit (is)", "cd /tmp/is && ./node_modules/.bin/tsc --noEmit -p .");

writeFileSync(new URL(`./results/${DISTRO}-${CPUS}cpu.json`, import.meta.url), JSON.stringify(results, null, 2));
console.log(`[${label}] total ${((performance.now() - t0) / 1000).toFixed(0)}s`);
vm.write("poweroff\n");
setTimeout(() => process.exit(0), 500);
