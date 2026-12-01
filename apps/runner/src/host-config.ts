import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, relative, sep } from "node:path";
import { commandSeconds, hostConfigLimits, unlimitedCommandSeconds, type GpuKind, type HostConfig } from "../../../packages/shared/src/host-config.js";

export interface CommandLimits {
  seconds: number;
  cpuSeconds: number;
  fileBytes: number;
  openFiles: number;
}

const MiB = 1024 * 1024;

export function commandLimits(seconds: number, cpus = availableParallelism()): CommandLimits {
  const { min } = hostConfigLimits.commandTimeoutSeconds;
  const max = seconds === unlimitedCommandSeconds ? unlimitedCommandSeconds : hostConfigLimits.commandTimeoutSeconds.max;
  const bounded = Math.min(Math.max(Math.trunc(Number.isFinite(seconds) ? seconds : min), min), max);
  if (bounded <= min) return { seconds: min, cpuSeconds: 25, fileBytes: 64 * MiB, openFiles: 256 };
  return { seconds: bounded, cpuSeconds: bounded * Math.max(1, Math.trunc(cpus)), fileBytes: 16 * 1024 * MiB, openFiles: 8192 };
}

export function configuredLimits(config: Pick<HostConfig, "commandTimeoutSeconds" | "commandTimeoutUnlimited">, cpus?: number): CommandLimits {
  return commandLimits(commandSeconds(config), cpus);
}

export const CALL_TIMEOUT_MAX_SECONDS = hostConfigLimits.commandTimeoutSeconds.max;

export function callTimeout(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > CALL_TIMEOUT_MAX_SECONDS) {
    throw new Error(`timeout_seconds is whole seconds, from 1 to ${CALL_TIMEOUT_MAX_SECONDS}`);
  }
  return value as number;
}

export function callLimits(limits: CommandLimits, timeoutSeconds?: number): CommandLimits {
  return timeoutSeconds === undefined || timeoutSeconds >= limits.seconds ? limits : { ...limits, seconds: timeoutSeconds };
}

export interface GpuMounts { kind: GpuKind; args: string[]; env: Record<string, string> }

const DXG = "dev/dxg";
const WSL_LIBRARIES = "usr/lib/wsl/lib";
const RENDER_NODE = /^renderD\d{1,4}$/;
const NVIDIA_DEVICE = /^nvidia(?:\d{1,3}|ctl|-uvm|-uvm-tools|-modeset)$/;
const DEVICE_NUMBER = /^\d{1,6}:\d{1,6}$/;

function nvidiaDevices(dev: string): string[] {
  let names: string[];
  try { names = readdirSync(dev).filter(name => NVIDIA_DEVICE.test(name)).sort(); }
  catch { return []; }
  return names.filter(name => {
    try {
      const info = lstatSync(join(dev, name));
      return !info.isSymbolicLink() && !info.isDirectory();
    } catch { return false; }
  });
}

export function gpuMounts(root = "/"): GpuMounts | undefined {
  let base: string;
  try { base = realpathSync(root); }
  catch { return undefined; }
  const at = (path: string) => join(base, path);
  const inside = (path: string) => `/${relative(base, path).split(sep).join("/")}`;
  if (existsSync(at(DXG))) {
    return { kind: "dxg", args: ["--dev-bind", at(DXG), "/dev/dxg"], env: existsSync(at(WSL_LIBRARIES)) ? { LD_LIBRARY_PATH: `/${WSL_LIBRARIES}` } : {} };
  }
  let names: string[] = [];
  try { names = readdirSync(at("dev/dri")).filter(name => RENDER_NODE.test(name)).sort(); }
  catch { }
  const devices = at("sys/devices");
  const args: string[] = [];
  const bound = new Set<string>();
  for (const name of names) {
    try {
      const number = readFileSync(at(`sys/class/drm/${name}/dev`), "utf8").trim();
      const node = realpathSync(at(`sys/class/drm/${name}`));
      const device = realpathSync(at(`sys/class/drm/${name}/device`));
      if (!DEVICE_NUMBER.test(number) || ![node, device].every(path => path.startsWith(`${devices}${sep}`))) continue;
      args.push("--dev-bind", at(`dev/dri/${name}`), `/dev/dri/${name}`);
      if (!bound.has(device)) { args.push("--ro-bind", device, inside(device)); bound.add(device); }
      args.push("--symlink", inside(node), `/sys/dev/char/${number}`);
    } catch { }
  }
  for (const name of nvidiaDevices(at("dev"))) args.push("--dev-bind", at(`dev/${name}`), `/dev/${name}`);
  return args.length ? { kind: "render", args, env: {} } : undefined;
}
