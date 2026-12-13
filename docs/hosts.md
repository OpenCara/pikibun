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

- **Its token.** Such a host takes a **token**, five groups of five letters and digits that `pikibun mesh token` makes and shows on it. Treat it as a password. The host makes none until you ask, and one works for 15 minutes and enrols one device: once used or too old, run `pikibun mesh token` again for another. `--new` replaces it, `--keep` makes one that doesn't expire and enrols as many devices as it is given to (a standing token, your choice), and `--off` turns tokens off.
- **Connecting an app.** In the app, **Look for hosts** lists the hosts that answer: on its first screen, and under **Settings → Hosts → On this network**. Name a host there too, by its address or its Tailscale name (`my-pc`, or `my-pc.tail1234.ts.net`): a phone finds a host over Tailscale only so, and a desktop app also asks `tailscale status` for its peers. Choose one and give its token. An app that is nobody's device yet becomes one of that host's person's devices. An app that is already yours adds the host to your devices, if the host has no other device and shares no workspace with anyone, as a computer just started with `pikibun connect` doesn't; the host then drops the identity it made for itself, and its token. For that case a code works too, and leaves nothing behind: show one under **Settings → Profile → Devices** and run `pikibun mesh join CODE` on the host.
- **From anywhere.** While the host runs, `pikibun mesh token` also shows a code that does what the token does, through the host's relay too, once and for as long as the token works: paste it where the app asks for a code, or give it to `pikibun mesh join` on another host.
- **On the command line**, `pikibun mesh discover` lists the hosts that answer on this computer's networks, with `--at ADDRESS` (repeatable) for one to ask directly.

The app never sends the token itself: it asks the host to prove that it knows it first, so a device that answers in a host's name learns nothing it can use.

## Models

