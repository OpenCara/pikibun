import { accessSync, constants, statSync } from "node:fs";
import { posix, win32 } from "node:path";

type Environment = Readonly<Record<string, string | undefined>>;

export interface ProgramLookup {
  env?: Environment;
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
}

const runnable = (platform: NodeJS.Platform) => (path: string): boolean => {
  try {
    if (!statSync(path).isFile()) return false;
    if (platform !== "win32") accessSync(path, constants.X_OK);
    return true;
  } catch { return false; }
};

export function windowsSystemRoot(env: Environment = process.env): string {
  const root = [env.SystemRoot, env.windir, env.SYSTEMROOT].find(value => value && win32.isAbsolute(value) && /^[A-Za-z]:\\/.test(value));
  return root ?? "C:\\Windows";
}

export function windowsSystemProgram(name: string, env: Environment = process.env): string {
  return win32.join(windowsSystemRoot(env), "System32", name);
}

export function windowsPowerShell(env: Environment = process.env): string {
  return windowsSystemProgram(win32.join("WindowsPowerShell", "v1.0", "powershell.exe"), env);
}

export function programOnPath(name: string, options: ProgramLookup = {}): string | undefined {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const paths = platform === "win32" ? win32 : posix;
  if (!name || name.includes("/") || name.includes("\\") || name.includes("\0")) return undefined;
  const exists = options.exists ?? runnable(platform);
  const file = platform === "win32" && !win32.extname(name) ? `${name}.exe` : name;
  const list = (platform === "win32" ? env.PATH ?? env.Path ?? env.path : env.PATH) ?? "";
  for (const entry of list.split(platform === "win32" ? ";" : ":")) {
    const folder = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!folder || !paths.isAbsolute(folder) || (platform === "win32" && !/^[A-Za-z]:\\|^\\\\/.test(folder))) continue;
    const candidate = paths.join(folder, file);
    if (exists(candidate)) return candidate;
  }
  return undefined;
}

export function hostProgram(name: string, options: ProgramLookup = {}): string {
  const platform = options.platform ?? process.platform;
  const paths = platform === "win32" ? win32 : posix;
  if (paths.isAbsolute(name) || name.includes("/") || name.includes("\\")) return name;
  const found = programOnPath(name, options);
  if (found) return found;
  return platform === "win32"
    ? windowsSystemProgram(win32.extname(name) ? name : `${name}.exe`, options.env ?? process.env)
    : posix.join("/usr/bin", name);
}
