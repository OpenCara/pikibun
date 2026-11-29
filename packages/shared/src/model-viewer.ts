export const modelViewerLimits = {
  maxBytes: 200 * 1024 * 1024,
  chunkBytes: 768 * 1024,
  resources: 64,
} as const;

export type HostMessage =
  | { t: "begin"; id: number; size: number }
  | { t: "chunk"; id: number; data: string }
  | { t: "end"; id: number }
  | { t: "fail"; id: number; message: string };

export type ViewerMessage =
  | { t: "ready" }
  | { t: "need"; id: number; uri: string }
  | { t: "loaded"; triangles: number; points: number; animations: number }
  | { t: "error"; message: string }
  | { t: "lost" };

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function record(data: string): Record<string, unknown> | undefined {
  if (data.length > modelViewerLimits.chunkBytes * 2) return undefined;
  let value: unknown;
  try { value = JSON.parse(data); } catch { return undefined; }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const text = (value: unknown, max: number) => typeof value === "string" && value.length <= max;

export function viewerMessage(data: string): ViewerMessage | undefined {
  const message = record(data);
  if (!message) return undefined;
  const keys = Object.keys(message).sort().join(",");
  switch (message.t) {
    case "ready":
    case "lost":
      return keys === "t" ? { t: message.t } : undefined;
    case "need":
      return keys === "id,t,uri" && count(message.id) && (message.id as number) > 0 && text(message.uri, 2048) && message.uri
        ? { t: "need", id: message.id as number, uri: message.uri as string } : undefined;
    case "loaded":
      return keys === "animations,points,t,triangles" && count(message.triangles) && count(message.points) && count(message.animations)
        ? { t: "loaded", triangles: message.triangles as number, points: message.points as number, animations: message.animations as number } : undefined;
    case "error":
      return keys === "message,t" && text(message.message, 500) ? { t: "error", message: message.message as string } : undefined;
    default:
      return undefined;
  }
}

export function hostMessage(data: unknown): HostMessage | undefined {
  if (typeof data !== "string") return undefined;
  const message = record(data);
  if (!message || !count(message.id)) return undefined;
  const id = message.id as number;
  const keys = Object.keys(message).sort().join(",");
  switch (message.t) {
    case "begin":
      return keys === "id,size,t" && count(message.size) && (message.size as number) <= modelViewerLimits.maxBytes ? { t: "begin", id, size: message.size as number } : undefined;
    case "chunk":
      return keys === "data,id,t" && typeof message.data === "string" && message.data.length % 4 === 0 && BASE64.test(message.data)
        ? { t: "chunk", id, data: message.data } : undefined;
    case "end":
      return keys === "id,t" ? { t: "end", id } : undefined;
    case "fail":
      return keys === "id,message,t" && text(message.message, 500) ? { t: "fail", id, message: message.message as string } : undefined;
    default:
      return undefined;
  }
}

export interface ModelViewerColors {
  background: string;
  text: string;
  muted: string;
  accent: string;
}

export interface ModelViewerPage {
  format: string;
  name: string;
  colors: ModelViewerColors;
  script: { inline: string } | { src: string };
}

const COLOR = /^#[0-9a-f]{3,8}$/i;

function attribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function modelViewerPolicy(script: ModelViewerPage["script"]): string {
  const scripts = "inline" in script ? "'unsafe-inline'" : new URL(script.src).origin;
  return `default-src 'none'; script-src ${scripts} 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; connect-src data: blob:; `
    + "worker-src blob:; media-src 'none'; font-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
}

export function modelViewerPage(page: ModelViewerPage): string {
  const colors = Object.fromEntries(Object.entries(page.colors).map(([name, value]) => [name, COLOR.test(value) ? value : "#808080"])) as unknown as ModelViewerColors;
  const script = "inline" in page.script
    ? `<script>${page.script.inline.replace(/<\/(script)/gi, "<\\/$1")}</script>`
    : `<script src="${attribute(page.script.src)}"></script>`;
  return `<!doctype html><html lang="en" data-format="${attribute(page.format.toLowerCase())}" data-name="${attribute(page.name)}">`
    + `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${attribute(modelViewerPolicy(page.script))}">`
    + "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
    + `<style>:root{--bg:${colors.background};--text:${colors.text};--muted:${colors.muted};--accent:${colors.accent}}`
    + "html,body{margin:0;height:100%;overflow:hidden;background:var(--bg);color:var(--text);font:13px/1.4 system-ui,-apple-system,'Segoe UI',sans-serif}"
    + "canvas{display:block;width:100%;height:100%;touch-action:none;outline:none}"
    + "#status{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;text-align:center;color:var(--muted);pointer-events:none}"
    + "#bar{position:absolute;right:8px;bottom:8px;display:none;gap:6px;align-items:center}"
    + "#bar button,#bar select{height:28px;min-width:28px;border-radius:6px;border:1px solid color-mix(in srgb,var(--muted) 40%,transparent);"
    + "background:color-mix(in srgb,var(--bg) 85%,transparent);color:var(--text);font:inherit;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0 6px}"
    + "#bar select{max-width:140px}#bar svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}"
    + "#hint{position:absolute;left:8px;bottom:8px;color:var(--muted);font-size:12px;transition:opacity .4s;pointer-events:none}"
    + `</style><title>${attribute(page.name)}</title><body><div id="status">Loading the model…</div><div id="hint"></div><div id="bar"></div>${script}</body></html>`;
}
