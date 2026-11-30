# How a host answers its peers' session requests

Status: being built, on the branch of [the cut-over](mesh.md#the-cut-over), as its step 4. This note is written
before the code, as the plan for it; [What is built](#what-is-built) says what exists and was checked, and is the
part to trust. The logs a host decides from are in [The logs and their rules](mesh-log.md), and how a host keeps and
syncs them in [How a host keeps and syncs the logs](mesh-hosts.md).

Today the Pikibun server relays every request for a session to its host, with a ticket it signs, and the host asks
the Pikibun server again before it acts ([How it works](../how-it-works.md)). In the mesh a peer asks the host
itself, over iroh, and the host decides from its own copy of the logs: which device asks, whose device that is, what
role that person has in the session's workspace, and what that role and the workspace's settings allow
(decisions 4 and 8 of [the mesh](mesh.md#decisions)).

## What a request names

| Request | What it names | Answer |
|---|---|---|
| `sessions` | The asker's person, and a workspace by its log's ID | The sessions this host keeps for that workspace, whether the asker may start one here, and with which models |
| `session-create` | The person, the workspace, an ID for the new session, its title and model | The session's record |
| `session` | The person, a session by its ID, an action, and a body where the action takes one | The action's status and answer |
| `session-watch` | The person, a session, and the revision of its view the asker already has | A stream: the view, then what changed, for as long as the asker may read it |

- **A workspace is named by its log's ID**, never by a Pikibun server's row. A host
  [follows a workspace that was handed over](mesh-hosts.md#handing-a-workspace-over), so it takes the ID of any log in
  that chain it keeps and answers for the log it follows.
- **A session is named by its ID on its host**, which the asker chooses when it starts one: at least 128 random
  bits, so that a `session-create` sent twice starts one session and not two. Two hosts may hold sessions with the
  same ID; a request reaches one host, and the ID means that host's session.
- **A request to a session doesn't name its workspace.** The session's own record does, and the host decides from
  that. So no request can move a session to another workspace, and an ID a stranger learned gets them nothing.
- **Every request names the person the device acts for**, as an operation in a workspace's log names its actor. iroh
  proves the device key; the host checks that this person's log vouches for it. Without the name, a host would have
  to search its members' logs for the key, and anybody can enrol anybody's key in a log of their own: a member could
  then make another member's device look like one of theirs.

## Which sessions belong to which workspace

A session made in the mesh records its workspace's log and its owner's person in its binding, which is written once
when the session starts and never changed (`apps/runner/src/protocol.ts`): `workspaceId` is the log's ID,
`ownerId` and `owner.id` the person's, `connectorId` the host's device key and `connectorOwnerId` the person whose
device the host was. The host resolves the recorded log to the one it follows each time it decides, so a session
goes with its workspace to a successor, and stays with the old log while its first owner named two and nobody on the
host has chosen.

Sessions made through a Pikibun server are another matter. They are on their hosts, in the same form, but their
bindings name that server's workspace row and user. A workspace's log records which server and workspace it was
[imported from](mesh-hosts.md#moving-a-workspace-from-a-pikibun-server) (`import.source`), which says which log
such a session belongs to; nothing yet says which person its owner became. So step 4 doesn't reach them: they stay
with the Pikibun server until the step that takes the apps off it rewrites their bindings
([Not built](#not-built)).

## Two sets of sessions, until step 5

The apps still reach hosts through the Pikibun server, with its relay, its tickets and its authorization callback.
No rule of the cut-over lets a session be decided by both, so on the branch a host keeps two sets:

- **The mesh's**, in `mesh/runner` in its state directory: started and reached over iroh, decided from the logs.
  Nothing in them asks a Pikibun server anything; a tool that would need one isn't offered.
- **The Pikibun server's**, in `runner`, as before: reached through the relay and decided by that server.

A host needs a pairing with a Pikibun server to start at all until the step that removes that
([Not built](#not-built)).

## How a host decides

In this order, and a refusal at any step ends it:

1. **The device.** The person the request names must be one whose log this host keeps, and the asking key must be
   one of its devices now: enrolled, not removed, and for a browser's key not past the time its enrolment says
   ([the rules read no clock, so hosts act on it](mesh-log.md#a-persons-log)).
2. **The workspace.** For `sessions` and `session-create`, the log the request names; for the others, the one the
   session's record names. Either way the log this host follows for it.
3. **The role.** The person's role in that log as the host holds it. Someone with no role is told the same as
   someone who asked for a session that doesn't exist.
4. **What the role allows**, below.

The rules are the Pikibun server's, moved: `packages/shared/src/policy.ts` already held them, and
`packages/shared/src/mesh-sessions.ts` applies them to a log's state, so a host, an app and a browser compute the
same answer.

| Who | In every session of the workspace |
|---|---|
| The session's owner | Everything |
| Owners and admins | Read, side asks, messages, manage |
| Collaborators | Read, side asks, messages |
| Members and viewers | Read |
| Anyone given a session role | What the role adds, and for a viewer never more than read |

| Action | Needs |
|---|---|
| `view`, `entries`, `artifacts`, `resources`, watching | read |
| `ask`, `withdraw` | ask |
| `submit`, `stop`, `title`, `files`, `changes`, `revert`, `upload`, `image` | write |
| `grants`, `grant` | manage |
| `restart` | being the owner |
| Starting a session | A role that starts sessions (not a viewer), on a host that takes them from that person |

- **Session roles are kept with the session, on its host**, not in a log: a session isn't in a log, and its owner,
  who gives them, may hold no role that writes to the workspace's. `grant` sets one and `grants` lists them. As on
  the Pikibun server, nobody gives a role with a permission they lack, a viewer is given only read, the owner's own
  access can't be changed, and a role only adds to what the workspace's role gives.
- **Which hosts take whose sessions is the host's person's choice.** A host takes sessions from its own person in
  every workspace they have a role in, and from other members only in the workspaces it was shared with
  (`pikibun mesh share`), which it keeps beside its logs (`mesh/shared.json`). **Proposed**: the Pikibun server kept
  this as a row anyone in the workspace could read; whether a share becomes an offer in a log, so that members' apps
  can list the hosts a workspace has, is for the step that builds offers (6).
- **Commands on the host's own machine are for the host's person alone.** A session on a host without the sandbox
  runs commands only in messages its host's person sent, in their own sessions. Granting that to other members, and
  sessions that leave the sandbox by choice, wait for the step that moves a host's settings
  ([Not built](#not-built)).

### Tool groups

Which tools a message runs is checked on the host at every call, against the owner's tools and the sender's, as
before ([Whose tools a message runs](security-rationale.md#whose-tools-a-message-runs)). The host now reads them from
the workspace's log:

- **By role**, where nothing else is set: the table in `packages/shared/src/tool-groups.ts`.
- **By a group** an owner or admin made: the setting `tools.group.<name>` holds its tools, and
  `tools.member.<person>` puts a member in it (a person's ID is written in hexadecimal there, since a setting's key is
  lowercase).
- **Only an owner limits an admin or an owner.** The Pikibun server let admins make groups and refused them a group
  with an admin in it. A log's settings have one rule, that a key starting with `reserved.` is an owner's, so the
  same is said with two sets of keys: `tools.member.` counts only for members below admin, and
  `reserved.tools.member.` with `reserved.tools.group.` for admins and owners. **Proposed**, since it is a rule
  about what people may do.

### What moved into the log, and what waits

| The Pikibun server's check | In the mesh |
|---|---|
| Sign-in, and which account a request is | The device key iroh proves, and its person's log |
| Membership and role | The workspace's log |
| A session's owner and its session roles | The session's record and grants on its host |
| Tool groups | The workspace's log |
| Which hosts a workspace's members may use | The host's own list (proposed, above) |
| Tickets: one action, one body, sixty seconds | Nothing replaces them: the request arrives on a connection iroh authenticated, and is decided as it arrives |
| The authorization callback, before and during a run | The host's own decision, from its logs, at every tool call |
| A message's admission, and the hour it lasts | Waits for step 6: it bounds calls that use a credential, and the mesh's sessions have none yet |
| Archived, packed, frozen and migrating sessions | Wait for step 5, with the session's record the apps manage |
| Suspended accounts, test accounts | Gone: removing a member is the log's |
| Host commands granted to members, sessions on the host | Wait for step 5, with a host's settings |
| Network policy, repositories, pushes, GitHub, sources, schedules, other sessions, workspace extensions | Wait for steps 5 and 6. A session of the mesh has the file tools and no network until then |

## What a host sends

- **Shaped on the host.** The Pikibun server redacted secrets, left approvals out, and gave a tunnel's link only to
  people who may write, before any app saw a view. The host does that now, before the view leaves it, with the same
  functions (`packages/shared/src/redaction.ts`, `transcript-display.ts`, `tunnel.ts`): a reader's device is never
  sent what a reader may not see.
- **The latest 50 entries of each conversation**, and earlier ones by the `entries` action, as the host already does
  for [the app on its own computer](local-views.md).

## Requests with a body, large answers and streams

The endpoint's requests were one JSON message each way, 64 KiB and 1 MiB
([step 1](mesh.md#what-is-built)). Sessions need three more things, each bounded:

- **A body.** A request is a line of JSON, and a `session` request may be followed by a second line, its body, of at
  most 1 MiB. The host reads the first line, decides, and only then reads the body: a stranger still makes a host
  hold at most 64 KiB a stream.
- **A large answer.** A session's answer may be 24 MiB, which is what the relay allowed. Both sides move it in
  64 KiB pieces, since iroh's bindings take and return bytes as arrays of numbers
  ([What iroh costs](mesh.md#what-iroh-costs)).
- **A stream.** The answer to `session-watch` is lines of JSON, one frame a line: the view with its revision (or
  what changed since the revision the asker named), then each change as it happens, and a `ping` every 15 seconds
  without one. It ends with an `end` frame that says why: the asker may no longer read the session, the session
  closed, or the host is stopping. The asker ends it by stopping the stream. A host holds at most 8 watches for a
  connection, gives a frame 30 seconds to be taken, and looks at a watched session about twice a second while it
  works, once for all its watchers.

The decision is made again for every frame a watch sends, so a removal that reaches the host ends the watches of
the member it removed.

## What a host allowed that the merged log refuses

A host acts on its own copy ([decision 4](mesh.md#decisions)), so for as long as a removal hasn't reached it, it
goes on allowing what the removal ends. That can't be prevented. It is recorded:

- **The ledger.** For each hour, person, device, session and action it allowed, the host keeps how often and from
  when to when (`mesh/allowed.json`), for seven days: requests, and what each run did for its sender after.
- **The review.** Whenever its logs change, the host decides every entry of the ledger again, against the logs as
  they are now. An entry they refuse leaves the ledger, and goes on the list if it was allowed after the change that
  refuses it was made.
- **The list.** `pikibun mesh allowed` shows it: who, from which device, in which session, what, how often and
  until when, with the operation that refuses it now, who signed that, and when it says it was made beside when this
  host learned of it.
- **After, by whose clock.** Nothing orders a request against an operation that hadn't arrived: the rules read no
  clock, and the request is in no log. The time an operation carries is its author's word. The list uses it, for
  this one purpose and never to decide anything: an allowance counts as after a change if this host made it no more
  than five minutes before the time the change carries. A change that says it was made later than it arrived says
  nothing, and then everything the ledger holds for it is listed. **Proposed**: the alternative is to list all seven
  days, which buries the minutes that matter under a removed member's ordinary work.

No freshness rule stops work: a host that reaches nobody goes on answering from the logs it has.

## What it doesn't protect against

- **A removed member, or a removed device, keeps what a host offers until that host hears** (decision 4). The list
  says what that came to, by the removing author's clock.
- **A run goes on for its sender while its sender may write**, whichever device sent the message. Removing a stolen
  device ends its requests on every host that heard; a message it already sent runs on until someone stops it.
- **A host's own person reads everything on it**: the sessions, their files and this ledger are files of theirs.
- **A modified host skips all of it** for what it runs itself
  ([What it doesn't protect against](mesh.md#what-it-doesnt-protect-against)).

## What is built

Nothing yet: this note comes first.

## Not built

To be filled in as the step lands.
