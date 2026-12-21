# Relays of our own

Status: built on hosts, as part 7d of [step 7](mesh.md#step-7-in-parts): [decision 9](mesh.md#decisions)'s relay
beside a host. `pikibun connect --serve-relay` (`apps/runner/src/connect-cli.ts`) starts iroh's relay server from
`apps/runner/src/mesh/relay.ts`, which writes its configuration, answers who may use it from the host's logs and
keeps it running; `HostMesh` (`apps/runner/src/mesh/host.ts`) starts it before its endpoint and uses it first.
`relay.pikibun.com` is the public relay every workspace names until its owners and admins choose otherwise
([below](#relaypikibuncom)); what it needs to be served is in `deploy/relay` with a runbook in
[Relays](../relays.md): the server, its name and its certificate are the project owner's. A workspace's owners and admins choose the relays
every device of its members uses, and the app names the relay each connection goes through
([below](#a-workspaces-relays)), which closes gap 3 of
[the evaluation of end-to-end encryption](mesh-e2ee.md#where-it-isnt-worst-first). Every choice below that changes who may
use a relay is marked **Proposed**: it is built that way, and it is the owner's to confirm.

## Why

Two peers talk directly where their networks allow, and through a relay otherwise. Until now the relays were the
public ones, iroh's, which iroh documents as rate-limited and for
development and hobby use ([the public relays](mesh-nearby.md#the-public-relays)). A team leans on a relay more
than that suggests:

- **A browser connects only through a relay**, and only through one with a certificate browsers trust, as a page
  served over HTTPS opens no plain connection ([relays a browser can use](mesh-browser.md#relays-a-browser-can-use)).
- **A phone on a mobile network** stayed on the relay in every measurement ([What was measured](mesh.md#what-was-measured)).
- **A direct path needs a relay with QUIC address discovery**, which tells a peer behind NAT the public address it is
  seen at. In the one measurement through a relay without it, the peers stayed on the relay.

Decision 9 has a host with a public address, a domain name and a certificate run iroh's relay beside the connector,
for its workspaces' devices. This is that.

## `pikibun connect --serve-relay`

```
pikibun connect --serve-relay https://relay.example.com --relay-contact ops@example.com
pikibun connect --serve-relay https://relay.example.com --relay-cert fullchain.pem --relay-key key.pem
pikibun connect --serve-relay http://203.0.113.5:3340
```

- **An option of `connect`, not a command of its own.** The relay asks the host who may use it, and the host
  answers from its logs, which only the running host keeps current; and the host's address must name the relay,
  which only the host's endpoint can do. As one process, the relay starts before the endpoint and ends with it, and
  nothing has to find a running host or agree with one. A relay with no host beside it is iroh's own server,
  configured by hand, as `relay.pikibun.com` is ([below](#relaypikibuncom)).
- **The address is the one peers reach it at**: `https://NAME` (any port where the certificate is given; 443 for
  Let's Encrypt), or `http://ADDRESS:PORT` for a relay without a certificate. No path, query or credentials. The
  app's own host (the desktop app's) serves none.
- **The host uses its own relay first**: its endpoint's relays are its own, then those its workspaces name or,
  where none does, the public ones; where its workspaces name only others, it uses theirs
  ([a workspace's relays](#a-workspaces-relays)). iroh keeps as its home the relay that answers first, which is the one on its own
  computer, and the host's address names its home: in its person's log, in its codes and in its answer nearby. Where
  its own relay is down, iroh takes the next, and the address names that one.
- **It says so** as it starts: `Serving iroh's relay at https://relay.example.com/ beside this host, for the
  devices of its person and of its workspaces' members; this host uses it first.`

### iroh's relay, as a program beside the host

iroh's Node.js binding has an endpoint and no relay server, so the host runs iroh's own: the `iroh-relay` binary,
version 1.6.0, the one CI installs for the browser's proof and the one these tests run against. A person installs
it with Rust's cargo (`cargo install iroh-relay --version 1.6.0 --features server --locked`); the host finds it on
`PATH`, or as `--iroh-relay PATH` or `IROH_RELAY` name it, and where it can't start it, says how to install it and
starts nothing. The binding is 1.2 and the relay 1.6; in the measurements an iroh relay 1.5.0 carried the binding's
connections.

- **Its configuration is written for each start**, to `mesh/relay/relay.toml` in the host's state (`0600`), from the
  options: iroh's own keys and nothing else, so what the file says is iroh's to document.
- **It is kept running.** A relay that ends is started again after 5 seconds, and a start that fails is tried again
  after 10, 20, up to a minute, for as long as the host runs; the wait starts over once one has run for a minute. Each
  end and each failed start is said with the last lines the relay wrote. A relay that can't
  start at all, or doesn't listen within 30 seconds, stops the host from starting.
- **It is stopped with the host**: asked to end, and killed five seconds later if it hasn't. A host whose process is
  killed leaves its relay running; the next start finds the relay's port taken, says so and starts nothing, rather
  than run beside a relay that asks a host no longer there.
- **Metrics are off**: iroh's server would otherwise open a metrics port (9090) on the same addresses.

### Certificates

- **From Let's Encrypt** (`--relay-contact EMAIL`): iroh's relay asks for one itself, checks it on port 443
  (TLS-ALPN-01), renews it, and keeps it and its account in `mesh/relay/certificates`. The name must resolve to this
  computer and port 443 reach it. A name, not an IP address.
- **From files** (`--relay-cert FILE --relay-key FILE`, PEM): iroh reads them again as they change
  (`cert_mode = "Reloading"`), so a certificate renewed by another tool (certbot, a company's own) is taken without a
  restart.
- **Ports**, with a certificate: HTTPS on the address's port (443), plain HTTP on 80, which answers only iroh's
  captive-portal probe, and **QUIC address discovery on UDP 7842**. Ports below 1024 need the right to bind them,
  which is the relay binary's alone, not the host's: `sudo setcap cap_net_bind_service=+ep "$(command -v iroh-relay)"`
  on Linux.
- **Without a certificate** (`http://`), the relay serves on the address's port alone, and **without QUIC address
  discovery**, which iroh's relay serves only with TLS. Peers behind NAT then learn no public address from it, so a
  direct path is less likely, and a browser can't use it from a page served over HTTPS. The network between sees
  what the relay sees.

## Who may use it

**Proposed.** iroh's relay can be limited to listed endpoint IDs, or ask an HTTP address for each endpoint that
connects (its `access.http`): `POST` with the endpoint's ID in `X-Iroh-Endpoint-Id`, admitted on `200` with `true`.
The host answers that, on `127.0.0.1` at a port of its own, from its own logs:

- **Admitted** (`--relay-access members`, the default): the host itself; every device of its person; and every
  device of every member of each workspace it keeps in which its person has a role. An endpoint's ID is its device
  key ([the device key](mesh.md#what-is-built)), so a host or an app is known by the key its person's log lists.
- **And whom the hosts that use it vouch for** ([below](#vouching-for-a-hosts-other-workspaces)): the members of
  their other workspaces, which this host doesn't keep, so that a host whose home is this relay is reached by all of
  its workspaces' members and not only by this host's.
- **And anyone, while a code this host made is unused and not yet too old** (an enrolment or an invitation, for 15
  minutes). Whoever a code is for has a key the logs don't name yet, and a device on another network reaches the host
  through its relay: without this, enrolling a phone or a member's new host would work only where a direct path
  happened to. A host's token isn't counted: it may be kept for good, and the relay would be open as long.
- **Refused**: everyone else, including a member removed, once the host has the removal, and a member's device the
  host hasn't heard of yet, until it syncs. What was admitted is kept for 5 seconds.
- **A browser isn't admitted**, by design and not by choice: a browser's endpoint has a key made at each page load,
  which its device key signs for once connected ([the key that can't be exported](mesh-browser.md#the-key-that-cant-be-exported)), and no log names it. A
  relay limited to members therefore carries no browser, and a browser can't reach a host whose home is such a
  relay, as a browser connects only through the relay a host is reached at. `--relay-access everyone` opens it.
  Admitting browsers would need the relay to take something else than a key, such as iroh's shared token, which a
  browser sends in the address and the Node.js binding doesn't send at all; or a relay server of our own.
- **Only the relay asks.** The host makes a secret for each start and gives it to the relay in its environment, never
  in the configuration file; a request without it is refused. The address is on loopback.
- `--relay-access everyone` is iroh's default: any peer.

### Vouching for a host's other workspaces

**Built**, as the owner chose it among the ways around [a device's one home relay](#the-setting):
`apps/runner/src/mesh/relay-vouch.ts`, the `relay-vouch` request in `packages/shared/src/mesh.ts`, and
`HostMesh` (`apps/runner/src/mesh/host.ts`), which answers it and sends it.

A host in workspaces A and B has one home relay. Where A names a relay that a member's host serves, limited to
members, and the host settles on it, a member of B who isn't in A dials the host there and is refused: the relay's
host keeps A's log and not B's, so it doesn't know B's members, and relays don't pass traffic to one another. So
the host that uses the relay says whom it should carry.

- **What is sent**: `{ "type": "relay-vouch", "relay": URL, "devices": [KEY, ...] }`, the devices this host's own
  relay would admit from its logs: its person's, and those of every member of each workspace it keeps in which its
  person has a role, not turned off there. Its person's own come first; at most 1,024 (`meshLimits.relayVouched`),
  which fits a message.
- **To whom**: every host, of its person or of a member of one of its workspaces, whose signed address names, as its
  relay, one of the relays its workspaces chose (a workspace that keeps the default names none of its own). A
  member's host turned off in a workspace isn't sent it for that workspace's sake, as it isn't listened to there
  (#706); it still is where another workspace the two share chose relays of its own and it isn't off there. A host
  that serves a relay uses it as its home where a workspace names it ([above](#a-workspaces-relays)), so its address
  is how the others find it. A host that only uses that relay answers `404`, and isn't asked again for half an hour.
- **When**: at start, after each pull that changed a log, and every minute, sending only where what it would send
  changed or was last sent five minutes ago or more (`RelayVouching`). A host that is nobody's device yet sends
  nothing.
- **Who is listened to** (`answerVouch`): only a host that serves the relay named and limits it to members; only a
  device on its own endpoint's key, not a browser's connection key; and only this host's person's devices or the
  devices, not turned off, of the members of a workspace that this host keeps, in which its person has a role, and
  that names the relay. Anyone else is answered `403`, and a host asked about another relay `404`.
- **What is kept** (`RelayVouches`): in memory, a list per device that vouched, replacing its last, for 15 minutes,
  for at most 128 devices that vouched, the oldest dropped first. The relay admits a vouched key only while the device
  that vouched for it would still be listened to, so a member removed from A, or A naming another relay, ends what
  they vouched for at the next answer, at most 5 seconds later.
- **Older hosts** answer the request `404` as one they don't know, and the sender waits half an hour before asking
  them again; a host that doesn't send it leaves its other workspaces' members refused, as before.

What it costs, and what it doesn't protect against:

- **A member of a workspace that names the relay can have it carry anyone**, up to 1,024 keys for as long as they
  keep vouching. That is the relay's bandwidth, not its authority: relays read nothing ([decision 9](mesh.md#decisions)),
  and a key carried still reaches only the hosts that admit it. Removing the member, or naming another relay, ends it.
- **The relay's host learns the device keys of the members of its users' other workspaces**: not their names, their
  roles or which workspace they are in, and no more than the relay sees once they connect through it.
- **A host that restarts forgets what it was told**: the hosts that use its relay vouch again within five minutes, and
  until then the members of their other workspaces are refused there, as before.
- **The console's relay** ([below](#a-private-relay-that-asks-the-console)) doesn't take vouches: it carries the
  workspaces an administrator shared with it.

## `relay.pikibun.com`

What the project needs to serve its relay, for the owner to run: `deploy/relay` holds a Dockerfile that builds iroh's
relay 1.6.0 from crates.io with its lock file, a `relay.toml` for `relay.pikibun.com`, and a Compose file that runs it
on the computer's own network as a user of its own, with only the right to bind low ports. The runbook is
[Relays](../relays.md#relaypikibuncom).

**Changed**: the owner first asked for a public relay at `relay.pikibun.com`, listed first among the public relays;
then made it private, asking the console ([below](#a-private-relay-that-asks-the-console)); and now made it public
again, and the relay **every workspace names by default**, which its owners and admins keep or remove explicitly.

- **The default of a workspace's relays**: a workspace whose log has no `relays` setting (or one that can't be read)
  names `DEFAULT_WORKSPACE_RELAYS`, `relay.pikibun.com` alone (`workspaceRelaysOf`,
  `packages/shared/src/mesh-relays.ts`). It is shown on the workspace's Relays as the relays named, marked the
  default, with **Remove** beside it as beside any other; `GET /api/workspaces/:workspace/relays` says `chosen:
  false`. An owner or admin keeps it, names others in its place, or names none: `{ "relays": [] }`, which the
  setting now takes (**Name no relay**, `pikibun mesh relays WORKSPACE --none`). Taking the setting away (`null`,
  **Use the default**, `--clear`) names the default again.
- **Not hidden in each device**: removing `relay.pikibun.com` from a workspace is a real choice, which its members'
  devices follow: a device whose workspaces all named none uses iroh's public relays. What a device uses before it
  holds any workspace is `relay.pikibun.com` too ([below](#where-a-device-falls-back-to-irohs-relays)).
- **Which devices the default moves** (`RelayFollower.wanted`, `packages/shared/src/mesh-relay-policy.ts`): one
  opened with the public relays (`plainRelays`: `PUBLIC_RELAYS` or iroh's `default`). A host that serves a relay of
  its own keeps it, a host or a test started with `--relay none` keeps none, until a workspace's owners and admins
  choose relays themselves, and the console keeps its `MESH_RELAYS` always ([E](#where-a-device-falls-back-to-irohs-relays)). A browser keeps its page's relays,
  which its Content-Security-Policy allows, until its workspace chooses (`relayPolicy` leaves out a default for a
  browser).
- **Open to everyone**: its `relay.toml` sets iroh's `access = "everyone"`, the configuration a host writes for
  `--serve-relay … --relay-access everyone`, and asks nobody whom to carry, since every workspace names it. It
  carries browsers too, so a workspace's relays no longer leave it out for a browser (`relayProblem`).
- **Described as Pikibun's public relay**: `relayKind` calls it public, as iroh's are; `relayKindLabel` and
  `relayDescription` tell the two apart (`Relay through relay.pikibun.com (Pikibun's, public)`, "Pikibun's public
  relay relay.pikibun.com"). The note under the Hosts list still names only the hosts reached through iroh's relays
  (`irohRelayLink`), which iroh limits in rate.
- **What it costs**: every device of a workspace that keeps the default depends on one server, which learns who talks
  to whom of all of them. Where it is down, they are reached only by a direct path. A workspace that would rather
  have it otherwise names relays of its own, or none.
- **A certificate from Let's Encrypt**, for the name, on port 443, and QUIC address discovery on UDP 7842. It can't be
  behind a proxy that ends TLS or carries no UDP, such as Cloudflare's: its DNS record points at the server itself.
- **It admits Pikibun's releases by a token, with limits on rate** ([below](#pikibuns-releases-by-a-token)): 20 new
  connections a second for the whole relay (bursts of 100), and 2 MiB a second from each device (bursts of 8 MiB),
  iroh's `[limits]`, which the owner sets to what the server allows.
- `tests/mesh-relay.test.ts` checks that `deploy/relay/relay.toml` is what a host writes for the same name, with
  `access.shared_token = []` for `access = "everyone"` and the limits after it, that its Compose file and its
  systemd unit give it the token and no console's, that it is the default, and that the Dockerfile and CI install
  the same version the code names. `tests/mesh-workspace-relays.test.ts` checks the default, naming none, and which
  devices it moves.

### Where a device falls back to iroh's relays

**Changed** ([#660](https://github.com/OpenCara/pikibun/issues/660)): after the workspace default, a device still
used iroh's public relays while it held no workspace (enrolling, joining, connecting with a host's token, founding or
recovering), where it held none with a role, in a browser whose page named no relays, in the console with
`MESH_RELAYS` unset, and on a host given `--relay public` or `iroh`. The owner chose all five remedies:

- **A. `relay.pikibun.com` is the device fallback too**: `PUBLIC_RELAYS` is `relay.pikibun.com` alone, what a host
  (`meshRelays`) and a native app open with. iroh's are kept for a device whose workspaces all named none
  (`RelayFollower.wanted`, `fallback: "none-named"`), so removing the default stays a real choice. A device opened
  with iroh's (an older build's choice, `--relay iroh`) counts as opened with the public relays (`plainRelays`).
- **B. iroh's after it, as a fallback only**: listing both to iroh would let it keep the fastest as home, often iroh's.
  Instead, a device that uses `relay.pikibun.com` by default (opened with the public relays, and no workspace named
  it explicitly) asks its `/ping` (`relayAnswers`, which waits 10 seconds for the answer, at most every half minute)
  and, where three checks in a row got no answer (`UNANSWERED_CHECKS`), opens with iroh's (`fallback: "unanswered"`)
  and says so in its log, coming back once it answers. After a check without an answer it keeps the relays it has and
  asks again five seconds later; an answer starts the count again. A device that isn't on `relay.pikibun.com`, on
  iroh's after falling back say, doesn't move to it after a check without an answer. Checks asked for at once share
  one request, and the app's **Relays** page reads the relays without one (`MeshClient.relayPolicy`), so only the
  follower's own checks count. A workspace that names `relay.pikibun.com` explicitly keeps it, answering or not. A
  browser doesn't ask: its page's policy decides what it reaches.
- **C. The code's relay**: a code that enrols, joins or connects with a host's token names the address of the device
  that made it, relay included. Before using it, an app (`MeshClient.enrol`, `enrolByToken`, `join`, `recover`)
  adopts that relay (`RelayFollower.adopt`) until it holds a workspace that names relays, so it is reached where the
  inviting device is. Nothing is added to the codes, which older apps decode strictly. A host that uses a code
  (`pikibun mesh join`, `--enrol`) doesn't adopt it yet: it takes its workspaces' relays at its next check.
- **D. The web build**: a page with no `mesh.json` uses `relay.pikibun.com` (`packages/client/src/mesh-page.ts`), and
  the page Pikibun's server serves allows it (`connect-src ... https://relay.pikibun.com wss://relay.pikibun.com`,
  `apps/server/src/static.ts`). A page served elsewhere must allow it too, or name its own relays.
- **E. The console**: `MESH_RELAYS` unset or `public` is `relay.pikibun.com`. **Changed** (finding 142 of
  [#654](https://github.com/OpenCara/pikibun/issues/654)): the console keeps its `MESH_RELAYS` and follows no
  workspace's relays (`MeshClient`'s `fixedRelays`), so that no workspace's owner or admin makes the server, which
  also serves production, dial an address of their choosing. It used to take its workspaces'
  relays, and their default, as any device does.

What is left on iroh's: a device whose workspaces all named none, and devices while `relay.pikibun.com` doesn't
answer. **Settings → Relays** says what the device uses now (`inUse` of `GET /api/relays/workspaces`, its endpoint's
relays), and that it differs from what its workspaces name while it falls back. A device offline from the internet but on a LAN with its hosts also finds it unanswered and reopens on
iroh's, which drops its connections once; it comes back when the internet does.

**Changed** ([#825](https://github.com/OpenCara/pikibun/pull/825)): a device left `relay.pikibun.com` at once at the
first check that went 3 seconds without an answer, and came back five minutes later: two openings of its endpoint,
each dropping every connection. A WSL2 host on a home network in Shanghai, about 150 ms from the relay, did so 290
times in two weeks, up to 36 times a day and most of them between noon and midnight, and the Windows host on the same
computer 319 times, counted from the addresses they signed into their person's log. The relay wasn't down: fewer than
one in five of those fell within a minute of another host's. Measured from that network, 0.5 to 2% of checks took more
than 3 seconds, the slowest 3.4, slowed by lost packets in the TCP and TLS handshakes and the first answer, and none
failed; a device checks 2,880 times a day. Three checks in a row with 10 seconds each notice a relay that stopped
answering about 40 seconds after the first check that missed it, and 10 where it refuses connections at once, rather
than 3; until then the device keeps its connections, and its peers on the same network still reach it directly. The
live relay connection (`MeshEndpoint.online`) doesn't skip the check: a host reads iroh's counters, which count a
connection to any relay, and iroh keeps connections to other relays to reach peers that fell back, so it could hide an
outage.

### Pikibun's releases by a token

**Changed**: open to everyone, `relay.pikibun.com` was a free relay for any iroh program, and was found refusing every
device while it still ran its private configuration, which the code took for public. The owner chose a token that
Pikibun's own releases carry, with limits on rate, over per-device tokens (an account, or Apple's and Google's app
attestation), and to keep it out of the repository as a CI secret.

- **iroh's relay checks it** (`access.shared_token`, iroh-relay 1.6): a connection whose WebSocket upgrade carries
  `Authorization: Bearer TOKEN`, or `?token=TOKEN` from a browser, which can set no header there, is let on; any other
  is refused once it has proven its key (`not authorized`). `deploy/relay/relay.toml` names an empty list, which the
  relay's `IROH_RELAY_ACCESS_TOKEN` replaces, so that the token is in no file of the repository and the relay
  doesn't start without it.
- **The releases build it in.** `packages/shared/src/relay-token.ts` is `""` in the repository;
  `scripts/relay-token.mjs` writes it from the `PIKIBUN_RELAY_TOKEN` secret before a release builds: `pikibun`'s
  (`release.yml`), the app's for each platform (`release-app.yml`, required on a tag, optional on a pull request's
  or main's build) and the server's image, whose web page and console bundle it (the image's `pikibun_relay_token`
  secret, required by `RELAY_TOKEN=required`). It takes 16 to 200 of `A-Z a-z 0-9 . _ ~ -`, which a URL's query
  carries as they are. A build of one's own carries none.
- **Every device presents it to `relay.pikibun.com` alone** (`relayTokens`, `packages/shared/src/mesh-relays.ts`):
  `MeshEndpoint` passes the transport a token for each relay that has one (`MeshTransportOptions.tokens`), and never
  for a workspace's own relay or iroh's. Hosts set it on iroh's `RelayConfig` (`authToken`, iroh's Node.js binding
  1.2), keeping the port of QUIC address discovery `RelayMap.fromUrls` gives; the native module and the WebAssembly
  on iroh 1.6's `RelayConfig::with_auth_token`, given one token for each relay in order (`relayTokens`, empty for
  none).
- **A device refused falls back.** The relay answers `/ping` to anyone, and a refused device's address names it all
  the same: iroh takes a home relay before it is connected to it. So a device that uses `relay.pikibun.com` by
  default (the case where `relayAnswers` decides, [above](#where-a-device-falls-back-to-irohs-relays)) asks its
  endpoint, once after it opened there, whether it is connected to a relay (`MeshEndpoint.online`), for 15 seconds;
  where it isn't, it uses iroh's public relays (`fallback: "refused"`) for 30 minutes and says so, then tries again.
  Each try reopens the endpoint twice, which drops its connections, so it isn't tried more often. A workspace that
  names `relay.pikibun.com` explicitly keeps it, as while it doesn't answer.
- **How each backing says it is connected** (`MeshTransportEndpoint.online(timeoutMs)`, which always settles):
  iroh's Node.js binding has `online()`, but a call still waiting keeps Node.js running after the endpoint is closed,
  so a host that was refused could never exit by itself; hosts read the binding's counters instead, every 200 ms,
  connected while it has made more relay connections than it has lost (`socket:relay_conns_success` over
  `socket:relay_conns_closed`). The native module waits on iroh's `online()` within a timeout in Rust; the
  WebAssembly races its `online()` against a timer, which leaves nothing running in a page.
- **Turned on after the releases.** A release from before the token, refused, has no such fallback, and would be
  reached only directly, as a WSL2 host was while the relay ran its private configuration. So the relay keeps
  `access = "everyone"`, with the limits, until most hosts and apps run a release that carries the token, and then
  takes `access.shared_token` ([the runbook](../relays.md#serving-it)).
- **What it doesn't keep out**: anyone who takes the token from a release, which is readable JavaScript in
  `pikibun`'s package and in the app. The limits, a firewall's limits for each address, watching the relay's traffic
  and a new token where one is abused are what stand against that; a new token leaves the releases that carry the
  old one refused unless the relay lists both meanwhile.

### A private relay that asks the console

What `relay.pikibun.com` was before it became public, and what any relay may still be: iroh's `[access.http]` asks
the console (`POST /api/mesh/relay/access`, `apps/server/src/mesh/routes.ts`) for each endpoint, with the console's
`RELAY_ACCESS_TOKEN` as its bearer token. The console answers `true` for its own device, for every device in the logs
of every member of a shared workspace (its person keeps those logs, and has a role in each workspace it shares), and
for anyone while an administrator keeps it open (up to 15 minutes, for a device the logs don't name yet); and `false`
to anyone else, to a request without the token, and while it can't read its logs. What is shared is `relay.json` in
`MESH_DIR`; what was admitted is kept for 5 seconds; the last 50 devices refused are kept in memory for the console's
page ([the console](mesh-console.md)). Such a relay carries no browser, as a host's relay limited to members
([above](#who-may-use-it)), and a workspace names it for its members to use it. The console's Relay card shows the
sharing only where it has a `RELAY_ACCESS_TOKEN`; without one, it says the relay is public and pings it.

## A workspace's relays

Until this, a host chose its relays (`--relay`, `PIKIBUN_MESH_RELAYS`), and an app and a browser used iroh's public
ones, or those a page's `mesh.json` named. Gap 3's first cut let each device choose its own under **Settings →
Relays**, and then let a workspace's owners and admins name relays that won over the device's choice. **Proposed**,
as the owner decided: a workspace's relays are the only choice, and no device chooses its own. E2EE keeps every relay
from reading what it carries; what is left, who talks to whom, is the workspace's to decide, and one choice for a
whole workspace is what keeps its members reaching each other through the same relays.

### The setting

- **It is `relays` in the workspace's log**, `{ "relays": [URL, ...] }`: up to eight relays, or none, each an `https://`
  address, or `http://` for a relay without a certificate, as [decision 9](mesh.md#decisions) allows; no path,
  query or password; a bare name read as `https://`; none of iroh's public ones (`parseWorkspaceRelays`,
  `packages/shared/src/mesh-relays.ts`). None on a local network either, unless named on purpose
  ([below](#relays-on-a-local-network)). It is an ordinary setting, so the [log's rules](mesh-log.md#settings) let
  owners and admins set it and nobody else; it is taken away with `null`, which names the default,
  `relay.pikibun.com`, again ([above](#relaypikibuncom)). The app sets it on the workspace's page
  (`PUT /api/workspaces/:workspace/relays`, `apps/nsh/src/settings/workspace-relays.tsx`), asking first, and a host
  with `pikibun mesh relays WORKSPACE [RELAY...]`, `--none` or `--clear`.
- **Every device follows it** (`RelayFollower`, `packages/shared/src/mesh-relay-policy.ts`): a host (`HostMesh`),
  an app or a browser (`MeshClient`), but not the console, read the relays named by every workspace in which their
  person has a role, at start, whenever a pull brings a change, and every 30 seconds, and open their endpoint again
  with them where they differ from what it has. Where the endpoint is busy it tries again five seconds later.
  **A change is followed at most once every five minutes** (`CHANGE_MS`; finding 142, part 4, of
  [#654](https://github.com/OpenCara/pikibun/issues/654)): opening the endpoint again drops every connection, and
  nothing limits how often an owner or admin changes the list. A change seen within five minutes of the last one the
  endpoint made is held, the device says so once, and it is followed when the five minutes are up, with the list the
  workspaces name then, so the latest wins; the follower's timer comes back at that moment rather than at its next
  30 seconds. These aren't held: the first follow after the device starts, one away from relays the endpoint isn't
  connected to (`MeshEndpoint.online`, asked for a second), one to iroh's relays where `relay.pikibun.com` didn't
  answer three checks in a row or didn't let the device on. Taking the relay a code names, until the device holds a workspace, doesn't start the
  five minutes.
  Where iroh can't open with them, it keeps the relays it has and tries that list again five minutes later, then ten,
  twenty, up to half an hour, not at every pass: each try drops every connection (finding 144), and counts as a
  change, so another list waits for the five minutes after it too. A check
  asked for while another runs runs once more after it, so a change that pass read too early for isn't left for the
  next tick.
- **Several workspaces, several lists. Proposed**: a device uses every relay
  its workspaces name, in their order by name, and says so. iroh keeps as its home the one that answers first, so a
  member of only one of those workspaces may reach it through a relay of another's. A device has one home: iroh 1.6
  keeps one (`set_home_relay` takes one URL), keeps a connection to another relay only for a minute after it last
  used it, and an endpoint's address names its home alone, so a peer can't reach it unasked anywhere else. Where that
  relay is a member's host's, limited to members, the host [vouches there](#vouching-for-a-hosts-other-workspaces)
  for its other workspaces' members, so whichever such relay becomes its home carries all of them; a relay that
  isn't a Pikibun host's, such as the console's, may still not let them through.
- **A workspace that names no relay beside one that names some.** A workspace that keeps the default names
  `relay.pikibun.com`, which joins the others' relays. One whose owners removed every relay (`--none`) adds none, so
  its members reach the device only through the others' relays, where those let them through, or directly. The
  device says so (`RelayPolicy.unnamed`, in its log and on **Settings → Relays**, marked as a conflict is), rather than
  add iroh's relays, which iroh might then keep as its home in place of the relays the other workspace chose.
- **A host that serves its own relay** keeps it first where a workspace names it, and doesn't use it where its
  workspaces name only others: its members are to use the same relays as the rest.
- **A browser** keeps the relays a browser can use: an `http://` relay only from a page served over plain HTTP, as a
  page served over HTTPS opens no plain connection ([relays a browser can use](mesh-browser.md#relays-a-browser-can-use)),
  and not a private relay that admits only the keys its workspaces' logs name, as a browser's connection key is in
  none ([above](#who-may-use-it)); `relay.pikibun.com` is open to everyone, browsers too. Where none is left, it uses its page's. What the app can't check is the page's
  Content-Security-Policy, which must name each relay as `https://` and `wss://`: a relay it doesn't name is never
  reached.
- **What the workspace's page shows** (`MeshClient.workspaceRelays`): the relays named, and each member's host with
  the relay its signed address names, marked where it isn't one of them. Apps sign no address, so only hosts are
  listed.

### Where no workspace names relays

A device none of whose workspaces names relays (each named none, or it holds no log yet) uses what it was opened
with: a host and a native app `relay.pikibun.com`, or iroh's where all its workspaces named none ([below](#where-a-device-falls-back-to-irohs-relays)); a browser the relays its page names (`mesh.json`), or `relay.pikibun.com`; the console its `MESH_RELAYS`; a host that
serves a relay of its own, that one first. That is every device while it enrols or joins, before it holds a
workspace's log, and a person with only their private workspace.

- **Nothing on the device chooses.** **Settings → Relays** (`apps/nsh/src/settings/Relays.tsx`) shows the relays in
  use and the workspaces that name them, lists the hosts reached through a relay, and chooses nothing. A local host's
  page has no relays. The choice an app kept (`pikibun.relays`) is removed from its storage when the mesh opens, a
  local host's is dropped as its settings are read, and the page's bridge has no `mesh.relays` any more.
- **A host given relays where it runs** (`--relay`, `PIKIBUN_MESH_RELAYS`, or an older app's start request) starts,
  and says that they are ignored (`meshRelays`, `apps/runner/src/mesh/host.ts`). **Proposed**: `none` alone is
  still taken, for no relay at all where no workspace names any: the tests run on loopback that way, and so can a
  network with no way out. It is no longer in `--help`.

### Applied by opening the endpoint again

An endpoint's relays are fixed when iroh opens it. `MeshEndpoint.reopen` (`packages/shared/src/mesh-endpoint.ts`)
closes its iroh endpoint and opens another with the same key and the new relays, in place, so that the logs, the
client and the screens that hold the endpoint keep it. It drops its connections, as closing does; peers dial it again
at its new address, which it publishes as it does any change of address, and a watch that was cut is followed again
as after any lost connection. Where iroh can't open with the new relays, it opens again with the old ones and says why;
where it can open with neither, it refuses every request (503) until a later change opens it. A relay that is named and
never answers isn't refused: the device is then reached through none.

- **Only where that is safe**: an endpoint counts the requests it asks, the requests it serves (counted since
  finding 144 of [#654](https://github.com/OpenCara/pikibun/issues/654): a host mostly serves) and the transfers under way (watches aren't counted:
  they are started again by themselves). It waits up to five seconds for them to end, and new requests wait for the
  swap; where they don't end, it leaves the endpoint as it is, and the follower tries again. A request cut halfway
  might have been carried out by the host without the app learning so, which is what this avoids.

### Relays on a local network

**Changed** (finding 142 of [#654](https://github.com/OpenCara/pikibun/issues/654)): a workspace's relays are dialled
by every member's host and app, and before by the console, from inside its own network, so an address of a local
network in the setting would have them all dial, say, `http://169.254.169.254/` or a router's page.

- **What counts as local** (`localRelay`, `packages/shared/src/mesh-relays.ts`): an IPv4 address in `0/8`, `10/8`,
  `100.64/10` (carrier-grade NAT and Tailscale), `127/8`, `169.254/16`, `172.16/12`, `192.168/16` or from `224/4` on;
  an IPv6 address that is unspecified, loopback, unique-local (`fc00::/7`), link-local, site-local or multicast, or
  carries such an IPv4 address (mapped, compatible or NAT64's `64:ff9b::/96`); a name without a dot, `localhost`, or
  one under `.localhost`, `.local`, `.internal` or `.home.arpa`. The address is read as a URL reads it, so `127.1`,
  `2130706433` and `0x7f000001` are `127.0.0.1`.
- **Refused when named** (`relayProblem`, `workspaceRelaysProblem`): in the app and with `pikibun mesh relays`,
  unless given `--local`, which names one on purpose.
- **Left out by a device that doesn't take them** (`relayPolicy`, which lists it in `unusable`): the device uses the
  workspaces' other relays, or what it would use where none were named (`relay.pikibun.com`), and says it can't use
  it. The setting is still read as written (`parseWorkspaceRelays`), so the devices that take local relays use it.
- **Which devices take them**: a host started with `PIKIBUN_MESH_LOCAL_RELAYS=on`; a page served from such an
  address itself (`localhost`, a LAN address), whose own network it is; and a host for the relay it serves itself
  (`--serve-relay http://192.168.1.5:3340`), which it chose. A device's own relays (`--relay none`, a page's
  `mesh.json`) aren't a workspace's, and aren't checked. The tests run on loopback that way.

### What is left of finding 142

- **A public name that resolves to a private address** passes: the check reads the address as written, not what
  DNS answers, which iroh resolves later and on each device.
- **How often a change is followed** (the review's fourth recommendation) is not limited: each change an owner or
  admin makes reopens every member's endpoint, dropping its connections, within half a minute. Limiting it to one in
  a few minutes would also delay a legitimate change, such as moving off a relay that went down, and the devices
  enrolling or joining, which take their workspace's relays at once; and it is a workspace's owners and admins who
  can do it, who can already remove its members. That trade-off is the owner's to decide.

### Which relay carries a connection

Each transport the app uses says which path a connection is on, and now, for a relayed one, which relay:

| Transport | Where | A relayed path's relay |
|---|---|---|
| iroh's Node.js binding (hosts, the console) | `apps/runner/src/mesh/iroh-transport.ts` | The selected path's `remoteAddr`, as `relay:URL`, read by `pathAddress` |
| The native module (desktops, phones, the terminal) | `apps/nsh/ext/pikibun-mesh/src/connection.rs`, `apps/nsh/src/lib/mesh-engine.ts` | The selected path's `TransportAddr::Relay` |
| WebAssembly (browsers) | `packages/mesh-wasm/src/lib.rs` | Added: the selected path's `TransportAddr::Relay` (or its IP address, for a direct one), which it didn't give before |

`relayKind` calls a relay public where its name is iroh's (`*.n0.iroh.link`, `*.iroh.network`) or is
`relay.pikibun.com`, and private otherwise; `relayKindLabel` tells iroh's from Pikibun's. The Hosts list, a host's page
and a workspace's network say `Relay through relay.pikibun.com (Pikibun's, public)`,
`Relay through euc1-1.relay.n0.iroh.link (iroh's, public)` or `Relay through relay.example.com (private)`, and
`pikibun mesh ping` "through Pikibun's public relay relay.pikibun.com" or "through iroh's public relay …"
(`packages/shared/src/mesh-network.ts`). The console's own pages aren't changed. Where any of a person's hosts is reached through one of iroh's public relays (`irohRelayLink`), a note under
the Hosts list names those hosts and points to **Relays**, whose page lists every host reached through a relay, and
says where a workspace's relays are chosen.

### What a relay still learns

A workspace's relays move what is learned to whoever runs them; they don't make a relay learn less:

- **The relay that carries a connection is the one the dialled peer's address names**, which is now the same for
  every member of a workspace that names relays, but for a host in another workspace that names others.
- **Whoever runs the workspace's relays** learns what decision 9 says: the keys of both ends of each relayed
  connection, their addresses, when and how much. A relay without a certificate shows the same to the network
  between.
- **A member can't keep their device from it**, nor use no relay, but by leaving the workspace: that is what one
  choice for a workspace costs, and what the owner chose.

### What it doesn't do

It makes no relay let the members through (each relay's own access decides that, as [above](#who-may-use-it)); it
reaches a device only once that device holds the workspace's log with the setting, so a host that is off or on an
older Pikibun stays where it is, which the page shows; and it refuses nobody a connection that arrives through
another relay or directly.

## What a relay of one's own learns, and what it can refuse

As decision 9 says of every relay: it has no authority. iroh encrypts between the two endpoints, so a relay reads and
changes nothing that passes.

- **It learns who talks to whom, and when**: the device keys of both ends of each relayed connection, their IP
  addresses, and how much they send. For a relay beside a host, its owner learns that of their own workspaces'
  members, who could already see their devices' keys and addresses in the logs, and of strangers it admits while a
  code is open or when it is open to everyone.
- **It can refuse service**, to anyone, at any time: that is what limiting it is. A refused peer reaches the host
  directly where it can, or not at all. It can't make a peer accept another key, nor learn a code, a token or a
  message.
- **It is a server on the internet**: iroh's relay, its HTTPS and QUIC ports, and the host's loopback port that
  answers it, which takes only the relay's secret.

## What it doesn't protect against

- **A relay limited to members carries no browser** ([above](#who-may-use-it)).
- **A stranger is admitted while any code is open**, for 15 minutes after the host makes one: the limit is on use of
  the relay's bandwidth, not a defence of the host, which still answers a stranger only a ping and what the logs
  allow ([a host's endpoint](security-rationale.md#a-hosts-endpoint-in-the-mesh)).
- **A member's device the host hasn't heard of is refused** until the host syncs, so a member who just enrolled a
  device may wait for the next sync, every five minutes.
- **A host behind NAT with a forwarded port** reaches its own relay at its public address only where the router
  loops it back; elsewhere its home is the next relay, and its address names that one.

## What was checked

`tests/mesh-relay.test.ts`, on one computer over loopback, against iroh's relay 1.6.0 where it is installed (CI's
`mesh-wasm` job installs it and runs the file; the `tests` jobs skip the three that need it):

- The address and its options: plain HTTP, Let's Encrypt and files; refusals of a path, a query, credentials, no
  certificate, an IP address or another port for Let's Encrypt, both kinds of certificate, a certificate for
  `http://`, a bind that isn't an address, a port out of range; and `pikibun connect`'s options, alone and together.
- The configuration written, exactly, for each kind, with the host's secret not in it; the relays a host uses, its
  own first; endpoint IDs read as device keys.
- Admission from the logs: the host, a member's host, a stranger refused; the stranger admitted while an enrolment
  code is open and refused once it is too old; a code found among more than a thousand old ones; a member of another workspace admitted, refused once removed; and what
  was admitted kept for its few seconds.
- Vouching: the request's form, its limit and that its largest fits a message; a member of a workspace that names the
  relay vouching for a device the relay's host keeps nothing of, which it then admits; the relay's own person
  vouching; a member of a workspace that doesn't name it, a stranger, a key proven over another device's connection,
  another relay and a host serving none refused; a vouch replacing the one before, lasting fifteen minutes, and
  counting only while the workspace names the relay and the voucher is its member.
- Against the binary, vouching: a host in two workspaces, whose home is the relay a member of one serves, vouches
  there; a member of the other, whom the relay's host keeps nothing of, then reaches it by its key and that relay
  alone, while a device nobody vouched for is still turned away. Without the vouch counted, the same test times out.
- Against the binary: a host serving its relay names it in its address; its loopback answer refuses a request without
  the relay's secret; a member's host, using that relay alone, reaches it by its key and relay with no direct
  address; a stranger's is turned away, and the same stranger gets through once the host has a code open; a relay
  open to everyone carries a stranger; the relay ends with the host.
- A relay with a certificate from files (made by the test for `localhost`) serves HTTPS with that certificate and
  listens for QUIC address discovery, and stops listening when closed.
- A relay killed is started again; a start that fails then is tried again, and what the relay said is in the host's
  log (a script stands in for the binary there, on Linux and macOS).
- A host told to serve a relay whose binary is missing says how to install it, and opens no endpoint; one whose
  relay's port is taken says so.
- `relay.pikibun.com`'s configuration against the code's, and the version in the Dockerfile and in CI.
- Against the binary, a relay asking a console: a server with `WEB_APP=off` and the console, enrolled by a host's
  code, sharing that host's workspace; a member's host, using that relay alone, reaches the host by its key and relay;
  a stranger's is turned away and listed as refused, and gets through while the relay is open; once the server has
  stopped, a new device is turned away.
- `tests/mesh-console.test.ts`: who the console admits as workspaces are shared and unshared and the relay opened and
  closed, what it keeps across a restart, the relay's ping up and down; the access route's token, endpoint ID and
  failures; the administrators' routes, their CSRF check and audit.

Pikibun's releases by a token:

- `tests/mesh-relay-token.test.ts`: the token goes to `relay.pikibun.com` alone, and only one a URL's query
  carries; the repository carries none; the release script writes it, leaves the file as it is without one, and
  refuses a release without one or a malformed one. A device that `relay.pikibun.com` didn't let on falls back to
  iroh's, says why, doesn't try again before half an hour, then does and stays once let on; one let on is asked once;
  one whose workspace named it explicitly isn't asked. Against iroh's relay 1.6.0 with `access.shared_token`, over
  the Node.js binding on loopback: an endpoint with the token is let on and two such reach each other through the
  relay alone; one without it, or with another, isn't, while its address names the relay all the same; and
  `MeshEndpoint.online` says so, and that an endpoint with no relay has nothing to be let onto.
- By hand, against the same relay: iroh-relay 1.6.0 refuses to start with `access.shared_token = []` and no
  `IROH_RELAY_ACCESS_TOKEN`, and starts with it and `deploy/relay/relay.toml`'s limits.
- The native module and the WebAssembly were compiled (`cargo check`, the latter for `wasm32-unknown-unknown`), not run.

A workspace's relays:

- `tests/mesh-workspace-relays.test.ts`: the setting's form and the union of several; a member's attempt to set it
  refused by the log; the owner's host, a member's host and the owner's app taking the relays, and a device outside
  the workspace keeping those it was opened with; the door listing the members' hosts; a host in two workspaces that
  name different relays using both, saying so, and leaving each as it is taken away, back to those it was started
  with; `pikibun mesh relays` showing, naming, refusing one of iroh's and clearing; a check asked for during another
  running once more after it, and the follower's timer waiting for it before choosing when to try again; relays the
  endpoint can't open with tried again after a minute, then two, and another list at once; a relay on a local
  network named only with `--local`, left out by a device that doesn't take local relays, and taken by one that does;
  a workspace that names none beside one that names some said so. A device that uses `relay.pikibun.com` by default
  kept on it through one and two checks without an answer, an answer between starting the count again, and moved to
  iroh's by the third, at once, coming back after the five minutes; the follower asking again five seconds after a
  check without an answer and half a minute after an answer; checks asked for at once sharing one request; the app's
  **Relays** page reading its relays without a check once the last answer was five seconds old, where the follower's
  next check asks again; a check waiting ten seconds for its answer. The relays
  in that test answer nobody, so it checks what each device opens with, not a relayed connection.
- `tests/mesh.test.ts`: a host uses iroh's public relays where no workspace names any; the relays given where it
  runs are ignored and said to be, but for `none`. `tests/host-cli.test.ts`: an app's start request with relays
  of its own starts, and its host's log says they are ignored.
- `tests/mesh-relay-choice.test.ts`: which relays are iroh's and which private, and how each is named; the addresses
  a workspace and a browser may name, and why one is refused. Over iroh's Node.js binding on loopback: an endpoint
  opened again keeps its key, listens afresh, publishes its new address, and reaches and is reached by its peer; one
  with a request under way waits, opens nothing, and the request is answered; one that can't open with new relays
  opens with its old ones and says why; one that can open with neither refuses requests until a later change opens
  it; a closed one refuses; one serving a request waits for it, and its asker gets the answer. Which addresses are
  local, written every way a URL reads them, and which aren't; a host's own relay and the opt-in let one through.
- `tests/mesh-console.test.ts`: the console sees a workspace's relays and keeps its `MESH_RELAYS`.
- `tests/mesh-relay.test.ts`, against the relay binary: a connection made through a relay alone names that relay in
  its path, as the app shows it. iroh moves to a direct path on loopback within about 100 ms, so the path is read as
  the connection is made, in up to five tries; in every run here the first was on the relay.
- `tests/helpers/mesh-transport-contract.ts`: a connection's path names the address it uses, direct for the Node.js
  binding and the relay for WebAssembly, which CI's `mesh-wasm` job runs in Chrome against a local relay.
- The app (`apps/nsh/tests/settings.test.tsx`, `this-computer.test.tsx`, in Native Shell's test runner): the Hosts
  list and a host's page naming iroh's relay and a private one, the note and its way to **Relays**; **Relays** showing
  what is in use and which workspaces name it, with no choice of its own, in an app and in a browser, and the choice
  an app kept removed; the workspace's page naming relays once confirmed, refusing one of iroh's, and marking a host
  not on them; a local host started with no relays, its old choice dropped.

## Not checked

- **The native module and the WebAssembly reopening an endpoint** for a workspace's relays: `MeshEndpoint.reopen`
  was run over the Node.js binding; the app's own transports open and close endpoints as they always did, which their conformance checks cover,
  but the swap itself wasn't run in the native app or in a browser. The WebAssembly's new path address was compiled
  for the host's target here (type-checked), and is built and run for WebAssembly only in CI.
- **A device and a host on different computers through a workspace's relay**, or `relay.pikibun.com` named by a
  workspace.
- **Vouching on more than one computer**, its timer and its pulls in a long-running host, and the hosts that use a
  relay vouching again after its host restarted: the tests call it once, on one computer.
- **Three checks in a row against a real outage** of `relay.pikibun.com`, or over days on the hosts whose
  connections a single check dropped: the follower was driven with a stand-in for the check and for the clock.

- **Let's Encrypt**: no certificate was asked for; the configuration is iroh's documented one, checked as text.
- **QUIC address discovery in use**: the relay listened on its port; no peer was seen to learn its address from it,
  and no direct path was seen to follow from it. Every check ran on one computer.
- **A browser through a relay of our own**, over HTTPS with a trusted certificate.
- **Two computers**, a NAT, a public address, a router's loopback.
- **The Docker image for `relay.pikibun.com`**: neither built nor run here; its `relay.toml` was checked against the
  code. Nothing was deployed.
- **The token from a native app or a browser**: the native module and the WebAssembly pass it to iroh 1.6, whose
  own tests cover sending it, but neither ran against a relay that admits by token here; nor did a release build
  with the secret.
- **Windows and macOS hosts serving a relay**: iroh's relay builds there, and only Linux ran it.
- **A relay left running by a host that was killed**: the refusal of a port already taken is checked, not the relay left behind.
