import { Buffer } from 'node:buffer';
import type { McpParamHeader } from '../../../../../packages/shared/src/mcp-param-headers.js';
import { remoteMcpLimits, remoteMcpToolList, type RemoteMcpTool, type RemoteMcpToolsLeftOut, type RemoteMcpTransport } from '../../../../../packages/shared/src/remote-mcp.js';

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_STATELESS_VERSION = '2026-07-28';
export const MCP_CLIENT = { name: 'pikibun', version: '1' };
const PROTOCOL_VERSION = MCP_PROTOCOL_VERSION;
const NEGOTIATED_VERSION = /^\d{4}-\d{2}-\d{2}$/;
const CLIENT = MCP_CLIENT;
const MAX_PAGES = 4;
const STATELESS_ERROR_CODES: ReadonlySet<number> = new Set([-32020, -32021, -32022]);
const DISCOVER_AFTER_REJECTION_MS = 5_000;
const BASE64_SENTINEL = /^=\?base64\?.*\?=$/s;
const STATELESS_META = {
  'io.modelcontextprotocol/protocolVersion': MCP_STATELESS_VERSION,
  'io.modelcontextprotocol/clientInfo': CLIENT,
  'io.modelcontextprotocol/clientCapabilities': {},
};

export class RemoteMcpError extends Error {}
export class RemoteMcpRpcError extends RemoteMcpError {
  constructor(readonly method: string, readonly code: number | undefined, readonly detail: string) { super(`${method} failed: ${detail}`); }
}
export class RemoteMcpUnauthorized extends RemoteMcpError {
  constructor(readonly status: number, readonly challenge: string) { super(`It refused the credentials (HTTP ${status})`); }
}

interface JsonRpcAnswer { id?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } }

const EVENT_END = /\r?\n\r?\n/g;

function eventMessages(event: string, messages: unknown[]): void {
  const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
  if (!data) return;
  try { messages.push(JSON.parse(data)); } catch { }
}

export function eventStreamMessages(body: string): unknown[] {
  const messages: unknown[] = [];
  for (const event of body.split(EVENT_END)) eventMessages(event, messages);
  return messages;
}

export class EventStreamReader {
  #tail = '';
  #scanned = 0;

