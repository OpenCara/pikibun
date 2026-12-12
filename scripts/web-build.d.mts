export interface WebBuildFile {
  path: string;
  size: number;
  sha256: string;
}

export interface WebBuild {
  format: string;
  version: string | null;
  files: WebBuildFile[];
}

export const WEB_BUILD: string;
export const WEB_BUILD_SIGNATURE: string;
export const WEB_BUILD_FORMAT: string;
export const WEB_WORKER: string;
export const WEB_POLICY: string;
export const WEB_POLICY_FORMAT: string;
export const POLICY_HEADERS: readonly string[];

export function validBuildPath(path: unknown): boolean;
export function validVersion(version: unknown): boolean;
export function webBuildText(build: { version: string | null; files: WebBuildFile[] }): string;
export function parseWebBuild(text: string): WebBuild;
export function webPolicyText(headers: Readonly<Record<string, string>>): string;
export function parseWebPolicy(text: string): Record<string, string>;
export function webBuildMessage(sha256: string): string;
export function buildFile(build: WebBuild, path: string): WebBuildFile | undefined;
export function sha256Hex(bytes: string | Uint8Array<ArrayBuffer>): Promise<string>;
export function base64Bytes(text: unknown): Uint8Array<ArrayBuffer> | null;
export function verifyWebBuild(text: string, signature: string, publicKey: string): Promise<WebBuild | null>;
export function compareVersions(one: string, other: string): -1 | 0 | 1;
export function precompressed(path: string): boolean;
