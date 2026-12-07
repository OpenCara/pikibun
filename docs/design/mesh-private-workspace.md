# A person's private workspace in the mesh

Status: built. The mesh brings back what [a Pikibun server's private workspace](../workspaces.md#your-private-workspace)
was: one workspace that is its person's alone, pinned first in their list. The cut-over had left it out
([what went with the server](mesh.md#what-went-with-the-pikibun-server)), with "a workspace of one member, on one's own
host" in its place; the owner decided it comes back. Where a choice here is the owner's to make, it is marked
**Proposed**.

The app still showed everything a private workspace had (the lock and the first place in the sidebar, sudo's
password box, the chats on a host that install what an extension needs, the private row of a host's sharing), keyed
on a workspace's `personal`, which no workspace of the mesh had. A chat that installs a host's programs refused
("Your private workspace isn't available").

## What makes a workspace private

**The log says it, at its founding** (`private: true` in the founding operation, `packages/shared/src/workspace-log.ts`).
A log's founding is the one thing every device reads the same and nobody changes later, so whether a workspace is
private is the same on every device and for its whole life, and no setting, offer or role turns it into a shared
one, or a shared one into it.

- **It founds with its founder alone.** A founding operation with `private: true` and `owners`, `roles` or a
  `predecessor` is malformed, and so is `private` with any value but `true`.
- **Nothing adds anyone.** Every `role` operation in it is refused (`unauthorised`), the founder's own included:
  the founder can't leave (as in every workspace), and nobody else is ever a member, so nobody else's operation
  counts. A `succeed` is refused too: a private workspace isn't handed over, and `successorFounding` refuses it.
- **Everything else is as in any workspace.** Its founder names it, changes its settings and answers their own
  offers: its hosts, credentials, extensions and sources.
- **The rules' version stays 1.** A Pikibun from before this reads the founding as malformed, keeps none of the log,
  and so never treats it as a shared workspace. Only its person's own devices hold the log, so the one who meets
  that is the person, on a device they haven't updated.

What follows from one member and nothing else, as on a Pikibun server:

- **Its sessions run only on its person's own hosts.** Nobody else is a member, so nobody else's host keeps its log,
  is offered to it, or serves its sessions, and no grant on another person's host names it.
- **sudo takes the person's password there**, as [a session's sudo](mesh-sessions.md#what-a-host-records) asks for
  a workspace of one member.
- **Nobody else reads it.** A host and an app give a workspace's log to its members' devices only.

Its person's devices refuse what can't happen there before signing anything, with "A private workspace is its
person's alone": an invitation code, a link to ask to join by and requests to join (`networkLink`, `inviteCode`,
`join-ask`, which a host answers as closed), a role (`setRole`, so admitting a request too), an answer to an
invitation code, and a hand-over (`MeshLogs` in `packages/shared/src/mesh-logs.ts`).

## Which one is the person's

A person's private workspace is the private log they founded whose ID is the smallest of those their device keeps
(`MeshLogs.privateWorkspace`). The app lists it as `personal`, first whatever the person's order says, and never
hidden; any other private log of theirs is listed as an ordinary workspace, marked `private`, in the order they
chose. Two exist only if two of their devices each made one without hearing of the other's (below), and the rule
picks the same one on every device without anything more in a log.

**Proposed**: no `personal` setting in the person's log that names it. It would pick one as surely, but also has to
be signed and synced, and two devices could still each have founded one.

## When it is made

The app makes it (`MeshClient` with `privateWorkspace: true`, which Native Shell's engine passes; tests, the server's
console and anything else that opens a `MeshClient` don't), as a Pikibun server made it the first time the app was
opened:

- **With a new person.** An app that founds a person founds their private workspace next.
- **For a person from before.** After each sync, an app whose person has none makes one, but only once that sync
  reached at least one of its person's other devices, or the person has no other device but browsers. An app enrolled
  later is given the workspace as it is enrolled and as it syncs, and a device that couldn't reach any other waits
  rather than make a second. It tells its person's hosts, which keep it from then on.
- **Never by a host or a browser.** A host that starts with no person founds one (`HostLogs.person`) and may be
  enrolled into another person right after; a private log founded then would be left behind, nobody's. A browser
  founds nothing a person keeps. A person who uses only hosts and `pikibun mesh` has none until an app of theirs
  makes it.

**Proposed**: that two of a person's apps, both opened before either syncs with the other and with no host of the
person reached, may each make one. Both are kept, the rule above lists one as the private workspace, and the other
can't be removed, as no workspace of the mesh can.

## What the app shows

`GET /api/workspaces` (`packages/client/src/mesh-api.ts`) gives the person's private workspace `personal: true`, and
every private log `private: true`. The app's existing handling of `personal` applies again; on its page under
**Settings → Workspaces**, **Members**, **Network** (its ID, its link and requests to join), **Hand over** and **Tool
groups** aren't shown.

Not brought back: Pikibun's command tools always on there whatever its extensions say. A private workspace starts with
[the extensions every new workspace starts with](mesh-extensions.md), which turn those tools on, and its person turns
them off and on as in any workspace.

## Tests

`tests/workspace-log.test.ts` (the rules), `tests/mesh-app.test.ts` (made with a person, listed first, refusing
members, invitations, links and a hand-over, given to a device enrolled later; made for a person from before once a
sync reached another device, and only once), and `apps/nsh/tests/settings.test.tsx` (the sections its page leaves
out).
