import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { runMeshCommand } from "../apps/runner/src/mesh/control.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { HostTemplates } from "../apps/runner/src/mesh/personal-templates.js";
import { ApiError, type Api } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor, type MeshWorkspace } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { decodeMeshCode } from "../packages/shared/src/mesh.js";
import { askOwn } from "../packages/shared/src/mesh-asks.js";
import { extensionOfferName, workspaceExtensions } from "../packages/shared/src/mesh-offers.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import {
  parseTemplate, parseTemplateMarks, templateLimits, templateName, templateParts, templateSummary, type TemplateSummary, type WorkspaceTemplate,
} from "../packages/shared/src/mesh-templates.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const W = "W".repeat(43);
const P = "P".repeat(43);
const NOON = Date.parse("2026-12-13T12:00:00.000Z");

setTimeout(() => { process.stderr.write("tests/mesh-templates.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-templates.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function directory(t: TestContext): Promise<string> {
  const made = await realpath(await mkdtemp(join(tmpdir(), "mesh-templates-")));
  await chmod(made, 0o700);
  t.after(() => rm(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return made;
}

async function host(t: TestContext, name: string): Promise<HostMesh> {
  const mesh = await HostMesh.start(await directory(t), { ...loopback, syncMs: 3_600_000, name, background: false });
  t.after(() => mesh.close());
  return mesh;
}

interface App extends MeshDoor { client: MeshClient }

async function app(t: TestContext, name: string): Promise<App> {
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name, ...loopback, background: false });
  t.after(() => client.close());
  return { client, ...createMeshDoor({ client, askMs: 3_000 }) };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  for (let attempt = 0; attempt < 300; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const post = <T>(api: Api, path: string, body: unknown) => api<T>(path, { method: "POST", body });
const refusedAt = (status: number, said?: RegExp) => (error: unknown) => error instanceof ApiError && error.status === status && (!said || said.test(error.message));
const node = { source: "npm:pi-node@1.0.0", tools: "automatic" as const, settings: {}, enabled: true };

const template = (id: string, name: string, addedAt: string, extra: Partial<WorkspaceTemplate> = {}): WorkspaceTemplate =>
  ({ id, name, addedAt, from: { workspace: W, name: "Team" }, settings: { "agent.notes": "Be brief" }, extensions: [node], ...extra });

test("a template is a workspace's settings and extensions, without what ties it to that workspace, within its bounds", () => {
  const offer = { id: "o1", member: P, name: extensionOfferName("npm:pi-node@1.0.0"), value: { kind: "extension", source: "npm:pi-node@1.0.0", tools: "automatic", settings: {} }, answer: "accepted" as const, by: P };
  const parts = templateParts({ settings: { "agent.notes": "Be brief", "import.source": { server: "x" }, "reserved.import.member.ab": {}, "network.policy": null }, offers: [offer], roles: { [P]: "owner" } });
  assert.deepEqual(parts.settings, { "agent.notes": "Be brief" }, "no import record, and nothing cleared");
  assert.deepEqual(parts.extensions.map(item => [item.source, item.enabled]), [["npm:pi-node@1.0.0", true]]);

  const kept = template("0123456789abcdef", "Team defaults", "2026-12-13T12:00:00.000Z");
  assert.deepEqual(parseTemplate(kept), kept);
  for (const refused of [{ ...kept, id: "xyz" }, { ...kept, name: "" }, { ...kept, name: " padded " }, { ...kept, name: "a\nb" }, { ...kept, name: "n".repeat(81) },
    { ...kept, settings: { "Bad Key": 1 } }, { ...kept, settings: { "import.source": {} } }, { ...kept, extensions: [{ source: "nothing" }] }, { ...kept, from: { workspace: "w" } },
    { ...kept, more: true }, { ...kept, settings: Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`big.v${index}`, "x".repeat(15_000)])) }]) {
    assert.equal(parseTemplate(refused), undefined, JSON.stringify(refused).slice(0, 80));
  }
  assert.equal(templateName("  Team defaults "), "Team defaults");
  assert.equal(templateName("x".repeat(templateLimits.name + 1)), undefined);
  assert.deepEqual(templateSummary(kept), { id: kept.id, name: kept.name, addedAt: kept.addedAt, from: kept.from, settings: ["agent.notes"], extensions: [{ source: "npm:pi-node@1.0.0", enabled: true }] });
  assert.deepEqual(parseTemplateMarks([{ id: kept.id, name: kept.name, addedAt: kept.addedAt }]), [{ id: kept.id, name: kept.name, addedAt: kept.addedAt }]);
  assert.equal(parseTemplateMarks([{ id: kept.id, name: kept.name }]), undefined);
});

test("a host keeps one template of a name, the latest, through a merge too, and a removed one stays removed", async t => {
  const store = new HostTemplates(join(await directory(t), "mesh"));
  const at = (ms: number) => () => NOON + ms;
  const first = await store.add("Team defaults", { workspace: W, name: "Team" }, { settings: {}, extensions: [] }, at(0));
  const again = await store.add("team DEFAULTS", { workspace: W, name: "Team" }, { settings: { "agent.notes": "Be brief" }, extensions: [] }, at(0));
  assert.notEqual(again.id, first.id, "a replaced template gets a new ID");
  assert.ok(again.addedAt > first.addedAt);
  assert.deepEqual((await store.list()).map(item => item.id), [again.id]);
  assert.ok(Object.hasOwn(await store.removed(at(0)), first.id));

  const theirs = template("1111111111111111", "Team defaults", "2026-12-13T13:00:00.000Z");
  const older = template("2222222222222222", "Other", "2026-12-13T11:00:00.000Z");
  const merged = await store.merge([theirs, older, template(first.id, "Back", "2026-12-14T00:00:00.000Z")], {}, at(0));
  assert.deepEqual(merged.added.sort(), ["1111111111111111", "2222222222222222"]);
  assert.deepEqual((await store.list()).map(item => item.name), ["Other", "Team defaults"]);
  assert.equal((await store.list()).find(item => item.name === "Team defaults")!.id, theirs.id, "the newer of one name wins");
  assert.equal(await store.remove(older.id, at(0)), true);
  await store.merge([older], {}, at(0));
  assert.deepEqual((await store.list()).map(item => item.name), ["Team defaults"], "a removed template doesn't come back");

  const full = new HostTemplates(join(await directory(t), "mesh"));
  for (let index = 0; index < templateLimits.templates; index++) await full.add(`T${index}`, { workspace: W, name: "Team" }, { settings: {}, extensions: [] }, at(index));
  const newer = template("3333333333333333", "T0", "2026-12-14T00:00:00.000Z");
  await full.merge([newer, template("4444444444444444", "Extra", "2026-12-14T00:00:00.000Z")], {}, at(0));
  const names = await full.list();
  assert.equal(names.length, templateLimits.templates, "a full host takes no new name");
  assert.equal(names.find(item => item.name === "T0")!.id, newer.id, "but takes a newer template of a name it has");
});

test("templates saved through the door go to every host of the person, start new workspaces as copies, and leave with removal", { timeout: 240_000 }, async t => {
  const laptop = await host(t, "Laptop");
  const desktop = await host(t, "Desktop");
  const enrol = decodeMeshCode(await laptop.logs.enrolCode());
  assert.ok(enrol?.kind === "enrol");
  assert.equal(await desktop.logs.enrolWith(enrol), laptop.person);
  const phone = await app(t, "Phone");
  await phone.client.enrol(await laptop.logs.enrolCode());
  const ws = await laptop.logs.foundWorkspace("Team");
  await laptop.logs.setWorkspace(ws, "agent.notes", "Be brief");
  const cy = await host(t, "Cy's box");
  await until(async () => (await laptop.logs.me()).state.devices.filter(device => device.kind === "host" && device.address).length, count => count === 2, "both hosts saying where they are reached");
  await Promise.all([desktop.logs.pull(laptop.address(), [laptop.person, ws]), phone.client.sync()]);
  await until(async () => (await phone.client.ownHosts()).filter(item => item.address).length, count => count === 2, "the phone learning where its person's hosts are");
  await until(() => phone.client.workspaces(), found => found.some(item => item.id === ws), "the phone keeping the workspace");

  await assert.rejects(post(phone.api, "/api/me/templates", { workspace: ws, name: "" }), refusedAt(400, /template's name/));
  const saved = await post<{ template: TemplateSummary }>(phone.api, "/api/me/templates", { workspace: ws, name: "Team defaults" });
  assert.equal(saved.template.name, "Team defaults");
  assert.deepEqual(saved.template.from, { workspace: ws, name: "Team" });
  assert.ok(saved.template.settings.includes("agent.notes"));
  const original = workspaceExtensions((await laptop.logs.store.workspace(ws))!);
  assert.deepEqual(saved.template.extensions, original.map(item => ({ source: item.source, enabled: item.enabled })));

  const holders = async () => Promise.all([laptop, desktop].map(async mesh => (await mesh.sessions.templates.store.list()).map(item => item.name)));
  await until(holders, ([one, two]) => one!.length === 1 && two!.length === 1, "both hosts keeping the template");
  const listed = await phone.api<{ templates: TemplateSummary[] }>("/api/me/templates");
  assert.deepEqual(listed.templates.map(item => item.id), [saved.template.id]);
  await assert.rejects(askOwn(cy.endpoint, cy.person, laptop.address(), "templates", {}), (error: unknown) => error instanceof MeshError && error.status === 404, "another person's device is refused");

  const made = await post<{ workspace: MeshWorkspace; template: { name: string; settings: number; extensions: number } }>(phone.api, "/api/workspaces", { name: "New team", template: saved.template.id });
  assert.equal(made.workspace.name, "New team");
  assert.notEqual(made.workspace.id, ws);
  assert.deepEqual(made.template, { name: "Team defaults", settings: saved.template.settings.length, extensions: original.length });
  const copy = (await phone.client.logs.store.workspace(made.workspace.id))!;
  assert.equal(copy.settings["agent.notes"], "Be brief");
  const pairs = (items: { source: string; enabled: boolean }[]) => items.map(item => `${item.source} ${item.enabled}`).sort();
  assert.deepEqual(pairs(workspaceExtensions(copy)), pairs(original), "extensions on or off as they were");
  await laptop.logs.setWorkspace(ws, "agent.notes", "Be thorough");
  assert.equal((await phone.client.logs.store.workspace(made.workspace.id))!.settings["agent.notes"], "Be brief", "a copy, not a link");
  await assert.rejects(post(phone.api, "/api/workspaces", { name: "Nope", template: "0000000000000000" }), refusedAt(404, /keeps that template/));

  const used = await runMeshCommand(desktop.logs, { type: "templates", action: "template-use", body: { id: saved.template.id, name: "From the desktop" } }) as { workspace: string; template: string };
  assert.equal(used.template, "Team defaults");
  assert.equal((await desktop.logs.store.workspace(used.workspace))!.settings["agent.notes"], "Be brief", "the command line founds one from a host's copy");

  const removed = await phone.api<{ removed: number }>(`/api/me/templates/${saved.template.id}`, { method: "DELETE" });
  assert.equal(removed.removed, 2);
  await laptop.sessions.templates.share();
  assert.deepEqual(await holders(), [[], []]);
  assert.deepEqual((await phone.api<{ templates: TemplateSummary[] }>("/api/me/templates")).templates, []);
});
