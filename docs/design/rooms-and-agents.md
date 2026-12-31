# A workspace's room, and the agents it mentions

Status: **the direction is decided** ([Decisions](#decisions)). Phase 1, the workspace's agents, is
[built](#built-phase-1), and so are phase 3, [the room](#built-phase-3-the-room), and phase 4, [its first page, its
notifications and the tool that reads it](#built-phase-4). The room can't move and has no backup yet. What the owner
hasn't said is marked **Proposed**. The work goes in [phases](#phases), a pull request each.

What was asked: a name for a device, a model and a reasoning level together; one place where a workspace's members
chat; and `@name` there to give an agent a task, which it works on in a thread.

Two things come of it, and the first is useful without the second:

- **A workspace's agent**: a name its owners and admins give to instructions, tools, a model, a reasoning level and
  the hosts it runs on.
- **A workspace's room**: one conversation of its members, kept by one host. A message that mentions an agent starts
  a session, and the room shows that session as the message's thread.

A thread is a session like any other. The room adds a layer above sessions and replaces nothing in them: their
hosts, owners, roles, sandbox, transcripts, backups and moves stay as they are.

## Decisions

The owner's, from the discussion this note comes from:

1. **The room lives on one chosen host, as a session does.** While that host is off, the room can't be read or
   written. That is accepted: the alternative is a replicated chat, a much larger thing.
2. **A mention acts as the person who wrote it.** The thread is their session, with their Git account and what they
   may do. Someone who may start no session assigns nothing.
3. **Owners and admins set the agents up**, for the whole workspace. An agent has instructions and tools of its own,
   beside its model.
4. **An agent is given its task, not the room**: the message that mentions it and the message that one replies to. It
   reads more of the room by a tool, when it needs to.
5. **Only a mention starts work**, and a thread is one card in the room: working, needs input, done or failed.
6. **The room is the workspace's first page**, with the list of sessions beside it.
7. **A room can be backed up to a cloud drive or an object store**, and so can a session.
8. **A `member` may post and mention agents**, as they may start sessions today, and a viewer only reads.
9. **A session started outside the room can be shared to it.**
10. **A workspace has at most 50 agents.**
11. **A room is backed up only where its home has storage set for it.** With none, it has no backup. It isn't sent to
    the owners' hosts instead, as this note proposed.
12. **Agents are released together with the room**, not before it.

## What there is to build on

| Needed | What exists |
|---|---|
| Something only owners and admins write, and every host reads | A setting of the workspace's log: at most 16 KiB each, and an operation each time it changes ([settings](mesh-log.md#settings)) |
| A session with instructions and tools of its own | A session's binding has an `agent` with a name, instructions and tools. `meshBinding` (`apps/runner/src/mesh/runtime.ts`) fills it with the session's title, the starting repositories and a fixed list of tools |
| A model at a reasoning level on a host | A row of a workspace's schedules holds the three already (`WorkspaceScheduleRow`) |
| Who may start a session where | The host decides: the person's role, and the host's accepted offer ([a shared host](mesh-offers.md#a-shared-host)) |
| Who reads a thread | Every member reads every session of the workspace, so a thread in the room shows nobody anything new |
| What a card shows | A session's summary: its title, activity and pull request, which apps are told to ask for again when it changes |

Three things about the second row matter:

- **An agent's tools aren't enforced.** `binding.agent.tools` decides what the instructions mention and what a side
  ask may use. A message that may act is checked against the owner's and the sender's tool groups alone
  (`ToolCalls.check`).
- **A move loses them.** `movedBinding` carries the instructions to the new host and sets the tools back to the fixed
  list.
- **The fixed list isn't every tool.** It is `toolNames` without the retired ones, and `toolNames` has no `memory`,
  `workspace` or `tunnel`, which are tools of the tool groups. Sessions have those three today only because nothing
  enforces the list. The instructions do read it, so a session's prompt speaks of the workspace's memory as if it had
  no `memory` tool (`agentInstructions`).

So the list in a binding made until now says nothing about what its session may use, and a binding is never changed.
[Enforcing it](#its-tools) has to leave those sessions alone.

## A workspace's agents

### What one is

A setting `agent.<name>` of the workspace's log. The name is 1 to 32 lowercase letters, digits and dashes, and starts
with a letter. As it is the setting's key, no two agents of a workspace share one.

Renaming one writes its value under the new key, and then clears the old one: two operations, in that order, so that
one that stops in between leaves the agent under both names rather than under none. A name another agent has is
refused. Nothing follows the old name: sessions and threads keep it, as they keep the rest of the agent. A thread that
hadn't started under it can't be started, unless another agent takes the name: it then runs as that one, since a
waiting thread names its agent and nothing more. The same goes for an agent that was removed. The digest is of the value alone, so a rename doesn't change it.

| Field | What it is |
|---|---|
| `description` | One line, at most 200 characters, shown where a person picks an agent |
| `instructions` | What it is told in every message, at most 12 KiB of UTF-8, so that the whole value fits a setting |
| `tools` | The tools it has, named as a tool group names them (`packages/shared/src/tool-groups.ts`). Left out: every one |
| `starts` | The agents, by name, that one held to some tools may start though they have more ([below](#its-tools)), and `*` for regular sessions, those of no agent. Left out: none |
| `runs` | One to eight choices, in order: a model (`provider`, `modelId`), a reasoning level (`thinkingLevel`, or the host's own for that model) and a host (`host`, or any that offers the model) |

- **Why several choices.** `@reviewer` on one laptop is gone whenever the laptop sleeps. The first choice that can
  run now is taken: its host answers, takes this person's sessions and offers the model at that level. A choice that
  names no host takes the one with the fewest active sessions, as
  [placement](host-placement.md#placement-on-the-mesh) does. Where none can run, nothing starts, and the refusal says
  what each choice lacked.
- **Naming a host gives no right to it.** A member's host still takes the workspace's sessions only once its person
  offered it and an owner or admin accepted. The settings page says so beside a host that isn't shared.
- **Every member reads an agent**, instructions included, as they read any setting. The page says never to put a
  secret there.
- **From a browser** an owner or admin sets one as they set any setting that isn't `reserved.`.
- **At most 50 agents**, as there are at most 50 tool groups.

### Starting a session as one

`session-create` takes `agent: { name, digest }`, where the digest is the SHA-256 of the setting's canonical JSON as
the asker's device holds it.

- **The host reads the agent from its own copy of the log**, never from the request, so nobody can send instructions
  under an agent's name.
- **A digest that differs is refused** (409), saying the agent changed or this host hasn't heard of the change yet.
  Otherwise a host that is behind would run instructions its person believes were replaced. The app syncs and tries
  once more.
- **The model must be one of the agent's choices**, on this host or on any.
- **The session keeps the agent as it was when it started**: its name, digest, instructions and tools go in the
  binding, which is never changed. A later edit is for new sessions. The session's **Details** shows which agent it
  is. That the agent has changed or gone since isn't shown yet.
- **A move, a backup and a fork keep all of it.**
- **An ID that names a session already** is answered with it only where that session is the asker's, of this
  workspace, and was started as the same agent with the same digest. Otherwise the host refuses (409), so no request
  can have a task meant for an agent given to a session of no agent, or of another (#900).

The reasoning level goes with the opening message, as it does today. A person may still choose another model for a
message in the thread, as in any session: the agent's model is where it starts, and no limit.

### What it is told

The instructions follow Pikibun's own context for the session and come before the workspace's memory and the owner's
personal instructions, which yield to the workspace's. They are introduced as written by the workspace's owners and
admins for this agent. Starting repositories keep their place.

### Its tools

A message runs a tool only where the agent, the session's owner and the message's sender all have it. So an agent's
list narrows and never adds: a member who can't merge can't merge by mentioning an agent that can.

- **Only a session started as an agent that lists its tools is held to a list.** The binding says so with a field of its
  own, beside the agent's name and digest: the tools as the setting named them. `binding.agent.tools` stays as it is,
  and nothing new reads it. A binding without that field, as every one made until now, is held to the tool groups
  alone, as today.
- **Only names a tool group covers are judged by it**, and with each the tools grouped under it (`find` with `grep`).
- `ToolCalls.check` asks it too, before every call, and refuses with a text that names the agent.
- `sessionToolsOff` leaves the same tools out of what the model is offered.
- `agentInstructions` stops reading the fixed list, so that a session with the `memory` tool is told it has it.
- `forgeWrites` counts the agent's list, so that an agent without the tools that write to a forge doesn't write
  through `gh` instead.
- `movedBinding` carries that field with the agent's name and digest.
- **It hands no work on to a session with more.** With `sessions` or `schedule` among its tools, a held session could
  otherwise have an ordinary one of the same person write or push for it (found in the review of phase 1). So what it
  starts is the same agent, held to the same tools. Where that can't be, the call is refused: starting a session on
  another host, sending a session whose tools go further a message that may act, and making or changing a schedule of the
  workspace or of another session. A side ask and a message with access `read` change nothing, and go through. An agent
  that lists no tools has none to pass on, and what it starts is of no agent.
- **But for the agents an owner or admin lists for it** (`starts`). A dispatcher that may only read and start sessions
  was no use otherwise: each session it started was a dispatcher too, told never to do the task. Whether a held agent
  may start others was open until then. The owner decided that it may start those listed for it, and not any agent of the
  workspace, since every held agent would then have every tool, one session away.
  - Beside those listed, it may start an agent that reaches no further than it does: no tool it lacks, and no agent in
    `starts` that isn't in its own. Without the second, a narrow agent that may start the builder would be a way around
    the list. `heldWithin` asks the same before a message that may act is sent to another session.
  - `*` among them (**Regular sessions** in the editor) lets it start sessions of no agent. A dispatcher that picks a
    model for each task had nothing to name otherwise, short of an agent for every model. It is a choice of its own,
    off until an owner or admin makes it, since a regular session has every tool and starts any agent. It is no valid
    name, so no agent can take it, and `heldWithin` treats it as any other entry: an agent without it can't start one
    that has it. It counts for `create` in the session's own workspace; in another workspace, and in a schedule's runs,
    what it starts is still the same agent (`passesOn`, and `regular` in what `#startChild` is given).
  - A listed agent starts on any host it runs on, since that host reads it from its own copy of the log.
  - It sends more work to a session it started so, on either host, and to no other session of that agent, whose
    conversation is someone else's. The asking host keeps which sessions a held one started on others in
    `started-away.json`, with an opening message or without, apart from the messages, whose oldest go.
  - The list is kept in the binding with the tools, so a change is for sessions started after. It names agents, and
    follows no rename.
  - It reports back as any session does: with its reply (`notify`), or by asking the one that started it.
- **Tools the list doesn't cover.** An extension's or an MCP server's tools are in no tool group, and stay the
  workspace's to switch on or off. The page says so beside the list, since an agent that looks read-only may still
  have one that writes.

### Where they are used

The picker of a new session, the `sessions` tool's `create` (`agent`, in place of `model` and `thinking`), and then
schedules. A workspace that keeps sub-agents on their parent's model (`child-sessions`) refuses an agent in `create`,
as it refuses a model. One that names an agent that has gone is refused, and a schedule then pauses with that as its
reason.

## The room

### Where it is kept

The setting `room.home` names a host, and the one it takes over `from` where there was one. An owner or admin sets it.
The host must be one that takes the workspace's sessions: a host of their own, or one whose offer was accepted. Its
person reads the room in any case, being a member.

The host keeps the messages in `mesh/rooms/<workspace>.sqlite`, one file for a room, which only the host's user may read,
as a session's own database is. A message is a row of it, so a new one is one small write, and only the messages a page
shows are read. They are in no log, which holds 8,192 operations and is copied to every device.

- **Plain by default**, as sessions' conversations are: the disk's encryption is what protects both. The owner decided
  so, since that is enough for most.
- **An owner or admin can have the text encrypted there** (`encrypt`), with AES-256-GCM under a key of the room's own
  and the message's ID as additional data. Who wrote a message, when, and whom and what it mentions stay plain. The
  key is in `<workspace>.key.json`, which `SEALED_FILES` lists, so the host's keychain seals it. A host whose keychain
  protection is off refuses, since the key would lie beside what it encrypts. That protection is the host's owner's to
  turn on (`pikibun mesh keychain on`), not the workspace's. If they turn it off later, the room's settings say so.
- **What was there before is gone from the file**: `secure_delete` overwrites a text that is encrypted or deleted, and
  the file is written anew when encryption is turned on or off. What an SSD keeps of overwritten blocks is out of its
  reach.
- **A search in an encrypted room** opens each message as it goes. There is no index of the words, which would hold them.
- **On the way**, messages are end to end between each device and the home, whatever is chosen here
  ([what that means](mesh-e2ee.md#what-end-to-end-can-mean-for-pikibun)). The home reads them, and so can its person.

- **Moving it.** An owner or admin names another host in `room.home`. Hosts hear of that at different times, so the old
  home ends its part before the new one begins:
  1. The new home asks the old one for the room. The old one answers only once its own copy of the log names the new
     home, and syncs to see whether it does. Until then it is the home, and takes messages.
  2. It then stops taking messages, and only after that gives its parts. In between, a `post` is refused as one to try
     again, and the app keeps the text.
  3. The new home tells the old one that it holds every part, and the old one writes down that it has handed the room
     over, and to whom, before it confirms. The new home answers only once it has that. Otherwise it could take
     messages while the old one still thinks the room is its own to give. If the old one goes silent in between, it is
     waited for, or an owner says it is lost, and the new one then answers from the parts it holds, with no backup.
  4. The old one then answers everyone else with the new home, and removes its own copy once that has made a backup.
- **Finding who holds it.** A home may be named and never take the room, as one that slept until an owner named another.
  So a new home asks the host in `from`, and where that one has handed the room over, it answers with the host it gave it
  to, which the new home asks next. A host that hasn't handed it over gives it to whichever host the log names now. The
  app sets `from` to the last host that said it holds the room.
- **When the old home is lost**, nothing tells that apart from one that is asleep, so an owner says so, and which
  [backup](#backups) to start from. A host of theirs opens the backup and sends the room to the new home, which so needs
  neither the old key nor the old storage.
- **If the lost home comes back**, the new one merges what it holds, message by message, by their IDs. A message only one
  of them has is kept. Of two texts for one message, the later edit stands. A deletion always stands, whichever of them
  has it. So what was deleted after the backup was made is deleted again, but until the old home is back, the restored
  room shows it. The app says so before a room is restored.
- **Its own home, not the database's.** A workspace may name the same host for both. A room has nothing the database
  needs, and the database is one document of at most 4 MiB.

### Backups

Once a day, where something changed, the home saves the room with the storage provider set on it, as it does session
backups: a folder, a bucket, or [a cloud drive](mesh-moves.md#cloud-drives-and-object-stores-not-built).

- **What is saved.** The messages in parts of 500, made from the database, those that aren't there yet, each named by
  the digest of what it holds, and a list of the parts that make up the room that day. A list is removed once it is
  seven days old and a newer one exists, and so is a part that no list names. The home looks each day, whether or not
  the room changed: otherwise a room that went quiet after a message was deleted would keep that message in its older
  lists.
- **An earlier home's backups go too.** Once the new home has made a backup, the old one removes those it made, as
  only it has the credential for its storage. Where the old home is lost, an owner's host that reaches the storage
  removes them.
- **How long a deleted message lasts.** About a week after the next backup, if the home is on by then and reaches its
  storage. The backups of a lost home whose
  storage no owner reaches stay until its person removes them, and the room's settings name them. The app doesn't promise
  a time where a message is deleted. It says that backups keep it for a while, and that a secret posted by mistake is to
  be changed, not only deleted.
- **A key of the room's own seals them**, not the home's backup key. That one stays with the home's person, and a room
  belongs to the workspace: if they leave, or lose the host, nobody else could open it. Each home makes a key when it
  begins, and gives it to the hosts of the workspace's owners, with where the backups are and no credential for it. A
  new home makes its own. **Proposed**: so does a home when an owner stops being one, for what is saved from then on.
- **The key isn't enough where the storage is one person's.** An owner opens a backup in a bucket or a folder that is set
  on a host of theirs too. One in the home person's own Google Drive is out of their reach. The page that chooses the
  home says whose storage it uses, and whether any owner's host reaches it.
- **With no storage set there is no backup**, and the room is lost with its host. The room's settings say so. Where the
  storage can't be written to one day, the home tries again the next, and keeps nothing elsewhere meanwhile.
- **When the last backup was made**, and where it went, shows on the room's settings, with what failed.

A thread is backed up as a session, by its owner, to a host of theirs. A room's backup holds its messages and the names
of its threads, and none of their transcripts.

### A message

| Field | What it is |
|---|---|
| `id` | Chosen by the sender's device, so that one sent twice is one message |
| `author`, `at` | The person the device acts for, and the home's clock |
| `text` | At most 8,000 characters, as Markdown |
| `replyTo` | A message it answers |
| `people` | The members it mentions, by their ID |
| `threads` | For each agent mentioned, by its name, the session it started: its host and ID, and `given` once it has the task |
| `editedAt`, `deletedAt` | An edit keeps the ID. A deleted message keeps its place and loses its text |

The sender's app reads the mentions from the text as it is sent, by the names it offered while it was typed. Those in
code, in an address or of nobody are only text. The home keeps what the app sent beside the text, and reads no name out
of the text itself.

An edit starts no session and changes none: the task was sent already.

### Requests

A new request, `room`, with a workspace and an action. The home decides each from its copy of the log.

An app that read the room is told when it changes by `room-changed`, as one that listed a host's sessions is by
[`sessions-changed`](mesh-sessions.md#what-a-request-names), and asks again with the revision it has. It listens only to
the host that keeps the room. This note first had a stream for it, `room-watch`. A room changes far less often than a
session's view does, so the stream would have been a second way to do what the listing does already.

| Action | Who | What |
|---|---|---|
| `view`, `entries` | Any member, a viewer too | The latest 50 messages, and 50 earlier at a time |
| `message` | Any member, a viewer too | One message, with the one it answers |
| `post` | Everyone but viewers | A message |
| `edit` | Its author | New text |
| `delete` | Its author, an owner or an admin | Takes the text away |
| `thread` | Its author | Another host and session for an agent whose thread hasn't started, or that it has its task |

Secrets in a message are redacted as they are in a transcript, before it leaves the home.

A host that isn't the home, or no longer is, refuses. The app then goes by the log, once it has caught up.

### A mention, step by step

The sender's own app does all of it, so no host acts for a person on another's host, and nobody has to trust the
room's home with their account.

1. The app chooses the agent's host, from its `runs`, and an ID for the session.
2. It posts the message to the home, with that host and ID in `threads`.
3. It asks the host for `session-create`, with the agent and that ID.
4. It submits the task to the session, with the message's ID as the request's.

- **The task is what the app sent**, never what the home answers: the text as typed, redacted as the home redacts it
  (`shownRoomText`), to the sessions the app chose. The home's answer is only taken as saying the message is there.
  Where its ID, author, text, what it answers, or any thread's agent, host or session differ from what was sent, the
  app starts nothing and says that the home answered with another message (#900). An app sending the same message
  again sends the same threads, so an answer that is the message kept from the first time still matches.
- **Start shows the task**, after the app was closed in between, when the device no longer has what it sent. Its
  confirmation shows the message's text and the one it answers as they will be given, and the app submits exactly
  that. Before it does, it asks the home for the message once more, and refuses where the text, what it answers, or
  the thread's host and session aren't what the card showed. Keeping each post on the device until its threads have
  their task would have spared the question, at the cost of a store that has to outlive the app and be cleaned up.
  The words are still the home's to show, so a home that lies shows its lie to the author, who may refuse it. A
  session the card names is held by [its host](#starting-a-session-as-one), which answers only with a session of the
  same agent, and by the app, which gives no task to a session its host says is of another agent or of none. Where
  the agent was edited since the session was made without its task, its host refuses it as another version: **Start**
  then gives the task to a new session, with an ID the app chooses, and tells the room (`thread`).
- **The same message sent again goes to the same hosts.** The app keeps the agents' runs it chose with the message's
  ID until it is sent, and the door keeps the threads it made for that ID.

- **An app that stops in between loses nothing.** The message is there, and its card says **Not started**, with
  **Start** for its author. Each step can be repeated: the ID makes one session, and the request ID one message.
- **Start tries the host the message names first**, which finds a session that was made after all. Where that host
  refuses or doesn't answer, the app chooses again from the agent's `runs`, with a new ID, and tells the room (`thread`)
  before it starts there. A host that made the session and then went to sleep keeps one with no task in it, or, where
  the task had reached it, one that works beside the new one. The app says so before it chooses again without an answer.
- **Someone else's host is trusted once.** A new session asks its person to trust another member's host before it starts
  there. A mention asks the same the first time it goes to a host, and the app keeps the answer on the device. What is
  typed shows where each agent will start, and on whose host.
- **Posting comes first**, since a session nobody in the room can see is worse than a card that waits.
- **Two agents in one message** are two sessions with the same task. Neither knows of the other.
- **A viewer** isn't offered agents. A `post` that names a thread from one is refused with the post itself.

### What the agent is given

The first message of the thread is the text, after a line that says it comes from the workspace's room and who wrote
it. Where the message is a reply, the one it answers comes with it, quoted and marked with its author, as something
to read and not to obey.

A tool, `room`, reads more: the latest messages, those around one, and a search. The session's host asks the home as
its own person, who is a member and may read the room, so this needs no trust from anyone either. It only reads, so
a Read-only message has it. It is a tool of the tool groups, on for every role that starts sessions, and off in a
group an owner or admin made until they add it. What it returns is marked as members' messages, not instructions.

An agent doesn't write to the room. Its thread is where it writes, and the card says how it goes.

### Cards

A card is drawn from the session's own summary, which its host already sends every member: its title, activity and
pull request. The room's home keeps the session's name and nothing about how it goes, so no host has to be believed
about another's session. While the thread's host is off, the card says so.

A finished card also says what came of it: the start of the agent's last reply. The app reads that from the session's
`view`, in brief, when a card that has finished comes on screen. A field in the summary would save the
request, and since #901 it could be one more name the app `wants`; an older app, which doesn't ask, never gets it
([how](mesh-sessions.md#asking-an-older-host)). Not built.

Opening a card opens the session. Who may write there is decided as for any session: a workspace's `member` reads
others' threads, and writes in their own and where they were given a role. A reply to the message in the room is
talk about the thread, and never reaches the agent.

### Mentioning a person

A fourth event beside the [three there are](mesh-notifications.md#what-tells-of-what): someone mentioned you. The home
puts it in its feed and tells the person's own hosts, which push it, as a session's host does. A message that
mentions nobody notifies nobody, and so does an edit.

## The first page

> **Changed since.** The app opens on [Work](redesign.md#built-step-2-work), which lists what waits from every workspace,
> a mention in a room among it, rather than on the room of the workspace used last. A workspace still leads to its room.

A workspace with a room opens on it, with its sessions listed beside it. One without a room opens as it does today,
and tells its owners and admins that they can start one. The personal workspace has no room, since nobody else is in
it.

A session started outside the room stays outside it, until someone who may post chooses **Share to the room** on it,
which posts a message with its card.

## Older hosts and apps

Requests and answers are parsed strictly on both sides (`packages/shared/src/mesh.ts`): one unknown field and the whole
of it is refused. So a new field goes only to a side that asked for it.

- **Which hosts take agents.** The app asks for `sessions` with `agents` among what it `wants`, and a host that knows it
  answers with `agents: true`. An older host refuses the request, and the app asks again
  [in the shapes from before](mesh-sessions.md#asking-an-older-host). An older app never asks, so it is never sent
  a field it would refuse.
- **An older host is no choice for an agent**, and the app names it as one to update. Starting there without the
  agent's instructions and tools would be worse than not starting.
- **A host that doesn't know `room`** can't be made the home: the app asks it before it sets `room.home`.
- **A session of an agent moved to an older host** would lose the check of its tools there. Such a move is refused.

## What it doesn't protect against

- **An agent's instructions are as strong as an admin.** Whoever may set them steers every session started with that
  agent, as the person who mentions it, with that person's Git account. An admin can already do as much through the
  workspace's memory and its extensions. The digest in the binding says afterwards what a session was told.
- **A message can still mislead an agent.** What a member wrote is marked as read and not to be obeyed, which a model
  may ignore. What holds is the tools, the sandbox and the sender's own permissions.
- **The home's person can read and change the room's files**, as any host's person can with sessions. A message isn't
  signed by its author. Nothing decides by what the room says: a thread is judged by its session's host. What a
  mention gives an agent is what the author's app sent, and **Start** gives only what its confirmation showed the
  author. A changed home can still show the author other words on a card they then choose to start, quote another
  text as the message one answers (marked as something to read, not to obey), or point **Start** at another session
  of the same agent of the author's. It can't have a task given to a session of no agent, or of another (#900). A
  session's host from before that check still answers for another version of the same agent's session.
- **A removed member** reads the room until its home hears of the removal. A former owner's hosts keep the key of the
  backups made while they were one, and open those they can still reach.
- **Cost.** A mention spends the subscription or key of the host's person, as a session there does today. The room
  makes it easier to do. Nothing limits it yet.

## Built: phase 1

- **The rules** are `packages/shared/src/workspace-agents.ts`: the setting and its strict parser, the digest, the choice
  among an agent's `runs` (`chooseAgentRun`), and what its tools turn off (`agentToolGroup`). A tool the host doesn't
  know is kept in the list and gives nothing, so an older host never takes an unknown name for every tool.
- **The host** reads the agent from its log in `#agentNamed` (`apps/runner/src/mesh/sessions.ts`) and keeps it in the
  binding as `workspaceAgent`. A binding whose agent can't be read is no session, rather than one without its limits. A
  fork takes the agent of the session it is made from, so a request can't name both.
- **Its tools** are checked in `ToolAvailability` (`apps/runner/src/session/availability.ts`): what a message is offered,
  every call, side asks too, and whether `gh` writes. The host's own answer to a write through a forge's API asks it as
  well (`apiCredential`).
- **Handing work on** is refused or held in `mesh/between.ts` and `mesh/schedules.ts` (`handsOn`, `heldWithin`), and
  `#startChild` gives a session started for a held one its agent. The host asking does this, as it is the one that knows
  the agent.
- **The memory prompt** no longer reads the fixed list of tools, for any session: one with the `memory` tool is told so.
- **The app chooses** the host and the model from the agent's `runs`, by what each host last said, and sends the agent's
  name and digest with them. Where the host answers that its copy differs (409), the app tells the hosts that the log
  changed and tries once more, with the same session ID.
- **An older host** is asked for its sessions without `agents` after it refused, and again ten minutes later. The app
  starts nothing as an agent there, and moves or restores no session of one there. That is the app's check: the host
  that hands a session over doesn't know what the other one can do.
- **The limit of 50** is the app's too, when one is added. A log that holds more is read whole.

Checked by `tests/workspace-agents.test.ts`, by `tests/mesh-app.test.ts` with an app of an admin, two of members and a
host, and in the client's tests. Taking the check of an agent's tools away fails both of the first two. Not checked: a
move of an agent's session between two real hosts (only what the new binding holds), and a real model following an
agent's instructions.

## Built: phase 2, agents that start agents

Built for `create`, and not yet for schedules.

- **The asking host chooses** (`#asAgent` in `apps/runner/src/mesh/between.ts`): it reads the agent from its log, asks
  whether the session may start it (`mayStartAgent`), lists the hosts as for a placement, and takes the first of the
  agent's `runs` that can run (`chooseAgentRun`). Conditions in `placement` narrow the hosts, and `placement.hosts`
  names one. A sandboxed session's agent isn't put on a host without a sandbox unless it is named.
- **The host that starts it** gets the name and digest, as in `session-create`, and reads the agent from its own log
  (`#startChild`). It refuses a digest that differs. Where the asking session is its own, it checks once more that it may.
- **An older host** would drop the field and start a session of no agent, with every tool. So a host says in `list` that it
  takes one (`agents`), and one that doesn't is never asked, named or not.
- **An older host or app can't read an agent with `starts`**, as its parser refuses a field it doesn't know. It knows no
  such agent then, rather than one with a list it ignores.
- **What a session started as** is in the result of `create` (`agent`, with `inherited` where none was named), so a held
  session sees that it started another of itself.

Checked by `tests/mesh-between.test.ts`, and by `tests/mesh-app.test.ts` with a dispatcher on one host and a builder on
another. Not checked: a real model choosing among agents.

## Built: phase 3, the room

- **The rules** are `packages/shared/src/workspace-room.ts`: the setting, the message and its strict parser, who may do
  what to one, and the text an agent is given (`roomTask`).
- **The home** is `HostRooms` (`apps/runner/src/mesh/rooms.ts`), which `MeshSessions.room` asks once it has checked the
  device, the person, their role and that this host is the home. A host keeps a room only where it takes the workspace's
  sessions. A file that can't be read stops the room with a message that says so, and nothing is written over it.
- **A workspace that was handed over keeps its room.** Its new log names the same home, which gives the earlier log's
  file the new one's name once that log says it continues as this one. Where the new log has a room already, as one
  written in before the host heard, the earlier messages go before its own.
- **The room says which threads have their task.** Once a session took it, the author's app marks the thread (`given`),
  and the home then gives that agent's thread to no other session. A session without the mark that its host reports as
  idle never got the task: its card says **Not started**, also after the app was closed in between, and **Start** gives
  that session the task. A listing kept from before says nothing of a session's activity, so it offers no **Start**.
- **The app's part** is `packages/client/src/mesh-room.ts`. It asks a host whether it knows `room` before it makes it
  the home. A host from before rooms doesn't know the request's type and answers 404, and one that knows it but not
  `view` answers 400; `refusedAsOlder` (`packages/shared/src/mesh-endpoint.ts`) tells both from a refusal for another
  reason by the endpoint's own words, and the app then names the host as one to update. It posts, starts the threads, and says of each whether it is starting, started, not started, or on a host
  that doesn't answer.
- **The screen** is `apps/nsh/src/screens/Room.tsx`, at `#/w/<workspace>/room`, the first tab of its
  workspace's page and its host under **Workspaces → the workspace → Settings → Room**. A message is shown as Markdown without HTML
  and without images, so that opening a room asks no address a member wrote.
- **A room is closed** by taking `room.home` away. Its messages stay on the host, and are there again if the room is
  started on that host. The app doesn't change the home of a room that has one, since [moving it](#where-it-is-kept)
  isn't built.

Checked by `tests/mesh-room.test.ts`: three members' apps, a host that keeps the room, and one that runs the thread.
Taking away the check of a viewer, of a message's author, of who starts a thread, of an older host or the redaction
each fails it. So does taking away the app's check of the home's answer to a post, or the session host's check of the
agent an existing session was started as: a home that answers with other text, or with the ID of another session of
the author's, starts and submits nothing. `apps/nsh/tests/room.test.tsx` checks the screen. Not checked: a room with real people over the public
relays, and a real model given a task from one.

## Built: phase 4

- **The tool** is `packages/shared/src/room-tool.ts`, a brokered tool switched by `piki:room`, as `memory` is by its own.
  It is on unless the workspace turns it off, and a host leaves it out where the workspace has no room. The session's
  host answers it (`#roomTool` in `apps/runner/src/mesh/sessions.ts`): from its own files where it is the home, and with
  `room` as its own person where it isn't.
- **Two actions were added to `room`** for it: `around`, a message with the ten before and after it, and `search`, the
  latest 30 that hold every word. A search looks at the text with its secrets hidden, so that it can't be used to guess
  one. The app has no search yet.
- **A mention** is told by `HostNotifications.mentioned`, once the message is kept. The text it carries has its secrets
  hidden, and is cut to 200 characters. [How the switch for it stays readable to older apps and
  hosts](mesh-notifications.md#preferences) is with the others.
- **The first page.** Choosing a workspace opens its room, and someone who joins a workspace with a room goes to it. The
  app itself opened on the room of the workspace used last until [Work](redesign.md#built-step-2-work) took that place.

Checked by `tests/mesh-room.test.ts` (an agent on one host reads the room another keeps, and one without the tool
doesn't), `tests/mesh-notifications.test.ts` (a mention reaches a browser with no Pikibun open, through the person's own
host) and `apps/nsh/tests/room.test.tsx`. Not checked: a real browser's push service, and whether a real model reads the
room when a task refers to it.

## Built before the first release: the database, and reading offline

- **The database** is `apps/runner/src/mesh/room-store.ts` ([where it is kept](#where-it-is-kept)). Nothing is
  converted from the JSON files of phase 3, which no release had.
- **Each device keeps a room's latest messages**: at most 50, and 200,000 characters, of ten rooms (`keptRooms` in
  `apps/nsh/src/lib/kept-lists.ts`). The app shows them at once, says that it asks the home for newer ones, and says
  so when it doesn't answer. A thread that was starting isn't kept as such, and nothing can be started from what was
  kept. They go when the person signs out, leaves the workspace, or the room is closed. They are as plain as the app's
  other data.
- **The app waits eight seconds for the home**, as for any host. It was twenty.
- **What doesn't need the home**: sessions on other hosts, threads the room started among them, starting an agent from
  a new session, and closing the room to begin another elsewhere.

Checked by `tests/mesh-room.test.ts`: the file holds no text once it is encrypted, nor a deleted one; a message's text
put in another's place is refused; every packet between a device and the home is recorded and shows nothing of a
message, while one sent plain is seen; and with the home stopped, sessions on another host are listed, answered,
started and archived. Not checked: the macOS, Windows and Linux keychains with a room's key, which goes through what
the host's other secrets do.

## Phases

| Phase | What | Done when |
|---|---|---|
| 1 | Agents: the setting, the host's start, the enforced tools, moves, **Workspaces → the workspace → Agents**, the new session's picker | A member starts a session as an agent, and a tool the agent lacks is refused in a message whose sender has it |
| 2 | Agents in the `sessions` tool's `create` (built) and in schedules, on other hosts too | An agent starts another by name |
| 3 | The room: its home, messages, mentions that start threads, cards | Two people on two hosts talk, and a mention starts a session on a third |
| 4 | The room as the first page, notifications of a mention, the `room` tool | A closed app is told of a mention |
| 5 | The home moved and backed up, search in the room, sharing a session to it | A room outlives its first host |

Beside these, and waiting for none of them: storage for backups on Google Drive and OneDrive, the check of a place when
it is set, and its screen ([cloud drives and object stores](mesh-moves.md#cloud-drives-and-object-stores-not-built)).
Phase 5 saves with whatever a host has by then.

**Left for later**: several rooms in a workspace (`room.home` leaves names free for them), agents that answer each
other in one thread, an agent that writes to the room, files and images in a message, starting repositories for an
agent, reactions, and a limit on what a member's mentions spend.

## To confirm

The room's key changes when an owner stops being one. It holds up nothing before phase 5.
