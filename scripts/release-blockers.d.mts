export interface Blocker { number: number; title: string; labels: string[] }
export const BLOCKER_LABELS: string[];
export function releaseOver(text?: string): number[];
export function openBlockers(options: { repository: string; token?: string; fetcher?: typeof fetch; labels?: readonly string[] }): Promise<Blocker[]>;
export function main(env?: Record<string, string | undefined>, fetcher?: typeof fetch): Promise<number>;
