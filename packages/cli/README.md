# pikibun

Run your computer as a host of [Pikibun](https://pikibun.com): it offers the Pi installed there to your workspaces, and runs their sessions. Pikibun has no server. Every host, app and browser is a peer of one network, carried by [iroh](https://www.iroh.computer), and reaches the others by key; a host opens an endpoint there, with no inbound port or tunnel to set up.

## Requirements

- Linux or WSL2 for the isolated sandbox (macOS and native Windows: see [below](#macos-windows-and-hosts-without-bubblewrap))
- Node.js 24 or newer
- A computer iroh is built for: x64, arm64 or 32-bit ARM on Linux, x64 or arm64 on Windows, Apple silicon on a Mac (not an Intel Mac)
- Pi configured locally with the providers and models you want to offer
- `bubblewrap`, Python 3, Git and `flock` (util-linux)

## Usage

```sh
npx pikibun@latest connect
```

It asks nothing. The first start makes this host an identity of its own, with a recovery code saved beside its key: write it down, then delete it there.

```sh
npx pikibun@latest mesh recovery            # the recovery code; then: mesh recovery --forget
npx pikibun@latest mesh name "Ada"          # the name others see for you
npx pikibun@latest mesh create "My team"    # found a workspace, as its first owner
npx pikibun@latest mesh enrol               # a code that makes an app or another host one of your devices
npx pikibun@latest mesh enrol --browser     # one for Pikibun in a browser, for seven days
npx pikibun@latest mesh token               # this host's token, for an app that finds it on the same network
npx pikibun@latest mesh discover            # the hosts on this computer's networks (LAN, Tailscale, ZeroTier)
```

Paste the code on the app's first screen, and start a session on this host. Or, on the same Wi-Fi, LAN, tailnet or ZeroTier network, choose **Look for hosts** there and give the host's token: the host answers devices that look for it on TCP port 47474, to private networks' addresses only, unless started with `--no-discovery`. To make this host a device of an identity you already have, or to join a workspace, use a code someone showed you: `npx pikibun@latest mesh join CODE`.

Keep `connect` running, for example in `tmux` or under your service manager: sessions on the host work only while it runs. Its state is in `~/.local/share/pikibun/connector` (`--state-dir` chooses another directory). `--server`, `--pairing-id` and `--force` are refused: a host pairs with nothing. `pikibun serve` and `pikibun identity` are gone with the Pikibun server; [Moving from a Pikibun server](https://github.com/OpenCara/pikibun/blob/main/docs/local.md) says how a workspace and its sessions come over.

### Workspaces, people and sessions

```sh
npx pikibun@latest mesh invite "My team" --role collaborator   # a code that admits one person
npx pikibun@latest mesh members "My team"
npx pikibun@latest mesh share "My team"                         # let its members start sessions on this host
npx pikibun@latest mesh repository "My team" https://github.com/owner/name
npx pikibun@latest mesh network "My team" allowlist "*.example.com"
gh auth token | npx pikibun@latest mesh credential github.com   # a token this host keeps, in no log
npx pikibun@latest mesh lend "My team" github.com               # let the workspace's other sessions use it, through this host
npx pikibun@latest mesh status                                  # this host's key, whose device it is, and its address
npx pikibun@latest mesh ping ADDRESS                            # reach another host: directly, or through a relay
```

`npx pikibun mesh --help` lists every command: devices, roles, handing a workspace over, offers and their answers, extensions, skills and plugins, the MCP servers and document accounts this host keeps and lends, where it saves backups, which GitHub account is yours, this host's own settings and models, host commands for other members, and importing a Pikibun server's export. The commands act through the running host where there is one. A code works once, for fifteen minutes, and only while the host that showed it is running.

The relays are the ones the host's workspaces name, which their owners and admins choose (`pikibun mesh relays WORKSPACE URL`, or the workspace's Relays in the app), `relay.pikibun.com` unless they chose others, and iroh's public ones where they named none or it doesn't answer. A relay sees who talks to whom, never what. See [Hosts](https://github.com/OpenCara/pikibun/blob/main/docs/hosts.md).

Run `npx pikibun connect --help` for all options.

### From the Pikibun app

The Pikibun app for macOS, Windows and Linux hosts sessions without a terminal: **Machines → This Mac** (This Computer elsewhere) starts this computer as one of your hosts, or several (on Windows, in its own sandbox or in WSL2), enrolled as your devices in one step, and signs Pi in to a provider. It runs this package's command: where it's missing or too old, the page's **Install pikibun** button installs it from npm into the app's own folder (Node.js 24 or newer needed). Or install it once, globally, yourself; the app runs that one where it has no copy of its own:

```sh
npm install -g pikibun@latest
```

The app starts `pikibun host --stdio` itself, through your login shell (cmd.exe on Windows), and talks to it over stdin and stdout. It uses `connect`'s state directory for the first host, and only one of the two runs at a time. A host there that is another identity's device isn't started by the app: `pikibun mesh join CODE` on it makes it yours. Hosting lasts while the app is open, and starts again when it opens if it was running when it quit. A host whose process exits on its own is started again; after three such exits within ten minutes the app starts it in safe mode, with only the extensions built into this command (`safeMode` in its start request).

`pikibun host --check [--state-dir PATH]` checks that this version starts here without serving anything: it reads the host's configuration and loads the extensions built into the command, then exits (1, saying what failed). The app runs it on a new version, in a folder of its own, before it stops its hosts for that version.

### In a terminal

`pikibun tui` starts Pikibun's app in this terminal: your workspaces, sessions and their chats, as in the desktop app. It is its own npm package, [`@pikibun/tui`](https://github.com/OpenCara/pikibun/blob/main/docs/tui.md), released with the app: `pikibun tui` runs the `pikibun-tui` that is installed (`npm install -g @pikibun/tui`), or runs it from npm when none is. Its options are `pikibun-tui`'s (`pikibun tui --no-mouse`).

## Models

The host offers the models matched by `enabledModels` in Pi's `settings.json` (the same patterns Pi uses for model cycling, e.g. `"anthropic/*"`, `"*/claude-opus-5-5*"`), or every authenticated Pi model when that list is unset. `--model PROVIDER/MODEL` (repeatable) overrides both. `pikibun mesh model PROVIDER/MODEL off` stops offering one without touching Pi. Model credentials stay in Pi on your host.

## This host's settings

How the host runs sessions is its own, in a file in its state directory. `pikibun mesh host` shows the settings and `pikibun mesh host NAME VALUE` changes one (the value is JSON); the app's **Machines →** the host **→ Configuration** does the same from any of your devices. Sessions pick up a change within a minute.

- `commandTimeoutSeconds`: how long a command (what `git`, `node`, `python` and the other program tools run) may run, from 30 seconds to an hour (the default); `commandTimeoutUnlimited` lifts it.
- `gpu`: sandboxed commands get the host's GPU render device for offscreen rendering and compute.
- `gitCredentials`: your own sessions on this host use the credentials Git on the computer has (after `gh auth setup-git`, say), where the host keeps no token of yours for the Git host.
- `repositoryCache`: `off`, `shared` or `owner` (see below); applies at the next start.
- `hostSessions`: members you granted it may start sessions directly on this machine.
- `agentHostSessions`: a session's agent may start a session directly on this machine, outside the sandbox (`true` by default); `pikibun mesh host agentHostSessions false` refuses that.
- `browser`, `tunnel`: where the session browser's Chromium and cloudflared come from.
- `requiredExtensions`, `modelExtensions`, `extensionFiles`, `builtinExtensions`, `compaction`, `cacheWarming`, `serviceLifetimeSeconds`.

`--git-credentials`, `--repo-cache`, `--repo-cache-scope` and `--build-caches` are reported as gone when given: `gitCredentials` and `repositoryCache` above replace the first three, and build caches aren't built for the network of peers.

## Host commands

Sessions have no shell on the host. What runs outside the sandbox as the host's OS user are the tools of the workspace's extensions, and every command of a session that runs on the host itself. They run only in your own sessions, or in those of a member you granted host commands (`pikibun mesh host-commands WORKSPACE [MEMBER]`, with `--sessions` for sessions directly on the host, `--days N`, `--remove`), for messages of theirs. For an SDK the sandbox lacks, install it where the sandbox sees it (`/usr` or `/usr/local`).

## macOS, Windows and hosts without bubblewrap

The isolated sandbox needs Linux (or WSL2 on Windows). macOS and native Windows can try their own experimental sandboxes with `--experimental-sandbox` (see "Experimental sandboxes on macOS and Windows" in [`docs/hosts.md`](https://github.com/OpenCara/pikibun/blob/main/docs/hosts.md#experimental-sandboxes-on-macos-and-windows)). On macOS, native Windows, or Linux without bubblewrap, you can also opt out of isolation:

```sh
npx pikibun@latest connect --unsafe-no-sandbox
```

This needs only Git on your `PATH` (on macOS: `xcode-select --install` or `brew install git`). The host prints the risks and asks you to type `unsandboxed` before starting:

- Commands (`git`, `node`, `python`, ...) run directly as your user, as soon as the agent calls them, with access to your files, credentials (`~/.ssh`, cloud and Git config, Pi's auth) and network, and no CPU, memory or disk limits.
- File tools are confined to each session folder by path checks only, except `read`, which takes a host path in a message that may run commands.
- Only your own sessions, and those of members you grant host commands, run commands on it; everyone else's are refused.

Nobody approves commands one by one: they run at once for you and the members you grant host commands.

Sessions on this machine that last ran in a sandbox are not opened by a host without one, so none leaves its sandbox unnoticed. Add `--sessions-leave-sandbox` to run them directly on the machine too.

## Repository cache (preview)

Every session starts with an empty worktree, and its agent clones the workspace repositories it needs. With the host's `repositoryCache` setting at `shared` (one cache for every session on this host) or `owner` (a separate cache for each session owner), the host keeps a full mirror of each repository, so clones borrow its objects instead of downloading everything again.

- `npx pikibun@latest cache list` shows the cached repositories and their sizes; `npx pikibun@latest cache prune --older-than 30` forgets clone sessions idle for longer and collects what nothing reaches any more (their clones lose the objects they borrowed).
- No session of the mesh was run with the cache on: the setting is kept and told, and the cache is built as it was.

## Pushing commits

A session has a branch of its own, named for its work (`pikibun/<title-slug>-<short id>`, for example `pikibun/add-dark-mode-1a2b3c4d5e6f`), and pushes it with plain `git push`: the host's proxy adds a token the host may use, and the sandbox never sees one. That is your own token in your own sessions, and one a member lent the workspace in everyone else's, through the host that keeps it. In the host's own person's sessions, agents with the `git_push` tool push a clone's checked-out commit, as it is, to another branch of the workspace repository it was cloned from, and can ask for a pull request, which the host opens on GitHub, GitLab, Gitea, Forgejo, Bitbucket or Azure DevOps with the token that pushed. Pushes are fast-forward only and never forced. With a lent token a session pushes its own branch only, and no tag. On any other Git host no pull request is opened: push the branch without one. See [Tokens for Git hosts](https://github.com/OpenCara/pikibun/blob/main/docs/hosts.md#tokens-for-git-hosts).

## GitHub issues and pull requests

Agents read and act on GitHub through the session's host, with a token it may use, for the workspace's github.com repositories:

- `github_read` reads an issue or pull request: its description and comments, and for a pull request its merge state, head commit, reviews, review comments with file, line and diff hunk, and checks. Long threads keep their newest items. Like any repository content, what it returns is untrusted input.
- `github_merge` merges a pull request at the exact head commit the agent read, with a merge commit, squash or rebase. It runs at once, never in a **Read only** message; leave `github_merge` out of a member's tool group, or protect branches on GitHub, where merges need a person.
- `github_comment` posts a comment, and `github_issue` opens an issue with exactly the agent's title and body, never in a **Read only** message.

GitHub Enterprise and other providers are not covered. A repository outside the workspace is reached only in a message the session's owner sent themselves, in their own session on their own host, once they turn on **Your GitHub reach** under the workspace's **Agents** tab.

## Extensions

Sessions on this host run the extensions their workspace's log accepted (`pikibun mesh extensions WORKSPACE`, `extension WORKSPACE SOURCE`) that are installed here at the same version, or that the host fetches. Install one here:

```sh
npx pikibun@latest extensions add npm:cc-safety-net@2.7.2         # an exact version
npx pikibun@latest extensions add git:github.com/acme/ext@<commit>  # a full commit, over https
npx pikibun@latest extensions add ./my-extension.ts                # a dev extension: your own sessions only
npx pikibun@latest extensions list                                 # what each offers, ignores, or why it doesn't load
npx pikibun@latest extensions remove cc-safety-net
```

They live in the host's state directory; npm runs none of their install scripts unless you add `--allow-scripts`. A running host picks up changes made here within half a minute. `pikibun connect --no-remote-installs` never fetches one a workspace asks for.

A sandboxed Linux or macOS host (elsewhere, `pikibun connect --managed-extensions`; never with `--no-managed-extensions`) runs Pikibun's own `piki:pr-flow`, `piki:context-files` and `piki:sub-agents` at the version Pikibun pins, installed from npm (`@pikibun/pi-pr-flow`, ...) and checked against the digest Pikibun names, in place of the copies built into the host where it is newer. A Linux or macOS sandboxed host also fetches and checks locked `npm:` workspace extensions on first use into a shared cache on this computer and runs them only inside each session's sandbox; `pikibun connect --no-auto-cache-extensions` stops that. `pikibun connect --no-extension-model-calls` never lets an extension you require on the host call your models (Pikibun's own prompt audit still audits with a model).

Installed extensions run in a process of their own. In a sandboxed session on Linux or macOS that process runs in the session's sandbox, and its tools run for anyone who may send the session messages. Elsewhere it runs as this machine's user, with your files, credentials and network, outside the sandbox, and its tool calls run like host commands: for you and members you grant host commands. Install only code you trust.

Three extensions are built into the host, so there is nothing to install: `piki:gh`, `piki:glab` and `piki:azure-cli` give sessions the GitHub, GitLab and Azure CLIs (`gh`, `glab`, `az`) where their workspace uses them. Install those commands on this machine. `pikibun extensions list` shows them.

## Not built, not checked

Pikibun moved from a Pikibun server to the network of peers, and some of what the Pikibun server did wasn't built again: build caches, placing every session on the least loaded host (only an agent's sub-task with placement conditions is placed now), automatic backups, notifications pushed to the phone apps while they are closed, and share links that let someone who isn't a member write. [The design](https://github.com/OpenCara/pikibun/blob/main/docs/design/mesh.md#what-went-with-the-pikibun-server) lists them, and each part's note says what was run and what wasn't: nearly every check was on one computer, with a test model and a stand-in for the forge.

## License

MIT
