import type { KeyObject } from "node:crypto";

export interface OriginReport {
  origin: string;
  signed: boolean;
  version: string | null;
  files: number;
  problems: string[];
}

export function verifyOrigin(origin: string, options?: {
  publicKey?: KeyObject;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  version?: string | null;
  requireSigned?: boolean;
  manifest?: string | null;
  concurrency?: number;
}): Promise<OriginReport>;
export function describe(report: OriginReport): string;
