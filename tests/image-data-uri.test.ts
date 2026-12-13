import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { imageDataUri } from "../apps/nsh/src/lib/image-data-uri.js";

test("an image's bytes go to the native canvas as a data URI, since its loader reads no blob: URL", () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255]);
  const uri = imageDataUri(bytes, "image/png");
  assert.equal(uri, `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`);
});

test("a large image keeps every byte", () => {
  const bytes = new Uint8Array(3 * 0x8000 + 7).map((_, index) => (index * 31) % 256);
  const uri = imageDataUri(bytes, "image/jpeg");
  assert.deepEqual(new Uint8Array(Buffer.from(uri.slice("data:image/jpeg;base64,".length), "base64")), bytes);
});

test("a type that isn't an image's leaves the loader to sniff the bytes", () => {
  assert.match(imageDataUri(new Uint8Array([1]), ""), /^data:application\/octet-stream;base64,/);
  assert.match(imageDataUri(new Uint8Array([1]), "text/html;x=1,y"), /^data:application\/octet-stream;base64,/);
  assert.match(imageDataUri(new Uint8Array([1]), "IMAGE/WebP"), /^data:image\/webp;base64,/);
});

test("the native scaling draws the data URI, not the blob: URL", () => {
  const source = readFileSync(new URL("../apps/nsh/src/lib/image-scaling.ts", import.meta.url), "utf8");
  assert.match(source, /drawImage\(source, /);
  assert.doesNotMatch(source, /drawImage\(url\b/);
});
