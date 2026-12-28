# Moving a session between hosts, and its backups

Status: built on the cut-over branch of [the mesh](mesh.md). Decision 8 lists transfers of whole sessions among what
the network carries, and the table of where the Pikibun server's work goes says of backups: sent host to host, with a
storage provider configured on a host. This is both. Every choice here that changes what people may do or what
others can read is marked **Proposed**: it is built that way, and it is the owner's to confirm.

A Pikibun server did both itself: it took a session's backup from its host, kept it in its own storage, and gave it
to the host that was to make the session again. With no server, the two hosts do it between themselves, and each
decides its half from its own logs.

## What is sent

A session's host makes its backup as it always has (`RunnerSession.backup`): the conversation's database, the files
of its home and worktree outside its clones, and for each clone the work its origin doesn't have, as one JSON text
of at most 24 MiB, or the conversation alone. The session must be idle. Nothing here changes what a backup holds or
what refuses one ([the runner's own limits](../backups.md) still apply).

A host doesn't push that to anyone. It **sets it aside for one host**, named by its device key, and answers with a
name for it (22 characters), its SHA-256 and its size. The other host then asks for it by that name, on a connection
iroh has proved is that device's, and is the only one given it. What was set aside waits a quarter of an hour, is
given until the other host says it arrived, and is replaced when the session is set aside again. A host holds
sixteen at once, as files only its user reads, which it deletes when it stops.

So neither host has to trust the device that asked: the first answers its session's owner and gives the files to
the host that owner named; the second answers the same person, fetches what it was told to, and checks the digest.

## Moving a session

1. The owner asks the session's host to hand it over (`handover`, with the other host's device key, and whether to
   send the conversation only). The host refuses anyone but the session's owner, a session that is archived, and a
   device that is no host of a member of the session's workspace.
2. The owner asks the other host to start a session `from` what was set aside: the first host's key, the name, the
   digest and the size. That host decides as for any start (the person starts sessions in that workspace, and the
   host is theirs or shared with it), fetches the files, and refuses unless they are that person's own session of
   that same workspace.
3. It makes the session again with a new ID, bound to itself and to the model the owner chose there, and tells the
   first host it arrived, with the new ID. The first host stops its session's work, archives it, and records where
   it went. If that last message is lost, both sessions stand, and the owner archives the first.

The session's roles are not copied: they were given on the first host, to people the second host's person never
agreed to (the app says so before it moves one). Its activity starts again, with where it came from.

**A session is made from another's files only on a Linux host with the sandbox** (`restoreSession` publishes the
new directory without replacing one, which it does on Linux alone, and builds the sandbox's folders). A host
without it refuses, and the session stays where it was. Any host sends one: a host without the sandbox sends the
conversation and the files, and refuses a session that has a clone in its worktree, as it refused its backup.

## Backups

A backup is the same text, kept instead of made into a session at once.

- **Whose host keeps it.** A host of the session's owner. Where the session runs on its owner's own host, that host
  keeps it. Where it runs on another member's, the owner names one of their own hosts, the session's host sets the
  backup aside for it, and that host takes it (`own`, action `backup-take`). A session's host refuses to keep a
  backup for anyone but its own person, and refuses to send one to a host that isn't the owner's. A person with no
  host of their own has nowhere to keep one.
- **Where on that host.** In its own state (`mesh/backups/data`), or with the **storage provider** set on it: a
  folder, or an S3 bucket with a key (`pikibun mesh storage`). The setting is a file of the host's
  (`mesh/backups/storage.json`), in no log, and the host says where it saves and never with what key. A backup stays
  where it was saved: one made before the provider changed is still read from the old place, and refused if that
  place isn't the one set now.
- **Sealed wherever it goes.** The host seals a backup with its own backup key before it saves it, in its state or
  with a provider, so a folder or a bucket holds nothing it can read ([how, and why one host's key](mesh-e2ee.md#where-it-isnt-worst-first)).
  The size and digest a host lists are those of what was sealed, which it checks once it has opened it again.
- **Past the host that saved it.** With a provider, the host keeps the sealed list of what it saved there beside it,
  and the person's backup holds the host's key, so another host restored from that backup brings them in
  (`pikibun mesh backups bring`) and reads, restores and removes them as its own. A backup records the place it was
  saved in, so one isn't read from a folder or a bucket set since ([how](mesh-e2ee.md#where-it-isnt-worst-first)).
- **What a host lists.** The session's ID, workspace, title, size, digest, when it was made, on which host, and
  whether it is the conversation only, for its own person's devices and nobody else's (`own`, action `backups`).
- **Restoring.** The owner asks the host that keeps it to set the backup aside for a host (`backup-hand`), and asks
  that host to start a session from it, as for a move. Nothing is archived. The host a backup was made on makes the
  session with the model it had; another host makes it with one of its own.

S3 is spoken with requests the host signs itself (AWS's Signature Version 4, over `fetch`), so the host gained no
dependency: an endpoint of one's own is asked by path, and AWS by the bucket's own name.

## Cloud drives and object stores (not built)

The owner decided that backups, of sessions and of [a workspace's room](rooms-and-agents.md#backups), can go to a cloud
drive (Google Drive, OneDrive, iCloud Drive and the like) or to an object store such as Cloudflare R2. What a backup
is, who keeps it and how it is sealed don't change: this is only about more places for the storage provider to be. As
each backup is sealed first, a drive holds nothing its provider can read.

| Where | How | Today |
|---|---|---|
| R2, and other stores that speak S3 | The `s3` provider with the store's endpoint. R2's is `https://<account>.r2.cloudflarestorage.com`, with the region `auto` | The setting takes it, and the host uses only the PUT, GET and DELETE of an object, which R2 has. Not tried against a real store |
| iCloud Drive | The `folder` provider, on a Mac signed in to iCloud, in a folder under `~/Library/Mobile Documents/com~apple~CloudDocs` | The setting takes it. Not tried |
| Google Drive, OneDrive or Dropbox with its desktop app on the host | The `folder` provider, in the folder the app syncs | The same |
| Google Drive or OneDrive on a host without the desktop app, such as a Linux server | A provider of its own, signed in on the host | To build |

**iCloud Drive has only the folder.** No API of Apple's that we know of lets a program on another system write to a
person's iCloud Drive: CloudKit's web services reach an app's own container. So a Linux or Windows host can't save there
by itself.

**What a synced folder doesn't say.** The host knows that a backup is in the folder, not that the drive's app sent it
on. The screen says so. On macOS, a program that launchd starts is refused iCloud Drive (`Operation not permitted`)
until its user allows it under Privacy & Security, though the same command works in Terminal. So setting a folder
writes, reads and removes a small file there first, as the running host, and refuses the folder with that reason
where it can't. A bucket and a drive are tried the same way.

### Google Drive and OneDrive

Two more kinds of `StorageSetting`, each an `ObjectStorage` (`put`, `get`, `delete`) as the folder and the bucket are.
Dropbox can follow in the same way if it is asked for.

- **Signing in** is the document accounts' way: a loopback page on the host, or a pasted address
  ([phase 9](mesh-brought-back.md#phase-9-oauth-that-comes-back-to-the-host-for-document-providers)), with the same
  clients. It is a sign-in of its own, since a document account may only read, and must stay so: agents read with it.
- **It reaches its own files alone.** OneDrive's `Files.ReadWrite.AppFolder` opens one folder made for the app. Google's
  `drive.file` opens only the files the app made **(verify)**. So a token that leaks opens sealed backups, and not the
  person's documents.
- **The token stays on the host**, kept as the S3 key is, sealed where the keychain is on, and in no log.
- **Size.** A backup is at most 24 MiB. OneDrive takes a file of up to 250 MB in one request. Google Drive wants a
  resumable upload past 5 MB **(verify)**.
- **Names.** OneDrive finds a file by its path. Google Drive lets two files have one name, so the host finds the one it
  made by its name in its folder, and writes over that one.
- **Bringing backups back** on another host takes the same account, and for Google Drive the same OAuth client, since
  `drive.file` belongs to a client **(verify)**. A host with a client of its own says so when it finds nothing there.
- **Needs, from the owner**: the project's clients with Google and Microsoft, which aren't registered yet. Until then a
  host's operator gives their own, as for documents.

### In the app

A host answers `host-storage` already, and no screen asks it: storage is set with `pikibun mesh storage` alone. The
host's page gets **Backups**: where they go, choosing another place, signing in, and what would be lost with the host.

Still as before: a session is backed up when its owner asks. Backing sessions up on a timer is
[not built](#not-built-not-checked), and matters more once there is somewhere safe to put them.

## From the app and the command line

The app already had the screens, which asked a Pikibun server. Its door answers them from hosts:

| Name | What it does now |
|---|---|
| `POST /api/sessions/:session/migrate` | Both halves of a move, to the host the chosen model is on |
| `GET /api/sessions/:session/migrations` | Nothing under way: a move is one step |
| `POST /api/sessions/:session/backup` | A backup kept on the session's host where that is the owner's, and otherwise sent to one of the owner's hosts, a trusted one first |
| `GET /api/sessions/:session/backups` | The session's backups, asked of each of the owner's hosts that is up |
| `POST /api/sessions/:session/backups/:backup/restore` | A new session from a backup, on the host the session is on, or on the one `modelId` names |

Cancelling a move and downloading a backup are gone: nothing waits to be cancelled, and a backup is a file on its
owner's host.

```
pikibun mesh backups                 the backups this host keeps of your sessions
pikibun mesh backups bring           those your other hosts saved with the storage set here, by the keys it was restored with
pikibun mesh storage                 where it saves them
pikibun mesh storage folder PATH
pikibun mesh storage s3 BUCKET --access-key KEY [--region R] [--endpoint URL] [--prefix P] < secret
pikibun mesh storage host
```

## Proposed

- **Only a session's owner moves it or backs it up**, as on a Pikibun server. An owner or admin of the workspace
  doesn't.
- **A backup goes only to its owner's hosts.** A member can't park one on a teammate's host, and a host's person
  can't take one of a member's session that runs there through this (they hold the files anyway: a host's person
  reads everything on it).
- **An enrolled browser sets a host's storage provider**, key included, as it changes the host's other settings
  ([a host's settings](mesh-host-settings.md)).
- **A move isn't undone and has no in-between.** A Pikibun server kept a migration that could be cancelled while it ran.
  Here the first session is untouched until the second exists.
- **Backups are not made automatically**, and none is removed by age. A Pikibun server did both on a workspace's
  setting.
- **The storage key is kept as given**, in a file the host's user reads, as tokens are, unless the host's keychain is on,
  which seals it ([the secrets](mesh-e2ee.md#where-it-isnt-worst-first)).

## What was checked

`tests/mesh-moves.test.ts`:

- The requests, strictly parsed; which ones a host is given five minutes to answer.
- A folder and an S3 bucket as storage, the bucket against a stand-in that keeps what it is sent: the path, the
  signature's shape, and that the secret is never sent.
- A host's backups in its state and with a provider, the change of provider, and what it says of its storage; what
  is set aside for one host, for a quarter of an hour.
- `pikibun mesh storage` and `backups`, what `storage` says is lost with the host, and `backups bring`.
- Backups in a folder and in a bucket brought in by other hosts given the first one's key, read, and removed from
  the list beside them; a list sealed otherwise refused; a backup refused from a folder set after it was saved.
- In the Linux sandbox, three devices of two people on one computer: a session with a file is handed over, refused
  to a third host, made again on the second with its conversation and its file, and archived on the first with
  where it went; then, on its own, a backup taken by the owner's host, listed, restored into a new session that
  reads the file, and removed.
- Hosts without the sandbox: one sends a conversation and refuses to make a session from it, the session stays as
  it was, and the host still keeps the backup.
- Through the app's door, in the sandbox: backup, conversation-only backup, the list, restore, and a move to a
  second host of the same person.

## Not built, not checked

- **A real S3 provider**: only the stand-in. **A backup near 24 MiB**, a session with clones, and a move through a
  relay: every run was small and on one computer.
- **Automatic backups, and removing old ones.** `own`'s `backup-remove` removes one; nothing in the app or the
  command line calls it.
- **Downloading a backup** to the device that asks.
- **A workspace's export and a session's export**: built in step 7 ([Exports](mesh-exports.md)). A session's export
  holds its conversation and record, not its files: a backup is still what holds those.
- **Moving to a macOS or Windows host, or to a Linux one without the sandbox.**
- **The app's screens driven in the app**: the checks are at its door.
