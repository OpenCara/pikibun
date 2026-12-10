<p align="center"><img src="docs/images/pikibun-icon.png" alt="Pikibun's icon: a round cream and lavender creature with maple-seed ears, floating on a night-sky tile" width="160" height="160"></p>

# Pikibun

**Coding agents on your own machines, shared with your team peer to peer.**

Run [Pi](https://github.com/earendil-works/pi) coding agents on your own machines and work on them together with your team. Pikibun has no server: every host that runs agents, every app and every browser is a peer of one network, with a key of its own, and reaches the others by that key. A team needs its members' machines and a relay they can all reach, which holds nothing.

```text
 an app or a browser ──iroh──▶ a member's host ◀──iroh──▶ another member's host
 (one of your devices)         (pikibun connect + Pi)      (keeps the same logs)
```

Its parts are the `pikibun` command, which makes a computer a host and offers its local Pi to your workspaces, and one app, written on [Native Shell](https://nsh.dev) (`apps/nsh`): a web page that any static server can serve, apps for Mac, Windows, Linux, iPhone, iPad and Android, and [`@pikibun/tui`](docs/tui.md) in a terminal.

> **Pikibun used to have a server.** `main` and the releases are the peer-to-peer Pikibun ([the design](docs/design/mesh.md)). The pages under [Using Pikibun](#documentation) that carry a note at their top still describe Pikibun with a server, and [what went with the server](docs/design/mesh.md#what-went-with-the-pikibun-server) lists what the move left out.

## Peer to peer

Nothing sits between your devices and the machines that run your agents. The network is [iroh](https://www.iroh.computer)'s, and what Pikibun builds on it is this:

- **Every device is a peer, and a peer is its key.** A host, an app and a browser each have a key of their own, which iroh proves on every connection. No account on a server says who you are, and there is no certificate authority: a peer is who the logs say its key belongs to.
- **Direct where the networks allow.** A host opens an [endpoint](docs/hosts.md#the-hosts-endpoint) that others dial by its key. A connection starts on a relay and moves to a direct path where the two networks allow one, usually within a few seconds: no inbound port to open, nothing to change in a firewall, and no tunnel. The app [finds the hosts](docs/hosts.md#finding-a-host-on-your-network-and-its-token) on its LAN, tailnet or ZeroTier network and reaches them there directly, and says of each host whether it is reached directly or through which relay.
- **A relay otherwise, which reads nothing.** Where there is no direct path, a [relay](docs/relays.md) carries the connection. Everything is encrypted between the two ends (QUIC with TLS 1.3), so a relay sees who talks to whom and never what ([what is end to end, and what isn't](docs/design/mesh-e2ee.md)). Every workspace starts on Pikibun's public relay, `relay.pikibun.com`, until its owners and admins name relays of their own, and a host with a public address can serve one beside itself. A browser is a peer too, and always goes through a relay.
- **Signed logs, not a database.** Who you are is a log your own devices sign, and a workspace is a log its members' devices sign: members, roles, repositories, what each member offers it. Every member's host keeps a copy, hosts sync it among themselves, and each decides from its own copy who may do what, at each request and each tool call.
- **Credentials stay where they are.** Model credentials never leave the host Pi is signed in on. Tokens for Git hosts stay on their owner's hosts, are lent to a workspace without being handed over, and never enter a log or a sandbox: a call that needs a lent token goes through the lender's own host.

What that costs: a session lives on one host, so while that host is off its sessions can't be read and no work runs on them; a removed member keeps what they had on a host that hasn't heard of the removal yet; and a relay learns who talks to whom. [What it doesn't protect against](docs/design/mesh.md#what-it-doesnt-protect-against) says the rest.

## What a team gets

- **One subscription, the whole team.** Run a host where Pi is signed in to your model provider, share it with a workspace, and every teammate can start their own sessions on its models. They never see its API keys or subscription login: those stay on the host. See [Sharing a host](docs/hosts.md#sharing-a-host).
- **Your machines, your models.** Sessions run on members' own hosts with the models and credentials configured in Pi there, and a host runs other members' sessions only where its person offered it to the workspace and an owner or admin accepted.
- **Isolated work.** Each session clones its workspace's repositories into its own sandbox, whose only way out is a proxy that follows the workspace's network policy and adds a token only where the host may use one. On your own host you can start a session [directly on the computer](docs/hosts.md#sessions-on-the-host) instead, as you, with your files, credentials and network.
- **Tool groups decide.** A session runs at once the tools of its owner's tool group, which workspace owners and admins choose, and refuses everything else; nothing waits for anyone's approval. A **Read only** message changes nothing, and what runs on a host's own machine runs only for its person and members they granted host commands.
- **Built for teams.** Workspace roles (viewer, member, collaborator, admin, owner) set what each person can do, with the workspace's owners and admins managing every session in it, and session roles add more for one session at a time. A session's agent can start, message and read the other sessions of its host, and a host wakes a session on a schedule.

## Pi and pi-durable

Pikibun has no agent or model integrations of its own: it builds on two packages from [Pi](https://github.com/earendil-works/pi).

- **Pi** (`@earendil-works/pi-coding-agent`) is what you set up on each host. Install it and sign it in to your model provider there, as you would to use Pi in a terminal (the desktop app's **Local hosts**, under **Settings → This Mac**, can do the sign-in for you):

  ```sh
  npm install -g @earendil-works/pi-coding-agent
  pi    # then /login, or configure a provider and model
  ```

  The host reads Pi's configuration (`~/.pi/agent`, or `--pi-agent-dir`). It offers the models matched by `enabledModels` in Pi's `settings.json` (every authenticated model when that is unset), takes reasoning levels and compaction settings from there, and loads extensions with Pi's own loader. Provider credentials stay in Pi on the host. Restart the host after changing Pi's configuration. See [Hosts](docs/hosts.md#models).
- **pi-durable** (`@earendil-works/pi-durable`) is the agent runtime each session runs on, inside the host's process, with nothing to install or configure. Sessions don't use Pi's interactive agent session. Each session is a durable conversation kept in its own SQLite database on the host: messages and tool calls are recorded as they happen. A session interrupted by a host's restart picks up where it stopped. Pikibun's tools (sandboxed commands, Git, GitHub and others) and Pi's code mode are added as pi-durable extensions. For the same reason, the host's personal Pi extensions and `AGENTS.md` aren't loaded: a workspace chooses its sessions' [extensions](docs/extensions.md). See [Host extensions](docs/design/host-extensions.md) for how Pi extensions map onto pi-durable.

## Quick start

On a computer with Node.js 24 and Pi signed in to a model provider:

```sh
npx pikibun@latest connect        # this computer is a host, and you are a new identity
npx pikibun@latest mesh create "My team"
npx pikibun@latest mesh enrol     # a code that makes the app one of your devices
```

Open the app, paste the code, and start a session on your host. The [quick start](docs/quick-start.md) walks through it, with a repository, a token for it and a teammate.

## Documentation

- [How it works](docs/how-it-works.md): hosts, apps, the logs and the main concepts
- [Quick start](docs/quick-start.md)
- Using Pikibun
  - [Signing in and your profile](docs/accounts.md)
  - [Workspaces and members](docs/workspaces.md)
  - [Repositories and Git accounts](docs/repositories.md): repositories, document sources and workspace connections
  - [Hosts](docs/hosts.md): starting one, your identity and devices, models, sharing, the sandbox and network access
  - [Relays](docs/relays.md): the relays a workspace names, Pikibun's public one, and running your own
  - [Models and tools](docs/models-and-tools.md)
  - [Extensions](docs/extensions.md)
  - [Sessions](docs/sessions.md)
  - [What a session may do](docs/approvals.md)
  - [Notifications](docs/notifications.md): on the web, the Mac and Windows app, and iPhone and iPad
  - [Collaborating on a session](docs/collaboration.md)
  - [Commits, pushes and pull requests](docs/pushes.md)
  - [GitHub issues and pull requests](docs/github.md)
  - [Host commands](docs/host-commands.md)
  - [Backups, restores and moving sessions](docs/backups.md)
  - [iPhone, iPad, Mac and Windows apps](docs/apps.md)
  - [Pikibun in a terminal](docs/tui.md): `npm install -g @pikibun/tui`, or `pikibun tui`
  - [Desktop app user guide](docs/desktop/README.md): choose a mode for the Mac, Windows or Linux app: [client](docs/desktop/client.md), [host](docs/desktop/host.md) or [self host](docs/desktop/self-host.md)
- [Moving from a Pikibun server](docs/local.md): exporting its workspaces, importing them, and giving their sessions
- [The account service](docs/self-hosting.md): what is left of the server, which nothing needs
- [Development](docs/development.md): building, testing, releasing and the repository layout
  - [The task-completion eval](docs/task-eval.md): measuring a change to what sessions are told
- [Design notes](docs/design)

## Development

Requires Node 24 and pnpm.

```sh
pnpm install
pnpm connect --allow-faux --unsafe-no-sandbox   # a host from source, with the test model
pnpm dev:client                                 # the app in a window of this desktop
```

See [Development](docs/development.md) for building the web page (which needs Rust), tests and releases.

## Code signing policy

The apps on [GitHub Releases](https://github.com/OpenCara/pikibun/releases) are built by GitHub Actions from this repository ([`release-app.yml`](.github/workflows/release-app.yml)) and signed there:

- **Windows:** free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org). The installer is signed; `Pikibun.exe` inside it is Native Shell's prebuilt runner ([longbridge/nsh](https://github.com/longbridge/nsh)), included as it is published. (Applied for: until SignPath Foundation accepts the project, the installer is released unsigned.)
- **macOS:** signed with OpenCara's Apple Developer ID and notarized by Apple.
- **Android:** signed with OpenCara's release key.

Team roles:

- Committers and reviewers: [members of OpenCara](https://github.com/orgs/OpenCara/people). Every change from anyone else is reviewed in a pull request.
- Approvers, who approve each signing request: [owners of OpenCara](https://github.com/orgs/OpenCara/people?query=role%3Aowner).

Privacy: the apps connect to the hosts of your workspaces, to the relays that carry those connections where there is no direct path (Pikibun's public relay, relay.pikibun.com, which a workspace names until its owners and admins choose others or none, and iroh's public relays where none is named or it doesn't answer; a relay sees who talks to whom, never what), to the computers on their own networks when you ask them to look for hosts there, and to the sites you choose to open from them. They send no telemetry, and transfer no information to any other networked system unless you ask them to. Your sessions, their files and your tokens are on the hosts that run them.

## License

[MIT](LICENSE). Native Shell, which the apps are built with, is [Apache-2.0](https://github.com/longbridge/nsh/blob/main/LICENSE-APACHE).
