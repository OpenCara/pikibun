import { fromBase64url } from "./identity.js";
import type { Json } from "./log-rules.js";
import { DEVICE_KEY } from "./mesh-log.js";
import { gitProviderHosts, gitProviders, validGitHost, type GitProvider } from "./repositories.js";
import type { WorkspaceLogState, WorkspaceOffer } from "./workspace-log.js";

export interface HostOffer { offer: WorkspaceOffer; device: string }

export function hostOfferName(device: string): string {
  if (!DEVICE_KEY.test(device)) throw new Error("A host is offered by its device key");
  return `host.${[...fromBase64url(device).subarray(0, 12)].map(byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function offeredHost(offer: WorkspaceOffer): string | undefined {
  const value = offer.value;
  if (!value || typeof value !== "object" || Array.isArray(value) || value.kind !== "host" || typeof value.device !== "string" || !DEVICE_KEY.test(value.device)) return undefined;
  return offer.name === hostOfferName(value.device) ? value.device : undefined;
}

export function hostOffers(state: WorkspaceLogState): HostOffer[] {
  return state.offers.flatMap(offer => {
    const device = offeredHost(offer);
    return device ? [{ offer, device }] : [];
  });
}

export function hostOffer(state: WorkspaceLogState, person: string, device: string): WorkspaceOffer | undefined {
  return state.offers.find(offer => offer.member === person && offeredHost(offer) === device);
}

export const hostShared = (state: WorkspaceLogState, person: string, device: string): boolean => hostOffer(state, person, device)?.answer === "accepted";

export const managesOffers = (state: WorkspaceLogState, person: string): boolean => state.roles[person] === "owner" || state.roles[person] === "admin";

const CREDENTIAL_NAME = /^credential\.([0-9a-f]{16})$/;
const LENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}(\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}){0,19}(\/\*)?$/;

export interface LentCredential {
  id: string;
  provider: GitProvider;
  host: string;
  account: string;
  repositories?: string[];
  writes: boolean;
}

export interface CredentialOffer { offer: WorkspaceOffer; credential: LentCredential }

export const credentialOfferName = (id: string): string => `credential.${id}`;

export function lentCredentialValue(credential: Omit<LentCredential, "id">): Json {
  return {
    kind: "credential", provider: credential.provider, host: credential.host, account: credential.account,
    ...(credential.repositories?.length ? { repositories: [...credential.repositories] } : {}), writes: credential.writes,
  };
}

export function offeredCredential(offer: WorkspaceOffer): LentCredential | undefined {
  const id = CREDENTIAL_NAME.exec(offer.name)?.[1];
  const value = offer.value;
  if (!id || !value || typeof value !== "object" || Array.isArray(value) || value.kind !== "credential") return undefined;
  if (Object.keys(value).some(key => !["kind", "provider", "host", "account", "repositories", "writes"].includes(key))) return undefined;
  const provider = value.provider as GitProvider;
  if (!(gitProviders as readonly unknown[]).includes(provider) || !validGitHost(value.host) || (gitProviderHosts[provider].fixed !== null && gitProviderHosts[provider].fixed !== value.host)
    || typeof value.account !== "string" || !value.account || value.account.length > 100 || /[\x00-\x1f\x7f]/.test(value.account) || typeof value.writes !== "boolean") return undefined;
  const patterns = value.repositories;
  if (patterns !== undefined && (!Array.isArray(patterns) || !patterns.length || patterns.length > 50 || patterns.some(item => typeof item !== "string" || !LENT_PATTERN.test(item)))) return undefined;
  return { id, provider, host: value.host, account: value.account, ...(patterns ? { repositories: [...patterns as string[]] } : {}), writes: value.writes };
}

export function credentialOffers(state: WorkspaceLogState): CredentialOffer[] {
  return state.offers.flatMap(offer => {
    const credential = offeredCredential(offer);
    return credential ? [{ offer, credential }] : [];
  });
}

export function lentBy(state: WorkspaceLogState, person: string, writes: boolean): LentCredential[] {
  return credentialOffers(state).filter(item => item.offer.member === person && item.offer.answer === "accepted" && (!writes || item.credential.writes)).map(item => item.credential);
}
