import type { HttpApiDefinition } from "./http-apis.js";
import { fitInputSchema, type InputSchema } from "./input-schema.js";
import { mcpParamHeaders, storedMcpParamHeaders, type McpParamHeader } from "./mcp-param-headers.js";
import { reservedToolNames, toolDefinitionLimits, type BrokeredToolDefinition } from "./tool-definitions.js";

export const REMOTE_MCP_EXTENSION = "piki:remote-mcp";

export const remoteMcpLimits = Object.freeze({
  servers: 8, connections: 32, tools: 1024, toolsBytes: 2 * 1024 * 1024, headers: 8, headerName: 64, headerValue: 4096, url: 2048, name: 64, description: 2048,
  discoverSeconds: 15, callSeconds: 60, responseBytes: 1024 * 1024, listBytes: 8 * 1024 * 1024, resultCharacters: 64 * 1024,
});

export const MCP_HOST_CLIENT_PATH = "/oauth/mcp-host-client.json";
export const MCP_HOST_CLIENT_ID = `https://pikibun.com${MCP_HOST_CLIENT_PATH}`;
export const MCP_HOST_CALLBACK_PORT = 38421;
export const MCP_HOST_CALLBACK = `http://127.0.0.1:${MCP_HOST_CALLBACK_PORT}/callback`;

export function mcpHostClientDocument(origin: string): Record<string, unknown> {
  return {
    client_id: `${origin}${MCP_HOST_CLIENT_PATH}`, client_name: "Pikibun", client_uri: origin, redirect_uris: [MCP_HOST_CALLBACK],
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", application_type: "native",
  };
}

export const REMOTE_MCP_SESSION_TOOLS = toolDefinitionLimits.definitions;

export const REMOTE_MCP_ALL_TOOLS = remoteMcpLimits.servers * remoteMcpLimits.tools;

export const remoteMcpAnswerBytes = 1024 * 1024 + remoteMcpLimits.servers * (remoteMcpLimits.toolsBytes + remoteMcpLimits.tools * 1024);

export interface RemoteMcpToolsLeftOut { overLimit: number; unusable: number }

export interface RemoteMcpHttpRequest { url: string; method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; headers: Record<string, string>; body: string; timeoutMs: number; maxBytes: number; expectId?: number }
export interface RemoteMcpHttpResponse { status: number; headers: Record<string, string>; body: string }
export type RemoteMcpTransport = (request: RemoteMcpHttpRequest) => Promise<RemoteMcpHttpResponse>;

export interface RemoteMcpTool {
  name: string;
  description: string;
  inputSchema: InputSchema;
  readOnlyHint?: boolean;
  paramHeaders?: McpParamHeader[];
}

export const remoteMcpSignInAsValues = ["workspace", "members", "members-then-workspace"] as const;
export type RemoteMcpSignInAs = typeof remoteMcpSignInAsValues[number];

export const remoteMcpSignInAsOptions: readonly { value: RemoteMcpSignInAs; label: string; hint: string }[] = Object.freeze([
  { value: "workspace", label: "The workspace's sign-in", hint: "Every member's sessions call it with the sign-in kept here, as one account" },
  { value: "members", label: "Each member's own", hint: "Each request uses the requester's own connection, which they connect in their profile and bring here; without one, its tools don't run for them" },
  { value: "members-then-workspace", label: "Each member's own, else the workspace's", hint: "The requester's own connection where they brought one here, else the sign-in kept here" },
]);

export interface McpConnectionUse { id: string; name: string; using: boolean; signedIn: boolean; error?: string }

export type RemoteServerKind = "mcp" | "http";

export interface WorkspaceMcpServer {
  id: string;
  kind?: RemoteServerKind;
  name: string;
  prefix: string;
  url: string;
  definition?: HttpApiDefinition;
  enabled: boolean;
  signInAs: RemoteMcpSignInAs;
  headerNames: string[];
  oauth?: { signedInAt: string };
  connection?: McpConnectionUse;
  sharedBy?: McpServerSharer;
  readOnlyTools: string[];
  offTools: string[];
  tools: (RemoteMcpTool & { toolName: string; readOnly: boolean; off: boolean })[];
  toolsLeftOut?: RemoteMcpToolsLeftOut;
  discoveredAt?: string;
  error?: string;
  updatedAt: string;
}

export interface McpServerSharer {
  userId: string;
  name: string;
  mine: boolean;
  active: boolean;
  pending?: boolean;
}

