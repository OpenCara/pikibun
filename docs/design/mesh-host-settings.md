# A host's own settings

Status: the part of [step 5](mesh.md#step-5-in-parts) that a host's pairing with a Pikibun server used to carry, on
the cut-over's branch. A host keeps its settings itself, tells them to its own person's devices, and changes them
for those devices alone. Where a choice here is the owner's to make, it is marked **Proposed**.

On a Pikibun server a host's settings were rows the server kept, which the host asked for every half minute, and
which its owner and the admins they named changed from the app. With no server, nothing but the host can keep
them.

## Where they are

A file of the host's own, `mesh/host.json` in its state directory, readable by the computer's user alone. It holds
the settings that were changed and the models that were turned off, and nothing else: a setting nobody changed has
the value a new host has, so a later release that changes a default changes it for every host that left it alone.

They are in no log. A setting says how one computer runs sessions (how long a command may run, whether its GPU is
given, where its browser comes from), which no other device needs in order to judge anything, and several say
something about the computer its person may not want every co-member to read.

## What they are

The settings a host had on a Pikibun server (`HostConfig`, `packages/shared/src/host-config.ts`), read and checked
by the same code. What takes effect on a host of the mesh:

| Setting | Effect |
|---|---|
| `commandTimeoutSeconds`, `commandTimeoutUnlimited`, `serviceLifetimeSeconds` | How long a session's commands and services run |
| `gpu` | Whether sandboxed commands get the computer's GPU |
| `hostSessions`, `ownerForgeAccess` | Whether the host's own person's sessions may run directly on the computer, and reach forges as its user does |
| `agentHostSessions` | Whether a session's agent may start a session directly on the computer, asked for or beside a parent there, on by default ([The host's switch](mesh-between-sessions.md#the-hosts-switch)) |
| `compaction` | When a conversation is compacted, for all models or one |
| `builtinExtensions`, `requiredExtensions`, `extensionFiles` | Pi's own extensions, the ones every session on the host runs, and the files of the host shared with an extension |
| `modelExtensions` | The extensions whose model providers the host loads |
| `browser`, `tunnel`, `fakeIpTunnels` | Where the browser and cloudflared come from, and how tunnels are reached |
| `repositoryCache` | The host's cache of repositories, from its next start |
| `cacheWarming` | Whether the host warms prompt caches at all: a workspace's own setting is followed only where it does |
| `previewMiB` | The largest worktree file the host answers the app's previews with, 10 MiB by default: `Session.readRange` refuses the parts of a larger file (413, with the limit in the message), and `Session.browse` answers an image over it as too large, as it does one over the 2 MB it sends whole |
| `gitCredentials` | Whether the host's own person's sessions fall back to the credentials Git on the computer has (its credential helpers), where the host keeps no token of theirs for that Git host ([how](mesh-credentials.md#the-hosts-git-credentials)) |

`buildCaches` is kept and does nothing yet: build caches are not built for the mesh.

A new host has the defaults, with Pi's tool search on, as a host new to a Pikibun server had.

## Its models

A host offers the models Pi has on its computer, less the ones its person turned off. A model that is off is
listed to nobody, and no session starts on it. Which are off is in the same file.

## Its name

A device is enrolled in its person's log with a name, which no operation changes. A setting of that log,
`device-name.<the device's key in hex>`, renames it: every device of the person lists it by that name instead
(`judgeUser`, `deviceNameKey` in `packages/shared/src/user-log.ts`), and by the name it was enrolled with where the
setting is missing or isn't a name (1 to 100 characters, no control characters). A setting rather than an operation
of its own, so a device of an older release keeps the log valid and only shows the old name.

- **From any of the person's devices**: Machines' **Rename** (`PATCH /api/connectors/:host`, for one of
  the person's own hosts), and the app's **Local hosts** page, which renames the host there and, once the host is
  one of the person's devices, in the log at once.
- **By starting the host under a new name**: a host keeps the name it was last started with in `mesh/name.json`;
  started with another, as the app starts a local host it renamed, or as `pikibun connect` starts one on a computer
  whose name changed, it signs that name into the log (`nameSelf` in `mesh-logs.ts`). Started with the same one, it changes
  nothing, so a rename from another device outlives the host's next start. The first start after the release that
  keeps the file compares with the name in the log.

Any full device or browser of the person sets it, as it sets the person's other settings; nobody else does.

## A session on the computer itself

A host with a sandbox runs its own person's session directly on the computer where they ask for that when they
start it, in a folder of the host they name: the request to start a session says so (`onHost`, `directory`), and
the app's new-session page offers it, with the folders browsed from the host. The session's files are then the
person's own, and its commands run as the computer's user.

- **The host's own person**, and a member that person granted sessions on the host
  ([below](#host-commands-for-other-members)), where the host's `hostSessions` setting is on. Anyone else's
  request is refused.
- **A host with no sandbox** refuses it: every session there already runs on the computer, each in a folder of
  its own under the host's state, and the request would change nothing.
- **The folder** is an absolute path or one in the user's home. The host's own state is never one.

## Host commands for other members

A host command runs on the computer itself, as its user, outside the sandbox: the tools of the host's extensions
are the usual ones. They run in the sessions and messages of the host's own person. For anyone else they are
refused, unless that person granted them:

- A grant names a workspace and either one member or every member of it, may let them start
  [sessions on the computer itself](#a-session-on-the-computer-itself) too, and may end at a time. It is kept in
  the host's file, with its settings, and in no log.
- It counts only while the host is shared with that workspace by an accepted offer, and for a member who isn't a
  viewer. The host looks at its grants each time a session asks whether a host command may run, so a grant that
  ended, was removed, or whose host stopped being shared stops counting at the next command.
- Only the host's own person grants and removes them: from the app's Machines, which asks the host, or
  with `pikibun mesh host-commands WORKSPACE [MEMBER]` on the host.

**Proposed**: that grants are the host's own and unsigned. Nobody but the host decides by them, so they need no
log; a member can't see from their own device why a host refuses them, and is told by the refusal.

## Who changes them

- **The host's own person, from any of their devices.** A request of its own kind (`own`, as for
  [credentials](mesh-credentials.md#from-a-persons-devices)) that the host answers only for a device its person's
  log lists: `host` (the settings, the models with the ones turned off, its platform, sandbox, version and
  hardware), `host-config` (some settings, checked as a whole before any is kept), `host-model`, and
  `host-directories` (the folders of one path, never the host's own state). The app's Machines page asks by
  the names it had: the list carries a person's own hosts' settings, and `PATCH …/config`, `PATCH …/models` and
  `GET …/directories` go to the host.
- **On the host**: `pikibun mesh host` shows them, `pikibun mesh host NAME VALUE` changes one, and
  `pikibun mesh model PROVIDER/MODEL on|off` turns a model on or off, through the running host or on its file
  where it isn't running.

A change takes effect at once for the browser, cloudflared and the extensions that provide models, and within a
session's next reading of the settings for the rest; the repository cache changes at the host's next start.

**Proposed**: that nobody but a host's own person changes its settings. A Pikibun server let a host's owner name
other people as its admins; that isn't carried over, and the app's rows for it say so. And that a browser enrolled as one of the person's devices changes them too, as
it adds and forgets credentials.

## What was checked

- `tests/mesh-app.test.ts`: an app of the host's person reads the settings a new host has, changes some, and the
  host's file holds exactly those; a change that isn't valid changes nothing; a model turned off is offered to
  nobody and starts no session, and comes back; the home folder is listed and the host's state is refused; another
  person's app is refused all of it, and a host that runs no sessions tells no settings.
- `tests/mesh-app.test.ts`, in the Linux sandbox: a person's session started on their own host wrote a file in
  the folder they chose, one that didn't ask ran in the sandbox, and another member's request was refused; a host
  with no sandbox offers and takes none.
- `tests/mesh-app.test.ts`, in the Linux sandbox: a member's session is told it may run no host command; with a
  grant it may, and starts no session on the host; with one that includes sessions it does once the host's
  setting takes them, and that session answered; a grant stops counting when the host stops being shared, and
  when it is removed; only the host's person grants.
- `tests/user-log.test.ts`: a device is listed by the name a setting of its person's log gives it, signed by any of
  their devices and by nobody else, and by the name it was enrolled with where the setting is no name.
- `tests/mesh-app.test.ts`: an app renames its person's host, which hears of it; the host started again under the
  name it was last started with keeps the new one, and started under another takes that, which the app reads.
- `tests/mesh-host-alone.test.ts`: `pikibun mesh host` and `pikibun mesh model` on a host that is stopped and on
  one that is running, which answers with what was kept while it was stopped.
- `apps/nsh/tests`: the app's host pages, on a stand-in for the mesh.

## Not built, not checked

- **Build caches**.
- **Admins of a host** (above).
- **A host command a granted member's session ran**: the checks are of what the host answers a session that asks,
  and of a granted member's session starting on the host. No extension's tool was run by one.
- **A host's extensions page**: what is installed on a host, and asking it to install or remove one.
- **No setting's effect on a running session was measured**: the checks are of what the host keeps and tells. The
  code that reads a setting in a session is the code that read a Pikibun server's answer, with its own tests.
