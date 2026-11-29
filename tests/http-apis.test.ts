import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpApiArgumentError, httpApiLimits, httpApiReadOnlyChanges, httpApiRequest, httpApiTools, httpApiUrl, parseHttpApiDefinition, type HttpApiTool } from '../packages/shared/src/http-apis.js';
import { httpApiPreset, httpApiPresets } from '../packages/shared/src/http-api-presets.js';
import { remoteMcpDefinitions, remoteMcpLimits } from '../packages/shared/src/remote-mcp.js';
import { httpApiAnswer, mergedHeaders } from '../apps/server/src/authority/remote-mcp/http-api.js';

const tool = (fields: Record<string, unknown>) => ({ tools: [{ name: 't', method: 'GET', path: '/x', ...fields }] });
const refused = (definition: unknown, pattern: RegExp) => assert.throws(() => parseHttpApiDefinition(definition), pattern);

test('every preset is a definition Pikibun takes as it is, with its read-only tools marked', () => {
  assert.ok(httpApiPresets.length > 0);
  for (const preset of httpApiPresets) {
    const parsed = parseHttpApiDefinition(preset.definition);
    assert.equal(parsed.tools.length, preset.definition.tools.length, preset.id);
    assert.equal(httpApiUrl(preset.url), preset.url);
    assert.match(preset.prefix, /^[a-z][a-z0-9]{0,15}$/);
  }
  const tripo = parseHttpApiDefinition(httpApiPreset('tripo')!.definition);
  assert.deepEqual(tripo.tools.filter(item => item.readOnly).map(item => item.name), ['get_task', 'list_tasks', 'get_balance']);
  assert.ok(tripo.tools.find(item => item.name === 'text_to_model')!.inputSchema.additionalProperties === true, 'options Tripo adds reach its API');
});

