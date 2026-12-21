import type { ReleaseState } from "./release-published.mjs";

export const CONNECTOR_ATTEMPTS: number;
export const CONNECTOR_INTERVAL_MS: number;
export function connectorOnNpm(options: { cli: string; fetcher?: typeof fetch; attempts?: number; intervalMs?: number; sleep?: (ms: number) => Promise<unknown> }): Promise<ReleaseState & { attempts: number }>;
export function main(argv?: string[], options?: { fetcher?: typeof fetch; sleep?: (ms: number) => Promise<unknown>; cwd?: string; attempts?: number; intervalMs?: number }): Promise<number>;
