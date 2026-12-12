export type ReleaseLine = { kind: "npm"; package: string } | { kind: "image" } | { kind: "app" };
export interface ReleaseState { state: "released" | "missing" | "unknown"; detail: string }
export const APP_ASSET_SUFFIXES: string[];
export const APP_NPM_PACKAGE: string;
export function releaseLine(prefix: string, root?: string): ReleaseLine;
export function appAssets(version: string): string[];
export function releaseState(options: { prefix: string; version: string; repository: string; token?: string; fetcher?: typeof fetch; root?: string }): Promise<ReleaseState>;
export function main(argv?: string[], env?: Record<string, string | undefined>, fetcher?: typeof fetch): Promise<ReleaseState>;
