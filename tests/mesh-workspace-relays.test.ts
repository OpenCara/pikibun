import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { meshMain } from "../apps/runner/src/mesh-cli.js";
import { ApiError } from "../packages/client/src/api.js";
import { createMeshDoor } from "../packages/client/src/mesh-api.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { decodeMeshCode } from "../packages/shared/src/mesh.js";
import { MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { followsPolicy, parseWorkspaceRelays, PIKIBUN_RELAY, relayPolicy, WORKSPACE_RELAYS_SETTING, workspaceRelaysProblem, workspaceRelaysValue } from "../packages/shared/src/mesh-relays.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import { RelayFollower } from "../packages/shared/src/mesh-relay-policy.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000 } as const;
const RELAY = "http://127.0.0.1:9/";
const OTHER = "http://127.0.0.1:19/";

setTimeout(() => { process.stderr.write("tests/mesh-workspace-relays.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-workspace-relays.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

async function temporary(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-workspace-relays-")));
  if (process.platform !== "win32") await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string): Promise<Host> {
  const directory = await temporary(t);
  const mesh = await HostMesh.start(directory, { ...loopback, name });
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

async function joins(owner: Host, workspace: string, member: Host, role: "admin" | "member"): Promise<void> {
  const code = decodeMeshCode(await owner.logs.inviteCode(workspace, role));
  assert.ok(code?.kind === "join");
  await member.logs.join(code);
  await until(() => owner.logs.members(workspace), members => members.some(item => item.person === member.person && item.devices > 0), `${role} joining`);
}

async function run(directory: string, ...args: string[]): Promise<string> {
  let output = "";
  await meshMain([...args, "--state-dir", directory, "--relay", "none", "--bind", "127.0.0.1:0"], text => { output += text; }, 20_000);
  return output;
}

test("a workspace's relays are a list of relays' addresses, and a device's are those its workspaces name, all of them where they differ", () => {
  assert.deepEqual(parseWorkspaceRelays({ relays: ["relay.example.com", "https://relay.example.com/", "http://10.0.0.2:3340"] }), ["https://relay.example.com/", "http://10.0.0.2:3340/"]);
  for (const invalid of [{ relays: [] }, { relays: ["https://euc1-1.relay.n0.iroh.link./"] }, { relays: ["ftp://x"] }, { relays: ["https://x/path"] }, { relays: "https://x" }, { relays: ["https://x"], more: 1 },
    { relays: Array.from({ length: 9 }, (_, index) => `https://relay${index}.example.com`) }, null, ["https://x"]]) {
    assert.equal(parseWorkspaceRelays(invalid), undefined, JSON.stringify(invalid));
  }
  assert.match(workspaceRelaysProblem([])!, /at least one/);
  assert.match(workspaceRelaysProblem(["https://use1-1.relay.n0.iroh.link./"])!, /iroh's public relays/);
  assert.equal(workspaceRelaysProblem(["relay.example.com"]), undefined);
  assert.deepEqual(workspaceRelaysValue(["relay.example.com", "https://relay.example.com"]), { relays: ["https://relay.example.com/"] });

  assert.equal(relayPolicy([]), undefined, "no workspace names relays: each device uses its own");
  const team = { workspace: "a", name: "Team", relays: ["https://relay.example.com/"] };
  const play = { workspace: "b", name: "Play", relays: [PIKIBUN_RELAY, "http://10.0.0.2:3340/"] };
  assert.deepEqual(relayPolicy([team, { ...team, workspace: "c", name: "Same" }]), { relays: ["https://relay.example.com/"], from: [team, { ...team, workspace: "c", name: "Same" }], conflict: false });
  const both = relayPolicy([team, play])!;
  assert.deepEqual([both.relays, both.conflict], [["https://relay.example.com/", PIKIBUN_RELAY, "http://10.0.0.2:3340/"], true], "where they differ, all of them, and the device says so");
  const browser = relayPolicy([play], { browser: true })!;
  assert.deepEqual([browser.relays, browser.unusable], [[], [PIKIBUN_RELAY, "http://10.0.0.2:3340/"]], "a browser leaves out what it can't use");
  assert.equal(followsPolicy("https://relay.example.com", team), true);
  assert.equal(followsPolicy("https://euc1-1.relay.n0.iroh.link./", team), false);
  assert.equal(followsPolicy(undefined, team), false);
});

test("a check asked for while another runs runs once more after it, so a change it came too late for isn't left for the next tick", async () => {
  let relays: string[] | undefined;
  let opened: "none" | string[] = "none";
  let release = () => {};
  const reopens: string[][] = [];
  const endpoint = {
    relays: () => opened,
    reopen: async (next: "none" | string[]) => { reopens.push(next === "none" ? [] : [...next]); if (reopens.length === 1) await new Promise<void>(resolve => { release = resolve; }); opened = next; return true; },
  };
  const logs = {
    workspaces: async () => [{ id: "w1", name: "Team", role: "owner" }],
    store: { workspace: async () => ({ settings: relays ? { [WORKSPACE_RELAYS_SETTING]: { relays } } : {} }) },
  };
  const follower = new RelayFollower(endpoint as never, logs as never, { own: () => "none" });
  relays = [RELAY];
  const first = follower.check();
  await until(async () => reopens.length, count => count === 1, "the first pass reopening");
  relays = [OTHER];
  const second = follower.check();
  assert.equal(follower.check(), second, "checks asked for meanwhile share the one pass after it");
  release();
  assert.deepEqual((await first).relays, [RELAY]);
  assert.deepEqual((await second).relays, [OTHER]);
  assert.deepEqual(reopens, [[RELAY], [OTHER]]);
  assert.deepEqual(endpoint.relays(), [OTHER]);
});

test("the follower's next tick waits for a pass queued behind its own, and retries soon where that one found the endpoint busy", async t => {
  let relays = [RELAY];
  let opened: "none" | string[] = "none";
  let release = () => {};
  const reopens: { at: number; relays: "none" | string[] }[] = [];
  const endpoint = {
    relays: () => opened,
    reopen: async (next: "none" | string[]) => {
      reopens.push({ at: Date.now(), relays: next });
      if (reopens.length === 1) await new Promise<void>(resolve => { release = resolve; });
      if (reopens.length === 2) return false;
      opened = next;
      return true;
    },
  };
  const logs = { workspaces: async () => [{ id: "w1", name: "Team", role: "owner" }], store: { workspace: async () => ({ settings: { [WORKSPACE_RELAYS_SETTING]: { relays } } }) } };
  const follower = new RelayFollower(endpoint as never, logs as never, { own: () => "none", everyMs: 120_000 });
  t.after(() => follower.stop());
  follower.start();
  await until(async () => reopens.length, count => count === 1, "the timer's pass reopening");
  relays = [OTHER];
  void follower.check();
  release();
  await until(async () => reopens.length, count => count === 2, "the queued pass finding the endpoint busy");
  await until(async () => reopens.length, count => count === 3, "the retry", 200);
  assert.ok(reopens[2]!.at - reopens[1]!.at < 10_000, "five seconds later, not at the next tick");
  assert.deepEqual(endpoint.relays(), [OTHER]);
});

test("a workspace's owners and admins name its relays, and every member's host and app takes them in place of its own, and leaves them when they are taken away", { timeout: 180_000 }, async t => {
  const [a, b, c] = await Promise.all([host(t, "Owner's host"), host(t, "Member's host"), host(t, "Outsider")]);
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, b, "member");
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name: "Owner's app", relays: "none", bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  assert.equal(await client.enrol(await a.logs.enrolCode()), a.person);
  await until(async () => { await client.sync(); return client.logs.store.workspace(ws); }, state => state !== undefined, "the app holding the workspace");
  await assert.rejects(b.logs.setWorkspace(ws, WORKSPACE_RELAYS_SETTING, { relays: [RELAY] }), (error: unknown) => error instanceof MeshError && error.status === 403, "a member names no relays");
  assert.match(await run(a.directory, "relays", "Team"), /^It names no relays: each member's devices use the relays their person chose, or iroh's public relays\.\n/);

  assert.match(await run(a.directory, "relays", "Team", RELAY), /^Every device of its members is reached through the private relay 127\.0\.0\.1:9 from when it hears of this/);
  await assert.rejects(run(a.directory, "relays", "Team", "https://aps1-1.relay.n0.iroh.link./"), /iroh's public relays/);
  await until(async () => { await client.logs.syncWith(a.address()); return client.logs.store.workspace(ws); }, state => state?.settings[WORKSPACE_RELAYS_SETTING] !== undefined, "the app hearing of it");
  await until(async () => { await b.logs.syncWith(a.address()); return b.logs.store.workspace(ws); }, state => state?.settings[WORKSPACE_RELAYS_SETTING] !== undefined, "the member's host hearing of it");

  const owner = await a.followRelays();
  assert.deepEqual([owner.relays, owner.policy?.from.map(item => item.name)], [[RELAY], ["Team"]], "the owner's own host takes them");
  assert.deepEqual(a.endpoint.relays(), [RELAY]);
  assert.deepEqual((await b.followRelays()).relays, [RELAY]);
  assert.deepEqual(b.endpoint.relays(), [RELAY], "and so does a member's");
  assert.deepEqual((await c.followRelays()).relays, "none", "someone outside the workspace keeps their own");
  assert.match(await run(a.directory, "relays", "Team"), /^Every device of its members is reached through the private relay 127\.0\.0\.1:9\.\n/);
  assert.deepEqual((await client.followRelays()).relays, [RELAY]);
  assert.deepEqual(client.relays(), [RELAY], "an app takes them too");
  assert.equal(await client.useRelays("none"), "workspace", "and its own choice waits until no workspace names relays");
  assert.deepEqual(client.relays(), [RELAY]);

  const door = createMeshDoor({ client, askMs: 5_000 });
  const seen = await door.api<{ relays: string[]; manages: boolean; hosts: { name: string; follows: boolean }[] }>(`/api/workspaces/${ws}/relays`);
  assert.deepEqual([seen.relays, seen.manages, seen.hosts.map(item => item.name).sort()], [[RELAY], true, ["Member's host", "Owner's host"]]);
  assert.deepEqual((await door.api<{ policy: { relays: string[] } | null }>("/api/relays/workspaces")).policy?.relays, [RELAY]);
  await assert.rejects(door.api(`/api/workspaces/${ws}/relays`, { method: "PUT", body: { relays: ["ftp://nowhere"] } }), (error: unknown) => error instanceof ApiError && error.status === 400);
  const cleared = await door.api<{ relays: string[] }>(`/api/workspaces/${ws}/relays`, { method: "PUT", body: { relays: null } });
  assert.deepEqual(cleared.relays, []);
  assert.deepEqual((await client.followRelays()).relays, "none", "with none named any more, the app goes back to its own choice");

  const other = await a.logs.foundWorkspace("Play");
  await a.logs.setWorkspace(other, WORKSPACE_RELAYS_SETTING, { relays: [OTHER] });
  const both = await a.followRelays();
  assert.deepEqual([both.relays, both.policy?.conflict], [[OTHER, RELAY], true], "a host in two workspaces that name different relays uses both");
  assert.match(await run(a.directory, "relays", "Team", "--clear"), /^Its members' devices use the relays their person chose again/);
  assert.deepEqual((await a.followRelays()).relays, [OTHER], "and leaves one taken away");
  await a.logs.setWorkspace(other, WORKSPACE_RELAYS_SETTING, null);
  assert.deepEqual((await a.followRelays()).relays, "none", "and its own once no workspace names any");
});
