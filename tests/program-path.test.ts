import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { copyFile, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostProgram, programOnPath, windowsPowerShell, windowsSystemProgram } from "../apps/runner/src/program-path.js";
import { MissingCommandError, runCli } from "../apps/runner/src/extensions/piki/command.js";
import { powershell, run } from "../apps/runner/src/mesh/sealed.js";

const windows = process.platform === "win32";

async function folderWithProgram(t: TestContext, name: string): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "program-path-")));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  await copyFile(process.execPath, join(directory, name));
  return directory;
}

async function inside<T>(directory: string, work: () => Promise<T>): Promise<T> {
  const before = process.cwd();
  process.chdir(directory);
  try { return await work(); } finally { process.chdir(before); }
}

test("a program is found in PATH's absolute folders only, never in the current directory or a relative entry", () => {
  const present = new Set(["/opt/tools/bin/tailscale", "C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Tools\\az.cmd", "\\\\server\\share\\bin\\gh.exe"]);
  const exists = (path: string) => present.has(path);
  assert.equal(programOnPath("tailscale", { platform: "linux", env: { PATH: ".::bin:/opt/tools/bin" }, exists }), "/opt/tools/bin/tailscale");
  assert.equal(programOnPath("tailscale", { platform: "linux", env: { PATH: ".:bin:" }, exists: () => true }), undefined, "an empty, a dot or a relative entry is the current directory");
  assert.equal(programOnPath("git", { platform: "win32", env: { Path: ".;cmd;\\cmd;C:cmd;\"C:\\Program Files\\Git\\cmd\"" }, exists }), "C:\\Program Files\\Git\\cmd\\git.exe");
  assert.equal(programOnPath("git", { platform: "win32", env: { PATH: ".;Git\\cmd;\\Program Files\\Git\\cmd;C:Git" }, exists: () => true }), undefined);
  assert.equal(programOnPath("az.cmd", { platform: "win32", env: { PATH: "C:\\Tools" }, exists }), "C:\\Tools\\az.cmd", "a name with its extension is taken as it is");
  assert.equal(programOnPath("gh", { platform: "win32", env: { PATH: "\\\\server\\share\\bin" }, exists }), "\\\\server\\share\\bin\\gh.exe");
  for (const name of ["", "./tailscale", "bin/tailscale", "..\\git", "C:\\Windows\\git.exe", "/usr/bin/git"]) {
    assert.equal(programOnPath(name, { platform: "linux", env: { PATH: "/usr/bin" }, exists: () => true }), undefined, name);
  }
  assert.equal(hostProgram("secret-tool", { platform: "linux", env: { PATH: "." }, exists: () => true }), "/usr/bin/secret-tool", "a program PATH doesn't hold is looked for in the system's own folder");
  assert.equal(hostProgram("nvidia-smi", { platform: "win32", env: { PATH: ".", SystemRoot: "D:\\Win" }, exists: () => false }), "D:\\Win\\System32\\nvidia-smi.exe");
  assert.equal(hostProgram("/usr/lib/wsl/lib/nvidia-smi", { platform: "linux", env: {}, exists: () => false }), "/usr/lib/wsl/lib/nvidia-smi");
  assert.equal(windowsPowerShell({ SystemRoot: "C:\\WINDOWS" }), "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.equal(windowsSystemProgram("taskkill.exe", { SystemRoot: "Windows" }), "C:\\Windows\\System32\\taskkill.exe", "a relative SystemRoot isn't taken");
});

test("on Windows, the keychain's PowerShell is System32's, not one in the folder the host started in", { skip: windows ? false : "Windows looks in the current directory first" }, async t => {
  const folder = await folderWithProgram(t, "powershell.exe");
  await copyFile(process.execPath, join(folder, "pikibun-probe.exe"));
  const program = await inside(folder, async () => powershell());
  assert.equal(program, windowsPowerShell());
  const done = await inside(folder, () => run(program!, ["-NoProfile", "-NonInteractive", "-Command", "Write-Output real"]));
  assert.equal(done.stdout.trim(), "real", `the PowerShell that ran is Windows' own: ${done.stderr.slice(0, 200)}`);
  const probe = await inside(folder, () => run("pikibun-probe", ["-e", "process.stdout.write('ran')"]));
  assert.notEqual(probe.stdout, "ran", "a bare name isn't run from the current directory");
  assert.equal(probe.code, -1);
});

test("a CLI tool runs from PATH, never from the session's directory it runs in", async t => {
  const folder = await folderWithProgram(t, windows ? "pikibun-probe.exe" : "pikibun-probe");
  const spec = { command: "pikibun-probe", passEnv: () => false, setEnv: {} };
  await assert.rejects(runCli(spec, ["-e", "process.stdout.write('ran')"], { cwd: folder, signal: new AbortController().signal, timeoutSeconds: 30 }),
    (error: unknown) => error instanceof MissingCommandError);
  const found = await runCli(spec, ["-e", "process.stdout.write('ran')"], {
    cwd: folder, signal: new AbortController().signal, timeoutSeconds: 30, env: { ...process.env as Record<string, string>, PATH: folder },
  });
  assert.equal(found.output, "ran", "one in a folder PATH names runs");
});
