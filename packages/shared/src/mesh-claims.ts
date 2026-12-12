import type { Json } from "./log-rules.js";

export const GITHUB_CLAIM_SETTING = "claim.github";
export const GIST_ID = /^[0-9a-f]{20,40}$/;
export const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const CLAIM_FILE = "pikibun.md";

export interface GithubClaim { login: string; id: number; gist: string }

export const claimProof = (person: string): string => `pikibun-person:${person}`;

export function claimText(person: string): string {
  return `This GitHub account is the same person as the Pikibun identity below.\n\n${claimProof(person)}\n`;
}

export function githubClaim(settings: Readonly<Record<string, unknown>> | undefined): GithubClaim | undefined {
  const value = settings?.[GITHUB_CLAIM_SETTING];
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { login, id, gist, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length || typeof login !== "string" || !GITHUB_LOGIN.test(login) || !Number.isSafeInteger(id) || (id as number) < 1 || typeof gist !== "string" || !GIST_ID.test(gist)) return undefined;
  return { login, id: id as number, gist };
}

export const githubClaimValue = (claim: GithubClaim): Json => ({ login: claim.login, id: claim.id, gist: claim.gist });
