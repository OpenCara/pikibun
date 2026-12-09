# Hosts

A host is a machine where you run `pikibun connect` next to [Pi](https://github.com/earendil-works/pi). Sessions on it use the models and credentials configured in Pi there (by default in `~/.pi/agent`); provider credentials, Pi history and personal extensions never leave it. A host pairs with nothing: it is a peer of [Pikibun's network](how-it-works.md), one of your devices, and it keeps your logs and runs your sessions.

## What a host needs

Linux or WSL2 with Node.js 24 or newer, Pi configured with the providers and models to offer, and `bubblewrap`, Python 3, Git and `flock` (util-linux) for the sandbox. bubblewrap must be able to make user namespaces: the host tries it before it starts, and refuses to start sandboxed where it can't, with the setting to change (on Ubuntu 23.10 and later, `kernel.apparmor_restrict_unprivileged_userns`; elsewhere `kernel.unprivileged_userns_clone` or `user.max_user_namespaces`, or a container that forbids them). Then it runs a test step in the sandbox that checks from inside that it can't see this machine's files, network, processes or environment, and prints whether that passed. On Windows, run it inside WSL2 for that sandbox. macOS and native Windows can also try their own [experimental sandboxes](#experimental-sandboxes-on-macos-and-windows), and macOS, native Windows or Linux without bubblewrap can run [without the sandbox](#running-without-the-sandbox). A host can't run on an Intel Mac: iroh, which carries the network, has no build for it.

On a Mac, Windows or Linux desktop, the [app](apps.md)'s **Local hosts** (under **Settings → This Mac**, This Computer elsewhere) lists what is missing with the command that installs it, signs Pi in to your provider in its own window, and starts a host that is one of the app's person's devices.

## Starting one, and whose it is

```sh
npx pikibun@latest connect
```

It asks nothing, and prints that it serves Pikibun's network, its device key, and whose device it is. Keep it running, for example in `tmux` or under your service manager: sessions on the host work only while it runs, and sessions that were at work when it stopped carry on when it starts again. Restart it after changing Pi's configuration, and run it with `@latest` to update it. Its state is in `~/.local/share/pikibun/connector` (`--state-dir` chooses another directory, for a second host on one computer).

- **Its key.** The host makes an Ed25519 **device key** the first time it starts (`device.json` in its state directory, readable by you alone). Two hosts on one computer have one each.
- **Whose it is.** You are your devices: a log that your devices sign says which keys are yours. A host that is nobody's device makes you such a log the first time it starts, with itself as your first device, and saves a **recovery code** beside its key. Write the code down (`pikibun mesh recovery`), then delete it there (`pikibun mesh recovery --forget`): the host says so each time it starts until you have. The code outranks every device, and is the only way back if you lose them all. `pikibun mesh backup FILE` keeps it in a file sealed with a passphrase, with your log and your workspaces', and `pikibun mesh restore FILE` on a new host brings you back from that file alone ([You and your devices](accounts.md#a-backup-of-your-identity)).
- **More devices.** `pikibun mesh enrol` shows a code that works once, for fifteen minutes; `pikibun mesh join CODE` on another host, or the code pasted in the app, makes that one your device too (`pikibun mesh enrol --browser` for Pikibun in a browser, which is then yours for seven days). An older device removes a newer one (`pikibun mesh devices`, `remove`); the recovery code removes any.
- **Workspaces.** `pikibun mesh create NAME` founds one with you as its first owner; `invite WORKSPACE --role ROLE` shows a code that admits one person; `join CODE` joins one. `members`, `role`, `leave`, `rename` and `hand-over` do what they say, and the app's **Settings → Workspaces** does the same.

`pikibun mesh --help` lists every command. They act through the running host where there is one.

## Finding a host on your network, and its token

A running host answers the devices on its networks that look for hosts: its Wi-Fi or LAN, and the Tailscale and ZeroTier networks it is on ([the design](design/mesh-nearby.md)). It answers on TCP port 47474 (or the next free of 47475 to 47477), to addresses of private networks only, with its device key, its name and where it is reached, and never says whose it is. `pikibun connect --no-discovery`, or `PIKIBUN_MESH_DISCOVERY=off` for the app's hosts, stops that.

Such a host also listens on this computer's loopback addresses alone, and tells an app on the same computer where: the app connects to it there first, directly, whatever networks the computer moves between, and shows it as **This computer · Direct**. `pikibun mesh status` shows those addresses.

- **Its token.** Such a host has a **token**, five groups of five letters and digits that `pikibun mesh token` shows. Treat it as a password. It works for a day, after which the host makes another when it starts or when you run `pikibun mesh token` again. `--new` replaces it, `--keep` makes one that doesn't expire, and `--off` turns it off.
- **Connecting an app.** In the app, **Look for hosts** lists the hosts that answer: on its first screen, and under **Settings → Hosts → On this network**. Name a host there too, by its address or its Tailscale name (`my-pc`, or `my-pc.tail1234.ts.net`): a phone finds a host over Tailscale only so, and a desktop app also asks `tailscale status` for its peers. Choose one and give its token. An app that is nobody's device yet becomes one of that host's person's devices. An app that is already yours adds the host to your devices, if the host has no other device and shares no workspace with anyone, as a computer just started with `pikibun connect` doesn't; the host then drops the identity it made for itself and makes itself a new token. For that case a code works too, and leaves nothing behind: show one under **Settings → Profile → Devices** and run `pikibun mesh join CODE` on the host.
- **From anywhere.** While the host runs, `pikibun mesh token` also shows a code that does what the token does, through the host's relay too, and as often as it is used: paste it where the app asks for a code, or give it to `pikibun mesh join` on another host.
- **On the command line**, `pikibun mesh discover` lists the hosts that answer on this computer's networks, with `--at ADDRESS` (repeatable) for one to ask directly.

The app never sends the token itself: it asks the host to prove that it knows it first, so a device that answers in a host's name learns nothing it can use.

## Models

A host offers the models matched by `enabledModels` in Pi's `settings.json` (the same patterns Pi uses for model cycling, such as `"anthropic/*"`), or every authenticated Pi model when that list is unset; `--model PROVIDER/MODEL` (repeatable) overrides both. A host offers at most 200 models. Each model starts at the reasoning level Pi gives it. If Pi's `models.json` is invalid (a typo such as `"contextWindow": "32000"`), the host starts without that file's models and prints `Pi's models.json error:` with the reason, as Pi does.

You can turn a model off without touching Pi: under **Settings → Hosts →** the host **→ Models**, or `pikibun mesh model PROVIDER/MODEL off` on the host. A model that is off is offered to nobody, and no session starts on it; a message already running on it runs to its end. The setting stays with the host until you turn the model on again.

A host can also offer the models a Pi extension provides (a proxy, a subscription bridge, a provider Pi doesn't ship): install the extension on the host, sign in to the provider with Pi there if it needs that, and name it in the host's `modelExtensions` setting ([below](#host-configuration)). The extension's code then runs in the host's own process, as your OS user and outside any sandbox, which is why only the host's person decides it. `pikibun connect --no-extension-models` refuses it on the machine.

Sessions on a host also follow Pi's `compaction` settings (`enabled`, `reserveTokens`, `keepRecentTokens`, and `compaction.modelOverrides` per exact `provider/modelId`), which decide when a long conversation is summarized. Pi's defaults apply where these are unset, with one exception: a reasoning model keeps a tenth of its context window, between 16K and 64K tokens, as `reserveTokens` instead of Pi's 16K. The host's own `compaction` setting replaces each count it sets; its fields in Settings → Hosts take a plain number or one with a K or M suffix (`64K`, `0.1M`). Compaction starts in the background, a `backgroundTokens` margin (a pi-durable setting) before the conversation comes within `reserveTokens` of the context window, and the next message waits for a summary once it is within the reserve. Pikibun reads that margin from pi-durable's `DEFAULT_COMPACTION_POLICY` (32K tokens as of pi-durable 1.8), and a session's Context panel shows where its model starts.

## Sharing a host

A host runs your sessions in every workspace you have a role in, and nobody else's. To let a workspace's members start their own sessions on it, offer it to the workspace: **Settings → Hosts →** the host **→ Sharing**, or `pikibun mesh share WORKSPACE` on the host. It takes their sessions once an owner or admin of the workspace accepted the offer, which sharing does itself where you are one. `pikibun mesh unshare WORKSPACE`, or the same switch, withdraws it; the sessions members started stay.

This is how a team shares one model subscription or set of API keys. Sign Pi in once on one machine and share that machine, and everyone in the workspace can pick its models when they start a session. The provider's credentials stay on that machine, and teammates never see or copy them. Check that your provider's terms allow sharing your plan this way.

- Sessions on a shared host belong to the members who start them. Your tokens for Git hosts serve only your own sessions there, unless you lend one to the workspace (`pikibun mesh lend WORKSPACE github.com`, `--read-only` to clone only): the token stays on your host, which uses it for the other members' sessions too, to clone and to push their sessions' own branches.
- As the host's operator, you can see the prompts and repository files of every session that runs on it.
- A removal reaches a host when it next hears of it. `pikibun mesh allowed` lists what the host allowed in between.

## Tokens for Git hosts

In the app, **Settings → Profile → Connected accounts → GitHub → Sign in with GitHub** shows a code to enter on GitHub; one of your hosts asks GitHub for it and keeps the token GitHub grants. On a host, or to use a token you made:

```sh
gh auth token | npx pikibun@latest mesh credential github.com
```

A host the Pikibun app started runs from a folder of its own, `~/.local/share/pikibun/hosts/<id>`, not the command line's `~/.local/share/pikibun/connector`: give that host the token with `--state-dir ~/.local/share/pikibun/hosts/<id>`. Kept in the command line's folder while the app's hosts are elsewhere, the command says so and names theirs. Run `gh auth token` in a shell of your own: in a Pikibun session, `GH_TOKEN` holds a stand-in, not your token.

A host keeps your tokens in files only your user reads, and adds them to a session's requests itself: they are in no log, and the sandbox never sees them. `pikibun mesh credentials` lists them without their secrets, `credential ID --remove` forgets one, and the app's **Settings → Profile → Git accounts** does the same from any of your devices. `pikibun mesh trust` has the hosts you trust pass your tokens to each other, so that one kept by one is kept by all. [How, and what it doesn't protect against](design/mesh-credentials.md).

Or use the credentials Git on the host already has: turn on **Git credentials** in the host's [configuration](#host-configuration) (**Settings → Hosts →** the host **→ Use for my pushes**, or `pikibun mesh host gitCredentials true`). Where the host keeps no token of yours for a Git host, your own sessions there then clone, push, open pull requests and issues, comment and merge with what its credential helpers give (after `gh auth setup-git`, say, or from Git Credential Manager, which a WSL2 host can share with Windows). The host asks Git without prompting, at most once a minute for each repository, and keeps nothing of it on disk; other members' sessions never get it.

Your tokens serve your own sessions on your own hosts. For your session on another member's host, say so: `pikibun mesh serve HOST`, or **Trust with your account** on that host under **Settings → Hosts → Shared with you**. That host then asks one of yours when your session clones, pushes or asks a forge, and yours does it; the tokens stay where they are. It also acts for you on the workspace's other hosts: an agent working on your message there lists, reads, messages and starts your sessions on them, with your permissions. Agents on your own hosts do that without asking.

## MCP servers and documents

A host keeps what you sign in to an MCP server with, or a document account, the same way: in files only your user reads, in no log, never in a sandbox. Lend one to a workspace and its sessions use it through this host, which makes each call itself ([how](design/mesh-connections.md)).

```sh
npx pikibun@latest mesh mcp add Notes https://mcp.example.com/mcp < token.txt   # or --header NAME, --oauth, --no-sign-in
npx pikibun@latest mesh mcp sign-in Notes                                       # OAuth: open the address it shows
npx pikibun@latest mesh mcp lend WORKSPACE Notes                                # its tools reach the workspace's sessions, as notes_...
npx pikibun@latest mesh source notion < secret.txt                              # also google-drive, and feishu APP_ID
npx pikibun@latest mesh source lend WORKSPACE notion https://www.notion.so/...   # sessions read it with source_read
```

An MCP server's address is `https://` and public. Signing in with OAuth opens a page that comes back to this computer; where your browser is on another one, copy the address that page ends on and pass it with `--address`. Notion, Google Drive and Feishu accounts are kept by a secret you paste; Dropbox, OneDrive and Tencent Docs can't be.

## Skills and plugins

`pikibun mesh skill WORKSPACE FOLDER` offers a workspace a skill: a folder with a `SKILL.md`. `pikibun mesh plugin WORKSPACE FOLDER` offers a folder of several, each at `skills/<name>/SKILL.md`. Once an owner or admin accepts, every host of the workspace fetches the files from yours and gives them to its sessions ([how](design/mesh-skills.md)). `pikibun mesh skills WORKSPACE` lists them.

## Moving a session, and backups

A session's owner moves it to another host, or backs it up, from the app (**Details** in the session's panel). A session is made again from another's files on a Linux host with the sandbox. Backups are kept by a host of the session's owner: `pikibun mesh backups` lists the ones this host keeps, and `pikibun mesh storage` says where it saves them, which is its own state unless you name a folder or an S3 bucket ([how](design/mesh-moves.md)). Wherever it saves one, the host seals it first with a backup key of its own, so a folder or a bucket holds nothing it can read; only the host that saved a backup opens it again, as it keeps the list of what it saved.

## The host's secrets and its disk

A host keeps its device key, the tokens you give it, its sign-ins to MCP servers, document sources and an account service, the S3 key of its backups' storage, its backup key and your recovery code in its state directory, as files only its user may read: mode `0600` on Linux and macOS, and on Windows an ACL that grants its Windows user, SYSTEM and Administrators alone, whatever the folder grants (on a FAT or exFAT drive, which keeps no ACLs, they are as readable as the folder). Its sessions, their conversations and their files are there too, as readable as the state directory: keep it in your user's profile on Windows, not in a folder such as `C:\pikibun` that every user of the computer reads.

- **Encrypt the disk.** `pikibun connect`, and the app's host in its log, say when they can tell the host's disk isn't encrypted: FileVault on a Mac, BitLocker on Windows and for the drive that holds a WSL distribution, LUKS or ZFS encryption on Linux. Whoever takes or images an unencrypted disk reads everything above.
- **Seal the secrets with the keychain.** `pikibun mesh keychain on`, while the host is stopped, seals those secrets, and the workspaces' databases the host keeps (their memory and schedules), with a key the operating system keeps: the macOS keychain, Windows' data protection for your Windows user (from WSL too), or a running Secret Service (GNOME Keyring or KWallet) through `secret-tool`. The host then starts only where that keychain gives the key to the user it runs as, such as a Linux host started at boot before anyone unlocked the keyring. `pikibun mesh keychain` says whether they are sealed and whether the disk is encrypted, and `pikibun mesh keychain off` opens them again. Sessions themselves aren't sealed: the disk's encryption is what protects them. ([How](design/mesh-e2ee.md#where-it-isnt-worst-first).)

## Exports

An export is one JSON file you keep and read without Pikibun ([how](design/mesh-exports.md)):

- **A session's**: its conversation, side asks included, with what looks like a secret hidden, and its record, its activity, its messages with other sessions and its schedules. Anyone who reads the session exports it, from the app (**Details → Export**) or with `pikibun mesh export WORKSPACE FILE --session ID`, adding `--host DEVICE` where a member's host keeps it. Its host makes it, so the host must be up. A file holds at most 24 MiB: a longer conversation leaves its earliest entries out, and the file says how many.
- **A workspace's**: its members, roles and devices, its settings, what its members offer it and the answers, the history of its log, and the sessions each of its members' hosts lists. Any member exports it, from the app (**Settings → Workspaces →** the workspace **→ Data export**) or with `pikibun mesh export WORKSPACE FILE`. A host that is off is named in it with no sessions.

`pikibun mesh import FILE` founds a new workspace from a workspace's export, with you as its first owner: its settings and the extensions its owners answered come with it, and it lists the members, who join by a code each. Their hosts, credentials and other offers, and the sessions, stay with the workspace they belong to. The command line writes an export readable by you alone; the app downloads it in a browser, and elsewhere saves it in its data folder and opens the share sheet where there is one.

## Host commands for other members

Host commands (a host's extensions' tools, and the commands of sessions that run directly on it) run outside the sandbox, on your machine as your user. They run in your own sessions and messages; anyone else's are refused, unless you grant them: **Settings → Hosts →** the host **→ Host command access**, or `pikibun mesh host-commands WORKSPACE [MEMBER]` on the host, for one member or every member of a workspace the host is shared with, until a time or without one. With **Sessions on the host** (`--sessions`), they may also start their own [sessions directly on the host](#sessions-on-the-host), once its `hostSessions` setting is on. A grant stops counting at the next command once it ended, was removed, or the host stopped being shared there. Viewers hold none. Nobody but the host's own person grants anything on it.

## Host configuration

How a host runs its sessions is the host's own: a file in its state directory, which its person changes from any of their devices under **Settings → Hosts →** the host **→ Configuration**, or with `pikibun mesh host NAME VALUE` on the host (`pikibun mesh host` shows them all).

| Setting | Effect |
|---|---|
| `commandTimeoutSeconds`, `commandTimeoutUnlimited` | How long a command (what `git`, `node`, `python` and the other program tools run) may run before it is stopped: from 30 seconds to an hour (the default), or no limit. Any limit above 30 seconds also lifts the per-process limits of short commands (25 seconds of CPU, 64 MiB per file, 256 open files) so builds fit |
| `gpu` | Sandboxed commands get the host's GPU render device for rendering and compute: `/dev/dxg` on WSL2, or Linux DRM render nodes with their sysfs entries, and NVIDIA's own devices where the host has them. Never the screen, windows, input or display nodes |
| `hostSessions` | Members you [granted](#host-commands-for-other-members) it may start sessions that run directly on the host, without the sandbox; you always may |
| `ownerForgeAccess` | Whether your own sessions that run on the host reach forges with the host's own sign-ins or through the session's proxy |
| `repositoryCache` | `off`, or a full mirror of each repository on the host for every session (`shared`) or one per session owner (`owner`); see [Repository cache](#repository-cache-preview). Applies at the host's next start |
| `cacheWarming` | Whether sessions on the host may keep their prompt caches warm at all; a workspace's own setting is followed only where this is on |
| `previewMiB` | The largest file of a session's worktree the app shows or plays from the host, from 1 to 256 MB, 10 MB by default: images, videos, sounds and 3D models in the **Files** tab and the chat. The host refuses a larger one. Only you change it |
| `serviceLifetimeSeconds` | The longest a session service runs, from 5 minutes to a day, 4 hours by default: a server a session keeps running after the call that started it, such as the one the tunnel tool puts online |
| `browser`, `tunnel`, `fakeIpTunnels` | Where the [browser](#a-browser-for-sessions) and [cloudflared](#tunnels-for-sessions) come from, and how tunnels are reached |
| `builtinExtensions`, `requiredExtensions`, `extensionFiles`, `modelExtensions` | Pi's own extensions, the ones every session on the host runs, the files of the host shared with an extension, and the extensions whose model providers the host loads |
| `compaction` | Token counts that replace Pi's, for all models or one |

Sessions pick up a change within a minute. [What a host keeps, and who changes it](design/mesh-host-settings.md).

> **The sections from here to [the host's endpoint](#the-hosts-endpoint) aren't rewritten for the mesh yet.** They describe the sandbox, its proxy and what a session reaches as they were with a Pikibun server. The sandbox, the browser, tunnels and the repository cache work as described. Where they speak of a Pikibun account, a push identity, pairing, an admin of a host or the server, read [A person's credentials, on their hosts](design/mesh-credentials.md) and [A workspace's repositories and its network](design/mesh-repositories.md) instead.

## Where a session runs: what each supports

A session runs in the host's sandbox (bubblewrap on Linux; Seatbelt on macOS and an MXC process container on Windows, both [experimental](#experimental-sandboxes-on-macos-and-windows)) or [on the host](#sessions-on-the-host) itself. A session on an [unsandboxed host](#running-without-the-sandbox) is like one on the host. "Commands" are what the program tools (`git`, `node`, `python`, `rust`, `make`, `gh`, …) run; there is no shell tool.

| | Linux sandbox | macOS sandbox | Windows sandbox | On the host |
|---|---|---|---|---|
| Confinement | Read-only system, only the session's files writable | Deny-by-default profile, nothing of your home folder | A container writing only the session's files | None: the connector's OS user, with your files and credentials |
| Resource limits | cgroups, with `--resources` | None (macOS has none for a group of processes) | A job object (memory, processes, CPU) | None |
| Who runs commands | Everyone with `--resources`; otherwise the host's owner and members they grant host commands | The host's owner and members they grant host commands | Everyone | The host's owner, or members whose grant includes **Sessions on the host** |
| Commands run in | bash | bash | busybox-w32 | bash (Git for Windows' on Windows) |
| The workspace's [network access](#network-access) | Enforced | Enforced | Enforced | Not enforced: the host's own network |
| Workspace repositories | Read and pushed (session branch, `git_push`) without a credential in the session | Same | Same | With the session owner's Pikibun account (session branch), in members' sessions and in the owner's with [the setting](#forge-access-on-the-host); otherwise the host's own Git and credentials. `git_push` pushes other branches and tags with the workspace's push access either way |
| [Repository cache](#repository-cache-preview) | Yes | Yes | Yes | Yes |
| Git LFS | Yes, with `git-lfs` in `/usr` | Yes, with `git-lfs` in `/usr/bin`, `/usr/local/bin` or `/opt/homebrew/bin` | Not yet (Git runs LFS filters through Git for Windows' `sh`, which can't start in the container) | The host's Git |
| `gh`, `glab`, `az` reading with the workspace's access | Yes | curl, Node.js and Python yes; Go programs such as `gh` can't verify the proxy's certificate | Same as macOS | Where the session uses the owner's [Pikibun account](#forge-access-on-the-host) (on macOS, as in its sandbox); otherwise with your own sign-ins, in your own sessions |
| [Browser](#a-browser-for-sessions) and [tunnel](#tunnels-for-sessions) tools | Yes | No | No | No |
| GPU | Render nodes and NVIDIA's devices, or `/dev/dxg` on WSL2 | No | No | The machine's own, with its windows and display |
| `python` tool | Yes | Yes | No | Yes |
| Installed extensions | Confined to the session's sandbox | Confined by Seatbelt | Unconfined, as host commands | Unconfined, as host commands |
| sudo, asking you in Pikibun | No | No | No | Linux and macOS, your own sessions in your private workspace |
| Your own `HOME`, ssh agent and Git configuration | No | No | No | Your own sessions |
| [Backups and moves](backups.md) of a session with clones | Yes | Yes | Yes | No: refused once there's a clone; restored copies start in the sandbox |
| [Packing](backups.md) | Yes, without `--resources` | No | No | No |

## Sessions on the host

A sandboxed host can also run some sessions directly on the machine, for work the sandbox doesn't allow: an app or game that opens windows or uses the GPU and the machine's drivers as installed, or tools and SDKs the sandbox can't see. A session the host's owner starts on it runs there by default, in every workspace: **Where it runs** starts at **On this host**, and **Sandbox** is the other choice, for work on code or pages they don't trust. To let another member do the same, turn on **Sessions on the host** in the host's [configuration](#host-configuration) (owner only; it asks first) and include **Sessions on the host** in their [host command grant](#host-commands-for-other-members). A member's new session on your host still starts in the **Sandbox**: **On this host** is their choice to make, and the app remembers it for that host. A connector that predates `ownerHostSessions` runs the owner's sessions there too only while that setting is on. Each session keeps the choice it started with; restored and moved copies start in the sandbox.

Such a session runs like one on an [unsandboxed host](#running-without-the-sandbox): commands run as the connector's OS user, in the session's own folder, with the host owner's files, credentials and network and no resource limits, and the workspace's network access doesn't apply. In the host owner's own sessions they start with the [owner's own environment](#the-owners-own-environment): your `HOME`, ssh agent and Git configuration, as in a terminal. A member's session starts with the connector's `PATH`, the session's own `HOME` and no display. Set `DISPLAY` to open windows where the connector has none (for example `DISPLAY=:0` under WSLg). The host's command time limit still applies. Clones use the host's own Git: push the session's branch with `git` itself, and other branches, tags and pull requests with `git_push`, which pushes with the workspace's [push access](pushes.md#push-access) as in the sandbox. Clones reach the workspace's repositories with the host's credentials, or with the session owner's Pikibun account in a member's session or where the owner [turned that on](#forge-access-on-the-host); on a host with a [repository cache](#repository-cache-preview), clones of the workspace's repositories borrow it. In addition:

- Only the host's owner starts one, or a member whose grant in the session's workspace includes **Sessions on the host**; other members always get the sandbox. The session owner is still whoever started it.
- Its commands run like [host commands](host-commands.md): only in sessions of the host's owner, or of a member they granted host commands, for messages of theirs; anyone else's are refused.
- Turning **Sessions on the host** off stops the next command of every such session of a member (within half a minute) before it runs; nothing else of theirs changes, and the owner's own carry on. So does a member's grant ending or no longer including sessions on the host, for their sessions.
- Pushes with the [host's Git credentials](pushes.md#push-access) stay the owner's alone. A member's clone session reaches the workspace's repositories with the member's own Pikibun account ([below](#forge-access-on-the-host)); other remotes use Git on the host, with whatever credential helpers its `HOME` has.
- Everyone who can see the session is warned that it runs without a sandbox (**Runs on the host**).
- **`read` takes host paths.** The file tools still take worktree paths, but `read` also takes an absolute or `~` path (`~` is the `HOME` the session's commands get) and reads that file of the host, as a command would. It does so only where the session's commands may run: in a message of the host's owner or of a member they granted host commands, never in a **Read only** message or a side question. Everyone else gets the worktree alone, and so does the session panel's **Files** tab. The other file tools (`ls`, `grep`, `find`, `write`, `edit`, …) stay in the worktree; reach other host files with a command tool. A path a file tool refuses says why, and on the host, what reaches it instead.
- **Publishing runs.** Commands that act on a package registry as an account (`npm publish`, `npm token`, `uv publish`, `cargo publish`, `dotnet nuget push`, …), which the program tools refuse in the sandbox, run here, as on an unsandboxed host, for the same people as other commands: in the host owner's own sessions with their registry sign-ins (`~/.npmrc` and the like), in a member's with whatever their session's `HOME` holds. Nothing can prompt, so give a one-time code in the message for the agent to pass (`npm publish --otp <code>`), or sign in with a token that publishes without one. See [the rationale](design/security-rationale.md#account-commands-on-the-host).
- **sudo asks you.** In your own such sessions in your [private workspace](workspaces.md#your-private-workspace), on Linux and macOS, the agent runs commands as root with `sudo -A`. sudo then asks for your password in Pikibun, in a box of its own above the chat box, showing the command it is for. The session is **Needs you** meanwhile, and you get a notification. Type it and **Send to sudo**, or **Decline**. It goes to that one sudo and nowhere else: not into the chat, the transcript or the agent's context, and nothing keeps it. Each use asks again, as far as sudo's own caching allows. A prompt left five minutes is declined, and the wait doesn't count against the command's time limit. Elsewhere you can only decline, and others only see that sudo waits. See [the design](design/sudo-prompts.md) for what this does and doesn't protect.

### Forge access on the host

A clone session on the host can reach the workspace's repositories as its owner's Pikibun account, as a sandboxed session does, rather than with whatever is signed in on the machine. Members' sessions on someone else's host always do; the host owner's own do once they turn on **Pikibun account on the host** in its [configuration](#host-configuration). Then:

- **`git`** reaches the workspace's repositories through a proxy of the session's own on the host's loopback, which reads them with the session owner's access and pushes the session's branch with the workspace's push identity, as in the sandbox. Only those repositories' URLs (`https://`, `git@host:` and `ssh://git@host/`) are rewritten to it, in the session's commands' environment; every other remote goes to its server with the host's own credential helpers, as before. Other branches and tags are refused at the proxy: push them with `git_push`.
- **`gh`, `glab` and `az`** go through the same proxy, with a placeholder token it swaps for the session owner's access, and write only in calls approved as in the sandbox. If the proxy can't be set up, they refuse rather than run with the host's sign-in. On macOS, `gh` (a Go program) doesn't take the proxy's certificate there either.
- **Every other command** gets the proxy too (`HTTPS_PROXY`, the same placeholder tokens, and the host's own certificates plus the proxy's in `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS` and the like, keeping any bundle the host's environment named), so scripts and package managers that call the forges' APIs act as the session owner as well. Other hosts, and other ports, pass through it untouched, on the host's own network. A host whose environment already names a proxy (`HTTPS_PROXY` or `ALL_PROXY`) keeps its own for these commands, and only Git and the CLI tools go through Pikibun's.
- **The [repository cache](#repository-cache-preview)** is filled through Pikibun with the session owner's access for these sessions, so the host needs no forge credentials of its own for the workspace's repositories.
- **`identity`** says which account the session uses (`forgeAccess`: `owner` or `host`), and the session panel's **Host** section shows it as **Repository access**.
- **GitHub Packages and ghcr.io** keep the host's own sign-ins (`~/.npmrc`, `docker login`): those registries take only a classic personal access token, which Pikibun doesn't hold and couldn't limit to the workspace's repositories.
- Nothing is confined: the workspace's network access still doesn't apply.
- With the setting off, the host owner's own sessions keep the host's credentials, as before; `git_push` still pushes with the workspace's push access.

See [the design](design/host-forge-access.md).

## The sandbox

With bubblewrap, every session runs in its own sandbox: no direct network (see [Network access](#network-access)), read-only system directories, and only the session's own worktree writable. Commands in it stop after the host's [command time limit](#host-configuration), an hour unless its owner or an admin sets another or lifts it. Git there runs without hooks, stored credentials or SSH: each push gets a credential for that push alone (see [Commits, pushes and pull requests](pushes.md)), and GitHub actions go through Pikibun.

Commands (`git`, `node`, `python`) also need resource limits. A connector started with `--resources PATH` (an operator-provisioned cgroup v2 configuration: CPU, memory, process and disk limits, described in [`apps/runner/src/resources.ts`](../apps/runner/src/resources.ts)) runs them in every session. Without it, commands run without limits only in sessions of the host's owner and of members they [granted host commands](#host-commands-for-other-members), for messages of theirs, since that grant already lets them run any command on the host itself (see [What a session may do](approvals.md#the-rules)). They still run in the sandbox, as the session's owner, and once the grant ends, the next command is refused. In every other member's session on that host, commands are refused.

### A browser for sessions

The agent's [browser tool](extensions.md#the-browser-pikibrowser) runs a headless Chromium in the session's sandbox, or on the host for a session that runs there: the host's, since sessions download nothing. Its owner chooses where it comes from on the host's page, under **Extensions** → `piki:browser`, which also shows how it stands (**Ready**, **No Chromium**, **Downloading**, **Download failed**, **Off**), the executable sessions run and, when there is one, what went wrong:

- **Find it** (the default). The connector looks on the host: `PIKIBUN_BROWSER`, the path of a Chromium executable (Chromium, Google Chrome, Microsoft Edge, or Chrome for Testing's `chrome-headless-shell`) set in the connector's environment, which is that one or none; else a system install, such as Debian's and Fedora's `chromium` packages (`sudo apt install chromium`; Ubuntu's is a snap, which can't run in another sandbox), or Google Chrome or Microsoft Edge in `/opt`; else the newest one Playwright or Puppeteer downloaded for the connector's user (`npx playwright install chromium-headless-shell`, `npx @puppeteer/browsers install chrome-headless-shell@stable`); else one the connector downloaded before. On macOS, Google Chrome, Chromium, Chrome for Testing, Microsoft Edge or Brave in `/Applications` or `~/Applications`, else one Playwright or Puppeteer downloaded.
- **This path.** The Chromium executable you name, and no other: the program itself, beside Chromium's own files (`/usr/lib/chromium/chromium`, not the `/usr/bin/chromium` script). One that isn't an installation leaves the host without a browser, and its page says why.
- **Download.** The connector downloads Chrome for Testing's headless shell, the build Google publishes for automation (about 110 MB, 240 MB unpacked), into its own folder (`browser/` in its state directory), and checks once a day for a newer Stable to replace it with. Sessions switch to a new one once it is in place; the one it replaced stays for a day, while commands that started with it may still run it. It fetches the current version from `googlechromelabs.github.io` and the build from `storage.googleapis.com`, which a host behind a firewall must reach (behind a proxy, run the connector with `NODE_USE_ENV_PROXY=1` and `HTTPS_PROXY`). A failed download is tried again ten minutes later. The connector downloads it for Linux on x86-64 only: on ARM, install your distribution's `chromium` and find it, and on macOS, Google Chrome. The headless shell, like any Chromium, needs the system libraries it links (`libnss3`, `libgbm1`, `libasound2` and others), which desktop distributions have and minimal servers may not (`sudo apt install chromium` pulls them in).

Only you see the executable's path and what went wrong; the host's admins and its workspaces see how it stands. With **No Chromium** or **Download failed**, **Chat** starts a session in your [private workspace](workspaces.md#your-private-workspace) on the host, on the host itself where it can, whose agent installs one for you (see [Programs the host lacks](extensions.md#session-tools)); **Find it** picks it up within a minute. The tunnel's **No cloudflared** offers the same.
- **Off.** Sessions on the host get no browser.

The connector applies a change, an install or a finished download within a minute, without a restart, and open sessions get the tool at their next message. Only that browser's own installation directory is given to sandboxed commands, read-only (at `/opt/pikibun/chromium`), and only where they don't already see it under `/usr`. It runs with `python3` from `/usr`, as the sandbox's helper does, and the system's fonts. A session that runs on the host itself (an unsandboxed host's, or a [session on the host](#sessions-on-the-host)) drives the host's Chromium as its commands run, there, as its user, only for you and members you granted host commands; it runs with the `python3` on the session's `PATH`, keeps Chromium's own sandbox around the pages, and has a profile of its own in the session's data. On Ubuntu 23.10 and later, AppArmor lets only a Chromium with a profile of its own (the distribution's, Google Chrome) start that sandbox: a downloaded headless shell fails there, and the call says why. Windows hosts, and for now the experimental macOS and Windows sandboxes, are never offered the tool.

The same Chromium serves scripts and test runners that start a browser themselves: sandboxed commands find its path in `CHROME_BIN` and in `PUPPETEER_EXECUTABLE_PATH`, which Puppeteer reads by itself. The agent is told to point Playwright, Selenium or Karma at it and launch it with `--no-sandbox` rather than download another, such as with `playwright install`. Chrome's own sandbox can't start inside the session's, which is the boundary.

### Tunnels for sessions

The agent's [tunnel tool](extensions.md#the-tunnel-pikitunnel) puts a session's web server online through a Cloudflare quick tunnel. The server runs in the session's sandbox, or on the host for a session that runs there (Linux and macOS), on a port nothing else on the host listens on; `cloudflared` runs in the connector, on the host, as the connector's OS user, since it must reach Cloudflare's edge on port 7844 (UDP or TCP), which no session's proxy tunnels (see [the design](design/egress.md#tunnels-stay-out-of-the-sandbox)). Its owner chooses where it comes from on the host's page, under **Extensions** → `piki:tunnel`, which shows how it stands as the browser's does (**Ready**, **No cloudflared**, **Downloading**, **Download failed**, **Off**):

- **Find it** (the default). `PIKIBUN_CLOUDFLARED`, the path of a cloudflared executable set in the connector's environment, which is that one or none; else `cloudflared` on the connector's `PATH`, in `/usr/local/bin` or `/usr/bin` (Cloudflare's packages, `sudo apt install cloudflared` from its repository), or Homebrew's; else one the connector downloaded before.
- **This path.** The cloudflared executable you name, and no other.
- **Download.** The connector downloads Cloudflare's latest release for the host (`cloudflared-linux-amd64` or `-arm64`, about 40 MB) from `github.com/cloudflare/cloudflared` into its own folder (`cloudflared/` in its state directory), checks it against the SHA-256 its release notes list, and checks once a day for a newer one. A host behind a firewall must reach `api.github.com` and `github.com` for it. A failed download is tried again ten minutes later.
- **Off.** Sessions on the host put nothing online, whatever their workspace chose. A tunnel online when you turn it off stays until it stops.

Each tunnel is one `cloudflared tunnel --url http://127.0.0.1:<port>` process, with an empty configuration (so neither `~/.cloudflared` nor `/etc/cloudflared` applies), a home of its own in the connector's state, and nothing of the connector's environment but its `PATH` and certificate settings. The port is the connector's, on the host's loopback: it forwards each connection to the Unix socket the session's service listens on, taken by a hard link into a directory of the connector's own so that nothing the session puts in its place is followed, and so to the declared port in the sandbox and nothing else. The host needs to reach `api.trycloudflare.com` on 443 and Cloudflare's edge on 7844; cloudflared's errors go to the connector's log, and a session's agent is told only that it got no address. A connector that stopped without ending its cloudflareds ends them as it starts again.

Each start is decided like a host command, by you or a member you granted host commands: it publishes from your machine's network. The server keeps running for the host's **Service lifetime** at most (see [Host configuration](#host-configuration)).

For [desktops](extensions.md#desktops-for-apps-without-a-web-page) (apps with no web page, shown in the browser), install TigerVNC's `Xvnc` and noVNC on the host: `sudo apt install tigervnc-standalone-server novnc` on Debian, Ubuntu and WSL2, `sudo dnf install tigervnc-server-minimal novnc` on Fedora, `tigervnc` and `novnc` on Arch. Sessions find them in the host's `/usr`; nothing is downloaded, and nothing else of the host is given to them. Fonts the desktop's apps draw with come from `/usr/share/fonts` too.

A session whose workspace has the browser on, on a host that has no Chromium for it, says so as it starts: a warning above its chat box, for whoever can write in it, and a row in the panel's **Extensions** section. Its agent is told too, so it says so rather than trying. Viewers of a session only learn why (no Chromium, downloading, download failed, turned off, a sandbox or host that runs none), never the host's paths or errors.

## Network access

A sandbox's only way out is its session's **egress proxy**, which the connector runs on the host. Commands find it through `HTTPS_PROXY` (`http://127.0.0.1:41080` in the Linux sandbox; in the [experimental macOS and Windows sandboxes](#experimental-sandboxes-on-macos-and-windows), the session's own loopback port and credentials); file tools, commits and every other sandboxed step have no network at all.

- **Git reads of the workspace's repositories always work.** Git in the sandbox sends `https://` remotes, and SSH remotes of github.com, gitlab.com and bitbucket.org, to the proxy, so `git clone https://github.com/acme/app` or `git fetch` work as usual. For each request the proxy asks Pikibun, which checks the session and the **session owner's own access** to the repository; the sandbox never holds a credential. On a host with a [repository cache](#repository-cache-preview), clones borrow the host's copy, so only what it lacks is fetched.
- **In a session that clones on demand, pushes of the session's own branch work too:** `git push origin HEAD:$PIKIBUN_SESSION_BRANCH` (the branch, such as `pikibun/add-dark-mode-1a2b3c4d5e6f`, is in `$PIKIBUN_SESSION_BRANCH`). They are pushed with the workspace's [push identity](pushes.md#push-access). A push of any other branch is rejected, as a Git host rejects one, and goes through `git_push` instead (see [Commits, pushes and pull requests](pushes.md)). Pinned sessions push only with `git_push`.
- **Where Git's data goes.** So that clones, fetches and pushes don't all go through the server, the host's proxy fetches from the Git host itself when Pikibun gives it a credential for that repository; otherwise Pikibun relays the request with a credential that never leaves the server:

  | Request | Any host | The session owner's own host |
  |---|---|---|
  | Read a public repository, or download its Git LFS files | Direct, without a credential | Direct, without a credential |
  | Read a private repository, or download its LFS files | Direct, with a token that can only read that repository, where a GitHub App serves it (the workspace's under **Push access**, or the server's for github.com); relayed otherwise | Direct, with that token or else the owner's own account (also on the server's own runner) |
  | Push the session branch | Relayed: a push token can't be limited to one branch | Direct, with the workspace's push identity, except the owner's GitHub sign-in account and the host's Git credentials, which stay relayed |

  Pikibun checks the session's authority for each grant, as for a relayed request, and a host reuses a read grant for a minute at most. A host that can't reach the Git host itself falls back to the relay. The server's operator chooses with `GIT_DIRECT` (see [Configuration](self-hosting.md#configuration)): `own-hosts` gives tokens only to session owners' own hosts, and `off` relays everything.
- **In a session that clones on demand, `gh` and other GitHub API clients read the workspace's github.com repositories**, whatever the workspace's network access: `gh run view --log-failed`, `gh pr view`, `gh api repos/acme/app/actions/runs`. The sandbox holds no GitHub credential: `GH_TOKEN` and `GITHUB_TOKEN` hold a placeholder, and the session's proxy answers HTTPS to `api.github.com` itself and adds the credential there. That is a token of a GitHub App (the workspace's under **Push access**, or the server's on github.com), which needs to be installed on the repositories. It can only read the workspace's github.com repositories that the session owner can read, and only what `gh` reads: code, issues, pull requests, Actions runs and logs, checks, statuses, deployments, discussions and Pages. It is never the owner's own sign-in token. Pikibun checks the session for each token, as for Git, and the proxy reuses one for a minute at most. `glab` on gitlab.com and `az devops` on dev.azure.com work the same way, with `GITLAB_TOKEN` and `AZURE_DEVOPS_EXT_PAT`, but only on the session owner's own hosts and hosts they [trust with their account](#sharing-a-host): there the proxy adds the owner's own access token for that forge, which can't be limited to the workspace's repositories.
  - **Only reads.** The proxy refuses every other method and GraphQL mutations; comments, issues, merges and pushes go through `github_comment`, `github_issue`, `github_merge` and `git_push`. The token couldn't make them anyway. The one exception is a call of a [command-line tool extension](extensions.md#pikibuns-built-in-extensions-gh-glab-and-az) (`piki:gh`, …) on the session owner's own host or a host they trust with their account, sent by its owner or a member they granted host commands, where both the sender's and the session owner's [tool groups](workspaces.md#tool-groups) have `git_push`, `github_comment`, `github_issue` and `github_merge`: while it runs, its requests go with the owner's own sign-in, so they can write.
  - **Other repositories** are read without a credential, and only where the workspace's network access allows `api.github.com`; in a call that may write, in a message the session owner sent, they go with the owner's sign-in where the owner turned their [GitHub reach](github.md#repositories-outside-the-workspace) on. So is a request that carries a token of its own instead of the placeholder. In a call that may write, requests that name no repository in their path (GraphQL, `user/repos`, `search/...`, `repositories/{id}/...`) go with the owner's sign-in whatever their reach, so they read whatever the owner's account can ([why](github.md#repositories-outside-the-workspace)).
  - **Downloads** that GitHub redirects to its storage (Actions logs and artifacts, release assets, archives) are fetched by the proxy, without the credential.
  - **How the proxy can see these requests:** the connector makes a certificate authority in memory when it starts, and adds it to each session's certificates. It can vouch only for `api.github.com`, `gitlab.com` and `dev.azure.com`, by a name constraint that OpenSSL, Go, Node.js and Python check; HTTPS to every other host stays a tunnel the proxy never looks inside. In the [experimental macOS and Windows sandboxes](#experimental-sandboxes-on-macos-and-windows), Go programs such as `gh` check certificates only against the system's own store, so they can't verify it there yet; curl, Node.js and Python can.

  The server's operator chooses with `SANDBOX_GITHUB_API`: `own-hosts` gives these tokens only to session owners' own hosts, and `off` gives none, so sessions reach `api.github.com` (and `gitlab.com`, `dev.azure.com`) only as the network access allows, without a credential. Pinned sessions get none.
- **Everything else follows the workspace's network access**, under **Settings → Workspaces →** the workspace **→ Agents → Network access** (owners and admins):

  | Access | HTTPS reaches |
  |---|---|
  | **Open** (how a workspace starts) | Any public host |
  | **Allowlist** | The listed domains (`*.example.com` for subdomains), and, with **Allow package registries**, npm, PyPI, crates.io, Go modules, RubyGems, Maven, NuGet and Packagist |
  | **Off** | Nothing besides the workspace's repositories |

  A shared workspace made before **Open** became the start (server releases up to the one that added migration `0084_open_defaults`) stays **Off** until an owner or admin changes it.

  Other repositories on an allowed host are fetched without credentials, only to read. The proxy reads public repositories on GitHub, GitLab, Bitbucket and Codeberg itself, so a session can clone one to inspect its code even on a host whose DNS answers with a local proxy's fake-IP addresses; elsewhere Git fetches them through a tunnel. Only HTTPS on port 443 is tunnelled, the proxy never looks inside it, and addresses in the host's own networks (loopback, private, link-local, such as cloud metadata services) are never reachable. Running sessions pick up a change within a minute.

  **Behind a fake-IP proxy.** Where the host's DNS answers with a local proxy's fake-IP addresses (198.18.0.0/15: Clash, mihomo, sing-box, Surge or a TUN mode), sessions reach the hosts the policy names exactly (allowlist entries without `*.`, and the package registries) as usual. Other hosts, Git LFS objects the host downloads itself, and the remote MCP servers the host keeps, need the host owner's trust in that proxy: **Settings → Hosts →** the host **→ Configuration → Fake-IP proxy**. The proxy resolves names again on its side, where Pikibun can't check them, so a name that really points at the host's own network would be reached through it. Until it is on, such a tunnel is refused with a message that says so, and Git LFS objects go through the Pikibun server instead.

  Commands verify these hosts against the certificates the **host** trusts (its system store, or Node.js's bundled one where it has none, plus the connector's `NODE_EXTRA_CA_CERTS`): the connector copies them into the session when it opens, and the sandbox sees them read-only at `/etc/ssl/certs/ca-certificates.crt`, which `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO`, `REQUESTS_CA_BUNDLE` and `NODE_EXTRA_CA_CERTS` name. Nothing else of the host's `/etc` is visible. A certificate added on the host reaches a session the next time it opens.

- **Web search and page reading** come from the workspace's extensions (see [the design](design/host-extensions.md)): Pi extensions that run on the host, outside the sandbox, so this network access doesn't confine them. Pikibun's own `web_fetch` and `web_search` tools are retired; a host whose connector still carries them gets neither, and the server's `WEB_SEARCH` setting is no longer read.

`curl -s "$PIKIBUN_EGRESS_STATUS"` in a session shows its current access, the workspace's repositories, the APIs its proxy answers itself and its recent decisions, with `(direct …)` on the Git requests the host made itself and each GitHub API request with the credential it was made with. A session on a connector that predates the proxy keeps having no network; update the connector to use it.

## Experimental sandboxes on macOS and Windows

macOS and native Windows can run sessions in their own operating system's sandbox instead of bubblewrap. Both are **experimental and not yet verified on real machines**: report what breaks. The design and what still has to be checked are in [docs/design/windows-sandbox.md](design/windows-sandbox.md).

```sh
npx pikibun@latest connect --experimental-sandbox
```

In the Mac app, choose **macOS sandbox** when you add a host under **Settings → This Mac → Local hosts**, or on a host's page there while it is stopped. In the Windows app, choose **Windows sandbox** when you add a host; **WSL2** there runs the host in a WSL distribution with the Linux sandbox instead, and one computer can have hosts of both kinds.

- **macOS** (Seatbelt, macOS 15 or later, with the developer tools: `xcode-select --install`): every step runs under `sandbox-exec` with a profile that denies everything by default. A session sees its own files, the system's read-only runtime, the developer tools and Homebrew, and nothing of your home folder or other sessions. Its only network is its egress proxy, on a loopback port that wants the session's credentials, so tests that start a local server can't reach it, and Go and Swift programs can't verify HTTPS (they check certificates only through a macOS service that would fetch on the host's own network, outside the proxy; curl, Git, Node and Python work). macOS has no hard memory or process limits for a group of processes, so, as on a Linux host without `--resources`, commands run only in sessions of the host's owner and of members they [grant host commands](#host-commands-for-other-members), for messages of theirs.
- **Windows** (Windows 11 24H2 or later with the October 2026 update, which the connector checks by running one container, [Git for Windows](https://git-scm.com/download/win), and Microsoft's [MXC SDK](https://github.com/microsoft/mxc), which the connector tells you how to install: `npm install --prefix <state dir>\mxc @microsoft/mxc-sdk@1.0.1`): every step runs in an OS process container that may write only the session's files and reach only its egress proxy, inside a job object that limits its memory, processes and CPU (`--memory-limit`, `--process-limit`, `--cpu-limit`). Each step runs on the connector's own Node.js. Commands run in [busybox-w32](https://frippery.org/busybox/)'s shell, because Git for Windows' bash can't start in the container: save `busybox64.exe` as `%LOCALAPPDATA%\Programs\busybox\busybox.exe`, or name it in `PIKIBUN_SANDBOX_SHELL`. Pikibun refuses to run where MXC would fall back to its AppContainer modes, which change the permissions of your folders. Git LFS doesn't work here yet: Git runs LFS filters through Git for Windows' `sh`, which can't start in the container, so clones check out LFS pointer files.

Both keep a [repository cache](#repository-cache-preview) where the host's configuration asks for one. Neither lends the GPU yet.

## Running without the sandbox

On macOS, native Windows, or Linux without bubblewrap, you can opt out of isolation. This needs only Git (on macOS, `xcode-select --install` or `brew install git`; on Windows, [Git for Windows](https://git-scm.com/download/win), whose bash runs the commands):

```sh
npx pikibun@latest connect --unsafe-no-sandbox
```

The connector prints the risks and asks you to type `unsandboxed` before it starts:

- Commands and commits run directly as your user, as soon as the agent calls them, with access to your files, credentials (`~/.ssh`, cloud and Git configuration, Pi's auth) and network, and no CPU, memory or disk limits.
- File tools are confined to each session's folder by path checks only, except `read`, which takes an absolute or `~` path to a file of yours in a message that may run commands (see [Sessions on the host](#sessions-on-the-host)).
- Commands use this machine's network directly: the workspace's [network access](#network-access) doesn't apply.
- Only your own sessions, and those of members you grant host commands, run commands on it; everyone else's are refused.

Pikibun labels such a host **Unsandboxed** to everyone who can see it.

### Sessions that ran in a sandbox before

A host remembers, for each session, whether it last ran in a sandbox. If you start the host without one (the same state directory with `--unsafe-no-sandbox`, or another of this computer's hosts taking over your private sessions), it doesn't open the sessions that last ran sandboxed: opening one says "This session last ran in the sandbox, and this host now runs without one". Start the host with its sandbox again to carry on there, or allow it:

```sh
npx pikibun@latest connect --unsafe-no-sandbox --sessions-leave-sandbox
```

Those sessions then run directly on the machine, like every other session of an unsandboxed host, and stay that way. `pikibun serve` takes the same option. The desktop app asks in the dialog that confirms running unsandboxed: confirming it allows these sessions too. Sessions made before the connector kept this record are opened as before. Update the connector (`npx pikibun@latest connect`) to get it.

### The owner's own environment

A session that runs on its host, directly or on an unsandboxed one, and whose owner is the host's owner runs its commands with the environment the connector started with, as a terminal of yours would: your `HOME`, so `~/.ssh/config`, `~/.config` (the `gh` and `glab` sign-ins, cloud CLIs) and tool caches are yours; `SSH_AUTH_SOCK`, so `ssh` and Git over SSH use your ssh agent (the macOS keychain, 1Password, `ssh-agent`); your global and system Git configuration (`url.insteadOf`, credential helpers such as `osxkeychain`, signing); and your `LANG`, `TMPDIR` and `DISPLAY`. Your personal environment values (**Settings → Profile**) are set on top, and commits keep your Pikibun Git identity. Commands still run without a terminal: nothing can prompt for a passphrase, so keys need the agent or no passphrase.

The desktop app starts **This Computer**'s host through your login shell, and its runtime passes that shell only a fixed set of variables plus those Pikibun names, so the host has what your shell profile sets, not everything the desktop session has. It passes `SSH_AUTH_SOCK` and, where neither sets one, takes the desktop session's own: launchd's on macOS, the systemd user session's on Linux (the desktop keyring). A socket that isn't an absolute path is dropped, wherever it came from, and `SSH_AGENT_PID` with it. Any other variable that only the desktop session sets, such as one set with `launchctl setenv`, needs `export` in your shell profile, or a host started from a terminal (`npx pikibun connect`), which keeps the terminal's whole environment.

That is every on-host session in your [private workspace](workspaces.md#your-private-workspace), and also your own on-host sessions in a shared workspace. There, only you and members you [granted host commands](#host-commands-for-other-members) run commands, and they could already run anything as your user on that machine. Use **Where it runs → Sandbox** for a session that others' messages shouldn't reach your agent and sign-ins from.

Left out are:

- Pikibun's own variables (`PIKIBUN_*`, `RUNNER_*`).
- The variables that tie Git to one repository (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_CONFIG_COUNT` and the rest of `git rev-parse --local-env-vars`), as when the connector was started from a Git hook.
- Where the connector runs in a Pikibun server's own process (`pikibun serve`, and the desktop app's own server), every variable that server reads: its secrets (`SESSION_SECRET`, `VAULT_KEY`, OAuth client secrets), `DATABASE_URL`, and its storage credentials `S3_*` and `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_REGION`. Give the AWS CLI a profile (`AWS_PROFILE`, `~/.aws`) instead in such sessions. A connector started on its own (`npx pikibun connect`) keeps your `AWS_*`.

Pikibun's own Git steps in the session (making its worktree) still use the session's own configuration. A member's session, on your host or anyone else's, keeps the session's own `HOME` and Git configuration and gets none of this. The **identity** tool reports the `HOME` commands run with. Update the connector (`npx pikibun@latest connect`) to get it. On a Linux or macOS host its sessions drive the host's Chromium with the [browser tool](extensions.md#the-browser-pikibrowser), with Chromium's own sandbox and a profile of the session's own, and put servers online with the [tunnel tool](extensions.md#the-tunnel-pikitunnel); on a Windows host they get neither.

## Repository cache (preview)

By default each session downloads its clones itself. With **Repository cache** set to **Shared** (one cache for every session on the host) or **Per owner** (a separate cache for each session owner) in the host's [configuration](#host-configuration), the connector keeps a full clone of each repository on the host and lets sessions' clones borrow from it. Only the host's owner changes it, and it applies when the connector next connects. (Connectors 0.9.0 and older take `--repo-cache` and `--repo-cache-scope owner` instead.)

- The host fills its copies itself, straight from GitHub (or the repository's Git host), with the credentials Git on the host would use: its credential helpers, such as `gh auth setup-git`. Without one for the Git host it reads anonymously, which only public repositories allow. Nothing is downloaded through Pikibun for the cache, so it is as fast as the host's own network.
- A session borrows from a copy only once Pikibun confirms, with the session owner's own account, that they can read the repository, again every 10 minutes and each time the session is reopened. The host downloads only the branches and tags that account lists, and only after that. A session's copies are there from its first command on, empty until a clone fills them.
- `git clone` of a workspace repository asks for the host's copy and borrows its objects (`--reference-if-able`) instead of downloading and storing them again; only what the copy lacks comes through Pikibun. The first clone of a repository waits while the host downloads it, however long that takes, and says so; the download goes on if the command stops, so a clone stopped by the command time limit can just be run again. A copy filled before is brought up to date first, but a clone waits at most 10 seconds for that, then borrows it as it is. If the host can't fill a copy at all (no credential that can read the repository, say, or a listing of it that fails the same way every time), the clone says why and goes ahead without it. A copy that isn't available just now (Pikibun can't confirm access, or the host's download keeps breaking off) is asked for again, and then the clone stops, to be run again, rather than downloading the repository without it. Clones with `--reference`, `--shared` or `--dissociate` are left alone.
- Fetches into the cache that break off are tried again; what a broken-off fetch left behind is removed.
- Git LFS files (for repositories with Git LFS on) are kept too: once one session on the host downloaded a file, other sessions get it from the host instead of downloading it again. Each session still asks GitHub (or the repository's Git host), with its owner's own account, whether the repository has that file before it gets it from the host, so the cache gives no one a file they couldn't download themselves. In the **Per owner** scope, only that owner's sessions share them.
- Inside the sandbox the cache is read-only. The Linux sandbox mounts each copy the session may borrow; the macOS and Windows sandboxes let each step that runs Git in a clone read those copies where they are on the host, and nothing else of the cache.
- [Sessions on the host](#sessions-on-the-host) borrow it too: their commands find a `git` of the session's own first on `PATH`, which hands `git clone` of a workspace repository to the connector to get the host's copy ready (the same wait, confirmation and messages as above), then clones with `--reference-if-able` and the copy's path. Everything else, and clones of other repositories, run the host's Git as they are. Their clones fetch what the copy lacks with the host's own Git and credentials, as before. Their Git LFS files are shared through the host too: such a clone takes the files the host already has from it (git-lfs links them rather than copying them, so they take no space twice), and once the clone is done the connector keeps the files it downloaded, so the next session's clone doesn't download them again. That needs only `git-lfs` on the host, not the repository's Git LFS switch, which is for sandboxed sessions. Files a clone downloads later (a pull, another branch) stay its own. Such a session runs as the connector's user, who owns the cache, so it could change the cache as it could anything else of the connector's. On Windows, that `git` runs in Git for Windows' bash.
- If the Node.js the connector runs with is replaced while it runs (a Homebrew upgrade, say), a session's `git` takes the `node` on `PATH` to ask for the host's copy, and clones without the cache if there is none.
- On Windows the cache's folder is kept private by your user profile's permissions; on Linux and macOS it must be a directory only the connector's user can open.
- `npx pikibun@latest cache list` shows each cached repository, its size and how many sessions keep objects in it, and the Git LFS files kept. `npx pikibun@latest cache prune --older-than 30` forgets sessions idle for longer than that many days and collects what nothing reaches any more; a clone in such a session loses the objects it borrowed. It also deletes Git LFS files no session used for that long. Both take `--state-dir`.
- The same two commands cover the host's build caches: `list` adds each one's size, workspace, and whether it is the shared copy or whose, and `prune` deletes those nothing wrote to for that long, never following a link a session left in one. Give `--build-caches PATH` where the connector was started with it. While build caches are on, the connector itself deletes files every 10 minutes once they pass 90% of their size limit (or of their filesystem, with `--build-caches` and `--resources`), down to 80%. The room is shared equally between workspaces, and within a workspace between its copies (the shared one and each owner's), with what one leaves unused going to the others: only a copy holding more than its share loses files, its least recently written first, so one workspace or person filling a cache never empties another's. A file dated in the future counts from when it was really changed. What can't be measured goes before anything else: a directory nested more than 64 levels deep, then a copy of more than a million entries, which is emptied.

## The host's endpoint

Hosts, apps and browsers reach each other by key, over [iroh](https://www.iroh.computer). When a host starts it opens its **endpoint** in that network, and stops if it can't.

- **What it opens.** A UDP socket on a port the system picks, and an outbound connection to a **relay**. Two peers talk directly where their networks allow, and through the relay otherwise; the relay sees who talks to whom and never what, since everything is encrypted between the two endpoints. Nothing needs to be opened in a firewall. The relays are the ones its workspaces name, which their owners and admins choose ([a workspace's relays](relays.md#a-workspaces-relays)), `relay.pikibun.com` unless they chose others ([Relays](relays.md#relaypikibuncom)), and iroh's public ones (`*.relay.n0.iroh.link`) where they named none or it doesn't answer. A host keeps the one that answers first as its home, and its address names it. A relay is an `https://` address, or `http://` for one that has no certificate, which then shows the network between who talks to whom, as the relay itself sees. Nothing where the host runs chooses its relays: `--relay` and `PIKIBUN_MESH_RELAYS` are ignored, and said to be, but for `none`, for no relay where no workspace names any, so that only peers that can reach one of the host's own addresses find it. A host's address is given to a peer whole (its key, its relay and its own addresses): iroh's lookup service isn't used. A host with a public address can serve a relay of its own beside it, for its workspaces' devices, and use it first: [Relays](relays.md).
- **Who it answers.** Anyone who has its address, for a ping. Anyone on its private networks, with its key, name and address, on port 47474 ([above](#finding-a-host-on-your-network-and-its-token)), unless started with `--no-discovery`. Its person's and its workspaces' logs, only to the devices those logs name. A session, only what the workspace's log lets the asking person do, decided at each request.
- **What uses it.** Hosts sync logs through it, apps ask it for sessions and follow them, and hosts ask each other to make a call with a token one of them keeps.

`pikibun mesh status` shows a host's device key, whose device it is and, while the host runs, its address. `pikibun mesh ping ADDRESS`, on another computer, reaches the host by that address and says for each answer whether it came directly, and over which network (this computer, the LAN, Tailscale, ZeroTier or the internet) at which address, or through which relay. iroh starts on the relay and moves to a direct path where the two networks allow one, usually within a few seconds, so the later answers show which it settled on. `pikibun mesh discover` names the network each host was found on too.

In the app, **Settings → Hosts** says the same of each host it is connected to: its row starts with the network and the connection method (`LAN · Direct, 3 ms`, `Internet · Relay through relay.pikibun.com (Pikibun's, public), 84 ms`, `Internet · Relay through euc1-1.relay.n0.iroh.link (iroh's, public), 40 ms`), and the host's page has a **Network** and a **Connection** row, with the address or the relay, which it marks as public (Pikibun's or iroh's) or private. Where a host is reached through one of iroh's public relays, a note under the list says so and points to **Relays**. The hosts found under **On this network** say which network each answered on. How the network is told is in [the design](design/mesh-nearby.md#which-network-a-host-is-reached-on-and-how).

## Options of `pikibun connect`

| Option | Effect |
|---|---|
| `--state-dir PATH` | The host's state (default `~/.local/share/pikibun/connector`) |
| `--pi-agent-dir PATH` | Pi's configuration and auth directory (default: Pi's own) |
| `--model PROVIDER/MODEL` | Offer this model (repeatable) instead of `enabledModels` |
| `--serve-relay URL` | Serve iroh's relay beside this host at that address, and use it first unless its workspaces name only others ([Relays](relays.md)), with `--relay-contact EMAIL` for a Let's Encrypt certificate or `--relay-cert` and `--relay-key` for one of your own, `--relay-access members` (the default) or `everyone`, and `--iroh-relay PATH` |
| `--no-discovery` | Don't answer the devices on this computer's networks that [look for hosts](#finding-a-host-on-your-network-and-its-token) |
| `--bind ADDRESS` | The address and port its endpoint listens on (default: any address, on a port the system picks) |
| `--resources PATH` | Operator-provisioned resource limits that let commands run in every session |
| `--no-extension-models` | Never load an extension's model providers into the host, whatever its settings say |
| `--unsafe-no-sandbox` | Run agent work directly on this machine, without isolation; asks for confirmation |
| `--sessions-leave-sandbox` | With `--unsafe-no-sandbox`, also open [sessions that last ran in a sandbox](#sessions-that-ran-in-a-sandbox-before), which then run directly on this machine |
| `--help` | Show all options |

`--server`, `--pairing-id` and `--force` are refused: a host pairs with nothing. `--git-credentials`, `--repo-cache`, `--repo-cache-scope` and `--build-caches` are named as gone: the host's [configuration](#host-configuration) and [tokens](#tokens-for-git-hosts) are its own.

The desktop apps' **Local hosts** (under **Settings → This Mac**, This Computer elsewhere) run the same host, one process each; see [the apps](apps.md). [`packages/cli/README.md`](../packages/cli/README.md) is the command's own guide.

## Logs

A host writes to its terminal (standard error) what went wrong on it, which nobody else is told: a session that couldn't open or reopen (`Session … couldn't open: …`, with the error's stack), an operation that failed unexpectedly (`Session …: view failed: …`), and a call through another host it couldn't complete. The same failure is written at most once a minute. An app only learns that the host refused or failed, so look here first when a session can't be read while other sessions on the same host work.
