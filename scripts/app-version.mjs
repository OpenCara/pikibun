#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*))?$/;
const usage = "Usage: node scripts/app-version.mjs 1.2.3 [the pikibun command's version, by default the latest cli-v tag at HEAD: a release's for a release, and a prerelease's too for a prerelease]";

export function releasedCli(version, cwd = process.cwd()) {
  const prerelease = version.includes("-");
  try {
    const tag = execFileSync("git", ["describe", "--tags", "--abbrev=0", "--match", "cli-v*", ...(prerelease ? [] : ["--exclude", "cli-v*-*"]), "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    return tag.slice("cli-v".length);
  } catch (error) {
    throw new Error(`No cli-v release tag at or before HEAD (${String(error.stderr ?? error.message).trim()}): check out the whole history with its tags (fetch-depth: 0).`);
  }
}

function main(argv) {
  const version = argv[0] ?? "";
  if (!VERSION.test(version)) {
    console.error(`Not a semantic version: ${JSON.stringify(version)}. ${usage}`);
    process.exit(1);
  }
  let cli = argv[1];
  if (cli === undefined) {
    try {
      cli = releasedCli(version);
    } catch (error) {
      console.error(`${error.message} ${usage}`);
      process.exit(1);
    }
  }
  if (!VERSION.test(cli)) {
    console.error(`Not a semantic version for the pikibun command: ${JSON.stringify(cli)}. ${usage}`);
    process.exit(1);
  }
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "apps", "nsh", "src", "app-version.ts");
  writeFileSync(file, `export const APP_VERSION: string = ${JSON.stringify(version)};\nexport const CLI_VERSION: string = ${JSON.stringify(cli)};\n`);
  console.error(`The client is version ${version}, and installs pikibun ${cli} into its own folder (${path.relative(process.cwd(), file)}).`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
