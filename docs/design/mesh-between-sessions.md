# Sessions that work together, and schedules, on one host

Status: built on the cut-over's branch, for the sessions of one host. What the Pikibun server did between
sessions, and on a timer, a session's host does itself ([Where the server's work goes](mesh.md#where-the-servers-work-goes)).
Where a choice here is the owner's to make, it is marked **Proposed**.

A session's agent has two tools that reach beyond its own session: `sessions`, to list, read, message, start,
stop and archive other sessions, and `schedule`, to have a message sent on a timer. Both asked the Pikibun server,
which kept the messages and the schedules, found the sessions on any host, and sent what was due. With no server,
the host that runs the session answers both, from what it keeps.

## Other sessions

A session's agent works with **the sessions of its own host, in its own workspace**, as the person whose message
it is working on and with that person's permissions in each of them. A session on another host isn't listed and
isn't reached: nothing in the mesh lets a host act for a person on another person's host, and a host starting
sessions elsewhere for its own person isn't built.

- **list** gives those sessions, the models its host offers, the host itself, and whether the workspace lets a
  session choose the model of the sessions it starts ([a setting of the workspace's log](mesh-sessions.md#what-a-workspaces-log-sets-for-its-sessions)).
- **read** and **search** read a session's shared conversation as its host shapes it for that person.
- **ask** and **send** put a message in the other session, as that person. It starts with a line that names the
  session it came from and who sent it. A message is refused once it came through three sessions, and to a
  session it came from, so chains end and never loop. A session reached by a Read-only message, or by a side
  ask, changes no other session.
- **create** starts a session on the same host, owned by the same person, under the one that asked: at most
  twenty for a session. It runs in the host's sandbox, on the asking session's model unless the workspace lets it
  choose one.
- **stop** and **archive** need what a person would need in that session.
- **notify**: where a message asks for it, the host tells the session that sent it once the other session's work
  on it ended, with the reply, as a new message. It looks every three seconds while any is waiting, and gives up
  after a day.

The host keeps the messages in a file of its own, `mesh/messages.json`: who sent what from where to where, the
chain it came along, and whether its answer was passed on. The newest 2,000 are kept. A session's record says
which session started it, so the app lists it under that one, and a session's **Details** shows the sessions it
started and the messages between it and others (`connections`).

Every member of a workspace reads all its sessions, so the Pikibun server's question of whether two sessions'
readers differ doesn't arise, and its consent for that is gone.

**Proposed**: that an agent reaches only its own host's sessions; that a session an agent starts always runs in
the sandbox, where a Pikibun server let a person's own message start one directly on a host; and that placement
(choosing among hosts by load and hardware) is gone with the server that knew every host.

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

`tests/mesh-app.test.ts`, with a session whose model is the deterministic test provider calling the tools
(`TEST_CALL`), on a host with no sandbox:

- A session listed its host's sessions, models and host; started one with a message and a notification; the new
  session got the message under its header; the first was told of the answer; the app listed the new session
  under the first, and its connections. It read the outcome, searched, and sent a Read-only message.
- Refusals: a session of no such ID, itself, a session directly on the host, another host, a message back to
  where it came from, a change from a Read-only message, a fourth hop, a model where the workspace allows none,
  and a message to an archived session.
- A schedule made from the app ran when its time came and not before, once; was skipped while its session
  worked; was paused. One made by the agent's tool, to run in a new session, was run from the app: the session
  started under the first, got the message, and was archived when the run ended. A viewer made and paused none.

## Not built, not checked

- **Sessions on other hosts**: listing, reading, messaging or starting them from a session.
- **A workspace's schedules page**: the schedules that start new sessions are listed under the session they were
  made in. Nothing lists a workspace's schedules across its hosts, and none is made without a session.
- **The limits** (twenty schedules, fifty, twenty open sessions, twenty sessions started, 2,000 messages): written,
  and not run into by a test.
- **A notification that failed or expired**, a host stopped between a message and its notification, and
  schedules across a restart: the files are read back by the code that wrote them, and no test stopped a host.
- **A real model** using either tool.