test('a definition is checked whole and refused with the first problem', () => {
  refused(null, /must be an object/);
  refused({ tools: [] }, /1 to 256 tools/);
  refused({ tools: [], extra: 1 }, /extra isn't a definition's field/);
  refused({ tools: Array.from({ length: httpApiLimits.tools + 1 }, (_, index) => ({ name: `t${index}`, method: 'GET', path: '/x' })) }, /1 to 256 tools/);
  refused(tool({ method: 'TRACE' }), /method must be/);
  refused(tool({ path: 'x' }), /path must start with \//);
  refused(tool({ path: '/a/../b' }), /\. or \.\. segment/);
  refused(tool({ path: '/a/%2e%2E/b' }), /\. or \.\. segment/);
  refused(tool({ path: '/a/%zz' }), /malformed % escape/);
  refused(tool({ path: '/a?b=1' }), /path must start/);
  refused(tool({ path: '/a/{id' }), /unmatched/);
  refused(tool({ path: '/a/{1d}' }), /isn't an argument's name/);
  refused(tool({ path: '/a/{id}' }), /required property/);
  refused(tool({ path: '/a/{id}', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } }), /required property/);
  refused(tool({ query: ['a'] }), /query applies to POST/);
  refused(tool({ body: 'a' }), /body applies to POST/);
  refused(tool({ method: 'POST', path: '/a/{id}', query: ['id'], inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }), /both its path and its query/);
  refused(tool({ inputSchema: { type: 'array' } }), /inputSchema must be/);
  refused(tool({ extra: true }), /extra isn't a tool's field/);
  refused(tool({ readOnly: 'yes' }), /readOnly must be/);
  refused({ tools: [{ name: 't', method: 'GET', path: '/x' }, { name: 't', method: 'GET', path: '/y' }] }, /defined twice/);
  refused({ ...tool({}), headers: { Authorization: 'Bearer x' } }, /looks like a secret/);
  for (const name of ['X-Auth-Token', 'X-Api-Key', 'Api-Key', 'X-Client-Secret', 'X-Session', 'X-Password']) refused({ ...tool({}), headers: { [name]: 'x' } }, /looks like a secret/);
  refused({ ...tool({}), headers: { Cookie: 'a=b' } }, /can't be set as a header/);
  refused({ ...tool({}), headers: { 'Content-Type': 'text/plain' } }, /can't be set as a header/);
  refused({ tools: [{ name: 't', method: 'GET', path: '/x', description: 'x'.repeat(remoteMcpLimits.description + 1) }] }, /description must be/);
  refused({ tools: [{ name: 't', method: 'GET', path: '/x', description: 'x'.repeat(httpApiLimits.definitionBytes) }] }, /at most 512 KB/);
  const parsed = parseHttpApiDefinition({ headers: { 'X-Api-Version': '3' }, tools: [{ name: 'get', method: 'get', path: '/x' }] });
  assert.deepEqual(parsed, { headers: { 'X-Api-Version': '3' }, tools: [{ name: 'get', description: '', method: 'GET', path: '/x', inputSchema: { type: 'object' } }] });
  assert.deepEqual(httpApiTools(parsed), [{ name: 'get', description: '', inputSchema: { type: 'object' } }]);
});

test('a tool keeps its read-only mark across definitions only while its method, path and readOnly stay', () => {
  const of = (tools: Record<string, unknown>[]) => parseHttpApiDefinition({ tools: tools.map(item => ({ method: 'GET', path: '/x', ...item })) });
  const before = of([{ name: 'a', readOnly: true }, { name: 'b', readOnly: true }, { name: 'c', readOnly: true }, { name: 'd' }, { name: 'e', readOnly: true }]);
  const after = of([{ name: 'a', readOnly: true }, { name: 'b', method: 'DELETE' }, { name: 'c' }, { name: 'd', path: '/y', readOnly: true }, { name: 'e', readOnly: true, path: '/z' }, { name: 'f', readOnly: true }, { name: 'g' }]);
  assert.deepEqual(httpApiReadOnlyChanges(before, after), { added: ['d', 'e', 'f'], removed: ['b', 'c', 'g'] }, 'a tool the definition first lists without readOnly clears a mark its name kept');
  assert.deepEqual(httpApiReadOnlyChanges(null, before), { added: ['a', 'b', 'c', 'e'], removed: ['d'] });
});

test('an HTTP API\'s address takes no query string', () => {
  assert.equal(httpApiUrl('https://api.example.com/v3'), 'https://api.example.com/v3');
  assert.throws(() => httpApiUrl('https://api.example.com/v3?key=1'), /no query string/);
  assert.throws(() => httpApiUrl('http://api.example.com/v3'), /https:\/\//);
});

const parsedTool = (fields: Record<string, unknown>): HttpApiTool => parseHttpApiDefinition({ tools: [{ name: 't', ...fields }] }).tools[0]!;
const idSchema = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] };

test('arguments go where the method puts them, and a request never leaves the API\'s address', () => {
  const get = parsedTool({ method: 'GET', path: '/tasks/{id}', inputSchema: idSchema });
  assert.deepEqual(httpApiRequest('https://api.example.com/v3', get, { id: 'abc', limit: 5, tags: ['a', 'b'], filter: { x: 1 }, skip: null }),
    { url: 'https://api.example.com/v3/tasks/abc?limit=5&tags=a&tags=b&filter=%7B%22x%22%3A1%7D', method: 'GET' });
  assert.equal(httpApiRequest('https://api.example.com/v3/', get, { id: 'a/b c' }).url, 'https://api.example.com/v3/tasks/a%2Fb%20c', 'a path argument is one segment');
  assert.equal(httpApiRequest('https://api.example.com/', get, { id: 7 }).url, 'https://api.example.com/tasks/7');
  assert.equal(httpApiRequest('https://api.example.com/v3', get, { id: '%2e%2e' }).url, 'https://api.example.com/v3/tasks/%252e%252e');
  for (const id of ['..', '.', '', undefined, { a: 1 }]) {
    assert.throws(() => httpApiRequest('https://api.example.com/v3', get, { id }), HttpApiArgumentError);
  }
  const post = parsedTool({ method: 'POST', path: '/tasks/{id}/run', query: ['dry'], inputSchema: idSchema });
  assert.deepEqual(httpApiRequest('https://api.example.com/v3', post, { id: 'x', dry: true, prompt: 'cat', options: { n: 1 } }),
    { url: 'https://api.example.com/v3/tasks/x/run?dry=true', method: 'POST', body: '{"prompt":"cat","options":{"n":1}}' });
  assert.equal(httpApiRequest('https://api.example.com/v3', post, { id: 'x' }).body, '{}');
  const bodied = parsedTool({ method: 'PUT', path: '/items', body: 'items' });
  assert.deepEqual(httpApiRequest('https://api.example.com/v3', bodied, { items: [1, 2], ignored: true }), { url: 'https://api.example.com/v3/items', method: 'PUT', body: '[1,2]' });
  assert.deepEqual(httpApiRequest('https://api.example.com/v3', bodied, {}), { url: 'https://api.example.com/v3/items', method: 'PUT' });
  const removed = parsedTool({ method: 'DELETE', path: '/items/{id}', inputSchema: idSchema });
  assert.deepEqual(httpApiRequest('https://api.example.com/v3', removed, { id: 'x', force: true }), { url: 'https://api.example.com/v3/items/x?force=true', method: 'DELETE' });
});

test('an answer is read as its status and text, and one that isn\'t text is described, not shown', () => {
  assert.deepEqual(httpApiAnswer({ status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, body: '{"code":0}' }), { result: 'HTTP 200\n{"code":0}' });
  assert.deepEqual(httpApiAnswer({ status: 201, headers: {}, body: '' }), { result: 'HTTP 201' });
  assert.deepEqual(httpApiAnswer({ status: 200, headers: { 'content-type': 'application/problem+json' }, body: '{}' }), { result: 'HTTP 200\n{}' });
  assert.deepEqual(httpApiAnswer({ status: 402, headers: { 'content-type': 'text/plain' }, body: 'Not enough credits' }), { result: 'HTTP 402\nNot enough credits', isError: true });
  assert.deepEqual(httpApiAnswer({ status: 200, headers: { 'content-type': 'model/gltf-binary' }, body: 'glTF\u0000\u0001' }),
    { result: 'HTTP 200\n[model/gltf-binary answer of 6 bytes left out]' });
  const long = httpApiAnswer({ status: 200, headers: { 'content-type': 'text/plain' }, body: 'x'.repeat(remoteMcpLimits.resultCharacters) });
  assert.equal(long.result.length, remoteMcpLimits.resultCharacters);
  assert.equal(long.truncated, true);
});

test('headers merge without regard to case, the later set winning', () => {
  assert.deepEqual(mergedHeaders({ 'X-Version': '1', accept: 'text/plain' }, { authorization: 'Bearer a' }, { Accept: 'application/json' }),
    { 'X-Version': '1', Accept: 'application/json', authorization: 'Bearer a' });
});

test('an HTTP API\'s tools say where they come from', () => {
  const [definition] = remoteMcpDefinitions({ name: 'Tripo', prefix: 'tripo', kind: 'http', readOnlyTools: [], tools: [{ name: 'get_task', description: 'Read a task.', inputSchema: { type: 'object' } }] });
  assert.equal(definition!.name, 'tripo_get_task');
  assert.match(definition!.description, /From the workspace's HTTP API Tripo \(get_task\)/);
  assert.equal(definition!.route.startsWith('mcp/tripo/'), true);
});
