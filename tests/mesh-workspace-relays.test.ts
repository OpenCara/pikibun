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
import { DEFAULT_WORKSPACE_RELAYS, followsPolicy, IROH_RELAYS, parseWorkspaceRelays, PIKIBUN_RELAY, PUBLIC_RELAYS, relayPolicy, relayProblem, WORKSPACE_RELAYS_SETTING, workspaceRelaysOf, workspaceRelaysProblem, workspaceRelaysValue } from "../packages/shared/src/mesh-relays.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";
import type { MeshRelays, MeshTransport } from "../packages/shared/src/mesh-transport.js";
import { plainRelays, relayAnswers, RelayFollower, type RelayFollowerOptions } from "../packages/shared/src/mesh-relay-policy.js";
import { pageAllowed } from "../packages/mesh-wasm/src/browser-peer.js";

const loopback = { relays: "none", bind: "127.0.0.1:0", syncMs: 3_600_000, localRelays: true, relayChangeMs: 0 } as const;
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
  assert.deepEqual(parseWorkspaceRelays({ relays: [] }), [], "a workspace may name no relay");
  for (const invalid of [{ relays: ["https://euc1-1.relay.n0.iroh.link./"] }, { relays: ["ftp://x"] }, { relays: ["https://x/path"] }, { relays: "https://x" }, { relays: ["https://x"], more: 1 },
    { relays: Array.from({ length: 9 }, (_, index) => `https://relay${index}.example.com`) }, null, ["https://x"]]) {
    assert.equal(parseWorkspaceRelays(invalid), undefined, JSON.stringify(invalid));
  }
  assert.equal(workspaceRelaysProblem([]), undefined, "naming none is a choice too: its members' devices then use iroh's public relays");
  assert.deepEqual(workspaceRelaysOf(undefined), { relays: [PIKIBUN_RELAY], chosen: false }, "a workspace that chose nothing names relay.pikibun.com");
  assert.deepEqual(workspaceRelaysOf(null), { relays: [...DEFAULT_WORKSPACE_RELAYS], chosen: false });
  assert.deepEqual(workspaceRelaysOf({ relays: ["ftp://x"] }), { relays: [PIKIBUN_RELAY], chosen: false }, "and so does one whose setting can't be read");
  assert.deepEqual(workspaceRelaysOf({ relays: [] }), { relays: [], chosen: true }, "one that removed it names none");
  assert.deepEqual(workspaceRelaysOf({ relays: ["relay.example.com"] }), { relays: ["https://relay.example.com/"], chosen: true });
  assert.deepEqual([plainRelays("default"), plainRelays([...PUBLIC_RELAYS]), plainRelays("none"), plainRelays([RELAY])], [true, true, false, false]);
  assert.match(workspaceRelaysProblem(["https://use1-1.relay.n0.iroh.link./"])!, /iroh's public relays/);
  assert.equal(workspaceRelaysProblem(["relay.example.com"]), undefined);
  assert.deepEqual(workspaceRelaysValue(["relay.example.com", "https://relay.example.com"]), { relays: ["https://relay.example.com/"] });

  assert.equal(relayPolicy([]), undefined, "no workspace names relays: each device uses its own");
  const team = { workspace: "a", name: "Team", relays: ["https://relay.example.com/"] };
  const play = { workspace: "b", name: "Play", relays: [PIKIBUN_RELAY, "http://10.0.0.2:3340/"] };
  assert.deepEqual(relayPolicy([team, { ...team, workspace: "c", name: "Same" }]), { relays: ["https://relay.example.com/"], from: [team, { ...team, workspace: "c", name: "Same" }], conflict: false });
  const both = relayPolicy([team, play], { local: true })!;
  assert.deepEqual([both.relays, both.conflict], [["https://relay.example.com/", PIKIBUN_RELAY, "http://10.0.0.2:3340/"], true], "where they differ, all of them, and the device says so");
  const away = relayPolicy([team, play])!;
  assert.deepEqual([away.relays, away.unusable], [["https://relay.example.com/", PIKIBUN_RELAY], ["http://10.0.0.2:3340/"]], "a device that takes no local relays leaves out one on a private network");
  const browser = relayPolicy([play], { browser: true })!;
  assert.deepEqual([browser.relays, browser.unusable], [[PIKIBUN_RELAY], ["http://10.0.0.2:3340/"]], "a browser leaves out what it can't use, and keeps relay.pikibun.com, which is open to everyone");
  const paged = relayPolicy([team, play], { browser: true, allowed: [PIKIBUN_RELAY] })!;
  assert.deepEqual([paged.relays, paged.unusable], [[PIKIBUN_RELAY], ["https://relay.example.com/", "http://10.0.0.2:3340/"]],
    "nor a relay its page's policy doesn't let it reach, which would leave it reaching none");
  assert.match(relayProblem("https://relay.example.com", { browser: true, allowed: [PIKIBUN_RELAY] })!, /Content-Security-Policy.*mesh\.json/);
  assert.equal(relayProblem("https://relay.example.com", { browser: true, allowed: [PIKIBUN_RELAY, "https://relay.example.com"] }), undefined, "one the page names, it uses");
  assert.equal(relayProblem("https://relay.example.com", { allowed: [PIKIBUN_RELAY] }), undefined, "a host or an app has no page to keep to");
  assert.equal(relayPolicy([team], { browser: true, allowed: [PIKIBUN_RELAY] })?.relays.length, 0, "a browser whose workspaces name only what it can't reach keeps its page's");
  assert.equal(followsPolicy("https://relay.example.com", team), true);
  assert.equal(followsPolicy("https://euc1-1.relay.n0.iroh.link./", team), false);
  assert.equal(followsPolicy(undefined, team), false);
  const unchosen = { workspace: "d", name: "Default", relays: [PIKIBUN_RELAY], chosen: false };
  assert.deepEqual(relayPolicy([unchosen])?.relays, [PIKIBUN_RELAY], "the default is a workspace's relay like any other");
  assert.equal(relayPolicy([unchosen], { browser: true }), undefined, "but a browser keeps its page's, which its Content-Security-Policy allows");
  assert.equal(relayPolicy([{ ...team, relays: [] }]), undefined, "a workspace that names none leaves each device to its own");
  const silent = { workspace: "e", name: "Silent", relays: [], chosen: true };
  assert.deepEqual(relayPolicy([team, silent])?.unnamed, ["Silent"], "and where another names relays, the device says that one names none, whose members it may not let through");
  assert.equal(relayPolicy([team, { ...unchosen }])?.unnamed, undefined, "a workspace that keeps the default names relay.pikibun.com");
});

