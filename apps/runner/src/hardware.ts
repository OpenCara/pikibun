import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { arch, availableParallelism, cpus, freemem, loadavg, release, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gpuVendors, hardwareLimits, parseHardware, type GpuVendor, type HostGpu, type HostHardware } from "../../../packages/shared/src/hardware.js";
import { hostProgram } from "./program-path.js";

const PROBE_TIMEOUT_MS = 5000;
const PROBE_OUTPUT_BYTES = 256 * 1024;
const MiB = 1024 * 1024;
const LOAD_EVERY_MS = 10_000;
const LOAD_FIRST_MS = 500;
const LOAD_MINUTES = [1, 5, 15] as const;
const CARD = /^card\d{1,4}$/;
const PCI_VENDORS: Record<string, GpuVendor> = { "0x10de": "nvidia", "0x1002": "amd", "0x1022": "amd", "0x8086": "intel", "0x106b": "apple" };
const WSL_NVIDIA_SMI = "/usr/lib/wsl/lib/nvidia-smi";

export type ProbeRun = (file: string, args: string[]) => Promise<string>;

export interface HardwareProbeOptions {
  root?: string;
  platform?: NodeJS.Platform;
  run?: ProbeRun;
}

function runProgram(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(hostProgram(file), args, { timeout: PROBE_TIMEOUT_MS, maxBuffer: PROBE_OUTPUT_BYTES, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
      if (error) reject(error); else resolve(stdout);
    });
  });
}

export function cleanText(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, hardwareLimits.text) : "";
}

function vendorOf(text: string): GpuVendor {
  const lower = text.toLowerCase();
  return lower.includes("nvidia") ? "nvidia" : lower.includes("amd") || lower.includes("radeon") || lower.includes("ati ") ? "amd"
    : lower.includes("intel") ? "intel" : lower.includes("apple") ? "apple" : "other";
}

function readText(path: string): string | undefined {
  try { return readFileSync(path, "utf8").trim(); } catch { return undefined; }
}

export function sysfsGpus(root = "/"): HostGpu[] {
  const drm = join(root, "sys/class/drm");
  let names: string[];
  try { names = readdirSync(drm).filter(name => CARD.test(name)).sort(); } catch { return []; }
  const seen = new Set<string>();
  const gpus: HostGpu[] = [];
  for (const name of names) {
    const device = join(drm, name, "device");
    let real: string;
    try { real = realpathSync(device); } catch { continue; }
    if (seen.has(real)) continue;
    seen.add(real);
    const vendorId = readText(join(device, "vendor"))?.toLowerCase();
    const vendor: GpuVendor = (vendorId ? PCI_VENDORS[vendorId] : undefined) ?? "other";
    const vram = Number(readText(join(device, "mem_info_vram_total")));
    const product = cleanText(readText(join(device, "product_name")));
    gpus.push({ vendor, ...(product ? { name: product } : {}), ...(Number.isSafeInteger(vram) && vram > 0 ? { memoryBytes: vram } : {}) });
  }
  return gpus;
}

export function parseNvidiaSmi(output: string): HostGpu[] {
  return output.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const [name, memory] = line.split(",").map(part => part.trim());
    const mib = Number(memory);
    const label = cleanText(name);
    return { vendor: "nvidia" as const, ...(label ? { name: label } : {}), ...(Number.isFinite(mib) && mib > 0 ? { memoryBytes: Math.round(mib * MiB) } : {}) };
  });
}

export function parseSystemProfiler(output: string): HostGpu[] {
  let value: unknown;
  try { value = JSON.parse(output); } catch { return []; }
  const items = (value as { SPDisplaysDataType?: unknown })?.SPDisplaysDataType;
  if (!Array.isArray(items)) return [];
  return items.filter(item => item && typeof item === "object").map(item => {
    const entry = item as Record<string, unknown>;
    const name = cleanText(entry.sppci_model ?? entry._name);
    const vendor = vendorOf(`${cleanText(entry.spdisplays_vendor)} ${name}`);
    const vram = /^(\d+(?:\.\d+)?)\s*(MB|GB)$/i.exec(cleanText(entry.spdisplays_vram ?? entry.spdisplays_vram_shared));
    const memoryBytes = vram ? Math.round(Number(vram[1]) * (vram[2]!.toUpperCase() === "GB" ? 1024 : 1) * MiB) : undefined;
    return { vendor, ...(name ? { name } : {}), ...(memoryBytes ? { memoryBytes } : {}) };
  });
}

