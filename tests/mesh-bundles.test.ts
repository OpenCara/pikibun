import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostBundles, readBundleDirectory } from "../apps/runner/src/mesh/bundles.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { RunnerRuntime } from "../apps/runner/src/mesh/runtime.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { parseWorkspaceExtensionsAnswer } from "../packages/shared/src/host-extensions.js";
import { decodeMeshCode, parseMeshRequest, type MeshModel } from "../packages/shared/src/mesh.js";
import { bundledSkills, bundleDigest, bundleLimits, BundleRefused, bundleText, parseBundle, skillHeader } from "../packages/shared/src/mesh-bundles.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import type { Json } from "../packages/shared/src/log-rules.js";
import { bundleOfferName, bundleOfferValue, namesBundle, offeredBundle, workspaceBundles, type OfferedBundle } from "../packages/shared/src/mesh-offers.js";
import type { SessionView, WorkspaceRole } from "../packages/shared/src/types.js";
import type { WorkspaceLogState, WorkspaceOffer } from "../packages/shared/src/workspace-log.js";
import { bash, git } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 120_000 };
const sessions = { timeout: 180_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };

setTimeout(() => { process.stderr.write("tests/mesh-bundles.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-bundles.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-bundles-")));
  if (process.platform !== "win32") await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, serves = false): Promise<Host> {
  const directory = await temporary(t);
  const mesh = await HostMesh.start(directory, {
    ...loopback, name,
    ...(serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, unsandboxed: true },
      }, authority),
    } : {}),
  });
  t.after(() => mesh.close());
  return Object.assign(mesh, { directory });
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 400): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function joins(owner: Host, workspace: string, member: Host, role: "admin" | "collaborator" | "member" | "viewer"): Promise<void> {
  const code = decodeMeshCode(await owner.logs.inviteCode(workspace, role));
  assert.ok(code?.kind === "join");
  await member.logs.join(code);
  await until(() => owner.logs.members(workspace), members => members.some(item => item.person === member.person && item.devices > 0), `${role} joining`);
}

const refused = (status: number, text?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!text || text.test(error.message));
const identity = (seed: string) => Buffer.alloc(32, seed).toString("base64url");
const texts = (view: SessionView): string => view.entries.map(entry => entry.text).join("\n");

interface App extends MeshDoor { client: MeshClient }

