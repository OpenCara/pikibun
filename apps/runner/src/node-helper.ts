import { SEARCH_CORE } from "./search.js";
import { FILE_OPERATIONS_CORE, FILE_OPERATIONS_FS, fileOperationLimits } from "./file-operations.js";
import { SNAPSHOT_SKIPPED_HOME } from "./sandbox.js";
import { mediaLimits } from "../../../packages/shared/src/media.js";
export const NODE_HELPER = String.raw`
import { spawn, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { randomBytes } from "node:crypto";

const WORK = process.env.SANDBOX_WORKTREE;
const HOME = process.env.HOME;
const GITDIR = process.env.SANDBOX_GITDIR;
const OWNER_CONFIG = process.env.SANDBOX_OWNER_CONFIG;
const GIT_BINARY = process.env.SANDBOX_GIT || "git";
const BASH = process.env.SANDBOX_BASH || "bash";
const SHELL_ARGS = /^busybox(64)?(\.exe)?$/i.test(basename(BASH)) ? ["bash", "-c"] : ["--noprofile", "--norc", "-c"];
if (process.env.SANDBOX_EGRESS_PROXY) {
  for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) process.env[name] = process.env.SANDBOX_EGRESS_PROXY;
  if (process.env.SANDBOX_EGRESS_NO_PROXY) for (const name of ["NO_PROXY", "no_proxy"]) process.env[name] = process.env.SANDBOX_EGRESS_NO_PROXY;
}
delete process.env.SANDBOX_EGRESS_PROXY;
delete process.env.SANDBOX_EGRESS_NO_PROXY;
const MAX_FILE = 1024 * 1024;
const MAX_IMAGE = 16 * 1024 * 1024;
const MAX_SNAPSHOT = 32 * 1024 * 1024;
const SNAPSHOT_SKIPPED_HOME = ${JSON.stringify(SNAPSHOT_SKIPPED_HOME)};
const MAX_IMPORT = 50 * 1024 * 1024;
const MAX_REQUEST = Math.ceil(MAX_IMPORT / 3) * 4 + 64 * 1024;
const MAX_ENTRIES = 10000;
const BROWSE_ENTRIES = 1000;
const BROWSE_TEXT = 256 * 1024;
const BROWSE_IMAGE = 2 * 1024 * 1024;
const OID = /^[0-9a-f]{40}$/;
const IMAGE_SIGNATURES = [
  ["image/png", [[0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]]]],
  ["image/jpeg", [[0, [0xff, 0xd8, 0xff]]]],
  ["image/gif", [[0, [...Buffer.from("GIF87a")]]]],
  ["image/gif", [[0, [...Buffer.from("GIF89a")]]]],
  ["image/webp", [[0, [...Buffer.from("RIFF")]], [8, [...Buffer.from("WEBP")]]]],
];
const GIT_HARDENED = ["--no-pager",
  "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
  "-c", "core.attributesFile=/dev/null", "-c", "core.sshCommand=/usr/bin/false",
  "-c", "credential.helper=", "-c", "commit.gpgSign=false",
  "-c", "tag.gpgSign=false", "-c", "protocol.allow=never",
  "-c", "core.pager=cat", "-c", "core.editor=/usr/bin/false",
  "-c", "gc.auto=0", "-c", "maintenance.auto=false",
  "-c", "core.preloadIndex=false", "-c", "index.threads=1"];
const GIT = [...GIT_HARDENED, "-c", "core.worktree=" + WORK, "-c", "safe.directory=" + WORK,
  "-c", "user.name=" + process.env.GIT_AUTHOR_NAME, "-c", "user.email=" + process.env.GIT_AUTHOR_EMAIL];

class Refusal extends Error {}
const refuse = message => { throw new Refusal(message); };

function imageType(data) {
  for (const [type, parts] of IMAGE_SIGNATURES) {
    if (parts.every(([offset, bytes]) => bytes.every((byte, index) => data[offset + index] === byte))) return type;
  }
  return undefined;
}

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
function windowsName(part) {
  return process.platform !== "win32" || (!RESERVED.test(part) && !part.includes(":") && !/[ .]$/.test(part) && !/[<>"|?*]/.test(part));
}

function partsFor(value, writing = false) {
  if (typeof value !== "string" || !value || value.length > 1024) refuse("invalid relative path");
  if (value.startsWith("/") || value.includes("\\") || /[\x00-\x1f\x7f]/.test(value)) refuse("invalid relative path");
  if (value.length >= 2 && value[1] === ":") refuse("absolute paths are not allowed");
  const lexical = value === "." ? [] : value.split("/");
  if (lexical.some(part => part === "" || part === "." || part === "..")) refuse("path traversal is not allowed");
  if (!lexical.every(windowsName)) refuse("invalid Windows file name");
  if (writing && lexical.some(part => part.toLowerCase() === ".git")) refuse("Git metadata is protected");
  const work = worktreeRoot();
  let current;
  try { current = resolveReal(work, lexical); }
  catch (error) { if (!denied(error)) throw error; current = resolveBelow(work, lexical); }
  const inside = relative(work, current);
  if (inside.startsWith("..") || isAbsolute(inside)) refuse("path escapes the worktree");
  const parts = inside ? inside.split(sep) : [];
  if (writing && parts.some(part => part.toLowerCase() === ".git")) refuse("Git metadata is protected");
  return parts;
}

function resolveReal(work, lexical) {
  let current = work;
  for (const [index, part] of lexical.entries()) {
    try { current = realpathSync(join(current, part)); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      return join(current, ...lexical.slice(index));
    }
  }
  return current;
}

const denied = error => !!error && (error.code === "EPERM" || error.code === "EACCES");

function worktreeRoot() {
  try { return realpathSync(WORK); } catch (error) { if (denied(error)) return WORK; throw error; }
}

function resolveBelow(work, lexical) {
  const parts = [...lexical];
  let current = work;
  let links = 0;
  while (parts.length) {
    const part = parts.shift();
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (current === work) refuse("path escapes the worktree");
      current = dirname(current);
      continue;
    }
    const next = join(current, part);
    let info;
    try { info = lstatSync(next); } catch (error) { if (error.code === "ENOENT") return join(next, ...parts); throw error; }
    if (!info.isSymbolicLink()) { current = next; continue; }
    if (++links > 32) refuse("too many links");
    const target = readlinkSync(next).replace(/^\\\\\?\\/, "");
    if (isAbsolute(target)) {
      const inside = relative(work, target);
      if (inside.startsWith("..") || isAbsolute(inside)) refuse("path escapes the worktree");
      current = work;
      parts.unshift(...inside.split(sep));
    } else parts.unshift(...target.split(/[\\/]/));
  }
  return current;
}

function directoryAt(parts, create = false) {
  let current = worktreeRoot();
  for (const part of parts) {
    current = join(current, part);
    if (create) { try { mkdirSync(current); } catch (error) { if (error.code !== "EEXIST") throw error; } }
    const info = lstatSync(current);
    if (!info.isDirectory() || info.isSymbolicLink()) refuse("path component is not a real directory");
  }
  return current;
}

function regular(info) {
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) refuse("only regular, non-hardlinked files are supported");
}

function readAt(path, limit) {
  regular(lstatSync(path));
  const fd = openSync(path, "r");
  try {
    const before = fstatSync(fd);
    regular(before);
    if (before.size > limit) refuse("file exceeds size limit");
    const chunks = [];
    let size = 0;
    for (;;) {
      const chunk = Buffer.alloc(Math.min(65536, limit + 1 - size));
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (!read) break;
      chunks.push(chunk.subarray(0, read));
      size += read;
      if (size > limit) refuse("file exceeds size limit");
    }
    const after = fstatSync(fd);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) refuse("file changed while being read; retry the operation");
    return { data: Buffer.concat(chunks), mode: before.mode & 0o777 };
  } finally { closeSync(fd); }
}

function readRangeAt(path, offset, length) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > ${mediaLimits.chunkBytes}) refuse("invalid file range");
  regular(lstatSync(path));
  const fd = openSync(path, "r");
  try {
    const info = fstatSync(fd);
    regular(info);
    const want = Math.max(0, Math.min(length, info.size - offset));
    const data = Buffer.alloc(want);
    let read = 0;
    while (read < want) {
      const count = readSync(fd, data, read, want - read, offset + read);
      if (!count) refuse("file changed while being read; retry the operation");
      read += count;
    }
    return { size: info.size, data: data.toString("base64") };
  } finally { closeSync(fd); }
}

function readPrefix(fd, limit) {
  const chunks = [];
  let size = 0;
  while (size < limit) {
    const chunk = Buffer.alloc(Math.min(65536, limit - size));
    const read = readSync(fd, chunk, 0, chunk.length, null);
    if (!read) break;
    chunks.push(chunk.subarray(0, read));
    size += read;
  }
  return Buffer.concat(chunks);
}

function entryType(info) {
  return info.isSymbolicLink() ? "symlink" : info.isDirectory() ? "directory" : info.isFile() ? "file" : "other";
}

function browseDirectory(directory) {
  const names = readdirSync(directory);
  if (names.length > MAX_ENTRIES * 10) refuse("directory has too many entries");
  const entries = [];
  for (const name of names) {
    let info;
    try { info = lstatSync(join(directory, name)); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
    const type = entryType(info);
    entries.push(type === "file" ? { name, type, size: info.size } : { name, type });
  }
  entries.sort((a, b) => (a.type !== "directory") - (b.type !== "directory") || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { type: "directory", entries: entries.slice(0, BROWSE_ENTRIES), total: entries.length, truncated: entries.length > BROWSE_ENTRIES };
}

function browseFile(path) {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink()) return { type: "file", size: 0, truncated: false, binary: true };
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const head = readPrefix(fd, 16);
    const image = imageType(head);
    if (image) {
      if (size > BROWSE_IMAGE) return { type: "file", size, truncated: true, binary: true };
      const data = Buffer.concat([head, readPrefix(fd, BROWSE_IMAGE + 1 - head.length)]);
      if (data.length > BROWSE_IMAGE) return { type: "file", size, truncated: true, binary: true };
      return { type: "file", size, truncated: false, image: { mimeType: image, data: data.toString("base64") } };
    }
    let data = Buffer.concat([head, readPrefix(fd, BROWSE_TEXT + 1 - head.length)]);
    const truncated = data.length > BROWSE_TEXT || size > BROWSE_TEXT;
    data = data.subarray(0, BROWSE_TEXT);
    if (data.includes(0)) return { type: "file", size, truncated: false, binary: true };
    const decoder = new TextDecoder("utf-8", { fatal: true });
    try { return { type: "file", size, truncated, text: decoder.decode(data) }; }
    catch {
      if (!truncated) return { type: "file", size, truncated, binary: true };
      for (let cut = 1; cut <= 3; cut++) {
        try { return { type: "file", size, truncated, text: new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, data.length - cut)) }; } catch {}
      }
      return { type: "file", size, truncated: false, binary: true };
    }
  } finally { closeSync(fd); }
}

function writeAt(parts, content) {
  if (!parts.length) refuse("a file path is required");
  const data = Buffer.from(content, "utf8");
  if (data.length > MAX_FILE) refuse("file exceeds size limit");
  const parent = directoryAt(parts.slice(0, -1), true);
  const target = join(parent, parts.at(-1));
  try { regular(lstatSync(target)); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const temporary = join(parent, ".sandbox-write-" + randomBytes(16).toString("hex"));
  let created = false;
  try {
    const fd = openSync(temporary, "wx", 0o600);
    created = true;
    try { writeSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, target);
    created = false;
  } finally { if (created) { try { unlinkSync(temporary); } catch {} } }
}

function importCandidate(name, index) {
  if (index <= 1) return name;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) + " (" + index + ")" + name.slice(dot) : name + " (" + index + ")";
}

function importAt(request) {
  const name = request.name;
  if (typeof name !== "string" || !name || /[\x00-\x1f\x7f\/\\]/.test(name) || name === "." || name === ".." || name.toLowerCase() === ".git"
    || !windowsName(name) || Buffer.byteLength(name) > 240) refuse("invalid file name");
  if (typeof request.data !== "string" || request.data.length % 4 || !/^[A-Za-z0-9+\/]*={0,2}$/.test(request.data)) refuse("invalid file data");
  const data = Buffer.from(request.data, "base64");
  if (data.length > MAX_IMPORT) refuse("file exceeds size limit");
  const parts = partsFor(request.directory, true);
  if (!parts.length || parts.join("/") !== request.directory) refuse("path component is not a real directory");
  const parent = directoryAt(parts, true);
  for (let index = 1; index < 1000; index++) {
    const candidate = importCandidate(name, index);
    const target = join(parent, candidate);
    let fd;
    try { fd = openSync(target, "wx", 0o600); }
    catch (error) { if (error.code === "EEXIST") continue; throw error; }
    try {
      for (let written = 0; written < data.length;) written += writeSync(fd, data, written, data.length - written);
      fsyncSync(fd);
      closeSync(fd);
    } catch (error) {
      try { closeSync(fd); } catch {}
      try { unlinkSync(target); } catch {}
      throw error;
    }
    return [...parts, candidate].join("/");
  }
  refuse("too many files with this name");
}

function run(argv, options = {}) {
  const result = spawnSync(argv[0], argv.slice(1), { cwd: WORK, stdio: ["ignore", "inherit", "inherit"], windowsHide: true, ...options });
  if (result.error) refuse("could not start " + basename(argv[0]));
  if (result.status) process.exit(result.status);
}

function snapshot(request) {
  const files = [];
  let total = 0;
  const clones = request.clones ?? [];
  if (!Array.isArray(clones) || !clones.every(path => typeof path === "string" && /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+){0,63}$/.test(path))) refuse("invalid snapshot request");
  const skipped = new Set([...clones.map(path => "worktree/" + path), ...SNAPSHOT_SKIPPED_HOME.map(path => "home/" + path)]);
  const add = (path, archivePath) => {
    if (files.length >= MAX_ENTRIES) refuse("snapshot has too many files");
    const { data, mode } = readAt(path, MAX_SNAPSHOT - total);
    total += data.length;
    files.push({ path: archivePath, data: data.toString("base64"), mode });
  };
  const visit = (directory, prefix, skip = [], depth = 0) => {
    if (depth > 64) refuse("snapshot directory nesting limit exceeded");
    const names = readdirSync(directory).sort();
    if (names.length > MAX_ENTRIES) refuse("directory has too many entries");
    for (const name of names) {
      if (skip.includes(name)) continue;
      const path = join(directory, name);
      const archivePath = prefix + "/" + name;
      if (skipped.has(archivePath)) continue;
      const info = lstatSync(path);
      if (info.isSymbolicLink()) refuse("snapshot refuses symlinks and special files");
      if (info.isDirectory()) visit(path, archivePath, [], depth + 1);
      else if (info.isFile()) add(path, archivePath);
      else refuse("snapshot refuses symlinks and special files");
    }
  };
  visit(HOME, "home", [".gitconfig"]);
  add(OWNER_CONFIG, "owner.gitconfig");
  visit(WORK, "worktree", [".git"]);
  visit(GITDIR, "git", ["pikibun-push", "pikibun-clones"]);
  return files;
}

function cloneDirectory(request) {
  const parts = partsFor(request.path);
  const directory = join(WORK, ...parts);
  let ok = false;
  try { ok = parts.length > 0 && statSync(directory).isDirectory() && !!lstatSync(join(directory, ".git")); } catch {}
  if (!ok) refuse("the clone directory is not a Git clone in the worktree");
  return directory;
}

const cloneGitDir = directory => ["-c", "safe.directory=" + directory, "--git-dir=" + join(directory, ".git")];

function cloneGit(directory, args, input = "") {
  const result = spawnSync(GIT_BINARY, [...GIT_HARDENED, "--literal-pathspecs", ...cloneGitDir(directory), ...args], {
    input, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
  return { code: result.error ? 127 : result.status, output: result.stdout ?? Buffer.alloc(0) };
}

function cloneHead(request) {
  const directory = cloneDirectory(request);
  let { code, output } = cloneGit(directory, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  const commit = output.toString("ascii").trim();
  if (code || !OID.test(commit)) refuse("the clone has no commit to push");
  ({ code, output } = cloneGit(directory, ["config", "--get", "remote.origin.url"]));
  const origin = code ? null : output.toString("utf8").trim();
  return { commit, origin: origin ? origin.slice(0, 2048) : null };
}

function clonePushPrepare(request) {
  const directory = cloneDirectory(request);
  const { commit, old, tips } = request;
  if (typeof commit !== "string" || !OID.test(commit) || (old !== null && (typeof old !== "string" || !OID.test(old)))
    || !Array.isArray(tips) || tips.length > 1024 || !tips.every(tip => typeof tip === "string" && OID.test(tip))) refuse("invalid push request");
  const names = [commit, ...tips];
  const kinds = cloneGit(directory, ["cat-file", "--batch-check=%(objecttype)"], names.map(name => name + "^{commit}\n").join("")).output.toString("ascii").split(/\r?\n/).filter(Boolean);
  if (kinds.length !== names.length || kinds[0] !== "commit") refuse("the commit to push is not in the clone");
  const present = tips.filter((_, index) => kinds[index + 1] === "commit");
  const ancestor = old === null ? null : present.includes(old) && cloneGit(directory, ["merge-base", "--is-ancestor", old, commit]).code === 0;
  const revisions = commit + "\n" + present.map(tip => "^" + tip + "\n").join("");
  const total = Number(cloneGit(directory, ["rev-list", "--count", "--stdin"], revisions).output.toString().trim() || "0");
  const commits = [];
  for (const line of cloneGit(directory, ["log", "--stdin", "--max-count=100", "--format=%H%x00%s"], revisions).output.toString("utf8").split(/\r?\n/)) {
    const [source, subject = ""] = line.split("\0");
    if (OID.test(source)) commits.push({ source, subject: subject.slice(0, 200) });
  }
  return { present, ancestor, commits, total };
}

async function clonePushPack(request) {
  const directory = cloneDirectory(request);
  const { commit, exclude } = request;
  if (typeof commit !== "string" || !OID.test(commit) || !Array.isArray(exclude) || exclude.length > 1024 || !exclude.every(oid => typeof oid === "string" && OID.test(oid))) refuse("invalid push request");
  const child = spawn(GIT_BINARY, [...GIT_HARDENED, "--literal-pathspecs", ...cloneGitDir(directory),
    "-c", "core.bigFileThreshold=64m", "pack-objects", "--stdout", "--revs", "--delta-base-offset", "-q"], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }, stdio: ["pipe", "inherit", "ignore"], windowsHide: true,
  });
  child.stdin.end(commit + "\n" + exclude.map(oid => "^" + oid + "\n").join(""));
  const code = await new Promise(resolve => { child.on("error", () => resolve(127)); child.on("close", resolve); });
  if (code) refuse("push pack failed");
}

const CLONE_STATE = "pikibun-clones";
const CLONE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+){0,63}$/;
const MAX_CLONES = 50;
const MAX_CLONE_BRANCHES = 200;
const MAX_CLONE_BUNDLES = 16 * 1024 * 1024;
const MAX_CLONE_SEARCH = 20000;
const BACKUP_IDENTITY = { GIT_AUTHOR_NAME: "Pikibun", GIT_AUTHOR_EMAIL: "backup@pikibun.invalid", GIT_COMMITTER_NAME: "Pikibun", GIT_COMMITTER_EMAIL: "backup@pikibun.invalid" };
const RESTORED_MARKER = "pikibun-restored";
const MIRROR_ROOT = "/repository-mirrors";

const clonePath = value => typeof value === "string" && value.length <= 512 && CLONE_PATH.test(value)
  && !value.split("/").some(part => [".", "..", ".git"].includes(part.toLowerCase()));

function branchName(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 200 && value !== "HEAD" && value !== "@" && !value.startsWith("-") && !value.startsWith("refs/")
    && !/[\s\x00-\x1f\x7f\\~^:?*[]/.test(value) && !/[\ud800-\udfff]/.test(value) && !value.includes("..") && !value.includes("@{")
    && !value.endsWith(".") && !value.endsWith("/") && !value.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".lock"));
}

function cloneRun(directory, args, input = "", extra = {}) {
  const result = spawnSync(GIT_BINARY, [...GIT_HARDENED, "--literal-pathspecs", "-c", "safe.directory=" + directory, "-C", directory, ...args], {
    input, cwd: directory, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...extra },
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
  return { code: result.error ? 127 : result.status, output: result.stdout ?? Buffer.alloc(0) };
}

function cloneChecked(directory, args, reason, input = "", extra = {}) {
  const result = cloneRun(directory, args, input, extra);
  if (result.code) refuse(reason);
  return result.output.toString("utf8").trim();
}

function findClones() {
  const found = [];
  let visited = 0;
  const visit = (directory, parts) => {
    for (const name of readdirSync(directory).sort()) {
      if (name === ".git" || name === "node_modules" || visited >= MAX_CLONE_SEARCH) continue;
      const child = join(directory, name);
      const info = lstatSync(child);
      if (!info.isDirectory() || info.isSymbolicLink()) continue;
      visited++;
      let marker;
      try { marker = lstatSync(join(child, ".git")); } catch (error) { if (error.code !== "ENOENT") throw error; }
      const path = [...parts, name].join("/");
      if (marker && marker.isDirectory() && clonePath(path)) {
        if (found.length >= MAX_CLONES) refuse("the worktree has too many clones to back up");
        found.push(path);
      }
      if (parts.length < 3) visit(child, [...parts, name]);
    }
  };
  visit(WORK, []);
  return found;
}

function cloneState() {
  const directory = join(GITDIR, CLONE_STATE);
  let data;
  try { data = readAt(join(directory, "manifest.json"), MAX_FILE).data; }
  catch (error) { if (error.code === "ENOENT") return { directory: existsSync(directory) ? directory : null, clones: [] }; throw error; }
  const clones = JSON.parse(data.toString("utf8")).clones;
  if (!Array.isArray(clones)) refuse("invalid pending clone restorations");
  return { directory, clones };
}

function saveCloneState(directory, clones) {
  const staged = join(directory, "manifest.json.tmp");
  const fd = openSync(staged, "w", 0o600);
  try { writeSync(fd, Buffer.from(JSON.stringify({ version: 1, clones }), "utf8")); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(staged, join(directory, "manifest.json"));
}

function lexists(path) {
  try { lstatSync(path); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

function cloneBackupOne(path, nested, budget) {
  const directory = join(WORK, ...path.split("/"));
  const reason = "the clone " + path + " could not be backed up";
  let result = cloneRun(directory, ["config", "--get", "remote.origin.url"]);
  const origin = result.code ? null : result.output.toString("utf8").trim().slice(0, 2048);
  result = cloneRun(directory, ["symbolic-ref", "-q", "HEAD"]);
  const ref = result.code ? "" : result.output.toString("utf8").trim();
  let branch = null;
  if (ref.startsWith("refs/heads/")) {
    branch = ref.slice("refs/heads/".length);
    if (!branchName(branch)) refuse("the clone " + path + " is on a branch whose name can't be backed up");
  }
  result = cloneRun(directory, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  const head = result.code ? null : result.output.toString("ascii").trim();
  if (head === null && existsSync(join(directory, ".git", "objects", "info", "alternates"))) {
    refuse("the clone " + path + " borrows objects from the host cache that this session can't read now");
  }
  if (head !== null && !OID.test(head)) refuse(reason);
  const branches = [];
  for (const line of cloneChecked(directory, ["for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads"], reason).split(/\r?\n/).filter(Boolean)) {
    const [name, oid] = line.split("\0");
    if (!name.startsWith("refs/heads/") || !branchName(name.slice("refs/heads/".length)) || !OID.test(oid)) {
      refuse("the clone " + path + " has a branch whose name can't be backed up");
    }
    branches.push([name.slice("refs/heads/".length), oid]);
  }
  if (branches.length > MAX_CLONE_BRANCHES) refuse("the clone " + path + " has too many branches to back up");
  const index = join(directory, ".git", "pikibun-backup-index");
  const extra = { ...BACKUP_IDENTITY, GIT_INDEX_FILE: index };
  let tree;
  try {
    try { copyFileSync(join(directory, ".git", "index"), index); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      cloneChecked(directory, head ? ["read-tree", head] : ["read-tree", "--empty"], reason, "", extra);
    }
    cloneChecked(directory, ["-c", "filter.lfs.process=", "-c", "filter.lfs.clean=", "-c", "filter.lfs.required=false", "add", "-A"], reason, "", extra);
    if (nested.length) cloneChecked(directory, ["update-index", "--force-remove", "--", ...nested], reason, "", extra);
    tree = cloneChecked(directory, ["write-tree"], reason, "", extra);
  } finally { rmSync(index, { force: true }); }
  if (!OID.test(tree)) refuse(reason);
  const worktree = head !== null && cloneChecked(directory, ["rev-parse", head + "^{tree}"], reason) === tree ? head
    : cloneChecked(directory, ["commit-tree", tree, ...(head ? ["-p", head] : [])], reason, "Pikibun backup of the working tree\n", BACKUP_IDENTITY);
  if (!OID.test(worktree)) refuse(reason);
  const fresh = ["refs/pikibun/backup", "--branches", "--not", "--remotes=origin"];
  const target = join(directory, ".git", "pikibun-backup.bundle");
  let bundle = null;
  cloneChecked(directory, ["update-ref", "refs/pikibun/backup", worktree], reason);
  try {
    if (Number(cloneChecked(directory, ["rev-list", "--count", ...fresh], reason) || "0")) {
      cloneChecked(directory, ["bundle", "create", target, ...fresh], reason);
      if (statSync(target).size > budget) refuse("the clones' local work exceeds the backup size limit");
      bundle = readFileSync(target);
    }
  } finally {
    cloneRun(directory, ["update-ref", "-d", "refs/pikibun/backup"]);
    rmSync(target, { force: true });
  }
  return { path, origin, branch, head, worktree, branches, bundle: bundle === null ? null : bundle.toString("base64") };
}

function cloneBackup() {
  const paths = findClones();
  let budget = MAX_CLONE_BUNDLES;
  const clones = [];
  for (const path of paths) {
    const nested = paths.filter(other => other.startsWith(path + "/")).map(other => other.slice(path.length + 1));
    const clone = cloneBackupOne(path, nested, budget);
    if (clone.bundle !== null) budget -= Math.floor(clone.bundle.length * 3 / 4);
    clones.push(clone);
  }
  const state = cloneState();
  for (const entry of state.clones) {
    if (!entry || typeof entry !== "object" || !clonePath(entry.path) || paths.includes(entry.path)) continue;
    const item = { ...entry, bundle: null };
    if (entry.bundle !== null && entry.bundle !== undefined) {
      if (typeof entry.bundle !== "string" || !/^[0-9]{1,2}\.bundle$/.test(entry.bundle)) refuse("invalid pending clone restorations");
      const data = readAt(join(state.directory, entry.bundle), budget).data;
      budget -= data.length;
      item.bundle = data.toString("base64");
    }
    clones.push(item);
    if (clones.length > MAX_CLONES) refuse("the worktree has too many clones to back up");
  }
  return { clones, found: paths };
}

function clonePending() {
  return cloneState().clones.filter(entry => entry && typeof entry === "object")
    .map(entry => ({ path: entry.path, origin: entry.origin, bundle: entry.bundle }));
}

function bundlePrerequisites(path) {
  const data = readFileSync(path).subarray(0, 4 * 1024 * 1024);
  const end = data.indexOf("\n\n");
  const header = data.subarray(0, end < 0 ? data.length : end).toString("latin1");
  return header.split("\n").slice(1).filter(line => line.startsWith("-") && OID.test(line.slice(1, 41))).map(line => line.slice(1, 41));
}

function startRef(value) {
  return value === null || value === undefined || OID.test(String(value)) || /^[0-9a-f]{7,39}$/.test(String(value)) || branchName(value);
}

function cloneStart(request) {
  const { path, url, ref } = request;
  if (!clonePath(path) || path.includes("/") || typeof url !== "string" || !/^https:\/\/[\x21-\x7e]{1,2040}$/.test(url) || !startRef(ref)) refuse("invalid clone to start with");
  const directory = join(WORK, path);
  if (lexists(directory)) return "present";
  const staging = join(WORK, "." + path + ".pikibun-start");
  if (lexists(staging)) {
    if (lstatSync(staging).isSymbolicLink() || !lstatSync(staging).isDirectory()) refuse("something else is already at the clone's path");
    rmSync(staging, { recursive: true, force: true });
  }
  const cloned = spawnSync(GIT_BINARY, [...GIT_HARDENED, "-c", "protocol.http.allow=always", "clone", "--quiet", "--", url, staging], {
    cwd: WORK, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" }, stdio: "ignore", windowsHide: true });
  if (cloned.error || cloned.status) {
    rmSync(staging, { recursive: true, force: true });
    refuse("the repository could not be cloned");
  }
  try {
    if (ref !== null && ref !== undefined) {
      const name = String(ref);
      if (cloneRun(staging, ["checkout", "--quiet", name, "--"]).code) {
        cloneChecked(staging, ["-c", "protocol.http.allow=always", "fetch", "--quiet", "--no-tags", "origin", name], "the repository has no branch, tag or commit " + name);
        cloneChecked(staging, ["checkout", "--quiet", "--detach", "FETCH_HEAD", "--"], "the repository has no branch, tag or commit " + name);
      }
    }
    if (lexists(directory)) refuse("something else is already at the clone's path");
    renameSync(staging, directory);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return "cloned";
}

function cloneRestore(request) {
  const { path, url, reference } = request;
  const granted = (process.env.SANDBOX_MIRRORS || "").split("\n").filter(Boolean);
  if (!clonePath(path) || typeof url !== "string" || !/^https:\/\/[\x21-\x7e]{1,2040}$/.test(url)
    || (reference !== null && reference !== undefined && (typeof reference !== "string" || !(reference.startsWith(MIRROR_ROOT + "/") || granted.includes(reference))))) {
    refuse("invalid clone restoration");
  }
  const state = cloneState();
  const entry = state.clones.find(item => item && typeof item === "object" && item.path === path);
  if (!state.directory || !entry) refuse("no restoration is pending for this clone");
  const { origin, branch, head, branches, bundle } = entry;
  const worktree = String(entry.worktree);
  if (typeof origin !== "string" || !/^[\x21-\x7e]{1,2048}$/.test(origin) || (branch !== null && !branchName(branch))
    || (head !== null && !OID.test(String(head))) || !OID.test(worktree) || !Array.isArray(branches)
    || !branches.every(item => Array.isArray(item) && item.length === 2 && branchName(item[0]) && OID.test(String(item[1])))
    || (bundle !== null && (typeof bundle !== "string" || !/^[0-9]{1,2}\.bundle$/.test(bundle)))) refuse("invalid clone restoration");
  const remaining = state.clones.filter(item => !(item && typeof item === "object" && item.path === path));
  const parts = path.split("/");
  const directory = join(WORK, ...parts);
  const marker = join(directory, ".git", RESTORED_MARKER);
  if (lexists(directory)) {
    let done = false;
    try { done = readFileSync(marker, "ascii").slice(0, 64).trim() === worktree; } catch {}
    if (!done || lstatSync(directory).isSymbolicLink()) refuse("something else is already at the clone's path");
    saveCloneState(state.directory, remaining);
    unlinkSync(marker);
    return;
  }
  let parent = WORK;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    try { mkdirSync(parent, { mode: 0o700 }); }
    catch (error) { if (error.code !== "EEXIST" || !lstatSync(parent).isDirectory() || lstatSync(parent).isSymbolicLink()) refuse("something else is already at the clone's path"); }
  }
  const staging = join(parent, "." + parts.at(-1) + ".pikibun-restore");
  if (lexists(staging)) {
    if (lstatSync(staging).isSymbolicLink() || !lstatSync(staging).isDirectory()) refuse("something else is already at the clone's path");
    rmSync(staging, { recursive: true, force: true });
  }
  const cloned = spawnSync(GIT_BINARY, [...GIT_HARDENED, "-c", "protocol.http.allow=always", "clone", "--quiet", "--no-checkout",
    ...(reference ? ["--reference-if-able", reference] : []), "--", url, staging], {
    cwd: parent, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }, stdio: "ignore", windowsHide: true });
  if (cloned.error || cloned.status) {
    rmSync(staging, { recursive: true, force: true });
    refuse("the clone could not be cloned again from its origin");
  }
  const reason = "the clone's local work could not be put back";
  try {
    const present = oid => cloneRun(staging, ["cat-file", "-e", oid + "^{commit}"]).code === 0;
    const fetchMissing = oids => {
      const wanted = [...new Set(oids)].filter(oid => !present(oid));
      if (wanted.length > 256) refuse("commits the backup builds on are no longer on the clone's origin");
      if (wanted.length) cloneChecked(staging, ["-c", "protocol.http.allow=always", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", url, ...wanted],
        "commits the backup builds on are no longer on the clone's origin");
    };
    if (bundle !== null) {
      const source = join(state.directory, bundle);
      fetchMissing(bundlePrerequisites(source));
      cloneChecked(staging, ["-c", "protocol.file.allow=always", "fetch", "--quiet", "--no-tags", source, "refs/*:refs/pikibun/restore/*"], reason);
    }
    fetchMissing([...branches.map(item => String(item[1])), ...(head ? [String(head)] : []), worktree]);
    if (origin !== url) cloneChecked(staging, ["remote", "set-url", "origin", origin], reason);
    for (const [name, oid] of branches) cloneChecked(staging, ["update-ref", "refs/heads/" + name, String(oid)], reason);
    const listed = new Set(branches.map(item => item[0]));
    for (const line of cloneChecked(staging, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/pikibun"], reason).split(/\r?\n/).filter(Boolean)) {
      if (line.startsWith("refs/pikibun/") || !listed.has(line.slice("refs/heads/".length))) cloneChecked(staging, ["update-ref", "-d", line], reason);
    }
    if (branch !== null) cloneChecked(staging, ["symbolic-ref", "HEAD", "refs/heads/" + branch], reason);
    else if (head !== null) cloneChecked(staging, ["update-ref", "--no-deref", "HEAD", String(head)], reason);
    cloneChecked(staging, ["read-tree", "--reset", "-u", worktree], reason);
    cloneChecked(staging, head ? ["read-tree", String(head)] : ["read-tree", "--empty"], reason);
    writeFileSync(join(staging, ".git", RESTORED_MARKER), worktree + "\n");
    if (lexists(directory)) refuse("something else is already at the clone's path");
    renameSync(staging, directory);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  saveCloneState(state.directory, remaining);
  unlinkSync(marker);
  if (bundle !== null) rmSync(join(state.directory, bundle), { force: true });
}

${SEARCH_CORE}

${FILE_OPERATIONS_CORE}
${FILE_OPERATIONS_FS}

function entryFor(value) {
  if (typeof value !== "string" || !value || value.length > 1024) refuse("invalid relative path");
  if (value.startsWith("/") || value.includes("\\") || /[\x00-\x1f\x7f]/.test(value)) refuse("invalid relative path");
  if (value.length >= 2 && value[1] === ":") refuse("absolute paths are not allowed");
  if (value === ".") refuse("the worktree itself can't be moved, copied or deleted");
  if (value.split("/").some(part => part === "" || part === "." || part === "..")) refuse("path traversal is not allowed");
  const index = value.lastIndexOf("/");
  const name = value.slice(index + 1);
  if (name.toLowerCase() === ".git") refuse("Git metadata is protected");
  if (!windowsName(name)) refuse("invalid Windows file name");
  const parts = partsFor(index < 0 ? "." : value.slice(0, index), true);
  return { parts: [...parts, name], path: join(worktreeRoot(), ...parts, name) };
}

function fileOperationRequest(request) {
  if (request.kind === "delete") {
    if (typeof request.recursive !== "boolean") refuse("invalid file operation");
    return { kind: "delete", path: entryFor(request.path).path, recursive: request.recursive };
  }
  const source = entryFor(request.from);
  const target = entryFor(request.to);
  return { kind: request.kind, root: worktreeRoot(), source: source.path, target: target.path, sourceParts: source.parts, targetParts: target.parts };
}

const searchFs = {
  lstat: path => { const info = lstatSync(path); return { directory: info.isDirectory(), file: info.isFile(), link: info.isSymbolicLink(), size: info.size }; },
  list: path => readdirSync(path),
  read: path => readAt(path, MAX_FILE).data,
  join,
};

async function readRequest() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const end = chunk.indexOf(10);
    if (end >= 0) { chunks.push(chunk.subarray(0, end)); return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    chunks.push(chunk);
    size += chunk.length;
    if (size > MAX_REQUEST) refuse("request too large");
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function main() {
  const request = await readRequest();
  const kind = request.kind;
  const print = value => process.stdout.write(JSON.stringify(value) + "\n");
  if (kind === "initialize") {
    let initialized = false;
    try { initialized = statSync(join(GITDIR, "HEAD")).isFile(); } catch {}
    if (!initialized) {
      run([GIT_BINARY, ...GIT, "--git-dir=" + GITDIR, "init", "--quiet", "--template=", "--initial-branch=main"]);
      run([GIT_BINARY, ...GIT, "--git-dir=" + GITDIR, "config", "core.bare", "false"]);
    }
    run([GIT_BINARY, ...GIT, "rev-parse", "--is-inside-work-tree"]);
    return;
  }
  if (kind === "bash") {
    const child = spawn(BASH, [...SHELL_ARGS, request.command], { cwd: WORK, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
    const code = await new Promise(resolve => { child.on("error", () => resolve(127)); child.on("close", (status, signal) => resolve(status ?? (signal ? 128 : 1))); });
    process.exit(code);
  }
  if (kind === "snapshot") return print(snapshot(request));
  if (kind === "clone-head") return print(cloneHead(request));
  if (kind === "clone-push-prepare") return print(clonePushPrepare(request));
  if (kind === "clone-push-pack") return clonePushPack(request);
  if (kind === "clone-backup") return print(cloneBackup());
  if (kind === "clone-pending") return print(clonePending());
  if (kind === "clone-restore") { cloneRestore(request); return print(null); }
  if (kind === "clone-start") return print(cloneStart(request));
  if (kind === "import") return print({ path: importAt(request) });
  if (kind === "move" || kind === "copy" || kind === "delete") {
    try { return print(fileOperation(fileOperationsFs({ lstatSync, statSync, readdirSync, rmdirSync, unlinkSync, renameSync, linkSync, mkdirSync, readlinkSync, symlinkSync, openSync,
      fstatSync, readSync, writeSync, fsyncSync, closeSync }, { join }, process.platform === "win32" || process.platform === "darwin", process.platform === "win32"), fileOperationRequest(request),
      ${JSON.stringify(fileOperationLimits)})); }
    catch (error) { if (error instanceof FileOperationRefusal) refuse(error.message); throw error; }
  }
  const parts = partsFor(request.path, kind === "write");
  if (kind === "write") { writeAt(parts, request.content); return print(null); }
  if (kind === "read" || kind === "read-content") {
    if (!parts.length) refuse("a file path is required");
    const path = join(directoryAt(parts.slice(0, -1)), parts.at(-1));
    if (kind === "read") return print(readAt(path, MAX_FILE).data.toString("utf8"));
    const data = readAt(path, MAX_IMAGE).data;
    if (imageType(data)) return print({ image: data.toString("base64") });
    if (data.length > MAX_FILE) refuse("file exceeds size limit");
    return print({ text: data.toString("utf8") });
  }
  if (kind === "browse") {
    if (!parts.length) return print(browseDirectory(worktreeRoot()));
    const path = join(directoryAt(parts.slice(0, -1)), parts.at(-1));
    const info = lstatSync(path);
    return print(info.isDirectory() && !info.isSymbolicLink() ? browseDirectory(path) : browseFile(path));
  }
  if (kind === "read-range") {
    if (!parts.length) refuse("a file path is required");
    return print(readRangeAt(join(directoryAt(parts.slice(0, -1)), parts.at(-1)), request.offset, request.length));
  }
  if (kind === "search") {
    const start = parts.length ? join(directoryAt(parts.slice(0, -1)), parts.at(-1)) : worktreeRoot();
    try { return print(searchTree(searchFs, start, parts.length ? parts.join("/") : ".", request)); }
    catch (error) { if (error instanceof SearchRefusal) refuse(error.message); throw error; }
  }
  if (kind === "find") {
    const start = parts.length ? join(directoryAt(parts.slice(0, -1)), parts.at(-1)) : worktreeRoot();
    try { return print(findTree(searchFs, start, request)); }
    catch (error) { if (error instanceof SearchRefusal) refuse(error.message); throw error; }
  }
  if (kind === "list") {
    const directory = directoryAt(parts);
    const names = readdirSync(directory);
    if (names.length > MAX_ENTRIES) refuse("directory has too many entries");
    if (request.marked !== true) return print(names.sort());
    const entries = [];
    for (const name of names.sort()) {
      let info;
      try { info = lstatSync(join(directory, name)); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
      entries.push(info.isDirectory() && !info.isSymbolicLink() ? name + "/" : name);
    }
    return print(entries);
  }
  refuse("unsupported filesystem operation");
}

main().catch(error => {
  const reason = error instanceof Refusal ? error.message : error && error.code ? error.code + ": " + (error.syscall || "operation") + " failed" : "unexpected failure";
  process.stderr.write("sandbox: " + reason + "\n");
  process.exit(1);
});
`;

export const NODE_HELPER_KINDS: ReadonlySet<string> = new Set(["initialize", "read", "read-content", "write", "import", "list", "browse", "read-range", "search", "find", "snapshot", "bash",
  "move", "copy", "delete",
  "clone-head", "clone-push-prepare", "clone-push-pack", "clone-backup", "clone-pending", "clone-restore", "clone-start"]);
