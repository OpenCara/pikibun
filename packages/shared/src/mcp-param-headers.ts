export interface McpParamHeader {
  path: string[];
  header: string;
}

export const mcpParamHeaderLimits = Object.freeze({ headers: 16, depth: 16, header: 64, key: 128, schemaDepth: 64 });

const ANNOTATION = "x-mcp-header";
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const PRIMITIVE = new Set(["string", "integer", "boolean"]);
const DATA_KEYWORDS = new Set(["const", "default", "enum", "examples"]);

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function annotated(schema: Record<string, unknown>, seen: ReadonlySet<string>): string | { problem: string } {
  const header = schema[ANNOTATION];
  if (typeof header !== "string" || !header) return { problem: `${ANNOTATION} must be a non-empty string` };
  if (header.length > mcpParamHeaderLimits.header || !TOKEN.test(header)) return { problem: `${ANNOTATION} "${header.slice(0, 80)}" is not a header name Pikibun sends` };
  if (seen.has(header.toLowerCase())) return { problem: `${ANNOTATION} "${header}" is not unique` };
  const types = Array.isArray(schema.type) ? schema.type.filter(type => type !== "null") : [schema.type];
  if (types.length !== 1 || typeof types[0] !== "string" || !PRIMITIVE.has(types[0])) return { problem: `${ANNOTATION} "${header}" must be on a string, integer or boolean property` };
  return header;
}

export function mcpParamHeaders(inputSchema: unknown): McpParamHeader[] | { problem: string } {
  const bindings: McpParamHeader[] = [];
  const seen = new Set<string>();
  let problem: string | undefined;
  const visit = (schema: unknown, path: string[] | undefined, depth: number): void => {
    if (problem || depth > mcpParamHeaderLimits.schemaDepth) return;
    if (Array.isArray(schema)) {
      for (const item of schema) visit(item, undefined, depth + 1);
      return;
    }
    if (!isObject(schema)) return;
    if (ANNOTATION in schema) {
      if (!path) { problem = `${ANNOTATION} outside of nested properties`; return; }
      const header = annotated(schema, seen);
      if (typeof header !== "string") { problem = header.problem; return; }
      if (bindings.length >= mcpParamHeaderLimits.headers || path.length > mcpParamHeaderLimits.depth || path.some(key => key.length > mcpParamHeaderLimits.key)) {
        problem = `${ANNOTATION} asks for more headers, or deeper ones, than Pikibun sends`;
        return;
      }
      seen.add(header.toLowerCase());
      bindings.push({ path, header });
    }
    for (const [key, value] of Object.entries(schema)) {
      if (key === "properties" && path && isObject(value)) {
        for (const [name, property] of Object.entries(value)) visit(property, [...path, name], depth + 1);
      } else if (key !== ANNOTATION && !DATA_KEYWORDS.has(key)) visit(value, undefined, depth + 1);
    }
  };
  if (!isObject(inputSchema)) return bindings;
  if (isObject(inputSchema.properties)) for (const [name, property] of Object.entries(inputSchema.properties)) visit(property, [name], 1);
  for (const [key, value] of Object.entries(inputSchema)) {
    if (key === ANNOTATION) problem ??= `${ANNOTATION} on the schema root`;
    else if (key !== "properties" && !DATA_KEYWORDS.has(key)) visit(value, undefined, 1);
  }
  return problem ? { problem } : bindings;
}

export function storedMcpParamHeaders(value: unknown): McpParamHeader[] | undefined {
  if (!Array.isArray(value) || value.length > mcpParamHeaderLimits.headers) return undefined;
  const seen = new Set<string>();
  const bindings: McpParamHeader[] = [];
  for (const item of value) {
    if (!isObject(item) || typeof item.header !== "string" || item.header.length > mcpParamHeaderLimits.header || !TOKEN.test(item.header)
      || seen.has(item.header.toLowerCase()) || !Array.isArray(item.path) || !item.path.length || item.path.length > mcpParamHeaderLimits.depth
      || !item.path.every(key => typeof key === "string" && key.length <= mcpParamHeaderLimits.key)) return undefined;
    seen.add(item.header.toLowerCase());
    bindings.push({ path: [...item.path as string[]], header: item.header });
  }
  return bindings;
}
