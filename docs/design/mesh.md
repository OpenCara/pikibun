# Pikibun as a mesh, without a server

Status: being built: steps 1 to 4 of seven, on hosts, and parts of step 5 ([What is built](#what-is-built)). The direction is the project owner's, from a
design discussion; which decisions they took and which are only proposed here is said under [Decisions](#decisions).
They also decided how Pikibun gets there: in full and once, with nothing kept compatible with the server it has today
([The cut-over](#the-cut-over)). The transport was chosen after measuring three libraries between real hosts
([What was measured](#what-was-measured)).

Today a Pikibun server keeps workspaces, members, permissions and credentials, and relays every request to the hosts
that run the agents ([How it works](../how-it-works.md)). This note proposes to remove it. Hosts, apps and browsers
become peers of one network. Every change to a person's or a workspace's settings is a signed record that each host
keeps, and each host decides what it allows from its own copy. That reverses what #113 set aside ("Full peer-to-peer
(no central authority) is out of scope"), and takes further what [portable sessions](portable-sessions.md#trust) left
undone.

## Why

- **A person's things stay the person's.** Model subscriptions and tokens, MCP sign-ins, GitHub, Azure DevOps, Google
  Drive and Notion accounts, skills, extensions, plugins and a profile belong to one person. They should live on
  machines that person trusts and nowhere else, and be lent to a workspace rather than handed over.
- **No server to run or to trust.** A team needs its members' machines and a relay they can all reach, which holds
  nothing. The one service the project still runs is optional and holds only what it can't read (decision 13).
- **The code already leans this way.** Model credentials never leave a host. Each OS user has an Ed25519 identity key
  (`apps/runner/src/identity.ts`) and a local server that is the authority for their private sessions
  ([private sessions](local-private-sessions.md)). A personal connection is owned by a member, brought to a workspace
  and shared with it once an owner or admin accepts ([personal connections](connections.md)). A member trusts another
  member's host with their account one host at a time (`member_trusted_hosts`).

## The three parts

| Part | What it is | What it holds |
|---|---|---|
| User | A person: the set of their hosts and devices | Their profile, credentials, skills, extensions and plugins, and what they offer to which workspace |
| Host | A machine that runs the connector and the agents | Its sessions; its user's settings and credentials, where that user trusts it with them; a copy of the log of every workspace it is in |
| Workspace | A team's shared home | Members and roles, what members offered and whether an owner or admin accepted, disabled or disallowed it, and the workspace's settings |

A user's settings and credentials are stored only on the hosts that user trusts. A workspace's log is served by the
hosts its owners and admins share with it, and every member's host keeps a copy to check requests against.

## Decisions

The owner decided 1, 2, 4, 5, 7, 8 and 10 in outline, and then, as they are written here: 3, the hand-over of
ownership in 2, the relays of 9, and what building 1, 4 and 5 settled (where offers go, what a removed member's
hosts are given, and how devices and the recovery code rank), and 13. The details of the rest, and 6, 11 and 12, are
proposed here and still to be confirmed.

1. **No authority: a signed log on every host.** A change is an operation, signed by its author's key, that names the
   operations its author had already seen. A host keeps every operation and computes the state with one function,
   whatever order they arrived in, so hosts that hold the same operations agree. There is a log per user (their
   devices, where each is reached, and their name) and a log per workspace (members, roles, settings, and what
   members offer to it with whether it was accepted). A person's log is read by everyone they share a workspace
   with, so it holds only what those people need: an offer to one workspace goes in that workspace's log, where the
   others don't see it, and a person's private preferences go between their own devices and into no log. The statements of
   `packages/shared/src/identity.ts` are the model: canonical JSON after a version line, Ed25519 through WebCrypto,
   strict parsing before any signature is checked.

2. **A workspace starts from a key.** Its first operation names its founder, and every permission traces back to it:
   with no authority at all, nothing would say whose operations count. A workspace may have several owners, ranked by
   seniority with the founder first, so that one lost key or one person leaving doesn't freeze it. Ownership can be
   handed to another member: an owner appoints one and steps down, and the first owner hands the whole workspace
   over ([how, and why the two differ](mesh-log.md#handing-a-workspace-over)). With every owner lost, the members
   start a new workspace.

3. **Nobody changes an equal or a senior, and conflicts have a fixed winner.** It is the server's rule today,
   extended to several owners. Only an owner adds, changes or removes admins, and admins manage the roles below
   theirs. Owners are in a fixed order, the founder first; nobody can be appointed above whoever appointed them, and
   an owner acts only on owners below. So two people can never validly remove each other, and the one case that
   can't be settled fairly inside a replicated log never arises. Matrix's maintainers argue that it needs an arbiter
   from outside ([ERA](https://arxiv.org/abs/2601.22963)), and room version 12 put creators above everyone for it
   ([Project Hydra](https://matrix.org/blog/2025/08/project-hydra-improving-state-res/)); p2panda removes both
   parties, which would let one stolen admin key take any other admin down with it. Two rules cover what is left. A
   change to someone by a senior beats whatever that person did that the senior hadn't seen: those operations are
   dropped, with anything that depends on them. And of two changes made without knowledge of each other, the more
   senior author's stands. Which came first is read from which operations name which, never from a clock: a removed
   member still holds their key and can sign operations that claim an earlier time. The costs: the founder can't be
   removed by anyone, so a stolen founder key takes the workspace unless the founder handed it over first; a rogue
   admin is removed only by an owner; and settings changed alongside a removal their author hadn't heard of are lost
   (sessions aren't in a log, so no work is). There are no votes: a majority of owners can't remove the founder, and
   the rules' version (decision 12) is how that could come later. [The rules as they are built](mesh-log.md) are the
   part to get reviewed hardest.

4. **Work continues when no owner or admin host is online.** Each host acts on its own copy. A removal therefore takes
   effect on a host when that host next syncs with any peer that has it, and until then the removed member keeps what
   that host offers: its sessions, its models and any credential lent through it. This can't be prevented, so it is
   made visible. A removal is pushed to every reachable peer at once and its author sees how many hosts it reached;
   after syncing, a host lists what it allowed that the merged log would have refused. No freshness rule stops work.
   A removed member's hosts are given the workspace's log up to their removal and nothing signed after it: enough to
   learn that they were removed.

5. **A person is their devices.** Each host and device has a key, and any of them can enrol another. An older device
   outranks a newer one in a conflict, so a stolen new phone can't evict a host. An optional recovery phrase outranks
   them all. With every device and the phrase lost, the identity is gone and the person is invited again as a new
   one. A GitHub login is a claim attached to an identity, not the identity. As the owner then confirmed
   ([A person's log](mesh-log.md#a-persons-log)): a person's identity is their log, with no key of its own; a device
   removes only the ones enrolled after it, which is what "outranks in a conflict" comes to; the recovery phrase is
   a code made with the identity, which can't be added or changed after, so every host makes one and reminds its
   owner to write it down; and without one, nobody removes the oldest device.

6. **Secrets never enter a log.** A user's credentials live on the hosts that user trusts and are synced among those
   hosts only. Lending one to a workspace is an operation in that workspace's log ("this credential serves this
   workspace") that an owner or admin accepts; the secret stays on the lender's hosts, and a call that uses it goes through one of them. It works
   while one of them is online and stops when the lender withdraws it, since a copy handed out could never be
   recalled. A workspace owns no secret: an action uses the acting member's own credential, or one lent to the
   workspace. Where a sign-in's refresh token rotates, exactly one of its owner's hosts refreshes it.

7. **Skills, extensions and plugins are offered the same way.** A member offers one, and an owner or admin accepts,
   disables or disallows it. They are data (text, or a package pinned to a digest), so they travel beside the log.

8. **One network of peers, carried by iroh.** Every host, app and browser is an [iroh](https://www.iroh.computer)
   endpoint, addressed by its device key: an Ed25519 key, as the identity key is. The identity key itself can't be the
   endpoint's, since `pikibun identity import` puts one identity on several computers; it signs each host's device
   key. iroh is a dependency of the connector, not an optional one, and a host that can't open its endpoint doesn't
   start: nothing falls back to a server ([The cut-over](#the-cut-over)). So a computer iroh has no build for can't
   be a host until there is one ([What iroh costs](#what-iroh-costs)). Two peers use a direct path
   where their networks allow and a relay otherwise, and iroh chooses and switches between them itself. Over it run
   the log sync, session requests (the runner already answers them behind `RelayRuntime.fetch` in
   `apps/runner/src/connector/frames.ts`), calls that use a lent credential, and transfers of whole sessions.

9. **Relays have no authority.** A relay sees who talks to whom, not what, and can refuse service; it can't read or
   change anything, and it can be limited to listed endpoint keys. A host with a public address, a domain name and a
   certificate runs iroh's relay beside the connector, with its address discovery (QUIC over UDP), which is how peers
   behind NAT learn the public address a direct path needs. Peers use iroh's public relays unless they set up their
   own, and the project runs none (the owner's decision). iroh documents its public relays as rate-limited and for
   development and hobby use, and a browser, or a phone on a mobile network, connects only through a relay: a team
   that depends on those sets up its own. A host without a public address, a domain name and a certificate can
   still relay, by a plain HTTP address or through a tunnel; in the one such case measured, the peers stayed on the
   relay. Each device signs "reach me through this relay" into its user's log and an invite link carries the first
   address, so iroh's hosted lookup service isn't used.

10. **A browser is a peer with a device key of its own.** A person enrols it from a device they already have, by
    scanning a code. Its key is limited in what it may do (the other hosts enforce that), expires, and can never enrol
    another device. It is kept as a key the page can use but not export (Ed25519 in WebCrypto, from Chrome 137,
    Firefox 129 and Safari 17) and signs a short-lived connection key at each page load. Browser keys are disposable:
    Safari deletes a site's stored data after seven days of use without a visit, so enrolling has to be quick. A
    browser's connections always go through a relay, as it can't send UDP, and only through one with a certificate, as
    a page served over HTTPS opens no plain connection. The page comes from the project's site, or from a host a team
    chooses; whoever serves the page can use the key while the page is open.

11. **Phones and desktop apps are peers** through iroh in a Rust module of the Native Shell app. Tried as part 5c, in
    a terminal, in desktop windows and in an iPhone simulator, against a host on the same computer, and never on a
    phone ([Native Shell's backing](mesh-native.md)). An app that lists a Rust module builds every target from source
    ([the client's README](../../apps/nsh/README.md)); a release already builds three of them so, and the rest is
    counted in [What it costs](mesh-native.md#what-it-costs).

12. **The rules have a version.** Every host must compute the same state from the same log, so a log names the
    version of the rules it follows. As built, a log's version never changes: the first owner moves a workspace to
    newer rules by [founding its successor](mesh-log.md#handing-a-workspace-over) with them. The rules are written
    once, in `packages/shared`, and run on hosts, in the apps and in browsers alike.

13. **An account is optional, and only keeps a backup.** A person may sign in to Pikibun, with GitHub or with a
    username and password as today, to keep a backup of their identity there: their person's ID, their recovery
    code, a copy of their log and their private preferences, as one file. The file is encrypted on the device, with
    a passphrase the service never sees, so the service holds nothing it can use and decides nothing: no host asks
    it who may do what, and Pikibun works the same for someone who never signs in. Such a person is told to keep
    the same file themselves. The project runs that service, from what the Pikibun server's sign-in is today. Not
    built: it is part of step 7 ([The cut-over](#the-cut-over)). To settle then: the passphrase can't be the
    account's password, which a password sign-in shows the service, unless the device derives the two from one
    secret and sends only the one for signing in; and what the service learns anyway (who has an account, when a
    backup was saved, how large it is).

## Where the server's work goes

| The server today | In the mesh |
|---|---|
| Sign-in (GitHub, passwords, app codes) | Device keys, enrolled by a code from a device already enrolled. Signing in with GitHub or a password stays, optional, for the account that keeps a person's encrypted backup (decision 13) |
| Memberships, roles, grants and tool groups (`apps/server/src/authority`) | The workspace's log and the rules, checked by each host |
| Relaying requests and views (`connector-hub.ts`) | iroh streams between peers, through a relay where there is no direct path |
| The vault: Git, document and MCP credentials | Their owner's trusted hosts; lent through those hosts |
| The GitHub broker and push identities | The acting member's own credential, on a host they trust |
| The audit log | Each host's record of what it ran, and the logs themselves |
| Schedules and messages between sessions | A host of their owner |
| Backups | Sent host to host; a storage provider is configured on a host |
| Notifications, share links, OAuth redirects, webhooks | Open ([Open questions](#open-questions)) |

## What it doesn't protect against

- **A removed member keeps access on hosts that haven't heard** (decision 4).
- **A modified host can skip the rules for what it runs itself.** Today the server's brokers hold the credentials, so
  a host can't act with one the server refuses. In the mesh a lent credential is protected because calls go through
  the lender's own host, which checks the log itself. A host's own record of what it ran is its own word.
- **Whoever serves the web page can act as the browser's key** while the page is open (decision 10).
- **Relays learn who talks to whom**, and a relay's owner can refuse service to a peer.
- **A lost key is lost.** Recovery is only what decisions 2 and 5 provide, and the backup of decision 13 once it is
  built: a forgotten passphrase leaves that backup unreadable to everyone.

## What was measured

Throwaway scripts, not in this repository, ran one program per machine and measured each pair of machines in both
directions. The machines were a VPS with a public address behind a firewall that dropped unsolicited UDP, a Windows PC
and a WSL instance behind one home NAT, and a laptop, at home and then on a weak mobile network whose NAT gives each
destination a different mapping. Versions: iroh's Node.js bindings 1.2.0 (and its relay 1.5.0 where the relay was
ours), js-libp2p 3.5.2 with `@libp2p/webrtc` 7.0.3, hyperdht 6.37.0, Node.js 24 and 26.

Speeds are MB/s, first machine to second and back, one sample each. js-libp2p ran with two settings changed (below).

| Pair | js-libp2p through a relay | js-libp2p WebRTC | iroh |
|---|---|---|---|
| WSL at home and the VPS | 2.0 / 1.6 | direct, 1.6 / 0.18 | direct, 1.6 / 2.1 |
| Home PC and the VPS | 0.9 / 1.3 | direct, 0.16 / 0.12 | direct, 1.2 / 2.3 |
| Laptop on mobile and the VPS | 0.08 / 0.34 | no connection | relay only, 0.08 / 0.11 |

- **iroh connected every pair in every round with no settings**, starting on a relay and moving to a direct path within
  one to three seconds where one existed.
- **js-libp2p needed two settings to hold a direct connection between networks.** With its defaults, in the failure
  that was traced, the connection monitor closed a WebRTC connection while a transfer filled a slow link
  (`abortConnectionOnPingFailure`): all six tries from home to the VPS failed. With that off, raising its limits for
  setting a connection up (`dialTimeout`, `addressDialTimeout`, `inboundUpgradeTimeout`, 6 to 10 seconds by default)
  took WebRTC from two of six pairs to five of six. Its relay path worked for every pair in the two rounds with the
  laptop on mobile; in an earlier round one relayed connection of six timed out.
- **Neither got a direct path through the mobile NAT.** Direct paths to the laptop ran only over a private network it
  shared with the home PC. On such networks everything goes through a relay, so relay capacity matters.
- **A relay of our own works without iroh's services.** Two endpoints connected through one addressed as plain
  `http://<address>:<port>`. Through one on a home machine behind a tunnel, the VPS connected in 163 ms and moved 2 MB
  at 1.1 MB/s but stayed on the relay; with iroh's public relays the same pair went direct in about a second. That
  relay ran without address discovery, which is the likely reason, though it wasn't isolated.
- **A browser reached a Node.js endpoint** by its key through a public relay, from iroh's own WebAssembly demo page.

Not measured: two machines behind different NATs that both keep one mapping, which is the case hole punching is for;
iroh inside the Native Shell app; a browser build of our own. The relay js-libp2p used sat behind a slow tunnel while
iroh used its public relays, so the two libraries' setup times can't be compared.

## Alternatives considered

- **js-libp2p.** The only one that ran in all three places: Node.js, a browser (with direct WebRTC connections) and,
  with two small shims, Native Shell's JavaScript engine, where it is relay-only and moved 0.9 MB/s against 16 MB/s in
  Node.js. Between hosts it needed the settings above, was slower in most directions, and left choosing between the
  relay and a direct connection to the application.
- **Hyperswarm.** Connects by key and hole punches, but refuses to run in a browser, and its relay for browsers is
  marked experimental.
- **p2panda.** The closest to this whole design: log sync, group permissions with removal rules and encryption, on
  iroh. At 0.8 its APIs aren't stable and its Node.js bindings are built from source. Its rules are worth borrowing.
- **agentmesh, OpenZiti, AGNTCY SLIM, tsnet.** Each depends on a control plane, a controller or a coordination server.

## What iroh costs

- **The bindings carry streams and nothing else.** iroh's gossip, blob and document protocols are Rust only, so the
  log sync is ours to write.
- **Bulk transfer through the Node.js bindings is slow**: about 8 to 10 MB/s on one machine, where js-libp2p moved
  300 MB/s over TCP. Enough for transcripts and logs; moving a session may need a native module of our own.
- **A stream's stop waits behind the read in flight.** Stopping a stream one is reading from takes effect only
  when that read ends, which is when something arrives. So a host learns that an asker stopped watching at the
  next frame it sends, and sends one every 15 seconds for that
  ([watches](mesh-sessions.md#requests-with-a-body-large-answers-and-streams)).
- **The bindings trail the Rust crate** (1.2 against 1.5) and have no build for Intel Macs: they are built for Linux
  on x64, arm64 and 32-bit ARM, Windows on x64 and arm64, Macs with Apple silicon, and Android. An Intel Mac can't
  be a host until iroh publishes a build or we build a module of our own.
- **A browser is relay-only**, and iroh publishes no npm package for it: a small Rust wrapper compiled to WebAssembly
  is ours to build.
- **Direct paths need a relay with address discovery**, which needs a certificate and a reachable UDP port.

## The cut-over

This note first proposed five phases, each leaving the Pikibun server working beside the mesh until the last. The
owner decided against that: nothing has to stay compatible with the server architecture, and Pikibun moves to the
mesh in full, once. So:

- No part of the mesh is optional, switched on per host, or backed by a path through the server. A host that can't
  open its endpoint doesn't start.
- No step has the server "still deciding" over iroh, or a host comparing its own answer with the server's. Each step
  below is built as it will finally be, and deletes what it replaces.
- A connector, an app and a workspace from before the cut-over don't work with ones from after it. Nothing
  negotiates versions between the two.

The owner also decided how it lands: steps 2 to 6 are built on one branch and merged together, while `main` keeps
taking fixes for the server it still has. The branch has to reach step 6 and not 5, since pushes and the GitHub tools
go through the server until step 6 replaces them. Its tests pass at every commit, so what a step replaces is deleted
on the branch once nothing there uses it, and the branch merges only when all of it is gone.

The order of the steps is proposed here, not the owner's. Each stands on the ones before it.

| Step | What | What it replaces |
|---|---|---|
| 1 | Every host has a device key that its identity signs, and an iroh endpoint that uses it (decision 8) | Nothing: the rest stands on it |
| 2 | The logs and the rules in `packages/shared`: operations, the one function from a log to its state, the conflict rules and the rules' version (decisions 1, 2, 3, 5 and 12) | The tables of members, roles and grants behind `apps/server/src/authority` |
| 3 | A host keeps its user's log and its workspaces' logs and syncs them with its peers; a device is enrolled by a code from one already enrolled; a workspace is founded by a key and joined by a link (decisions 2, 4 and 5) | Sign-in, pairing codes and invitations |
| 4 | A host answers its peers' session requests over iroh and decides each from its own logs | The relay (`connector-hub.ts`), its tickets and the authorization callback |
| 5 | The apps are peers: desktops and phones through iroh in a Rust module, a browser through WebAssembly and a relay. What they asked the server's API they ask hosts (decisions 10 and 11) | The server's HTTP API, and the client's use of it (`packages/client`) |
| 6 | Credentials, skills, extensions and plugins on their owner's trusted hosts, offered to workspaces and lent through the lender's host (decisions 6 and 7) | The vault, the GitHub broker and push identities |
| 7 | Relays of our own with address records in the logs (decision 9); a person's encrypted backup, kept by themselves or in an optional account (decision 13); and whatever the [open questions](#open-questions) settle on | What is left of the server, but for the sign-in the account uses |

### Step 5 in parts

Step 5 is the largest, and two of its three ways onto the network were never tried. Its parts, proposed here:

| Part | What |
|---|---|
| 5a | The mesh's code that isn't a host's alone moves to `packages/shared`, written against what it needs of iroh, of storage and of keys, with Node.js as the first of three backings. On it, an app's side: a device that is enrolled by a code, keeps its person's and workspaces' logs, and lists, starts, messages and watches sessions on hosts |
| 5b | The browser's backing: iroh compiled to WebAssembly, through a relay, and how a browser's key that can't be exported signs the key a page connects with (decision 10) |
| 5c | Native Shell's backing: iroh in a Rust module of the app, for the terminal first, then desktops and phones (decision 11) |
| 5d | The app asks hosts and its own logs what it asked the Pikibun server: enrolment in place of signing in, workspaces and members from the logs, sessions from their hosts |
| 5e | A host starts with no Pikibun server; the sessions a Pikibun server made are given to the people their owners became; the relay, its tickets, the authorization callback, pairing codes and invitations are deleted |

There is one endpoint and one set of rules, and each platform supplies only the part of iroh that the endpoint
uses (`MeshTransport`, in `packages/shared/src/mesh-transport.ts`): an endpoint from a secret key and relays, its
address, connecting to an address, and streams in both directions that are written, finished, read and stopped
([its contract](mesh-apps.md#what-a-platform-supplies-of-iroh)). 5a, 5b and 5c don't depend on each other; 5d needs
5a and one backing, and what 5e deletes needs 5d. What a host does in 5e needs no app, and was built before it
([its note](mesh-host-alone.md)).

### Step 6 in parts

Step 6 is several things that share one way of being offered. Its parts, proposed here:

| Part | What |
|---|---|
| 6a | Offers and their answers as operations of a workspace's log, which every member signs the first of; a shared host as the first thing offered, in place of the list a host kept |
| 6b | A workspace's repositories and its network policy as settings of its log, and a session that starts with repositories and reaches the network its workspace allows |
| 6c | A person's credentials on the hosts they trust: kept there, synced among those hosts only, and used by the sessions those hosts run for their person, for Git, the forges' command lines and the GitHub tools |
| 6d | A credential offered to a workspace, and used by its members' sessions on the lender's hosts; then a call that goes through a lender's host from a session on another |
| 6e | Skills, extensions and plugins offered the same way, as text or as a package pinned to a digest, travelling beside the log |
| 6f | The vault, the GitHub broker and push identities deleted from the Pikibun server, with what the hosts asked it for them |

6a is built ([What members offer a workspace](mesh-offers.md)); of 6b the settings, what a host gives a session of
them, and the names the app asks by ([A workspace's repositories and its network](mesh-repositories.md)); 6c and
6d but for what their note names: a host's own store, tokens kept from the app and passed among the hosts a
person trusts, a credential lent to a workspace, and Git and the GitHub tools through a lender's host from a
session on another ([A person's credentials, on their hosts](mesh-credentials.md)); and of 6e a workspace's
extensions as offers, with what an import carries of a Pikibun server's settings
([A workspace's extensions, offered](mesh-extensions.md)). Skills and plugins as offers of their own, and 6f,
aren't.

### Moving an existing workspace

The owner decided that what a Pikibun server holds today moves over, and that no code of the server stays to do it.
Workspaces, members, roles, settings and credentials move; sessions are already on their hosts.

- The last release of the Pikibun server, from `main`, has an export command, `--mesh-export`: one file for each
  workspace, with its members, their roles and its settings
  ([what a file holds, and what it leaves out](workspace-export.md)).
- The mesh reads that file and nothing else of the server ([how](mesh-hosts.md#moving-a-workspace-from-a-pikibun-server)).
  Whoever imports it founds the workspace and is its first owner. Its members join by a code each, with the role
  they had: the file can't name them in the new log, since a member of the server has no identity in the mesh until
  their own host makes one.
- An owner's code says which member of the file it is for, and the log then records who that member became. Each
  host gives the sessions the Pikibun server made for the workspace to those people, when its own person says so
  ([how](mesh-host-alone.md#who-a-member-of-the-pikibun-server-became)).
- The import carries the settings the mesh has a place for: the network policy, the repositories, the extensions,
  the tool groups and the settings for sessions ([what an import carries](mesh-extensions.md#what-an-import-carries)).
  No credential is in the file: each person gives their own hosts their tokens again
  ([from a person's devices](mesh-credentials.md#from-a-persons-devices)).

## What is built

Step 1, on hosts, is below. Steps 2 to 4, parts 5a, 5b and 5c, part 5d but for the terminal and native builds, the
host's half of 5e and part 6a are on the cut-over's branch and have notes of their own:

- **Step 2**: signed operations, the rules that turn a person's log into their devices, and the rules that turn a
  workspace's log into its members, their roles, its owners' order, its name and its settings
  ([The logs and their rules](mesh-log.md)).
- **Step 3**: a host makes or joins a person, keeps their log and its workspaces' logs, syncs them with its peers,
  enrols a device and admits a member by a code, follows a workspace that was handed over, founds one from a Pikibun
  server's export, and is driven by `pikibun mesh` ([How a host keeps and syncs the logs](mesh-hosts.md)). What it
  replaces on the server (sign-in, pairing codes, invitations) stays until step 5, since the apps use it.
- **Step 4**: a host answers its peers' requests for sessions over iroh and decides each from its own logs: which
  device asks, whose it is, that person's role in the session's workspace, and the tool groups the workspace's log
  sets. It keeps sessions of its own for the mesh, which ask no Pikibun server anything, streams a session's view to
  whoever may read it, and lists what it allowed that its logs refuse once they are merged
  ([How a host answers its peers' session requests](mesh-sessions.md)). What it replaces on the server (the relay,
  its tickets, the authorization callback) stays until step 5, since the apps reach hosts through it.
- **Step 5, part 5a**: the endpoint, the log store and the keeping and syncing of logs are in `packages/shared`,
  written against what a platform supplies of iroh, of storage and of a device key's signing, with a host's Node.js
  as the first of three. On them stands an app's side, `MeshClient`: a device that makes its key, is enrolled by a
  code or founds a person, keeps and syncs its person's and its workspaces' logs, signs what a person changes, and
  lists, starts, messages and watches sessions on a workspace's hosts
  ([The mesh's shared code, and an app's side of it](mesh-apps.md)). Nothing uses it but its tests: Native Shell's
  backing is part 5c, and the app's screens part 5d.
- **Step 5, part 5b**: iroh compiled to WebAssembly behind the interface the mesh's endpoint is written to; a page
  in Chromium that is a peer of a host through a relay, enrolled by a code, judging the logs with the same rules;
  and a browser's key that can't be exported, with what a host has to accept for it designed and not built
  ([A browser as a peer of the mesh](mesh-browser.md)). Nothing uses it yet.
- **Step 5, part 5c**: iroh as a Rust module of the Native Shell app, behind the same interface, and a cut-down app
  that proves it against a host with part 5a's endpoint and `MeshClient` as they are: it is enrolled by a code, keeps
  and judges its person's log, signs an operation the host takes, and lists, starts and follows a session, on Linux,
  macOS and Windows and in an iPhone simulator, with the host on the same computer. With it, the logs' rules checked
  in Native Shell's engine against Node.js, and what building the module costs
  ([Native Shell's backing](mesh-native.md)). The app itself links the module in every package but the web's
  ([the app itself](mesh-native.md#the-app-itself)).
- **Step 5, part 5d, the app**: the map of what each of the app's calls and screens becomes (read from the logs,
  asked of a host, gone with the Pikibun server, or waiting for a later step), a door over `MeshClient` that
  answers them, and the app on that door: a first screen in place of signing in, devices, workspaces and people
  from the logs, sessions from their hosts, and a web build that is a peer through iroh in WebAssembly
  ([The app on the mesh](mesh-app-screens.md)). Its note says what of that was checked, and what wasn't. The app's
  own tests open it on a stand-in for its mesh, and the web build is driven in a browser against a host in CI.
- **Step 5, the host's half of part 5e**: a host with no pairing starts, and serves the mesh with no Pikibun server;
  a workspace's log records who each member of the Pikibun server it was imported from became; and a host gives the
  sessions that server made to those people, as sessions of the mesh
  ([A host with no Pikibun server, and the sessions a Pikibun server made](mesh-host-alone.md)). A paired host
  still serves its Pikibun server as well: deleting that is the other half, which waits for the apps.
- **Step 5, part 5d, the browser as a proper peer** (**not settled**): the mesh's own client in a
  page, over iroh in WebAssembly held to the contract the Node.js binding is, with its logs in IndexedDB; the
  host's half of a browser's key, proven for each connection; a browser's key counting as an admin's at most in a
  workspace's log, and removed by a host once its time is up; and only hosts signing where they are reached, with
  a host telling the devices connected to it of changes
  ([A browser as a peer of the mesh](mesh-browser.md), [who signs where they are reached](mesh-apps.md#where-it-is-reached)).
  Each of those is a proposal for the owner to confirm. The last, with requests going both ways on a connection,
  broke part 5c's proof, one test of the app's door and the app's page, which were mended to it
  ([what it changed for the other parts](mesh-browser.md#what-it-changed-for-the-other-parts)).

- **Step 6, part 6a**: a member offers something to a workspace and an owner or admin accepts, disables or
  disallows it, as operations of the workspace's log; and a host is shared with a workspace by such an offer, which
  the host and the apps read from the log ([What members offer a workspace](mesh-offers.md)).
- **Step 6, part 6b, a host's side**: a workspace's repositories and its network policy are settings of its log,
  and a host gives a session what they say: the network it may reach, and its repositories, read without a
  credential ([A workspace's repositories and its network](mesh-repositories.md)).
- **Step 6, part 6c, a host's store**: a host keeps its person's tokens for Git hosts and uses them for the
  sessions it runs for that person, to clone, to push, to open a pull request on github.com, for a forge's API
  and for the GitHub tools; and, lent to a workspace by an offer its owners and admins accept, for the sessions it runs for the
  workspace's other members
  ([A person's credentials, on their hosts](mesh-credentials.md)).

The web build is a peer. The terminal and native builds are where they are built with the module
([the app itself](mesh-native.md#the-app-itself)), which every package and the terminal app's hosts are. A session of the mesh has no extensions, schedules or documents
until the rest of step 6, so the sessions people use for work are still the Pikibun server's, which does all it
did, until its host gives them to the mesh.

- **The device key.** A host makes an Ed25519 key of its own the first time it starts: `device.json` in its state
  directory (`apps/runner/src/mesh/device-key.ts`), `0600` and linked into place, as the identity key is. It is the
  host's and not the person's: an exported identity doesn't carry it, and two hosts on one computer have one each.
  Its 32-byte seed is the endpoint's secret key, so the public key Pikibun writes (base64url) and the endpoint ID
  iroh writes (hex) are the same bytes.
- **Whose device it is.** The host's person's log says so ([step 3](mesh-hosts.md#whose-device-a-host-is)). Step 1
  had the identity key sign each device key; that statement is gone.
- **The endpoint.** `pikibun connect` and the app's host open an iroh endpoint with that key before they pair or
  connect (`packages/shared/src/mesh-endpoint.ts`, and `host.ts` in `apps/runner/src/mesh`), and stop if they can't. One with no pairing
  [does nothing else](mesh-host-alone.md#a-host-that-starts-alone). The host that a Pikibun on
  this computer runs for itself (`pikibun serve`) opens none: it goes with the server. An endpoint uses iroh's public
  relays, or the ones `--relay` or `PIKIBUN_MESH_RELAYS` name (`none` for no relay),
  and never iroh's lookup service: a peer is dialled by an address that carries its device key, its relay and its
  direct addresses (`MeshAddress` in `packages/shared/src/mesh.ts`).
- **Requests.** One protocol, `pikibun/mesh/1`. A request is one JSON message on a stream of its own and its answer
  is one JSON message back, each at most 64 KiB. Step 4 added a body to a session's request, answers of up to
  24 MiB moved in pieces, and an answer that is a stream
  ([how, and their bounds](mesh-sessions.md#requests-with-a-body-large-answers-and-streams)). An endpoint takes 64 connections, answers 16 of each one's streams at a time ([it counts them itself](mesh-apps.md#how-many-streams-a-peer-holds)), and waits
  30 seconds for a request to arrive whole. Step 1 had `ping` alone, and step 3 added the logs' requests, whose
  answers may be 1 MiB; one an endpoint doesn't know is answered with an error, not dropped. The bindings take and return bytes as arrays of numbers, which is the cost
  [What iroh costs](#what-iroh-costs) gives for bulk transfer.
- **`pikibun mesh`.** `status` shows a host's device key, whose device it is and, while the host runs, its
  address (the host records it in `mesh.json` in its state directory as it changes). `ping` reaches another host by
  that address, from an endpoint with a key made for the one run, and says for each answer whether it came directly
  or through a relay. Between two endpoints on one computer, one addressed by iroh's public relay alone, the first
  answer took 1.5 and 2.7 seconds in two runs, the connection included, and came over a direct path, as did the later
  ones in 1 to 4 ms.

- **Stopping.** Closing an endpoint gives each step of iroh's close ten seconds, and says which one stalled
  (`MeshEndpoint.close`), so a host's stop never waits on iroh without end. `pikibun connect` and `pikibun mesh` end
  their process five seconds after the command finished, whatever is still open (`packages/cli/src/cli.ts`); the
  app's host already ended its own. The reason is one run of `tests/mesh.test.ts` on CI's Linux runners whose
  process never ended and held its job for twenty minutes. It didn't happen again in 36 runs of the file there, three
  at a time, nor in about 150 on a developer's computer, so what kept it running isn't known: iroh's close itself, or
  a call into iroh left unanswered, which keeps a Node.js process alive. The tests now have time limits, and their
  process fails if it is still running fifteen seconds after its last test, or four minutes after it started where a
  test's clean-up never returns: it then says which endpoint or connector was being closed and what Node.js knows to
  be active, so a second time would say more than the first did.

An endpoint answers a ping from anyone who knows its address, gives a workspace's log only to its members' devices,
and answers for a session only what the workspace's log lets the asking person do
([why that is safe to open](security-rationale.md#a-hosts-endpoint-in-the-mesh)).
`tests/mesh.test.ts` runs the endpoint's part between endpoints on one computer with no relay, on Linux and, in CI's
`platforms` job, on macOS and Windows with iroh's builds for those. It was not run between two computers: the
measurements above are what is known about that.

## Open questions

- **Services that expect a public server.** OAuth redirect addresses (GitHub, Notion, remote MCP servers), incoming
  webhooks and pushed notifications (Web Push needs a sender holding a key; the iPhone app is reached through Expo)
  each need an answer.
- **Share links.** A page for someone with no account needs a host that anyone can reach.
- **History while a host is offline.** A session's conversation stays on its host, as today. Whether a person's other
  trusted hosts keep a copy is undecided.
- **How the logs stay small.** A founder hands the workspace to a successor log that starts from its members and
  their roles, and hosts follow it ([Handing a workspace over](mesh-hosts.md#handing-a-workspace-over)). Nothing does
  that by itself as a log nears its limit, and a person's log has no successor.
- **What the branch merges without.** The services above have no answer yet, so each either gets one on the branch
  or is gone from Pikibun when the branch merges ([The cut-over](#the-cut-over)).
