# Hosts on a device's networks, a host's token, and the public relays

Status: built on hosts (`apps/runner/src/mesh/nearby.ts`, `host.ts`), in the shared code
(`packages/shared/src/mesh-nearby.ts`, `mesh-relays.ts`, the `host-token` and `adopt` requests in `mesh-logs.ts`), in
the app's side (`MeshClient.nearby`, `enrolByToken`, `addHost`) and in the app (`components/NearbyHosts.tsx`, the first
screen and **Settings › Hosts**), with `tests/mesh-nearby.test.ts` and the app's own tests. Every choice that changes
what people may do, or what others learn, is marked **Proposed**: it is built that way, and it is the owner's to
confirm.

What was asked, in four parts:

1. The app finds hosts on its LAN, and on the overlay networks people run their computers on: Tailscale, ZeroTier.
2. It lists them, and connects to one directly with that host's secret token.
3. A host lists itself on a list of public relays, `relay.pikibun.com` for one.
4. The app reaches a host it can't reach directly through such a relay.

Before this, an app reached a host only by an address it was given: in a code a device of its person showed, or in
its person's and its workspaces' logs. Nothing found a host that nobody had told the app about, and a host and an app
with no relay in common and no address in a log didn't meet even on one Wi-Fi.

## Finding a host

### What a host answers

**Proposed.** A host started by `pikibun connect` or by the app answers HTTP on TCP port 47474, or the next free one
of 47475 to 47477 where several hosts share a computer, at one address:

```
GET /.well-known/pikibun-host
{"type":"pikibun-host","version":1,"device":"…","name":"Ada's NAS","address":{"device":"…","relay":"…","direct":[…]},"token":true}
```

