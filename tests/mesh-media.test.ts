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
import { mediaStore, type MediaStore } from "../packages/client/src/media-store.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { findMeshRow } from "../packages/client/src/mesh-map.js";
import { meshSessionName } from "../packages/client/src/mesh-names.js";
import { decodeMeshCode, type MeshModel } from "../packages/shared/src/mesh.js";
import { mediaLimits } from "../packages/shared/src/media.js";
import { defaultHostConfig, type HostConfig } from "../packages/shared/src/host-config.js";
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

async function host(t: TestContext, name: string, options: { serves?: boolean; config?: () => HostConfig } = {}): Promise<Host> {
  const directory = await temporary(t);
  const config = options.config;
  const mesh = await HostMesh.start(directory, {
    ...loopback, name,
    ...(options.serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, unsandboxed: true },
        ...(config ? { host: { config: async () => config(), disabled: async () => new Set<string>() } } : {}),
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

async function phone(t: TestContext, name: string, of: Host, workspace: string, at: Host, media?: MediaStore): Promise<MeshDoor> {
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name, relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  const door = createMeshDoor({ client, askMs: 5_000, ...(media ? { media } : {}) });
  await client.enrol(await of.logs.enrolCode());
  await until(async () => { await client.sync(); return client.workspaces(); }, found => found.some(item => item.id === workspace), `${name} keeping the workspace`);
  await until(async () => { await client.sync(); return client.hosts(workspace); }, found => found.some(item => item.device === at.device && item.address), `${name} knowing where the host is reached`);
  return door;
}

const declined = (status: number, code: string, text?: RegExp) => (error: unknown) => error instanceof ApiError && error.status === status && error.code === code && (!text || text.test(error.message));
const texts = (view: SessionView) => view.entries.map(entry => entry.text).join("\n");

interface Media { url: string; path: string; kind: string; mimeType: string }

test("the app asks a session's host for a video in parts and plays it from a blob kept on the device", sessions, async t => {
  assert.equal(findMeshRow("POST", "/api/sessions/s1/media")?.fate, "host");
  let hostConfig: HostConfig = { ...defaultHostConfig };
  const [a, b, c] = await Promise.all([host(t, "Fay's host", { serves: true, config: () => hostConfig }), host(t, "Cy"), host(t, "Vi")]);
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
  const photo = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), randomBytes(12 * 1024 * 1024)]);
  await writeFile(join(worktree, "out", "photo.png"), photo);
  const sketch = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), randomBytes(1536 * 1024)]);
  await writeFile(join(worktree, "out", "sketch.png"), sketch);

  const cy = await phone(t, "Cy's phone", b, ws, a, mediaStore({ keptBytes: 3 * mediaLimits.chunkBytes }));
  const name = meshSessionName(id, a.device);
  const { media } = await cy.api<{ media: Media }>(`/api/sessions/${name}/media`, { method: "POST", body: { path: "./out/clip.mp4" } });
  assert.deepEqual({ ...media, url: "" }, { url: "", path: "out/clip.mp4", kind: "video", mimeType: "video/mp4" });
  assert.match(media.url, /^blob:/, "the player loads a blob the app keeps, which no other device opens");
  const loaded = await fetch(media.url);
  assert.equal(loaded.headers.get("content-type"), "video/mp4");
  assert.ok(Buffer.from(await loaded.arrayBuffer()).equals(clip), "every part, in its place");
  const sound = (await cy.api<{ media: Media }>(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/beep.WAV" } })).media;
  assert.deepEqual([sound.kind, sound.mimeType, await (await fetch(sound.url)).text()], ["audio", "audio/wav", "RIFF"], "a file of one part");

  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/photo.png" } }),
    declined(413, "refused", /^This file is 12 MB: this host previews files up to 10 MB from a session's worktree/), "the host keeps to its owner's limit, 10 MB unless they chose another");
  const files = await cy.api<{ files: { type: string; size: number; truncated: boolean; binary?: boolean } }>(`/api/sessions/${name}/files?path=out/photo.png`);
  assert.deepEqual(files.files, { path: "out/photo.png", type: "file", size: photo.length, truncated: true, binary: true }, "the Files tab loads an image over 2 MB in parts");
  hostConfig = { ...hostConfig, previewMiB: 25 };
  const big = (await cy.api<{ media: Media }>(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/photo.png" } })).media;
  assert.ok(Buffer.from(await (await fetch(big.url)).arrayBuffer()).equals(photo), "a raised limit shows the larger file");
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/huge.webm" } }), declined(413, "refused", /up to 25 MB/));
  hostConfig = { ...hostConfig, previewMiB: 256 };
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/huge.webm" } }), declined(413, "refused", /up to 256 MB/));
  hostConfig = { ...hostConfig, previewMiB: 1 };
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/clip.mp4" } }), declined(413, "refused", /up to 1 MB/));
  const sketched = async () => (await cy.api<{ files: { truncated: boolean; image?: unknown } }>(`/api/sessions/${name}/files?path=out/sketch.png`)).files;
  assert.deepEqual(await sketched(), { path: "out/sketch.png", type: "file", size: sketch.length, truncated: true, binary: true }, "an image shown whole in the Files tab keeps to the limit too");
  hostConfig = { ...defaultHostConfig };
  assert.equal((await sketched()).truncated, false);
  assert.ok((await sketched()).image);
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "notes.txt" } }), declined(400, "invalid_input"), "only what the chat plays or shows");
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "../outside.mp4" } }), declined(400, "invalid_input"));
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: {} }), declined(400, "invalid_input"));
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/gone.mp4" } }), (error: unknown) => error instanceof ApiError && error.code === "refused");
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/beep.WAV", entry: 7 } }), declined(400, "invalid_input"));
  await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/beep.WAV", fresh: "yes" } }), declined(400, "invalid_input"));
  await assert.rejects(cy.api(`/api/sessions/${name}/media/release`, { method: "POST", body: {} }), declined(400, "invalid_input"));

  const download = async (path: string) => (await cy.api<{ media: Media }>(`/api/sessions/${name}/media`, { method: "POST", body: { path, download: true } })).media;
  await writeFile(join(worktree, "out", "data.zip"), clip);
  await writeFile(join(worktree, "out", "empty"), "");
  await writeFile(join(worktree, "out", "page.html"), "<p>API_KEY=sk-ant-REDACTED</p>");
  const zip = await download("out/data.zip");
  assert.deepEqual({ ...zip, url: "" }, { url: "", path: "out/data.zip", kind: "file", mimeType: "application/octet-stream" });
  assert.ok(Buffer.from(await (await fetch(zip.url)).arrayBuffer()).equals(clip), "a download takes a file of any type, whole");
  const empty = await download("out/empty");
  assert.equal(await (await fetch(empty.url)).text(), "", "an empty file downloads");
  const page = await download("out/page.html");
  const paged = await fetch(page.url);
  assert.equal(paged.headers.get("content-type"), "application/octet-stream", "a page downloads as bytes, not as a document");
  assert.equal(await paged.text(), "<p>API_KEY=sk-ant-REDACTED</p>", "a download is the file as it is");
  for (const { url } of [zip, empty, page]) await cy.api(`/api/sessions/${name}/media/release`, { method: "POST", body: { url } });
  await assert.rejects(fetch(zip.url), "a download goes once it is let go");
  await assert.rejects(download("out/huge.webm"), declined(413, "refused", /up to 10 MB/));
  await assert.rejects(download("out"), (error: unknown) => error instanceof ApiError && error.code === "refused", "a directory isn't downloaded");
  for (const body of [{ path: ".", download: true }, { path: "../outside", download: true }, { path: "notes.txt", download: "yes" }, { path: "notes.txt", download: true, entry: "0:4" }]) {
    await assert.rejects(cy.api(`/api/sessions/${name}/media`, { method: "POST", body }), declined(400, "invalid_input"), JSON.stringify(body));
  }

  const shown = async (body: Record<string, unknown>) => (await cy.api<{ media: Media }>(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/beep.WAV", ...body } })).media.url;
  const release = (url: string) => cy.api(`/api/sessions/${name}/media/release`, { method: "POST", body: { url } });
  const bytes = async (url: string) => (await fetch(url)).text();
  const first = await shown({ entry: "0:4" });
  assert.equal(await bytes(first), "RIFF");
  await writeFile(join(worktree, "out", "beep.WAV"), Buffer.from("RIFF, written again"));
  assert.equal(await shown({ entry: "0:4" }), first, "the message that showed it shows the same copy when it is shown again");
  const later = await shown({ entry: "0:9" });
  assert.equal(await bytes(later), "RIFF, written again", "a later message that shows the path again shows the file as it is now");
  const saved = await shown({});
  assert.equal(await bytes(saved), "RIFF, written again", "a copy or a download reads the file again");
  await release(saved);
  await assert.rejects(fetch(saved), "what no message keeps goes once it is let go");
  const retried = await shown({ entry: "0:4", fresh: true });
  assert.equal(await bytes(retried), "RIFF, written again", "a retry reads the file again");
  await release(first);
  await release(first);
  await assert.rejects(fetch(first), "the copy a retry replaced goes once nothing holds it");
  await release(media.url);
  await release(big.url);
  await release(later);
  await release(retried);
  const clipAgain = (await cy.api<{ media: Media }>(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/clip.mp4", entry: "0:12" } })).media.url;
  assert.equal(await bytes(retried), "RIFF, written again", "a message's copy is kept while the device keeps less than its limit");
  await release(clipAgain);
  await cy.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/clip.mp4", entry: "0:13" } });
  await assert.rejects(fetch(later), "past its limit the device lets go of the oldest copy nothing holds");
  const reread = await shown({ entry: "0:9" });
  assert.notEqual(reread, later, "and a message whose copy went reads the file again rather than get a revoked URL");
  assert.equal(await bytes(reread), "RIFF, written again");

  const vi = await phone(t, "Vi's phone", c, ws, a);
  await assert.rejects(vi.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "out/clip.mp4" } }), declined(403, "refused"), "a viewer sees the file's path, as the Files tab is a collaborator's");
  await assert.rejects(vi.api(`/api/sessions/${name}/media`, { method: "POST", body: { path: "notes.txt", download: true } }), declined(403, "refused"), "nor does a viewer download");
});
