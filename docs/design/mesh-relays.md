# Relays of our own

Status: built on hosts, as part 7d of [step 7](mesh.md#step-7-in-parts): [decision 9](mesh.md#decisions)'s relay
beside a host. `pikibun connect --serve-relay` (`apps/runner/src/connect-cli.ts`) starts iroh's relay server from
`apps/runner/src/mesh/relay.ts`, which writes its configuration, answers who may use it from the host's logs and
keeps it running; `HostMesh` (`apps/runner/src/mesh/host.ts`) starts it before its endpoint and uses it first.
`relay.pikibun.com` is a private relay that asks the console which devices it carries
([below](#relaypikibuncom)); what it needs to be served is in `deploy/relay` with a runbook in
[Relays](../relays.md): the server, its name and its certificate are the project owner's. The app chooses a device's relays
and names the relay each connection goes through ([below](#choosing-relays-from-the-app)), which closes gap 3 of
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
- **The host uses its own relay first**: its endpoint's relays are its own, then what `--relay` names or, by
  default, the public ones. iroh keeps as its home the relay that answers first, which is the one on its own
  computer, and the host's address names its home: in its person's log, in its codes and in its answer nearby. Where
  its own relay is down, iroh takes the next, and the address names that one.
- **It says so** as it starts: `Serving iroh's relay at https://relay.example.com/ beside this host, for the
  devices of its person and of its workspaces' members; this host uses it first.`

### iroh's relay, as a program beside the host

iroh's Node.js binding has an endpoint and no relay server, so the host runs iroh's own: the `iroh-relay` binary,
version 1.5.0, the one CI installs for the browser's proof and the one these tests run against. A person installs
it with Rust's cargo (`cargo install iroh-relay --version 1.5.0 --features server --locked`); the host finds it on
`PATH`, or as `--iroh-relay PATH` or `IROH_RELAY` name it, and where it can't start it, says how to install it and
starts nothing. The binding is 1.2 and the relay 1.5, as for the measurements, where an iroh relay 1.5.0 carried the
binding's connections.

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
- **And anyone, while a code this host made is unused and not yet too old** (an enrolment or an invitation, for 15
  minutes). Whoever a code is for has a key the logs don't name yet, and a device on another network reaches the host
  through its relay: without this, enrolling a phone or a member's new host would work only where a direct path
  happened to. A host's token isn't counted: it lasts a day, or for good, and the relay would be open as long.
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

## `relay.pikibun.com`

What the project needs to serve its relay, for the owner to run: `deploy/relay` holds a Dockerfile that builds iroh's
relay 1.5.0 from crates.io with its lock file, a `relay.toml` for `relay.pikibun.com`, and a Compose file that runs it
on the computer's own network as a user of its own, with only the right to bind low ports. The runbook is
[Relays](../relays.md#relaypikibuncom).

- **Private, asking the console**: the owner decided that it carries the devices of the workspaces its
  administrator shares it with and no others, and that it isn't among the public relays
  (`packages/shared/src/mesh-relays.ts` names it `PIKIBUN_RELAY` and lists iroh's alone as public). Its `relay.toml`
  has iroh's `[access.http]` ask the console (`POST /api/mesh/relay/access`, `apps/server/src/mesh/routes.ts`) for
  each endpoint, with the console's `RELAY_ACCESS_TOKEN` as its bearer token. The console answers `true` for its own
  device, for every device in the logs of every member of a shared workspace (its person keeps those logs, and has a
  role in each workspace it shares), and for anyone while an administrator keeps it open (up to 15 minutes, for a
  device the logs don't name yet); and `false` to anyone else, to a request without the token, and while it can't
  read its logs. What is shared is `relay.json` in `MESH_DIR`; what was admitted is kept for 5 seconds; the last 50
  devices refused are kept in memory for the console's page ([the console](mesh-console.md)).
- **Why it isn't public any more**: iroh keeps as its home the relay that answers first, and a relay that answers
  everyone's ping but carries few would leave a host outside its workspaces with a home it can't use. A private
  relay is named by those who use it (`--relay`, `PIKIBUN_MESH_RELAYS`).
- **A browser isn't carried**, as by a host's relay limited to members ([above](#who-may-use-it)); the web app is no
  longer served at `preview.pikibun.com`, which serves the console alone (`WEB_APP=off`).
- **A certificate from Let's Encrypt**, for the name, on port 443, and QUIC address discovery on UDP 7842. It can't be
  behind a proxy that ends TLS or carries no UDP, such as Cloudflare's: its DNS record points at the server itself.
- **No limits on rate are set** (**proposed**): iroh's relay can limit each client's bytes a second and new
  connections a second; what to give it, and who watches its load, is the owner's to choose.
- `tests/mesh-relay.test.ts` checks that `deploy/relay/relay.toml` is what a host writes for the same name limited to
  members, asking the console on the preview's loopback port, that its Compose file passes the token, and that the
  Dockerfile and CI install the same version the code names.

## Choosing relays from the app

Until this, a host chose its relays (`--relay`, `PIKIBUN_MESH_RELAYS`), and an app and a browser used iroh's public
ones, or those a page's `mesh.json` named. Whoever used the app had no say, and wasn't told when a public relay
carried a connection, though the Hosts page said when one was direct.

### The setting

**Settings → Relays**, under **This device** (`apps/nsh/src/settings/Relays.tsx`): iroh's public relays, relays named
by address, both, or none. A choice is `{ iroh, named }` (`RelayChoice`, `packages/shared/src/mesh-relays.ts`), which
`choiceRelays` turns into what an endpoint opens with: iroh's list (a browser's `default`), the named ones, the named
ones then iroh's, or `none`.

- **An address is checked as a host's is** (`validRelayUrl`): `https://`, or `http://` for a relay without a
  certificate, as [decision 9](mesh.md#decisions) allows; no path, query or password. A bare name is read as
  `https://`. One of iroh's own isn't named: it is chosen as iroh's. At most eight.
- **A browser is offered what a browser can use**: no **None**; an `http://` relay only from a page served over plain
  HTTP, as a page served over HTTPS opens no plain connection ([relays a browser can use](mesh-browser.md#relays-a-browser-can-use));
  and not `relay.pikibun.com`, which admits only the keys its workspaces' logs name, and a browser's connection key is
  in none ([above](#who-may-use-it)). The page (`packages/client/src/mesh-page.ts`) checks the choice again and
  falls back to its own relays where it fails. What the app can't check is the page's Content-Security-Policy, which
  must name each relay as `https://` and `wss://` ([the page's policy](mesh-browser.md#relays-a-browser-can-use)):
  a relay it doesn't name is never reached, and the browser reaches no host until it goes back to the page's relays.
  The setting says so.
- **Kept on the device**: `pikibun.relays` in Native Shell's storage (`apps/nsh/src/lib/relays.ts`). It is in no log
  and no backup, and isn't one of a person's [private preferences](mesh-preferences.md#a-persons-private-preferences),
  which go to their other devices: a phone and a desktop on different networks want different relays.
  **Proposed**: that it stays per device.
- **Where a browser's choice and its page's differ, the person's wins**: the page's `mesh.json` is used only where the
  browser has no choice of its own, and **Use the page's relays** forgets it. **Proposed**, as whoever serves the page
  chose its relays before ([the web build](mesh-app-screens.md#the-web-build)).

### Applied by opening the endpoint again

An endpoint's relays are fixed when iroh opens it. `MeshEndpoint.reopen` (`packages/shared/src/mesh-endpoint.ts`)
closes its iroh endpoint and opens another with the same key and the new relays, in place, so that the logs, the
client and the screens that hold the endpoint keep it. It drops its connections, as closing does; peers dial it again
at its new address, which it publishes as it does any change of address, and a watch that was cut is followed again
as after any lost connection. Where iroh can't open with the new relays, it opens again with the old ones and says why;
where it can open with neither, it refuses every request (503) until a later choice opens it. The app keeps the choice
only once the endpoint took it or put it off. An app or a page that can't open with the choice it kept opens with the default relays (iroh's, or the page's) instead, so that a choice iroh refuses can't keep
the app from opening. A relay that is named and never answers isn't refused: the device is then reached through none.

- **Only where that is safe**: an endpoint counts the requests and transfers under way (watches aren't counted:
  they are started again by themselves). It waits up to five seconds for them to end, and new requests wait for the
  swap; where they don't end, it leaves the endpoint as it is, and the app says that the relays apply the next time it
  opens. A request cut halfway might have been carried out by the host without the app learning so, which is what this
  avoids.
- **The app says which**: "It opened its endpoint again with them" or "A request was under way, so the endpoint wasn't
  opened again: it takes them the next time Pikibun opens". The native app opens with the stored choice
  (`apps/nsh/src/lib/mesh-engine.ts`); the web build passes it to the page with `mesh.open`, and a change with
  `mesh.relays`, a new name of the page's bridge (`apps/nsh/web/host.js`), not of the app's `/api/` map.

### The hosts the desktop app starts

A local host (`apps/nsh/src/lib/this-computer.ts`) starts with its own relays where its page under **Local hosts**
gives it some (**Relays: Its own**, kept with the host's other settings), and otherwise with the device's choice where
there is one. Either goes to the host in its start request (`relays`: `"public"`, `"none"` or a list), which the host
checks as it checks `--relay` (`meshRelays`, `apps/runner/src/app-host.ts`) and takes over `PIKIBUN_MESH_RELAYS`. A host
with neither starts as before. A host's relays change at its next start, as its models do; the page says so.

### Which relay carries a connection

Each transport the app uses says which path a connection is on, and now, for a relayed one, which relay:

| Transport | Where | A relayed path's relay |
|---|---|---|
| iroh's Node.js binding (hosts, the console) | `apps/runner/src/mesh/iroh-transport.ts` | The selected path's `remoteAddr`, as `relay:URL`, read by `pathAddress` |
| The native module (desktops, phones, the terminal) | `apps/nsh/ext/pikibun-mesh/src/connection.rs`, `apps/nsh/src/lib/mesh-engine.ts` | The selected path's `TransportAddr::Relay` |
| WebAssembly (browsers) | `packages/mesh-wasm/src/lib.rs` | Added: the selected path's `TransportAddr::Relay` (or its IP address, for a direct one), which it didn't give before |

`relayKind` calls a relay public where its name is iroh's (`*.n0.iroh.link`, `*.iroh.network`) and private otherwise;
`relay.pikibun.com` is described as Pikibun's. The Hosts list, a host's page and a workspace's network say
`Relay through euc1-1.relay.n0.iroh.link (iroh's, public)` or `Relay through relay.pikibun.com (private)`, and
`pikibun mesh ping` "through iroh's public relay …" or "through Pikibun's private relay relay.pikibun.com"
(`packages/shared/src/mesh-network.ts`). The console's own pages aren't changed. Where any of a person's hosts is reached through a public relay, a note under
the Hosts list names those hosts and points to **Relays**, whose page lists every host reached through a relay.

### What a relay still learns

Choosing a relay moves what is learned to whoever runs it; it doesn't make a relay learn less:

- **The relay that carries a connection is the one the dialled peer's address names**, not the dialler's. A device
  that chose a private relay still reaches a host whose home is iroh's through iroh's, and the app says so. Keeping a
  team off iroh's relays takes its hosts choosing too (`--relay`, `--serve-relay`, or the device's choice for the
  hosts the app starts).
- **Both** makes the relay that answers first this device's home, which may be iroh's.
- **Whoever runs the chosen relay** learns what decision 9 says: the keys of both ends of each relayed connection,
  their addresses, when and how much. A relay without a certificate shows the same to the network between.
- **None** hides the device from every relay, and from every host it has no direct path to.

## A workspace's relays

Keeping a team on the same relays took each of its devices choosing them. Now a workspace's owners and admins name
them once, in its log, and every device of its members follows.

- **The setting** is `relays` in the workspace's log, `{ "relays": [URL, ...] }`: one to eight relays, each checked as
  a device's are and none of iroh's public ones (`parseWorkspaceRelays`, `packages/shared/src/mesh-relays.ts`). It is
  an ordinary setting, so the [log's rules](mesh-log.md#settings) let owners and admins set it and nobody else; it
  is taken away with `null`. The app sets it on the workspace's page (`PUT /api/workspaces/:workspace/relays`,
  `apps/nsh/src/settings/workspace-relays.tsx`), and a host with `pikibun mesh relays WORKSPACE [RELAY...]`.
- **Every device follows it** (`RelayFollower`, `packages/shared/src/mesh-relay-policy.ts`): a host
  (`HostMesh`) and an app or a browser (`MeshClient`) read the relays named by every workspace in which their
  person has a role, at start, whenever a pull brings a change, and every 30 seconds, and open their endpoint again
  with them (`MeshEndpoint.reopen`) where they differ from what it has. Where the endpoint is busy it tries again
  five seconds later. A check asked for while another runs runs once more after it, so a change that pass read too
  early for, or a device choice saved meanwhile, isn't left for the next tick. Where no workspace names any, the device uses its own choice again.
- **The workspace wins over the device. Proposed**: a host's `--relay` and `PIKIBUN_MESH_RELAYS`, the relays a
  local host was given and an app's choice under **Settings → Relays** apply only where none of its workspaces
  names relays. The app's choice is kept for then, and the setting says which workspaces name the relays in use. A
  host that serves its own relay keeps it first where the workspace names it, and doesn't use it otherwise. The
  alternative, a device's explicit choice winning, would let any member keep their host on a relay the others don't
  use, which is what the setting is for.
- **Several workspaces, several lists. Proposed**: a device uses every relay its workspaces name, in their order
  by name, and says so. iroh keeps as its home the one that answers first, so a member of only one of those
  workspaces may reach it through a relay of another's, which may not let them through. A device has one home:
  nothing better is possible short of choosing which workspace wins.
- **A browser** keeps the relays a browser can use ([above](#the-setting)), and its own where none is left.
- **What the workspace's page shows** (`MeshClient.workspaceRelays`): the relays named, and each member's host with
  the relay its signed address names, marked where it isn't one of them. Apps sign no address, so only hosts are
  listed.
- **What it doesn't do**: it makes no relay let the members through (each relay's own access decides that, as
  [above](#who-may-use-it)); it reaches a device only once that device holds the workspace's log with the setting,
  so a host that is off or on an older Pikibun stays where it is, which the page shows; and it refuses nobody a
  connection that arrives through another relay or directly.
- **Checked** by `tests/mesh-workspace-relays.test.ts`: the setting's form and the union of several; a member's
  attempt to set it is refused by the log; the owner's host, a member's host and the owner's app take the relays and
  an outsider keeps its own; an app's own choice waits while a workspace names relays; the door lists the members'
  hosts; a host in two workspaces that name different relays uses both, says so, and leaves each as it is taken
  away. The relays in that test answer nobody, so it checks what each device opens with, not a relayed connection;
  `tests/mesh-relay.test.ts` checks that against iroh's relay. And by `apps/nsh/tests/settings.test.tsx`: the
  workspace's page names relays once confirmed and marks a host not on them, and **Relays** says when workspaces
  name the device's relays.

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

`tests/mesh-relay.test.ts`, on one computer over loopback, against iroh's relay 1.5.0 where it is installed (CI's
`mesh-wasm` job installs it and runs the file; the `tests` jobs skip the three that need it):

- The address and its options: plain HTTP, Let's Encrypt and files; refusals of a path, a query, credentials, no
  certificate, an IP address or another port for Let's Encrypt, both kinds of certificate, a certificate for
  `http://`, a bind that isn't an address, a port out of range; and `pikibun connect`'s options, alone and together.
- The configuration written, exactly, for each kind, with the host's secret not in it; the relays a host uses, its
  own first; endpoint IDs read as device keys.
- Admission from the logs: the host, a member's host, a stranger refused; the stranger admitted while an enrolment
  code is open and refused once it is too old; a code found among more than a thousand old ones; a member of another workspace admitted, refused once removed; and what
  was admitted kept for its few seconds.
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

Choosing relays from the app:

- `tests/mesh-relay-choice.test.ts`: which relays are iroh's and which private, and how each is named; the addresses a
  device and a browser may name, and why one is refused; a choice read back strictly, turned into what an app, a
  browser and a host open with, and read back from those; a host started with it taking it over its environment; the
  page taking a browser's choice only where a browser can use it. Over iroh's Node.js binding on loopback: an endpoint
  opened again keeps its key, listens afresh, publishes its new address, and reaches and is reached by its peer; one
  with a request under way waits, opens nothing, and the request is answered; one that can't open with new relays
  opens with its old ones and says why; one that can open with neither refuses requests until a later choice opens
  it; a closed one refuses.
- `tests/mesh-relay.test.ts`, against the relay binary: a connection made through a relay alone names that relay in
  its path, as the app shows it. iroh moves to a direct path on loopback within about 100 ms, so the path is read as
  the connection is made, in up to five tries; in every run here the first was on the relay.
- `tests/helpers/mesh-transport-contract.ts`: a connection's path names the address it uses, direct for the Node.js
  binding and the relay for WebAssembly, which CI's `mesh-wasm` job runs in Chrome against a local relay.
- `tests/host-cli.test.ts`: a start request's relays are checked as `--relay` is, and a malformed list refused.
- The app (`apps/nsh/tests/settings.test.tsx`, `this-computer.test.tsx`, in Native Shell's test runner and in
  headless Chromium with `--target web`): the Hosts list and a host's page naming iroh's relay and a private one,
  the note and its way to **Relays**; the setting refusing a path, one of iroh's own and, in a browser, a plain
  relay or `relay.pikibun.com`, offering no **None** there, kept on the device, said to be applied at once, or at the
  next start where the stand-in for the mesh says a request was under way, and forgotten again; a local host started
  with the device's relays, with its own once given, and with none where neither was chosen.

## Not checked

- **The native module and the WebAssembly reopening an endpoint**: `MeshEndpoint.reopen` was run over the Node.js
  binding; the app's own transports open and close endpoints as they always did, which their conformance checks cover,
  but the swap itself wasn't run in the native app or in a browser. The WebAssembly's new path address was compiled
  for the host's target here (type-checked), and is built and run for WebAssembly only in CI.
- **A device and a host on different computers through a chosen relay**, or `relay.pikibun.com` from the app.

- **Let's Encrypt**: no certificate was asked for; the configuration is iroh's documented one, checked as text.
- **QUIC address discovery in use**: the relay listened on its port; no peer was seen to learn its address from it,
  and no direct path was seen to follow from it. Every check ran on one computer.
- **A browser through a relay of our own**, over HTTPS with a trusted certificate.
- **Two computers**, a NAT, a public address, a router's loopback.
- **The Docker image for `relay.pikibun.com`**: neither built nor run here; its `relay.toml` was checked against the
  code. Nothing was deployed.
- **Windows and macOS hosts serving a relay**: iroh's relay builds there, and only Linux ran it.
- **A relay left running by a host that was killed**: the refusal of a port already taken is checked, not the relay left behind.
