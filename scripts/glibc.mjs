import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// A Linux program needs the newest GLIBC_ symbol version it names, which is the glibc of the image it was built on: one
// built on a newer image than a system's stops before it starts there ("version `GLIBC_2.43' not found"). So the releases
// build each Linux program on a pinned image, never ubuntu-latest, whose label GitHub moves, and check what they built
// against the oldest glibc it is for, so that an image moving under a job fails the release instead of reaching anyone:
// the terminal app's hosts against LINUX_GLIBC (packages/tui/scripts/binary.mjs), the desktop app against
// LINUX_APP_GLIBC, with this file's command.

// The desktop app's Linux package (release-app.yml's linux job), built on Ubuntu 24.04. Its glibc 2.39 runs on Ubuntu
// 24.04, Debian 13, Fedora 40 and newer, which also have the GTK 4 and WebKitGTK 6.0 the app links. 0.55.0 to 0.57.0
// were built on ubuntu-latest after it became Ubuntu 26.04, and needed glibc 2.43 (#808).
export const LINUX_APP_GLIBC = "2.39";
export const LINUX_APP_IMAGE = "Ubuntu 24.04 (ubuntu-24.04)";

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

export function glibcTooNew(file, limit, image) {
  const needed = glibcNeeded(readFileSync(file));
  return needed && versionOrder(needed, limit) > 0
    ? `${file} needs glibc ${needed}, newer than ${limit}: build it on ${image}, so it runs on glibc ${limit} and newer`
    : null;
}

function isElf(file) {
  const head = Buffer.alloc(4);
  const handle = openSync(file, "r");
  try { return readSync(handle, head, 0, 4, 0) === 4 && head.readUInt32BE(0) === 0x7f454c46; }
  finally { closeSync(handle); }
}

// The ELF files among these files and the files in these folders, at any depth (links aren't followed).
export function elfFiles(paths) {
  const found = [];
  const visit = file => {
    const stat = statSync(file, { throwIfNoEntry: false });
    if (stat?.isDirectory()) for (const name of readdirSync(file).sort()) visit(path.join(file, name));
    else if (stat?.isFile() && isElf(file)) found.push(file);
  };
  for (const file of paths) visit(file);
  return found;
}

// What is wrong with the desktop app's Linux package, unpacked: every program and library in it that needs more than
// LINUX_APP_GLIBC, or that it has none at all.
export function appTooNew(paths, limit = LINUX_APP_GLIBC) {
  const files = elfFiles(paths);
  if (!files.length) return [`${paths.join(", ")} holds no Linux program`];
  return files.map(file => glibcTooNew(file, limit, LINUX_APP_IMAGE)).filter(problem => problem !== null);
}

// node scripts/glibc.mjs <the unpacked package's folder>...: fails with a GitHub Actions error for each program that
// needs a newer glibc than LINUX_APP_GLIBC.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    console.error("usage: node scripts/glibc.mjs <folder or file>...");
    process.exit(2);
  }
  const problems = appTooNew(paths);
  for (const problem of problems) console.log(`::error::${problem}`);
  if (problems.length) process.exit(1);
  console.log(`${elfFiles(paths).join(", ")}: glibc ${LINUX_APP_GLIBC} or newer is enough.`);
}
