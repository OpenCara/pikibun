# Relays

Hosts, apps and browsers talk directly where their networks allow, and through a **relay** otherwise ([the host's endpoint](hosts.md#the-hosts-endpoint)). A relay sees who talks to whom and never what: everything is encrypted between the two ends. By default every host and app uses the public relays, Pikibun's (`relay.pikibun.com`, once it is served) and iroh's, which iroh limits in rate and meant for development.

Run one of your own where your team depends on a relay: members who use Pikibun in a browser (a browser connects only through a relay), phones on mobile networks, or computers behind NATs that never meet directly. What it learns and what it can refuse: [the design](design/mesh-relays.md#what-a-relay-of-ones-own-learns-and-what-it-can-refuse).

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

The project's own relay, listed first among the public relays (`packages/shared/src/mesh-relays.ts`). It is iroh's relay alone, open to everyone, with no host beside it. Nothing deploys it: the server, its DNS record and its certificate are the owner's. `deploy/relay` holds what it runs.

1. **A server with a public IPv4 address** (and IPv6 if it has one), Docker with Compose, and **TCP 80, 443 and UDP 7842 open** to the internet. Not behind a tunnel or a proxy: the relay ends its own TLS and serves QUIC.
2. **DNS**: an `A` record (and `AAAA`) for `relay.pikibun.com` pointing at it, not proxied.
3. **Configure**: copy `deploy/relay` to the server and set `contact` in `relay.toml` to the address Let's Encrypt is to write to.
4. **Start**: `docker compose up -d --build` in that directory. It builds iroh's relay 1.5.0 (several minutes), runs it on the server's own network as a user of its own, and keeps the certificate in the `relay-certificates` volume. `docker compose logs -f relay` shows it asking Let's Encrypt for the certificate at the first HTTPS connection.
5. **Check**: `curl -I https://relay.pikibun.com/ping` answers `200` with a valid certificate; `curl http://relay.pikibun.com/generate_204` answers `204`; and a host started with `pikibun connect --relay https://relay.pikibun.com` says `Mesh endpoint: … through the relay https://relay.pikibun.com/`.
6. **Update**: change `IROH_RELAY_VERSION` in `deploy/relay/Dockerfile` together with CI's (`.github/workflows/ci.yml`) and `apps/runner/src/mesh/relay.ts`, which a test keeps the same, then `docker compose up -d --build` again. A relay of iroh's same major version serves Pikibun's hosts.

To be decided by its owner: limits on rate (iroh's `[limits]`: bytes a second for each client, new connections a second), and who watches its load. Until it is served, hosts and apps pass it over and use iroh's.
