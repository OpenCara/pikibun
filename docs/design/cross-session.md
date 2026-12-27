# Cross-session communication

> **From before the mesh.** This note describes Pikibun with a Pikibun server. [Pikibun as a mesh](mesh.md) replaces that server, and [what went with it](mesh.md#what-went-with-the-pikibun-server) says what of this is gone. What a host itself does, in its sandbox and with its sessions, is as described here unless a mesh note says otherwise.

> Approvals were removed: nothing in a session waits for a person's approval any more. A call runs, as [What a session may do](../approvals.md) describes, or is refused. What this document says about approval cards, permission requests and Auto-approve describes the design before that.

A session's agent works with the workspace's other sessions through one tool, `sessions`: it lists them, reads them,
asks and messages their agents, starts new sessions for sub-tasks, waits for or is notified of outcomes, and stops or
archives sessions. Everything goes through the control plane (`apps/server/src/cross-session.ts`), which decides each
call as if the person behind it had made it themselves. Shared types, limits and the delivered-message format live in
`packages/shared/src/cross-session.ts`; the tool is in `apps/runner/src/session/tools/sessions.ts`.

## Actions

| Action | Does | Needs on the other session | Message mode |
|---|---|---|---|
| `list` | Sessions of this workspace the actor can see, and the models `create` can use | read (only those) | any |
| `read` | Latest shared-conversation entries (cut to 2000 characters each, up to 50; a failed model turn with its provider, model, HTTP status and fixed failure codes, never provider text), pending approvals, busy; with `message_id`, that message's outcome | read | any |
| `search` | The sessions the actor can read whose title, or whose shared conversation's user and assistant messages, hold every word of `query` (quoted phrases whole): the newest 30 by their views, four at a time, ten seconds each, older ones by title; up to 5 matches a session, each an entry id and a 400-character excerpt; `limit` matches in all (20 by default). Sessions whose view fails, or whose content `read` would need consent for, are listed as `skipped` (`unavailable`, `audience`) and never ask for consent: a search spans many sessions, and this session's audience sharing (**Content from sessions other people read**) is what lets them in | read | any |
| `ask` | A side ask (read-only thread) | ask | any |
| `send` | A shared message, access `approval`, `read` or `auto` (left out: `auto` where the owner's Auto-approve message sends it to their own sandboxed session, else `approval`) | write; refused while the target is working or waiting on a card | Read only needs the owner's permission |
| `wait` | The runner reads one message's outcome every 3 seconds until it is done (default 300 s, at most 1800 s) | read | any |
| `create` | A new session as the actor, linked to this one (`parent_session_id`), with an optional opening message, on a model and reasoning level of the agent's choice (see below) | creating sessions in the workspace | Read only needs the owner's permission |
| `stop` | Stops the other session's work | write | Read only needs the owner's permission |
| `archive` | Archives a session the actor owns or, as the workspace's owner or an admin, any session of the workspace | owner, or the workspace's owner or an admin | Read only needs the owner's permission |

`ask`, `send` and `create` take `notify`: once the target finishes the message, a sweep (every 15 seconds,
`runCrossSessionNotifications`) sends its outcome back as a new message of the same actor, while the origin is idle.
A notification left undelivered for 24 hours expires.

## Who it acts as

Every call runs as the **actor**: the person whose message the agent is working on (`run.initiatedBy`), never the
session's owner on someone else's behalf. The control plane checks, on each call:

1. The actor still writes to the origin session, and the call comes from the origin's host (`requireCallbackScope`).
2. The call belongs to the actor's write admission for the origin, under an hour old, or older while its run still goes
   on (`requireAdmission` in `run-admissions.ts`, see [security-rationale.md](security-rationale.md)).
3. The origin may use the tool (its agent's, or allowed by the owner: `requireToolCall`).
4. In a Read-only message, a change elsewhere (`send`, `create`, `stop`, `archive`) was allowed by the owner
   (`sessions:write` grant, for the call or the session), unless it is the owner's own Auto-approve message.
5. `access: auto` only from the owner's Auto-approve message, and only to a session the actor owns.
6. A `send` or `create` that names no access inherits Auto-approve (`inheritedAccess`) only where rule 5 would allow it
   and the target session is sandboxed (no unsandboxed host, not run on its host) on a host taking chat options; the
   origin admission's `auto_merge` comes with it, and the audit records `inheritedAccess`. Its notification (not a side
   ask's) inherits the access, never `auto_merge`, from the same admission, delivered into the origin under the same
   conditions: the reply it carries may be steered by others writing in the target. Anything else stays `approval`, so no
   message runs with more than its sender's.
7. An `ask` or `send` from a sandboxed origin to a session that runs without a sandbox goes only in a message a person
   sent; one relayed from another session or a scheduled run is refused (`sandbox_required`):
   [Messages to sessions outside a sandbox](host-placement.md#messages-to-sessions-outside-a-sandbox).

Work in the other session then runs through `asActor` (a request context of the actor's own), through the same
functions as the apps' routes: `submitMessage`, `createSession`, `stopSession`, `archiveSession`, `sessionView`. Each
applies its usual checks: the actor's permission there, suspension, archive, restores, moves, the host's models and
chat options. Sessions of another workspace are not found.

Approvals never cross sessions: what a message runs in its target waits on the target's own cards, which only people
with approve permission there decide. A read shows pending cards (their kind and requester), nothing more.

New sessions run as the actor, with their Git accounts, on a model's host: the actor's own host, or the origin's host
when the actor owns the origin (they trusted that host when they started it). Any other host they must acknowledge
themselves, in the apps. An agent working in a sandbox starts sessions only on hosts that have one (`sandbox_required`,
or left out of placement), unless a person's message names the unsandboxed host with `host_environment: true`:
[Sandboxed work stays sandboxed](host-placement.md#sandboxed-work-stays-sandboxed).

## Models and reasoning of new sessions

`create` takes `model` (a workspace model id, one `list` returns) and `thinking` (a reasoning level), so an agent runs
each sub-task on what suits it. `list` returns, with the models, the reasoning levels each one's host offers it at
(`thinkingLevels`) and whether the workspace lets agents choose (`childModels`).

- The reasoning level is the opening message's (`ChatOptions.thinkingLevel`), which the new session's conversation
  keeps until someone picks another; `thinking` without a message is refused. The model's host must take a message's
  reasoning level (`chatOptions`) and offer the model at that level; otherwise nothing starts.
- What the agent leaves out is the origin's **current** model and reasoning level, as its host reports them for the
  shared conversation (`parentModel`), where that model is one of the workspace's the actor may use on the origin's
  host; otherwise the model the origin started on, at the level its host starts it at. An inherited level is passed on
  only where the new session's model runs at it.
- A workspace's owners and admins decide whether agents choose at all: `workspace_child_session_settings.child_models`
  (`GET`/`PUT /api/workspaces/:id/child-sessions`, `{ childModels }`, on by default, audited as
  `workspace.child_sessions.updated`), under **Settings → Workspaces →** the workspace **→ Agents → Advanced settings → Sub-task sessions**. Off, a `create` that names
  `model` or `thinking` is refused (`child_models_disabled`), and every new session runs on its parent's current model
  and reasoning level.
- The permission card shows the choice (`create · model <id> · thinking <level> · …`), the result names the model and
  level the new session got, and `session.cross_session.created` records them.
- Workspace schedules made from a session (`schedules.model_id`, `thinking_level` where `origin_session_id` is set;
  [workspace-schedules.md](workspace-schedules.md)) choose the same way when the agent or the session's panel saves them,
  with the same checks as a `create` naming a model without placement (`childModel`, built from the same
  `childThinkingLevel`, `sessionCurrentModel` and `agentMayStartOn`, plus `requireModel`), as the schedule's owner;
  they don't take placement. The `schedule` tool of a sandboxed session refuses a schedule whose runs start on a host
  without a sandbox (`sandbox_required`), on create and on any change but pausing; a person's own choice of such a
  model, in the panel or the workspace's Schedules, stands. A run whose choice
  no longer holds is not skipped: it starts on the session's current model and level, or on its chosen model without a
  level that model no longer offers, and records why as the schedule's `last_error` (`model_unavailable`,
  `thinking_unsupported`, `child_models_disabled`) and the `workspace.schedule.session_started` audit's `fallback`.
  Only those refusals fall back; any other failure fails the run as before. A portable session's schedules are restored
  with their choice where this server can honour it, else without its level, else without it.

## Search

`search` is what Claude Projects' search of past chats is for a workspace: an agent finds what an earlier session did, rather than the person telling it again, and reads that one. Transcripts live on the hosts, so there is no index on the control plane to keep in step with redaction, brief mode, moves and restores: the search reads each session's view as `read` does, through `sessionView` as the actor, and matches words in it. That bounds it (30 sessions, four views at a time, ten seconds each, so at most about 80 seconds against hosts that hang) and makes a session whose host is offline unsearchable but for its title, which the control plane has. Both are said in the result, so the agent knows what it didn't see. The audience rule is `read`'s, decided per session without a consent card: one card per session found would be noise, and a share link on this session would turn every search into cards. A session whose readers differ is skipped unless this session's owner turned on its audience sharing (`sessionsNeedGranted`).

## Who can see what

Transcript content passes between two sessions only when the same people can read both, in the direction it flows:

- `read`, and a `notify`'s reply, bring the target's content **in**: everyone who reads the origin must read the target.
- `ask`, `send` and an opening message take the origin's content **out**: everyone who reads the target must read the
  origin.

Readers are computed with the same policy as `sessionAccess` for every member of the workspace (`sessionReaders`);
a share link counts as everyone. When a direction isn't covered, the control plane answers `{ consent: "audience" }`
and does nothing; the runner raises a second permission card for the same call (`permission-<call>_audience`, need
`audience`), and calls again once the owner allows it. The approval route records the decision as a `sessions:audience`
grant (for the call, or the session), which the control plane checks against the card's own target, requester and
admission (`sessionsNeedGranted`). The owner's own Auto-approve message raises no card, as for any permission.

Every session is visible to its workspace's members (see [Sessions without visibility](security-rationale.md#sessions-without-visibility)),
so within a workspace the readers of two sessions differ only where one of them is shared by link. A session the agent
starts is read by every member and the actor. A runner from before private sessions were removed can still send a
`visibility` with `create`: `workspace` is accepted and ignored, and `private` is accepted only where the origin is in
the actor's private workspace, where it is already true. Anywhere else it is refused (`private_session_unavailable`)
and nothing is made, rather than a session every member reads.

## Provenance, chains and limits

Each delivered message starts with a line the control plane writes:

```
[Pikibun cross-session message xs:<id> · from session "<title>" (<origin id>) · sent by @<login> through its agent · hop <n>]
```

Its request id is `xs:<id>`, so its write admission (`run_admissions.request_id`) ties the target's run, and every
tool call it makes, back to the message (`messageChain`). The text tells the agent where a message comes from; the
`session_messages` table is the record people trust, shown in the panel's **Connected sessions**
(`GET /api/sessions/:id/connections`, naming only sessions the viewer can open).

- **Hops**: a message from a person's message is hop 1; one sent while working on hop *n* is hop *n + 1*. A run at
  3 hops lists and reads but sends, asks and starts nothing. A request id typed to look like `xs:...` counts as the
  last hop.
- **Loops**: each message records the sessions it came through (`chain_json`); none goes to a session in its chain or
  back to itself. A notification keeps its message's chain, so the coordinator can follow up with the worker that
  notified it, one hop further.
- **To the parent**: a `send` or `ask` to the session that started this one is let through both rules above, up to 12
  hops: a sub-task's opening message came from its parent, so otherwise it could never report or ask before it ends.
  It still ends: the parent works on that message with the child in its chain, so it can't send back to it, and past 3
  hops messages only climb from child to parent. The parent's answer is its reply, which the child gets with `notify`
  or `wait`. For a parent on another host, the child's host says so (`toParent`), as it says the hops and the chain; a
  host from before this refuses it as it did. Every other rule (permission, Read only, sandbox, workspace, a busy
  target) applies as to any message.
- **Fan-out**: one message sends any number of messages, asks and opening messages. A session starts at most 20
  sessions; the runner makes the tool's calls one at a time.
- **Busy targets**: like scheduled prompts, a shared message to a session that is working or waiting is refused, not
  queued; side asks go.

A message's outcome is read from its target's view: its queue status, and the target agent's last answer after the
message's own entry (found by `xs:<id> `) and before the next message of that conversation (`messageOutcome`).
A runner too old to list its queue gives no status: its message counts as done once an answer is the last entry
after it and no card waits.

## Data

- `session_messages`: one row per delivered message or notification: origin, target, actor, kind, the origin
  admission and call, the target's submission and conversation, hops, chain, access, and the notification's state.
- `sessions.parent_session_id`: the session whose agent started this one. It is control-plane state, not part of
  the runner binding.
- `session_tool_grants` rows `sessions:write` and `sessions:audience`: the owner's permissions above.
- `workspace_child_session_settings`: whether the workspace's agents choose the model and reasoning level of sessions
  they start; no row: they do.

## Audit

The origin records `session.cross_session.sent`, `.created`, `.stopped` and `.archived`, with the call. The target
records what happened there as usual (`session.submit`, `session.created` with `parentSessionId`, `session.stopped`,
`session.archived`), marked with the message or the origin.

## Compatibility

Connectors advertise `crossSessions`; new sessions on them get the tool. Sessions started before it, or on older
connectors' agents, ask the owner for the tool the first time (an older connector doesn't register it at all).
