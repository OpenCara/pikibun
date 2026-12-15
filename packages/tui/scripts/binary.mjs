import { closeSync, openSync, readFileSync, readSync } from "node:fs";

export const LINUX_GLIBC = "2.35";

const versionOrder = (a, b) => {
  const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

export function glibcNeeded(bytes) {
  let newest = null;
  for (const [, version] of bytes.toString("latin1").matchAll(/GLIBC_(\d+\.\d+(?:\.\d+)?)/g))
    if (!newest || versionOrder(version, newest) > 0) newest = version;
  return newest;
}

export function glibcTooNew(file, limit = LINUX_GLIBC) {
  const needed = glibcNeeded(readFileSync(file));
  return needed && versionOrder(needed, limit) > 0
    ? `${file} needs glibc ${needed}, newer than ${limit}: build it on Ubuntu 22.04 (ubuntu-22.04, ubuntu-22.04-arm), so it runs on glibc ${limit} and newer`
    : null;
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
