export const MEDIA_FOLDER = "media";
export const WRITE_BYTES = 8 * 1024 * 1024;

export function playsFromFile(url: string, os: string): boolean {
  return os !== "web" && /^(blob|data):/i.test(url);
}

export function mediaFolder(dataDir: string | null | undefined, os: string): string | null {
  return dataDir ? `${dataDir.replace(/[\\/]+$/, "")}${os === "windows" ? "\\" : "/"}${MEDIA_FOLDER}` : null;
}

export function keptName(index: number, path: string, at: number = Date.now()): string {
  const name = path.split("/").at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return `${at.toString(36)}-${index}.${/^[a-z0-9]{1,8}$/.test(extension) ? extension : "bin"}`;
}

export function joiningName(index: number, at: number = Date.now()): string {
  return `.pikibun-${at.toString(36)}-${index}.download`;
}

export function partName(name: string, index: number): string {
  return `${name}.part-${String(index).padStart(4, "0")}`;
}

export function fileUrl(path: string, os: string): string {
  const parts = (os === "windows" ? path.replace(/\\/g, "/") : path).split("/");
  const encoded = parts.map((part, index) => (os === "windows" && index === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join("/");
  return `file://${encoded.startsWith("/") ? "" : "/"}${encoded}`;
}

export function joinCommand(os: string, name: string, parts: readonly string[]): [string, string[]] {
  return os === "windows"
    ? ["cmd", ["/d", "/c", "copy", "/b", "/y", parts.join("+"), name]]
    : ["sh", ["-c", "out=$1; shift; cat -- \"$@\" > \"$out\"", "pikibun-media", name, ...parts]];
}
