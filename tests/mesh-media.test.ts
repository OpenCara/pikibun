import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, realpath, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { RunnerRuntime } from "../apps/runner/src/mesh/runtime.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { findMeshRow } from "../packages/client/src/mesh-map.js";
import { meshSessionName } from "../packages/client/src/mesh-names.js";
import { decodeMeshCode, type MeshModel } from "../packages/shared/src/mesh.js";
import { mediaLimits } from "../packages/shared/src/media.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import type { SessionView } from "../packages/shared/src/types.js";
import { bash, git } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const sessions = { timeout: 240_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };

setTimeout(() => { process.stderr.write("tests/mesh-media.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-media.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-media-")));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, options: { serves?: boolean } = {}): Promise<Host> {
  const directory = await temporary(t);
  const mesh = await HostMesh.start(directory, {
    ...loopback, name,
    ...(options.serves ? {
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

async function joins(owner: Host, workspace: string, member: Host, role: "collaborator" | "viewer"): Promise<void> {
  const code = decodeMeshCode(await owner.logs.inviteCode(workspace, role));
  assert.ok(code?.kind === "join");
  await member.logs.join(code);
  await until(() => owner.logs.members(workspace), members => members.some(item => item.person === member.person && item.devices > 0), `${role} joining`);
}

async function phone(t: TestContext, name: string, of: Host, workspace: string, at: Host): Promise<MeshDoor> {
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name, relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  const door = createMeshDoor({ client, askMs: 5_000 });
  await client.enrol(await of.logs.enrolCode());
  await until(async () => { await client.sync(); return client.workspaces(); }, found => found.some(item => item.id === workspace), `${name} keeping the workspace`);
  await until(async () => { await client.sync(); return client.hosts(workspace); }, found => found.some(item => item.device === at.device && item.address), `${name} knowing where the host is reached`);
  return door;
}

const declined = (status: number, code: string, text?: RegExp) => (error: unknown) => error instanceof ApiError && error.status === status && error.code === code && (!text || text.test(error.message));
const texts = (view: SessionView) => view.entries.map(entry => entry.text).join("\n");

interface Media { url: string; path: string; kind: string; mimeType: string; expiresAt: number }

test("the app asks a session's host for a video in parts and plays it from a blob kept on the device", sessions, async t => {
  assert.equal(findMeshRow("POST", "/api/sessions/s1/media")?.fate, "host");
  const [a, b, c] = await Promise.all([host(t, "Fay's host", { serves: true }), host(t, "Cy"), host(t, "Vi")]);
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, b, "collaborator");
  await joins(a, ws, c, "viewer");
  await a.sessions.share(ws, true);
  const id = `s${randomBytes(16).toString("hex")}`;
  await b.sessions.startAt(a.address(), { workspace: ws, session: id, title: "Clips", model: faux });
  assert.equal((await b.sessions.actAt(a.address(), id, "submit", { content: "TEST_WRITE notes.txt\nhello", requestId: "first" })).status, 200);
  await until(async () => ((await b.sessions.actAt(a.address(), id, "view", {})).body as { view: SessionView }).view, view => !view.busy && /Deterministic test provider result/.test(texts(view)), "the session writing its notes");

  const worktree = join(a.directory, "mesh", "runner", "sessions", id, "sandbox", "worktree");
  const clip = randomBytes(2 * mediaLimits.chunkBytes + 12_345);
  await mkdir(join(worktree, "out"), { recursive: true });
  await writeFile(join(worktree, "out", "clip.mp4"), clip);
  await writeFile(join(worktree, "out", "beep.WAV"), Buffer.from("RIFF"));
  await writeFile(join(worktree, "out", "huge.webm"), "");
  await truncate(join(worktree, "out", "huge.webm"), mediaLimits.fileBytes + 1);

  const cy = await phone(t, "Cy's phone", b, ws, a);
  const name = meshSessionName(id, a.device);
  const asked = Date.now();
  const { media } = await cy.api<{ media: Media }>(`/api/sessions/${name}/media`, { method: "POST", body: { path: "./out/clip.mp4" } });
  assert.deepEqual({ ...media, url: "", expiresAt: 0 }, { url: "", path: "out/clip.mp4", kind: "video", mimeType: "video/mp4", expiresAt: 0 });
  assert.match(media.url, /^blob:/, "the player loads a blob the app keeps, which no other device opens");
  assert.ok(media.expiresAt >= asked + mediaLimits.linkSeconds * 1000 - 1000);
  const loaded = await fetch(media.url);
  assert.equal(loaded.headers.get("content-type"), "video/mp4");
  assert.ok(Buffer.from(await loaded.arrayBuffer()).equals(clip), "every part, in its place");
  const sound = (await cy.api<{ media: Media }>(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/beep.WAV" } })).media;
  assert.deepEqual([sound.kind, sound.mimeType, await (await fetch(sound.url)).text()], ["audio", "audio/wav", "RIFF"], "a file of one part");

  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/huge.webm" } }), declined(413, "too_large", /256 MB/));
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "notes.txt" } }), declined(400, "invalid_input"), "only what the chat plays or shows");
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "../outside.mp4" } }), declined(400, "invalid_input"));
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: {} }), declined(400, "invalid_input"));
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/gone.mp4" } }), (error: unknown) => error instanceof ApiError && error.code === "refused");

  const vi = await phone(t, "Vi's phone", c, ws, a);
  await assert.rejects(vi.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/clip.mp4" } }), declined(403, "refused"), "a viewer sees the file's path, as the Files tab is a collaborator's");
});
