import { mkdir, writeFile } from "fs/promises";
import nshProcess from "process";
import { host, Picker, platform } from "nsh";
import { FileDialog } from "nsh/desktop";
import { decodeBase64 } from "./attachments";
import { pageAvailable, pickFilesInPage } from "./page";
import { shareSheet } from "./share";
import { inTerminal } from "./terminal";

export type SavedFile =
  | { how: "downloaded"; name: string }
  | { how: "shared"; name: string; path?: string }
  | { how: "kept"; name: string; path: string }
  | { how: "chosen"; name: string; path: string }
  | { how: "unsaved"; name: string; text: string; why?: string; cancelled?: boolean };

export const SAVED_FOLDER = "backups";
const SHARED_TEXT_BYTES = 1024 * 1024;

const separator = () => (platform.os === "windows" ? "\\" : "/");

export function savedFolder(dataDir: string | null | undefined = nshProcess.dataDir, under: string = SAVED_FOLDER): string | null {
  return dataDir ? `${dataDir.replace(/[\\/]+$/, "")}${separator()}${under}` : null;
}

async function written(name: string, text: string, under: string): Promise<string | null> {
  const folder = savedFolder(nshProcess.dataDir, under);
  if (!folder) return null;
  try {
    await mkdir(folder, { recursive: true });
    const path = `${folder}${separator()}${name}`;
    await writeFile(path, text);
    return path;
  } catch {
    return null;
  }
}

export async function saveWhereChosen(name: string, text: string): Promise<SavedFile | null> {
  if (!platform.desktop || inTerminal || await shareSheet()) return null;
  let path: string | null;
  try {
    path = await FileDialog.saveFile({ fileName: name, filters: [{ name: "JSON", extensions: ["json"] }] });
  } catch {
    return null;
  }
  if (!path) return { how: "unsaved", name, text, cancelled: true };
  await writeFile(path, text);
  return { how: "chosen", name, path };
}

export async function saveTextFile(name: string, text: string, type = "application/json", under: string = SAVED_FOLDER): Promise<SavedFile> {
  if (pageAvailable()) {
    await host.call("page.saveFile", { name, text, type }, { timeout: 0 });
    return { how: "downloaded", name };
  }
  const chosen = await saveWhereChosen(name, text);
  if (chosen) return chosen;
  const path = await written(name, text, under);
  const share = await shareSheet();
  if (path) {
    if (share && (await share.show({ title: name, files: [path] })).action === "shared") return { how: "shared", name, path };
    return { how: "kept", name, path };
  }
  if (share && new TextEncoder().encode(text).length <= SHARED_TEXT_BYTES && (await share.show({ title: name, text })).action === "shared") return { how: "shared", name };
  return { how: "unsaved", name, text };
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
