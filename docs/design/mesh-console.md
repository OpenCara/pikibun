# The server as a management console of the mesh

Status: **proposed**, and its first part built: the server joins its operator's identity as a device, keeps the logs
its person's devices keep, checks which hosts answer, and shows the operator their machines and networks
(`apps/server/src/mesh`, `packages/shared/src/mesh-console.ts`, the page at `/console`, with
`tests/mesh-console.test.ts`). [Not built](#not-built) says what the later parts add.

What was asked: make the Pikibun server like Tailscale's admin console and ZeroTier Central, so that the mesh is
managed there.

## What it isn't

Tailscale's coordination server and a ZeroTier network controller are authorities: a node asks them who may join and
whom it may reach, and does what they say. The mesh has no such thing on purpose ([decisions 1, 4 and
13](mesh.md#decisions)): every host decides from its own copy of the signed logs, and works while no server, owner or
admin is up. The console keeps that. It is **a device of its operator's person, like a phone that never sleeps**, and
not an authority:

- It is enrolled by a code from a device its person already has, as any app is ([codes](mesh-hosts.md#codes)), and
  holds a device key of its own (`device.json` in `MESH_DIR`, `0600`).
- It keeps its person's log and the logs of their workspaces, and syncs them with their hosts every five minutes, as
  an app does ([the app's side](mesh-apps.md)). It is that app's side: `MeshClient` of `packages/client`, which the
  server may import for it (`tests/package-boundaries.test.ts`), on files where an app keeps memory or a page's
  storage.
- What it may change, once it changes anything ([below](#not-built)), is what its person may, signed by its key and
  judged by every host under the same rules. Hosts never ask it anything, and nothing stops when it is down but
  `relay.pikibun.com`, which asks it whom to carry and admits no new connection while it doesn't answer
  ([the relay](#the-relay)): peers then reach each other directly, or through other relays.

The two other ways considered: making the server a controller that hosts consult, which is what Tailscale and ZeroTier
do and which reverses the cut-over; and a page of the web app alone, with no key on the server, which can't enrol a
device ([a browser's key](mesh-browser.md#what-a-host-accepts)) and sees nothing while it is closed. The owner chose
this one.

## What it shows

**Proposed**, to the server's administrators (`ADMIN_USER_IDS`), at `/console` and `GET /api/admin/mesh`:

| Tailscale or ZeroTier says | The console shows |
|---|---|
| Machines, and whose each is | Every device of its person and of every member of their workspaces, from those people's logs: its name, kind (host, app or browser), whose it is, and the workspaces it is in through its person |
| Online, last seen | For each host that says where it is reached: whether it answered the console's last ping, when one last did, and the round trip |
| Its addresses, direct or DERP / relayed | Its relay and its own addresses, from its person's log, and how the last ping came: directly or through a relay, and on which network (this computer, LAN, Tailscale, ZeroTier, the internet), as [the app says](mesh-nearby.md) |
| Key expiry | A browser's expiry, which is the one a device has ([decision 10](mesh.md#decisions)) |
| Networks and their members | Each workspace: its name, the console's person's role, its members with their roles and how many devices each has, and the hosts offered to it with whether they were accepted |

- **Hosts only are pinged.** An app and a browser sign no address
  ([who signs where they are reached](mesh-apps.md#where-it-is-reached)), so nothing can dial them; the console lists
  them as such.
- **Every minute**, eight hosts at a time, five seconds each, and at once on **Check now** (`POST /api/admin/mesh/sync`,
  which syncs the logs first). What a ping found is kept in memory: a restarted console knows no last-seen until its
  first round.
- **A ping proves the host, not that it would let anyone in.** It is answered by any endpoint that knows the address
  ([a host's endpoint](security-rationale.md#a-hosts-endpoint-in-the-mesh)): online means reachable.

## Setting it up

```sh
MESH_CONSOLE=on            # off unless set
MESH_DIR=/data/mesh        # its device key, logs and relay.json; the default
MESH_RELAYS=               # where no workspace of its person names relays: unset for the public relays, "none", "iroh", or https:// addresses
MESH_CONSOLE_NAME=         # the name its person's log gives it; "Pikibun console (<APP_ORIGIN's host>)" by default
RELAY_ACCESS_TOKEN=        # the token a relay asks POST /api/mesh/relay/access with; unset: no relay is answered
RELAY_URL=                 # the relay's address, for the console to ping (https://relay.pikibun.com)
WEB_APP=off                # serve the console alone: every page but /console leads to it (on by default)
```

`preview.pikibun.com` is such a server: `Deploy server`'s preview target sets `WEB_APP=off` and `MESH_CONSOLE=on`,
and makes a `RELAY_ACCESS_TOKEN` once. It sends nobody to `pikibun.com`: signing in with GitHub comes back to the
preview's own origin, whose every page leads to `/console`, and its deploy check looks for the console, not the web
app.

Then an administrator signs in at `/console`, and pastes a code that one of their devices shows
(`pikibun mesh enrol`, or **Settings › Profile › Enrol a device** in the app); `POST /api/admin/mesh/enrol` takes it.
The console is a device of that person from then on, whichever administrator looks: **every administrator of the
server sees what its person sees**, which is the price of a shared console (see [what it costs](#what-it-costs)).

The server needs iroh's Node.js binding for this, which the image ships beside the bundle. A server that can't load it
starts without the console and says why, since signing in and the web app don't need it.

## What it costs

- **The server holds a device key of its person.** Whoever takes the server takes a device: they read every log the
  person reads, and once the console changes anything they can sign what the person may. Their other devices remove
  it, since it was enrolled after them ([a person's log](mesh-log.md#a-persons-log)), and a removal reaches each host
  as it syncs ([decision 4](mesh.md#decisions)).
- **For the same reason it removes only devices enrolled after it.** An older laptop is removed from the laptop's
  peers, or with the recovery code.
- **Its administrators share one view.** The server's accounts and the mesh's people are not linked: an account isn't
  a person ([claims](mesh-claims.md)). Linking an administrator to the person they are is for later.
- **It reaches through relays like any device.** A host it can only reach by a relay shows a relay's round trip.

## The relay

**Built**: the console answers a private relay's access requests, for the workspaces an administrator shares it with
([how](mesh-relays.md#a-private-relay-that-asks-the-console); `relay.pikibun.com` was one, and is now public and asks
nothing): the nearest thing to ZeroTier's authorising of a member, at
the transport and not as an authority. The page's **Relay** card shows whether the relay answers its ping, which
workspaces are shared with **Share the relay** and **Stop sharing**, **Open for 15 minutes** for a device the logs
don't name yet, how many devices are admitted, when the relay last asked, and the devices it refused lately
(`POST /api/admin/mesh/relay/share`, `POST /api/admin/mesh/relay/open`, each audited). Hosts never ask the console
anything; the relay does, and only about whether it carries a device.

## Not built

In the order proposed:

1. **Changes from the console**, each an operation its person signs: invite and enrol codes, a member's role, removing
   a member or a device enrolled after the console, answering an offer, renaming a workspace. **Built** since:
   invitations, roles and removing a member, turning a device off in a workspace or deleting it from it, and
   answering requests to join (`POST /api/admin/mesh/act`, [Workspaces as networks](mesh-networks.md)). Enrol codes,
   offers and renaming are still to come.
2. **Rules of who reaches which host** (Tailscale's ACLs), as a setting of a workspace's log that hosts enforce, not
   the console.
3. **An administrator linked to their own person**, so that each sees and signs as themselves.

[Workspaces as networks](mesh-networks.md) put the console on any peer, in the app's page for each workspace, as
its own person, which settles 3 there, and added turning a peer of a workspace off or deleting it, and answering
requests to join one by its link. This console keeps those controls for its administrators.

IP addresses for hosts, subnet routes and exit nodes are what Tailscale and ZeroTier are for and Pikibun's mesh isn't:
it carries requests between Pikibun's own devices, not a network card's packets.

## What was checked

`tests/mesh-console.test.ts`, on one computer with no relay: a console that is nobody's until a host's code enrols
it, its person's and a member's devices listed with their workspaces, a host's ping online and then offline once the
host stopped, its key and person kept across a restart, its removal by a device of its person, the routes refused to
anyone but an administrator, and its settings. By hand, in Chromium: the bundled server (`pnpm build:server`) with
four hosts on one computer in two workspaces, one of them stopped, signed in with a password, the machines and
networks shown, and a wrong code refused on the enrol screen. The Docker image: CI's `image` job starts it a second
time with `MESH_CONSOLE=on` and fails unless iroh's binding loads, `/api/health` says the console is up, and its
device key is in the data volume; `tests/mesh-console.test.ts` checks that the image's build has every file of the
host's code the server bundles. Not checked: two computers, a relay, and enrolling the image's console by a code.