export interface McpConnectionShare {
  id: string;
  name: string;
  shared: boolean;
  pending?: boolean;
  needsApproval?: boolean;
  server?: { id: string; prefix: string };
  unavailable?: string;
}

export interface McpConnection {
  id: string;
  name: string;
  url: string;
  headerNames: string[];
  oauth?: { signedInAt: string };
  error?: string;
  workspaces: { id: string; name: string }[];
  offeredIn: { id: string; name: string }[];
  shares: McpConnectionShare[];
  createdAt: string;
  updatedAt: string;
}

export interface KeptMcpServer {
  id: string;
  name: string;
  url: string;
  signIn: "none" | "token" | "header" | "oauth";
  headerNames: string[];
  tools: { name: string; description: string; readOnly: boolean }[];
  ownSessions?: boolean;
  discoveredAt?: string;
  error?: string;
  createdAt: string;
  connectorId: string;
  connectorName: string;
}

export interface RemoteMcpServerSummary {
  prefix: string;
  name: string;
  own?: true;
}

const PREFIX = /^[a-z][a-z0-9]{0,15}$/;
const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const forbiddenHeaders = new Set(["host", "content-length", "content-type", "accept", "connection", "transfer-encoding", "cookie", "mcp-session-id",
  "mcp-protocol-version", "upgrade", "te", "trailer", "proxy-authorization", "keep-alive", "expect"]);
const MCP_TOOL = /^[A-Za-z0-9_.\-/]{1,128}$/;

export function validRemoteMcpPrefix(value: unknown): value is string {
  return typeof value === "string" && PREFIX.test(value);
}

const OWN_ROUTE = /^own-mcp\/([^/]+)\/([0-9a-f]{16})\/([0-9a-f]{16})$/;

export interface OwnMcpRoute { prefix: string; id: string; key: string }

export function ownMcpRoute(route: string): OwnMcpRoute | undefined {
  const [, prefix, id, key] = OWN_ROUTE.exec(route) ?? [];
  return validRemoteMcpPrefix(prefix) && id && key ? { prefix, id, key } : undefined;
}

export function remoteMcpRoutePrefix(route: string): string | undefined {
  const prefix = /^mcp\/([^/]+)\/[^/]+$/.exec(route)?.[1] ?? ownMcpRoute(route)?.prefix;
  return validRemoteMcpPrefix(prefix) ? prefix : undefined;
}

export function parseRemoteMcpServers(value: unknown): RemoteMcpServerSummary[] {
  if (!Array.isArray(value)) throw new Error("remoteServers must be a list");
  const servers: RemoteMcpServerSummary[] = [];
  for (const item of value.slice(0, 64)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const { prefix, name, own } = item as { prefix?: unknown; name?: unknown; own?: unknown };
    if (!validRemoteMcpPrefix(prefix) || typeof name !== "string" || servers.some(other => other.prefix === prefix)) continue;
    const line = name.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, remoteMcpLimits.name);
    servers.push({ prefix, name: line || prefix, ...(own === true ? { own: true as const } : {}) });
  }
  return servers;
}

export function remoteMcpUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > remoteMcpLimits.url) throw new Error("url must be an https:// address of at most 2048 characters");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("url must be an https:// address"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("url must be an https:// address without credentials or a fragment");
  return url.href;
}

export function remoteMcpHeaders(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("headers must be an object of header names and values");
  const entries = Object.entries(value);
  if (entries.length > remoteMcpLimits.headers) throw new Error(`At most ${remoteMcpLimits.headers} headers`);
  const headers: Record<string, string> = {};
  for (const [name, header] of entries) {
    if (!HEADER.test(name) || forbiddenHeaders.has(name.toLowerCase())) throw new Error(`${name.slice(0, 64)} can't be set as a header`);
    if (typeof header !== "string" || !header || header.length > remoteMcpLimits.headerValue || /[\r\n\0]/.test(header)) {
      throw new Error(`The value of ${name} must be one line of at most ${remoteMcpLimits.headerValue} characters`);
    }
    headers[name] = header;
  }
  return headers;
}

export type RemoteMcpSignInMethod = "oauth" | "device" | "token" | "basic" | "header" | "none";

export type RemoteMcpSignIn =
  | { method: "oauth" | "device" | "none" }
  | { method: "token"; token: string }
  | { method: "basic"; username: string; password: string }
  | { method: "header"; name: string; value: string };

