export interface ReleaseBlocker { number: number; title: string; labels: string[] }
export const BLOCKER_LABELS: string[];
export function parseReleaseOver(text?: string): number[];
export function openBlockers(options: { repository: string; token?: string; fetcher?: typeof fetch }): Promise<ReleaseBlocker[]>;
export function main(env?: Record<string, string | undefined>, fetcher?: typeof fetch): Promise<number>;
