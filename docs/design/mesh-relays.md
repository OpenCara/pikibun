# Relays of our own

Status: built on hosts, as part 7d of [step 7](mesh.md#step-7-in-parts): [decision 9](mesh.md#decisions)'s relay
beside a host. `pikibun connect --serve-relay` (`apps/runner/src/connect-cli.ts`) starts iroh's relay server from
`apps/runner/src/mesh/relay.ts`, which writes its configuration, answers who may use it from the host's logs and
keeps it running; `HostMesh` (`apps/runner/src/mesh/host.ts`) starts it before its endpoint and uses it first.
`relay.pikibun.com` is a private relay that asks the console which devices it carries
([below](#relaypikibuncom)); what it needs to be served is in `deploy/relay` with a runbook in
[Relays](../relays.md): the server, its name and its certificate are the project owner's. Every choice below that changes who may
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

## Not checked

- **Let's Encrypt**: no certificate was asked for; the configuration is iroh's documented one, checked as text.
- **QUIC address discovery in use**: the relay listened on its port; no peer was seen to learn its address from it,
  and no direct path was seen to follow from it. Every check ran on one computer.
- **A browser through a relay of our own**, over HTTPS with a trusted certificate.
- **Two computers**, a NAT, a public address, a router's loopback.
- **The Docker image for `relay.pikibun.com`**: neither built nor run here; its `relay.toml` was checked against the
  code. Nothing was deployed.
- **Windows and macOS hosts serving a relay**: iroh's relay builds there, and only Linux ran it.
- **A relay left running by a host that was killed**: the refusal of a port already taken is checked, not the relay left behind.
