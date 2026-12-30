# Workspaces as networks, managed in the app

Status: **built**, as the owner confirmed it, on the branch of [the cut-over](mesh.md#the-cut-over)
(`packages/shared/src/mesh-peers.ts`, `mesh-holders.ts`, `mesh-console-core.ts`, `mesh-console-page.ts`, the join requests in
`mesh-logs.ts` and `mesh.ts`, the `console` command in `apps/runner/src/mesh/control.ts`, the network's routes in
`packages/client/src/mesh-api.ts` and the **Network** section of a workspace's page in the app, with
`tests/mesh-networks.test.ts` and `tests/device-holders.test.ts`). It extends [the console](mesh-console.md), and changes none of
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
| Who carries its traffic | The relays its hosts sign, which are `relay.pikibun.com` until its owners and admins choose others ([the relay](mesh-relays.md#relaypikibuncom)) |

So a **network** is the name the console and the app give a workspace when they manage its peers, and its **network
ID** is the workspace's log ID. No second ID is made: a second one would need a place that keeps the two together,
and every member's host already keeps the log.

- **The ID changes when the first owner hands the workspace over** ([why](mesh-log.md#handing-a-workspace-over)).
  The console shows the current one, and a request to join by an older link is refused with the ID it became.
- **The ID is not a secret.** Every member's devices keep it, and it is in addresses. So it names a network and
  admits nobody by itself: joining by it is a request that an owner or admin answers ([below](#joining-by-a-networks-link)).

## Managed in the app, on each workspace's page

The app is a device of its person, with its own key, so it is the console on any peer: each workspace's page
manages that network, as its own person (`ConsoleCore` in `packages/shared/src/mesh-console-core.ts`, over the
device's `MeshLogs`, behind `/api/workspaces/:workspace/network…`).

- **Network → Network**: the network's ID; its members' devices, each with its state, and for a host whether it
  answers and how it is reached (its network, direct or through a relay, from what the workspace's hosts report as
  **Machines** does); and for owners and admins each device's actions and the requests to join.
  **Overview → Members** invites, changes roles and removes members, as before. Every host of every member, and how
  each is reached, is under **Machines**, so no other screen lists the networks together.
- **On a host without the app**, the command line: `pikibun mesh peers`, `peer`, `requests`, `link`, `admit` and
  `refuse`, each a `console` command of [the command line's channel](mesh-hosts.md#the-command-line-and-a-running-host)
  where the host runs, so that its own endpoint signs and tells.
- **On the server**: its console keeps managing workspaces for its administrators, as a device of the person who
  enrolled it (`POST /api/admin/mesh/act`, audited as `mesh.console.<action>`), beside the relay it shares. It lists
  every workspace its person is in, each as a network, with which hosts answer and how
  ([what it shows](mesh-console.md#what-it-shows)).
- **`pikibun console`**, a page a host served on `127.0.0.1` with a token, was built and then removed: the app does
  what it did, and the command line covers a host without the app. `pikibun console` now says where its work went.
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
  workspace. It isn't answered when it asks to join the workspace, nor told who asked (as an owner's or admin's
  device), nor given what a host set aside for it from one of the workspace's sessions (a parcel), nor shown the
  workspace's sessions in its person's notification feed or pushed them. And the workspace's hosts send it nothing
  of the workspace either: no lent calls, no Git traffic through it, no skill bundles asked of it, no copy of the
  workspace's database, and no notification of the workspace's sessions (findings 133 and 137 of #654). That holds
  whether it asks for its own person or as a host another member lets act for them: the workspace's database, its
  memory and schedules included, answers neither (#706). The device keeps its person's other networks, and what it
  was given before. **Turn on** undoes it.
- **One gate, and a test that walks every request.** A host's handlers that answer a peer about a workspace get the
  workspace's state through one function (`#reached` in `apps/runner/src/mesh/sessions.ts`), which takes the asking
  device and the person it asks for, and refuses with `PEER_OFF` where the device is turned off there. Whose device
  it is comes from one place too (`deviceOff` in `packages/shared/src/mesh-logs.ts`): the person asked for where
  their log lists it, and otherwise its holder (below, where more than one member's log lists it), or any member
  whose log lists it and has it turned off where it has none, so a host acting for a member who trusts it is judged
  as its own person's device, and a member who lists another's host and writes it off as their own turns nothing
  off. Requests to join, and who asked, use the same
  (`join-ask`, `join-asks`, `join-refuse`). `tests/mesh-networks.test.ts` asks a host every type of `MeshRequest`
  from a device turned off, for its own person and for another member who lets it act for them, and expects
  `PEER_OFF` or an exception it lists with its reason: requests the endpoint answers itself, the log's own requests
  (which answer a turned-off device as one that reads nothing of the log), requests that name a person's log or a
  secret rather than a workspace, and those a device asks for its own person only, which refuse another's before
  any workspace is read. A request type added later fails that test until someone decides which it is.
- **The apps leave it out too** (finding 133 of #654, the apps' half, #748): `MeshClient.hosts()` skips a host that
  is turned off or deleted in the workspace, its own person's included, and lists a host only under its holder
  ([one resolver](#how-it-is-kept)), and everything an app asks
  of a workspace's hosts goes through it: the sessions listed, the models of the new-session host picker, and the
  requests that start or message a session there. The apps list none of its sessions in that workspace and send it none
  of that workspace's requests; in the workspaces where it is on, nothing changes. The **Network** section reads the
  device from the workspace's state, not from `hosts()`, so the row stays to **Turn on** or **Allow again**.
- **Delete** (`deleted`): the same today, kept as its own state so that the console can list the device as removed
  and the app can offer **Allow again** rather than **Turn on**. A device that comes back after being lost makes a
  new key, as [any removed device should](mesh-log.md#what-it-doesnt-protect-against).
- **What it signs still counts.** Its operations in the workspace's log are its person's, and the rules don't read
  the state: hosts that dropped them would compute different states from the same log. Its hosts no longer fetch
  from it when it tells them, so what it signs reaches them as they sync with it on their own. A person who turns
  their own device off turns it on again from another device, or waits for that sync.
- **A stolen device** is removed by its person, from one of their older devices, which drops what it signed that the
  removal hadn't seen ([devices in a workspace](mesh-log.md#devices-in-a-workspace)).

### How it is kept

As [settings](mesh-log.md#settings) of the workspace's log, which owners and admins set already and the rules don't
read: `peers.<the device key's 64 hex digits>` with `{ "state": "inactive" }` or `{ "state": "deleted" }`, and `null`
to undo. Every host of the workspace learns it as it syncs ([decision 4](mesh.md#decisions)), and no rules version
changes: a log's version can't, and a new kind of operation would need every workspace
[handed to a successor](mesh-log.md#handing-a-workspace-over).

- **Rank, checked by the hosts.** The rules accept any owner's or admin's value for a `peers.` key, so a host
  decides from every value written to it, not only the last. The workspace's state lists them, in the order the
  rules apply them, each with its author and whether a browser signed it (`peerWrites`); a value the founding
  operation carried comes first, as its founder's. A host walks them with the device's person in hand and skips any
  whose author doesn't outrank that person, as a change to them would need: an admin over a collaborator's,
  member's or viewer's device, an owner over an admin's or a later owner's, and nobody over the first owner's. A
  device's own person counts too, but only over a state they set themselves or none: they turn their device off,
  and on again, but never on over someone above them. So an honoured state stands until someone entitled writes
  over it, whatever an admin who doesn't outrank the person writes after; the console shows such a write as set
  and ignored. An author later lowered below the device's person stops counting.
- **What is stored is a key, not a person.** A member with a phone turned off still acts from their laptop. To take
  a person out, an admin removes the member, as before.
- **A key two members list is the one's where it has signed.** Enrolling a device is an operation of its person's
  log alone, which the device doesn't sign, so anyone can list someone else's key among their devices. But only the
  key itself signs an operation in a log: a host its `address`es, a founding device the founding, any device what
  it enrols, removes or sets. A person's state marks each of its devices that has signed an operation there that
  counts (`signed`). Where more than one member's log lists a key, a device's person is the one member in whose log
  the key has signed (`deviceHolder`, `packages/shared/src/user-log.ts`); a key that has signed in none of them, or
  in more than one (a device that really moved between people and wasn't removed), is nobody's. For a key that is
  nobody's, turning it off or on is refused (`409`) with the members who list it, by name and person ID, and which
  of them it has signed for, so an owner or admin knows whom to remove rather than guess; and a host takes it for no
  member's host where it asks whose host is asking (lent accounts and servers, messages between sessions, the
  workspace's database). Taking the first listing, before #700, let a member who listed an owner's key be taken for
  its person; taking every listed key as nobody's, from #700 to #707, let any member, a viewer too, cut another's
  host out of the workspace with one `enrol` in their own log. In a person's log of
  [rules 2](mesh-log.md#rules-2-of-a-persons-log) a listed key is a device only once it has signed there (#716), so
  such a log lists under `devices` only keys that agreed to be in it, and the tie arises only between rules-1 logs,
  or a rules-1 log and the key's own.
- **What a key signed in one log can't be carried into another.** An operation names its log (`log`), which its
  signature covers and its ID hashes, and a log's graph takes no operation that names another
  (`buildLogGraph`); a founding operation is its own log. So a host's `address` in its person's log shows nothing
  in a log that only lists it. Operations are signed under `pikibun log v1`, which no other signature of a device
  key shares (`pikibun connection v1` proves a connection).
- **One resolver, over current members.** Which members list a key, whose it is and whether it is off is answered
  in one place (`workspaceKey` and `workspaceKeys` in `packages/shared/src/mesh-holders.ts`), from the workspace's
  state and its members' logs: turning a device off or on (`setPeer`, `deviceOwner`), `deviceOff`, which devices
  read the log and which a host stops pulling from (`#readersOf`), the console's network, a host taking a key for a
  member's host (`#hostOf`, `apps/runner/src/mesh/sessions.ts`) and the hosts it sends to or lists for a member, an
  app's hosts of a workspace (`MeshClient.hosts()`),
  the network's link, the devices a host vouches for to a relay (`apps/runner/src/mesh/relay-vouch.ts`) and those
  the server's console lets through its relay. Only members with a role count: a removed member keeps a grant to
  the log up to their removal, and hosts keep their log, but their listings name nobody's device, so removing the
  member who listed someone else's key releases it, as the refusal for a key two members list says. A key is off
  as its holder's device, and only where it has none (no member lists it once, and it signed in none or several of
  their logs) by any member who lists it; a key no current member lists at all is judged, for reading the log up to
  a grant, by its removed lister's own state, so a device turned off before its person was removed stays off
  (#723). Before, three of these walked different people (roles and grants, or roles only) and the others judged
  each listing by itself, so the console, `#hostOf` and `setPeer` could disagree, and an admin's own write on an
  owner's host stopped every host pulling what that host announced.
- **The network says who lists a key.** The console's networks give each row of a key that more than one member
  lists the members who list it, which of them it has signed for, and whose it is taken as (`shared`, `holder`).
  Only its holder's row can be turned off or on, and only its holder's host is listed as a host. The app's
  **Network** section and the server's console show it beside the device.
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
  At most one a person and 64 a network, for seven days.
- **Counted before anything is fetched.** A stranger's log costs the asked host a fetch and a place in its store, so
  where it doesn't already list the device, the host first checks that the network has room for another request
  and, for a person whose log it doesn't keep yet, that it fetched fewer than 16 such logs for that network in the
  last ten minutes, and answers `429` otherwise. It fetches only a person's log (not a workspace's), of at most 1,024 operations. It forgets a log it
  fetched for a request (one it didn't keep before) as soon as the request fails, and once the request is refused
  or expires, unless the person is in one of its workspaces or waits to join another. A refusal is still said
  once: the next ask fetches the log again to check the device, says `refused` and forgets it. The count of fetches
  is per network and in memory, so a flood of strangers can hold a network's requests off for ten minutes at a
  time, not fill the host.
- **The name is the asker's own.** It is the `name` setting of their log, which they chose, so the app, the console
  and `pikibun mesh requests` show it as a name they chose, not verified, beside the start of their ID (and, on the
  command line and in the app, the key of the device they asked from). An owner or admin goes by the ID. It answers `waiting`, or `admitted` with the role once the
  log gives them one, or `refused` once, after which they may ask again. Asking again is how the answer is learned:
  `pikibun mesh join LINK` asks every five seconds until it is answered or the command's wait runs out.
- **The asker asks every host the link names**, so that each of its owners' and admins' hosts keeps the request,
  and an answer from one doesn't hide another's. It takes `admitted` only for the link's own workspace, and only
  once that log, fetched from the host that said so, gives the asker a role; anything else it forgets and asks the
  next host. Otherwise it answers `waiting` where any host still has the request, and `refused` only where none
  does.
- **A link names one log.** Where its workspace was handed over, a host answers `409` with the log it continues as
  rather than take the request for it, as soon as it has the first owner's hand-over, whether or not it has the new
  log yet: an asker isn't a member of the old log, so it couldn't check that the new one is its successor, and a
  host could otherwise found a log that names the link's as its predecessor and let the asker into that. The asker
  takes such an answer over any host's `waiting`, since a host that hasn't heard of the hand-over yet still takes
  requests for the old log. Its owners and admins give out the new link.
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
- **A host that takes requests fetches the asking person's log**, and keeps it while the request waits; only after
  counting the request and its fetches, and it forgets the log once the request fails, is refused or expires. A
  flood of strangers can use up a network's 16 fetches in ten minutes, and so hold off real requests for that long.
- **A member who lists another's device key that has signed nothing in its person's log makes it nobody's** in the
  workspace until one of the listings is gone: a device can't be turned off or on, nor act as a member's host there,
  while two logs claim it and it has signed in neither. A host signs its founding or its address soon after it is
  enrolled, so this is mostly an app, a browser, or a host with no address yet. The refusal names both members and
  where the key has signed, so the owner or admin removes the right one, and removing that member releases the key
  at once, since a removed member's listing counts for nothing. [Rules 2](mesh-log.md#rules-2-of-a-persons-log) of
  a person's log close it: the enrolled device countersigns its listing (#716). That covers people founded with rules
  2, which is a later release's step, and people who move to rules 2 by
  [handing their log over](mesh-log.md#handing-a-persons-log-over) (#757), once the hand-over is offered (its part
  3: hosts follow a person's successor since part 2).

## Not built

- **Device approval**, as Tailscale has it: a setting by which a member's new device joins a network only once an
  admin turns it on. It fits `peers.<key>` (a state `pending` that hosts treat as off), and changes what members can
  do, so it is the owner's to decide.
- **Telling the asking device at once** that it was let in: it learns when it asks again.
- **The rest of the console's changes**: answering an offer and renaming a workspace from its page
  ([Not built 1](mesh-console.md#not-built)).

## What was checked

`tests/user-log.test.ts`: a log marks the devices that signed in it, an operation a key signed in its own log
counts in no other one it is given to, and naming another log breaks its signature.
`tests/device-holders.test.ts` runs the same keys through every place that asks whose a key is and whether it is
off (the resolver, `deviceOwner`, `deviceListings`, `deviceOff`, the readers of the log, `#hostOf`'s function and
the relay's vouching): one member's, a tie unsigned and signed, a removed member's listing that no longer counts,
a key only a removed member lists, a holder's key off, an admin's own write on the owner's host turning nothing
off, and a tie off by a lister's write; and a device only removed members list still kept from the log where it
was turned off.
`tests/mesh-networks.test.ts`, on one computer with no relay: who outranks whom for a device; an admin turning a
member's host off, which the owner's host then gives nothing more of the workspace while it gives the others the
rename, a setting that names a device above its author kept and ignored, an admin's later value that doesn't undo
what the first owner did to their own device, and the host given the log again once on; asking by the link while
requests are off and on, waiting on every host it names, a refusal said once, an admin on another host listing and
admitting, the asker then keeping the log, a stranger told nothing, a full network refusing a request without
fetching the asker's log, a log fetched for a device it doesn't list forgotten, as is one fetched for a request
that is refused or expires, sixteen fetches a network in ten minutes, a device two members' logs list taken as
the one's where its key signed (an admin who lists the owner's host takes nothing from her), as nobody's where it
signed in neither or in both, with a refusal that names both members and where it signed, and the network's rows
saying so, the admin's host still pulling the owner's changes after her own write on the owner's host, removing
the member who made a key nobody's releasing it to the one left (the resolver, `deviceOwner`, `#hostOf`'s
function, the console's row and host, `deviceOff`, the log's readers and the relay's vouching all agreeing, before
and after it is turned off), a host turned off that a member lets act for them refused the workspace's database as its own person's
device is, every type of request walked as a turned-off device for its own person and for another, a host that
says it let the asker into
another workspace passed over, with that workspace forgotten, and an old link to a workspace handed over refused
with what it continues as; a host's networks as the core reads them, and the changes its command channel signs, a
member's read-only; the server's console turning a device off, which its relay then refuses; the app's routes, on
an app enrolled into the owner's person, answering a host's and an app's requests; and the command line's `peers`,
`peer`, `requests`, `link`, `admit` and a `join` by link that waits for the answer.
`tests/mesh-client.test.ts` has an app turn a member's host off, delete it from and turn it on in one workspace, and
lists it among that workspace's hosts and sessions only while it is on, with the member's other workspace unchanged.
`apps/nsh/tests/settings.test.tsx` shows the **Network** section, with a host that answers and one not reached,
and sends its requests, says who lists a key more than one member lists, where it signed and whose it is taken as,
with no actions on another member's row of it, and lists who asks to join by the start of their ID, with their name marked as not verified. By hand, in Chromium, before `pikibun console` was removed: its page, with the same core and
the server's page, with two workspaces, a member's host turned off, the link shown and a request admitted. Not
checked: two computers and a relay.
