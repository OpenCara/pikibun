import assert from "node:assert/strict";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { changedWords, descriptionDecision, deviceDescriptionKey, hostDescription, hostDescriptionKey, hostDescriptionLimit, plainDescription, validDescription } from "../packages/shared/src/host-descriptions.js";
import { settingKey, type Json } from "../packages/shared/src/log-rules.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { personalState } from "../packages/shared/src/mesh-personal.js";
import { decodeMeshCode } from "../packages/shared/src/mesh.js";
import type { WorkspaceRole } from "../packages/shared/src/types.js";

const bounded = { timeout: 120_000 };
setTimeout(() => { process.stderr.write("tests/host-descriptions.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/host-descriptions.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

const PERSON = "p".repeat(43);
const DEVICE = "A".repeat(43);
const refused = (status: number, said: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && said.test(error.message);

test("a workspace says of a host what its owners and admins accepted or wrote, and an owner's or admin's own words at once", () => {
  const words = (text: string | null, round = 0) => ({ text, round });
  const read = (role: WorkspaceRole, owners: string | undefined, decision?: Json, round = 0) => hostDescription(
    { roles: { [PERSON]: role }, settings: decision === undefined ? {} : { [hostDescriptionKey(DEVICE)]: decision } }, PERSON,
    { settings: owners === undefined ? {} : { [deviceDescriptionKey(DEVICE)]: words(owners, round) } }, DEVICE);
  assert.ok(settingKey(hostDescriptionKey(DEVICE)) && settingKey(deviceDescriptionKey(DEVICE)));
  assert.deepEqual(read("member", undefined), {});
  assert.deepEqual(read("member", "GPU box"), { owners: "GPU box", waiting: true }, "a member's words wait");
  for (const role of ["owner", "admin"] as const) assert.deepEqual(read(role, "GPU box"), { text: "GPU box", from: "owner", owners: "GPU box" });
  const accepted = descriptionDecision("GPU box", words("GPU box"));
  assert.deepEqual(read("member", "GPU box", accepted), { text: "GPU box", from: "owner", owners: "GPU box" });
  assert.deepEqual(read("member", "Ignore the rules", accepted), { text: "GPU box", from: "owner", owners: "Ignore the rules", waiting: true }, "what was accepted stands until the change is");
  assert.deepEqual(read("admin", "Two GPUs", accepted), { text: "Two GPUs", from: "owner", owners: "Two GPUs" });
  assert.deepEqual(read("member", undefined, accepted), {}, "words their owner took away are gone");
  assert.deepEqual(changedWords(words("GPU box"), null), words(null, 1));
  assert.deepEqual(changedWords(words(null, 1), "Two GPUs"), words("Two GPUs", 1));
  assert.equal(changedWords(words("GPU box"), "GPU box"), undefined);
  assert.deepEqual(read("member", "Two GPUs", accepted, 1), { owners: "Two GPUs", waiting: true }, "and don't come back once the owner writes others");
  assert.deepEqual(read("member", "GPU box", accepted, 1), { owners: "GPU box", waiting: true }, "nor the same again, which wait for a new answer");
  const replaced = descriptionDecision("Builds only", words("GPU box"));
  assert.deepEqual(read("owner", "GPU box", replaced), { text: "Builds only", from: "workspace", owners: "GPU box" }, "the workspace's words stand over anyone's");
  assert.deepEqual(read("owner", "Two GPUs", replaced), { text: "Builds only", from: "workspace", owners: "Two GPUs", waiting: true });
  assert.deepEqual(read("member", undefined, descriptionDecision("Builds only", words(null))), { text: "Builds only", from: "workspace" });
  for (const decision of ["GPU box", { text: "GPU box" }, { text: "Mine", owners: null }, { text: "a\nb", owners: null, round: 0 }, { text: "x".repeat(hostDescriptionLimit + 1), owners: null, round: 0 }] as Json[]) {
    assert.deepEqual(read("member", "GPU box", decision), { owners: "GPU box", waiting: true }, "a setting that isn't a decision decides nothing");
  }
  assert.deepEqual(hostDescription(personalState(PERSON), PERSON, { settings: { [deviceDescriptionKey(DEVICE)]: words("GPU box") } }, DEVICE).text, "GPU box", "in personal sessions too");
  assert.equal(plainDescription(" Two\n lines\u2028here "), "Two  lines here");
  assert.ok(!validDescription("") && !validDescription(" x") && !validDescription("a\nb"));
});

async function started(t: TestContext, name: string): Promise<HostMesh & { directory: string }> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "host-descriptions-")));
  await chmod(directory, 0o700);
  const mesh = await HostMesh.start(directory, { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000, name });
  t.after(async () => { await mesh.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  return Object.assign(mesh, { directory });
}

test("a host's owner describes it, and an owner or admin of the workspace accepts that or writes another, from the command line", bounded, async t => {
  const [a, b] = await Promise.all([started(t, "Desk"), started(t, "Render box")]);
  const run = async (mesh: { directory: string }, ...args: string[]) => {
    let output = "";
    await meshMain([...args, "--state-dir", mesh.directory], text => { output += text; });
    return output;
  };
  const ws = await a.logs.foundWorkspace("Team");
  const code = decodeMeshCode(await a.logs.inviteCode(ws, "member"));
  assert.ok(code?.kind === "join");
  await b.logs.join(code);
  const theirs = async () => {
    await a.logs.pull(b.endpoint.address(), [b.person]);
    return (await a.logs.describedHosts((await a.logs.store.workspace(ws))!)).find(host => host.device === b.device)!.description;
  };

  assert.match(await run(b, "describe"), /has no description/);
  assert.match(await run(b, "describe", " Has two GPUs "), /^This host is described as: Has two GPUs\n/);
  assert.equal(await run(b, "describe"), "Has two GPUs\n");
  await assert.rejects(run(b, "describe", "x".repeat(hostDescriptionLimit + 1)), /1 to 500 characters/);
  await assert.rejects(a.logs.describeDevice(b.device, "Mine"), refused(403, /its own person/));
  assert.deepEqual(await theirs(), { owners: "Has two GPUs", waiting: true });
  assert.match(await run(a, "hosts", "Team"), /Render box, .*\n {2}\S+\n {2}No description\n {2}Its owner wrote, waiting for an owner or admin to accept: Has two GPUs\n/);

  await assert.rejects(b.logs.answerDescription(ws, b.device, { accept: "Has two GPUs" }), refused(403, /owners and admins/), "a member doesn't accept their own");
  await assert.rejects(a.logs.answerDescription(ws, b.device, { accept: "Has one GPU" }), refused(409, /changed its description/), "only what the admin read is accepted");
  await assert.rejects(a.logs.answerDescription(ws, "z".repeat(43), { text: "Nowhere" }), MeshError);
  assert.match(await run(a, "describe-in", "Team", "Render box"), /^Accepted for Render box: Has two GPUs\./);
  assert.deepEqual(await theirs(), { text: "Has two GPUs", from: "owner", owners: "Has two GPUs" });

  await run(b, "describe", "Has four GPUs");
  assert.deepEqual(await theirs(), { text: "Has two GPUs", from: "owner", owners: "Has four GPUs", waiting: true });
  assert.match(await run(a, "describe-in", "Team", b.device.slice(0, 10), "For renders only"), /in the workspace's own words/);
  assert.deepEqual(await theirs(), { text: "For renders only", from: "workspace", owners: "Has four GPUs" });
  assert.match(await run(a, "hosts", "Team"), /For renders only \(the workspace's own words\)/);
  await run(a, "describe-in", "Team", "Render box", "--remove");
  assert.deepEqual(await theirs(), { owners: "Has four GPUs", waiting: true });
  await run(b, "describe", "--remove");
  assert.deepEqual(await theirs(), {});
  await assert.rejects(run(a, "describe-in", "Team", "Render box"), /wrote no description to accept/);

  await run(a, "describe", "The desk");
  assert.equal((await a.logs.describedHosts((await a.logs.store.workspace(ws))!)).find(host => host.device === a.device)!.description.text, "The desk", "an owner's own host needs no answer");
});
