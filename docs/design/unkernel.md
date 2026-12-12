# unkernel as a sandbox: investigation and benchmark

Status: investigation only; nothing in Pikibun uses unkernel. Discussion: issue #576.

[unkernel](https://github.com/pithings/unkernel) (`npm i unkernel`) is the Linux 7.3 kernel compiled to WebAssembly,
with unmodified aarch64 user programs run on an emulated CPU (with a JIT) inside the kernel. It boots Alpine or Debian in
Node or a browser. This note records whether it could be another sandbox for sessions, on hosts or in browsers
(phones included), and the benchmark behind the answer. The scripts are in
[`scripts/unkernel-bench`](../../scripts/unkernel-bench).

## Findings

- **As a host sandbox backend (Node SDK): worth a prototype.** It would give a real isolation boundary where the host
  has no bubblewrap (macOS, native Windows, Linux without user namespaces). The runner's `HelperBackend`
  (`apps/runner/src/helper-workspace.ts`), which `SeatbeltBackend` and `WindowsBackend` use, fits:
  - one machine per session, with `helper.py` running under the guest's own `python3`;
  - the worktree on an ext4 data disk, or the session folder mounted over 9p;
  - egress through a custom `NetBackend` (`connect` and `lookup`) to the session's egress proxy. The backend owns name
    lookup, so the workspace's network policy can still go by hostname.

  The costs:
  - the guest is aarch64 only, so the host's own node, python and git can't be mounted in; tools come from the distro;
  - CPU-bound work is 10-35x slower than native (below);
  - the GPU, browser, desktop and tunnel features need reworking.

  `tests/sandbox-conformance.test.ts` would measure the fit.
- **As a session sandbox in any browser: not a fit today.**
  - It needs JSPI: Chrome/Edge 137+ (desktop and Android), Firefox 153+, and Safari 27+ on macOS or any browser on
    iOS/iPadOS 27.
  - Phones freeze background tabs, so a session would stop whenever the screen locks or the user switches apps.
  - iOS can kill a page under memory pressure and reload it without warning.
  - The browser's network needs a Wisp server (TCP over WebSocket): no UDP, and no half-close.
  - The agent still needs a host: either the connector runs inside the tab, far too slow, or tool calls are relayed to
    the tab, a new protocol.

  A narrower use that could work: an in-tab scratch environment (git, Python, scripts, `vm.fetch` previews) while the
  tab is open.
- **What the published claims mean.**
  - Syscalls, process creation and I/O are close to native: forks match native, and git clone and status run at native
    speed.
  - The large speedups in posts (for example trynix's "2x to 32x faster") compare unkernel with qemu-wasm, not native.
- **Use Debian.** Alpine's busybox `sort` and `sha256sum` were 9-12x slower than Debian's coreutils, and its musl Node
  starts slower.

## Benchmark (2026-11-29)

**Setup:**
- unkernel `0.2.0-261128-df6d726` under Node 26.13 on an Intel i5-12400 (12 threads), Linux x86-64.
- Each configuration boots a fresh machine with 3 GiB of memory, JIT on (the default) and host sockets for the network
  (`directBackend`).
- Four CPUs use the bundle's SMP kernel (`smpKernelFromBundle`) in worker threads.
- Times are the host's wall clock around `vm.exec`, in seconds, one run each.
- Native is the same command run by the host's `/bin/sh`.

| Workload | Native | Debian 1 CPU | Debian 4 CPUs | Alpine 1 CPU | Best vs native |
|---|---:|---:|---:|---:|---:|
| fork 500 subshells | 0.12 | 0.12 | 0.19 | 0.15 | 1.0x |
| exec `/bin/true` x200 | 0.10 | 0.28 | 0.35 | 0.26 | 2.6x |
| shell loop 300k | 0.65 | 6.83 | 8.82 | 11.35 | 10x |
| `seq 300000 \| sort -rn` | 0.05 | 1.21 | 1.51 | 14.27 | 24x |
| gzip + gunzip | 0.06 | 0.59 | 0.66 | 1.48 | 10x |
| sha256 of 64 MiB | 0.07 | 0.38 | 0.44 | 3.31 | 5.4x |
| 4x sha256 of 64 MiB in parallel | 0.07 | 1.50 | 0.73 | 12.61 | 10x |
| `python3 -c pass` | 0.01 | 0.24 | 0.24 | 0.25 | 0.24 s absolute |
| Python `sum(range(10M))` | 0.13 | 1.23 | 1.45 | 1.54 | 9.5x |
| `node -e 0` | 0.07 | 0.29 | 0.36 | 0.57 | 4x |
| Node loop 1e8 | 0.78 | 10.62 | 13.77 | 10.92 | 14x |
| `npm --version` | 0.10 | 2.31 | 2.21 | 3.46 | 22x |
| `git clone --depth 1` sindresorhus/is | 2.43 | 2.56 | 2.70 | 2.27 | ~1x |
| `git clone --depth 1` expressjs/express | 2.15 | 2.37 | 2.61 | 2.12 | ~1x |
| `git status` (express) | 0.13 | 0.08 | 0.10 | 0.09 | ~1x |
| `npm install`, cold (531 packages) | 33.9 | 360 | 276 | 394 | 8x |
| `npm install`, warm cache | 9.2 | 294 | 199 | 331 | 22x |
| `npm install --offline` | 9.4 | 212 | 173 | 232 | 18x |
| `npx tsc --version` | 0.38 | 10.3 | 8.4 | 12.5 | 22x |
| `tsc --noEmit` (is) | 0.88 | 54.9 | 30.1 | 59.0 | 34x |

**One-time setup inside the guest:**
- Debian: `apt-get update` 18 s, `apt-get install git python3` 59 s, and Node's official glibc build (through the
  guest's `node` installer) 14 s.
- Alpine: `apk add git python3 nodejs npm` 15 s.
- Boot to the first command: 2.2 s for Debian with a cached image (the first run downloads 57 MB), and 5.3 s for Alpine.

**How to read it:**
- `npm install --offline` is still 18x native, so npm's slowness is CPU (JavaScript on the emulated CPU, much of it
  start-up code that never reaches the JIT), not the network.
- Four CPUs halved the time for parallel work and helped npm and tsc (Node's helper threads), but single-threaded loops
  ran slightly slower.
- An earlier run (build `0.2.0-261127-3b71fa5`, Alpine, one CPU, the kernel on Node's main thread) was 30-45% slower on
  npm and tsc.

The raw numbers are in `scripts/unkernel-bench/results/`.

## Running it

```sh
cd scripts/unkernel-bench
npm install
node native.mjs                     # the host's own numbers
DISTRO=debian CPUS=4 node bench.mjs # or DISTRO=alpine, CPUS=1
```

Each run writes `results/<distro>-<cpus>cpu.json` (or `results/native.json`).

**Notes on the scripts:**
- `bench.mjs` reaches the SMP kernel through the package's internal `dist/_chunks/cli-imports.mjs`, as unkernel's own
  CLI does; the public SDK doesn't export `smpKernelFromBundle`. A new unkernel version may move it.
- The guest needs the network: Alpine's or Debian's mirrors, the npm registry and GitHub.
- A run takes 15-20 minutes, most of it the three `npm install`s.
