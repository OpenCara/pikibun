import { workspaceRoles, type WorkspaceRole } from "./types.js";

export const WORKSPACE_EXPORT_FORMAT = "pikibun-workspace-export-v1";

export const workspaceExportLimits = {
  bytes: 16 * 1024 * 1024,
  members: 5000,
  name: 100,
  sections: 64,
} as const;

export interface WorkspaceExportMember {
  id: string;
  name: string;
  login?: string;
  role: WorkspaceRole;
}

export interface WorkspaceExport {
  format: typeof WORKSPACE_EXPORT_FORMAT;
  exportedAt: string;
  server: string;
  workspace: { id: string; name: string };
  members: WorkspaceExportMember[];
  settings: Record<string, unknown>;
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const SECTION = /^[a-z][a-z0-9-]{0,63}$/;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown, most: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= most && !/[\x00-\x1f\x7f]/.test(value);
}

function origin(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 300) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value;
  } catch {
    return false;
  }
}

export function parseWorkspaceExport(value: unknown): WorkspaceExport {
  const invalid = (): never => { throw new Error("That isn't a workspace a Pikibun server exported"); };
  const input = record(value);
  const workspace = record(input?.workspace);
  const settings = record(input?.settings);
  if (!input || input.format !== WORKSPACE_EXPORT_FORMAT || typeof input.exportedAt !== "string" || !TIMESTAMP.test(input.exportedAt) || !origin(input.server)
    || !workspace || !text(workspace.id, 128) || !text(workspace.name, workspaceExportLimits.name) || !settings || Object.keys(settings).length > workspaceExportLimits.sections
    || Object.keys(settings).some(section => !SECTION.test(section)) || !Array.isArray(input.members) || input.members.length < 1 || input.members.length > workspaceExportLimits.members) return invalid();
  const seen = new Set<string>();
  const members = (input.members as unknown[]).map((item): WorkspaceExportMember => {
    const member = record(item);
    if (!member || !text(member.id, 128) || seen.has(member.id) || !text(member.name, 200) || (member.login !== undefined && !text(member.login, 200))
      || typeof member.role !== "string" || !(workspaceRoles as readonly string[]).includes(member.role)) return invalid();
    seen.add(member.id);
    return { id: member.id, name: member.name, ...(member.login === undefined ? {} : { login: member.login }), role: member.role as WorkspaceRole };
  });
  if (members.filter(member => member.role === "owner").length !== 1 || members[0]!.role !== "owner") return invalid();
  return { format: WORKSPACE_EXPORT_FORMAT, exportedAt: input.exportedAt, server: input.server, workspace: { id: workspace.id, name: workspace.name }, members, settings };
}
