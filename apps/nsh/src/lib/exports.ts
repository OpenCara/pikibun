import { mkdir, writeFile } from "fs/promises";
import nshProcess from "process";
import { platform, Share } from "nsh";
import { downloadInPage, pageAvailable } from "./page";

export type SavedExport = { kind: "downloaded"; name: string } | { kind: "saved"; name: string; path: string; shared: boolean };

const EXPORTS_FOLDER = "exports";

export function exportsFolder(os: string, dataDir: string | null | undefined): string | null {
  if (!dataDir) return null;
  return `${dataDir.replace(/[\\/]+$/, "")}${os === "windows" ? "\\" : "/"}${EXPORTS_FOLDER}`;
}

export function exportText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export async function saveExport(name: string, text: string): Promise<SavedExport> {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(name)) throw new Error("An export's file name is letters, digits, dots and dashes.");
  if (pageAvailable()) {
    await downloadInPage({ name, text, type: "application/json" });
    return { kind: "downloaded", name };
  }
  const folder = exportsFolder(platform.os, nshProcess.dataDir);
  if (!folder) throw new Error("This app has no folder to save the export in.");
  await mkdir(folder, { recursive: true });
  const path = `${folder}${platform.os === "windows" ? "\\" : "/"}${name}`;
  await writeFile(path, text);
  const shares = await Share.available().catch(() => false);
  if (!shares) return { kind: "saved", name, path, shared: false };
  const shown = await Share.show({ title: name, files: [path] }).catch(() => undefined);
  return { kind: "saved", name, path, shared: shown?.action === "shared" };
}

export function savedText(saved: SavedExport): string {
  if (saved.kind === "downloaded") return `Downloaded as ${saved.name}.`;
  return saved.shared ? `Saved as ${saved.path}, and shared.` : `Saved as ${saved.path}.`;
}
