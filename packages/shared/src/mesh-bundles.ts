import { base64url } from "./identity.js";

export const BUNDLE_FORMAT = "pikibun-bundle-1";
export const BUNDLE_DIGEST = /^[A-Za-z0-9_-]{43}$/;
export const BUNDLE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const bundleLimits = Object.freeze({ files: 100, fileBytes: 256 * 1024, bytes: 700 * 1024, path: 200, skills: 20, description: 1024, offered: 200 });

export const bundleKinds = ["skill", "plugin"] as const;
export type BundleKind = (typeof bundleKinds)[number];

export interface BundleFile { path: string; text: string }
export interface Bundle { files: BundleFile[] }

export interface BundledSkill {
  name: string;
  description: string;
  disableModelInvocation: boolean;
  file: string;
  files: BundleFile[];
}

const encoder = new TextEncoder();

export function bundlePath(path: unknown): path is string {
  if (typeof path !== "string" || !path || path.length > bundleLimits.path || path.includes("\\") || path.includes("\0")) return false;
  return path.split("/").every(part => part !== "" && part !== "." && part !== ".." && !part.startsWith("."));
}

export class BundleRefused extends Error {}

export function bundleText(files: readonly BundleFile[]): string {
  if (!files.length) throw new BundleRefused("It has no files");
  if (files.length > bundleLimits.files) throw new BundleRefused(`It has more than ${bundleLimits.files} files`);
  const sorted = [...files].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  let bytes = 0;
  for (const [index, file] of sorted.entries()) {
    if (!bundlePath(file.path)) throw new BundleRefused("A file's path is relative, with / between its parts, none of them starting with a dot");
    if (index > 0 && sorted[index - 1]!.path === file.path) throw new BundleRefused(`It names ${file.path} twice`);
    if (typeof file.text !== "string" || file.text.includes("\0")) throw new BundleRefused(`${file.path} isn't text`);
    const size = encoder.encode(file.text).length;
    if (size > bundleLimits.fileBytes) throw new BundleRefused(`${file.path} is larger than ${bundleLimits.fileBytes / 1024} KB`);
    bytes += size;
    if (bytes > bundleLimits.bytes) throw new BundleRefused(`Its files are larger than ${bundleLimits.bytes / 1024} KB together`);
  }
  return JSON.stringify({ format: BUNDLE_FORMAT, files: sorted.map(file => ({ path: file.path, text: file.text })) });
}

export function parseBundle(value: unknown): Bundle | undefined {
  let input = value;
  if (typeof value === "string") {
    try { input = JSON.parse(value) as unknown; } catch { return undefined; }
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const { format, files, ...rest } = input as Record<string, unknown>;
  if (format !== BUNDLE_FORMAT || Object.keys(rest).length || !Array.isArray(files)) return undefined;
  const found: BundleFile[] = [];
  for (const item of files) {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).sort().join() !== "path,text") return undefined;
    const file = item as BundleFile;
    if (typeof file.path !== "string" || typeof file.text !== "string") return undefined;
    found.push({ path: file.path, text: file.text });
  }
  try { bundleText(found); } catch { return undefined; }
  return { files: found.sort((left, right) => (left.path < right.path ? -1 : 1)) };
}

export async function bundleDigest(text: string): Promise<string> {
  const bytes = encoder.encode(text);
  const copy = new Uint8Array(new ArrayBuffer(bytes.length));
  copy.set(bytes);
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", copy)));
}

export interface SkillHeader { name?: string; description?: string; hidden: boolean }

function scalar(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
    try { return String(JSON.parse(trimmed)); } catch { return trimmed.slice(1, -1); }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1).replace(/''/g, "'");
  return trimmed.replace(/\s+#.*$/, "");
}

export function skillHeader(text: string): SkillHeader {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { hidden: false };
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end < 0) return { hidden: false };
  const fields = new Map<string, string>();
  for (let index = 1; index < end; index++) {
    const found = /^([A-Za-z][A-Za-z0-9_-]*):(.*)$/.exec(lines[index]!);
    if (!found) continue;
    const rest = found[2]!.trim();
    if (/^[>|][+-]?$/.test(rest)) {
      const block: string[] = [];
      while (index + 1 < end && (/^\s+\S/.test(lines[index + 1]!) || !lines[index + 1]!.trim())) block.push(lines[++index]!.trim());
      fields.set(found[1]!, block.join(rest.startsWith(">") ? " " : "\n").trim());
    } else fields.set(found[1]!, scalar(rest));
  }
  const name = fields.get("name");
  const description = fields.get("description")?.replace(/\s+/g, " ").trim().slice(0, bundleLimits.description);
  return {
    ...(name && BUNDLE_NAME.test(name) ? { name } : {}), ...(description ? { description } : {}),
    hidden: fields.get("disable-model-invocation") === "true",
  };
}

const SKILL_FILE = "SKILL.md";

export function bundledSkills(kind: BundleKind, bundle: Bundle, fallback: string): BundledSkill[] {
  const groups = new Map<string, BundleFile[]>();
  if (kind === "skill") groups.set(fallback, bundle.files.map(file => ({ ...file })));
  else {
    for (const file of bundle.files) {
      const parts = file.path.split("/");
      if (parts.length < 3 || parts[0] !== "skills") continue;
      const files = groups.get(parts[1]!) ?? [];
      files.push({ path: parts.slice(2).join("/"), text: file.text });
      groups.set(parts[1]!, files);
    }
  }
  const skills: BundledSkill[] = [];
  for (const [folder, files] of [...groups].sort(([left], [right]) => (left < right ? -1 : 1))) {
    const main = files.find(file => file.path === SKILL_FILE);
    if (!main) continue;
    const header = skillHeader(main.text);
    const name = header.name ?? (BUNDLE_NAME.test(folder) ? folder : undefined);
    if (!name || !header.description || skills.some(skill => skill.name === name)) continue;
    skills.push({ name, description: header.description, disableModelInvocation: header.hidden, file: SKILL_FILE, files });
    if (skills.length >= bundleLimits.skills) break;
  }
  return skills;
}
