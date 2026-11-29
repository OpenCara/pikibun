import { HttpApiArgumentError, httpApiRequest, type HttpApiDefinition } from '../../../../../packages/shared/src/http-apis.js';
import { remoteMcpLimits, type RemoteMcpHttpResponse, type RemoteMcpTransport } from '../../../../../packages/shared/src/remote-mcp.js';
import { RemoteMcpError, type RemoteMcpCallResult } from './client.js';

const TEXTUAL = /^(text\/|application\/(json|xml|javascript|yaml|x-yaml|x-www-form-urlencoded|x-ndjson)\b|[a-z]+\/[a-z0-9.+-]*\+(json|xml)\b)/i;

export function mergedHeaders(...sets: Readonly<Record<string, string>>[]): Record<string, string> {
  const merged = new Map<string, [string, string]>();
  for (const set of sets) for (const [name, value] of Object.entries(set)) merged.set(name.toLowerCase(), [name, value]);
  return Object.fromEntries(merged.values());
}

export function httpApiAnswer(response: RemoteMcpHttpResponse): RemoteMcpCallResult {
  const type = (response.headers['content-type'] ?? '').trim();
  const ok = response.status >= 200 && response.status < 300;
  const shown = !type || TEXTUAL.test(type) ? response.body
    : `[${type.split(';')[0]!.slice(0, 100)} answer of ${Buffer.byteLength(response.body)} bytes left out]`;
  let text = `HTTP ${response.status}${shown ? `\n${shown}` : ''}`;
  const truncated = text.length > remoteMcpLimits.resultCharacters;
  if (truncated) text = text.slice(0, remoteMcpLimits.resultCharacters);
  return { result: text, ...(ok ? {} : { isError: true as const }), ...(truncated ? { truncated: true as const } : {}) };
}

export async function callHttpApiTool(transport: RemoteMcpTransport, url: string, definition: HttpApiDefinition, name: string,
  headers: Readonly<Record<string, string>>, args: Record<string, unknown>): Promise<RemoteMcpCallResult> {
  const tool = definition.tools.find(item => item.name === name);
  if (!tool) throw new RemoteMcpError(`Its definition has no tool ${name} now`);
  let request;
  try { request = httpApiRequest(url, tool, args); }
  catch (error) {
    if (error instanceof HttpApiArgumentError) return { result: `Nothing was sent: ${error.message}.`, isError: true };
    throw error;
  }
  const response = await transport({
    url: request.url, method: request.method,
    headers: mergedHeaders(definition.headers ?? {}, headers, { Accept: 'application/json, */*;q=0.5' },
      request.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    body: request.body ?? '', timeoutMs: remoteMcpLimits.callSeconds * 1000, maxBytes: remoteMcpLimits.responseBytes,
  });
  return httpApiAnswer(response);
}
