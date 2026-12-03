import { mkdir, writeFile } from "fs/promises";
import nshProcess from "process";
import { host, Picker, platform, Share } from "nsh";
import { decodeBase64 } from "./attachments";
import { pageAvailable, pickFilesInPage } from "./page";

export type SavedFile =
  | { how: "downloaded"; name: string }
  | { how: "shared"; name: string; path: string }
  | { how: "kept"; name: string; path: string };

export const SAVED_FOLDER = "backups";

const separator = () => (platform.os === "windows" ? "\\" : "/");

export function savedFolder(dataDir: string | null | undefined = nshProcess.dataDir): string | null {
  return dataDir ? `${dataDir.replace(/[\\/]+$/, "")}${separator()}${SAVED_FOLDER}` : null;
}

export async function saveTextFile(name: string, text: string, type = "application/json"): Promise<SavedFile> {
  if (pageAvailable()) {
    await host.call("page.saveFile", { name, text, type }, { timeout: 0 });
    return { how: "downloaded", name };
  }
  const folder = savedFolder();
  if (!folder) throw new Error("This app has no folder to write the file to.");
  await mkdir(folder, { recursive: true });
  const path = `${folder}${separator()}${name}`;
  await writeFile(path, text);
  if (await Share.available().catch(() => false)) {
    const shared = await Share.show({ title: name, files: [path] });
    if (shared.action === "shared") return { how: "shared", name, path };
  }
  return { how: "kept", name, path };
}

export async function pickTextFile(maxBytes: number): Promise<{ name: string; text: string } | null> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const decoded = (name: string, bytes: Uint8Array) => {
    try { return { name, text: decoder.decode(bytes) }; } catch { throw new Error(`${name} isn't a text file.`); }
  };
  if (pageAvailable()) {
    const [picked] = await pickFilesInPage({ maxBytes });
    if (!picked) return null;
    if (picked.data === undefined) throw new Error(`${picked.name} is larger than such a file can be.`);
    return decoded(picked.name, decodeBase64(picked.data));
  }
  const [picked] = await Picker.pickFiles({ multiple: false, maxSize: maxBytes });
  if (!picked) return null;
  if (!picked.file) throw new Error(`${picked.name} is larger than such a file can be.`);
  return decoded(picked.name, new Uint8Array(await picked.file.arrayBuffer()));
}