test("a browser keeps its page's relays where its workspaces name only relays its page doesn't let it reach", async () => {
  const logs = { workspaces: async () => [{ id: "w1", name: "Team", role: "member" }], store: { workspace: async () => ({ settings: { [WORKSPACE_RELAYS_SETTING]: { relays: ["https://relay.example.com"] } } }) } };
  const endpoint = { relays: () => [...PUBLIC_RELAYS], reopen: async () => true };
  const paged = new RelayFollower(endpoint as never, logs as never, { own: () => [...PUBLIC_RELAYS], place: { browser: true, allowed: [...PUBLIC_RELAYS] } });
  const kept = await paged.wanted();
  assert.deepEqual([kept.relays, kept.policy?.unusable], [[...PUBLIC_RELAYS], ["https://relay.example.com/"]], "it keeps the relay it reaches, and says which it can't use");
  const named = new RelayFollower(endpoint as never, logs as never, { own: () => [...PUBLIC_RELAYS], place: { browser: true, allowed: [...PUBLIC_RELAYS, "https://relay.example.com/"] } });
  assert.deepEqual((await named.wanted()).relays, ["https://relay.example.com/"], "a page whose mesh.json names the workspace's relay follows it");
  const many = Array.from({ length: 10 }, (_, index) => `https://r${index}.example/`);
  assert.deepEqual(pageAllowed(many).allowed, [...PUBLIC_RELAYS, ...many.slice(0, 8)], "what a page allows is what the server's policy names: relay.pikibun.com and at most 8 of its mesh.json's");
  assert.deepEqual(pageAllowed("default"), {}, "a browser opened with no page's relays keeps to no list");
});

