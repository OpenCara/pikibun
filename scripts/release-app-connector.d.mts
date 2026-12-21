import type { ReleaseState } from "./release-published.mjs";

export const NPM_LOOKS: { every: number; within: number };
export interface LookOptions { fetcher?: typeof fetch; every?: number; within?: number; sleep?: (milliseconds: number) => Promise<void>; log?: (line: string) => void }
export function connectorOnNpm(options: LookOptions & { version: string }): Promise<ReleaseState & { looks: number }>;
export function main(argv?: string[], options?: LookOptions & { cwd?: string }): Promise<number>;
