export const agentActivityLimits = { listed: 200, titleChars: 200, nameChars: 100 } as const;

export const agentReachActions = ["list", "search", "read", "ask", "send", "stop", "archive"] as const;
export type AgentReachAction = (typeof agentReachActions)[number];
export const agentHostEnvironments = ["asked", "inherited", "unsandboxed"] as const;
export type AgentHostEnvironment = (typeof agentHostEnvironments)[number];

export interface AgentActivity {
  action: "create" | AgentReachAction;
  person: string;
  personName?: string;
  workspace: string;
  workspaceName?: string;
  session?: string;
  sessionTitle?: string;
  hostEnvironment?: AgentHostEnvironment;
  fromWorkspace?: string;
  fromWorkspaceName?: string;
  fromSession?: string;
  fromTitle?: string;
  count: number;
  first: string;
  last: string;
}

export interface AgentRecord {
  activity: AgentActivity[];
  total?: number;
  dropped?: string;
}

const ID = /^[A-Za-z0-9._-]{1,200}$/;
const line = (value: unknown, most: number): value is string => typeof value === "string" && value.length > 0 && value.length <= most && !/[\x00-\x1f\x7f]/.test(value);
const time = (value: unknown): value is string => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
const id = (value: unknown): value is string => typeof value === "string" && ID.test(value);

export function parseAgentActivity(value: unknown): AgentActivity | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  const optional = (name: string, valid: (field: unknown) => boolean) => item[name] === undefined || valid(item[name]);
  const named = (field: unknown) => line(field, agentActivityLimits.nameChars);
  const titled = (field: unknown) => line(field, agentActivityLimits.titleChars);
  if ((item.action !== "create" && !(agentReachActions as readonly unknown[]).includes(item.action)) || !id(item.person) || !id(item.workspace)
    || !optional("personName", named) || !optional("workspaceName", named) || !optional("session", id) || !optional("sessionTitle", titled)
    || !optional("hostEnvironment", field => (agentHostEnvironments as readonly unknown[]).includes(field)) || !optional("fromWorkspace", id) || !optional("fromWorkspaceName", named)
    || !optional("fromSession", id) || !optional("fromTitle", titled) || !Number.isSafeInteger(item.count) || (item.count as number) < 0 || !time(item.first) || !time(item.last)) return undefined;
  const kept = (name: keyof AgentActivity): Partial<AgentActivity> => (item[name] === undefined ? {} : { [name]: item[name] });
  return {
    action: item.action, person: item.person, ...kept("personName"), workspace: item.workspace, ...kept("workspaceName"),
    ...kept("session"), ...kept("sessionTitle"), ...kept("hostEnvironment"), ...kept("fromWorkspace"), ...kept("fromWorkspaceName"), ...kept("fromSession"), ...kept("fromTitle"),
    count: item.count, first: item.first, last: item.last,
  } as AgentActivity;
}

export function parseAgentActivities(value: unknown): AgentActivity[] {
  return Array.isArray(value) ? value.slice(0, agentActivityLimits.listed).map(parseAgentActivity).filter((item): item is AgentActivity => item !== undefined) : [];
}

export function parseAgentRecord(value: { activity?: unknown; total?: unknown; dropped?: unknown }): AgentRecord {
  const activity = parseAgentActivities(value.activity);
  return {
    activity,
    ...(Number.isSafeInteger(value.total) && (value.total as number) >= activity.length ? { total: value.total as number } : {}),
    ...(time(value.dropped) ? { dropped: value.dropped } : {}),
  };
}

const workspaceLabel = (id: string, name: string | undefined): string => name ?? `workspace ${id.slice(0, 8)}`;
const quoted = (title: string): string => `\u201c${title}\u201d`;

function sessionLabel(item: AgentActivity): string {
  if (item.sessionTitle) return `the session ${quoted(item.sessionTitle)}`;
  return item.session ? `session ${item.session.slice(0, 12)}` : item.action === "create" ? "a session" : "a session on another host";
}

function asker(item: AgentActivity): string {
  const workspace = item.fromWorkspace ? workspaceLabel(item.fromWorkspace, item.fromWorkspaceName) : workspaceLabel(item.workspace, item.workspaceName);
  if (item.fromTitle) return `An agent in ${workspace}'s session ${quoted(item.fromTitle)}`;
  return item.fromSession ? `An agent in ${workspace}'s session ${item.fromSession.slice(0, 12)}` : `An agent in a session of ${workspace}`;
}

const placed: Record<AgentHostEnvironment, string> = {
  asked: ", directly on this host, outside the sandbox, as it asked (host_environment)",
  inherited: ", directly on this host, outside the sandbox, beside its parent there",
  unsandboxed: " on this host, which runs every session without a sandbox",
};

export function agentActivityLine(item: AgentActivity): string {
  const there = workspaceLabel(item.workspace, item.workspaceName);
  const target = sessionLabel(item);
  const did = item.action === "create" ? `started ${target}${item.fromWorkspace ? ` in ${there}` : ""}${item.hostEnvironment ? placed[item.hostEnvironment] : ""}`
    : item.action === "list" ? `listed the sessions of ${there}`
      : item.action === "search" ? `searched the sessions of ${there}`
        : item.action === "read" ? `read ${target} of ${there}`
          : item.action === "ask" ? `asked ${target} of ${there} a question`
            : item.action === "send" ? `sent a message to ${target} of ${there}`
              : item.action === "stop" ? `stopped ${target} of ${there}` : `archived ${target} of ${there}`;
  return `${asker(item)} ${did}`;
}
