# Sessions that work together, and schedules, on one host

Status: built on the cut-over's branch, for the sessions of one host. What the Pikibun server did between
sessions, and on a timer, a session's host does itself ([Where the server's work goes](mesh.md#where-the-servers-work-goes)).
Where a choice here is the owner's to make, it is marked **Proposed**.

A session's agent has two tools that reach beyond its own session: `sessions`, to list, read, message, start,
stop and archive other sessions, and `schedule`, to have a message sent on a timer. Both asked the Pikibun server,
which kept the messages and the schedules, found the sessions on any host, and sent what was due. With no server,
the host that runs the session answers both, from what it keeps.

## Other sessions

A session's agent works with **the sessions of its workspace on every host that answers**, as the person whose
message it is working on and with that person's permissions in each of them. Its own host answers for its own
sessions; for the others it asks their hosts ([Across hosts](#across-hosts)).

- **list** gives those sessions, the models its host offers, the host itself (with its active sessions and, where it
  knows it, its hardware: [Placement on the mesh](host-placement.md#placement-on-the-mesh)), and whether the workspace lets a
  session choose the model of the sessions it starts ([a setting of the workspace's log](mesh-sessions.md#what-a-workspaces-log-sets-for-its-sessions)).
- **read** and **search** read a session's shared conversation as its host shapes it for that person.
- **ask** and **send** put a message in the other session, as that person. It starts with a line that names the
  session it came from and who sent it. A message is refused once it came through three sessions, and to a
  session it came from, so chains end and never loop. The exception is the session that started the sender, which it can
  send to or ask until the message came through twelve: a sub-task's opening message came from there, so it could
  never report or ask anything before it ends. Chains still end, as the parent can't send back to it, and past three
  sessions messages only climb from child to parent. A session reached by a Read-only message, or by a side
  ask, changes no other session. One message sends at most ten messages to other sessions (ask, send, and create
  with a message, on any host), counted by the host of the session that sends them from what it keeps, so a restart
  doesn't reset the count, and from those still being sent, so sending several at once doesn't pass it (finding 102
  of #654). A sandboxed session's agent sends or asks a session outside a
  sandbox only in a message a person sent ([on the mesh](host-placement.md#on-the-mesh)), or one it started
  itself, its record's parent, in any message ([below](#a-sessions-own-children-outside-the-sandbox)).
- **Who sent a message**: the host records every message it submits itself (from another session, a notification,
  a schedule's run) before submitting it, in `mesh/unattended-runs.log`, and marks the run itself (`unattended`, in
  the session's own state). A message is a person's only where neither says so. The record keeps a run for a week,
  and nothing ends a run within one, so the runner sends the mark with each request that asks whose message it is:
  a run stays no person's for as long as it lasts (#941). The record is the guard for a host that stops between
  recording and submitting. If the record can't be read (it is moved aside and reported),
  every message the host doesn't find there counts as no person's for a week; if more than 100,000 runs within a
  week push one out (about ten a minute, all week), until that run would have been dropped anyway.
- **create** starts a session on the same host, owned by the same person, under the one that asked: at most
  twenty for a session. It runs in the host's sandbox, on the asking session's model unless the workspace lets it
  choose one. A sandboxed session's agent starts one with a message on a host that runs sessions without a
  sandbox in any message, a relay's or a schedule's run's too, and one it starts in a personal workspace runs in the
  sandbox. The twenty
  count the sessions it started in every workspace.
- **create in another workspace** (`workspace`) starts the session in another workspace of the asking session's
  owner, on this host or on [one other host it names](#another-workspace-on-another-host): only where the person whose message it is owns the asking session and sent that message
  themselves (not recorded as unattended: no relay from another session, no schedule's run), and only in a workspace
  the host starts that person's sessions in (`workspaces`: their personal workspace where the host is theirs, and every
  workspace it keeps in which they start sessions and it takes theirs, as the app's start asks, leaving out one where
  the host is turned off). `list` names those to the owner's messages, where there are others than the asking
  session's own. The rest is a create's: the host starts it in the sandbox (but in a personal workspace, unless the
  asking session runs in one), under the asking session, with that workspace's settings (whether agents choose the
  model, its transcripts and auto mode). A host asked by another host's
  agent still starts a session only in the workspace its `between` request names (the `workspace` field isn't carried).
- **A session of another workspace** is found by **read**, **ask**, **send**, **stop** and **archive** (and so
  **wait**) where the person is the asking session's owner and sent the message themselves (not recorded as
  unattended, as for a create there; a relay or a schedule's run reaches only the sessions the asking session started
  there, its record's parent, or on another host the ones `started-away.json` lists, so nothing unattended pulls another workspace's content into this one, whose readers
  differ); then the person's permissions in it are decided in its
  own workspace, as for anyone (a viewer there reads it and sends nothing; a workspace they aren't a member of finds
  nothing). One on this host is found by its ID alone; one on another host needs `workspace` naming its workspace,
  which the asking host then reaches as it reaches its own workspace's hosts, and asks in that workspace. **list** and
  **search** take `workspace` the same way, for the owner, to cover that workspace instead (each session tagged with
  it), and `list` names the owner's workspaces this host follows (`reads`), marking `create: false` where create
  starts none, and the asking session's own as current, whichever workspace it lists. A collaborator's message reaches no other workspace, and a host asked by another host's agent
  decides in the workspace its `between` names alone (the `workspace` field isn't carried). **Connections**
  name a parent, a child or a message's other session in another workspace to whoever may read it there, with its
  workspace.
- **stop** and **archive** need what a person would need in that session.
- **A message to an existing session says so.** The result of a `send` has `existing: {title}` where the asking
  session didn't start the other one (and isn't its child), and the tool's description has the agent tell the person
  which session it used and why not a new one. An agent once gave a measurement to a finished session of another
  workspace without telling its person. The host that keeps the other session says it, as it knows its parent, so an
  older host's answer lacks it. Nothing checks that the agent then says it.
- **notify**: where a message asks for it, the host tells the session that sent it once the other session's work
  on it ended, with the reply, as a new message. It looks every three seconds while any is waiting, and gives up
  after a day.

The host keeps the messages in a file of its own, `mesh/messages.json`: who sent what from where to where, the
chain it came along, and whether its answer was passed on. The newest 2,000 are kept. A session's record says
which session started it, so the app lists it under that one, and a session's **Details** shows the sessions it
started and the messages between it and others (`connections`).

Nothing asks before content passes between sessions whose readers differ. Within a workspace they don't differ, as
every member reads all its sessions. Across workspaces they do: since #804 the owner's own message reaches the
sessions of their other workspaces, their personal workspace included, and what the agent reads there lands in the
asking session, which its own workspace's members read. The Pikibun server asked the owner's consent for that
(**Content from sessions other people read**); the mesh doesn't, and the app no longer shows the row, whose switch
the mesh refused. What holds instead are the gates above (the owner's own message, and their permissions there) and
a record ([What the host records](#what-the-host-records)).

A session an agent starts runs in the sandbox, but for the two cases a Pikibun server had
([Sessions directly on a host](host-placement.md#sessions-directly-on-a-host)): `create` with `host_environment: true`
and `placement.hosts` naming that one host, in any message (a person's, another session's or a scheduled run's),
starts it directly on that host, where the person the message is from may start one there themselves (the host's own person, or a member granted sessions on it; `#startChild` in
`sessions.ts` applies the same rule as a person's `session-create`); and a `create` that leaves `host_environment`
out, from a session that itself runs directly on its host, in a message the host's own person sent, starts beside it on
the host. The asking host checks the one host before it asks another host, and carries `hostEnvironment` in its
`between` request; the host asked applies its own rule for who may start one there. Until #812 the explicit
`host_environment: true` needed a message a person sent too, so an agent asked by another session or a schedule to
start one on the host was refused; now only the second, left out, needs the host's own person's message. With the mesh
cut-over the first was refused outright while the tool still offered it, so an agent asked for a session on the host
failed. Placement by conditions is back since #821: a `create` whose `placement` has conditions and no `hosts`
starts on a host that meets them, by what each host reports, chosen by its room
([Placement on the mesh](host-placement.md#placement-on-the-mesh)), and so does one with an empty `placement` since
#842; without `placement`, a session starts on the asking host, or on the one `placement.hosts` names.

### Another workspace on another host

`create` with `workspace` and `placement.hosts` naming one other host starts the session there, in that workspace.
Before, it was refused, so an agent whose work belonged to another workspace on another computer could only message
a session that was already there.

- **Who may** is as for a create in another workspace on this host: the asking session's owner, in a message they sent.
  The asking host needs only to follow the workspace (`reads`); whether the other host takes the person's sessions
  there is that host's to decide, as for any `between`, which is asked in that workspace.
- **What it is told**: `origin.workspace` in the body, the asking session's workspace, only for such a create. The new
  session's `session.created` and that host's ledger carry it as `fromWorkspace`. An older host ignores the field,
  starts the session all the same, and records it without that mark.
- **An agent held to some tools** is refused, whatever it may start: the other host can't hold what it starts to the
  same tools, and in another workspace even one that may start regular sessions stays held.
- **`agent`** with another workspace still starts on this host only, and conditions without `hosts` still choose this
  host only.
- **Following up**: the asking host lists the session in `started-away.json`, so a notification's or a schedule's run
  reaches it too, named with its host and `workspace`, as it reaches one started in another workspace on this host.

### The host's switch

A host's own person turns both off with one setting of the host, `agentHostSessions` (**Agents start sessions on
the host** in **Machines →** the host **→ Configuration**, or `pikibun mesh host agentHostSessions false`), on by
default. While it is off, `#startChild` refuses with 403 a `create` that would start a session directly on the host
for either case, asked or inherited, before anything starts, in any message: the refusal says the host's owner
turned it off, and tells the agent to start it in the sandbox (`host_environment: false`) or to tell the person.
`host_environment: false` still starts one in the sandbox. The asking host carries the request to the host it
names as before, and that host decides by its own setting.

- **Why one switch per host** (the owner's decision on #810, 2026-12-30): what an agent's `create` risks is the
  host's computer, which is its person's, so the person who decides whether sessions run on it at all
  (`hostSessions`, grants) decides this too. One switch for both cases, rather than one per reach or per kind of
  message, since an agent that may not ask for a session on the host would otherwise still get one beside a parent
  there. It is on by default, so nothing changes until the person turns it off.
- **Why it is the host's file and no log**: like the host's other settings
  ([A host's own settings](mesh-host-settings.md)), it says how one computer runs sessions, and nothing but the host
  decides by it.
- **What it doesn't cover**: sessions a person starts on the host themselves, and a session an agent starts in its
  person's **Personal** workspace without either case (a workspace's schedule, or a relayed message to a session on
  the host), which a host with a sandbox runs on the host as it runs Personal sessions; and reaching sessions that
  already run there, which stays as it is ([below](#a-sessions-own-children-outside-the-sandbox)). Nor does it
  cover a host without a sandbox, where every session runs on the computer and there is no sandbox to keep an
  agent's session in: the setting does nothing there, and the app doesn't show it.

### A session's own children outside the sandbox

`#keptInSandbox` refuses a sandboxed session's `send` and `ask` to a session outside a sandbox in a message no
person sent (a relay or a scheduled run), but not to one the asking session started itself (its record's
`parent`), as `#other` already lets such a message reach the sessions it started in another workspace. Since #812
let `create` with `host_environment: true` start a session on the host from any message, the rule kept nothing in
the sandbox there: an unattended agent started a fresh session for each follow-up, up to twenty, without the first
one's context (the architecture review of 2026-12-17 on #810). It still refuses a session outside a sandbox that
another session or a person started, such as the host owner's own on-host session, which a member without
**Sessions on the host** couldn't start or reach from the sandbox. Turning the switch above off stops new such
children; one started while it was on stays reachable by the session that started it, as other sessions already
running on the host stay reachable as before.

The owner's **Personal** sessions stay reachable as before (#810, direction 2, decided to stay): in a message the
owner sent themselves, a sandboxed session's agent lists, reads and messages them; in any other message it finds
none of them.

### What the host records

Nothing asks a person before an agent starts a session directly on its host or reaches another workspace: its
host's person turns the first off ([The host's switch](#the-hosts-switch)), and reaching the owner's other
workspaces, Personal included, stays as it is (#810). The host records both, so its person can see afterwards that
an agent left the sandbox or crossed workspaces:

- **The new session's activity.** `session.created` names the asking session by its ID, `parent` (or `by` a
  workspace's schedule), and by its title, `fromTitle` (one line, cut to 100 characters), and, where they hold,
  `hostEnvironment` and `fromWorkspace`. `hostEnvironment` says why the session runs directly on the host:
  `asked` (`host_environment: true`) or `inherited` (left out, beside a parent that runs directly on the host) on a
  host that has a sandbox, and `unsandboxed` on a host without one, where every session runs on the host.
  `fromWorkspace` is the asking session's workspace, for a session started in another one. The new session's
  readers see the asking session's title. For a session started in another workspace, that puts a line of the
  asking workspace's into the new one's activity, whether or not the `create` sends a message (whose header shows
  the title too). It is accepted: only the asking session's owner starts a session in another workspace of theirs,
  in a message they sent themselves, and the event already named the asking session's ID and workspace. The app
  shows an event's fields as they are (**Activity**).
- **The ledger of what the host allowed** (`mesh/allowed.json`,
  [What a host allowed that the merged log refuses](mesh-sessions.md#what-a-host-allowed-that-the-merged-log-refuses)).
  Its `create` entry carries the same `hostEnvironment`, `fromWorkspace` and `fromTitle`, and names the asking
  session by its ID as `fromSession`, since the entry has no `parent`. Each `list`, `search`, `read`, `ask`, `send`,
  `stop` and `archive` the sessions tool did in another workspace is an entry `reached:` and the action, in that
  workspace, with `fromWorkspace`, `fromSession` and `fromTitle`, and with the session where it is on this host.
  One on another host is entered without it, and the host asked enters the request as it enters any `between`. Each
  one done counts, reads and lists too (another host's `between` doesn't count those), so a listed entry never says
  it happened 0 times. A refused call enters nothing. `fromSession` is part of an entry's key, so each asking
  session has entries of its own; `fromTitle` isn't, and an entry keeps the latest title it was given. The review
  decides these entries again as it decides the others: one with a session by the permission the action needs
  there, one without by the person's membership. An entry written before these marks has none, and reads as
  before; one with a `hostEnvironment` it doesn't know is dropped when the file is read, as any entry it can't read.
- **Kept apart, for its seven days** (#869). The ledger was made to find what the logs refuse afterwards, and its
  rules for dropping an entry suit that: it holds 8,192, whatever they are, and the review takes away an entry whose
  session is gone or whose person was removed. Under those rules a busy host's ordinary requests pushed out what
  agents did within a day, and removing a member took away what their agents had done just as someone would look. So
  the entries this section is about (`create` with `hostEnvironment` or `fromWorkspace`, and `reached:`) are also
  kept in a list of their own in the same file (`agents`), which nothing but age and its own bound takes from: seven
  days, and 2,048 entries, an entry being one action of one asking session on one session in one hour. Past that the
  oldest are dropped, and the file keeps when the latest of them was (`dropped`), so that whoever reads the list is told.
  An entry keeps the title its session had then (`title`), which names it once the session is deleted; while it is there,
  the page shows its title of now.
  The ledger's own entries are reviewed as before, so `pikibun mesh allowed` lists what it did. A file from before
  gets the list from the entries it still has, and a connector from before ignores the list and drops it.
- **Where it is read.** `pikibun mesh allowed --all` lists every entry the ledger and that list keep, most recent first, each
  with its fields, before the entries the logs refuse; without `--all` it lists only those, as before. The app lists
  what agents did on the host's page (**Machines →** the host **→ What agents did here**, for the host's
  own person, in the app and not in a browser): each session an agent started that runs directly on the host or in
  another workspace than the asking session's, and each reach into another workspace, at most 200 of the last seven
  days, as a line such as "An agent in Team's session “Fix the parser” read the session “Notes” of Personal". The
  host answers it with the names it knows (`agent-activity`, an `own` action, in
  `packages/shared/src/mesh-agent-activity.ts`), with how many there are (`total`) and `dropped`: the page then says
  that it shows the 200 most recent of so many, or that there are none from before a time. A host from before says
  neither, and with 200 the page says "200 or more". An older connector's answer, which doesn't know the action,
  says to update it.
- **Not recorded**: the content that crossed. A session another host asked for names that host's session as
  `<session>.<host>`, as the asking host gave it.

**Why a host without a sandbox is marked.** On such a host every session runs on the host, so `hostEnvironment`
once said nothing new there and was left out (#820). But the record is there to show that an agent started work
outside a sandbox, and on such a host every session an agent starts is that, the case of a sandboxed agent on
another host that starts one there with a message included (#812). So a session an agent or a workspace's schedule
starts there says `unsandboxed`, a value of its own rather than `asked` or `inherited`, which would claim a choice
that made no difference there. A person's own session is marked on neither kind of host: that is their choice,
made on the screen that shows it ([security-rationale](security-rationale.md)). A session an agent starts in its
person's **Personal** workspace, which a host with a sandbox runs on the host by default, is still unmarked where
neither `host_environment` nor a parent on the host put it there (a workspace's schedule, or a relayed message to a
session on the host).

### Across hosts

Built as [phase 2](mesh-brought-back.md#phase-2-sessions-across-hosts-from-an-agent) of what comes back from the
Pikibun server (`between` in `packages/shared/src/mesh.ts`; `apps/runner/src/mesh/between.ts`).

- **Names.** A session on another host is named by its ID, a dot and its host's key (`s1a2….<host>`), as the app
  names sessions; one on the agent's own host by its ID alone. list, search and every answer use those names, and
  the agent gives them back as it found them.
- **list and search** ask every host of the workspace's members that has an address and isn't turned off, at most
  16 at once, fifteen seconds each, and put their sessions, models and hosts after the host's own. Hosts that didn't
  answer, or that this host may not ask for the person, are listed under `unreached` with why.
- **read, ask, send, stop, archive** go to the session's host. **create** starts a session on another host where
  `placement.hosts` names that one host, or where the asking host chose it for the placement's conditions; it runs on
  the asking session's model where that host offers it, and on the model named otherwise.
- **Whose request it is.** The asking host sends `between`: the person, the workspace, the action, and a body with
  the asking session (its ID, title and, for create, its model), the hop count, the sessions the message came
  through (each with its host), whether it is Read-only, whether the asking session runs in a sandbox, whether a
  person sent the message and whether it goes to the session that started the asking one (`toParent`). The host asked answers only where the person's log
  lists the asking host as one of their devices, or says `served.<asking host>`: what **Trust with your account**
  on another member's host (Machines), and `pikibun mesh serve`, write. Where it doesn't, the asking host
  says so before asking anyone. Then it decides each action as for that person's own device.
- **Messages and their notifications.** The host asked keeps a message it delivered from another host as it keeps
  its own, with where it came from, so `wait` and a read with `message_id` find it, and so its chain bounds what the
  session that got it sends next. Where it was sent with `notify`, that host tells the asking one when the work on it
  ended (`between`, action `notify`), and the asking host, which kept the message it sent, puts the notification in
  the session that sent it. A notification that can't be delivered yet (the asking host is off, or its session is
  busy) is tried again every three seconds, for a day.
- **The session an agent started on another host** records the one that started it by its name, so the app lists it
  under that session wherever each runs.

## Schedules

A schedule is a message and a time: a cron expression of five fields, in a time zone, no more often than every
five minutes. It belongs to the session's owner, who alone makes one, in a message of their own or from the
session's **Schedules** tab.

- **In the session**: each run sends the message to the session, as its owner. A run that comes while the session
  is working is skipped, not queued. A session keeps at most twenty.
- **In a new session**: each run starts a session on the same host, under the session the schedule was made in,
  named for the schedule and the time, and sends it the message. By default it is archived once that run ended.
  A person keeps at most fifty such schedules in a workspace on one host, and twenty sessions they started open.
- A schedule's owner changes it. An owner or admin of the workspace pauses, resumes, runs or deletes another
  member's, and changes nothing else of it.
- A schedule whose owner may no longer write to its session, or whose session is gone, is paused with the reason.

The host keeps them in `mesh/schedules.json`, looks every thirty seconds for what is due, and runs each once for
each time. A run missed while the host was stopped isn't caught up: the schedule's next time is computed from
when it runs. A session's summary carries when it is next woken, which the app shows.

**Proposed**: that a schedule runs only while its host runs, with nothing elsewhere waking it; and that an owner
or admin doesn't take a member's schedule over, as they could on a Pikibun server.

## What was checked

`tests/mesh-app.test.ts`, *a session's agent works with sessions on the workspace's other hosts*: Ana's session on
her own host lists Bo's session on his, reads it, finds it by search, messages it with `notify` and is told when it
ended; starts a session on Bo's host only once his host is the workspace's, which the app lists under hers; and from
that session on Bo's host, her agent reaches her own host's sessions only once she trusts Bo's host with her account
(`unreached` until then). Ana's host refuses to act for Bo, who never let it.

`tests/mesh-app.test.ts`, with a session whose model is the deterministic test provider calling the tools
(`TEST_CALL`), on a host with no sandbox:

- A session listed its host's sessions, models and host; started one with a message and a notification; the new
  session got the message under its header; the first was told of the answer; the app listed the new session
  under the first, and its connections. It read the outcome, searched, and sent a Read-only message.
- Refusals: a session of no such ID, itself, a session directly on the host that names no host, another host, a message back to
  where it came from, a change from a Read-only message, a fourth hop, a model where the workspace allows none,
  and a message to an archived session.
- A schedule made from the app ran when its time came and not before, once; was skipped while its session
  worked; was paused. One made by the agent's tool, to run in a new session, was run from the app: the session
  started under the first, got the message, and was archived when the run ended. A viewer made and paused none.

`tests/mesh-app.test.ts`, *a session's owner has its agent start a session in another workspace of theirs*: on one host
with two workspaces, list named both and the person's personal workspace; a session started in the other workspace with
a message and a notification got the message, the first was told of the answer, the app listed the new session in its
own workspace under the first, both sides' connections named the other with its workspace, and the first read it and
archived it; a workspace of no such ID was refused.

`tests/mesh-between.test.ts`, *the session's owner has its agent start a session in another workspace of theirs*:
list names the owner's workspaces to their messages only; create starts the session there, in the sandbox for a
sandboxed session, and the session reads, waits for, messages, stops and archives it, reading it in a scheduled run
too; refused: a collaborator's create there and read of it, a create from a scheduled run, a workspace the host starts none of theirs in, an ID that isn't one, `workspace` on another action,
and a model where that workspace allows none; naming its own workspace starts the session there, and another
host's request that names a workspace starts it in the one it came from; connections name it to a reader there only.

`tests/mesh-between.test.ts`, *the session's owner has its agent start a session in another workspace of theirs on
another host they name*, with two hosts whose requests are passed between them: the session starts on the other host,
in that workspace, marked with the one it was asked from; a scheduled run follows up on it and on no other session
there; refused: a scheduled run's create, a collaborator's, a workspace this host doesn't follow, two hosts, a host
that isn't the workspace's, an agent held to some tools, and a model where that workspace allows none. *A message to a
session this one didn't start says so*. In `tests/mesh-app.test.ts`, two hosts over loopback do the same once Bo's
host is the other workspace's, and Ana's session is told of the answer.

`tests/mesh-between.test.ts`, *the session's owner has its agent reach sessions of their other workspaces*: list and
search with `workspace` cover that workspace on this host and another host it reaches, asked in that workspace, and
still name this session's workspace current; a session there is read by its ID, messaged and archived; one on another host is asked for in
its workspace; refused: an ask or send where the owner only views, a scheduled run's read of a session there this
one didn't start, its list there and its read on another host there, a session in a workspace they aren't a member of,
a workspace named that isn't the session's, a collaborator's read and list there, a workspace the host doesn't follow
for them, and another host's agent asking for a session outside the workspace it asked in. Each reach that was done
is told to the host, with the workspace and the session it came from, and no refused one is. A session started in
another workspace, and one another host's agent asked for, is started with the asking session's ID (with its host,
for another host's) and title.

`tests/mesh-between.test.ts`, on a real host whose sessions are stood in for: a sandboxed session of a workspace lists,
reads and messages its owner's Personal session, which runs directly on the host, in a message the owner sent, and in a
message relayed from another session reaches none of it (today's rule, pinned for #810); the host's ledger has each
reach into Personal with the workspace and the session it came from. Sessions an agent started with
`host_environment`, beside a parent on the host, in the sandbox, in another workspace, and beside a parent on the host
in another workspace each say so in `session.created` and in the ledger, with the asking session's title (and in the
ledger its ID); the app's `agent-activity` lists all of them but the one in the sandbox, with the workspaces' names
and the sessions' titles, and `pikibun mesh allowed --all` lists them with their marks, while `pikibun mesh allowed`
still lists only what the logs refuse. On a host without a sandbox, sessions an agent started, with
`host_environment` or without, in this workspace or another, say `hostEnvironment: unsandboxed`, in the event and
the ledger. The host's switch is on by default and lets both cases start; turned off, a `create` asked for on the
host and one beside a parent there are refused with 403 and start nothing, `host_environment: false` and a sandboxed
session's child still start in the sandbox, and turned on again it starts one (`tests/host-config.test.ts`: the
setting is its owner's, on by default, and on for a host's settings from before it). The ledger keeps those marks in its file and on its list, an entry for each asking session with its
latest title, and reads an older entry without them; `pikibun mesh allowed` names them, and so does `--all`, most
recent first; the app's line for each kind of entry reads from what it holds, and what isn't an entry is left out.
`apps/nsh/tests/settings.test.tsx`: the host's page lists them as those lines, with whose message, how often and
when, says when there is nothing, when there are more than it shows and when older ones were dropped, and passes on an
older connector's refusal; a browser doesn't ask. What agents did stays in the ledger while more than 8,192 other
requests pass through it, after a review that finds their session gone or their person removed, and in the file; past
its own bound the oldest go, and the answer says from when. A session that was deleted is still named by its title, and
`--all` on a full ledger, past 2 MiB, is read from the running host.

`tests/mesh-between.test.ts`, *placement*: with this host and four others stood in for (a GPU host, a large host
without a sandbox, an older host that reports no hardware, and another member's), `list` reports each host's active
sessions and hardware, and nothing a host doesn't report; `gpu` picks the GPU host, `min_memory_gb` leaves the small
host out and the one with more room wins, a sandboxed session's conditions leave out the host without a
sandbox, hosts to `avoid` are left out, and a glob in `models` finds the host that offers a match; the result names the
host. An empty placement asks no other host while this one has room, then spreads several started at once, waits for no
slow host, and stays at home where the host chosen refuses. The session's model goes by another provider's name on the
person's own hosts alone. `tests/host-room.test.ts` has the rule itself. Refused, in the words of `placementRefusals`,
which the sub-agents extension's note is checked against: nothing qualifies (each host's reasons), a condition no host
reports, models no host offers, a named host or a host another host asks that lacks the condition, and models where the
workspace keeps sub-agents on their parent's model. Not run: hosts' real hardware probes (`tests/hardware.test.ts`
runs the probe) and two real hosts.

`tests/mesh-between.test.ts`, with the host's side stood in for: a sandboxed session's `send` and `ask` to a session
outside a sandbox, refused in a scheduled run and taken in a person's message, and taken to a sandboxed session or from
one outside a sandbox; taken to one outside a sandbox that the asking session started, in a scheduled run and in a
relayed message, and refused to one another session started; a run recorded as unattended though its submission failed, and still so after a restart; the
ten messages of one message, across a restart; another host's request refused unless it says a person sent it or its
session runs outside a sandbox; a `create` with a message refused on a host without a sandbox, and a sandboxed
session's child asked for in the sandbox. Not run: a real sandbox, and two real hosts (the cross-host rule is checked
through `across`, as the host asked takes it).

## Not built, not checked

- **Another workspace's agents on another host**, and a host chosen there by conditions: not built.
- **A session started in another workspace** is listed by the app in that workspace alone; archiving a session with the
  ones it started reaches none there.

- **Across hosts**: two hosts on one computer, each with a session, over loopback with no relay. No relay, no
  host that is off while a notification waits, and no third host were run; nor a host that someone else's served
  setting was taken away from while its agent worked.
- **A workspace's schedules page**: the schedules that start new sessions are listed under the session they were
  made in. Nothing lists a workspace's schedules across its hosts, and none is made without a session.
- **The limits** (twenty schedules, fifty, twenty open sessions, twenty sessions started, 2,000 messages): written,
  and not run into by a test.
- **A notification that failed or expired**, a host stopped between a message and its notification, and
  schedules across a restart: the files are read back by the code that wrote them, and no test stopped a host.
- **A real model** using either tool.
