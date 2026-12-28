import { fromBase64url } from "./identity.js";
import { RESERVED_SETTING, type Json } from "./log-rules.js";
import type { MeshSessionAction } from "./mesh.js";
import { hasPermission, managesSession, roleSessionCeiling, sessionCreatorRoles, sessionRolePermissions, workspaceManagerRoles, workspaceSessionPermissions } from "./policy.js";
import { canonicalGroupTools, isGroupTool, roleGroupNames, roleTools, toolGroupLimits, toolsOff, type GroupTool, type MemberToolGroup } from "./tool-groups.js";
import { canonicalToolName, permissions, sessionRoles, type Permission, type SessionRole, type WorkspaceRole } from "./types.js";
import type { UserLogState } from "./user-log.js";
import type { WorkspaceLogState } from "./workspace-log.js";

export const GIT_NAME_SETTING = "git.name";
export const GIT_EMAIL_SETTING = "git.email";

export function gitIdentity(settings: Readonly<Record<string, unknown>> | undefined): { name?: string; email?: string } {
  const name = settings?.[GIT_NAME_SETTING];
  const email = settings?.[GIT_EMAIL_SETTING];
  return {
    ...(typeof name === "string" && name.trim() && name.length <= 100 && !/[\x00-\x1f\x7f<>]/.test(name) ? { name: name.trim() } : {}),
    ...(typeof email === "string" && /^[^\s<>@\x00-\x1f\x7f]{1,64}@[^\s<>@\x00-\x1f\x7f]{1,190}$/.test(email) ? { email } : {}),
  };
}

export const sessionActionPermissions: Readonly<Record<MeshSessionAction, Permission>> = {
  view: "read", entries: "read", artifacts: "read", resources: "read",
  ask: "ask", withdraw: "ask",
  submit: "write", stop: "write", files: "write", changes: "write", revert: "write", upload: "write", image: "write",
  restart: "manage", grants: "manage", grant: "manage",
  rename: "manage", output: "manage", archive: "manage", unarchive: "read", pack: "read", sudo: "write", tunnel: "write", activity: "read", connections: "read", schedules: "read", schedule: "write",
  handover: "manage", backup: "manage", export: "read", "pull-request": "read", link: "read", translate: "write",
};

export const ownerSessionActions: readonly MeshSessionAction[] = ["restart", "pack", "sudo", "handover", "backup"];
export const managerSessionActions: readonly MeshSessionAction[] = ["rename", "output", "archive", "unarchive"];
export const archivedSessionRefuses: readonly MeshSessionAction[] = ["ask", "submit", "upload", "revert", "restart", "sudo", "tunnel", "rename", "schedule", "handover", "backup", "translate"];


export const TOOL_GROUP_SETTING = "tools.group.";
export const TOOL_MEMBER_SETTING = "tools.member.";
const GROUP_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface SessionStanding {
  owner: string;
  grants: Readonly<Record<string, SessionRole>>;
}

export type DeviceStanding = "enrolled" | "expired" | "unknown" | "unproven" | "off";

export type SessionRefusal = "device" | "expired" | "unproven" | "off" | "member" | "owner-left" | "permission" | "owner" | "manager";

export interface SessionDecision {
  allowed: boolean;
  refusal?: SessionRefusal;
  role?: WorkspaceRole;
  permissions: Permission[];
}

export function deviceStanding(user: UserLogState | undefined, device: string, now: number, proven?: boolean): DeviceStanding {
  const enrolled = user?.devices.find(item => item.key === device);
  if (!enrolled) return "unknown";
  if (proven !== undefined && (enrolled.kind === "browser") !== proven) return "unproven";
  if (enrolled.until === undefined) return "enrolled";
  const until = Date.parse(enrolled.until);
  return Number.isFinite(until) && until > now ? "enrolled" : "expired";
}

export function isSessionRole(value: unknown): value is SessionRole {
  return typeof value === "string" && (sessionRoles as readonly string[]).includes(value);
}

export function memberSessionPermissions(workspace: WorkspaceLogState, person: string, session: SessionStanding): Permission[] {
  const role = workspace.roles[person];
  if (!role || !workspace.roles[session.owner]) return [];
  if (person === session.owner) return [...permissions];
  const held = new Set<Permission>(workspaceSessionPermissions(role));
  const granted = session.grants[person];
  if (granted) for (const permission of sessionRolePermissions[granted]) held.add(permission);
  const ceiling = roleSessionCeiling(role);
  return permissions.filter(permission => held.has(permission) && (!ceiling || ceiling.includes(permission)));
}

