import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { HostLibrary, libraryLimits, parseLibrary } from "../apps/runner/src/mesh/library.js";
import { LOOSE_SOURCE, pluginSource } from "../apps/runner/src/mesh/personal-library.js";
import { RunnerError } from "../apps/runner/src/protocol.js";
import { decodeMeshCode } from "../packages/shared/src/mesh.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { mkdir, writeFile } from "node:fs/promises";
import type { OfferedBundle } from "../packages/shared/src/mesh-offers.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 120_000 };
const DIGEST = "A".repeat(43);

setTimeout(() => { process.stderr.write("tests/mesh-library.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-library.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-library-")));
  if (process.platform !== "win32") await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, options: { directory?: string; background?: boolean } = {}): Promise<Host> {
  const directory = options.directory ?? await temporary(t);
  const mesh = await HostMesh.start(directory, { ...loopback, name, ...(options.background === undefined ? {} : { background: options.background }) });
  t.after(() => mesh.close());
  return Object.assign(mesh, { directory });
}

interface App extends MeshDoor { client: MeshClient }

async function app(t: TestContext, name: string): Promise<App> {
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name, relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  return { client, ...createMeshDoor({ client, askMs: 3_000 }) };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, attempts = 400): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const skill = (name: string, body = "Write it down.") => [{ path: "SKILL.md", text: `---\nname: ${name}\ndescription: Keeps ${name}.\n---\n${body}\n` }];
const offered = (name: string, at = 1, kind: "skill" | "plugin" = "skill"): OfferedBundle =>
  ({ kind, name, description: `Keeps ${name}.`, digest: `${String.fromCharCode(65 + at)}${DIGEST.slice(1)}`, bytes: 10, skills: [{ name, description: `Keeps ${name}.` }] });

test("a library keeps one item of a kind and a name, the latest, on a host and through a merge, and a removed one stays removed", async t => {
  const directory = await temporary(t);
  const library = new HostLibrary(join(directory, "mesh"));
  let now = Date.parse("2026-12-13T12:00:00.000Z");
  const clock = () => now;
  const first = await library.add(offered("notes"), clock);
  now += 1000;
  const second = await library.add(offered("Notes", 2), clock);
  assert.deepEqual((await library.list()).map(item => [item.id, item.digest]), [[second.id, second.digest]], "adding one of the same name, in any case, replaces it");
  assert.notEqual(first.id, second.id);
  assert.ok((await library.removed(clock))[first.id], "and what it replaced is remembered as removed");
  await library.add(offered("tools", 3, "plugin"), clock);
  assert.deepEqual((await library.list()).map(item => `${item.kind} ${item.name}`), ["skill Notes", "plugin tools"], "skills first, then plugins, each by name");

  const other = new HostLibrary(join(await temporary(t), "mesh"));
  now += 1000;
  const newer = await other.add(offered("notes", 4), clock);
  const merged = await library.merge(await other.list(), await other.removed(clock), clock);
  assert.deepEqual(merged.added, [newer.id]);
  assert.deepEqual(merged.removed, [second.id], "of two of a name, the one added last is kept");
  assert.deepEqual((await library.list()).map(item => item.digest).sort(), [newer.digest, offered("tools", 3).digest].sort());

  assert.equal(await library.remove(newer.id, clock), true);
  const back = await other.merge(await library.list(), await library.removed(clock), clock);
  assert.deepEqual(back.removed, [newer.id], "a removal goes to the other host");
  assert.equal(back.added.length, 1, "and the plugin it lacked with it");
  assert.deepEqual((await library.merge(await other.list(), await other.removed(clock), clock)).added, [], "the removed skill doesn't come back");
  assert.deepEqual((await library.list()).map(item => item.name).sort(), ["tools"]);
  now += 1000;
  const again = await library.add(offered("notes", 5), clock);
  assert.deepEqual((await other.merge(await library.list(), await library.removed(clock), clock)).added, [again.id], "added again, it has a new ID, so it isn't taken for the one removed");

  assert.equal(parseLibrary([{ ...again, extra: 1 }]), undefined, "a host's library is parsed strictly");
  assert.equal(parseLibrary(Array.from({ length: libraryLimits.items + 1 }, () => again)), undefined);
  assert.deepEqual(parseLibrary(JSON.parse(JSON.stringify(await library.list()))), await library.list());
});

