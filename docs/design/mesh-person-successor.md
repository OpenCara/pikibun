# A successor for a person's log

Status: decided (#757, the owner's [decisions of 2026-12-30](#decisions), decision 2 among them), and built in
parts ([Building it](#building-it)): part 1, the rules, and part 2, following a person's chain, are built; the
hand-over itself (part 3) is not yet, so nobody hands over and nothing anyone sees has changed. #716 is built with it:
its rule is part of [the rules a person moves to](#rules-2-of-a-persons-log). The rules as built are summed up in
[the logs' note](mesh-log.md#handing-a-persons-log-over), and how hosts follow a chain in
[the hosts' note](mesh-hosts.md#following-a-person).

A workspace moves to newer rules, or starts again shorter, by being
[handed to a successor](mesh-log.md#handing-a-workspace-over). A person's log can't be
([Left to later steps](mesh-log.md#left-to-later-steps)). So:

- a fix to the rules of a person's log reaches only people whose log is founded after it ships. #716, the enrolled
  device's countersignature, would leave everyone who exists today as they are;
- a person's log that reaches 8,192 operations can't start again;
- a recovery code can't be changed: [an old backup works for ever](mesh-backup.md#what-it-doesnt-protect-against),
  and a code that leaked stays the person's top key.

This note proposes how a person's log is handed to a successor founded with newer rules, and what rules 2 of a
person's log, the first rules a successor moves to, change.

## The choices, in short

1. **A person's ID doesn't change.** It stays the ID of their first log. Their later logs form a chain, each naming
   the one before, and hosts read the person's devices and settings from the last one. Nothing is signed in any
   workspace's log: roles, owners' order, offers, grants, member settings and claims' gists keep naming the same ID.
2. **Only the top of a person's log hands it over**: its recovery key, or its first device where it names none. That
   is the one key nothing in the log can remove, as the founder is in a workspace.
3. **The hand-over removes every device from the old log**, keeping what each signed, then names the successor. From
   then on the old log answers for its devices only through those removals, so nothing signed later counts through
   it, and a host that doesn't know successors yet sees a person with no devices rather than a stale list.
4. **The successor's founding lists the devices carried over, in their order, and a new recovery key.** The settings
   carry over, except those of devices left out.
5. **A listed key is one of the person's devices only once it has signed in that log.** That is #716's
   countersignature, as an operation: a carried device signs `accept` (a host signs its address), and so does every
   device enrolled under rules 2, by a code or by the recovery code.
6. **Two successors freeze the person** ([decision 2](#decisions)). Only the top key used twice
   makes them, as when someone else has a copy of the recovery code. Hosts then follow neither: what the person
   signed up to the hand-over stands, what they signed after it through either successor is dropped, and nothing
   new counts. A thief gets no way to act as them, and the person starts again as a new identity.
7. **Two releases, as workspace rules 2 had** (#769, then #770): the first teaches hosts and apps person rules 2 and
   how to follow a successor; the second, once the first has reached the hosts in use, founds people with rules 2 and
   offers the hand-over.

## A person's ID stays

A workspace's log names a person by their log's ID throughout: its founder, its owners in their order, `roles`,
`grants`, every operation's `actor`, offers and their answers, and settings such as `tools.member.` and
`reserved.import.member.`. A claim's gist holds it too (`pikibun-person:<ID>`, [claims](mesh-claims.md)), and so do
backups, the account service's copy, and what hosts keep by person: sessions, schedules, preferences and the
notification feed.

Moving a person to a new ID in each workspace was considered and dropped:

- **It needs new workspace rules in every workspace.** A workspace's log renames a member only by an operation its
  rules know, and a log's rules never change: each workspace the person is in would first have to be handed to a
  successor, which only its founder does and no member can ask for.
- **It loses places.** An owner appointed again under a new ID is placed below whoever appoints them
  ([who may change whom](mesh-log.md#who-may-change-whom)), and the founder's place can't be given at all.
- **It rewrites what isn't a log**: gists on GitHub, backups, and what every host keeps by person.

So a person is named, for good, by the ID of their first log, and only the log that holds their devices changes. A
workspace's judgement asks one thing of a person's log: whether a key is one of theirs, and as what
([devices in a workspace](mesh-log.md#devices-in-a-workspace)). That answer follows the chain, and nothing else in a
workspace's rules changes.

Words used below: the **old log** is the one handed over; the **successor** is the one it is handed to; a person's
**current log** is the last of their chain; the **top** of a log is its recovery key, or its first device where it
names none.

## Who hands over, and why nobody else can

- **The top signs the hand-over, in the old log.** It is the key nothing in the log can remove: a recovery key
  outranks every device, and without one nobody removes the first device
  ([a person's log](mesh-log.md#a-persons-log)). A hand-over signed by a lower key could be undone only by dropping
  it, and hosts that had followed it would have to go back. Signed by the top, it stands.
- **Where the log names a recovery key, its code is needed**, on whichever device: the recovery key exists so that
  no device, the oldest included, can take the identity from it. Where the code is lost, the person can't hand over,
  and their log goes on working under the rules it has.
- **Where the log names none, its first device signs**, and is carried into the successor, since nothing can remove
  it from the old log.

Nobody else can make a person's successor:

- **Only the top's hand-over counts.** Under rules 1, hosts read the hand-over from the top alone
  ([what is signed where](#what-is-signed-where)); under rules 2, the rules refuse `succeed` from any other key.
- **A successor names its old log.** A host follows a log the top named only where that log's founding names the
  old log as its predecessor, as for a workspace ([hosts](mesh-hosts.md#handing-a-workspace-over)). Anyone can found
  a log that names someone's log as its predecessor, and nobody follows it unless that person's top named it. Each
  founding names a log whose ID existed before it, so a chain can't loop back.
- **Nothing in a workspace moves a person's devices.** A workspace's owners and admins turn a device off in their
  network ([turning a device off](mesh-networks.md#turning-a-device-off-and-deleting-it)) and can do no more, as
  today. The account service keeps a backup sealed with a passphrase it never sees, and decides nothing
  ([decision 13](mesh.md#decisions)).

## What is signed where

On the device that hands over, with the old log's recovery code (`pikibun mesh renew` on a host; **You →
Profile → Identity → Move to newer rules** in the app; both names are proposals):

1. **It fetches every workspace its person's hosts keep**, since a removal keeps only what its signer has seen.
2. **It founds the successor**, signed by itself, with the newest rules it knows ([rules 2](#rules-2-of-a-persons-log)):
   - `predecessor`: the old log's ID and its open ends, as a workspace's successor names them;
   - `recovery`: the key of a new recovery code, made as a host makes one when it first starts;
   - `devices`: the devices carried over (`key`, `kind`, `name`, and `until` for a browser), in the old log's order,
     itself among them at its own place;
   - `settings`: the old log's settings ([what carries over](#what-carries-over)).
3. **In the old log, the top removes every device**, each removal keeping what this device has seen of every
   workspace ([what a removal keeps](mesh-hosts.md#what-hosts-do-by-themselves)). The exception is the first device
   of a log with no recovery key, which nothing removes.
4. **In the old log, the top names the successor.** Under rules 1 it writes the setting `reserved.successor` with
   `{ "log": <the successor's ID> }`; from rules 2 on it signs the operation `succeed`, as a workspace's log has it.
5. **It tells every host it knows** that both logs changed: its person's hosts, and the hosts of its workspaces'
   members, as for a removal ([sync](mesh-hosts.md#sync)).
6. **It shows the new recovery code**, keeps it as a host keeps its first one (with the same reminder at each start
   until it is forgotten there), forgets the old one, and offers a new backup.

Steps 2 to 4 are signed on one device within a moment and told together. A hand-over cut short leaves either nothing
named, and the person hands over again, or devices removed with nothing named, which the top completes by naming a
successor.

**Why a setting under rules 1.** A rules-1 log can't take a new kind of operation: a host that doesn't know the
kind refuses it before checking its signature, so hosts would no longer hold the same operations of the old log.
`peers.` became a setting for the same reason ([how it is kept](mesh-networks.md#how-it-is-kept)). Rules 1 let any
full device set a `reserved.` key, so hosts read `reserved.successor` from every write that counts, with its author,
as they read `trusted.` and `served.`, and take only the top's. Nothing outranks the top, so no write of its own is
ever dropped. Every value it writes names a successor: as with a workspace's `succeed`, a successor once named stays
named, and writing `null` takes none back.

**Why the removals.** For two reasons:

- A carried device may not sign in the successor at once ([what each device does](#what-each-device-does)). Its
  removal from the old log keeps standing meanwhile what it signed that the device handing over had seen; once it
  signs in the successor, everything it signed counts again.
- A host that doesn't know successors still knows removals. It sees a person with no devices and refuses what they
  sign later, rather than go on counting a device the person has since removed from the successor.

## Following a person

### The chain

A host reads a person's chain from the logs it holds, starting at the one whose ID names them:

- **Where the top named no successor**, that log is the current one.
- **Where it named one or more and the host holds each log named**, those whose founding names this log are its
  successors. With one, the chain goes on to it. With two or more, the person is contested
  ([two successors](#two-successors)), and the chain stops. With none, this log is the current one: the top named
  only logs that aren't its successors.
- **Where the host lacks a log the top named**, the chain stops there until it has it.

Where the old log names no recovery key, a log that doesn't list its first device is no successor either.

### Which keys are the person's

A workspace's judgement asks, of an operation's actor and the key that signed it, whether the key is one of the
actor's devices ([devices in a workspace](mesh-log.md#devices-in-a-workspace)). For a person with a chain:

- **The current log answers as a person's log does today**: an enrolled device for everything it signed, a browser
  as a browser, a removed device in what its removal kept. Under rules 2, a key it lists counts only once it has
  signed there ([rules 2](#rules-2-of-a-persons-log)).
- **Every other log of the chain answers only through its removals**: a key it removed counts in what that removal
  kept, and a key it still lists counts for nothing. After the hand-over's removals, the only key an old log still
  lists is the first device of a log with no recovery key, which its successor lists. The same holds for the last log
  where the chain stops without a current one.
- **The answers add up.** A key counts in whatever any log of the chain lets it count in. Whether it is a browser is
  what the newest log that lists or removed it says.

So the past stands: what a device signed that the hand-over had seen counts through its removal from the old log,
whether or not it ever signs in the successor, and a carried device that signs there counts for everything it signed.
What the hand-over hadn't seen of a device left out is dropped, as with any removal
([failure modes](#failure-modes)). And nothing new counts through the old log: a device enrolled there after the
hand-over gets nothing, and a removed one that signs as if before gets only what its removal kept.

The answer depends only on the operations of the person's logs. Hosts that hold the same operations of a workspace
and of each log of its members' chains compute the same state, in any order of arrival. A host that doesn't hold a
person's successor yet answers for that person's new devices as it answers for a person whose log it doesn't hold:
their operations are refused as `device`, and judged again once it has it.

The same answers serve every other question about a person's devices: whose a key is (`deviceHolder`, and the
resolver in `mesh-holders.ts`), which devices read a workspace's log, which device a host answers as its own
person's (`own` requests, private preferences), which hosts a host dials, and what a host tells a relay it may let
through.

### Whose settings are the person's

The current log's alone. Where the chain stops without a current one (two successors, a log the host lacks, or one
of rules it doesn't know), the person has **no settings at all** (#942): no name, so they are shown by their short
ID, no GitHub claim, no descriptions of devices, and no host that is trusted or acts for them (`trusted.`,
`served.`).

The last log's settings can't stand in. Its top, the old recovery code, still signs there, and can stop the chain
whenever it likes. Were they read, it could write `served.<its own host>` after the hand-over, name a second
successor or a log nobody holds, and have that host act as the person in every workspace they share. The settings
"as they were at the hand-over" can't be told either, since the top signs as if before it; nor is the name in the
log's founding kept, as one rule without exceptions is easier to hold to. `chainState` builds this state field by
field, so a field added to `UserLogState` later isn't taken from a log that was handed over by default.

A host that only lacks the successor answers this way until it has fetched it. One thing outlasts that: a workspace
schedule of that person's that falls due meanwhile on another member's host, which keeps the workspace's database
and acts for them, is refused and paused, as when they stop letting that host act for them, and is turned on again
by hand. Part 3 is to settle whether it should wait instead.

### Two successors

Only the top, signing twice, names two successors: by accident, with the recovery code used on two devices at once,
or because someone else has the code, from a backup they opened or a host's disk they read.

An example. Alice hands her log over to a log A, with a new recovery code. Months later, someone cracks the
passphrase of an old backup of hers, which holds her old code, and with it signs that her old log continues as a log
B of their own, which lists their laptop. Her old log now names A and B, both signed by the same key, and nothing in
the signatures says which is hers: the thief can sign as if before her hand-over, and try as often as it takes to win
any rule that picks one.

The person is then **frozen**:

- **Hosts follow neither successor.** What the person signed up to the hand-over stands, through the old log's
  removals. What they signed after it, through either successor, is dropped, with whatever stood on it: in the
  example, every change Alice made in her months on log A, such as a member she added or an admin she appointed, and
  what that admin did since. Nothing signed as her from then on counts, from her devices or the thief's. A host that
  holds both names refuses her new operations and doesn't answer her devices as hers, so she changes nothing in a
  workspace and starts no session on another member's host.
- **No rule keeps that work and still gives the thief nothing.** Both names are signed by the same key, and the thief
  signs as if before Alice's hand-over, so nothing in the logs says which successor came first, nor which work in
  either was done before the second appeared. With that key the thief can also enrol devices of their own in the old
  log, signed as if long ago so that they rank above the person's later devices, so asking which successor the old
  log's devices went to can't tell them apart either.
- **A current code can do more today.** Whoever holds a person's recovery code removes every device with a removal
  that keeps nothing, which drops everything those devices ever signed in every workspace, until the person enrols
  them again with the same code, and so on. After a hand-over to a new code, the old code drops only what came after
  the hand-over, and gives no way to act as the person.
- **Following one by a fixed rule was rejected**, for the reason a workspace's first place isn't handed over inside
  its log ([why](mesh-log.md#handing-a-workspace-over)): whoever holds the key signs as often as it takes to win any
  fixed rule.
- **Following both** keeps the person's work, and lets whoever holds an old code act as the person in every workspace
  for good. Owners and admins then remove the identity, as they would a compromised one today, and changing the code
  at a hand-over retires nothing.
- **Letting each workspace choose**, where those who outrank the person there say which successor they continue as,
  would keep the person's work and place in each workspace where someone does, never as its first owner. It changes
  which operations count, so it would be a rule of new workspace rules, not a setting hosts read after judging as they
  read `peers.`, and only workspaces founded or handed over with those rules would have it.
- **The person starts again**, as when every device and the code are lost: a new identity, invited again to each
  workspace, whose owners and admins remove the old one. The person's devices say why: the identity was handed over
  twice, so someone else has its recovery code.
- **A device refuses to hand over a log that names a successor already**, by its own copy, as a workspace's first
  owner's host does. Two devices given the code at the same moment can still both do it.

A person chooses between two successors of a workspace (`pikibun mesh follow`). Nobody can choose between two of a
person's, since everyone they share a workspace with must read the same answer from the same operations.

## How hosts and apps learn of it

- **At once, where they are up.** The device that hands over tells every host it knows that the old log changed. A
  host that keeps the old log fetches what changed, finds the successor named, fetches it from the host that told it
  (as it fetches a workspace's successor), and judges again the workspaces where the person is a member. The person's
  own hosts do the same, and then sign in the successor. A host passes the change on to the devices connected to it,
  which is how an open app hears ([sync](mesh-hosts.md#sync)).
- **A host that was offline learns of it before it counts anything a new device signs.** An operation signed by a key
  its copy of the person's log doesn't vouch for makes it fetch that log from the peer that sent it, as now, and
  then the successor the log names. Its periodic sync of the old log reaches the person's hosts, which keep the old
  log and still answer for it, and the hosts of the workspaces it shares with the person, which keep it too. Until it
  syncs, it judges the person by the old log as it had it, as any host does that a removal hasn't reached yet
  ([decision 4](mesh.md#decisions)).
- **Apps of other members** keep logs as hosts do (`MeshLogs`), and follow the same way. A member's row names the same
  person, with the name from their current log, and the **Network** section lists the devices of their current log.
- **Nothing is asked of a workspace's owners and admins**, and nothing is signed in any workspace's log.

## What carries over

| What | Where it was | After the hand-over |
|---|---|---|
| Hosts, apps and browsers carried over | The old log | Listed in the successor's founding, in their order, each counting once it signs there; removed from the old log |
| Devices the person leaves out | The old log | Removed from the old log; what the hand-over had seen of them stands. A code enrols one again |
| The recovery key | The old log's founding | A new one. The old code can do nothing but name a second successor ([failure modes](#failure-modes)) |
| `name`, `claim.github` and the other settings | The old log | The successor's founding settings |
| `trusted.<device>`, `served.<device>` | The old log | The value hosts honour: the latest a full device wrote, never a browser's. A `trusted.` key of a device left out is dropped |
| `device-name.<device>` | The old log | Kept for devices carried over, dropped for the rest |
| `reserved.successor` | The old log | Not carried |
| Where each host is reached | The old log, signed by each host | Signed again by each host in the successor: nobody signs another's address |
| Roles, owners' order, grants, offers and their answers, `tools.member.`, `reserved.import.member.`, `peers.` | Workspaces' logs | Unchanged: they name the person's ID and device keys |
| A claim's gist | GitHub | Unchanged: it names the person's ID |
| Private preferences | The person's devices | Unchanged: they go between the devices the current log lists ([how](mesh-preferences.md#how-they-travel)) |
| Sessions, schedules, the notification feed | Hosts, by person | Unchanged |
| A backup made before | A file, an account | Makes nobody the person any more; the app offers a new one, with the new code |

A founding carries at most 256 settings ([settings](mesh-log.md#settings)). For a person with more, the same device
sets the rest in the successor right after founding it.

## What each device does

- **A carried host**, told of the hand-over, fetches the successor, finds itself listed, and signs its address there
  (`accept` where it has no address), which is its acceptance. It tells its person's devices, and from then on signs
  in the successor only.
- **A carried app or browser** signs `accept` when it next opens or syncs.
- **A carried device that is offline, or runs software older than release A,** stays listed in the successor at its
  place, waiting, and counts for nothing new until it signs there, which it does as soon as it hears, once updated.
  Meanwhile, what it signed that the device handing over had seen stands, through its removal from the old log; the
  rest, which never reached that device, counts again once it signs in the successor.
- **A device left out** learns that its person's current log doesn't list it. The app says so and asks for a code, and
  `pikibun mesh devices` on a host says so. A code from one of the person's devices enrols it in the successor, as a
  new device.
- **A new device** is enrolled in the current log, by a code or by the recovery code, and signs `accept` right after
  (#716).
- **What a device keeps of its person**: `mesh/person.json`, and the app's own record, still name the person's ID.
  The recovery code kept by the device that handed over is the new one.

## Rules 2 of a person's log

What changes from rules 1, and nothing else:

1. **A listed key counts once it has signed (#716).** An enrolment, or a successor's founding, lists a key. The key is
   one of the person's devices only once it has signed an operation in that log that counts, which, as for any
   device's operation, has its listing in its past; from then on it is one for everything it signed, as an enrolled
   device is today. A key with nothing else to sign signs `accept`, an operation that changes nothing else. Until
   then the state lists the key under `awaiting`, not under `devices`: it is vouched for nothing in any workspace,
   holds no key for `deviceHolder`, isn't dialled, and isn't answered as the person's device. It holds the place its
   listing gave it, so a device older than it, or the recovery key, can remove it.
2. **A founding may name a predecessor** (`predecessor`: the old log and its open ends). Such a founding names a
   recovery key, so that the successor has a top that can act even if no listed device ever signs, and lists the
   devices carried over (`devices`), its own signer among them, placed below the recovery key in that order, with
   browsers below every full device as always.
3. **`succeed` names a successor.** It counts from the top only: from a lower device it is refused as `unauthorised`,
   and from a browser's key as `browser`.
4. **Everything else is as in rules 1**: enrolling, removing, addresses, settings, and how ranks are judged.

So #716 is item 1. It is the countersignature #716 proposes, made an operation: an operation names its log and is
signed by its device under `pikibun log v1`, so a key's first operation in a log is that key's signature of the log's
ID, and [an operation can't be carried into another log](mesh-networks.md#how-it-is-kept). As an operation it needs
no signing domain of its own and no second signature on an `enrol`, and it serves the devices a successor's founding
lists, which couldn't countersign that founding with the log's ID: the ID is the hash of the founding itself. Its
costs: one more operation for each enrolment, and an enrolled device can't act until it has signed it, which the code
enrolment ([codes](mesh-hosts.md#codes)), recovering by the recovery code and restoring a backup each do right after
the enrolment.

With it:

- A key another member lists in a rules-2 log, which never signs there, is nobody's device through that log. The tie
  that [a key two members list](mesh-networks.md#how-it-is-kept) can make is then possible only with a rules-1 log,
  which #707's rule still settles.
- `deviceHolder` keeps its code: a rules-2 log lists under `devices` only keys that signed in it.

## Rollout

A host that doesn't know a log's rules computes nothing from it, and one that doesn't know successors goes on reading
the old log. So, as for workspace rules 2 (#769, then #770):

**Release A** (`cli-v`, `app-v`, and `server-v` for the server's console, its relay and the web client) teaches the
following and changes nothing anyone sees:

- person rules 2 (`KNOWN_USER_RULES = [1, 2]`), with `awaiting` and `accept`;
- signing `accept`, or its address, when the device is enrolled into a rules-2 log or carried into a successor, so
  that devices on release A follow a hand-over made later;
- the hand-over in rules 1 (`reserved.successor`) and in rules 2 (`succeed`), the chain, and the answers above
  wherever a person's devices are asked about;
- fetching a person's successor;
- reading a founding's rules version before its other fields, so that a later version's new fields are reported as
  rules it doesn't know rather than as a malformed operation.

People are still founded with rules 1, and nothing offers a hand-over.

**Release B**, once release A has been out long enough for updates to reach hosts (the judgement #770 makes): new
people are founded with rules 2 (`USER_RULES = 2`), and `pikibun mesh renew` and the app offer the hand-over to
everyone else. Handing over is the person's choice, and nothing does it by itself. The app suggests it, and does so
again once the person's log nears 8,192 operations.

**Hosts and apps older than release A**, once someone has handed over:

- They see all of that person's devices removed, but for the first device of a log with no recovery key. They keep
  counting what those devices signed before, and refuse what they sign after as `device`. Once updated, they follow
  the successor and judge again.
- A person founded with rules 2 is unknown to them: that person's log "follows version 2 of the rules, which this
  Pikibun doesn't know", and what they sign is refused.

**What a person sees on an old app.** Their own app, older than release A when they hand over from another device,
shows "This device was removed from its person's devices. Enrol it again with a code from one of them." Its advice is
wrong in this case: once the app is updated, it finds itself listed in the successor, signs `accept`, and is the
person's device again with no code. Before handing over, the device that hands over names the person's devices it
can't reach, and says that one older than release A shows itself removed until it is updated.

## Failure modes

- **A hand-over signed by a stolen device.** A key below the top signs no hand-over that counts: under rules 1, hosts
  ignore its `reserved.successor`; under rules 2, the rules refuse its `succeed`. The person removes the device as
  now. Where the stolen device is the top (the first device of a log with no recovery key), the thief holds the
  identity already ([what it doesn't protect against](mesh-log.md#what-it-doesnt-protect-against)), and can keep it
  by a hand-over, as by anything else they sign.
- **A stolen recovery code.** The thief can hand the person over to a log of their own. The person, with the same
  code, hands over too, which freezes the identity rather than leave it to the thief. Today the thief removes every
  device, the person removes the thief's, and so on.
- **Two competing successors**: [two successors](#two-successors). Every host that holds both answers the same, and
  nothing new from either counts.
- **The old recovery code, and backups made before.** After the hand-over, the old code makes nobody the person: an
  enrolment it signs in the old log counts for nothing. It can still name a second successor, which freezes the
  identity and drops what the person signed since the hand-over. So the device that hands over forgets it, the app
  offers a new backup at once, and the old file and the account's copy are to be replaced.
- **Work the hand-over hadn't seen.** A removal keeps only what its signer had seen, so what a device signed that
  never reached the device handing over (an offline laptop's change to a workspace, say) stops counting: for a
  carried device until it signs in the successor, and for a device left out for good, as with any removal today.
  The device handing over first fetches every workspace from the person's hosts, and names the devices it hasn't
  heard from, so that the person can bring them online, or wait, before handing over.
- **A device that never follows.** Listed in the successor, it waits at its place and counts for nothing new, and
  what the hand-over had seen of it stands. If it is lost, the person removes it from the successor. A device that
  runs old software for ever keeps signing in the old log, which every host that knows successors ignores, and which
  older hosts refuse as a removed device's.
- **A host offline during the hand-over**: [how hosts and apps learn of it](#how-hosts-and-apps-learn-of-it).
- **A hand-over cut short**: [what is signed where](#what-is-signed-where).
- **A full log.** The hand-over signs one removal for each device and one more operation in the old log, so the old
  log needs that much room below 8,192 operations. Hosts suggest the hand-over from 8,000.
- **More than 256 workspaces.** A removal keeps what it saw of at most 256 logs (`userLogLimits.keptLogs`). For a
  person in more, the top signs several removals of each device, and the rules already add up what a key's removals
  kept (`judgeUser`).

## What it doesn't protect against

- **The top key is still the person**, and can now hand the person over. Someone who suspects their code leaked hands
  over first, to a new code: against a leaked code, that is what a successor adds.
- **Whoever holds an old code can freeze the identity for good**, by naming a second successor at any later time,
  and so drop what the person signed since that hand-over, until every copy is gone.
- **A host older than release A** shows the person with no devices after a hand-over, until it is updated.
- **A device left waiting keeps a senior place** until the person removes it, as a lost device does today.

## Decisions

On 2026-12-30 the owner decided to build it as proposed: the hand-over is signed by the person's recovery key, or by
their oldest device where there is none; devices, settings and claims carry over; in the successor's newer rules an
enrolled device countersigns its enrolment (#716), and a device enters the successor by doing so; workspaces' logs
and other members' hosts follow the person to the new log; nobody but the person makes their successor. Old rules
versions stay readable, and hosts and apps that don't know the new rules misjudge nothing
([rollout](#rollout)). Founding new people with rules 2 stays a rollout decision, as #770 was for workspaces.

That decision didn't speak to the second question below, which went back to the owner, and which the owner decided
again the same day, as freezing. Part 1 didn't depend on it: the rules list every successor the top named, as a
workspace's do, and what two of them mean is the chain's to say, which part 2 builds as decided.

The owner decided the note's five questions on 2026-12-22, each as it proposed. The second came back to them, since it
had been decided on an explanation that left out its main cost, and on 2026-12-30 they decided it again, the same way:

1. **The person's ID stays** the ID of their first log, for good, and nothing is signed in any workspace's log. No
   workspace follows a person to a new ID, which would need each workspace handed over.
2. **Two successors freeze the person** ([two successors](#two-successors)), decided again on 2026-12-30 (option A).
   Hosts follow neither successor: what the person signed up to the hand-over stands, through the old log's
   removals; what they signed after it, through either successor, is dropped, with whatever stood on it; and nothing
   new counts. The owner first chose freezing on an explanation that said the person's past stands, which holds only
   for what they signed up to the hand-over (found in review on #854), and chose it again knowing its cost: whoever
   holds an old recovery code, from a backup made before the hand-over say, can at any later time drop what the
   person did since and freeze them for good. The person then starts again as a new identity, invited again, and
   loses their places: an owner is appointed again below whoever appoints them, and a workspace whose first owner
   they were carries on below an empty first place, as for a founder whose key is lost. Following both (B), which
   keeps that work but lets whoever holds an old code act as the person for good, and letting each workspace choose
   (C), which needs new workspace rules, are rejected for now; C could come later, as workspace rules on top of this.
3. **A lost recovery code means no hand-over.** The oldest device hands over only a log that names no recovery key:
   otherwise a stolen oldest device could take the identity from the code.
4. **#716 is an `accept` operation** ([rules 2](#rules-2-of-a-persons-log)), not a countersignature field in `enrol`.
5. **Every hand-over makes a new recovery code**, since nothing else makes the old one harmless. The person writes
   it down and makes a new backup.

## Building it

In this order, each its own pull request:

1. **Person rules 2** (#716), **built**, as [the logs' note](mesh-log.md#rules-2-of-a-persons-log) has them, with
   the founding of a successor (`personSuccessor`) and the founding's version read first. Two details were settled
   in building it: a successor's founding lists its devices in place of naming its own `device`, and under rules 2 a
   key removed before it ever signed is listed nowhere, since its removal would keep what a key that never agreed
   to be the person's had signed. A device still awaiting in a rules-2 log is carried again at its next hand-over,
   after the full devices that accepted (and a browser after every full device), since a key that never agreed ranks
   below those that did; it hands nothing over. A device left out takes its name, its description
   (`device-description.`) and its trust with it. The random logs of the native check (`apps/nsh-mesh/src/random-logs.ts`) still
   build rules-1 logs only. Its plan was: `packages/shared/src/user-log.ts` (`KNOWN_USER_RULES`; `parseUserAction` for `accept`,
   `succeed` and a founding's `predecessor` and `devices`; `judgeUser` with `awaiting` and the successors the top
   named, under either version), with `tests/user-log.test.ts` (a case for each rule, and random logs whose devices
   accept or never do) and `apps/nsh-mesh/src/random-logs.ts`.
2. **Following a person**, **built**, as [the hosts' note](mesh-hosts.md#following-a-person) has it. The chain and
   its answers are in one place: `followPerson` and `chainState` in `user-log.ts` read the chain and add up its
   logs' answers into one state, which `vouching` reads as before, and `LogStore.user(person)` answers with it, so
   that `mesh-holders.ts`, `mesh-logs.ts` (`#readersOf`, `#own`, `me()`), the private preferences (which go between
   the devices `me()` lists, so `mesh-preferences.ts` itself didn't change) and `relay-vouch.ts` follow the chain by
   asking the store as they did. `LogStore.userLog(log)` is one log by itself, and `LogStore.chain(person)` the
   chain. Details settled in building it:
   - a successor whose rules this host doesn't know stops the chain with no current log (`unknown`), as one it
     doesn't hold does (`missing`), rather than being taken for none;
   - for a key, the answers of the logs before the current one are their removals only, added up per workspace;
     a key the current log lists is answered by it alone, and whether a removed key is a browser's is what the
     newest log that lists or removed it says;
   - a host pulls a successor from the peer it pulls the old log from, in the same pull and before the logs after
     it, and a sync pulls every member's chain;
   - a host signs its address, or `accept`, where it finds itself awaiting in its current log: when it publishes
     its address, confirms, syncs, or is enrolled by a code, by the recovery code or by a backup. A device awaiting
     reads no workspace, so a sync that accepted waits (five seconds at most a peer) until its own hosts hold the
     acceptance and pulls from them again;
   - a backup still names its person's first log and checks the code against it, so one made after a hand-over
     doesn't restore yet: part 3 changes backups ([what it doesn't protect against](mesh-backup.md#what-it-doesnt-protect-against)).

   Tests: `tests/person-chain.test.ts` has a case for each rule of the chain (one log as before, rules 1 and 2,
   only the top, only a log naming the old one, a log the host lacks or one of rules it doesn't know, a chain of
   three, two successors freezing, and no settings however the chain stops),
   and random workspaces whose members hand over partway, some frozen by a second successor and some with a device
   the old code enrolled after the hand-over, judged the same in any order of arrival of every log's operations,
   the same as if each such member had removed, with what the hand-over kept, the devices that haven't accepted (or
   every device where frozen), and, once every carried device has accepted, the same as if each had kept one log
   holding the same devices (`PERSON_CHAIN_SEEDS`, 150 by default; 3,000 passed once).
   `tests/device-holders.test.ts` has every resolver, the readers of a workspace and relay vouching follow a member
   who handed over; `tests/mesh-logs.test.ts` has hosts follow a hand-over, one of them offline during it, and a
   code enrolment and a recovery into the rules-2 successor accepting right after. The random logs of the native
   check (`apps/nsh-mesh/src/random-logs.ts`) still build rules-1 people with no successor: that check compares
   what Native Shell's engine computes with Node.js's, so a change to it is checked only by a run of that engine
   (`pnpm test:mesh-native`), which part 2 had none of; a chain adds no rule for it to compare, being read by the
   store from logs the rules judged. Then release A.
3. **The hand-over**: `pikibun mesh renew`, the app's row and its messages (`apps/nsh/src/lib/auth.ts`), and founding
   with rules 2. Tests between hosts and an app: a hand-over, a device that waits, one left out, two successors, and
   an old code that can only freeze. Then release B, once release A is in the field.

Each updates the notes it changes as it is built: [the logs](mesh-log.md), [hosts](mesh-hosts.md),
[backups](mesh-backup.md) (an old backup no longer works for ever), and the security rationale.
