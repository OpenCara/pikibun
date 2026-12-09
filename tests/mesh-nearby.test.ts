import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { request } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { HostMesh } from "../apps/runner/src/mesh/host.js";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { meshDiscovery, serveNearby } from "../apps/runner/src/mesh/nearby.js";
import { discoveredText, meshMain, tokenText } from "../apps/runner/src/mesh-cli.js";
import { MeshClient } from "../packages/client/src/mesh-client.js";
import { decodeMeshCode, parseMeshRequest } from "../packages/shared/src/mesh.js";
import { MeshEndpoint, MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { newDeviceKey, randomBytes } from "../packages/shared/src/mesh-keys.js";
import {
  findLocal, findNearby, HOST_TOKEN, hostToken, loopbackAddress, loopbackIp, NEARBY_LOCAL_PATH, NEARBY_PATH, nearbyAnswer, nearbyHostAllowed, nearbyLocal, nearbyPlan, nearbySweep, nearbyTarget,
  networkPlan, networkRank, newHostToken, parseNearbyAnswer, parseNearbyLocal, privateAddress, reachedAt, tailscalePeers,
  type NearbyHost,
} from "../packages/shared/src/mesh-nearby.js";
import { meshLink } from "../packages/shared/src/mesh-network.js";
import { memoryStorage } from "../packages/shared/src/mesh-storage.js";

const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
const bounded = { timeout: 120_000 };
const nearby = { port: 0, host: "127.0.0.1" } as const;
const device = "A".repeat(43);

setTimeout(() => { process.stderr.write("tests/mesh-nearby.test.ts: still running after 300s\n"); process.exit(1); }, 300_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-nearby.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

type Host = HostMesh & { directory: string };

async function host(t: TestContext, name: string, options: { nearby?: boolean; now?: () => number } = {}): Promise<Host> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mesh-nearby-host-")));
  await chmod(directory, 0o700);
  const remove = () => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const mesh = await HostMesh.start(directory, { ...loopback, syncMs: 3_600_000, name, ...(options.nearby === false ? {} : { nearby }), ...(options.now ? { now: options.now } : {}) }).catch(async (error: unknown) => {
    await remove();
    throw error;
  });
  t.after(async () => {
    await mesh.close();
    await remove();
  });
  return Object.assign(mesh, { directory });
}

async function app(t: TestContext, name: string, here: { port?: number; ports?: number } | false = false): Promise<MeshClient> {
  const client = await MeshClient.open({ transport: irohTransport(), storage: memoryStorage(), name, ...loopback, background: false, here });
  t.after(() => client.close());
  return client;
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  for (let attempt = 0; attempt < 400; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await new Promise(resolve => { setTimeout(resolve, 50); });
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const refused = (status: number, text?: RegExp) => (error: unknown) => error instanceof MeshError && error.status === status && (!text || text.test(error.message));

function get(port: number, options: { path?: string; method?: string; host?: string; at?: string } = {}): Promise<{ status: number; body: string } | "closed"> {
  return new Promise(resolve => {
    const asked = request({ host: options.at ?? "127.0.0.1", port, path: options.path ?? NEARBY_PATH, method: options.method ?? "GET", ...(options.host ? { headers: { host: options.host } } : {}) }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    asked.on("error", () => resolve("closed"));
    asked.end();
  });
}

test("what a host answers, and what of it is believed, is read strictly", () => {
  const address = { device, direct: ["192.168.1.20:4433"] };
  const answer = nearbyAnswer({ device, name: "Ada's\nlaptop", address, token: true });
  assert.deepEqual(answer, { type: "pikibun-host", version: 1, device, name: "Ada's laptop", address, token: true });
  assert.deepEqual(parseNearbyAnswer(JSON.parse(JSON.stringify(answer))), { device, name: "Ada's laptop", address, token: true });
  for (const invalid of [null, [], { ...answer, more: 1 }, { ...answer, version: 2 }, { ...answer, type: "host" }, { ...answer, device: "short" }, { ...answer, name: "" }, { ...answer, name: "a\nb" },
    { ...answer, token: "yes" }, { ...answer, address: { device: "B".repeat(43) } }, { ...answer, address: { device, direct: ["nowhere"] } }]) {
    assert.equal(parseNearbyAnswer(invalid), null, JSON.stringify(invalid));
  }
});

test("only private networks' addresses are answered, and only for a name a page can't have rebound", () => {
  for (const ip of ["10.0.0.1", "172.16.4.2", "172.31.255.255", "192.168.1.5", "100.64.0.1", "100.101.102.103", "169.254.1.1", "127.0.0.1", "::1", "::ffff:192.168.1.5",
    "fd7a:115c:a1e0::1", "fc12::1", "fe80::1%en0", "[fd00::2]"]) assert.ok(privateAddress(ip), ip);
  for (const ip of [undefined, "", "8.8.8.8", "172.32.0.1", "100.128.0.1", "1.1.1.1", "2001:db8::1", "::ffff:8.8.8.8", "not an address", "256.1.1.1", "1:2:3:4:5:6:7:8:9"]) {
    assert.ok(!privateAddress(ip), String(ip));
  }
  for (const header of [undefined, "", "192.168.1.5:47474", "[fd7a:115c:a1e0::1]:47474", "localhost:47474", "my-pc", "my-pc:47474", "my-pc.tail1234.ts.net", "nas.local.", "box.lan", "printer.home.arpa"]) {
    assert.ok(nearbyHostAllowed(header), String(header));
  }
  for (const header of ["evil.example:47474", "rebind.attacker.com", "a b", "[not-v6]"]) assert.ok(!nearbyHostAllowed(header), header);
});

test("the addresses swept are a private network's neighbours, and a name or an address is asked as given", () => {
  const swept = nearbySweep(["192.168.1.20:5000", "100.101.102.103:5000", "[fd7a::1]:5000", "8.8.8.8:1", "127.0.0.1:2"]);
  assert.equal(swept.length, 253, "a /24 around the private address, but this device's own, and nothing around a Tailscale, public or loopback one");
  assert.ok(swept.includes("192.168.1.1") && swept.includes("192.168.1.254") && !swept.includes("192.168.1.20") && !swept.includes("192.168.1.0") && !swept.includes("192.168.1.255"));
  assert.equal(nearbySweep(["10.147.17.5"], 16).length, 1021, "a wider network is swept no wider than a /22 around this device");
  assert.equal(nearbySweep(["10.0.0.1", "10.0.1.1", "10.0.2.1", "10.0.3.1", "10.0.4.1"]).length, 4 * 253, "and at most four of them");
  assert.equal(nearbyTarget(" My-PC.tail1234.ts.net. "), "my-pc.tail1234.ts.net");
  assert.equal(nearbyTarget("[fd7a:115c:a1e0::1]"), "fd7a:115c:a1e0::1");
  assert.equal(nearbyTarget("10.147.17.5"), "10.147.17.5");
  for (const invalid of ["", "http://host", "a b", "-bad", "x".repeat(300), "1:2:3"]) assert.equal(nearbyTarget(invalid), null, invalid);
  const status = {
    Self: { TailscaleIPs: ["100.64.0.1"] },
    Peer: {
      a: { HostName: "nas", Online: true, TailscaleIPs: ["100.101.1.2", "fd7a:115c:a1e0::2"] },
      b: { HostName: "off", Online: false, TailscaleIPs: ["100.101.1.3"] },
      c: { HostName: "v6", TailscaleIPs: ["fd7a:115c:a1e0::4"] },
      d: { HostName: "unknown", TailscaleIPs: ["100.101.1.5"] },
    },
  };
  assert.deepEqual(tailscalePeers(status), ["100.101.1.2", "100.101.1.5"]);
  assert.deepEqual(tailscalePeers({}), []);
  assert.deepEqual(tailscalePeers("not json"), []);
});

test("a host's token is five groups of five, read back however it was typed", () => {
  const made = new Set(Array.from({ length: 50 }, newHostToken));
  assert.equal(made.size, 50);
  for (const token of made) {
    assert.match(token, HOST_TOKEN);
    assert.equal(hostToken(token.toUpperCase().replace(/-/g, " ")), token);
  }
  assert.equal(hostToken("abcde fghjk mnpqr stvwx yz012"), "abcde-fghjk-mnpqr-stvwx-yz012");
  assert.equal(hostToken("ABCDE-FGHJK-MNPQR-STVWX-YZO1I"), "abcde-fghjk-mnpqr-stvwx-yz011", "O, I and L are read as the digits they look like");
  for (const invalid of [undefined, 5, "", "abcde-fghjk", "abcde-fghjk-mnpqr-stvwx-yz01u", "abcde-fghjk-mnpqr-stvwx-yz0123", "x".repeat(100)]) assert.equal(hostToken(invalid), undefined, String(invalid));
  const code = "mesh-enrol1.x";
  assert.equal(parseMeshRequest({ type: "adopt", secret: newHostToken(), code }), null, "an adoption carries a code that enrols a device");
  assert.deepEqual(parseMeshRequest({ type: "host-token", proof: "p".repeat(43) }), { type: "host-token", proof: "p".repeat(43) });
  for (const invalid of [{ type: "host-token" }, { type: "host-token", proof: newHostToken() }, { type: "host-token", proof: "p".repeat(43), token: "x" }]) assert.equal(parseMeshRequest(invalid), null);
});

test("discovery is on unless PIKIBUN_MESH_DISCOVERY turns it off", () => {
  for (const on of [undefined, "", "on", "1", "yes"]) assert.ok(meshDiscovery(on), String(on));
  for (const off of ["off", "OFF", "0", "false", "no", "none"]) assert.ok(!meshDiscovery(off), off);
});

test("a device's own networks are swept with their netmasks, its Wi-Fi first and its cellular never", () => {
  const phone = [
    { name: "pdp_ip0", kind: "other", address: "10.20.1.5", prefix: 32 },
    { name: "pdp_ip1", kind: "other", address: "10.21.1.5", prefix: 24 },
    { name: "pdp_ip2", kind: "cellular", address: "10.22.1.5", prefix: 24 },
    { name: "pdp_ip3", kind: "other", address: "10.23.1.5", prefix: 24 },
    { name: "utun4", kind: "other", address: "10.8.0.2", prefix: 24 },
    { name: "en0", kind: "other", address: "192.168.1.20", prefix: 23 },
  ];
  const sorted = nearbyPlan([...phone].sort((a, b) => a.address.localeCompare(b.address)).map(({ address }) => ({ address })));
  assert.ok(!sorted.subnets.includes("192.168.1.0/24") && !sorted.subnets.includes("192.168.0.0/24"), "iroh's sorted addresses spend the four networks on cellular ones before the Wi-Fi");
  const plan = networkPlan(phone);
  assert.deepEqual(plan.subnets, ["192.168.0.0/23", "10.8.0.0/24"], "the Wi-Fi, with its own netmask, then the tunnel; no cellular network");
  assert.ok(plan.addresses.includes("192.168.0.9") && plan.addresses.includes("192.168.1.254") && !plan.addresses.includes("192.168.1.20"));
  assert.equal(plan.addresses.indexOf("192.168.0.1"), 0, "the Wi-Fi is asked first");
  assert.equal(plan.addresses.length, 509 + 253, "each network's addresses but the device's own");
  assert.deepEqual(networkPlan([{ name: "en0", kind: "wifi", address: "10.0.5.9", prefix: 8 }]).subnets, ["10.0.4.0/22"], "no wider than a /22");
  assert.deepEqual(networkPlan([{ name: "rmnet_data0", address: "10.1.1.1", prefix: 24 }]), { addresses: [], subnets: [] });
  assert.deepEqual([networkRank({ name: "wlan0" }), networkRank({ name: "eth0", kind: "other" }), networkRank({ name: "zt0" }), networkRank({ name: "ipsec0" }), networkRank({ name: "x", kind: "wifi" }), networkRank({ name: "en2", kind: "cellular" }), networkRank({ name: "ppp0", kind: "other" })],
    [0, 0, 1, 2, 0, null, 2], "a VPN over PPP is a tunnel, swept last, not a cellular network");
});

test("an app sweeps the networks its device lists where it lists them, and its endpoint's addresses where it can't", bounded, async t => {
  const phone = await app(t, "Phone");
  const asked = new Set<string>();
  const ask = async (url: string) => { asked.add(new URL(url).hostname); return undefined; };
  let searched: string[] | undefined;
  await phone.nearby({ networks: [{ name: "pdp_ip0", kind: "cellular", address: "10.20.1.5", prefix: 24 }, { name: "en0", kind: "wifi", address: "192.168.7.3", prefix: 24 }], ask, timeoutMs: 10, searched: subnets => { searched = subnets; } });
  assert.deepEqual(searched, ["192.168.7.0/24"]);
  assert.equal(asked.size, 253);
  assert.ok(asked.has("192.168.7.1") && !asked.has("10.20.1.1"));
  asked.clear();
  await phone.nearby({ ask, timeoutMs: 10, searched: subnets => { searched = subnets; } });
  assert.deepEqual(searched, [], "an endpoint on loopback alone has no private network to sweep");
  assert.equal(asked.size, 0);
});

test("several sweeps ask each address once, find each host once, and take the other ports where one answers", async () => {
  const asked: string[] = [];
  const one = nearbyAnswer({ device, name: "One", address: { device, direct: ["10.0.0.7:4433"] }, token: true });
  const other = "B".repeat(43);
  const two = nearbyAnswer({ device: other, name: "Two", address: { device: other }, token: false });
  const found = await findNearby({
    swept: ["10.0.0.7", "10.0.0.8", "10.0.0.7"], named: ["nas.local"], port: 47474, ports: 2, timeoutMs: 100,
    ask: async url => {
      asked.push(url);
      if (url === `http://10.0.0.7:47474${NEARBY_PATH}` || url === `http://10.0.0.7:47475${NEARBY_PATH}`) return one;
      if (url === `http://nas.local:47475${NEARBY_PATH}`) return two;
      if (url.includes("10.0.0.8")) throw new Error("unreachable");
      return undefined;
    },
  });
  assert.deepEqual(found.map(item => [item.name, item.at, item.token]), [["One", "10.0.0.7:47474", true], ["Two", "nas.local:47475", false]]);
  assert.deepEqual(asked.sort(), [
    `http://10.0.0.7:47474${NEARBY_PATH}`, `http://10.0.0.7:47475${NEARBY_PATH}`, `http://10.0.0.8:47474${NEARBY_PATH}`,
    `http://nas.local:47474${NEARBY_PATH}`, `http://nas.local:47475${NEARBY_PATH}`,
  ]);
  assert.deepEqual(reachedAt(found[0] as NearbyHost), ["10.0.0.7:4433"]);
  assert.deepEqual(reachedAt({ device, name: "Liar", token: true, at: "192.168.1.5:47474", address: { device, direct: ["8.8.8.8:4433", "192.168.9.9:4433", "192.168.1.5:4433"] } }),
    ["192.168.1.5:4433", "192.168.9.9:4433"], "only private addresses are dialled, the one it answered at first");
});

test("a host answers devices on its networks with its key, name and address, and nothing else", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const port = laptop.nearbyPort!;
  assert.ok(port > 0);
  const answered = await get(port);
  assert.ok(answered !== "closed" && answered.status === 200);
  const parsed = parseNearbyAnswer(JSON.parse(answered.body));
  assert.deepEqual(parsed, { device: laptop.device, name: "Laptop", address: laptop.address(), token: true });
  assert.ok(!JSON.stringify(answered.body).includes(laptop.person), "it doesn't say whose device it is");
  assert.deepEqual(await get(port, { path: "/" }), { status: 404, body: "" });
  assert.deepEqual(await get(port, { method: "POST" }), { status: 404, body: "" });
  assert.equal(await get(port, { host: "rebind.attacker.example" }), "closed", "a name that isn't a private network's is a page that rebound it");
  assert.equal(await laptop.logs.hostToken(), undefined, "a host makes no token until asked");
  const token = await laptop.logs.hostToken(true);
  assert.match(token!, HOST_TOKEN);
  assert.equal(await laptop.logs.hostToken(true), token, "asked again, it shows the one it made");

  const second = await serveNearby(() => laptop.nearbyAnswer(), { port, ports: 2, host: "127.0.0.1" });
  t.after(() => second?.close());
  assert.equal(second?.port, port + 1, "a second host on one computer answers on the next port");
  const found = await findNearby({ named: ["127.0.0.1"], port, ports: 2, timeoutMs: 2_000 });
  assert.deepEqual(found.map(item => [item.device, item.at]), [[laptop.device, `127.0.0.1:${port}`]], "and the same host found twice is listed once");

  const quiet = await host(t, "Quiet", { nearby: false });
  assert.equal(quiet.nearbyPort, undefined);
  assert.equal(await quiet.logs.hostToken(), undefined, "a host that doesn't answer makes no token until asked");
});

test("an app that is nobody's finds a host nearby and becomes one of its person's devices with the host's token, once", bounded, async t => {
  const laptop = await host(t, "Laptop");
  await laptop.logs.set("name", "Fay");
  const ws = await laptop.logs.foundWorkspace("Team");
  const token = (await laptop.logs.hostToken(true))!;
  const phone = await app(t, "Fay's phone");
  const listed = await phone.nearby({ named: ["127.0.0.1"], port: laptop.nearbyPort!, ports: 1, timeoutMs: 2_000 });
  assert.deepEqual(listed.map(item => [item.device, item.name, item.whose, item.token]), [[laptop.device, "Laptop", "other", true]]);

  await assert.rejects(phone.enrolByToken(listed[0]!.address, "not a token"), refused(400, /isn't a host's token/));
  await assert.rejects(phone.enrolByToken(listed[0]!.address, newHostToken()), refused(403, /isn't this host's token/));
  assert.equal(await phone.identity(), undefined);
  assert.equal(await phone.enrolByToken(listed[0]!.address, token.toUpperCase()), laptop.person);
  assert.deepEqual((await laptop.logs.me()).state.devices.map(item => [item.key, item.kind]), [[laptop.device, "host"], [phone.device, "app"]]);
  assert.deepEqual((await phone.workspaces()).map(item => [item.id, item.role]), [[ws, "owner"]], "it was given its person's workspaces as it was enrolled");
  assert.deepEqual((await phone.nearby({ named: ["127.0.0.1"], port: laptop.nearbyPort!, ports: 1 })).map(item => item.whose), ["yours"]);
  await assert.rejects(phone.enrolByToken(listed[0]!.address, token), refused(409, /already/), "a device of somebody's adds a host instead");

  const tablet = await app(t, "Fay's tablet");
  await assert.rejects(tablet.enrolByToken(laptop.address(), token), refused(403), "a token enrols one device");
  assert.equal(await laptop.logs.hostToken(), undefined, "and is gone once used");
  const next = (await laptop.logs.hostToken(true))!;
  assert.equal(await tablet.enrolByToken(laptop.address(), next), laptop.person, "asked, the host makes another");
  const pair = (await laptop.logs.hostToken(true))!;
  const racers = await Promise.all([app(t, "First"), app(t, "Second"), app(t, "Third")]);
  const raced = await Promise.allSettled(racers.map(racer => racer.logs.enrolAt(laptop.address(), pair)));
  assert.equal(raced.filter(result => result.status === "fulfilled").length, 1, "of enrolments with one token at once, one is let through");

  const kept = (await laptop.logs.setHostToken("new", { keep: true }))!;
  const desk = await app(t, "Fay's desk");
  assert.equal(await desk.enrolByToken(laptop.address(), kept), laptop.person);
  assert.equal(await laptop.logs.hostToken(), kept, "one its owner made to keep stays standing");

  const fresh = (await laptop.logs.setHostToken("new"))!;
  assert.notEqual(fresh, kept);
  assert.notEqual(fresh, token);
  const late = await app(t, "Late");
  await assert.rejects(late.enrolByToken(laptop.address(), kept), refused(403), "a new token ends the old one");
  await laptop.logs.setHostToken("off");
  assert.equal(await laptop.logs.hostToken(true), undefined, "a token turned off isn't made again by itself");
  await assert.rejects(late.enrolByToken(laptop.address(), fresh), refused(403), "and none works");
  const answer = parseNearbyAnswer(await (await fetch(`http://127.0.0.1:${laptop.nearbyPort}${NEARBY_PATH}`)).json());
  assert.equal(answer?.token, false, "the host says it takes no token");
});

test("an app that is somebody's adds a host it finds to its person's devices with the host's token, where the host's own identity would lose nothing", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const team = await laptop.logs.foundWorkspace("Team");
  const phone = await app(t, "Phone");
  await phone.enrol(await laptop.logs.enrolCode());
  const spare = await host(t, "Spare");
  const before = spare.person;
  assert.notEqual(before, laptop.person);
  const token = (await spare.logs.hostToken(true))!;

  const nobody = await app(t, "Nobody's");
  await assert.rejects(nobody.addHost(spare.address(), token), refused(409, /nobody's yet/));
  await assert.rejects(phone.addHost(spare.address(), newHostToken()), refused(403, /isn't this host's token/));
  assert.equal((await spare.logs.me()).person, before, "a wrong token changes nothing");
  const opened = await phone.identity();
  assert.equal(opened?.devices.length, 2);

  assert.equal(await phone.addHost(spare.address(), token), laptop.person);
  assert.equal((await spare.logs.me()).person, laptop.person, "the host is now a device of the app's person");
  const devices = (await phone.identity())!.devices.map(item => [item.key, item.kind]);
  assert.deepEqual(devices, [[laptop.device, "host"], [phone.device, "app"], [spare.device, "host"]]);
  await until(async () => (await spare.logs.workspaces()).map(item => item.id), ids => ids.includes(team), "the host fetching the workspaces of the identity it joined");
  await until(async () => (await phone.identity())?.devices.find(item => item.key === spare.device)?.address, Boolean, "the host telling the app where it is reached");
  assert.equal(await spare.logs.hostToken(), undefined, "the host dropped its token as it joined");
  const latecomer = await app(t, "Latecomer");
  await assert.rejects(latecomer.enrolByToken(spare.address(), token), refused(403), "so the token shown before enrols nobody into the identity it joined");
  const renewed = (await spare.logs.hostToken(true))!;
  assert.equal(await phone.addHost(spare.address(), renewed), laptop.person, "adding it again changes nothing");

  const shared = await host(t, "Shared");
  await app(t, "Shared's app").then(async other => other.enrolByToken(shared.address(), (await shared.logs.hostToken(true))!));
  await assert.rejects(phone.addHost(shared.address(), (await shared.logs.hostToken(true))!), refused(409, /other devices/), "a host whose identity has other devices stays theirs");

  const member = await host(t, "Member");
  const ws = await member.logs.foundWorkspace("Club");
  const friend = await host(t, "Friend", { nearby: false });
  const invitation = decodeMeshCode(await member.logs.inviteCode(ws, "member"));
  assert.ok(invitation?.kind === "join");
  await friend.logs.join(invitation);
  await assert.rejects(phone.addHost(member.address(), (await member.logs.hostToken(true))!), refused(409, /workspace Club with other people/), "nor does one in a workspace with others");
});

test("a host's token is made when asked and works for fifteen minutes unless kept", bounded, async t => {
  let clock = Date.now();
  const laptop = await host(t, "Laptop", { now: () => clock });
  assert.equal(await laptop.logs.hostTokenInfo(), undefined, "a host that answers nearby makes no token as it starts");
  assert.equal((await laptop.nearbyAnswer()).token, true, "and says it takes one, which pikibun mesh token makes");
  const first = (await laptop.logs.hostTokenInfo(true))!;
  assert.equal(Date.parse(first.expiresAt!) - clock, 15 * 60_000);
  clock += 16 * 60_000;
  assert.equal(await laptop.logs.hostToken(), undefined, "fifteen minutes on, it works no more");
  const second = (await laptop.logs.hostToken(true))!;
  assert.ok(second && second !== first.token, "asked, it makes another");
  const kept = (await laptop.logs.setHostToken("new", { keep: true }))!;
  clock += 1000 * 3600_000;
  assert.equal(await laptop.logs.hostToken(), kept, "one made to keep doesn't expire");
});

test("an impostor that answers in a host's name is given neither its token nor anything that would let it enrol", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const token = (await laptop.logs.hostToken(true))!;
  const seen: unknown[] = [];
  const impostor = await MeshEndpoint.open({
    transport: irohTransport(), secret: randomBytes(32), ...loopback,
    handle: request => {
      seen.push(request);
      if (request.type === "host-token") return { type: "host-token", proof: request.proof };
      if (request.type === "enrol" || request.type === "adopt") return { type: "enrolled", person: laptop.person };
      throw new MeshError(404, "Nothing here");
    },
  });
  t.after(() => impostor.close());
  const nobody = await app(t, "Nobody's");
  await assert.rejects(nobody.enrolByToken(impostor.address(), token), refused(502, /doesn't know this token/));
  const phone = await app(t, "Phone");
  await phone.enrol(await laptop.logs.enrolCode());
  await assert.rejects(phone.addHost(impostor.address(), token), refused(502, /doesn't know this token/));
  assert.deepEqual(seen.map(item => (item as { type: string }).type), ["host-token", "host-token"], "it was asked to prove the token, and given nothing after");
  assert.ok(!JSON.stringify(seen).includes(token), "and never the token itself");
  const proof = (seen[0] as { proof: string }).proof;
  const thief = await app(t, "Thief");
  await assert.rejects(thief.logs.enrolAt(laptop.address(), proof), refused(403), "what it was given proves the token for that impostor and that app alone");
  assert.equal(await nobody.identity(), undefined);
});

test("a host found nearby is dialled at the address it was found at, even where its log names nowhere", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const phone = await app(t, "Phone");
  await assert.rejects(phone.endpoint.ping({ device: laptop.device }, { timeoutMs: 5_000 }), refused(502, /nowhere to reach/));
  await phone.nearby({ named: ["127.0.0.1"], port: laptop.nearbyPort!, ports: 1 });
  phone.endpoint.hint(laptop.device, ["8.8.8.8"]);
  const answer = await phone.endpoint.ping({ device: laptop.device }, { timeoutMs: 10_000 });
  assert.ok(answer.milliseconds >= 0);
});

test("a route on this computer is a loopback address and port, and what a host says of it is read strictly", () => {
  for (const route of ["127.0.0.1:4433", "127.8.9.10:1", "[::1]:4433", "[::ffff:127.0.0.1]:4433"]) assert.ok(loopbackAddress(route), route);
  for (const route of [undefined, 4433, "", "127.0.0.1", "127.0.0.1:0", "127.0.0.1:65536", "127.0.0.1:080", "::1:4433", "[::2]:4433", "10.0.0.1:4433", "192.168.1.5:4433",
    "localhost:4433", "[fe80::1]:4433", "8.8.8.8:53"]) assert.ok(!loopbackAddress(route), String(route));
  for (const ip of ["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1", "[::1]"]) assert.ok(loopbackIp(ip), ip);
  for (const ip of [undefined, "", "localhost", "10.0.0.1", "::ffff:10.0.0.1", "fe80::1", "192.168.1.5"]) assert.ok(!loopbackIp(ip), String(ip));

  assert.equal(nearbyLocal(device, []), undefined);
  assert.equal(nearbyLocal(device, ["10.0.0.1:4433"]), undefined, "a host names no route here but a loopback one");
  const local = nearbyLocal(device, ["127.0.0.1:4433", "10.0.0.1:4433", "[::1]:4434", "127.0.0.1:4433"]);
  assert.deepEqual(local, { type: "pikibun-host-local", version: 1, device, direct: ["127.0.0.1:4433", "[::1]:4434"] });
  assert.deepEqual(parseNearbyLocal(JSON.parse(JSON.stringify(local))), { device, direct: ["127.0.0.1:4433", "[::1]:4434"] });
  for (const invalid of [null, [], { ...local, more: 1 }, { ...local, version: 2 }, { ...local, type: "pikibun-host" }, { ...local, device: "short" }, { ...local, direct: [] },
    { ...local, direct: "127.0.0.1:4433" }, { ...local, direct: ["192.168.1.5:4433"] }, { ...local, direct: ["127.0.0.1:4433", "10.0.0.1:1"] },
    { ...local, direct: ["127.0.0.1:1", "127.0.0.1:2", "127.0.0.1:3", "127.0.0.1:4", "127.0.0.1:5"] }]) {
    assert.equal(parseNearbyLocal(invalid), null, JSON.stringify(invalid));
  }
});

test("a host listens on this computer's loopback addresses alone with a second endpoint, and tells only a device on this computer where", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const routes = laptop.loopback();
  assert.ok(routes.length >= 1 && routes.every(route => loopbackAddress(route)), JSON.stringify(routes));
  assert.ok(routes.every(route => !(laptop.address().direct ?? []).includes(route)), "its loopback endpoint is a socket of its own");
  assert.ok(!JSON.stringify(laptop.address()).includes(routes[0]!), "and is in no address it signs or tells devices nearby");
  const answered = await get(laptop.nearbyPort!, { path: NEARBY_LOCAL_PATH });
  assert.ok(answered !== "closed" && answered.status === 200);
  assert.deepEqual(parseNearbyLocal(JSON.parse(answered.body)), { device: laptop.device, direct: routes });
  assert.deepEqual(await get(laptop.nearbyPort!, { path: NEARBY_LOCAL_PATH, method: "POST" }), { status: 404, body: "" });
  assert.equal(await get(laptop.nearbyPort!, { path: NEARBY_LOCAL_PATH, host: "rebind.attacker.example" }), "closed");
  assert.deepEqual(await findLocal({ port: laptop.nearbyPort!, ports: 1, timeoutMs: 2_000 }), [{ device: laptop.device, direct: routes }]);

  const lan = Object.values(networkInterfaces()).flat().find(entry => entry && !entry.internal && entry.family === "IPv4")?.address;
  if (lan) {
    const wide = await serveNearby(() => laptop.nearbyAnswer(), { port: 0, host: "0.0.0.0" }, () => laptop.localAnswer());
    t.after(() => wide?.close());
    const asked = await get(wide!.port, { path: NEARBY_LOCAL_PATH, at: lan, host: lan });
    assert.ok(asked === "closed" || asked.status === 404, "a device on another computer isn't told");
    const loop = await get(wide!.port, { path: NEARBY_LOCAL_PATH });
    assert.ok(loop !== "closed" && loop.status === 200, "and the same server tells one on this computer");
  }

  let output = "";
  await meshMain(["status", "--state-dir", laptop.directory], text => { output += text; });
  assert.ok(output.includes(`for apps on this computer alone, at ${routes.join(", ")}`), output);

  const quiet = await host(t, "Quiet", { nearby: false });
  assert.deepEqual(quiet.loopback(), [], "a host that answers nobody nearby opens no endpoint on loopback");
  assert.equal(quiet.localAnswer(), undefined);
});

test("an app on the host's computer reaches it on loopback, even where every address the host names is dead", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const phone = await app(t, "Phone", { port: laptop.nearbyPort!, ports: 1 });
  const dead = { device: laptop.device, direct: ["127.0.0.1:9"] };
  assert.deepEqual(await phone.here(), [laptop.device]);
  const started = Date.now();
  const answer = await phone.endpoint.ping(dead, { timeoutMs: 10_000 });
  assert.ok(Date.now() - started < 5_000, "it doesn't wait on the dead address first");
  assert.equal(answer.path.kind, "direct");
  assert.ok(laptop.loopback().includes(answer.path.address!), `${answer.path.address} is the host's loopback endpoint`);
  assert.equal(meshLink(answer.path).network, "local");
  assert.equal((await phone.endpoint.path(laptop.device))?.address, answer.path.address);
  for (let index = 0; index < 5; index++) {
    const again = await phone.endpoint.ping(dead, { timeoutMs: 5_000 });
    assert.equal(again.path.address, answer.path.address, "the connection stays on loopback");
    await new Promise(resolve => { setTimeout(resolve, 300); });
  }
  assert.deepEqual(await phone.here(), [laptop.device], "looking again keeps the route");

  const browser = await app(t, "Elsewhere", false);
  assert.deepEqual(await browser.here(), [], "an app told not to look finds nothing");
});

test("an app that reached the host elsewhere first moves to loopback once the old connection goes, and keeps it", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const phone = await app(t, "Phone", { port: laptop.nearbyPort!, ports: 1 });
  const first = await phone.endpoint.ping(laptop.address(), { timeoutMs: 10_000 });
  assert.ok((laptop.address().direct ?? []).includes(first.path.address!), "first at the address the host signs");
  await phone.here();
  assert.equal((await phone.endpoint.ping(laptop.address(), { timeoutMs: 10_000 })).path.address, first.path.address, "a connection already made is kept");
  assert.ok(await phone.endpoint.reopen("none"));
  await phone.here();
  for (let index = 0; index < 8; index++) {
    const answer = await phone.endpoint.ping(laptop.address(), { timeoutMs: 10_000 });
    assert.ok(laptop.loopback().includes(answer.path.address!), `ping ${index} went ${answer.path.address}`);
    await new Promise(resolve => { setTimeout(resolve, 250); });
  }
});

test("a route that didn't answer is tried again after five minutes", bounded, async t => {
  const laptop = await host(t, "Laptop");
  let clock = 1_000_000;
  const phone = await MeshEndpoint.open({ transport: irohTransport(), secret: randomBytes(32), ...loopback, now: () => clock });
  t.after(() => phone.close());
  assert.ok(phone.local(laptop.device, ["127.0.0.1:9"]));
  await phone.ping(laptop.address(), { timeoutMs: 10_000 });
  assert.ok(!phone.local(laptop.device, ["127.0.0.1:9"]));
  clock += 4 * 60_000;
  assert.ok(!phone.local(laptop.device, ["127.0.0.1:9"]), "not within five minutes");
  clock += 2 * 60_000;
  assert.ok(phone.local(laptop.device, ["127.0.0.1:9"]), "and again after");
});

test("a host that opens its main endpoint again keeps what came in on loopback, and takes more there meanwhile", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const phone = await app(t, "Phone", { port: laptop.nearbyPort!, ports: 1 });
  await phone.here();
  const dead = { device: laptop.device, direct: ["127.0.0.1:9"] };
  const first = await phone.endpoint.ping(dead, { timeoutMs: 10_000 });
  assert.ok(laptop.loopback().includes(first.path.address!));
  const reopening = laptop.endpoint.reopen("none");
  const tablet = await app(t, "Tablet", { port: laptop.nearbyPort!, ports: 1 });
  await tablet.here();
  const during = await tablet.endpoint.ping(dead, { timeoutMs: 10_000 });
  assert.ok(await reopening);
  assert.ok(laptop.loopback().includes(during.path.address!), "a device on this computer was taken on loopback while the main endpoint was opened again");
  const after = await phone.endpoint.ping(dead, { timeoutMs: 10_000 });
  assert.equal(after.path.address, first.path.address, "and the connection made before is the one still used");
  assert.ok(laptop.endpoint.connected().some(item => item.device === phone.device), "the host still holds it");
  assert.deepEqual(await phone.here(), [laptop.device], "and its route is still taken");
});

test("a route on this computer that doesn't answer is given up quickly, for the host's other addresses, and not tried again", bounded, async t => {
  const laptop = await host(t, "Laptop");
  const phone = await app(t, "Phone");
  assert.ok(phone.endpoint.local(laptop.device, ["127.0.0.1:9"]));
  const started = Date.now();
  const answer = await phone.endpoint.ping(laptop.address(), { timeoutMs: 10_000 });
  assert.ok(Date.now() - started < 6_000, `${Date.now() - started} ms`);
  assert.ok((laptop.address().direct ?? []).includes(answer.path.address!), "it went to the address the host signs");
  assert.ok(!phone.endpoint.local(laptop.device, ["127.0.0.1:9"]), "the route that didn't answer isn't taken again");
  assert.ok(!phone.endpoint.local(laptop.device, ["10.0.0.1:4433"]), "nor one that isn't on this computer");
  assert.ok(!phone.endpoint.local(phone.device, laptop.loopback()), "nor one to itself");
  assert.ok(phone.endpoint.local(laptop.device, ["127.0.0.1:10"]));
  const pinging = phone.endpoint.ping(laptop.address(), { timeoutMs: 10_000 });
  assert.ok(phone.endpoint.local(laptop.device, ["127.0.0.1:10"]), "the route is looked up again while it is dialled");
  await pinging;
  const again = Date.now();
  await phone.endpoint.ping(laptop.address(), { timeoutMs: 10_000 });
  assert.ok(Date.now() - again < 1_000, "and the route looked up again is given up with the one that failed");
  const stranger = (await newDeviceKey()).publicKey;
  await assert.rejects(phone.endpoint.ping({ device: stranger }, { timeoutMs: 5_000 }), refused(502, /nowhere to reach/));
  assert.ok(phone.endpoint.local(stranger, ["127.0.0.1:9"]), "the same route to another device is another route");
  await assert.rejects(phone.endpoint.ping({ device: stranger }, { timeoutMs: 5_000 }), refused(502, /didn't answer on this computer/));
});

test("pikibun mesh token shows the token, and while the host runs a code that does the same from anywhere", bounded, async t => {
  const laptop = await host(t, "Laptop");
  let output = "";
  await meshMain(["token", "--state-dir", laptop.directory], text => { output += text; });
  const token = (await laptop.logs.hostToken())!;
  assert.ok(output.startsWith(`${token}\n`), output);
  assert.match(output, /It enrols one device, until \d{4}-/);
  const code = /mesh-enrol1\.\S+/.exec(output)?.[0];
  const decoded = decodeMeshCode(code);
  assert.ok(decoded?.kind === "enrol" && decoded.secret === token && decoded.person === laptop.person && decoded.address.device === laptop.device);
  const phone = await app(t, "Phone");
  assert.equal(await phone.enrol(code!), laptop.person, "the code enrols an app like any other");
  const other = await app(t, "Other");
  await assert.rejects(other.enrol(code!), refused(403), "and once, as the token does");

  output = "";
  await meshMain(["token", "--state-dir", laptop.directory, "--new"], text => { output += text; });
  const fresh = (await laptop.logs.hostToken())!;
  assert.notEqual(fresh, token);
  assert.ok(output.startsWith(`${fresh}\n`) && output.includes("no longer works"));
  output = "";
  await meshMain(["token", "--state-dir", laptop.directory, "--off"], text => { output += text; });
  assert.match(output, /token is off/);
  await assert.rejects(meshMain(["token", "--state-dir", laptop.directory, "--new", "--off"], () => {}), /goes with neither/);
  await assert.rejects(meshMain(["token", "--state-dir", laptop.directory, "--keep", "--off"], () => {}), /goes with neither/);
  output = "";
  await meshMain(["token", "--state-dir", laptop.directory, "--keep"], text => { output += text; });
  assert.match(output, /doesn't expire/);
  assert.equal((await laptop.logs.hostTokenInfo())?.expiresAt, undefined);
  assert.match(tokenText("abcde-fghjk-mnpqr-stvwx-yz012", undefined), /While the host runs/);
  assert.match(discoveredText([], new Set()), /No host answered/);
  assert.match(discoveredText([{ device, name: "Mine", address: { device }, token: true, at: "10.0.0.2:47474" }], new Set([device])), /Mine: one of your devices\n.*\n {2}found at 10\.0\.0\.2:47474 \(LAN\)\n/);
  assert.match(discoveredText([{ device, name: "Tail", address: { device }, token: true, at: "100.101.102.103:47474" }], new Set()), /found at 100\.101\.102\.103:47474 \(Tailscale\)/);
  assert.match(discoveredText([{ device, name: "Zt", address: { device }, token: true, at: "10.147.17.5:47474" }], new Set(), [{ network: "zerotier", cidr: "10.147.17.1/24" }]), /found at 10\.147\.17\.5:47474 \(ZeroTier\)/);
});
