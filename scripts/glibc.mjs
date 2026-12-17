import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

export function appTooNew(paths, limit = LINUX_APP_GLIBC) {
  const files = elfFiles(paths);
  if (!files.length) return [`${paths.join(", ")} holds no Linux program`];
  return files.map(file => glibcTooNew(file, limit, LINUX_APP_IMAGE)).filter(problem => problem !== null);
}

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
