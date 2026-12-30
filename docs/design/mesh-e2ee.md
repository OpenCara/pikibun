# End-to-end encryption in the mesh: an evaluation

Status: an evaluation of the cut-over's branch, with what it would take to close each gap. Gaps 2 and 6 are closed
as far as said under each (`apps/runner/src/mesh/backups.ts`, `apps/runner/src/mesh/sealed.ts`,
`apps/runner/src/disk-encryption.ts`, with `tests/host-secrets.test.ts` and `tests/mesh-moves.test.ts`), gap 1 as
far as a browser allows ([signed web builds](mesh-web-signed.md)), and gap 3 as said under it
([a workspace's relays](mesh-relays.md#a-workspaces-relays)); where a choice is the owner's to make,
it is marked **Proposed**.

## What "end to end" can mean for Pikibun

The ends of a conversation with a session are the devices of the people who use it and **the host that runs it**. A
host has to read a session to run it: its agent, its model calls and its tools work on the prompts and files in the
clear, so nothing can be encrypted from the host itself, and whoever runs a host sees every session on it
([Hosts](../hosts.md#sharing-a-host) says so). The model provider sees what the host sends it, as it would for Pi in
a terminal.

So for Pikibun end to end means: **between a person's device and a host, and between two hosts, nothing in the
middle reads or changes what is said**: not a relay, not a network, not a push service, not a storage provider,
not the account service, and not whoever serves the web page. Measured against that, most of the mesh is end to end
already, by its design ([decision 9](mesh.md#decisions)); the gaps are at its edges.

## What is end to end today

| What travels or is kept | How it is protected | Who else learns what |
|---|---|---|
| Everything between a device and a host, and between two hosts: session requests, views and watches, [a workspace's room](rooms-and-agents.md#where-it-is-kept), logs, codes, credentials passed between trusted hosts, a session's parcel when it moves, lent MCP calls and document reads, credentials serving another host | iroh's QUIC connections (TLS 1.3), each end authenticated by its Ed25519 device key, which iroh proves (`apps/runner/src/mesh/iroh.ts`, `packages/shared/src/mesh-transport.ts`) | A relay forwards packets it can't read or change, and learns who talks to whom, from which address, when and how much ([relays](../relays.md)). Directly connected peers on a LAN or tailnet involve no relay. Each device chooses its relays, and the app names the one carrying each connection to a host (gap 3) |
| A browser's connection to a host | The same iroh, in WebAssembly, over a WebSocket to a relay ([mesh-browser.md](mesh-browser.md#relays-a-browser-can-use)) | A browser has no direct path, so a relay always carries it and always learns the metadata |
| A person's backup: recovery code, logs, private preferences, their hosts' backup keys | Sealed on the device with a passphrase: AES-256-GCM under PBKDF2-HMAC-SHA-256, 600,000 rounds (`packages/shared/src/mesh-backup.ts`) | The account service that keeps it reads its header alone, and can guess passphrases offline |
| The web page's code, once a browser keeps a signed build | The release key's signature over a manifest of every file, which the service worker checks before it keeps and serves them ([signed web builds](mesh-web-signed.md)) | The site that serves the page can't change it quietly; it can replace the service worker, which the page then reports |
| Web Push to a browser | Encrypted by the person's own host for that browser ([RFC 8291](https://www.rfc-editor.org/rfc/rfc8291), `apps/runner/src/mesh/web-push.ts`) | The push service learns when and how much, not what |
| The logs of people and workspaces | Signed, not encrypted: they hold no secret by rule ([mesh-log.md](mesh-log.md)) | Every member's devices keep the workspace's; carried over iroh, so nobody else |

Two properties come with iroh's TLS 1.3 and need nothing of Pikibun: forward secrecy, as each connection's keys are
agreed afresh, and no certificate authority: a peer is its key, which the logs name.

## Where it isn't, worst first

1. **Whoever serves the web page. Built, as far as a browser allows.** A page runs whatever script it was served with, and that script signs with the
   browser's key while it is open ([what that comes to](mesh-browser.md#what-whoever-serves-the-page-can-do)): it
   reads all its person may read, and signs what an admin may. Everything else in the mesh is end to end except
   against the page's origin, which is the end. The native apps don't have this hole: their code is the installed
   app's.
   Now ([signed web builds](mesh-web-signed.md)) the release signs each web build's manifest with the
   release key, and a service worker keeps a browser to the signed build it first took, serving the page and every
   file of the app from what it checked, and refusing a build that is unsigned, signed otherwise or older. What a
   browser doesn't allow is what is left: a first visit is trust on first use, Shift-reload bypasses the worker, and
   the site can always replace the worker itself, whose code then has the key at once (measured: 15 to 23 ms after the
   browser fetched it). The page the kept worker served sees that, stops signing and tells its person to remove the
   browser; from the next load the site's page is back. So a site that turns hostile can no longer change the page
   quietly, but it can still act as the browser for as long as its worker runs. Short of a browser's help, a host can
   serve the page itself, which makes the host's person the one to trust, as they are already for its sessions.
2. **A session's backups with a storage provider. Built.** A host kept the backups of its person's sessions in its
   own state, in a folder, or in an S3 bucket as the parcel itself: the conversation and the files in the clear.
   Now it seals each one before any of them gets it: AES-256-GCM under the host's backup key (`backups/key.json` in
   its mesh directory, 32 random bytes made on first use), a nonce of its own, and the backup's ID as additional
   data, so a file put in another backup's place, or sealed by another key, doesn't open; the index records that it
   is sealed, and the size and digest of what was sealed, which reading checks after opening. Backups made before
   are read as they were. **Proposed**, rather than the key shared between the person's trusted hosts this note
   first proposed: the key stays on the host that saved the backups, and a host whose state is lost no longer takes
   them with it (review finding 143 of #654, decided in #752):
   - **The list goes with the backups.** Each time a host saves a backup in a folder or a bucket, or removes one, it
     writes the list of what it saved there beside them (`index-<key ID>.json`, where the key ID is a SHA-256 of the
     key), sealed with the same key and with its own name as additional data. The list names each backup's session,
     workspace, title, size and digest, so a folder holds nothing it can read, and nothing put in the list's place
     opens. A host keeps it current rather than the person's backup, which would be out of date with the next session
     backup and could grow by megabytes for each host; listing the folder or the bucket would need S3's listing,
     which a host doesn't speak.
   - **The key goes into the person's backup.** A backup of the person (`packages/shared/src/mesh-backup.ts`) has an
     optional `backupKeys`: at most 64, each 32 bytes and when it was made, so it stays a few kilobytes at most.
     `pikibun mesh backup` and `pikibun mesh account backup` put in the keys of the host that makes it; the app asks
     each of the person's hosts that is up for its keys (`own`, action `backup-keys`, which a host answers for its
     own person's devices only, and never for a browser's key: [why](mesh-browser.md)), so a backup made in a
     browser holds none. A host gives its own key and the ones it was given.
   - **A person's hosts give each other their keys** (#777). Which keys a backup of the person held was decided
     afresh each time, from the hosts that answered at that minute, and the account keeps one backup that the next
     replaces: a backup made while a host was off, or on a host that never had its key, dropped the only copy, and
     the folder's backups were ciphertext for good once that host was lost. Now the hosts their person trusts with
     their tokens pass their keys to each other as they pass credentials (`own`, action `backup-keys-sync`, in the
     same round, between the same two trusted hosts, and refused otherwise), and each keeps the others' in
     `other-keys.json`. A host never forgets one it was given, not even when its person stops trusting it: that
     would take nothing back that it already read, and would bring the loss back. So any host's keys are all of
     them, 64 at most, the host's own and the newest it was given, and a backup made on any host, or in the app with
     one host up, holds every one.
   - **Who holds whose.** Beside the keys, `other-keys.json` records for each of the person's hosts the ID of its
     own key, or that it has none, as that host said in the last round with it; what another host says of a third
     one fills in only where nothing was heard from that one. `backup-keys` answers with the same record
     (`hosts`, beside `keys`). With it the app's `hostBackupKeys` returns the hosts that didn't answer, and of
     those the ones whose key none of the hosts that did holds; `pikibun mesh account backup` reads the host's own
     record against the person's hosts.
   - **A host makes its key when it first passes keys**, to another host or to a device (`backup-keys`), rather than
     at its first session backup. A host that said it had none and made one later, while the others weren't in
     reach, would otherwise stay recorded as having none, and a replacement made without it wouldn't name it (found
     in review of #924). So a host's record says `null` only where its key couldn't be made, and every key a host
     seals with was already passed on at the next round.
   - **A key whose host isn't known.** A host restored from a backup holds the keys in it with nobody named for
     them, until a round with the hosts that know tells it. Where the hosts named as left out may be those keys'
     own, the warning says how many keys it holds whose host it wasn't told, rather than that it holds none of
     theirs, and that a host gone for good is removed from the person's devices, after which it is named no more.
   - **Replacing the account's backup says what it leaves out.** #777 proposed the key IDs in the sealed file's
     readable header, to compare the backup kept with the new one without the passphrase. Every Pikibun so far
     reads that header's keys exactly and authenticates it as additional data rebuilt from the fields it knows, so
     any field added there would make all of them refuse the file as no backup at all ([the file](mesh-backup.md#the-file)).
     So the comparison is with what the hosts say instead: the app's **Replace it** asks `GET /api/me/backup/keys`
     first, names in its dialog the hosts whose key the new backup would leave out, and sends them back as
     `leaveOut` once confirmed; `POST /api/me/backup/account` with `replace` refuses (409, `keys_left_out`) while one
     of them isn't named there. `account backup --replace` on a host refuses the same way, naming them, until it is
     given `--leave-out-keys`. A host named this way may have had no key in the backup it replaces either: the
     warning says what the new one lacks, and the old one isn't read without the passphrase. A backup made as a
     file in the app names the same hosts beside what it holds.
   - **Why each host holding every other's key is acceptable** (decided by the owner on 2026-12-30): those hosts
     are the ones their person already trusts with every token and model key, which reach far more than the
     session backups; any of them can already have any of those backups handed to it (`backup-hand`) while the host
     that keeps it is up; and the keys travel over the same iroh connection, between the same two hosts, and are
     sealed at rest like the host's own. What it adds is that a trusted host that is compromised reads the folder's
     backups of the person's other hosts without asking them, including after they are gone, which is the point of
     the change.
   - **Another host brings them in.** `pikibun mesh restore` and `account restore` keep the backup's keys on the
     restored host (`backups/other-keys.json`, sealed by the keychain like `key.json`); once the same folder or
     bucket is set on it (`pikibun mesh storage`, the bucket with the same prefix; the folder may be mounted at
     another path, and the bucket reached with another access key), `pikibun mesh backups bring` opens the list each
     key sealed there and adds the backups it doesn't list yet; a list that can't be read or doesn't open is skipped
     and counted, and the other keys' lists are still brought in. Each brought-in backup records the ID of the key
     that opens it; removing one there rewrites that key's list too. A host's backups record the place they were saved
     (a digest of the folder, or of the bucket, its endpoint, region and prefix), so one isn't read from another folder
     set since; removing one saved in another place drops it from the host's list and leaves its file there. A
     person's backup takes the host's own key and the newest of those it was given, 64 in all.
   - **What is still lost with a host:** the backups it kept in its own state; those of a folder or a bucket where no
     backup of the person made since holds the key, which now happens only where the host wasn't trusted with the
     person's tokens, or was lost before it first met another of their hosts, and a replacement that left its key out
     was confirmed; and, until its next backup or removal there, the list of what it
     saved in a folder or a bucket before this change, which it writes there only then. `pikibun mesh storage` says so.
   - **Who learns the key:** whoever opens the person's backup reads those session backups too, as whoever opens it
     can already act as the person; the person's devices but browsers can ask a host for it, as they can already
     ask it to hand any of those backups to a host of theirs; and each of the person's other trusted hosts keeps it
     (above).
   With the keychain (gap 6) the backup keys are sealed too. Sessions moved host to host need nothing: their parcel
   travels over iroh. Checked by `tests/mesh-moves.test.ts`: what a host and a folder keep shows nothing of the
   backup, a backup sealed by another key and another backup's file in its place are refused, and moves, backups and
   restores through the app work as before; hosts given a lost host's key bring in, read and remove its backups from a
   folder and from a bucket (a stand-in for S3), a list sealed otherwise is refused, a host's own key goes to the
   app's backup through `backup-keys`, and a host records whose key each is, believing each host about its own; by
   `tests/mesh-backup.test.ts`: the keys sealed in a person's backup and strictly parsed, and the command line
   carrying a host's key from `backup` through `restore` to `backups bring`; by `tests/mesh-sessions.test.ts` and
   `tests/mesh-browser.test.ts`: `backup-keys-sync` refused but between two trusted hosts, and to a browser's key;
   and by `tests/mesh-account.test.ts`: with two hosts that aren't trusted, the app's and the command line's
   replacement made while one is off is refused, naming it; once trusted, they give each other their keys, and a
   backup made in the app or on the other host while it is off still holds its key, from which a new host brings
   its session backups in; and, in `apps/nsh/tests/settings.test.tsx`, the **Replace it** dialog naming the host
   and sending `leaveOut` once confirmed.
3. **Relays learn who talks to whom.** By default a workspace names Pikibun's public relay, `relay.pikibun.com`, for its members' hosts and apps. They
   read nothing, but learn the graph of a team's devices, their addresses and their activity. A private relay
   (`pikibun connect --serve-relay`) narrows that to whoever runs it.
   **Built** ([a workspace's relays](mesh-relays.md#a-workspaces-relays)): a workspace's owners and admins name
   the relays every device of its members uses, hosts, apps and browsers, in the workspace's log; each device opens
   its endpoint again with them, with the same key, as it hears of them. A device none of whose workspaces names relays
   uses iroh's public relays (a browser, its page's), and no device chooses its own any more: Settings → Relays shows
   what is in use, and `--relay` and `PIKIBUN_MESH_RELAYS` are ignored but for `none`. **Proposed**: the owner
   chose this, as E2EE keeps every relay from reading what it carries; what a relay learns is then the workspace's
   admins' to decide. Where a connection to a host goes through a relay, the Hosts list and the host's page name it
   and mark it as public (Pikibun's or iroh's) or private; the WebAssembly transport says which relay carries a
   connection, as the Node.js binding and the native module do.
   What a relay still learns: whoever runs the relay that carries a connection learns its two ends' keys and
   addresses, when and how much. That relay is the one the **dialled** peer's address names, which is now the same
   for every member of a workspace that names relays. A member can no longer keep their device off a relay their
   workspace's admins chose, nor use none.
   Checked: the rules of a workspace's relays, devices following them over iroh's Node.js binding, a relayed path
   naming its relay against iroh's relay binary, the WebAssembly's in CI's browser proof, and the app's screens in its
   test runner; not checked: a workspace's relays between two computers, in the native app or in a browser
   ([what was checked](mesh-relays.md#what-was-checked)).
4. **Tunnels are public by design.** The tunnel tool puts a session's server online through a Cloudflare quick
   tunnel, which ends TLS at Cloudflare: Cloudflare and whoever has the link reach it. **Proposed**: a members-only
   kind, carried over iroh to the app of whoever opens it, for servers that aren't meant for the internet.
5. **What a lending host sees.** A member who lends a workspace an MCP server or a document source, or lets their
   tokens serve their sessions on another host, runs those calls on their own host, which reads their arguments and
   answers. That is the lender's host acting as an end, as the session's host does; encryption can't change it. The
   app should say so where it offers them.
6. **At rest on hosts and devices. Built, for hosts.** Sessions' databases and worktrees, the logs, the credentials
   and the device key are plain files that only their user may read (`0600` in `0700` directories; on Windows, the
   secrets' files get an ACL granting their user, SYSTEM and Administrators alone, and the rest are as readable as the state
   directory, [why](security-rationale.md#a-hosts-secrets-and-backups-at-rest)). A stolen or
   imaged disk reads them all. Two things now:
   - **The disk.** `pikibun connect` and the app's host (in its log) say when they can tell the host's disk isn't
     encrypted, and how to encrypt it ([Hosts](../hosts.md#the-hosts-secrets-and-its-disk)). On a Mac,
     `fdesetup status`; on Windows, the drive's `System.Volume.BitLockerProtection`, which needs no administrator;
     in WSL, the same for the Windows drive that holds the distribution (from `BasePath` under the `Lxss` key);
     on Linux, whether the state directory's block device or one below it is `crypt` (LUKS), its file system
     eCryptfs, or its ZFS dataset encrypted. Anything else, a network or memory file system among them, is "can't
     tell" and says nothing. Only the disk the state directory is on is looked at, and only when the host starts.
   - **The secrets.** `pikibun mesh keychain on`, on a stopped host, seals its secrets with a key the operating
     system keeps (`StateSeal`): the device key, the Git tokens, the MCP servers' and document sources' sign-ins,
     the account service's session, the host's token, the S3 key of its backups' storage, its backup key, its
     notifications' VAPID key, its person's recovery code, and the workspaces' databases and their copies, as one
     list (`SEALED_FILES`) names them for sealing, opening and refusing a file it doesn't name. Each file becomes AES-256-GCM under that key, with
     the file's name as additional data so one can't stand in for another; `keychain.json` beside them names where
     the key is and is no secret. The key is in the macOS keychain (`security`), behind Windows' data protection
     for the current Windows user (DPAPI, through PowerShell, which WSL reaches too), or in a running Secret
     Service through `secret-tool`. **Proposed**: it is the host's person's choice, never a default, since a
     sealed host starts only where its keychain answers the user it runs as (a host started at boot before a
     desktop keyring is unlocked doesn't). The record is written once the keychain gave the key back and before
     any file is sealed, so a sealing that stopped partway is finished by running it again. `pikibun mesh keychain
     off` opens them again and drops the key. On macOS the key reaches `/usr/bin/security` on its standard input
     (`security -i`), never in its arguments, which other users' `ps` would show; on Windows it reaches System32's
     PowerShell the same way, named by full path so that no `powershell.exe` in the current directory takes it.
     Checked by `tests/host-secrets.test.ts`: sealed, a host starts as the same device with its tokens and
     recovery code, keeps what it adds sealed, and doesn't start where the keychain refuses; a file sealed by
     another key or moved into another's place is refused; no file of a sealed host holds a secret in plain; a
     workspace's database is opened again by `keychain off`; on Windows or WSL, with Windows' real data protection
     end to end; and, on macOS, the real keychain keeps, gives back and forgets a key (CI's macOS and Windows jobs
     run it). The Secret Service is checked only where one answers, which CI's Linux runners don't.
   - **A room's messages** are plain in their database too, unless an owner or admin of the workspace has their text
     encrypted: with a key of the room's own, in a file the keychain seals
     ([where a room is kept](rooms-and-agents.md#where-it-is-kept)).
   - **Not covered:** sessions' conversations and files, and the logs, stay plain files for the disk's encryption
     to protect; Pi's own credentials (`~/.pi/agent`) are Pi's; a keychain protects against a disk read elsewhere,
     not against a program running as the same user, which the keychain answers as it answers the host; and the
     apps keep their device key as their platform keeps an app's files. The Secure Enclave can't hold an Ed25519
     key, which iroh needs, so a keychain is as far as it goes.
7. **Exports** of a session or a workspace are plain files, which a person keeps
   ([mesh-exports.md](mesh-exports.md)). That is their purpose; the pages that make them should say so.

## What not to try

- **Encrypting a session from its host.** It would take the host's computation inside a trusted execution
  environment (AMD SEV-SNP, Intel TDX), attested to the people who use it, and a model that runs there or a provider
  that attests too. Nothing a team runs on its own machines has that; the trust Pikibun asks for is choosing whose
  host runs a session, which the app shows for each one.
- **Group encryption of the logs (MLS and the like).** A workspace's log is given only to its members' devices,
  over iroh, and every one of their hosts must read it to decide requests. Encrypting it for the members again would
  protect it from nobody who doesn't have it already: a removed member keeps what they had either way.

## Summary

The mesh is end to end between devices and hosts, and between hosts: iroh authenticates each end by the key the logs
name and encrypts everything between them, a relay included, and the account service, the push services and the
relays hold only what they can't read. What it trusts, by its design, is the host that runs a session and the
person who lends a host a credential or a server. The gaps worth closing are where data leaves that circle in the
clear: the web page's script (1), backups with a storage provider (2), and, as metadata only, the public relays (3).
In that order, (1) is built as signed web builds as far as a browser lets it be, what is left of it being the site's
power to replace the service worker, which the page can only report; (2) is built as sealed backups, (3) as the
app's screens and a device's choice of relays, and (4) to (7) are choices to state, of which (6) is built as far as
said under it.