test("a device opened with the public relays takes relay.pikibun.com from a workspace that chose nothing, and iroh's from one that named none", async () => {
  let setting: unknown;
  const logs = { workspaces: async () => [{ id: "w1", name: "Team", role: "member" }], store: { workspace: async () => ({ settings: setting === undefined ? {} : { [WORKSPACE_RELAYS_SETTING]: setting } }) } };
  const endpoint = { relays: () => [...PUBLIC_RELAYS], reopen: async () => true };
  const follower = new RelayFollower(endpoint as never, logs as never, { own: () => [...PUBLIC_RELAYS], place: { local: true } });
  assert.deepEqual((await follower.wanted()).relays, [PIKIBUN_RELAY]);
  setting = { relays: [] };
  assert.deepEqual(await follower.wanted(), { relays: [...IROH_RELAYS], fallback: "none-named" }, "a workspace that removed relay.pikibun.com is a real choice: iroh's");
  setting = { relays: [RELAY] };
  assert.deepEqual((await follower.wanted()).relays, [RELAY]);
  const outside = new RelayFollower(endpoint as never, logs as never, { own: () => [...PUBLIC_RELAYS] });
  const left = await outside.wanted();
  assert.deepEqual([left.relays, left.policy?.unusable], [[PIKIBUN_RELAY], [RELAY]], "a device that takes no local relays doesn't dial one a workspace names, and keeps relay.pikibun.com");
  setting = null;
  assert.deepEqual((await follower.wanted()).relays, [PIKIBUN_RELAY]);
  const browser = new RelayFollower(endpoint as never, logs as never, { own: () => [...PUBLIC_RELAYS], place: { browser: true } });
  setting = { relays: [] };
  assert.deepEqual((await browser.wanted()).relays, [...PUBLIC_RELAYS], "a browser keeps its page's relays, which its Content-Security-Policy allows, where its workspaces name none");
  const iroh = new RelayFollower(endpoint as never, logs as never, { own: () => [...IROH_RELAYS] });
  setting = undefined;
  assert.deepEqual((await iroh.wanted()).relays, [PIKIBUN_RELAY], "a device opened with iroh's, by an older build or --relay iroh, takes the default too");
});

test("where relay.pikibun.com doesn't answer three checks in a row, a device that uses it by default falls back to iroh's, and comes back when it answers", async () => {
  let up = false;
  let now = 0;
  const asked: string[] = [];
  let setting: unknown;
  let held = true;
  let opened = [...PUBLIC_RELAYS];
  const logs = { workspaces: async () => (held ? [{ id: "w1", name: "Team", role: "member" }] : []), store: { workspace: async () => ({ settings: setting === undefined ? {} : { [WORKSPACE_RELAYS_SETTING]: setting } }) } };
  const endpoint = { relays: () => opened, reopen: async () => true };
  const follower = new RelayFollower(endpoint as never, logs as never, { own: () => [...PUBLIC_RELAYS], place: { local: true }, now: () => now, probe: async url => { asked.push(url); return up; } });
  const policy = relayPolicy([{ workspace: "w1", name: "Team", relays: [PIKIBUN_RELAY], chosen: false }]);
  assert.deepEqual(await follower.wanted(), { policy, relays: [PIKIBUN_RELAY] }, "one check without an answer moves it nowhere");
  assert.deepEqual((await follower.wanted()).relays, [PIKIBUN_RELAY]);
  assert.deepEqual(asked, [PIKIBUN_RELAY], "and it asks again only five seconds later");
  now = 5_000;
  assert.deepEqual((await follower.wanted()).relays, [PIKIBUN_RELAY], "nor do two");
  now = 10_000;
  assert.deepEqual(await follower.wanted(), { policy, relays: [...IROH_RELAYS], fallback: "unanswered" }, "three in a row do");
  assert.equal(asked.length, 3);
  opened = [...IROH_RELAYS];
  up = true;
  now = 15_000;
  assert.deepEqual((await follower.wanted()).relays, [...IROH_RELAYS], "on iroh's, it asks every half minute");
  now = 40_000;
  assert.deepEqual((await follower.wanted()).relays, [PIKIBUN_RELAY]);
  assert.equal(asked.length, 4);
  held = false;
  up = false;
  now = 70_000;
  assert.deepEqual((await follower.wanted()).relays, [...IROH_RELAYS], "a device that isn't on relay.pikibun.com doesn't go to it after a check without an answer, with no workspace yet as with one");
  held = true;
  setting = { relays: [PIKIBUN_RELAY] };
  assert.deepEqual((await follower.wanted()).relays, [PIKIBUN_RELAY], "a workspace that chose relay.pikibun.com keeps it, answering or not");
  setting = { relays: [RELAY] };
  assert.deepEqual((await follower.wanted()).relays, [RELAY]);
  assert.equal(asked.length, 5, "and nothing is asked of a relay nobody uses by default");
});

