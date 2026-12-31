export interface RerunLimits { attempts: number; every: number; within: number; errors: number }
export interface RunJob { name: string; conclusion: string | null; runner_id?: number | null; steps?: unknown[] }
export interface RerunOptions { fetcher?: typeof fetch; sleep?: (milliseconds: number) => Promise<void>; now?: () => number; log?: (line: string) => void; limits?: RerunLimits }
export const RERUNS: RerunLimits;
export function judge(jobs: RunJob[]): { unstarted: string[]; failed: string[] };
export function rerunUnstarted(options: RerunOptions & { repository: string; run: string; token?: string }): Promise<{ outcome: "passed" | "ended" | "failed" | "gave-up"; attempt?: number; detail: string }>;
export function main(env?: NodeJS.ProcessEnv, options?: RerunOptions): Promise<number>;
