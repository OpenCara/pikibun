import type { ArtifactKind } from "../../../../packages/shared/src/artifacts";

export const DOWNLOADS_FOLDER = "downloads";
const NAME_LENGTH = 200;
const DESKTOPS: readonly string[] = ["macos", "windows", "linux"];
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

const trimmed = (folder: string) => folder.replace(/[\\/]+$/, "");

export function downloadName(path: string, fallback = "download"): string {
  const last = path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  let name = last.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/^[.\s]+|[.\s]+$/g, "");
  if (RESERVED.test(name)) name = `_${name}`;
  if (name.length > NAME_LENGTH) {
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : "";
    name = `${name.slice(0, NAME_LENGTH - extension.length)}${extension}`;
  }
  return name || fallback;
}

const artifactExtensions: Record<ArtifactKind, string> = { html: ".html", svg: ".svg", markdown: ".md", text: ".txt" };
export const artifactTypes: Record<ArtifactKind, string> = { html: "text/html", svg: "image/svg+xml", markdown: "text/markdown", text: "text/plain" };

export function artifactFileName(name: string, kind: ArtifactKind): string {
  const extension = artifactExtensions[kind];
  const base = downloadName(name, "artifact");
  return base.toLowerCase().endsWith(extension) || (kind === "markdown" && base.toLowerCase().endsWith(".markdown")) || (kind === "text" && /\.[a-z0-9]{1,8}$/i.test(base))
    ? base : downloadName(`${base}${extension}`, `artifact${extension}`);
}

export interface DownloadsFolder {
  path: string;
  own: boolean;
}

export function downloadsFolder(os: string, home: string | null | undefined, dataDir: string | null | undefined): DownloadsFolder | null {
  const separator = os === "windows" ? "\\" : "/";
  if (DESKTOPS.includes(os) && home) return { path: `${trimmed(home)}${separator}Downloads`, own: false };
  return dataDir ? { path: `${trimmed(dataDir)}${separator}${DOWNLOADS_FOLDER}`, own: true } : null;
}

export function freeName(name: string, taken: (candidate: string) => boolean): string {
  const free = (candidate: string) => !taken(candidate);
  if (free(name)) return name;
  const dot = name.lastIndexOf(".");
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let count = 1; count < 1000; count++) {
    const candidate = `${stem} (${count})${extension}`;
    if (free(candidate)) return candidate;
  }
  return `${stem} (${Date.now().toString(36)})${extension}`;
}
