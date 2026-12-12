import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { MeshEndpoint } from "../packages/shared/src/mesh-endpoint.js";
import { meshInterfaces, meshLink, meshLinkMethod, meshLinkSentence, meshLinkSummary, meshNetworkOf, pathAddress, irohRelayLink, steadyAddresses } from "../packages/shared/src/mesh-network.js";

test("an address says which network it is on", () => {
  const cases: [string, string | undefined][] = [
    ["127.0.0.1:4000", "local"], ["[::1]:4000", "local"], ["localhost", "local"],
    ["192.168.1.20:41234", "lan"], ["10.0.0.2", "lan"], ["172.20.1.1:1", "lan"], ["169.254.3.4:1", "lan"], ["[fe80::1%en0]:7842", "lan"], ["[fd12:3456:789a::1]:1", "lan"],
    ["100.101.102.103:41641", "tailscale"], ["[fd7a:115c:a1e0::1234]:41641", "tailscale"], ["my-pc.tail1234.ts.net", "tailscale"],
    ["[fc9c:4a13:59ab:cd12:3456::1]:9993", "zerotier"], ["[fd8b:d4b6:1234:5678:9099:9312:3456:789a]:9993", "zerotier"], ["box.zt", "zerotier"],
    ["203.0.113.7:7842", "internet"], ["[2001:db8::7]:7842", "internet"], ["[::ffff:192.168.1.4]:1", "lan"],
    ["nas.local:47474", "lan"], ["nas", undefined], ["not an address", undefined],
  ];
  for (const [address, network] of cases) assert.equal(meshNetworkOf(address), network, address);
});

test("a host's steady addresses are those on its LAN, Tailscale and ZeroTier, not the internet's, a link's own or this computer's loopback, which another device would dial as its own", () => {
  assert.deepEqual(steadyAddresses([
    "203.0.113.7:35315", "192.168.1.20:41234", "100.101.102.103:41234", "127.0.0.1:41234", "[::1]:41234", "169.254.3.4:41234", "[fe80::1]:41234", "[2001:db8::7]:41234",
    "[fd7a:115c:a1e0::1234]:41234", "192.168.1.20:41234",
  ]), ["100.101.102.103:41234", "192.168.1.20:41234", "[fd7a:115c:a1e0::1234]:41234"]);
  assert.deepEqual(steadyAddresses(["203.0.113.7:35315"]), []);
});

test("an interface of this computer names the network a private address is on", () => {
  const interfaces = meshInterfaces({
    lo: [{ family: "IPv4", cidr: "127.0.0.1/8", internal: true }],
    eth0: [{ family: "IPv4", cidr: "192.168.1.5/24" }],
    ztabcdef12: [{ family: "IPv4", cidr: "10.147.17.9/24" }, { family: "IPv6", cidr: "fd8b::1/88" }],
    feth1234: [{ family: 4, cidr: "172.24.0.3/16" }],
    tailscale0: [{ family: "IPv4", cidr: "100.64.0.1/32" }],
  });
  assert.deepEqual(interfaces, [{ network: "zerotier", cidr: "10.147.17.9/24" }, { network: "zerotier", cidr: "172.24.0.3/16" }, { network: "tailscale", cidr: "100.64.0.1/32" }]);
  assert.equal(meshNetworkOf("10.147.17.200:9993", interfaces), "zerotier");
  assert.equal(meshNetworkOf("172.24.9.9:1", interfaces), "zerotier");
  assert.equal(meshNetworkOf("10.147.18.2:9993", interfaces), "lan", "outside the ZeroTier network's range, a private address is a LAN's");
  assert.equal(meshNetworkOf("192.168.1.20:1", interfaces), "lan");
  assert.equal(meshNetworkOf("10.1.2.3", [{ network: "zerotier", cidr: "10.0.0.0/4" }]), "lan", "a hint wider than a /8 isn't believed");
  assert.equal(meshNetworkOf("11.1.2.3", [{ network: "zerotier", cidr: "10.0.0.0/7" }]), "internet");
});

