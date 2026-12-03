import { saveTextFile, type SavedFile } from "./files";

export const EXPORTS_FOLDER = "exports";

export function exportText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export async function saveExport(name: string, text: string): Promise<SavedFile> {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(name)) throw new Error("An export's file name is letters, digits, dots and dashes.");
  const saved = await saveTextFile(name, text, "application/json", EXPORTS_FOLDER);
  if (saved.how === "unsaved") throw new Error(`This device couldn't save ${name}: it has no folder to save it in, and no share sheet.`);
  return saved;
}

export function savedText(saved: SavedFile): string {
  if (saved.how === "downloaded") return `Downloaded as ${saved.name}.`;
  if (saved.how === "shared") return saved.path ? `Saved as ${saved.path}, and shared.` : `Shared ${saved.name}.`;
  if (saved.how === "kept") return `Saved as ${saved.path}.`;
  return `${saved.name} wasn't saved.`;
}
