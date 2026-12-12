import { chmod, lstat, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BUNDLE_DIGEST, bundleDigest, bundleLimits, BundleRefused, bundleText, parseBundle, type Bundle, type BundleFile,
} from "../../../../packages/shared/src/mesh-bundles.js";
import { createFilled } from "../private-file.js";

export const BUNDLES_DIRECTORY = "bundles";
const FILE_LIMIT = 8 * bundleLimits.bytes;
const WALK_DEPTH = 8;

export interface KeptBundle { digest: string; bytes: number; bundle: Bundle }

export class HostBundles {
  constructor(private readonly directory: string) {}

  #path(digest: string): string {
    if (!BUNDLE_DIGEST.test(digest)) throw new Error("Invalid digest");
    return join(this.directory, BUNDLES_DIRECTORY, `${digest}.json`);
  }

  async put(files: readonly BundleFile[], expected?: string): Promise<KeptBundle | undefined> {
    const text = bundleText(files);
    const digest = await bundleDigest(text);
    if (expected !== undefined && expected !== digest) return undefined;
    const folder = join(this.directory, BUNDLES_DIRECTORY);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(folder, 0o700);
    await createFilled(this.#path(digest), text);
    return { digest, bytes: Buffer.byteLength(text), bundle: parseBundle(text)! };
  }

  async get(digest: string): Promise<Bundle | undefined> {
    try {
      const path = this.#path(digest);
      const found = await lstat(path);
      if (!found.isFile() || found.size > FILE_LIMIT) return undefined;
      const text = await readFile(path, "utf8");
      return await bundleDigest(text) === digest ? parseBundle(text) : undefined;
    } catch {
      return undefined;
    }
  }
}

export async function readBundleDirectory(root: string): Promise<BundleFile[]> {
  const files: BundleFile[] = [];
  let bytes = 0;
  const top = await lstat(root).catch(() => undefined);
  if (!top?.isDirectory()) throw new BundleRefused("That isn't a folder");
  const walk = async (directory: string, prefix: string, depth: number): Promise<void> => {
    if (depth > WALK_DEPTH) return;
    const entries = (await readdir(directory, { withFileTypes: true })).sort((left, right) => (left.name < right.name ? -1 : 1));
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const path = join(directory, entry.name);
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { await walk(path, name, depth + 1); continue; }
      if (!entry.isFile()) continue;
      const found = await lstat(path);
      if (found.size > bundleLimits.fileBytes) throw new BundleRefused(`${name} is larger than ${bundleLimits.fileBytes / 1024} KB`);
      const data = await readFile(path);
      if (data.includes(0)) continue;
      bytes += data.length;
      if (bytes > bundleLimits.bytes) throw new BundleRefused(`Its files are larger than ${bundleLimits.bytes / 1024} KB together`);
      if (files.length >= bundleLimits.files) throw new BundleRefused(`It has more than ${bundleLimits.files} files`);
      files.push({ path: name, text: data.toString("utf8") });
    }
  };
  await walk(root, "", 0);
  return files;
}