- **What it says**: its device key, the name its person's log gives the device, its mesh address (its relay and its
  own addresses, as its endpoint reports them), and whether it takes a token. **Not whose device it is**: a person's
  log is read by whoever names it ([who is given a log](mesh-hosts.md#who-is-given-a-log)), so its ID stays with the
  people the host already shares it with.
- **Whom it answers**: a connection from an address of a private network only (RFC 1918, Tailscale's and carriers'
  100.64.0.0/10, link-local, loopback, and IPv6's unique local fc00::/7, where Tailscale and ZeroTier put their IPv6
  addresses, and link-local fe80::/10). Any other is closed unanswered, so a host with a public address isn't a
  directory of itself to the internet.
- **And for which name**: a `Host` header that is an IP address, a single label (`nas`), or a name under a suffix of
  private networks (`.local`, `.lan`, `.home`, `.home.arpa`, `.internal`, `.localdomain`, `.ts.net`, `.zt`). A page
  that rebinds a public name of its own to a private address sends that name, and is closed unanswered; the answer
  carries no CORS header, so another site's page can't read it either. One path, `GET` alone: anything else is 404.
- **Bounded**: 5 seconds for a request's headers and the whole of it, 8 KiB of headers, 64 connections, and a
  connection closed after each answer.
- **Off** with `pikibun connect --no-discovery`, or `PIKIBUN_MESH_DISCOVERY=off` for the app's hosts. Where all four
  ports are taken, the host says so once and runs on, unfound.

Why HTTP, and not mDNS or a UDP broadcast: an app finds hosts from JavaScript, in Native Shell's engine, which has
`fetch` on every native platform and no UDP; mDNS needs Apple's multicast entitlement on iPhones, and none of the
three crosses Tailscale, which carries no multicast. A UDP sweep would have needed the Rust module, which nothing here
changes. HTTP over TCP reaches a LAN, a ZeroTier network and a tailnet alike.

### Where an app looks

An app asks, 48 addresses at a time with 0.9 seconds for each (`findNearby`):

1. **Its own networks' neighbours.** For each private IPv4 network the device is on (10/8, 172.16/12, 192.168/16),
   every other address in it, with the interface's own netmask, no wider than a /22: a home or office LAN, and a
   ZeroTier network. At most four such networks. The app asks its native module for its interfaces
   (`Mesh.networks()`, from `netdev`: name, kind, address and prefix), and sweeps Wi-Fi and Ethernet first, tunnels
   last, and **cellular never** (`networkPlan`): no host of yours is on a carrier's network. The command line reads
   the same from Node's `networkInterfaces()` (`pikibun mesh discover`). A module built before `networks()` falls back
   to the /24 around each of its endpoint's own addresses.

   **Changed**: the app first swept only that fallback. iroh lists the addresses sorted, so on an iPhone its cellular
   interfaces' 10.x addresses came before the Wi-Fi's 192.168.x and could use up the four networks, and a LAN wider
   than a /24 was swept only in part: a host on the same Wi-Fi answered when named, and not when looked for. Where
   none answers, the app now says which networks it looked on.
2. **Its Tailscale peers.** A tailnet's addresses are spread over 100.64.0.0/10, which no sweep covers, so a desktop
   app (and `pikibun mesh discover`) asks `tailscale status --json` for the peers that are online, and asks each. On
   a Mac it tries the App Store build's own command too.
3. **What its person names**: an address, or a name (a Tailscale MagicDNS name such as `my-pc` or
   `my-pc.tail1234.ts.net`, a ZeroTier address in a network wider than a /24). A phone has no `tailscale` to ask, so
   this is how it finds a host over Tailscale. A name or address given is asked on all four ports; a swept one on
   47474 alone, and on the other three once a host answered there.

**Proposed**: nothing is looked for until the person asks (**Look for hosts**), since a sweep is some hundreds of
connections on the networks the device is on, and asks an iPhone's person for access to the local network the first
time. A host found twice is listed once.

### What is believed of an answer

Nothing, until iroh proves it. The answer isn't signed, and anyone on the network can answer in any name with any key.
So:

- **A host found is dialled at the addresses it answered with**, as hints: an app adds them to every dial of that key
  for an hour (`MeshEndpoint.hint`), whatever address the logs give. That is the fourth part's other half: a host of
  the person's own, or of a workspace's member, is reached directly on the network they share, even where its log
  names only a relay and the relay can't be reached. Each connection is still made to the key, which iroh proves.
- **The list says whose each one is** from the app's own logs, by its key: **Yours**, a member's (by their name), or
  another identity's.
- **A token is never sent to a key that hasn't proven it knows that token** ([below](#a-hosts-token)).

## A host's token

### What it is

**Changed** (finding 120 of [#654](https://github.com/OpenCara/pikibun/issues/654)): a host makes a token only when
`pikibun mesh token` is run on it, never as it starts: five groups of five letters and digits (`k7m2q-…`), 125
random bits, in Crockford's alphabet so that `O`, `I` and `L` read as the digits they look like. It is kept in the
host's state (`mesh/host-token.json`, `0600` in the host's `0700` directory, as its recovery code is), and in no log.

- **It works for 15 minutes, and enrols one device.** The device it enrols, or the host it is given to (below), uses
  it up, and so does the code that carries it; a second enrolment with it is refused, even one made at the same
  moment. After that the host takes none until `pikibun mesh token` is run again. The person reads it at the host's
  console and types it in the app, which takes a minute, so 15 minutes and one use cost that flow nothing, and a
  token that leaked (a screenshot, the scrollback, the state directory read later) is useless by then.
  `pikibun mesh token --keep` makes one that doesn't expire and enrols as many devices as it is given to, for a
  host whose owner wants one standing: their choice, which `--new` and `--off` undo.
- **The host still says it takes a token** in its answer nearby, unless tokens are turned off, so that the app
  offers to connect and says to run `pikibun mesh token` on the host.
- `pikibun mesh token` shows it and when it ends, and while the host runs, a code (`mesh-enrol1.…`) that carries the
  host's address, its person and the token. It works once, as the token does: it is how a device that isn't on the
  host's network connects to it, through its relay.
- `pikibun mesh token --new` makes another, and the one before it stops working at once. `--off` turns it off: the
  host says so in its answer, and nobody connects with a token until `--new`.
- **The token is a password while it lasts**: whoever has it becomes a device of the host's person, with every right
  a device has, until they are removed. Devices enrolled with it stay enrolled after it ends; `pikibun mesh devices`
  and `remove` deal with them.

### Proving it, both ways

An app never sends the token itself, since the key it is talking to may be anyone's:

1. The app asks the host's key `host-token` with `SHA-256("pikibun-host-token/1\nasker\n" token "\n" host "\n" asker)`,
   where `host` and `asker` are the two device keys iroh proved for the connection.
2. The host computes the same with its own token, key and the asking key, and answers with the `host` side's
   proof, `SHA-256("pikibun-host-token/1\nhost\n" …)`. Otherwise it refuses: the token is wrong or off.
3. The app checks that proof before it sends anything else. An impostor never gets past this: it doesn't know the
   token, and what it was sent proves the token for its own key and that app's alone, so it can't use it on the real
   host (`tests/mesh-nearby.test.ts` has one try).

A token pasted in a code (`pikibun mesh token`'s) is sent as it is, as every code's secret is: a code names the
host's key, and is answered only by the host with that key.

### What a token does

- **An app that is nobody's device yet becomes one of the host's person's devices**, as with a code from
  `pikibun mesh enrol`: its first screen lists the hosts nearby under **or connect to a host nearby**, asks the token
  of the one chosen, and enrols with the proof as the enrolment's secret (`enrolByToken`). A host's token enrols a
  host or an app, never a browser.
- **An app that is somebody's device adds the host to its person's devices** (**Settings › Hosts › On this
  network**, `addHost`), as `pikibun mesh join` with a code from the app would on the host. After the two proofs, the
  app asks `adopt` with its proof and a code that enrols a device, for fifteen minutes and once; the host checks the
  proof again and uses the code. The host then drops the identity it made for itself, which is why **it does so only
  where that identity would lose nothing** (**proposed**): where the host is its person's only device, and its person
  shares no workspace with anyone. Otherwise it refuses, and says to connect the app with the token instead, or to run
  `pikibun mesh join` on the host. A code the app made and the host didn't use is deleted when the host refuses.
  **Once it has joined, the host drops its token**, and makes another only when asked: the one shown on its screen while it was a new
  identity's would otherwise go on enrolling devices into the identity it joined.
- **Which way to add a new host.** Two ways do the same, and the app offers both. The token, given in the app, is
  quick to type and needs nothing run on the host. A code from the app (**Settings → Profile → Devices**), given to
  `pikibun mesh join` on the host, works once and for fifteen minutes, and leaves nothing standing on the host, so it
  is the one to prefer where pasting into the host is easy. Both need someone at the host's console: one to read the
  token, the other to type the code. The secret always comes from the side that already holds the identity being
  joined, and a host never looks for apps: an app holds no listening port, and a phone's or a page's can't be reached.
- **A host of another identity, found by an app that is somebody's, offers nothing else.** Nothing here makes one
  person a member of another's workspace: that is an invitation's.

The cost of the second: a host's token lets whoever has it take the host for their own identity, if the host is new.
That is the case it is for (a computer just started with `pikibun connect`, whose identity is nobody's yet but its
own), and a host that is somebody's in earnest has other devices or workspaces.

## The public relays

**Changed**: the owner first asked for a public relay at `relay.pikibun.com`, listed first, then made it private,
for the workspaces its administrator shares it with, and now made it public again, as the relay every workspace
names by default, which its owners and admins keep or remove ([`relay.pikibun.com`](mesh-relays.md#relaypikibuncom)).

- **A host and an app use the public relay where none of their workspaces names relays**: `relay.pikibun.com`
  (`PUBLIC_RELAYS`, in `packages/shared/src/mesh-relays.ts`), and a workspace names it until its owners and admins
  choose others or none ([a workspace's relays](mesh-relays.md#a-workspaces-relays)). iroh's four are used only where
  a device's workspaces all named none, or while `relay.pikibun.com` doesn't answer
  ([where a device falls back](mesh-relays.md#where-a-device-falls-back-to-irohs-relays)). iroh connects to the
  one that answers first as its home and keeps it, so a relay that is down or not yet set up is passed over. The
  host's address names its home relay, in its person's log, in its answer nearby and in its token's code, and a peer
  dials the host there whatever relays the peer itself uses. That is what "a host lists itself on a relay" comes
  to: iroh keeps one home relay, not a place on several.
- **What it replaces**: iroh's own public relays, the four `IROH_RELAYS` names. A test checks that the four listed
  are the ones iroh's binding names, so a change there is seen.
- **No longer named on a host**: `--relay URL` and `PIKIBUN_MESH_RELAYS` are ignored but for `none`, since a
  workspace's owners and admins name the relays. Where no workspace names any, the app's own builds use the public
  relay, and the web build what its `mesh.json` names, or `relay.pikibun.com` (a page's relays must be allowed by its Content
  Security Policy, so whoever serves it chooses them).
- **A relay learns who talks to whom**, and nothing of what they say; Pikibun's learns it of every device of the
  workspaces that keep the default.
  It runs as iroh's own relay server with QUIC address discovery, which is what lets two peers behind NAT find a
  direct path ([what iroh costs](mesh.md#what-iroh-costs)).

## Which network a host is reached on, and how

Asked for after the above: each host's **network type** and **connection method**, in the app and on the command line
(`packages/shared/src/mesh-network.ts`).

- **The method is iroh's**: the path a connection has selected is direct (an IP path) or through a relay. A
  connection's path (`MeshConnection.path`) now carries the other side's address on it too: an IP address and port,
  or the relay's URL. The Node binding gives it as `remoteAddr`; the app's native module reads it from the selected
  path's `remote_addr`; the browser's WebAssembly module doesn't give it, and a browser is always relayed. The
  endpoint keeps only an address that parses as one (`pathAddress`), whatever the transport said.
- **The network is read from that address**, since iroh doesn't name one: `127.0.0.0/8` and `::1` are this computer;
  Tailscale's `100.64.0.0/10` and `fd7a:115c:a1e0::/48` are Tailscale; ZeroTier's IPv6 addresses (its 6PLANE
  `fc00::/8`, and its RFC 4193 addresses, `fd` with `99:93` after the network's ID) are ZeroTier; the other private
  ranges (RFC 1918, link-local, `fc00::/7`) are a LAN; anything else is the internet. A name found nearby goes by its
  suffix (`.ts.net` Tailscale, `.zt` ZeroTier, `.local` and the like a LAN), and a single label says nothing.
- **ZeroTier's IPv4 addresses are a private range of the network's choosing**, so by address alone they read as a
  LAN. Where the device can list its interfaces (the command line, from Node's `networkInterfaces`), an address
  inside the subnet of an interface named as ZeroTier names it (`zt*` on Linux, `feth*` on a Mac, `ZeroTier …` on
  Windows), and likewise `tailscale*`. A hint wider than a `/8` is ignored. The app has no such list, and says LAN.
  `100.64.0.0/10` is also carriers' shared address space, which a direct path between two peers rarely crosses, so
  it is taken as Tailscale.
- **A relayed connection is on the internet**, unless its relay's URL names a private address.
- **What is shown is the connection this device holds now.** The app's door asks its endpoint for the path of the
  connection it holds to each host it lists (`MeshEndpoint.path`: the newest it dialled, else the newest it accepted), just
  after asking the host for its sessions or settings, and adds it to the host's row as `mesh.link`. A host it holds
  no connection to, and one that is offline, say nothing of it. iroh may move a connection from the relay to a direct
  path a few seconds after it opens, and the list refreshes every 10 seconds, so the first look may say Relay.
- **Where it shows**: in **Settings → Hosts**, at the start of each connected host's row (its own, and those shared
  with you), and as **Network** and **Connection** rows on its page; in the hosts found nearby, the network of the
  address each answered at; in `pikibun mesh ping`, for each answer; and in `pikibun mesh discover`, for each host.

Nothing here is new to whoever can see it: the address is the device's own peer's, and the row is shown only to the
person whose device holds the connection.

## A host and an app on the same computer, over loopback

Asked for after a Mac's host was reached by the app on that same Mac through `relay.pikibun.com`, at some 380 ms a
request. The host had moved between networks (home Wi-Fi, another network, Tailscale, a fake-IP proxy's tunnel), and
its endpoint went on naming `10.200.150.229:53613` and its Tailscale addresses at that port while no socket was
bound there any more: every direct path failed, its own computer's included, and only the relay, over TCP, carried
anything. Why iroh lost the socket wasn't found; this doesn't mend that. It gives a device on the host's own computer
a path that no change of network touches.

- **A host opens a second endpoint, with its own key, on `127.0.0.1` and `[::1]` alone, and no relay**
  (`MeshEndpoint` with `loopback`, the transport's `loopback` option). It is opened where the host answers devices
  nearby (`--no-discovery` opens none), and its connections are served as the main endpoint's are: one set of
  connections, one handler, one limit. A failure to open it is reported and the host runs on without it. When the
  main endpoint is opened again for other relays, the connections that came in on loopback are kept, and the
  loopback endpoint goes on taking new ones meanwhile: only the main endpoint's own are dropped and refused. Its
  addresses are in no address the host signs or tells devices nearby, and `pikibun mesh status` shows them, for
  apps on this computer alone. Binding both loopback addresses keeps iroh from binding its default IPv6 socket on
  every interface; where `::1` can't be bound, it binds `127.0.0.1` alone, and iroh its IPv6 default beside it.
- **The host tells a device on its own computer where it is**: `GET /.well-known/pikibun-host/local` on its nearby
  port, answered only to a connection from a loopback address (and, as the other path, a `Host` header no page could
  have rebound), with `{"type":"pikibun-host-local","version":1,"device":…,"direct":[…]}`, at most four loopback
  addresses. A connection from anywhere else is answered 404 there. A separate path keeps the nearby answer as it was,
  so an app built before this, which reads that answer strictly, reads it still.
- **An app looks on its own computer** (`MeshClient.here`, `findLocal`): it asks `127.0.0.1` on the four nearby ports
  when it starts and before each sync, and keeps each answer as the device's **route on this computer** for an hour
  (`MeshEndpoint.local`). A browser doesn't look. A connection from a page to `127.0.0.1` would be refused or need the
  person's leave, and a browser is reached through a relay only.
- **A route on this computer is dialled first, and alone**: with no relay and none of the host's other addresses,
  for 1.5 seconds, then the host's address as before. Dialled together, the two endpoints that share the host's key
  could both answer the one handshake, and iroh would take whichever answered first. Alone, the connection stays
  on loopback: a check with the same app endpoint, connected first to the main endpoint through `relay.pikibun.com`
  and then to the loopback one, kept every request of the next twelve seconds on `127.0.0.1` with no other path.
  A route that doesn't answer is given up, with any copy of it looked up meanwhile, and isn't taken again for five
  minutes (a host started again listens on other ports, which are taken at once). So a host in WSL, whose TCP
  port Windows forwards to `localhost` but whose UDP it doesn't, costs a 1.5-second wait every five minutes at
  most. A sync waits at most 0.3 seconds for the look, so ports where something drops loopback traffic slow it no
  more than that.
- **Nothing new is trusted.** The connection is iroh's, to the host's key, which the loopback endpoint proves as the
  main one does: a process on the computer that answers the lookup in a host's name with its own port gets a dial it
  can't finish. What it can do is make the app wait those 1.5 seconds once.
- **A connection already made is kept.** A route learned while the app holds a connection to the host elsewhere
  takes effect at the next dial, once that connection goes. An app looks as it starts, before its first dial in
  most cases.
- **What the app shows** is the path's address, so a host reached this way is **This computer · Direct** in
  **Settings → Hosts**.

## What it doesn't protect against

- **Whoever is on a host's network learns that a Pikibun host runs there**, its key, its device name and its
  addresses, as a printer's or a NAS's name is learned. Its person isn't said. A host started with `--no-discovery`
  isn't found, and is reached as before.
- **A token is a password for 15 minutes, once.** Whoever reads it on the host's screen, or from its state directory,
  before it is used can make themselves a device of its person, or take a new host for their own. It is shown only to
  the host's own user, and kept as the device key is. One made with `--keep` lasts and enrols until it is replaced.
- **A device on the network can answer in a host's name.** It gets nothing for it ([proving it](#proving-it-both-ways)),
  and the list shows its name as given: the app tells it apart from a known host only by its key.
- **A sweep looks like a scan** to a network's monitoring. It is asked for, and bounded.

## What was checked

`tests/mesh-nearby.test.ts`, in Node.js, between hosts and apps on one computer over loopback with no relay:

- The answer, strictly parsed; which source addresses and `Host` headers are answered; the sweep around an address,
  its bounds and a netmask; Tailscale's status read; a token read however it was typed; the requests parsed.
- A host's answer, with its key, name, address and whether it takes a token, and not its person; 404 for anything
  but the one `GET`; a rebound name closed unanswered; a second host on one computer on the next port; the same host
  listed once; no host makes a token until asked.
- An app that is nobody's finding a host and enrolling with its token, refused a wrong one, the token refused to a
  second app and gone, another made when asked, of three enrolments with one token at once one let through, a kept
  token enrolling again, a new token ending the old, and one
  turned off ending both.
- An app that is somebody's adding a new host, and refused for a host whose identity has another device, one in a
  workspace with others, a wrong token, and an app that is nobody's.
- A token's 15 minutes: none made as the host starts, which still says it takes one; past them it works no more,
  another is made when asked, and one made to keep lasts.
- After an adoption, the token shown before enrols nobody, and the host has none until asked.
- An impostor that answers `host-token` in a host's name, given nothing after, never the token, and what it was
  given refused by the real host.
- A host found nearby dialled at the address it answered with, where the address given named nowhere.
- A host's loopback endpoint: its addresses loopback ones, apart from its main endpoint's and in no address it
  signs; the route answered to a loopback connection and to no other, with a rebound name closed; the route read
  strictly; `pikibun mesh status` showing it; none opened with discovery off. An app that looks on its computer
  reaching the host there where every address the host names is dead, staying on loopback; one that reached it
  elsewhere first moving to loopback once that connection went; a route that doesn't answer given up within the
  time, for the host's other addresses, with a copy looked up while it was dialled, and not taken again until five
  minutes on; none taken to the app itself or off loopback; a host opening its main endpoint again, keeping the
  connection that came in on loopback and taking another there meanwhile.
- The networks an app sweeps: its Wi-Fi with its own netmask, before a tunnel, and none of an iPhone's cellular ones,
  which iroh's sorted addresses put first; and the endpoint's addresses where the module lists no networks. The
  module's `networks()` is run on Linux by its own test; on an iPhone it was compiled by CI, not run.
- `pikibun mesh token`, when it ends, its code enrolling one app and refused to a second, `--new`, `--keep` and `--off`.
- `tests/mesh.test.ts`: the relays a host uses, and that iroh's four are the ones its binding names.
- The app's tests (`apps/nsh/tests`, on a stand-in for its mesh): the first screen looks for nothing until asked,
  lists the hosts found with the one that takes no token said so, sends the token of the one chosen and the names
  typed, and says why a host refused; a browser offers none of it; **Settings › Hosts** lists the person's own host
  and a member's as such and adds another identity's.

## Not built, not checked

- **Two computers.** Every check ran on one computer, over loopback. No LAN, tailnet or ZeroTier network was swept,
  and no firewall's effect on port 47474 was seen.
- **The native builds against a host**: `fetch` to a private address from Native Shell on a Mac (`NSURLSession`,
  where App Transport Security may refuse plain `http://`), on an iPhone (`NSAllowsLocalNetworking` is set; the local
  network prompt wasn't seen) and on Android; `tailscale status` from the desktop app. The app's own tests stand in
  for its mesh.
- **`relay.pikibun.com`** itself, and any relay other than none: every check ran with no relay.
- **A host's own discovery of hosts**, and joining a host to another person's by its token from the command line.
- **ZeroTier's own peers' list**: a network wider than the /24 around the device is found only by an address named.
- **IPv6 sweeps**: only IPv6 addresses named are asked.
- **The loopback route in the native app**: `fetch` to `127.0.0.1` from Native Shell and the module's dial of a
  loopback address were not run against a host; the Node.js binding stood in for the app's endpoint. Nor was a host
  in WSL seen from a Windows app.
- **The network and method against real networks**: the classification is checked on addresses
  (`tests/mesh-network.test.ts`), and a path's address only over loopback. The native module's address on its path
  was compiled by CI, not run against a host; and no relayed path was seen to give its relay's URL.
