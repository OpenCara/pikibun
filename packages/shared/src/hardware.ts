export const gpuVendors = ["nvidia", "amd", "intel", "apple", "microsoft", "other"] as const;
export type GpuVendor = (typeof gpuVendors)[number];

export interface HostGpu {
  vendor: GpuVendor;
  name?: string;
  memoryBytes?: number;
}

export interface HostHardware {
  platform: string;
  release: string;
  arch: string;
  wsl?: true;
  cpuModel: string;
  cpus: number;
  memoryBytes: number;
  freeMemoryBytes: number;
  diskBytes?: number;
  freeDiskBytes?: number;
  load?: [number, number, number];
  gpus: HostGpu[];
}

export interface ReportedHardware extends HostHardware {
  reportedAt: string;
}

export const hardwareLimits = {
  gpus: 16,
  text: 120,
  reportBytes: 8 * 1024,
  reportSeconds: 300,
  freshSeconds: 900,
  patterns: 20,
  hosts: 50,
} as const;

const GiB = 1024 ** 3;

const hardwareFields = ["platform", "release", "arch", "wsl", "cpuModel", "cpus", "memoryBytes", "freeMemoryBytes", "diskBytes", "freeDiskBytes", "load", "gpus"];
const gpuFields = ["vendor", "name", "memoryBytes"];

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function boundedText(value: unknown, what: string, pattern?: RegExp): string {
  if (typeof value !== "string" || value.length > hardwareLimits.text || /[\x00-\x1f\x7f\u2028\u2029]/.test(value) || (pattern && !pattern.test(value))) {
    throw new Error(`Invalid hardware ${what}`);
  }
  return value;
}

function bytes(value: unknown, what: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`Invalid hardware ${what}`);
  return value as number;
}

export function parseHardware(value: unknown): HostHardware {
  if (!record(value) || Object.keys(value).some(key => !hardwareFields.includes(key))) throw new Error("Invalid hardware report");
  const platform = boundedText(value.platform, "platform", /^[A-Za-z0-9._-]{1,40}$/);
  const release = boundedText(value.release, "release");
  const arch = boundedText(value.arch, "arch", /^[A-Za-z0-9._-]{1,40}$/);
  if (value.wsl !== undefined && value.wsl !== true) throw new Error("Invalid hardware wsl");
  const cpuModel = boundedText(value.cpuModel, "CPU model");
  if (!Number.isSafeInteger(value.cpus) || (value.cpus as number) < 1 || (value.cpus as number) > 65_536) throw new Error("Invalid hardware CPUs");
  const memoryBytes = bytes(value.memoryBytes, "memory");
  const freeMemoryBytes = bytes(value.freeMemoryBytes, "free memory");
  if (freeMemoryBytes > memoryBytes) throw new Error("Invalid hardware free memory");
  const diskBytes = value.diskBytes === undefined ? undefined : bytes(value.diskBytes, "disk");
  const freeDiskBytes = value.freeDiskBytes === undefined ? undefined : bytes(value.freeDiskBytes, "free disk");
  if ((diskBytes === undefined) !== (freeDiskBytes === undefined) || (diskBytes !== undefined && freeDiskBytes! > diskBytes)) throw new Error("Invalid hardware disk");
  let load: [number, number, number] | undefined;
  if (value.load !== undefined) {
    if (!Array.isArray(value.load) || value.load.length !== 3
      || value.load.some(item => typeof item !== "number" || !Number.isFinite(item) || item < 0 || item > 1_000_000)) throw new Error("Invalid hardware load");
    load = [value.load[0], value.load[1], value.load[2]];
  }
  if (!Array.isArray(value.gpus) || value.gpus.length > hardwareLimits.gpus) throw new Error("Invalid hardware GPUs");
  const gpus = value.gpus.map((gpu): HostGpu => {
    if (!record(gpu) || Object.keys(gpu).some(key => !gpuFields.includes(key)) || !gpuVendors.includes(gpu.vendor as GpuVendor)) throw new Error("Invalid hardware GPU");
    return { vendor: gpu.vendor as GpuVendor, ...(gpu.name !== undefined ? { name: boundedText(gpu.name, "GPU name") } : {}),
      ...(gpu.memoryBytes !== undefined ? { memoryBytes: bytes(gpu.memoryBytes, "GPU memory") } : {}) };
  });
  return { platform, release, arch, ...(value.wsl ? { wsl: true as const } : {}), cpuModel, cpus: value.cpus as number, memoryBytes, freeMemoryBytes,
    ...(diskBytes !== undefined ? { diskBytes, freeDiskBytes: freeDiskBytes! } : {}), ...(load ? { load } : {}), gpus };
}

