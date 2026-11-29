import { fitInputSchema, type InputSchema } from "./input-schema.js";
import { remoteMcpHeaders, remoteMcpLimits, remoteMcpUrl, type RemoteMcpTool } from "./remote-mcp.js";

export const httpApiMethods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type HttpApiMethod = typeof httpApiMethods[number];

export const httpApiLimits = Object.freeze({ tools: 256, definitionBytes: 512 * 1024, path: 512, query: 32 });

export interface HttpApiTool {
  name: string;
  description: string;
  method: HttpApiMethod;
  path: string;
  query?: string[];
  body?: string;
  inputSchema: InputSchema;
  readOnly?: boolean;
}

export interface HttpApiDefinition {
  headers?: Record<string, string>;
  tools: HttpApiTool[];
}

export interface HttpApiRequest { url: string; method: HttpApiMethod; body?: string }

const TOOL = /^[A-Za-z0-9_.\-/]{1,128}$/;
const ARGUMENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const PATH = /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/{}]*$/;
const PLACEHOLDER = /\{([^{}]*)\}/g;
const toolKeys = new Set(["name", "description", "method", "path", "query", "body", "inputSchema", "readOnly"]);
const SECRET_HEADER = /auth|token|secret|password|cookie|session|^x-api-key$|^api-?key$/i;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const takesBody = (method: HttpApiMethod) => method === "POST" || method === "PUT" || method === "PATCH";

export class HttpApiArgumentError extends Error {}

export function httpApiUrl(value: unknown): string {
  const href = remoteMcpUrl(value);
  const url = new URL(href);
  if (url.search) throw new Error("An HTTP API's url takes no query string: put fixed parameters in its tools' paths or arguments");
  return href;
}

function placeholders(path: string): string[] {
  return [...path.matchAll(PLACEHOLDER)].map(match => match[1]!);
}

function checkPath(path: unknown, label: string): string {
  if (typeof path !== "string" || !path || path.length > httpApiLimits.path || !PATH.test(path)) {
    throw new Error(`${label}: path must start with / and hold at most ${httpApiLimits.path} characters allowed in a URL's path, with {argument} placeholders`);
  }
  if (path.replace(PLACEHOLDER, "").includes("{") || path.replace(PLACEHOLDER, "").includes("}")) throw new Error(`${label}: path has an unmatched { or }`);
  const names = placeholders(path);
  for (const name of names) if (!ARGUMENT.test(name)) throw new Error(`${label}: {${name.slice(0, 64)}} isn't an argument's name`);
  if (new Set(names).size !== names.length) throw new Error(`${label}: path names an argument twice`);
  for (const part of path.replace(PLACEHOLDER, "x").split("/")) {
    let decoded: string;
    try { decoded = decodeURIComponent(part); } catch { throw new Error(`${label}: path has a malformed % escape`); }
    if (decoded === "." || decoded === "..") throw new Error(`${label}: path can't have a . or .. segment`);
  }
  return path;
}

function argumentList(value: unknown, label: string, field: string): string[] {
  if (!Array.isArray(value) || value.length > httpApiLimits.query || value.some(item => typeof item !== "string" || !ARGUMENT.test(item))) {
    throw new Error(`${label}: ${field} must list at most ${httpApiLimits.query} argument names`);
  }
  return [...new Set(value as string[])];
}

function parseTool(value: unknown, index: number, seen: Set<string>): HttpApiTool {
  if (!isObject(value)) throw new Error(`tools[${index}] must be an object`);
  const name = value.name;
  if (typeof name !== "string" || !TOOL.test(name)) throw new Error(`tools[${index}]: name must be 1 to 128 letters, digits, _ . - or /`);
  const label = `Tool ${name}`;
  if (seen.has(name)) throw new Error(`${label} is defined twice`);
  seen.add(name);
  const unknown = Object.keys(value).find(key => !toolKeys.has(key));
  if (unknown !== undefined) throw new Error(`${label}: ${unknown.slice(0, 64)} isn't a tool's field (name, description, method, path, query, body, inputSchema, readOnly)`);
  if (value.description !== undefined && (typeof value.description !== "string" || value.description.length > remoteMcpLimits.description)) {
    throw new Error(`${label}: description must be text of at most ${remoteMcpLimits.description} characters`);
  }
  const method = typeof value.method === "string" ? value.method.toUpperCase() : "";
  if (!(httpApiMethods as readonly string[]).includes(method)) throw new Error(`${label}: method must be ${httpApiMethods.join(", ")}`);
  const path = checkPath(value.path, label);
  const inputSchema = fitInputSchema(value.inputSchema ?? { type: "object" });
  if (!inputSchema) throw new Error(`${label}: inputSchema must be a JSON Schema of an object, without $ref, that Pikibun can bound`);
  const properties = isObject(inputSchema.properties) ? inputSchema.properties : {};
  const required = Array.isArray(inputSchema.required) ? inputSchema.required as string[] : [];
  const inPath = placeholders(path);
  for (const argument of inPath) {
    if (!(argument in properties) || !required.includes(argument)) throw new Error(`${label}: {${argument}} in its path must be a required property of its inputSchema`);
  }
  const bodied = takesBody(method as HttpApiMethod);
  let query: string[] | undefined;
  if (value.query !== undefined) {
    if (!bodied) throw new Error(`${label}: query applies to POST, PUT and PATCH: a ${method} sends every argument outside its path in the query string`);
    query = argumentList(value.query, label, "query");
    const both = query.find(item => inPath.includes(item));
    if (both) throw new Error(`${label}: ${both} can't be in both its path and its query`);
  }
  let body: string | undefined;
  if (value.body !== undefined) {
    if (!bodied) throw new Error(`${label}: body applies to POST, PUT and PATCH`);
    if (typeof value.body !== "string" || !ARGUMENT.test(value.body)) throw new Error(`${label}: body must name one argument`);
    if (inPath.includes(value.body) || query?.includes(value.body)) throw new Error(`${label}: its body argument can't also be in its path or query`);
    body = value.body;
  }
  if (value.readOnly !== undefined && typeof value.readOnly !== "boolean") throw new Error(`${label}: readOnly must be true or false`);
  return {
    name, description: typeof value.description === "string" ? value.description : "", method: method as HttpApiMethod, path,
    ...(query?.length ? { query } : {}), ...(body ? { body } : {}), inputSchema, ...(value.readOnly === true ? { readOnly: true } : {}),
  };
}

