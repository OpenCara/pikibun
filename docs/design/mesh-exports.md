# Exports of a session and of a workspace

Status: built on the cut-over branch of [the mesh](mesh.md), as part 7e of [step 7](mesh.md#step-7-in-parts). The
two files' forms, how a session's is cut to fit and how a workspace's is read again, are
`packages/shared/src/mesh-exports.ts`. A host answers a session's `export` in `apps/runner/src/mesh/sessions.ts`;
`pikibun mesh export` and the copy `pikibun mesh import` founds are in `apps/runner/src/mesh-cli.ts`, with the
`export` and `copy` commands in `apps/runner/src/mesh/control.ts` and `foundCopy` in
`packages/shared/src/mesh-logs.ts`. The app's door answers both names (`packages/client/src/mesh-api.ts`), and its
buttons save the file (`apps/nsh/src/lib/exports.ts`, in a browser through `saveTextFile` in
`apps/nsh/src/lib/files.ts`, which a person's backup in the app saves with too). Every choice
here that changes who may read what is marked **Proposed**: it is built that way, and it is the owner's to confirm.

## Why

A Pikibun server wrote both exports from its database, and they [went with it](mesh.md#what-went-with-the-pikibun-server).
In the mesh, what a session holds is on its host, and what a workspace holds is its log, which every member's device
keeps. An export is that, written as one file a person keeps and reads without Pikibun.

What the Pikibun server's held (`apps/server/src/data-export.ts`, before the cut-over):

- **A session's**, for its owner alone: its record, its grants, the tools granted in it, its backups, restores and
  pushes, and its audit. Not its conversation: that was in its backups.
- **A workspace's**, for its owners and admins: its settings, members, models, agents, repositories, push identities,
  network policy, session database and audit, with the exporter's own sessions in full and the records of the others.

## A session's export

Asked of the session's host, as a `session` request with the action `export` and no body, and decided as every
session request is ([how a host decides](mesh-sessions.md#how-a-host-decides)): the device, the person it acts for,
that person's role in the log the session's own record names. It needs `read`. Someone with no role is told what a
wrong ID is told.

| Field | What it holds |
|---|---|
| `format`, `version` | `pikibun-mesh-session-export`, 1 |
| `exportedAt`, `exportedBy` | When, and the person who asked |
| `host` | The host's device key, its name and its person |
| `workspace` | The log's ID and the workspace's name |
| `session` | Its ID, title, owner, when it started, its model, and where they apply when it was archived and packed, brief tool output, the pull request it opened and the session that started it |
| `people` | The name each person named in the file gives in their log |
| `agent`, `usage` | Its model and reasoning level now, and what it spent, as its view has them |
| `conversations` | Each conversation (the shared one, and each side ask): its ID, whether it writes or asks, whose it is, how many entries the file holds of it and how many it `left` out |
| `entries` | The conversations' entries, in order, each naming its conversation: who sent it, its text, its tool calls and results |
| `left` | How many of the earliest entries were left out to fit |
| `roles` | The session roles given on its host, for whoever manages the session |
| `activity` | What its host recorded of who changed it, oldest first ([the record](mesh-sessions.md#what-a-host-keeps-of-a-session)) |
| `connections`, `schedules` | The sessions it started and the messages between it and others, and its schedules ([between sessions](mesh-between-sessions.md)) |
| `incomplete` | Where one of those two couldn't be read, its name: the file is still written, with that part empty, and says so rather than look like a session that has none |

- **It is what the asker may read, shaped on the host**, by the function that shapes a view
  ([what a host sends](mesh-sessions.md#what-a-host-sends)): secrets redacted, for the owner too; tool output brief
  where the session shows it brief; a tunnel's link only for people who may write; no approval or sudo prompt.
- **It is made when it is asked**, from the session as its host has it then. The host must be up: a copy of a
  session's history elsewhere is an [open question](mesh.md#open-questions).
- **Left out**: the bytes of a message's images (an entry says it had them), the session's files, its worktree's
  changes and its artifacts, which are asked of the host each by its own name; its backups, which its owner's hosts
  keep and list ([backups](mesh-moves.md#backups)); and Pi's own database, which a backup holds.

### Why JSON, and its bound

**JSON**, two spaces deep, as the Pikibun server's exports were. An entry has a structure (who sent it, which
conversation, a tool call and its result, an error) that a page of Markdown would flatten into text no program can
read back; JSON keeps it, any text editor opens it, and `jq` or a few lines of any language turn it into a page.
Markdown was not built beside it.

**At most 24 MiB less 64 KiB.** A session's answer over the mesh is at most 24 MiB
([requests with a body, large answers and streams](mesh-sessions.md#requests-with-a-body-large-answers-and-streams)),
as a backup is. The host keeps the latest entries that fit and leaves out the earliest, and says how many, in all and
for each conversation; a record too large to fit with no entry at all (a session's messages and schedules) is
refused with 413. Paging the earlier entries through `entries` would let a device put any length together, but the
file it writes would then have no bound either, and a phone has to hold and share it; one answer, bounded as a
backup is, was chosen.

**Proposed**: a Pikibun server let only a session's owner export it. Here whoever may read the session may, since
`view` and `entries` already give them all of it; its roles are in it only for whoever manages the session, who
reads them with `grants`.

## A workspace's export

Made on the device that asks, from what it keeps and what it reaches. Nothing is asked of the workspace but the
session lists its hosts already give.

| Field | What it holds |
|---|---|
| `format`, `version` | `pikibun-mesh-workspace-export`, 1 |
| `exportedAt`, `exportedBy` | When, the person and the device |
| `workspace` | The log's ID, its name, its founder, its owners in their order, its rules' version, and the logs it continues and was handed to |
| `members` | Each member's person, name, role (and the role an owner stepped down from, until confirmed), and their devices: key, kind and name |
| `settings` | The log's settings as they are: repositories, network policy, tool groups, settings for sessions, and any other |
| `offers` | What members offer it, with the owners' and admins' answers and who gave them |
| `history` | Every operation of its log this device keeps: its ID, the time it claims, its actor and device, what it does, and whether the rules counted it |
| `hosts` | Each host of its members: `listed` with the sessions it lists, or `stopped` (this host, not running), `unaddressed`, `unreachable` or `refused`, with what it said |

- **No secret is in it.** A log holds none ([decision 6](mesh.md#decisions)); an offer of a credential names the
  account and the host that keeps it.
- **It is one device's view.** What hasn't reached it yet isn't in it, and a host that doesn't answer is named with
  no sessions. The command line gives a host 10 seconds to list; the app uses the lists it keeps for its session
  list.
- **At most 64 MiB**, or it is refused; a log has at most 8,192 operations.
- **Proposed**: a Pikibun server let only owners and admins export a workspace. Here every member may: each member's
  device keeps the whole log and lists every session of the workspace, so the file holds nothing they can't read.

## Read again, as a copy

`pikibun mesh import` reads a Pikibun server's export; it now also reads a workspace's export from the mesh, told
apart by its `format`, and founds a **new** workspace from it. It can't be imported as the same workspace:

- **A workspace is its log**, signed operations that every member's host keeps and judges. The export is that log
  as one device read it, without the signatures, so no host could judge it, and anyone can change the file. Bringing
  a device's logs back is what [a person's backup](mesh-backup.md) does, signed.
- **A copy is worth having.** With every owner lost, the members start a new workspace
  ([decision 2](mesh.md#decisions)): from an export they start it with its settings. And a workspace can be set up
  again from another's.

What a copy carries, **Proposed**:

- **Every setting**, but `import.source` and the `reserved.import.member.` records, which would make the copy claim the
  sessions a Pikibun server made for the first one ([who a member became](mesh-host-alone.md#who-a-member-of-the-pikibun-server-became)).
  The first 256 are in its founding, the most a founding holds, and the rest are set right after it. A setting no log
  takes (a key that isn't one, a value over 16 KiB) is named and left. Tool groups that name members count again
  once those members join, since a person's ID is the same in every workspace.
- **The extensions** whose offer an owner or admin accepted or disabled, by someone still a member, offered again by
  whoever imports. Where two members offered one extension, the copy has it as the log does, by the same function
  (`workspaceExtensions`): an accepted offer counts over a disabled one. Pikibun's own (`piki:`) and those a new workspace offers itself (`defaultWorkspaceExtensions`, at the exact version and with the digest Pikibun gives it, or none where it gives none; the `cc-safety-net` guard among them) keep the answer they had; any other the file had on comes turned off (`importKeepsOn` in `packages/shared/src/mesh-import.ts`), and the command lists each with the name `pikibun mesh accept` turns it on by. The file is unsigned and anyone's to change, so it shouldn't choose code that runs in the new workspace's sessions (finding 130 of #654). The command also names every
  setting it carried, so the importer sees what the file set (a network policy, repositories) before anyone uses it.
- **Nothing else.** Members join by a code each: the command lists them with the roles they had, and
  `pikibun mesh invite` makes the codes. What members offered of their own (a host, a credential, an MCP server, a
  document, a skill or a plugin) goes through their own hosts, and each offers it again. Sessions stay with the
  workspace they were made in. The history stays in the file.

The app doesn't import an export. A person's [workspace templates](mesh-templates.md) are copies made the same way,
from a workspace's log on one of their hosts rather than from a file.

## The app and the command line

| Name | What the app's door does |
|---|---|
| `GET /api/sessions/:session/export` | Asks the session's host, with five minutes to answer, checks that what came back is that session's export, and gives it with a file name |
| `GET /api/workspaces/:workspace/export` | Makes the workspace's export on the device, from its logs and its hosts' lists |
| `PUT /api/workspaces/:workspace/database/automatic-backups` | Waits for nothing planned (`later`), as the map's other names of a workspace's database do: the database [went with the Pikibun server](mesh.md#what-went-with-the-pikibun-server), and with it the backups it took. A session's backups are made when its owner asks ([backups](mesh-moves.md#proposed)) |

The buttons that asked the Pikibun server work again: **Export** under **Details** in a session's panel, now for
everyone who reads the session, and **Data export** under **Workspaces**, now for every member. In a
browser the file is downloaded. The native apps write it to `exports` in their data folder and open the system's
share sheet where there is one (iOS, Android, macOS), and say where the file is; for that the app asks for the
`share` capability and for that folder. Windows and Linux have no share sheet, so there the system's save dialog asks
where the file goes, and only that file is written (`saveWhereChosen` in `apps/nsh/src/lib/files.ts`); cancelled,
nothing is, and where no dialog opens the data folder keeps it. A browser downloads it as a person's backup is downloaded in the app
(`page.saveFile`). A native app that can't write the file says why (a full disk, say), and one whose share sheet
fails says where the file was saved.

```
pikibun mesh export WORKSPACE FILE                       the workspace's export
pikibun mesh export WORKSPACE FILE --session ID          a session's, from this host
pikibun mesh export WORKSPACE FILE --session ID --host DEVICE
                                                         a session's, from a member's host
pikibun mesh import FILE                                 a workspace founded as a copy of the export
```

The command writes the file `0600`, in place of one already there. Where the host runs, the running host writes it,
since an answer through the [control directory](mesh-hosts.md) is at most 32 MiB, less than an export may be; where it doesn't, the command opens
the host's endpoint for the time it takes. A host exports its own sessions only while it runs, as it lists them.

## What it doesn't protect against

- **An export is plain text.** Whoever has the file reads it: the conversation, with only what looks like a secret
  hidden, and every member, device and setting of a workspace. The command line writes it for its user alone; the app
  leaves it in its data folder and wherever it is shared.
- **Nothing signs it.** It is what one host or one device said at the time, and anyone can change it. A copy founded
  from a changed file has the changes in it, which its founder, as its first owner, could make anyway.
- **It outlives what made it.** A member removed after exporting keeps the file, as they keep what they read.
- **A host's person reads everything on the host**, and a modified host exports what it likes; a host's list of
  sessions is its word.

## What was checked

`tests/mesh-exports.test.ts`, between hosts and an app on one computer over loopback with no relay:

- A session's export holds every entry and counts them by conversation; cut to a bound, it keeps the latest, fits
  the bound and says how many it left, in all and for the conversation; a record too large for any entry is refused;
  the bound is a session's answer less 64 KiB; what isn't an export of that session isn't taken for one; `export`
  needs `read` and parses as a request; the map has both names and every database name waits for nothing planned.
- A workspace's export read as a copy keeps its settings, but the import's records, names the settings no log takes,
  carries the extensions answered and not one nobody answered nor any other offer, counts an accepted offer of an
  extension over a disabled one and none from someone who is no member, lists its members; a newer
  version, another format and a name of two lines are refused; 300 settings split at 256.
- Hosts, in a session run on a host without the sandbox: a viewer exports a session they read, its secret hidden,
  without its roles, with its activity oldest first and the names of the people in it; its owner's has its roles;
  someone with no role is told what a wrong ID is told; a body is refused. The command line writes a session's
  export `0600` from a member's host named by the start of its key, and from the host that keeps it; refuses one
  from a host that isn't running, `--host` without `--session`, a folder that isn't there, and a workspace the host
  doesn't keep. It writes a workspace's export with its members, settings, offers, history, and each host listed,
  stopped or refused. Another host imports that as a copy: founded by its person, with the settings and the
  extensions as they were answered, all offered by that person; and `--as` is refused with it.
- The app's door: a member's app exports a session and the workspace, names the files, and is refused a session
  that doesn't exist and a workspace it doesn't keep.

`tests/mesh-app-map.test.ts` checks the map and this design's table of it. In the app's own tests, headless:
**Export** in a session's panel on the web build hands the file to the page to download (`apps/nsh/tests/panel.test.tsx`),
and **Data export** of a workspace on macOS writes it to `exports` in the app's data folder and gives it to the share
sheet, says why when the disk is full, and says where it was saved when the share sheet fails; on Windows it writes the
file the save dialog answers, none when it is cancelled, and to `exports` where no dialog opens; each stood in for
(`apps/nsh/tests/settings.test.tsx`).

## Not checked

- **The app on a device**: a download in a real browser, a file written in a native app's real data folder, the
  share sheet, and the save dialog of a desktop without one.
- **An export near its bound**: a session's near 24 MiB over the mesh, or a workspace's near 64 MiB.
- **A packed or archived session's export**, a session with images, and one with schedules and messages.
- **A copy with more settings than the control directory takes** (2 MiB) from the command line to a running host.
- **Two computers, and a relay.**