export function readReportedHardware(json: string | null | undefined, at: string | null | undefined): ReportedHardware | undefined {
  if (!json || !at) return undefined;
  try { return { ...parseHardware(JSON.parse(json)), reportedAt: at }; } catch { return undefined; }
}

export function hardwareFresh(hardware: Pick<ReportedHardware, "reportedAt"> | undefined, now = Date.now()): boolean {
  if (!hardware) return false;
  const at = Date.parse(hardware.reportedAt);
  return Number.isFinite(at) && now - at <= hardwareLimits.freshSeconds * 1000;
}

function gigabytes(value: number): string {
  const gb = value / GiB;
  return `${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10} GB`;
}

const vendorNames: Record<GpuVendor, string> = { nvidia: "NVIDIA", amd: "AMD", intel: "Intel", apple: "Apple", microsoft: "WSL GPU", other: "GPU" };

export function gpuLabel(gpu: HostGpu): string {
  const name = gpu.name ?? vendorNames[gpu.vendor];
  return gpu.memoryBytes ? `${name} (${gigabytes(gpu.memoryBytes)})` : name;
}

const platformNames: Record<string, string> = { linux: "Linux", darwin: "macOS", win32: "Windows" };

export function hardwareSummary(hardware: ReportedHardware | HostHardware, now = Date.now()): string {
  const fresh = !("reportedAt" in hardware) || hardwareFresh(hardware, now);
  const parts = [
    `${platformNames[hardware.platform] ?? hardware.platform}${hardware.wsl ? " (WSL)" : ""} ${hardware.release} ${hardware.arch}`.replace(/\s+/g, " ").trim(),
    `${hardware.cpus} CPU${hardware.cpus === 1 ? "" : "s"}${hardware.cpuModel ? ` (${hardware.cpuModel})` : ""}`,
    `${gigabytes(hardware.memoryBytes)} memory${fresh ? `, ${gigabytes(hardware.freeMemoryBytes)} free` : ""}`,
    ...(hardware.freeDiskBytes !== undefined ? [`${gigabytes(hardware.freeDiskBytes)} free disk`] : []),
    hardware.gpus.length ? hardware.gpus.map(gpuLabel).join(", ") : "no GPU found",
  ];
  return parts.join(" · ");
}

export interface PlacementRequirements {
  hosts?: string[];
  avoid?: string[];
  models?: string[];
  gpu?: boolean;
  gpuVendor?: GpuVendor;
  gpuMemoryGb?: number;
  minCpus?: number;
  minMemoryGb?: number;
  minFreeMemoryGb?: number;
  minFreeDiskGb?: number;
  platform?: string;
  arch?: string;
}

export const placementWireFields = {
  hosts: "hosts", avoid: "avoid", models: "models", gpu: "gpu", gpu_vendor: "gpuVendor", gpu_memory_gb: "gpuMemoryGb", min_cpus: "minCpus", min_memory_gb: "minMemoryGb",
  min_free_memory_gb: "minFreeMemoryGb", min_free_disk_gb: "minFreeDiskGb", platform: "platform", arch: "arch",
} as const satisfies Record<string, keyof PlacementRequirements>;

const numberFields = ["gpuMemoryGb", "minCpus", "minMemoryGb", "minFreeMemoryGb", "minFreeDiskGb"] as const;

