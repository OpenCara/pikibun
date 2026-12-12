export function binaryKind(bytes: Buffer): { platform: "linux" | "darwin" | "win32"; arch: "x64" | "arm64" | null } | null;
export function hostOf(file: string): string | null;
export function hostFile(host: string): string;
