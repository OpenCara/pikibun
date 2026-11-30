# A workspace's log and its rules

Status: being built, on the branch of [the cut-over](mesh.md#the-cut-over) (its step 2). Built: operations, and the
rules that turn a workspace's log into its members, their roles, its owners' order and its name
(`packages/shared/src/mesh-log.ts` and `workspace-log.ts`, with `tests/workspace-log.test.ts`). Nothing uses them yet:
no host keeps a log, signs an operation or decides anything from one. [Not built](#not-built) says what step 2 still
lacks.

This is [decision 3](mesh.md#decisions) as code, and the part of the mesh to review hardest: every host must compute
the same state from the same operations, and nothing but these rules says whose operations count.

## Operations

An operation is one change, signed.

| Field | What it is |
|---|---|
| `log` | The log it belongs to: the ID of that log's founding operation. A founding operation has none |
| `actor` | The identity it acts for: a person's identity key |
| `device` | The identity's signature over the device key that signs the operation (the `device` statement of [step 1](mesh.md#what-is-built)) |
| `seen` | The IDs of operations its author had seen, at most 64: in practice the log's open ends. Empty only on a founding operation |
| `at` | When its author says it was made. Shown to people, never read by the rules |
| `action` | The change |

- **Form.** Canonical JSON after the line `pikibun log v1`, as the identity's statements are, signed with Ed25519 by
  the device key. An unknown field, an unsorted `seen` or an action the log's kind doesn't have is refused before any
  signature is checked.
- **ID.** The SHA-256 of what is signed. An operation that names another in `seen` names its exact content and, through
  it, everything that one had seen. So an operation's past is fixed when it is signed, and nobody can add to it later.
  This is what the rules use in place of a clock.
- **Who signs.** A device, for an identity that vouches for it. A member of a workspace is an identity, so someone's
  laptop and phone act as one member, and the log says which device signed what.
- **A log's state depends on that log alone.** No rule reads another log. A host that holds a workspace's operations
  needs nothing else to compute its state, so two hosts can only disagree by holding different operations.
- **Operations that wait.** An operation counts only once everything it names is there, back to the founding
  operation. Until then it waits, and so does whatever names it.

## Founding

A log's first operation founds it, and its ID is the log's.

- It names the **founder**, who is the first owner for as long as the log lives: nothing in the log changes the
  founder's role, the founder included.
- It names the version of the **rules** the log follows ([decision 12](mesh.md#decisions)). A host that doesn't know
  that version computes nothing from the log and says so. A log's version never changes: a workspace moves to newer
  rules by [being handed to a successor](#handing-a-workspace-over) founded with them.
- It may carry **owners, in their order, and members with their roles**. That is how a workspace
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

**How it is tested.** Beside a case for each rule, `tests/workspace-log.test.ts` builds 300 random logs on every run,
in which people of every role, and a stranger, change each other and themselves, often naming only old operations.
For each it checks that the state is the same in any order of arrival, that the second judgement changes nothing,
that the founder stays first, and that no two people's roles were each decided by the other without either having
seen the other's change. `WORKSPACE_LOG_SEEDS=6000 WORKSPACE_LOG_SIZE=120` runs more and longer ones, which is worth
its five minutes after any change to the rules: a run of 4,000 found the case behind the step-down rule above, at
its 3,456th log.

**The name.** Owners and admins name the workspace, by the same order: of two names given without knowledge of each
other, the more senior author's stands.

## Handing a workspace over

"Ownership can be handed to another member" is two different things.

- **Any owner but the first** appoints the other member an owner and steps down. The new owner is below every owner
  appointed before them, and an owner above confirms the step-down.
- **The first owner** hands over the workspace itself, by founding its **successor**: a new log whose founding
  operation names the new founder, carries the owners, members and name of the old one, and names the old log and its
  open ends. The first owner then signs, in the old log, that it continues as the successor. Hosts are to follow it
  and use the new log from then on; their side isn't built.

Why the first owner's place isn't handed over inside the log: whoever has ever held it could take it back. The former
holder's key can still sign operations that name only old ones, as if made before the hand-over. For anyone else, a
senior's change settles that. Nobody is senior to the first owner, so the log would hold two hand-overs of the same
place with nothing to choose between them, and every fixed way to choose either lets the old key pick the winner or
lets it undo years of the workspace's history. This is the case decision 3 avoids everywhere else. In a successor, the
former founder's key holds only the role the new founder's log gives it, and is removed like anyone else's.

What follows from it:

- **A workspace's log ID changes when its first owner does.** Whatever refers to a workspace has to follow its
  successors. That is for the hosts' side of the logs, which isn't built.
- **Which successor to follow isn't the log's to say.** The old log lists every successor its founder signed. With
  one, a host follows it. With two, which only a founder's key used twice produces, a person chooses.
- **A founder whose key is lost can't hand over.** The other owners carry on below an empty first place, and can found
  a successor that the old founder never signed, which each member then chooses to follow or not.
- **It is also how a log starts again**: with newer rules, or shorter, by a founder who hands the workspace to
  themselves. A log holds at most 8,192 operations, so that computing its state stays quick, and has to be handed to
  a successor before then. Measured once: 8,000 operations of a team took 0.1 seconds, and 8,000 changes to one
  member 0.7.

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
- **Anyone can sign an operation for any log.** One by a stranger changes nothing, but a host that kept every
  operation it was sent would fill up. What a host keeps and what it refuses to store is for the hosts' side of the
  logs.

## Not built

Of step 2:

- **A person's own log** ([decision 5](mesh.md#decisions)): their devices and which of them may enrol or remove
  which, their profile, and what they offer to workspaces.
- **Removing a device.** Every operation names the device that signed it, but nothing yet drops the operations of a
  device its identity no longer vouches for.
- **Replacing an identity's key** in a workspace's log, which `pikibun identity rotate` and `reset` need.
- **The rest of a workspace's settings**, and what members offer to it (decisions 6 and 7): only its members, their
  roles and its name are in the log so far.

And nothing here stores a log, sends one to another host, or decides a request from one: steps 3 and 4.
