# Relays

Hosts, apps and browsers talk directly where their networks allow, and through a **relay** otherwise ([the host's endpoint](hosts.md#the-hosts-endpoint)). A relay sees who talks to whom and never what: everything is encrypted between the two ends. By default every host and app uses iroh's public relays, which iroh limits in rate and meant for development. Pikibun's own, `relay.pikibun.com`, is private: a host or app uses it only where it is named ([below](#relaypikibuncom)).

Each device chooses its own relays: a host with `--relay` ([Hosts](hosts.md#the-hosts-endpoint)), an app or a browser under **Settings → Relays** ([below](#choosing-relays-in-the-app)), unless a workspace it is in names them for every member ([below](#a-workspaces-relays)). The app names the relay each connection to a host goes through, and marks it as iroh's public relay or a private one.

Run one of your own where your team depends on a relay: members who use Pikibun in a browser (a browser connects only through a relay), phones on mobile networks, or computers behind NATs that never meet directly. What it learns and what it can refuse: [the design](design/mesh-relays.md#what-a-relay-of-ones-own-learns-and-what-it-can-refuse).

## Choosing relays in the app

**Settings → Relays**, under **This device**, chooses this device's relays:

- **iroh's public**: iroh's public relays, the default.
- **Named**: only the relays you name by address: `relay.pikibun.com` is offered as a choice ([below](#relaypikibuncom)), or one of your own ([beside your host](#a-relay-beside-your-host)). Addresses are checked as a host's `--relay` is: `https://`, or `http://` for a relay without a certificate.
- **Both**: the relays you name, and iroh's.
- **None**: no relay. The device reaches hosts only by a direct path, on a LAN, a Tailscale or ZeroTier network, or an address the two can dial; a host elsewhere can't be reached, and can't reach it.

**Use these relays** keeps the choice on this device, not in your logs or your backup, and opens the device's endpoint again with them at once, with the same key. Where a request is under way and doesn't end within five seconds, it leaves the endpoint as it is and says that the relays apply the next time Pikibun opens. A choice the endpoint can't open with is said why and not kept. **Use iroh's, the default** forgets the choice.

- **What it changes.** Where this device is reached (its address names the relay it keeps as its home), and which relay carries its connections where no direct path is found. **A host is still reached at the relay its own address names**, whatever this device chose: to keep a team off iroh's relays, its hosts choose too.
- **The hosts the desktop app starts** (**Local hosts**) use this device's relays, from their next start, unless one is given its own on its page (**Relays: Its own**). One with neither starts as before, by `PIKIBUN_MESH_RELAYS` or iroh's.
- **In a browser** the choices are what a browser can use: no **None**, as a browser reaches its peers only through a relay; only `https://` relays from a page served over HTTPS; and not `relay.pikibun.com`, which carries no browser. A relay a browser names must also be one its page's Content-Security-Policy lets it reach (`connect-src`, as `https://` and `wss://`), which whoever serves the page sets; one it doesn't is never reached, and **Use the page's relays** goes back. Without a choice, a browser uses the relays its page names (`mesh.json` beside it), or iroh's.
- **Which relay carries a connection.** **Settings → Hosts** says, for each connected host, whether it is reached directly or through a relay, and names the relay: `Relay through euc1-1.relay.n0.iroh.link (iroh's, public)`, `Relay through relay.pikibun.com (private)`. Where any of your hosts is reached through one of iroh's public relays, a note under the list says so and points to **Relays**, whose page lists the hosts reached through a relay, and which.

## A workspace's relays

A workspace's owners and admins can name the relays every device of its members uses, so that they all reach each other through the same relays and through no other: **Settings → Workspaces →** the workspace **→ Relays**, or on a host:

```sh
pikibun mesh relays Team https://relay.example.com      # name them (up to 8)
pikibun mesh relays Team                                # show them, and the relay this host is reached at
pikibun mesh relays Team --clear                        # let members choose again
```

- **It is a setting of the workspace's log**, which every member's host and app keeps. Each device takes the relays as it hears of it, within half a minute while it runs, and opens its endpoint again with them, as a change under **Settings → Relays** does. A device that is busy takes them a few seconds later.
- **It wins over the device's own choice**: a host's `--relay` or `PIKIBUN_MESH_RELAYS`, the relays a local host was given, and an app's or a browser's choice under **Settings → Relays**, which says so and keeps the choice for when no workspace names relays. A host that serves its own relay keeps it first where the workspace names it.
- **A device in several workspaces that name different relays** uses all of them, and is reached at whichever answers first: a member of only one of those workspaces may then reach it through a relay that doesn't let them through. The app and the host's log say so.
- **A browser** uses the ones a browser can use (`https://`, and not `relay.pikibun.com`), and its own where there are none.
- **Each relay must let the workspace's members through**: a host's own relay does ([below](#a-relay-beside-your-host)), and `relay.pikibun.com` does once its administrator shares the workspace with it. A relay that refuses them leaves them reached only by a direct path.
- **The workspace's page** lists each member's host and the relay it is reached at, and marks the ones not on the workspace's relays yet: one that is offline, in another workspace that names other relays, or on a Pikibun from before workspaces named theirs.

## A relay beside your host

On a computer with a public address, a host serves iroh's relay beside itself and uses it first, so its address, which its workspaces' members dial, names it:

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

For a team's other hosts and apps to prefer it, give them `--relay https://relay.example.com` (or `PIKIBUN_MESH_RELAYS`); a peer dials your host at the relay its address names, whatever relays the peer uses itself ([the public relays](design/mesh-nearby.md#the-public-relays)).

## relay.pikibun.com

The project's own relay: iroh's relay alone, with no host beside it, and **private**. It carries only the devices of the members of the workspaces its administrator shares it with, which it learns by asking the **console** at `preview.pikibun.com/console` about each endpoint that connects (iroh's `[access.http]`). It isn't among the public relays: a host or app uses it once it is named.

### Using it

Once an administrator shared one of your workspaces with it, start your hosts with it:

```sh
pikibun connect --relay https://relay.pikibun.com       # or PIKIBUN_MESH_RELAYS=https://relay.pikibun.com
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
5. **Check**: `curl -I https://relay.pikibun.com/ping` answers `200` with a valid certificate; `curl http://relay.pikibun.com/generate_204` answers `204`; the console's Relay card says **Answering**; and a host of a shared workspace started with `pikibun connect --relay https://relay.pikibun.com` says `Mesh endpoint: … through the relay https://relay.pikibun.com/`, and the card's **Last asked** moves.
6. **Update**: change `IROH_RELAY_VERSION` in `deploy/relay/Dockerfile` together with CI's (`.github/workflows/ci.yml`) and `apps/runner/src/mesh/relay.ts`, which a test keeps the same, then `docker compose up -d --build` again. A relay of iroh's same major version serves Pikibun's hosts.

- **While the console is down, the relay admits no new connection.** Connections it already carries stay. Changing the token means changing it in both `.env` files and restarting both.
- **The token is the relay's only credential** to `POST /api/mesh/relay/access`, which answers `true` or `false` for an endpoint ID and nothing else. Without `RELAY_ACCESS_TOKEN` the server answers every such request `403`.
- To be decided by its owner: limits on rate (iroh's `[limits]`: bytes a second for each client, new connections a second).
