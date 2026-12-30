import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { backupDigest, backupIndexName, backupKeyId, backupLimits, FilesystemStorage, HostBackups, HostParcels, openBackup, parseStorageSetting, S3Storage, sealBackup } from "../apps/runner/src/mesh/backups.js";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor, type MeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { parseMeshSessionName, type MeshHost } from "../packages/client/src/mesh-names.js";
import { RunnerRuntime } from "../apps/runner/src/mesh/runtime.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { RunnerError } from "../apps/runner/src/protocol.js";
import { runnerModels } from "../apps/runner/src/provider.js";
import { decodeMeshCode, meshSlowRequest, parseMeshRequest, type MeshModel, type MeshRequest } from "../packages/shared/src/mesh.js";
import { askOwn } from "../packages/shared/src/mesh-asks.js";
import { backupKeyIdOf, openBackup as openPersonBackup } from "../packages/shared/src/mesh-backup.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import type { ModelDefinition, SessionRecord, SessionView } from "../packages/shared/src/types.js";
import { bash, git, linuxSandboxMissing } from "./helpers/workspaces.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const bounded = { timeout: 120_000 };
const restores = { timeout: 240_000, skip: linuxSandboxMissing() ?? (git && bash ? false : "a session is made from another's files on a Linux host with the sandbox, git and bash") };
const sessions = { timeout: 180_000, skip: process.platform !== "win32" && git && bash ? false : "a session on a host without the sandbox needs a POSIX host with git and bash" };
const faux = { provider: "faux", modelId: "faux-1" };
const fauxModel: MeshModel = { ...faux, name: "Deterministic test provider" };