test("a path's address is kept as an IP address and port, or as its relay's URL", () => {
  assert.equal(pathAddress("direct", "192.168.1.20:41234"), "192.168.1.20:41234");
  assert.equal(pathAddress("direct", "ip:192.168.1.20:41234"), "192.168.1.20:41234");
  assert.equal(pathAddress("direct", "[fe80::1]:7842"), "[fe80::1]:7842");
  assert.equal(pathAddress("relay", "relay:https://relay.pikibun.com"), "https://relay.pikibun.com/");
  assert.equal(pathAddress("relay", "https://relay.pikibun.com./"), "https://relay.pikibun.com./");
  assert.equal(pathAddress("relay", "192.168.1.20:4"), undefined);
  assert.equal(pathAddress("direct", "https://relay.pikibun.com/"), undefined);
  assert.equal(pathAddress("direct", "evil\nline"), undefined);
  assert.equal(pathAddress("unknown", "192.168.1.20:41234"), undefined);
  assert.equal(pathAddress("direct", 42), undefined);
  assert.equal(pathAddress("direct", "1".repeat(301)), undefined);
});

test("a link says its network and method, in words", () => {
  const lan = meshLink({ kind: "direct", rttMs: 2.6, address: "192.168.1.20:41234" });
  assert.deepEqual(lan, { method: "direct", network: "lan", address: "192.168.1.20:41234", rttMs: 3 });
  assert.equal(meshLinkSummary(lan), "LAN · Direct, 3 ms");
  assert.equal(meshLinkSentence(lan), "directly over the LAN (192.168.1.20:41234)");

  const relayed = meshLink({ kind: "relay", rttMs: 80, address: "https://relay.pikibun.com/" });
  assert.deepEqual(relayed, { method: "relay", network: "internet", address: "https://relay.pikibun.com/", rttMs: 80 });
  assert.equal(meshLinkSummary(relayed), "Internet · Relay through relay.pikibun.com (Pikibun's, public), 80 ms");
  assert.equal(meshLinkSentence(relayed), "through Pikibun's public relay relay.pikibun.com");
  assert.equal(meshLinkMethod(meshLink({ kind: "relay" })), "Relay");
  assert.equal(meshLinkSentence(meshLink({ kind: "relay" })), "through a relay");
  assert.equal(meshLinkSummary(meshLink({ kind: "relay", address: "http://192.168.1.2:3340/" })), "LAN · Relay through 192.168.1.2:3340 (private)");
  const iroh = meshLink({ kind: "relay", rttMs: 40, address: "relay:https://euc1-1.relay.n0.iroh.link./" });
  assert.equal(meshLinkSummary(iroh), "Internet · Relay through euc1-1.relay.n0.iroh.link (iroh's, public), 40 ms");
  assert.equal(meshLinkSentence(iroh), "through iroh's public relay euc1-1.relay.n0.iroh.link");
  assert.equal(irohRelayLink(iroh), true);
  assert.equal(irohRelayLink(relayed), false, "Pikibun's public relay is the default, and not one of iroh's");
  assert.equal(irohRelayLink(lan), false);

  const tailnet = meshLink({ kind: "direct", address: "100.101.102.103:41641" });
  assert.equal(meshLinkSummary(tailnet), "Tailscale · Direct");
  assert.equal(meshLinkSentence(tailnet), "directly over Tailscale (100.101.102.103:41641)");
  assert.equal(meshLinkSentence(meshLink({ kind: "direct", address: "203.0.113.7:7842" })), "directly over the internet (203.0.113.7:7842)");
  assert.equal(meshLinkSentence(meshLink({ kind: "direct" })), "directly");
  assert.deepEqual(meshLink({ kind: "unknown", address: "192.168.1.20:41234" }), { method: "unknown" });
  assert.equal(meshLinkSummary(meshLink({ kind: "unknown" })), "Connected by a path iroh didn't name");
});

test("an endpoint tells the path to a device it holds a connection to, with the address it uses", async () => {
  const loopback = { relays: "none", bind: "127.0.0.1:0" } as const;
  const [host, app] = await Promise.all([
    MeshEndpoint.open({ transport: irohTransport(), secret: randomBytes(32), ...loopback }),
    MeshEndpoint.open({ transport: irohTransport(), secret: randomBytes(32), ...loopback }),
  ]);
  try {
    assert.equal(await app.path(host.device), undefined, "nothing is told of a device it isn't connected to");
    const { path } = await app.ping(host.address());
    assert.equal(path.kind, "direct");
    assert.match(path.address ?? "", /^127\.0\.0\.1:\d+$/);
    const told = await app.path(host.device);
    assert.deepEqual([told?.kind, told?.address], ["direct", host.address().direct?.[0]]);
    assert.equal(meshLink(told!).network, "local");
    const back = await host.path(app.device);
    assert.deepEqual([back?.kind, back?.address], ["direct", app.address().direct?.[0]], "and the device it was dialled by, on the connection it accepted");
  } finally {
    await Promise.all([host.close(), app.close()]);
  }
});
