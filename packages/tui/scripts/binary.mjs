import { closeSync, openSync, readSync } from "node:fs";
import { glibcNeeded, glibcTooNew as tooNew } from "../../../scripts/glibc.mjs";

export { glibcNeeded };

// The terminal app's Linux hosts, built on Ubuntu 22.04: its glibc 2.35 runs on Ubuntu 22.04, Debian 12, RHEL 10 and
// newer (docs/design/tui.md). The desktop app has its own, in scripts/glibc.mjs.
export const LINUX_GLIBC = "2.35";

export function glibcTooNew(file, limit = LINUX_GLIBC) {
  return tooNew(file, limit, "Ubuntu 22.04 (ubuntu-22.04, ubuntu-22.04-arm)");
}

export function binaryKind(bytes) {
  if (bytes.length >= 20 && bytes.readUInt32BE(0) === 0x7f454c46) {
    const machine = bytes.readUInt16LE(18);
    return { platform: "linux", arch: machine === 0x3e ? "x64" : machine === 0xb7 ? "arm64" : null };
  }
  if (bytes.length >= 8 && bytes.readUInt32LE(0) === 0xfeedfacf) {
    const cpu = bytes.readUInt32LE(4);
    return { platform: "darwin", arch: cpu === 0x01000007 ? "x64" : cpu === 0x0100000c ? "arm64" : null };
  }
  if (bytes.length >= 0x40 && bytes.readUInt16LE(0) === 0x5a4d) {
    const at = bytes.readUInt32LE(0x3c);
    if (bytes.length >= at + 6 && bytes.readUInt32LE(at) === 0x4550) {
      const machine = bytes.readUInt16LE(at + 4);
      return { platform: "win32", arch: machine === 0x8664 ? "x64" : machine === 0xaa64 ? "arm64" : null };
    }
  }
  return null;
}

export function hostOf(file) {
  const bytes = Buffer.alloc(4096);
  const handle = openSync(file, "r");
  let read = 0;
  try { read = readSync(handle, bytes, 0, bytes.length, 0); }
  finally { closeSync(handle); }
  const kind = binaryKind(bytes.subarray(0, read));
  return kind?.arch ? `${kind.platform}-${kind.arch}` : null;
}

export const hostFile = host => (host.startsWith("win32-") ? "nsh-tui-host.exe" : "nsh-tui-host");
