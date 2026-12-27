import { mkdir, readdir } from "fs/promises";
import { homedir } from "os";
import nshProcess from "process";
import { Clipboard, host, platform } from "nsh";
import { revealPath } from "nsh/desktop";
import { downloadsFolder, freeName } from "./download-paths";
import type { SavedFile } from "./files";
import { emptyFolder, writeBlob } from "./media-files";
import { pageAvailable } from "./page";
import { shareSheet } from "./share";
import { inTerminal } from "./terminal";

export type DownloadSource = { url: string } | { text: string; type: string };

const PAGE_READS_MS = 60_000;

export const pageReadsDownloadFor = (): number => (pageAvailable() ? PAGE_READS_MS : 0);

function home(): string | undefined {
  try { return homedir(); } catch { return undefined; }
}

async function blobOf(source: DownloadSource): Promise<Blob> {
  if ("text" in source) return new Blob([source.text], { type: source.type });
  const response = await fetch(source.url);
  if (!response.ok) throw new Error(`The file couldn't be read (HTTP ${response.status}).`);
  return response.blob();
}

export async function saveDownload(name: string, source: DownloadSource): Promise<SavedFile> {
  if (pageAvailable()) {
    await host.call("page.saveFile", "text" in source ? { name, text: source.text, type: source.type } : { name, url: source.url }, { timeout: 0 });
    return { how: "downloaded", name };
  }
  const folder = downloadsFolder(platform.os, home(), nshProcess.dataDir);
  if (!folder) throw new Error("This app has no folder to save the file in.");
  const blob = await blobOf(source);
  if (folder.own && !platform.desktop) await emptyFolder(folder.path);
  await mkdir(folder.path, { recursive: true });
  const present = new Set((await readdir(folder.path).catch(() => [] as string[])).map(entry => entry.toLowerCase()));
  const saved = freeName(name, candidate => present.has(candidate.toLowerCase()));
  const path = await writeBlob(folder.path, saved, blob);
  if (platform.desktop) return { how: "kept", name: saved, path };
  const share = await shareSheet();
  const shown = share ? await share.show({ title: saved, files: [path] }).catch(() => undefined) : undefined;
  return shown?.action === "shared" ? { how: "shared", name: saved, path } : { how: "kept", name: saved, path };
}

export const revealsSaved = (): boolean => platform.desktop && !inTerminal && !pageAvailable();

export const showInFolder = (path: string): Promise<void> => revealPath(path);

export function downloadedText(saved: SavedFile): string {
  if (saved.how === "downloaded") return `Downloaded ${saved.name}`;
  if (saved.how === "shared") return `Shared ${saved.name}`;
  if (saved.how === "kept" || saved.how === "chosen") return `Saved to ${saved.path}`;
  return `${saved.name} wasn't saved`;
}

function dataUrl(bytes: Uint8Array, type: string): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}

export const imageCopies = (): boolean => platform.os !== "android" && !inTerminal;

export async function copyImage(url: string, type: string): Promise<void> {
  const source = /^data:/i.test(url) ? url : dataUrl(new Uint8Array(await (await blobOf({ url })).arrayBuffer()), type);
  await Clipboard.writeImage(source);
}
