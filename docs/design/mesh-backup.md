# A person's backup

Status: built on the cut-over branch of [the mesh](mesh.md), as part 7a of
[step 7](mesh.md#step-7-in-parts): decision 13's backup, in the half its owner keeps. The file and its sealing are
`packages/shared/src/mesh-backup.ts`; what goes into one and how a device is restored from one are `backup`,
`restore` and `restored` in `mesh-logs.ts`; `pikibun mesh backup` and `pikibun mesh restore` are in
`apps/runner/src/mesh-cli.ts`, and the app's side has `MeshClient.backup` and `restore`. An account keeps one too
([7b](mesh-account-backup.md)). The app's screens for it, and the person's private preferences it holds, are 7c
([Backups in the app, and a person's private preferences](mesh-preferences.md)).

## Why

A person is their log ([decision 5](mesh.md#decisions)), and their recovery code outranks every device of theirs.
But with every device lost, the code alone brings nobody back: `pikibun mesh recover` also needs the person's ID,
which nobody writes down, and a running host that keeps their log, which a person with one host doesn't have. A
backup is one file that holds all of it, and a passphrase that keeps it from whoever finds the file.

## What a backup holds

- **The person's ID and their recovery code**, and when and by which device the backup was made.
- **Their log**, every operation the device keeps of it.
- **The logs of their workspaces**: each one in which they have a role or a grant. A person working alone has
  nobody else to fetch them from, and their workspaces' settings (repositories, network, extensions, offers) are in
  them.
- **The logs of everyone in those workspaces**, since a workspace's operation is judged against its author's own
  log, and a host keeps nothing it can't judge.
- **Their private preferences**, as the device that makes it keeps them, where it keeps any: an optional field,
  added by [7c](mesh-preferences.md#in-the-backup), in a file that is still version 1.
- **The backup keys of their hosts** (`backupKeys`, at most 64, each 32 bytes and when it was made), which open the
  session backups those hosts saved in a folder or a bucket: the making host's own, those it was restored with and
  those the person's other hosts gave it (#777) on the command line, and those of the person's hosts that are up in
  the app. Their IDs aren't in the header (below), so a backup that replaces another is compared with what the
  person's hosts say they hold instead ([why](mesh-e2ee.md#where-it-isnt-worst-first)). Another optional field of version 1
  (#752, [why](mesh-e2ee.md#where-it-isnt-worst-first)); a host restored from the backup keeps them, and brings those
  backups in with `pikibun mesh backups bring`.
- **Nothing else.** No device key: restoring enrols a new device rather than copying one. No credential, session or
  a host's settings.

A backup is what the device had when it was made. What changed since reaches the restored device from the peers it
tells, and from the next sync.

## The file

One line of JSON, whose keys are in order:

```
{"cipher":{"iv":"…","name":"AES-GCM"},"format":"pikibun-backup","kdf":{"hash":"SHA-256","iterations":600000,"name":"PBKDF2","salt":"…"},"sealed":"…","version":1}
```

- **Its key** is PBKDF2 with HMAC-SHA-256 over the passphrase, in Unicode's NFC form so that the same text typed on
  two keyboards is the same passphrase, with a random 16-byte salt of the file's own and 600,000 rounds (OWASP's
  figure for PBKDF2-HMAC-SHA-256). It seals with AES-256-GCM under a random 12-byte nonce. Each file has a key of its
  own, so a nonce is never used twice with one.
- **The header is sealed too**: everything but `sealed`, as canonical JSON, is the cipher's additional data. A file
  whose rounds, salt or nonce were changed opens with nothing.
- **Why PBKDF2**, and not scrypt or Argon2, which cost an attacker more: a backup is to be made and opened on hosts,
  in apps and in browsers, and WebCrypto, which all of them have, has PBKDF2 and none of the others. A memory-hard
  function would be a library of its own on each platform. The rounds are in the header, so a later file can have
  more; a file is opened only with 100,000 to 10,000,000 of them, so that a crafted one can neither make opening
  last for ever nor be sealed with almost nothing.
- **The header says nothing of whose it is.** The person's ID, their code and the logs are all sealed: an
  [account service](mesh-account-backup.md) learns a backup's size and when it was saved, and that is all it is
  meant to. Nor does it name the backup keys inside, which #777 asked for so that a replacement could be compared
  without the passphrase: every Pikibun so far reads the header's keys exactly, and rebuilds the additional data
  from the fields it knows, so one more field would make each of them refuse the file as no backup at all.
- **A passphrase is 12 to 1,024 characters.** Nothing else is asked of it. It is all that protects the file from
  whoever has it.
- **Bounds**: a file is at most 64 MiB and holds at most 4,096 logs. Its header is read strictly: another format, an
  unknown key or a value out of its bounds is no backup, and a version newer than the device's says to update it. So
  are the sealed fields the device knows; those it doesn't know are ignored, within bounds ([versions](#versions)).

## Versions

`BACKUP_VERSION` (in `mesh-backup.ts`) is 1, written in the header and again in the sealed contents. A Pikibun opens
a file of its own version. Of a file of a newer one, whether its header or its sealed contents say so, it says that
it was made by a newer Pikibun: update it, then restore. `pikibun mesh restore`, `pikibun mesh account restore` and
the app all show that refusal.

- **A field a newer Pikibun added is ignored** (#775). Inside the seal, the required fields (`person`,
  `recoveryCode`, `madeAt`, `madeBy`, `logs` and `version`) and the optional ones the device knows (`preferences`
  and `backupKeys`) are checked as strictly as before; any other field is left out of what is restored. The
  passphrase seals and authenticates the contents, so whoever added a field knew it, and ignoring it is safe. There
  may be at most 16 such fields, of at most 1 MiB together as JSON: more, or larger, in contents that are otherwise
  valid, and the device says the backup was made by a newer Pikibun, as for a newer version. Only fields at the top
  of the sealed contents are ignored: one added inside a log, a backup key or a preference is refused as before. A
  preference of a name the device doesn't know is skipped, as it always was.
- **So a new optional field keeps the version**, where a Pikibun that ignores it still restores the rest as it was
  meant, and the field stays within those bounds.
- **Only a change that older versions must not misread bumps `BACKUP_VERSION`**: one that changes what a field they
  know means, or a new field without which they would restore the rest wrongly. They then refuse the file and say
  to update, rather than restore something other than what was backed up.
- **A change to what older versions check strictly is refused by them anyway**, and they don't say to update: a key
  added to the header, a required field changed or dropped, a field added inside a log, `preferences` or
  `backupKeys` in another shape or past their bounds, or a log of a kind they don't know. Make it a new optional field where it can be one.
- **A Pikibun from before #775** (connectors up to 0.65.0, apps up to 0.57.0) refuses any sealed field it doesn't
  know, and says only that the backup's contents aren't what a backup holds. `backupKeys`, added to version 1 by
  connectors from 0.62.0 and apps from 0.54.0 (#767), made backups that the earlier ones refuse. Those can't be
  changed, so a backup is restored with a current Pikibun ([the note for people](../backups.md#backups-restores-and-exports)).

## Making one

`pikibun mesh backup FILE` reads the host's own state, whether the host runs or not, and asks it nothing. It needs
the recovery code: the one the host saved when it made the person, or one given with `--recovery-code -` (asked for
on a terminal, read from standard input elsewhere, so the passphrase then comes from `--passphrase-file`) or
`--recovery-code-file FILE`, which is checked against the log before anything is written. A code written after
`--recovery-code` itself still works, with a warning: it shows in `ps` and the shell's history (finding 117 of #654). The passphrase is asked twice on a terminal, without echo, or
read from standard input, or from `--passphrase-file`. The file is written `0600`, in place of one already there.
The command then says what the backup holds, that whoever opens it holds the recovery code, and, where the host
still keeps the code, how to forget it there: a backup kept elsewhere is what makes forgetting it safe.

The app's side makes one the same way (`MeshClient.backup`), from the code the device keeps or one it is given. A
browser can make one too, given the code.

## Restoring

`pikibun mesh restore FILE` opens the backup with its passphrase, then checks, before it writes anything, that the
person's log in it is valid, holds the operation that founded it, and that the recovery code's key is the one that
operation named. A backup whose code isn't its person's leaves nothing behind.

It then keeps the backup's logs, the person's first, then the members', then the workspaces', each judged as if a
peer had sent it; signs, with the recovery key, the operation that makes this host one of the person's devices, as
`pikibun mesh recover` does; and tells every host the logs name, the person's other devices and the hosts of their
workspaces' members, which then fetch what changed from it.

- **No other device needs to be up.** That is the case a backup is for.
- **Where the host runs**, the command keeps the logs in its state directory itself, whose files two processes may
  write ([where the logs are](mesh-hosts.md#where-the-logs-are)), and asks the host to enrol itself, through the
  [control directory](mesh-hosts.md) as `recover` does. So the passphrase and the backup's logs never pass
  through that directory; the recovery code does, as it does for `recover`, and so do the backup's private
  preferences, which the host keeps in that same state directory, so that it merges them in turn with what its other
  hosts send ([7c](mesh-preferences.md#in-the-backup)). Where no host runs, the command opens the
  host's endpoint for the time it takes.
- **A host that was someone else's device becomes the backup's person's**, as one does with `recover` or a code
  from `pikibun mesh enrol`. Restoring onto a device the person already has keeps the logs and changes nothing else.
- **The identity a host made for itself is dropped**, with its saved code, where it has no other device and no
  workspace founded by it or with it in: a host restored onto, or started by the command to restore, made one when
  it first started, and nothing else had it. One with another device or a workspace is kept, as `recover` and
  `join` keep every one.
- **A browser isn't restored from a backup**: it is enrolled by a code from one of its person's devices, as before.
  An app is (`MeshClient.restore`).
- **A log of the backup that can't be kept is skipped**, and counted: one that would pass 8,192 operations with what
  the host already holds, say.
- **The recovery code isn't saved** where a backup is restored. The backup has it.

## What it doesn't protect against

- **Whoever opens a backup holds the recovery code**: they can remove every device and enrol their own. The
  passphrase is all that stands between the file and that.
- **Guessing offline.** Whoever has the file tries passphrases on their own computers, at 600,000 rounds of
  HMAC-SHA-256 a guess. A long passphrase, and the file kept where few can reach it, are the defence.
- **An old backup works for ever**, since a recovery code can't be changed. Deleting its copies is the only way to
  take one back.
- **A backup is believed only as far as its signatures.** Its logs are judged as a peer's would be; the passphrase
  says only that whoever made the file knew it.

## What was checked

`tests/mesh-backup.test.ts`, between hosts and apps on one computer over loopback with no relay:

- Sealing and opening: nothing of whose it is shows in the file; a wrong or empty passphrase, a changed header, a
  changed byte, too few or too many rounds, a short nonce, an extra key in the header, a newer version, a file cut
  short and something else entirely open nothing; a short passphrase, a malformed code, no logs and no log of its
  person seal nothing; two seals of the same backup differ.
- Versions: a backup sealed with fields this Pikibun doesn't know opens without them, up to 16 of them of up to
  1 MiB together; more of them, larger ones, and a newer version inside the seal say to update; each required field
  is still required, and it and the known optional ones are checked as before beside a field it doesn't know, and
  beside too many of them; a field added inside a log is refused.
- A host's backup holds its person's log, then its workspace's member's, then the workspace; a wrong recovery code
  makes none, and neither does a host that forgot its code, unless given it. With the person's only host off, a new
  host restores it: it becomes their second device and an owner of their workspace, tells the member's host, which
  then counts what it signs, and drops the identity it had made for itself; a backup with another person's code is
  refused and leaves nothing; restoring twice changes nothing; a host whose own identity founded a workspace keeps
  it.
- The command line: `backup` writes a `0600` file without the code in it, refuses without the code once it is
  forgotten and takes `--recovery-code`, refuses a short passphrase; `restore` refuses a wrong passphrase, a missing
  file and another kind of file, says to update for a newer backup, whether its header or its contents are newer,
  restores a backup with a field it doesn't know onto a host that isn't running, leaving no recovery code of an
  identity it made as it started, and a backup onto one that is, and takes `--passphrase-file`.
- An app's backup, from the code it kept, restored onto another app.

## Not checked

- **Native Shell's WebCrypto** has PBKDF2 and AES-GCM, headless on Linux ([7c](mesh-preferences.md#native-shells-webcrypto)); it
  wasn't tried on a phone, macOS or Windows.
- **The prompt on a terminal**: the tests give the passphrase on standard input.
- **A backup at its bounds**, and how long 600,000 rounds take on a phone.
- **Two computers.**
- **Noticed while testing, and not changed here**: a device pulls one log change at a time, so a pull from a host
  that is off holds the others back for up to 30 seconds. A member's host that was syncing with the person's lost
  host when the restored one told it waits that long before it fetches.
