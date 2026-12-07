import type { MeshSessionAction } from "./mesh.js";
import { starterExtensionOffers } from "./mesh-offers.js";
import { WORKSPACE_RULES, type WorkspaceLogState } from "./workspace-log.js";

export const PERSONAL_NAME = "Personal";

export const PERSONAL_BROWSER = "A browser reads your personal sessions, and does nothing else in them: use an app or a host of yours to start one or to send it a message";

export const isPersonal = (workspace: string, person: string): boolean => workspace === person;

export const PERSONAL_MOVE = "A personal session runs on its host itself, and isn't moved to another host or made there from another's backup yet: start a new personal session there";

export const personalBrowserActions: readonly MeshSessionAction[] = ["view", "entries", "artifacts", "resources", "activity", "connections", "schedules", "export"];

export const personalAllows = (action: MeshSessionAction | "start", browser: boolean): boolean => !browser || (personalBrowserActions as readonly string[]).includes(action);

export function personalState(person: string): WorkspaceLogState {
  let next = 0;
  return {
    log: person, rules: WORKSPACE_RULES, name: PERSONAL_NAME, founder: person, owners: [person], roles: { [person]: "owner" }, unconfirmed: {}, grants: {},
    settings: {}, offers: starterExtensionOffers(person, () => `personal-${next++}`), successors: [], heads: [], waiting: [], refused: [],
  };
}
