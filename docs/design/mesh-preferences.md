# Backups in the app, and a person's private preferences

Status: built on the cut-over branch of [the mesh](mesh.md), as part 7c of [step 7](mesh.md#step-7-in-parts). The
app makes a backup under Settings › Profile › **Backup** (`apps/nsh/src/settings/Profile.tsx`) and restores one on
its first screen (`apps/nsh/src/screens/Enrol.tsx`), saving and picking the file with `apps/nsh/src/lib/files.ts`.
A person's private preferences are `packages/shared/src/mesh-preferences.ts`, kept by every device of theirs and
passed between them by their own hosts (the `preferences` request in `apps/runner/src/mesh/own.ts`, and
`MeshClient.setPreferences` and `sharePreferences`), and the app follows them (`apps/nsh/src/lib/preferences.ts`). The
door's names are `GET` and `POST /api/me/backup` and `GET` and `PUT /api/me/preferences`
([the map](mesh-app-screens.md#the-map)). An account keeps a backup from a host ([7b](mesh-account-backup.md)); the
app signs in to none yet, and its screen has the place where that goes. Where a choice here is the owner's to make,
it is marked **Proposed**.

## Making a backup in the app

Settings › Profile has a **Backup** section, between the recovery code and the connected accounts.

- **A passphrase, typed twice**, of at least 12 characters: the rule of [a backup](mesh-backup.md#the-file), which the
  device checks again as it seals. Nothing else is asked of it, and the app keeps it nowhere.
- **The recovery code, where the device keeps none.** A backup holds the code, so a device that forgot it has to be
  given it; the section asks for it then and only then, and the device checks it against the person's log before it
  seals anything. A person made without a code is told that a backup is restored by one.
- **Sealing is the device's own** (`POST /api/me/backup`, `MeshClient.sealedBackup`), with 600,000 rounds, and the
  door answers with the sealed text, a name for the file (`pikibun-backup-YYYY-MM-DD.json`) and what it holds: how
  many workspaces, how many other members, and whether it has the person's preferences. The section says so after.
- **Saving the file** (`saveTextFile`):
  - In a browser the page downloads it (`page.saveFile` in `apps/nsh/web/host.js`: a link to a `Blob`, clicked).
  - On a computer without a share sheet (Windows, Linux) the system's save dialog asks where it goes
    (`saveWhereChosen`, Native Shell 0.11's `FileDialog.saveFile`), and the app writes it there and nowhere else: the
    dialog's answer lets the app write that one path, and no copy stays in the data folder. Cancelled, nothing is
    written, and the section offers to copy the text. Where no dialog opens, it is kept as below.
  - Elsewhere the app writes it into `backups` in its data folder, then hands it to the system's share sheet where
    there is one (iOS, Android, macOS), from which a person saves it to Files, a drive or a message. Where there is
    neither (a terminal), or the sheet was dismissed, the section names the file's path and asks to copy it somewhere
    that isn't the device.
  - With no data folder, the text is handed to the share sheet if it is at most 1 MiB, the most one takes; otherwise
    the section offers to copy it. It offers that too where saving failed, so that nothing has to be typed again.
  - A share sheet (since 0.8 `nsh-extra`'s, on iPhones, Macs and Android) takes a file that is already written. So a
    copy stays in the data folder after it was shared, sealed as it was saved; a later backup on the same day replaces
    it.
- **Keeping it in an account** is a row of the section: where one of the person's hosts is signed in to an account
  service, it names the service and the backup it keeps, and keeps the one this device seals there through that host
  ([from the app](mesh-account-backup.md#from-the-app)); where none is, it says how a host signs in
  (`pikibun mesh account`). **Not built**: restoring from an account on the first screen.

**Proposed**: that a browser makes a backup too, given the code, as [part 7a](mesh-backup.md#making-one) allowed; and
that the name says the date and not the person, since a file named for its person tells whoever finds it whose it
is.

## Restoring one on the first screen

The first screen of an app that is nobody's offers **Restore from a backup** beside enrolling by a code and starting
as a new person. It is the part of "Recovering by the recovery code" that needs no host: the backup has the person's
ID and their log, which `pikibun mesh recover` needs a running host for.

- **Choosing the file** uses the system's picker (`Picker.pickFiles`, or the page's file input in a browser), for any
  file of up to 64 MiB. The app reads its header before anything else (`checkBackup`), so a file that is no backup,
  or one from a newer Pikibun, is refused by name before a passphrase is typed.
- **Restoring** is `AppMesh.restore`, which is `MeshClient.restore` in the native and terminal builds: the device
  opens the file with the passphrase, keeps its logs, enrols itself with the recovery code and tells its person's
  hosts and their workspaces' members' ([restoring](mesh-backup.md#restoring)). The app is then its person's, with
  their workspaces. The recovery code isn't saved on the device.
- **A browser isn't offered it**: it is enrolled by a code from one of its person's devices, as before, and the page
  has no `mesh.restore`.

Recovering by the recovery code alone, with the person's ID and a host's address typed in, still has no screen.

## Native Shell's WebCrypto

A backup is sealed with PBKDF2 and AES-GCM through `crypto.subtle`, which the native and terminal builds run in
Native Shell's own engine. Its WebCrypto (0.7.2) has both: `apps/nsh/tests/backup-crypto.test.tsx`, run headless in
that engine, opens a backup Node.js sealed and seals one at 600,000 rounds that opens again. Sealing took 63 ms there,
on a Linux computer. Nothing had to be worked around, so `MeshKeys`, which the device keys need
([the device's signing](mesh-apps.md#the-device-keys-signing)), isn't involved.

## A person's private preferences

[Decision 1](mesh.md#decisions) says a person's private preferences go between their own devices and into no log:
a person's log is read by everyone they share a workspace with. Until now the app kept everything of its own on the
device.

### Which ones

**Proposed**, from what the app keeps on a device:

| Kept | A private preference | Why |
|---|---|---|
| The theme (`pikibun.appearance`) | Yes, `theme` | A person picks one look for Pikibun |
| The language (`pikibun.language`) | Yes, `language` | The same |
| The order of the workspaces | Yes, `workspaceOrder` | The list is the same on every device |
| Which workspaces are hidden | Yes, `hiddenWorkspaces` | The same |
| The environment of the person's sessions | Yes, `environment` | The person's own, for the sessions every host of theirs runs for them |
| The person's own instructions | Yes, `instructions` | The same |
| The host, model and reasoning level chosen last | Yes, `chat` | A new session starts with them on whichever device the person picks up |
| Host settings for all of the person's hosts | Yes, `hostDefaults` | Set once rather than on each host |
| The model and language messages are translated with | Yes, `translation` | A person reads one language, whichever device they read on |
| What the person put aside in [Work](redesign.md#built-step-2-work) | Yes, `aside` | What is dealt with on one device is dealt with on all. Session and message IDs with a time, 200 at most: past that, the oldest go, and everything as old as them counts as put aside |
| Whether Auto chose, the sandbox or the computer per host | No | They follow what a device was last used for, and the hosts it reaches |
| Notifications on this device, its push registration | No | A device's own |
| Local hosts, the command's updates | No | A computer's own |
| Drafts, a sign-in to an MCP server under way | No | Of the moment |

A device keeps the theme and the language where it did (Native Shell's storage), so the app shows them before any
mesh is open; the mesh's copy is what goes between devices.

### The environment of a person's sessions

A Pikibun server kept a person's environment variables (`APP_` names, given to every session they own) with their
account. Here they are a private preference, `environment`, set under Settings › Profile (`PATCH /api/me` with
`env`, or `PUT /api/me/preferences`).

- **The bounds are the server's** (`validateUserEnv`): at most 32 names of `APP_` and capitals, digits or
  underscores, values of at most 2,048 characters with no null byte. A name with `TOKEN`, `SECRET`, `PASSWORD`,
  `PRIVATE_KEY` or `API_KEY` in it is refused. A session's commands read every value, so no secret goes in one;
  secrets go in connected accounts and model keys, which stay outside the sandbox.
- **A host gives it to the sessions it starts for its own person** (`owner.env` in the session's binding, which the
  sandbox sets for the session's commands), and to nobody else's: another member's session on that host runs
  without it. A session started before a change keeps the environment it started with.
- **Proposed**: it travels as the other preferences do, to every host of the person, trusted with their tokens or
  not, as no secret is in it. A Pikibun older than this change refuses a set of preferences with a name it doesn't
  know, so an older host or app takes none of them from a newer one until it is updated, once a person set an
  environment. From the change that added `instructions` and `chat`, a device leaves out a preference it doesn't know
  and keeps the rest, so preferences added later don't stop the others. It doesn't carry one on either: a merge, a
  backup or a restore on that device leaves it out, and it reaches the person's newer devices only from those that
  know it.

### A person's own instructions

A person's own AGENTS.md: text they want every session of theirs to follow, in every workspace (how to answer, what
to run before a commit). It is a private preference, `instructions`, set under Settings › Profile (`PATCH /api/me`
with `instructions`, empty to clear), of at most 8,000 characters with no null byte, its line ends made `\n` and its
ends trimmed.

- **Only their own sessions get it, from their own hosts.** A host adds its person's instructions to its answer about
  a workspace (`ownerInstructions`), and its runner adds them to a session's instructions only where the session's
  owner is the host's person. Another member's session on that host never gets them, and a person's session on
  another member's host gets none, as that host doesn't have them.
- **They come after the workspace's own instructions and memory**, under a line saying they are the person's for
  every session of theirs, followed where the workspace's instructions and the session's rules don't say otherwise.
  A change applies to a running session's messages sent 30 seconds or more after it, once the person's host has it.
- **Proposed**: they travel as the other preferences do, to every host of the person, trusted with their tokens or
  not. They hold no secret, as a session's model reads them.

### The host, model and reasoning level a new session starts with

The app remembered the host, model and reasoning level of the last message a person sent on a device, and started
the next new session there with them (`pikibun.lastChat`). That choice is now a private preference too, `chat`
(`connectorId`, `provider`, `modelId` and `thinkingLevel`, each name at most 256 characters), so a new session
starts with them on the person's other devices as well.

- **A device shares it when it changes**, after a message sent with a model chosen by hand; a message Auto chose a
  model for changes nothing. A device that remembered one before this change doesn't share it until then, so that
  nothing is written for a person who never chose again.
- **Another device takes it as its own last choice.** Where it names a host or a model that device doesn't reach,
  a new session there starts as it would with no choice: on a host that is online, the person's own first, with the
  first of its models the workspace offers.
- Whether Auto chooses, and the sandbox or the computer per host, stay on each device.

### Host defaults in the profile

Some of a host's settings, set once for every host of the person: a private preference, `hostDefaults`, set under
Settings › Profile › Advanced settings › Your hosts' defaults (`PUT /api/me/preferences`).

- **Which settings**: the command time limit (`commandTimeoutSeconds`, `commandTimeoutUnlimited`), the service
  lifetime, the preview size limit, prompt cache warming and the built-in tools (tool search, code mode), with the
  bounds a host's own setting has (`profileHostSettings` in `packages/shared/src/host-config.ts`). **Proposed**: none
  that lets anyone reach more, or that names something of one machine, so not the GPU, Git credentials, sessions on
  the host, forge access, the repository and build caches, the browser and tunnels, the fake-IP proxy, extensions
  and the files shared with them, or compaction. Those stay on each host. Any other name, or a value out of bounds,
  is refused, whole.
- **A setting changed on a host wins there.** A host's file keeps only what was changed on it (`host.json`), so a
  host takes each profile setting its file doesn't have, and keeps its own for the rest. The two parts of the time
  limit go together: a host that keeps either keeps the profile's out of both. **Follow profile** in the host's
  configuration, or `pikibun mesh host NAME null`, drops the host's own so it follows the profile again; `null` is
  refused for a setting the profile can't set.
- **The host says which**: its description (`profile`, `follows` and `overrides`) lists the profile settings it
  follows and the ones it keeps of its own, which the host's configuration in the app and `pikibun mesh host` show.
- **When it applies**: a host reads the preference whenever it reads its settings, so running sessions pick up a
  change within the minute they pick up the host's own, once that host has it.
- **Proposed**: it travels as the other preferences do, to every host of the person, trusted with their tokens or
  not, as nothing in it is a secret or widens anyone's reach. An older host leaves it out and keeps its own settings.

### What a device keeps

One file in the device's own storage, `preferences.json` beside its logs (a host's state directory, an app's data
folder or storage, a browser's IndexedDB): its person's ID, and for each preference its value, when it was set and
by which device. A value of `null` is a preference cleared (the theme back to the system's), kept so that clearing
travels too. A file of another person is read as none: a device that became someone else's doesn't hand them its
former person's preferences. The order and the hidden workspaces a device kept before are read from the file of the
same name it kept then, as if set at 1970's start, so anything set since wins.

- **Bounds**: a theme is light, dark or Pikibun's; a language is a tag of at most 35 characters; a list is at most
  512 workspaces' IDs, each once. Anything else is refused, whole.
- **Which wins** is per preference: the later time, and of two set at the same millisecond, the device whose key
  sorts last. A device sets a preference later than the one it replaces even when its clock is behind. The order is
  a device's clock, so a device whose clock is ahead wins until the others pass it, by five minutes at most:
  a device leaves out of a merge an entry dated more than five minutes ahead of its own clock, and keeps nothing of
  it (`preferenceLimits.aheadMs`). It takes that entry only when a later sync brings it again, once its clock is
  within five minutes of it; until then the device that sent it and the others disagree on that preference.
- **No time the file refuses.** A change is dated no later than the last millisecond of 9999, the latest time the
  file takes. An entry dated then once made the next change's time `+010000-01-01T00:00:00.000Z`, which the file
  refuses, so that device read none of its preferences and nobody could change that one again. An entry dated more
  than five minutes ahead that a device kept from before this bound counts there as older than any other: a change
  made on that device is dated by its own clock, not after that entry, and the first entry a merge brings replaces
  it.

### How they travel

Only between a person's own devices, through their own hosts. Apps and browsers answer no peer, so the hosts carry
them:

- **A host answers `preferences`** for its own person's devices alone, as it answers everything of
  [the `own` kind](mesh-credentials.md#from-a-persons-devices): a device sends what it keeps, the host keeps the later
  of each and answers with all of its own. It is refused to anyone else's device, and to a device its copy of the
  person's log doesn't list.
- **A host passes a change on** to its person's other hosts at once, and every five minutes at most as its logs
  change and once an hour, as it passes credentials. Every host of the person, trusted with their tokens or not:
  a preference is no secret, and the IDs in it are of workspaces the host already keeps.
- **An app sends a change** to every host of its person that says where it is reached, and asks them again when it
  syncs and, when the screens read the preferences, at most once a minute. A browser does the same.
- **A browser sets them all**, the environment, the instructions and the host defaults included, as the owner
  decided on #794: what it sets reaches every host of its person, and those hosts act on it, as on what an app
  sets. The trade is that what a browser sets outlasts its key: it stays after the browser is removed or its time
  is up, on every host, until a device sets another, and the app doesn't say that a browser set it, though the
  entry names the browser's key.
- **A host takes from a browser only what the browser set itself**: the entries whose `by` is the browser's own
  key, which the host knows from the connection the browser proved. So a browser sets nothing in another device's
  name. The host gets the others from the devices that set them, which send them to every host, and from its other
  hosts. From an app or a host it takes every entry, since they pass on what other devices set. Entries aren't
  signed, so a host can't tell an entry another host or an app passes on from one it made up, and nothing checks
  `by` between them: a device of the person's can name any device as an entry's `by`, as it can sign anything in
  the person's log.
- **Nothing dated far ahead.** Every device leaves out of a merge an entry dated more than five minutes ahead of
  its own clock ([what a device keeps](#what-a-device-keeps)), so neither a device whose clock is far ahead nor a
  browser's script pins a preference by dating it in the future.
- **The app follows them** (`followPreferences`): once a device is somebody's it reads them, shows the theme and
  language they set, and reads again whenever its mesh says something changed. A preference the person's devices
  don't have yet is taken from the device: the first device to sync gives the others its theme. A theme or a
  language chosen in Settings › Appearance goes to the others.
- **A person with no host up** keeps them on the device until one is.

### In the backup

A backup has the preferences of the device that made it, as an optional field `preferences` of what it seals
([what a backup holds](mesh-backup.md#what-a-backup-holds)), and restoring one keeps them as if the device that set
each had sent it. `pikibun mesh restore` onto a running host gives them to the host with the rest of the `restore`
command, so that the host merges them in turn with what its other hosts send, rather than the command writing the
host's file beside it. The file stays version 1. A file without the field opens as before; a file with one opens in no
Pikibun older than this part, which says only that it isn't a backup, and none was released: no release carries part
7a. A later version would let an older Pikibun say "update" instead, and is what a future change of the field needs.

## What it doesn't protect against

- **A person's own hosts read them**, as they read everything else of that person; another member's host and the
  logs never have them. What they say (a theme, a language, which workspaces someone hides) is private and not
  secret, and isn't encrypted beyond iroh's connections and the storage of the devices that keep them.
- **A device whose clock is ahead** wins every preference it sets until the others' clocks pass it, and one more
  than five minutes ahead has its changes left out by the others, until a sync brings them again once their
  clocks are within five minutes of them.
- **A device of the person's that lies** sets them for every other device, as it can sign anything into the
  person's log. A browser sets them too, all of them, though only in its own name.
- **Hosts and apps older than this bound** still take an entry dated far ahead, and a host or an app that took one
  keeps it against the changes of updated devices, which leave it out, until it is updated.
- **A saved backup's copy in the app's data folder** is as safe as the file anywhere else: sealed, and readable by
  whoever reads the device's storage, who would then guess the passphrase offline.

## What was checked

- `tests/mesh-preferences.test.ts`, between hosts and apps on one computer over loopback with no relay: the later
  preference wins, by time and then by device, a clearing travels, a change is later than the one it replaces with a
  clock behind, and anything out of bounds or of another name is refused, whole; a device's file is its person's, a
  file of the order and hidden workspaces from before is read, and changes on one device are made one at a time; a
  backup holds the preferences, one without them opens as before, and wrong ones make it no backup; a phone sets the
  theme and the language and hides a workspace, both of its person's hosts keep them, one host passes a change to
  the other, and the phone and a newly enrolled tablet get it, while another member's host keeps none, a device of
  someone else's is refused, and no log holds them; a backup made on the phone has them, and an app restored from it
  has them with no host up; the command line's backup holds a host's preferences and restoring it onto a running
  host gives that host them; and Settings › Profile's backup through the door says what it would hold, asks for the
  code once the device forgot it, refuses a wrong code and a short passphrase, and seals nothing of whose it is in
  the open.
- `tests/mesh-app.test.ts`: the order and the hidden workspaces through the door, kept in the new file.
- The app's own tests, headless on Native Shell's engine: `tests/backup-crypto.test.tsx` (above);
  `tests/settings.test.tsx`, a backup sealed with the passphrase typed twice and refused while short or different,
  handed to the share sheet, the row that waits for the account, offered to copy where the share sheet failed, and
  the recovery code asked for where the device keeps none, with the file kept or offered to copy where nothing shares it; `tests/app.test.tsx`, a device that is
  nobody's restored from a picked file and its passphrase, a file that is no backup and a wrong passphrase refused in
  words, and a browser not offered it; and `tests/routes.test.tsx`, the theme and the language taken from the
  person's preferences, a cleared one cleared, and a device's own given to the others and changed from Appearance.
- The environment: `tests/mesh-preferences.test.ts` keeps it in the order of its names and refuses a name that isn't
  `APP_`, a secret's name, a value that isn't text or has a null byte, and more than 32; `tests/mesh-app.test.ts` sets
  it through `PATCH /api/me`, reads it back there and in `/api/me/preferences`, clears it, refuses what the bounds
  refuse, and starts a person's session on their host with it in the binding; `tests/mesh-sessions.test.ts` starts
  another member's session on a host whose person set one, which runs without it; `tests/settings.test.tsx` saves it
  from Profile as one `NAME=value` a line with the name and address commits are made with, and refuses a line that
  isn't one.
- Instructions and the chat default: `tests/mesh-preferences.test.ts` keeps both, refuses empty, overlong or non-text
  instructions and a chat default with an unknown level, an empty or overlong name, a control character or another
  field, and leaves out a preference of a later version while keeping the rest; `tests/mesh-app.test.ts` sets
  instructions through `PATCH /api/me`, trimmed and with `\n` line ends, refuses ones too long or not text, and
  clears them; `tests/mesh-sessions.test.ts` has a host pass its person's instructions in its answer about a
  workspace once set; `tests/runner-session-parts.test.ts` gives them to the host person's own session only, never to
  another member's or one whose host's person isn't known, and puts them in the instructions after their line;
  `tests/settings.test.tsx` saves them from Profile; `tests/routes.test.tsx` starts a new session with the host,
  model and level another device chose, writes nothing back for it, and shares the choice once a session starts with
  one.
- `tests/mesh-app-map.test.ts`, with the four new names.
- What a browser and a clock set (#794): `tests/mesh-preferences.test.ts` leaves out of a merge an entry dated at
  the end of time and one six minutes ahead, takes one four minutes ahead, and takes the one it left out when it is
  merged again with the clock two minutes on; an entry kept from before is beaten by any other, a change made on it
  is dated by the device's clock, and the file holding one still reads, with the change in it; a change near or past the end of 9999 is
  dated with a time the file takes. A browser sets the theme, the environment, the instructions and the host
  defaults on its person's host, which follows them, each with the browser as `by`; the host leaves out a language
  the browser sends in the phone's name and a theme dated at the end of time, and takes an entry the phone passes
  on in the browser's name.
- Host defaults: `tests/mesh-host-defaults.test.ts` takes only the settings above, refuses every other one and a
  value out of bounds, and says which a host follows and which it keeps, the time limit's two parts together; a
  host's own setting wins, `null` makes it follow again and is refused for a setting the profile can't set, and a
  profile that can't be read leaves the host's own; a phone sets them through the door, one host keeps them and
  passes them to the other, whose settings follow them, `pikibun mesh host` says which come from the profile and
  makes one follow again, and clearing them reaches the hosts. `tests/settings.test.tsx` sets one from Profile and
  clears them a setting at a time, and has a host's configuration list what it follows and send `null` for what it
  keeps.

Not checked here: a session already running that takes a change of instructions from a later message. Its runner
keeps its host's answer about a workspace for 30 seconds, so a message sent within that time of the change still
runs with the instructions from before.

## Not checked

- **A real share sheet, picker or download.** The tests answer them headless; no phone, Mac or browser saved or
  picked a backup. The share sheet's file was handed over from the data folder, whose writing headless runs can't
  try, as they have no data folder.
- **Native Shell's WebCrypto on a phone, macOS or Windows**, and how long 600,000 rounds take on a phone.
- **Two computers**, and a host that is off while a preference changes: it gets the change when another host passes
  it on, at most five minutes after its logs next change, or within the hour.
- **The web build's download**, which `scripts/web-smoke.ts` doesn't drive.
- **A connector's own host following host defaults**: the tests give a host's settings that host's preferences as the
  connector does once its endpoint is open, rather than starting a connector.
- **Not built**: the app's screens that sign in to an account and keep a backup there, above.