export function parsePlacement(value: unknown): PlacementRequirements {
  if (!record(value)) throw new Error("placement is an object of conditions");
  const known = Object.values(placementWireFields) as string[];
  const unknown = Object.keys(value).find(key => !known.includes(key));
  if (unknown) throw new Error(`placement takes no ${unknown}; it takes ${Object.keys(placementWireFields).join(", ")}`);
  const result: PlacementRequirements = {};
  const list = (key: "hosts" | "avoid" | "models", max: number) => {
    const items = value[key];
    if (items === undefined) return;
    if (!Array.isArray(items) || !items.length || items.length > max
      || items.some(item => typeof item !== "string" || !item || item.length > 200 || /[\x00-\x1f\x7f]/.test(item))) {
      throw new Error(`placement ${key} is a list of 1 to ${max} names`);
    }
    result[key] = [...new Set(items as string[])];
  };
  list("hosts", hardwareLimits.hosts);
  list("avoid", hardwareLimits.hosts);
  list("models", hardwareLimits.patterns);
  if (value.gpu !== undefined) {
    if (typeof value.gpu !== "boolean") throw new Error("placement gpu is true or false");
    result.gpu = value.gpu;
  }
  if (value.gpuVendor !== undefined) {
    if (!gpuVendors.includes(value.gpuVendor as GpuVendor)) throw new Error(`placement gpu_vendor is ${gpuVendors.join(", ")}`);
    result.gpuVendor = value.gpuVendor as GpuVendor;
  }
  for (const key of numberFields) {
    const item = value[key];
    if (item === undefined) continue;
    if (typeof item !== "number" || !Number.isFinite(item) || item < 0 || item > 1_000_000) throw new Error("placement sizes are numbers from 0");
    result[key] = item;
  }
  for (const key of ["platform", "arch"] as const) {
    const item = value[key];
    if (item === undefined) continue;
    if (typeof item !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(item)) throw new Error(`placement ${key} is a name such as ${key === "platform" ? "linux" : "x64"}`);
    result[key] = item;
  }
  if ((result.gpuVendor !== undefined || result.gpuMemoryGb !== undefined) && result.gpu === false) throw new Error("placement gpu false asks for no GPU at all, so it takes no gpu_vendor or gpu_memory_gb");
  return result;
}

export function placementTarget(placement: PlacementRequirements): string {
  const wire = Object.entries(placementWireFields) as [string, keyof PlacementRequirements][];
  const parts = wire.filter(([, key]) => placement[key] !== undefined).map(([name, key]) => {
    const item = placement[key];
    return `${name} ${Array.isArray(item) ? item.join(",") : String(item)}`;
  });
  return parts.length ? parts.join(", ") : "any host";
}

export function modelPatternMatches(pattern: string, model: { id: string; provider: string; modelId: string }): boolean {
  if (pattern === model.id) return true;
  const name = `${model.provider}/${model.modelId}`;
  if (!/[*?]/.test(pattern)) return pattern === name;
  const expression = new RegExp(`^${pattern.split("").map(char => char === "*" ? ".*" : char === "?" ? "." : char.replace(/[\\^$.|+()[\]{}]/g, "\\$&")).join("")}$`, "i");
  return expression.test(name);
}

export interface DescribedGpu {
  vendor: GpuVendor;
  name?: string;
  memoryGb?: number;
}

export interface DescribedHardware {
  platform: string;
  arch: string;
  wsl?: true;
  cpus: number;
  cpuModel?: string;
  memoryGb: number;
  freeMemoryGb: number;
  freeDiskGb?: number;
  load1?: number;
  gpus: DescribedGpu[];
}

const tenths = (bytes: number): number => Math.round(bytes / GiB * 10) / 10;

export function describedHardware(hardware: HostHardware): DescribedHardware {
  return {
    platform: hardware.platform, arch: hardware.arch, ...(hardware.wsl ? { wsl: true as const } : {}), cpus: hardware.cpus, ...(hardware.cpuModel ? { cpuModel: hardware.cpuModel } : {}),
    memoryGb: tenths(hardware.memoryBytes), freeMemoryGb: tenths(hardware.freeMemoryBytes),
    ...(hardware.freeDiskBytes !== undefined ? { freeDiskGb: tenths(hardware.freeDiskBytes) } : {}), ...(hardware.load ? { load1: hardware.load[0] } : {}),
    gpus: hardware.gpus.map(gpu => ({ vendor: gpu.vendor, ...(gpu.name ? { name: gpu.name } : {}), ...(gpu.memoryBytes ? { memoryGb: tenths(gpu.memoryBytes) } : {}) })),
  };
}

