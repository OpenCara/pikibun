# Personal sessions: sessions in no workspace

Status: built. A person starts sessions that belong to no workspace on their own hosts. Such a session runs directly
on the host, as the host's user, and only that person's devices are answered about it. It brings back what
[a Pikibun server's private workspace](../workspaces.md#your-private-workspace) and
[private sessions](local-private-sessions.md) were for. The cut-over had left them out
([what went with the server](mesh.md#what-went-with-the-pikibun-server)). Where a choice here is the owner's to
make, it is marked **Proposed**.

## Why no workspace

A private workspace in the mesh would have been a log with a rule that nobody else joins it. That means a change to
the rules every peer checks, a log that an older Pikibun can't read, and a choice between two such logs when two
devices each made one before hearing of the other. A host doesn't need any of that to decide who may use the
sessions it runs for its own person. Its person's log already says which devices are theirs, and that is the whole
decision: the host's own person, from a device their log lists.

## How a host knows them

A personal session's workspace is **its person's own ID**: the ID of their log. That ID names no workspace log, so it
is free for this use. The session requests a host already answers (`sessions`, `session-create`, `session`,
`session-watch`) carry it as their `workspace`. No request or field is new, and an older host answers "no such
workspace".

A host resolves its own person's ID to a state of its own making (`personalState` in
`packages/shared/src/mesh-personal.ts`, used by `#workspace` in `apps/runner/src/mesh/sessions.ts`):

| Part | What it is |
|---|---|
| Members | The person alone, as owner. Anyone else, a co-member of any workspace included, is answered `404` |
| Name | Personal |
| Settings | None: every setting takes its default (network policy, transcripts, attachments, packing, child sessions, cache warming) |
| Extensions | Those a new workspace starts with (`starterExtensionOffers`), turned on as there |
| Repositories, sources, lent credentials and MCP servers, tool groups | None |

From that state everything a host decides for a workspace's session holds as it is, with no other code path. That
covers who may read, write and manage it, sudo, the extensions it loads, the other-sessions tool, schedules, backups,
and the review of what the host allowed. Another host can't stand in for the person's: it resolves only its own
person's ID. A session from a workspace is never made a personal one, or the other way around.

**It isn't moved.** A host makes a session from another host's backup only where it has a sandbox (Linux), and makes
it in that sandbox. A personal session belongs on the host itself, and that restore path hasn't been built to run on
the host. So a personal session isn't handed to another host, and a host makes none from another host's backup. Both
are refused with "A personal session runs on its host itself, and isn't moved to another host or made there from
another's backup yet". A backup onto the same host is restored with its binding as it was, on the host.

**It runs on the host.** A personal session starts directly on the host, not in its sandbox, whether or not the
person asked for that: on a host with a sandbox, `session-create` is taken as if `onHost` were set, and so is a
child session an agent starts from a personal one. A host without a
sandbox runs every session directly on it anyway. The person's own Git and forge sign-ins, `HOME`, ssh agent and
network are the session's, as for any session the host's person runs on the host.

**sudo takes the person's password.** The runner takes a sudo password only where the workspace answer says
`ownerPrivate`, and until now no mesh host said it. A host now says it for any workspace whose only member is its own
person, which includes personal sessions. That is the rule the host's own sudo check already applied
([what a host keeps of a session](mesh-sessions.md#what-a-host-keeps-of-a-session)). The app's password box follows the
same rule: it shows in **Personal** and in a workspace with one member. A browser, which only reads personal sessions,
says there to answer in the app. The copy of a session the app keeps on its device leaves the prompt out, and the
view's revision with it, so that reopening the session asks the host for the whole view, with a prompt that still waits.

## A browser only reads

A browser's key is enrolled for seven days, and a page's script can sign with it
([the browser](mesh-browser.md)). A personal session runs as the person on their computer, so a message from a
browser is a command run as them. A browser therefore reads personal sessions and does nothing else in them. It may
list, watch and view them, and read their entries, artifacts, resources, activity, connections and schedules, and
export them (`personalBrowserActions`). That is a list of actions, not of permissions, since unarchiving and packing
count as reading elsewhere. Anything else, starting one and sending a message included, is refused with "A browser
reads your personal sessions, and does nothing else in them". An app or a host of the person's does those. A browser's app is shown **Personal** with the role `viewer`, so
it never picks it to start a session in, as it would otherwise for the first workspace in the list.

**Proposed**: read-only for browsers, rather than letting a browser act after a confirmation of its own.

## In the app

`packages/client/src/mesh-api.ts` lists **Personal** first among the workspaces (`personal: true`, the person's ID
as its `id`), whatever the person's order says, never hidden. Its sessions are listed and opened as any others, from
the person's own hosts only (`MeshClient.hosts` resolves the ID too). Its members, models, hosts, extensions,
repositories (none) and session settings answer from the same state. What only a workspace has is refused with
`409 personal`: every change under `/api/workspaces/:id` (renaming, members, invitations, settings, hiding), and its
network, link, relays and export.

The app's handling of a personal workspace applies again: the first place in the sidebar, sudo's password box, the
chats on a host that install what it lacks, and the host's sharing list. A new session there always runs on the host,
with no sandbox to choose and no workspace settings to open. **Settings → Workspaces** leaves it out, since nothing of
it is set there.

## What it isn't

- **Shared.** Nobody else reads or writes a personal session. To work with someone, start the session in a
  workspace, or move one there by its backup once that path takes a workspace change (not built).
- **Configured per session list.** It has no settings of its own. **Proposed**: none, rather than a local file of
  settings on each host. A person who wants a network policy, repositories or a tool group uses a workspace.
- **Guarded by default.** It starts with the extensions a new workspace starts with, which don't include
  `npm:cc-safety-net` or `piki:prompt-audit`. **Proposed**: keep it so, since the person runs it on their own computer
  as themselves.
- **On someone else's host.** Only the person's own hosts run it, and only for them.

## Tests

`tests/mesh-app.test.ts`: personal sessions are listed first. They start, answer and are listed on the person's own
host. A co-member of a workspace on that host is answered nothing of them, and has none there. A browser reads and
neither sends nor starts. The workspace routes refuse what only a workspace has. sudo takes the password there and
not in a shared workspace. On a sandboxed host a personal session runs on the host without asking. The app's
`settings.test.tsx` and `parity.test.tsx` cover the settings list and the new-session screen.
