import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { appTooNew, elfFiles, LINUX_APP_GLIBC } from "../scripts/glibc.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const elf = (...versions: string[]) => Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]), Buffer.from(versions.map(version => `\0GLIBC_${version}`).join("") + "\0")]);

function job(workflow: string, name: string): string {
  const body = workflow.slice(workflow.search(/^jobs:\n/m));
  const heads = [...body.matchAll(/^ {2}([a-z][a-z0-9-]*):\n/gm)];
  const index = heads.findIndex(head => head[1] === name);
  return index < 0 ? "" : body.slice(heads[index]!.index, heads[index + 1]?.index);
}

function packageFolder(t: test.TestContext, program: Buffer) {
  const work = mkdtempSync(path.join(tmpdir(), "pikibun-glibc-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const folder = path.join(work, "Pikibun");
  mkdirSync(path.join(folder, "nsh"), { recursive: true });
  writeFileSync(path.join(folder, "Pikibun"), program);
  writeFileSync(path.join(folder, "nsh", "bundle.nshc"), "a bundle that mentions GLIBC_2.99 as text, which isn't a program");
  return folder;
}

test("the desktop app's Linux package is checked against glibc 2.39, by every program in it", t => {
  assert.equal(LINUX_APP_GLIBC, "2.39");
  const fine = packageFolder(t, elf("2.2.5", "2.34", "2.39"));
  assert.deepEqual(elfFiles([fine]), [path.join(fine, "Pikibun")], "only ELF files count, not text that names a version");
  assert.deepEqual(appTooNew([fine]), []);
  const tooNew = packageFolder(t, elf("2.35", "2.43"));
  const problems = appTooNew([tooNew]);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /Pikibun needs glibc 2\.43, newer than 2\.39: build it on Ubuntu 24\.04 \(ubuntu-24\.04\)/);
  const empty = mkdtempSync(path.join(tmpdir(), "pikibun-glibc-"));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  assert.match(appTooNew([empty]).join("\n"), /holds no Linux program/, "a package with no program isn't taken as fine");
});

test("the command fails the job with an error for a package that needs a newer glibc", t => {
  const command = (folder: string) => spawnSync(process.execPath, [path.join(root, "scripts", "glibc.mjs"), folder], { encoding: "utf8" });
  const fine = command(packageFolder(t, elf("2.39")));
  assert.equal(fine.status, 0, fine.stderr);
  assert.match(fine.stdout, /glibc 2\.39 or newer is enough/);
  const tooNew = command(packageFolder(t, elf("2.43")));
  assert.equal(tooNew.status, 1);
  assert.match(tooNew.stdout, /^::error::.*needs glibc 2\.43, newer than 2\.39/m);
});

function loads(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const [, target] of readFileSync(path.join(root, file), "utf8").matchAll(/^(?:import|export)\s[^;]*?from\s+"(\.{1,2}\/[^"]+)"/gm)) {
    loads(path.posix.normalize(path.posix.join(path.posix.dirname(file), target!)), seen);
  }
  return seen;
}

test("the terminal app's start check checks out every file its script loads", () => {
  const start = job(readFileSync(path.join(root, ".github", "workflows", "release-app.yml"), "utf8"), "tui-start");
  const listed = /sparse-checkout: \|\n((?: {12}\S.*\n)+)/.exec(start)?.[1]?.trim().split(/\s+/) ?? [];
  assert.ok(listed.includes("packages/tui/scripts"), `the job's sparse checkout: ${listed.join(", ")}`);
  const loaded = loads("packages/tui/scripts/start.mjs");
  assert.ok(loaded.has("scripts/glibc.mjs"), "start.mjs loads the glibc check through binary.mjs");
  for (const file of loaded) {
    assert.ok(listed.some(item => file === item || file.startsWith(`${item}/`)), `${file}, which start.mjs loads, isn't in tui-start's sparse checkout`);
  }
});

test("the release builds the Linux app on a pinned image and checks the package it made", () => {
  const linux = job(readFileSync(path.join(root, ".github", "workflows", "release-app.yml"), "utf8"), "linux");
  assert.match(linux, /^ {4}runs-on: ubuntu-24\.04$/m, "never ubuntu-latest, whose label GitHub moves to newer glibcs");
  assert.match(linux, /^ {10}cache: release-app-linux-ubuntu-24\.04$/m, "the Rust cache is named after the image");
  assert.match(linux, /node scripts\/glibc\.mjs "\$RUNNER_TEMP\/glibc\/Pikibun"/);
});
