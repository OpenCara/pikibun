import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseArgs } from "node:util";
import { appHostFolders, appHostsNote, meshArgs } from "../apps/runner/src/mesh-cli.js";

test("a credential kept in the default folder names the hosts the app runs from folders of their own", async t => {
  const home = await mkdtemp(join(tmpdir(), "mesh-cli-app-hosts-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const hosts = join(home, ".local", "share", "pikibun", "hosts");
  const connector = join(home, ".local", "share", "pikibun", "connector");
  assert.deepEqual(await appHostFolders(home), [], "no app hosts, no folders");
  assert.equal(appHostsNote(connector, [], home), "");

  for (const id of ["c072da46", "b1"]) {
    await mkdir(join(hosts, id, "mesh"), { recursive: true });
    await writeFile(join(hosts, id, "mesh", "person.json"), "{}");
  }
  await mkdir(join(hosts, "unused", "mesh"), { recursive: true });
  await mkdir(join(hosts, "Not A Host"), { recursive: true });
  const folders = await appHostFolders(home);
  assert.deepEqual(folders, [join(hosts, "b1"), join(hosts, "c072da46")], "only folders where a host was made someone's");

  const one = appHostsNote(connector, [join(hosts, "c072da46")], home);
  assert.match(one, /^This is the host in ~\/\.local\/share\/pikibun\/connector\. The Pikibun app runs a host of this computer from a folder of its own, which doesn't read this one\./);
  assert.match(one, /run the command again with --state-dir ~\/\.local\/share\/pikibun\/hosts\/c072da46\.\n$/);
  assert.match(appHostsNote(connector, folders, home), /--state-dir ~\/\.local\/share\/pikibun\/hosts\/b1 or --state-dir ~\/\.local\/share\/pikibun\/hosts\/c072da46/);
  assert.equal(appHostsNote(join(hosts, "c072da46"), [join(hosts, "c072da46")], home), "", "kept by the app's own host, nothing to say");
  assert.match(appHostsNote(connector, [join(home, "..hosts", "x")], home), /--state-dir ~\/\.\.hosts\/x\.\n$/, "a folder whose name starts with two dots is still in home");
  assert.ok(appHostsNote(connector, [join(home, "..", "elsewhere")], home).endsWith(`--state-dir ${join(home, "..", "elsewhere")}.\n`), "one outside home is shown whole");
});

test("an ID that starts with a dash or two is an argument of the mesh command, never an option", () => {
  const twice = "--PcTm-1boauPxrpobypdowHbXZj-JU8yCrVn3cTuZU";
  const once = "-PcTm-1boauPxrpobypdowHbXZj-JU8yCrVn3cTuZU0";
  assert.equal(twice.length, 43);
  assert.equal(once.length, 43);
  const parse = (given: string[]) => parseArgs({ args: meshArgs(given), strict: true, allowPositionals: true, options: { "state-dir": { type: "string" }, help: { type: "boolean" } } });
  const parsed = parse(["imported", twice, once, "--state-dir", "/tmp/x", "--help"]);
  assert.deepEqual(parsed.positionals.map(item => item.replace(/^\u0000/, "")), ["imported", twice, once], "both IDs stay positional");
  assert.deepEqual({ ...parsed.values }, { "state-dir": "/tmp/x", help: true }, "the real options are still options");
  assert.throws(() => parse(["imported", "--stat-dir", "/tmp/x"]), (error: unknown) => (error as { code?: string }).code === "ERR_PARSE_ARGS_UNKNOWN_OPTION", "a mistyped option is still refused");
});