test("checks of relay.pikibun.com asked for at once share one request, and count as one", async () => {
  let now = 0;
  const waiting: ((up: boolean) => void)[] = [];
  const logs = { workspaces: async () => [{ id: "w1", name: "Team", role: "member" }], store: { workspace: async () => ({ settings: {} }) } };
  const endpoint = { relays: () => [PIKIBUN_RELAY], reopen: async () => true };
  const follower = new RelayFollower(endpoint as never, logs as never, { own: () => [...PUBLIC_RELAYS], place: { local: true }, now: () => now, probe: () => new Promise<boolean>(resolve => { waiting.push(resolve); }) });
  const settle = async () => { for (let index = 0; index < 30; index++) await new Promise<void>(resolve => setImmediate(resolve)); };
  const unanswered = async <T>(asking: Promise<T>): Promise<T> => {
    await settle();
    for (const answer of waiting.splice(0)) answer(false);
    return asking;
  };
  const both = Promise.all([follower.wanted(), follower.wanted()]);
  await settle();
  assert.equal(waiting.length, 1, "one request answers both");
  assert.deepEqual((await unanswered(both)).map(item => item.relays), [[PIKIBUN_RELAY], [PIKIBUN_RELAY]]);
  now = 5_000;
  assert.deepEqual((await unanswered(follower.wanted())).relays, [PIKIBUN_RELAY], "they counted as one check, so this is the second in a row");
  now = 10_000;
  assert.deepEqual((await unanswered(follower.wanted())).relays, [...IROH_RELAYS]);
});

test("a check of relay.pikibun.com waits ten seconds for its answer", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stopped = false;
  t.mock.method(globalThis, "fetch", (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => { stopped = true; reject(new Error("aborted")); });
  }));
  const answered = relayAnswers(PIKIBUN_RELAY);
  t.mock.timers.tick(9_999);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(stopped, false, "an answer three or nine seconds late is still waited for");
  t.mock.timers.tick(1);
  assert.equal(await answered, false);
  assert.equal(stopped, true);
});

test("a device starts with the relays its workspaces name, from the logs it keeps, asking no relay first", async () => {
  let setting: unknown = { relays: [RELAY] };
  let held = true;
  const asked: string[] = [];
  const logs = {
    workspaces: async () => { if (!held) throw new MeshError(409, "This device is nobody's yet"); return [{ id: "w1", name: "Team", role: "member" }]; },
    store: { workspace: async () => ({ settings: setting === undefined ? {} : { [WORKSPACE_RELAYS_SETTING]: setting } }) },
  };
  const options = { own: () => [...PUBLIC_RELAYS], place: { local: true }, probe: async (url: string) => { asked.push(url); return true; } };
  assert.deepEqual(await RelayFollower.starting(logs as never, options), [RELAY]);
  setting = undefined;
  assert.deepEqual(await RelayFollower.starting(logs as never, options), [PIKIBUN_RELAY], "relay.pikibun.com where the workspace keeps the default");
  setting = { relays: [] };
  assert.deepEqual(await RelayFollower.starting(logs as never, options), [...IROH_RELAYS], "iroh's where it named none");
  held = false;
  assert.deepEqual(await RelayFollower.starting(logs as never, options), [...PUBLIC_RELAYS], "and its own where it holds no workspace yet");
  assert.deepEqual(asked, [], "none of which waits for a relay to answer: the follower checks that once the endpoint is open");
});

test("an app opens with the relays its workspaces name, rather than with the default and then again", { timeout: 120_000 }, async t => {
  const a = await host(t, "Owner's host");
  const ws = await a.logs.foundWorkspace("Team");
  await a.logs.setWorkspace(ws, WORKSPACE_RELAYS_SETTING, { relays: [RELAY] });
  const storage = memoryStorage();
  const first = await MeshClient.open({ transport: irohTransport(), storage, name: "Phone", relays: "none", bind: "127.0.0.1:0", background: false });
  assert.equal(await first.enrol(await a.logs.enrolCode()), a.person);
  await until(async () => { await first.sync(); return first.logs.store.workspace(ws); }, state => state?.settings[WORKSPACE_RELAYS_SETTING] !== undefined, "the app holding the workspace's relays");
  await first.close();

  const real = irohTransport();
  const opened: MeshRelays[] = [];
  const transport: MeshTransport = { open: options => { opened.push(options.relays); return real.open(options); } };
  const again = await MeshClient.open({ transport, storage, name: "Phone", relays: [...PUBLIC_RELAYS], relayPlace: { local: true }, bind: "127.0.0.1:0", background: false });
  t.after(() => again.close());
  assert.deepEqual(opened, [[RELAY]], "its endpoint is opened once, with the workspace's relays");
  assert.deepEqual(again.relays(), [RELAY]);
  assert.deepEqual((await again.followRelays()).relays, [RELAY]);
  assert.deepEqual(opened, [[RELAY]], "which the follower finds in use, and doesn't open again");
  assert.equal(again.device, first.device);
});

