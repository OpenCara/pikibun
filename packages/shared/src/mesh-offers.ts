import {
  defaultExtensionIntegrity, defaultWorkspaceExtensions, extensionLimits, extensionPackageKey, parseWorkspaceExtension, starterWorkspaceExtensions,
  type ExtensionSettings, type ExtensionToolMode, type WorkspaceExtension,
} from "./host-extensions.js";
import { pikiExtensions } from "./piki-extensions.js";
import { fromBase64url } from "./identity.js";
import type { Json } from "./log-rules.js";
import { DEVICE_KEY } from "./mesh-log.js";
import { BUNDLE_DIGEST, BUNDLE_NAME, bundleKinds, bundleLimits, type BundleKind } from "./mesh-bundles.js";
import { remoteMcpLimits, remoteMcpToolKey, validRemoteMcpPrefix } from "./remote-mcp.js";
import { modelKeyProvider, validModelKeyName, validModelPatterns } from "./model-keys.js";
import { documentItemTypes, documentKind, sourceLimits, type DocumentItemType, type DocumentKind } from "./sources.js";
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

const MODEL_KEY_NAME = /^model-key\.([0-9a-f]{16})$/;

export interface LentModelKey { id: string; provider: string; name: string; models?: string[] }

export interface ModelKeyOffer { offer: WorkspaceOffer; key: LentModelKey }

export const modelKeyOfferName = (id: string): string => `model-key.${id}`;

export function modelKeyOfferValue(key: Omit<LentModelKey, "id">): Json {
  return { kind: "model-key", provider: key.provider, name: key.name, ...(key.models?.length ? { models: [...key.models] } : {}) };
}

export function offeredModelKey(offer: Pick<WorkspaceOffer, "name" | "value">): LentModelKey | undefined {
  const id = MODEL_KEY_NAME.exec(offer.name)?.[1];
  const value = offer.value;
  if (!id || !value || typeof value !== "object" || Array.isArray(value) || value.kind !== "model-key") return undefined;
  if (Object.keys(value).some(key => !["kind", "provider", "name", "models"].includes(key)) || !modelKeyProvider(value.provider) || !validModelKeyName(value.name)
    || (value.models !== undefined && !validModelPatterns(value.models))) return undefined;
  return { id, provider: value.provider, name: value.name, ...(value.models !== undefined ? { models: [...value.models as string[]] } : {}) };
}

export function modelKeyOffers(state: Pick<WorkspaceLogState, "offers">): ModelKeyOffer[] {
  return state.offers.flatMap(offer => {
    const key = offeredModelKey(offer);
    return key ? [{ offer, key }] : [];
  });
}

export function lentModelKeys(state: Pick<WorkspaceLogState, "offers" | "roles">, person: string): LentModelKey[] {
  if (!state.roles[person]) return [];
  return modelKeyOffers(state).filter(item => item.offer.member === person && item.offer.answer === "accepted").map(item => item.key);
}

const MCP_NAME = /^mcp\.([0-9a-f]{16})$/;

export interface LentMcp { id: string; name: string; prefix: string; origin: string }

export const mcpOfferName = (id: string): string => `mcp.${id}`;

export function mcpPrefix(name: string): string | undefined {
  const prefix = name.toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/^[0-9]+/, "").slice(0, 16);
  return validRemoteMcpPrefix(prefix) ? prefix : undefined;
}

export function mcpOfferValue(mcp: Omit<LentMcp, "id">): Json {
  return { kind: "mcp", name: mcp.name, prefix: mcp.prefix, origin: mcp.origin };
}

export function offeredMcp(offer: Pick<WorkspaceOffer, "name" | "value">): LentMcp | undefined {
  const id = MCP_NAME.exec(offer.name)?.[1];
  const value = offer.value;
  if (!id || !value || typeof value !== "object" || Array.isArray(value) || value.kind !== "mcp" || Object.keys(value).sort().join() !== "kind,name,origin,prefix") return undefined;
  if (typeof value.name !== "string" || !value.name || value.name.length > remoteMcpLimits.name || /[\x00-\x1f\x7f]/.test(value.name) || !validRemoteMcpPrefix(value.prefix)
    || typeof value.origin !== "string" || value.origin.length > 300) return undefined;
  try {
    const url = new URL(value.origin);
    if (url.protocol !== "https:" || url.origin !== value.origin) return undefined;
  } catch { return undefined; }
  return { id, name: value.name, prefix: value.prefix, origin: value.origin };
}

export interface McpOffer { offer: WorkspaceOffer; mcp: LentMcp }

export function mcpOffers(state: Pick<WorkspaceLogState, "offers">): McpOffer[] {
  return state.offers.flatMap(offer => {
    const mcp = offeredMcp(offer);
    return mcp ? [{ offer, mcp }] : [];
  });
}

