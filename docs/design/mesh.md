# Pikibun as a mesh, without a server (proposed)

Status: proposed. Nothing here is built. The direction is the project owner's, from a design discussion; which
decisions they took and which are only proposed here is said under [Decisions](#decisions). The transport was chosen
after measuring three libraries between real hosts ([What was measured](#what-was-measured)).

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
  nothing.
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

The owner decided 1, 2, 4, 5, 7, 8 and 10 in outline. Their details, and 3, 6, 9, 11 and 12, are proposed here and
still to be confirmed.

1. **No authority: a signed log on every host.** A change is an operation, signed by its author's key, that names the
   operations its author had already seen. A host keeps every operation and computes the state with one function,
   whatever order they arrived in, so hosts that hold the same operations agree. There is a log per user (their
   devices, profile and offers) and a log per workspace (members, roles, acceptances, settings). The statements of
   `packages/shared/src/identity.ts` are the model: canonical JSON after a version line, Ed25519 through WebCrypto,
   strict parsing before any signature is checked.

2. **A workspace starts from a key.** Its first operation names its founder, and every permission traces back to it:
   with no authority at all, nothing would say whose operations count. A workspace may have several owners, ranked by
   seniority with the founder first, so that one lost key or one person leaving doesn't freeze it. With every owner
   lost, the members start a new workspace.

3. **Conflicts have a fixed winner.** Owners outrank admins, and seniority decides within a rank. A removal wins over
   whatever the removed member did alongside it, and those operations are dropped. Rank decides, never a timestamp: a
   removed member still holds their key and can sign operations that claim an earlier time. Matrix, whose rooms are
   replicated logs with a hierarchy of power, was still repairing its rules for this in 2025
   ([Project Hydra](https://matrix.org/blog/2025/08/project-hydra-improving-state-res/)), so this is the part to get
   reviewed hardest.

4. **Work continues when no owner or admin host is online.** Each host acts on its own copy. A removal therefore takes
   effect on a host when that host next syncs with any peer that has it, and until then the removed member keeps what
   that host offers: its sessions, its models and any credential lent through it. This can't be prevented, so it is
   made visible. A removal is pushed to every reachable peer at once and its author sees how many hosts it reached;
   after syncing, a host lists what it allowed that the merged log would have refused. No freshness rule stops work.

5. **A person is their devices.** Each host and device has a key, and any of them can enrol another. An older device
   outranks a newer one in a conflict, so a stolen new phone can't evict a host. An optional recovery phrase outranks
   them all. With every device and the phrase lost, the identity is gone and the person is invited again as a new
   one. A GitHub login is a claim attached to an identity, not the identity.

6. **Secrets never enter a log.** A user's credentials live on the hosts that user trusts and are synced among those
   hosts only. Lending one to a workspace is an operation ("this credential serves this workspace") that an owner or
   admin accepts; the secret stays on the lender's hosts, and a call that uses it goes through one of them. It works
   while one of them is online and stops when the lender withdraws it, since a copy handed out could never be
   recalled. A workspace owns no secret: an action uses the acting member's own credential, or one lent to the
   workspace. Where a sign-in's refresh token rotates, exactly one of its owner's hosts refreshes it.

7. **Skills, extensions and plugins are offered the same way.** A member offers one, and an owner or admin accepts,
   disables or disallows it. They are data (text, or a package pinned to a digest), so they travel beside the log.

8. **One network of peers, carried by iroh.** Every host, app and browser is an [iroh](https://www.iroh.computer)
   endpoint, addressed by its device key: an Ed25519 key, as the identity key is. The identity key itself can't be the
   endpoint's, since `pikibun identity import` puts one identity on several computers; it signs each host's device
   key, and iroh is added as an optional dependency, as `koffi` is, so a host it has no build for keeps working
   through the server until phase 5. Two peers use a direct path
   where their networks allow and a relay otherwise, and iroh chooses and switches between them itself. Over it run
   the log sync, session requests (the runner already answers them behind `RelayRuntime.fetch` in
   `apps/runner/src/connector/frames.ts`), calls that use a lent credential, and transfers of whole sessions.

9. **Relays have no authority.** A relay sees who talks to whom, not what, and can refuse service; it can't read or
   change anything, and it can be limited to listed endpoint keys. A host with a public address, a domain name and a
   certificate runs iroh's relay beside the connector, with its address discovery (QUIC over UDP), which is how peers
   behind NAT learn the public address a direct path needs. The project runs a default one. A host without those can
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

11. **Phones and desktop apps are peers** through iroh in a Rust module of the Native Shell app. Untested. An app that
    lists a Rust module builds every target from source ([the client's README](../../apps/nsh/README.md)), which is a
    build cost the client doesn't have today.

12. **The rules have a version.** Every host must compute the same state from the same log, so a workspace's log names
    the version of the rules it follows, and changing it is an operation an owner signs. The rules are written once, in
    `packages/shared`, and run on hosts, in the apps and in browsers alike.

## Where the server's work goes

| The server today | In the mesh |
|---|---|
| Sign-in (GitHub, passwords, app codes) | Device keys, enrolled by a code from a device already enrolled |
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
- **A lost key is lost.** Recovery is only what decisions 2 and 5 provide.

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
- **The bindings trail the Rust crate** (1.2 against 1.5) and have no build for Intel Macs.
- **A browser is relay-only**, and iroh publishes no npm package for it: a small Rust wrapper compiled to WebAssembly
  is ours to build.
- **Direct paths need a relay with address discovery**, which needs a certificate and a reachable UDP port.

## Phases

Each phase leaves what came before working.

| Phase | What | The server |
|---|---|---|
| 1 | An iroh endpoint in the connector, with a device key of its own that the identity key signs; today's session requests between a host and the desktop app over it, through the host process the app already runs where it runs one, with the server still deciding (#113, with iroh as its transport) | Decides everything |
| 2 | The logs and the rules in `packages/shared`; device enrolment; a host checks each request against its copy of the workspace's log and records where the server's answer differs | Decides; hosts compare |
| 3 | Apps and browsers as peers; relays, address records and invite links | Decides what hasn't moved |
| 4 | Credentials, skills, extensions and plugins on their owner's trusted hosts, offered to workspaces and lent through the lender's host | Holds no new credential |
| 5 | A workspace runs with no server. An existing one moves by its owner signing a founding operation written from the server's rows | None |

## Open questions

- **Services that expect a public server.** OAuth redirect addresses (GitHub, Notion, remote MCP servers), incoming
  webhooks and pushed notifications (Web Push needs a sender holding a key; the iPhone app is reached through Expo)
  each need an answer.
- **Share links.** A page for someone with no account needs a host that anyone can reach.
- **History while a host is offline.** A session's conversation stays on its host, as today. Whether a person's other
  trusted hosts keep a copy is undecided.
- **How the logs stay small.** Probably snapshots that owners sign; not designed.
- **Whether phase 1 is worth shipping alone**, before any of the rest is decided in detail.
