export const REALM_FRAME: string;
export const CONTROLLED_REALM_FRAME: string;
export const WHOLE_RUNTIME: string;
export const RUNTIME_PROLOGUE: string;
export const FACADE_HOST: string;
export interface ImportStatement { start: number; end: number; specifier: string; names: string[]; namespace: string | null }
export function controlledRealm(source: string): string;
export function checkStrictPage(html: string): void;
export function importBlock(code: string): { statements: ImportStatement[]; body: number };
export function facade(specifier: string, names: string[]): string;
export function linkedCode(code: string, natives: ReadonlySet<string>): { code: string; facades: { file: string; text: string }[] };
export function linkApp(site: string): { code: string; facades: string[] };
export function fixWebSite(site: string): { code: string; facades: string[] };
