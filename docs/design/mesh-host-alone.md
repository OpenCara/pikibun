# A host with no Pikibun server, and the sessions a Pikibun server made

Status: built, on the branch of [the cut-over](mesh.md#the-cut-over), as part 5e of
[step 5](mesh.md#step-5-in-parts) (`connector.ts`, `connect-cli.ts`, `app-host.ts`, `imported-members.ts`,
`mesh-cli.ts` and `server.ts` in `apps/runner/src`, `runtime.ts`, `sessions.ts` and `host.ts` in
`apps/runner/src/mesh`, and what a record is in `packages/shared/src/mesh.ts`, with `tests/mesh-host-alone.test.ts`).
The relay, its tickets, the authorization callback, pairing codes and invitations are deleted with the rest of the
Pikibun server. Where a choice is the owner's to make, it is marked **Proposed**. [What is built](#what-is-built)
says how each part was checked, and [Not built](#not-built) what is left.

A host needed two things to do without a Pikibun server: to start without a pairing with one, and to let the mesh
reach the sessions such a server made, which are on their hosts already.

## A host that starts alone

A host needs nothing of a Pikibun server to be a peer: its device key, its person's log, its workspaces' logs, its
endpoint, the directory `pikibun mesh` talks to it through, and the runner that keeps the mesh's sessions are all
its own ([hosts](mesh-hosts.md), [sessions](mesh-sessions.md)). So:

- **A host pairs with nothing.** It takes its state directory's lease, opens its endpoint, makes or finds its
  person, and answers its peers and `pikibun mesh`, with the models Pi offers on that computer. It opens no
  connection to a Pikibun server and asks none anything. There is no other kind of host.
- **A pairing a state directory still holds is ignored.** `connector.json` and the identity key of a host that
  served a Pikibun server are neither read nor deleted.

### `pikibun connect`

It asks nothing (but the confirmation `--unsafe-no-sandbox` always asked for) and prints, on standard error:

```
Sandbox verified: a test step ran isolated from this machine's files, network, processes and environment. …
This host serves Pikibun's peer-to-peer network ("pikibun mesh --help"), and asks no Pikibun server anything.
Mesh endpoint: device 3f…, through the relay https://…. "pikibun mesh status" shows its address.
This computer still keeps your identity's recovery code. Write it down ("pikibun mesh recovery"), then delete it here ("pikibun mesh recovery --forget").
It is a device of Fay, person Zx…, and keeps 0 workspaces you are in. "pikibun mesh create NAME" founds one; "pikibun mesh join CODE" joins one, or makes this host a device of an identity you already have.
```

- The first line is the sandbox's, as before, and the third and fourth are the endpoint's
  ([step 1](mesh.md#what-is-built), [the recovery code](mesh-hosts.md#whose-device-a-host-is)).
- The last line names the person and counts the workspaces they have a role in; the hint follows only while there is
  none.
- `--server`, `--pairing-id` and `--force` are refused, and say that a host pairs with nothing now. The options
  that set what a Pikibun server kept for a host (`--repo-cache`, `--git-credentials`, `--build-caches`) are named
  as gone the same way: [a host's settings](mesh-host-settings.md) are its own.
- It needs what a host always needed: the sandbox's prerequisites and at least one model Pi can use.

### The app's host

The app starts a host by a `start` request over standard input (`packages/shared/src/app-host-protocol.ts`). The
host answers the request, then reports `starting` and `connected`, and logs the lines `pikibun connect` prints.

- **A host the app starts is one of the app's person's devices.** A `start` may carry a code that enrols it
  (`enrol`), which the app makes for its own person as it would for any device, and a name. A host that is nobody's
  device yet is enrolled by it; one that is already that person's starts as it is.
- **A host that is another identity's device isn't started** (`another-person`): a host someone ran from a
  terminal on the same computer, under an identity of its own, keeps it. The app says so, and that
  `pikibun mesh join` on the host makes it a device of the app's person.
- What the host says of itself to the app (`inspect`) names its device key and whose device it is, where it is
  anyone's.

**Proposed**: that the app's own host is enrolled without asking, since it is the same person's computer and app;
and that the app never takes over a host that is someone else's device.

### What a host has of its own

What a Pikibun server kept for a host and told it every half minute is the host's now: its configuration, its
models and its grants of host commands ([A host's own settings](mesh-host-settings.md)); the extensions its
workspaces offer ([extensions](mesh-extensions.md)); its repository cache. It has no build caches, starts no
Pikibun of the computer's own, and neither reads nor makes the identity key that marked
[portable sessions](portable-sessions.md): [they went with the Pikibun server](mesh.md#what-went-with-the-pikibun-server).

## Who a member of the Pikibun server became

A workspace that [moved over](mesh-hosts.md#moving-a-workspace-from-a-pikibun-server) records which Pikibun server and
workspace it came from, and the file it was imported from lists that server's members by ID, name and login. A
member joins the new log as a person, by a code, and until now nothing said which member of the file that person
was. A session the Pikibun server made names its owner by that ID, so nothing said whose it is.

### The record

A setting in the workspace's log, one for each member of the Pikibun server:

| | |
|---|---|
| Key | `reserved.import.member.` and the SHA-256 of the member's ID there, in hexadecimal. An ID is up to 128 characters and a key 100, so the ID itself doesn't fit |
| Value | `{ "member": "github:42", "person": "<the person's ID>" }`. The ID is repeated so that a record can be listed without the file, and one whose key isn't its own ID's hash says nothing |

(`importedMemberKey`, `importedMember` and `importedMembers` in `packages/shared/src/mesh.ts`, so that an app reads
the same records.)

- **Only an owner sets it. Proposed.** The key starts with `reserved.`, which
  [the log's rules](mesh-log.md#settings) keep for owners: an admin's operation that sets it doesn't count on any
  host, whatever signed it. It is what stops an admin from claiming someone else's sessions for a person of their
  choosing. The reason for owners alone: a record decides who becomes a session's owner, and on the Pikibun server
  nobody could change that, an admin included. The alternative is the pair of keys [tool groups](mesh-sessions.md#tool-groups)
  use, which would let an admin record members below admin: an admin could then hand a collaborator's sessions to
  anyone.
- **An owner can still record whom they like.** Nothing proves that a person was a member: a member of the server
  has no key the mesh could check, and the file is whatever the importer was given
  ([it is no proof of anything](mesh-hosts.md#moving-a-workspace-from-a-pikibun-server)). The workspace's owners
  already decide who is in it at all. What limits a wrong record is under
  [What it doesn't protect against](#what-it-doesnt-protect-against).
- **The person must be a member.** A host's command refuses to record someone who has no role in the workspace, and a
  host gives no session to one who has none when it gives.
- **Where a workspace was imported from can't be changed.** `import.source` is an ordinary setting, which an admin
  may set. A host therefore reads it from the founding operation of the first log of the workspace's chain that it
  keeps, never from the settings as they are now. Otherwise an admin could point a workspace at another workspace of
  the same Pikibun server, and its members' hosts would give that workspace's sessions to this one, since a member's
  ID is the same in both.

### How a record is made

- **By importing. Proposed.** `pikibun mesh import FILE` records the importer as who the file's owner was, and says
  so. The command already took the importer for that member: it lists the others as the ones to invite. `--as WHO`
  names another member of the file, and `--as none` records nobody.
- **By an invitation that names the member.** `pikibun mesh invite WORKSPACE --member WHO`, where `WHO` is a member
  of the file by ID, login or name. The code admits one person, with the role the file gave that member unless
  `--role` says otherwise (the file's owner is admitted as an admin, and `pikibun mesh role` makes them an owner
  after), and the inviting host then signs the record for whoever used it. Only an owner's invitation names a member; an admin invites as before,
  and an owner records the member after. An invitation is refused for a member someone is already recorded as.
- **By hand.** `pikibun mesh imported WORKSPACE WHO MEMBER` records that `MEMBER` of the workspace is who `WHO`
  was, and `none` takes a record away. `pikibun mesh imported WORKSPACE` lists the file's members and who each became.
- **The file is on the importer's host** (`mesh/imports`). Another owner's host doesn't have it, so there a member is
  named by their exact ID, which the command says it takes as such, `--role` must be given, and the list shows only
  the members someone became.

The invitation is the code [a host already shows](mesh-hosts.md#codes), unchanged: the host that showed it keeps,
beside the code's own record, which member it was for (`mesh/invited`, named by the hash of the code's secret, for
as long as the code lasts). When that code admits someone, the host signs the record. It waits up to two seconds for
the record before it answers, so that the log the new member then fetches has it. Kept on the host and not in the
code's shared record because this part doesn't change `packages/shared`'s keeping of logs, which the app's side is
being built on: an app's invitation can't name a member until that moves ([Not built](#not-built)).

## Giving the sessions

`pikibun mesh adopt WORKSPACE` lists the sessions on this host that the Pikibun server made for the workspace
`WORKSPACE` was imported from, and whom each would be given to. With `--give`, while the host runs, it gives them.
`pikibun mesh adopt` alone counts every such session on the host, by that server's workspace.

```
Team (Zx12…) was imported from https://pikibun.example, where it was workspace 7f3c1a52-…,
by Fay, person Ab34…. Its owners say who became whom.
This host keeps 3 sessions that Pikibun server made for it:
  Fix the parser
    8e0d…, started 2026-10-01T09:00:00.000Z, owned there by github:42
    given to Bo, person Cd56…
  Notes
    51ac…, started 2026-10-02T11:30:00.000Z, owned there by github:77
    stays: nobody is recorded as who its owner there became
  A long run
    c2f1…, started 2026-10-03T08:15:00.000Z, owned there by github:42
    stays: it is working. Stop it, or wait for it to finish
Gave 1 session to the people their owners became. 2 stay as that Pikibun server left them, to give once that changes.
"pikibun mesh imported Zx12" lists who became whom.
```

### What a host decides, for each session

1. **Its workspace.** The session's record names the Pikibun server's workspace. It is one of `WORKSPACE`'s if that
   is the workspace `WORKSPACE` was imported from.
2. **Its owner.** The record names its owner by the server's ID, and the log's record for that ID names a person. With
   no record, the session stays.
3. **That the person is a member now, and known here.** Someone with no role is given nothing: a session whose
   owner isn't a member [answers nobody](mesh-sessions.md#how-a-host-decides) anyway. Nor is someone whose log this
   host doesn't hold yet, as happens where another host admitted them: it couldn't tell their devices from a
   stranger's, and would name them nothing in the session's commits. The host's next sync, or `pikibun mesh sync`,
   fetches it.
4. **That this host can run it.** It stays if the host doesn't offer its model now, if it last ran in a sandbox and
   this host runs without one ([as for any session](local-private-sessions.md#a-session-that-would-leave-its-sandbox)),
   or if it runs directly on the host and its new owner isn't the host's own person (commands on the host's own
   machine are [for the host's person alone](mesh-sessions.md#how-a-host-decides)).
5. **That it is idle.** A session that is working, has a message waiting or an operation in progress stays.

The command is the host's person's, on the host: it names the workspace, and the host's person must have a role in
it. No request over the network gives a session. A request to start a session is refused the ID of a session a
Pikibun server made on that host, so that a member can't keep one from being given by taking its ID.

### What giving does

- **The session's folder moves** from the Pikibun server's sessions (`runner/sessions`) to the mesh's
  (`mesh/runner/sessions`), by a rename in the host's state directory, keeping its ID.
- **Its record is written again**, as [a session of the mesh has it](mesh-sessions.md#which-sessions-belong-to-which-workspace):
  the workspace's log, the person, the host's device key and the host's person, in the folder and in the session's
  own database, with the Git identity it commits with pinned again (`adoptedBinding`, and `adopt` in
  `apps/runner/src/server.ts`, which uses what moving a [portable session](portable-sessions.md) between servers
  already did).
- **One at a time, fifty a command.** The command asks again until none is left to give, so that a host with many
  sessions still answers other commands in between.

The folder moves before the record is written, because a session that runs without the Linux sandbox pins its
folder's own path with its owner's Git identity. Should the host stop in between, the folder is among the mesh's
with a record the mesh doesn't take for one of its own: nobody reaches it, the next `--give` finishes it, and until
then the listing counts it. Where the new record can't be written for another reason, the folder goes back.

| A given session keeps | It doesn't keep |
|---|---|
| Its ID, its conversation and its files | Its owner's Git name and address, and their environment variables: they were its owner's on the Pikibun server. It commits as [any session of the mesh](mesh-sessions.md#which-sessions-belong-to-which-workspace) does |
| The title it was started with, when, and its model | A later title, and whether it was archived: the Pikibun server kept those |
| Its agent's instructions, and the tools it had | The tool only a Pikibun server served: reading sources. `git_push`, the GitHub tools, other sessions and schedules are [its host's](mesh-between-sessions.md) |
| Where it runs: the sandbox or the host, the folder its owner chose, its clones and its session branch | The network policy, repositories and extensions it had: it has its workspace's, from the log, like every session of the mesh |
| Being packed, if it was: it is unpacked when it is unarchived | Its session roles, and the schedules a Pikibun server kept for it |

### Session roles, private workspaces, and workspaces nobody imported

- **Session roles don't move.** The Pikibun server kept them in its database. They aren't on the host, and the
  server's export [leaves sessions' grants out](workspace-export.md#what-is-left-out). A session is given with none:
  its workspace's roles apply, and whoever may manage it gives session roles again
  ([session roles](mesh-sessions.md#how-a-host-decides)). Carrying them would take a section in the export, on the
  Pikibun server's side.
- **A private workspace is imported like any other**, by its one member: the export writes a file for it, the
  member imports it on a host of theirs and is recorded as its owner by that, and `adopt` gives them their own
  sessions. Two kinds of private session aren't reached: a portable one, which other connections of the computer may
  have open and which the identity key still marks, stays with the reason said; and the ones this computer's own
  Pikibun keeps (`pikibun serve`), which are in that Pikibun's state directory and not in a host's
  ([Not built](#not-built)).
- **A session whose workspace was never imported stays where it is**, as the Pikibun server left it. No workspace of
  the mesh is its, so nobody reaches it over the network. `pikibun mesh adopt` counts such sessions by their
  workspace. Importing the workspace's file later, and recording its members, gives them then: nothing expires.
- **Run again whenever something changed**: another member joined, a session finished, the host offers a model
  again. What was given isn't touched again.

## Bringing the host's person's own sessions

Giving waits for a workspace to be imported and for its owners to record who became whom, which a person moving
their own work to the beta doesn't need: on their own host, most sessions the previous version left are theirs,
spread over the Pikibun server's workspaces, some of them private ones. So the host's own person also lists every
session a Pikibun server made on the host and **brings** the ones they choose into any workspace they start sessions
in, as theirs (`formerSessions` and `bringFormer` in `apps/runner/src/mesh/sessions.ts`, what an answer holds in
`packages/shared/src/mesh-former.ts`, `pikibun mesh bring` in `mesh-cli.ts`, and the app's
`HostFormerSessionsSection` in `apps/nsh/src/settings/host-former.tsx`).

- **Whose they are.** A session the Pikibun server made names its owner there (`ownerId`) and the host's owner there
  (`connectorOwnerId`). Only one whose two are the same is brought: the host's person owned it there. A member's
  session on the host stays, with the reason, for `adopt` to give to whom they became. **Proposed**: the host's
  person could read a member's session from the disk anyway, but bringing it would put that member's conversation
  where the target workspace's owners and admins read it, which the member never chose. That the host's owner on
  the Pikibun server is the host's person now is what the host's state directory says: it is the same directory.
- **Wherever it was.** The Pikibun server's workspace doesn't matter, and nothing need be imported: the person
  chooses the workspace, where they must have a role that starts sessions (a viewer is brought none). Over the
  network, a device of theirs that a workspace turned off is refused there, as when it starts a session.
- **Which can't be brought.** The same as for giving: a portable session, one whose model the host doesn't offer,
  one whose ID a session of the mesh has, one that is working, and what the runner refuses as it gives (a sandbox the
  host no longer has). A session working when the previous version stopped stays: its runs were never settled, and
  the runner moves no session with work in progress. Letting it finish with the previous version brings it.
- **What bringing does** is what giving does, with the host's person as the owner: the folder moves, the record is
  written again (`#give`), and the session keeps and loses what a given one does.
- **Who asks.** `pikibun mesh bring` on the host, or the app through two requests a host answers for its own
  person's devices alone (`former-sessions` and `former-bring`, actions of `own`, as for its settings), the second
  one slow. Neither is a session request: another member's device is told nothing of what the previous version left.
  A request brings 50 sessions at most, and the app sends 10 at a time; the host brings one at a time, after any
  giving already under way. Asking again for one already brought answers that it was.
- **The listing** names at most 500 sessions: the ones that can be brought first, newest first, then the ones that
  stay, so that sessions that stay never hide one that can be brought. It counts the rest, and bringing some lists
  more; `pikibun mesh bring WORKSPACE --all` lists again after each round, until a round finds nothing new to bring.
- **One session's failure is its own.** A session whose check or move fails stays, with the reason, and the others of
  the request go on; the app says how many were brought before a request that failed.

## What it doesn't protect against

- **Whoever imports a file says where it came from, and the workspace's owners say who became whom.** The export
  has no proof in it, and a member of the server has no key. An owner can record an accomplice as a member whose
  sessions they want, and every host that then gives that member's sessions gives them to the accomplice. An owner
  already reads, messages and manages every session of the workspace; what the record adds is a session's
  ownership.
- **Anyone can found a workspace that says it was imported from yours.** A host's person who joins it and runs
  `adopt` for it gives it their host's sessions of that workspace, and its founder decides who gets them. So the
  command gives nothing by default, names the log's ID, who imported it and each session's new owner, and where a
  host keeps two workspaces that claim one source, `pikibun mesh adopt` says so. Reading that is the host's
  person's part: nothing else tells the two apart.
- **A session is given by the host it is on.** A member whose sessions are on another member's host gets them when
  that host's person runs the command, and not before.
- **A given session's owner isn't corrected.** A record changed afterwards moves nothing that was given. Someone who
  was given a session by a wrong record keeps it; an owner removes them from the workspace, and the session then
  answers nobody. Nothing changes a session's owner yet, for these or for any session of the mesh.
- **A workspace that was handed over carries its settings in its successor's founding operation**, as they were
  then. A host that keeps the first log reads where it was imported from there. One that only keeps the successor,
  as a member who joined after the hand-over does, reads the successor's founding: an admin who changed
  `import.source` before the hand-over would be believed there.
- **A record is read by every member**, as all of a log is: who was which account on the Pikibun server, by its ID.
  The members of that workspace saw each other there.

## What is built

- **A host alone**: `LocalConnector`, which only starts the mesh; `pikibun connect` and the app's host, and their
  messages.
- **The records**: their form, `import` and `import --as`, `invite --member`, and `imported` to list and set.
- **Giving**: `adopt` to count, to list and, with `--give`, to give, and the runner's `adopt`.

Checked by `tests/mesh-host-alone.test.ts`, between hosts on one computer with no relay, on Linux, and by
`tests/host-cli.test.ts` for the app's host. CI's `platforms` job runs the first on macOS too; on Windows only its
two tests of a record's form and of a given session's record run, as
[the tests that start a session are skipped there](mesh-sessions.md#what-is-built). What was checked:

- A connector starts, makes no pairing and no identity key, opens no connection and asks no Pikibun server
  anything; `pikibun mesh` founds a workspace through it, a peer joins, starts a session on it and gets an answer;
  started again, it is the same person's device with the same session.
- `pikibun connect`, run as a process, prints the lines above, asks for nothing, is found running by
  `pikibun mesh status`, and ends when told to; with `--server` or `--pairing-id` it is refused, and says a host
  pairs with nothing. The app's host, run as a process (`tests/host-cli.test.ts`), is enrolled by a code, reports
  `connected`, says whose device it is, refuses to start as another identity's device, and stops.
- A runner's state as a Pikibun server's sessions leave it (made by the runner itself, with that server's kind of
  record: its workspace's row, its users' IDs, its connector) is listed by workspace; importing records the
  importer; an owner's invitation with `--member` admits with the file's role and the record is in the log the new
  member fetches; an admin's record is refused by the command and by the log; a setting that says the workspace
  came from elsewhere changes nothing.
- `adopt --give` gives the sessions whose owners became members, and leaves, each with its reason: one nobody is
  recorded for, one whose person was removed, one that is working, and one of a workspace nobody imported. The
  given sessions are read over the mesh by their new owners and by the workspace's members, with the conversation
  and the files they had; a message sent in one runs; its owner restarts it; it has no session roles; someone
  outside the workspace reaches nothing. Run again after another member joined, it gives theirs, and finishes one
  whose folder had been moved without its record. After the workspace was handed over, a session is given to the
  log it continues as.
- A second owner's host, which has the log and not the file, invites a member by their ID and lists who became
  whom; the host that gives leaves that member's session until it holds their log, and gives it after a sync. A
  session whose ID a member asks a new session for is refused them.
- A host that isn't running lists and gives nothing, and the command that answers for it while a code is open
  records who used the code; a workspace founded in the mesh has no such sessions; and two workspaces imported
  from one are both named for its sessions, with the warning.
- A portable session and one on a model its host no longer offers stay, each with its reason.
- In the Linux sandbox: a session is given with its files and works on; a packed one is given packed, its
  conversation is read and its files are refused as packed; a session that runs on the host in a folder its owner
  chose is given to the host's own person and works on there; another member's stays.

Each of these checks was removed in turn to see a test fail for it: that the record's key is an owner's, that the
command refuses anyone else, each of the six reasons a session stays, the founding operation as where a workspace
came from, the one record a member, the ID a new session may not take, the record signed when a code is used, the
tool left out, and that a host starts no Pikibun of the computer's own and makes no identity key.

Not checked: two computers, a relay; a session with clones from the host's repository cache, one of the legacy kind
with pinned repositories, the macOS and Windows sandboxes; a state directory a real Pikibun server filled, or one
with hundreds of sessions; a rename refused because the two folders are on different file systems, which is
answered with a reason and not copied; and what the app or the Pikibun server show for a given session.

## What the owner is asked to confirm

1. Only an owner records who a member of the Pikibun server became; an admin doesn't, for any member.
2. Importing records the importer as the file's owner, unless `--as` says otherwise.
3. Giving is the command of each host's own person, for the sessions on that host, and names the workspace: nothing
   gives by itself when a record arrives.
4. A session that was given isn't given back or to someone else when its record changes.
5. A session keeps the tools it had but for the ones a Pikibun server served, and loses its owner's Git identity
   and environment variables.
6. A host starts neither the computer's own Pikibun nor reads the identity key: both went with the Pikibun
   server.
7. Where a workspace was imported from is what its first log's founding operation says: no setting changes it, an
   owner's included.

## Not built

- **The app**: no screen shows who became whom, or gives members' sessions; an app's invitation can't name a member
  of the file. Both are `pikibun mesh` commands on a host. The app brings the host's person's own sessions
  ([Bringing](#bringing-the-hosts-persons-own-sessions)).
- **A session working when the previous version stopped** stays until that version lets it finish: nothing settles
  an interrupted run of a session the mesh doesn't run.
- **Sessions in another state directory**: the private sessions of the computer's own Pikibun
  (`~/.local/share/pikibun/server`), and portable sessions. `adopt` reads the host's own state directory only, and
  [nothing else reads them](mesh.md#what-went-with-the-pikibun-server).
- **Session roles and schedules**, which need the Pikibun server's export to carry them.
- **A session whose model its host no longer offers** stays. A session the host already has opens
  without its model ([A session outlives its model](runner-session.md#why-some-seams-are-where-they-are)), but giving
  one still asks for it, and nothing gives it another model.
- **A session's owner** can't be changed, for these or for any session of the mesh.
- **A workspace with many records can't be handed over**: a successor's founding operation carries at most 256
  settings ([the logs' rules](mesh-log.md#settings)), and each record is one. Taking records away once their
  sessions were given is by hand, and nothing says when every host has given.
- **A limit on a workspace's list**: a host lists a workspace's newest 500 sessions (`meshLimits.sessions`), and a
  workspace that moved may have more on one host. The older ones are reached by their ID.
