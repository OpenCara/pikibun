# Relays

Hosts, apps and browsers talk directly where their networks allow, and through a **relay** otherwise ([the host's endpoint](hosts.md#the-hosts-endpoint)). A relay sees who talks to whom and never what: everything is encrypted between the two ends. By default every host and app uses iroh's public relays, which iroh limits in rate and meant for development. Pikibun's own, `relay.pikibun.com`, is private: a device uses it only where one of its workspaces names it ([below](#relaypikibuncom)).

Every device uses the relays its workspaces name: a workspace's owners and admins choose them, for every host, app and browser of its members ([below](#a-workspaces-relays)). A device none of whose workspaces names relays uses iroh's public relays: a new device while it enrols, say, or a person with only their private workspace. Nothing else chooses a device's relays: no setting of the device, no `--relay`. The app names the relay each connection to a host goes through, and marks it as iroh's public relay or a private one.

Run one of your own where your team depends on a relay: members who use Pikibun in a browser (a browser connects only through a relay), phones on mobile networks, or computers behind NATs that never meet directly. What it learns and what it can refuse: [the design](design/mesh-relays.md#what-a-relay-of-ones-own-learns-and-what-it-can-refuse).

## A workspace's relays

A workspace's owners and admins name the relays every device of its members uses, so that they all reach each other through the same relays and through no other: **Settings → Workspaces →** the workspace **→ Relays**, or on a host:

```sh
pikibun mesh relays Team https://relay.example.com      # name them (up to 8)
pikibun mesh relays Team                                # show them, and the relay this host is reached at
pikibun mesh relays Team --clear                        # take them away: iroh's public relays again
```

- **It is a setting of the workspace's log**, which every member's host and app keeps. Each device takes the relays as it hears of it, within half a minute while it runs, and opens its endpoint again with them, with the same key. A device that is busy takes them a few seconds later.
- **Where no workspace of a device names relays**, it uses iroh's public relays; a browser, the relays its page names (`mesh.json` beside it, set by whoever serves the page), or iroh's; a host that serves a relay of its own ([below](#a-relay-beside-your-host)), that one first.
- **A host that serves its own relay** keeps it first where a workspace names it, and doesn't use it where its workspaces name only others.
- **A device in several workspaces that name different relays** uses all of them, and is reached at whichever answers first: a member of only one of those workspaces may then reach it through a relay that doesn't let them through. The app and the host's log say so.
- **A browser** uses the ones a browser can use (`https://` from a page served over HTTPS, and not `relay.pikibun.com`, which carries no browser), and its page's where there are none. It reaches a relay only where its page's Content-Security-Policy lets it (`connect-src`, as `https://` and `wss://`), which whoever serves the page sets.
- **Each relay must let the workspace's members through**: a host's own relay does ([below](#a-relay-beside-your-host)), and `relay.pikibun.com` does once its administrator shares the workspace with it. A relay that refuses them leaves them reached only by a direct path.
- **The workspace's page** lists each member's host and the relay it is reached at, and marks the ones not on the workspace's relays yet: one that is offline, in another workspace that names other relays, or on a Pikibun from before workspaces named theirs.

## The relays in use

**Settings → Relays** shows the relays this device uses now and the workspaces that name them, and lists the hosts it reaches through a relay, and which. It chooses nothing.

**Settings → Hosts** says, for each connected host, whether it is reached directly or through a relay, and names the relay: `Relay through euc1-1.relay.n0.iroh.link (iroh's, public)`, `Relay through relay.pikibun.com (private)`. Where any of your hosts is reached through one of iroh's public relays, a note under the list says so.

- **Before workspaces named relays**, each device chose its own: a host with `--relay` or `PIKIBUN_MESH_RELAYS`, a local host on its page, an app or a browser under **Settings → Relays**. Those choices are ignored now, and the app forgets the one it kept. A host given relays that way still starts, and says that they are ignored. `--relay none` (or `PIKIBUN_MESH_RELAYS=none`), for no relay at all where no workspace names any, is still taken, for tests and for networks with no way out.

## A relay beside your host

On a computer with a public address, a host serves iroh's relay beside itself and uses it first, so its address, which its workspaces' members dial, names it. For the members' other devices to use it too, a workspace's owner or admin names it among the workspace's relays ([above](#a-workspaces-relays)):

```sh
cargo install iroh-relay --version 1.5.0 --features server --locked     # iroh's relay, with Rust's cargo (https://rustup.rs)
sudo setcap cap_net_bind_service=+ep "$(command -v iroh-relay)"          # Linux: let it listen on ports 80 and 443
pikibun connect --serve-relay https://relay.example.com --relay-contact you@example.com
```

- **A name and a certificate.** `relay.example.com` must point at this computer. `--relay-contact` has Let's Encrypt certify it, checked on port 443 and renewed by the relay itself; or give your own with `--relay-cert FULLCHAIN.pem --relay-key KEY.pem`, read again whenever the files change.
- **Open TCP 80 and 443, and UDP 7842** to the computer. UDP 7842 is the relay's address discovery, which tells peers behind NAT the public address they are seen at, so that they can find a direct path. Nothing may stand in front of it that ends TLS or drops UDP (Cloudflare's proxy, say).
- **No certificate?** `--serve-relay http://203.0.113.5:3340` serves plain HTTP on that port. It relays, but without address discovery, so peers stay on it more often, and a browser can't use it from a page served over HTTPS.
- **Who may use it.** By default only the devices of your identity and of the members of your workspaces, and anyone for the 15 minutes a code from this host is unused, so that a new device or member can reach it while joining. A browser's key changes at each page load and is in no log, so **a browser can't use it** unless it is open to everyone: `--relay-access everyone`.
- **The binary** is found on `PATH`, or named with `--iroh-relay PATH` or `IROH_RELAY`. Its configuration is written to `mesh/relay/relay.toml` in the host's state at each start, and its Let's Encrypt certificate kept in `mesh/relay/certificates`. If it ends, the host starts it again and says why in its log; it ends with the host.
- **Check it** from another computer: `curl https://relay.example.com/ping` answers, the host's start says `Serving iroh's relay at …`, and `pikibun mesh status` on the host shows its address through `https://relay.example.com/`.

A peer dials your host at the relay its address names, whatever relays the peer uses itself ([the public relays](design/mesh-nearby.md#the-public-relays)): a member's device reaches it through your relay where your relay lets it through.

## relay.pikibun.com

The project's own relay: iroh's relay alone, with no host beside it, and **private**. It carries only the devices of the members of the workspaces its administrator shares it with, which it learns by asking the **console** at `preview.pikibun.com/console` about each endpoint that connects (iroh's `[access.http]`). It isn't among the public relays: a device uses it once one of its workspaces names it.

### Using it

Once an administrator shared one of your workspaces with it, an owner or admin of the workspace names it among its relays: **Add relay.pikibun.com** on the workspace's **Relays**, or

```sh
pikibun mesh relays Team https://relay.pikibun.com
```

Every device of every member of a shared workspace is admitted: hosts, apps and phones, whoever's they are. A peer dials a host at the relay its address names, so members whose own hosts use other relays still reach yours through it. Anyone else is refused, and reaches your host directly where it can, or not at all.

### Managing it: the console

`preview.pikibun.com` serves the console alone, for the server's administrators (`ADMIN_USER_IDS`); it serves no web app. Sign in at `https://preview.pikibun.com/console`, and the first time, paste a code from one of your devices (`pikibun mesh enrol`) so that the console keeps your logs ([the console](design/mesh-console.md)). Then its **Relay** card:

- **Shared with**: each of your workspaces, with **Share the relay** and **Stop sharing**. Sharing one admits every device of each of its members; stopping refuses them again within five seconds. What is shared is kept in `relay.json` in `MESH_DIR`.
- **New devices**: a device the logs don't name yet (a phone being enrolled, a member's new host joining over the relay) is refused until the console syncs, every five minutes or on **Check now**. **Open for 15 minutes** lets any device through meanwhile; **Close now** ends it.
- **Refused lately**: the devices the relay turned away, latest first, with whose each is where the console knows it.
- Whether the relay answers its `/ping`, and how fast, checked each minute; how many devices are admitted; and when the relay last asked.

The **Machines** and **Networks** cards show every device of your workspaces, which hosts answer and how they are reached (directly, or through which relay).

### Serving it

Nothing deploys the relay: the server, its DNS record and its certificate are the owner's. `deploy/relay` holds what it runs. The console is the preview server, which `Deploy server` (target `preview`) deploys with `WEB_APP=off`, `MESH_CONSOLE=on` and a `RELAY_ACCESS_TOKEN` it makes once, in the preview's `.env`.

1. **A server with a public IPv4 address** (and IPv6 if it has one), Docker with Compose, and **TCP 80, 443 and UDP 7842 open** to the internet. Not behind a tunnel or a proxy: the relay ends its own TLS and serves QUIC. The simplest is the computer the preview runs on, so that the relay asks it on loopback.
2. **DNS**: an `A` record (and `AAAA`) for `relay.pikibun.com` pointing at it, not proxied.
3. **Configure**: copy `deploy/relay` to the server; in `relay.toml` set `contact` to the address Let's Encrypt is to write to, and `url` under `[access.http]` to where the console answers: `http://127.0.0.1:8788/api/mesh/relay/access` (the default, the preview on the same computer, `DEPLOY_PREVIEW_PUBLISH`) or `https://preview.pikibun.com/api/mesh/relay/access` from another. Write the preview's token beside it: `RELAY_ACCESS_TOKEN=…` in `deploy/relay/.env`, mode `600`, the same as in the preview's `.env`. In the preview's `.env` set `RELAY_URL=https://relay.pikibun.com` too, for the console to check it.
4. **Start**: `docker compose up -d --build` in that directory. It builds iroh's relay 1.5.0 (several minutes), runs it on the server's own network as a user of its own, and keeps the certificate in the `relay-certificates` volume. `docker compose logs -f relay` shows it asking Let's Encrypt for the certificate at the first HTTPS connection.
5. **Check**: `curl -I https://relay.pikibun.com/ping` answers `200` with a valid certificate; `curl http://relay.pikibun.com/generate_204` answers `204`; the console's Relay card says **Answering**; and a host of a shared workspace that names it (`pikibun mesh relays WORKSPACE https://relay.pikibun.com`) says `Mesh endpoint: … through the relay https://relay.pikibun.com/`, and the card's **Last asked** moves.
6. **Update**: change `IROH_RELAY_VERSION` in `deploy/relay/Dockerfile` together with CI's (`.github/workflows/ci.yml`) and `apps/runner/src/mesh/relay.ts`, which a test keeps the same, then `docker compose up -d --build` again. A relay of iroh's same major version serves Pikibun's hosts.

- **While the console is down, the relay admits no new connection.** Connections it already carries stay. Changing the token means changing it in both `.env` files and restarting both.
- **The token is the relay's only credential** to `POST /api/mesh/relay/access`, which answers `true` or `false` for an endpoint ID and nothing else. Without `RELAY_ACCESS_TOKEN` the server answers every such request `403`.
- To be decided by its owner: limits on rate (iroh's `[limits]`: bytes a second for each client, new connections a second).