async function app(t: TestContext, name: string): Promise<App> {
  const storage = memoryStorage();
  const client = await MeshClient.open({ transport: irohTransport(), storage, name, relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  return { client, ...createMeshDoor({ client, keep: storage.keep, askMs: 3_000 }) };
}

const declined = (status: number, code: string, said?: RegExp) => (error: unknown) => error instanceof ApiError && error.status === status && error.code === code && (!said || said.test(error.message));

const GREET = "---\nname: greet\ndescription: Greets whoever is named, in the team's own words.\n---\n\nSay hello to them by name, then ask what they are working on.\n";
const REVIEW = "---\nname: review\ndescription: >\n  Reviews a change the way\n  this team does.\ndisable-model-invocation: true\n---\n\nRead the diff first.\n";

function state(roles: Record<string, WorkspaceRole>, offers: WorkspaceOffer[]): WorkspaceLogState {
  const founder = Object.keys(roles)[0]!;
  return { log: identity("w"), rules: 1, name: "Team", founder, owners: [founder], roles, unconfirmed: {}, grants: {}, settings: {}, offers, successors: [], heads: [], waiting: [], refused: [] };
}

test("a skill's files are one text with one digest, whatever order they were given in, and nothing else is one", async () => {
  const files = [{ path: "notes/tone.md", text: "Warm, and short." }, { path: "SKILL.md", text: GREET }];
  const text = bundleText(files);
  assert.equal(text, bundleText([...files].reverse()), "the files are sorted by path");
  assert.equal(await bundleDigest(text), await bundleDigest(bundleText([...files].reverse())));
  assert.match(await bundleDigest(text), /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(parseBundle(text)?.files.map(file => file.path), ["SKILL.md", "notes/tone.md"]);
  assert.deepEqual(parseBundle(JSON.parse(text))?.files.length, 2, "an answer over the mesh carries it as JSON, not as text in JSON");

  for (const path of ["", "/SKILL.md", "../SKILL.md", "a/./b", "a//b", ".hidden/SKILL.md", "a/.git/config", "a\\b", "x".repeat(bundleLimits.path + 1)]) {
    assert.throws(() => bundleText([{ path, text: "x" }]), BundleRefused, path);
  }
  assert.throws(() => bundleText([]), BundleRefused);
  assert.throws(() => bundleText([{ path: "a", text: "x" }, { path: "a", text: "y" }]), /twice/);
  assert.throws(() => bundleText([{ path: "a", text: "a\0b" }]), /isn't text/);
  assert.throws(() => bundleText([{ path: "a", text: "x".repeat(bundleLimits.fileBytes + 1) }]), /larger than/);
  assert.throws(() => bundleText(Array.from({ length: 4 }, (_, index) => ({ path: `f${index}`, text: "x".repeat(bundleLimits.fileBytes) }))), /together/);
  assert.throws(() => bundleText(Array.from({ length: bundleLimits.files + 1 }, (_, index) => ({ path: `f${index}`, text: "x" }))), /more than/);
  for (const invalid of ["not JSON", "{}", JSON.stringify({ format: "pikibun-bundle-2", files: [] }), JSON.stringify({ format: "pikibun-bundle-1", files: [{ path: "a", text: "x", mode: 1 }] }),
    JSON.stringify({ format: "pikibun-bundle-1", files: [{ path: "../a", text: "x" }] }), JSON.stringify({ format: "pikibun-bundle-1", files: [], more: 1 })]) {
    assert.equal(parseBundle(invalid), undefined, invalid);
  }
});

test("a skill says its name and what it is for at its top, and a plugin is the skills in its skills folder", () => {
  assert.deepEqual(skillHeader(GREET), { name: "greet", description: "Greets whoever is named, in the team's own words.", hidden: false });
  assert.deepEqual(skillHeader(REVIEW), { name: "review", description: "Reviews a change the way this team does.", hidden: true }, "a folded description is one line");
  assert.deepEqual(skillHeader("---\nname: \"quoted name\"\ndescription: 'It''s quoted'\n---\n"), { description: "It's quoted", hidden: false }, "a name with a space isn't one");
  assert.deepEqual(skillHeader("No header at all"), { hidden: false });
  assert.deepEqual(skillHeader("---\nname: open\n"), { hidden: false }, "a header that never closes isn't one");

  const one = parseBundle(bundleText([{ path: "SKILL.md", text: GREET }, { path: "notes/tone.md", text: "Warm." }]))!;
  assert.deepEqual(bundledSkills("skill", one, "folder"), [{ name: "greet", description: "Greets whoever is named, in the team's own words.", disableModelInvocation: false, file: "SKILL.md", files: one.files }]);
  const unnamed = parseBundle(bundleText([{ path: "SKILL.md", text: "---\ndescription: Does a thing.\n---\n" }]))!;
  assert.equal(bundledSkills("skill", unnamed, "folder")[0]?.name, "folder", "a skill that names itself nothing is named as its folder is");
  assert.deepEqual(bundledSkills("skill", parseBundle(bundleText([{ path: "README.md", text: "no skill" }]))!, "folder"), []);
  assert.deepEqual(bundledSkills("skill", parseBundle(bundleText([{ path: "SKILL.md", text: "---\nname: bare\n---\n" }]))!, "folder"), [], "a skill with no description is none");

  const plugin = parseBundle(bundleText([
    { path: "skills/greet/SKILL.md", text: GREET }, { path: "skills/greet/notes/tone.md", text: "Warm." }, { path: "skills/review/SKILL.md", text: REVIEW },
    { path: "skills/empty/README.md", text: "nothing" }, { path: "README.md", text: "The team's skills." },
  ]))!;
  const found = bundledSkills("plugin", plugin, "team");
  assert.deepEqual(found.map(skill => [skill.name, skill.disableModelInvocation, skill.files.map(file => file.path)]),
    [["greet", false, ["SKILL.md", "notes/tone.md"]], ["review", true, ["SKILL.md"]]], "each skill's files are named from its own folder");
});

test("a skill or a plugin is offered by its name and the digest of its files, and a workspace has the ones accepted", () => {
  const [ana, bo] = [identity("a"), identity("b")];
  const skill: OfferedBundle = { kind: "skill", name: "greet", description: "Greets.", digest: identity("d"), bytes: 120, skills: [{ name: "greet", description: "Greets." }] };
  const name = bundleOfferName("skill", "greet");
  assert.match(name, /^skill\.greet-[0-9a-f]{8}$/);
  assert.notEqual(name, bundleOfferName("plugin", "greet"));
  assert.equal(bundleOfferName("skill", "Greet"), name, "a name is one whatever its case");
  assert.throws(() => bundleOfferName("skill", "not a name"));
  const value = bundleOfferValue(skill);
  assert.deepEqual(offeredBundle({ name, value }), skill);
  assert.equal(offeredBundle({ name: "skill.other-00000000", value }), undefined, "an offer is named after what it offers");
  const changes: Record<string, Json>[] = [{ digest: "short" }, { bytes: 0 }, { skills: [] }, { kind: "extension" }, { extra: 1 }, { name: "a b" }, { description: "x".repeat(bundleLimits.offered + 1) },
    { skills: [{ name: "greet", description: "Greets." }, { name: "greet", description: "Again." }] }];
  for (const change of changes) assert.equal(offeredBundle({ name, value: { ...value as Record<string, Json>, ...change } }), undefined, JSON.stringify(change));
  assert.equal((bundleOfferValue({ ...skill, description: `long ${"x".repeat(500)}` }) as { description: string }).description.length, bundleLimits.offered, "the log holds a short description, the files the whole one");

  const offer = (id: string, member: string, answer?: WorkspaceOffer["answer"], other: Partial<OfferedBundle> = {}): WorkspaceOffer => {
    const bundle = { ...skill, ...other };
    return { id: identity(id), member, name: bundleOfferName(bundle.kind, bundle.name), value: bundleOfferValue(bundle), ...(answer ? { answer, by: ana } : {}) };
  };
  const gone = identity("g");
  const offers = [offer("1", bo), offer("2", ana, "accepted"), offer("3", bo, "accepted", { digest: identity("e") }), offer("4", ana, "disabled", { name: "quiet" }),
    offer("5", gone, "accepted", { name: "left" }), offer("6", bo, "disallowed", { name: "no", digest: identity("n") }), offer("7", ana, "accepted", { kind: "plugin", name: "team" })];
  const kept = state({ [ana]: "owner", [bo]: "member" }, offers);
  assert.deepEqual(workspaceBundles(kept).map(item => [item.bundle.kind, item.bundle.name, item.offer.id]), [["skill", "greet", identity("2")], ["plugin", "team", identity("7")]],
    "accepted ones, of people who are still members, and one of each name");
  assert.equal(namesBundle(kept, identity("d")), true);
  assert.equal(namesBundle(kept, identity("n")), false, "a disallowed offer's files are given to nobody");
  assert.equal(namesBundle(kept, identity("z")), false);
});

test("a host is asked for a skill's files by a request that names a workspace and a digest, and nothing more", () => {
  const request = { type: "bundle", person: identity("p"), workspace: identity("w"), digest: identity("d") };
  assert.deepEqual(parseMeshRequest(request), request);
  for (const invalid of [{ ...request, digest: "short" }, { ...request, extra: 1 }, { type: "bundle", person: request.person, digest: request.digest }, { ...request, workspace: "w" }]) {
    assert.equal(parseMeshRequest(invalid), null, JSON.stringify(invalid));
  }
  const answer = parseWorkspaceExtensionsAnswer({ extensions: [], automaticTools: false, skills: [
    { source: "workspace:workspace", skills: [{ name: "greet", description: "Greets.", disableModelInvocation: false, file: "SKILL.md", files: [{ path: "SKILL.md", text: GREET }] }, { name: 7 }] },
    { source: "../escape", skills: [] },
  ] });
  assert.deepEqual(answer.skills?.map(item => [item.source, item.skills.map(skill => skill.name)]), [["workspace:workspace", ["greet"]]], "a runner takes the skills it can read and drops the rest");
});

test("a host keeps a skill's files by their digest, and reads a folder as one", bounded, async t => {
  const directory = await temporary(t);
  const kept = new HostBundles(directory);
  const files = [{ path: "SKILL.md", text: GREET }];
  const put = await kept.put(files);
  assert.ok(put);
  assert.equal(put.digest, await bundleDigest(bundleText(files)));
  assert.deepEqual((await kept.get(put.digest))?.files, files);
  assert.equal(await kept.put(files, identity("x")), undefined, "files that aren't the ones named are not kept");
  assert.deepEqual(await readdir(join(directory, "bundles")), [`${put.digest}.json`]);
  assert.equal(await kept.get(identity("x")), undefined);
  await writeFile(join(directory, "bundles", `${identity("y")}.json`), bundleText(files));
  assert.equal(await kept.get(identity("y")), undefined, "a file that isn't what its name says is no bundle");

  const folder = join(directory, "greet");
  await mkdir(join(folder, "notes"), { recursive: true });
  await mkdir(join(folder, ".git"), { recursive: true });
  await mkdir(join(folder, "node_modules", "x"), { recursive: true });
  await writeFile(join(folder, "SKILL.md"), GREET);
  await writeFile(join(folder, "notes", "tone.md"), "Warm.");
  await writeFile(join(folder, ".git", "config"), "secret");
  await writeFile(join(folder, ".env"), "TOKEN=1");
  await writeFile(join(folder, "node_modules", "x", "index.js"), "x");
  await writeFile(join(folder, "logo.bin"), Buffer.from([1, 0, 2]));
  assert.deepEqual(await readBundleDirectory(folder), [{ path: "SKILL.md", text: GREET }, { path: "notes/tone.md", text: "Warm." }], "files that are text, and none that start with a dot");
  await assert.rejects(readBundleDirectory(join(folder, "SKILL.md")), BundleRefused);
  await writeFile(join(folder, "big.md"), "x".repeat(bundleLimits.fileBytes + 1));
  await assert.rejects(readBundleDirectory(folder), /larger than/);
});

test("a member offers a workspace a skill, an owner accepts it, and each host fetches its files from the member's and gives them to its sessions", bounded, async t => {
  const [ana, bo, cy, eve] = await Promise.all([host(t, "Ana's host"), host(t, "Bo's host"), host(t, "Cy's host"), host(t, "Eve's host")]);
  const ws = await ana.logs.foundWorkspace("Team");
  await joins(ana, ws, bo, "member");
  await joins(ana, ws, cy, "member");
  const files = [{ path: "SKILL.md", text: GREET }, { path: "notes/tone.md", text: "Warm, and short." }];

  await assert.rejects(bo.sessions.offerBundle(ws, "skill", "greet", [{ path: "README.md", text: "no skill here" }], true), refused(400, /SKILL\.md/));
  await assert.rejects(bo.sessions.offerBundle(ws, "skill", "greet", [{ path: "../SKILL.md", text: GREET }], true), refused(400));
  await assert.rejects(eve.sessions.offerBundle(ws, "skill", "greet", files, true), refused(404));
  const offered = await bo.sessions.offerBundle(ws, "skill", "folder-name", files, true);
  assert.deepEqual([offered.offered, offered.accepted, offered.bundle?.name, offered.bundle?.skills], [true, false, "greet", [{ name: "greet", description: "Greets whoever is named, in the team's own words." }]],
    "a member's offer waits for an owner or admin, and a skill is named as it names itself");
  const digest = offered.bundle!.digest;

  const offer = await until(async () => (await ana.logs.store.workspace(ws))?.offers.find(item => offeredBundle(item)?.digest === digest), found => found !== undefined, "the offer reaching the owner's host");
  assert.deepEqual(await ana.sessions.workspace(ws).then(answer => answer.skills), undefined, "an offer nobody accepted gives sessions nothing");
  assert.equal(await ana.sessions.bundles.get(digest), undefined);
  await ana.logs.answerOffer(ws, offer!.id, "accepted");

  const given = await until(() => ana.sessions.workspace(ws), answer => answer.skills !== undefined, "the owner's host fetching the skill's files");
  assert.deepEqual(given.skills, [{ source: "workspace:workspace", skills: [{ name: "greet", description: "Greets whoever is named, in the team's own words.", disableModelInvocation: false, file: "SKILL.md", files }] }]);
  assert.deepEqual((await ana.sessions.bundles.get(digest))?.files, files, "and keeps them, by their digest");

  await until(async () => (await cy.logs.store.workspace(ws))?.offers.find(item => item.id === offer!.id)?.answer, answer => answer === "accepted", "the answer reaching another member's host");
  const third = await until(() => cy.sessions.workspace(ws), answer => answer.skills !== undefined, "a third host fetching the files");
  assert.equal(third.skills?.[0]?.skills[0]?.name, "greet");

  const mine = (await ana.logs.me()).person;
  const ask = (asker: Host, at: Host, workspace: string, named: string, person?: string) => asker.endpoint.ask(at.address(), { type: "bundle", person: person ?? asker.person, workspace, digest: named }, "session");
  assert.deepEqual(parseBundle((await ask(cy, ana, ws, digest)).body)?.files, files, "any member's host that keeps the files gives them, not the offering member's alone");
  await assert.rejects(ask(eve, ana, ws, digest), refused(403), "a device of nobody the host knows is given nothing");
  await assert.rejects(ask(eve, ana, ws, digest, mine), refused(403), "nor is one that says it is someone else's");
  await assert.rejects(ask(cy, ana, ws, identity("z")), refused(404, /No offer/), "nor are files no offer names");
  const other = await ana.logs.foundWorkspace("Another");
  await joins(ana, other, eve, "member");
  await assert.rejects(ask(eve, ana, ws, digest), refused(404, /no such workspace/), "nobody outside the workspace is given a skill's files");
  await assert.rejects(ask(eve, ana, other, digest), refused(404, /No offer/), "and a member of another workspace is given what that workspace was offered");

  await ana.logs.answerOffer(ws, offer!.id, "disabled");
  assert.equal((await ana.sessions.workspace(ws)).skills, undefined, "a disabled skill is kept and given to no session");
  await ana.logs.answerOffer(ws, offer!.id, "disallowed");
  await until(async () => (await cy.logs.store.workspace(ws))?.offers.find(item => item.id === offer!.id)?.answer, answer => answer === "disallowed", "the refusal reaching another host");
  await assert.rejects(ask(ana, cy, ws, digest), refused(404, /No offer/), "and a disallowed one is given to no host");
});

test("pikibun mesh offers a folder as a skill or a plugin, lists them and takes one back", bounded, async t => {
  const directory = await temporary(t);
  const said: string[] = [];
  const mesh = (...args: string[]) => meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { said.push(text); });
  const last = () => said.splice(0).join("");
  await mesh("create", "Team");
  last();
  const plugin = join(directory, "team-skills");
  await mkdir(join(plugin, "skills", "greet"), { recursive: true });
  await mkdir(join(plugin, "skills", "review"), { recursive: true });
  await writeFile(join(plugin, "skills", "greet", "SKILL.md"), GREET);
  await writeFile(join(plugin, "skills", "review", "SKILL.md"), REVIEW);
  await mesh("skills", "Team");
  assert.match(last(), /no skill and no plugin/);
  await mesh("skill", "Team", join(plugin, "skills", "greet"));
  assert.match(last(), /now have the skill greet/, "an owner's own offer is accepted with it");
  await mesh("plugin", "Team", plugin, "--name", "team");
  assert.match(last(), /now have the plugin team/);
  await assert.rejects(mesh("skill", "Team", plugin), /SKILL\.md/, "a folder that is no skill is refused in words");
  await assert.rejects(mesh("skill", "Team", join(directory, "nowhere")), /isn't a folder/);
  await mesh("skills", "Team");
  const listed = last();
  assert.match(listed, /plugin team, with greet, review\n {2}2 skills: greet, review\n {2}offered by .*, accepted by /);
  assert.match(listed, /skill greet\n {2}Greets whoever is named/);
  await mesh("offers", "Team");
  assert.doesNotMatch(last(), /skill\.|plugin\./, "hosts and credentials are listed apart from skills");
  await mesh("disable", "Team", "team");
  assert.match(last(), /Disabled the plugin team/);
  await mesh("skill", "Team", "greet", "--withdraw");
  assert.match(last(), /Withdrew that skill/);
  await mesh("skills", "Team");
  const after = last();
  assert.doesNotMatch(after, /skill greet/);
  assert.match(after, /plugin team.*\n.*\n.*disabled by/);
});

test("a session has its workspace's skills as files in its worktree, a plugin's under the plugin's name", sessions, async t => {
  const ana = await host(t, "Ana's host", true);
  const ws = await ana.logs.foundWorkspace("Team");
  await ana.sessions.offerBundle(ws, "skill", "greet", [{ path: "SKILL.md", text: GREET }, { path: "notes/tone.md", text: "Warm, and short." }], true);
  await ana.sessions.offerBundle(ws, "plugin", "team", [{ path: "skills/review/SKILL.md", text: REVIEW }], true);
  const started = await ana.sessions.authority().workspace(ws);
  assert.deepEqual(started.skills?.map(item => item.source), ["plugin:team", "workspace:workspace"]);

  const bo = await host(t, "Bo's host");
  await joins(ana, ws, bo, "collaborator");
  await ana.sessions.share(ws, true);
  const id = `s${randomBytes(16).toString("hex")}`;
  await bo.sessions.startAt(ana.address(), { workspace: ws, session: id, title: "Use the skills", model: faux });
  const shown = async (content: string, shows: RegExp) => {
    assert.equal((await bo.sessions.actAt(ana.address(), id, "submit", { content, requestId: randomBytes(8).toString("hex") })).status, 200);
    return until(async () => ((await bo.sessions.actAt(ana.address(), id, "view", {})).body as { view: SessionView }).view, view => !view.busy && shows.test(texts(view)), `the session showing ${shows}`);
  };
  await shown("TEST_READ .pikibun/skills/workspace/greet/notes/tone.md", /Warm, and short\./);
  await shown("TEST_READ .pikibun/skills/team/review/SKILL.md", /Read the diff first\./);
});

test("the app offers a workspace a skill through one of its person's hosts, lists what was offered and takes it back", bounded, async t => {
  const [mine, theirs] = await Promise.all([host(t, "Ana's host"), host(t, "Bo's host")]);
  const [ana, bo] = await Promise.all([app(t, "Ana's phone"), app(t, "Bo's phone")]);
  await ana.client.enrol(await mine.logs.enrolCode());
  await bo.client.enrol(await theirs.logs.enrolCode());
  await until(async () => { await ana.client.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 1 && Boolean(hosts[0]!.address), "the app knowing where its person's host is reached");
  await until(async () => { await bo.client.sync(); return bo.client.ownHosts(); }, hosts => hosts.length === 1 && Boolean(hosts[0]!.address), "the other app knowing where its person's host is reached");
  const ws = await mine.logs.foundWorkspace("Team");
  await joins(mine, ws, theirs, "member");
  await until(async () => { await ana.client.sync(); await bo.client.sync(); return Promise.all([ana.client.workspaces(), bo.client.workspaces()]); }, found => found.every(list => list.some(item => item.id === ws)), "both apps keeping the workspace");
  const at = `/api/workspaces/${ws}/skills`;
  const post = <T>(door: App, path: string, body: unknown = {}) => door.api<T>(path, { method: "POST", body });

  assert.deepEqual(await ana.api(at), { skills: [], answers: true });
  await assert.rejects(post(bo, at, { name: "greet" }), declined(400, "invalid_input", /with its files/));
  await assert.rejects(post(bo, at, { kind: "extension", name: "greet", files: [] }), declined(400, "invalid_input"));
  await assert.rejects(post(bo, at, { name: "greet", files: [{ path: "README.md", text: "none" }] }), declined(400, "refused", /SKILL\.md/));
  const offered = await post<{ offered: { accepted: boolean }; skill: { name: string; digest: string }; host: string }>(bo, at, { name: "folder", files: [{ path: "SKILL.md", text: GREET }] });
  assert.deepEqual([offered.offered.accepted, offered.skill.name, offered.host], [false, "greet", theirs.device], "a member's offer waits, and its files are on the member's host");
  assert.ok(await theirs.sessions.bundles.get(offered.skill.digest));

  const seen = await until(async () => { await ana.client.sync(); return ana.api<{ skills: { id: string; kind: string; name: string; state: string; mine: boolean; memberName: string; skills: { name: string }[] }[] }>(at); }, found => found.skills.length === 1, "the owner's app hearing of the offer");
  assert.deepEqual(seen.skills.map(item => [item.kind, item.name, item.state, item.mine, item.skills.map(skill => skill.name)]), [["skill", "greet", "offered", false, ["greet"]]]);
  await ana.api(`/api/workspaces/${ws}/offers/${seen.skills[0]!.id}`, { method: "PUT", body: { answer: "accepted" } });
  assert.equal((await ana.api<{ skills: { state: string }[] }>(at)).skills[0]!.state, "accepted");
  const others = await ana.api<{ offers: { name: string }[] }>(`/api/workspaces/${ws}/offers`);
  assert.ok(others.offers.every(offer => !offer.name.startsWith("skill.")), "skills are listed apart from hosts and credentials");

  await assert.rejects(bo.api(`${at}/${"x".repeat(43)}`, { method: "DELETE" }), declined(404, "not_found"));
  await until(async () => { await bo.client.sync(); return bo.api<{ skills: { state: string }[] }>(at); }, found => found.skills[0]?.state === "accepted", "the member's app hearing of the answer");
  assert.deepEqual(await bo.api(`${at}/${seen.skills[0]!.id}`, { method: "DELETE" }), { ok: true });
  assert.deepEqual((await bo.api<{ skills: unknown[] }>(at)).skills, [], "whoever offered a skill takes it back");
});