test("the app's Relays page reads the relays without checking relay.pikibun.com, so it neither waits for a check nor adds to their count", { timeout: 60_000 }, async t => {
  const pinged: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/ping")) pinged.push(String(input));
    return new Response("", { status: 503 });
  });
  const owner = await host(t, "Owner's host");
  const real = irohTransport();
  const transport: MeshTransport = { open: options => real.open({ ...options, relays: "none" }) };
  const client = await MeshClient.open({ transport, storage: memoryStorage(), name: "Phone", relays: [...PUBLIC_RELAYS], bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  assert.equal(await client.enrol(await owner.logs.enrolCode()), owner.person);
  assert.deepEqual((await client.followRelays()).relays, [PIKIBUN_RELAY], "a check without an answer keeps it there");
  const asked = pinged.length;
  assert.ok(asked >= 1, "the follower's own check asks");
  await delay(5_100);
  const door = createMeshDoor({ client, askMs: 5_000 });
  const seen = await door.api<{ policy: unknown; inUse: string[] }>("/api/relays/workspaces");
  assert.deepEqual([seen.policy, seen.inUse, pinged.length], [null, [PIKIBUN_RELAY], asked], "the page's read, once the last answer is five seconds old, asks nothing");
  await client.followRelays();
  assert.equal(pinged.length, asked + 1, "where the follower's next check asks again");
});

