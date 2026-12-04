# Workspaces as networks, managed from a console on any peer

Status: **proposed**, nothing of it built. It extends [the console](mesh-console.md), and changes none of
[the rules](mesh-log.md).

What was asked:

1. The console manages many mesh networks in one place.
2. The console deactivates or deletes peers from its page.
3. The console runs on any peer whose person has admin permission, not only on the Pikibun server.
4. Each workspace is one mesh network, with a unique ID, and its admins manage that network. A device may join a
   network by its ID.

## A network is a workspace

There is one iroh network for every peer ([decision 8](mesh.md#decisions)), and nothing in it is a network of its
own. What a team has is a workspace, and a workspace already has what a network needs:

| A network needs | A workspace has |
|---|---|
| A unique ID | Its log's ID: the hash of its founding operation, 43 characters, which `pikibun mesh create` prints |
| Its members | The people its log gives a role, and through each person's log, their devices: the network's peers |
| Its administrators | Its owners and admins, ranked as [who may change whom](mesh-log.md#who-may-change-whom) says |
| Who carries its traffic | The relays its hosts sign, and `relay.pikibun.com` where the console shares it with the workspace ([the relay](mesh-relays.md#relaypikibuncom)) |

So a **network** is the name the console and the app give a workspace when they manage its peers, and its **network
ID** is the workspace's log ID. No second ID is made: a second one would need a place that keeps the two together,
and every member's host already keeps the log.

- **The ID changes when the first owner hands the workspace over** ([why](mesh-log.md#handing-a-workspace-over)).
  The console shows the current one; a link that carries an older ID leads to the workspace it became, as an
  address does already ([the app](mesh-app-screens.md#workspaces-and-people)).
- **The ID is not a secret.** Every member's devices keep it, and it is in addresses. So it names a network and
  admits nobody by itself: joining by it is a request that an owner or admin answers ([below](#joining-by-a-networks-id)).

## A console on any peer

Today the console is the Pikibun server, enrolled as one device of one person, and every administrator of the server
sees and signs as that person ([what it costs](mesh-console.md#what-it-costs)). Proposed: the console is a part of
every peer, which acts as the peer's own person, with the peer's own key.

- **On a host**: `pikibun console` serves the console's page on `127.0.0.1`, at a port it prints with a one-time
  token in the address, as a notebook server does. It needs no enrolment: the host is already a device of its
  person. `--port` chooses the port; nothing else listens beyond the computer.
- **In the app**: a **Console** screen, from the same code (`packages/shared/src/mesh-console.ts` and `MeshClient`),
  on the app's own device key.
- **On the server**: as it is, a device of the person who enrolled it. It becomes one console among others.
- **Many networks in one place**: a console lists every workspace its person is in, each as a network, with its
  peers, which hosts answer, and how ([what it shows](mesh-console.md#what-it-shows)). Someone who manages several
  teams sees each team's network on one page.
- **Admin permission is the person's role, per network.** A console shows a network's controls where its person is
  an owner or an admin there, and shows the network read-only where they are anything else. The controls only sign
  operations: every host judges them under the same rules whichever console signed them, so a console decides
  nothing and needs no permission of its own. From a browser, an owner acts as an admin
  ([a browser's key](mesh-log.md#a-browsers-key-proposed)).
- **Each administrator signs as themselves.** That is [Not built 3](mesh-console.md#not-built) of the console, which
  this settles: the change is the person's, not the server's.

## Deactivating and deleting a peer

A peer is a device. A workspace admits people, and a person's log says which devices are theirs. Only the person's
own devices remove one of them from that log ([a person's log](mesh-log.md#a-persons-log)), and that stays so: a
workspace's admin can't take a device away from someone's identity. What an admin can do is take it out of their
network.

- **Deactivate**: the network's hosts stop answering the device for that workspace. They refuse its session
  requests there, give it the workspace's log no further than they had, and leave its operations in the workspace's
  log out of what they keep from then on. `relay.pikibun.com`, where it is shared with the workspace, stops
  carrying the device for it. The device keeps its person's other networks. **Activate** undoes it.
- **Delete**: the same, and the console lists the device as removed, below the network's peers rather than among
  them, with no **Activate**: **Allow again** undoes it explicitly. A device that comes back after being lost makes a
  new key, as [any removed device should](mesh-log.md#what-it-doesnt-protect-against), so a deleted key isn't asked
  for again.
- **A stolen device** is removed by its person, from one of their older devices, which drops what it signed that the
  removal hadn't seen ([devices in a workspace](mesh-log.md#devices-in-a-workspace)). The console says so beside
  **Delete**, and links to the person's devices where the console's person is that person.

### How it is kept

As [settings](mesh-log.md#settings) of the workspace's log, which owners and admins set already and the rules don't
read: `peers.<device key>` with `{ "state": "inactive" }` or `{ "state": "deleted" }`, and `null` to undo. So every
host of the workspace learns it as it syncs ([decision 4](mesh.md#decisions)), and no rules version changes: a log's
version can't, and a new kind of operation would need every workspace [handed to a successor](mesh-log.md#handing-a-workspace-over).

- **Rank, checked by the hosts.** A host honours an entry only where its author outranks the device's person, as a
  change to that person would need: an admin's for a collaborator's, member's or viewer's device, an owner's for an
  admin's or a junior owner's, and nobody's for the founder's. Anyone may deactivate their own devices. That needs
  the author of the value that stands, which the rules already know (it is how they choose between two values) and
  the state doesn't yet return.
- **What is stored is a key, not a person.** A member with an inactive phone still acts from their laptop. To take a
  person out, an admin removes the member, as today.
- **It takes effect as the log reaches each host**, like a removal, and the console says how many hosts it reached.

## Joining by a network's ID

A device asks to join a network by its ID, and an owner or admin answers. A code (`pikibun mesh invite`) still admits
someone at once.

- **A link to ask with**: `mesh-network1.` followed by the network's ID and the addresses of the hosts that take
  requests for it (its owners' and admins' hosts, where `join.requests` is on). The ID alone can't be dialled: no
  peer publishes itself to a lookup service ([a host's endpoint](security-rationale.md)), so the link carries where to
  ask. The console shows it, and the network's ID beside it.
- **Off unless an owner or admin turns it on**: the workspace's setting `join.requests` (`on`, or absent for off).
  Where it is off, the host answers a request as it answers a stranger.
- **A request is kept off the log.** Strangers' operations never enter a log ([what a host keeps](mesh-hosts.md#what-a-host-keeps)),
  so the host that is asked keeps the request beside it: the asking person, the device that asked, the name their log
  gives, and their log, fetched from the asking device while it is connected. At most one per person, 64 per
  network, for seven days.
- **Answered from a console**: a console asks the hosts it reaches for a network's requests (`join-requests`,
  answered to its owners' and admins' devices only), lists them, and **Admit as** signs the person's role, which is
  the operation an invite's code leads to today. **Refuse** deletes the request.
- **The asking device learns it** when it next syncs with any host of the network, and at once where it is still
  connected; `pikibun mesh join <link>` waits for an answer until stopped.

Joining by ID is for people. A device of someone who is already a member is in the network through its person's log,
as now; enrolling a device stays a code from one of the person's own devices, since a request to become someone's
device that their own devices didn't approve would hand over the identity.

## What it doesn't protect against

- **A deactivated device still holds what it was given**: the log up to then, and whatever a session showed it.
- **Until a host has the setting, it answers the device**, as it answers a removed member ([decision 4](mesh.md#decisions)).
- **A console holds its person's key**, wherever it runs: a console on a host is as safe as the host, and its page's
  token is the one thing between another user of the computer and that person's signature. The server's console
  keeps [the costs it has](mesh-console.md#what-it-costs).
- **A network's link tells whoever has it where its admins' hosts are reached**, as a member's view of the log does.
  Requests are limited, not prevented: a flood fills the 64 places, which an admin then clears.

## Open questions

- **Device approval**, as Tailscale has it: a setting by which a member's new device joins a network only once an
  admin activates it. It fits `peers.<key>` (a state `pending` that hosts treat as inactive), and changes what
  members can do, so it is the owner's to decide.
- **Whether delete should be different from deactivate at all**, or one state with a reason.
- **The order to build in**: the console on a host and in the app first, with the controls the console lacks
  ([Not built 1](mesh-console.md#not-built)); then deactivating and deleting; then joining by ID.
