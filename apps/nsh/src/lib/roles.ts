import { assignableWorkspaceRoles, type AssignableWorkspaceRole, type WorkspaceRole } from "../../../../packages/shared/src/types";
import { adminManagedRoles } from "../../../../packages/shared/src/policy";

export const roleLabel: Record<WorkspaceRole, string> = { owner: "Owner", admin: "Admin", collaborator: "Collaborator", member: "Member", viewer: "Viewer" };
export const roleHint: Record<AssignableWorkspaceRole, string> = {
  admin: "Collaborator, and manages the workspace: members, models, repositories and settings",
  collaborator: "Starts sessions, and sends messages to any session shared with the workspace",
  member: "Starts sessions, and follows other shared sessions read-only unless granted more",
  viewer: "Follows shared sessions read-only, and can't start sessions",
};
export const assignableRoles = (owner: boolean): AssignableWorkspaceRole[] => assignableWorkspaceRoles.filter(item => owner || adminManagedRoles.includes(item));
