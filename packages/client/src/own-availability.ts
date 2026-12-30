import { browserMayAsk, type MeshOwnAction } from "../../shared/src/mesh";

export type Availability = true | { reason: string };

export const APP_DOWNLOADS = "https://github.com/OpenCara/pikibun/releases/latest";

const ELSEWHERE = "your hosts answer that only to the Pikibun app and to each other. Use the app, or pikibun mesh on a host";

export const browserRefusals = {
  gitAccounts: {
    actions: ["credentials", "credential-add", "credential-remove", "credential-repositories", "credentials-sync", "github-device", "github-device-check"],
    what: "Your Git accounts aren't shown in a browser",
  },
  modelKeys: { actions: ["model-keys", "model-key-add", "model-key-remove", "model-keys-sync"], what: "Your model keys aren't shown in a browser" },
  documents: {
    actions: ["sources", "source-connect", "source-remove", "source-resolve", "source-sign-in", "source-sign-in-finish"],
    what: "Your document accounts aren't shown in a browser",
  },
  mcp: { actions: ["mcp", "mcp-add", "mcp-remove", "mcp-discover", "mcp-read-only", "mcp-use", "mcp-sign-in", "mcp-sign-in-finish"], what: "Your MCP servers aren't shown in a browser" },
  accounts: { actions: ["credentials", "model-keys", "sources", "mcp"], what: "Your Git accounts, model keys, document accounts and MCP servers aren't shown in a browser" },
  library: { actions: ["library", "library-add", "library-remove", "library-sync", "library-bundle"], what: "Your library isn't shown in a browser" },
  templates: { actions: ["templates", "template-save", "template-get", "template-remove", "templates-sync"], what: "Your workspace templates aren't shown in a browser" },
  skills: { actions: ["bundle-put"], what: "A skill or a plugin isn't offered to a workspace from a browser" },
  accountBackup: { actions: ["account", "account-backup"], what: "A backup isn't kept in your account from a browser" },
  backupKeys: { actions: ["backup-keys", "backup-keys-sync"], what: "A backup made in a browser holds none of your hosts' backup keys" },
  hostConfig: { actions: ["host-config"], what: "A host's configuration isn't changed from a browser" },
  hostModels: { actions: ["host-model"], what: "Which models a host offers isn't changed from a browser" },
  hostGrants: { actions: ["host-grant", "host-grant-remove"], what: "Host command access isn't granted or removed from a browser" },
  hostExtensions: { actions: ["host-extension", "host-config"], what: "A host's extensions aren't installed, removed or set up from a browser" },
  hostStorage: { actions: ["host-storage"], what: "Where a host keeps session backups isn't changed from a browser" },
  formerSessions: { actions: ["former-sessions", "former-bring"], what: "The sessions the previous version left on a host aren't listed in a browser" },
  agentActivity: { actions: ["agent-activity"], what: "What agents did outside the sandbox or across workspaces on a host isn't listed in a browser" },
  githubClaim: { actions: ["claim-github"], what: "Your GitHub account isn't claimed from a browser" },
  githubNames: { actions: ["claims-check"], what: "Members' GitHub names aren't checked in a browser" },
} as const satisfies Record<string, { actions: readonly MeshOwnAction[]; what: string }>;

export type OwnFeature = keyof typeof browserRefusals;

const refused = (what: string): { reason: string } => ({ reason: `${what}: ${ELSEWHERE}.` });

export function ownAvailable(kind: string | undefined, feature: OwnFeature): Availability {
  const { actions, what } = browserRefusals[feature];
  return kind !== "browser" || actions.every(browserMayAsk) ? true : refused(what);
}

export function askAvailable(kind: string | undefined, action: MeshOwnAction): Availability {
  if (kind !== "browser" || browserMayAsk(action)) return true;
  const named = Object.values(browserRefusals).find(item => (item.actions as readonly MeshOwnAction[]).includes(action));
  return refused(named?.what ?? `A browser doesn't ask your hosts for "${action}"`);
}
