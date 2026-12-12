import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const repo = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const script = repo("scripts/deploy-relay.sh");
const TOKEN = "0123456789abcdef0123456789abcdef";
const skip = process.platform === "win32";

const fakeRelay = (version: string) => `#!/bin/sh\necho "iroh-relay ${version}"\n`;

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "pikibun-deploy-relay-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "root");
  const bin = join(dir, "bin");
  const log = join(dir, "calls.log");
  await mkdir(root);
  await mkdir(bin);
  const stub = (name: string, body: string) => writeFile(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}`, { mode: 0o755 });
  await stub("systemctl", `if [ "$1" = is-active ]; then [ -f "${dir}/active" ]; exit $?; fi\nif [ "$1" = restart ]; then if [ -f "${dir}/restart-fails" ] && grep -q shared_token "${root}/etc/iroh-relay/relay.toml"; then exit 1; fi; touch "${dir}/active"; fi\nexit 0\n`);
  await stub("curl", `if [ -f "${dir}/broken" ] && grep -q 'contact = "broken@example.com"' "${root}/etc/iroh-relay/relay.toml"; then exit 7; fi\nexit 0\n`);
  await stub("journalctl", "exit 0\n");
  await stub("useradd", "exit 0\n");
  await stub("id", "exit 0\n");
  async function stage(version = "1.6.0", token?: string) {
    const s = await mkdtemp(join(dir, "stage-"));
    await copyFile(repo("deploy/relay/relay.toml"), join(s, "relay.toml"));
    await copyFile(repo("deploy/relay/iroh-relay.service"), join(s, "iroh-relay.service"));
    await writeFile(join(s, "iroh-relay"), fakeRelay(version), { mode: 0o755 });
    if (token !== undefined) await writeFile(join(s, "token"), token, { mode: 0o600 });
    return s;
  }
  const run = async (access: string, options: { version?: string; token?: string; contact?: string; want?: string } = {}) => {
    const s = await stage(options.version, options.token);
    return spawnSync("bash", [script, s, options.want ?? "1.6.0", access, options.contact ?? "ops@example.com"], {
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, RELAY_ROOT: root, RELAY_HEALTH_TIMEOUT: "1" }, encoding: "utf8", timeout: 20_000,
    });
  };
  const calls = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean);
  const read = (path: string) => readFile(join(root, path), "utf8");
  return { dir, root, run, calls, read, clearCalls: () => rm(log, { force: true }) };
}

test("a first deploy open to everyone installs the binary, the configuration, an env without a token and the unit, and restarts the relay", { skip }, async t => {
  const f = await fixture(t);
  const result = await f.run("everyone");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const toml = await f.read("etc/iroh-relay/relay.toml");
  assert.match(toml, /^access = "everyone"$/m);
  assert.doesNotMatch(toml, /shared_token/);
  assert.match(toml, /^contact = "ops@example.com"$/m);
  assert.doesNotMatch(await f.read("etc/iroh-relay/env"), /TOKEN/);
  assert.equal((await stat(join(f.root, "etc/iroh-relay/env"))).mode & 0o777, 0o600);
  assert.equal(await f.read("etc/systemd/system/iroh-relay.service"), await readFile(repo("deploy/relay/iroh-relay.service"), "utf8"));
  assert.equal(await f.read("usr/local/bin/iroh-relay"), fakeRelay("1.6.0"));
  assert.ok((await f.calls()).includes("systemctl restart iroh-relay"));
});

test("deploying the same again restarts nothing", { skip }, async t => {
  const f = await fixture(t);
  assert.equal((await f.run("everyone")).status, 0);
  await f.clearCalls();
  const result = await f.run("everyone");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /nothing to do/);
  assert.ok(!(await f.calls()).some(call => call.startsWith("systemctl restart")));
});

test("turning the token on keeps relay.toml's shared_token and gives the relay the token in its env, readable by root alone", { skip }, async t => {
  const f = await fixture(t);
  assert.equal((await f.run("everyone")).status, 0);
  await f.clearCalls();
  const result = await f.run("token", { token: TOKEN });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /relay\.toml/);
  assert.match(await f.read("etc/iroh-relay/relay.toml"), /^access\.shared_token = \[\]$/m);
  assert.equal(await f.read("etc/iroh-relay/env"), `IROH_RELAY_ACCESS_TOKEN=${TOKEN}\n`);
  assert.equal((await stat(join(f.root, "etc/iroh-relay/env"))).mode & 0o777, 0o600);
  assert.ok((await f.calls()).includes("systemctl restart iroh-relay"));
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(TOKEN), "the token is never printed");
});

test("a bad token, access, contact or binary is refused before anything is installed", { skip }, async t => {
  const f = await fixture(t);
  for (const [result, message] of [
    [await f.run("token"), /no token was sent/],
    [await f.run("token", { token: "short" }), /16 to 200/],
    [await f.run("token", { token: `${TOKEN} x` }), /16 to 200/],
    [await f.run("members"), /everyone or token/],
    [await f.run("everyone", { contact: "a|b@example.com" }), /not an email address/],
    [await f.run("everyone", { version: "1.5.0" }), /says 'iroh-relay 1\.5\.0', not 'iroh-relay 1\.6\.0'/],
    [await f.run("everyone", { want: "latest" }), /not an iroh-relay version/],
  ] as const) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
  await assert.rejects(stat(join(f.root, "etc")), "nothing was installed");
  assert.deepEqual(await f.calls(), []);
});

test("a relay that doesn't answer after the deploy is put back to the previous files", { skip }, async t => {
  const f = await fixture(t);
  assert.equal((await f.run("everyone")).status, 0);
  const before = await f.read("etc/iroh-relay/relay.toml");
  await writeFile(join(f.dir, "broken"), "");
  await f.clearCalls();
  const result = await f.run("everyone", { contact: "broken@example.com" });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /Going back to the previous files/);
  assert.match(result.stderr, /The previous relay answers again/);
  assert.equal(await f.read("etc/iroh-relay/relay.toml"), before);
  assert.equal((await f.calls()).filter(call => call === "systemctl restart iroh-relay").length, 2);
});

test("a restart systemd refuses is put back too, and a file the deploy added where there was none is removed", { skip }, async t => {
  const f = await fixture(t);
  assert.equal((await f.run("everyone")).status, 0);
  const before = await f.read("etc/iroh-relay/relay.toml");
  await rm(join(f.root, "etc/iroh-relay/env"));
  await writeFile(join(f.dir, "restart-fails"), "");
  const result = await f.run("token", { token: TOKEN });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /didn't start or didn't answer/);
  assert.match(result.stderr, /The previous relay answers again/);
  assert.equal(await f.read("etc/iroh-relay/relay.toml"), before);
  await assert.rejects(stat(join(f.root, "etc/iroh-relay/env")), "the env the deploy wrote is gone again");
});
