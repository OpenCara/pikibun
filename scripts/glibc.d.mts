export const LINUX_APP_GLIBC: string;
export const LINUX_APP_IMAGE: string;
export function glibcNeeded(bytes: Buffer): string | null;
export function glibcTooNew(file: string, limit: string, image: string): string | null;
export function elfFiles(paths: readonly string[]): string[];
export function appTooNew(paths: readonly string[], limit?: string): string[];
