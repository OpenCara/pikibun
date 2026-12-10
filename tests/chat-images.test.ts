import test from "node:test";
import assert from "node:assert/strict";
import { chatImageLimits, fitsImageBudget, messageHash, parseChatImages, smallerImageScale } from "../packages/shared/src/chat-images.js";
import { sha256 } from "../packages/shared/src/crypto.js";

const image = { mimeType: "image/png", data: "iVBORw0KGgo=" };

test("a message's images are checked for shape, type and size before they go anywhere", () => {
  assert.deepEqual(parseChatImages([image]), { images: [image] });
  assert.deepEqual(parseChatImages([]), { images: [] });
  for (const value of [undefined, null, {}, "image", [null], [[]], [{ ...image, name: "screenshot.png" }], [{ data: image.data }]]) {
    assert.ok("error" in parseChatImages(value), JSON.stringify(value));
  }
  assert.match((parseChatImages(Array(chatImageLimits.count + 1).fill(image)) as { error: string }).error, /at most 4 images/);
  assert.match((parseChatImages([{ ...image, mimeType: "image/svg+xml" }]) as { error: string }).error, /PNG, JPEG, GIF or WebP/);
  for (const data of ["", "abc", "a b=", "abcd=", "ab==cd==", "data:image/png;base64,iVBORw0KGgo="]) {
    assert.ok("error" in parseChatImages([{ ...image, data }]), data);
  }
  const largest = "A".repeat(chatImageLimits.imageBase64);
  assert.deepEqual(parseChatImages([{ ...image, data: largest }]), { images: [{ ...image, data: largest }] });
  assert.match((parseChatImages([{ ...image, data: `${largest}AAAA` }]) as { error: string }).error, /512 KiB/);
  assert.match((parseChatImages([{ ...image, data: largest }, { ...image, data: largest }]) as { error: string }).error, /720 KiB together/);
});

test("an image is measured against its budget as base64", () => {
  assert.equal(fitsImageBudget(3, 4), true);
  assert.equal(fitsImageBudget(4, 4), false);
  assert.equal(fitsImageBudget(384 * 1024, chatImageLimits.imageBase64), true);
  assert.equal(fitsImageBudget(384 * 1024 + 1, chatImageLimits.imageBase64), false);
});

test("an image drawn again too large is drawn next at a scale its size suggests, by a tenth at least and three quarters at most", () => {
  const budget = chatImageLimits.imageBase64;
  const fitting = budget / 4 * 3;
  assert.equal(smallerImageScale(1, fitting * 1.05, budget), 0.9);
  assert.equal(smallerImageScale(0.5, fitting * 1.05, budget), 0.45);
  assert.equal(smallerImageScale(1, fitting * 100, budget), 0.25);
  assert.ok(Math.abs(smallerImageScale(1, fitting * 4, budget) - 0.475) < 1e-9);
  assert.equal(smallerImageScale(1, 0, budget), 0.9);
  let scale = 1;
  let size = fitting * 40;
  for (let attempt = 0; attempt < 4 && !fitsImageBudget(size, budget); attempt++) {
    const next = smallerImageScale(scale, size, budget);
    size *= (next / scale) ** 2;
    scale = next;
  }
  assert.ok(fitsImageBudget(size, budget));
});

test("a message's idempotency hash is its text's alone without images, and binds its images when it has some", async () => {
  assert.equal(await messageHash("hello"), await sha256("hello"));
  assert.equal(await messageHash("hello", []), await sha256("hello"));
  const one = await messageHash("hello", [{ mimeType: "image/png", data: "AAAA" }]);
  assert.notEqual(one, await sha256("hello"));
  assert.notEqual(one, await messageHash("hello", [{ mimeType: "image/jpeg", data: "AAAA" }]));
  assert.notEqual(one, await messageHash("hello", [{ mimeType: "image/png", data: "AAAB" }]));
  assert.notEqual(await messageHash("", [{ mimeType: "image/png", data: "AAAA" }, { mimeType: "image/png", data: "BBBB" }]),
    await messageHash("", [{ mimeType: "image/png", data: "BBBB" }, { mimeType: "image/png", data: "AAAA" }]));
});
