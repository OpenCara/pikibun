import { mkdir, writeFile } from "fs/promises";
import nshProcess from "process";
import { platform } from "nsh";
import { savedFolder, saveTextFile, saveWhereChosen, type SavedFile } from "./files";
import { pageAvailable } from "./page";
import { shareSheet } from "./share";

export const EXPORTS_FOLDER = "exports";

export function exportText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export async function saveExport(name: string, text: string): Promise<SavedFile> {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(name)) throw new Error("An export's file name is letters, digits, dots and dashes.");
  if (pageAvailable()) return saveTextFile(name, text, "application/json", EXPORTS_FOLDER);
  const chosen = await saveWhereChosen(name, text);
  if (chosen) return chosen;
  const folder = savedFolder(nshProcess.dataDir, EXPORTS_FOLDER);
  if (!folder) throw new Error("This app has no folder to save the export in.");
  await mkdir(folder, { recursive: true });
  const path = `${folder}${platform.os === "windows" ? "\\" : "/"}${name}`;
  await writeFile(path, text);
  const share = await shareSheet();
  if (!share) return { how: "kept", name, path };
  const shown = await share.show({ title: name, files: [path] }).catch(() => undefined);
  return shown?.action === "shared" ? { how: "shared", name, path } : { how: "kept", name, path };
}

export function savedText(saved: SavedFile): string {
  if (saved.how === "downloaded") return `Downloaded as ${saved.name}.`;
  if (saved.how === "shared") return saved.path ? `Saved as ${saved.path}, and shared.` : `Shared ${saved.name}.`;
  if (saved.how === "kept" || saved.how === "chosen") return `Saved as ${saved.path}.`;
  return `${saved.name} wasn't saved.`;
}