test("a device takes the relay a code names until it holds a workspace that names relays", async () => {
  let held = false;
  const reopens: string[][] = [];
  let opened: string[] = [...PUBLIC_RELAYS];
  const logs = { workspaces: async () => (held ? [{ id: "w1", name: "Team", role: "member" }] : []), store: { workspace: async () => ({ settings: {} }) } };
  const endpoint = { relays: () => opened, reopen: async (next: string[]) => { reopens.push([...next]); opened = [...next]; return true; } };
  const follower = new RelayFollower(endpoint as never, logs as never, { own: () => [...PUBLIC_RELAYS] });
  await follower.adopt("relay.example.com");
  await follower.adopt("not a relay");
  assert.deepEqual(reopens, [["https://relay.example.com/"]], "the inviting device's relay, before the code is used");
  held = true;
  await follower.check();
  assert.deepEqual(reopens.at(-1), [PIKIBUN_RELAY], "and its workspaces' once it holds them");
  held = false;
  await follower.check();
  assert.deepEqual(reopens.at(-1), [PIKIBUN_RELAY], "the code's relay is forgotten once a workspace named relays");
  const none = new RelayFollower(endpoint as never, logs as never, { own: () => "none" });
  const before = reopens.length;
  await none.adopt("https://relay.example.com/");
  assert.equal(reopens.length, before, "a device opened with no relay, or with relays of its own, takes none from a code");
  const browser = new RelayFollower(endpoint as never, logs as never, { own: () => [...PUBLIC_RELAYS], place: { browser: true } });
  await browser.adopt("https://relay.example.com/");
  assert.equal(reopens.length, before, "nor does a browser, whose page's policy decides");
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
  const follower = new RelayFollower(endpoint as never, logs as never, { own: () => "none", place: { local: true }, changeMs: 0 });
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
  const follower = new RelayFollower(endpoint as never, logs as never, { own: () => "none", place: { local: true }, everyMs: 120_000, changeMs: 0 });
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

test("relays the endpoint can't open with are tried again after five minutes, then less and less often, not at every pass", async () => {
  let now = 0;
  let relays = [RELAY];
  const tried: string[] = [];
  const reported: string[] = [];
  const endpoint = {
    relays: () => "none" as const,
    reopen: async (next: string[]) => { tried.push(next[0]!); throw new Error("iroh can't open with that relay"); },
  };
  const logs = { workspaces: async () => [{ id: "w1", name: "Team", role: "owner" }], store: { workspace: async () => ({ settings: { [WORKSPACE_RELAYS_SETTING]: { relays } } }) } };
  const follower = new RelayFollower(endpoint as never, logs as never, { own: () => "none", place: { local: true }, now: () => now, report: context => { reported.push(context); } });
  assert.deepEqual(await follower.check(), { policy: (await follower.wanted()).policy, relays: "none", reopened: false });
  await follower.check();
  await follower.check();
  assert.equal(tried.length, 1, "a failed opening isn't repeated at once, which would drop every connection each time");
  assert.match(reported[0]!, /tries those again in 5 minutes$/);
  now += 4 * MINUTE;
  await follower.check();
  assert.equal(tried.length, 1, "not before the five minutes are up");
  now += MINUTE;
  await follower.check();
  assert.equal(tried.length, 2, "five minutes later it tries again");
  assert.match(reported[1]!, /tries those again in 10 minutes$/);
  now += 5 * MINUTE;
  await follower.check();
  assert.equal(tried.length, 2, "then waits twice as long");
  now += 5 * MINUTE;
  await follower.check();
  assert.equal(tried.length, 3);
  assert.match(reported[2]!, /tries those again in 20 minutes$/);
  relays = [OTHER];
  await follower.check();
  assert.equal(tried.length, 3, "other relays wait for the five minutes after the last try, which dropped the connections too");
  now += 5 * MINUTE;
  await follower.check();
  assert.deepEqual(tried, [RELAY, RELAY, RELAY, OTHER]);
});

const MINUTE = 60_000;
const THIRD = "http://127.0.0.1:29/";

function followed(options: Partial<RelayFollowerOptions> = {}) {
  const state = { now: 0, relays: [RELAY] as string[] | undefined, opened: "none" as "none" | string[], up: true };
  const reopened: string[][] = [];
  const told: string[] = [];
  const endpoint = {
    relays: () => state.opened,
    online: async () => state.up,
    reopen: async (next: string[]) => { reopened.push([...next]); state.opened = [...next]; return true; },
  };
  const logs = { workspaces: async () => [{ id: "w1", name: "Team", role: "owner" }], store: { workspace: async () => ({ settings: state.relays ? { [WORKSPACE_RELAYS_SETTING]: { relays: state.relays } } : {} }) } };
  const follower = new RelayFollower(endpoint as never, logs as never, { own: () => "none", place: { local: true }, now: () => state.now, log: line => told.push(line), ...options });
  return { state, reopened, told, follower };
}

test("a change of a workspace's relays is followed at most once every five minutes: the first at once, a change seen sooner when the time is up, and the latest list wins", async () => {
  const { state, reopened, told, follower } = followed();
  assert.equal((await follower.check()).reopened, true);
  assert.deepEqual(reopened, [[RELAY]], "the first follow after start isn't delayed");
  state.now = MINUTE;
  state.relays = [OTHER];
  assert.deepEqual([(await follower.check()).reopened, (await follower.check()).relays], [false, [RELAY]], "a change within five minutes of the last is kept for later");
  state.now = 3 * MINUTE;
  state.relays = [THIRD];
  await follower.check();
  assert.deepEqual(reopened, [[RELAY]]);
  assert.equal(told.filter(line => /keeps the relays it has/.test(line)).length, 2, "it says so once for each list it holds back, not at every pass");
  state.now = 5 * MINUTE - 1;
  await follower.check();
  assert.deepEqual(reopened, [[RELAY]]);
  state.now = 5 * MINUTE;
  assert.deepEqual([(await follower.check()).reopened, state.opened], [true, [THIRD]]);
  assert.deepEqual(reopened, [[RELAY], [THIRD]], "when the time is up, the latest list is the one it opens with");
  state.now = 5 * MINUTE + 1;
  state.relays = [RELAY];
  await follower.check();
  state.relays = [THIRD];
  state.now = 10 * MINUTE;
  assert.equal((await follower.check()).reopened, undefined, "a change undone meanwhile drops nothing");
  assert.deepEqual(reopened, [[RELAY], [THIRD]]);
  state.relays = [OTHER];
  state.now = 10 * MINUTE + 1;
  await follower.check();
  assert.deepEqual(reopened, [[RELAY], [THIRD], [OTHER]], "the five minutes count from the last change the endpoint made");
});

test("a change away from relays the endpoint isn't connected to isn't held back, nor is one to iroh's where relay.pikibun.com doesn't answer", async () => {
  const { state, reopened, follower } = followed();
  await follower.check();
  state.up = false;
  state.now = MINUTE;
  state.relays = [OTHER];
  assert.equal((await follower.check()).reopened, true, "relays that can't be reached don't keep it from moving to ones that can");
  assert.deepEqual(reopened, [[RELAY], [OTHER]]);

  let up = true;
  const unchosen = followed({ own: () => [...PUBLIC_RELAYS], probe: async () => up });
  unchosen.state.opened = [...IROH_RELAYS];
  unchosen.state.relays = undefined;
  await unchosen.follower.check();
  assert.deepEqual(unchosen.reopened, [[PIKIBUN_RELAY]]);
  up = false;
  for (const at of [MINUTE - 10_000, MINUTE - 5_000]) {
    unchosen.state.now = at;
    await unchosen.follower.check();
  }
  assert.equal(unchosen.reopened.length, 1, "one or two checks without an answer drop nothing");
  unchosen.state.now = MINUTE;
  await unchosen.follower.check();
  assert.deepEqual(unchosen.reopened.at(-1), [...IROH_RELAYS], "iroh's at once, where relay.pikibun.com didn't answer three checks in a row");
  up = true;
  unchosen.state.now = 2 * MINUTE;
  await unchosen.follower.check();
  assert.equal(unchosen.reopened.length, 2, "and back to relay.pikibun.com once the five minutes are up, so that it doesn't flap");
  unchosen.state.now = 6 * MINUTE;
  await unchosen.follower.check();
  assert.deepEqual(unchosen.reopened.at(-1), [PIKIBUN_RELAY]);
});

test("one check of relay.pikibun.com without an answer drops no connection: a device leaves it once three in a row went unanswered, and an answer between starts the count again", async () => {
  const answers = [false, false, true, false, false, false];
  const { state, reopened, told, follower } = followed({ own: () => [...PUBLIC_RELAYS], probe: async () => answers.shift() ?? true });
  state.relays = undefined;
  state.opened = [PIKIBUN_RELAY];
  for (const at of [0, 5_000, 10_000, 40_000, 45_000]) {
    state.now = at;
    await follower.check();
  }
  assert.deepEqual(reopened, [], "two without an answer, one answered, then two again: nothing reopened");
  state.now = 50_000;
  assert.equal((await follower.check()).reopened, true);
  assert.deepEqual(reopened, [[...IROH_RELAYS]], "the third in a row moves it to iroh's");
  assert.equal(told.at(-1), "relay.pikibun.com doesn't answer: it uses iroh's public relays until it does.");
  assert.equal(answers.length, 0);
});

test("the follower checks relay.pikibun.com again five seconds after a check it didn't answer, and half a minute after one it did", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answered = false;
  const asked: number[] = [];
  const { state, reopened, follower } = followed({ own: () => [...PUBLIC_RELAYS], everyMs: 30_000, probe: async () => { asked.push(state.now); return answered; } });
  state.relays = undefined;
  state.opened = [PIKIBUN_RELAY];
  t.after(() => follower.stop());
  const settle = async () => { for (let index = 0; index < 30; index++) await new Promise<void>(resolve => setImmediate(resolve)); };
  follower.start();
  await settle();
  state.now = 5_000;
  t.mock.timers.tick(5_000);
  await settle();
  assert.deepEqual(asked, [0, 5_000], "five seconds after one it didn't answer");
  answered = true;
  state.now = 10_000;
  t.mock.timers.tick(5_000);
  await settle();
  state.now = 35_000;
  t.mock.timers.tick(25_000);
  await settle();
  assert.deepEqual(asked, [0, 5_000, 10_000], "half a minute after one it answered");
  state.now = 40_000;
  t.mock.timers.tick(5_000);
  await settle();
  assert.deepEqual(asked, [0, 5_000, 10_000, 40_000]);
  assert.deepEqual(reopened, []);
});

test("the follower's timer comes back when a held change is due, not at the next tick", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { state, reopened, follower } = followed({ everyMs: 30_000 });
  t.after(() => follower.stop());
  const settle = async () => { for (let index = 0; index < 30; index++) await new Promise<void>(resolve => setImmediate(resolve)); };
  follower.start();
  await settle();
  assert.deepEqual(reopened, [[RELAY]]);
  state.relays = [OTHER];
  state.now = 285_000;
  t.mock.timers.tick(30_000);
  await settle();
  assert.equal(reopened.length, 1, "held until five minutes after the last change");
  state.now = 300_000;
  t.mock.timers.tick(14_999);
  await settle();
  assert.equal(reopened.length, 1);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(reopened, [[RELAY], [OTHER]], "it is followed when the time is up, fifteen seconds later, not thirty");
});