export const remoteMcpSignInMethods: readonly { value: RemoteMcpSignInMethod; label: string; hint: string }[] = Object.freeze([
  { value: "oauth", label: "OAuth", hint: "Sign in on the server's own page, which opens once it's added. The server must offer OAuth with dynamic client registration; where it doesn't, Pikibun asks for a token or password instead" },
  { value: "device", label: "OAuth with a code", hint: "For a server whose OAuth lets no app register itself but takes a code (Tripo Studio, for one): give the client ID its makers give apps, then enter the code Pikibun shows on the server's own page" },
  { value: "token", label: "Token", hint: "An API key or personal access token, sent as Authorization: Bearer <token>" },
  { value: "basic", label: "Username and password", hint: "Sent as Authorization: Basic, HTTP basic authentication" },
  { value: "header", label: "Custom header", hint: "Any header the server asks for, such as X-API-Key" },
  { value: "none", label: "None", hint: "A public server that needs no sign-in" },
]);

function base64(value: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function remoteMcpSignInHeaders(signIn: RemoteMcpSignIn): Record<string, string> {
  switch (signIn.method) {
    case "oauth":
    case "device":
    case "none":
      return {};
    case "token": {
      const token = signIn.token.trim().replace(/^Bearer\s+/i, "");
      if (!token) throw new Error("Give the token");
      return remoteMcpHeaders({ Authorization: `Bearer ${token}` });
    }
    case "basic": {
      const username = signIn.username.trim();
      if (!username) throw new Error("Give the username");
      if (username.includes(":")) throw new Error("A username for basic authentication can't hold a colon");
      if (!signIn.password) throw new Error("Give the password");
      return remoteMcpHeaders({ Authorization: `Basic ${base64(`${username}:${signIn.password}`)}` });
    }
    case "header": {
      const name = signIn.name.trim();
      if (!name) throw new Error("Give the header's name");
      if (!signIn.value) throw new Error("Give the header's value");
      return remoteMcpHeaders({ [name]: signIn.value });
    }
  }
}

export function remoteMcpSignInOf(server: Pick<WorkspaceMcpServer, "oauth" | "headerNames">): RemoteMcpSignInMethod {
  if (server.oauth) return "oauth";
  if (!server.headerNames.length) return "none";
  return server.headerNames.some(name => name.toLowerCase() === "authorization") ? "token" : "header";
}

export interface McpDeviceSignIn {
  id: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresAt: string;
  interval: number;
}

export const REMOTE_MCP_DEVICE_CLIENT_ID = /^[\x21-\x7e]{1,255}$/;

export const REMOTE_MCP_APP_LINK = "pikibun://mcp/sign-in";
const APP_SIGN_IN_CODE = /^[A-Za-z0-9_-]{43}$/;

export function parseRemoteMcpAppCode(input: string): { server: string | null; code: string } | null {
  const text = input.trim();
  if (APP_SIGN_IN_CODE.test(text)) return { server: null, code: text };
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (`${url.protocol}//${url.host}${url.pathname}` !== REMOTE_MCP_APP_LINK) return null;
  const code = url.searchParams.get("code") ?? "";
  return APP_SIGN_IN_CODE.test(code) ? { server: url.searchParams.get("server"), code } : null;
}

export function remoteMcpToolList(value: unknown): { tools: RemoteMcpTool[]; leftOut: RemoteMcpToolsLeftOut } {
  if (!Array.isArray(value)) throw new Error("tools/list answered without tools");
  const tools: RemoteMcpTool[] = [];
  const leftOut: RemoteMcpToolsLeftOut = { overLimit: 0, unusable: 0 };
  let bytes = 0;
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) { leftOut.unusable++; continue; }
    const tool = item as { name?: unknown; description?: unknown; inputSchema?: unknown; annotations?: { readOnlyHint?: unknown }; paramHeaders?: unknown };
    if (typeof tool.name === "string" && tools.some(other => other.name === tool.name)) continue;
    if (typeof tool.name !== "string" || !MCP_TOOL.test(tool.name)) { leftOut.unusable++; continue; }
    let inputSchema: InputSchema | undefined;
    try { inputSchema = fitInputSchema(tool.inputSchema ?? { type: "object" }); } catch { inputSchema = undefined; }
    if (!inputSchema) { leftOut.unusable++; continue; }
    const paramHeaders = tool.paramHeaders === undefined ? mcpParamHeaders(tool.inputSchema) : storedMcpParamHeaders(tool.paramHeaders);
    if (!Array.isArray(paramHeaders)) { leftOut.unusable++; continue; }
    if (tools.length >= remoteMcpLimits.tools) { leftOut.overLimit++; continue; }
    const description = typeof tool.description === "string" ? tool.description.slice(0, remoteMcpLimits.description) : "";
    const kept: RemoteMcpTool = { name: tool.name, description, inputSchema,
      ...(typeof tool.annotations?.readOnlyHint === "boolean" ? { readOnlyHint: tool.annotations.readOnlyHint } : {}), ...(paramHeaders.length ? { paramHeaders } : {}) };
    const size = new TextEncoder().encode(JSON.stringify(kept)).length;
    if (bytes + size > remoteMcpLimits.toolsBytes) { leftOut.overLimit++; continue; }
    bytes += size;
    tools.push(kept);
  }
  return { tools, leftOut };
}

