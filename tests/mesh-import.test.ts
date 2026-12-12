import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { meshLogStore } from "../apps/runner/src/mesh/host.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { defaultExtensionIntegrity, defaultWorkspaceExtensions, isPikiExtensionSource } from "../packages/shared/src/host-extensions.js";
import { importedExtensionOffers, importedSettings } from "../packages/shared/src/mesh-import.js";
import { extensionOfferName, workspaceExtensions } from "../packages/shared/src/mesh-offers.js";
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
  const named = team.settings.extensions as { source: string; enabled: boolean; settings: unknown }[];
  const others = named.filter(item => !isPikiExtensionSource(item.source));
  assert.ok(others.length && others.every(item => item.enabled), "the file turns on an extension that isn't Pikibun's own");
  assert.deepEqual(workspaceExtensions(founded).map(item => [item.source, item.enabled, item.settings]).sort(),
    named.map(item => [item.source, isPikiExtensionSource(item.source) && item.enabled, item.settings]).sort(),
    "and its extensions: Pikibun's own on or off as they were, any other turned off, as the file that names it is anyone's to change (finding 130 of #654)");
  assert.match(output, new RegExp(`\\n${others.length} extensions? it had on came turned off, as the file that names (it|them) is anyone's to change: turn on each one you trust \\("pikibun mesh accept ${kept[0]!.slice(0, 8)} NAME"\\)\\.\\n`));
  for (const item of others) assert.ok(output.includes(`\n  ${item.source}\n               ${extensionOfferName(item.source)}\n`), `${item.source} is listed with the name that turns it on`);
});

test("a copied or imported workspace keeps on only Pikibun's own extensions and those a new workspace offers itself: any other its file had on comes turned off (finding 130 of #654)", () => {
  let next = 0;
  const offers = importedExtensionOffers([
    { source: "piki:node", tools: "automatic", settings: {}, enabled: true },
    { source: "npm:pi-web-access@1.2.3", tools: "automatic", settings: {}, enabled: true },
    { source: "git:https://github.com/example/ext@0123456789abcdef0123456789abcdef01234567", tools: "automatic", settings: {}, enabled: true },
    { source: "piki:git", tools: "automatic", settings: {}, enabled: false },
    ...defaultWorkspaceExtensions.filter(source => !isPikiExtensionSource(source)).flatMap(source => [
      { source, tools: "automatic" as const, settings: {}, ...(defaultExtensionIntegrity[source] ? { integrity: defaultExtensionIntegrity[source] } : {}), enabled: true },
      { source, tools: "automatic" as const, settings: {}, integrity: `sha512-${"A".repeat(86)}==`, enabled: true }]),
  ], "founder", () => `offer-${next++}`);
  assert.deepEqual(offers.map(offer => [offer.name, offer.answer, offer.member, offer.by]), [
    [extensionOfferName("piki:node"), "accepted", "founder", "founder"],
    [extensionOfferName("npm:pi-web-access@1.2.3"), "disabled", "founder", "founder"],
    [extensionOfferName("git:https://github.com/example/ext@0123456789abcdef0123456789abcdef01234567"), "disabled", "founder", "founder"],
    [extensionOfferName("piki:git"), "disabled", "founder", "founder"],
    ...defaultWorkspaceExtensions.filter(source => !isPikiExtensionSource(source)).flatMap(source => [
      [extensionOfferName(source), "accepted", "founder", "founder"], [extensionOfferName(source), "disabled", "founder", "founder"]]),
  ], "one a new workspace offers itself, such as the cc-safety-net guard, stays on where the file had it on, at the digest Pikibun gives it or none where it gives none (review of #704)");
  assert.ok(defaultWorkspaceExtensions.some(source => source.startsWith("npm:cc-safety-net@")), "the defaults include a guard that isn't Pikibun's own");
});

test("what is left of the Pikibun server exports nothing, and says which release did", () => {
  const main = fileURLToPath(new URL("../apps/server/src/main.ts", import.meta.url));
  for (const flag of ["--mesh-export", "--dump-workspace=team", "--import-dump"]) {
    const run = spawnSync(process.execPath, ["--import", "tsx", main, flag, "out"], { encoding: "utf8", env: { ...process.env, APP_ORIGIN: origin, DATABASE_URL: "sqlite::memory:" }, timeout: 120_000 });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, new RegExp(`^pikibun: ${flag.split("=")[0]} went with the Pikibun server's workspaces and sessions[^]*The last release that has them writes a workspace's export for "pikibun mesh import"`));
  }
});
