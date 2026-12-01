# What members offer a workspace

Status: the first part of [step 6](mesh.md#step-6-in-parts) of [the cut-over](mesh.md#the-cut-over), on its branch.
Offers and their answers are operations of a workspace's log. A shared host is the first thing offered, and
[a credential](mesh-credentials.md#lending-one-to-a-workspace) the second. Skills, extensions and plugins, which
the rest of step 6 offers the same way, are not built. Where a choice here is the owner's to make, it is marked **Proposed**.

Decisions 1, 6 and 7 of [the mesh](mesh.md#decisions) have a member offer something to a workspace and an owner or
admin accept, disable or disallow it, with the offer in the workspace's log. Until this part a workspace's log
took operations from its owners and admins alone, and a shared host was a list its host kept
([step 4](mesh-sessions.md#how-a-host-decides)).

## The two operations

| Operation | Who signs it | What it says |
|---|---|---|
| `offer` | Any member, a viewer included | Under a name of their own, a value: any JSON up to 16 KiB. A value of `null` withdraws it |
| `answer` | An owner or admin | For one offer, named by the ID of the operation that made it: `accepted`, `disabled`, `disallowed`, or `null` to take the answer back |

- **A name is its member's.** It is a key, as a setting's is: lowercase words joined by dots. Two members' offers
  under one name are two offers. What kind of thing is offered is the start of the name (`host.`) and is checked
  against the value by whatever reads it; the rules don't read values.
- **An answer is for the offer as it was.** It names the operation, so an offer that its member changes is
  unanswered again: nobody accepts one thing and gets another.
- **The latest offer under a name stands**, and of two answers given without knowledge of each other the more
  senior author's does, as for [settings](mesh-log.md#settings). An answer that saw the other replaces it, whoever
  gave it: an admin may accept what an owner disabled. **Proposed**: answers aren't ranked beyond that, since an
  owner who wants an admin's answer to stop removes the admin's role.
- **An offer leaves with its member.** The state lists the offers of people who are members now. What a member
  offered without having seen their removal doesn't count, as with any operation
  ([which operations count](mesh-log.md#which-operations-count)).
- **Someone admitted again has the offers they had**, answered as they were. **Proposed**: the answer was for that
  exact offer, and whoever admits them again can read the list.
- **A browser's key signs both**, as the admin's key it counts as at most
  ([a browser's key](mesh-log.md#a-browsers-key-proposed)).
- **Never a secret** ([decision 6](mesh.md#decisions)): every device that holds the log reads an offer's value.

The state of a workspace's log (`WorkspaceLogState.offers`, in `packages/shared/src/workspace-log.ts`) lists each
offer with its ID, its member, its name, its value, and its answer with who gave it. The rules stay at version 1:
nothing was released with the version before, and a log from this branch that holds such an operation is refused
whole by a build from before it.

## A workspace that is handed over

The founding operation of [a successor](mesh-log.md#handing-a-workspace-over) carries the offers of the people who
are members of it, at most 256, each with the ID it had and its answer. They stand there as they stood; an answer
in the successor names that ID, and an offer made again under the same name replaces the carried one. A workspace
with more than 256 offers isn't handed over until some are withdrawn or disallowed.

## A shared host

`pikibun mesh share WORKSPACE`, on the host, and the app under Settings › Hosts, sign an offer named
`host.` and the first twelve bytes of the host's device key in hexadecimal, with the value
`{ "kind": "host", "device": "…" }`. `unshare`, and the same switch, withdraw it.

- **Whose host it is.** The offer is its member's, and the host is theirs only if their person's log lists that key
  as one of their hosts. A host reads its own person's offers for itself, and an app takes a host for a member's
  only where the offer's member is the person whose log lists it, so nobody offers someone else's host. Any of a
  person's devices signs the offer, the app included.
- **A host takes the workspace's members' sessions once the offer is accepted**, and from its own person always,
  as before. It reads that from its copy of the log at every request to start a session. Disabled, disallowed,
  withdrawn or unanswered, it takes none from others; the sessions they started stay.
- **An owner's or admin's own host is accepted as it is offered**: the command and the app sign the answer too, and
  say so. **Proposed**: they could sign it the moment after anyway.
- **An app checks its own copy of the log** before it offers a host's models for a new session: a host that says it
  takes a person's sessions is believed only if it is that person's own, or its offer is accepted in the log the
  app holds. A member's host that nobody accepted is listed, with its sessions, and starts none.
- **The list a host kept is gone** (`mesh/shared.json`). Nothing reads one: the branch was never released.
- **Sharing no longer waits for a workspace to have a source**, as the Pikibun server made it: a workspace has no
  sources on the mesh yet.

## The commands and the app

- `pikibun mesh offers WORKSPACE` lists them. `accept`, `disable` and `disallow` take a workspace and an offer,
  named by its ID, the start of it, its name, `host` where the workspace has one host offered, or the start of a
  credential's ID.
- The app's door (`packages/client/src/mesh-api.ts`) answers `PUT` and `DELETE /api/connectors/:host/shares/:workspace`,
  which the screen under Settings › Hosts already asked, `GET /api/workspaces/:workspace/offers` and
  `PUT /api/workspaces/:workspace/offers/:offer`. A host's row says which workspaces it was offered to and what
  each answered, and the screen says where an offer waits.

## What it doesn't protect against

- **A member who fills the log.** Every member now signs operations that count, and a log holds 8,192. One member
  can fill a workspace's log with offers until its first owner hands it to a successor. Removing them stops more,
  and doesn't take back what counted.
- **A host that takes sessions and misuses them.** Accepting a host tells members' apps to start sessions there. Its
  person reads their prompts and files, as on any host that isn't one's own.
- **An answer nobody saw arrive.** A host that hasn't heard that its offer was disabled goes on taking sessions
  until it syncs, as with a removal ([decision 4](mesh.md#decisions)). What it took in between isn't on
  `pikibun mesh allowed`'s list, which is about who asked, not about which host answered.

## What was checked

- `tests/workspace-log.test.ts`: who offers and who answers; names that are their member's; an answer for the offer
  as it was; withdrawing; the senior of two answers; an offer that leaves with its member and comes back with them;
  a hand-over that carries offers and their answers, and what a founding operation refuses. Its random logs sign
  offers and answers too: 300 a run, and 3,000 of up to 129 operations once after this change, each settled to one
  state in any order of arrival.
- `tests/mesh-sessions.test.ts`, between hosts on one computer with no relay: a member's host that is offered
  takes nobody else's session until an owner accepts, a collaborator's answer is refused, and the commands list,
  accept, disable and disallow.
- `tests/mesh-app.test.ts` and `tests/mesh-client.test.ts`: an app offers its person's host and is refused
  someone else's, an owner's app answers, each host hears of it, and an app offers a host's models only once its
  own copy of the log says the host was accepted.
- `apps/nsh/tests/settings.test.tsx`: the screen's switch, the sentence for an offer that waits, and the ones for
  an offer that was disabled or disallowed.

## Not built

- **A screen that lists a workspace's offers and answers them.** The door answers both names; no screen asks them,
  so an owner or admin accepts another member's host with `pikibun mesh accept`.
- **Everything else that is offered**: skills, extensions and plugins
  ([step 6 in parts](mesh.md#step-6-in-parts)).
- **Telling a member that their offer was answered**, other than by the list.
- **A limit on how many offers one member makes.**
