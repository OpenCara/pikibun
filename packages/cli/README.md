# pikibun

Connect your Linux or WSL2 Pi host to a [Pikibun](https://pikibun.com) workspace. The connector reaches the Pikibun server over an outbound WebSocket and opens its endpoint in Pikibun's peer-to-peer network (see [The mesh](#the-mesh)); no inbound port or tunnel is needed.

Or run Pikibun itself on your own computer, for yourself: `npx pikibun@latest serve` (see [Running Pikibun on your own computer](#running-pikibun-on-your-own-computer)).

## Requirements

- Linux or WSL2 (native Windows is unsupported)
- Node.js 24 or newer
- A computer [iroh](https://www.iroh.computer) is built for: x64, arm64 or 32-bit ARM on Linux, x64 or arm64 on Windows, Apple silicon on a Mac (not an Intel Mac)
- Pi configured locally with the providers and models you want to offer
- `bubblewrap`, Python 3, Git and `flock` (util-linux)

## Usage

In Pikibun, open **Settings → Hosts → Pair a host**, choose a workspace and create a pairing code. Then run, on the Pi host:

```sh
npx pikibun@latest connect --server https://pikibun.com --pairing-id PAIRING_ID
```

Enter the single-use code when prompted; it is never accepted as an argument and expires after 10 minutes. Later runs reuse the private saved connector token, kept in `~/.local/share/pikibun/connector` (`--state-dir` chooses another directory):

```sh
npx pikibun@latest connect
```

To pair the machine again, for example after revoking its host in Pikibun or to move it to another workspace or server, create a new pairing code and add `--force` to its command:

```sh
npx pikibun@latest connect --server https://pikibun.com --pairing-id PAIRING_ID --force
```

The saved token is replaced only once the new code is accepted. The old host stays in **Settings → Hosts**, offline, until you revoke it there; its sessions are not moved to the new host, apart from your portable private sessions.

Sessions in your private workspace live on this machine's own Pikibun, which `pikibun connect` starts without a window when `pikibun serve` isn't running, so every server the machine is paired with shows the same ones; see [Your private sessions on every server](https://github.com/OpenCara/pikibun/blob/main/docs/backups.md#your-private-sessions-on-every-server). Your identity, a key every connection of yours on this machine shares (`~/.local/share/pikibun/identity`, `--identity-dir`), signs your private workspace's settings. Manage it with `pikibun identity`:

```sh
npx pikibun@latest identity show                      # its public key and the portable sessions here
npx pikibun@latest identity export --out identity.key  # encrypted with a passphrase, for a backup or another machine
npx pikibun@latest identity import identity.key
npx pikibun@latest identity rotate                    # a new key, signed over by the old one
```

### The mesh

Every host is a peer of one network, carried by iroh, which Pikibun is moving to in place of its server ([design](https://github.com/OpenCara/pikibun/blob/main/docs/design/mesh.md)). When it starts, the connector opens its endpoint there: a UDP socket, and a connection to a relay that peers reach it through where there is no direct path. The endpoint's key is the host's own (`device.json` in the state directory). In that network you are your devices: a log they sign says which keys are yours, and a workspace is a log its members' devices sign. A host that can't open its endpoint doesn't start. Nothing reaches a session through it yet.

```sh
npx pikibun@latest mesh status          # this host's device key, whose device it is and, while it runs, its address
npx pikibun@latest mesh devices         # your devices, oldest first
npx pikibun@latest mesh enrol           # a code that makes another host yours: there, "mesh join CODE"
npx pikibun@latest mesh recovery        # the recovery code this host saved: write it down, then --forget
npx pikibun@latest mesh create NAME     # found a workspace; then invite, join, members, role, leave
npx pikibun@latest mesh ping ADDRESS    # reach another host by the address its status shows: directly, or through a relay
```

The relays are iroh's public ones unless `--relay URL` (repeatable) or `PIKIBUN_MESH_RELAYS` (comma-separated) names others; `none` uses no relay, and then only peers that can reach one of the host's own addresses find it. See [The host's endpoint in the mesh](https://github.com/OpenCara/pikibun/blob/main/docs/hosts.md#the-hosts-endpoint-in-the-mesh).

Connector 0.8.0 moved the default state directory from `~/.local/share/opencara/connector` to `~/.local/share/pikibun/connector` without moving anything: to keep a pairing made by an older connector, run `npx pikibun@latest connect --state-dir ~/.local/share/opencara/connector`, or pair the machine again.

Run `npx pikibun connect --help` for all options. The connector takes only what pairing and this machine's own setup need (`--state-dir`, `--pi-agent-dir`, `--model`, `--relay`, `--resources`, `--unsafe-no-sandbox`, `--experimental-sandbox`).

### From the Pikibun app

The Pikibun app for macOS, Windows and Linux hosts sessions without a terminal: **Settings → This Mac → Local hosts** (This Computer elsewhere) pairs this computer with a server you're signed in to in one step, as one host or several (on Windows, in its own sandbox or in WSL2), starts and stops each, and signs Pi in to a provider. It runs this package's command: where it's missing or too old, the page's **Install pikibun** button installs it from npm into the app's own folder (Node.js 24 or newer needed). Or install it once, globally, yourself; the app runs that one where it has no copy of its own:

```sh
npm install -g pikibun@latest
```

The app starts `pikibun host --stdio` itself, through your login shell (cmd.exe on Windows), and talks to it over stdin and stdout; pairing codes go only there. It uses `connect`'s state directory, so a machine paired with `connect` carries over, and only one of the two runs at a time. Hosting lasts while the app is open, and starts again when it opens if it was running when it quit.

### In a terminal

`pikibun tui` starts Pikibun's app in this terminal: sign in, your sessions and their chats, as in the desktop app. It is its own npm package, [`@pikibun/tui`](https://github.com/OpenCara/pikibun/blob/main/docs/tui.md), released with the app: `pikibun tui` runs the `pikibun-tui` that is installed (`npm install -g @pikibun/tui`), or runs it from npm when none is. Its options are `pikibun-tui`'s (`pikibun tui --no-mouse`).

## Host configuration

Everything else about how the host runs sessions is set in the web app, on the host's page under **Settings → Hosts → the host → Configuration**, and reaches running sessions within a minute:

- **Command time limit**: how long a command (what `git`, `node`, `python` and the other program tools run) may run, from 30 seconds (the default) to an hour. A longer limit also lifts the per-process limits of short commands (25 seconds of CPU, 64 MiB per file, 256 open files) so builds fit. Set by the host's owner or its admins.
- **GPU**: sandboxed commands get the host's GPU render device for offscreen rendering and compute: `/dev/dxg` on WSL2 (install Mesa's `vulkan-dzn` there for Vulkan), or Linux DRM render nodes. Never the screen, windows or input. Offered only where the connector found such a device. Set by the host's owner or its admins.
- **Git credentials** and **Repository cache**: see below. Only the host's owner changes them.
- **Sessions on the host**: the host's owner may start sessions that run directly on this machine, without the sandbox, by choosing **Where it runs → On this host** when starting one. Members' sessions run in the sandbox unless the owner's host command grant to them includes **Sessions on the host**. Only the owner changes it.

`--git-credentials`, `--repo-cache` and `--repo-cache-scope` are still accepted, so existing service units keep starting, but ignored: a host that used them keeps those settings in its configuration.

Workspace repositories can come from GitHub, GitHub Enterprise Server, GitLab (gitlab.com or self-managed), Bitbucket Cloud, Azure DevOps, Gitea/Forgejo and any Git server over HTTPS (smart HTTP). Connect the non-GitHub accounts in the web app under **Settings → Profile → Connected accounts** with personal access tokens, or a user name and password for a Git server. This connector accepts Git server repositories in its sessions; older connectors are sent the workspace's other repositories only. Sessions read the repositories through the Pikibun server, which uses those tokens; the connector never receives them.

Model credentials stay in Pi on your host. Pairing keeps the host private to you; sharing it with a workspace is a separate, explicit action in the web app.

The connector offers the models matched by `enabledModels` in Pi's `settings.json` (the same patterns Pi uses for model cycling, e.g. `"anthropic/*"`, `"*/claude-opus-5-5*"`), or every authenticated Pi model when that list is unset. `--model PROVIDER/MODEL` (repeatable) overrides both. In the web app, you and the host's admins can also disable any of these models, for everyone who uses the host, without restarting the connector (**Settings → Hosts →** the host **→ Models**). The host can offer the models an installed Pi extension provides too, once you tick **Provide models** on it on the host's page: its code then runs in this connector, as your user and outside any sandbox. Sign in to such a provider with Pi on this machine first; `pikibun connect --no-extension-models` refuses it. See [Models an extension provides](https://github.com/OpenCara/pikibun/blob/main/docs/extensions.md#models-an-extension-provides).

## Host commands

Sessions have no shell on the host: `host_bash` was removed. What runs outside the sandbox as the connector's OS user are the tools of the workspace's [extensions](../../docs/extensions.md), and every command of a session that runs on the host itself. They run only in sessions of the **host owner**, or of a member they (or one of the host's admins) granted host commands, for messages of theirs; see [host commands](../../docs/host-commands.md). For an SDK the sandbox lacks, install it where the sandbox sees it (`/usr` or `/usr/local`).

## macOS, Windows and hosts without bubblewrap

The isolated sandbox needs Linux (or WSL2 on Windows). macOS and native Windows can try their own experimental sandboxes with `--experimental-sandbox` (see "Experimental sandboxes on macOS and Windows" in [`docs/hosts.md`](https://github.com/OpenCara/pikibun/blob/main/docs/hosts.md#experimental-sandboxes-on-macos-and-windows)). On macOS, native Windows, or Linux without bubblewrap, you can also opt out of isolation:

```sh
npx pikibun@latest connect --unsafe-no-sandbox
```

This needs only Git on your `PATH` (on macOS: `xcode-select --install` or `brew install git`). The connector prints the risks and asks you to type `unsandboxed` before starting:

- Commands (`git`, `node`, `python`, ...) run directly as your user, as soon as the agent calls them, with access to your files, credentials (`~/.ssh`, cloud and Git config, Pi's auth) and network, and no CPU, memory or disk limits.
- File tools are confined to each session folder by path checks only, except `read`, which takes a host path in a message that may run commands.
- Only your own sessions, and those of members you grant host commands, run commands on it; everyone else's are refused.

Nobody approves commands one by one: they run at once for you and the members you grant host commands. Pikibun labels the host **Unsandboxed** to everyone who can see it.

Sessions on this machine that last ran in a sandbox are not opened by a host without one, so none leaves its sandbox unnoticed. Add `--sessions-leave-sandbox` to run them directly on the machine too.

## Repository cache (preview)

Every session starts with an empty worktree, and its agent clones the workspace repositories it needs. With **Repository cache** set to **Shared** (one cache for every session on this host) or **Per owner** (a separate cache for each session owner) in the host's configuration, the connector keeps a full mirror of each repository on the host, so clones borrow its objects instead of downloading everything again. A change applies when the connector next connects.

- `git clone` of a workspace repository borrows the cached objects (`--reference-if-able`) once Pikibun confirms, with the session owner's own account, that they can read it; the host brings its mirror up to date itself, with the credentials Git on the host would use. A sandboxed session sees a mirror, read-only, only while Pikibun lets its owner read the repository: the Linux sandbox mounts it, the macOS and Windows sandboxes let the session's Git steps read it.
- Sessions that run on the host borrow it too, through a `git` of the session's own first on their `PATH`; their clones fetch what a mirror lacks with the host's own Git. They run as the connector's user, who owns the cache. On Windows that `git` runs in Git for Windows' bash.
- `npx pikibun@latest cache list` shows the cached repositories and their sizes; `npx pikibun@latest cache prune --older-than 30` forgets clone sessions idle for longer and collects what nothing reaches any more (their clones lose the objects they borrowed). Pins of sessions from before every session cloned are kept.
- It needs a Pikibun server that supports the repository cache; older servers refuse the connector's manifest.

## Pushing commits

In a session that clones on demand, agents push their work to the session's own branch, named for its work (`pikibun/<title-slug>-<short id>`, for example `pikibun/add-dark-mode-1a2b3c4d5e6f`), with plain `git push`; Pikibun pushes it with the workspace's push identity below. Agents with the `git_push` tool push a clone's checked-out commit, as it is, to any other branch of the workspace repository it was cloned from. A push runs at once for a message that may act, and the session records the repository, the branch and the exact commit. Pushes are fast-forward only and never forced, and send only the objects the branch doesn't have. On a host without the sandbox, the agent pushes with the host's own Git instead. The agent can also ask for a pull request; Pikibun opens it as the session owner with the owner's connected account (non-GitHub tokens then need write scopes: GitHub Enterprise pull requests write, GitLab `api`, Bitbucket `write:pullrequest:bitbucket`, Azure DevOps Code (Read & write), Gitea `write:repository`).

For each push, Pikibun checks with the session owner's own account that the owner may push to the repository and, where the Git host reports it, to that branch (GitLab, Gitea/Forgejo and Azure DevOps branch permissions; GitHub protected branches are refused). Bitbucket owners need an Atlassian API token connected with their account email for this check. Pikibun then issues a credential for that push from the push identity that a workspace owner or admin sets up for the provider under **Settings → Workspaces → Push access**: usually a short-lived token minted from an app or bot, as below. The connector keeps the credential in memory only and talks to the Git host directly, so large files never pass through the Pikibun server, and the agent's shell and sandbox never see the credential.

| Provider | Push identity | Token |
|---|---|---|
| GitHub | The Pikibun GitHub App installed on the repository, or your own GitHub App | 1 hour, this repository only, revoked after the push |
| GitHub Enterprise Server | A GitHub App registered on your server | 1 hour, this repository only, revoked after the push |
| GitLab | An OAuth application authorized once by a bot account (`write_repository read_user`) | Up to 2 hours, the bot's projects |
| Bitbucket Cloud | An OAuth consumer of the Bitbucket workspace with Repositories: Write | 1–2 hours as Bitbucket issues it, the workspace's repositories |
| Azure DevOps | A Microsoft Entra app with a federated credential that trusts Pikibun, its service principal added to the organization | About 1 hour, what you grant the service principal |
| Forgejo v16 or newer | A Generic JWT Authorized Integration that trusts Pikibun | 10 minutes, what the integration allows |
| Gitea 1.23 or newer | An OAuth2 application authorized once by a bot account (`write:repository read:user`) | Up to 1 hour, the bot's repositories |

Except for GitHub, a push token carries everything its identity can reach until it expires, and the host that runs the session receives it. Give each bot, consumer, service principal or integration access to the workspace's repositories only; a Forgejo integration can also require the `repository` and `ref` claims Pikibun adds to each token. Workspace owners and admins can forbid agent pushes to a repository's default branch, and removing a repository from the workspace stops pushes from sessions pinned to it.

Instead of an app or bot, a provider's push identity can be one of these. Both push only from sessions running on the session owner's own hosts, so no one's credentials reach anyone else's machine; elsewhere the push is refused and needs an app or bot identity:

- **Session owner's account**: the push uses the account the session owner connected to Pikibun, the GitHub sign-in or the token under **Settings → Profile → Connected accounts**, which then needs write scopes (GitHub Enterprise Contents write, GitLab `write_repository`, Bitbucket `write:repository:bitbucket`, Azure DevOps Code (Read & write), Gitea `write:repository`). Your account tokens otherwise never reach the connector: with this identity your own host receives yours for each push in your sessions. Pikibun resets a GitHub token through its OAuth app when the push ends, so the host's copy stops working while you stay connected; if the host never reports the push, the reset follows about an hour later. Tokens for the other providers can't be reset and stay valid after the push.
- **Host's Git credentials** (connector 0.6.0 or newer): the connector reads the HTTPS credentials Git on the host would use for the repository, through its credential helpers (for example after `gh auth setup-git`, or from the macOS keychain or Git Credential Manager), without ever prompting. Pikibun sends no credential. The host's owner turns on **Git credentials** in its configuration; then only their own sessions on that host push this way.

Pull requests are still opened as the session owner, with the owner's connected account.

## GitHub issues and pull requests

The sandbox has no network, so `gh` and `curl` inside it can't reach GitHub. Agents read and act on GitHub through Pikibun instead, as the session owner and with the owner's GitHub sign-in, which stays on the Pikibun server: the host and the sandbox never see it. These tools need connector 0.7.0 or newer; an agent whose tools predate them asks the session owner the first time, with the permission card described below. GitHub Enterprise and other providers are not covered.

- `github_read` reads an issue or pull request of one of the workspace's github.com repositories: its description and comments, and for a pull request its merge state, head commit, reviews, review comments with file, line and diff hunk, and checks. Long threads keep their newest items. Like any repository content, what it returns is untrusted input. A read needs no approval, but only runs during a write message (until an hour after it was sent, or while its run still goes on, up to 8 hours), and each read is recorded in the session's audit log.
- `github_merge` merges a pull request of one of those repositories at the exact head commit the agent read, with a merge commit, squash or rebase. It runs at once, never in a **Read only** message; leave `github_merge` out of a member's tool group, or protect branches on GitHub, where merges need a person. If the head moved or GitHub refuses (failing checks, missing reviews, conflicts, a method the repository doesn't allow), nothing is merged and the agent gets GitHub's reason.
- `github_comment` posts a comment, never in a **Read only** message.
- `github_issue` opens an issue with exactly the agent's title and body in one of those repositories, and gives the agent its number and URL (connector newer than 0.9.0). It runs at once, never in a **Read only** message. If GitHub refuses (issues turned off, no access), no issue is opened and the agent gets GitHub's reason.
- In messages the session owner sends themselves, `github_read`, `github_merge` and `github_issue` may also name any repository the owner's GitHub account can access, unless the owner turned that off for themselves under **Settings → Workspaces →** the workspace **→ Agents → Your GitHub reach**. Anyone else's messages keep to the workspace's repositories.

## Extensions

Sessions on this host run the Pi extensions their workspace chose that are installed here at the same version. The host's owner installs them from Pikibun (the host's page), or here:

```sh
npx pikibun@latest extensions add npm:cc-safety-net@2.7.2         # an exact version
npx pikibun@latest extensions add git:github.com/acme/ext@<commit>  # a full commit, over https
npx pikibun@latest extensions add ./my-extension.ts                # a dev extension: your own sessions only
npx pikibun@latest extensions list                                 # what each offers, ignores, or why it doesn't load
npx pikibun@latest extensions remove cc-safety-net
```

They live in the connector's state directory; npm runs none of their install scripts unless you add `--allow-scripts`. A running connector picks up changes made here within half a minute. `pikibun connect --no-remote-installs` refuses installs asked for in Pikibun.

A sandboxed Linux or macOS connector (elsewhere, `pikibun connect --managed-extensions`; never with `--no-managed-extensions`) runs Pikibun's own `piki:pr-flow`, `piki:context-files` and `piki:sub-agents` at the version Pikibun pins, installed from npm (`@pikibun/pi-pr-flow`, ...) and checked against the digest Pikibun names, in place of the copies built into the connector where it is newer: a host always runs the newest of the pinned version, the newest it has run before and the built-in copy. `extensions list` shows them as managed; they can't be removed here. A Linux or macOS sandboxed host also fetches and checks locked `npm:` workspace extensions on first use into a shared cache on this computer and runs them only inside each session's sandbox; `pikibun connect --no-auto-cache-extensions` stops that, as does turning it off on the host's page. `pikibun connect --no-extension-model-calls` never lets an extension you require on the host call your models, whatever **May call models** says on the host's page (Pikibun's own prompt audit still audits with a model). See [Extensions](https://github.com/OpenCara/pikibun/blob/main/docs/extensions.md).

Installed extensions run in a process of their own. In a sandboxed session on Linux or macOS that process runs in the session's sandbox, and its tools run for anyone who may send the session messages. Elsewhere it runs as this machine's user, with your files, credentials and network, outside the sandbox, and its tool calls run like host commands: for you and members you grant host commands, or for every session where you let them. Install only code you trust. Pikibun's own `web_fetch` and `web_search` tools are retired: web search comes from extensions.

Three extensions are built into the connector, so there is nothing to install: `piki:gh`, `piki:glab` and `piki:azure-cli` give sessions the GitHub, GitLab and Azure CLIs (`gh`, `glab`, `az`) where their workspace uses them. Install those commands on this machine and sign in to them (`gh auth login`, `glab auth login`, `az login` and `sudo az extension add --name azure-devops --system`, as sandboxed sessions don't see your own `~/.azure`); their tool calls act as you. `pikibun extensions list` shows them.

## Chat options

In a session's chat box you can pick any model this host's Pi offers that isn't disabled in the web app, and its reasoning level for each message. Hosts running a connector older than 0.3.0 keep each session's pinned model; restart the connector with `npx pikibun@latest connect` to enable the options.

A model starts at the reasoning level Pi on the host gives it: the level in its `enabledModels` pattern (such as `"anthropic/*:high"`), else its entry in `modelThinkingLevels`, else `defaultThinkingLevel`, else Pi's default (medium), moved to the nearest level the model supports. The chat box shows that level when you pick the model (connector 0.5.1 or newer). The levels on offer are the ones Pi reports for the model. If the host's `models.json` redefines a model without its `thinkingLevelMap`, Pi offers only Off to High for it.

Agents change files with `edit`, which replaces text in place, or with `write`, which writes a whole file (`edit_file` and `write_file` on connectors from before the rename; `edit_file` needs connector 0.5.1 or newer). The file tools `read`, `write`, `edit`, `ls` and `grep` have Pi's own names, take its parameters and answer as its tools do; `edit` runs Pi's own edit, which keeps a file's line endings and byte order mark and, where the exact text isn't found, tries again ignoring trailing whitespace and quote and dash styles.

A new session starts from a host and one of its models, and gets every tool that host supports with no extra instructions. The access mode still decides what runs without asking.

A call either runs or is refused; nobody is asked. A session runs only the tools of its owner's tool group, a **Read only** message changes nothing, and commands without resource limits run only in sessions of the host's owner and of members they granted host commands there (connectors advertising `unboundedShellGrants`). Those still run in the sandbox, offline and for at most the host's command time limit, but with no cap on CPU, memory, processes or disk. A connector that still asks for approvals takes no new messages: restart it with `npx pikibun@latest connect`.

## Session status

The session list shows what each session's agent is doing, as its host reports it: **In progress** while a message is queued or running, then **Done** or **Failed** for how the latest shared message ended. Side asks don't change done or failed. Hosts report this with connectors newer than 0.7.1; restart an older one with `npx pikibun@latest connect` to show it.

## License

MIT

## Running Pikibun on your own computer

```sh
npx pikibun@latest serve
```

runs the Pikibun server and its web app on `http://127.0.0.1:7878`, with its port open on every network interface unless `--listen` chooses otherwise (`loopback` for this computer only, or interfaces and addresses such as `tailscale0,192.168.1.20`, always with this computer's loopback; remembered), with this computer as the host that runs your sessions. There is nothing to set up and no GitHub sign-in: every run prints a private sign-in link that signs you in as the owner, the only account that can sign in, made at your first sign-in and named after your user on this computer (`password:ada`). It connects Git providers under **Settings → Profile → Connected accounts**: github.com with **Sign in with GitHub** (a code you enter on GitHub) or a personal access token, the others with their tokens. Once you have signed in, this computer pairs itself as your host, sandboxed as with `connect` (or with `--unsafe-no-sandbox`; `--no-host` serves without it).

Everything is kept in `~/.local/share/pikibun/server` (`--state-dir`), apart from `connect`'s own state, so later runs need no options. Run `npx pikibun serve --help` for the rest.

The Pikibun app for Mac, Windows and Linux runs the same server for you under **Settings › Self host**: it starts `pikibun serve --stdio` itself, talks to it over stdin and stdout, and signs you in to it with the server's sign-in token, which it reads there. It uses the same state directory, so a Pikibun set up in a terminal carries over, and only one of the two runs at a time.

### Sharing it with others

```sh
npx pikibun@latest serve --share --public-origin https://pikibun.example.com --admin github:12345 --password-auth --create-admin admin
```

runs the same server from the same data as a full multi-user Pikibun: people sign in at the public HTTPS address, create workspaces, and pair their own machines with `connect`. It still serves plain HTTP on port 7878 (on every interface unless `--listen` chooses others, `--listen loopback` for a proxy on this computer); a TLS proxy or tunnel you run (`tailscale serve`, Cloudflare Tunnel, Caddy) serves the public address and forwards to it, with `--trust-proxy` if it sets `X-Forwarded-Proto`/`-Host`. `--admin` lists the administrators by user ID (repeatable; `https://api.github.com/users/<login>` shows a GitHub account's numeric ID), and the first of them with an account owns this computer's host. `--signup` decides who may create an account (`invite`, the default, `open` or `off`). People sign in with GitHub through an OAuth app whose callback is `<public origin>/api/auth/github/callback` (`--github-client-id`, its secret as before), with usernames and passwords (`--password-auth`), or both; `--create-admin USERNAME` makes a listed `password:` administrator's account, or gives you, the owner who signed in without a password, your first one (list yourself as `--admin password:ada`), asking for it at a hidden prompt. The settings are remembered, so later runs need only `--share`; without it, the same data serves you alone again.

### Exporting its workspaces for the mesh

```sh
npx pikibun@latest serve --mesh-export ./mesh-export
```

writes one file for each workspace this Pikibun keeps, with its members, their roles and its settings, and stops: the file a workspace moves to the mesh through ([what it holds](https://github.com/OpenCara/pikibun/blob/main/docs/design/workspace-export.md)). No credential is in a file. It starts nothing and also runs while this Pikibun does; `--workspace ID` writes one workspace alone, and `--state-dir` names another Pikibun's data.
