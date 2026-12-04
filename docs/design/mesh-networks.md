# Workspaces as networks, managed from a console on any peer

Status: **built**, as the owner confirmed it, on the branch of [the cut-over](mesh.md#the-cut-over)
(`packages/shared/src/mesh-peers.ts`, `mesh-console-core.ts`, `mesh-console-page.ts`, the join requests in
`mesh-logs.ts` and `mesh.ts`, `apps/runner/src/console-cli.ts`, the `console` command in `apps/runner/src/mesh/control.ts`,
the network's routes in `packages/client/src/mesh-api.ts` and the **Network** section of a workspace's page in the app,
with `tests/mesh-networks.test.ts`). It extends [the console](mesh-console.md), and changes none of
[the rules](mesh-log.md). [Not built](#not-built) says what is left.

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
  The console shows the current one; a request that names an older ID is answered for the workspace it became.
- **The ID is not a secret.** Every member's devices keep it, and it is in addresses. So it names a network and
  admits nobody by itself: joining by it is a request that an owner or admin answers ([below](#joining-by-a-networks-link)).

## A console on any peer

The console is a part of every peer, which acts as the peer's own person, with the peer's own key
(`ConsoleCore` in `packages/shared/src/mesh-console-core.ts`, over a device's `MeshLogs`).

- **On a host**: `pikibun console` serves the console's page on `127.0.0.1`, at a port it prints (or `--port`), with
  a token made for the run in the address's fragment (`#token=`), which the page keeps for the tab and sends as a
  bearer token. It answers only a `Host` of `127.0.0.1` or `localhost` at its port, so a name that merely points at the
  computer is refused, and a write only from no origin or its own. It runs beside the host: each call is a `console`
  command of [the command line's channel](mesh-hosts.md#the-command-line-and-a-running-host), so the host's own
  endpoint pings, signs and tells, and its pings are kept in the host process. Where no host runs, it says so and
  stops: two endpoints with one key would contend.
- **In the app**: a workspace's page has a **Network** section under **Overview**, beside **Members**: its ID, its
  members' devices with their states, and for owners and admins the device actions and the requests to join
  (`/api/workspaces/:workspace/network…`, from the same core). A separate screen listing every network was proposed
  and not built: the app lists the workspaces already.
- **On the server**: as it was, a device of the person who enrolled it, and one console among others
  (`POST /api/admin/mesh/act`, audited as `mesh.console.<action>`).
- **Many networks in one place**: a console lists every workspace its person is in, each as a network, with its
  members, their devices, which hosts answer and how ([what it shows](mesh-console.md#what-it-shows)).
- **Admin permission is the person's role, per network.** A console shows a network's controls where its person is
  an owner or an admin there (`manages`), and each device's where its person may change that device
  (`changeable`), and shows the rest read-only. The controls only sign operations: every host judges them under the
  same rules, so a console decides nothing and needs no permission of its own. From a browser, an owner acts as an
  admin ([a browser's key](mesh-log.md#a-browsers-key-proposed)).
- **Each administrator signs as themselves**, which settles [Not built 3](mesh-console.md#not-built) of the console
  wherever it runs on the administrator's own device.
- **What a console does**: invite (a code, as `pikibun mesh invite`), change a member's role or remove them, turn a
  device off, delete it or turn it on, take requests to join or stop, show the network's link, list who waits, admit
  and refuse. The command line has the same: `pikibun mesh peers`, `peer`, `requests`, `link`, `admit` and `refuse`.

## Turning a device off, and deleting it

A peer is a device. A workspace admits people, and a person's log says which devices are theirs. Only the person's
own devices remove one of them from that log ([a person's log](mesh-log.md#a-persons-log)), and that stays so: a
workspace's admin can't take a device away from someone's identity. What an admin can do is take it out of their
network.

- **Turn off** (`inactive`): the workspace's hosts stop answering the device for it. They refuse its session
  requests there (`off`, beside `device` and `expired` among a decision's refusals), its lent calls, its credentials'
  uses through them and the files of its offers; they give it nothing more of the workspace's log and fetch nothing
  from it when it says that log changed; and a relay a host runs, or the console's, stops admitting it for that
  workspace. The device keeps its person's other networks, and what it was given before. **Turn on** undoes it.
- **Delete** (`deleted`): the same today, kept as its own state so that the console can list the device as removed
  and the app can offer **Allow again** rather than **Turn on**. A device that comes back after being lost makes a
  new key, as [any removed device should](mesh-log.md#what-it-doesnt-protect-against).
- **What it signs still counts.** Its operations in the workspace's log are its person's, and the rules don't read
  the state: hosts that dropped them would compute different states from the same log. Since its hosts no longer
  fetch from it, what it signs reaches them only through another member's device that took it.
- **A stolen device** is removed by its person, from one of their older devices, which drops what it signed that the
  removal hadn't seen ([devices in a workspace](mesh-log.md#devices-in-a-workspace)).

### How it is kept

As [settings](mesh-log.md#settings) of the workspace's log, which owners and admins set already and the rules don't
read: `peers.<the device key's 64 hex digits>` with `{ "state": "inactive" }` or `{ "state": "deleted" }`, and `null`
to undo. Every host of the workspace learns it as it syncs ([decision 4](mesh.md#decisions)), and no rules version
changes: a log's version can't, and a new kind of operation would need every workspace
[handed to a successor](mesh-log.md#handing-a-workspace-over).

- **Rank, checked by the hosts.** A host honours an entry only where its author outranks the device's person, as a
  change to that person would need: an admin's for a collaborator's, member's or viewer's device, an owner's for an
  admin's or a later owner's, and nobody's for the first owner's; and anyone's for their own devices, which only
  owners and admins set, as settings are theirs. The workspace's state names the person, and whether a browser
  signed it, of the value that stands under each `peers.` key (`settingAuthors`), which the rules already knew to
  choose between two values. A value the founding operation carried counts as its founder's. An entry whose author
  is later lowered below the device's person stops being honoured; the console shows it as set and ignored.
- **What is stored is a key, not a person.** A member with a phone turned off still acts from their laptop. To take
  a person out, an admin removes the member, as before.
- **It takes effect as the log reaches each host**, like a removal, and the console says how many hosts it reached.

## Joining by a network's link

A device asks to join a network, and an owner or admin answers. A code (`pikibun mesh invite`) still admits someone
at once.

- **A link to ask with**: `mesh-network1.` followed by the network's ID and the addresses of up to four hosts of its
  owners and admins (the asking host's own first, where it is one). The ID alone can't be dialled: no peer publishes
  itself to a lookup service ([a host's endpoint](security-rationale.md)), so the link carries where to ask.
  `pikibun mesh link`, the console's **Link** and the app's show it.
- **Off unless an owner or admin turns it on**: the workspace's setting `join.requests` (`"on"`, or absent for off).
  A host takes requests only where its own person is an owner or admin and the setting is on, and answers otherwise
  as it answers a stranger (`403`).
- **Asking** (`join-ask`, with the network's ID, the asking person and the asking device's address): the asked host
  fetches the person's log from the asking device, checks that the device is one of theirs, and keeps the request
  beside its logs (`join-requests/<workspace>.json`): the person, the device, the name their log gives, and when.
  At most one a person and 64 a network, for seven days. It answers `waiting`, or `admitted` with the role once the
  log gives them one, or `refused` once, after which they may ask again. Asking again is how the answer is learned:
  `pikibun mesh join LINK` asks every five seconds until it is answered or the command's wait runs out.
- **Answered from a console**: a console asks the hosts of its network's owners and admins for who waits
  (`join-asks`, answered to the devices of the workspace's owners and admins only), and merges what they keep.
  **Admit** fetches the person's log from a host that keeps the request and signs their role, the operation an
  invitation leads to; the rules decide who may give which role. **Refuse** (`join-refuse`) marks the request on the
  hosts that keep it.
- **Who asks**: a host (`pikibun mesh join LINK`) or an app (**Join by a code**, which takes the link too, and
  `POST /api/workspaces/ask`).

Joining by a link is for people. A device of someone who is already a member is in the network through its person's
log, as before; enrolling a device stays a code from one of the person's own devices, since a request to become
someone's device that their own devices didn't approve would hand over the identity.

## What it doesn't protect against

- **A device that is off still holds what it was given**: the log up to then, and whatever a session showed it.
- **Until a host has the setting, it answers the device**, as it answers a removed member ([decision 4](mesh.md#decisions)).
- **A console holds its person's key**, wherever it runs: a console on a host is as safe as the host, and its
  address's token is the one thing between another user of the computer and that person's signature. The server's
  console keeps [the costs it has](mesh-console.md#what-it-costs).
- **A network's link tells whoever has it where its owners' and admins' hosts are reached**, as a member's view of
  the log does. Requests are limited, not prevented: a flood fills the 64 places, which expire after seven days or
  are refused.
- **A host that takes requests fetches the asking person's log**, and keeps it, as it keeps any person's log it was
  given.

## Not built

- **Device approval**, as Tailscale has it: a setting by which a member's new device joins a network only once an
  admin turns it on. It fits `peers.<key>` (a state `pending` that hosts treat as off), and changes what members can
  do, so it is the owner's to decide.
- **Telling the asking device at once** that it was let in: it learns when it asks again.
- **The rest of the console's changes**: answering an offer and renaming a workspace from its page
  ([Not built 1](mesh-console.md#not-built)).

## What was checked

`tests/mesh-networks.test.ts`, on one computer with no relay: who outranks whom for a device; an admin turning a
member's host off, which the owner's host then gives nothing more of the workspace while it gives the others the
rename, a setting that names a device above its author kept and ignored, and the host given the log again once on;
asking by the link while requests are off and on, waiting, a refusal said once, an admin on another host listing and
admitting, the asker then keeping the log, and a stranger told nothing; a host's console listing its networks and
changing them through the running host, a member's console read-only; the server's console turning a device off,
which its relay then refuses; the app's routes, on an app enrolled into the owner's person, answering a host's and an
app's requests; the command line's `peers`, `peer`, `requests`, `link`, `admit` and a `join` by link that waits for
the answer; and `pikibun console`'s page, token, `Host` and origin checks. `apps/nsh/tests/settings.test.tsx` shows the
**Network** section and sends its requests. By hand, in Chromium: a host's console with two workspaces, a member's
host turned off, the link shown and a request admitted from the page. Not checked: two computers and a relay.
