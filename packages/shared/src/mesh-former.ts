export const FORMER_AT_ONCE = 50;
export const FORMER_LISTED = 500;

const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export interface FormerSession {
  session: string;
  title: string;
  createdAt: string;
  workspace: string;
  member: string;
  model: { provider: string; modelId: string };
  onHost?: true;
  outcome: "brings" | "brought" | "stays";
  reason?: string;
}

export interface FormerSessions {
  directory: string;
  sessions: FormerSession[];
  more: number;
}

export interface FormerBrought {
  workspace: string;
  name: string;
  sessions: FormerSession[];
}

const line = (value: unknown, most: number): value is string => typeof value === "string" && value.length > 0 && value.length <= most && !/[\x00-\x1f\x7f]/.test(value);

export function parseFormerSession(value: unknown): FormerSession | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  const model = item.model as Record<string, unknown> | null | undefined;
  if (!line(item.session, 128) || !SESSION.test(item.session) || !line(item.title, 200) || !line(item.createdAt, 40) || !line(item.workspace, 128) || !line(item.member, 128)
    || !model || typeof model !== "object" || !line(model.provider, 100) || !line(model.modelId, 200)
    || !["brings", "brought", "stays"].includes(item.outcome as string) || (item.reason !== undefined && !line(item.reason, 400))) return undefined;
  return {
    session: item.session, title: item.title, createdAt: item.createdAt, workspace: item.workspace, member: item.member, model: { provider: model.provider, modelId: model.modelId },
    ...(item.onHost === true ? { onHost: true as const } : {}), outcome: item.outcome as FormerSession["outcome"], ...(typeof item.reason === "string" ? { reason: item.reason } : {}),
  };
}

export function parseFormerChoice(value: unknown): { workspace: string; sessions: string[] } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => key !== "workspace" && key !== "sessions") || !line(input.workspace, 128) || !Array.isArray(input.sessions)) return undefined;
  const sessions = input.sessions;
  if (!sessions.length || sessions.length > FORMER_AT_ONCE || sessions.some(id => typeof id !== "string" || !SESSION.test(id)) || new Set(sessions).size !== sessions.length) return undefined;
  return { workspace: input.workspace, sessions: sessions as string[] };
}