A host offers the models matched by `enabledModels` in Pi's `settings.json` (the same patterns Pi uses for model cycling, such as `"anthropic/*"`), or every authenticated Pi model when that list is unset; `--model PROVIDER/MODEL` (repeatable) overrides both. A host offers at most 200 models. Each model starts at the reasoning level Pi gives it. A model Pi labels shows the label after its name, as Pi's `/model` does, such as `Qwen3.8 (preset)` beside `Qwen3.8 (hf cache)` and `Qwen3.8 0.6B (draft for qwen3.8)` for llama.cpp's copies of one model. If Pi's `models.json` is invalid (a typo such as `"contextWindow": "32000"`), the host starts without that file's models and prints `Pi's models.json error:` with the reason, as Pi does.

You can turn a model off without touching Pi: under **Settings → Hosts →** the host **→ Models**, or `pikibun mesh model PROVIDER/MODEL off` on the host. A model that is off is offered to nobody, and no session starts on it; a message already running on it runs to its end. The setting stays with the host until you turn the model on again.

A host can also offer the models a Pi extension provides (a proxy, a subscription bridge, a provider Pi doesn't ship): install the extension on the host, sign in to the provider with Pi there if it needs that, and name it in the host's `modelExtensions` setting ([below](#host-configuration)). The extension's code then runs in the host's own process, as your OS user and outside any sandbox, which is why only the host's person decides it. `pikibun connect --no-extension-models` refuses it on the machine.

Sessions on a host also follow Pi's `compaction` settings (`enabled`, `reserveTokens`, `keepRecentTokens`, and `compaction.modelOverrides` per exact `provider/modelId`), which decide when a long conversation is summarized. Pi's defaults apply where these are unset, with one exception: a reasoning model keeps a tenth of its context window, between 16K and 64K tokens, as `reserveTokens` instead of Pi's 16K. The host's own `compaction` setting replaces each count it sets; its fields in Settings → Hosts take a plain number or one with a K or M suffix (`64K`, `0.1M`). Compaction starts in the background, a `backgroundTokens` margin (a pi-durable setting) before the conversation comes within `reserveTokens` of the context window, and the next message waits for a summary once it is within the reserve. Pikibun reads that margin from pi-durable's `DEFAULT_COMPACTION_POLICY` (32K tokens as of pi-durable 1.8), and a session's Context panel shows where its model starts.

## Your own model keys

You can also give your hosts a key of your own for a model provider: an API key, or the token of a Claude Pro or Max subscription that `claude setup-token` prints. In the app, **Settings → Profile → Accounts → Models → Add key**; on a host:

```sh
pikibun mesh model-key openai --name Work < key.txt          # or --key-file key.txt
pikibun mesh model-key openrouter --model 'anthropic/*' --model 'openai/gpt-5*' < key.txt
pikibun mesh model-keys                                      # what your hosts keep, without the keys
pikibun mesh model-key ID --remove
```

- The key's models then show in the model menu of every session you start on that host, in every workspace you have a role in, beside the host's own, named with the key's name (`GPT-5 (Work)`). You need no Pi sign-in on the host for them.
- The providers are the ones a key alone reaches: Anthropic, OpenAI, Google (Gemini API), OpenRouter, xAI, Groq, Mistral, DeepSeek, Cerebras, Fireworks, Together, Hugging Face, Moonshot AI, Z.ai, MiniMax, NVIDIA, Vercel AI Gateway and OpenCode. `--model` (or **Models** in the app) limits a key to some of a provider's models, by ID or a beginning and `*`. A key serves at most 100 models, so a provider with more, such as OpenRouter, needs one.
- A host keeps the key in a file only its user reads, sealed like its other secrets, and passes it to [the hosts you trust with your tokens](#tokens-for-git-hosts), which forget it when you stop trusting them or forget it on any of them. Your devices keep none, and no log holds it. A session gets the key for each request it makes, below what Pikibun records, and the host checks again each time that the session may use it.
- Sign-ins that renew themselves (ChatGPT, GitHub Copilot, Gemini CLI) stay Pi's sign-ins on each host: sign Pi in there.

To let a workspace's other members use a key, lend it: the app's **Lend** beside the key, or `pikibun mesh model-key lend WORKSPACE KEY` (`--withdraw` takes it back). Once an owner or admin of the workspace accepts it, which lending does itself where you are one, its models show to the workspace's members on your hosts that keep the key and are [shared with the workspace](#sharing-a-host), and every request they make on them is paid with your key. The key stays on your hosts; nobody sees it. A subscription is never lent: subscriptions are for their own person, and their terms usually forbid sharing them.

## Sharing a host

A host runs your sessions in every workspace you have a role in, and nobody else's. To let a workspace's members start their own sessions on it, offer it to the workspace: **Settings → Hosts →** the host **→ Sharing**, or `pikibun mesh share WORKSPACE` on the host. It takes their sessions once an owner or admin of the workspace accepted the offer, which sharing does itself where you are one. `pikibun mesh unshare WORKSPACE`, or the same switch, withdraws it; the sessions members started stay.

This is how a team shares one model subscription or set of API keys. Sign Pi in once on one machine and share that machine, and everyone in the workspace can pick its models when they start a session. The provider's credentials stay on that machine, and teammates never see or copy them. Check that your provider's terms allow sharing your plan this way.

- Sessions on a shared host belong to the members who start them. Your tokens for Git hosts serve only your own sessions there, unless you lend one to the workspace (`pikibun mesh lend WORKSPACE github.com`, `--read-only` to clone only): the token stays on your host, which uses it for the other members' sessions too, to clone and to push their sessions' own branches.
- As the host's operator, you can see the prompts and repository files of every session that runs on it.
- A removal reaches a host when it next hears of it. `pikibun mesh allowed` lists what the host allowed in between.

## Tokens for Git hosts

In the app, **Settings → Profile → Accounts → Connected accounts → GitHub → Sign in with GitHub** shows a code to enter on GitHub; one of your hosts asks GitHub for it and keeps the token GitHub grants. On a host, or to use a token you made:

```sh
gh auth token | npx pikibun@latest mesh credential github.com
```

A host the Pikibun app started may run from a folder of its own, `~/.local/share/pikibun/hosts/<id>`, rather than the command line's `~/.local/share/pikibun/connector` (the first one on a computer shares the command line's; a host's page under **Local hosts** shows its **State directory**). Give such a host the token with `--state-dir ~/.local/share/pikibun/hosts/<id>`. If you keep the token in the command line's folder while the app's hosts are elsewhere, the command says so and names their folders. Run `gh auth token` in a shell of your own: in a Pikibun session, `GH_TOKEN` holds a stand-in, not your token.

A host keeps your tokens in files only your user reads, and adds them to a session's requests itself: they are in no log, and the sandbox never sees them. `pikibun mesh credentials` lists them without their secrets, `credential ID --remove` forgets one, and the app's **Settings → Profile → Accounts → Connected accounts** does the same from any of your devices, with the hosts that keep each one. A token you add in the app goes to one host: the first you trust, or else the first that is up.

**A session uses only the tokens its own host keeps.** Your other hosts don't lend theirs to it, so a token kept on your laptop doesn't reach a session on your server. Trust the hosts that should share your tokens: **Settings → Profile → Accounts → Hosts that keep your tokens**, **Settings → Hosts →** the host **→ Access → Your tokens → Trust with my tokens**, or `pikibun mesh trust [HOST]` (`pikibun mesh trusted` lists them). Hosts you trust pass your tokens and [model keys](#your-own-model-keys) to each other, so that one kept by one is kept by all, those you add later too; trust starts off for every host. A host you stop trusting forgets the ones another host gave it. Whoever controls a host can read the tokens it keeps, so trust only hosts you control, or give a host just the one token it needs with `pikibun mesh credential HOST` on it. [How, and what it doesn't protect against](design/mesh-credentials.md).

Or use the credentials Git on the host already has: turn on **Git credentials** in the host's [configuration](#host-configuration) (**Settings → Hosts →** the host **→ Use for my pushes**, or `pikibun mesh host gitCredentials true`). Where the host keeps no token of yours for a Git host, your own sessions there then clone, push, open pull requests and issues, comment and merge with what its credential helpers give (after `gh auth setup-git`, say, or from Git Credential Manager, which a WSL2 host can share with Windows). The host asks Git without prompting, at most once a minute for each repository, and keeps nothing of it on disk; other members' sessions never get it.

Your tokens serve your own sessions on the hosts of yours that keep them. For your session on another member's host, say so: `pikibun mesh serve HOST`, or **Trust with your account** on that host under **Settings → Hosts → Shared with you**. That host then asks one of yours when your session clones, pushes or asks a forge, and yours does it; the tokens stay where they are. It also acts for you on the workspace's other hosts: an agent working on your message there lists, reads, messages and starts your sessions on them, with your permissions. Agents on your own hosts do that without asking.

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

Skills of your own, for every session of yours in every workspace, go in your library instead: `pikibun mesh library add FOLDER` (with `--plugin` for a folder of several), `pikibun mesh library` and `pikibun mesh library remove NAME`, or Settings → Profile → Your skills in the app. Your hosts pass it between them; other members' sessions never get it ([how](design/mesh-skills.md#a-persons-own-library)).

## Moving a session, and backups

A session's owner moves it to another host, or backs it up, from the app (**Details** in the session's panel). A session is made again from another's files on a Linux host with the sandbox. Backups are kept by a host of the session's owner: `pikibun mesh backups` lists the ones this host keeps, and `pikibun mesh storage` says where it saves them, which is its own state unless you name a folder or an S3 bucket ([how](design/mesh-moves.md)). Wherever it saves one, the host seals it first with a backup key of its own, so a folder or a bucket holds nothing it can read. In a folder or a bucket it keeps the list of what it saved beside them, sealed too, and a backup of you holds its key, so another of your hosts restored from that backup brings them in with `pikibun mesh backups bring` ([how](backups.md#backups-restores-and-exports)); those it kept in its own state are lost with it.

## The host's secrets and its disk

A host keeps its device key, the tokens you give it, its sign-ins to MCP servers, document sources and an account service, the S3 key of its backups' storage, its backup key, the backup keys of your other hosts it was restored with, and your recovery code in its state directory, as files only its user may read: mode `0600` on Linux and macOS, and on Windows an ACL that grants its Windows user, SYSTEM and Administrators alone, whatever the folder grants (on a FAT or exFAT drive, which keeps no ACLs, they are as readable as the folder). Its sessions, their conversations and their files are there too, as readable as the state directory: keep it in your user's profile on Windows, not in a folder such as `C:\pikibun` that every user of the computer reads.

- **Encrypt the disk.** `pikibun connect`, and the app's host in its log, say when they can tell the host's disk isn't encrypted: FileVault on a Mac, BitLocker on Windows and for the drive that holds a WSL distribution, LUKS or ZFS encryption on Linux. Whoever takes or images an unencrypted disk reads everything above.
- **Seal the secrets with the keychain.** `pikibun mesh keychain on`, while the host is stopped, seals those secrets, and the workspaces' databases the host keeps (their memory and schedules), with a key the operating system keeps: the macOS keychain, Windows' data protection for your Windows user (from WSL too), or a running Secret Service (GNOME Keyring or KWallet) through `secret-tool`. The host then starts only where that keychain gives the key to the user it runs as, such as a Linux host started at boot before anyone unlocked the keyring. `pikibun mesh keychain` says whether they are sealed and whether the disk is encrypted, and `pikibun mesh keychain off` opens them again. Sessions themselves aren't sealed: the disk's encryption is what protects them. ([How](design/mesh-e2ee.md#where-it-isnt-worst-first).)

## Exports

An export is one JSON file you keep and read without Pikibun ([how](design/mesh-exports.md)):

- **A session's**: its conversation, side asks included, with what looks like a secret hidden, and its record, its activity, its messages with other sessions and its schedules. Anyone who reads the session exports it, from the app (**Details → Export**) or with `pikibun mesh export WORKSPACE FILE --session ID`, adding `--host DEVICE` where a member's host keeps it. Its host makes it, so the host must be up. A file holds at most 24 MiB: a longer conversation leaves its earliest entries out, and the file says how many.
- **A workspace's**: its members, roles and devices, its settings, what its members offer it and the answers, the history of its log, and the sessions each of its members' hosts lists. Any member exports it, from the app (**Settings → Workspaces →** the workspace **→ Data export**) or with `pikibun mesh export WORKSPACE FILE`. A host that is off is named in it with no sessions.

`pikibun mesh import FILE` founds a new workspace from a workspace's export, with you as its first owner: its settings and the extensions its owners answered come with it, and it lists the members, who join by a code each. An extension that isn't Pikibun's own, or one a new workspace offers itself, comes turned off, since anyone can change the file: the command lists each, and `pikibun mesh accept WORKSPACE NAME` turns on one you trust. Their hosts, credentials and other offers, and the sessions, stay with the workspace they belong to. The command line writes an export readable by you alone; the app downloads it in a browser, and elsewhere saves it in its data folder and opens the share sheet where there is one.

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
| `builtinExtensions`, `requiredExtensions`, `extensionFiles`, `modelExtensions` | Pi's own extensions, the ones every session on the host runs, the files of the host shared with an extension, and the extensions whose model providers the host loads. A [shared file](extensions.md) goes to your own sessions alone, or, where its entry names workspaces (`workspaces`, their IDs), to every sandboxed session of those, members' included; a connector from before that gives each to every sandboxed session on the host |
| `compaction` | Token counts that replace Pi's, for all models or one |

Sessions pick up a change within a minute. [What a host keeps, and who changes it](design/mesh-host-settings.md).

Some of them can be set once for all your hosts, under **Settings → Profile → Your hosts' defaults**: the command time limit, the service lifetime, the preview size, prompt cache warming and the built-in tools. Every host of yours follows those, except a setting changed on the host itself, which it keeps until you choose **Follow profile** in its configuration (or `pikibun mesh host NAME null`). `pikibun mesh host` says which of its settings come from your profile ([how](design/mesh-preferences.md#host-defaults-in-the-profile)).

## Where a session runs: what each supports

A session runs in the host's sandbox (bubblewrap on Linux; Seatbelt on macOS and an MXC process container on Windows, both [experimental](#experimental-sandboxes-on-macos-and-windows)) or [on the host](#sessions-on-the-host) itself. A session on an [unsandboxed host](#running-without-the-sandbox) is like one on the host. "Commands" are what the program tools (`git`, `node`, `python`, `rust`, `make`, `gh`, …) run; there is no shell tool.

| | Linux sandbox | macOS sandbox | Windows sandbox | On the host |
|---|---|---|---|---|
| Confinement | Read-only system, only the session's files writable | Deny-by-default profile, nothing of your home folder | A container writing only the session's files | None: the connector's OS user, with your files and credentials |
| Resource limits | cgroups, with `--resources` | None (macOS has none for a group of processes) | A job object (memory, processes, CPU) | None |
| Who runs commands | Everyone with `--resources`; otherwise the host's owner and members they grant host commands | The host's owner and members they grant host commands | Everyone | The host's owner, or members whose grant includes **Sessions on the host** |
| Commands run in | bash | bash | busybox-w32 | bash (Git for Windows' on Windows) |
| The workspace's [network access](#network-access) | Enforced | Enforced | Enforced | Not enforced: the host's own network |
| Workspace repositories | Read and pushed (session branch, `git_push`) without a credential in the session | Same | Same | Through the session's proxy, with a token a host keeps (session branch), in members' sessions and in the owner's with [the setting](#forge-access-on-the-host); otherwise the host's own Git and credentials. `git_push` pushes with a [token the host keeps](#tokens-for-git-hosts) either way: in another member's session, the session's own branch only |
| [Repository cache](#repository-cache-preview) | Git LFS files only, today | Same | Nothing, today | Nothing, today |
| Git LFS | Yes, with `git-lfs` in `/usr` | Yes, with `git-lfs` in `/usr/bin`, `/usr/local/bin` or `/opt/homebrew/bin` | Not yet (Git runs LFS filters through Git for Windows' `sh`, which can't start in the container) | The host's Git |
| `gh`, `glab`, `az` reading with a token the host keeps | Yes | curl, Node.js and Python yes; Go programs such as `gh` can't verify the proxy's certificate | Same as macOS | Where the session goes through [its proxy](#forge-access-on-the-host) (on macOS, as in its sandbox); otherwise with your own sign-ins, in your own sessions |
| [Browser](#a-browser-for-sessions) and [tunnel](#tunnels-for-sessions) tools | Yes | No | No | On Linux and macOS hosts |
| GPU | Render nodes and NVIDIA's devices, or `/dev/dxg` on WSL2 | No | No | The machine's own, with its windows and display |
| `python` tool | Yes | Yes | No | Yes |
| Installed extensions | Confined to the session's sandbox | Confined by Seatbelt | Unconfined, as host commands | Unconfined, as host commands |
| sudo, asking you in Pikibun | No | No | No | Linux and macOS, your own sessions that nobody else works in |
| Your own `HOME`, ssh agent and Git configuration | No | No | No | Your own sessions |
| [Backups and moves](backups.md) of a session with clones | Yes | Yes, but no session is made here from a backup or a move: that takes a Linux host with the sandbox | Same as macOS | No: refused once there's a clone; restored copies start in the sandbox |
| [Packing](backups.md) | Yes, without `--resources` | No | No | No |

## Sessions on the host

A sandboxed host can also run some sessions directly on the machine, for work the sandbox doesn't allow: an app or game that opens windows or uses the GPU and the machine's drivers as installed, or tools and SDKs the sandbox can't see. A session the host's owner starts on it runs there by default, in every workspace: **Where it runs** starts at **On this host**, and **Sandbox** is the other choice, for work on code or pages they don't trust. Their [personal sessions](design/mesh-personal-sessions.md), which are in no workspace, always run there, with no choice to make. To let another member do the same, turn on **Sessions on the host** in the host's [configuration](#host-configuration) (owner only; it asks first) and include **Sessions on the host** in their [host command grant](#host-commands-for-other-members): the host then takes such a session from them. A member's new session on your host still starts in the **Sandbox**. The app offers **Where it runs** only on your own hosts today, since a host reports that it takes such sessions to its own person's devices alone. Each session keeps the choice it started with; restored and moved copies start in the sandbox.

Such a session runs like one on an [unsandboxed host](#running-without-the-sandbox): commands run as the connector's OS user, in the session's own folder, with the host owner's files, credentials and network, and with no resource limits; the workspace's network access doesn't apply. In the host owner's own sessions they start with the [owner's own environment](#the-owners-own-environment): your `HOME`, ssh agent and Git configuration, as in a terminal. A member's session starts with the connector's `PATH`, the session's own `HOME` and no display. Set `DISPLAY` to open windows where the connector has none (for example `DISPLAY=:0` under WSLg). The host's command time limit still applies. Clones use the host's own Git: push the session's branch with `git` itself, and other branches, tags and pull requests with `git_push`, which pushes with a [token the host keeps](#tokens-for-git-hosts), as in the sandbox (a member's session pushes its own branch only, with a token lent to the workspace). Clones reach the workspace's repositories with the host's credentials, or through the session's proxy in a member's session or where the owner [turned that on](#forge-access-on-the-host). In addition:

- Only the host's owner starts one, or a member whose grant in the session's workspace includes **Sessions on the host**; other members always get the sandbox. The session owner is still whoever started it.
- Its commands run like [host commands](host-commands.md): only in sessions of the host's owner, or of a member they granted host commands, for messages of theirs; anyone else's are refused.
- Turning **Sessions on the host** off stops the next command of every such session of a member (within half a minute) before it runs; nothing else of theirs changes, and the owner's own carry on. So does a member's grant ending or no longer including sessions on the host, for their sessions.
- Pushes with the [host's Git credentials](#tokens-for-git-hosts) stay the owner's alone. A member's clone session reaches the workspace's repositories through its proxy ([below](#forge-access-on-the-host)), with a token the host's owner lent the workspace or one that a host of the member's own keeps; other remotes use Git on the host, with whatever credential helpers its `HOME` has.
- The app doesn't mark such a session yet: what a host lists of a session doesn't say where it runs, so the session panel's **Runs on the host** row isn't shown. Its **Host** section does show **Repository access** ([below](#forge-access-on-the-host)), which only a clone session on the host has. The session's agent is told, and its `identity` tool says so.
- **`read` takes host paths.** The file tools still take worktree paths, but `read` also takes an absolute or `~` path (`~` is the `HOME` the session's commands get) and reads that file of the host, as a command would. It does so only where the session's commands may run: in a message of the host's owner or of a member they granted host commands, never in a **Read only** message or a side question. Everyone else gets the worktree alone, and so does the session panel's **Files** tab. The other file tools (`ls`, `grep`, `find`, `write`, `edit`, …) stay in the worktree; reach other host files with a command tool. A path a file tool refuses says why, and on the host, what reaches it instead.
- **Publishing runs.** Commands that act on a package registry as an account (`npm publish`, `npm token`, `uv publish`, `cargo publish`, `dotnet nuget push`, …), which the program tools refuse in the sandbox, run here, as on an unsandboxed host, for the same people as other commands: in the host owner's own sessions with their registry sign-ins (`~/.npmrc` and the like), in a member's with whatever their session's `HOME` holds. Nothing can prompt, so give a one-time code in the message for the agent to pass (`npm publish --otp <code>`), or sign in with a token that publishes without one. See [the rationale](design/security-rationale.md#account-commands-on-the-host).
- **sudo asks you.** In your own sessions on the host that nobody else works in (your [personal sessions](design/mesh-personal-sessions.md), and those of a workspace whose only member is you), on Linux and macOS, the agent runs commands as root with `sudo -A`. sudo then asks for your password in Pikibun, in a box of its own above the chat box, showing the command it is for. The session is **Needs you** meanwhile, and you get a notification. Type it and **Send to sudo**, or **Decline**. It goes to that one sudo and nowhere else: not into the chat, the transcript or the agent's context, and nothing keeps it. Each use asks again, as far as sudo's own caching allows. A prompt left five minutes is declined, and the wait doesn't count against the command's time limit. Elsewhere you can only decline, and others only see that sudo waits. See [the design](design/sudo-prompts.md) for what this does and doesn't protect.

### Forge access on the host

A clone session on the host can reach the workspace's repositories through a proxy of its own, which adds a token the session never holds, as a sandboxed session does, rather than with whatever is signed in on the machine. Members' sessions on someone else's host always do; the host owner's own do once they turn on **Pikibun account on the host** in its [configuration](#host-configuration) (`pikibun mesh host ownerForgeAccess true`). The setting keeps the name it had with a Pikibun server: no Pikibun account is behind it now. The token is the one that serves the session ([whose, and from which host](#network-access)): the host owner's own in their sessions; in a member's, one the host's owner lent the workspace, or one that a host of the member's own, or of another lender, keeps and uses for them. Then:

- **`git`** reaches the workspace's repositories through a proxy of the session's own on the host's loopback, which reads them and pushes the session's branch with that token, as in the sandbox. Only those repositories' URLs (`https://`, `git@host:` and `ssh://git@host/`) are rewritten to it, in the session's commands' environment; every other remote goes to its Git host with the host's own credential helpers, as before. Other branches and tags are refused at the proxy: push them with `git_push`.
- **`gh`, `glab` and `az`** go through the same proxy, with a placeholder token it swaps for one the host keeps for the session, and write only in the calls that may, as in the sandbox. If the proxy can't be set up, they refuse rather than run with the host's sign-in. On macOS, `gh` (a Go program) doesn't take the proxy's certificate there either.
- **Every other command** gets the proxy too (`HTTPS_PROXY`, the same placeholder tokens, and the host's own certificates plus the proxy's in `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS` and the like, keeping any bundle the host's environment named), so scripts and package managers that call the forges' APIs go with the same token as well. Other hosts, and other ports, pass through it untouched, on the host's own network. A host whose environment already names a proxy (`HTTPS_PROXY` or `ALL_PROXY`) keeps its own for these commands, and only Git and the CLI tools go through the session's.
- **`identity`** says which the session uses (`forgeAccess`: `owner` for the proxy, `host` for the host's own credentials), and the session panel's **Host** section shows it as **Repository access** (**Pikibun account** for the proxy, **Host's credentials** otherwise).
- **GitHub Packages and ghcr.io** keep the host's own sign-ins (`~/.npmrc`, `docker login`): the proxy adds a token only to `api.github.com`, `gitlab.com` and `dev.azure.com`, and to Git.
- Nothing is confined: the workspace's network access still doesn't apply.
- With the setting off, the host owner's own sessions keep the host's credentials, as before; `git_push` still pushes with a [token the host keeps](#tokens-for-git-hosts).

See [the design](design/host-forge-access.md), written when a Pikibun server held the accounts, and [A person's credentials, on their hosts](design/mesh-credentials.md) for whose token a host uses now.

## The sandbox

With bubblewrap, every session runs in its own sandbox: no direct network (see [Network access](#network-access)), read-only system directories, and only the session's own worktree writable. Commands in it stop after the host's [command time limit](#host-configuration), an hour unless its owner sets another or lifts it. Git there runs without hooks, stored credentials or SSH: the session's proxy and `git_push` add a token outside the sandbox (see [Commits, pushes and pull requests](pushes.md)), and the GitHub tools (`github_read`, `github_comment`, `github_issue`, `github_merge`) are calls a host makes.

Commands (`git`, `node`, `python`) also need resource limits. A connector started with `--resources PATH` (an operator-provisioned cgroup v2 configuration: CPU, memory, process and disk limits, described in [`apps/runner/src/resources.ts`](../apps/runner/src/resources.ts)) runs them in every session. Without it, commands run without limits only in sessions of the host's owner and of members they [granted host commands](#host-commands-for-other-members), for messages of theirs, since that grant already lets them run any command on the host itself (see [What a session may do](approvals.md#the-rules)). They still run in the sandbox, as the session's owner, and once the grant ends, the next command is refused. In every other member's session on that host, commands are refused.

### A browser for sessions

The agent's [browser tool](extensions.md#the-browser-pikibrowser) runs a headless Chromium in the session's sandbox, or on the host for a session that runs there: the host's, since sessions download nothing. Its owner chooses where it comes from on the host's page, under **Extensions** → `piki:browser`, which also shows how it stands (**Ready**, **No Chromium**, **Downloading**, **Download failed**, **Off**), the executable sessions run and, when there is one, what went wrong:

- **Find it** (the default). The connector looks on the host: `PIKIBUN_BROWSER`, the path of a Chromium executable (Chromium, Google Chrome, Microsoft Edge, or Chrome for Testing's `chrome-headless-shell`) set in the connector's environment, which is that one or none; else a system install, such as Debian's and Fedora's `chromium` packages (`sudo apt install chromium`; Ubuntu's is a snap, which can't run in another sandbox), or Google Chrome or Microsoft Edge in `/opt`; else the newest one Playwright or Puppeteer downloaded for the connector's user (`npx playwright install chromium-headless-shell`, `npx @puppeteer/browsers install chrome-headless-shell@stable`); else one the connector downloaded before. On macOS, Google Chrome, Chromium, Chrome for Testing, Microsoft Edge or Brave in `/Applications` or `~/Applications`, else one Playwright or Puppeteer downloaded.
- **This path.** The Chromium executable you name, and no other: the program itself, beside Chromium's own files (`/usr/lib/chromium/chromium`, not the `/usr/bin/chromium` script). One that isn't an installation leaves the host without a browser, and its page says why.
- **Download.** The connector downloads Chrome for Testing's headless shell, the build Google publishes for automation (about 110 MB, 240 MB unpacked), into its own folder (`browser/` in its state directory), and checks once a day for a newer Stable to replace it with. Sessions switch to a new one once it is in place; the one it replaced stays for a day, while commands that started with it may still run it. It fetches the current version from `googlechromelabs.github.io` and the build from `storage.googleapis.com`, which a host behind a firewall must reach (behind a proxy, run the connector with `NODE_USE_ENV_PROXY=1` and `HTTPS_PROXY`). A failed download is tried again ten minutes later. The connector downloads it for Linux on x86-64 only: on ARM, install your distribution's `chromium` and find it, and on macOS, Google Chrome. The headless shell, like any Chromium, needs the system libraries it links (`libnss3`, `libgbm1`, `libasound2` and others), which desktop distributions have and minimal servers may not (`sudo apt install chromium` pulls them in).

Only you see this, from your own devices: a host reports its browser status to nobody else, and a session on it tells its readers only why it has no browser (see the end of [Tunnels for sessions](#tunnels-for-sessions)). With **No Chromium** or **Download failed**, **Chat** starts a [personal session](design/mesh-personal-sessions.md) on the host, which runs on the host itself, whose agent installs one for you (see [Programs the host lacks](extensions.md#session-tools)); **Find it** picks it up within a minute. The tunnel's **No cloudflared** offers the same.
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

For [desktops](extensions.md#desktops-for-apps-without-a-web-page) (apps with no web page, shown in the browser), install TigerVNC's `Xvnc` and noVNC on the host: `sudo apt install tigervnc-standalone-server novnc` on Debian, Ubuntu and WSL2, `sudo dnf install tigervnc-server-minimal novnc` on Fedora, `tigervnc` and `novnc` on Arch. TigerVNC must be 1.9 or later, whose `Xvnc` listens on a Unix socket, which these distributions' current releases all are. Sessions find them in the host's `/usr`; nothing is downloaded, and nothing else of the host is given to them. Fonts the desktop's apps draw with come from `/usr/share/fonts` too.

A session whose workspace has the browser on, on a host that has no Chromium for it, says so as it starts: a warning above its chat box, for whoever can write in it, and a row in the panel's **Extensions** section. Its agent is told too, so it says so rather than trying. Viewers of a session only learn why (no Chromium, downloading, download failed, turned off, a sandbox or host that runs none), never the host's paths or errors.

## Network access

A sandbox's only way out is its session's **egress proxy**, which the connector runs on the host. Commands find it through `HTTPS_PROXY` (`http://127.0.0.1:41080` in the Linux sandbox; in the [experimental macOS and Windows sandboxes](#experimental-sandboxes-on-macos-and-windows), the session's own loopback port and credentials); file tools, commits and every other sandboxed step have no network at all.

- **Git reads of the workspace's repositories are always allowed.** Git in the sandbox sends `https://` remotes, and SSH remotes of github.com, gitlab.com and bitbucket.org, to the proxy, so `git clone https://github.com/acme/app` or `git fetch` work as usual. For each request the proxy asks its own host, which answers from its copy of the workspace's log and the tokens it keeps (below); the sandbox never holds a credential.
- **In a session that clones on demand, pushes of the session's own branch work too**, where a token that writes serves the session: `git push origin HEAD:$PIKIBUN_SESSION_BRANCH` (the branch, such as `pikibun/add-dark-mode-1a2b3c4d5e6f`, is in `$PIKIBUN_SESSION_BRANCH`). A push of any other branch is rejected, as a Git host rejects one, and goes through `git_push` instead (see [Commits, pushes and pull requests](pushes.md)). Pinned sessions push only with `git_push`.
- **Whose token, and which host talks to the Git host.** No Pikibun server holds an account or relays Git. The session's host decides for each request, from the workspace's repositories in its copy of the log and the [tokens it keeps](#tokens-for-git-hosts), and where it has a token it talks to the Git host itself:

  | The session | What its host does |
  |---|---|
  | Is its own person's | Uses the token it keeps for that Git host; with **Git credentials** on, and no such token, what Git's credential helpers on the host give |
  | Is another member's | Uses a token its person lent the workspace (`pikibun mesh lend WORKSPACE github.com`), once an owner or admin accepts that: to read, and to push unless it was lent `--read-only` |
  | Has no such token on this host | Asks other hosts whether they would serve it: the session owner's own, where the owner let their tokens serve this host (`pikibun mesh serve HOST`), then those of each member who lent the workspace a token for that Git host, sixteen at most. The first that says yes carries the request: it adds its token and talks to the Git host, and the two hosts pass Git's data between them. A push is carried to the session's own branch only |
  | Is served by no host that is up | Reads from the Git host without a credential, which a repository anyone may read allows; a private one fails as its Git host says. A push is refused, saying that no host that is up keeps a credential the session may use |

  Git LFS files, of a repository whose Git LFS the workspace turned on, go the same way. A host that has a token and can't reach the Git host itself asks those other hosts too. The proxy reuses its host's answer for a read for a minute at most, so a token that was forgotten, or is no longer lent, serves nothing after that; a host remembers which other host carries requests for five minutes, or until its logs change. Nothing here moves a token: it stays in a file on the host it was given to, and on the hosts its person [trusts](#tokens-for-git-hosts), and while those are off it serves nobody.
- **In a session that clones on demand, `gh` and other GitHub API clients read the workspace's github.com repositories**, whatever the workspace's network access: `gh run view --log-failed`, `gh pr view`, `gh api repos/acme/app/actions/runs`. The sandbox holds no GitHub credential: `GH_TOKEN` and `GITHUB_TOKEN` hold a placeholder, and the session's proxy answers HTTPS to `api.github.com` itself and adds the credential there. That is the token of the first two rows above: the host's person's own for their sessions, one they lent the workspace for another member's. It is a token someone gave the host, not one made for the session, so it may be able to do more than read these repositories: what holds a session's commands is the proxy. A request that names a repository in its path (`repos/acme/app/...`) gets the token only for a repository of the workspace that the token serves. One that names none (a GraphQL query, `user/repos`, `search/...`) gets it too, and so reads whatever the token reads: keep a token limited to the workspace's repositories where that matters. The proxy asks its host for each token, and reuses one for a minute at most. Where the host keeps no token for the session, its commands reach `api.github.com` only as the network access allows, without a credential: another host carries Git and the GitHub tools for a session, not these requests. `glab` on gitlab.com and `az devops` on dev.azure.com work the same way, with `GITLAB_TOKEN` and `AZURE_DEVOPS_EXT_PAT`. There the token goes with every API request to gitlab.com, and with those for the organization of the workspace's repositories on dev.azure.com: the proxy can't limit either to the workspace's repositories.
  - **Only reads.** The proxy refuses every other method and GraphQL mutations; comments, issues, merges and pushes go through `github_comment`, `github_issue`, `github_merge` and `git_push`. The one exception is a call of a [command-line tool extension](extensions.md#pikibuns-built-in-extensions-gh-glab-and-az) (`piki:gh`, …), in a session and a message of the host's owner or of members they granted host commands, where both the sender's and the session owner's [tool groups](workspaces.md#tool-groups) have `git_push`, `github_comment`, `github_issue` and `github_merge`: while it runs, its requests may write, with a token that writes (the host owner's own in their sessions, one lent to the workspace to write in a member's).
  - **Other repositories** are read without a credential, and only where the workspace's network access allows `api.github.com`. A request that carries a token of its own instead of the placeholder goes with that token, under the same condition. [Your GitHub reach](github.md#repositories-outside-the-workspace) is for the GitHub tools, and changes nothing here.
  - **Downloads** that GitHub redirects to its storage (Actions logs and artifacts, release assets, archives) are fetched by the proxy, without the credential.
  - **How the proxy can see these requests:** the connector makes a certificate authority in memory when it starts, and adds it to each session's certificates. It can vouch only for `api.github.com`, `gitlab.com` and `dev.azure.com`, by a name constraint that OpenSSL, Go, Node.js and Python check; HTTPS to every other host stays a tunnel the proxy never looks inside. In the [experimental macOS and Windows sandboxes](#experimental-sandboxes-on-macos-and-windows), Go programs such as `gh` check certificates only against the system's own store, so they can't verify it there yet; curl, Node.js and Python can.

- **Everything else follows the workspace's network access**, a setting of the workspace's log, which every member's host keeps a copy of and gives its own sessions. Owners and admins change it under **Settings → Workspaces →** the workspace **→ Agents → Network access**, or with `pikibun mesh network WORKSPACE open`, `off` or `allowlist DOMAIN...` on a host (`--no-registries` leaves the package registries out):

  | Access | HTTPS reaches |
  |---|---|
  | **Open** (how a workspace starts) | Any public host |
  | **Allowlist** | The listed domains (`*.example.com` for subdomains), and, with **Allow package registries**, npm, PyPI, crates.io, Go modules, RubyGems, Maven, NuGet and Packagist |
  | **Off** | Nothing besides the workspace's repositories |

  A host that can't read the setting gives its sessions nothing besides the workspace's repositories, and one that no longer keeps the workspace gives them nothing at all.

  Other repositories on an allowed host are fetched without credentials, only to read. The proxy reads public repositories on GitHub, GitLab, Bitbucket and Codeberg itself, so a session can clone one to inspect its code even on a host whose DNS answers with a local proxy's fake-IP addresses; elsewhere Git fetches them through a tunnel. Only HTTPS on port 443 is tunnelled, the proxy never looks inside it, and addresses in the host's own networks (loopback, private, link-local, such as cloud metadata services) are never reachable. Running sessions pick up a change within a minute of their host hearing of it.

  **Behind a fake-IP proxy.** Where the host's DNS answers with a local proxy's fake-IP addresses (198.18.0.0/15: Clash, mihomo, sing-box, Surge or a TUN mode), sessions reach the hosts the policy names exactly (allowlist entries without `*.`, and the package registries) as usual. Other hosts, Git LFS objects the host downloads itself, and the remote MCP servers the host keeps, need the host owner's trust in that proxy: **Settings → Hosts →** the host **→ Configuration → Fake-IP proxy**. The proxy resolves names again on its side, where the host can't check them, so a name that really points at the host's own network would be reached through it. Until it is on, such a tunnel is refused with a message that says so, and the host downloads no Git LFS object from such an address: it comes through another host that serves the session, where one is up.

  Commands verify these hosts against the certificates the **host** trusts (its system store, or Node.js's bundled one where it has none, plus the connector's `NODE_EXTRA_CA_CERTS`): the connector copies them into the session when it opens, and the sandbox sees them read-only at `/etc/ssl/certs/ca-certificates.crt`, which `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO`, `REQUESTS_CA_BUNDLE` and `NODE_EXTRA_CA_CERTS` name. Nothing else of the host's `/etc` is visible. A certificate added on the host reaches a session the next time it opens.

- **Web search and page reading** come from the workspace's extensions (see [the design](design/host-extensions.md)): Pi extensions that run on the host, outside the sandbox, so this network access doesn't confine them. Pikibun's own `web_fetch` and `web_search` tools are retired.

`curl -s "$PIKIBUN_EGRESS_STATUS"` in a session shows its current access, the workspace's repositories, the APIs its proxy answers itself and its recent decisions, with `(direct …)` on the Git requests the host made itself and each GitHub API request with the credential it was made with.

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

The app labels such a host **Unsandboxed** on your own devices. A host reports how it runs to nobody else today, so other members' apps don't show that label.

### Sessions that ran in a sandbox before

A host remembers, for each session, whether it last ran in a sandbox. If you start the host without one (the same state directory with `--unsafe-no-sandbox`), it doesn't open the sessions that last ran sandboxed: opening one says "This session last ran in the sandbox, and this host now runs without one". Start the host with its sandbox again to carry on there, or allow it:

```sh
npx pikibun@latest connect --unsafe-no-sandbox --sessions-leave-sandbox
```

Those sessions then run directly on the machine, like every other session of an unsandboxed host, and stay that way. `pikibun serve`, which took the same option, is gone with [the Pikibun server it ran](local.md). The desktop app asks in the dialog that confirms running unsandboxed: confirming it allows these sessions too. Sessions made before the connector kept this record are opened as before. Update the connector (`npx pikibun@latest connect`) to get it.

### The owner's own environment

A session that runs on its host, directly or on an unsandboxed one, and whose owner is the host's owner runs its commands with the environment the connector started with, as a terminal of yours would: your `HOME`, so `~/.ssh/config`, `~/.config` (the `gh` and `glab` sign-ins, cloud CLIs) and tool caches are yours; `SSH_AUTH_SOCK`, so `ssh` and Git over SSH use your ssh agent (the macOS keychain, 1Password, `ssh-agent`); your global and system Git configuration (`url.insteadOf`, credential helpers such as `osxkeychain`, signing); and your `LANG`, `TMPDIR` and `DISPLAY`. Environment values of your own for your sessions, which a Pikibun server kept under **Settings → Profile**, aren't built without one yet: set them in the environment the connector starts with. Commits keep the Git name and email your sessions commit with. Commands still run without a terminal: nothing can prompt for a passphrase, so keys need the agent or no passphrase.

The desktop app starts **This Computer**'s host through your login shell, and its runtime passes that shell only a fixed set of variables plus those Pikibun names, so the host has what your shell profile sets, not everything the desktop session has. It passes `SSH_AUTH_SOCK` and, where neither sets one, takes the desktop session's own: launchd's on macOS, the systemd user session's on Linux (the desktop keyring). A socket that isn't an absolute path is dropped, wherever it came from, and `SSH_AGENT_PID` with it. Any other variable that only the desktop session sets, such as one set with `launchctl setenv`, needs `export` in your shell profile, or a host started from a terminal (`npx pikibun connect`), which keeps the terminal's whole environment.

That is your [personal sessions](design/mesh-personal-sessions.md), which always run on the host, and also your own on-host sessions in a workspace. There, only you and members you [granted host commands](#host-commands-for-other-members) run commands, and they could already run anything as your user on that machine. Use **Where it runs → Sandbox** for a session where others' messages shouldn't reach your agent and sign-ins.

Left out are:

- Pikibun's own variables (`PIKIBUN_*`, `RUNNER_*`).
- The variables that tie Git to one repository (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_CONFIG_COUNT` and the rest of `git rev-parse --local-env-vars`), as when the connector was started from a Git hook.

Pikibun's own Git steps in the session (making its worktree) still use the session's own configuration. A member's session, on your host or anyone else's, keeps the session's own `HOME` and Git configuration and gets none of this. The **identity** tool reports the `HOME` commands run with. Update the connector (`npx pikibun@latest connect`) to get it. On a Linux or macOS host its sessions drive the host's Chromium with the [browser tool](extensions.md#the-browser-pikibrowser), with Chromium's own sandbox and a profile of the session's own, and put servers online with the [tunnel tool](extensions.md#the-tunnel-pikitunnel); on a Windows host they get neither.

## Repository cache (preview)

By default each session downloads its clones itself. With **Repository cache** set to **Shared** (one cache for every session on the host) or **Per owner** (a separate cache for each session owner) in the host's [configuration](#host-configuration), the connector keeps a cache on the host (`repo-cache/` in its state directory) for sessions to take from. Only the host's owner changes it, and it applies when the host next starts.

**Today the cache keeps Git LFS files and no repository.** It was built to keep a full clone of each repository for sessions' clones to borrow from, and it names each such copy by the ID the repository has at its Git host. A Pikibun server looked that ID up; a workspace's log doesn't keep it, so no host has it. With the setting on, `git clone` of a workspace repository says `the host cannot fill its repository cache (Update the Pikibun server to cache this repository on the host); cloning without it`, and downloads the whole repository as it would with the setting off. The message is from before the mesh: there is no Pikibun server to update.

- Git LFS files (for repositories with Git LFS on) are kept: once one sandboxed session on the host downloads a file, other sessions get it from the host instead of downloading it again. Each session still asks GitHub (or the repository's Git host), with the [token that serves it](#network-access), whether the repository has that file before it gets it from the host, so the cache gives no one a file they couldn't download themselves. In the **Per owner** scope, only that owner's sessions share them.
- [Sessions on the host](#sessions-on-the-host) get nothing from it today: their clones share Git LFS files only along with a repository's copy, which the host doesn't have.
- On Windows the cache's folder is kept private by your user profile's permissions; on Linux and macOS it must be a directory only the connector's user can open.
- `npx pikibun@latest cache list` shows each cached repository, its size and how many sessions keep objects in it, and the Git LFS files kept. `npx pikibun@latest cache prune --older-than 30` forgets sessions idle for longer than that many days and collects what nothing reaches any more; a clone in such a session loses the objects it borrowed. It also deletes Git LFS files no session used for that long. Both take `--state-dir`. The repositories they list are copies a host made while a Pikibun server gave it their IDs.
- A host keeps no build caches now. The same two commands still cover the ones left in a host's state from when it did: `list` adds each one's size, workspace, and whether it is the shared copy or whose, and `prune` deletes those nothing wrote to for that long, never following a link a session left in one. Give `--build-caches PATH` where the connector was started with it.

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