export function parseHttpApiDefinition(value: unknown): HttpApiDefinition {
  if (!isObject(value)) throw new Error("definition must be an object with tools, and optionally headers");
  let serialized: string;
  try { serialized = JSON.stringify(value); } catch { throw new Error("definition must be plain JSON"); }
  if (new TextEncoder().encode(serialized).length > httpApiLimits.definitionBytes) throw new Error(`definition must be at most ${httpApiLimits.definitionBytes / 1024} KB`);
  const unknown = Object.keys(value).find(key => key !== "tools" && key !== "headers");
  if (unknown !== undefined) throw new Error(`${unknown.slice(0, 64)} isn't a definition's field (tools, headers)`);
  let headers: Record<string, string> | undefined;
  if (value.headers !== undefined) {
    headers = remoteMcpHeaders(value.headers);
    const secret = Object.keys(headers).find(name => SECRET_HEADER.test(name));
    if (secret) throw new Error(`${secret} looks like a secret, which goes in the API's sign-in, kept encrypted, not in its definition`);
  }
  if (!Array.isArray(value.tools) || !value.tools.length || value.tools.length > httpApiLimits.tools) {
    throw new Error(`definition must list 1 to ${httpApiLimits.tools} tools`);
  }
  const seen = new Set<string>();
  const tools = value.tools.map((tool, index) => parseTool(tool, index, seen));
  return { ...(headers && Object.keys(headers).length ? { headers } : {}), tools };
}

export function httpApiReadOnlyChanges(before: HttpApiDefinition | null, after: HttpApiDefinition): { added: string[]; removed: string[] } {
  const old = new Map((before?.tools ?? []).map(tool => [tool.name, tool]));
  const added: string[] = [];
  const removed: string[] = [];
  for (const tool of after.tools) {
    const was = old.get(tool.name);
    if (!was) { (tool.readOnly ? added : removed).push(tool.name); continue; }
    const reached = was.method !== tool.method || was.path !== tool.path || (was.readOnly === true && !tool.readOnly);
    if (reached) (tool.readOnly ? added : removed).push(tool.name);
  }
  return { added, removed };
}

export function httpApiTools(definition: HttpApiDefinition): RemoteMcpTool[] {
  return definition.tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }));
}

function queryValues(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.flatMap(item => item === undefined || item === null ? [] : [typeof item === "object" ? JSON.stringify(item) : String(item)]);
  return [typeof value === "object" ? JSON.stringify(value) : String(value)];
}

export function httpApiRequest(address: string, tool: HttpApiTool, args: Readonly<Record<string, unknown>>): HttpApiRequest {
  const base = new URL(address);
  const basePath = base.pathname.replace(/\/+$/, "");
  const inPath = new Set<string>();
  const path = tool.path.replace(PLACEHOLDER, (_match, name: string) => {
    const value = args[name];
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      throw new HttpApiArgumentError(`${name} goes in the path, so it must be a string, number or boolean`);
    }
    const text = String(value);
    if (!text || text === "." || text === "..") throw new HttpApiArgumentError(`${name} can't be empty, . or .. : it goes in the path`);
    inPath.add(name);
    return encodeURIComponent(text);
  });
  const target = new URL(`${base.origin}${basePath}${path}`);
  if (target.origin !== base.origin || target.pathname !== `${basePath}${path}`) {
    throw new HttpApiArgumentError("The request would leave the API's address, so nothing was sent");
  }
  const bodied = takesBody(tool.method);
  const queried = bodied ? new Set(tool.query ?? []) : new Set(Object.keys(args).filter(name => !inPath.has(name)));
  const search = new URLSearchParams();
  for (const name of queried) for (const item of queryValues(args[name])) search.append(name, item);
  target.search = search.toString();
  if (!bodied) return { url: target.href, method: tool.method };
  if (tool.body) return { url: target.href, method: tool.method, ...(args[tool.body] === undefined ? {} : { body: JSON.stringify(args[tool.body]) }) };
  const rest = Object.fromEntries(Object.entries(args).filter(([name]) => !inPath.has(name) && !queried.has(name)));
  return { url: target.href, method: tool.method, body: JSON.stringify(rest) };
}
