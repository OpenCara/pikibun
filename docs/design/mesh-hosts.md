# How a host keeps and syncs the logs

Status: built on hosts, on the branch of [the cut-over](mesh.md#the-cut-over), as its step 3
(`mesh-log-store.ts` and `mesh-logs.ts` in `packages/shared/src`, which an app's side uses too
([how they are shared](mesh-apps.md)), and `storage.ts`, `logs.ts`, `control.ts` and `host.ts` in
`apps/runner/src/mesh`, with `tests/mesh-logs.test.ts`).
[Not built](#not-built) says what isn't. What a host decides from these logs is step 4's:
[How a host answers its peers' session requests](mesh-sessions.md).
The logs themselves, and the rules, are in [The logs and their rules](mesh-log.md).

## Whose device a host is

- **A host makes a person the first time it starts**, where it is nobody's device: it founds a log with itself as the
  first device (`mesh/person.json` in its state directory names the log). So a host works with no question asked.
- **It makes a recovery code with it**, since [one can't be added later](mesh-log.md#a-persons-log): 32 letters and
  digits, whose hash is the seed of the recovery key the founding operation names. The code is saved beside the
  device key (`mesh/recovery-<person>.txt`, `0600`). `pikibun mesh recovery` shows it and `--forget` deletes it.
  Until its owner has done both, it protects nothing the device key doesn't: whoever reads the disk has both. So a
  host says that it still keeps the code each time it starts (never the code), until its owner forgot it there. The
  owner chose this over making no code unless asked, which would leave an identity made by a plain first start with
  no recovery, ever. A backup holds the code too, with what else recovering needs, sealed with a passphrase
  (`pikibun mesh backup`; [A person's backup](mesh-backup.md)), which an account service can keep for the person
  (`pikibun mesh account backup`; [A person's backup, kept by their account](mesh-account-backup.md);
  [decision 13](mesh.md#decisions)).
- **A host joins a person it didn't make by a code** ([Codes](#codes)), and then drops the one it made.
- **The identity key of [portable sessions](portable-sessions.md#the-identity) signs nothing here.** Step 1's `device`
  statement is gone: a device is a person's because their log says so. The identity key still marks portable
  sessions, until the step that moves them.

## Where the logs are

`mesh/logs/<log>/<operation>.json` in the host's state directory: one file for each operation, named by its ID, made
whole and linked into place. So two processes (the host, and a `pikibun mesh` command while no host runs) write the
same directory without a lock: a file is there in full or not at all, and the same operation written twice is one
file. A reader lists a log's directory again when its modification time changed, and checks each file's name against
the hash of what is in it. Signatures are checked when an operation arrives, not again when it is read from the
host's own disk.

## What a host keeps

Anyone can sign an operation for any log, and [a log stops at 8,192 operations](mesh-log.md#what-it-doesnt-protect-against).
So a host keeps an operation only if, judged with everything it holds, the operation **counts**; and, with it, the
operations it names, since it can't be judged without them.

- **A stranger's operations are never kept**, whatever they are. The one operation the rules count from anybody is
  leaving, so that one is kept only from someone the log gave a role.
- **What waits isn't written.** An operation whose past is missing is held in memory, 1,024 for a log, until what it
  names arrives.
- **A host names only operations that count** in what it signs, so one host that kept something it shouldn't have
  doesn't make the others keep it.
- **A workspace's operation needs its actor's log.** A host fetches that person's log from the peer that sent the
  operation before it judges.
- **Hosts may differ in the refused operations they keep, never in the state**: an operation that counted when one
  host got it and was dropped by a senior's change before another did is kept by the first only.

A member with a role can still fill a workspace's log with operations that count. Its founder then
[hands it over](#handing-a-workspace-over) to a successor, to themselves if they keep it.

## Sync

Over the endpoint's one protocol ([requests](mesh.md#what-is-built)), with answers up to 1 MiB:

| Request | Answer |
|---|---|
| `logs` | For each log named that the host keeps and gives the asker: its kind, how many operations, and a hash of their IDs |
| `log-ids` | A page of a log's operation IDs, sorted |
| `log-ops` | The operations asked for, as many as fit |
| `log-changed` | Nothing: the asker says which logs changed and where it is reached, and the host fetches from it |
| `kept` | The workspaces the host keeps: all of them for a device of the same person, and for any other device those whose log the host would give it. **Proposed**: until the first half of part 5d, for a device of the same person only ([why](mesh-apps.md#whose-device-it-is)) |

A host that fetches compares the hash, lists the IDs it lacks, asks for those and judges them. That costs one page
of IDs for every 1,024 operations when two hosts differ at all, which is simple and enough for logs this size.

- **When.** Three seconds after a host starts and every five minutes, with up to eight of each log's hosts; at once
  from a host that says a log changed; and `pikibun mesh sync`.
- **With whom.** For a person's log, their hosts. For a workspace's, its members' hosts. Where each is reached is
  in its person's log, which a host signs when its relay changes (its own addresses only where it has no relay).
  **Proposed**, and built in the first half of part 5d: an app and a browser sign no address, so a host dials
  neither ([who signs where they are reached](mesh-apps.md#where-it-is-reached)). Until then it was every device.
- **A change is told to every host that is up** ([decision 4](mesh.md#decisions)): the host that signs it sends
  `log-changed` to each host it knows, the removed member's or device's included, and says how many answered.
- **And to the devices connected to it.** A host notes, for each connection someone opened to it, the logs it
  answered for there, 1,024 a connection. It sends `log-changed` on that connection when it signs a change to one
  of them, and when it fetched one from somebody else. That is how an open app, and a page, hear
  ([how changes travel](mesh-apps.md#where-it-is-reached)).
- **A host fetches on the connection it was told on**, where the device that told it holds one open, and dials the
  address the request carried otherwise ([which connection carries a request](mesh-apps.md#which-connection-carries-a-request),
  proposed). From a browser it takes no address at all.
- **Told by one of its own person's devices, a host fetches a log it doesn't keep** (proposed); told by anyone
  else, only logs it keeps already.

## Who is given a log

iroh proves which device key is asking. A host gives:

- **A person's log to whoever names it.** Its ID is a hash that only people who share a workspace with that person
  have, and an inviter needs it before the person is a member of anything. It holds device keys and names, relay
  addresses and settings: so a person's settings are read by everyone they share a workspace with, and nothing
  private goes in them.
- **A workspace's log to its members' devices**, and to the devices of someone it removed, **up to their removal**:
  the operation that decides they are out and everything that one had seen, with nothing signed after. So a removed
  member's hosts learn of it, which is what decision 4 needs, and read nothing of the workspace from then on. Someone
  added again is given all of it. Giving a person's log to fewer people was considered and gains nothing: a removed
  member's host needs the remover's log to check the removal.
- **The list of workspaces it keeps** to its own person's devices, and to any other device those of them whose log
  it would give that device (proposed).
- **A workspace's log and that list to a browser only on a connection that proved its key**, and neither to a full
  device's key on a connection that proved it as a browser would
  ([what a host accepts](mesh-browser.md#what-a-host-accepts), proposed).

## Codes

A device is enrolled, and a workspace joined, by a code that an enrolled device or an owner's or admin's host shows
(`pikibun mesh enrol`, `pikibun mesh invite`). A code holds the host's address, the log's ID and a secret.

- **Once, for 15 minutes.** The host keeps the secret's hash as a file and deletes it before it acts, so a second use
  finds nothing. On Windows that was seen to fail for takers that arrive together
  ([a host's files](mesh-apps.md#what-a-platform-supplies-of-storage)).
- **A code says what it enrols** (proposed): `pikibun mesh enrol --browser` shows one that enrols a browser and
  nothing else, for seven days, and without `--browser` one that enrols a host or an app and no browser
  ([why](mesh-browser.md#what-a-host-accepts)). What the host kept with the secret says which; the code's text
  doesn't.
- **The address carries the host's key**, so the host that answers is the one that showed the code.
- **Enrolling**: the new host asks with the secret; the old one signs its enrolment, with the key iroh saw; the new
  one fetches the log and takes that person as its own.
- **Joining**: the invited host asks with the secret, its person and its address; the inviting host fetches that
  person's log from it, checks that the asking device is one of theirs, and signs the role.
- **Only while the showing host runs.** Where none does, the command that shows a code answers for it until the code
  is used.
- **With the recovery code**, a host enrols itself (`pikibun mesh recover`), from the log any host of one of the
  person's workspaces keeps.
- **A network's link is no code**: it carries a workspace's ID and where its owners' and admins' hosts are reached,
  and no secret. Whoever has it asks to join (`join-ask`), and an owner or admin answers; the hosts asked keep the
  requests ([joining by a network's link](mesh-networks.md#joining-by-a-networks-link)).
- **A host's token is a code made when asked that lasts 15 minutes and enrols once**, unless its owner keeps a
  standing one: it enrols a host or an app, and lets an app that is somebody's add a new host to its person's
  devices, after which the host drops it. It
  is proven rather than sent (`host-token`), and an adoption is its own request (`adopt`)
  ([how, and why](mesh-nearby.md#a-hosts-token)).

## What hosts do by themselves

- **Confirm.** A member who stepped down, and a device that removed itself,
  [stand for the others only once someone above confirms](mesh-log.md#who-may-change-whom). The founder's host signs
  that for a workspace, and a person's oldest device for their devices, when it next syncs. Only those, so that
  fifty hosts don't each sign it.
- **Say what a removal keeps.** A host that removes a device lists, for each workspace it keeps, the operations that
  count and that nothing has named yet: so everything that host had seen of the device stands, and
  [nothing else](mesh-log.md#devices-in-a-workspace).

### A browser whose time is up

**Proposed**, and built in the first half of part 5d. A browser's enrolment says when it ends, and the rules read
no clock, so until then nothing ended it in the log: hosts stopped answering it, and what it signed went on
counting ([why that matters](mesh-browser.md#what-else-limits-a-browsers-key-proposed)).

- **A host removes it**, when it syncs and finds the time past by its own clock, with a removal that keeps what the
  host had seen of it, as above.
- **One host, not all.** The person's hosts in their log's order, then their apps: the first removes it at once,
  the second an hour after its time, the third two hours, and so on. So with the first host up, one removal is
  signed; with it away, the next signs an hour later. An app does only while it is open, and a browser never does.
- **Two may still sign**, a host that was away and comes back before it has heard. The rules then take both, and
  what the second kept is added to what the first did: read from the rules, and no test has two hosts sign.
- **Nothing shortens the hour.** It was chosen, not measured, and is longer than the five minutes between syncs.
- **A person with no device running has nobody to do it**, and between the time and the removal what the browser
  signs still counts.

## Handing a workspace over

`pikibun mesh hand-over WORKSPACE MEMBER`, on the first owner's host, founds
[the successor](mesh-log.md#handing-a-workspace-over) with the workspace's owners, members, name and settings, signs
in the old log that it continues as that one, and tells the hosts that are up.

- **A host follows the one successor its workspace's first owner named.** It fetches that log from the host that told
  it, or from the workspace's other hosts when it next syncs, checks that the log names this workspace as the one it
  continues, and from then on lists the successor in the workspace's place.
- **With two named, a person chooses** (`pikibun mesh follow`), and the host remembers it (`mesh/follow.json`).
- **A successor's hosts give it to its members only**, so someone the new first owner left out never gets it, and
  their host goes on showing the old log, with the ID it continues as.
- **The old log is kept**, and still synced: nothing stops a member who hasn't heard from signing in it, and what
  they sign there changes nothing in the successor.

## Following a person

A person whose log was [handed over](mesh-log.md#handing-a-persons-log-over) keeps their ID, and hosts read them
through their chain of logs ([the design](mesh-person-successor.md#following-a-person)). Nothing in this section runs
for a person who never handed over: their chain is their one log, and its state is used as it was.

- **One answer, from the store.** `LogStore.user(person)` follows the chain and answers with its current log's
  devices and settings, and the removals of every log of it added up (`followPerson` and `chainState` in
  `user-log.ts`); `LogStore.chain(person)` says how far it goes, and `LogStore.userLog(log)` is one log by itself.
  So whose a key is (`mesh-holders.ts`), who reads a workspace's log, which device is the host's own person's, the
  private preferences that go between those, which hosts are dialled, what a relay is told to let through
  (`relay-vouch.ts`), and what a workspace's judgement vouches for all follow the chain, by asking the store as they
  did. Two successors stop the chain with no current log, and so does a successor whose rules this host doesn't know.
  Such a person has no devices and no settings (#942): only their removals answer, no host acts for them, and they
  are shown by their short ID.
- **Fetching a successor from the peer that told.** A host that pulls a person's log pulls the rest of their chain
  from the same peer in the same pull, before the logs after it in the list: a successor it doesn't keep, and one it
  keeps, which may hold devices enrolled since (an unchanged log costs a digest). So the workspace's operations
  signed through the successor count as they arrive. It accepts a log it doesn't keep when it is told of it, where a
  person's chain waits for it. What it still lacks after a pull it fetches from the hosts of the workspaces it
  shares with that person, and from the devices any log of the chain still lists with an address; its own person's
  sync dials only those while their chain waits, never another member's host as its own. A sync pulls each member's chain, not only the log named by their
  ID. A refusal that names the removal behind it looks for that removal in every log of the chain.
- **Signing in the current log.** A host's own operations about its person (an address, a setting, an enrolment, a
  removal) go into its person's current log (`me().log`), and it tells the hosts both the person's ID and that log.
- **Accepting a listing.** Where a host finds itself listed in its person's current log and not yet accepted
  (rules 2: [awaiting](mesh-log.md#rules-2-of-a-persons-log)), it signs its address there, or `accept` with no
  address, when it next publishes its address, confirms, or syncs. An app or a browser signs `accept`. A code
  enrolment, a recovery and a restored backup do it right after the enrolment. A device awaiting reads no workspace,
  so a sync that accepted waits, for at most five seconds a peer, until the person's own hosts hold the acceptance,
  and then pulls from them again.
- **A host offline during a hand-over** judges the person by the old log as it had it, then, at its next sync with a
  host of its person (listed in its copy of the old log), fetches the removals, the successor and what was signed
  through it, accepts, and pulls the workspaces again. A test has a host go offline, its person hand over from
  another, the other member's host follow at once, and the offline one follow, accept and be its person's again.

## Moving a workspace from a Pikibun server

`pikibun mesh import FILE` founds a workspace from the file a Pikibun server's export writes
(`packages/shared/src/workspace-export.ts` is its form: the workspace's name, its members with their roles, and its
settings by section).

- **Whoever imports is the first owner.** The file is no proof of anything: it comes from whoever runs the server.
- **Members join by a code each**, with the role the file lists, which the command prints. The file can't carry
  them into the log, as [a founding operation could](mesh-log.md#founding): a member of the server has no log yet
  for it to name.
- **The log records who each member became**: the importer as the file's owner (or as `--as` says), and whoever
  uses an owner's code that names a member (`pikibun mesh invite --member`). Hosts go by those records when they
  give the sessions that Pikibun server made to people of the mesh
  ([the records, and who may make one](mesh-host-alone.md#who-a-member-of-the-pikibun-server-became)).
- **The settings aren't read yet.** The file is kept beside the host's logs (`mesh/imports`), and the workspace's
  log records which server and workspace it came from; each later step maps the sections it takes over. Its list of
  members is read, on the host that keeps it, to name a member by login or name.
- **The export is the Pikibun server's** (`--mesh-export`, [what a file holds](workspace-export.md)). A test writes
  a file from a filled database and imports it; no file from a real deployment was tried.
- **A workspace's Data export isn't that file**, though it carries the same format name, and the command says so.

## The command line and a running host

`pikibun mesh` acts as the host's device, and two endpoints can't share a key. So where the host runs, a command
writes what it asks into `mesh/control` in the state directory and the host answers there, within half a second;
where none runs, the command does it itself, and opens the endpoint only for what needs the network. The directory is
the host's own (`0700`), like the device key beside it. A request older than two minutes is dropped unread, so a
host that was stopped doesn't act on what was asked before.

An ID may start with a dash, as one in sixty-four does. The commands have no one-letter options, so a word that
starts with a single dash is taken as an ID or a name, never as an option.

## What it doesn't protect against

- **Whoever reads the state directory is the device**, and holds the recovery code until its owner forgets it there.
- **A code is a bearer secret** for 15 minutes: whoever gets it first becomes the device, or the member.
- **An inviting host that is offline invites nobody**, and a change reaches a host that was down only when it syncs.
- **A host tells its address to every member of its workspaces**, through its person's log.

## Not built

- **A link that opens a host's command.** A code is text to paste into `pikibun mesh join`; the apps take a code
  as a link too ([in place of signing in](mesh-app-screens.md#in-place-of-signing-in)).
