# How a host answers its peers' session requests

Status: built on hosts, on the branch of [the cut-over](mesh.md#the-cut-over), as its step 4
(`packages/shared/src/mesh-sessions.ts`, and `sessions.ts`, `runtime.ts`, `views.ts`, `answers.ts` and `allowed.ts` in
`apps/runner/src/mesh`, with `tests/mesh-sessions.test.ts`). [What is built](#what-is-built) says what exists and how
it was checked, and [Not built](#not-built) what waits. The logs a host decides from are in
[The logs and their rules](mesh-log.md), and how a host keeps and syncs them in
[How a host keeps and syncs the logs](mesh-hosts.md).

A Pikibun server relayed every request for a session to its host, with a ticket it signed, and the host asked the
Pikibun server again before it acted. In the mesh a peer asks the host itself, over iroh, and the host decides from its own copy of the logs: which device asks, whose device that is, what
role that person has in the session's workspace, and what that role and the workspace's settings allow
(decisions 4 and 8 of [the mesh](mesh.md#decisions)).

## What a request names

| Request | What it names | Answer |
|---|---|---|
| `sessions` | The asker's person, a workspace by its log's ID, and what more the asker reads, by name (`wants`, [below](#asking-an-older-host)): `active` where only sessions that aren't archived are wanted, `agents` where it knows a session's agent, `times` where it reads since when each does what it does (`activityAt`), and `version` where it shows which connector each host runs | The sessions this host keeps for that workspace (with `active`, those that aren't archived and how many are), whether the asker may start one here, and with which models; with `version`, the `pikibun` release this host runs, to the workspace's owners and admins alone, and only where the connector knows its version (a development build doesn't). Only an asker that asked for it gets it, as an older app refuses an answer with a field it doesn't know. The person's own hosts tell them their version in what they describe of themselves (`host`), as they have since 0.24 |
| `session-create` | The person, the workspace, an ID for the new session, its title and model | The session's record |
| `session` | The person, a session by its ID, an action, and a body where the action takes one | The action's status and answer |
| `session-watch` | The person, a session, and the revision of its view the asker already has | A stream: the view, then what changed, for as long as the asker may read it |
| `sessions-changed` | A workspace by its log's ID. A host sends it to a device, never the other way | `ok`: the device asks for that workspace's sessions again |
| `room` | The person, the workspace, an action on its room, and a body | The action's status and answer, from the host that [keeps the room](rooms-and-agents.md#requests) |
| `room-changed` | A workspace by its log's ID. The host that keeps its room sends it to a device, never the other way | `ok`: the device asks for the room again |

### Asking an older host

Requests and answers are parsed strictly on both sides, so one unknown field refuses the whole of it. Each new thing a
listing says therefore took a field in the request, a refusal to recognise and a request without the field: four of them
by #926, each with its own memory of who refused it, and each taking any 400 for an older host (#901).

- **`wants` is the last such field.** It is a list of names, at most 32, and a host gives what it knows of them and
  passes over the rest. An app may ask any host from this version on for something newer without being refused, and reads
  from the answer whether it came. Nothing is sent unasked, so an answer stays strict: an older app never gets a field it
  would refuse. A name's meaning never changes, and a request with `wants` has none of the older fields beside it.
- **A host from before it** refuses `wants`, and is asked in the shapes from before, newest first (`version`, `times`,
  `agents`, `active`, none). The shape it took is kept for the host for ten minutes, one entry in place of four
  (`listingOf` in `packages/client/src/mesh-api.ts`), then it is asked by name again, in case it was updated.
- **What counts as older** is the endpoint's own refusal alone, by its words (`refusedAsOlder` in
  `packages/shared/src/mesh-endpoint.ts`): 400 "Invalid mesh request" for a field or an action it doesn't know, and 404
  "This host doesn't answer that request" for a type it doesn't. These words are part of the protocol: released apps and
  hosts compare them, so they don't change. Any other refusal is shown as what it is. It used to make the host an older one for ten
  minutes, on which no agent may be started.
- **Better than recognising a refusal is not to need one.** Where a host has said what it knows already, that is read:
  a host whose `notify-config` names no `mentions` is given the preferences without it.

- **A device that listed a host's sessions is told when they change.** A host notes, for each connection, the
  workspaces it answered `sessions` for there (64 a connection, 256 connections), and when a session of one of them
  starts, or its title, archived or packed mark, tool output, pull request, parent or activity changes, it sends
  `sessions-changed` on every such connection still open, 150 ms later so that one burst is told once
  (`apps/runner/src/mesh/session-listings.ts`). It says only which workspace changed: the device asks again, and
  is answered as any `sessions` is. A device that refuses it as a request it doesn't know, as one from before it
  does, isn't told of that workspace again on that connection until it lists it again, and still sees changes when it
  next asks. That goes for any 400 or 404: whatever the reason, it has no use for being told. One that
  was slow to answer, or that the host couldn't reach, is told again next time. The app asks once per notice, and
  notices that come while it is asking make it ask once more when it is done, rather than cancel what it asked.
- **Why.** The app asked for its sessions every thirty seconds, ten while one worked, so a session started or
  renamed on a host, from its command line or another device, reached a phone on the same LAN up to half a minute
  later, however close the host was. A device that was told asks at once.

- **A workspace is named by its log's ID**, never by a Pikibun server's row. A host
  [follows a workspace that was handed over](mesh-hosts.md#handing-a-workspace-over), so it takes the ID of any log in
  that chain it keeps and answers for the log it follows.
- **A session is named by its ID on its host**, which the asker chooses when it starts one: 22 to 128 letters,
  digits, dashes and underscores, to be made from at least 128 random bits, so that a `session-create` sent twice
  starts one session and not two. Two hosts may hold sessions with the same ID; a request reaches one host, and the
  ID means that host's session.
- **A request to a session doesn't name its workspace.** The session's own record does, and the host decides from
  that. So no request can move a session to another workspace, and an ID someone learned gets them nothing.
- **Every request names the person the device acts for**, as an operation in a workspace's log names its actor. iroh
  proves the device key; the host checks that this person's log vouches for it. Without the name, a host would have
  to search its members' logs for the key, and anybody can enrol anybody's key in a log of their own: a member could
  then make another member's device look like one of theirs.

## Which sessions belong to which workspace

A session made in the mesh records its workspace's log and its owner's person in its binding, which is written once
when the session starts and never changed (`meshBinding` in `apps/runner/src/mesh/runtime.ts`): `workspaceId` is the
log's ID, `ownerId` and `owner.id` the person's, `connectorId` the host's device key and `connectorOwnerId` the
person whose device the host was. The host resolves the recorded log to the one it follows each time it decides, so
a session goes with its workspace to a successor, and stays with the old log while its first owner named two and
nobody on the host has chosen. Its commits carry the name and address its owner's own log gives for that (`git.name`, `git.email`), as the host
held them when the session started. Without them they carry the person's `name`, and an address that leads nowhere
(`<person>@person.pikibun.invalid`). Everyone a person shares a workspace with reads those settings, as they read
the commits. **Proposed, for the owner**: a Pikibun server kept that name and address in a person's account, where
only they and its operator read them; in a person's log they are read by every co-member's devices, whether or
not that person ever committed where they could see.

Sessions made through a Pikibun server are another matter. They are on their hosts, in the same form, but their
bindings name that server's workspace row and user. A workspace's log records which server and workspace it was
[imported from](mesh-hosts.md#moving-a-workspace-from-a-pikibun-server) (`import.source`), which says which log
such a session belongs to, and who each of that server's members became. A host's person has the host give such a
session to the person its owner became: its binding is then written again as above, in the mesh's directory, and
from then on it is a session of the mesh like any other. Until then nothing over the mesh reaches it
([how, and what a given session keeps](mesh-host-alone.md#giving-the-sessions)).

## The sessions a Pikibun server made

A host that served a Pikibun server kept that server's sessions in `runner` in its state directory. The mesh's
are in `mesh/runner`: started and reached over iroh, decided from the logs. Nothing serves the first set any
more; a host [gives them](mesh-host-alone.md#giving-the-sessions) to the mesh, one workspace at a time, when its
person says so, and they are then sessions like any other.

## How a host decides

In this order, and a refusal at any step ends it:

1. **The device.** The person the request names must be one whose log this host keeps, and the asking key must be
   one of its devices now: enrolled, not removed, and for a browser's key not past the time its enrolment says
   ([the rules read no clock, so hosts act on it](mesh-log.md#a-persons-log)). A device its host hasn't heard of yet
   is refused, and told to try again: the host learns of an enrolment when it next syncs that person's log.
   **Proposed**, and built in the first half of part 5d: "the asking key" is the one iroh proved for the
   connection, or, on a connection that proved a browser's key, that key
   ([what a host accepts](mesh-browser.md#what-a-host-accepts)). A browser's key is answered only on such a
   connection and a full device's key never on one, each refused as `unproven`. A watch is decided again each
   time it looks, so it ends when its connection's proof ran out.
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
| `submit`, `stop`, `files`, `changes`, `revert`, `upload`, `image` | write |
| `grants`, `grant` | manage |
| `restart` | being the owner |
| Starting a session | A role that starts sessions (not a viewer), on a host that takes them from that person |

- **A session whose owner is no longer a member answers nobody**, as on the Pikibun server, where every read of a
  session went through its owner's membership: it runs as its owner, and its owner has left.
- **Session roles are kept with the session, on its host** (`mesh/sessions/<session>.json`), not in a log: a
  session isn't in a log, and its owner, who gives them, may hold no role that writes to the workspace's. `grant`
  sets or takes away one, one change at a time for a session, and `grants` lists them. As on the Pikibun server, nobody gives a role with a permission
  they lack, a viewer is given only read, the owner's own access can't be changed, and a role only adds to what the
  workspace's role gives.
- **Which hosts take whose sessions is the host's person's offer, and the workspace's to accept.** A host takes
  sessions from its own person in every workspace they have a role in, and from other members only in the
  workspaces it was offered to (`pikibun mesh share`) where an owner or admin accepted that. Step 4 kept this as a
  list beside the host's logs; since step 6 it is [an offer in the workspace's log](mesh-offers.md#a-shared-host),
  which is where the owner decided offers go ([decision 1](mesh.md#decisions)).
- **Commands on the host's own machine are for the host's person, and for whom they grant them.** A session on a
  host without the sandbox runs commands only in messages its host's person sent, in their own sessions, unless
  that person granted a member host commands
  ([a host's own grants](mesh-host-settings.md#host-commands-for-other-members)). A session leaves the sandbox by
  choice [the same way](mesh-host-settings.md#a-session-on-the-computer-itself).

### Tool groups

Which tools a message runs is checked on the host at every call, against the owner's tools and the sender's, as
before ([Whose tools a message runs](security-rationale.md#whose-tools-a-message-runs)). The host now reads them from
the workspace's log:

- **By role**, where nothing else is set: the table in `packages/shared/src/tool-groups.ts`.
- **By a group** an owner or admin made: the setting `tools.group.<name>` holds its name and tools, and
  `tools.member.<person>` puts a member in it (a person's ID is written in hexadecimal there, since a setting's key is
  lowercase). A group that isn't well formed, or isn't there, leaves the role's tools.
- **Only an owner limits an admin or an owner.** The Pikibun server let admins make groups and refused them a group
  with an admin in it. A log's settings have one rule, that a key starting with `reserved.` is an owner's, so the
  same is said with two sets of keys: `tools.member.` counts only for members below admin, and
  `reserved.tools.member.` with `reserved.tools.group.` for admins and owners. The owner agreed to it, as a rule
  about what people may do. `pikibun mesh setting` sets them, as any setting.

### What moved into the log, and what waits

| The Pikibun server's check | In the mesh |
|---|---|
| Sign-in, and which account a request is | The device key iroh proves, and its person's log |
| Membership and role | The workspace's log |
| A session's owner and its session roles | The session's record and grants on its host |
| Tool groups | The workspace's log |
| Which hosts a workspace's members may use | [An offer in the workspace's log](mesh-offers.md#a-shared-host) |
| Tickets: one action, one body, sixty seconds | Nothing replaces them: the request arrives on a connection iroh authenticated, and is decided as it arrives |
| The authorization callback, before and during a run | The host's own decision, from its logs, at every tool call |
| A message's admission, and the hour it lasts | Gone: the host gives each message an ID of its own, from the session, the sender and the request, so a request sent twice is one message. Nothing bounds how long after a message its run may use a credential |
| Archived and packed sessions | [The session's record on its host](#what-a-host-keeps-of-a-session) |
| Frozen and migrating sessions | Gone: [nothing moves a session to another host](mesh.md#what-went-with-the-pikibun-server) |
| A workspace's settings for transcripts, attached files, cache warming, automatic packing and the sessions that sessions start | [The workspace's log](#what-a-workspaces-log-sets-for-its-sessions) |
| Suspended accounts, test accounts | Gone: removing a member is the log's |
| Host commands granted to members, sessions on the host | [The host's own grants](mesh-host-settings.md#host-commands-for-other-members) |
| Network policy and repositories | [The workspace's log](mesh-repositories.md) |
| Pushes and GitHub | [The host's own credentials, and ones lent to the workspace](mesh-credentials.md) |
| Schedules and other sessions | [The session's host, for its own sessions](mesh-between-sessions.md) |
| Workspace extensions | [Offers in the workspace's log](mesh-extensions.md) |
| Sources | Gone: [not built](mesh.md#what-went-with-the-pikibun-server) |

## What a host sends

The Pikibun server shaped what a host answered before any app saw it. The host does that now, before anything
leaves it, with the same functions, so a reader's device is never sent what a reader may not see:

- **A view** (`apps/runner/src/mesh/views.ts`): secrets redacted, for the session's owner too; approvals left
  out; a sudo prompt only for the host's own person in their own session, who alone may answer it, with secrets in its
  command redacted (everyone else sees that the session waits); and a tunnel's link only for people who may write, the others getting its bare address
  (`packages/shared/src/redaction.ts` and `tunnel.ts`).
- **The latest 50 entries of each conversation**, and earlier ones by the `entries` action, as the host already does
  for [the app on its own computer](local-views.md). An asker may ask for tool output in brief.
- **A file, the worktree's changes and an artifact** (`answers.ts`): their text redacted the same way, and marked
  where something was hidden.

## What a host keeps of a session

A Pikibun server kept a row for each session: its title, whether it was archived, how it showed tool output, and an
audit of who did what. In the mesh that record is its host's, in the file that already held the session's roles
(`mesh/sessions/<session>.json`, `0600`), and the host answers for it:

| Action | Who | What |
|---|---|---|
| `rename` | The session's owner, or an owner or admin of its workspace | A title of one line, at most 200 characters. It is the title every member is listed |
| `output` | The same | Brief tool output for everyone: once set, every view, page of entries and watch of the session is the brief one, whatever its asker asked for |
| `archive` | The same | Stops what the session is doing and takes its tunnel offline, then marks it archived. An archived session is still listed, read and watched, and takes no message, side ask, upload, rewind, restart or new title |
| `unarchive` | The same | Unpacks its files where they were packed, then lets it work again |
| `pack` | The session's owner | Packs an archived session's files, as its runner does it: a session that runs without the sandbox has none to pack, and says so |
| `sudo` | The host's own person, in their own session | The answer to a sudo prompt. A password is taken only where that person is the workspace's one member: anyone else who writes to the session would act with it |
| `tunnel` | Whoever may write to the session | Takes what the session put online offline |
| `translate` | Whoever may write to the session | A message's text in another language, by the model its reader names ([translations](runner-session.md)). Kept nowhere; an archived session takes none |
| `activity` | Whoever may read the session | The last 200 of what the host recorded: the session made, forked, named, renamed, archived, unarchived, packed, unpacked, its tool output changed, a session role given or removed, a sudo prompt answered or declined, a tunnel stopped, its pull request opened and what became of it; each with who did it and when |
| `connections`, `schedules`, `schedule` | Whoever may read the session, and for `schedule` whoever may write to it | [The sessions it started, the messages between it and others, and its schedules](mesh-between-sessions.md) |

A session role doesn't reach the first four: a member who was given the session's `admin` role may manage its roles
and not rename or archive it, as on a Pikibun server (`managesSession`).

**Proposed, for the owner**: that an archived session is still read by every member (a Pikibun server's was too);
that archiving stops a session's work, which a Pikibun server didn't do itself; and that a sudo password needs a
workspace of one member, where a Pikibun server asked for the person's private workspace. A host also tells its
runner so (`ownerPrivate`), which a person's [personal sessions](mesh-personal-sessions.md) always are.

What a host records is its own and nobody else's: it isn't signed, isn't in any log, and goes with the host. A
member reads it to see what happened; nothing decides by it.

The record holds three more things, which a session's summary carries to every member's app:

- **A title its host gave it.** A session started with `name` is named once, from its first message that isn't a
  command: the host asks the session's own model for a title of at most six words and keeps it, unless a person
  named the session first. The app asks for that, as it asked a Pikibun server.
- **The pull request it opened.** Where a push of the session's opened a pull request on github.com, or found the
  open one of its branch, the host keeps its address and number, and asks GitHub what became of it at most every
  five minutes while it is open, when the workspace's sessions are listed: a draft, open, merged or closed.
  A pull request opened without `git_push` (with `gh`, `glab` or `az`, or on the forge's own page, after a plain
  `git push`) is found by the session's own branch, which no other session has: while the session has no open one,
  the host asks each of the workspace's repositories it holds a credential for, when the sessions are listed, once
  after each change of the session's activity and every five minutes while it works. Once it stops, the waits
  between looks double from five minutes, and end a day after its activity last changed, whether the looks failed or
  found nothing: that finds one a person opens after the agent finished, in about ten requests a repository. An open
  one is taken before a merged or closed one, and one from a fork never. One already merged or closed when it is
  found replaces the one kept only where it is a newer one of the same repository, or the same one in a new state. A session whose activity last changed over a week before the
  host started isn't asked about until it changes again.
- **Which session started it**, for one an agent or a schedule started.

A session is also started **from another's conversation**: a request to start one may name a session of the same
host and an entry of it (`fork`), and the new session then begins with that conversation up to the entry. Whoever
asks must read the first and may start sessions on the host; the new one is theirs.

**Proposed, for the owner**, each as a Pikibun server did it or as near as a host alone can:

- A title costs one call to the session's own model, with the host's sign-in to that provider, and nobody is
  asked first. It was so with a Pikibun server too, whose hosts wrote the titles.
- A host asks the forge about a pull request only when someone lists the workspace's sessions, and then at most every
  five minutes; a Pikibun server asked on a timer of its own, whoever was looking. So a pull request merged a
  minute ago may still show as open, and one nobody looks at is never asked about.
- Whoever may read a session and start one on its host may fork it, and reads its conversation up to the entry in a
  session of their own: a viewer, who starts no session, can't. A fork that fails is left archived, with what
  failed in its activity.

## What a workspace's log sets for its sessions

Five settings a Pikibun server kept for a workspace are settings of its log (`sessions.<name>`,
`packages/shared/src/mesh-workspace.ts`), which its owners and admins write and every member reads. One that is
missing, or that a host can't read, is its default:

| Setting | Default | What a host does with it |
|---|---|---|
| `transcripts` | Full tool output | A session started where it says `brief` shows brief tool output from the start; its owner changes that for the session. A session started before isn't changed |
| `attachments` | 10 MB a file, from 1 MB to 50 MB | Refuses an attached file that says it is larger |
| `cache-warming` | `idle` | Tells the session's runner how to keep its models' prompt caches warm: `idle`, `streaming` or `off` |
| `packing` | On | Packs a session a week after it was archived, as its owner, unless this is off. It looks once an hour, at ten sessions at most, and tries a session that can't be packed once until it starts again |
| `child-sessions` | Their own models | Nothing yet: a session of the mesh starts no sessions |

**Proposed, for the owner**: a Pikibun server could send a whole transcript, with **Load latest messages first**
off. A host of the mesh always sends the latest entries of each conversation and the rest in pages, since a whole
transcript may not fit an answer, so that setting can't be turned off and says why.

A host has no settings of its own in the mesh yet, so nothing on a host turns cache warming off for it, as a Pikibun
server's host could.

## Requests with a body, large answers and streams

The endpoint's requests were one JSON message each way, 64 KiB and 1 MiB
([step 1](mesh.md#what-is-built)). Sessions need three more things, each bounded (`MeshEndpoint`):

- **A body.** A request is a line of JSON, and a `session` request that says so is followed by a second line, its
  body, of at most 1 MiB. The host reads the first line, decides, and only then reads the body: a stranger still
  makes a host hold at most 64 KiB a stream. A refusal is sent without the body being read, and reaches an asker
  who is still sending it.
- **A large answer.** A session's answer may be 24 MiB, which is what the relay allowed. Both sides move it in
  64 KiB pieces, since iroh's bindings take and return bytes as arrays of numbers
  ([What iroh costs](mesh.md#what-iroh-costs)); each piece gets 30 seconds to be taken.
- **A stream.** The answer to `session-watch` is lines of JSON, one frame a line: the view with its revision (or
  what changed since the revision the asker named), then each change as it happens, and a `ping` where there is
  nothing to send, at once and then after every 15 seconds without a frame. It ends with an `end` frame that says
  why: the asker may no longer read the session, the session couldn't be read, or the host is stopping. A host
  holds at most 8 watches for a connection, which leaves streams for its other requests. Each watch looks twice a
  second while the session works and every second and a half otherwise, and the session itself is read at most
  every 400 ms, however many watch it.

The decision is made again at every look, so a removal that reaches the host ends the watches of the member it
removed.

An asker ends a watch by stopping the stream, and stops waiting at once. The host learns of it at its next frame,
15 seconds later at most: iroh's bindings make a stream's stop wait behind the read in flight, which ends only when
something arrives. An asker gives up on a host that sends nothing for 45 seconds.

## What a host allowed that the merged log refuses

A host acts on its own copy ([decision 4](mesh.md#decisions)), so for as long as a removal hasn't reached it, it
goes on allowing what the removal ends. That can't be prevented. It is recorded:

- **The ledger.** For each hour, person, device, session and action it allowed, the host keeps how often and from
  when to when (`mesh/allowed.json`, at most 8,192 entries), for seven days: each request with its device, and,
  without a device, what was done for a person inside a session (`act:` and the permission it took), which is each
  request once more and every tool call of a message's run. A session an agent started, and what an agent's
  sessions tool did in another workspace (`reached:` and its action), also say whether that session runs directly on
  the host and why (`hostEnvironment`), and which workspace and session the agent asked from (`fromWorkspace`,
  `fromSession` and `fromTitle`) ([What the host records](mesh-between-sessions.md#what-the-host-records)).
  What agents did is kept a second time beside these, with a bound of its own and out of the review's reach
  ([Kept apart](mesh-between-sessions.md#what-the-host-records)).
  `pikibun mesh allowed --all` lists every entry of both, most recent first, with its fields.
- **The review.** Once its logs have changed, the host decides every entry of the ledger again, against the logs
  as they are now: after a sync, after a peer said a log changed, and before it next answers anything. An entry they refuse leaves the
  ledger (an agent's stays in the record of what agents did), and goes on the list if it was allowed after the change that refuses it was made. Only the logs are asked
  again: a session role is taken as it was, so taking one away lists nothing. A review that the logs changed under
  is done again before it counts as done: one that had decided an entry before a removal arrived and the next
  after it used to count for the logs as they ended, and left the first entry off the list, which a test showed
  once in CI.
- **The list.** `pikibun mesh allowed` shows it: who, from which device, in which session, what (and whether it left
  the sandbox or came from another workspace), how often and until when, with why the logs refuse it now (no longer a member, the role no longer allows it, the device was
  removed, or the session's owner left), the operation that says so, who signed that, and when it says it was made
  beside when this host learned of it. The host also says in its log that the list grew. `--forget` empties it;
  otherwise an item stays 90 days, and the list holds 1,024.
- **After, by whose clock.** Nothing orders a request against an operation that hadn't arrived: the rules read no
  clock, and the request is in no log. The time an operation carries is its author's word. The list uses it, for
  this one purpose and never to decide anything: an allowance counts as after a change if this host made it no more
  than five minutes before the time the change carries. A change that says it was made later than it arrived says
  nothing, and then everything the ledger holds for it is listed. The owner agreed to reading a clock here, for display
  only: the alternative is to list all seven
  days, which buries the minutes that matter under a removed member's ordinary work.

No freshness rule stops work: a host that reaches nobody goes on answering from the logs it has.

## What it replaced

For hosts and apps alike, the relay is iroh, a ticket is nothing at all, and the authorization callback is the
host's own decision. The relay, its tickets, the callback and the runner's HTTP form are deleted.

- **One thing carried over in name only.** The runner's methods take a ticket to say who asks. For a session of
  the mesh the host fills one in itself, with the person it decided for; nothing signs it and nothing checks one.
- **The runner's seam to a control plane is still in the code, and only its tests use it.** A session asks what
  it needs (who may do what, a credential, the network it may reach) through functions its host gives it
  (`RunnerConfig` in `apps/runner/src/session.ts`). Where one isn't given, the code falls back to asking a URL, as
  it asked the Pikibun server. No command starts a host with that URL: `RunnerRuntime` gives every function, and
  refuses the two the mesh has no answer for. The tests of the runner itself (`tests/runner*.test.ts` and others,
  39 files) still drive it through that URL against a stand-in, with tickets signed by a helper
  (`tests/helpers/tickets.ts`, `tests/helpers/runner-app.ts`). Moving them to the functions is a rewrite of those
  tests that changes nothing a host does, and wasn't done.
- **Backups and restores** are in the runner the same way, reached by its tests alone: step 7 gives them a place.

## What it doesn't protect against

- **A removed member, or a removed device, keeps what a host offers until that host hears** (decision 4). The list
  says what that came to, by the removing author's clock.
- **A run goes on for its sender while its sender may write**, whichever device sent the message. Removing a stolen
  device ends its requests on every host that heard; a message it already sent runs on until someone stops it.
- **In a session, a browser's key is limited only in time.** A host answers it whatever its person may do there.
  What else limits it is in the logs, not here: from a browser nothing counts that changes an owner or an admin
  ([proposed](mesh-browser.md#what-else-limits-a-browsers-key-proposed)). So a script in an owner's page still
  starts, reads and steers every session its person may, for as long as the page is open. Of its person's own
  hosts outside a session it asks only what a browser needs (#750, in the same part).
- **A member may ask as much as they like.** Nothing limits how often a member's device asks a host it may ask,
  beyond the endpoint's streams and connections.
- **A host's own person reads everything on it**: the sessions, their files and this ledger are files of theirs.
- **A modified host skips all of it** for what it runs itself
  ([What it doesn't protect against](mesh.md#what-it-doesnt-protect-against)).

## What is built

- **The requests** above, parsed strictly on both sides (`packages/shared/src/mesh.ts`), and the endpoint's bodies,
  large answers and streams.
- **The rules** for sessions and tool groups (`packages/shared/src/mesh-sessions.ts`), and the host's decision from
  them (`MeshSessions`).
- **The mesh's sessions on a host** (`RunnerRuntime`): the runner that served the Pikibun server's, with the
  host's decision in place of the authorization callback, and the host's own answers for credentials, the network,
  extensions, other sessions and schedules. Every host that `pikibun connect` or the app starts serves them.
- **Session roles, sharing a host, and the ledger with its list.**
- **A session's record on its host**: its title, brief tool output, archiving, packing, the sudo prompt, a tunnel
  taken offline, and what the host recorded of who changed it
  ([What a host keeps of a session](#what-a-host-keeps-of-a-session)). Checked between hosts on one computer: who may
  rename and archive, and that a session's `admin` role may not; that an archived session is read and takes no
  message; that brief output is what everyone is sent; and, in the Linux sandbox (`tests/mesh-git.test.ts`), that
  a packed session's files aren't read until it is unarchived, after which they are. A sudo prompt shown to
  the host's person alone, answered, declined, and refused a password once someone else is in the workspace is checked
  too (`tests/mesh-app.test.ts`). Not checked: a tunnel that was online when it was stopped.
- **A workspace's settings for its sessions**
  ([What a workspace's log sets for its sessions](#what-a-workspaces-log-sets-for-its-sessions)). Checked: each
  default and each unreadable value; that a collaborator's change changes nothing; a session started brief; a file
  refused for its size; what a host tells a runner of cache warming; and, in the Linux sandbox with the host's clock
  moved, a session packed by its host eight days after it was archived and not after six, nor where the log says
  no. Not checked: that a runner told `streaming` or `off` warms differently, which is the runner's own and has its
  own tests.
- **`pikibun mesh`**: `share` and `unshare`, `sessions` (this host's, or with `--host` a member's, asked over iroh),
  `allowed`, and `setting` for a workspace's settings.

Checked by `tests/mesh-sessions.test.ts`, between hosts on one computer with no relay, on Linux and macOS. On
Windows only the requests, the rules, the ledger and the endpoint's part run: the others start sessions on a host
without the sandbox, which CI's Windows job runs nowhere else, and the one run that tried them there hung without
saying where. What was checked: a member starts a session on
another member's host, sends it messages and watches the answers arrive; each role is refused what it may not do; a
secret is hidden before a view, a file or earlier entries leave the host; a tool group set in the log stops a
sender's tool; a session role adds and is taken away; a removal that a host hasn't heard of changes nothing there,
and once it arrives ends the removed member's watch and puts what they were allowed since on the list, with nothing
from before; a device is answered once the host knows it and no longer once it is removed; a host goes on answering
with its workspace's owner gone; and a connector serves these sessions with no Pikibun server reached. A 3 MiB
answer and a 700 KiB body cross whole. Each of six checks was removed in turn to see a test fail for it.

Not checked: two computers, a relay, and a large answer over a real link. The measurements in
[the mesh](mesh.md#what-was-measured) are what is known about those.

## What the owner confirmed

Six choices of this step were the owner's to make, and they agreed to each as built:

1. A shared host is a list on the host until step 6 makes it an offer in the workspace's log, which
   [it now is](mesh-offers.md#a-shared-host).
2. Tool groups are workspace settings, and only an owner limits an admin's or an owner's tools.
3. The list of what a host allowed reads a clock, for display only, with five minutes' margin.
4. A session whose owner is no longer a member answers nobody.
5. A message a removed device had already sent runs on while its person may still write; only the device's new
   requests are refused. Its owner stops that work from another device.
6. A browser's key is limited only by the time its enrolment says, until step 5 says what else limits it. The
   first half of part 5d proposes what, for the owner to confirm
   ([what else limits a browser's key](mesh-browser.md#what-else-limits-a-browsers-key-proposed)).

## Not built

- **Moving a session to another host.**
- **Deleting a session.** One is archived, and its files packed.
- **A bound on how long after a message its run uses a credential** (the Pikibun server's admission lasted an hour).
- **A host that became another person's device** keeps the sessions it started before under the person it was.
- **An agent that reads its workspace's room**: [decided, not built](rooms-and-agents.md#what-the-agent-is-given). A
  session started from a mention in the room is built.
- What each later note lists: [a host's settings](mesh-host-settings.md#not-built-not-checked),
  [between sessions](mesh-between-sessions.md#not-built-not-checked), [credentials](mesh-credentials.md),
  [extensions](mesh-extensions.md), and [what went with the Pikibun server](mesh.md#what-went-with-the-pikibun-server).
