# The logs and their rules

Status: built, on the branch of [the cut-over](mesh.md#the-cut-over), as its step 2: operations, the rules that turn
a person's log into their devices, and the rules that turn a workspace's log into its members, their roles, its
owners' order, its name and its settings (`packages/shared/src/mesh-log.ts`, `log-rules.ts`, `user-log.ts` and
`workspace-log.ts`, with `tests/user-log.test.ts` and `tests/workspace-log.test.ts`).
[Left to later steps](#left-to-later-steps) says what isn't in them.

The first half of part 5d of [step 5](mesh.md#step-5-in-parts) changed the rules in two places, both **proposed**
and marked so below: what a browser's key counts for in a workspace
([A browser's key](#a-browsers-key-proposed)), and whose address a person's log lists
([A person's log](#a-persons-log)). The version of the rules is still 1: no log of version 1 exists outside the
cut-over's branch, so nothing was computed by the rules as they were.

This is decisions 3 and 5 of [the mesh](mesh.md#decisions) as code, and the part of the mesh to review hardest: every
host must compute the same state from the same operations, and nothing but these rules says whose operations count.

## Operations

An operation is one change, signed.

| Field | What it is |
|---|---|
| `log` | The log it belongs to: the ID of that log's founding operation. A founding operation has none |
| `actor` | In a workspace's log, the person it acts for: the ID of that person's log. An operation in a person's own log has none |
| `device` | The device key that signs it |
| `seen` | The IDs of operations its author had seen, at most 64: in practice the log's open ends. Empty only on a founding operation |
| `at` | When its author says it was made. Shown to people, never read by the rules |
| `action` | The change |

- **Form.** Canonical JSON after the line `pikibun log v1`, as the identity's statements are, signed with Ed25519 by
  the device key it names. An unknown field, an unsorted `seen` or an action the log's kind doesn't have is refused
  before any signature is checked.
- **ID.** The SHA-256 of what is signed. An operation that names another in `seen` names its exact content and, through
  it, everything that one had seen. So an operation's past is fixed when it is signed, and nobody can add to it later.
  This is what the rules use in place of a clock.
- **Who signs.** A device, never a person: a person has no key of their own ([A person's log](#a-persons-log)). A
  member of a workspace is a person, so someone's laptop and phone act as one member, and the log says which device
  signed what.
- **Two kinds of log, one set of rules.** A person's log ranks their devices and a workspace's log ranks its members,
  by the same code (`judgeRanks` in `log-rules.ts`): who may change whom, what a senior's change drops, and which of
  two changes stands are decided the same way in both. What follows describes them for a workspace, where there are
  more roles, and [A person's log](#a-persons-log) says how devices map onto them.
- **What a state depends on.** A person's log is read alone. A workspace's log is read with the logs of the people who
  act in it, for one question only: whether the device that signed an operation is one of its actor's
  ([Devices in a workspace](#devices-in-a-workspace)). So two hosts can only disagree by holding different
  operations.
- **Operations that wait.** An operation counts only once everything it names is there, back to the founding
  operation. Until then it waits, and so does whatever names it.

## A person's log

A person is their devices ([decision 5](mesh.md#decisions)): there is no key that is the person. Their log's first
operation is signed by their first device, and its ID is the person's, which is what a workspace's log names as a
member.

| A workspace has | A person has |
|---|---|
| The founder | Their recovery key, where the founding operation names one; otherwise their first device |
| Owners, in the order they were appointed | Full devices (`host` and `app`), in the order they were enrolled |
| Roles below admin | Browsers |
| People who aren't members | Keys that aren't enrolled, or were removed |

- **Any full device enrols another**, which ranks below it, as an appointed owner ranks below their appointer. A
  browser's key enrols nothing ([decision 10](mesh.md#decisions)); its enrolment says when it expires, which hosts
  act on, since the rules read no clock: they answer it nothing after that time, and one of them
  [removes it](mesh-hosts.md#a-browser-whose-time-is-up).
- **An older device outranks a newer one.** A device removes the ones enrolled after it, and browsers, and never an
  older one. So a stolen new phone can't evict a host, and two devices can never validly remove each other. The
  decision reads "in a conflict"; a rule that let a newer device remove an older one unless the older objected would
  come to the same, because the older device's holder objects at any later time by signing an operation that names
  only old ones.
- **A recovery key outranks every device**, and is named when the log is founded or never. It can't be added or
  changed later for [the reason the first owner's place can't be handed over inside a log](#handing-a-workspace-over):
  a key that could set it once could set it twice, and nothing would choose between the two. It signs in its
  person's log only, and is no device.
- **Without a recovery key, nobody removes the oldest device**, and whoever holds its key holds the identity. With
  every device and the recovery key lost, the identity is gone, and the person is invited again as a new one.
- **A device removes itself**, like a member who leaves: it stops acting at once, and it stands for the others once
  an older device confirms it.
- **Where a host is reached.** A host signs its own address (a relay, and direct addresses where they are
  stable), and the last one it signed stands. With a relay, the direct addresses it signs are those on its
  private networks (LAN, Tailscale, ZeroTier), never one on the internet, which a NAT maps again often, nor a
  link-local one, nor a loopback one, which a device on another computer would dial as its own (one on the same
  computer reaches the host at its LAN address); with no relay, all of them (`publish` in `mesh-logs.ts`). Signing its relay
  alone had every device, even one on the same computer, dial it through the relay first: the first answer took
  about two seconds through iroh's public relay, against 2 ms dialled at its LAN address. Nobody sets another device's. **Proposed:** only a `host` is listed
  with one. An address an app or a browser signs is a valid operation that the state leaves out, so a log that
  holds such operations from before reads the same on every device. Until the first half of part 5d every device
  was listed with the address it signed ([why not](mesh-apps.md#where-it-is-reached)).
- **Settings.** Any enrolled device sets its person's [settings](#settings); a reserved key needs a full device.
  Everyone the person shares a workspace with reads them, so they hold a name and nothing private: a person's own
  preferences go between their devices, passed on by their own hosts, and into no log
  ([private preferences](mesh-preferences.md#how-they-travel)). Of `trusted.` and `served.`, the
  state also records who wrote each value that counts and whether it was a browser (`trustWrites`), and hosts and
  apps read only a full device's ([why](mesh-browser.md#what-else-limits-a-browsers-key-proposed)).

### Devices in a workspace

An operation in a workspace's log counts only if the device that signed it is one its actor's log vouches for.

- **A device that is enrolled** is vouched for in everything it signed.
- **A key the person never enrolled**, or a person whose log a host doesn't hold, is vouched for in nothing. The
  operation is refused (`device`), and so is what stood on it.
- **A removed device is vouched for only in what its removal kept.** Two logs have no order between them, so a
  removal can't say "before this" by itself. It lists, for each other log, operations of that log: the removed
  device's operations count there if they are among those or came before them, and all others are dropped. A removal
  that lists nothing for a workspace drops everything the device did there. A host that signs a removal lists what it has seen of
  every workspace it keeps. This is the rule of decision 3 again, with "what the
  senior hadn't seen" said in so many words: a stolen phone's key can sign as if long ago, and what its removal
  didn't keep is dropped however it is dated.
- **A workspace's founding operation is the exception**: whoever signs it gets nothing by signing, so its device is
  not checked.

### A browser's key (proposed)

Built in the first half of part 5d, and the owner's to confirm
([why a browser's key is limited](mesh-browser.md#what-else-limits-a-browsers-key-proposed)). A person's log says
what each of their devices is, and a workspace's judgement asks it that too: an operation signed by a key its
person's log lists as a `browser` is a browser's.

- **It is judged as an admin's at most.** Where its person is an owner, the first one included, the operation is
  judged as if an admin had signed it: in whom it may change, and in which of two changes made without knowledge
  of each other stands. Where its person is an admin or below, nothing differs.
- **So from a browser, nothing counts that takes an owner**: appointing, changing or removing an owner or an
  admin, or setting a key that starts with `reserved.`. Such an operation is refused as `browser`, which tells its
  author to use another device, where it would have counted from one.
- **A browser names no successor.** That operation is refused as `browser` whoever signs it.
- **An owner or an admin doesn't step down or leave from a browser.** The operation is kept and changes nothing
  while its author holds such a role: it lowers neither what they do nor what others may do to them. Someone below
  admin steps down and leaves from a browser as from any device.
- **A removed browser's key is still a browser's**, in what its removal kept. A person's state lists the removed
  keys whose last enrolment that stands was a browser's (`removedBrowsers`), and the judgement reads it.
- **Until the key is made a full device.** A key is what its enrolment says, so a browser's key that is enrolled
  again as a host or an app is a full device in everything it ever signed, like
  [any removed key enrolled again](#what-it-doesnt-protect-against). A browser that was removed makes a new key
  before it is enrolled again; the page has a call for it and nothing makes it
  ([the browser's note](mesh-browser.md#what-else-limits-a-browsers-key-proposed)).
- **A workspace's founding operation is still nobody's**: a browser signs one, and is an admin at most in the
  workspace it founded for its person.

Three quarters of the random workspaces have a browser sign three operations in ten, for whoever is acting. Each
is also judged with everything the browser signed dropped, and the two must agree in the owners and their order,
the admins, who among them stepped down, the reserved keys and the successors. A person's random logs enrol and
remove browsers as they did. The long runs passed once on these rules: 3,000 workspaces and 4,000 people of 110
operations.

## Founding

A log's first operation founds it, and its ID is the log's.

- It names the **founder**, who is the first owner for as long as the log lives: nothing in the log changes the
  founder's role, the founder included.
- It names the version of the **rules** the log follows ([decision 12](mesh.md#decisions)). A host that doesn't know
  that version computes nothing from the log and says so. A log's version never changes: a workspace moves to newer
  rules by [being handed to a successor](#handing-a-workspace-over) founded with them, and a person by
  [handing their log over](#handing-a-persons-log-over).
- **The version is read first.** A founding of a person's log whose version this Pikibun doesn't know is kept as it
  was signed, whatever else it holds, and the log is reported as following rules it doesn't know, rather than its
  founding refused as malformed. So a later version may add fields to a founding, as rules 2 of a person's log do,
  and a host one version behind says so. A host older than this reads every person's founding by version 1's fields.
- It may carry **owners, in their order, members with their roles, and settings**. That is how a workspace
  [moves over from a Pikibun server](mesh.md#moving-an-existing-workspace), and how a successor starts where its
  predecessor ended.
- Whoever signs it gets nothing by signing: only the founder it names, and the people it lists, hold anything.

## Who may change whom

The roles are the server's: owner, admin, collaborator, member, viewer.

| Who | May change |
|---|---|
| The founder | Everyone else |
| An owner | The owners below, admins and everyone below them. May appoint owners, who are placed below |
| An admin | Collaborators, members, viewers and people who aren't members, among those roles only |
| Anyone | Themselves, downwards: step down to a lower role, or leave |

- **Nobody changes an equal or a senior.** An admin can't touch an admin, an owner can't touch one above. So two
  people can never validly remove each other.
- **From a browser, an owner is an admin** ([A browser's key](#a-browsers-key-proposed), proposed).
- **Owners are in one order.** The founder is first, then the owners its founding operation lists, then appointed
  ones. An appointed owner's place comes from the operation that appointed them: the shorter its longest chain of
  operations back to the founding one, the more senior, and of two as long, the one with the smaller ID. An
  operation's chain runs through the appointment of its own author, so an owner is always below whoever appointed
  them. Someone who signs an appointment as if long ago can place the new owner right below themselves and no
  higher.
- **Stepping down takes effect on what you do, at once, and on who may change you, only once someone above confirms
  it.** An admin who steps down to member acts as a member from then on, but to the other admins they are still an
  admin until an owner sets their role. Without this, two admins who had each stepped down on another device could
  remove each other. A step-down stands until the change that decides the person's role is one that saw it: someone
  who left stays out when an owner, not knowing, promotes them at the same moment. It isn't undone by just any change
  that saw it: one that then lost to a more senior change would cancel the step-down all the same, and what a person
  may do would depend on changes made from below them.

## Which operations count

An operation counts if its author was allowed to make it. Two things can differ between what its author saw and what
is true once every host's operations are together, and each has its rule.

1. **What a person's role is.** The changes others made to a person are applied in the order they were made. Of two
   made without knowledge of each other, the more senior author's is applied last, so it stands; between equals, the
   one that gives the lower role, then the one with the larger ID. A change made by someone who saw an earlier one
   is applied after it whoever made either, so a junior owner can change what the founder decided, having seen it.
2. **What its author was.** An operation is judged by its author's role in what counts of its own past, lowered to
   any role its author is given by a change the operation hadn't seen, where that change is applied after the ones
   it had. So a senior's change to someone beats what that person did that the senior hadn't seen: it is dropped. A
   removed member can sign an operation that names only old operations, as if it were made before the removal, and
   it is dropped the same way, since the removal doesn't name it. Being added again later doesn't bring back what
   was dropped.

Whatever stood on a dropped operation goes with it: an admin appointed by an owner who was removed alongside is no
admin, and the members that admin added aren't members.

**How it is computed.** From the top. The founder's operations all count, since nothing can change the founder. Then
come the operations whose authors stand highest among those not yet judged, and so on down. A person's standing at
some level depends only on changes made from above that level, which are judged by then. Once every operation is
judged, each is judged once more against the result. If the second judgement ever differed, the function would
correct the verdicts up to three times and refuse what still differed, so that it gives one answer whatever happens.

**How it is tested.** Beside a case for each rule, `tests/workspace-log.test.ts` and `tests/user-log.test.ts` each
build 300 random logs on every run, in which people of every role, or devices of every kind, and a stranger change
each other and themselves, often naming only old operations. For each log they check that the state is the same in
any order of arrival and that the second judgement changes nothing. For a workspace they also check that the founder
stays first, and that no two people's roles were each decided by the other without either having seen the other's
change; for a person, that the first device stays first where there is no recovery key, and that no key is both
enrolled and removed. `WORKSPACE_LOG_SEEDS=6000 WORKSPACE_LOG_SIZE=120` (and `USER_LOG_SEEDS`, `USER_LOG_SIZE`) run
more and longer ones, which is worth the minutes after any change to the rules. Two such runs found what the cases
hadn't: the case behind the step-down rule above, at the 3,456th log of 4,000, and the flaw in making a device's
removal final ([below](#what-it-doesnt-protect-against)), at the 989th.

**The name.** Owners and admins name the workspace, by the same order: of two names given without knowledge of each
other, the more senior author's stands.

## Settings

Both kinds of log keep settings: a value under a key, where a key is lowercase words joined by dots and a value is
any JSON up to 16 KiB. The rules don't read them. They are for what later steps keep in a log, and for a person's
profile.

- **Who sets them.** In a workspace, owners and admins; in a person's log, any enrolled device. A key that starts
  with `reserved.` is for the top rank only: an owner, from a device that isn't a browser, or a full device.
- **Each key on its own.** Of two values given for one key without knowledge of each other, the more senior author's
  stands, as for the name. A value of `null` takes the key away.
- **A dropped setting gives the earlier value back.** What an admin set that her removal hadn't seen goes with her,
  and the key has the value it had before.
- **Never a secret** ([decision 6](mesh.md#decisions)): every host that holds the log reads them.
- **What is kept there so far.** In a workspace's log, where it was imported from (`import.source`), who each
  member of that Pikibun server became (`reserved.import.member.`, an owner's:
  [the records](mesh-host-alone.md#the-record)) and its tool groups (`tools.group.`, `tools.member.` and the same
  after `reserved.`, [step 4](mesh-sessions.md#tool-groups)), its network policy (`network`) and its repositories
  (`repository.`, [step 6](mesh-repositories.md#the-settings)). In a person's, their `name`.

## Offers

A member offers something to a workspace, and an owner or admin answers the offer: two more operations of a
workspace's log, which every member signs the first of. The rules keep the latest offer under each member's name
for it and the answer to that exact offer, and read no value
([What members offer a workspace](mesh-offers.md)).

## Handing a workspace over

"Ownership can be handed to another member" is two different things.

- **Any owner but the first** appoints the other member an owner and steps down. The new owner is below every owner
  appointed before them, and an owner above confirms the step-down.
- **The first owner** hands over the workspace itself, by founding its **successor**: a new log whose founding
  operation names the new founder, carries the owners, members and name of the old one, and names the old log and its
  open ends. The first owner then signs, in the old log, that it continues as the successor. Hosts follow it and
  use the new log from then on.

Why the first owner's place isn't handed over inside the log: whoever has ever held it could take it back. The former
holder's key can still sign operations that name only old ones, as if made before the hand-over. For anyone else, a
senior's change settles that. Nobody is senior to the first owner, so the log would hold two hand-overs of the same
place with nothing to choose between them, and every fixed way to choose either lets the old key pick the winner or
lets it undo years of the workspace's history. This is the case decision 3 avoids everywhere else. In a successor, the
former founder's key holds only the role the new founder's log gives it, and is removed like anyone else's.

What follows from it:

- **A workspace's log ID changes when its first owner does.** Whatever refers to a workspace has to follow its
  successors, as [hosts do](mesh-hosts.md#handing-a-workspace-over).
- **Which successor to follow isn't the log's to say.** The old log lists every successor its founder signed. With
  one, a host follows it. With two, which only a founder's key used twice produces, a person chooses.
- **A founder whose key is lost can't hand over.** The other owners carry on below an empty first place, and can found
  a successor that the old founder never signed, which each member then chooses to follow or not.
- **It is also how a log starts again**: with newer rules, or shorter, by a founder who hands the workspace to
  themselves. A log holds at most 8,192 operations, so that computing its state stays quick, and has to be handed to
  a successor before then. Measured once: 8,000 operations of a team took 0.1 seconds, and 8,000 changes to one
  member 0.7.

## Rules 2: a limit per member

Under rules 1 any member with a role, a viewer too, can sign counted operations until the workspace's log reaches
8,192 and has to be handed over (#754). Rules 2 add one rule to rules 1 and change nothing else:

- **Each member signs at most 512 offers and 32 changes to their own role in one log.** These are the counted
  operations a member below admin can sign (stepping down and leaving are changes to one's own role). The 513th offer
  or the 33rd such change of the same person is refused as `quota`, as is each after it.
- **What counts is decided before roles are judged**, by walking the log's operations in its fixed order (height,
  then ID) and counting each person's offers and changes to their own role. Every host with the same operations counts
  the same, so the rule can't make two hosts disagree. An operation already refused for its device (a key the
  person's log doesn't vouch for) or as malformed isn't counted, so nobody uses up another person's share by signing
  in their name with a key of their own.
- **Owners and admins keep their room.** Their management (roles of others, settings, the name, answers to offers,
  the hand-over) has no limit, so they can always remove the member who used their share, and hand the workspace
  over. 512 offers is far more than a member makes by offering extensions, skills or a database host, and one member
  can fill at most about a sixteenth of a log.
- **Viewers get the same limit as members.** Roles below admin share one tier in these rules, and a viewer's only
  counted operations are offers and leaving, so a lower limit would have to be judged after roles, which is where
  hosts could disagree.
- **Rollout.** A host that doesn't know a log's rules version computes nothing from it. So this release only teaches
  hosts and apps rules 2: workspaces and successors are still founded with rules 1 (`WORKSPACE_RULES`). Founding with
  rules 2 comes in a later release, once the hosts in the field know it; an existing workspace gets it when it is
  handed to a successor then.

## Handing a person's log over

The owner's decision of 2026-12-30 (#757), on [the design](mesh-person-successor.md), which has the reasons:

- **A person keeps their ID**, the ID of their first log. Their later logs form a chain, each founding naming the
  one before (`predecessor`), and hosts and apps read the person's devices and settings from its last log. Nothing
  is signed in any workspace's log: the workspaces' logs, and the hosts of the person's fellow members, follow the
  person to the new log by reading the chain wherever they ask whether a key is one of theirs.
- **Only the top of the log hands it over**: its recovery key, or its first device where it names none. Under rules
  1 the top writes the setting `reserved.successor` with `{ "log": <ID> }`, and hosts take that key from the top
  alone; under [rules 2](#rules-2-of-a-persons-log) the top signs `succeed`, which the rules refuse from any other
  key. A log's state lists every successor its top named (`successors`), as a workspace's does. A log that names the
  old one as its predecessor without the top naming it is nobody's successor, so nobody but the person makes one.
- **What carries over**: the devices, in their order, as the successor's founding lists them, with a new recovery
  key; the settings, but for those of devices left out (`personSuccessor` in `user-log.ts`). The old log's top then
  removes every device there, each removal keeping what the device handing over had seen, so nothing new counts
  through the old log.
- **A device is in the successor once it countersigns its listing** there, by `accept` or any other operation that
  counts (#716, the first rule of rules 2).
- **Whose a key is follows the chain.** The current log answers as a person's log does; every log before it answers
  only through its removals, and the answers add up ([which keys are the person's](mesh-person-successor.md#which-keys-are-the-persons)).
- **Two successors freeze the person** (the owner's decision of 2026-12-30): hosts follow neither, what the person
  signed up to the hand-over stands through the old log's removals, and nothing signed through either successor
  counts ([two successors](mesh-person-successor.md#two-successors)).

Built in parts: the rules and the founding of a successor (part 1), then hosts and apps following a person's chain
(part 2, [the hosts' side](mesh-hosts.md#following-a-person)), then the hand-over itself, `pikibun mesh renew` and
the app's action, and founding people with rules 2 (part 3, a rollout like #770's).
[The design's "Building it"](mesh-person-successor.md#building-it) says which are built: parts 1 and 2 are.

## Rules 2 of a person's log

People are still founded with rules 1 (`USER_RULES`); hosts and apps know both (`KNOWN_USER_RULES`). Rules 2 add
three rules to rules 1 and change nothing else:

- **A listed key is one of the person's devices once it has signed there (#716).** An enrolment, or a successor's
  founding, lists a key; the key is in the state's `devices` only once an operation it signed in that log counts,
  and from then on for everything it signed, as an enrolled device is today. Until then it is under `awaiting`, at
  the place its listing gave it: it can be removed as any device, it vouches for nothing in a workspace, and its
  removal keeps nothing, since it never agreed to be anyone's. A key with nothing else to sign signs `accept`, which
  any listed key, a browser's too, may sign and which changes nothing else. An operation is signed by its device
  under `pikibun log v1` and names its log, so a key's first operation there is its signature of the log's ID, and
  [can't be carried into another log](mesh-networks.md#how-it-is-kept): the countersignature #716 asked for, with no
  signing domain of its own. A code enrolment, a recovery and a restored backup sign it right after the enrolment,
  and a carried host signs its address there ([accepting a listing](mesh-hosts.md#following-a-person)).
- **A founding may name a predecessor**: `predecessor`, the old log's ID and its open ends, as a workspace's
  successor names them. Such a founding names a `recovery` key, and in place of `device` lists `devices`, the
  devices carried over (`key`, `kind`, `name`, and `until` for a browser), at most 256, its own signer among them as
  a full device. The recovery key is first; the full devices follow in the order listed, then the browsers, below
  every full device as always. The founding counts as its signer's acceptance, and every other listed key awaits.
- **`succeed` names a successor**: `{ "type": "succeed", "successor": <ID> }`, from the top only. From any other
  device it is refused as `unauthorised`, from a browser as `browser`. A successor once named stays named.

Under rules 1, `accept`, `succeed` and a founding's `predecessor` and `devices` are refused as `malformed`: a host
older than rules 2 refuses those operations before checking a signature, so taking them in a rules-1 log would leave
hosts holding different operations of it.

**How it is tested.** `tests/user-log.test.ts` has a case for each rule, a successor founded from a log of each
version, and 300 random rules-2 logs as well as rules-1 ones, whose devices accept their listing or never do, each
settling the same in any order and listing under `devices` only keys that signed there. The long runs passed once:
3,000 people of 110 operations under each version.

## What it doesn't protect against

- **Someone who stepped down can still act at their old role**, by signing operations as if made before, until someone
  above confirms the step-down. Hosts should have an owner's host confirm it as soon as it sees one; that isn't built.
- **The founder's key is the workspace.** Nobody removes the founder, and whoever holds that key can remove everyone
  else, until the workspace is handed to a successor.
- **An owner can place an appointee right below themselves**, above owners appointed since, by signing the
  appointment as if long ago. It gives the appointee nothing the appointer couldn't do, and an owner above removes
  either.
- **A removal reaches a host only when the operation does** ([decision 4](mesh.md#decisions)). These rules say what
  the state is once it has.
- **A removed key can be enrolled again**, by a device older than it was, and then everything it ever signed counts
  again. A rule that made removal final was tried and dropped: a newer device could then cancel an older one's
  enrolment of a key by enrolling and removing that key itself. A host that comes back after its removal is to make
  a new key instead.
- **A device that removed itself can still vouch for more**, by signing a second removal as if before, until an older
  device confirms the first. As for a member who steps down, hosts should confirm at once.
- **The oldest device's key is the person**, where there is no recovery key, as the founder's key is the workspace.
- **Anyone can sign an operation for any log, and a log stops at 8,192 operations.** One by a stranger changes nothing,
  but hosts that kept and named every operation they were sent would let a stranger fill a log. So a host keeps
  only operations that count when it gets them, and the ones those name ([What a host keeps](mesh-hosts.md#what-a-host-keeps)).
  Under rules 1, a member with a role can still fill a workspace's log, and then its founder hands it to a
  successor; under [rules 2](#rules-2-a-limit-per-member) one member fills at most a sixteenth of it. A person's
  log that fills up is [handed over](#handing-a-persons-log-over) by its top, once part 3 offers it.

## Left to later steps

- **The kinds of things members offer to a workspace** (decisions 6 and 7), but for a host: the rest of step 6.
  Offers and their answers are operations of a workspace's log
  ([What members offer a workspace](mesh-offers.md)): a person's log is read by the hosts of every workspace the
  person is in, so an offer kept there would be known in the others (the owner's decision).
- **A person's claims** were left to later here and are built since: a GitHub login is a setting of the person's
  log that a public gist of that account confirms ([claims](mesh-claims.md)).
- **Handing a log over**, part 3 of [handing a person's log over](#handing-a-persons-log-over): the rules know
  successors and hosts follow a person's chain, and nothing yet signs a hand-over.
- **The hosts' side** is in [How a host keeps and syncs the logs](mesh-hosts.md).