test("a workspace's owners and admins name its relays, and every member's host and app takes them, and leaves them when they are taken away", { timeout: 180_000 }, async t => {
  const [a, b, c] = await Promise.all([host(t, "Owner's host"), host(t, "Member's host"), host(t, "Outsider")]);
  const ws = await a.logs.foundWorkspace("Team");
  await joins(a, ws, b, "member");
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name: "Owner's app", relays: "none", relayPlace: { local: true }, relayChangeMs: 0, bind: "127.0.0.1:0", background: false });
  t.after(() => client.close());
  assert.equal(await client.enrol(await a.logs.enrolCode()), a.person);
  await until(async () => { await client.sync(); return client.logs.store.workspace(ws); }, state => state !== undefined, "the app holding the workspace");
  await assert.rejects(b.logs.setWorkspace(ws, WORKSPACE_RELAYS_SETTING, { relays: [RELAY] }), (error: unknown) => error instanceof MeshError && error.status === 403, "a member names no relays");
  assert.match(await run(a.directory, "relays", "Team"), /^Every device of its members is reached through Pikibun's public relay relay\.pikibun\.com, the default\.\n/);
  assert.deepEqual((await a.followRelays()).relays, "none", "a host opened with no relay isn't moved to the default, only to relays a workspace chose");

  await assert.rejects(run(a.directory, "relays", "Team", RELAY), /on a local network/, "a relay on a local network is named only on purpose");
  assert.match(await run(a.directory, "relays", "Team", RELAY, "--local"), /^Every device of its members is reached through the private relay 127\.0\.0\.1:9 from when it hears of this.*PIKIBUN_MESH_LOCAL_RELAYS=on/s);
  await assert.rejects(run(a.directory, "relays", "Team", "https://aps1-1.relay.n0.iroh.link./"), /iroh's public relays/);
  await until(async () => { await client.logs.syncWith(a.address()); return client.logs.store.workspace(ws); }, state => state?.settings[WORKSPACE_RELAYS_SETTING] !== undefined, "the app hearing of it");
  await until(async () => { await b.logs.syncWith(a.address()); return b.logs.store.workspace(ws); }, state => state?.settings[WORKSPACE_RELAYS_SETTING] !== undefined, "the member's host hearing of it");

  const owner = await a.followRelays();
  assert.deepEqual([owner.relays, owner.policy?.from.map(item => item.name)], [[RELAY], ["Team"]], "the owner's own host takes them");
  assert.deepEqual(a.endpoint.relays(), [RELAY]);
  assert.deepEqual((await b.followRelays()).relays, [RELAY]);
  assert.deepEqual(b.endpoint.relays(), [RELAY], "and so does a member's");
  assert.deepEqual((await c.followRelays()).relays, "none", "a device outside the workspace keeps those it was opened with");
  assert.match(await run(a.directory, "relays", "Team"), /^Every device of its members is reached through the private relay 127\.0\.0\.1:9\.\n/);
  assert.deepEqual((await client.followRelays()).relays, [RELAY]);
  assert.deepEqual(client.relays(), [RELAY], "an app takes them too");

  const door = createMeshDoor({ client, askMs: 5_000 });
  const seen = await door.api<{ relays: string[]; manages: boolean; hosts: { name: string; follows: boolean }[] }>(`/api/workspaces/${ws}/relays`);
  assert.deepEqual([seen.relays, seen.manages, seen.hosts.map(item => item.name).sort()], [[RELAY], true, ["Member's host", "Owner's host"]]);
  const workspacesRelays = await door.api<{ policy: { relays: string[] } | null; inUse: string[] }>("/api/relays/workspaces");
  assert.deepEqual([workspacesRelays.policy?.relays, workspacesRelays.inUse], [[RELAY], [RELAY]], "and says what the device uses now, which a fallback may make differ");
  await assert.rejects(door.api(`/api/workspaces/${ws}/relays`, { method: "PUT", body: { relays: ["ftp://nowhere"] } }), (error: unknown) => error instanceof ApiError && error.status === 400);
  const cleared = await door.api<{ relays: string[]; chosen: boolean }>(`/api/workspaces/${ws}/relays`, { method: "PUT", body: { relays: null } });
  assert.deepEqual([cleared.relays, cleared.chosen], [[PIKIBUN_RELAY], false], "taken away, the workspace names the default again");
  assert.deepEqual((await client.followRelays()).relays, "none", "which an app opened with no relay doesn't take, going back to the relays it was opened with");
  const none = await door.api<{ relays: string[]; chosen: boolean }>(`/api/workspaces/${ws}/relays`, { method: "PUT", body: { relays: [] } });
  assert.deepEqual([none.relays, none.chosen], [[], true], "an owner removes the default explicitly by naming none");
  await door.api(`/api/workspaces/${ws}/relays`, { method: "PUT", body: { relays: null } });

  const other = await a.logs.foundWorkspace("Play");
  await a.logs.setWorkspace(other, WORKSPACE_RELAYS_SETTING, { relays: [OTHER] });
  const both = await a.followRelays();
  assert.deepEqual([both.relays, both.policy?.conflict], [[OTHER, RELAY], true], "a host in two workspaces that name different relays uses both");
  assert.match(await run(a.directory, "relays", "Team", "--clear"), /^Every device of its members is reached through Pikibun's public relay relay\.pikibun\.com, the default, again/);
  assert.deepEqual((await a.followRelays()).relays, [OTHER], "and leaves one taken away");
  assert.match(await run(a.directory, "relays", "Play", "--none"), /^It names no relays: its members' devices use iroh's public relays/);
  assert.match(await run(a.directory, "relays", "Play"), /^It names no relays/);
  await assert.rejects(run(a.directory, "relays", "Play", "--none", RELAY), /takes no relay/);
  assert.deepEqual((await a.followRelays()).relays, "none", "and those it was started with once no workspace chose any");
});
