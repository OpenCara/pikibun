# A workspace's room, and the agents it mentions

Status: **the direction is decided** ([Decisions](#decisions)); nothing here is built. What the owner hasn't said is
marked **Proposed**. The work goes in [phases](#phases), a pull request each.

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

## What there is to build on

| Needed | What exists |
|---|---|
| Something only owners and admins write, and every host reads | A setting of the workspace's log: at most 16 KiB each, and an operation each time it changes ([settings](mesh-log.md#settings)) |
| A session with instructions and tools of its own | A session's binding has an `agent` with a name, instructions and tools. `meshBinding` (`apps/runner/src/mesh/runtime.ts`) fills it with the session's title, the starting repositories and every tool |
| A model at a reasoning level on a host | A row of a workspace's schedules holds the three already (`WorkspaceScheduleRow`) |
| Who may start a session where | The host decides: the person's role, and the host's accepted offer ([a shared host](mesh-offers.md#a-shared-host)) |
| Who reads a thread | Every member reads every session of the workspace, so a thread in the room shows nobody anything new |
| What a card shows | A session's summary: its title, activity and pull request, which apps are told to ask for again when it changes |

Two gaps in the second row matter:

- **An agent's tools aren't enforced.** `binding.agent.tools` decides what the instructions mention and what a side
  ask may use. A message that may act is checked against the owner's and the sender's tool groups alone
  (`ToolCalls.check`).
- **A move loses them.** `movedBinding` carries the instructions to the new host and sets the tools back to all.

Both are harmless while every session has every tool. They have to be closed before an agent can have fewer.

## A workspace's agents

### What one is

A setting `agent.<name>` of the workspace's log. The name is 1 to 32 lowercase letters, digits and dashes, and starts
with a letter. As it is the setting's key, no two agents of a workspace share one.

| Field | What it is |
|---|---|
| `description` | One line, at most 200 characters, shown where a person picks an agent |
| `instructions` | What it is told in every message, at most 12 KiB of UTF-8, so that the whole value fits a setting |
| `tools` | The tools it has, named as a tool group names them (`packages/shared/src/tool-groups.ts`). Left out: every one |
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
- **Proposed**: at most 50 agents, as there are at most 50 tool groups.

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
  is, and says where the agent has changed or gone since.
- **A move, a backup and a fork keep all of it.**

The reasoning level goes with the opening message, as it does today. A person may still choose another model for a
message in the thread, as in any session: the agent's model is where it starts, and no limit.

### What it is told

The instructions follow Pikibun's own context for the session and come before the workspace's memory and the owner's
personal instructions, which yield to the workspace's. They are introduced as written by the workspace's owners and
admins for this agent. Starting repositories keep their place.

### Its tools

A message runs a tool only where the agent, the session's owner and the message's sender all have it. So an agent's
list narrows and never adds: a member who can't merge can't merge by mentioning an agent that can.

- `ToolCalls.check` asks the binding too, before every call, and refuses with a text that names the agent.
- `sessionToolsOff` leaves the same tools out of what the model is offered.
- `forgeWrites` counts the agent's list, so that an agent without the tools that write to a forge doesn't write
  through `gh` instead.
- `movedBinding` carries the tools.
- **Tools the list doesn't cover.** An extension's or an MCP server's tools are in no tool group, and stay the
  workspace's to switch on or off. The page says so beside the list, since an agent that looks read-only may still
  have one that writes.

### Where they are used

The picker of a new session, and then the `sessions` tool's `create` (`agent`, in place of `model` and `thinking`) and
schedules. A workspace that keeps sub-agents on their parent's model (`child-sessions`) refuses an agent in `create`,
as it refuses a model. One that names an agent that has gone is refused, and a schedule then pauses with that as its
reason.

## The room

### Where it is kept

The setting `room.home` names a host, and an owner or admin sets it. The host must be one that takes the workspace's
sessions: a host of their own, or one whose offer was accepted. Its person reads the room in any case, being a member.

The host keeps the messages in `mesh/rooms/<workspace>/`, sealed as its other files are (`StateSeal`). A sealed file is
written whole each time, so the room is in parts: a new one begins after 500 messages or 1 MiB, and a message rewrites
only the part it is in. They are in no log, which holds 8,192 operations and is copied to every device.

- **Moving it.** Another host is named, and fetches the room from the old one before it answers. **Proposed**: once a
  day the home sends the parts that changed, sealed, to the hosts of the workspace's owners, as
  [the workspace's database](mesh-brought-back.md#phase-3-a-workspaces-database-with-its-memory-in-it) is sent. A new
  home starts from the newest copy where the old one is lost.
- **Its own home, not the database's.** A workspace may name the same host for both. A room has nothing the database
  needs, and the database is one document of at most 4 MiB.

### A message

| Field | What it is |
|---|---|
| `id` | Chosen by the sender's device, so that one sent twice is one message |
| `author`, `at` | The person the device acts for, and the home's clock |
| `text` | At most 8,000 characters, as Markdown |
| `replyTo` | A message it answers |
| `mentions` | People by their ID and agents by their name, as picked in the app. `@` in the text alone mentions nobody |
| `threads` | For each agent mentioned, the session it started: its host and ID |
| `editedAt`, `deletedAt` | An edit keeps the ID. A deleted message keeps its place and loses its text |

An edit starts no session and changes none: the task was sent already.

### Requests

A new request, `room`, with a workspace and an action, and `room-watch`, a stream as `session-watch` is. The home
decides each from its copy of the log.

| Action | Who | What |
|---|---|---|
| `view`, `entries` | Any member, a viewer too | The latest 50 messages, and 50 earlier at a time |
| `post` | Everyone but viewers | A message |
| `edit` | Its author | New text |
| `delete` | Its author, an owner or an admin | Takes the text away |

Secrets in a message are redacted as they are in a transcript, before it leaves the home.

A host that isn't the home, or no longer is, answers with the home it knows.

### A mention, step by step

The sender's own app does all of it, so no host acts for a person on another's host, and nobody has to trust the
room's home with their account.

1. The app chooses the agent's host, from its `runs`, and an ID for the session.
2. It posts the message to the home, with that host and ID in `threads`.
3. It asks the host for `session-create`, with the agent and that ID.
4. It submits the task to the session, with the message's ID as the request's.

- **An app that stops in between loses nothing.** The message is there, and its card says **Not started**, with
  **Start** for its author. Each step can be repeated: the ID makes one session, and the request ID one message.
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
`view`, in brief, once for each time a thread on screen finishes, and keeps it. A field in the summary would save the
request, but [an older app would drop the host's whole list for it](#older-hosts-and-apps).

Opening a card opens the session. Who may write there is decided as for any session: a workspace's `member` reads
others' threads, and writes in their own and where they were given a role. A reply to the message in the room is
talk about the thread, and never reaches the agent.

### Mentioning a person

A fourth event beside the [three there are](mesh-notifications.md#what-tells-of-what): someone mentioned you. The home
puts it in its feed and tells the person's own hosts, which push it, as a session's host does. A message that
mentions nobody notifies nobody.

## The first page

A workspace with a room opens on it, with its sessions listed beside it. One without a room opens as it does today,
and tells its owners and admins that they can start one. The personal workspace has no room, since nobody else is in
it.

A session started outside the room stays outside it. **Proposed**: **Share to the room** on a session posts a message
with its card.

## Older hosts and apps

Requests and answers are parsed strictly on both sides (`packages/shared/src/mesh.ts`): one unknown field and the whole
of it is refused. So a new field goes only to a side that asked for it.

- **Which hosts take agents.** The app asks for `sessions` with `agents: true`, and a host that knows it answers with
  `agents: true`. An older host refuses the request with 400, and the app asks again without it, as it does for
  `active` since #798 (`listingOf` in `packages/client/src/mesh-api.ts`). An older app never asks, so it is never sent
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
  signed by its author. Nothing decides by what the room says: a thread is judged by its session's host.
- **A removed member** reads the room until its home hears of the removal.
- **Cost.** A mention spends the subscription or key of the host's person, as a session there does today. The room
  makes it easier to do. Nothing limits it yet.

## Phases

| Phase | What | Done when |
|---|---|---|
| 1 | Agents: the setting, the host's start, the enforced tools, moves, **Settings → Workspaces → Agents**, the new session's picker | A member starts a session as an agent, and a tool the agent lacks is refused in a message whose sender has it |
| 2 | Agents in the `sessions` tool's `create` and in schedules | An agent starts another by name |
| 3 | The room: its home, messages, mentions that start threads, cards | Two people on two hosts talk, and a mention starts a session on a third |
| 4 | The room as the first page, notifications of a mention, the `room` tool | A closed app is told of a mention |
| 5 | The home moved and copied, search in the room, sharing a session to it | A room outlives its first host |

**Left for later**: several rooms in a workspace (`room.home` leaves names free for them), agents that answer each other in one
thread, an agent that writes to the room, files and images in a message, starting repositories for an agent, reactions,
and a limit on what a member's mentions spend.

## To confirm

None of these holds up phase 1.

1. The room's sealed daily copy goes to the hosts of the workspace's owners.
2. A `member` may post in the room and mention agents, as they may start sessions today, and a viewer only reads.
3. **Share to the room** for a session started elsewhere.
4. At most 50 agents in a workspace.
