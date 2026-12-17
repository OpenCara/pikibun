import assert from "node:assert/strict";
import test from "node:test";
import { artifactFileName, artifactTypes, downloadName, downloadsFolder, DOWNLOADS_FOLDER, freeName } from "../apps/nsh/src/lib/download-paths.js";

test("a downloaded asset keeps its file's name, made safe to save on any system", () => {
  assert.equal(downloadName("out/demo.mp4"), "demo.mp4");
  assert.equal(downloadName("./renders/scene.glb"), "scene.glb");
  assert.equal(downloadName("out\\shot.png"), "shot.png");
  assert.equal(downloadName("out/what: a \"shot\"?.png"), "what_ a _shot__.png");
  assert.equal(downloadName("out/.hidden"), "hidden");
  assert.equal(downloadName("out/nul.png"), "_nul.png", "a name Windows reserves for a device");
  assert.equal(downloadName("out/"), "out");
  assert.equal(downloadName(""), "download");
  assert.equal(downloadName("...", "artifact"), "artifact");
  const long = downloadName(`out/${"a".repeat(300)}.webm`);
  assert.equal(long.length, 200);
  assert.ok(long.endsWith(".webm"), "a long name is cut before its extension");
});

test("an artifact downloads as a file of its kind", () => {
  assert.equal(artifactFileName("sales-report", "html"), "sales-report.html");
  assert.equal(artifactFileName("diagram.svg", "svg"), "diagram.svg");
  assert.equal(artifactFileName("notes", "markdown"), "notes.md");
  assert.equal(artifactFileName("README.markdown", "markdown"), "README.markdown");
  assert.equal(artifactFileName("plan", "text"), "plan.txt");
  assert.equal(artifactFileName("data.csv", "text"), "data.csv", "a text artifact keeps the extension it was named with");
  assert.equal(artifactFileName("a/b", "html"), "b.html");
  assert.equal(artifactTypes.svg, "image/svg+xml");
});

test("downloads go to the Downloads folder on a computer, which isn't the app's own, and to the app's own folder on a phone", () => {
  assert.deepEqual(downloadsFolder("macos", "/Users/fay", "/Users/fay/Library/Application Support/com.pikibun.app"), { path: "/Users/fay/Downloads", own: false });
  assert.deepEqual(downloadsFolder("linux", "/home/fay/", "/home/fay/.local/share/pikibun"), { path: "/home/fay/Downloads", own: false });
  assert.deepEqual(downloadsFolder("windows", "C:\\Users\\fay", "C:\\Users\\fay\\AppData\\Roaming\\Pikibun"), { path: "C:\\Users\\fay\\Downloads", own: false });
  assert.deepEqual(downloadsFolder("macos", undefined, "/data/app/"), { path: `/data/app/${DOWNLOADS_FOLDER}`, own: true });
  assert.deepEqual(downloadsFolder("ios", "/var/mobile", "/var/mobile/Containers/Data/app/"), { path: `/var/mobile/Containers/Data/app/${DOWNLOADS_FOLDER}`, own: true });
  assert.deepEqual(downloadsFolder("android", "/data/user/0/com.pikibun.app", "/data/user/0/com.pikibun.app/files"), { path: `/data/user/0/com.pikibun.app/files/${DOWNLOADS_FOLDER}`, own: true });
  assert.equal(downloadsFolder("android", null, null), null);
});

test("a download never replaces a file already there", () => {
  const present = new Set(["demo.mp4", "demo (1).mp4", "notes"]);
  const taken = (name: string) => present.has(name);
  assert.equal(freeName("shot.png", taken), "shot.png");
  assert.equal(freeName("demo.mp4", taken), "demo (2).mp4");
  assert.equal(freeName("notes", taken), "notes (1)");
  assert.equal(freeName(".env", name => name === ".env"), ".env (1)");
});
