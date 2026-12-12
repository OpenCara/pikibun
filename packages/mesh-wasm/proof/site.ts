import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..", "pkg");
const PAGES = ["page", "transport", "keys", "rules"] as const;
type PageName = (typeof PAGES)[number];

export const defaultRelayHosts = "*.relay.n0.iroh.link.";

export interface Site {
  origin: string;
  policy: string;
  client: { bytes: number; minifiedBytes: number; minifiedGzipBytes: number };
  close(): Promise<void>;
}

export function pagePolicy(relays: "default" | readonly string[]): string {
  const reached = relays === "default" ? [`https://${defaultRelayHosts}`, `wss://${defaultRelayHosts}`]
    : relays.flatMap(relay => { const { protocol, host } = new URL(relay); return [`${protocol}//${host}`, `${protocol === "https:" ? "wss:" : "ws:"}//${host}`]; });
  return [
    "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'", `connect-src 'self' ${reached.join(" ")}`,
    "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'", "form-action 'self'",
  ].join("; ");
}

async function bundle(name: PageName, minify = false): Promise<Uint8Array> {
  const result = await build({
    entryPoints: [join(here, `${name}.ts`)], bundle: true, format: "esm", platform: "browser", target: "es2022", write: false, legalComments: "none", logLevel: "silent", minify,
    alias: { "node:test": join(here, "shims", "node-test.ts"), "node:assert/strict": join(here, "shims", "node-assert.ts") },
    define: { "process.env": "{}" },
  });
  return result.outputFiles[0]!.contents;
}

export async function startSite(options: { port?: number; relays: "default" | readonly string[]; home?: () => Promise<string> | string }): Promise<Site> {
  const [template, wasm, glue, ...scripts] = await Promise.all([
    readFile(join(here, "page.html"), "utf8"), readFile(join(pkg, "mesh_wasm_bg.wasm")), readFile(join(pkg, "mesh_wasm.js")), ...PAGES.map(name => bundle(name)),
  ]);
  const policy = pagePolicy(options.relays);
  const minified = await bundle("page", true);
  const files = new Map<string, { type: string; body: Uint8Array | string }>([
    ["/pkg/mesh_wasm_bg.wasm", { type: "application/wasm", body: wasm }],
    ["/pkg/mesh_wasm.js", { type: "text/javascript; charset=utf-8", body: glue }],
  ]);
  PAGES.forEach((name, index) => {
    files.set(`/${name}.html`, { type: "text/html; charset=utf-8", body: template.replace("./page.js", `./${name}.js`) });
    files.set(`/${name}.js`, { type: "text/javascript; charset=utf-8", body: scripts[index]! });
  });
  const server = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      if (path === "/" && options.home) {
        response.writeHead(302, { Location: await options.home(), "Cache-Control": "no-store" }).end();
        return;
      }
      if (path === "/favicon.ico") {
        response.writeHead(204, { "Cache-Control": "max-age=86400" }).end();
        return;
      }
      const file = files.get(path);
      if (!file || (request.method !== "GET" && request.method !== "HEAD")) {
        response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
        return;
      }
      response.writeHead(200, {
        "Content-Type": file.type, "Content-Length": Buffer.byteLength(file.body), "Cache-Control": "no-store", "Content-Security-Policy": policy, "X-Content-Type-Options": "nosniff",
      }).end(request.method === "HEAD" ? undefined : file.body);
    })().catch(() => { response.writeHead(500).end(); });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", resolve);
  });
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    policy,
    client: { bytes: scripts[0]!.length, minifiedBytes: minified.length, minifiedGzipBytes: gzipSync(minified, { level: 9 }).length },
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