function size(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function label(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= hardwareLimits.text && !/[\x00-\x1f\x7f\u2028\u2029]/.test(value) ? value : undefined;
}

export function readDescribedHardware(value: unknown): DescribedHardware | undefined {
  if (!record(value)) return undefined;
  const name = (item: unknown) => (typeof item === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(item) ? item : undefined);
  const platform = name(value.platform);
  const arch = name(value.arch);
  const memoryGb = size(value.memoryGb);
  const freeMemoryGb = size(value.freeMemoryGb);
  const cpus = value.cpus;
  if (!platform || !arch || memoryGb === undefined || freeMemoryGb === undefined || !Number.isSafeInteger(cpus) || (cpus as number) < 1 || !Array.isArray(value.gpus)) return undefined;
  const freeDiskGb = size(value.freeDiskGb);
  const load1 = size(value.load1);
  const cpuModel = label(value.cpuModel);
  const gpus = value.gpus.slice(0, hardwareLimits.gpus).flatMap((gpu): DescribedGpu[] => {
    if (!record(gpu) || !gpuVendors.includes(gpu.vendor as GpuVendor)) return [];
    const named = label(gpu.name);
    const memory = size(gpu.memoryGb);
    return [{ vendor: gpu.vendor as GpuVendor, ...(named ? { name: named } : {}), ...(memory !== undefined ? { memoryGb: memory } : {}) }];
  });
  return { platform, arch, ...(value.wsl === true ? { wsl: true as const } : {}), cpus: cpus as number, ...(cpuModel ? { cpuModel } : {}), memoryGb, freeMemoryGb,
    ...(freeDiskGb !== undefined ? { freeDiskGb } : {}), ...(load1 !== undefined ? { load1 } : {}), gpus };
}

export type PlacementCondition = Exclude<keyof PlacementRequirements, "hosts" | "avoid" | "models">;

export const placementConditions = ["gpu", "gpuVendor", "gpuMemoryGb", "minCpus", "minMemoryGb", "minFreeMemoryGb", "minFreeDiskGb", "platform", "arch"] as const satisfies readonly PlacementCondition[];

export interface PlacementCandidate {
  gpu?: boolean;
  hardware?: DescribedHardware;
}

export interface PlacementShortfall {
  condition: PlacementCondition;
  text: string;
  unreported?: string;
}

const wireName = (condition: PlacementCondition): string => Object.entries(placementWireFields).find(([, key]) => key === condition)![0];

export function placementShortfalls(host: PlacementCandidate, requirements: PlacementRequirements): PlacementShortfall[] {
  const shortfalls: PlacementShortfall[] = [];
  const short = (condition: PlacementCondition, has: string, unreported?: string) => {
    shortfalls.push({ condition, text: `${has} (${wireName(condition)} ${String(requirements[condition])})`, ...(unreported ? { unreported } : {}) });
  };
  const hardware = host.hardware;
  if (!hardware || host.gpu === undefined) {
    for (const condition of placementConditions) if (requirements[condition] !== undefined) short(condition, "reports no hardware", "its hardware");
    return shortfalls;
  }
  const usable = host.gpu ? hardware.gpus : [];
  const { gpu, gpuVendor, gpuMemoryGb, minCpus, minMemoryGb, minFreeMemoryGb, minFreeDiskGb, platform, arch } = requirements;
  if (gpu !== undefined && gpu !== host.gpu) short("gpu", host.gpu ? "a GPU its sessions can use" : "no GPU its sessions can use");
  if (gpuVendor !== undefined && !usable.some(item => item.vendor === gpuVendor)) {
    short("gpuVendor", usable.length ? `GPUs by ${[...new Set(usable.map(item => item.vendor))].join(", ")}` : "no GPU its sessions can use");
  }
  if (gpuMemoryGb !== undefined && !usable.some(item => (item.memoryGb ?? 0) >= gpuMemoryGb)) {
    const sizes = usable.flatMap(item => (item.memoryGb === undefined ? [] : [item.memoryGb]));
    if (!usable.length) short("gpuMemoryGb", "no GPU its sessions can use");
    else if (sizes.length < usable.length) short("gpuMemoryGb", "reports no memory for a GPU", "its GPU memory");
    else short("gpuMemoryGb", `${Math.max(...sizes)} GB on its largest GPU`);
  }
  if (minCpus !== undefined && hardware.cpus < minCpus) short("minCpus", `${hardware.cpus} CPUs`);
  if (minMemoryGb !== undefined && hardware.memoryGb < minMemoryGb) short("minMemoryGb", `${hardware.memoryGb} GB of memory`);
  if (minFreeMemoryGb !== undefined && hardware.freeMemoryGb < minFreeMemoryGb) short("minFreeMemoryGb", `${hardware.freeMemoryGb} GB of memory free`);
  if (minFreeDiskGb !== undefined && hardware.freeDiskGb === undefined) short("minFreeDiskGb", "reports no free disk", "its free disk");
  else if (minFreeDiskGb !== undefined && hardware.freeDiskGb! < minFreeDiskGb) short("minFreeDiskGb", `${hardware.freeDiskGb} GB of disk free`);
  if (platform !== undefined && hardware.platform.toLowerCase() !== platform.toLowerCase()) short("platform", `platform ${hardware.platform}`);
  if (arch !== undefined && hardware.arch.toLowerCase() !== arch.toLowerCase()) short("arch", `arch ${hardware.arch}`);
  return shortfalls;
}