test("a person's library goes between their own hosts, with its files, and only their own sessions are given it", bounded, async t => {
  const [home, laptop, cy] = await Promise.all([host(t, "Ana's host"), host(t, "Ana's laptop"), host(t, "Cy's host")]);
  const code = decodeMeshCode(await home.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  assert.equal(await laptop.logs.enrolWith(code), home.person);
  await until(async () => (await home.logs.me()).state.devices.filter(device => device.address).length, count => count === 2, "each host signing where it is reached");
  const ws = await home.logs.foundWorkspace("Mine");

  assert.equal((await home.sessions.workspace(ws)).ownerSkills, undefined, "a host whose person keeps no library gives none");
  const added = await home.sessions.library.add("skill", "notes", skill("notes"));
  await home.sessions.library.add("plugin", "kit", [...skill("lint").map(file => ({ ...file, path: `skills/lint/${file.path}` })), ...skill("test").map(file => ({ ...file, path: `skills/test/${file.path}` }))]);
  await assert.rejects(home.sessions.library.add("skill", "empty", [{ path: "README.md", text: "Nothing" }]), (error: unknown) => error instanceof RunnerError && error.status === 400);

  const theirs = await until(() => laptop.sessions.library.store.list(), items => items.length === 2, "the library reaching the person's other host");
  assert.deepEqual(theirs.map(item => `${item.kind} ${item.name}`), ["skill notes", "plugin kit"]);
  const answer = await until(() => laptop.sessions.workspace(ws), found => (found.ownerSkills?.length ?? 0) === 2, "the other host fetching the files");
  const loose = answer.ownerSkills!.find(item => item.source === LOOSE_SOURCE)!;
  assert.deepEqual(loose.skills.map(item => [item.name, item.files.find(file => file.path === "SKILL.md")?.text]), [["notes", skill("notes")[0]!.text]]);
  assert.deepEqual(answer.ownerSkills!.find(item => item.source === pluginSource("kit"))!.skills.map(item => item.name), ["lint", "test"]);
  assert.equal((await laptop.sessions.workspace(ws)).skills, undefined, "the library isn't the workspace's: no other member's session gets it");
  assert.equal((await cy.sessions.library.store.list()).length, 0, "and another person's host never has it");

  await laptop.sessions.library.remove(added.id);
  await until(() => home.sessions.library.store.list(), items => !items.some(item => item.name === "notes"), "a removal reaching the first host");
  assert.deepEqual((await home.sessions.workspace(ws)).ownerSkills?.map(item => item.source), [pluginSource("kit")]);
  await home.sessions.library.add("skill", "notes", skill("notes", "Write it down twice."));
  const changed = await until(() => laptop.sessions.workspace(ws), found => found.ownerSkills?.some(item => item.source === LOOSE_SOURCE) === true, "a skill added again reaching the other host");
  assert.match(changed.ownerSkills!.find(item => item.source === LOOSE_SOURCE)!.skills[0]!.files[0]!.text, /twice/);

  assert.deepEqual(await home.sessions.library.perform("library-bundle", { digest: theirs[0]!.digest }, laptop.logs.device).catch((error: RunnerError) => error.status), 404,
    "a host gives files its copy of the library no longer names to nobody");
});

test("pikibun mesh library adds a folder, lists and removes it, and the app adds a pasted SKILL.md, lists and removes it through the door", bounded, async t => {
  const directory = await temporary(t);
  const running = await host(t, "Ana's host", { directory, background: true });
  const said: string[] = [];
  const mesh = (...args: string[]) => meshMain([...args, "--state-dir", directory], text => { said.push(text); }, 1_000);
  const last = () => said.splice(0).join("");
  await mesh("library");
  assert.match(last(), /holds no skill and no plugin/);
  const folder = join(await temporary(t), "notes");
  await mkdir(join(folder, "scripts"), { recursive: true });
  await writeFile(join(folder, "SKILL.md"), skill("notes")[0]!.text);
  await writeFile(join(folder, "scripts", "tidy.sh"), "echo tidy\n");
  await writeFile(join(folder, ".env"), "SECRET=1\n");
  await mesh("library", "add", folder);
  assert.match(last(), /now has the skill notes/);
  const [item] = await running.sessions.library.store.list();
  assert.deepEqual((await running.sessions.bundles.get(item!.digest))?.files.map(file => file.path), ["SKILL.md", "scripts/tidy.sh"], "a dot file stays out");
  await mesh("library");
  assert.match(last(), /skill notes\n  Keeps notes\./);

  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await running.logs.enrolCode());
  await until(async () => { await ana.client.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 1 && Boolean(hosts[0]!.address), "the app knowing where its person's host is reached");
  const listed = await ana.api<{ items: { id: string; name: string }[]; host: string }>("/api/me/library");
  assert.deepEqual([listed.items.map(entry => entry.name), listed.host], [["notes"], "Ana's host"]);
  const pasted = await ana.api<{ item: { id: string; name: string } }>("/api/me/library", { method: "POST", body: { text: skill("review")[0]!.text } });
  assert.equal(pasted.item.name, "review", "a pasted SKILL.md is named by its own header");
  await assert.rejects(ana.api("/api/me/library", { method: "POST", body: { text: "no header" } }), (error: unknown) => error instanceof ApiError && error.status === 400);
  await assert.rejects(ana.api("/api/me/library", { method: "POST", body: { kind: "plugin", files: skill("x") } }), (error: unknown) => error instanceof ApiError && error.status === 400, "a plugin needs a name");
  assert.deepEqual((await ana.api<{ removed: number }>(`/api/me/library/${pasted.item.id}`, { method: "DELETE" })).removed, 1);
  await assert.rejects(ana.api(`/api/me/library/${pasted.item.id}`, { method: "DELETE" }), (error: unknown) => error instanceof ApiError && error.status === 404);

  await mesh("library", "remove", "Notes");
  assert.match(last(), /Took the skill notes out/);
  assert.deepEqual(await running.sessions.library.store.list(), []);
  await assert.rejects(mesh("library", "remove", "notes"), /holds no skill or plugin of that name/);
});
