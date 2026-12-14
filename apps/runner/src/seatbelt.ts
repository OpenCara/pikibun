import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, readlink, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { GpuKind } from "../../../packages/shared/src/host-config.js";
import { GIT_SHIM } from "./sandbox-python.generated.js";
import { HELPER, type SandboxRequest } from "./sandbox.js";
import { egressPort, type HelperBackend, type HelperContext, type HelperLaunch, type HelperLayout } from "./helper-workspace.js";
import { connectorNode, toolchainPaths, type NodeToolchain } from "./node-toolchain.js";
import { firstExecutable, privateEntry } from "./platform.js";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

function developerDirectory(): string | undefined {
  const result = spawnSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
  const path = result.status === 0 ? result.stdout.trim() : "";
  if (!path.startsWith("/")) return undefined;
  const app = /^(.*\.app)\/Contents\/Developer$/.exec(path);
  return app ? app[1] : path;
}

function xcrunFind(tool: string): string | undefined {
  const result = spawnSync("/usr/bin/xcrun", ["--find", tool], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
  const path = result.status === 0 ? result.stdout.trim() : "";
  return path.startsWith("/") && firstExecutable([path]) ? path : undefined;
}

export interface SeatbeltTools {
  sdk?: string;
  python: string;
  git: string;
  bash: string;
  roots: string[];
  nodeBin?: string;
  path: string;
}

export const SEATBELT_LOCAL_ROOTS = Object.freeze(["/opt/homebrew", "/usr/local/Homebrew", "/usr/local/Cellar", "/usr/local/opt", "/usr/local/bin", "/usr/local/lib",
  "/usr/local/share", "/usr/local/go", "/usr/local/cargo", "/usr/local/rustup"]);

export function seatbeltTools(node: NodeToolchain | undefined = connectorNode()): SeatbeltTools {
  const developer = developerDirectory();
  const python = xcrunFind("python3") ?? firstExecutable(["/opt/homebrew/bin/python3", "/usr/local/bin/python3"]);
  const git = xcrunFind("git") ?? firstExecutable(["/opt/homebrew/bin/git", "/usr/local/bin/git"]);
  if (!python || !git) throw new Error("The macOS sandbox needs Python 3 and Git from the developer tools: run xcode-select --install");
  const homebrew = SEATBELT_LOCAL_ROOTS.filter(path => existsSync(path));
  const roots = [...new Set([...[developer, ...homebrew, dirname(dirname(python)), dirname(dirname(git)), ...(node ? toolchainPaths(node) : [])].filter((path): path is string => !!path)
    .map(path => { try { return realpathSync(path); } catch { return path; } }),
    ...(node ? toolchainPaths(node) : [])])];
  const binaries = [existsSync("/opt/homebrew/bin") ? "/opt/homebrew/bin" : undefined, existsSync("/usr/local/bin") ? "/usr/local/bin" : undefined];
  const developerBin = (developer?.endsWith(".app") ? join(developer, "Contents", "Developer") : developer);
  const developerBins = developerBin ? [join(developerBin, "usr", "bin"), join(developerBin, "Toolchains", "XcodeDefault.xctoolchain", "usr", "bin")].filter(path => existsSync(path)) : [];
  const sdkResult = spawnSync("/usr/bin/xcrun", ["--show-sdk-path"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
  const sdk = sdkResult.status === 0 && sdkResult.stdout.trim().startsWith("/") ? sdkResult.stdout.trim() : undefined;
  return {
    ...(sdk ? { sdk } : {}), python, git, bash: "/bin/bash", roots, ...(node ? { nodeBin: node.bin } : {}),
    path: [...developerBins, "/usr/bin", "/bin", "/usr/sbin", "/sbin", ...binaries.filter((path): path is string => !!path)].join(":"),
  };
}

export interface SeatbeltPolicy {
  layout: HelperLayout;
  readOnly: boolean;
  gitWritable: boolean;
  egressPort?: number;
  toolRoots: readonly string[];
  mirrors?: readonly string[];
  caches?: readonly string[];
  readOnlyCaches?: readonly string[];
  gpu?: boolean;
}

export function seatbeltCache(path: string): boolean {
  return path.startsWith("/") && path.length <= 4096 && !path.split("/").includes("..") && !/[\x00-\x1f\x7f"\\]/.test(path);
}

export function seatbeltMirror(path: string): boolean {
  return path.startsWith("/") && !path.split("/").includes("..") && /\/[A-Za-z0-9{}_-]{1,100}\.git$/.test(path) && !/[\x00-\x1f\x7f"\\]/.test(path);
}

export function seatbeltGitShim(python: string): string {
  if (!python.startsWith("/") || /[\s\x00-\x1f\x7f]/.test(python)) throw new Error("Invalid Python path for the git shim");
  return GIT_SHIM.replace(/^#![^\n]*\n/, `#!${python} -I\n`);
}

export function seatbeltProfile(policy: SeatbeltPolicy): { profile: string; parameters: Record<string, string> } {
  const { layout } = policy;
  const parameters: Record<string, string> = {
    ROOT: layout.root, HOME_DIR: layout.home, WORKTREE: layout.worktree, GIT_DIR: layout.git, GIT_POINTER: join(layout.worktree, ".git"),
    OWNER_CONFIG: layout.ownerConfig, CA_BUNDLE: layout.caBundle, BIN: layout.bin,
  };
  policy.toolRoots.forEach((root, index) => { parameters[`TOOL_${index}`] = root; });
  const tools = policy.toolRoots.map((_, index) => `(subpath (param "TOOL_${index}"))`).join(" ");
  const mirrors = policy.mirrors ?? [];
  if (!mirrors.every(seatbeltMirror)) throw new Error("Invalid repository mirror path");
  mirrors.forEach((mirror, index) => { parameters[`MIRROR_${index}`] = mirror; });
  const caches = policy.caches ?? [];
  if (!caches.every(seatbeltCache)) throw new Error("Invalid build cache path");
  caches.forEach((cache, index) => { parameters[`CACHE_${index}`] = cache; });
  const cacheRule = (index: number) => `(subpath (param "CACHE_${index}"))`;
  const cacheRules = caches.map((_, index) => cacheRule(index)).join(" ");
  const reading = new Set(policy.readOnlyCaches ?? []);
  const writableRules = caches.flatMap((cache, index) => reading.has(cache) ? [] : [cacheRule(index)]).join(" ");
  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process-exec process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    `(allow sysctl-read ${SYSCTLS.map(name => name.endsWith(".") ? `(sysctl-name-prefix "${name}")` : `(sysctl-name "${name}")`).join(" ")})`,
    "(allow mach-lookup (global-name \"com.apple.system.opendirectoryd.libinfo\") (global-name \"com.apple.system.opendirectoryd.membership\") (global-name \"com.apple.bsd.dirhelper\"))",
    "(allow ipc-posix-sem)",
    "(allow pseudo-tty)",
    "(allow file-read* file-write* file-ioctl (literal \"/dev/ptmx\") (regex #\"^/dev/ttys[0-9]+$\"))",
    "(allow file-read* file-write-data (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/random\") (literal \"/dev/urandom\") (literal \"/dev/dtracehelper\"))",
    "(allow file-read* file-write-data (subpath \"/dev/fd\"))",
    "(allow file-read-metadata)",
    `(allow file-read* ${SYSTEM_PATHS.map(path => `(subpath "${path}")`).join(" ")} (literal "/"))`,
    `(allow file-map-executable ${EXECUTABLE_PATHS.map(path => `(subpath "${path}")`).join(" ")}${tools ? ` ${tools}` : ""})`,
    ...(tools ? [`(allow file-read* ${tools})`] : []),
    "(allow file-read* (subpath (param \"HOME_DIR\")) (subpath (param \"WORKTREE\")) (subpath (param \"GIT_DIR\")) (subpath (param \"BIN\"))"
      + " (literal (param \"OWNER_CONFIG\")) (literal (param \"CA_BUNDLE\"))"
      + " (literal (param \"ROOT\")))",
    ...(mirrors.length ? [`(allow file-read* ${mirrors.map((_, index) => `(subpath (param "MIRROR_${index}"))`).join(" ")})`] : []),
    ...(caches.length ? [`(allow file-read* ${cacheRules})`] : []),
  ];
  if (writableRules && !policy.readOnly) lines.push(`(allow file-write* ${writableRules})`);
  if (!policy.readOnly) {
    lines.push("(allow file-write* (subpath (param \"HOME_DIR\")) (subpath (param \"WORKTREE\")))");
    lines.push("(allow network-bind (local unix-socket (subpath (param \"HOME_DIR\"))) (local unix-socket (subpath (param \"WORKTREE\"))))");
    lines.push("(allow network-outbound (remote unix-socket (subpath (param \"HOME_DIR\"))) (remote unix-socket (subpath (param \"WORKTREE\"))))");
  }
  if (policy.gpu) {
    parameters.DARWIN_DIR = seatbeltDarwinDirectory(layout);
    lines.push(...GPU_RULES);
  }
  if (policy.gitWritable) lines.push("(allow file-write* (subpath (param \"GIT_DIR\")))");
  if (policy.egressPort !== undefined) {
    if (!Number.isInteger(policy.egressPort) || policy.egressPort < 1 || policy.egressPort > 65535) throw new Error("Invalid egress port");
    lines.push(`(allow network-outbound (remote ip "localhost:${policy.egressPort}"))`);
  }
  lines.push("(deny file-write* (literal (param \"GIT_POINTER\")))");
  if (!policy.gitWritable) lines.push("(deny file-write* (subpath (param \"GIT_DIR\")))");
  return { profile: `${lines.join("\n")}\n`, parameters };
}

const SYSTEM_PATHS = ["/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/lib", "/usr/libexec", "/usr/share", "/System", "/Library/Apple",
  "/Library/Preferences", "/private/etc", "/private/var/db/timezone", "/private/var/db/dyld", "/private/var/select"];
const EXECUTABLE_PATHS = ["/usr/lib", "/System/Library/Frameworks", "/System/Library/PrivateFrameworks", "/System/Library/SubFrameworks",
  "/System/Library/Extensions", "/Library/Apple/System/Library/Frameworks", "/Library/Apple/System/Library/PrivateFrameworks", "/Library/Apple/usr/lib"];
const SYSCTLS = ["hw.activecpu", "hw.byteorder", "hw.cacheconfig", "hw.cachelinesize_compat", "hw.cpufamily", "hw.cputype", "hw.logicalcpu", "hw.logicalcpu_max",
  "hw.machine", "hw.model", "hw.memsize", "hw.ncpu", "hw.nperflevels", "hw.optional.", "hw.packages", "hw.pagesize", "hw.pagesize_compat",
  "hw.perflevel", "hw.physicalcpu", "hw.physicalcpu_max", "hw.tbfrequency_compat", "hw.vectorunit", "machdep.cpu.brand_string",
  "kern.argmax", "kern.hostname", "kern.maxfilesperproc", "kern.maxproc", "kern.osproductversion", "kern.osrelease", "kern.ostype",
  "kern.osvariant_status", "kern.osversion", "kern.secure_kernel", "kern.sysv.semmns", "kern.usrstack64", "kern.version",
  "sysctl.proc_cputype", "vm.loadavg", "kern.proc.pid.", "kern.proc.pgrp."];

const GPU_RULES = [
  "(allow iokit-open (iokit-connection \"IOAccelerator\") (iokit-user-client-class \"IOSurfaceRootUserClient\"))",
  "(allow mach-lookup (xpc-service-name \"com.apple.MTLCompilerService\"))",
  "(allow file-read* file-write* (subpath (param \"DARWIN_DIR\")))",
  "(allow file-issue-extension (require-all (extension-class \"com.apple.app-sandbox.read-write\") (subpath (param \"DARWIN_DIR\"))))",
];

const DARWIN_KINDS = ["0", "T", "C"] as const;
const DARWIN_LINK = /^pikibun-[0-9a-f]{32}$/;
let darwinUser: string | null | undefined;
let metal: boolean | undefined;

export function seatbeltDarwinDirectory(layout: Pick<HelperLayout, "root">): string {
  return join(layout.root, "darwin");
}

export function darwinUserSuffix(root: string): string {
  return `pikibun-${createHash("sha256").update(root).digest("hex").slice(0, 32)}`;
}

export function darwinUserBase(output: string): string | undefined {
  const match = /^(\/[^\x00-\x1f\x7f]+?)\/0\/?$/.exec(output.trim());
  return match && !match[1]!.split("/").includes("..") ? match[1] : undefined;
}

function darwinUserDirectories(): string | undefined {
  if (darwinUser === undefined) {
    const result = spawnSync("/usr/bin/getconf", ["DARWIN_USER_DIR"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, timeout: 5000 });
    darwinUser = (result.status === 0 ? darwinUserBase(result.stdout) : undefined) ?? null;
  }
  return darwinUser ?? undefined;
}

export function metalGpu(): GpuKind | undefined {
  if (process.platform !== "darwin") return undefined;
  if (metal === undefined) {
    const result = spawnSync("/usr/sbin/ioreg", ["-r", "-c", "IOAccelerator", "-d", "1"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin:/usr/sbin" }, timeout: 5000 });
    metal = result.status === 0 && /^\+-o /m.test(result.stdout);
  }
  return metal ? "metal" : undefined;
}

export async function linkDarwinUserDirectories(layout: Pick<HelperLayout, "root">, base: string | null | undefined = darwinUserDirectories()): Promise<string | undefined> {
  if (!base) return undefined;
  const suffix = darwinUserSuffix(layout.root);
  try {
    for (const kind of DARWIN_KINDS) {
      const target = join(seatbeltDarwinDirectory(layout), kind);
      await mkdir(target, { recursive: true, mode: 0o700 });
      const info = await lstat(target);
      if (!info.isDirectory() || !privateEntry(info)) return undefined;
      const link = join(base, kind, suffix);
      const current = await readlink(link).catch(() => undefined);
      if (current === target) continue;
      if (current !== undefined) await unlink(link);
      await symlink(target, link);
    }
  } catch { return undefined; }
  await pruneDarwinLinks(base, suffix);
  return suffix;
}

async function pruneDarwinLinks(base: string, keep: string): Promise<void> {
  for (const kind of DARWIN_KINDS) {
    const names = await readdir(join(base, kind)).catch(() => [] as string[]);
    for (const name of names) {
      if (name === keep || !DARWIN_LINK.test(name)) continue;
      const link = join(base, kind, name);
      const info = await lstat(link).catch(() => undefined);
      if (info?.isSymbolicLink() && !existsSync(link)) await unlink(link).catch(() => undefined);
    }
  }
}

export class SeatbeltBackend implements HelperBackend {
  readonly name = "macOS";
  readonly limitedShell = false;
  readonly #tools: SeatbeltTools;
  readonly #darwin = new Map<string, Promise<string | undefined>>();

  constructor(tools: SeatbeltTools = seatbeltTools()) {
    if (process.platform !== "darwin") throw new Error("The Seatbelt sandbox runs only on macOS");
    if (!firstExecutable([SANDBOX_EXEC])) throw new Error("The macOS sandbox needs /usr/bin/sandbox-exec");
    this.#tools = tools;
  }

  get path(): string { return this.#tools.path; }
  get nodeBin(): string | undefined { return this.#tools.nodeBin; }
  get gpu(): GpuKind | undefined { return metalGpu(); }

  supports(_kind: SandboxRequest["kind"]): boolean { return true; }

  async prepare(_layout: HelperLayout): Promise<void> {}

  async installGitShim(layout: HelperLayout): Promise<void> {
    const path = join(layout.bin, "git");
    await chmod(path, 0o600).catch(() => undefined);
    await rm(path, { force: true });
    await writeFile(path, seatbeltGitShim(this.#tools.python), { mode: 0o500 });
    await chmod(path, 0o500);
  }

  process(command: { program: string; args: readonly string[] }, context: HelperContext, layout: HelperLayout, readRoots: readonly string[]): HelperLaunch {
    const port = egressPort(context);
    const { profile, parameters } = seatbeltProfile({
      layout, readOnly: false, gitWritable: false, toolRoots: [...new Set([...this.#tools.roots, ...readRoots])],
      ...(port !== undefined ? { egressPort: port } : {}),
    });
    return {
      command: SANDBOX_EXEC,
      args: ["-p", profile, ...Object.entries(parameters).flatMap(([name, value]) => ["-D", `${name}=${value}`]), command.program, ...command.args],
      cwd: layout.worktree,
      env: {
        ...context.environment,
        TMPDIR: join(layout.home, ".tmp"),
        ...(this.#tools.sdk ? { SDKROOT: this.#tools.sdk } : {}),
      },
    };
  }

  async launch(request: SandboxRequest, context: HelperContext, layout: HelperLayout): Promise<HelperLaunch> {
    const port = egressPort(context);
    const mirrors = (context.mirrors ?? []).filter(seatbeltMirror);
    const resolved = [...new Set(mirrors.flatMap(path => { try { return [realpathSync(path)]; } catch { return []; } }).filter(seatbeltMirror))];
    const caches = (context.caches ?? []).flatMap(cache => { try { const path = realpathSync(cache.path); return seatbeltCache(path) ? [{ path, env: cache.env, readOnly: cache.readOnly === true }] : []; } catch { return []; } });
    const cacheEnvironment = Object.fromEntries(caches.filter(cache => !Object.hasOwn(context.environment, cache.env)).map(cache => [cache.env, cache.path]));
    const gpu = request.kind === "bash" && context.gpu === true;
    const darwin = gpu ? await this.#darwinSuffix(layout) : undefined;
    const { profile, parameters } = seatbeltProfile({
      layout, readOnly: context.readOnly, gitWritable: context.gitWritable, toolRoots: this.#tools.roots, mirrors: resolved, ...(gpu ? { gpu: true } : {}),
      ...(caches.length ? { caches: [...new Set(caches.map(cache => cache.path))], readOnlyCaches: [...new Set(caches.filter(cache => cache.readOnly).map(cache => cache.path))] } : {}),
      ...(port !== undefined ? { egressPort: port } : {}),
    });
    return {
      command: SANDBOX_EXEC,
      args: ["-p", profile, ...Object.entries(parameters).flatMap(([name, value]) => ["-D", `${name}=${value}`]), this.#tools.python, "-I", "-c", HELPER],
      cwd: layout.worktree,
      env: {
        ...context.environment,
        ...(context.gitShim && port !== undefined ? { PATH: `${layout.bin}:${context.environment.PATH ?? this.#tools.path}` } : {}),
        ...(mirrors.length ? { SANDBOX_MIRRORS: mirrors.join("\n") } : {}),
        ...cacheEnvironment,
        SANDBOX_GITDIR: layout.git, SANDBOX_GIT: this.#tools.git, SANDBOX_BASH: this.#tools.bash, SANDBOX_OWNER_CONFIG: layout.ownerConfig,
        TMPDIR: join(layout.home, ".tmp"),
        CLANG_MODULE_CACHE_PATH: join(layout.home, ".cache", "clang", "ModuleCache"),
        ...(darwin ? { DIRHELPER_USER_DIR_SUFFIX: darwin } : {}),
        ...(this.#tools.sdk ? { SDKROOT: this.#tools.sdk } : {}),
      },
    };
  }

  #darwinSuffix(layout: HelperLayout): Promise<string | undefined> {
    let linked = this.#darwin.get(layout.root);
    if (!linked) {
      linked = linkDarwinUserDirectories(layout);
      this.#darwin.set(layout.root, linked);
      void linked.then(suffix => { if (!suffix) this.#darwin.delete(layout.root); });
    }
    return linked;
  }
}
