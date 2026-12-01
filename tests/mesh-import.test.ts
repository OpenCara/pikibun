import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { meshLogStore } from "../apps/runner/src/mesh/host.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { importedSettings } from "../packages/shared/src/mesh-import.js";
import { workspaceExtensions } from "../packages/shared/src/mesh-offers.js";
import { workspaceNetwork, workspaceRepositories } from "../packages/shared/src/mesh-workspace.js";
import { parseNetworkPolicy } from "../packages/shared/src/network.js";
import { parseWorkspaceExport, WORKSPACE_EXPORT_FORMAT } from "../packages/shared/src/workspace-export.js";

const fixtures = fileURLToPath(new URL("./fixtures/mesh-export/", import.meta.url));
const origin = "https://pikibun.example.com";

function temporary(t: TestContext, name: string): string {
  const directory = mkdtempSync(join(tmpdir(), `pikibun-${name}-`));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("the files the last Pikibun server release wrote for the mesh are ones it reads", () => {
  const names = readdirSync(fixtures).sort();
  assert.deepEqual(names, ["workspace-other.json", "workspace-private-ada.json", "workspace-team.json"]);
  for (const name of names) {
    const text = readFileSync(join(fixtures, name), "utf8");
    const document = parseWorkspaceExport(JSON.parse(text));
    assert.equal(document.format, WORKSPACE_EXPORT_FORMAT);
    assert.equal(document.server, origin);
    assert.equal(document.members[0]!.role, "owner", "its owner comes first");
    assert.ok(!/SECRET-|ghp_|ciphertext/.test(text), "and it holds nothing secret");
  }
});

test("pikibun mesh import founds a workspace from a file a Pikibun server wrote, lists whom to invite, and carries the settings the mesh has a place for", async t => {
  const state = join(temporary(t, "mesh-import"), "state");
  mkdirSync(state, { mode: 0o700 });
  const written = readFileSync(join(fixtures, "workspace-team.json"), "utf8");
  const team = parseWorkspaceExport(JSON.parse(written));
  let output = "";
  await meshMain(["import", join(fixtures, "workspace-team.json"), "--state-dir", state], text => { output += text; });
  assert.ok(output.startsWith(`Founded workspace ${team.workspace.name} from ${origin}, with you as its first owner.\n`), output);
  assert.match(output, /\nIts 4 other members join by a code each, with the role they had/);
  const listed = output.split("\n").filter(line => /^ {2}(admin|collaborator|member|viewer) /.test(line));
  assert.deepEqual(listed, team.members.slice(1).map(member => `  ${member.role.padEnd(12)} ${member.name}${member.login ? ` (${member.login})` : ""}`));
  const kept = readdirSync(join(state, "mesh", "imports"));
  assert.equal(kept.length, 1);
  assert.equal(readFileSync(join(state, "mesh", "imports", kept[0]!), "utf8"), written, "the file is kept beside the host's logs, with what the import left");

  const taken = importedSettings(team.settings);
  assert.match(output, new RegExp(`\\nCarried into its log: ${taken.carried.join(", ")}\\.\\nNot carried, and kept beside this host's logs as the file had them: ${taken.left.join(", ")}\\.\\n`));
  for (const section of ["network", "repositories", "extensions"]) assert.ok(taken.carried.includes(section), `${section} is carried: ${taken.carried.join(", ")}`);
  for (const section of ["connections", "push-identities", "mcp-servers", "schedules", "memory", "database"]) assert.ok(taken.left.includes(section), `${section} is named as left: ${taken.left.join(", ")}`);
  const founded = (await meshLogStore(state).workspace(kept[0]!.replace(/\.json$/, "")))!;
  assert.deepEqual(workspaceNetwork(founded.settings), parseNetworkPolicy(team.settings.network), "its network policy is the one it had");
  assert.deepEqual(workspaceRepositories(founded.settings).map(item => [item.provider, item.host, item.fullName, item.ref, item.lfs === true]).sort(),
    (team.settings.repositories as { provider: string; host: string; fullName: string; ref: string; lfs: boolean }[]).map(item => [item.provider, item.host, item.fullName, item.ref || undefined, item.lfs]).sort(), "its repositories are the ones it had");
  assert.deepEqual(workspaceExtensions(founded).map(item => [item.source, item.enabled, item.settings]).sort(),
    (team.settings.extensions as { source: string; enabled: boolean; settings: unknown }[]).map(item => [item.source, item.enabled, item.settings]).sort(), "and its extensions, on or off as they were");
});

test("what is left of the Pikibun server exports nothing, and says which release did", () => {
  const main = fileURLToPath(new URL("../apps/server/src/main.ts", import.meta.url));
  for (const flag of ["--mesh-export", "--dump-workspace=team", "--import-dump"]) {
    const run = spawnSync(process.execPath, ["--import", "tsx", main, flag, "out"], { encoding: "utf8", env: { ...process.env, APP_ORIGIN: origin, DATABASE_URL: "sqlite::memory:" }, timeout: 120_000 });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, new RegExp(`^pikibun: ${flag.split("=")[0]} went with the Pikibun server's workspaces and sessions[^]*The last release that has them writes a workspace's export for "pikibun mesh import"`));
  }
});
