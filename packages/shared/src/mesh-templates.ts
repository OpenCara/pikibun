import { extensionLimits, parseWorkspaceExtension } from "./host-extensions.js";
import { canonicalJson } from "./identity.js";
import { settingKey, settingValue, type Json } from "./log-rules.js";
import { IMPORT_SOURCE_SETTING, IMPORTED_MEMBER_SETTING } from "./mesh.js";
import { OPERATION_ID } from "./mesh-log.js";
import { workspaceExtensions, type OfferedExtension } from "./mesh-offers.js";
import { pikiExtensions } from "./piki-extensions.js";
import type { WorkspaceLogState } from "./workspace-log.js";

export const TEMPLATE_ID = /^[0-9a-f]{16}$/;
export const templateLimits = Object.freeze({ templates: 32, bytes: 256 * 1024, name: 80, settings: 1024, removed: 512, removedDays: 90 });

const NAME = new RegExp(`^[^\\x00-\\x1f\\x7f]{1,${templateLimits.name}}$`);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const WORKSPACE_NAME = /^[^\x00-\x1f\x7f]{1,100}$/;
const encoder = new TextEncoder();

export type TemplateExtension = OfferedExtension & { enabled: boolean };

export interface TemplateParts {
  settings: Record<string, Json>;
  extensions: TemplateExtension[];
}

export interface WorkspaceTemplate extends TemplateParts {
  id: string;
  name: string;
  addedAt: string;
  from: { workspace: string; name: string };
}

export interface TemplateSummary {
  id: string;
  name: string;
  addedAt: string;
  from: { workspace: string; name: string };
  settings: string[];
  extensions: { source: string; enabled: boolean }[];
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export const carriedSetting = (key: string, value: unknown): value is Json =>
  key !== IMPORT_SOURCE_SETTING && !key.startsWith(IMPORTED_MEMBER_SETTING) && settingKey(key) && value !== null && settingValue(value);

export function templateName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  return NAME.test(name) ? name : undefined;
}

export function templateParts(state: Pick<WorkspaceLogState, "settings" | "offers" | "roles">): TemplateParts {
  const settings = Object.fromEntries(Object.entries(state.settings).filter(([key, value]) => carriedSetting(key, value)).sort(([left], [right]) => (left < right ? -1 : 1)));
  const extensions = workspaceExtensions(state).map(({ source, tools, settings: chosen, integrity, enabled }) => ({ source, tools, settings: chosen, ...(integrity ? { integrity } : {}), enabled }));
  return { settings, extensions };
}

function parseExtension(value: unknown): TemplateExtension | undefined {
  try {
    const parsed = parseWorkspaceExtension(value);
    return { source: parsed.source, tools: parsed.tools, settings: parsed.settings, ...(parsed.integrity ? { integrity: parsed.integrity } : {}), enabled: parsed.enabled };
  } catch {
    return undefined;
  }
}

export function parseTemplateParts(value: unknown): TemplateParts | undefined {
  const input = record(value);
  const settings = record(input?.settings);
  if (!input || !settings || !Array.isArray(input.extensions)) return undefined;
  const entries = Object.entries(settings);
  if (entries.length > templateLimits.settings || !entries.every(([key, setting]) => carriedSetting(key, setting))) return undefined;
  if (input.extensions.length > extensionLimits.workspace + pikiExtensions.length) return undefined;
  const extensions = input.extensions.map(parseExtension);
  if (!extensions.every(item => item !== undefined)) return undefined;
  return { settings: settings as Record<string, Json>, extensions: extensions as TemplateExtension[] };
}

function parseFrom(value: unknown): WorkspaceTemplate["from"] | undefined {
  const from = record(value);
  return from && Object.keys(from).length === 2 && typeof from.workspace === "string" && OPERATION_ID.test(from.workspace) && typeof from.name === "string" && WORKSPACE_NAME.test(from.name)
    ? { workspace: from.workspace, name: from.name } : undefined;
}

export const templateBytes = (template: TemplateParts & Partial<WorkspaceTemplate>): number => encoder.encode(canonicalJson(template as unknown as Json)).length;

export function parseTemplate(value: unknown): WorkspaceTemplate | undefined {
  const input = record(value);
  if (!input || !Object.keys(input).every(key => ["id", "name", "addedAt", "from", "settings", "extensions"].includes(key))) return undefined;
  const parts = parseTemplateParts(input);
  const from = parseFrom(input.from);
  const name = templateName(input.name);
  if (!parts || !from || !name || name !== input.name || typeof input.id !== "string" || !TEMPLATE_ID.test(input.id) || typeof input.addedAt !== "string" || !ISO.test(input.addedAt)) return undefined;
  const template = { id: input.id, name, addedAt: input.addedAt, from, ...parts };
  return templateBytes(template) <= templateLimits.bytes ? template : undefined;
}

export const templateSummary = (template: WorkspaceTemplate): TemplateSummary => ({
  id: template.id, name: template.name, addedAt: template.addedAt, from: { ...template.from },
  settings: Object.keys(template.settings).sort(), extensions: template.extensions.map(item => ({ source: item.source, enabled: item.enabled })),
});

export interface TemplateMark {
  id: string;
  name: string;
  addedAt: string;
}

export function parseTemplateMarks(value: unknown): TemplateMark[] | undefined {
  if (!Array.isArray(value) || value.length > templateLimits.templates) return undefined;
  const marks = value.map(item => {
    const input = record(item);
    const name = templateName(input?.name);
    return input && Object.keys(input).length === 3 && typeof input.id === "string" && TEMPLATE_ID.test(input.id) && name === input.name
      && typeof input.addedAt === "string" && ISO.test(input.addedAt) ? { id: input.id, name, addedAt: input.addedAt } : undefined;
  });
  return marks.every(item => item !== undefined) ? marks as TemplateMark[] : undefined;
}
