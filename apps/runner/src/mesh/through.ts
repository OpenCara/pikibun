import { Readable } from "node:stream";
import type { MeshBody } from "../../../../packages/shared/src/mesh.js";

export function meshBody(stream: ReadableStream<Uint8Array> | null | undefined): MeshBody | undefined {
  if (!stream) return undefined;
  const reader = stream.getReader();
  return {
    read: async () => {
      const { done, value } = await reader.read();
      return done ? undefined : value;
    },
    cancel: () => { void reader.cancel().catch(() => {}); },
  };
}

export function webBody(body: MeshBody): ReadableStream<Uint8Array> {
  return Readable.toWeb(Readable.from((async function* chunks() {
    try {
      for (let chunk = await body.read(); chunk; chunk = await body.read()) yield chunk;
    } finally {
      body.cancel();
    }
  })())) as ReadableStream<Uint8Array>;
}

const KEPT_HEADERS = ["content-type", "cache-control", "content-encoding", "x-pikibun-transport"];

export function pipedHeaders(headers: Headers): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of KEPT_HEADERS) {
    const value = headers.get(name);
    if (value && /^[\x20-\x7e]{1,2000}$/.test(value)) kept[name] = value;
  }
  return kept;
}