export function startsSessions(workspace: WorkspaceLogState, person: string): boolean {
  const role = workspace.roles[person];
  return role !== undefined && sessionCreatorRoles.includes(role);
}

export function decideSession(input: {
  workspace: WorkspaceLogState; person: string; session: SessionStanding; permission: Permission; ownerOnly?: boolean; managerOnly?: boolean; device?: DeviceStanding;
}): SessionDecision {
  const { workspace, person, session } = input;
  if (input.device === "unknown") return { allowed: false, refusal: "device", permissions: [] };
  if (input.device === "expired") return { allowed: false, refusal: "expired", permissions: [] };
  if (input.device === "unproven") return { allowed: false, refusal: "unproven", permissions: [] };
  if (input.device === "off") return { allowed: false, refusal: "off", permissions: [] };
  const role = workspace.roles[person];
  if (!role) return { allowed: false, refusal: "member", permissions: [] };
  if (!workspace.roles[session.owner]) return { allowed: false, refusal: "owner-left", role, permissions: [] };
  const held = memberSessionPermissions(workspace, person, session);
  if (!hasPermission(held, input.permission)) return { allowed: false, refusal: "permission", role, permissions: held };
  if (input.ownerOnly && person !== session.owner) return { allowed: false, refusal: "owner", role, permissions: held };
  if (input.managerOnly && !managesSession(person, session.owner, role)) return { allowed: false, refusal: "manager", role, permissions: held };
  return { allowed: true, role, permissions: held };
}

export function grantRefusal(workspace: WorkspaceLogState, session: SessionStanding, giver: string, member: string, role: SessionRole): string | undefined {
  if (member === session.owner) return "The session's owner always has full access to it";
  const memberRole = workspace.roles[member];
  if (!memberRole) return "A session role is given to a member of the session's workspace";
  const asked = sessionRolePermissions[role];
  const ceiling = roleSessionCeiling(memberRole);
  if (ceiling && asked.some(permission => !ceiling.includes(permission))) return "A viewer of the workspace can only be a session's viewer";
  const held = memberSessionPermissions(workspace, giver, session);
  if (asked.some(permission => !hasPermission(held, permission))) return "Nobody gives a session role with a permission they lack";
  return undefined;
}

export function personSettingName(person: string): string {
  return Array.from(fromBase64url(person), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function toolGroupKey(name: string, senior = false): string {
  if (!GROUP_NAME.test(name)) throw new Error("A tool group's name in a setting is lowercase letters, digits and dashes, at most 40");
  return `${senior ? RESERVED_SETTING : ""}${TOOL_GROUP_SETTING}${name}`;
}

export function toolMemberKey(person: string, senior = false): string {
  return `${senior ? RESERVED_SETTING : ""}${TOOL_MEMBER_SETTING}${personSettingName(person)}`;
}

export function parseToolGroupSetting(value: Json | undefined): { name: string; tools: GroupTool[] } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { name, tools, ...rest } = value;
  if (Object.keys(rest).length || typeof name !== "string" || !name.trim() || name.length > toolGroupLimits.name || /[\x00-\x1f\x7f]/.test(name)
    || !Array.isArray(tools) || tools.some(tool => typeof tool !== "string" || !isGroupTool(canonicalToolName(tool)))) return undefined;
  return { name, tools: canonicalGroupTools(tools) };
}

export function memberTools(workspace: WorkspaceLogState, person: string): { name: string; tools: GroupTool[] } | undefined {
  const role = workspace.roles[person];
  if (!role) return undefined;
  const senior = workspaceManagerRoles.includes(role);
  const chosen = workspace.settings[toolMemberKey(person, senior)];
  const group = typeof chosen === "string" && GROUP_NAME.test(chosen) ? parseToolGroupSetting(workspace.settings[toolGroupKey(chosen, senior)]) : undefined;
  return group ?? { name: roleGroupNames[role], tools: [...roleTools[role]] };
}

export function memberToolGroups(workspace: WorkspaceLogState): Record<string, MemberToolGroup> {
  const groups: Record<string, MemberToolGroup> = {};
  for (const person of Object.keys(workspace.roles)) {
    const group = memberTools(workspace, person)!;
    const off = toolsOff(group.tools);
    if (off.length) groups[person] = { name: group.name, off };
  }
  return groups;
}
