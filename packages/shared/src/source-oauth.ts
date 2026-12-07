import type { DocumentKind } from "./sources.js";

export type HostOAuthKind = Extract<DocumentKind, "google-drive" | "notion" | "dropbox" | "onedrive">;

export interface HostOAuthProvider {
  authorize: string;
  token: string;
  params: Record<string, string>;
  tokenParams?: Record<string, string>;
  pkce: boolean;
  tokenAuth: "form" | "basic";
  needsSecret: boolean;
  register: string;
}

export const SOURCE_CALLBACK_PATH = "/callback";

export const hostOAuthProviders: Record<HostOAuthKind, HostOAuthProvider> = {
  "google-drive": {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    params: { scope: "https://www.googleapis.com/auth/drive.readonly", access_type: "offline", prompt: "consent" },
    pkce: true, tokenAuth: "form", needsSecret: true,
    register: "a Google Cloud OAuth client of the type Desktop app, whose secret Google says isn't one",
  },
  notion: {
    authorize: "https://api.notion.com/v1/oauth/authorize",
    token: "https://api.notion.com/v1/oauth/token",
    params: { owner: "user" },
    pkce: false, tokenAuth: "basic", needsSecret: true,
    register: "a Notion public integration, redirecting to http://127.0.0.1:38421/callback",
  },
  dropbox: {
    authorize: "https://www.dropbox.com/oauth2/authorize",
    token: "https://api.dropboxapi.com/oauth2/token",
    params: { token_access_type: "offline", scope: "account_info.read files.metadata.read files.content.read sharing.read" },
    pkce: true, tokenAuth: "form", needsSecret: false,
    register: "a Dropbox app, redirecting to http://127.0.0.1:38421/callback, signed in with PKCE and no secret",
  },
  onedrive: {
    authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    params: { scope: "offline_access User.Read Files.Read.All", response_mode: "query" },
    tokenParams: { scope: "offline_access User.Read Files.Read.All" },
    pkce: true, tokenAuth: "form", needsSecret: false,
    register: "a Microsoft Entra public client (mobile and desktop), redirecting to http://127.0.0.1:38421/callback",
  },
};

export interface HostOAuthClient { clientId: string; clientSecret?: string }

export const publishedOAuthClients: Partial<Record<HostOAuthKind, HostOAuthClient>> = {};

export const hostOAuthKinds = Object.keys(hostOAuthProviders) as HostOAuthKind[];

export const isHostOAuthKind = (value: unknown): value is HostOAuthKind => typeof value === "string" && (hostOAuthKinds as string[]).includes(value);

export const oauthClientEnv = (kind: HostOAuthKind): { id: string; secret: string } => {
  const stem = `PIKIBUN_${kind.replace("-", "_").toUpperCase()}_CLIENT`;
  return { id: `${stem}_ID`, secret: `${stem}_SECRET` };
};

export function hostOAuthClient(kind: HostOAuthKind, env: Record<string, string | undefined>): HostOAuthClient | undefined {
  const names = oauthClientEnv(kind);
  const id = env[names.id]?.trim();
  const secret = env[names.secret]?.trim();
  const client = id ? { clientId: id, ...(secret ? { clientSecret: secret } : {}) } : publishedOAuthClients[kind];
  if (!client || !/^[\x21-\x7e]{1,300}$/.test(client.clientId) || (client.clientSecret !== undefined && !/^[\x21-\x7e]{1,300}$/.test(client.clientSecret))) return undefined;
  return hostOAuthProviders[kind].needsSecret && !client.clientSecret ? undefined : client;
}

export function signInAuthorization(kind: HostOAuthKind, client: HostOAuthClient, redirect: string, state: string, challenge?: string): string {
  const provider = hostOAuthProviders[kind];
  const query = new URLSearchParams({ client_id: client.clientId, redirect_uri: redirect, response_type: "code", state, ...provider.params,
    ...(provider.pkce && challenge ? { code_challenge: challenge, code_challenge_method: "S256" } : {}) });
  return `${provider.authorize}?${query}`;
}
