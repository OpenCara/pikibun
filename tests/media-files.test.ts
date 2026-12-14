import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fileUrl, joiningName, joinCommand, keptName, mediaFolder, partName, playsFromFile, WRITE_BYTES } from "../apps/nsh/src/lib/media-file-paths.js";

test("the native app plays a video or a sound it holds in memory from a file, and the web app from the blob", () => {
  for (const os of ["macos", "windows", "linux", "ios", "android"]) {
    assert.equal(playsFromFile("blob:nsh://app/0123456789abcdef", os), true, os);
    assert.equal(playsFromFile("BLOB:nsh://app/0123456789abcdef", os), true, os);
    assert.equal(playsFromFile("data:audio/wav;base64,UklGRg==", os), true, os);
    assert.equal(playsFromFile("https://example.com/clip.mp4", os), false, os);
    assert.equal(playsFromFile("/api/media/token-clip", os), false, os);
  }
  assert.equal(playsFromFile("blob:https://pikibun.com/7f4c9d2e", "web"), false, "the page's blob is the browser's, which its video element plays");
});

test("the files to play are kept in the app's data folder, named for their kind", () => {
  assert.equal(mediaFolder("/Users/fay/Library/Application Support/com.pikibun.app/", "macos"), "/Users/fay/Library/Application Support/com.pikibun.app/media");
  assert.equal(mediaFolder("C:\\Users\\fay\\AppData\\Roaming\\Pikibun", "windows"), "C:\\Users\\fay\\AppData\\Roaming\\Pikibun\\media");
  assert.equal(mediaFolder(null, "ios"), null);
  assert.equal(mediaFolder("", "ios"), null);
  const at = Date.UTC(2026, 11, 13);
  assert.equal(keptName(3, "out/demo.MP4", at), `${at.toString(36)}-3.mp4`, "the extension tells the player the format");
  assert.equal(keptName(4, "a/b/beep.wav", at), `${at.toString(36)}-4.wav`);
  for (const odd of ["noextension", ".hidden", "clip.m p4", "clip.mp4;rm -rf", "x.verylongextension"]) assert.match(keptName(1, odd, at), /^[0-9a-z]+-1\.bin$/, odd);
  assert.notEqual(keptName(1, "a.mp4", at), keptName(2, "a.mp4", at));
  assert.equal(partName("abc-1.mp4", 7), "abc-1.mp4.part-0007");
  const joining = joiningName(3, at);
  assert.match(joining, /^\.pikibun-[0-9a-z]+-3\.download$/, "a download is joined under a hidden name the join command takes as it is, then renamed");
  assert.match(partName(joining, 0), /^\.pikibun-[0-9a-z]+-3\.download\.part-0000$/, "so its parts stay hidden in the Downloads folder too");
  assert.notEqual(joiningName(3, at), joiningName(4, at));
  assert.deepEqual(joinCommand("windows", "m-1.mp4", ["m-1.mp4.part-0000", "m-1.mp4.part-0001"]), ["cmd", ["/d", "/c", "copy", "/b", "/y", "m-1.mp4.part-0000+m-1.mp4.part-0001", "m-1.mp4"]]);
  assert.equal(WRITE_BYTES, 8 * 1024 * 1024, "Native Shell's writeFile takes at most 8 MiB");
});

test("a file's URL names it as Native Shell reads one back, spaces and all", () => {
  const unix = "/Users/fay/Library/Application Support/com.pikibun.app/media/m-1.mp4";
  assert.equal(fileUrl(unix, "macos"), "file:///Users/fay/Library/Application%20Support/com.pikibun.app/media/m-1.mp4");
  assert.equal(fileURLToPath(fileUrl(unix, "macos"), { windows: false }), unix);
  const odd = "/data/user/0/com.pikibun.app/files/a#b?c%d/中文/m-2.webm";
  assert.equal(fileURLToPath(fileUrl(odd, "android"), { windows: false }), odd);
  const windows = "C:\\Users\\Fay Lee\\AppData\\Roaming\\Pikibun\\media\\m-3.mov";
  assert.equal(fileUrl(windows, "windows"), "file:///C:/Users/Fay%20Lee/AppData/Roaming/Pikibun/media/m-3.mov");
  assert.equal(fileURLToPath(fileUrl(windows, "windows"), { windows: true }), windows);
});

test("a file over one write is joined from its parts, whole and in order", { skip: process.platform === "win32" && "joined with cmd's copy there" }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pikibun media "));
  try {
    const parts = [Buffer.from("first part, "), Buffer.alloc(0), Buffer.from([0, 1, 2, 255]), Buffer.from(" -- last")];
    const names = parts.map((_, index) => partName("m-1.mp4", index));
    parts.forEach((bytes, index) => writeFileSync(path.join(dir, names[index]!), bytes));
    const [command, args] = joinCommand("macos", "m-1.mp4", names);
    const result = spawnSync(command, args, { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(readFileSync(path.join(dir, "m-1.mp4")).equals(Buffer.concat(parts)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
