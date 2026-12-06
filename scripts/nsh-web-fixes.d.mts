export const MEASURE_TEXT: string;
export const PATCHED_MEASURE_TEXT: string;
export const DRAWN_WIDTH: string;
export const REALM_FRAME: string;
export const CONTROLLED_REALM_FRAME: string;
export function controlledRealm(source: string): string;
export function checkStrictPage(html: string): void;
export function fixWebSite(site: string): { loader: string };
