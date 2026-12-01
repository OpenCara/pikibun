export const HOST_DIRECTORY_MAX_LENGTH = 1024;

export function validHostDirectory(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= HOST_DIRECTORY_MAX_LENGTH && value === value.trim()
    && !/[\x00-\x1f\x7f]/.test(value)
    && (value.startsWith("/") || /^~(?:[\\/]|$)/.test(value) || /^[A-Za-z]:[\\/]/.test(value));
}

export const hostDirectoryRule = "an absolute path on the host (/..., or C:\\... on Windows), or one in its user's home (~ or ~/...)";
export const HOST_DIRECTORIES_LIMIT = 1000;

export type HostDirectoryProblem = "missing" | "denied" | "not-directory" | "refused";

export interface HostDirectoryEntry {
  name: string;
  path: string;
}

export type HostDirectoryListing =
  | { path: string; parent: string | null; home: string; entries: HostDirectoryEntry[]; truncated: boolean; usable: boolean }
  | { path: string; parent: string | null; home: string; problem: HostDirectoryProblem };
