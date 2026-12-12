import type { UserLogState } from "./user-log.js";

export interface GitHubReachSettings {
  anyRepository: boolean;
}

export const GITHUB_REACH_SETTING = "github.reach";

export function githubReachOn(user: Pick<UserLogState, "settings"> | undefined, workspace: string): boolean {
  const value = user?.settings[GITHUB_REACH_SETTING];
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>)[workspace] === true);
}

export function withGithubReach(user: Pick<UserLogState, "settings"> | undefined, workspace: string, on: boolean): Record<string, boolean> {
  const value = user?.settings[GITHUB_REACH_SETTING];
  const kept = value && typeof value === "object" && !Array.isArray(value) ? { ...value as Record<string, boolean> } : {};
  if (on) kept[workspace] = true;
  else delete kept[workspace];
  return kept;
}
