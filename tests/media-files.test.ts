import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fileUrl, insideFolder, joiningName, joinCommand, keptName, mediaFolder, partName, playsFromFile, WRITE_BYTES } from "../apps/nsh/src/lib/media-file-paths.js";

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

test("a folder the app empties must be inside its data folder, compared part by part as the system resolves a path", () => {
  const data = "/Users/fay/Library/Application Support/com.pikibun.app";
  assert.equal(insideFolder(`${data}/media`, data, "macos"), true);
  assert.equal(insideFolder(`${data}/downloads/`, `${data}/`, "macos"), true, "trailing separators don't count");
  assert.equal(insideFolder(`${data}//downloads/./`, data, "macos"), true);
  assert.equal(insideFolder(data, data, "macos"), false, "the data folder itself is not emptied");
  assert.equal(insideFolder(`${data}/`, data, "macos"), false);
  assert.equal(insideFolder("/Users/fay/Downloads", data, "macos"), false);
  assert.equal(insideFolder("/home/fay/Downloads", "/home/fay/.local/share/pikibun", "linux"), false);
  assert.equal(insideFolder(`${data}-old/downloads`, data, "macos"), false, "a folder whose name only starts with the data folder's is outside it");
  assert.equal(insideFolder(`${data}/downloads/../../../../Downloads`, data, "macos"), false, "a path that climbs out is outside, however it starts");
  assert.equal(insideFolder(`${data}/downloads/../media`, data, "macos"), true);
  assert.equal(insideFolder("/../../Users/fay/Downloads", "/Users", "macos"), false, "a path that climbs above the root is refused");
  assert.equal(insideFolder("downloads", data, "macos"), false, "a relative path is refused");
  assert.equal(insideFolder("/data/user/0/com.pikibun.app/files/Downloads", "/data/user/0/com.pikibun.app/files/downloads", "android"), false, "case counts outside Windows");
  assert.equal(insideFolder(`${data}/media`, null, "macos"), false, "without a data folder, nothing is emptied");
  assert.equal(insideFolder(`${data}/media`, "", "ios"), false);
  const roaming = "C:\\Users\\fay\\AppData\\Roaming\\Pikibun";
  assert.equal(insideFolder(`${roaming}\\downloads`, roaming, "windows"), true);
  assert.equal(insideFolder("c:/users/FAY/appdata/roaming/pikibun/media/", `${roaming}\\`, "windows"), true, "Windows takes either separator and any case");
  assert.equal(insideFolder("C:\\Users\\fay\\Downloads", roaming, "windows"), false);
  assert.equal(insideFolder(`${roaming}\\..\\..\\..\\Downloads`, roaming, "windows"), false);
  assert.equal(insideFolder("D:\\Users\\fay\\AppData\\Roaming\\Pikibun\\media", roaming, "windows"), false, "another drive is another folder");
  assert.equal(insideFolder("\\Users\\fay\\AppData\\Roaming\\Pikibun\\media", roaming, "windows"), false, "a path without its drive is refused");
  assert.equal(insideFolder("C:Pikibun\\media", roaming, "windows"), false);
  assert.equal(insideFolder("\\\\server\\share\\Pikibun\\media", "\\\\server\\share\\Pikibun", "windows"), true);
  assert.equal(insideFolder("\\\\server\\share\\Pikibun\\media", roaming, "windows"), false);
  assert.equal(insideFolder(`${roaming}\\media`, roaming, "linux"), false, "a Windows path read as another system's is relative, so refused");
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