export function workspaceMcp(state: Pick<WorkspaceLogState, "offers" | "roles">): McpOffer[] {
  const found = new Map<string, McpOffer>();
  for (const item of mcpOffers(state).sort((left, right) => (left.offer.id < right.offer.id ? -1 : 1))) {
    if (!state.roles[item.offer.member] || item.offer.answer !== "accepted" || found.has(item.mcp.prefix)) continue;
    found.set(item.mcp.prefix, item);
  }
  return [...found.values()].slice(0, remoteMcpLimits.servers);
}

export function mcpNoRoom(state: Pick<WorkspaceLogState, "offers" | "roles">, mcp: Pick<LentMcp, "id" | "prefix">): string | undefined {
  const others = workspaceMcp(state).filter(item => item.mcp.id !== mcp.id);
  if (others.some(item => item.mcp.prefix === mcp.prefix)) return `That workspace has an MCP server whose tools start with ${mcp.prefix}_ already: keep this one under another name, or have that one turned off first`;
  if (others.length >= remoteMcpLimits.servers) return `That workspace has ${remoteMcpLimits.servers} MCP servers already, the most its sessions use: have one turned off first`;
  return undefined;
}

const SOURCE_NAME = /^source\.([0-9a-f]{16})$/;

export interface LentSource { id: string; provider: DocumentKind; item: string; type: DocumentItemType; title: string; url: string }

export const sourceOfferId = (provider: DocumentKind, item: string): string => remoteMcpToolKey(`${provider}\n${item}`);
export const sourceOfferName = (id: string): string => `source.${id}`;

export function sourceOfferValue(source: Omit<LentSource, "id">): Json {
  return { kind: "source", provider: source.provider, item: source.item, type: source.type, title: source.title, url: source.url };
}

export function offeredSource(offer: Pick<WorkspaceOffer, "name" | "value">): LentSource | undefined {
  const id = SOURCE_NAME.exec(offer.name)?.[1];
  const value = offer.value;
  if (!id || !value || typeof value !== "object" || Array.isArray(value) || value.kind !== "source" || Object.keys(value).sort().join() !== "item,kind,provider,title,type,url") return undefined;
  if (!documentKind(value.provider) || typeof value.item !== "string" || !value.item || value.item.length > 256 || /[\x00-\x1f\x7f]/.test(value.item) || sourceOfferId(value.provider, value.item) !== id
    || !(documentItemTypes as readonly unknown[]).includes(value.type) || typeof value.title !== "string" || !value.title || value.title.length > sourceLimits.title || /[\x00-\x1f\x7f]/.test(value.title)
    || typeof value.url !== "string" || value.url.length > 2048 || !/^https:\/\/[^\s]+$/.test(value.url)) return undefined;
  return { id, provider: value.provider, item: value.item, type: value.type as DocumentItemType, title: value.title, url: value.url };
}

export interface SourceOffer { offer: WorkspaceOffer; source: LentSource }

export function sourceOffers(state: Pick<WorkspaceLogState, "offers">): SourceOffer[] {
  return state.offers.flatMap(offer => {
    const source = offeredSource(offer);
    return source ? [{ offer, source }] : [];
  });
}

export function workspaceSources(state: Pick<WorkspaceLogState, "offers" | "roles">): SourceOffer[] {
  const found = new Map<string, SourceOffer>();
  for (const item of sourceOffers(state).sort((left, right) => (left.offer.id < right.offer.id ? -1 : 1))) {
    if (!state.roles[item.offer.member] || item.offer.answer !== "accepted" || found.has(item.source.id)) continue;
    found.set(item.source.id, item);
  }
  return [...found.values()].slice(0, sourceLimits.documents);
}

export const EXTENSION_OFFER = "extension.";

function slugged(prefix: string, key: string): string {
  const slug = key.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "x";
  let hash = 0x811c9dc5;
  for (const unit of new TextEncoder().encode(key)) hash = Math.imul(hash ^ unit, 0x01000193) >>> 0;
  return `${prefix}${slug}-${hash.toString(16).padStart(8, "0")}`;
}

export function extensionOfferName(source: string): string {
  return slugged(EXTENSION_OFFER, extensionPackageKey(source).toLowerCase());
}

export interface OfferedBundle {
  kind: BundleKind;
  name: string;
  description: string;
  digest: string;
  bytes: number;
  skills: { name: string; description: string }[];
}

export function bundleOfferName(kind: BundleKind, name: string): string {
  if (!BUNDLE_NAME.test(name)) throw new Error("A skill or a plugin is named in letters, digits, dots, dashes and underscores, at most 64");
  return slugged(`${kind}.`, name.toLowerCase());
}

const brief = (text: string): string => text.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, bundleLimits.offered);

export function bundleOfferValue(bundle: OfferedBundle): Json {
  return {
    kind: bundle.kind, name: bundle.name, description: brief(bundle.description), digest: bundle.digest, bytes: bundle.bytes,
    skills: bundle.skills.slice(0, bundleLimits.skills).map(skill => ({ name: skill.name, description: brief(skill.description) })),
  };
}