setTimeout(() => { process.stderr.write("tests/mesh-moves.test.ts: still running after 420s\n"); process.exit(1); }, 420_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-moves.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-moves-")));
  if (process.platform !== "win32") await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, serves: boolean | "sandboxed" = false): Promise<Host> {
  const directory = await temporary(t);
  const mesh = await HostMesh.start(directory, {
    ...loopback, name,
    ...(serves ? {
      sessions: (authority, device) => new RunnerRuntime({
        directory: join(directory, "mesh", "runner"), device,
        models: { manifest: () => Promise.resolve([fauxModel]), resolve: model => Promise.resolve({ models: runnerModels(model, true), provider: model.provider, modelId: model.modelId }) },
        runner: { allowFaux: true, ...(serves === "sandboxed" ? {} : { unsandboxed: true }) },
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

async function enrols(first: Host, other: Host): Promise<void> {
  const code = decodeMeshCode(await first.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  assert.equal(await other.logs.enrolWith(code), first.person);
  await until(async () => (await first.logs.me()).state.devices.filter(device => device.address).length, count => count >= 2, "each device signing where it is reached");
  await other.logs.pull(first.address(), [first.person]);
}

interface App extends MeshDoor { client: MeshClient }

async function app(t: TestContext, name: string): Promise<App> {
  const storage = memoryStorage();
  const client = await MeshClient.open({ transport: irohTransport(), storage, name, relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  return { client, ...createMeshDoor({ client, askMs: 3_000 }) };
}

const declined = (status: number, code: string, said?: RegExp) => (error: unknown) => error instanceof ApiError && error.status === status && error.code === code && (!said || said.test(error.message));

const refused = (status: number, text?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!text || text.test(error.message));
const identity = (seed: string) => Buffer.alloc(32, seed).toString("base64url");
const sessionId = () => `s${randomBytes(16).toString("hex")}`;
const texts = (view: SessionView): string => view.entries.map(entry => entry.text).join("\n");

test("a session is handed to a host by requests that name what was set aside, and nothing else", () => {
  const [person, workspace, device] = [identity("p"), identity("w"), identity("d")];
  const parcel = randomBytes(16).toString("base64url");
  const from = { host: device, parcel, sha256: identity("s"), size: 2048 };
  const start = { type: "session-create", person, workspace, session: sessionId(), title: "Moved", model: faux };
  const requests: MeshRequest[] = [
    { type: "parcel", person, id: parcel }, { type: "parcel", person, id: parcel, done: true }, { type: "parcel", person, id: parcel, done: true, session: "s1" },
    { ...start, from } as MeshRequest, { type: "session", person, session: "s1", action: "handover", body: true }, { type: "session", person, session: "s1", action: "backup", body: true },
    { type: "own", person, action: "backup-take", body: true }, { type: "own", person, action: "host-storage" },
  ];
  for (const request of requests) assert.deepEqual(parseMeshRequest(request), request);
  for (const invalid of [
    { type: "parcel", person, id: "short" }, { type: "parcel", person, id: parcel, done: false }, { type: "parcel", person, id: parcel, session: "s1" }, { type: "parcel", id: parcel },
    { ...start, from: { ...from, size: 0 } }, { ...start, from: { ...from, size: 64 * 1024 * 1024 } }, { ...start, from: { ...from, host: "short" } }, { ...start, from: { ...from, extra: 1 } },
    { ...start, from, onHost: true }, { ...start, from, fork: { session: "s1", entry: "e1" } },
  ]) assert.equal(parseMeshRequest(invalid), null, JSON.stringify(invalid));
  assert.deepEqual(requests.map(meshSlowRequest), [true, true, true, true, true, true, true, false], "a host is given longer to answer the ones that copy a session");
  assert.equal(meshSlowRequest({ type: "session", person, session: "s1", action: "view" }), false);
});

test("a storage provider is a folder or an S3 bucket, and what is saved is read back from either", bounded, async t => {
  const directory = await temporary(t);
  assert.deepEqual(parseStorageSetting({ kind: "filesystem", directory }), { kind: "filesystem", directory });
  assert.equal(parseStorageSetting(null), null);
  const s3 = { kind: "s3", bucket: "team-backups", region: "us-east-1", accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret/key+value" };
  assert.deepEqual(parseStorageSetting({ ...s3, endpoint: "https://storage.example.com/", prefix: "pikibun/ana" }), { ...s3, endpoint: "https://storage.example.com", prefix: "pikibun/ana" });
  for (const invalid of [{ kind: "filesystem", directory: "relative/path" }, { kind: "filesystem", directory, extra: 1 }, { kind: "ftp" }, { ...s3, bucket: "Bad_Bucket" }, { ...s3, secretAccessKey: "" },
    { ...s3, endpoint: "ftp://x" }, { ...s3, endpoint: "https://user:pass@x" }, { ...s3, prefix: "../up" }, "s3://bucket", 7]) {
    assert.equal(parseStorageSetting(invalid), undefined, JSON.stringify(invalid));
  }

  const folder = new FilesystemStorage(join(directory, "objects"));
  const body = Buffer.from(JSON.stringify({ hello: "wörld" }));
  await folder.put("a/b.json", body);
  assert.deepEqual(Buffer.from((await folder.get("a/b.json"))!), body);
  assert.equal(await folder.get("a/none.json"), undefined);
  await assert.rejects(folder.put("../escape.json", body), /Invalid object key/);
  await folder.delete("a/b.json");
  assert.equal(await folder.get("a/b.json"), undefined);

  const kept = new Map<string, Buffer>();
  const seen: { method: string; url: string; authorization: string; hash: string; date: string }[] = [];
  const read = async (request: IncomingMessage) => { const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk as Buffer); return Buffer.concat(chunks); };
  const server = createServer((request, response) => {
    void read(request).then(sent => {
      seen.push({ method: request.method!, url: request.url!, authorization: String(request.headers.authorization), hash: String(request.headers["x-amz-content-sha256"]), date: String(request.headers["x-amz-date"]) });
      if (request.method === "PUT") { kept.set(request.url!, sent); response.writeHead(200).end(); return; }
      if (request.method === "DELETE") { kept.delete(request.url!); response.writeHead(204).end(); return; }
      const found = kept.get(request.url!);
      if (!found) { response.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>"); return; }
      response.writeHead(200, { "content-length": String(found.length) }).end(found);
    });
  });
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  t.after(() => { server.close(); });
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const bucket = new S3Storage({ kind: "s3", bucket: "team-backups", region: "eu-west-1", endpoint, prefix: "pikibun", accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret" }, fetch, () => Date.UTC(2026, 11, 1, 10, 0, 0));
  await bucket.put("one.json", body);
  assert.deepEqual(Buffer.from((await bucket.get("one.json"))!), body);
  assert.equal(await bucket.get("none.json"), undefined, "a key the bucket lacks is nothing, not a failure");
  await bucket.delete("one.json");
  assert.equal(await bucket.get("one.json"), undefined);
  assert.deepEqual(seen.map(item => [item.method, item.url]), [["PUT", "/team-backups/pikibun/one.json"], ["GET", "/team-backups/pikibun/one.json"], ["GET", "/team-backups/pikibun/none.json"],
    ["DELETE", "/team-backups/pikibun/one.json"], ["GET", "/team-backups/pikibun/one.json"]], "an endpoint of one's own is asked by path");
  assert.match(seen[0]!.authorization, /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261201\/eu-west-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  assert.equal(seen[0]!.date, "20261201T100000Z");
  assert.match(seen[0]!.hash, /^[0-9a-f]{64}$/);
  assert.notEqual(seen[0]!.authorization, seen[1]!.authorization, "each request is signed for what it asks");
  assert.ok(!JSON.stringify(seen).includes("secret"), "the secret key signs and is never sent");
});

test("a host keeps backups in its own state or with its storage provider, and sets a session aside for one host for a quarter of an hour", bounded, async t => {
  const directory = await temporary(t);
  const backups = new HostBackups(directory);
  const meta = { sessionId: "s1", workspace: identity("w"), owner: identity("p"), title: "Fix the parser", createdAt: "2026-12-01T10:00:00.000Z", from: identity("d") };
  const bytes = Buffer.from(JSON.stringify({ format: "pi-runner-backup-v1" }));
  assert.deepEqual(await backups.storage(), { kind: "host" });
  const first = await backups.put(meta, bytes);
  assert.deepEqual({ ...first, id: "" }, { ...meta, id: "", storage: "host", size: bytes.length, sha256: backupDigest(bytes), sealed: true });
  assert.deepEqual(Buffer.from((await backups.read(first.id))!.bytes), bytes);
  const stored = await readFile(join(directory, "backups", "data", `${first.id}.json`));
  assert.ok(!stored.includes(Buffer.from("pi-runner-backup-v1")) && stored.length === bytes.length + 37, "what is saved is sealed with the host's backup key");
  if (process.platform !== "win32") assert.equal((await import("node:fs/promises").then(fs => fs.stat(join(directory, "backups", "data", `${first.id}.json`)))).mode & 0o777, 0o600);
  await assert.rejects(backups.put(meta, Buffer.alloc(0)), /too large/);
  await assert.rejects(backups.setStorage({ kind: "ftp" }), (error: unknown) => error instanceof RunnerError && error.status === 400);

  const provider = join(directory, "elsewhere");
  assert.deepEqual(await backups.setStorage({ kind: "filesystem", directory: provider }), { kind: "filesystem", directory: provider });
  const second = await backups.put({ ...meta, sessionId: "s2", conversationOnly: true }, bytes);
  assert.deepEqual([second.storage, second.conversationOnly], ["filesystem", true]);
  assert.deepEqual((await readdir(provider)).filter(name => !name.startsWith("index-")), [`${second.id}.json`], "a backup made after the provider was set is saved with it");
  const sealed = await readFile(join(provider, `${second.id}.json`));
  assert.ok(!sealed.includes(Buffer.from("pi-runner-backup-v1")), "a storage provider holds only what it can't read");
  await writeFile(join(provider, `${second.id}.json`), sealBackup(new Uint8Array(32), second.id, bytes));
  await assert.rejects(backups.read(second.id), /doesn't open with this host's backup key/, "one sealed by another key is refused");
  await writeFile(join(provider, `${second.id}.json`), stored);
  await assert.rejects(backups.read(second.id), /doesn't open with this host's backup key/, "and so is another backup's file put in its place");
  await writeFile(join(provider, `${second.id}.json`), sealed);
  assert.deepEqual(openBackup(new Uint8Array(32), second.id, sealed), undefined);
  assert.deepEqual((await backups.list()).map(item => item.sessionId), ["s2", "s1"], "the newest first");
  assert.deepEqual(Buffer.from((await backups.read(first.id))!.bytes), bytes, "and one made before is still read from where it was saved");
  await backups.setStorage(null);
  await assert.rejects(backups.read(second.id), /storage provider isn't the one/);
  assert.equal(await backups.remove(first.id), true);
  assert.equal(await backups.remove(first.id), false);
  assert.equal(await backups.read(first.id), undefined);
  const hidden = await backups.setStorage({ kind: "s3", bucket: "team-backups", region: "us-east-1", accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret" });
  assert.deepEqual(hidden, { kind: "s3", bucket: "team-backups", region: "us-east-1" }, "a host says where it saves backups, and never with what key");

  let now = Date.UTC(2026, 11, 1);
  const parcels = new HostParcels(directory, () => now);
  const [to, other] = [identity("t"), identity("o")];
  const about = { to, kind: "move" as const, session: "s1", workspace: meta.workspace, owner: meta.owner, title: meta.title, conversationOnly: false };
  const parcel = await parcels.make(about, bytes);
  assert.deepEqual([parcel.size, parcel.sha256], [bytes.length, backupDigest(bytes)]);
  assert.equal(parcels.get(parcel.id, other), undefined, "what was set aside for one host is nothing to another");
  assert.deepEqual(Buffer.from(await parcels.bytes(parcels.get(parcel.id, to)!)), bytes);
  const again = await parcels.make(about, bytes);
  assert.equal(parcels.get(parcel.id, to), undefined, "setting a session aside again replaces what was set aside before");
  now += backupLimits.parcelMinutes * 60_000 + 1;
  assert.equal(parcels.get(again.id, to), undefined, "and it waits a quarter of an hour, no longer");
  await assert.rejects(parcels.make(about, Buffer.alloc(backupLimits.bytes + 1)), /too large/);
  await parcels.close();
});

test("backups in a folder outlive their host: another host given its backup key brings them in from the sealed list beside them, reads them and removes them", bounded, async t => {
  const directory = await temporary(t);
  const folder = join(directory, "shared");
  const meta = { sessionId: "s1", workspace: identity("w"), owner: identity("p"), title: "Fix the parser", createdAt: "2026-12-01T10:00:00.000Z", from: identity("d") };
  const bytes = Buffer.from(JSON.stringify({ format: "pi-runner-backup-v1" }));
  const first = new HostBackups(join(directory, "first"));
  assert.deepEqual(await first.keys(), [], "a host that sealed nothing has no backup key to give");
  const inState = await first.put(meta, bytes);
  await first.setStorage({ kind: "filesystem", directory: folder });
  const one = await first.put({ ...meta, sessionId: "s2" }, bytes);
  const two = await first.put({ ...meta, sessionId: "s3", conversationOnly: true }, bytes);
  const keys = await first.keys();
  assert.equal(keys.length, 1);
  const index = backupIndexName(backupKeyId(Buffer.from(keys[0]!.key, "base64url")));
  assert.deepEqual((await readdir(folder)).sort(), [`${one.id}.json`, `${two.id}.json`, index].sort(), "the list of what a host saved there is kept beside it");
  assert.ok(!(await readFile(join(folder, index))).includes(Buffer.from("Fix the parser")), "and sealed with the same key");

  const second = new HostBackups(join(directory, "second"));
  await assert.rejects(second.bring(), /own state/);
  await second.setStorage({ kind: "filesystem", directory: folder });
  assert.deepEqual(await second.bring(), { keys: 0, found: 0, added: 0, refused: 0 }, "without the key, a host finds nothing it can read");
  await assert.rejects(second.keep([{ key: "short", madeAt: keys[0]!.madeAt }]), (error: unknown) => error instanceof RunnerError && error.status === 400);
  assert.deepEqual(await second.keep(keys), keys);
  assert.deepEqual(await second.keep(keys), keys, "a key is kept once");
  assert.deepEqual(await second.bring(), { keys: 1, found: 2, added: 2, refused: 0 });
  assert.deepEqual(await second.bring(), { keys: 1, found: 2, added: 0, refused: 0 }, "bringing them in again adds nothing");
  assert.deepEqual((await second.list()).map(item => item.sessionId), ["s3", "s2"], "the one its first host kept in its own state stays lost with it");
  assert.deepEqual(Buffer.from((await second.read(one.id))!.bytes), bytes);
  assert.equal(await second.read(inState.id), undefined);

  await second.put({ ...meta, sessionId: "s4" }, bytes);
  const both = await second.keys();
  assert.deepEqual([both.length, both[1]], [2, keys[0]], "a host gives its own key and the ones it was given");
  assert.equal(await second.remove(two.id), true);
  assert.equal(await first.read(two.id).catch((error: unknown) => (error as RunnerError).status), 410, "a host that brought one in removes its file where it was saved");

  const third = new HostBackups(join(directory, "third"));
  await third.setStorage({ kind: "filesystem", directory: folder });
  await third.keep(both);
  assert.deepEqual(await third.bring(), { keys: 2, found: 2, added: 2, refused: 0 }, "and from the list it was in, so a host brought in later doesn't list it");
  assert.deepEqual((await third.list()).map(item => item.sessionId).sort(), ["s2", "s4"]);

  await first.setStorage({ kind: "filesystem", directory: join(directory, "elsewhere") });
  await assert.rejects(first.read(one.id), /saved in another folder than the one set on this host now/, "a backup is read from the folder it was saved in, not from another one set since");
  assert.equal(await first.remove(one.id), true, "and removed from the host's list all the same, leaving the file where it was");
  assert.ok((await readdir(folder)).includes(`${one.id}.json`));
  await writeFile(join(folder, index), sealBackup(new Uint8Array(32), index, Buffer.from("{}")));
  const fourth = new HostBackups(join(directory, "fourth"));
  await fourth.setStorage({ kind: "filesystem", directory: folder });
  await fourth.keep(both);
  assert.deepEqual(await fourth.bring(), { keys: 2, found: 1, added: 1, refused: 1 }, "a list put in its place by anyone without the key is refused, and the other keys' lists still brought in");
  assert.deepEqual((await fourth.list()).map(item => item.sessionId), ["s4"]);

  const many = new HostBackups(join(directory, "many"));
  const others = Array.from({ length: backupLimits.keys }, (_, index) => ({ key: Buffer.alloc(32, index + 1).toString("base64url"), madeAt: "2026-12-01T10:00:00.000Z" }));
  await many.keep(others.slice(0, 40));
  await many.keep(others.slice(40));
  await many.put({ ...meta, sessionId: "s6" }, bytes);
  const given = await many.keys();
  assert.equal(given.length, backupLimits.keys, "a person's backup holds at most so many keys");
  assert.deepEqual([given.at(-1), given.some(item => item.key === others[0]!.key)], [others.at(-1), false], "the host's own and the newest it was given");

  const objects = new Map<string, Buffer>();
  const provider: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (init?.method === "PUT") { objects.set(path, Buffer.from(init.body as Uint8Array)); return new Response(null, { status: 200 }); }
    if (init?.method === "DELETE") { objects.delete(path); return new Response(null, { status: 204 }); }
    const found = objects.get(path);
    return found ? new Response(new Uint8Array(found), { status: 200, headers: { "content-length": String(found.length) } }) : new Response(null, { status: 404 });
  };
  const bucket = { kind: "s3", bucket: "team-backups", region: "eu-west-1", endpoint: "https://storage.example.com", prefix: "pikibun/ana" };
  const lost = new HostBackups(join(directory, "lost"), provider);
  await lost.setStorage({ ...bucket, accessKeyId: "AKIALOST", secretAccessKey: "lost" });
  const inBucket = await lost.put({ ...meta, sessionId: "s5" }, bytes);
  const lostKeys = await lost.keys();
  assert.ok([...objects.keys()].every(path => path.startsWith("/team-backups/pikibun/ana/")) && objects.size === 2);
  const restored = new HostBackups(join(directory, "restored"), provider);
  await restored.setStorage({ ...bucket, accessKeyId: "AKIANEW", secretAccessKey: "new" });
  await restored.keep(lostKeys);
  assert.deepEqual(await restored.bring(), { keys: 1, found: 1, added: 1, refused: 0 }, "and so does a bucket, reached with another access key");
  assert.deepEqual(Buffer.from((await restored.read(inBucket.id))!.bytes), bytes);
});

test("a host records whose backup key each is from what the hosts that gave it say, believing each about its own", bounded, async t => {
  const directory = await temporary(t);
  const [me, desk, attic, cellar] = [identity("m"), identity("d"), identity("a"), identity("c")];
  const key = (seed: number) => ({ key: Buffer.alloc(32, seed).toString("base64url"), madeAt: "2026-12-01T10:00:00.000Z" });
  const id = (seed: number) => backupKeyId(Buffer.alloc(32, seed));
  assert.equal(await backupKeyIdOf(key(1)), id(1), "the app names a key as a host does");
  const backups = new HostBackups(join(directory, "host"));
  assert.deepEqual(await backups.held(me), { keys: [], hosts: { [me]: null } });
  await backups.keep([key(1), key(2)], { from: desk, device: me, hosts: { [desk]: id(1), [attic]: id(2), [me]: id(9) } });
  assert.deepEqual((await backups.held(me)).hosts, { [desk]: id(1), [attic]: id(2), [me]: null }, "what another host says of this one is left out");
  await backups.keep([key(3)], { from: cellar, device: me, hosts: { [cellar]: null, [desk]: id(3), [attic]: null } });
  assert.deepEqual((await backups.held(me)).hosts, { [desk]: id(1), [attic]: id(2), [cellar]: null, [me]: null }, "a host is believed about its own key, and not over what its own host said");
  await backups.keep([], { from: desk, device: me, hosts: { [desk]: id(4) } });
  assert.equal((await backups.held(me)).hosts[desk], id(4), "a host that made its key since says so");
  assert.deepEqual((await backups.keys()).map(item => item.key), [key(1), key(2), key(3)].map(item => item.key), "and the keys only grow");
  await backups.put({ sessionId: "s1", workspace: identity("w"), owner: identity("p"), title: "t", createdAt: "2026-12-01T10:00:00.000Z", from: me }, Buffer.from("{}"));
  assert.equal((await backups.held(me)).hosts[me], await backups.ownKeyId());
});

test("pikibun mesh storage shows and sets where a host saves backups", bounded, async t => {
  const directory = await temporary(t);
  const said: string[] = [];
  const mesh = (...args: string[]) => meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { said.push(text); });
  const last = () => said.splice(0).join("");
  await mesh("create", "Team");
  last();
  await mesh("storage");
  assert.match(last(), /in its own state\.\nThey are lost with this host's state/);
  await mesh("backups");
  assert.match(last(), /keeps no backup/);
  const folder = join(directory, "kept");
  await mesh("storage", "folder", folder);
  const set = last();
  assert.match(set, new RegExp(`in the folder ${folder.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`));
  assert.match(set, /Each is sealed with this host's backup key[^]*a backup of you made on it[^]*Without such a backup they are lost with this host's state/, "a host says what is lost with it");
  await mesh("backups", "bring");
  assert.match(last(), /with 0 backup keys: 0 backups listed there, 0 of them new to this host\.\nA backup of you made on the host that saved them holds its key/);
  await assert.rejects(mesh("storage", "folder", "relative"), /absolute/);
  await assert.rejects(mesh("storage", "s3", "bucket"), /access key/);
  await mesh("storage", "host");
  assert.match(last(), /in its own state/);
});

test("a session's owner moves it to another host, which makes it again from what the first sent, and the first archives its own", restores, async t => {
  const [ana, bo, phone, cy] = await Promise.all([host(t, "Ana's host", "sandboxed"), host(t, "Bo's host", "sandboxed"), host(t, "Bo's other device"), host(t, "Cy's host")]);
  await enrols(bo, phone);
  const ws = await ana.logs.foundWorkspace("Team");
  await joins(ana, ws, bo, "collaborator");
  await joins(ana, ws, cy, "member");
  await ana.sessions.share(ws, true);
  await until(async () => (await ana.logs.store.user(bo.person))?.devices.length, count => count === 2, "the first host learning of the mover's two devices");
  const at = (mesh: Host) => mesh.address();
  const view = async (mesh: Host, id: string) => ((await phone.sessions.actAt(at(mesh), id, "view", {})).body as { view: SessionView }).view;

  const id = sessionId();
  await phone.sessions.startAt(at(ana), { workspace: ws, session: id, title: "Write the notes", model: faux });
  assert.equal((await phone.sessions.actAt(at(ana), id, "submit", { content: "TEST_WRITE notes.txt\nwritten before the move", requestId: "one" })).status, 200);
  await until(() => view(ana, id), found => !found.busy && /Deterministic test provider result/.test(texts(found)), "the session writing its file");

  const refusedBy = async (asker: Host, body: unknown) => { const answer = await asker.sessions.actAt(at(ana), id, "handover", body).catch((error: unknown) => error); return answer instanceof MeshError ? [answer.status, answer.message] : [(answer as { status: number }).status, (answer as { body: { error?: string } }).body.error]; };
  assert.equal((await refusedBy(cy, { to: bo.device }))[0], 403, "only a session's owner sets it aside");
  assert.deepEqual(await refusedBy(phone, { to: ana.device }), [400, "This session is on that host already"]);
  assert.deepEqual(await refusedBy(phone, { to: identity("x") }), [404, "That isn't a host of a member of this session's workspace"]);
  assert.equal((await refusedBy(phone, { to: bo.device, more: 1 }))[0], 400);

  const set = await phone.sessions.actAt(at(ana), id, "handover", { to: bo.device });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const parcel = set.body as { parcel: string; sha256: string; size: number; host: string };
  assert.deepEqual([parcel.host, /^[A-Za-z0-9_-]{22}$/.test(parcel.parcel), parcel.size > 1000], [ana.device, true, true]);
  await assert.rejects(cy.endpoint.ask(at(ana), { type: "parcel", person: cy.person, id: parcel.parcel }, "session"), refused(404), "what was set aside for one host is given to no other");

  const moved = sessionId();
  const start = { workspace: ws, session: moved, title: "Write the notes, on Bo's host", model: faux, from: { host: ana.device, parcel: parcel.parcel, sha256: parcel.sha256, size: parcel.size } };
  await assert.rejects(phone.sessions.startAt(at(bo), { ...start, session: sessionId(), from: { ...start.from, sha256: identity("z") } }), refused(502, /isn't what it said/));
  const made = await phone.sessions.startAt(at(bo), start);
  assert.deepEqual([made.id, made.owner, made.title], [moved, bo.person, "Write the notes, on Bo's host"]);

  const there = await view(bo, moved);
  assert.match(texts(there), /TEST_WRITE notes\.txt/, "the conversation came with it");
  assert.equal((await phone.sessions.actAt(at(bo), moved, "submit", { content: "TEST_READ notes.txt", requestId: "two" })).status, 200);
  await until(() => view(bo, moved), found => !found.busy && /written before the move/.test(texts(found)), "the moved session reading the file it wrote on the first host");
  const binding = JSON.parse(await readFile(join(bo.directory, "mesh", "runner", "sessions", moved, "binding.json"), "utf8")) as { session: Record<string, unknown> };
  assert.deepEqual([binding.session.workspaceId, binding.session.ownerId, binding.session.connectorId, binding.session.connectorOwnerId], [ws, bo.person, bo.device, bo.person]);

  const left = (await phone.sessions.listAt(at(ana), ws)).sessions.find(item => item.id === id);
  assert.equal(left?.archived, true, "the first host archived its own once the other said it arrived");
  const activity = (await phone.sessions.actAt(at(ana), id, "activity", {})).body as { events: { action: string; detail: Record<string, unknown> }[] };
  assert.deepEqual(activity.events.find(event => event.action === "session.moved")?.detail, { to: bo.device, session: moved });
  const arrived = (await phone.sessions.actAt(at(bo), moved, "activity", {})).body as { events: { action: string; detail: Record<string, unknown> }[] };
  assert.deepEqual(arrived.events.find(event => event.action === "session.received")?.detail, { from: ana.device, session: id });
  await assert.rejects(phone.sessions.startAt(at(bo), { ...start, session: sessionId() }), refused(404), "what was set aside is given once");
  assert.equal((await refusedBy(phone, { to: bo.device }))[0], 409, "and an archived session is moved nowhere");
});

test("a session's owner backs it up to their own host, which keeps it and makes a session from it again", restores, async t => {
  const [ana, bo, phone] = await Promise.all([host(t, "Ana's host", "sandboxed"), host(t, "Bo's host", "sandboxed"), host(t, "Bo's other device")]);
  await enrols(bo, phone);
  const ws = await ana.logs.foundWorkspace("Team");
  await joins(ana, ws, bo, "collaborator");
  await ana.sessions.share(ws, true);
  await until(async () => (await ana.logs.store.user(bo.person))?.devices.length, count => count === 2, "the first host learning of the owner's two devices");
  const at = (mesh: Host) => mesh.address();
  const view = async (mesh: Host, id: string) => ((await phone.sessions.actAt(at(mesh), id, "view", {})).body as { view: SessionView }).view;
  const own = async (action: Parameters<typeof askOwn>[3], body?: unknown) => { const answer = await askOwn(phone.endpoint, bo.person, at(bo), action, body, { timeoutMs: 120_000 }); return [answer.status, answer.body] as const; };

  const id = sessionId();
  await phone.sessions.startAt(at(ana), { workspace: ws, session: id, title: "Draft the plan", model: faux });
  assert.equal((await phone.sessions.actAt(at(ana), id, "submit", { content: "TEST_WRITE plan.txt\nthe plan as it stood", requestId: "one" })).status, 200);
  await until(() => view(ana, id), found => !found.busy && /Deterministic test provider result/.test(texts(found)), "the session writing its file");

  const here = await phone.sessions.actAt(at(ana), id, "backup", {});
  assert.deepEqual([here.status, (here.body as { error: string }).error], [403, "A host keeps backups for its own person: name one of your own hosts to send this session's to"]);
  const elsewhere = await phone.sessions.actAt(at(ana), id, "backup", { to: ana.device });
  assert.equal(elsewhere.status, 403, "a session on someone else's host is backed up to its owner's host, not kept there");
  const set = await phone.sessions.actAt(at(ana), id, "backup", { to: bo.device });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const parcel = set.body as { parcel: string; sha256: string; size: number; host: string };

  assert.deepEqual(await own("backups"), [200, { backups: [], storage: { kind: "host" } }]);
  const taken = await own("backup-take", parcel);
  assert.equal(taken[0], 200, JSON.stringify(taken[1]));
  const backup = (taken[1] as { backup: { id: string; sessionId: string; workspace: string; owner: string; title: string; size: number; sha256: string; from: string; storage: string } }).backup;
  assert.deepEqual([backup.sessionId, backup.workspace, backup.owner, backup.title, backup.size, backup.sha256, backup.from, backup.storage], [id, ws, bo.person, "Draft the plan", parcel.size, parcel.sha256, ana.device, "host"]);
  assert.equal((await own("backup-take", parcel))[0], 404, "what was set aside is taken once");
  assert.deepEqual(((await own("backups"))[1] as { backups: { id: string }[] }).backups.map(item => item.id), [backup.id]);
  const keys = await bo.sessions.backups.keys();
  assert.deepEqual([keys.length, await own("backup-keys")], [1, [200, { keys, hosts: { [bo.device]: backupKeyId(Buffer.from(keys[0]!.key, "base64url")) } }]],
    "a host gives its person's devices the backup key it sealed their backups with, for their own backup, and says it is its own");
  assert.equal((await phone.sessions.listAt(at(ana), ws)).sessions.find(item => item.id === id)?.archived, undefined, "a backup leaves the session as it was");

  const handed = await own("backup-hand", { id: backup.id, to: bo.device });
  assert.equal(handed[0], 200, JSON.stringify(handed[1]));
  const again = handed[1] as { parcel: string; sha256: string; size: number; host: string; session: string };
  assert.deepEqual([again.host, again.session, again.sha256], [bo.device, id, parcel.sha256]);
  const restored = sessionId();
  await phone.sessions.startAt(at(bo), { workspace: ws, session: restored, title: "The plan, restored", model: faux, from: { host: again.host, parcel: again.parcel, sha256: again.sha256, size: again.size } });
  assert.equal((await phone.sessions.actAt(at(bo), restored, "submit", { content: "TEST_READ plan.txt", requestId: "two" })).status, 200);
  await until(() => view(bo, restored), found => !found.busy && /the plan as it stood/.test(texts(found)), "the restored session reading the file its backup held");

  assert.deepEqual(await own("backup-remove", { id: backup.id }), [200, { removed: true }]);
  assert.equal((await own("backup-hand", { id: backup.id, to: bo.device }))[0], 404);
  assert.deepEqual(await own("host-storage"), [200, { storage: { kind: "host" } }]);
  assert.equal((await own("host-storage", { storage: { kind: "ftp" } }))[0], 400);
});

test("a host without the sandbox sends a session's conversation and takes no session from another", sessions, async t => {
  const [ana, bo, phone] = await Promise.all([host(t, "Ana's host", true), host(t, "Bo's host", true), host(t, "Bo's other device")]);
  await enrols(bo, phone);
  const ws = await ana.logs.foundWorkspace("Team");
  await joins(ana, ws, bo, "collaborator");
  await ana.sessions.share(ws, true);
  await until(async () => (await ana.logs.store.user(bo.person))?.devices.length, count => count === 2, "the first host learning of the owner's two devices");
  const id = sessionId();
  await phone.sessions.startAt(ana.address(), { workspace: ws, session: id, title: "Talk it over", model: faux });
  const set = await phone.sessions.actAt(ana.address(), id, "handover", { to: bo.device, conversationOnly: true });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const parcel = set.body as { parcel: string; sha256: string; size: number; host: string };
  await assert.rejects(phone.sessions.startAt(bo.address(), { workspace: ws, session: sessionId(), title: "Talk it over", model: faux, from: { host: ana.device, parcel: parcel.parcel, sha256: parcel.sha256, size: parcel.size } }),
    refused(409, /Linux host with the sandbox/));
  assert.equal((await phone.sessions.listAt(ana.address(), ws)).sessions.find(item => item.id === id)?.archived, undefined, "a move that was refused leaves the session where it was, as it was");
  const taken = await askOwn(phone.endpoint, bo.person, bo.address(), "backup-take", parcel, { timeoutMs: 60_000 });
  assert.equal(taken.status, 200, "and a host without the sandbox still keeps a backup: " + JSON.stringify(taken.body));
  assert.equal((taken.body as { backup: { conversationOnly?: boolean } }).backup.conversationOnly, true);
});

test("the app backs a session up to its person's host, restores it, and moves it to another host", restores, async t => {
  const [first, second] = await Promise.all([host(t, "First host", "sandboxed"), host(t, "Second host", "sandboxed")]);
  const ana = await app(t, "Ana's phone");
  await ana.client.enrol(await first.logs.enrolCode());
  const code = decodeMeshCode(await first.logs.enrolCode());
  assert.ok(code?.kind === "enrol");
  await second.logs.enrolWith(code);
  const ws = await first.logs.foundWorkspace("Team");
  await until(async () => { await ana.client.sync(); await second.sync(); return ana.client.ownHosts(); }, hosts => hosts.length === 2 && hosts.every(item => item.address), "the app knowing where both of its person's hosts are reached");
  await until(async () => { await ana.client.sync(); return ana.client.workspaces(); }, found => found.some(item => item.id === ws), "the app keeping the workspace");
  await until(async () => (await second.logs.workspaces()).length, count => count === 1, "the second host keeping the workspace");
  const post = <T>(path: string, body: unknown = {}) => ana.api<T>(path, { method: "POST", body });
  const texted = async (session: string) => (await ana.api<{ view: SessionView }>(`/api/sessions/${session}/view`)).view;

  const models = await until(() => ana.api<{ models: ModelDefinition[] }>(`/api/workspaces/${ws}/models`), found => found.models.length === 2, "both hosts offering their model");
  const on = (device: string) => models.models.find(model => model.connectorId === device)!;
  const rows = (await ana.api<{ connectors: MeshHost[] }>("/api/connectors")).connectors;
  assert.deepEqual(rows.map(row => row.capabilities.hostMigration), [true, true], "a Linux host with the sandbox takes sessions moved to it");
  const made = (await post<{ session: SessionRecord }>("/api/sessions", { workspaceId: ws, modelId: on(first.device).id, title: "Keep the notes" })).session;
  await post(`/api/sessions/${made.id}/submit`, { content: "TEST_WRITE notes.txt\nkept through the door", requestId: "one" });
  await until(() => texted(made.id), view => !view.busy && /Deterministic test provider result/.test(texts(view)), "the session writing its file");

  assert.deepEqual(await ana.api(`/api/sessions/${made.id}/backups`), { backups: [], enabled: true, conversationOnlySupported: true });
  await assert.rejects(post(`/api/sessions/${made.id}/backup`, { everything: true }), declined(400, "invalid_input"));
  const backup = (await post<{ backup: { id: string; sessionId: string; size: number; connectorId: string; conversationOnly?: boolean } }>(`/api/sessions/${made.id}/backup`)).backup;
  assert.deepEqual([backup.sessionId, backup.connectorId, backup.size > 1000, backup.conversationOnly], [made.id, first.device, true, undefined], "a session on its owner's own host is backed up there");
  const brief = (await post<{ backup: { id: string; conversationOnly?: boolean } }>(`/api/sessions/${made.id}/backup`, { conversationOnly: true })).backup;
  assert.equal(brief.conversationOnly, true);
  const listed = await ana.api<{ backups: { id: string }[] }>(`/api/sessions/${made.id}/backups`);
  assert.deepEqual(listed.backups.map(item => item.id).sort(), [backup.id, brief.id].sort());
  const passphrase = "correct horse battery staple";
  const personal = await post<{ backup: string; holds: { backupKeys: number } }>("/api/me/backup", { passphrase, recoveryCode: await first.logs.savedRecovery() });
  assert.equal(personal.holds.backupKeys, 2, "a person's backup made in the app holds the backup key their host sealed their sessions' backups with, and the other host's, made as it was asked");
  const held = new Set((await openPersonBackup(personal.backup, passphrase)).backupKeys?.map(item => item.key));
  assert.ok((await first.sessions.backups.keys()).every(item => held.has(item.key)));

  await assert.rejects(post(`/api/sessions/${made.id}/backups/${"x".repeat(22)}/restore`), declined(404, "not_found"));
  const restored = await post<{ session: SessionRecord; restore: { status: string; sourceSessionId: string; backupId: string; targetSessionId: string } }>(`/api/sessions/${made.id}/backups/${backup.id}/restore`, { title: "The notes again" });
  assert.deepEqual(restored.restore, { status: "completed", sourceSessionId: made.id, backupId: backup.id, targetSessionId: restored.session.id });
  assert.deepEqual([restored.session.title, restored.session.connectorId, restored.session.id === made.id], ["The notes again", first.device, false], "a backup becomes a new session, on the host the first is on");
  await post(`/api/sessions/${restored.session.id}/submit`, { content: "TEST_READ notes.txt", requestId: "two" });
  await until(() => texted(restored.session.id), view => !view.busy && /kept through the door/.test(texts(view)), "the restored session reading the file its backup held");

  assert.deepEqual(await ana.api(`/api/sessions/${made.id}/migrations`), { migrations: [] });
  await assert.rejects(post(`/api/sessions/${made.id}/migrate`, { modelId: on(first.device).id }), declined(400, "invalid_input", /on that host already/));
  await assert.rejects(post(`/api/sessions/${made.id}/migrations/m1/cancel`), declined(410, "gone", /one step/));
  const moved = await post<{ session: SessionRecord; migration: { status: string; sourceSessionId: string; targetSessionId: string; sourceConnectorId: string; targetConnectorId: string } }>(
    `/api/sessions/${made.id}/migrate`, { modelId: on(second.device).id, requestId: "move" });
  assert.deepEqual({ ...moved.migration, id: "" }, { id: "", status: "completed", sourceSessionId: made.id, targetSessionId: moved.session.id, sourceConnectorId: first.device, targetConnectorId: second.device });
  assert.deepEqual([parseMeshSessionName(moved.session.id)?.host, moved.session.title], [second.device, "Keep the notes"]);
  await post(`/api/sessions/${moved.session.id}/submit`, { content: "TEST_READ notes.txt", requestId: "three" });
  await until(() => texted(moved.session.id), view => !view.busy && /kept through the door/.test(texts(view)), "the moved session reading its file on the second host");
  assert.equal((await ana.api<{ session: SessionRecord }>(`/api/sessions/${made.id}`)).session.status, "archived", "and the first is archived on the host it left");
});
