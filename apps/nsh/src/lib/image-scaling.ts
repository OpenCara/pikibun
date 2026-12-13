import { Image, OffscreenCanvas } from "nsh";
import { fitsImageBudget, smallerImageScale } from "../../../../packages/shared/src/chat-images";
import { imageDataUri } from "./image-data-uri";

const ATTEMPTS = 8;

const isPng = (bytes: Uint8Array) => bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;

export async function scaleImageNatively(file: Blob, options: { maxEdge: number; budget: number }): Promise<Uint8Array | undefined> {
  if (typeof OffscreenCanvas !== "function") return undefined;
  const url = URL.createObjectURL(file);
  try {
    const size = await Image.getSize(url);
    if (!(size.width > 0 && size.height > 0)) return undefined;
    const source = imageDataUri(new Uint8Array(await file.arrayBuffer()), file.type);
    let scale = Math.min(1, options.maxEdge / Math.max(size.width, size.height));
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const width = Math.max(1, Math.round(size.width * scale));
      const height = Math.max(1, Math.round(size.height * scale));
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext("2d").drawImage(source, 0, 0, width, height);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png", scale: 1 })).arrayBuffer());
      if (!isPng(bytes)) return undefined;
      if (fitsImageBudget(bytes.length, options.budget)) return bytes;
      if (width === 1 && height === 1) return undefined;
      scale = smallerImageScale(scale, bytes.length, options.budget);
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}
