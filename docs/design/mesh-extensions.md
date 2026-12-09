# A workspace's extensions, offered

Status: part 6e of [step 6](mesh.md#step-6-in-parts) of [the cut-over](mesh.md#the-cut-over), on its branch. A
workspace's extensions are offers in its log, a new workspace starts with Pikibun's set, an imported one with the
set it had, and a host tells a session's runner what the log accepted. Skills and plugins are offers of their own,
in [a note of their own](mesh-skills.md). Where a choice here is the owner's to make, it is marked **Proposed**.

[Decision 7](mesh.md#decisions): skills, extensions and plugins are offered as a host or a credential is, and
they are data, so they travel beside the log. On the Pikibun server a workspace's extensions were rows that its
owners and admins wrote, and a host asked the server which to run.

## An extension as an offer

An extension is [an offer](mesh-offers.md) named after its package (`extension.<package>-<8 hex>`), so every
version of a package is one offer of its member's. Its value is what a host needs to run it and nothing else:

| Field | What |
|---|---|
| `source` | `npm:<package>@<exact version>`, `git:<https URL>@<commit>` with `#<directory>` where it has one, or one of Pikibun's own (`piki:<name>`), which come with every host |
| `settings` | The extension's own options: true, false or text, at most 16 KB. Never a secret: the log is every member's to read |
| `integrity` | For an `npm:` package, the digest npm publishes for that version. A sandboxed host fetches a package by itself only with it, and checks what it fetched against it |

- **Any member offers, and an owner or admin answers**, as for every offer: accepted, it runs; disabled, it is
  listed and off; disallowed or unanswered, it isn't there. An owner's or admin's own offer is accepted as it is
  made.
- **One package runs once.** Where two members' offers of a package are both answered, an accepted one comes before
  a disabled one, and between two of the same answer the one whose offer's ID sorts first.
- **Changing its version or its settings is offering it again**, which needs answering again unless an owner or
  admin offers it.
- **A workspace has at most 32 beside Pikibun's own**, as before.
- **The package itself isn't in the log.** A host installs it, or fetches it into its cache on first use where it
  runs sessions in the sandbox, as it did ([extensions](../extensions.md)); the log pins which bytes those are.

**Proposed**: that a member who isn't an owner or admin may offer an extension at all (on a Pikibun server only
owners and admins wrote the list; here theirs is the answer); and that the tools' mode isn't in an offer, since
every extension's tools are automatic now.

## What a new workspace starts with

A workspace's founding operation carries its first offers, as a successor's carries the ones handed over. A
workspace founded on the mesh starts with the set a Pikibun server gave a new one
(`defaultWorkspaceExtensions`): the starter set accepted, and `pi-web-search`, `cc-safety-net` and the prompt audit
listed and disabled, all as its founder's. One imported from a Pikibun server starts with the extensions its file
lists, on or off as they were ([below](#what-an-import-carries)).

A workspace founded before this had none, and its sessions have Pikibun's own tools as they come: Pikibun's
session tools are on unless a workspace's list turns one off.

## What a host does with them

A session's runner asks its host which extensions its workspace runs, as it asked a Pikibun server through its
host. The host answers from its copy of the log (`workspaceExtensions`), and the runner does what it did: Pikibun's
own tools go on and off with their entries, a package the host has is loaded, one it lacks is fetched where the
host fetches, or is listed as missing in the session's panel.

**When a session is created**, its host starts fetching the workspace's pinned `npm:` packages it lacks into its
sandbox's cache straight away (`RunnerSession.prefetchExtensions`), without holding up the answer, so they are
there for the first message rather than fetched by it. A package that a session's creation and its first message
both want is fetched once (`HostExtensions` shares the fetch).

The session's view tells the two cases apart: an extension the host is fetching is `fetching` (**Fetching** in the
session's panel), and one it lacks and can't fetch is `missing`. That covers a host without the sandbox, a package
with no digest, a `git:` source, another version, and a fetch that failed (`fetchFailed`, until it is tried again
ten minutes later). An extension that runs in Pikibun itself (`controlPlane`, such as auto mode, `piki:auto-mode`)
is neither: no host installs it, so none lacks it (`hostRunsExtension`), and it is left out of a host's availability
and of the host's own Extensions page too. The app warns twice:

- **Before a session starts**, the new-session form warns when the chosen host lacks some of the workspace's
  extensions, from what the Extensions page knows ([below](#what-a-host-says-it-has)). So it does this for the
  person's own hosts. The session still starts.
- **In the session**, a banner names the extensions that are `missing` on its host, whoever's host it is, until it
  is dismissed or the list changes. Extensions being fetched aren't in it.

A host sets up, before it serves sessions, what one paired with a Pikibun server did: its own extensions (the
ones installed there, and its cache), and its tunnels.

The extensions a host's person requires of every session, the files it shares with extensions, and the
extensions whose model providers it loads are [the host's own settings](mesh-host-settings.md#what-they-are).

## What a host says it has

A host tells its own person's apps which extensions it has, with the rest of what it says about itself (the
`host` ask, `HostDescription.extensions`): the packages installed there and Pikibun's own, whether it fetches
pinned `npm:` packages into its sandbox's cache on first use (`autoCache`), and the ones it fetched since it
started (`cached`). It checks its store again before it answers, so a package installed with `pikibun extensions`
shows at once.

The workspace's Extensions page (`GET /api/workspaces/:id/extensions`) asks each host of the workspace that is the
person's own, works out for each of the workspace's extensions whether that host has it installed, fetches it on
first use, has another version, or lacks it (`extensionAvailability`), and names what a package is and its tools
from what the hosts reported, `cached` included. A host that is offline, or another member's, says nothing, and
stays **Not reported**: a host answers the `host` ask for its own person's devices only.

**Installing from the app.** The page's **Install** and **Update** buttons ask the host directly with the
`host-extension` ask (`POST /api/connectors/:id/extensions/requests` in the app's map). It is one of a person's own
asks, so a host takes it from its own person's devices alone. Installing an extension puts third-party code on
that host, and on one without the sandbox it runs as the host's user, so no other member asks for it, as with a
Pikibun server. The host installs or removes the package there and then (`HostExtensions.apply`) and answers with
its report, or with why it couldn't. A host whose connector runs with `--no-remote-installs` refuses. An npm
install can take a while, so the ask is a slow one: the host answers within five minutes rather than thirty
seconds, and the app waits as long. With a Pikibun server, the request waited in the server until the connector
collected it. Here nothing waits: the host has to be online, and the page says at once how it went.

**A host's own page** (Settings › Hosts › the host › Extensions, `GET /api/connectors/:id/extensions`) is built
from the same `host` ask, for the person's own hosts alone. It lists what the host has installed and, for each
workspace the host is in, which of the workspace's extensions it lacks, has at another version, or fetches on first
use, with **Install**, **Update** and **Remove** going through `host-extension` as above. Nothing waits, so the
page keeps no list of requests. A Pikibun server kept two settings for a host, and neither has a place on the mesh,
so the page shows both read-only (`fixed`) instead of offering a choice that couldn't be kept:

- **Whether every session may run extension tools** is always off on a host of the mesh (`automaticTools` is
  false). An extension that runs in the session's sandbox runs its tools for anyone who may send the session
  messages whatever this says. Only one that runs on the machine itself, outside the sandbox, keeps its tools to
  the host's person and the members they granted host commands. No connector flag changes it.
- **Whether the host fetches packages into its sandbox** is the connector's own: `--auto-cache-extensions` and
  `--no-auto-cache-extensions` set it.

The host's person's personal sessions are listed with the workspaces, under their personal name, since they run
the starter set too.

## From the app and the command line

- **The app** (Settings › Workspaces › the workspace › Extensions) asks by the names it had: the list, offering
  one (which an owner's or admin's app also accepts, and then disables where it was turned off), and removing one
  (its own offer is withdrawn; another member's is disallowed, by an owner or admin). The list also says which
  offers wait for an answer, and whose they are.
- **`pikibun mesh extensions WORKSPACE`** lists them with their answers; **`extension WORKSPACE SOURCE`** offers one
  (`--set name=value`, `--integrity`, `--withdraw`); `accept`, `disable` and `disallow` answer one.
- **`pikibun mesh offers`** and the app's list of offers show hosts and credentials: extensions have their own.

## What an import carries

`pikibun mesh import FILE` now reads the file's settings (`packages/shared/src/mesh-import.ts`) and founds the
workspace with what the mesh has a place for:

| Section of the file | Becomes |
|---|---|
| `network` | The `network` setting |
| `repositories` | A `repository.<id>` setting each, at most 100: the provider, the host, the name, the branch or tag, and Git LFS. Whether pushes to its default branch were forbidden, and whose account read it, are not carried |
| `extensions` | An offer each, the importer's: Pikibun's own and the defaults a new workspace offers accepted or disabled as they were on or off, any other disabled, which the command lists to turn on (finding 130 of #654) |
| `tool-groups` | The groups, as settings. Who was in which isn't carried: a member is nobody in the new log until they join |
| `transcript`, `attachments`, `child-sessions`, `packing`, `cache-warming` | [The workspace's settings for its sessions](mesh-sessions.md#what-a-workspaces-log-sets-for-its-sessions). Whether transcripts were paged isn't: the mesh always pages |

The command says which sections it carried and which it left. What it leaves stays in the file, kept beside the
host's logs as before: documents, connections, push identities, the database, MCP servers and connections,
schedules, memory, build caches and the models chosen for auto mode.

## What was checked

- `tests/mesh-sessions.test.ts`: the starter set; that an offer nobody answered, a disallowed one and one of
  someone who left run nowhere; an accepted before a disabled one of the same package; an offer named for another
  package, one that pins no exact version; and, on a host, that a session's runner is told the accepted ones, that
  a member's offer isn't among them until it is accepted, and that a session loses the `node` tool while
  `piki:node` is disabled and has it again once accepted.
- `tests/mesh-app.test.ts`: the app's list, an owner's offer accepted and turned off, a member's offer waiting
  and then accepted from the owner's app, an offer withdrawn by its member and one disallowed by an owner.
- `tests/mesh-import.test.ts`: a file a Pikibun server wrote, imported: the network policy, the repositories and
  the extensions in the new log are the ones the server had, and the command names what it left.
- `tests/mesh-host-alone.test.ts`: a host with no Pikibun server serves a session of a workspace that has the
  starter set.

## Not built, not checked

- **An extension's package travelling beside the log.** A host fetches a package from npm or from its Git host.
  Nothing sends one from host to host, so a workspace whose hosts can't reach npm installs by hand. A skill's and
  a plugin's files do travel so ([skills and plugins](mesh-skills.md)): they are text, and a package is code.
- **No session loaded a third-party package in a test**: the checks are of what a host tells the runner, and of
  Pikibun's own tools going on and off. The runner's own tests cover loading, with a Pikibun server's answers.
- **A host's settings for extensions, set from the app** (`PATCH /api/connectors/:id/extensions` still waits).
  Letting every session run extension tools stays off on a host of the mesh, and whether the host fetches
  packages into its sandbox is its connector's flag. The host's page shows both read-only and says so. Another member's
  hosts say nothing of their extensions yet, on either page. A host's settings for extensions are kept and told
  ([its settings](mesh-host-settings.md)); that a session ran a required extension, or a model from one, wasn't
  checked.
- **Extensions that need what the mesh lacks**: none of Pikibun's own. `source_read` is answered by the host that
  keeps a lent document's account ([documents](mesh-connections.md#document-accounts)), and `piki:schedule` and
  `piki:sessions` are [answered by the session's host](mesh-between-sessions.md).
