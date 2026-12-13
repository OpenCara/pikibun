import { defaultExtensionIntegrity, defaultWorkspaceExtensions, isPikiExtensionSource, parseWorkspaceExtension } from "./host-extensions.js";
import { settingKey, settingLimits, settingValue, type Json } from "./log-rules.js";
import { extensionOfferName, extensionOfferValue, type OfferedExtension } from "./mesh-offers.js";
import { parseToolGroupSetting, toolGroupKey } from "./mesh-sessions.js";
import {
  meshRepositoryValue, meshWorkspaceLimits, NETWORK_SETTING, networkSettingValue, parseMeshRepository, repositorySettingKey, sessionSettingChange, sessionSettingKey, type SessionSettingName,
} from "./mesh-workspace.js";
import { parseNetworkPolicy } from "./network.js";
import type { WorkspaceOffer } from "./workspace-log.js";

export interface ImportedSettings {
  settings: Record<string, Json>;
  extensions: (OfferedExtension & { enabled: boolean })[];
  carried: string[];
  left: string[];
}

const SESSION_SECTIONS: readonly [string, SessionSettingName][] = [["transcript", "transcripts"], ["attachments", "attachments"], ["child-sessions", "child-sessions"], ["packing", "packing"], ["cache-warming", "cache-warming"]];

const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)) : []);

function hashed(text: string, seed: number): string {
  let hash = seed >>> 0;
  for (const unit of new TextEncoder().encode(text)) hash = Math.imul(hash ^ unit, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

function hexId(text: string, taken: Set<string>): string | undefined {
  for (let round = 0; round < 8; round++) {
    const id = `${hashed(text, 0x811c9dc5 + round)}${hashed(text, 0x9e3779b9 + round)}`;
    if (!taken.has(id)) return id;
  }
  return undefined;
}

export function importedSettings(sections: Readonly<Record<string, unknown>>): ImportedSettings {
  const settings: Record<string, Json> = {};
  const carried = new Set<string>();
  const set = (section: string, key: string, value: Json): boolean => {
    if (!settingKey(key) || !settingValue(value) || Object.keys(settings).length >= settingLimits.founding - 1) return false;
    settings[key] = value;
    carried.add(section);
    return true;
  };
  if (sections.network !== undefined) {
    try { set("network", NETWORK_SETTING, networkSettingValue(parseNetworkPolicy(sections.network))); } catch { }
  }
  const taken = new Set<string>();
  for (const item of list(sections.repositories).slice(0, meshWorkspaceLimits.repositories)) {
    const id = hexId(`${String(item.host)}/${String(item.fullName).toLowerCase()}`, taken);
    if (!id) continue;
    const value = meshRepositoryValue({
      provider: item.provider as never, host: String(item.host), fullName: String(item.fullName), ...(typeof item.ref === "string" && item.ref ? { ref: item.ref } : {}), ...(item.lfs === true ? { lfs: true as const } : {}),
    });
    if (!parseMeshRepository(id, value)) continue;
    if (set("repositories", repositorySettingKey(id), value)) taken.add(id);
  }
  for (const group of list((sections["tool-groups"] as { groups?: unknown } | undefined)?.groups)) {
    const slug = typeof group.name === "string" ? group.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) : "";
    const value = { name: group.name, tools: group.tools } as Json;
    if (!slug || !parseToolGroupSetting(value)) continue;
    try { set("tool-groups", toolGroupKey(slug), value); } catch { }
  }
  for (const [section, name] of SESSION_SECTIONS) {
    if (sections[section] === undefined) continue;
    const given = sections[section] as Record<string, unknown>;
    try { set(section, sessionSettingKey(name), sessionSettingChange({}, name, name === "transcripts" ? { toolOutput: given?.toolOutput } : given).value); } catch { }
  }
  const extensions: ImportedSettings["extensions"] = [];
  const named = new Set<string>();
  for (const item of list(sections.extensions)) {
    let extension;
    try { extension = parseWorkspaceExtension({ source: item.source, enabled: item.enabled !== false, tools: "automatic", settings: item.settings ?? {}, ...(item.integrity === undefined ? {} : { integrity: item.integrity }) }); } catch { continue; }
    const name = extensionOfferName(extension.source);
    if (named.has(name)) continue;
    named.add(name);
    extensions.push({ source: extension.source, tools: extension.tools, settings: extension.settings, ...(extension.integrity ? { integrity: extension.integrity } : {}), enabled: extension.enabled });
  }
  if (extensions.length) carried.add("extensions");
  const left = Object.keys(sections).filter(section => !carried.has(section) && section !== "workspace").sort();
  return { settings, extensions, carried: [...carried].sort(), left };
}

export function importKeepsOn(extension: OfferedExtension): boolean {
  return isPikiExtensionSource(extension.source)
    || (defaultWorkspaceExtensions.includes(extension.source) && extension.integrity === defaultExtensionIntegrity[extension.source]);
}

export function importedExtensionOffers(extensions: ImportedSettings["extensions"], founder: string, id: () => string, own = false): WorkspaceOffer[] {
  return extensions.map(({ enabled, ...extension }) => ({ id: id(), member: founder, name: extensionOfferName(extension.source), value: extensionOfferValue(extension),
    answer: enabled && (own || importKeepsOn(extension)) ? "accepted" as const : "disabled" as const, by: founder }));
}
