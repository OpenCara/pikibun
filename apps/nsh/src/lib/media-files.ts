import { mkdir, readdir, rename, stat, unlink, writeFile } from "fs/promises";
import { platform } from "nsh";
import nshProcess from "process";
import { formatBytes } from "../../../../packages/shared/src/file-uploads";
import { mediaLimits } from "../../../../packages/shared/src/media";
import { fileUrl, insideFolder, joiningName, joinCommand, keptName, mediaFolder, partName, playsFromFile, WRITE_BYTES } from "./media-file-paths";
import type { MediaLink } from "./media-links";
import { lastLines } from "./windows-cmd";

interface KeptFile {
  path: string;
  bytes: number;
}

const JOIN_MS = 120_000;
const files = new Map<string, Promise<KeptFile>>();
const sizes = new Map<string, KeptFile>();
const held = new Map<string, number>();
let emptied: Promise<void> | undefined;
let made = 0;

const separator = () => (platform.os === "windows" ? "\\" : "/");
const inFolder = (dir: string, name: string) => `${dir}${separator()}${name}`;

export async function emptyFolder(dir: string): Promise<void> {
  if (!insideFolder(dir, nshProcess.dataDir, platform.os)) throw new Error(`${dir} isn't inside the app's data folder, so the app doesn't empty it.`);
  let names: string[];
  try { names = await readdir(dir); } catch { return; }
  for (const name of names) {
    try { await unlink(inFolder(dir, name)); } catch { }
  }
}

type Purpose = "play" | "save";

async function joined(dir: string, name: string, blob: Blob, purpose: Purpose): Promise<void> {
  if (!platform.desktop) {
    throw new Error(`This file is ${formatBytes(blob.size)}: on a phone or a tablet the app ${purpose === "play" ? "plays" : "saves"} files up to ${formatBytes(WRITE_BYTES)} from a session's worktree. Open it on a computer or in the browser.`);
  }
  const parts: string[] = [];
  try {
    for (let start = 0; start < blob.size; start += WRITE_BYTES) {
      const part = partName(name, parts.length);
      await writeFile(inFolder(dir, part), new Uint8Array(await blob.slice(start, start + WRITE_BYTES).arrayBuffer()));
      parts.push(part);
    }
    const [command, args] = joinCommand(platform.os, name, parts);
    const output = await nshProcess.run(command, args, { cwd: dir, timeoutMs: JOIN_MS });
    if (output.code !== 0) throw new Error(`The file couldn't be saved${purpose === "play" ? " to play" : ""}: ${lastLines(`${output.stderr}\n${output.stdout}`.split(/\r?\n/)) || `exit code ${output.code ?? "unknown"}`}`);
  } finally {
    for (const part of parts) {
      try { await unlink(inFolder(dir, part)); } catch { }
    }
  }
}

async function keep(link: MediaLink): Promise<KeptFile> {
  const dir = mediaFolder(nshProcess.dataDir, platform.os);
  if (!dir) throw new Error("This app has no data folder to play the file from.");
  emptied ??= emptyFolder(dir);
  await emptied;
  await mkdir(dir, { recursive: true });
  const blob = await (await fetch(link.url)).blob();
  const path = await writeBlob(dir, keptName(++made, link.path), blob, "play");
  return { path, bytes: blob.size };
}

export async function writeBlob(dir: string, name: string, blob: Blob, purpose: Purpose = "save"): Promise<string> {
  const path = inFolder(dir, name);
  const staged = blob.size > WRITE_BYTES && purpose === "save" ? joiningName(++made) : name;
  const written = inFolder(dir, staged);
  try {
    if (blob.size <= WRITE_BYTES) await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
    else await joined(dir, staged, blob, purpose);
    if ((await stat(written)).size !== blob.size) throw new Error(`The file couldn't be saved whole${purpose === "play" ? " to play" : ""}.`);
    if (written !== path) await rename(written, path);
  } catch (error) {
    try { await unlink(written); } catch { }
    throw error;
  }
  return path;
}

function trim(newest: string): void {
  let total = 0;
  for (const file of sizes.values()) total += file.bytes;
  for (const [url, file] of sizes) {
    if (total <= mediaLimits.keptBytes) break;
    if (url === newest || held.has(fileUrl(file.path, platform.os))) continue;
    sizes.delete(url);
    files.delete(url);
    total -= file.bytes;
    unlink(file.path).catch(() => undefined);
  }
}

export function holdPlayable(url: string): () => void {
  held.set(url, (held.get(url) ?? 0) + 1);
  return () => {
    const left = (held.get(url) ?? 1) - 1;
    if (left > 0) held.set(url, left);
    else held.delete(url);
  };
}

export async function playableLink(link: MediaLink): Promise<MediaLink> {
  return link.kind === "video" || link.kind === "audio" ? { ...link, url: await playableUrl(link) } : link;
}

export async function playableUrl(link: MediaLink): Promise<string> {
  if (!playsFromFile(link.url, platform.os)) return link.url;
  let file = files.get(link.url);
  if (!file) {
    const kept = keep(link);
    files.set(link.url, kept);
    kept.then(value => { sizes.set(link.url, value); trim(link.url); }, () => { if (files.get(link.url) === kept) files.delete(link.url); });
    file = kept;
  }
  return fileUrl((await file).path, platform.os);
}
