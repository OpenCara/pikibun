#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { hostFile, hostOf } from "./binary.mjs";

const usage = `Usage: node packages/tui/scripts/start.mjs --packages <dir> [--host <platform>-<arch>] [--seconds 60]

Starts the terminal app that packages/tui/scripts/build.mjs wrote into <dir>, with this computer's host, on a terminal
kept in memory, and waits until the app has made its device's key under its data folder: which it does only where the
host carries the mesh's module and the app's bundle was built to load it.
`;

const { values } = parseArgs({ options: { packages: { type: "string" }, host: { type: "string", default: `${process.platform}-${process.arch}` }, seconds: { type: "string", default: "60" }, help: { type: "boolean" } } });
if (values.help || !values.packages) {
  process.stdout.write(usage);
  process.exit(values.help ? 0 : 1);
}

const packages = path.resolve(values.packages);
const host = path.join(packages, "hosts", values.host, "bin", hostFile(values.host));
const bundle = path.join(packages, "tui", "app", "bundle.js");
for (const needed of [host, bundle]) if (!existsSync(needed)) throw new Error(`${needed} isn't there: is ${packages} what packages/tui/scripts/build.mjs wrote, with the host for ${values.host}?`);
if (hostOf(host) !== values.host) throw new Error(`${host} is built for ${hostOf(host) ?? "a computer this doesn't know"}, not for ${values.host}`);

const data = mkdtempSync(path.join(tmpdir(), "pikibun-tui-start-"));
const log = path.join(data, "tui.log");
const key = path.join(data, "mesh", "keep", "device.json");
const child = spawn(host, ["--bundle", bundle, "--headless", "--data-dir", data, "--log-file", log], { stdio: ["ignore", "inherit", "inherit"] });
let ended = null;
child.on("error", error => { ended = error.message; });
child.on("exit", (code, signal) => { ended ??= `ended with ${signal ?? code}`; });

const until = Date.now() + Number(values.seconds) * 1000;
while (!existsSync(key) && ended === null && Date.now() < until) await new Promise(done => setTimeout(done, 250));
const made = existsSync(key);
const early = ended;
child.kill();
await new Promise(done => { if (child.exitCode !== null || child.signalCode !== null) done(); else child.once("exit", done); setTimeout(done, 5000).unref(); });
const said = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").slice(-20).join("\n") : "";
rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
if (!made) {
  console.error(`The terminal app for ${values.host} ${early ? `${early} before it` : `ran ${values.seconds} seconds and never`} made its device's key: its host or its bundle carries no way onto the mesh.${said ? `\n${said}` : ""}`);
  process.exit(1);
}
console.error(`The terminal app for ${values.host} started on a terminal kept in memory and made its device's key.`);
