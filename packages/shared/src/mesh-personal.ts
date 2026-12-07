import { starterExtensionOffers } from "./mesh-offers.js";
import type { Permission } from "./types.js";
import { WORKSPACE_RULES, type WorkspaceLogState } from "./workspace-log.js";

export const PERSONAL_NAME = "Personal";

export const PERSONAL_BROWSER = "A browser reads your personal sessions, and does nothing else in them: use an app or a host of yours to start one or to send it a message";

export const isPersonal = (workspace: string, person: string): boolean => workspace === person;

export const personalAllows = (permission: Permission, browser: boolean): boolean => !browser || permission === "read";

export function personalState(person: string): WorkspaceLogState {
  let next = 0;
  return {
    log: person, rules: WORKSPACE_RULES, name: PERSONAL_NAME, founder: person, owners: [person], roles: { [person]: "owner" }, unconfirmed: {}, grants: {},
    settings: {}, offers: starterExtensionOffers(person, () => `personal-${next++}`), successors: [], heads: [], waiting: [], refused: [],
  };
}