export function offeredBundle(offer: Pick<WorkspaceOffer, "name" | "value">): OfferedBundle | undefined {
  const value = offer.value;
  if (!value || typeof value !== "object" || Array.isArray(value) || !(bundleKinds as readonly unknown[]).includes(value.kind)) return undefined;
  if (Object.keys(value).sort().join() !== "bytes,description,digest,kind,name,skills") return undefined;
  const kind = value.kind as BundleKind;
  const text = (item: unknown): item is string => typeof item === "string" && item.length <= bundleLimits.offered && !/[\x00-\x1f\x7f]/.test(item);
  if (typeof value.name !== "string" || !BUNDLE_NAME.test(value.name) || offer.name !== bundleOfferName(kind, value.name) || !text(value.description)
    || typeof value.digest !== "string" || !BUNDLE_DIGEST.test(value.digest) || !Number.isSafeInteger(value.bytes) || (value.bytes as number) < 1 || (value.bytes as number) > 2 * bundleLimits.bytes
    || !Array.isArray(value.skills) || !value.skills.length || value.skills.length > bundleLimits.skills) return undefined;
  const skills: { name: string; description: string }[] = [];
  for (const item of value.skills) {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).sort().join() !== "description,name" || typeof item.name !== "string" || !BUNDLE_NAME.test(item.name)
      || !text(item.description) || skills.some(other => other.name === item.name)) return undefined;
    skills.push({ name: item.name, description: item.description });
  }
  return { kind, name: value.name, description: value.description, digest: value.digest, bytes: value.bytes as number, skills };
}

export interface BundleOffer { offer: WorkspaceOffer; bundle: OfferedBundle }

export function bundleOffers(state: Pick<WorkspaceLogState, "offers">): BundleOffer[] {
  return state.offers.flatMap(offer => {
    const bundle = offeredBundle(offer);
    return bundle ? [{ offer, bundle }] : [];
  });
}

export function workspaceBundles(state: Pick<WorkspaceLogState, "offers" | "roles">): BundleOffer[] {
  const found = new Map<string, BundleOffer>();
  for (const item of bundleOffers(state).sort((left, right) => (left.offer.id < right.offer.id ? -1 : 1))) {
    if (!state.roles[item.offer.member] || item.offer.answer !== "accepted") continue;
    const key = `${item.bundle.kind}\0${item.bundle.name.toLowerCase()}`;
    if (!found.has(key)) found.set(key, item);
  }
  return [...found.values()];
}

export function namesBundle(state: Pick<WorkspaceLogState, "offers" | "roles">, digest: string): boolean {
  return bundleOffers(state).some(item => item.bundle.digest === digest && item.offer.answer !== "disallowed" && state.roles[item.offer.member] !== undefined);
}

export interface OfferedExtension {
  source: string;
  tools: ExtensionToolMode;
  settings: ExtensionSettings;
  integrity?: string;
}

export function extensionOfferValue(extension: OfferedExtension): Json {
  return { kind: "extension", source: extension.source, tools: extension.tools, settings: extension.settings, ...(extension.integrity ? { integrity: extension.integrity } : {}) };
}

export function offeredExtension(offer: Pick<WorkspaceOffer, "name" | "value">): OfferedExtension | undefined {
  const value = offer.value;
  if (!value || typeof value !== "object" || Array.isArray(value) || value.kind !== "extension") return undefined;
  const { kind: _kind, ...rest } = value;
  let parsed;
  try { parsed = parseWorkspaceExtension({ ...rest, enabled: true }); } catch { return undefined; }
  if (offer.name !== extensionOfferName(parsed.source)) return undefined;
  return { source: parsed.source, tools: parsed.tools, settings: parsed.settings, ...(parsed.integrity ? { integrity: parsed.integrity } : {}) };
}

export function workspaceExtensions(state: Pick<WorkspaceLogState, "offers" | "roles">): WorkspaceExtension[] {
  const found = new Map<string, WorkspaceExtension>();
  for (const offer of [...state.offers].sort((left, right) => (left.id < right.id ? -1 : 1))) {
    if (!state.roles[offer.member] || (offer.answer !== "accepted" && offer.answer !== "disabled")) continue;
    const extension = offeredExtension(offer);
    if (!extension) continue;
    const key = extensionPackageKey(extension.source);
    const known = found.get(key);
    if (known && (known.enabled || offer.answer !== "accepted")) continue;
    found.set(key, { ...extension, enabled: offer.answer === "accepted" });
  }
  return [...found.values()].slice(0, extensionLimits.workspace + pikiExtensions.length);
}

export function starterExtensionOffers(founder: string, id: () => string): WorkspaceOffer[] {
  return defaultWorkspaceExtensions.map(source => {
    const integrity = defaultExtensionIntegrity[source];
    const extension: OfferedExtension = { source, tools: "automatic", settings: {}, ...(integrity ? { integrity } : {}) };
    return { id: id(), member: founder, name: extensionOfferName(source), value: extensionOfferValue(extension), answer: starterWorkspaceExtensions.includes(source) ? "accepted" as const : "disabled" as const, by: founder };
  });
}
