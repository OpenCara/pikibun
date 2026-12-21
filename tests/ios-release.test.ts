import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function job(workflow: string, name: string): string {
  const body = workflow.slice(workflow.search(/^jobs:\n/m));
  const heads = [...body.matchAll(/^ {2}([a-z][a-z0-9-]*):\n/gm)];
  const index = heads.findIndex(head => head[1] === name);
  return index < 0 ? "" : body.slice(heads[index]!.index, heads[index + 1]?.index);
}

test("the iPhone app is built with a pinned Xcode 27 and refused below the iOS 27 SDK (ITMS-90725)", () => {
  const ios = job(readFileSync(path.join(root, ".github", "workflows", "release-app.yml"), "utf8"), "ios");
  assert.ok(ios, "release-app.yml has an ios job");
  assert.match(ios, /^ {4}runs-on: xcode-27$/m, "GitHub's Xcode 27 image, never macos-latest, whose image has only Xcode 26");
  const version = /^ {6}XCODE_VERSION: "(\d+)\.(\d+)"$/m.exec(ios);
  assert.ok(version, "the job pins an Xcode version rather than taking the image's default");
  assert.ok(Number(version[1]) >= 27, `Xcode ${version[1]}.${version[2]} builds with an SDK older than iOS 27`);
  assert.match(ios, /sudo xcode-select -s "\$xcode\/Contents\/Developer"/, "the pinned Xcode is the one selected");
  assert.match(ios, /xcrun --sdk iphoneos --show-sdk-version[\s\S]*-ge 27 \]/, "an Xcode whose iPhone SDK is older than 27 fails before the build");
  assert.match(ios, /^ {10}cache: release-app-ios-xcode-\d+$/m, "the Rust cache is named after the image");
  assert.match(ios, /if \[ "\$\{sdk%%\.\*\}" -lt 27 \]; then/, "a package built with an SDK older than iOS 27 fails before the upload");
});
