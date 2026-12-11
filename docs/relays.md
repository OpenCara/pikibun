# Relays

Hosts, apps and browsers talk directly where their networks allow, and through a **relay** otherwise ([the host's endpoint](hosts.md#the-hosts-endpoint)). A relay sees who talks to whom and never what: everything is encrypted between the two ends. Every workspace names Pikibun's public relay, `relay.pikibun.com`, open to everyone, until its owners and admins choose others or remove it, so by default every host and app uses it ([below](#relaypikibuncom)).

Every device uses the relays its workspaces name: a workspace's owners and admins choose them, for every host, app and browser of its members ([below](#a-workspaces-relays)). A workspace that chose nothing names `relay.pikibun.com`. A device that holds no workspace yet uses `relay.pikibun.com` too, or the relay of the device whose code it uses to enrol or join. iroh's public relays are used only where a device's workspaces all removed theirs, and by any device while `relay.pikibun.com` doesn't answer. Nothing else chooses a device's relays: no setting of the device, no `--relay`. The app names the relay each connection to a host goes through, and marks it as public (Pikibun's or iroh's) or private.

Run one of your own where your team depends on a relay: members who use Pikibun in a browser (a browser connects only through a relay), phones on mobile networks, or computers behind NATs that never meet directly. What it learns and what it can refuse: [the design](design/mesh-relays.md#what-a-relay-of-ones-own-learns-and-what-it-can-refuse).

## A workspace's relays

A workspace's owners and admins name the relays every device of its members uses, so that they all reach each other through the same relays and through no other: **Settings → Workspaces →** the workspace **→ Network → Relays**, or on a host:

```sh
pikibun mesh relays Team https://relay.example.com      # name them (up to 8), in place of relay.pikibun.com
pikibun mesh relays Team                                # show them, and the relay this host is reached at
pikibun mesh relays Team --none                         # name none: iroh's public relays
pikibun mesh relays Team --clear                        # the default again: relay.pikibun.com
pikibun mesh relays Team http://192.168.1.5:3340 --local # a relay on your own network (below)
```

- **`relay.pikibun.com` is the default**: a workspace whose log has no `relays` setting names it, and its page lists it as the default, with **Remove** beside it as beside any other. An owner or admin keeps it, replaces it with relays of their own, or removes it and names none (**Name no relay**); **Use the default** goes back to it.
- **It is a setting of the workspace's log**, which every member's host and app keeps. Each device takes the relays as it hears of it, within half a minute while it runs, and opens its endpoint again with them, with the same key. A device that is busy takes them a few seconds later. An app starts with the relays its workspaces name in the logs it keeps, so it doesn't open on `relay.pikibun.com` and then again.
- **Where no workspace of a device names relays yet**, it uses `relay.pikibun.com`, and, once it uses a code to enrol, join or connect to a host, the relay that code's device is reached at, until it holds that device's workspaces. A browser uses the relays its page names (`mesh.json` beside it, set by whoever serves the page), or `relay.pikibun.com`; a host that serves a relay of its own ([below](#a-relay-beside-your-host)), that one first.
- **Where a device's workspaces all removed their relays** (`--none`), it uses iroh's public relays.
- **Where `relay.pikibun.com` doesn't answer**, a device that uses it by default (not one whose workspace named it explicitly) asks again every half minute and uses iroh's public relays meanwhile, so it stays reachable through a relay. It goes back to `relay.pikibun.com` once it answers.
- **Where `relay.pikibun.com` doesn't let a device on**, which it does only for Pikibun's own releases ([below](#relaypikibuncom)), a device that uses it by default notices within 15 seconds of opening there, uses iroh's public relays for half an hour, says so in its log, and then tries `relay.pikibun.com` again. An app built without the token keeps that it was refused, so that started again within the half hour it opens on iroh's relays at once. A release, which carries the token, keeps it only while it runs: there a relay that didn't let it on within 15 seconds is more likely a slow network than a refusal. So a build of one's own, or one older than the token, stays reachable through a relay.
- **The default moves only a device that uses the public relays**: a browser keeps its page's relays, which its Content-Security-Policy allows, a host that serves a relay of its own keeps it, and a host started with `--relay none` keeps none, until a workspace's owners and admins choose relays themselves. The server's console follows no workspace: it uses its `MESH_RELAYS` alone.
- **A host that serves its own relay** keeps it first where a workspace names it, and doesn't use it where its workspaces name only others.
- **A relay on a local network** (loopback, a private, link-local or Tailscale address, or a name without a dot or under `.local`) is refused unless named with `--local`, since every member's device would dial it inside its own network. A device uses such a relay only where it was opted in: a host started with `PIKIBUN_MESH_LOCAL_RELAYS=on`, a page served from a local address itself, or the host that serves that relay. Every other device leaves it out, uses the workspaces' other relays or `relay.pikibun.com`, and says it can't use it.
- **Where one of a device's workspaces removed its relays and another names some**, the device uses the other's, so the first one's members reach it through those where they are let through, or directly. **Settings → Relays** and the host's log say so.
- **Where a device can't open with the relays named** (iroh refuses them), it keeps the ones it has and tries again a minute later, then less and less often, up to every half hour.
- **A device in several workspaces that name different relays** uses all of them, and is reached at whichever answers first: iroh keeps one home relay. Where that relay is served beside a member's host ([below](#a-relay-beside-your-host)), the device's host vouches there for the members of its other workspaces, so they are let through as well. A relay that isn't served beside a Pikibun host, such as a console's, may not let them through. The app and the host's log say so.
- **A browser** uses the ones a browser can use (`https://` from a page served over HTTPS), and its page's where there are none. It reaches a relay only where its page's Content-Security-Policy lets it (`connect-src`, as `https://` and `wss://`), which whoever serves the page sets. The page Pikibun's server serves allows `relay.pikibun.com` and the relays its `mesh.json` names, and uses `relay.pikibun.com` where no `mesh.json` names others. A browser uses only those: a relay its workspace names that its page doesn't is left out, the Relays page says so, and the browser stays on its page's relays. Name a workspace's relays in the page's `mesh.json` for its members to reach them from a browser.
- **Each relay must let the workspace's members through**: a host's own relay does ([below](#a-relay-beside-your-host)), and `relay.pikibun.com`, open to everyone, does. A relay that refuses them leaves them reached only by a direct path.
- **The workspace's page** lists each member's host and the relay it is reached at, and marks the ones not on the workspace's relays yet: one that is offline, in another workspace that names other relays, or on a Pikibun from before workspaces named theirs.

## The relays in use

**Settings → Relays** shows the relays this device uses now and the workspaces that name them, and lists the hosts it reaches through a relay, and which. It chooses nothing.

**Settings → Hosts** says, for each connected host, whether it is reached directly or through a relay, and names the relay: `Relay through relay.pikibun.com (Pikibun's, public)`, `Relay through euc1-1.relay.n0.iroh.link (iroh's, public)`, `Relay through relay.example.com (private)`. Where any of your hosts is reached through one of iroh's public relays, a note under the list says so.

- **Before workspaces named relays**, each device chose its own: a host with `--relay` or `PIKIBUN_MESH_RELAYS`, a local host on its page, an app or a browser under **Settings → Relays**. Those choices are ignored now, and the app forgets the one it kept. A host given relays that way still starts, and says that they are ignored. `--relay none` (or `PIKIBUN_MESH_RELAYS=none`), for no relay at all where no workspace names any, is still taken, for tests and for networks with no way out.

## A relay beside your host

On a computer with a public address, a host serves iroh's relay beside itself and uses it first, so its address, which its workspaces' members dial, names it. For the members' other devices to use it too, a workspace's owner or admin names it among the workspace's relays ([above](#a-workspaces-relays)):

```sh
cargo install iroh-relay --version 1.6.0 --features server --locked     # iroh's relay, with Rust's cargo (https://rustup.rs)
sudo setcap cap_net_bind_service=+ep "$(command -v iroh-relay)"          # Linux: let it listen on ports 80 and 443
pikibun connect --serve-relay https://relay.example.com --relay-contact you@example.com
```

- **A name and a certificate.** `relay.example.com` must point at this computer. `--relay-contact` has Let's Encrypt certify it, checked on port 443 and renewed by the relay itself; or give your own with `--relay-cert FULLCHAIN.pem --relay-key KEY.pem`, read again whenever the files change.
- **Open TCP 80 and 443, and UDP 7842** to the computer. UDP 7842 is the relay's address discovery, which tells peers behind NAT the public address they are seen at, so that they can find a direct path. Nothing may stand in front of it that ends TLS or drops UDP (Cloudflare's proxy, say).
- **No certificate?** `--serve-relay http://203.0.113.5:3340` serves plain HTTP on that port. It relays, but without address discovery, so peers stay on it more often, and a browser can't use it from a page served over HTTPS.
- **Who may use it.** By default only the devices of your identity and of the members of your workspaces, anyone for the 15 minutes a code from this host is unused, so that a new device or member can reach it while joining, and the devices that the hosts reached through it vouch for: a member's host in other workspaces vouches for their members, whom your host doesn't know, for as long as its person is a member of a workspace that names this relay ([vouching](design/mesh-relays.md#vouching-for-a-hosts-other-workspaces)). A browser's key changes at each page load and is in no log, so **a browser can't use it** unless it is open to everyone: `--relay-access everyone`.
- **The binary** is found on `PATH`, or named with `--iroh-relay PATH` or `IROH_RELAY`. Its configuration is written to `mesh/relay/relay.toml` in the host's state at each start, and its Let's Encrypt certificate kept in `mesh/relay/certificates`. If it ends, the host starts it again and says why in its log; it ends with the host.
- **Check it** from another computer: `curl https://relay.example.com/ping` answers, the host's start says `Serving iroh's relay at …`, and `pikibun mesh status` on the host shows its address through `https://relay.example.com/`.

A peer dials your host at the relay its address names, whatever relays the peer uses itself ([the public relays](design/mesh-nearby.md#the-public-relays)): a member's device reaches it through your relay where your relay lets it through.

## relay.pikibun.com

The project's own relay: iroh's relay alone, with no host beside it, and **public**: it carries every host, app and browser of Pikibun's releases, whoever's they are, and it is the relay a workspace names until its owners and admins choose others or remove it (`DEFAULT_WORKSPACE_RELAYS`, in `packages/shared/src/mesh-relays.ts`).

- **Pikibun's releases carry a token** that it admits them by (iroh's `access.shared_token`), so that other iroh programs don't use it as a free relay. The token isn't in the repository: each release writes it from the `PIKIBUN_RELAY_TOKEN` secret before it builds. It is no secret from anyone who has a release, so the relay limits each device's rate as well ([Serving it](#serving-it)). Why, and what it doesn't keep out: [the design](design/mesh-relays.md#pikibuns-releases-by-a-token).
- **A build of one's own carries none**, nor does a release from before the token: `relay.pikibun.com` doesn't let it on, and it uses iroh's public relays instead ([above](#a-workspaces-relays)), or relays its workspaces name.

### Using it

Nothing to do: every workspace names it until its owners and admins change that, so its members' hosts and apps use it, and are reached through it where no direct path is found. To stop using it, **Remove** it on the workspace's **Relays** and name relays of your own, or none (`pikibun mesh relays Team --none`). To use it beside others, name it among them (**Add relay.pikibun.com**, or `pikibun mesh relays Team https://relay.pikibun.com https://relay.example.com`). A browser uses it once its workspace names it explicitly, from a page whose Content-Security-Policy allows `https://relay.pikibun.com` and `wss://relay.pikibun.com`.

It learns what any relay learns, which devices talk to which, from which addresses, when and how much, and never what they say. A team that would rather nobody but itself learned that runs a relay of its own ([above](#a-relay-beside-your-host)) and names it.

### Serving it

The server, its DNS record and its certificate are the owner's. `deploy/relay` holds what it runs, with Docker (`docker-compose.yml`) or without (`iroh-relay.service`, a systemd unit, which is how it runs today). Once configured, CI deploys the unit's way itself: `deploy-relay.yml` runs on every change to `deploy/relay` on `main` (and by hand), and does steps 4, 5 and 9 below, the token's file included ([Deploying the relay](development.md)). The steps by hand:

1. **A server with a public IPv4 address** (and IPv6 if it has one), Docker with Compose or systemd, and **TCP 80, 443 and UDP 7842 open** to the internet. Not behind a tunnel or a proxy: the relay ends its own TLS and serves QUIC.
2. **DNS**: an `A` record (and `AAAA`) for `relay.pikibun.com` pointing at it, not proxied.
3. **The token**: make one, 16 to 200 letters, digits or `. _ ~ -` (`openssl rand -hex 32`), and set it as the repository's Actions secret `PIKIBUN_RELAY_TOKEN`, which the releases of the app, of `pikibun` and of the server's image build in. The same value goes to the relay: `PIKIBUN_RELAY_TOKEN=…` in `.env` beside `docker-compose.yml`, or `IROH_RELAY_ACCESS_TOKEN=…` in `/etc/iroh-relay/env` for the unit, each readable by root alone. The relay doesn't start without it (`access.shared_token = []` in `relay.toml` is replaced by it).
4. **Configure**: copy `deploy/relay` to the server; in `relay.toml` set `contact` to the address Let's Encrypt is to write to, and the limits under `[limits]` to what the server's bandwidth allows: by default 20 new connections a second (bursts of 100) for the whole relay, and 2 MiB a second (bursts of 8 MiB) from each device.
5. **Start**: `docker compose up -d --build` in that directory, or install the unit as its first lines say and `systemctl enable --now iroh-relay`. Docker builds iroh's relay 1.6.0 (several minutes), runs it on the server's own network as a user of its own, and keeps the certificate in the `relay-certificates` volume; the unit runs `/usr/local/bin/iroh-relay`, installed with `cargo install`, as the user `iroh-relay`, with its certificate in `/var/lib/iroh-relay`. The logs (`docker compose logs -f relay`, `journalctl -u iroh-relay -f`) show it asking Let's Encrypt for the certificate at the first HTTPS connection, and each device it refuses (`not authorized`).
6. **Check**: `curl -I https://relay.pikibun.com/ping` answers `200` with a valid certificate; `curl http://relay.pikibun.com/generate_204` answers `204`; and a host of a workspace that keeps the default says `Mesh endpoint: … through the relay https://relay.pikibun.com/`. A console given `RELAY_URL=https://relay.pikibun.com` pings it each minute and shows whether it answers on its **Relay** card.
7. **Turn the token on only once the releases carry it**: until most hosts and apps run a release built with the secret, keep `access = "everyone"` in the server's copy of `relay.toml` in place of `access.shared_token = []`, with the limits. With CI deploying it, that is the `RELAY_ACCESS` variable: `everyone` (the default) or `token`, then **Actions → Deploy relay → Run workflow**. A release from before the token, refused, falls back only if it is one that knows how ([above](#a-workspaces-relays)); an older one keeps naming a relay that refuses it, and is reached only directly.
8. **A new token**: set the secret to it and release; while both the releases with the old one and the new are in use, list both in the server's copy (`access.shared_token = ["old", "new"]`, without the environment variable, which replaces the list), and the new one alone once the old ones are gone.
9. **Update**: change `IROH_RELAY_VERSION` in `deploy/relay/Dockerfile` together with CI's (`.github/workflows/ci.yml`) and `apps/runner/src/mesh/relay.ts`, which a test keeps the same, then `docker compose up -d --build` again. A relay of iroh's same major version serves Pikibun's hosts.

- **Every host and app depends on it** whose workspaces keep the default: while it is down, they are reached only where a direct path is found. Keep it up, and watch it.
- **What else keeps it from being abused** is the owner's: limits on new connections for each address in the server's firewall (iroh's relay has none of its own), a cap or an alert on the server's traffic, and iroh's metrics (`enable_metrics`, on an address only the owner reaches) to see who uses it.
- **A private relay that asks the console** is still possible for a relay of one's own: the console answers iroh's `[access.http]` for the workspaces an administrator shares the relay with, given the same `RELAY_ACCESS_TOKEN` as the relay ([the design](design/mesh-relays.md#a-private-relay-that-asks-the-console)).