export async function probeGpus(options: HardwareProbeOptions = {}): Promise<HostGpu[]> {
  const root = options.root ?? "/";
  const platform = options.platform ?? process.platform;
  const run = options.run ?? runProgram;
  const attempt = async (file: string, args: string[]) => { try { return await run(file, args); } catch { return undefined; } };
  if (platform === "darwin") {
    const output = await attempt("system_profiler", ["SPDisplaysDataType", "-json"]);
    return output ? parseSystemProfiler(output).slice(0, hardwareLimits.gpus) : [];
  }
  const nvidiaArgs = ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"];
  let nvidia: HostGpu[] = [];
  for (const file of platform === "linux" && existsSync(join(root, WSL_NVIDIA_SMI.slice(1))) ? [WSL_NVIDIA_SMI, "nvidia-smi"] : ["nvidia-smi"]) {
    const output = await attempt(file, nvidiaArgs);
    if (output) { nvidia = parseNvidiaSmi(output); break; }
  }
  const found = platform === "linux" ? sysfsGpus(root) : [];
  const gpus = nvidia.length ? [...nvidia, ...found.filter(gpu => gpu.vendor !== "nvidia")] : found;
  if (!gpus.length && platform === "linux" && existsSync(join(root, "dev/dxg"))) gpus.push({ vendor: "microsoft" });
  return gpus.filter(gpu => gpuVendors.includes(gpu.vendor)).slice(0, hardwareLimits.gpus);
}

function isWsl(root: string): boolean {
  return /microsoft|wsl/i.test(readText(join(root, "proc/sys/kernel/osrelease")) ?? "");
}

export function parseVmStat(output: string): number | undefined {
  const page = Number(/page size of (\d+) bytes/.exec(output)?.[1]);
  const pages = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)\\.?$`, "m").exec(output)?.[1]);
  const available = (pages("Pages free") + pages("File-backed pages") + pages("Pages purgeable")) * page;
  return Number.isSafeInteger(available) && available > 0 ? available : undefined;
}

export interface CpuTimes { cpus: number; busy: number; total: number }

function cpuTimes(): CpuTimes {
  const all = cpus();
  const sum = (key: "user" | "nice" | "sys" | "irq" | "idle") => all.reduce((total, cpu) => total + cpu.times[key], 0);
  const busy = sum("user") + sum("nice") + sum("sys") + sum("irq");
  return { cpus: all.length, busy, total: busy + sum("idle") };
}

export class CpuLoad {
  readonly #samples: (CpuTimes & { at: number })[] = [];

  constructor(private readonly read: () => CpuTimes = cpuTimes, private readonly now: () => number = () => performance.now(), private readonly wait: (ms: number) => Promise<unknown> = delay) {
    this.sample();
  }

  watch(): this {
    setInterval(() => this.sample(), LOAD_EVERY_MS).unref();
    return this;
  }

  sample(): void {
    const at = this.now();
    this.#samples.push({ ...this.read(), at });
    while (this.#samples.length > 2 && this.#samples[1]!.at <= at - LOAD_MINUTES[2] * 60_000) this.#samples.shift();
  }

  async load(): Promise<[number, number, number]> {
    if (this.now() - this.#samples[0]!.at < LOAD_FIRST_MS) await this.wait(LOAD_FIRST_MS);
    this.sample();
    const last = this.#samples.at(-1)!;
    return LOAD_MINUTES.map(minutes => {
      const from = this.#samples.findLast(item => item.at <= last.at - minutes * 60_000) ?? this.#samples[0]!;
      const total = last.total - from.total;
      return total > 0 ? Math.round(Math.min(1, Math.max(0, (last.busy - from.busy) / total)) * last.cpus * 100) / 100 : 0;
    }) as [number, number, number];
  }
}

export class HardwareProbe {
  #gpus?: Promise<HostGpu[]>;
  readonly #cpuLoad?: CpuLoad;

  constructor(private readonly dataDir: string, private readonly options: HardwareProbeOptions = {}) {
    if ((options.platform ?? process.platform) === "win32") this.#cpuLoad = new CpuLoad().watch();
  }

  async #freeMemory(platform: NodeJS.Platform): Promise<number> {
    const output = platform === "darwin" ? await (this.options.run ?? runProgram)("vm_stat", []).catch(() => undefined) : undefined;
    return (output === undefined ? undefined : parseVmStat(output)) ?? freemem();
  }

  async report(): Promise<HostHardware> {
    const platform = this.options.platform ?? process.platform;
    const root = this.options.root ?? "/";
    this.#gpus ??= probeGpus(this.options).catch(() => []);
    const gpus = await this.#gpus;
    let disk: { diskBytes: number; freeDiskBytes: number } | undefined;
    try {
      const stats = await statfs(this.dataDir);
      const diskBytes = Number(stats.blocks) * Number(stats.bsize);
      const freeDiskBytes = Number(stats.bavail) * Number(stats.bsize);
      if (Number.isSafeInteger(diskBytes) && Number.isSafeInteger(freeDiskBytes) && freeDiskBytes <= diskBytes) disk = { diskBytes, freeDiskBytes };
    } catch { }
    const memoryBytes = totalmem();
    const load = this.#cpuLoad ? await this.#cpuLoad.load() : loadavg().map(value => Math.round(Math.max(0, value) * 100) / 100) as [number, number, number];
    return parseHardware({
      platform, release: cleanText(release()), arch: arch(), ...(platform === "linux" && isWsl(root) ? { wsl: true } : {}),
      cpuModel: cleanText(cpus()[0]?.model), cpus: Math.max(1, availableParallelism()),
      memoryBytes, freeMemoryBytes: Math.min(await this.#freeMemory(platform), memoryBytes), ...(disk ?? {}), load, gpus,
    });
  }
}
