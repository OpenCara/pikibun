export type MediaKind = "image" | "video" | "audio" | "model";

export interface MediaType {
  kind: MediaKind;
  mimeType: string;
}

export interface MediaLinkType {
  kind: MediaKind | "companion";
  mimeType: string;
}

const mediaTypes: Readonly<Record<string, MediaType>> = Object.freeze({
  png: { kind: "image", mimeType: "image/png" },
  jpg: { kind: "image", mimeType: "image/jpeg" },
  jpeg: { kind: "image", mimeType: "image/jpeg" },
  gif: { kind: "image", mimeType: "image/gif" },
  webp: { kind: "image", mimeType: "image/webp" },
  mp4: { kind: "video", mimeType: "video/mp4" },
  m4v: { kind: "video", mimeType: "video/mp4" },
  mov: { kind: "video", mimeType: "video/quicktime" },
  webm: { kind: "video", mimeType: "video/webm" },
  ogv: { kind: "video", mimeType: "video/ogg" },
  mp3: { kind: "audio", mimeType: "audio/mpeg" },
  m4a: { kind: "audio", mimeType: "audio/mp4" },
  aac: { kind: "audio", mimeType: "audio/aac" },
  wav: { kind: "audio", mimeType: "audio/wav" },
  ogg: { kind: "audio", mimeType: "audio/ogg" },
  oga: { kind: "audio", mimeType: "audio/ogg" },
  opus: { kind: "audio", mimeType: "audio/ogg" },
  flac: { kind: "audio", mimeType: "audio/flac" },
  glb: { kind: "model", mimeType: "model/gltf-binary" },
  gltf: { kind: "model", mimeType: "model/gltf+json" },
  obj: { kind: "model", mimeType: "model/obj" },
  fbx: { kind: "model", mimeType: "application/octet-stream" },
  stl: { kind: "model", mimeType: "model/stl" },
  ply: { kind: "model", mimeType: "application/octet-stream" },
  dae: { kind: "model", mimeType: "model/vnd.collada+xml" },
  "3mf": { kind: "model", mimeType: "model/3mf" },
  usdz: { kind: "model", mimeType: "model/vnd.usdz+zip" },
  "3ds": { kind: "model", mimeType: "application/octet-stream" },
  wrl: { kind: "model", mimeType: "model/vrml" },
});

const companionTypes: Readonly<Record<string, MediaLinkType>> = Object.freeze({
  bin: { kind: "companion", mimeType: "application/octet-stream" },
  mtl: { kind: "companion", mimeType: "text/plain" },
  tga: { kind: "companion", mimeType: "image/x-tga" },
  bmp: { kind: "companion", mimeType: "image/bmp" },
  ktx2: { kind: "companion", mimeType: "image/ktx2" },
});

export const modelFormats = Object.freeze(Object.keys(mediaTypes).filter(extension => mediaTypes[extension]!.kind === "model"));

export const mediaFormatsText = "images (PNG, JPEG, GIF, WebP), videos (MP4, MOV, WebM, Ogg), audio (MP3, M4A, AAC, WAV, Ogg, Opus, FLAC) "
  + "and 3D models (glTF and GLB, OBJ, FBX, STL, PLY, COLLADA, 3MF, USDZ, 3DS, VRML)";

export const mediaLimits = {
  chunkBytes: 1024 * 1024,
  linkSeconds: 60 * 60,
  pathLength: 1024,
} as const;

function extensionOf(path: string): string | undefined {
  const name = path.split("/").at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? undefined : name.slice(dot + 1).toLowerCase();
}

export function mediaType(path: string): MediaType | undefined {
  const extension = extensionOf(path);
  return extension === undefined ? undefined : mediaTypes[extension];
}

export function mediaLinkType(path: string): MediaLinkType | undefined {
  const extension = extensionOf(path);
  return extension === undefined ? undefined : mediaTypes[extension] ?? companionTypes[extension];
}

export function modelResourcePaths(modelPath: string, uri: string): string[] {
  const reference = uri.trim();
  if (!reference || reference.length > mediaLimits.pathLength || /^[a-z][a-z0-9+.-]*:(?![\\/])/i.test(reference) || reference.startsWith("//")
    || /[\x00-\x1f\x7f]/.test(reference)) return [];
  let decoded = reference;
  try { decoded = decodeURIComponent(reference); } catch { }
  const slashed = decoded.replace(/\\/g, "/").split(/[?#]/)[0]!;
  const folder = modelPath.split("/").slice(0, -1);
  const candidates: string[] = [];
  const add = (parts: string[]) => {
    const out: string[] = [];
    for (const part of parts) {
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (!out.length) return;
        out.pop();
      } else out.push(part);
    }
    const path = out.join("/");
    if (path && path.length <= mediaLimits.pathLength && mediaLinkType(path) && !candidates.includes(path)) candidates.push(path);
  };
  if (!/^([a-z]:)?\//i.test(slashed)) add([...folder, ...slashed.split("/")]);
  const base = slashed.split("/").at(-1) ?? "";
  if (base) {
    add([...folder, base]);
    add([...folder, "textures", base]);
  }
  return candidates;
}

export function worktreeMediaPath(value: string): string | undefined {
  let path = value.trim();
  if (!path || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//") || path.startsWith("#") || path.includes("?")) return undefined;
  try { path = decodeURIComponent(path); } catch { return undefined; }
  path = path.replace(/^(\.\/)+/, "");
  if (!path || path.length > mediaLimits.pathLength || path.startsWith("/") || path.includes("\\") || /[\x00-\x1f\x7f]/.test(path)
    || path.split("/").some(part => part === "" || part === "." || part === "..")) return undefined;
  return mediaType(path) ? path : undefined;
}

export interface ByteRange {
  start: number;
  end: number;
}

export function parseByteRange(header: string | undefined, size: number, chunk: number = mediaLimits.chunkBytes): ByteRange | "unsatisfiable" | undefined {
  if (header === undefined) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return undefined;
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix === 0) return "unsatisfiable";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return undefined;
  }
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1, start + chunk - 1) };
}

export interface MediaRangeRequest {
  path: string;
  offset: number;
  length: number;
}

export interface MediaRange {
  size: number;
  data: string;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export function mediaRangeRequest(value: unknown): MediaRangeRequest | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).sort().join(",") !== "length,offset,path") return undefined;
  const { path, offset, length } = input;
  if (typeof path !== "string" || !path || path.length > mediaLimits.pathLength) return undefined;
  if (!Number.isSafeInteger(offset) || (offset as number) < 0) return undefined;
  if (!Number.isSafeInteger(length) || (length as number) < 1 || (length as number) > mediaLimits.chunkBytes) return undefined;
  return { path, offset: offset as number, length: length as number };
}

export function checkMediaRange(value: unknown, request: Pick<MediaRangeRequest, "offset" | "length">): MediaRange | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const range = value as Record<string, unknown>;
  if (Object.keys(range).sort().join(",") !== "data,size") return undefined;
  const { size, data } = range;
  if (!Number.isSafeInteger(size) || (size as number) < 0 || typeof data !== "string" || data.length % 4 !== 0 || !BASE64.test(data)) return undefined;
  const bytes = data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  const expected = Math.max(0, Math.min(request.length, (size as number) - request.offset));
  if (bytes !== expected) return undefined;
  return { size: size as number, data };
}
