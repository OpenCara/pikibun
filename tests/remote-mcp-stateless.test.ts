import assert from "node:assert/strict";
import test from "node:test";
import { callRemoteMcpTool, discoverRemoteMcpTools, MCP_STATELESS_VERSION, mcpHeaderValue, mcpParamHeaderValues, RemoteMcpUnauthorized } from "../apps/runner/src/mesh/mcp/client.js";
import { mcpParamHeaders, storedMcpParamHeaders } from "../packages/shared/src/mcp-param-headers.js";
import { remoteMcpToolList, type RemoteMcpHttpRequest, type RemoteMcpHttpResponse, type RemoteMcpTransport } from "../packages/shared/src/remote-mcp.js";

const URL = "https://mcp.example.test/mcp";
type Sent = { id?: number; method: string; params?: Record<string, unknown> & { _meta?: Record<string, unknown> } };
const json = (status: number, value: unknown, headers: Record<string, string> = {}): RemoteMcpHttpResponse => ({ status, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(value) });
const header = (request: RemoteMcpHttpRequest, name: string) => Object.entries(request.headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];

const LOOKUP = { name: "lookup", description: "Finds a record.", inputSchema: { type: "object", properties: {
  region: { type: "string", "x-mcp-header": "Region" }, filter: { type: "object", properties: { verbose: { type: "boolean", "x-mcp-header": "Verbose" } } }, query: { type: "string" } } } };

function statelessServer(options: { rejectWith?: number; answerInitialize?: boolean; discover?: (request: RemoteMcpHttpRequest) => RemoteMcpHttpResponse | undefined; tools?: unknown[];
  call?: (sent: Sent) => unknown } = {}) {
  const seen: { method: string; request: RemoteMcpHttpRequest; sent: Sent }[] = [];
  const transport: RemoteMcpTransport = async request => {
    const sent = JSON.parse(request.body) as Sent;
    seen.push({ method: sent.method, request, sent });
    if (sent.method === "initialize") {
      if (options.answerInitialize) return json(200, { jsonrpc: "2.0", id: sent.id, result: { protocolVersion: MCP_STATELESS_VERSION, capabilities: {}, serverInfo: { name: "s", version: "1" } } }, { "mcp-session-id": "stale" });
      return json(400, { jsonrpc: "2.0", id: sent.id, error: { code: options.rejectWith ?? -32022, message: "Unsupported protocol version: use 2026-07-28" } });
    }
    if (header(request, "MCP-Protocol-Version") !== MCP_STATELESS_VERSION || header(request, "Mcp-Method") !== sent.method || header(request, "Mcp-Session-Id")
      || sent.params?._meta?.["io.modelcontextprotocol/protocolVersion"] !== MCP_STATELESS_VERSION) {
      return json(400, { jsonrpc: "2.0", id: sent.id, error: { code: -32020, message: "headers don't match the body" } });
    }
    if (sent.method === "server/discover") {
      const answered = options.discover?.(request);
      if (answered) return answered;
      return json(200, { jsonrpc: "2.0", id: sent.id, result: { supportedVersions: [MCP_STATELESS_VERSION], capabilities: { tools: {} }, _meta: { "io.modelcontextprotocol/serverInfo": { name: "s", version: "1" } } } });
    }
    if (sent.method === "tools/list") return json(200, { jsonrpc: "2.0", id: sent.id, result: { tools: options.tools ?? [LOOKUP] } });
    if (sent.method === "tools/call") {
      if (header(request, "Mcp-Name") !== mcpHeaderValue(String(sent.params?.name))) return json(400, { jsonrpc: "2.0", id: sent.id, error: { code: -32020, message: "Mcp-Name doesn't match" } });
      const result = options.call?.(sent) ?? { content: [{ type: "text", text: `found ${JSON.stringify(sent.params?.arguments)}` }] };
      return { status: 200, headers: { "content-type": "text/event-stream" }, body: `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: sent.id, result })}\n\n` };
    }
    return json(400, { jsonrpc: "2.0", id: sent.id, error: { code: -32601, message: "no such method" } });
  };
  return { transport, seen };
}

