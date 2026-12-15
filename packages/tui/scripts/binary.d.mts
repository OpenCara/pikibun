export function binaryKind(bytes: Buffer): { platform: "linux" | "darwin" | "win32"; arch: "x64" | "arm64" | null } | null;
export function hostOf(file: string): string | null;
export function hostFile(host: string): string;
export const LINUX_GLIBC: string;
export function glibcNeeded(bytes: Buffer): string | null;
export function glibcTooNew(file: string, limit?: string): string | null;