export function remoteMcpLeftOutNote(leftOut: RemoteMcpToolsLeftOut | undefined): string {
  if (!leftOut || (!leftOut.overLimit && !leftOut.unusable)) return "";
  const count = (n: number) => `${n} ${n === 1 ? "tool" : "tools"}`;
  const parts = [
    ...(leftOut.overLimit ? [`${count(leftOut.overLimit)} past what Pikibun keeps from one server (${remoteMcpLimits.tools} tools, ${remoteMcpLimits.toolsBytes / 1024 / 1024} MB)`] : []),
    ...(leftOut.unusable ? [`${count(leftOut.unusable)} whose names or input schemas Pikibun can't offer`] : []),
  ];
  return `Left out ${parts.join(" and ")}.`;
}

export function remoteMcpToolKey(name: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let index = 0; index < name.length; index++) {
    const code = name.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x5bd1e995) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

export function remoteMcpToolName(prefix: string, tool: string): string | undefined {
  const tail = tool.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
  const name = `${prefix}_${tail}`.slice(0, 64).replace(/_$/, "");
  return /^[a-z][a-z0-9_]{0,63}$/.test(name) && tail && !reservedToolNames.includes(name) ? name : undefined;
}

export function remoteMcpDefinitions(server: RemoteMcpSessionServer): BrokeredToolDefinition[] {
  const definitions: BrokeredToolDefinition[] = [];
  const off = new Set(server.offTools ?? []);
  for (const tool of server.tools) {
    if (off.has(tool.name)) continue;
    const name = remoteMcpToolName(server.prefix, tool.name);
    if (!name || definitions.some(other => other.name === name)) continue;
    const readOnly = server.readOnlyTools.includes(tool.name);
    const whose = server.ownId ? "the session owner's own" : "the workspace's";
    const label = `From ${whose} ${server.kind === "http" ? "HTTP API" : "remote MCP server"} ${server.name} (${tool.name}), called through Pikibun with credentials no session sees`
      + `${readOnly ? `; its ${server.ownId ? "owner" : "owners"} marked it read-only` : "; it may change things, so Read-only messages don't run it"}.`;
    definitions.push({
      kind: "brokered", name, extensions: [REMOTE_MCP_EXTENSION],
      description: `${tool.description.trim() ? `${tool.description.trim().slice(0, 4096 - label.length - 2)} ` : ""}${label}`,
      parameters: {}, target: [], route: `${server.ownId ? `own-mcp/${server.prefix}/${server.ownId}` : `mcp/${server.prefix}`}/${remoteMcpToolKey(tool.name)}`, write: !readOnly, inputSchema: tool.inputSchema,
    });
  }
  return definitions;
}

export interface RemoteMcpSessionServer {
  name: string; prefix: string; ownId?: string; kind?: RemoteServerKind; readOnlyTools: readonly string[]; offTools?: readonly string[]; tools: readonly RemoteMcpTool[];
}

export function remoteMcpSessionTools(servers: readonly RemoteMcpSessionServer[], limit: number = REMOTE_MCP_SESSION_TOOLS):
  { definitions: BrokeredToolDefinition[]; offered: number[]; notOffered: number[] } {
  const taken = new Set<string>();
  const candidates = servers.map(server => remoteMcpDefinitions(server).filter(definition => {
    if (taken.has(definition.name)) return false;
    taken.add(definition.name);
    return true;
  }));
  const offered = candidates.map(() => 0);
  let total = 0;
  for (let progressed = true; progressed && total < limit;) {
    progressed = false;
    for (let index = 0; index < candidates.length && total < limit; index++) {
      if (offered[index]! < candidates[index]!.length) { offered[index]!++; total++; progressed = true; }
    }
  }
  return {
    definitions: candidates.flatMap((list, index) => list.slice(0, offered[index])),
    offered,
    notOffered: candidates.map((list, index) => list.length - offered[index]!),
  };
}