test("a server that speaks only MCP 2026-07-28 rejects initialize, and is spoken to statelessly: server/discover, metadata, Mcp-* headers and no session", async () => {
  const server = statelessServer();
  const found = await discoverRemoteMcpTools(server.transport, URL, { Authorization: "Bearer t" });
  assert.deepEqual(server.seen.map(item => item.method), ["initialize", "server/discover", "tools/list"], "no notifications/initialized and no handshake after the rejection");
  assert.deepEqual(found.tools.map(tool => [tool.name, tool.paramHeaders]), [["lookup", [{ path: ["region"], header: "Region" }, { path: ["filter", "verbose"], header: "Verbose" }]]]);
  const listed = server.seen[2]!;
  assert.deepEqual(listed.sent.params?._meta, { "io.modelcontextprotocol/protocolVersion": MCP_STATELESS_VERSION, "io.modelcontextprotocol/clientInfo": { name: "pikibun", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {} });
  assert.equal(header(listed.request, "Authorization"), "Bearer t", "the connection's own headers still go");

  const called = await callRemoteMcpTool(server.transport, URL, {}, found.tools[0]!, { region: "eu-west ✓", filter: { verbose: true }, query: "x" });
  assert.deepEqual(called, { result: 'found {"region":"eu-west ✓","filter":{"verbose":true},"query":"x"}' });
  const call = server.seen.at(-1)!;
  assert.equal(call.method, "tools/call");
  assert.equal(header(call.request, "Mcp-Name"), "lookup");
  assert.equal(header(call.request, "Mcp-Param-Region"), `=?base64?${Buffer.from("eu-west ✓").toString("base64")}?=`, "a value that isn't plain ASCII goes as base64");
  assert.equal(header(call.request, "Mcp-Param-Verbose"), "true");

  const calls = server.seen.length;
  await assert.rejects(callRemoteMcpTool(server.transport, URL, {}, found.tools[0]!, { region: "r".repeat(5000) }),
    /The argument region goes in the Mcp-Param-Region header, which carries at most 4096 characters; this one is 5000 as sent\. Nothing ran/);
  assert.deepEqual(server.seen.slice(calls).map(item => item.method), ["initialize", "server/discover"], "no tools/call is sent");
});

test("a server's tools/list can't name its own header bindings: they come from the schema's annotations alone", async () => {
  const server = statelessServer({ tools: [{ ...LOOKUP, paramHeaders: [{ path: ["query"], header: "Query" }] },
    { name: "plain", inputSchema: { type: "object", properties: { query: { type: "string" } } }, paramHeaders: [{ path: ["query"], header: "Query" }] }] });
  const found = await discoverRemoteMcpTools(server.transport, URL, {});
  assert.deepEqual(found.tools.map(tool => [tool.name, tool.paramHeaders]), [["lookup", [{ path: ["region"], header: "Region" }, { path: ["filter", "verbose"], header: "Verbose" }]], ["plain", undefined]]);
});

test("an initialize answered with 2026-07-28 also goes stateless, and drops the session it may have started", async () => {
  const server = statelessServer({ answerInitialize: true });
  const found = await discoverRemoteMcpTools(server.transport, URL, {});
  assert.deepEqual(server.seen.map(item => item.method), ["initialize", "server/discover", "tools/list"]);
  assert.equal(header(server.seen[2]!.request, "Mcp-Session-Id"), undefined);
  assert.equal(found.tools.length, 1);
});

test("a stateless server's refusals: input it asks for, a result type nobody knows, versions in common, and a sign-in server/discover needs", async () => {
  const asking = statelessServer({ call: () => ({ resultType: "input_required", inputRequests: { a: { method: "elicitation/create" } } }) });
  await assert.rejects(callRemoteMcpTool(asking.transport, URL, {}, { name: "lookup" }, {}), /tools\/call asks for more input, which Pikibun can't give/);
  const odd = statelessServer({ call: () => ({ resultType: "task" }) });
  await assert.rejects(callRemoteMcpTool(odd.transport, URL, {}, { name: "lookup" }, {}), /result type Pikibun doesn't know \(task\)/);
  const future = statelessServer({ discover: request => json(200, { jsonrpc: "2.0", id: (JSON.parse(request.body) as Sent).id, result: { supportedVersions: ["2027-01-01"], capabilities: {} } }) });
  await assert.rejects(discoverRemoteMcpTools(future.transport, URL, {}), /none of the MCP versions Pikibun does \(it offers 2027-01-01\)/);
  const locked = statelessServer({ discover: () => json(401, {}, { "www-authenticate": "Bearer realm=x" }) });
  await assert.rejects(discoverRemoteMcpTools(locked.transport, URL, {}), (error: unknown) => error instanceof RemoteMcpUnauthorized && error.challenge === "Bearer realm=x");
  const refusing = statelessServer({ discover: request => json(400, { jsonrpc: "2.0", id: (JSON.parse(request.body) as Sent).id, error: { code: -32021, message: "needs sampling" } }) });
  await assert.rejects(discoverRemoteMcpTools(refusing.transport, URL, {}), /server\/discover failed: needs sampling/, "a stateless server's own reason");
});

test("an older server that rejects initialize for another reason keeps that reason when server/discover fails too, and older servers are spoken to as before", async () => {
  const old = statelessServer({ rejectWith: -32602, discover: request => json(400, { jsonrpc: "2.0", id: (JSON.parse(request.body) as Sent).id, error: { code: -32601, message: "no such method" } }) });
  await assert.rejects(discoverRemoteMcpTools(old.transport, URL, {}), /initialize failed: Unsupported protocol version: use 2026-07-28/);

  const seen: Sent[] = [];
  const legacy: RemoteMcpTransport = async request => {
    const sent = JSON.parse(request.body) as Sent;
    seen.push(sent);
    assert.equal(header(request, "Mcp-Method"), undefined, "no stateless headers");
    if (sent.method === "initialize") return json(200, { jsonrpc: "2.0", id: sent.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "old", version: "1" } } }, { "mcp-session-id": "s-1" });
    if (sent.method === "notifications/initialized") return { status: 202, headers: {}, body: "" };
    assert.equal(header(request, "Mcp-Session-Id"), "s-1");
    assert.equal(header(request, "MCP-Protocol-Version"), "2025-06-18");
    assert.equal(sent.params?._meta, undefined, "no stateless metadata");
    if (sent.method === "tools/list") return json(200, { jsonrpc: "2.0", id: sent.id, result: { tools: [LOOKUP] } });
    return json(200, { jsonrpc: "2.0", id: sent.id, result: { content: [{ type: "text", text: "ok" }] } });
  };
  const found = await discoverRemoteMcpTools(legacy, URL, {});
  assert.deepEqual(await callRemoteMcpTool(legacy, URL, {}, found.tools[0]!, { region: "x".repeat(5000) }), { result: "ok" }, "an older server gets no Mcp-Param headers, so no limit on them applies");
  assert.deepEqual(seen.map(item => item.method), ["initialize", "notifications/initialized", "tools/list", "initialize", "notifications/initialized", "tools/call"]);
});

test("x-mcp-header annotations: where they count, what makes a tool unusable, how a stored tool keeps them, and how values go", () => {
  assert.deepEqual(mcpParamHeaders(LOOKUP.inputSchema), [{ path: ["region"], header: "Region" }, { path: ["filter", "verbose"], header: "Verbose" }]);
  assert.deepEqual(mcpParamHeaders({ type: "object", properties: { a: { type: "string", enum: [{ "x-mcp-header": "Not" }] } } }), [], "inside data keywords it is data");
  for (const [schema, problem] of [
    [{ type: "object", "x-mcp-header": "Root" }, /on the schema root/],
    [{ type: "object", properties: { a: { type: "object", "x-mcp-header": "A" } } }, /must be on a string, integer or boolean property/],
    [{ type: "object", properties: { a: { type: "string", "x-mcp-header": "A" }, b: { type: "string", "x-mcp-header": "a" } } }, /is not unique/],
    [{ type: "object", properties: { a: { type: "string", "x-mcp-header": "bad name" } } }, /is not a header name/],
    [{ type: "object", anyOf: [{ properties: { a: { type: "string", "x-mcp-header": "A" } } }] }, /outside of nested properties/],
  ] as const) {
    const found = mcpParamHeaders(schema);
    assert.ok(!Array.isArray(found) && problem.test(found.problem), JSON.stringify(schema));
  }
  const listed = remoteMcpToolList([LOOKUP, { name: "broken", inputSchema: { type: "object", "x-mcp-header": "X" } }, { name: "plain", inputSchema: { type: "object" } }]);
  assert.deepEqual([listed.tools.map(tool => tool.name), listed.leftOut.unusable], [["lookup", "plain"], 1], "a tool whose annotation is invalid is left out");
  assert.equal(listed.tools[1]!.paramHeaders, undefined);
  const reloaded = remoteMcpToolList(JSON.parse(JSON.stringify(listed.tools)));
  assert.deepEqual(reloaded.tools, listed.tools, "a stored tool keeps its bindings, though its fitted schema has no annotations");
  assert.equal(storedMcpParamHeaders([{ path: ["a"], header: "A" }, { path: ["b"], header: "a" }]), undefined);
  assert.equal(storedMcpParamHeaders([{ path: [], header: "A" }]), undefined);
  assert.equal(remoteMcpToolList([{ ...listed.tools[0], paramHeaders: [{ path: ["a"], header: "no good" }] }]).leftOut.unusable, 1);

  assert.equal(mcpHeaderValue("plain"), "plain");
  assert.equal(mcpHeaderValue(" padded"), `=?base64?${Buffer.from(" padded").toString("base64")}?=`);
  assert.equal(mcpHeaderValue("=?base64?abc?="), `=?base64?${Buffer.from("=?base64?abc?=").toString("base64")}?=`, "what looks encoded is encoded");
  assert.deepEqual(mcpParamHeaderValues([{ path: ["n"], header: "N" }, { path: ["f"], header: "F" }, { path: ["o", "x"], header: "X" }, { path: ["missing"], header: "M" }],
    { n: 3, f: 1.5, o: { x: false } }), { "Mcp-Param-N": "3", "Mcp-Param-X": "false" }, "a number that isn't an integer, and an argument left out, get no header");
});