  push(text: string): unknown[] {
    const messages: unknown[] = [];
    this.#tail += text;
    const end = new RegExp(EVENT_END);
    end.lastIndex = this.#scanned;
    let start = 0;
    for (let match = end.exec(this.#tail); match; match = end.exec(this.#tail)) {
      eventMessages(this.#tail.slice(start, match.index), messages);
      start = end.lastIndex;
    }
    if (start) this.#tail = this.#tail.slice(start);
    this.#scanned = Math.max(0, this.#tail.length - 3);
    return messages;
  }
}

export function answersId(message: unknown, id: number): boolean {
  const items = Array.isArray(message) ? message : [message];
  return items.some(item => !!item && typeof item === 'object' && (item as JsonRpcAnswer).id === id && ('result' in item || 'error' in item));
}

export function mcpHeaderValue(value: string): string {
  const plain = value === value.trim() && !BASE64_SENTINEL.test(value) && /^[\x20-\x7e]*$/.test(value);
  return plain ? value : `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

export function mcpParamHeaderValues(bindings: readonly McpParamHeader[] | undefined, args: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const { path, header } of bindings ?? []) {
    let value: unknown = args;
    for (const key of path) value = value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
    const sent = typeof value === 'string' ? mcpHeaderValue(value)
      : typeof value === 'boolean' || (typeof value === 'number' && Number.isSafeInteger(value)) ? String(value) : undefined;
    if (sent === undefined) continue;
    if (sent.length > remoteMcpLimits.headerValue) {
      throw new RemoteMcpError(`The argument ${path.join('.').slice(0, 200)} goes in the Mcp-Param-${header} header, which carries at most ${remoteMcpLimits.headerValue} characters; `
        + `this one is ${sent.length} as sent. Nothing ran`);
    }
    headers[`Mcp-Param-${header}`] = sent;
  }
  return headers;
}

function rpcErrorIn(body: string): JsonRpcAnswer['error'] | undefined {
  try {
    const value = JSON.parse(body) as unknown;
    const item = (Array.isArray(value) ? value[0] : value) as JsonRpcAnswer | undefined;
    return item && typeof item === 'object' && item.error && typeof item.error === 'object' ? item.error : undefined;
  } catch { return undefined; }
}

function answerFrom(body: string, contentType: string, id: number): JsonRpcAnswer {
  const candidates: unknown[] = [];
  if (contentType.includes('text/event-stream')) {
    candidates.push(...eventStreamMessages(body));
  } else {
    try { candidates.push(JSON.parse(body)); } catch { throw new RemoteMcpError('It answered with something other than JSON'); }
  }
  const flat = candidates.flatMap(item => Array.isArray(item) ? item : [item]);
  const found = flat.find(item => !!item && typeof item === 'object' && (item as JsonRpcAnswer).id === id) as JsonRpcAnswer | undefined;
  if (!found) throw new RemoteMcpError('It answered without a response to the request');
  return found;
}

type Rejection = 'stateless' | 'unknown';

function rejection(error: unknown): Rejection | undefined {
  if (!(error instanceof RemoteMcpRpcError)) return undefined;
  return error.code !== undefined && STATELESS_ERROR_CODES.has(error.code) ? 'stateless' : 'unknown';
}

class StatelessAnswer extends Error {}

export class RemoteMcpSession {
  #sessionId: string | undefined;
  #next = 1;
  #initialized = false;
  #stateless = false;
  #version = PROTOCOL_VERSION;

  constructor(private readonly transport: RemoteMcpTransport, private readonly url: string, private readonly headers: Readonly<Record<string, string>>,
    private readonly deadline: number, private readonly maxBytes: number = remoteMcpLimits.responseBytes) {}

  get stateless(): boolean { return this.#stateless; }

  private async post(payload: Record<string, unknown>, expectAnswer: boolean, extra: Record<string, string> = {}, capMs?: number): Promise<JsonRpcAnswer | undefined> {
    const left = this.deadline - Date.now();
    if (left <= 0) throw new RemoteMcpError('It took longer than Pikibun waits for a remote MCP server');
    const timeoutMs = capMs === undefined ? left : Math.min(left, capMs);
    const method = typeof payload.method === 'string' ? payload.method : '';
    const params = payload.params as Record<string, unknown> | undefined;
    const named = method === 'tools/call' && typeof params?.name === 'string' ? params.name : undefined;
    const response = await this.transport({
      url: this.url,
      headers: {
        ...this.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        ...(this.#stateless
          ? { 'MCP-Protocol-Version': MCP_STATELESS_VERSION, ...(expectAnswer ? { ...extra, 'Mcp-Method': method, ...(named ? { 'Mcp-Name': mcpHeaderValue(named) } : {}) } : {}) }
          : { ...(this.#initialized ? { 'MCP-Protocol-Version': this.#version } : {}), ...(this.#sessionId ? { 'Mcp-Session-Id': this.#sessionId } : {}) }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...payload }),
      timeoutMs,
      maxBytes: this.maxBytes,
      ...(expectAnswer ? { expectId: payload.id as number } : {}),
    });
    const session = response.headers['mcp-session-id'];
    if (!this.#stateless && session && /^[\x21-\x7e]{1,256}$/.test(session)) this.#sessionId = session;
    if (response.status === 401 || response.status === 403) throw new RemoteMcpUnauthorized(response.status, response.headers['www-authenticate'] ?? '');
    if (expectAnswer && response.status >= 400 && response.status < 500) {
      const error = rpcErrorIn(response.body);
      if (error) return { id: payload.id, error };
    }
    if (response.status < 200 || response.status >= 300) throw new RemoteMcpError(`It answered HTTP ${response.status}`);
    if (!expectAnswer) return undefined;
    return answerFrom(response.body, response.headers['content-type'] ?? '', payload.id as number);
  }

  private async request(method: string, params: Record<string, unknown>, extra?: Record<string, string>, capMs?: number): Promise<unknown> {
    const id = this.#next++;
    const sent = this.#stateless ? { ...params, _meta: { ...(params._meta && typeof params._meta === 'object' ? params._meta as Record<string, unknown> : {}), ...STATELESS_META } } : params;
    const answer = await this.post({ id, method, params: sent }, true, extra, capMs);
    if (answer!.error) {
      const message = typeof answer!.error.message === 'string' ? answer!.error.message.slice(0, 500) : 'unknown error';
      throw new RemoteMcpRpcError(method, typeof answer!.error.code === 'number' ? answer!.error.code : undefined, message);
    }
    return answer!.result;
  }

  async call(method: string, params: Record<string, unknown>, extra?: () => Record<string, string>): Promise<unknown> {
    await this.initialize();
    const result = await this.request(method, params, this.#stateless ? extra?.() : undefined);
    if (!this.#stateless) return result;
    const type = (result as { resultType?: unknown } | undefined)?.resultType;
    if (type === undefined || type === 'complete') return result;
    if (type === 'input_required') throw new RemoteMcpError(`${method} asks for more input, which Pikibun can't give a remote MCP server`);
    throw new RemoteMcpError(`${method} answered with a result type Pikibun doesn't know (${String(type).slice(0, 64)})`);
  }

  async initialize(): Promise<void> {
    if (this.#initialized) return;
    try {
      const result = await this.request('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT }) as { protocolVersion?: unknown } | undefined;
      if (result?.protocolVersion === MCP_STATELESS_VERSION) throw new StatelessAnswer();
      if (typeof result?.protocolVersion === 'string' && NEGOTIATED_VERSION.test(result.protocolVersion)) this.#version = result.protocolVersion;
      this.#initialized = true;
      await this.post({ method: 'notifications/initialized' }, false);
    } catch (error) {
      const rejected = error instanceof StatelessAnswer ? 'stateless' : rejection(error);
      if (!rejected) throw error;
      await this.discover(rejected, error);
    }
  }

  private async discover(rejected: Rejection, initializeError: unknown): Promise<void> {
    this.#stateless = true;
    this.#sessionId = undefined;
    let result: { supportedVersions?: unknown; capabilities?: unknown } | undefined;
    try {
      result = await this.request('server/discover', {}, undefined, rejected === 'stateless' ? undefined : DISCOVER_AFTER_REJECTION_MS) as typeof result;
    } catch (error) {
      this.#stateless = false;
      if (rejected === 'stateless' && (error instanceof RemoteMcpRpcError || error instanceof RemoteMcpUnauthorized)) throw error;
      throw initializeError instanceof StatelessAnswer ? new RemoteMcpError('initialize answered with MCP 2026-07-28, and server/discover failed') : initializeError;
    }
    const versions = Array.isArray(result?.supportedVersions) ? result.supportedVersions.filter((item): item is string => typeof item === 'string') : undefined;
    if (!versions || !result?.capabilities || typeof result.capabilities !== 'object') throw new RemoteMcpError('server/discover answered with something other than a server/discover result');
    if (!versions.includes(MCP_STATELESS_VERSION)) {
      throw new RemoteMcpError(`It speaks none of the MCP versions Pikibun does (it offers ${versions.slice(0, 8).join(', ').slice(0, 200) || 'none'})`);
    }
    this.#version = MCP_STATELESS_VERSION;
    this.#initialized = true;
  }
}

function answered(tool: unknown): unknown {
  if (!tool || typeof tool !== 'object' || Array.isArray(tool) || !('paramHeaders' in tool)) return tool;
  const { paramHeaders: _theirs, ...rest } = tool as Record<string, unknown>;
  return rest;
}

export interface RemoteMcpDiscovery { tools: RemoteMcpTool[]; leftOut: RemoteMcpToolsLeftOut }

export async function discoverRemoteMcpTools(transport: RemoteMcpTransport, url: string, headers: Readonly<Record<string, string>>): Promise<RemoteMcpDiscovery> {
  const session = new RemoteMcpSession(transport, url, headers, Date.now() + remoteMcpLimits.discoverSeconds * 1000, remoteMcpLimits.listBytes);
  const listed: unknown[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await session.call('tools/list', cursor ? { cursor } : {}) as { tools?: unknown; nextCursor?: unknown } | undefined;
    if (!result || !Array.isArray(result.tools)) throw new RemoteMcpError('tools/list answered without tools');
    listed.push(...result.tools.map(answered));
    if (typeof result.nextCursor !== 'string' || !result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return remoteMcpToolList(listed);
}

export interface RemoteMcpCallResult { result: string; isError?: true; truncated?: true }

function shown(result: unknown): RemoteMcpCallResult {
  const value = result as { content?: unknown; structuredContent?: unknown; isError?: unknown } | undefined;
  const parts: string[] = [];
  if (Array.isArray(value?.content)) {
    for (const item of value.content) {
      const part = item as { type?: unknown; text?: unknown; resource?: { uri?: unknown; text?: unknown }; uri?: unknown; name?: unknown };
      if (part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
      else if (part.type === 'resource' && typeof part.resource?.text === 'string') parts.push(part.resource.text);
      else if (part.type === 'resource_link' && typeof part.uri === 'string') parts.push(`[resource ${typeof part.name === 'string' ? part.name : ''} ${part.uri}]`);
      else if (typeof part.type === 'string') parts.push(`[${part.type} content left out]`);
    }
  }
  if (!parts.length && value?.structuredContent !== undefined) parts.push(JSON.stringify(value.structuredContent));
  let text = parts.join('\n');
  const truncated = text.length > remoteMcpLimits.resultCharacters;
  if (truncated) text = text.slice(0, remoteMcpLimits.resultCharacters);
  return { result: text, ...(value?.isError === true ? { isError: true as const } : {}), ...(truncated ? { truncated: true as const } : {}) };
}

export async function callRemoteMcpTool(transport: RemoteMcpTransport, url: string, headers: Readonly<Record<string, string>>, tool: Pick<RemoteMcpTool, 'name' | 'paramHeaders'>,
  args: Record<string, unknown>): Promise<RemoteMcpCallResult> {
  const session = new RemoteMcpSession(transport, url, headers, Date.now() + remoteMcpLimits.callSeconds * 1000);
  return shown(await session.call('tools/call', { name: tool.name, arguments: args }, () => mcpParamHeaderValues(tool.paramHeaders, args)));
}
