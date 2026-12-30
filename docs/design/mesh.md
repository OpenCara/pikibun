# Pikibun as a mesh, without a server

Status: steps 1 to 6 of seven are built, and the parts of step 7 that need no decision of the owner's
([Step 7 in parts](#step-7-in-parts)), on `main`, where [the cut-over](#the-cut-over) merged
([What is built](#what-is-built), and [what went with the Pikibun server](#what-went-with-the-pikibun-server) and
wasn't built again). Everything the first proposal (#591) named as the mesh's own is among them
([against the first proposal](#against-the-first-proposal)). The direction is the project owner's, from a design discussion; which decisions they took and which are only proposed here is said under [Decisions](#decisions).
They also decided how Pikibun gets there: in full and once, with nothing kept compatible with the server it has today
([The cut-over](#the-cut-over)). The transport was chosen after measuring three libraries between real hosts
([What was measured](#what-was-measured)).

Before this, a Pikibun server kept workspaces, members, permissions and credentials, and relayed every request to
the hosts that run the agents. This note proposed to remove it, and the branch does. Hosts, apps and browsers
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
- **The code already leaned this way.** Model credentials never left a host. Each OS user had an Ed25519 identity
  key and a local server that was the authority for their private sessions
  ([private sessions](local-private-sessions.md)). A personal connection was owned by a member, brought to a
  workspace and shared with it once an owner or admin accepted ([personal connections](connections.md)). A member
  trusted another member's host with their account one host at a time.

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
   others don't see it, and a person's private preferences go between their own devices and into no log. The statements portable
   sessions signed were the model: canonical JSON after a version line, Ed25519 through WebCrypto, strict parsing
   before any signature is checked.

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
   one. A GitHub login is a claim attached to an identity, not the identity ([how](mesh-claims.md)). As the owner then confirmed
   ([A person's log](mesh-log.md#a-persons-log)): a person's identity is their log, with no key of its own; a device
   removes only the ones enrolled after it, which is what "outranks in a conflict" comes to; the recovery phrase is
   a code made with the identity, which can't be added or changed after, so every host makes one and reminds its
   owner to write it down; and without one, nobody removes the oldest device.

6. **Secrets never enter a log.** A user's credentials live on the hosts that user trusts and are synced among those
   hosts only. Lending one to a workspace is an operation in that workspace's log ("this credential serves this
   workspace") that an owner or admin accepts; the secret stays on the lender's hosts, and a call that uses it goes through one of them. It works
   while one of them is online and stops when the lender withdraws it, since a copy handed out could never be
   recalled. A workspace owns no secret: an action uses the acting member's own credential, or one lent to the
   workspace. Where a sign-in's refresh token rotates, exactly one of its owner's hosts refreshes it. As built: a
   Git host's token passes between the hosts a person trusts ([credentials](mesh-credentials.md)); an MCP server's
   sign-in and a document account stay on the one host that keeps them, which is how one host renews
   ([connections](mesh-connections.md)).

7. **Skills, extensions and plugins are offered the same way.** A member offers one, and an owner or admin accepts,
   disables or disallows it. They are data (text, or a package pinned to a digest), so they travel beside the log.
   As built: an extension's offer names a package that each host fetches where it was published
   ([extensions](mesh-extensions.md)), and a skill's or a plugin's names its files by their digest, which go from
   host to host ([skills and plugins](mesh-skills.md)).

8. **One network of peers, carried by iroh.** Every host, app and browser is an [iroh](https://www.iroh.computer)
   endpoint, addressed by its device key: an Ed25519 key, as the identity key is. The identity key itself can't be the
   endpoint's, since `pikibun identity import` puts one identity on several computers; it signs each host's device
   key. iroh is a dependency of the connector, not an optional one, and a host that can't open its endpoint doesn't
   start: nothing falls back to a server ([The cut-over](#the-cut-over)). So a computer iroh has no build for can't
   be a host until there is one ([What iroh costs](#what-iroh-costs)). Two peers use a direct path
   where their networks allow and a relay otherwise, and iroh chooses and switches between them itself. Over it run
   the log sync, session requests (the runner already answers them behind `RelayRuntime.fetch` in
   `apps/runner/src/connector/frames.ts`), calls that use a lent credential, and transfers of whole sessions
   ([moving a session](mesh-moves.md)).

9. **Relays have no authority.** A relay sees who talks to whom, not what, and can refuse service; it can't read or
   change anything, and it can be limited to listed endpoint keys. A host with a public address, a domain name and a
   certificate runs iroh's relay beside the connector, with its address discovery (QUIC over UDP), which is how peers
   behind NAT learn the public address a direct path needs. Peers use iroh's public relays unless they set up their
   own, and the project runs none (the owner's decision). iroh documents its public relays as rate-limited and for
   development and hobby use, and a browser, or a phone on a mobile network, connects only through a relay: a team
   that depends on those sets up its own. A host without a public address, a domain name and a certificate can
   still relay, by a plain HTTP address or through a tunnel; in the one such case measured, the peers stayed on the
   relay. Each device signs "reach me through this relay" into its user's log and an invite link carries the first
   address, so iroh's hosted lookup service isn't used. **Later, proposed**: the owner asked for a relay of the
   project's own at `relay.pikibun.com`, first listed among the public relays, then made private, and now the public
   relay every workspace names by default ([`relay.pikibun.com`](mesh-relays.md#relaypikibuncom)),
   and for hosts that answer the devices on their own networks that look for them, with a token that connects one
   ([Hosts on a device's networks](mesh-nearby.md)).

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
    the same file themselves. The project runs that service, from what the Pikibun server's sign-in is today. The
    file, kept by its owner, is built ([A person's backup](mesh-backup.md)), and so is the account that keeps it
    ([kept by their account](mesh-account-backup.md)). What was left to settle is settled there, as proposed: the
    passphrase and the account's password are two secrets, since a GitHub account has none and a password typed on
    the service's own page can't be trusted to be derived; and the service learns that an account keeps a backup,
    its size and when it was saved. Which service the project runs is the owner's to set up.

## Where the server's work goes

| The server did | In the mesh |
|---|---|
| Sign-in (GitHub, passwords, app codes) | Device keys, enrolled by a code from a device already enrolled. Signing in with GitHub or a password stays, optional, for the account that keeps a person's encrypted backup (decision 13) |
| Memberships, roles, grants and tool groups | The workspace's log and the rules, checked by each host |
| Relaying requests and views | iroh streams between peers, through a relay where there is no direct path |
| The vault's Git credentials | Their owner's trusted hosts; lent through those hosts ([how](mesh-credentials.md)) |
| The vault's document and MCP credentials | The host of their owner that keeps them; lent through it ([how](mesh-connections.md)) |
| The GitHub broker and push identities | The acting member's own credential, on a host they trust, or one lent to the workspace |
| The audit log | Each host's record of what it ran, and the logs themselves |
| Schedules and messages between sessions | The session's host, for its own sessions ([how](mesh-between-sessions.md)) |
| A host's settings, its models, and who runs host commands on it | The host itself, for its own person's devices ([how](mesh-host-settings.md)) |
| Backups | A session's: sent host to host and kept by a host of its owner's, in its own state or with the storage provider set on it ([how](mesh-moves.md)). A person's identity: one file sealed with a passphrase, kept by its owner ([how](mesh-backup.md)), or by their account ([how](mesh-account-backup.md)) |
| Notifications | The host that runs a session: a feed its people's apps read, and Web Push from their own hosts' keys ([how](mesh-notifications.md)). Nothing pushes to the phone apps |
| Share links, OAuth redirects, webhooks | Open ([Open questions](#open-questions)); share links and webhooks proposed ([how](mesh-notifications.md)) |

## What it doesn't protect against

- **A removed member keeps access on hosts that haven't heard** (decision 4).
- **A modified host can skip the rules for what it runs itself.** Today the server's brokers hold the credentials, so
  a host can't act with one the server refuses. In the mesh a lent credential is protected because calls go through
  the lender's own host, which checks the log itself. A host's own record of what it ran is its own word.
- **Whoever serves the web page can act as the browser's key** while the page is open (decision 10).
- **Relays learn who talks to whom**, and a relay's owner can refuse service to a peer.
- **A lost key is lost.** Recovery is only what decisions 2 and 5 provide, and the backup of decision 13: a
  forgotten passphrase leaves that backup unreadable to everyone, and whoever learns it holds the recovery code.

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
| 6g | A person's MCP servers and document accounts on their host, lent to a workspace and called through that host (decision 6) |
| 6h | A session moved from one host to another, and its backups kept by a host of its owner's (decision 8) |
| 6i | Which GitHub account a person says is theirs (decision 5) |

All are built: 6a ([What members offer a workspace](mesh-offers.md)); 6b
([A workspace's repositories and its network](mesh-repositories.md)); 6c and 6d
([A person's credentials, on their hosts](mesh-credentials.md)); 6e, a workspace's extensions as offers, with
what an import carries of a Pikibun server's settings ([A workspace's extensions, offered](mesh-extensions.md)),
and skills and plugins ([Skills and plugins a workspace is offered](mesh-skills.md)); 6f, with the rest of the
Pikibun server ([below](#what-went-with-the-pikibun-server)); 6g
([MCP servers and document accounts](mesh-connections.md)); 6h
([Moving a session between hosts, and its backups](mesh-moves.md)); and 6i ([A person's claims](mesh-claims.md)).
6g to 6i were added after the server was deleted, to cover what the first proposal named
([below](#against-the-first-proposal)). Each note says what of its part isn't built.

### Step 7 in parts

Step 7 gathers what had no step of its own. Its parts, proposed here:

| Part | What |
|---|---|
| 7a | A person's backup: one file, sealed with a passphrase on the device that makes it, holding their ID, their recovery code, their log, and the logs of their workspaces with their members' own; restored on a new host, which the recovery code enrols with no other device online (decision 13, the half its owner keeps) |
| 7b | The account that keeps it: the account service stores one sealed file per account, which it can't open (decision 13, the other half) |
| 7c | The app: making a backup and restoring one, on its first screen and in You → Devices, as a file or in the account; and a person's private preferences, which go between their own devices and into the backup |
| 7d | Relays of our own: a host with a public address, a domain name and a certificate serves iroh's relay beside its endpoint, for its workspaces' devices, and names it in its address (decision 9); and `relay.pikibun.com` served |
| 7e | Exports: a session's, from its host, and a workspace's, from its log and what its members' hosts keep of it |
| 7f | Whatever the [open questions](#open-questions) settle on: notifications pushed to a phone, incoming webhooks, share links |

7a comes first, since 7b and 7c keep and show what it makes; 7d and 7e stand on nothing in step 7. Built:

- 7a ([A person's backup](mesh-backup.md))
- 7b ([A person's backup, kept by their account](mesh-account-backup.md))
- 7c ([Backups in the app, and a person's private preferences](mesh-preferences.md)); the app keeps a backup in the
  account through one of its person's hosts that is signed in to it
  ([from the app](mesh-account-backup.md#from-the-app))
- 7d on hosts, with `relay.pikibun.com`'s deploy written, private and asking the console, and not served ([Relays of our own](mesh-relays.md))
- 7e ([Exports](mesh-exports.md))
- 7f in part: notifications, with webhooks and share links proposed
  ([Notifications, webhooks and share links](mesh-notifications.md))

### Against the first proposal

The first proposal (#591) listed what the mesh was to do. This is that list, with where each is.

| The first proposal said | Where it is |
|---|---|
| A signed log on every host, for a person and for a workspace (decision 1) | [The logs](mesh-log.md), [hosts](mesh-hosts.md) |
| A workspace starts from a key and may have several owners (2); conflicts have a fixed winner (3) | [The logs](mesh-log.md) |
| Work continues with no owner's host up; a removal is pushed and its author told how many hosts it reached; a host lists what it allowed that the merged log refuses (4) | [Sessions](mesh-sessions.md#what-a-host-allowed-that-the-merged-log-refuses), `pikibun mesh allowed` |
| A person is their devices, with a recovery code (5) | [A person's log](mesh-log.md#a-persons-log) |
| A GitHub login is a claim attached to an identity (5) | [Claims](mesh-claims.md) |
| Credentials on their owner's trusted hosts, lent by an offer, used through the lender's host (6): Git hosts' tokens | [Credentials](mesh-credentials.md) |
| The same for MCP sign-ins, and for Google Drive and Notion accounts (6) | [Connections](mesh-connections.md) |
| One host refreshes a sign-in that rotates (6) | [Connections](mesh-connections.md#signing-in-with-oauth) |
| Skills, extensions and plugins offered the same way, travelling beside the log (7) | [Extensions](mesh-extensions.md), [skills and plugins](mesh-skills.md) |
| One network carried by iroh: the logs, session requests, calls with a lent credential (8) | [Hosts](mesh-hosts.md), [sessions](mesh-sessions.md), [credentials](mesh-credentials.md#a-call-through-another-host) |
| Transfers of whole sessions (8) | [Moving a session](mesh-moves.md) |
| Relays with no authority, each device's address in its person's log, a code that carries the first address (9) | [Hosts](mesh-hosts.md), [apps](mesh-apps.md#where-it-is-reached). The project runs no relay, by the owner's later decision |
| A browser as a peer with a key that can't be exported, enrolled by a code it scans (10) | [A browser](mesh-browser.md) |
| Phones and desktop apps as peers through a Rust module (11) | [Native Shell](mesh-native.md) |
| The rules have a version (12) | [The logs](mesh-log.md): a log's version never changes, and a workspace moves to newer rules by a successor |
| Sign-in becomes device keys, enrolled by a code | [Hosts](mesh-hosts.md#codes), [the app](mesh-app-screens.md#in-place-of-signing-in) |
| Memberships, roles, grants and tool groups in the workspace's log | [The logs](mesh-log.md), [tool groups](mesh-sessions.md#tool-groups) |
| The GitHub broker and push identities become the acting member's own credential, on a host they trust | [Credentials](mesh-credentials.md): `git_push` and the GitHub tools are the host's, and a person's own tokens serve their sessions on another member's host once they say so (`pikibun mesh serve`) |
| The audit log becomes each host's record and the logs themselves | [A session's activity](mesh-sessions.md#what-a-host-keeps-of-a-session), and what a host allowed |
| Schedules and messages between sessions, on a host of their owner | [Between sessions](mesh-between-sessions.md) |
| Backups sent host to host, with a storage provider set on a host | [Backups](mesh-moves.md#backups) |
| An existing workspace moves by a founding operation written from the server's rows | [Importing](mesh-hosts.md), `pikibun mesh import` |

What the first proposal left open is still open but for notifications ([built](mesh-notifications.md), without
pushes to the phone apps): incoming webhooks, share links, a copy of a
session's history while its host is off, and how a log stays small ([Open questions](#open-questions)). Of the
OAuth redirects it also left open, an MCP server's now comes back to the host; a provider that wants a client
registered with it beforehand has no answer.

### What went with the Pikibun server

The branch deletes the Pikibun server but for signing in (decision 13), with every table and route behind what is
listed here. What the steps name was built in the mesh first. The rest was the server's own, has no step, and
**is gone when the branch merges**: nothing in the mesh does it, and the app says so where it was asked for
([the map](mesh-app-screens.md#the-map), the names that wait for nothing planned). Whether each comes back, and
as what, is the owner's to decide. The owner decided that most of it comes back:
[What comes back from the Pikibun server](mesh-brought-back.md) says how, in phases, all of them built. The table
says which phase brought a row back.

| Gone, and not built again | What is there instead |
|---|---|
| Tencent Docs as a document source, and a source read with each member's own account | [Document accounts](mesh-connections.md#document-accounts) kept on a person's host, by a secret (Notion, Google Drive, Feishu) or by signing in on the provider's page, which comes back to the host (Notion, Google Drive, Dropbox, OneDrive: [phase 9](mesh-brought-back.md#phase-9-oauth-that-comes-back-to-the-host-for-document-providers)), and read with the lender's account |
| An HTTP API given as tools, an MCP server each member signs in to themselves, and one on a private address | [A person's MCP servers](mesh-connections.md#remote-mcp-servers), lent to a workspace and called through their host |
| A workspace's database in Postgres | The workspace's database, kept sealed by the host an owner chose ([phase 3](mesh-brought-back.md#phase-3-a-workspaces-database-with-its-memory-in-it)) |
| A workspace's memory | Back, in that database |
| Build caches | Nothing: a session builds from what its sandbox holds |
| Placing a session on the least loaded host | A person chooses a host; auto mode chooses the model among the host's ([phase 5](mesh-brought-back.md#phase-5-auto-mode)). An agent's `create` with placement conditions is back (#821): its host picks, among the hosts that meet them by what each reports of its hardware, the one with the fewest active sessions; with none, the session starts on the agent's host or the one it names ([Placement on the mesh](host-placement.md#placement-on-the-mesh)) |
| A workspace's presets, and deleting and restoring a workspace | A member leaves; the first owner hands the workspace over |
| Sessions a person keeps on their own computer for themselves alone (private sessions, `pikibun serve`), and portable sessions | [Personal sessions](mesh-personal-sessions.md): in no workspace, on the person's own hosts, run directly on the host and answered to their devices alone |
| A person's environment variables for their sessions | Back: a private preference, given by the person's hosts to the sessions they start for them, with the server's bounds ([preferences](mesh-preferences.md#the-environment-of-a-persons-sessions)) |
| Schedules that belong to a workspace and no session, and sessions and messages across hosts from an agent | Back: [a workspace's schedules](mesh-brought-back.md#phase-4-a-workspaces-schedules), kept in its database and run by its home, and sessions and messages [across hosts](mesh-between-sessions.md#across-hosts) |
| Pull requests opened with a GitHub App or a bot's OAuth push identity | A push identity is a token a member lends; pull requests on every forge, the default-branch rule and reading a pull request's files are back ([phase 7](mesh-brought-back.md#phase-7-the-forge-features)) |
| Playing a video or a sound from a session's files | Back: the app reads the file from the session's host over the mesh, in parts, and plays it from a `blob:` URL kept on the device ([sessions](../sessions.md#images-videos-audio-and-3d-models-in-the-chat)) |
| A host's admins; a host's extensions page | `pikibun extensions` on the host. Renaming a host is back: [a setting of its person's log](mesh-host-settings.md#its-name) |
| The administration pages, and suspending an account | Removing a member is the log's; the account service lists and suspends accounts |
| Automatic backups, and downloading one | [A session's backups](mesh-moves.md#backups), made when its owner asks; [exports](mesh-exports.md) of a session and of a workspace, which a person keeps |
| Notifications pushed to the iPhone app through Expo | [Notifications](mesh-notifications.md#the-phone-apps) while the app is open, and Web Push to a browser |
| Share links that let someone who is no member write or ask | Read-only share links are back, answered by the session's host while it is on ([phase 8](mesh-brought-back.md#phase-8-read-only-share-links)) |

What is left of the server is **proposed** too, since the account of decision 13 isn't designed yet and this is
only what it could stand on ([the account service](../self-hosting.md)): signing in with GitHub or a username and
password, where GitHub is asked who the person is and for an email address and no token is kept; sign-ups open or
off, with invitations gone, and off in the Docker image; administrators who list accounts and suspend one, and
nothing else; and the web app's files. The tables of what is gone are left in a database that had them: nothing
reads them, and no migration drops them.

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

Steps 1 to 6, and step 7 but for what waits for the owner, are on `main`. Each part has a note of its own, which says what was checked and what
wasn't; this is the list of them. The endpoint and the device key, which the rest stands on, are described below
it.

- **Step 2**: signed operations, the rules that turn a person's log into their devices, and the rules that turn a
  workspace's log into its members, their roles, its owners' order, its name, its settings and what its members
  offer it ([The logs and their rules](mesh-log.md), [What members offer a workspace](mesh-offers.md)).
- **Step 3**: a host makes or joins a person, keeps their log and its workspaces' logs, syncs them with its peers,
  enrols a device and admits a member by a code, follows a workspace that was handed over, founds one from a Pikibun
  server's export, and is driven by `pikibun mesh` ([How a host keeps and syncs the logs](mesh-hosts.md)).
- **Step 4**: a host answers its peers' requests for sessions over iroh and decides each from its own logs: which
  device asks, whose it is, that person's role in the session's workspace, and the tool groups the workspace's log
  sets. It streams a session's view to whoever may read it, keeps a session's record (its title, whether it is
  archived and packed, the pull request it opened, what started it), and lists what it allowed that its logs
  refuse once they are merged ([How a host answers its peers' session requests](mesh-sessions.md)).
- **Step 5, the shared code and the three ways onto the network**: the endpoint, the log store and the keeping and
  syncing of logs in `packages/shared`, with an app's side on them ([The mesh's shared code](mesh-apps.md)); iroh
  compiled to WebAssembly, and a browser's key that can't be exported
  ([A browser as a peer of the mesh](mesh-browser.md)); and iroh as a Rust module of the Native Shell app
  ([Native Shell's backing](mesh-native.md)).
- **Step 5, the app**: every name the app asked a Pikibun server by is answered from the logs, by a host or by the
  device, or refused in words ([The app on the mesh](mesh-app-screens.md)). The web build is a peer through
  WebAssembly; the terminal and native builds through the module.
- **Step 5, a host alone**: a host pairs with nothing. It starts, serves the mesh, and gives the sessions a Pikibun
  server made to the people their owners became
  ([A host with no Pikibun server](mesh-host-alone.md)). It keeps its own settings, its models and its grants of
  host commands, and answers for them to its own person's devices ([A host's own settings](mesh-host-settings.md)).
- **Step 5, between sessions**: a session's agent lists, reads, messages and starts the other sessions of its host,
  and a host runs its sessions' schedules ([Sessions that work together, and schedules](mesh-between-sessions.md)).
- **Step 6**: offers and their answers ([offers](mesh-offers.md)); a workspace's repositories and network policy
  ([repositories](mesh-repositories.md)); a person's tokens on the hosts they trust, lent to a workspace, and used
  through the lender's host ([credentials](mesh-credentials.md)); a workspace's extensions as offers
  ([extensions](mesh-extensions.md)), and skills and plugins whose files go from host to host by their digest
  ([skills and plugins](mesh-skills.md)); a person's MCP servers and document accounts on their host, lent and
  called through it ([connections](mesh-connections.md)); a session moved between two hosts, and its backups on
  its owner's host or with a storage provider ([moving a session](mesh-moves.md)); and which GitHub account a
  person says is theirs ([claims](mesh-claims.md)).
- **Step 7, a person's backup**: one file sealed with a passphrase, holding a person's ID, their recovery code,
  their log and their workspaces' logs, made on any of their devices and restored on a new host or app with no
  other device of theirs up (`pikibun mesh backup` and `restore`; [A person's backup](mesh-backup.md)); and kept
  by an account service that can't open it (`pikibun mesh account`; [kept by their account](mesh-account-backup.md)).
- **Step 7, exports**: a session's, made by its host for whoever may read it, and a workspace's, made on the device
  that asks from its log and its hosts' lists, which `pikibun mesh import` founds a copy from
  (`pikibun mesh export`, and **Export** in the app; [Exports](mesh-exports.md)).
- **Step 7, the app's backups and private preferences**: a backup made under You › Devices and restored on the
  app's first screen, and a person's theme, language and list of workspaces passed between their own devices by
  their own hosts, in no log, and kept in their backup ([Backups in the app](mesh-preferences.md)).
- **Step 7, relays of our own**: a host with a public address serves iroh's relay beside its endpoint, for the
  devices of its person and of its workspaces' members, and uses it first (`pikibun connect --serve-relay`); and what
  `relay.pikibun.com` needs to be served, a private relay that asks the console whom to carry, and isn't served yet
  ([Relays of our own](mesh-relays.md)); and the relays a workspace's owners and admins name for every device of its
  members, which replaced each device's own choice, with the relay that carries each connection to a host named and
  marked as public or private ([a workspace's relays](mesh-relays.md#a-workspaces-relays)).
- **Step 7, notifications**: a session's host tells its owner and its latest sender when it waits for them, finishes
  or fails, in a feed their apps read and by Web Push that their own hosts send with VAPID keys of their own;
  nothing pushes to the phone apps, and incoming webhooks and share links are proposed
  ([Notifications, webhooks and share links](mesh-notifications.md)).
- **Hosts found nearby**: a host answers the devices on its networks (LAN, Tailscale, ZeroTier) that look for it, and
  connects one by its token: an app that is nobody's becomes its person's device, and one that is somebody's adds a
  new host to its person's; and the public relays, iroh's ([Hosts on a device's networks](mesh-nearby.md)).
- **The Pikibun server**: deleted but for signing in, which decision 13's account will use
  ([what went with it](#what-went-with-the-pikibun-server)). What is left keeps accounts and nothing else: no
  workspace, session, host or credential.
- **The server as a console** (proposed, its first part built): with `MESH_CONSOLE=on` the server joins an
  administrator's identity as a device, keeps their logs, checks which hosts answer, and shows machines and networks
  as Tailscale's admin console does, deciding nothing ([The server as a management console](mesh-console.md)).
  And since, each workspace managed as a network named by its log's ID, from a console on any peer whose person is
  an owner or admin there (each workspace's **Network** section in the app), which turns peers off or deletes them
  and answers requests to join by the network's link ([Workspaces as networks](mesh-networks.md)).

Nothing was run between two computers, with a real model, a real forge, or a released build: each note lists that
under what it didn't check, and [the pull request](https://github.com/OpenCara/pikibun/pull/593) gathers it.

- **The device key.** A host makes an Ed25519 key of its own the first time it starts: `device.json` in its state
  directory (`apps/runner/src/mesh/device-key.ts`), `0600` and linked into place. It is the host's and not the
  person's: two hosts on one computer have one each.
  Its 32-byte seed is the endpoint's secret key, so the public key Pikibun writes (base64url) and the endpoint ID
  iroh writes (hex) are the same bytes.
- **Whose device it is.** The host's person's log says so ([step 3](mesh-hosts.md#whose-device-a-host-is)). Step 1
  had the identity key sign each device key; that statement is gone.
- **The endpoint.** `pikibun connect` and the app's host open an iroh endpoint with that key
  (`packages/shared/src/mesh-endpoint.ts`, and `host.ts` in `apps/runner/src/mesh`), and stop if they can't: a host
  [does nothing else](mesh-host-alone.md#a-host-that-starts-alone). A host's and a native app's endpoint uses the
  relays its workspaces name ([a workspace's relays](mesh-relays.md#a-workspaces-relays)), or the public relays,
  iroh's ([which](mesh-nearby.md#the-public-relays)), where none does, and never iroh's lookup service: a peer is dialled by an address that carries its device key, its relay and its
  direct addresses (`MeshAddress` in `packages/shared/src/mesh.ts`).
- **Requests.** One protocol, `pikibun/mesh/1`. A request is one JSON message on a stream of its own and its answer
  is one JSON message back, each at most 64 KiB. Step 4 added a body to a session's request, answers of up to
  24 MiB moved in pieces, and an answer that is a stream
  ([how, and their bounds](mesh-sessions.md#requests-with-a-body-large-answers-and-streams)). An endpoint takes 64 connections, 4 from one peer, makes room for a new one by dropping the one idle the longest ([why](security-rationale.md)), answers 16 of each one's streams at a time ([it counts them itself](mesh-apps.md#how-many-streams-a-peer-holds)), and waits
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
  webhooks and pushes to the phone apps each need an answer. Web Push needs none: a host sends it with a key of its
  own ([how](mesh-notifications.md#web-push)). The phone apps need a sender holding the project's key, and webhooks an
  address anyone reaches: the options are [proposed](mesh-notifications.md#decisions-for-the-owner) for the owner.
  An MCP server's OAuth has one, proposed: its page comes back to the host that signs in
  ([how](mesh-connections.md#signing-in-with-oauth)). A provider that only signs in clients registered with it
  beforehand, as the document providers do, has none.
- **Share links.** A page for someone with no account needs a host that anyone can reach, or a page served by the
  project that reaches the host through a relay ([proposed](mesh-notifications.md#share-links-proposed)).
- **A person's own model providers.** A host runs its owner's model accounts for everyone. A person's own API key,
  set up on their profile and sent to the host that runs their message, is
  [proposed](mesh-model-keys.md#decisions-for-the-owner): it would go to another person's host, which decision 6 rules
  out today.
- **History while a host is offline.** A session's conversation stays on its host, as today. Whether a person's other
  trusted hosts keep a copy is undecided.
- **How the logs stay small.** A founder hands the workspace to a successor log that starts from its members and
  their roles, and hosts follow it ([Handing a workspace over](mesh-hosts.md#handing-a-workspace-over)). Nothing does
  that by itself as a log nears its limit. Hosts follow a person's successor, and nothing hands a person's log over
  yet ([the design](mesh-person-successor.md)).
- **One always-on peer for all of the above.** [The hub](mesh-hub.md) proposes a server that is a peer and not an
  authority: an edge that forwards pushes, webhooks and OAuth redirects, a gateway that serves the app's API over
  HTTPS for the people who enrol it, and an optional host beside them.
- **What the branch merges without.** The services above have no answer, and with them
  [what went with the Pikibun server](#what-went-with-the-pikibun-server): all of it is gone from Pikibun when
  the branch merges.
