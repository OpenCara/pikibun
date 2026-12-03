# A person's backup, kept by their account

Status: built on main, as part 7b of [step 7](mesh.md#step-7-in-parts): decision 13's account, in the half that
keeps a [backup](mesh-backup.md). The service's side is `apps/server/src/authority/backups.ts` with the
`identity_backups` table (`migrations/sqlite/0106`, `migrations/postgres/0099`); a device's side is
`packages/shared/src/mesh-account.ts`, which signs in and reads, replaces and deletes the backup; and
`pikibun mesh account` in `apps/runner/src/mesh-cli.ts` drives it on a host. The app's screens for it are 7c's.

## Why

A backup file is only as safe as the place its owner keeps it, and a person who loses every device often loses the
file with them. Decision 13 lets them keep it with the project instead, or with whoever runs an
[account service](../self-hosting.md), without that service being able to read it or decide anything: no host asks
it who may do what, and Pikibun works the same for someone who never signs in.

## What the service keeps

- **One backup per account**, the file a device sealed ([its format](mesh-backup.md#the-file)), replaced as a
  whole by the next one. `GET`, `PUT` and `DELETE /api/me/backup`, behind the service's own sign-in.
- **It reads the header and nothing else**: it refuses what isn't a backup, or a version it doesn't know, so that a
  device isn't handed back something it can't open. The rest is sealed with a passphrase the service never sees.
- **At most 16 MiB**, a quarter of what a file may be: an account service holds many accounts in one database. A
  person whose backup is larger keeps it as a file.
- **What it learns anyway**: that an account keeps a backup, how large it is and when each was saved (its audit log
  records each save and deletion with its size). Nothing in a backup's header names its person.
- `/api/health` says `backups: true`, so a device can tell a service that keeps them.

## Signing in from a host

The service already signed apps in ([Signing in an app with a code](security-rationale.md#signing-in-an-app-with-a-code)).
A host uses the same three ways, and keeps the session it is given in `mesh/account.json` (`0600`), never a
password:

- **GitHub**: the host makes a PKCE verifier and prints the address of `/api/auth/native/start` with
  `callback=page`. Once the person signed in there with GitHub, the service's page now **shows the one-use code** it
  was handed, which the person gives the command; the host exchanges it with its verifier. The page shows a code only
  where it is one (43 letters and digits), and the code is worth nothing without the verifier, which never left the
  host. Before, the page showed nothing of it; the code was in its address already, where an app's web view reads
  it, so showing it exposes nothing new.
- **A username and its password** (`--username`), where the service takes passwords.
- **A `pikibun://auth/code` link** made where the person is already signed in.

## The passphrase and the password

Decision 13 left open how the backup's passphrase relates to the account's password, since a password sign-in
shows the service the password. **Proposed, and built**: they are two secrets. The passphrase never leaves the
device, the password never seals anything, and the command says not to make them the same. The other way, deriving
both from one secret and sending only the half that signs in, was set aside:

- **A GitHub account has no password**, so a second secret is needed there anyway.
- **A password typed in a browser**, on the service's own sign-in page, would have to be derived the same way by that
  page, and the service serves that page: it could serve one that doesn't derive.
- **Derived or not, a guess at the one secret is checked against the backup** by whoever holds the file, the
  service included; deriving makes the service's view of the password no weaker than its copy of the backup, and
  no stronger.

So the account's sign-in protects who may replace or delete the backup, and the passphrase alone protects what is
in it.

## The commands

- `pikibun mesh account sign-in URL`: with GitHub, `--username NAME`, or a code link in place of the address.
- `pikibun mesh account`: who the host is signed in as, until when, and the backup the account keeps.
- `pikibun mesh account backup`: seal a backup as [`backup`](mesh-backup.md#making-one) does, and keep it in the
  account. Where the account keeps one already, it is replaced only with `--replace`: on a new host, whose identity
  is still the one it made for itself, a backup before `restore` would put that empty identity in place of the only
  copy.
- `pikibun mesh account restore`: fetch it and restore it as [`restore`](mesh-backup.md#restoring) does: on a new
  host, sign in first.
- `pikibun mesh account forget` deletes it there; `pikibun mesh account sign-out` ends the host's sign-in and leaves
  the backup. Where the service can't be told, the host keeps its session and says so, since a session it forgot
  could no longer be ended from it, and the command can be run again. Signing in again ends the session it
  replaces.

## What it doesn't protect against

- **The service has the file**, and can try passphrases on it offline, as anyone with the file can.
- **Whoever takes over the account can replace or delete the backup.** A replaced one is sealed with their
  passphrase and opens for nobody else; a deleted one is gone, unless the person kept the file too.
- **A host's session is a bearer token** in its state directory, as its device key is: whoever reads that directory
  can use the account until the session ends or is signed out (it is listed under the account's signed-in devices).
- **The service can refuse service**, or lose the backup. It decides nothing else.

## What was checked

`tests/mesh-account.test.ts`, against the service in the same process and a host on one computer:

- An account keeps one backup, which another account doesn't see; the next replaces it; what isn't a backup, a
  newer version, an extra field and one over 16 MiB are refused; without a sign-in nothing is read or written, and a
  browser's sign-in changes nothing without its CSRF token; deleting it, twice; the audit log's entries; a signed-out
  session reads nothing.
- Signing in with GitHub: the page shows the code it was handed and nothing else it is given; the code with another
  verifier is refused, with its own it signs in. Signing in by a code link a browser made.
- The command line: a wrong password signs nothing in; the session is kept `0600` without the password; signing in
  again leaves one session; a backup is kept in the account, and another replaces it only with `--replace`; signing
  out where the service can't be told keeps the session, and trying again ends it; a new host signs in, refuses a wrong passphrase, restores from it and keeps the workspace;
  forgetting it twice; signing out.

## Not checked, not built

- **The app's screens** for signing in and for keeping a backup in the account: [7c](mesh.md#step-7-in-parts).
- **The service run by the project** (decision 13 says it runs one): which address it has, who may sign up, and
  whether it keeps backups at all is the owner's to decide and set up. Nothing in the code names it.
- **Postgres**: the migration was written for it and not run here.
- **GitHub itself**: the sign-in was checked against a stand-in.
