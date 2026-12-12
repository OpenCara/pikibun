import type { KeyObject } from "node:crypto";
import type { WebBuildFile } from "./web-build.mjs";

export function siteFiles(site: string): string[];
export function webBuildOf(site: string, version?: string | null): { version: string | null; files: WebBuildFile[] };
export function writeWebBuild(site: string, version?: string | null): string;
export function webBuildDifferences(site: string): string[];
export function signWebBuild(site: string, privateKey: KeyObject, publicKey: KeyObject): { version: string; files: number };
