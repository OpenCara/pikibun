# Security rationale

> **From before the mesh.** This note describes Pikibun with a Pikibun server. [Pikibun as a mesh](mesh.md) replaces that server, and [what went with it](mesh.md#what-went-with-the-pikibun-server) says what of this is gone. What a host itself does, in its sandbox and with its sessions, is as described here unless a mesh note says otherwise.

The source code has no comments (see [Comments](../development.md#comments)), so the reasons behind security decisions are written here, beside the design notes that cover their own areas: the session proxy in [egress.md](egress.md), the Windows sandbox in [windows-sandbox.md](windows-sandbox.md), who may do what in [authority.md](authority.md), and workarounds for dependencies in [upstream-workarounds.md](upstream-workarounds.md). Change this file in the same pull request as the code it explains.

## Content Security Policy

`packages/shared/src/page-policy.ts` (`pageContentSecurityPolicy`) is the policy of the client's page, which `apps/server/src/static.ts` sends with it and the web build signs into itself as `web-policy.json`, which a browser that keeps a signed build serves the page with ([signed web builds](mesh-web-signed.md#the-service-worker)); `apps/server/src/index.ts` sets a stricter one (`script-src 'self'`) on everything else the server answers. `tests/static.test.ts` pins the page's.

- **`script-src 'self' 'wasm-unsafe-eval'`.** Scripts come only from this server's files: no inline script, no `blob:` module. Native Shell's web runtime compiles WebAssembly, which needs `'wasm-unsafe-eval'` (not `'unsafe-eval'`, so JavaScript `eval` stays off). Up to 0.5 it also built the app's `nsh` modules as `blob:` URLs and mapped them with an inline `<script type="importmap">` whose content changed on every load, so the page had to allow `blob:` and `'unsafe-inline'` scripts. Since 0.6 `nsh package` links the app's modules to their published files when every native import is by name (`"linked"` in the page's app JSON) and the page starts from files of its own (longbridge/nsh#2155), so neither is needed. An app that imports a native module whole would get the import map back: `scripts/nsh-web-fixes.mjs` (`checkStrictPage`) fails the build on that, or on any inline script in the page, and `pnpm test:client-web` fails on a policy violation in a browser.
- **No text as HTML all the same.** The client renders transcript text, tool output and Markdown through Native Shell's components, which put text in the page as text. `tests/transcript-html.test.ts` fails if anything the client ships, or the code the build adds to the runtime, uses an HTML sink (`innerHTML`, `insertAdjacentHTML`, `DOMParser`, `document.write` and the like) or runs text as code (`eval`, `new Function`, `javascript:` URLs).
- **`connect-src 'self' blob: data: https://relay.pikibun.com wss://relay.pikibun.com`**, and the relays the page's `mesh.json` names. Requests go only to this server, but for the page's mesh, which reaches its peers through `relay.pikibun.com`, the relay it uses where no `mesh.json` names others ([relays](mesh-relays.md#where-a-device-falls-back-to-irohs-relays)), or through the relays `mesh.json` names, which the server reads as it serves each page and adds as origins (`https://` and `wss://`, or `http://` and `ws://` for one without a certificate), at most eight, and only what the page itself would take as a relay's address, so a file that names something else adds nothing to the policy. A browser that keeps a signed build reads `mesh.json` by the same rules at each check of the site, and adds those origins to the signed policy's `connect-src`, which is all the site can change in it. The runtime reads its own blobs (a pasted image, a picked photo) with `fetch`. The relay sees which devices talk, never what: everything is encrypted between the two ends. A browser uses only relays its page allows, and leaves out a workspace's others rather than open its endpoint on a relay it can't reach.
- **`media-src 'self' blob:`.** A video or a sound the chat plays from a session's files is read from the session's host over the mesh and kept on the device as a `blob:` URL, which the player loads ([sessions](../sessions.md#images-videos-audio-and-3d-models-in-the-chat)). Before, media fell back to `default-src 'self'`, which refuses `blob:`. A blob is made by the app itself, from bytes it read with the reader's own rights, so it lets no other origin's media in.
- **`frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, `object-src 'none'`.** No framing, no `<base>` pointing elsewhere, no form posts or plugins to other origins.
- **`frame-src 'self' https://*.trycloudflare.com`.** The page frames its runtime's own documents and, in the session panel's **App** tab, a session's app through its [tunnel](tunnel.md), which only ever has a Cloudflare quick tunnel's address. Before, frames fell back to `default-src 'self'`. The frame is Native Shell's sandboxed `<iframe>`, which keeps the tunnel's own origin, so the app never reaches the client's origin, cookies or storage, and the page posts nothing to it. Why the tunnel's link works inside it is in [A session's app in its panel](session-apps.md) (decision 5). This is the one wildcard the policy has: `tests/static.test.ts` fails on any other.
- **`style-src 'self' 'unsafe-inline'`.** Kept as it was: NSH 0.6 says its packaged page also starts under `style-src 'self'`, but the app hasn't been checked under it in every browser, and styles run no code.

## Linux sandbox

`apps/runner/src/sandbox.ts` runs every step of a sandboxed session (file tools, Git, shell commands) in bubblewrap, as `python3 -I -c HELPER` (`apps/runner/src/sandbox-python/helper.py`): all untrusted file system access happens in the helper, after it has entered the namespaces. There is no fallback to the host's shell, Git or file system.

- **Namespaces and privileges.** `--unshare-all --unshare-user --disable-userns`: new user, mount, PID, IPC, UTS, cgroup and network namespaces, and no further user namespaces inside (which would let a command build its own mounts). `--cap-drop ALL`, `--new-session` (no `TIOCSTI` into the connector's terminal) and `--die-with-parent`.
- **What is mounted.** `/usr`, `/lib` and `/lib64` read-only; the session's home, worktree, its `.git` and its Git configuration by file descriptors the connector opened (`--bind-fd`, `--ro-bind-fd`), so a symlink or rename between checking a path and mounting it can't redirect the mount. The `.git` directory is writable only in the workspace's own Git steps, and the session's Git configuration (`.gitconfig`, made once by the connector and checked unchanged at every open) is always read-only, so no command can change how Git runs for the session's later steps. Finally `/`, `/proc` and `/dev` are remounted read-only.
- **Its own `/etc`.** None of the host's `/etc` is mounted. Programs that look their user up (`initdb`, `ssh`, Node.js's `os.userInfo()`, Python's `getpass`) need a user, and tests and servers that name `localhost` need it to resolve, so the connector writes the session's own `passwd`, `group`, `hosts` and `nsswitch.conf` (`sandboxEtc`) beside its mounts at every open and mounts them read-only at `/etc`. They name a `pikibun` user with the connector's uid and gid and the session's home, `root` and `nobody`, and `localhost` as the loopback addresses: nothing of the host's users or names.
- **Environment.** `--clearenv`, then only what the connector sets: nothing of the connector's environment (tokens, `SSH_AUTH_SOCK`, the host user's paths) is inherited.
- **Network.** Only shell commands, and clone restores, get the network: the session proxy's Unix socket, read-only at `EGRESS_SOCKET`, which the helper relays to a loopback port inside the namespace, and the host's CA bundle at `CA_BUNDLE`. The network namespace has no other way out, so a command that ignores the proxy settings only fails. What the proxy lets through is in [egress.md](egress.md).
- **Helpers out of the session's reach.** The `git` shim, the browser tool's driver and the session service's driver are written afresh at every open, beside the session's mounts and read-only inside, so nothing the session runs can replace them for a later command.
- **Resources.** Shell commands run under a resource supervisor that alone holds the root descriptor and a liveness pipe, which it closes before starting bubblewrap. It is never sent `SIGKILL`: it keeps its lock until the command's whole cgroup is killed and empty, and watches its parent and its own deadline. A command stopped while it waited for the sandbox never starts, and a permission revoked while it waited is checked again just before it runs.
- **Without cgroups, the connector outlives a runaway command.** Where the host's owner lets commands run without the cgroup limits, nothing bounds their memory. A command that took all of it (a script named `bisect.py` that shadowed Python's own `bisect`, so the program it ran imported it and started itself again, thousands of times over) made the kernel's OOM killer take the largest process, the connector, and every session on the host lost its connection, twice in a row as the session ran it again. Two things now stop that:
  - *The sandbox goes first.* Every step starts as `/bin/sh -c '{ echo 1000 >/proc/self/oom_score_adj; } 2>/dev/null; exec "$@"' sh /usr/bin/bwrap …` (`EXPENDABLE`), so the highest OOM score is set before bubblewrap starts and everything in the sandbox inherits it. It is set outside because the sandbox's `/proc` is read-only, raising a score needs no privilege, and `exec` keeps the process the connector started, its process group and its descriptors. Under the resource supervisor, the supervisor's own child sets it just before it execs bubblewrap, so the supervisor keeps an ordinary score and stays to empty the command's cgroup. Commands on the host get the same score from a `{ echo 1000 >/proc/self/oom_score_adj; } 2>/dev/null; ` prefix on the command's first line (`hostBashArgs`, Linux only): bash's builtin forks nothing, so no process of the command can start before it, and `$LINENO` and error lines stay the command's own.
  - *A runaway chain of processes stops.* The helper sets `RLIMIT_NPROC` to 4096 tasks (`PROCESS_LIMIT`, processes and threads, ample for parallel builds). Since Linux 5.14 the kernel counts it per user namespace, and every Linux step has its own (bubblewrap's `--unshare-user` is the only way the helper runs there), so it counts only that step's tasks. Before 5.14, or outside a namespace of its own (`/proc/self/uid_map` is the identity map), it would count every process the host user runs, the connector's too, so it is set only on 5.14 and later, inside one.
- **What it leaves to the host.** The host's GPU render device only where its owner lends it (with NVIDIA's character devices, which CUDA opens: more of the driver's kernel interface than a render node, which is why lending the GPU stays the owner's choice; see [A session's app in its panel](session-apps.md), decision 9; where it is lent as render nodes the browser tool's Chromium renders with it too, with WebGPU's adapter blocklist off, which gives a page no device the session's own commands don't already open, see [the browser](piki-extensions.md#a-browser-pikibrowser), rule 35), and the connector's Node.js and the host's Chromium read-only where `/usr` doesn't already hold them.
- **Checked before the connector starts.** `bubblewrapPrerequisite` (`apps/runner/src/connect-setup.ts`) runs the helper's Python under the same namespace flags and read-only mounts once, before a sandboxed connector pairs or connects. bubblewrap can be installed and still unable to make a user namespace (AppArmor's `apparmor_restrict_unprivileged_userns` on Ubuntu 23.10 and later, `unprivileged_userns_clone=0`, `max_user_namespaces=0`, or a container that forbids them). Without the check such a host started, took sandboxed sessions and failed every one of them later, so the connector now refuses to start there, as it does when bubblewrap is missing.
- **Verified before the host says it is sandboxed.** Every host used to advertise `sandbox: false`, so every one showed "Sandbox unverified" and the label told nobody anything. Before a Linux host on bubblewrap sends its manifest (`pikibun connect`, the desktop app's host and `pikibun serve`'s host), `verifySandboxIsolation` (`apps/runner/src/connect-setup.ts`) runs one step under the session's namespace flags and read-only mounts, plus `--clearenv`, and the step checks itself from inside: its user, mount, PID, network, IPC and UTS namespaces all differ from the connector's (compared by `/proc/self/ns` links), it has no network interface but loopback, no effective capabilities, can't see a sentinel file the connector made in its temporary directory nor the host user's home, can't write its root, can't make a user namespace, and didn't inherit a canary variable from the connector's environment. Only when it prints `ok` and exits 0 does the host advertise `sandbox: true`; anything else (bubblewrap refused, a leak, a timeout) leaves it `false` with the reason in the connector's log, and the host still runs, sandboxed, as before. Experimental sandboxes (Seatbelt, Windows) aren't checked and stay unverified. It is a self-report by the host, not an attestation: the server can't check it, and a modified connector could claim anything, so it only steers the label and Auto's preference for sandboxed hosts, never what a session may do. Sessions keep their own checks.

## Updates of the desktop app

`apps/nsh/src/lib/app-update.ts` downloads a newer `app-v` release's package and swaps it in. Its SHA-256 comes from the same release that serves the package, so on its own it tells the app only that the download arrived whole, not who made it: anyone able to replace a release's files, or GitHub's answer, could replace both.

- **A signature by a key outside the release.** The release job (`.github/workflows/release-app.yml`, `github-release`, in the `release` environment) signs each desktop package with `APP_UPDATE_SIGNING_KEY`, an Ed25519 key, and publishes `<package>.sig`. The app carries the public half (`UPDATE_SIGNING_KEY`, `packages/shared/src/update-signature.ts`) and checks it with WebCrypto before it installs anything. A package whose signature doesn't verify is deleted, and a release without a `.sig` for this computer is offered as its page only.
- **What is signed.** Not the package's bytes but `pikibun app update v1`, its file name and its SHA-256 (`updateSignatureMessage`). The app hashes the download anyway, and the name carries the version, so an older signed package can't be passed off as a newer one, and the check costs nothing however large the package.
- **One check on every desktop.** The same signature covers macOS, Windows and Linux. The platforms' own code signatures (Developer ID and notarization, SignPath's Authenticode) stay as they are; the Linux archive has no other.
- **A release that would fail every app fails instead.** `scripts/sign-update.mjs` verifies each signature against the public key in the source before anything is published, so a missing or mismatched secret stops the release.
- **The same key signs the web build.** The server's release (`release-server.yml`, `docker`, in the same `release` environment) passes the key to the image's build as the secret `app_update_signing_key`, and `scripts/sign-web.mjs` signs the build's manifest, `web-build.json`, every file with its size and SHA-256 and the release's version: not its bytes but `pikibun web build v1` and the manifest's SHA-256, a heading of its own, so neither kind of signature passes for the other. It checks the directory against the manifest and the signature against `UPDATE_SIGNING_KEY` first, and the release sets `WEB_SIGNING=required`, so a missing or wrong secret fails it rather than ship a page every browser refuses. The page's service worker carries the public half, written into `sw.js` when it is built, and keeps a browser to the signed build it took; what that does and doesn't protect against is in [Signed web builds](mesh-web-signed.md). **Proposed**: one key for both; a key of the web's own would let either be replaced, or lost, without the other.
- **What it doesn't cover.** Whoever can run the release job with the `release` environment can sign: the key guards against a release's files or GitHub's answer being changed after the fact, not against a release made by someone who may make one. The environment's rules are what limit that: the `release` environment admits only the release tags (`app-v*.*.*`, `cli-v*.*.*`, `server-v*.*.*`, `ext-*-v*.*.*`), so a workflow on a branch gets none of its secrets. That holds for the key only while it is a secret of that environment and not of the repository, and it doesn't limit who may push such a tag: a tag ruleset and required reviewers on the environment do. Releases from before this change carry no `.sig`, and an app from before it checks nothing; the first update to a version with the key is trusted the old way. The same holds for the web build: whoever can run the server's release job signs a page, and a browser's first visit trusts what it is served.

## Automatic updates of the pikibun command

With **Update Pikibun's command automatically** on, `apps/nsh/src/lib/this-computer.ts` installs whatever version npm's `latest` tag names, from npm, and restarts the hosts that run it. Anyone who could publish `pikibun` to npm or move its tag (a leaked npm token, a maintainer's account) would choose what every such host runs, without a release of this repository (finding 87 of #654). The desktop app's own update doesn't have this problem: it is signed with the release key ([above](#updates-of-the-desktop-app)), and its automatic install runs the same checks.

- **npm's provenance must name this repository's release.** Before it stops a host for a newer version, the app asks npm for that version's manifest and its attestations (`apps/nsh/src/lib/npm-provenance.ts`) and installs it only where a SLSA provenance statement covers `pkg:npm/pikibun@<version>` with the SHA-512 npm serves for its package, and names `https://github.com/OpenCara/pikibun` (and its repository id, which a deleted and recreated repository of the same name wouldn't have), `.github/workflows/release.yml` and `refs/tags/cli-v<version>`. `release.yml` publishes with `--provenance`, so every release since has one; a version published another way, or by another repository's workflow, is left alone, with the reason under **Check now** and **Recent activity**, and the check runs again at the next one. npm installs only a package matching that SHA-512, and the package's `npm-shrinkwrap.json` pins what it brings with it.
- **What it trusts.** The registry checks a provenance bundle's Sigstore signature and certificate when it accepts a publish; the app doesn't check them again. So this holds against a publish token or account used outside this repository's release workflow, not against npm itself serving false answers, and not against a release made by someone who may run the workflow on a tag ([what the release key doesn't cover](#updates-of-the-desktop-app) applies the same way). Checking the bundle in the app (the Fulcio certificate chain to Sigstore's root, the transparency log's entry and the certificate's workflow identity) would remove the trust in npm, and needs a Sigstore verifier in the app, which Native Shell's runtime doesn't have; it isn't built.
- **Not covered.** The versions the app installs without this setting (`CLI_VERSION`, fixed when the app was released) are pinned by the signed app, not checked against provenance; an install from the page with no version (a development build) takes npm's `latest` as before.
- **The check runs only what provenance passed.** The check before the hosts stop ([hosts survive a bad update](host-supervision.md)) installs and runs the new version, so it comes after the provenance check, never before: a version npm can't show was built by the release workflow is neither checked nor installed. `pikibun host --check` reads the host's state directory and writes nothing there.
- **A rollback isn't checked again.** It reinstalls the version the app had installed before the update, which was either `CLI_VERSION` or a version that passed the provenance check then; npm installs it as it installs any version: the package's digest as the registry names it, and what it brings with it as its `npm-shrinkwrap.json` pins.

## The app's command line

The desktop app starts `pikibun` through the owner's login shell (`$SHELL -ilc '…'`), so that it finds the command where a terminal would. Every argument goes into that line as one shell word (`shellArg` in `apps/nsh/src/lib/pikibun-command.ts`, single-quoted unless it is plain), and a server saved in the app's storage is used only with the state directory `serverStateDir` makes for its origin. A value in storage, or a directory with a quote or a `;` in it, can therefore never become a second command. `~/` stays unexpanded inside the quotes on purpose: `pikibun host` expands it itself.

## macOS sandbox (Seatbelt)

`apps/runner/src/seatbelt.ts` runs the same helper under `sandbox-exec` with a profile made for each step. Unlike bubblewrap there are no mounts: the session's files are used where they are, and the profile decides what a step may reach.

- **Reads are denied by default.** A step sees its own home and worktree, its Git directory, the CA bundle and the system's read-only runtime (system binaries and libraries, the selected developer tools, Homebrew and the toolchains below `/usr/local` that `SEATBELT_LOCAL_ROOTS` lists), and nothing of the host user's home, other sessions or the connector's state. Path resolution may read the metadata of every ancestor, never their contents.
- **Writes** go only to the session's home and worktree, and to its Git directory only in the workspace's own Git steps. Last in the profile, so they win (Seatbelt applies the last matching rule), the denies cover the worktree's pointer to the Git directory, and the Git directory itself outside Git steps.
- **Paths are parameters.** Every path goes into the profile as a parameter (`-D NAME=path`), never spliced into its text, so no path can change what the profile means.
- **The network is the session proxy only:** outbound connections to its loopback port. Seatbelt's `localhost` rule also covers the host's other addresses on that port, so the proxy requires the session's token on every request (sent as proxy credentials, `pikibun:<token>`), and neither another session nor another program on the host can use it. No other loopback port is reachable, so tests that start a local server fail on this backend.
- **No trustd.** `com.apple.trustd.agent` fetches the AIA, OCSP and CRL addresses a certificate names on the host's own network, outside the proxy, so a step could send data the network policy refuses. It is denied; Go and Swift, which verify TLS only through it on macOS, can't make HTTPS connections here (curl, Git, Node and Python use the session's CA bundle).
- **Processes** inherit the profile and may signal and inspect only each other. The machine's own sysctls are allowed, never `kern.procargs`, which shows other processes' environments.
- **The GPU, only where the host's owner lends it**, and then to commands only (never file steps, Git steps or extension processes): `iokit-open` of `IOAccelerator`'s user clients (every Mac GPU driver's, Apple's AGX as Intel's and AMD's) and of `IOSurfaceRootUserClient` (Metal's shared events and textures need it), and the `com.apple.MTLCompilerService` XPC service, which compiles shaders. That much was found by running Metal compute and MLX (matrix products and a kernel compiled from source) under the profile and taking away each rule that wasn't needed; `iokit-get-properties`, which would show the IORegistry and with it the Mac's serial number, isn't. The driver is more of the kernel exposed to a session, as a render node is on Linux, which is why lending stays the owner's choice.
  Metal's compiler keeps its module cache in the process's Darwin user cache directory (`/var/folders/…/C/<bundle id>/com.apple.metalfe`), which the compiler service writes for the client through a sandbox extension the client issues. Those directories are the host user's: opening them would let a session leave compiled modules for other sessions and the user's own programs to load. So a command lent the GPU gets `DIRHELPER_USER_DIR_SUFFIX=pikibun-<hash of its sandbox directory>`, which makes `confstr` answer `/var/folders/…/{0,T,C}/<suffix>/`; the connector makes those three links to the session's own `darwin/{0,T,C}`, beside its home (`linkDarwinUserDirectories`), and the profile lets the command read, write and issue read-write extensions only there (`DARWIN_DIR`); a read-only command only reads there. Seatbelt checks the path a link resolves to, so nothing else of `/var/folders` opens. The links are checked, and made again where wrong, before every GPU command. They stay when the session's storage is deleted; a session's first GPU command after the connector starts it removes the `pikibun-` links whose target is gone, and nothing else.
- **Only the system's `sandbox-exec`**, never one found on `PATH`. It is deprecated in Apple's headers but still ships, and Chromium and others depend on it.
- **No hard memory or process limits** (macOS has no cgroups), so commands run there only where the host's owner allows them without limits: in their own sessions and those of
  members they grant host commands.

## Sessions on the host

**Where it runs** starts on the host wherever the host takes the session there: for the host's owner in every workspace (in the private workspace since #259, in shared ones since [open defaults](#open-defaults)). For a member the owner granted sessions on the host, the grant only makes **On this host** available: on someone else's host it starts at **Sandbox**, since there the commands would run as another person, until the member picks **On this host**, which the app then remembers for that host on that device. The session's commands run as the host's user, with their files, credentials and network, and since approvals were removed (#271) nothing asks before they run. That is a product decision, not a gap in the code, and it rests on these:

- **Only the host's owner, and members they grant host commands.** Everyone else's calls to anything that runs on the host's own machine are refused, on the host (`HOST_COMMANDS_RULE` in `apps/runner/src/session/host-commands.ts`) and by the server.
- **It is shown, changeable and recorded.** The new-session screen's **Where it runs** chip says **On host** before the session starts, with **Sandbox** as its other choice; the session's details say **On host** afterwards. On the mesh the choice is kept in the session's binding (`hostEnvironment`), and no event records a person's own choice. For a session an agent starts, since #820, the new session's `session.created` and the `create` in the host's ledger of what it allowed (`mesh/allowed.json`) say, where they hold, `hostEnvironment` (`asked` or `inherited`, and since #831 `unsandboxed` on a host without a sandbox) and `fromWorkspace`, and since #831 the asking session's title and, in the ledger, its ID ([What the host records](mesh-between-sessions.md#what-the-host-records)). `pikibun mesh allowed --all` lists the allowed entries with their fields, and the host's page in the app (**What agents did here**) lists the sessions agents started outside the sandbox or in another workspace, and what they reached in another workspace, a line each, for the host's own person. There is no warning banner any more, on the new-session screen or in the session: it showed on every session of people who had already decided, so it was read by nobody. A session on someone else's host that has no sandbox at all still says so (**Unsandboxed host**), as that isn't the reader's own choice.
- **Only where a person starts it.** The server still starts a session in the sandbox unless the request says `hostEnvironment`, so sessions that agents start (the sessions tool) and that schedules start run sandboxed: only the new-session screen asks for the host by default, and only on the person's own host. A host that runs every session without a sandbox is the other way out of one, and an agent working in a sandbox doesn't take it on its own either: its `sessions create`, placement and `schedule` tool leave such hosts out or refuse them (`sandbox_required`), and its `sessions send` and `ask` reach a session that runs without a sandbox only in a message a person sent, never in one relayed from another session or a scheduled run, because what steers an agent inside a sandbox (a page, a repository, another session's reply) would otherwise choose where its work continues, and load balancing would often choose the idle unsandboxed host for it (finding 61 of #479). The one way there is the explicit one a person's message can ask for, `host_environment: true` naming that host; there is deliberately no workspace setting that turns the rule off, since a setting applies to the unattended runs too. A session that already runs without a sandbox is not restricted, as it has nothing left to protect ([Sandboxed work stays sandboxed](host-placement.md#sandboxed-work-stays-sandboxed)). On the mesh the session's host keeps the rule for `send` and `ask`, on its own sessions and, as the host asked, for another host's, and its placement conditions never choose a host without a sandbox for a sandboxed session (#821), but it doesn't keep the rule for starting one where the agent names the host (#812): an agent's `create` with `host_environment: true` naming one host, or with a message on a host without a sandbox, is taken in a message relayed from another session or a scheduled run too, for the person the message is from where they may start such a session there themselves. That is the owner's choice of convenience over this layer: an agent steered inside a sandbox can now start its work outside one on a host whose person, or a member granted sessions on it, the message is from. Nothing asks before it does; the host records it, so its person sees afterwards that an agent left the sandbox: the new session's `session.created` says `hostEnvironment` (`asked` or `inherited`, or `unsandboxed` on a host without a sandbox) and the asking session, and so does the `create` in the host's ledger of what it allowed, which the host's page in the app lists ([What the host records](mesh-between-sessions.md#what-the-host-records)). For `send` and `ask`: a message counts as a person's only when the host didn't record it, before submitting it, as one it sent itself (from another session, a notification or a schedule), and a request from another host that doesn't say a person sent it, or that its session runs outside a sandbox, is taken as a sandboxed session's relay (findings 107 and 84 of #654, [on the mesh](host-placement.md#on-the-mesh)).
- **Read only** changes nothing on the host either.
- **The owner's own environment, only in the owner's own sessions.** A session on its host whose owner is the host's owner (`hostOwnersSession` in `apps/runner/src/host-workspace.ts`) runs commands with the connector's environment (`ownerHostEnvironment`): the owner's `HOME`, `SSH_AUTH_SOCK`, global and system Git configuration. A rebuilt environment protected nothing there: the commands already run as that user and can read `~/.ssh`, and the agent socket is reachable by the same uid. It only broke ssh with agent keys, `gh` sign-ins and the macOS keychain helper. What is left out, and why:
  - **Always: Pikibun's own variables and Git's repository-local ones** (`CONNECTOR_ENVIRONMENT`). `GIT_DIR` and its kin, inherited from a hook that started the connector, would point every command's Git at another repository. `OSC7577_TOKEN`, which a terminal that resumes programs after a restart (the Program Resume Protocol, OSC 7577, which Pi 1.7.0 supports) hands the program it starts, is taken out too: a command that kept it could register a command the terminal later runs with the owner's full rights. The connector also removes it from its own environment as it starts (`withholdProgramResumeToken` in `apps/runner/src/program-resume.ts`, called by `pikibun` and the runner), so no process it starts gets it.
  - **In a server's process, everything that server reads** (`serverEnvironment` in `apps/server/src/config.ts`, passed as the connector's `privateEnvironment` by `apps/server/src/local/host.ts`). `pikibun serve` and the desktop app run the connector there, so the environment holds the server's secrets and its storage credentials, which may be the standard `AWS_*` names. Those are the server's, not the session owner's, even on the same person's machine. A test reads every `process.env`/`processEnv` name in the server's sources and fails if `serverEnvironment` misses one, so the lists can't drift apart.
  - **Not in a connector of its own.** Matching names there (`*_CLIENT_SECRET`, `AWS_*`, `LOCAL_*`) would take the owner's own variables, such as `AZURE_CLIENT_SECRET` or `AWS_SECRET_ACCESS_KEY`, from them, which is what this change is for.
  - **Pikibun's own Git steps keep the isolated environment.** `HostWorkspace` runs its internal Git steps (`#capture`, which makes the worktree) with the session environment, so an owner's Git configuration, broken or unusual, never stops a session from opening.

  It also covers the host owner's own on-host sessions in shared workspaces, not just the private one. There, only the owner and members granted host commands run commands at all, and those members already run anything as the owner's OS user, so the owner's agent and sign-ins add little. The owner picks **Sandbox** for a session that others' messages shouldn't reach their sign-ins from. A member's session, even one granted sessions on the host, keeps the session's own `HOME` and Git configuration: it runs on someone else's account, and their agent and sign-ins aren't the member's to use. The host decides from the binding alone, with no field from the server, because bindings are immutable and a new field would refuse restarting a session made before it.

### The working directory its owner chooses

A session on its host starts in a private, empty worktree of its own (`<session>/sandbox/worktree`) unless the person starting it names a directory of the host to work in instead: the new-session screen's **Working directory** field, under **On host**, sends `hostDirectory` with `hostEnvironment` (`createSession` in `apps/server/src/sessions.ts`). It is how an owner points the agent at a checkout they already have, as they would open a terminal there.

- **Only with `hostEnvironment`, and only from the person starting it.** The server refuses `hostDirectory` without `hostEnvironment`, so a sandboxed session never names a host path, and checks its shape (`validHostDirectory` in `packages/shared/src/host-directory.ts`: an absolute path, or one under the host user's home, `~` or `~/...`, no control characters, at most 1024 characters). It adds no reach: whoever may start a session on the host already runs commands there as its user, which `cd` anywhere. Forks keep it; sessions agents or schedules start never name one (`sessions create` has no field for it), so a sub-agent of such a session works in a worktree of its own rather than in the same files at once.
- **Immutable, in the binding.** It is a column of the session (`host_directory`), carried in the binding (`SessionRecord.hostDirectory`), which the host keeps from the session's creation, so the server can't move a session's work to another directory later; moving a portable session refuses a record whose directory differs (`attach` in `apps/runner/src/server.ts`). Older sessions' bindings don't change: the field is left out where it isn't set.
- **Only on a host that understands it.** A host advertises `hostDirectories`; the server refuses the field for one that doesn't (`connector_update_required`), and the screen doesn't offer it there, since an older host would ignore it and work in an empty worktree.
- **The owner's directory, as it is.** `HostWorkspace` (`apps/runner/src/host-workspace.ts`) neither makes it nor changes its permissions and never runs `git init` there: it must already be a directory when the session opens, and the session fails to open with the reason if it isn't. It is refused where it is the filesystem's root, inside Pikibun's own storage on the host (the runner's data directory, which holds every session's storage and the connector's state), or a directory that holds that storage, such as `~` where the data directory is the default `~/.local/share/pikibun/connector`: the file tools, which stay inside the worktree, and the Files tab are open to members who may write in the session but run no host commands, so pointing them at a tree with other sessions' files and the connector's state would give those members what the host keeps from them (review of #529). For the same reason it is refused where it is the host user's home directory or holds it, or where it is in or holds a folder of sign-in keys (`HOST_CREDENTIAL_DIRECTORIES`: `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.azure`, `~/.kube`, `~/.docker`, `~/.config/gh`, `~/.config/glab-cli`, `~/.config/gcloud`, `~/.pi`, `~/.password-store`, `~/.local/share/keyrings` and `~/Library/Keychains`, each followed where it is a link): pointed there, the file tools and the Files tab would hand those members the owner's keys and tokens (finding 88 of #654). A folder inside the home, beside those, is chosen as before. The file tools still never leave it. What Pikibun itself writes into a worktree (copies of extension skills in `.pikibun/skills`, whole outputs in `tool-output/` and `codemode-output/`) lands there too.
- **Not backed up.** A backup or move copies a session's worktree, which here is the owner's own files of any size: `snapshot` refuses, and the owner backs up the conversation only. Packing was refused for sessions on the host already.
- **The agent is told.** Its instructions name the directory and say it holds the owner's files, rather than that the worktree starts empty (`agentInstructions` in `apps/runner/src/session/instructions.ts`).
- **Browsing for it.** Beside the field, **Browse** opens a list of the host's folders to pick from (`HostDirectoryPicker` in `apps/nsh/src/components/HostDirectoryPicker.tsx`), through `GET /api/connectors/:id/directories?path=` (`apps/server/src/host-directories.ts`). No session exists yet, so the server relays a host-level `directories` ticket, like a private session's forward: its `sessionId` is the fixed `directories`, and it names the connector, the host's owner and the person asking. The server authorizes it before relaying and again when the host answers, and the relay hub again from the ticket alone (`authorizeDirectoriesTicket` in `apps/server/src/authority/runner-access.ts`). It passes only for the host's owner, or for a member with an unexpired grant of sessions on the host in any workspace it is shared with where they aren't a viewer (`hostSessionsGrantedAnywhere`). The host must also take sessions on it the way `createSession` checks: it isn't unsandboxed, members need `hostSessionGrants`, and the host's **Host sessions** setting is on unless it is the owner on a host with `ownerHostSessions`. That is exactly who could start an on-host session there and run `ls` anywhere as the host's user, so a listing shows them nothing new. The host advertises `hostDirectoryBrowser` (only alongside `hostDirectories`), and the screen offers **Browse** only where it does. The connector answers in its relay frames without reaching any session (`listHostDirectories` in `apps/runner/src/host-directories.ts`). It lists only the folders of one directory: never files, sizes or contents, at most 1,000 names, and symbolic links only where they lead to a directory. It leaves out anything inside Pikibun's own storage on the host (the data directory and the connector's private directory). It answers `refused` for a path inside that storage, and marks a directory as not `usable` where the session would refuse it anyway: the filesystem's root, the home directory or one that holds it, or a directory that holds the storage or a folder of sign-in keys. It leaves the folders of sign-in keys out of its lists, and answers `refused` inside them. The chosen path still goes through every check above when the session starts.

In the private workspace's sessions of the host's owner, `sudo -A` asks the owner for their password in Pikibun, per use, in a box of its own, and nothing keeps it; see [sudo's password](sudo-prompts.md) for why per use and not once, and what that does and doesn't protect.

**A session doesn't leave its sandbox unnoticed.** How a session runs follows the process that opens it: a connector started with `--unsafe-no-sandbox`, or the one of a computer's host processes that holds its local Pikibun's lease ([private sessions](local-private-sessions.md)), runs every session it opens on the machine. A session someone started in the sandbox, perhaps because its work wasn't trusted, could so be opened later without one, by a process started differently. Each host now keeps how a session last ran beside its binding (`ran.json`, outside the sandbox's reach), and a host without a sandbox refuses a session that last ran in one, with a reason the session's page shows, unless the host's user allowed it when starting the host: `--sessions-leave-sandbox` on the command line, or the desktop app's consent dialog for running unsandboxed, which says so. A session opened that way is logged by the host and its record says when it left. What this doesn't do: it asks the host's user, once per start, not the session's owner per session (for a private session they are one person; on a shared host without a sandbox, only the owner and members granted host commands run commands at all); the app's consent is remembered for the hosts it starts again at launch; and a session from before the record has none, so its first open isn't refused.

What it doesn't protect against: text the agent reads (a repository's files, a web page, a cloned repository's `AGENTS.md` through `extensions/context-files`) can steer what it runs, and on the host that runs as the owner. Use **Where it runs → Sandbox** for work on code or pages you don't trust. A session on the host runs its extensions on the host too, in a process of their own as the owner's user (`apps/runner/src/extensions/`), so there a workspace's extensions are trusted code; in a sandboxed session on Linux or macOS they run in its sandbox ([extension isolation](extension-isolation.md)).

## Computer use

`piki:computer` lets the agent use the apps on the desktop of the session's host ([the design](computer-use.md)).

- **No authority a session on the host lacks.** Such a session runs any program as the host's owner, one that drives the desktop included. The tool makes that usable, so what is decided here is who gets it without asking for more.
- **The host's owner alone.** The desktop has the owner's accounts signed in and their windows open. So a call needs its message's sender, the session's owner and the host's owner to be one person: a grant of host commands, or of sessions on the host, doesn't reach it. And the words must be theirs: a message another session's agent sent as them, or a schedule an agent wrote on one, is refused, so that text an agent read elsewhere can't start work in their signed-in apps through one `sessions` call (#928). It is refused in **Read only**, as looking at a window reads what is the owner's and not the session's.
- **Off twice.** The workspace adds the extension, and the host's owner installs agent-desktop and, on macOS, allows it: no workspace turns it on for a host whose owner did nothing.
- **A fixed list of commands.** None serves or scripts others, keeps state, reads the clipboard or the notifications, or holds a key down past the call; no option writes a file or reads standard input, `wait` takes no `--notification`, and `--surface` names only the surfaces of a window and its app, not the notification centre or the system's others. `launch` starts any app with any arguments, as the session's own commands can, with the connector's environment less its own variables.
- **What isn't contained: what a window says.** A page, a message or a document on the screen can carry instructions, and the model may follow them in apps signed in as the owner. The instructions say to treat windows as information, to ask before anything that sends, buys, publishes or deletes, and to type no password, which lowers the risk and doesn't remove it. What does bound it: the owner's own message, or a schedule whose prompt they wrote, starts it, each call is recorded with its arguments, and **Stop** ends it. A schedule's run has nobody near to press it.
- **What it shows.** Text it reads or types and its screenshots go to the session's model and stay in the transcript, for the session's readers. In a shared workspace that can be the owner's private windows, which is why a workspace has to add it.

## Account commands on the host

The program tools refuse commands that act on a package registry or index as an account (`npm publish`, `npm token`, `pnpm publish`, `uv publish`, `twine upload`, `cargo publish`, `dotnet nuget push`, a workspace-defined tool's `refuse` rules, and the same through `npx`, `corepack`, `exec`, `dlx`, `uv run` and the like). They came with the first ecosystem tool (#177, issue #163), for the sandbox: it has no registry sign-in, so such a command could only fail or act with a token someone pasted into the session, and in a shared workspace other members' messages, and text the agent reads, steer what runs.

On the host's own machine that reason doesn't hold, and the refusal left a gap. A session on the host, or any session of an unsandboxed host, runs as the host's user with their `~/.npmrc`, `~/.cargo/credentials.toml` and other sign-ins, and since `host_bash` was removed (#193) the program tools are the only way to run anything there, so the host's owner couldn't publish from their own private workspace at all. Since #549 the refusal applies only where the reason does (`HostCommandPolicy.requireAccountCommand` in `apps/runner/src/session/host-commands.ts`, called by the program tools before anything is recorded):

- **Only on the host's own machine.** The policy's `onHost`: a session on the host, or one on a host without the sandbox. A sandboxed session is refused as before, with no one asked.
- **Only for the people who already run anything there.** The session's owner and the message's sender must both hold host commands (`HostCommandPolicy.allowed`): the host's owner always does, a member only with an unexpired grant. Those people could already run any program as the host's user, including a `node -e` script that reads `~/.npmrc` and calls the registry itself, so the refusal protected nothing from them; it only stopped the exact command they meant. Anyone else's message in such a session is refused, saying who may run it.
- **Whose sign-in.** In the host's owner's own sessions commands run with the owner's environment ([The owner's own environment](#sessions-on-the-host)), so a publish uses their registry sign-in. A member's session keeps its own `HOME`, so a member granted host commands publishes only with a sign-in their own session holds.
- **Still an exact, recorded command.** The call is a command card like any other, with the exact command, its sender and its output, and nothing prompts: a one-time code goes in the call (`--otp`), or the sign-in is a token that publishes without one.

What it doesn't protect against: as with every command on the host, text the agent reads can steer it, and a publish is public and hard to take back. Use **Where it runs → Sandbox** for work on code or pages you don't trust; there these commands stay refused.

## Open defaults

A new workspace used to start closed: network access **Off**, each member's GitHub reach off, none of Pikibun's session tools but the file tools, and (outside the private workspace) sessions in the sandbox. Each was safe, and together they made a first session that could clone a repository and do little else until its owner had found four settings. The defaults now favour work getting done, and the settings narrow them:

- **Network access starts Open** (`defaultNetworkPolicy`, `packages/shared/src/network.ts`): a sandboxed command reaches any public host over HTTPS. Addresses in the host's own networks stay unreachable, and credentials stay out of the sandbox, as before ([egress](egress.md)). What Open gives up is the bound on where a sandboxed command can send what it can read (the worktree, and what the session's proxy reads for it): a workspace with code that mustn't leave chooses **Allowlist** or **Off**.
- **GitHub reach starts on**, per member ([GitHub repositories outside the workspace](#github-repositories-outside-the-workspace)).
- **Starter extensions are on** (`starterWorkspaceExtensions`, `packages/shared/src/host-extensions.ts`): Git, the GitHub tools and CLI, Node.js, Python, scheduled prompts, other sessions, workspace management, artifacts, skills and context files. These are Pikibun's own, built into the connector, so turning them on makes no host install or run anything new, and each stays within the tool groups: `workspace` is in the owners' and admins' groups alone, `schedule` and `sessions` not in members'. Two of them put repository text in the system prompt (`AGENTS.md` through context files, skill descriptions through skills); a workspace that clones repositories it doesn't trust turns those off. The tunnel and the browser stay opt-in: one publishes an address, the other needs a program on the host.
- **One third-party package starts on: `pi-web-access`.** A session without web search sends its owner to the settings before its first real question, so the starter set has it. It is the one exception to "a package is code a host fetches and runs, which stays an explicit choice", and it is bounded as a package added by hand is: pinned to an exact version and locked to the `sha512` digest npm publishes for it (`defaultExtensionIntegrity`, written with the row at creation, where an added package's is read from the registry), so a sandboxed Linux or macOS host fetches exactly that tarball and runs it only in the session's sandbox ([extension isolation](extension-isolation.md)); a host without the sandbox runs it only once its owner installs it. The other listed packages (`pi-web-search`, `cc-safety-net`) and the prompt audit stay off. A workspace that wants no third-party code starts as **Balanced** or **Locked down**, or turns it off.
- **Presets say it in one choice** (`packages/shared/src/workspace-presets.ts`, `apps/server/src/authority/workspace-presets.ts`): **Open** is the above; **Balanced** allows package registries only and no third-party package; **Locked down** starts with no network, the creator's reach off and Git alone. Applying one later is an owner's or admin's request, sets only their own reach (a member's reach is theirs), turns extensions off but removes none, and is audited (`workspace.preset.applied`).
- **A host's commands get an hour, or no limit** (`defaultHostConfig`, `commandTimeoutUnlimited`). The limit bounds how long a runaway or hostile command holds a host's CPU; the per-call `timeout_seconds`, the 20-minute default for test suites and servers, stopping the session's work, and the cgroup limits where a host has them, still bound it. No limit is the host owner's or an admin's choice, as the limit was, and is sent beside the seconds rather than as a number, so a connector from before it keeps the limit it knows instead of failing to read its configuration.
- **New sessions start on the host** where the host takes them ([Sessions on the host](#sessions-on-the-host)).

What keeps this from changing anything behind someone's back:

- **Defaults are for what nobody chose.** A workspace's network policy and a member's reach are rows; no row means the default. Migration `0084_open_defaults` (postgres `0077`) writes the old defaults as rows for every shared workspace and every member it had, before the code that reads no row as Open and on first runs: a workspace an admin left **Off** because Off was what they wanted stays Off, and nobody's account starts reaching further in a workspace they already shared with others. A member who joins such a workspace later has no row, and so the new default.
- **Private workspaces get no rows**, so they follow the new defaults: one person, on their own hosts, whose sessions there already ran on the host with their own sign-ins.
- **Extensions change only at creation, or when an owner or admin applies a preset.** Existing workspaces keep the extensions they have; nothing is turned on in them otherwise. The private workspace is the exception, below.
- **In the private workspace, Pikibun's command tools aren't switched by extensions** (`privateWorkspaceTools` in `packages/shared/src/piki-extensions.ts`, applied by `workspaceExtensions` in `apps/server/src/authority/extension-policy.ts`). These are every session-tool extension that is neither core, retired, opt-in nor a document source (Git, Node.js, Python, Rust, Go, .NET, Make, Browser, GitHub through Pikibun, Other sessions, Scheduled prompts), plus the GitHub, GitLab and Azure CLIs. The server lists them on there whatever the rows say. The session-tool ones are added where there is no row, as they take none of the workspace's 32 places. A CLI does take one, so it is turned on only where it is listed: adding one that isn't listed could push a full workspace past its places, which a host (an older connector too) would read as no extensions at all. Hosts, the Extensions page and session sources see the same list. The server refuses to turn them off or remove them there (`400 invalid_extension`). Private workspaces made before the open defaults had no rows for these tools, and so had none of them: a session on its owner's own host could read and write files but run nothing. A switch there protects nobody: the workspace has one member, its sessions run on that member's own hosts as them, and on the host the agent already runs as them ([Sessions on the host](#sessions-on-the-host)). The protections that matter still hold: who may run commands on a host (`HOST_COMMANDS_RULE`), the tool groups, and **Where it runs → Sandbox**, which keeps a session's work off the host. Opt-in extensions are features someone chooses, and npm or Git packages are code a host fetches, so those stay the owner's choice.
- **A saved 30-second command limit becomes an hour** (migration `0087_command_time_limit`, postgres `0080`). A host's row holds every setting and is written whenever any is saved, so a 30 there is the old default far more often than a choice, and the two can't be told apart; an owner who did choose 30 seconds chooses it again. Nothing becomes unlimited without being chosen.
- **Every one of them is a setting**, on the workspace's **Agents** tab or the new-session screen, and each is audited when changed, as before.

## Whose tools a message runs

A session's tools run as its owner (their Git accounts, their GitHub token), for anyone who may send it messages: collaborators on every session of the workspace, members with a session role of Collaborator, and the workspace's owner and admins on every session. Checked against the owner's tool group alone, that let anyone use the owner's tools by writing in their session: a collaborator, whose role leaves out `github_merge`, could have an admin's session merge a pull request as the admin, and a member could push to other branches and comment on GitHub through a session whose owner may. So a call is checked against both groups, the owner's and the message's sender's (`requireSessionTool` in `apps/server/src/authority/tool-groups.ts` for what Pikibun brokers; `sessionToolsOff` and `requireSenderTool` in `apps/runner/src/session/availability.ts` on the host):

- **The sender is the message's.** Brokered calls name the admission's actor, which the broker already checks is the message's sender; on the host it is the run's `initiatedBy`. Scheduled prompts are sent as the schedule's owner, so they run with that owner's group alone, and changing someone else's schedule makes it the changer's ([workspace-schedules.md](workspace-schedules.md)); a message the sessions tool delivers is sent as the person whose message made the call.
- **Hidden, then refused.** A message isn't offered the tools its sender's group leaves out, so the agent doesn't plan around them, and a call made anyway (say, the group changed while the message ran) is refused before it runs. Every tool call passes `ToolCalls.check` (`apps/runner/src/session/tools/calls.ts`), which checks the owner's group (`requireOwnerTool`) and, for a message that may act, the sender's, so a change to either applies at the next call, the file tools and the owner's own messages included. Side asks run only read tools and are checked against the owner's group alone.
- **Command-line tools write with one credential.** `piki:gh`, `piki:glab` and `piki:azure-cli` write to the forge as the session owner, with a token (or the host's own sign-in) that can comment, open issues, merge and push alike, and nothing maps a command to the one tool it stands for (`gh api` and GraphQL can do any of them). So they write only in a message whose sender and owner both have every one of `forgeWriteTools` (`git_push`, `github_comment`, `github_issue`, `github_merge`, in `packages/shared/src/tool-groups.ts`): otherwise the host gives the call no write lease (`forgeWrites` in `availability.ts`, used by `session/piki.ts`) and the extension runs only the commands its read-only setting allows. The Pikibun server refuses the write credential itself when the owner's group lacks one of them (`apiCredential`); it doesn't know the sender, which the host checks.
- **Stopping isn't gated.** Taking a tunnel offline needs no `tunnel`: anyone who may write to a session may stop its work.
- **Using a session's app is writing to it.** A [tunnel](tunnel.md)'s link opens the app the session serves, and the panel's **App** tab frames it: clicks and typing go to a program in the session's sandbox, a whole desktop with `serve.desktop`, and an app with a console or a terminal runs code there. That is acting through the owner's session, as a message is, so it takes `write`, like the session's files and its messages. The view, which takes `read`, carried the link for every reader (finding 76 of the architecture review, issue 479). The Pikibun server now gives the link only to viewers who hold `write` when it sends the view, a patch of it, earlier entries or a `sessions` read, and gives everyone else the bare address, which the gate refuses, with the link's secret replaced wherever the transcript repeats it; a share link's page gets the secret from nowhere ([the tunnel](tunnel.md), decision 13). The server does it, not the host, because one host read serves every watcher and hosts update slowly: a connector that sends the link in every view is still covered. The client's tab and **Open** follow the same rule but are not what enforces it. Not covered: a `public` tunnel, open to anyone at its address by its starter's choice, which readers see; a link the agent wrote in a form the pattern doesn't match; and a link a writer passes on.
- **A desktop answers at its own address only.** A session on the host itself serves `serve.desktop` on the host's loopback, where the gate isn't in the way: any page the host's person opened could open a WebSocket to it, which CORS doesn't stop, and drive the desktop, and a name rebound to 127.0.0.1 could read its pages. The desktop helper (`apps/runner/src/sandbox-python/desktop.py`) answers only a loopback `Host` or a quick tunnel's, and upgrades a WebSocket only from a page of that same address (finding 93 of #654; [session apps](session-apps.md), decision 7).
- **Nobody else on the host drives a desktop** (issue 747). Another local user's program sends whatever `Host` and `Origin` it likes, and reached both the bridge and `Xvnc`'s RFB port, which takes no password. `Xvnc` now listens on a Unix socket only (`-rfbport -1`, `-rfbunixpath` mode 0600 in a fresh 0700 directory), and the helper refuses an `Xvnc` without `-rfbunixpath` (TigerVNC before 1.9) rather than fall back to TCP. The bridge upgrades a WebSocket only with a `pikibun_desktop` cookie equal to a secret made at each start (`secrets.token_urlsafe(32)`, by the service's or the browser's driver, passed in the helper's environment, which other users can't read), compared in constant time before anything is bridged. The secret never reaches a browser: the tunnel's gate, which learns it from the service's `ready` notice, adds it to what it passes on (a public desktop's tunnel gets a gate that only does that), and the browser tool sets it in its own Chromium over CDP. So a desktop is driven through its tunnel's link or the session's browser only, never at its loopback port by anyone else, the host's person's own browser included ([session apps](session-apps.md), decision 10). `Xvnc`'s X display, which admits every local client without an authorization file, takes a cookie made at each start (issue 771): the helper writes a fresh MIT-MAGIC-COOKIE-1 record (128 bits) for the display it takes into an `Xauthority` file of mode 0600 in that 0700 directory, starts `Xvnc` with `-auth` on it, gives the program the same file in `XAUTHORITY`, and removes it once `Xvnc` has stopped. Another user's X client then can't read the screen, send input or read the clipboard. On Linux the display also drops its abstract socket (`-nolisten local`), which ignores file permissions, wherever the path socket can be made ([session apps](session-apps.md), decision 11).
- **A message acts while its run goes on, not forever.** Brokered calls (GitHub writes and reads, pushes, source reads, the sessions and schedule tools) name the message's write admission, which lasts an hour from the message. Past the hour it lives on only while the session's host reports it working or waiting on an approval, has not reported it stopped (idle, done or failed: `sessions.activity_ended_at`) since the message, and no later message came in (ties broken by id), so the run is still that message's: a side ask, which takes no admission, after the run ended doesn't bring it back. Comparing the stop with the message's time is enough for a message sent while another run goes on: the host stores it as `queued` before its submit answers, and `queued` counts as working (`sessionActivity` in `apps/runner/src/activity.ts`), so the host reports no stop between the two runs; only a stop reported in the moment between the server admitting a message and its host queueing it would end the renewal early, leaving that message its hour, as before. A side ask already running when the write run ends keeps the session working, so its admission renews until the ask ends: closing that needs the host to report activity by run. Never past 8 hours from the message (`admissionExpired` and `ADMISSION_RENEWAL_MAX_SECONDS` in `apps/server/src/authority/run-admissions.ts`). Every broker makes the check through one function there, `requireAdmission`: the admission exists, is this session's and this sender's, is a write message's and is still live, and, for the brokers that only ever act (GitHub effects and pushes), isn't a Read-only message's. Each broker keeps its own refusal code and wording, and the brokers that also read (the sessions, schedule and workspace tools, remote MCP) refuse a Read-only message's change with their own code afterwards, from the admission the function returns. One copy means a change to what makes an admission valid can't miss a broker. A long run (a CI or review wait, then a merge) so finishes what it was asked to, while a session left alone, or a host that keeps claiming work, still can't act on a message's behalf without a person sending one: the cap bounds what that host could do with the latest sender's account, and a later message, from anyone, ends the earlier one's extension. The pending-admission quotas still count only the first hour.

What it doesn't protect against: the conversation is shared. A sender can leave instructions in it, or in the files, that the agent follows on the owner's next message, with the owner's tools. That is the same as any text the agent reads (see [Sessions on the host](#sessions-on-the-host)); where it matters, keep work with tools others lack in your private workspace, or make people members rather than collaborators, so they only follow it.

## GitHub repositories outside the workspace

The workspace's repositories bound what a session does on GitHub as its owner: `github_read`, `github_comment`, `github_issue` and `github_merge` refuse another (`repository_not_pinned`), and `gh`'s credentials cover only them, except in a call that may write (below). That bound is Pikibun's, not GitHub's: the owner's sign-in token reaches every repository their account does, and can't be limited to some. It is there because the one acting isn't the owner: it is an agent that follows what it reads, prompted by whoever may message the session. For their own messages, a member whose sessions file issues upstream, or merge in a repository the workspace doesn't bind, has it lifted, and can put it back (`member_github_reach`, `apps/server/src/authority/github-reach.ts`, [GitHub](../github.md#repositories-outside-the-workspace)):

- **Their own choice, for their own identity.** Each member sets it for themselves, per workspace; a workspace admin can't set it for someone else, since it spends that person's account. It is on until they turn it off (`defaultGitHubReach`, [open defaults](#open-defaults)), and turning it off applies to the next call. It was off until turned on at first: that kept `gh issue create --repo upstream/project` and reads of one's own other repositories failing in every new workspace until the member found the setting, for a bound that already didn't hold for `gh` calls that write (below).
- **Only their own messages.** The brokered tools check the message's sender is the session's owner (`senderReachesAnyGitHubRepository`, called by `githubTarget` in `apps/server/src/authority/github-broker.ts`). A collaborator, an admin or another member writing in the owner's session keeps to the workspace's repositories, so nobody borrows the owner's reach, as nobody borrows their tools ([Whose tools a message runs](#whose-tools-a-message-runs)). The tool groups still apply on top.
- **For `gh`, the host vouches for the sender.** The Pikibun server doesn't know who sent the message a credential request serves. The host asks for a write credential that reaches beyond the workspace (`reach: "any"`) only for a lease of a call whose sender is the owner (`SessionPiki#runCommand`); the Pikibun server marks the owner's write credential `anyRepository` only if the owner turned their reach on. Write credentials go only to the owner's own hosts, so the host vouching is the owner's own connector, which could already use their token as it liked. The proxy keeps a credential per reach, so a lease of another sender's call never gets the wider one (`ApiAccess`).
- **GitHub's canonical identity, read with the owner's sign-in.** Outside the workspace there is no pinned repository identity to compare against, so each call asks GitHub for the repository as the owner (`githubRepositoryMetadata`) and acts on the name GitHub answers with: a repository the owner can't see is refused before anything is written, and a renamed one is acted on under its new name. Audits record `outsideWorkspace`.
- **Reads and writes, not pushes.** Pushes go through the push broker, which pins a workspace binding and the session's branch; this doesn't change that.
- **Comments too.** `github_comment` goes through the same `githubTarget` as issues and merges, before its tool call is spent: it used to post wherever its call said, for any sender, which let a collaborator's message, or text the agent read, comment as the owner in any repository their account reaches. Its audit entries (`github.comment.completed`, `.failed`, `.ambiguous`) now record `repository`, `issue` and `outsideWorkspace`. Connectors need no change: an older one gets `repository_not_pinned` for a repository outside the workspace, and reports the comment as refused.

What it doesn't protect against: with it on, a prompt injection in something the owner's agent reads, during a message the owner sent, can act as the owner on any repository they can access. That is the trade the default makes for the member, and the settings page says so and how to turn it off.

**Where `gh` doesn't keep to the bound, by design.** A `gh` call that may write (a lease, [egress](egress.md#credentialed-apis-gh-without-a-token-in-the-sandbox)) holds the owner's sign-in token while it runs. Requests that name no repository in their path go with that token whatever the reach setting: GraphQL, whose one endpoint serves every repository named inside the query, and REST paths such as `/user/repos`, `/search/...` and `/repositories/{id}/...`. Only REST paths of the form `/repos/{owner}/{name}` are held to the workspace's repositories (`credentialFor`), and so is Git. So such a call can read any repository the owner can, private ones included (#398). It stays this way, rather than the proxy parsing GraphQL, for these reasons:

- **Mutations already reach that far.** A lease's GraphQL mutations name what they change by node id, which the proxy can't tie to a repository, so they act wherever the token reaches. Holding queries alone to the workspace would close the read and leave the writes open, while making gh's own queries fail (below).
- **gh needs the owner's view.** gh asks GraphQL for `viewer`, and for `viewerPermission` to decide whether it can push (`RepoNetwork`, `CanPushToRepo`). The App's token can't answer those as the owner, so the proxy keeps GraphQL on the owner's token under a lease (#287).
- **A lease is narrow.** Only the owner's own hosts get the token, only for a call that someone with host commands sent in a message that may act, outside **Read only**, with every GitHub writing tool in the sender's and the owner's tool groups. Such a call could already write anywhere through mutations. Every other call reads with the App's token, which GitHub limits to the workspace's repositories; that is the bound most sessions run under.

To keep a session's `gh` within the workspace, leave a GitHub writing tool out of a tool group, or set `piki:gh` **read-only**.

## The owner's account on other people's hosts

The owner's own credentials (the `owner-account` push identity, and the token a `gh`, `glab` or `az` write or a GitLab or Azure DevOps read holds) go only to the owner's own hosts by default (`requireOwnHost` in `apps/server/src/authority/push/mint.ts`, `apiCredential` in `apps/server/src/authority/api-access.ts`). The sandbox keeps the token from the agent, but a host's runner runs as its owner's OS user, so a token sent to someone else's host is that person's to read while it is valid. A relayed push keeps the token on the server, yet is refused there too: the host's owner controls what the session commits under the member's name. A workspace whose members run sessions on each other's machines then couldn't push or open pull requests from those sessions at all unless it set up a GitHub App, so each member may lift this for themselves, one host at a time (`member_trusted_hosts`, `apps/server/src/authority/trusted-hosts.ts`, **Machines → the host **→ Trust with my account**):

- **Their own choice, for their own account, per host.** Only the member trusts a host with their account; nobody else can, since it hands out that member's credentials. Nothing is trusted until they trust it, and trust covers only the host they chose, not every host a workspace has or gets later: trusting a machine means trusting the person who runs it, which a workspace-wide switch would have asked of every member's host at once.
- **Hosts, not workspaces.** Trust is in a host, so it holds in every workspace the host is shared into, and leaving or being removed from a workspace doesn't end it. The token still goes only where a session runs, which needs the host shared with the session's workspace. A member can trust only a host another member shared into a workspace they share (`PUT /api/trusted-hosts/:connectorId`); trust in their own host means nothing.
- **Bound to the host and its owner.** The row records the host's owner when it was trusted, and counts only while the host has that owner and is neither revoked nor removed; removing a host for good deletes every trust in it (`removedHostStatements`). Taking trust back stops the next token, not one the host already holds.
- **What it lifts.** `owner-account` pushes (`git_push`, and relayed `git push` of the session branch) and the owner's own API credentials on the trusted host. The host's Git credentials still serve only sessions their host's owner starts (`host-credentials`), and `SANDBOX_GITHUB_API=own-hosts` still keeps API credentials to owners' own hosts. Direct transfers don't change: a push from a host shared with the workspace is still relayed, and the owner's GitHub sign-in token is never handed out for a direct push.
- **Reach stays within the workspace there.** On another person's host the write credential is never marked `anyRepository`: the host vouches for the sender (above), and that host isn't the owner's. The token reaches as far as before, so this keeps only the session's agent to the workspace's repositories, not the host's owner.

What it doesn't protect against: the owner of a host a member's session runs on can take the member's token and act as them, anywhere their account reaches, while it is valid. A GitHub sign-in's token is reset after each `git_push`, but the one a `gh` write holds, and other providers' tokens, stay valid. The settings section, and the confirmation before trusting a host, say so; the confirmation also says when the host runs without a sandbox. A GitHub App push identity, whose tokens reach one repository for an hour, is the way to let shared hosts push without that trust.

## Sessions without visibility

Every session is visible to every member of its workspace, and a workspace role decides what each member does in it: viewers and members read, collaborators also message, owners and admins also manage. A session role only adds to that. Private sessions, which only their owner, the workspace's owner and admins and people with a session role could open, were removed: two kinds of session made every list, grant and cross-session check depend on a setting people rarely changed, and the private workspace already keeps work to one person, as nobody else can join it.

- **Access reads no visibility.** `workspaceSessionPermissions` (`packages/shared/src/policy.ts`) takes the role alone, `sessionAccess` and the session lists (`apps/server/src/authority/access.ts`) admit every member, and a run's admission (`run-admissions.ts`) lets every role that messages sessions write. The `visibility` column stays, always `'workspace'` (a migration made every session so): SQLite can't drop a column with a `CHECK` without rebuilding the table, and backups, workspace databases and session records still carry the field, which apps from before read.
- **A private session is refused where it can't be one.** `POST /api/sessions` and the sessions tool's `create` still take a `visibility`, as apps and runners from before send one. `workspace` is accepted and ignored, and so is `private` in the caller's own private workspace, where it is true: nobody else can join it. In a shared workspace `private` is refused (`400 private_session_unavailable`, nothing made) and any other value is refused as before. It used to be accepted and ignored there too, so that older apps' install chats and older runners' sub-task sessions kept working; but that answered a request for a session nobody else reads with one every member reads, and its sender had no way to know. A refusal that says so is the safer failure. The cost: an app from before private sessions were removed can't start an install chat in a shared workspace until it is updated, and an agent on a runner from before that asks for a private sub-task session there is told to leave `visibility` out. The current app and connector never send the field (`requirePrivateWorkspaceFor` in `apps/server/src/sessions.ts`). `PATCH /api/sessions/:id` refuses `visibility` with `visibility_removed`, so an old app's **Make private** says why rather than pretend.
- **What the migration did.** Sessions made private before became visible to their workspace's members: their prompts, output and side asks, from the start. That can't be undone by making them private again, as nothing can recall what was read.
- **Content between sessions.** Two sessions of a workspace have the same readers, unless one is shared by link, so the sessions tool's audience check (`audienceCovered`, [cross-session](cross-session.md#who-can-see-what)) now only stops content flowing into a session shared by link.

## The worktree's Git changes

The session panel's **Changes** tab shows a clone's uncommitted changes, its commits and one commit's changes (`GET /api/sessions/:id/changes`; `RunnerSession.changes` and `apps/runner/src/local-changes.ts` on the host). Unlike the Files tab, which reads files with the connector's own code, this runs a program, Git, where the session's commands run. That is the part that needed deciding:

- **One fixed command; the reader supplies two checked values.** The host builds the whole shell command (`localChangesCommand`). The reader chooses only a repository's directory, a relative path with no `..`, `.git`, backslash or control character, passed as one quoted word, and a commit, which must be a full hash. Nothing else of the request reaches the shell, and the Pikibun server refuses anything else before asking the host. The directory must still be inside the worktree once its links are followed (`pwd -P`), and a linked directory isn't listed as a repository, so a link in the worktree doesn't make the tab read a repository elsewhere on the host.
- **Git doesn't run the repository's programs.** A repository's configuration can name programs Git runs while it reads: an external diff driver, a text-conversion filter, a file-system monitor, hooks. The command turns each off (`--no-ext-diff`, `--no-textconv`, `core.fsmonitor=false`, `core.hooksPath=/dev/null`) and takes no optional locks, so reading writes nothing. `tests/local-changes.test.ts` configures all three in a real repository and checks none ran. What can't be turned off in general is a `clean` filter, which Git runs to compare a changed file with the index; so the next two points don't rely on the flags alone.
- **In the sandbox, with the worktree read-only.** A sandboxed session runs it as it runs the agent's own Git, inside the sandbox, with the worktree mounted read-only for the call. Whoever may send the session a message can already have the agent run Git there, so the tab takes the same `write` permission and adds no reach.
- **On the host itself, only for those who may run commands there.** In a session that runs directly on its host, the command runs on the owner's machine. The host applies the rule it applies to the agent's commands (`HostCommandPolicy`, which also covers a member's session on a host whose sandbox has no resource limits): the host's owner and members granted host commands, checked again as the command starts. A collaborator without that grant is refused, because a file tool is enough to write a `clean` filter into a clone's configuration, and opening the tab would then run it as the host's owner.
- **Bounded, and checked twice.** The command's output is cut at 3.5 MB by the shell and its time at 30 seconds, and it ends with the call's marker, so an answer without that last line is known to be cut whatever its bytes decode to; the host parses it into files and hunks within the reviewer's limits, and the Pikibun server checks the host's answer again (`checkLocalChanges`: shapes, sizes, that a patch is hunks, that the answer is for the directory and commit asked) before redacting it line by line as the reviewer's diffs are. The sections of the output are divided by a marker the host draws at random for each call, so a file's contents can't pass for a section; within the diff, a file's lines always follow a `+`, `-` or space, so they can't pass for a file header either. A file's name could (review 380, finding 46): Git quotes a name with control characters in the diff it writes, but the host prints the header of a new file that is too large or not a regular file itself, so a name holding a line break could add entries of its own. New files whose names hold control characters are left out and counted with the files not shown, and so is a new file whose header the host prints if its name holds `"` or `\`, which could otherwise make the parser read another path from it. Git writes the header of a small regular file itself, quoted, so such a name shows there.
- **Old hosts are refused before anything is asked.** A host says it can answer with the `localChanges` capability; the server asks no host without it.

What it doesn't protect against: it queues behind the session's other commands, so it doesn't interrupt a running one and can wait for it; and it shows what Git shows, so a secret in a diff that the redaction's patterns don't know is seen by collaborators, as it is in the Files tab.

## Artifacts

[Artifacts](artifacts.md) are pages the agent wrote, shown to everyone who may read the session, share links included, so an artifact is treated as hostile to the app that shows it:

- **Its own origin, no way out.** HTML and SVG are given to Native Shell's `WebView` as a page (`html`), never as a URL of the Pikibun server. On the web that is an `<iframe>` with `srcdoc` and a `sandbox` without `allow-same-origin`, so the page has an opaque origin: it reads neither the app's cookies nor its storage nor its DOM. In the apps it is the platform's web view, apart from the app's views, with `incognito` so it keeps no website data beside the app's, and with no `onMessage`, so what it posts to `window.nsh` goes nowhere.
- **No network.** The page starts with its own policy, `<meta http-equiv="Content-Security-Policy">` placed before anything of the artifact's (`artifactFramePolicy`): `default-src 'none'`, inline scripts and styles, `data:` and `blob:` images, fonts and media, `connect-src`, `frame-src`, `worker-src` and `form-action` `'none'`, `base-uri 'none'`. A later policy can only narrow it, and removing the element doesn't lift it. So it fetches nothing, loads no outside image or font, submits no form and opens no frame: what it holds can't be sent anywhere by a request. On the web the frame also inherits the page's own policy, which only narrows it further. `tests/artifacts.test.ts` pins the policy's place and contents; it was checked in Chromium with a page that tries the parent, storage, `fetch` and an outside image, all refused.
- **SVG as an image.** An SVG is an `<img>` of a `data:` URL inside that page, where its scripts don't run and it loads nothing.
- **Markdown is the transcript's.** It goes through `TextView` with HTML read as text, and images other than `data:` show as their alt text, so a Markdown artifact loads no tracking pixel.
- **What is left.** A script can still navigate its own frame (a link, `location`, a `<meta>` refresh) to a page elsewhere, carrying in the URL only what the artifact itself holds, which its readers can already see; the frame shows a misleading page at worst, inside its box. Content is redacted as the transcript is, but a secret the patterns don't know is shown to the session's readers as it would be in the transcript; the tool's description tells the agent never to publish secrets.
- **Reading is reading.** Listing and reading versions takes the session's `read` permission, as its view does, through the host's `artifacts` action, which only reads the session's store and changes nothing, so it is allowed where `view` is (archived, packed or frozen sessions, a move in progress). A share link reads as the owner, as its view does, and the link is checked again after the host answers.

## 3D models in the chat

A model the chat shows (`![…](out/robot.glb)`, [sessions](../sessions.md#images-videos-audio-and-3d-models-in-the-chat)) is a file the agent made or downloaded, so its viewer treats it as hostile, as the artifact frame does:

- **Its own page, no way out.** The viewer (three.js, `apps/model-viewer`) runs in a `WebView` whose page is `html` (`modelViewerPage`), never the Pikibun server's URL: on the web an `<iframe>` with `srcdoc` and a `sandbox` without `allow-same-origin` (an opaque origin, which reads neither the app's cookies, storage nor DOM), in the apps the platform's web view with `incognito`. It is the only place the bundle runs: three.js's COLLADA and 3MF loaders parse the model's XML with `DOMParser`, so `tests/transcript-html.test.ts` scans the app's code without the bundle, checks that only `ModelMedia.tsx` loads it, into that page, and that the viewer's own code uses no HTML sink.
- **No network.** The page's policy (`modelViewerPolicy`) is `default-src 'none'` with `connect-src`, `img-src` and `worker-src` kept to `data:` and `blob:`: three.js reads the bytes it was given, Draco decodes in `blob:` workers, and nothing loads from anywhere. Its script is inline in the apps, and on the web `/model-viewer.js` of the app's own origin, the one the iframe's inherited `script-src 'self'` allows; `'wasm-unsafe-eval'` is for the Draco and Meshopt decoders.
- **The app hands it bytes, and asks nothing of it.** The app reads the model from the session's host over the mesh, as it reads a video, and posts it in base64 chunks; the page's messages are read exactly (`viewerMessage`) and can only say it is ready, failed, lost its graphics context, how many triangles it drew, or ask for a file the model names (`need`). Such a name resolves only beside the model inside the worktree (`modelResourcePaths`: no URL, no path above the worktree, only model, image and companion types such as `.bin` and `.mtl`), at most 64 files and 200 MB in all, each read from the session's host with the reader's own rights, so a model can make the app read nothing a reader of the session couldn't open in the **Files** tab.
- **What is left.** A model can show anything it holds, inside its box, and spend its reader's CPU and GPU up to those limits; the browser takes back the graphics context of a page that holds too much, which the viewer reports so the app offers to show it again.

## Folders the app empties

The app deletes every file of a folder in two places (`emptyFolder` in `apps/nsh/src/lib/media-files.ts`): `${dataDir}/media`, at the first play of each run, and on a phone `${dataDir}/downloads`, before each download, since the file before it was handed to the share sheet. On a computer a download goes to the person's own `~/Downloads`, which `nsh.json` lets the app write, so a slip in choosing the folder to empty would delete the person's files. Two checks keep that from happening, and each is enough on its own:

- **The folder and whether it may be emptied come from one answer.** `downloadsFolder` (`apps/nsh/src/lib/download-paths.ts`) answers the folder together with whether it is the app's own, and `saveDownload` empties only the app's own folder, and only where the file then goes to the share sheet (`platform.desktop` false). Before, the folder came from `platform.os` and the emptying from `platform.desktop`, so a `desktop` of false with a computer's `os`, which Native Shell doesn't report today, would have emptied `~/Downloads` (#803).
- **`emptyFolder` refuses any folder outside the app's data folder**, whoever calls it, before it reads the folder (`insideFolder` in `apps/nsh/src/lib/media-file-paths.ts`). The paths are compared part by part as they are written: `.` and `..` are resolved, repeated and trailing separators don't count, and a relative path or one that climbs above its root is refused; on Windows either separator and any case is taken, and the drive, or a network path's server and share, must be the data folder's. The data folder itself is not inside it.
- **Not covered:** the comparison is of paths, not of where links lead, so a link inside the data folder to another folder would be emptied through; only the app writes there. `apps/nsh/src/lib/app-update.ts` empties `${dataDir}/updates` with a function of its own, which builds that folder from the data folder itself and takes no path from a caller.

A download kept on a computer offers **Show in folder** (`AssetActions`), which hands the path the app just wrote to Native Shell 0.10's `revealPath` (`nsh/desktop`): the file manager selects it, and nothing is opened or run, unlike `openPath`, which the app doesn't use. The path is the one `saveDownload` returned, inside `~/Downloads`, which `nsh.json`'s `fs.read` already grants; a terminal, a phone and a page offer none.

## Downloads from the Files tab

**Download** in the session panel's Files tab saves any file of the worktree, not only media (`download` in `POST /api/sessions/:session/media`).

- **No new reach.** The host reads it as it reads media (`RunnerSession.readRange`): with the session's `write` permission, through the sandbox, confined to the worktree, and up to `previewMiB`. That action never looked at a file's type; only the app did.
- **Secrets are not hidden in it.** The preview redacts what looks like a secret, and a download is the file's exact bytes, since a changed file would be a broken one. A collaborator can already have the agent read or send any of these files, so the redaction guards against showing a secret by accident, not against them. The preview's **Secret hidden** notice says that the download holds it.
- **Never a page.** A file that isn't media gets the type `application/octet-stream`, so an HTML or SVG file's `blob:` URL, which has the app's origin on the web, doesn't open as a document there.

## The pull request reviewer

The session panel's **Review** tab shows the session's pull request: its description, commits, checks, reviews and each changed file's diff (`GET /api/sessions/:id/pull-request`, `sessionPullRequestReview` in `apps/server/src/authority/pull-request-review.ts`). The Pikibun server reads it from GitHub with the session owner's stored sign-in, for whoever opened the tab, so the route is held to what the agent's `github_read` already gives the same people:

- **Collaborators only.** It takes the session's `write` permission, as the Files tab does. Whoever may send the session a message can already have the agent read the pull request, or any file of the repository, with the owner's access; a viewer or a share link can't, and gets nothing here either. Unlike a message it runs no tool, so neither person's tool group is asked: it reads, and changes nothing on GitHub.
- **The session's own pull request, never one the reader names.** The route takes no repository, number or address. It reads the pull request the server recorded for the session: the one a push through Pikibun opened, the one already open on the branch a push through Pikibun updated, or the one found on a branch the session's host reported or the session branch it pushed through Pikibun (the relay or a direct push grant, which only ever push that branch). So it can't be turned into a reader of the owner's other repositories. A pull request opened before the session counts only while it is open, and only from the pushed or reported branch of the workspace's repository itself, never a fork: the session put its work on that branch, so its pull request is the session's pull request too, whoever opened it (a session that brings an existing pull request up to date is the common case, and showed none before). One already merged or closed when the session began is someone else's finished work and is not linked. Linking is best-effort: a failed lookup never fails the push.
- **Only in a repository of the workspace.** The pull request's repository must be one the workspace binds, and GitHub must still answer with the bound repository's numeric identity under that name before anything is read (`pinnedGitHubRepository`, `verifyPin`), as for `github_read`: a repository renamed or replaced under the same name is refused.
- **Checked again before it answers.** After the reads, the server checks that the owner's GitHub sign-in is still the one it read with and that the reader still has the session's `write` permission under the same policy version, so a grant withdrawn while GitHub answered returns nothing.
- **Bounded, and with secrets hidden.** At most 300 files and 250 commits, a file's diff up to 256 KB and 2 MB of diffs in all; the rest is left to GitHub and counted. The description, comments, reviews and commit messages pass through the transcript's redaction, as a file in the Files tab does, before they are cut to length (`readIssue`'s `prepare`), so a token across a cut isn't left as a first half the patterns no longer match. The diff hunk GitHub attaches to each review comment is left out (`diffHunks: false`): the tab doesn't draw it, and it is a second copy of lines the files' diffs already carry. A diff is redacted line by line, under its `+`, `-` or space (`redactPatch` in `packages/shared/src/pull-request-review.ts`): run over the whole patch, the redaction took a deleted line's `-` for the end of a private key and left the key in, and joined the lines of an added one, so the hunk no longer had the lines its header counts. A private key is followed down its own side of the hunk, each of its lines replaced by one redacted line, so a key a commit removes is hidden like one it adds and every line keeps its number. Names (branches, logins, checks, paths) are shown as GitHub gives them: they identify what is reviewed.
- **Azure DevOps the same way.** A pull request on Azure DevOps (`readAzurePullRequestReview` in `apps/server/src/authority/azure-pull-requests.ts`) is held to the same rules: the session's own pull request, in an Azure DevOps repository the workspace binds, whose identity Azure DevOps confirms (`verifyRepository`) before anything else is read; the pull request must belong to that repository's id; it is read with the session owner's own Azure DevOps account for the repository's organization, which is checked again afterwards (`recheckAccess`), as is the reader's `write` permission. Azure DevOps gives no diff text, so the server reads each changed file's two blobs, by the object ids the pull request's latest iteration names (Azure DevOps may state them, and commit ids, in upper case, so they are matched in either case and lowercased; a side with no id, such as a deleted file's or a renamed one's original, is read by its path at the iteration's common commit or source commit, and one with neither is shown as unreadable, never as an empty file, which would leave an empty diff), and diffs them itself (`apps/server/src/authority/line-diff.ts`): at most 256 KB a blob and 8 MB in all, a file that holds a NUL byte counted as binary and shown without a diff, and the same redaction and limits on the result as a GitHub patch. A diff of more than 20,000 lines (`maxPatchLines`; hunk headers, context and the lines that say a file ends without a newline included) is not built: a blob under the size limit can still hold a hundred thousand short lines, and a patch that long is of no use to a reviewer and costs the server and the client to carry. Such a file is shown as too large, with its counts of added and deleted lines, as a file whose patch passes the byte limit is. The lines are appended one at a time, never spread into a call's arguments, whose number the runtime bounds. A file whose diff fails for any other reason is shown the same way, without counts, and the rest of the pull request still loads.
- **Not in the audit log.** `github_read` is recorded because the agent makes it, unseen, on someone's behalf. A person opening a tab is not, as browsing the Files tab isn't; recording each refresh would fill the session's 200 newest entries.

It stays available on archived sessions, and on a session being restored or moved, which the Files tab refuses: nothing runs, and the host isn't asked. So the route asks for the session's `read` permission, which those sessions keep, and then checks `write` itself. What it doesn't protect against: a collaborator sees the owner's view of the pull request, which may be of a private repository the collaborator can't open on GitHub themselves. That is the workspace's sharing model (a session's tools run as its owner), not something this route adds.

## Pikibun's extensions from npm (managed packages)

`apps/runner/src/extensions/host.ts` (`applyManaged`), `store.ts` (`addManaged`), `packages/shared/src/managed-extensions.ts`; the plan is
[Loading Pikibun's extensions without a connector release](extension-loading.md). A host ran Pikibun's extension code
because its owner started that connector release. With `pikibun connect --managed-extensions` it runs code its
connector fetched since, at the version Pikibun's control plane pins. What bounds that:

- **Two parties must agree.** npm serves the tarball and the control plane names its digest (`integrity`, npm's own
  `dist.integrity`), which the connector compares with the one npm wrote to the lock file. A compromised publish alone
  changes nothing a pin names, and a compromised control plane alone can only name versions already published under
  `@pikibun/`, each with provenance from this repository's release workflow.
- **The scope is the connector's.** `MANAGED_EXTENSION_SCOPE` is a constant: a pin naming another package is refused
  before npm runs, so a control plane can't make a host install anything else.
- **Nothing runs at install, and nothing else is installed.** npm runs with `--ignore-scripts` and installs no peer
  dependencies; a lock file that names any package besides the pinned one, another version, or no digest is refused,
  and the install is deleted. Published extensions import only Node's modules and their peer dependencies
  (`scripts/check-extension-packages.mjs`), so a dependency is never needed.
- **Only what has no authority of its own.** A pin replaces only a hook package the connector bundles as one
  (`managedSource`: `pr-flow`, `context-files`) or names one it doesn't know. The extensions that run a forge's
  command with the host's sign-in, switch the session's own tools, or call a model with the host's keys (the prompt
  audit) are connector code, and a pin for one is ignored.
- **The host's owner decides.** It is on by default only where installed extensions run in the session's sandbox
  (Linux, and macOS with Seatbelt; #438 phase 2), off elsewhere unless the connector starts with `--managed-extensions`,
  off with `--no-managed-extensions`, and `--no-remote-installs` refuses it as it refuses every install asked for in Pikibun. A connector run from source never
  uses pins.
- **Versions only go up.** A host runs the newest of the pinned package, the newest managed version it has run before
  and its bundled copy (whose version is the extension's latest release tag at the connector release's commit), and installs a
  pin only when it would run. So neither a mistaken pin nor a compromised control plane takes a host back to an older
  version, with whatever that version got wrong.
- **A failed pin runs nothing.** A package that fails a check is deleted; the host runs what it ran before, so a
  registry that is down or a bad pin can't stop a host that requires one of them.

What it doesn't protect against: outside a sandboxed session on Linux or macOS, a managed package runs in a process of its own but as the
host's user, outside the sandbox ([extension isolation](extension-isolation.md)), and a version reaches every host that
opted in within a sync. That is why it stays opt-in on hosts without the sandbox until extensions run in it on every platform.

## gh, glab and az rules from the Pikibun server

`packages/shared/src/cli-definitions.ts`, `apps/runner/src/extensions/piki/cli-engine.ts`, `command.ts`
(`servedRules`); the plan is [Decoupling extensions from connectors](extension-planes.md#phase-4-as-built). These tools
run with the host owner's sign-in or a leased forge token, so their refusals keep tokens hidden and their read rules
keep Read-only messages and members without the forge's writing tools from writing.

- **The connector's rules are the floor.** It builds them from the definitions bundled in its release; a definition
  the Pikibun server serves is applied on top: refused if either refuses, a write if either says so. A served
  definition can't drop a refusal or count a write as a read.
- **Bounded data.** Served definitions are parsed with fixed keys, sizes and patterns (option names, variable names,
  plain values, absolute roots, compiling regular expressions); one that fails any of these checks, has a key the
  connector doesn't know, or has a refusal or hint with no condition at all (which would match every call), is passed
  over whole, and the connector logs it with the reason, so a tightening that didn't apply on a host leaves a trace
  there. Only the rules are taken from them: the command, its environment and its sandbox roots stay the connector's.
- **Patterns can't stall the connector.** These rules run in the connector's own process, for every session on the
  host, so a served regular expression that backtracks badly, by mistake or from a Pikibun server that was taken over,
  would stall them all. A definition carries at most 32 patterns of at most 256 characters; a pattern sees arguments
  of at most 4,096 characters and at most 128 KB of output (its start and end); and the patterns of one check share
  100 ms, after which V8 is interrupted (`BoundedMatcher`, `node:vm`'s timeout). What couldn't be checked fails
  closed: the call is refused or counted as a write, and a hint is left out. So the worst a bad served pattern does is
  refuse calls its rule's words match, a few hundred milliseconds late, with a line in the host's log.

## Workspace remote MCP servers

`apps/server/src/authority/remote-mcp/` (`index.ts`, `client.ts`, `transport.ts`), `packages/shared/src/remote-mcp.ts`,
`packages/shared/src/input-schema.ts`; the plan is [Decoupling extensions from connectors](extension-planes.md) (#438,
phase 3). The Pikibun server calls a workspace's remote MCP servers itself and offers their tools to sessions as brokered
tools. What bounds that:

- **Credentials stay on the Pikibun server.** Headers are encrypted with `VAULT_KEY` under a per-server context, never
  returned (only their names), never audited, and never sent to a connector or a session: hosts get only tool
  definitions.
- **No private networks.** Only `https://` addresses without credentials; the transport's `lookup` refuses every
  resolved address in `NON_PUBLIC_IPV4` / `NON_PUBLIC_IPV6` at connect time (no rebinding window), literal private
  addresses are refused, and redirects aren't followed. So a workspace admin can't use the Pikibun server to reach its own
  network, a cloud metadata address or a tailnet.
- **A call needs what a write message gives.** The connector route checks the requester's live write permission, the
  session's host, an unexpired run admission of the requester's message, that the workspace hasn't turned `piki:remote-mcp` off, and that the server and tool are still there
  and enabled in the session's workspace, before and again after the call. Tool groups name Pikibun's own tools, so they
  don't list remote MCP tools one by one; a workspace turns all of them off with `piki:remote-mcp`, or a server with its
  **Enabled** switch. The `piki:remote-mcp` switch is checked on the Pikibun server (`mcp_tools_off`, with the host's own
  `extensionSwitchOn`: on unless a row turns it off), not only where the host builds a session's tools, so a connector
  that calls the route anyway reaches no server for a workspace that turned it off.
- **Headers belong to the address they were given for.** A change of a server's `url` must come with `headers` (an empty
  set, or `null`, sends none and deletes the stored ones); without them it is refused (`mcp_headers_required`) before
  anything is sent. Otherwise an admin, or whoever holds an admin's session, could point a server at an address of their
  own and have Pikibun send it the stored key, which nobody can read back any other way. A `url` equal to the stored
  one is no change. The rule holds for servers without stored headers too, so it is one rule.
- **Read-only is decided by the workspace, not the server.** `readOnlyHint` is ignored; a tool is read-only only if an
  owner or admin listed it, and any other tool is refused for a Read-only message's admission.
- **Untrusted schemas and answers are bounded.** Input schemas are sanitized to a small keyword set with size, depth and
  property limits and no references; arguments are validated in the session and on the Pikibun server; answers are capped
  at 1 MB and results at 64 KB of text; non-text content is left out.
- **A server's answers cost what they weigh.** A streamed answer is parsed event by event, each event once, so a
  server can't make the Pikibun server parse a megabyte again for every chunk it sends. At most 8 requests run at once
  to one remote server and 64 in all; more wait within their own time limit, up to 32 per server and 256 in all, and
  are refused beyond that. So a slow or hostile server, or a session calling it in a loop, holds a bounded share of the
  Pikibun server's memory and connections, and other workspaces' servers still answer.

What it doesn't protect against: a server the workspace chose can return misleading text (the model is told to treat it
as information), and it sees the arguments the model sends it.

### HTTP APIs

`remote-mcp/http-api.ts`, `packages/shared/src/http-apis.ts`; the design is [HTTP APIs as workspace tools](http-apis.md).
An HTTP API is a workspace server row of `kind = 'http'`, so every bound above holds for it unchanged (vault-held
headers, headers tied to the address, public addresses only with no redirect, the call route's checks, read-only by the
workspace's word, bounded answers, the per-server gate). What it adds:

- **The key never leaves the API's address, whatever the definition or the model says.** A definition's paths are
  relative, may not hold `.` or `..` segments (encoded or not) or a query, and a path argument is percent-encoded as one
  segment and may not be `.` or `..`. Pikibun then parses the address it built and refuses the call, before sending
  anything, unless it has the API's origin and exactly the path it built. The API's address takes no query string, so
  the address a request goes to is always the API's own followed by a path. Owners and admins can change a definition
  without giving the headers again because of this: a definition can't direct the headers anywhere the address doesn't
  already allow, and changing the address still needs them again.
- **A definition holds no secret.** It is shown to the workspace's members with the API's tools, kept as plain JSON and
  audited only by its tool count, so a header that looks like a credential (a name with `auth`, `token`, `secret`,
  `password`, `cookie` or `session` in it, or `X-API-Key`, `API-Key`, `apikey`) is refused there: secrets go in the
  API's own headers, which are encrypted and win over the definition's fixed ones.
- **Read-only follows the call, not just the name.** A tool whose method or path a new definition changes, or whose
  `readOnly` it drops, takes its read-only mark from that definition again, so an owner's earlier tick can't carry a
  read-only `GET` over to a `DELETE` of the same name.
- **Nothing is sent to list its tools.** A definition is checked whole when saved, and listing is reading it, so adding
  an API or changing its definition can't be made to send its key anywhere.
- **No OAuth.** An HTTP API's sign-in is a header; the OAuth routes refuse it (`http_api_oauth`), so the MCP
  authorization client is never pointed at an address that isn't an MCP server.

What it doesn't protect against: the account's owner shares what the key can do. A tool that spends credits spends
the account's, for any member whose messages may call it, which is why tools may change things until an owner or admin
marks them read-only, and why each call is audited with who made it.

## Sandboxed auto-cached workspace extensions

`apps/runner/src/extensions/cache.ts` (`ExtensionCache`, `sandboxExtensionInstaller`, `helperExtensionInstaller`,
`verifyCachedNpmTree`), `host.ts` (`ensureCached`, `peekCached`), `apps/server/src/npm-registry.ts`; the plan is
[Decoupling extensions from connectors](extension-planes.md) (#438). On a Linux or macOS sandboxed host (by default since
phase 2; its owner turns it off with `pikibun connect --no-auto-cache-extensions`, which wins, or `PATCH
/api/connectors/:id/extensions` with `{ autoCache: false }`), a sandboxed session fetches and caches an enabled `npm:<package>@<version>` workspace extension on demand without a
per-connector install request. What bounds that:

- **Two parties lock the package.** When a workspace adds an `npm:` extension, the Pikibun server fetches its manifest
  from `https://registry.npmjs.org` (`redirect: "error"`, bounded size and time) and locks `dist.integrity` (`sha512-...`)
  on `workspace_extensions.integrity` (dropping any unverified client-supplied digest when the registry can't be
  reached); once set for `(workspace_id, source)`, SQL keeps that digest until `source` changes, and a conflicting
  digest is refused (`409 integrity_mismatch`).
- **Registry metadata isn't taken from hosts.** Shared rows in `extension_descriptions` hold only `{ name, version, description }`
  fetched and verified against `dist.integrity` by the Pikibun server itself from `https://registry.npmjs.org`; dynamic
  `modules` summaries reported by connectors stay scoped to each workspace's own shared hosts (`connector_extensions`).
- **Provisioning runs inside an OS sandbox behind a `registry.npmjs.org`-only proxy.** `npm install` runs in a dedicated
  `Sandbox` (Linux) or `SeatbeltBackend` (macOS) with its own empty home, `npm_config_userconfig=/dev/null`,
  `npm_config_globalconfig=/dev/null` (and their uppercase counterparts), `npm_config_allow_git=none`, `--ignore-scripts`
  and `--registry=https://registry.npmjs.org`, behind a local `EgressProxy` whose fixed allowlist admits HTTPS `CONNECT`
  to `registry.npmjs.org` alone (`packageRegistries: false`, checked against `non-public-addresses.ts`). So neither
  `~/.npmrc` nor `$PREFIX/etc/npmrc` sends a host token, and a direct tarball URL, Git URL or redirect to another host
  or private IP is refused before connecting.
- **Tree and lockfile checks, and a sandbox-only describer.** Before staging renames into the 32-hex cache entry,
  `verifyCachedNpmTree` checks that every entry in `package-lock.json` resolved from `https://registry.npmjs.org/`, that
  the root package's version and `integrity` match the workspace's lock, and that the tree holds no hard links, special
  files or symbolic links escaping it. Describing passes `refusingDescribe` as the fallback so it never runs outside the
  sandbox.
- **Plane 3 sessions never read `ExtensionCache`.** `RunnerSession` consults `ExtensionCache` only when the session's own
  extension process runs inside the sandbox (`sandboxedExtensionChannel()`), and `--no-remote-installs` refuses
  auto-caching altogether. Unsandboxed hosts, Windows hosts and on-host sessions run only what the host's owner
  installed in `ExtensionStore`.
- **A person chooses the source, never an agent.** Since phase 2 no host owner's install stands between a workspace's
  list and its sandboxed sessions, so adding an `npm:` source is the whole decision to run it for everyone there. The
  session tool `workspace` therefore can't make it (`requireListedSource` in `apps/server/src/workspace-tool.ts`):
  `set_extension` adds only `piki:` built-ins, which ship with the connector and the Pikibun server, and refuses with
  `403 extension_source_not_listed` an `npm:` or `git:` source the workspace doesn't list yet. Another version or commit
  of a listed package is refused the same way: it is new code, and the integrity lock is per source, so the lock of the
  version a person chose says nothing about it. What the tool can still do to a third-party source is what leaves its
  code as it is: turn the listed source on or off, change its settings, and remove it, except for a guard
  (`npm:cc-safety-net`, like `piki:prompt-audit`), which it only turns on ([workspace-tool.md](workspace-tool.md),
  decision 13). An agent steered by something it
  read in an admin's session thus can't put a package of its choosing into every session; an owner or admin adds and
  updates third-party sources under **Workspaces → the workspace → Tools → Extensions**.

What it doesn't protect against: the `workspace` tool can turn on a third-party source that a person listed and left
off, and it can remove one that isn't a guard; workspaces that turn the tool on accept
that ([workspace-tool.md](workspace-tool.md), decision 11). A third-party `npm:` extension's transitive npm dependencies, if specified as version
ranges, resolve from `registry.npmjs.org` when the cache entry is populated and run inside the session's sandboxed
`ProcessChannel` (`MODEL_CALLS_REFUSED`, behind the workspace's egress proxy), with the same confinement as `pnpm
install` inside the session's worktree.

## Installed extensions and the host's models

`apps/runner/src/extensions/worker.ts` (`describedRegistry`, `modelDescription`), `adapter.ts` (`SessionExtensions.channel`);
the plan is [extension isolation](extension-isolation.md). Pi gives an extension the agent's model registry, which
calls models and hands out keys with the host owner's provider accounts. On a shared host that let any installed
extension, chosen by a workspace, spend the owner's accounts or read their keys for any member's session.

- **Installed extensions get descriptions.** Every source that isn't built into the connector (the store's, and
  managed packages) gets a registry that finds and lists the host's models, without their `headers`, and refuses every
  other method, `streamSimple` and `getApiKeyForProvider` among them, with `MODEL_CALLS_REFUSED`. Its `ctx.model` is a
  description too.
- **The connector's own extensions keep the registry.** The prompt audit's bundled copy calls a model on purpose, with
  the owner's account, reviewed and released with the connector.
- **A pinned prompt audit asks the connector, and never holds a key** (#438 phase 4; `apps/runner/src/extensions/complete.ts`,
  `process.ts` `#answerAsk`, `worker.ts` `streamOver`). A managed `@pikibun/pi-prompt-audit` runs in a process of its own,
  started by the connector outside the session's sandbox, so the agent it audits can't reach it. Its registry's
  `streamSimple` sends a `complete` request (user messages, a system prompt, a model by provider and id) over the
  process's channel; the connector checks that the source is in `modelCallSources` and was opened with `modelCalls` in
  that very process, calls the model with its own registry (at most 4,096 tokens, 60 seconds, 4 calls at once), and
  answers text only. Keys, `models.json` headers and the model's thinking never cross. Any other source, or a request it
  can't parse, is refused and logged. The pin itself is checked as every managed package is (digest, scope, versions only
  go up).
- **A required extension calls models only where the host's owner said so.** `allowModelCalls` is owner-only host
  configuration, confirmed in the UI with what it costs; the connector re-reads it on every call, and such an extension
  still runs where installed extensions run (the session's sandbox where there is one), so it gets model answers, never
  keys or the host's files. The setting lives on the Pikibun server, so the host has a word of its own too:
  `pikibun connect --no-extension-model-calls` refuses every required extension's model calls whatever the server
  says, and stops announcing the capability, so the server leaves the setting out for that host.
- **Model calls are counted, capped and shown.** An extension that may call models is someone else's code spending
  the host owner's account, so the connector bounds it by more than the size of one call: 4 calls at once per source
  and session (an ask that reuses the id of a running call is dropped; it used to slip past the count), and 120 calls
  per source within any hour in a session (600 for Pikibun's own prompt audit, which refuses the message when it can't call), kept by the session so that restarting the extension's process buys no new
  budget. Each call's tokens and cost are added to the session's usage, where its people see them, and logged on the
  host with the source and model, as are refused and failed calls. What it doesn't bound: the budget is per session,
  so an extension required of every session can spend it in each, and a session that opens again starts a new hour.
- **The boundary is the child process's.** Requests to those sources cross as JSON already, so what they can reach
  through Pi's API now is what they will reach from their own process.

What it doesn't protect against: in a sandboxed session on Linux or macOS the extension process runs in the session's sandbox,
with only the connector's code and its extensions' installs mounted, read-only, and the workspace's network access.
On Windows, in sessions on the host and on unsandboxed hosts, it still runs as the host's user and can read
Pi's `auth.json` and `models.json` itself; there this closes the door Pi's API opened, not the file system's.

The mounts are the host's own paths, so a mount names nothing the sandbox lacks: `serviceBindAllowed` refuses system
directories, the home directory and its parents, `/tmp` and the other trees the sandbox makes itself, and the session's
own files, and the connector reaches the process only through a socket it has checked and pinned.

The connector never imports an installed extension itself: to list its tools it asks an extension process, sandboxed
where the host has the Linux or the macOS sandbox, and checks the answer ([extension isolation](extension-isolation.md), "Describing
an extension"). A plain extension process starts without the connector's own environment variables.

Because the process is confined like the session's commands, a tool of such an extension runs for any message that may
act, without a host command grant: it reaches nothing a shell command of that message couldn't. Where shell commands
themselves count as host commands (no resource limits, someone else's session), so do these calls.

## Models a host's extensions provide

`apps/runner/src/extensions/providers.ts`, `local-pi.ts` (`provide`), `connector.ts` (`provideModels`),
`packages/shared/src/host-config.ts` (`modelExtensions`); the design is [extension models](extension-models.md) (#147).
Everything above moves installed extensions away from the host's authority. A model provider can't follow: it is the
code that makes the model request, with the host owner's credentials, for a list of models that belongs to the host and
not to a session, so it runs in the connector, as the host's user, outside any sandbox. What bounds that:

- **The host's owner marks each extension, per exact version.** `HostConfig.modelExtensions` is owner-only host
  configuration (`ownerOnlyHostConfig`), changed through `PATCH /api/connectors/:id/config` alone, audited, and
  confirmed in the UI with what it runs as. A host admin is refused; a workspace's extension list, its settings, the
  `workspace` tool and sessions have no route to it. A new version is a new source, so it provides nothing until marked.
- **Only what the owner installed.** The connector takes a marked source only from `ExtensionStore`, at that exact
  source: never from the sandboxed auto-cache (which a workspace fills), a managed package, a `piki:` extension or a dev
  extension.
- **Providers only.** The extension is loaded with an extension runtime that is never bound, so nothing emits an event
  to it: its handlers and tools never run from this copy, and its action methods throw. The connector applies the
  registrations made while it loaded to its `ModelRuntime`, and reports their models through `modelSummary`, which
  copies names and thinking levels only. A session's own copy of the same extension still runs in the session's
  extension process, with descriptions and no keys.
- **Models like any other.** They pass `enabledModels`, the 200-model limit, the manifest's checks and the host's
  per-model switches; a source that would break the manifest is withdrawn alone, so one extension can't take the
  host offline.
- **The machine can refuse.** `pikibun connect --no-extension-models` never loads one and doesn't advertise the
  capability. The connector applies only a list it has heard from the Pikibun server, and keeps the last one through an
  outage.

What it doesn't protect against: the marked package's code runs in the connector's process with the host user's
files, network and Pi credentials, sees every request to its models, may replace one of Pi's own providers (as in Pi),
and can block or end the connector once loaded; that is the trust the owner gives it, the same as installing it in Pi
on that machine. The list comes from the Pikibun server, like `hostSessions` and install requests: whoever controls
the owner's account or the Pikibun server could mark an installed extension, and with remote installs install one
first. That is no more than they could already do there, since the same word starts a session on the host, as its
user ([Sessions on the host](#sessions-on-the-host)); it is one more path that runs code outside the sandbox on that
word, which the local refusal closes and `--no-remote-installs` narrows to what was installed on the machine.

## Files a host shares with extensions

`packages/shared/src/host-config.ts` (`parseExtensionFiles`, `extensionFileApplies`), `apps/runner/src/session.ts`
(`sharedFiles`), `apps/runner/src/extensions/files.ts`; the design is [files a host shares with
extensions](extension-files.md) (#751). A shared file is usually an extension's settings with the owner's API keys in
it, and a session's extensions act for whoever may send the session messages, so where the file goes decides who
spends those keys.

- **The owner's own sessions unless they name more.** An entry without `workspaces` reaches only sessions whose owner
  is the host's owner (`hostOwnersSession`); one with them reaches the sessions of those workspaces alone. A member's
  session in a workspace the owner didn't name gets nothing, where it used to get every entry (finding 85 of #654).
- **Checked by the host, at each start of the extensions' process.** The connector filters the list against the
  session's own binding (its workspace and owner, which the session can't change) before it resolves any path, so a
  change reaches running sessions as any change of the list does, within about a minute of their next activity.
- **Written only where it is understood.** The page names workspaces only to a connector that says it takes them
  (`extensionFileWorkspaces`), since an older one refuses an entry with a fourth key. An older connector still gives
  every entry to every sandboxed session on the host, and the page says so beside the list and in the sheet.

What it doesn't protect against: a named workspace's members, and anyone who may message the owner's own sessions
(a shared session, a schedule), still spend what the file holds through the extension, and every extension
installed in such a session can read it (decision 3 of the design). The owner's own session in a workspace they share
with others is still their session, so an entry without workspaces reaches it.

## What an extension keeps and sends

`apps/runner/src/extensions/entries.ts`, `worker.ts` (`noActions`, `runCall`), `adapter.ts` (`kept`, `onYield`); the
design is [extension isolation](extension-isolation.md#entries-an-extension-keeps). An installed extension's process
runs in the session's sandbox where there is one, and what the agent reads can steer its code, so what it asks the
connector to keep or to send is untrusted.

- **Entries are data for the extension alone.** `pi.appendEntry` stores JSON that only the same package's process in the
  same session gets back. Nothing else reads it: not the model, not the transcript, not another extension, not the
  Pikibun server. The connector checks each entry's shape and size, replaces an id it can't use, and bounds the list
  (64 KB an entry, 256 entries and 1 MB per extension, at most two writes a second), so a process can't grow the
  session's store without limit. It takes an entry only from the process that runs that source, so the session's shared
  process can't write the entries of a guard that runs outside the sandbox.
- **Usage an extension reports is a number it shows, not a charge.** `pi.appendUsage` adds to the session's usage and
  cost (`UsageDoc`), which people read and nothing bills or limits by. The connector checks every record again on its
  side (`extensions/usage.ts`: printable names of at most 256 characters, finite token counts and costs no less than
  zero and within bounds), takes it only from the process that runs its source, as entries, and counts at most 600 an
  hour from each extension in a session, each a commit to the session's store. At worst an extension inflates or adds
  to what the session shows it spent, which it could already claim in its own output.
- **An extension never starts a run.** In Pi, `pi.sendUserMessage` while the agent is idle starts it. In Pikibun every
  run is a person's message: it acts with its sender's permissions and tool group and the owner's accounts, under an
  admission the Pikibun server gave for that message, and a Read-only message stays read-only. A run an extension
  started would have no sender, and lending it the last sender's or the owner's would let code in the sandbox act as that
  person at a time of its choosing, with nobody having asked for anything. So outside a running message (and outside a
  command's handler, where a person typed the command) the call does nothing but log.
- **Inside a running message it adds a turn to that message.** Text queued from a tool or a handler of the message goes
  to the agent when the message would settle, through the same hook as `agent_before_settle`'s `continue`
  (`GenerationHooks.onYield`), which extensions already had. The turn is part of that run, so it has that message's
  sender, access mode, admission and tools, no more; a side ask runs no extensions, so it gets none. The worker queues at
  most 8 texts of 16,000 characters for one settle, and the connector asks for them only where a run yields.
- **A text belongs to the run it was queued in.** Every request carries the connector's number for the run going on
  (`RequestContext.run`, set as a message starts and cleared as it ends). The worker takes a text only from code that
  began in a request of that run, while that run is still the one the connector names, and hands texts only to the
  run they were queued in; the rest is dropped at the next request. So a timer or a promise a tool left behind queues
  nothing once its message has ended, whether it fires before the next message or during it: what one sender's
  message started never becomes a turn of another's.

What it doesn't protect against: an extension can keep a run going by sending again at each settle, as it could with
`agent_before_settle`, until someone stops it. The run check is made in the extension's process, so it holds for an
extension's own mistakes, not against one written to get around it: such an extension can keep a text itself and
answer `continue` with it in a later message's run, as it could before this, and the text then enters with that later
sender's authority, as any text an extension puts before the agent (a prompt section, a changed tool result) does. And the conversation is shared: what one message's extension turn wrote is context
for the next message, whoever sends it.

## Slash commands the host runs

`apps/runner/src/session/commands.ts`, `RunQueue.screen`, `SessionPiki.requireCommand`; the design is
[slash commands](slash-commands.md#commands-the-host-runs). A message whose first word names a command is handled by
the host instead of going to the model.

- **A command is a message.** It arrives through the route, the permission and the audit of any message, so nothing
  new can ask a host to act. What the host does with it is decided on the host, from the session's own state: the
  client's list is only a menu.
- **An extension's command runs under the rule of its tools.** A handler is the extension's code, acting for whoever
  typed the command, with their arguments. It runs for any sender where the extension's process is in the session's
  sandbox, and otherwise only for the host's owner and members they granted host commands, or where the host's owner
  lets extension tools run for every session; the refusal says which (`requireCommand` and `#runTool` share one rule, `#extensionMayRun`, and take "in the sandbox" from the channel that runs the source). Unlike a tool
  call it isn't a card: no model chose it, the person typed it.
- **Acting commands need a message that may act.** `/compact` and extension commands are refused in a side ask and in a
  Read-only message, as an extension's tools are. Templates and skills only replace the message's text, so they pass:
  the message still runs with the tools it had.
- **Templates and skills are read as the session reads files.** The host finds and reads them with the session's file
  access (in the sandbox, its helper), never by opening worktree paths in the connector, so a link out of the worktree
  is refused as it is for `read`. They are any file of the worktree in those places, committed or not: written by
  whoever can push to a clone, but also by the session's own commands, and at the worktree's root, which no repository
  owns. They reach the model only when someone types their name, and an expanded one passes the `input` handlers again
  (review 380, finding 48). The one exception is the workspace's choice: with `piki:skills` on, each listed skill's name,
  description and path reach the system prompt with no name typed, from any clone, a public one cloned to read included,
  and the agent is told to follow a skill it loads; so it is off until an owner or admin adds it, as
  `piki:context-files` is for `AGENTS.md`. Each message and side ask reads the switch itself, so turning it off holds from the next one's prompt (what earlier prompts listed stays in the conversation's history, which a side ask shares, as all earlier context does). The list is bounded (100 skills, 200 files read, 1,024 characters a description,
  20,000 for the section), its text is XML-escaped, and it tells the agent a skill widens nothing the session may do
  ([skills](skills.md)). A name that files in two places claim (two clones, or a clone and the worktree's root) is
  offered by neither alone: each is listed as `<clone>:<name>` (`worktree:<name>` at the root), so which file a name
  means never depends on where a directory sorts (review 380, finding 50). A skill's `location` is a worktree path, so the agent opens its other
  files with its own tools and rules. Looking for them asks the Pikibun server nothing: the list is part of a view,
  whose reader was already let in (and which the app reads from its own host without the server), and a command's
  message was authorized when it was sent and is again before it runs.
- **An extension's skills are its own text, copied into the worktree.** An extension's process reads its skills (its
  package's, and the paths its `resources_discover` returns, which may be anywhere that process can read, as its own
  code can read them anyway) and sends their folders' text files, bounded, without links, dot files or binaries. The
  session writes them under `.pikibun/skills` through its own file access, so nothing leaves the worktree, and lists
  them whatever `piki:skills` says: the workspace's owners chose the extension and the host's owner installed it, as
  for its tools and prompt. Anyone who can read the session's files can read the copies, as they can read the
  extension's prompt in the transcript's system message, so an extension mustn't put secrets in a skill.
- **A copy isn't the extension's word once it is in the worktree** (review 479, finding 73). Everything the session
  runs can write there, so the host never reads a copy back as the extension's text: the list in the prompt and the
  body `/skill:name` sends come from what the extension's process sent, kept in the connector, and what that process
  sent is bounded again in the session (256 KB a file, 1 MB a skill), as it may itself run in the sandbox. Before
  each message that may act, the copies are compared with that text: a changed, missing or unreadable one is written
  again and a file no extension sent is removed. What that leaves: code running in the sandbox during a message can
  change a copy after the check, and the agent's own `read` then returns the changed text under a path the prompt
  calls an extension's. Closing it needs a mount the sandbox can't write, which isn't built; such code can already
  put any text before the agent through a tool's result, and a skill widens nothing the session may do.
- **Reading a session doesn't copy skills or run their handlers** (review 479, finding 74). A view, a side ask and a
  Read-only message promise to change nothing, so none of them writes copies or runs an extension's
  `resources_discover`: they use the extension skills the last acting message found (none before the first), and
  only read the repositories' own.
- **The list is the host's word.** The server passes it through with the view; the client keeps only names of the
  expected shape and bounded text (`parseSessionCommands`), and a name the client has itself always wins, so a
  repository can't take over `/model` or `/new`.

## Password authentication

`apps/server/src/authority/password-auth.ts`, for servers with `PASSWORD_AUTH=true`.

- **Hashing.** scrypt with N=2^15, r=8, p=1 (32 MiB per hash, about 50 to 100 ms of one CPU), a 16-byte salt and a 32-byte key: costly to try offline at scale. Passwords compare as Unicode NFKC, so the same password typed on another keyboard matches; length is bounded before normalizing, which can lengthen text, and judged after it, so a fullwidth copy of the username doesn't pass as a new password.
- **Bounded work.** At most 4 hashes run at once and 64 wait; a flood of sign-ins gets `429 sign_in_busy` rather than starving the server's thread pool. A stored hash's parameters are checked against bounds before use (N a power of two up to 2^17, r up to 16, p up to 4, key 16 to 64 bytes), so a corrupted or planted row can't exhaust memory.
- **No account oracle.** A sign-in for a username nobody has spends a hash's time on a decoy, a malformed username gets the same answer as a wrong password, and only a correct password reveals that an account is suspended.
- **Lockout.** From the sixth failed sign-in in a row the password pauses, for 30 seconds at first, doubling up to 15 minutes. It locks only the password: a GitHub account's recent GitHub sign-in still replaces or removes it, so knowing the username doesn't let anyone keep its owner from getting rid of a password.
- **What stands for the owner.** Setting, changing or removing a GitHub account's password takes the current password or a GitHub sign-in from the last 15 minutes. An older stolen browser session can't add a password to keep its way in, and a wrong current password counts as a failed sign-in.
- **Races.** A sign-in or change completes only while the password it checked is still the account's (a reset that lands while it hashes wins), and replacing a password signs out every other browser and app.

## The self-host sign-in link

`apps/server/src/local/launch.ts`: a Pikibun that runs for its owner alone (`pikibun serve`, the app's self host) signs its owner in with a link, `/api/auth/local?token=…`, that works for whoever opens it (`requireLocalToken` in `authority/auth.ts`).

- **A new token at each start.** The token is 256 random bits made when the server starts, handed to the server as `LOCAL_CLAIM_SECRET`, printed by `pikibun serve` and sent to the app over its stdio pipe, and never written down. A link travels where secrets shouldn't (browser history and its sync, terminal scrollback, screen shares), and before this it was the state file's `claimSecret`, the same at every start with no way to replace it. Now a restart retires every earlier link.
- **What a restart doesn't end.** Sessions already signed in are kept: they are rows of their own, which signing out or a suspension ends as for any account. Retiring a leaked link is a restart; ending what someone already did with it is signing out the other browsers and apps.
- **`claimSecret` stays in the state file, unused,** so an older `pikibun` that opens the same state directory still reads it. It signs nobody in.
- **Where its port is open.** It listens on every network interface unless its owner chooses otherwise (`--listen`, the app's **Listens on**: `loopback`, or chosen interfaces and addresses besides loopback), so others on the network can reach its port: they can load its web app and its public routes, but signing in takes the link's 256-bit token, or a session or app token made from it. Its `APP_ORIGIN` stays `http://127.0.0.1:<port>`: a request whose `Origin` is another address is refused (`requireOrigin`), its cookies aren't `Secure` (plain HTTP), and its links and redirects name the loopback address, so a browser elsewhere uses it only through a forwarded port. An owner who doesn't want its port reachable at all chooses `loopback`.
- **What stays as it was.** The comparison is constant-time, a cross-site request is refused (`requireOrigin`), and the token reaches the app only in its status, never in the server's output (`tests/serve-stdio.test.ts`).
- **Sign-in codes there.** The owner has no password and no GitHub sign-in to prove themselves with again, so a code is made by a session that signed in with the link or the app's token itself (`via IS NULL`), and never by one made from a code: one leaked code can't make the next. The session a code makes is the owner's, as the link's are (`method` null), so it goes on when the same data is later shared with `PASSWORD_AUTH` off. The server answers as its loopback address, so a code reaches only apps on the same computer (or through a forwarded port).
- **github.com with a pasted token.** With no OAuth app there is no GitHub sign-in, so the owner connects github.com with a personal access token (`PUT /api/git/accounts/github`, refused outside `LOCAL_MODE`): checked with GitHub's `/user`, kept in `github_tokens` like a sign-in's, and the account takes that GitHub id and login (a GitHub account that owned the server before takes only a token of its own GitHub account). The reads, pull requests and pushes that needed `auth_kind = 'github'` now take a `password` account that has a GitHub id too, which only this route gives. A push with the owner's account can't reset such a token afterwards (that is the OAuth app's call), and here it needn't: the only host is the owner's own computer, where the vault and its key already are. Elsewhere that push is still refused without the app.
- **github.com with the device flow.** `POST /api/git/accounts/github/device` (local mode only) asks GitHub for a device and user code with Pikibun's own OAuth app (`LOCAL_GITHUB_CLIENT_ID`, a public identifier: the device flow takes no client secret, so none ships), and the page shows the user code to enter at github.com/login/device. The device code never leaves the server: it is kept in memory under an id, one waiting per account, until GitHub's expiry, and the page polls that id while the server keeps GitHub's interval (and its `slow_down`). The token GitHub grants is stored exactly as a pasted one, with the same checks. Without the secret the server can neither reset nor revoke it, so it lasts until the owner revokes Pikibun on GitHub, as the page and the docs say. A restart drops a sign-in that was waiting; the owner starts it again.

## Signing in an app with a code

`apps/server/src/authority/app-codes.ts`: a signed-in browser or app makes a one-use code another app exchanges for a session of its own ([Signing in an app with a code](../accounts.md#more-devices)).

- **What it takes to make one.** The current password, or a GitHub sign-in from the last 15 minutes, as setting a password does. A browser session lasts 7 days and an app's 30, so without it a stolen browser session could turn itself into a longer one that outlives the browser's sign-out.
- **Never recent itself.** A session made from a code is marked `via = 'code'` and never counts as a recent GitHub sign-in, so one code can't make the next, nor set a password, without the owner.
- **Bounded.** 256 random bits, kept only as their SHA-256 hash, used once, for 10 minutes, at most 5 waiting per person (a bound against codes piling up, checked in the insert itself; two made at the same instant on Postgres may make it 6). Guessing one is out of reach, so the exchange needs no lockout.
- **Used only with its session.** The exchange checks the account first, then claims the code (a conditional `UPDATE`) and creates the app's session (`WHERE changes() = 1`) in one batch: a refused or failed exchange leaves the code unused and names no app, and two exchanges of one code at once sign in one app.
- **Tied to its maker.** The code references the session that made it (`ON DELETE CASCADE`), and the exchange checks that session is still live: signing it out, a password change or reset, or a suspension ends it. The app session keeps the maker's method (`'password'` if made from a password sign-in or with the password typed), so turning `PASSWORD_AUTH` off ends it with the others.
- **Asked, not followed.** A `pikibun://auth/code` link names its server, and anyone can send one. The app never signs in from a link it is handed: it fills in the code and asks, naming the server, so a link can't quietly sign it in to someone else's account or server.
- **Audited.** `account.app_code.created` and `account.app_code.used` (with the app's name) go to the audit log.

## Portable sessions

A private session made portable could be attached to whichever server its owner's identity is paired with ([design](portable-sessions.md)). Nothing attaches one any more and no new session is made portable ([the removal's order](portable-sessions.md#removing-the-rest)); the sessions made portable before keep what kept that safe:

- **The key never leaves the computer.** It is kept `0600` in a `0700` directory, and only its public half and the statements it signs reach a server. An exported copy is encrypted with the owner's passphrase (scrypt, AES-256-GCM).
- **Delegation rides on pairing.** A host signs a delegation only for its own pairing, which its machine's user made with a code from that account. A server accepts one only for its own origin and from the connector it names, authenticated.
- **The host decides what it can.** It attaches only sessions marked by its current key, only on a ticket signed by the server it is paired with, and a session already attached to that pairing only for the owner its binding names; a server can't attach a session of another identity, or take one away. It does not check whose account asks: a host keeps no record of the account that paired it, so the ticket's actor and the binding's owner are both that server's claim (`attach` in `apps/runner/src/server.ts` compares one with the other, and asks the same server to authorize). The server is what ties a session to an account: it records a delegation only for the account whose connector sent it, and a current server never asks for an attach.
- **One writer at a time.** An open lease per session keeps two connections of the computer out of one session's database, and attaching rewrites its pinned Git identity and stored binding only while it holds the lease and the session is idle.
- **A lease ends with its holder, not with its process ID.** A lease names its process, and after a crash that ID can belong to an unrelated process, so the ID alone would keep the session closed for as long as that process runs. The holder refreshes its leases every second, and a lease is free once its process is gone or its heartbeat stopped: more than 15 seconds old and still not refreshed while the taker watches for 3 more. The watch, not the age, is what protects a live holder after the computer slept or its clock changed. A stale lease is renamed away rather than deleted by path, so of several takers one gets it, and a taker that moved a lease other than the one it judged puts it back. A holder that lost its lease all the same sees it at its next refresh and closes the session. A lease an older connector wrote has no heartbeat and is held while its process lives, so a new connection never breaks it. The lock around an attach works the same way.
- **A replaced key stops being used at once.** A connection compares `key.json` with the copy it loaded before each use, so after `identity rotate`, `reset` or `import --replace` no running connection signs with the key that was rotated away or leaked. It carries on under the new key, and its server learns it at the next report, within a minute; it doesn't stop, since a restart would do the same and stopping would end working sessions.
- **Settings can't be forged.** A server applies the private workspace's settings only signed by the identity, at a newer version than it applied.
- **A report it already applied is skipped whole, never in part.** The server keeps a digest of each connector's last identity report, and one that matches skips the signature checks and the writes ([reports by digest](local-private-sessions.md#reports-by-digest)). The digest is the server's own, of the whole request and the connector's owner, made after authenticating the connector; it is held only when every reported session was taken, in memory, for an hour at most. So nothing gets in by a digest that wasn't verified under it, and a report that differs in one byte is verified in full.
- **Not covered:** the server a session is attached to signs its users in, so it can still act as their account there.

## Private sessions forwarded to their computer

New private sessions live on their computer's own Pikibun, and other servers forward requests to it ([design](local-private-sessions.md)). What keeps that safe:

- **Only the owner's own connection carries them.** A forwarded request rides the relay as a `private` ticket, which the authority allows only for the connector's owner, on a connector that says it forwards, from its current connection (`authorizePrivateTicket`); the connector refuses any other actor.
- **A named list, checked twice.** Only the routes `privateRoute` lists, with a plain query, are forwarded: the connector checks the request, and the computer's Pikibun checks it again. Share links, session roles, backups, moves and every account or workspace route are refused before they reach the computer.
- **The computer's Pikibun takes it only with its secret.** The secret is made at each start and written only to `local.json` in its `0700` state directory (`0600`), so only its OS user reads it, as with the identity key. With it, a request acts as the local server's owner, and only on a session of its private workspace (`forwardedOwner`).
- **The other server holds no credential of the session's**, nor any of its conversation: only the records it lists, checked field by field. Revoking the computer there ends its access.
- **A digest stands only for a report the server checked.** A connector may send the digest of its last report instead of the report; the server takes it only if it is the one it made itself for that connector's last applied report, still held in memory, under an hour old and with no row changed since. Anything else is answered with a request for the report, which is checked as before.
- **Not covered:** the other server signs its users in, so while the computer is connected to it, it can act as the owner on these sessions, as any server can for sessions attached to it.

## A host's endpoint in the mesh

Every host started by `pikibun connect` or by the app opens an iroh endpoint ([design](mesh.md#what-is-built)), which anyone who has its address can connect to. What keeps that safe:

- **It gives a stranger a ping's answer and people's logs by ID**, and nothing else. iroh proves which device key asks. A workspace's log goes only to its members' devices, and to a removed member's up to their removal ([who is given a log](mesh-hosts.md#who-is-given-a-log)), and a request for a session is answered only for a device its person's log lists, as far as that person's role in the session's workspace allows ([Sessions over the mesh](#sessions-over-the-mesh)). No request reaches the connector's state, or a session a Pikibun server made.
- **A host keeps only operations that count**, so a stranger can't fill its disk or a log ([what a host keeps](mesh-hosts.md#what-a-host-keeps)), and a code to enrol a device or join a workspace works once, for 15 minutes, against the key of the host that showed it.
- **A host is found only by an address it gave out.** An endpoint doesn't publish itself to iroh's lookup service, so its key alone doesn't lead to it: a peer needs its relay or one of its own addresses too, which the host writes to `mesh.json` in its state directory (`0600`), shows to its own user (`pikibun mesh status`) and signs into its person's log, which the members of its workspaces read.
- **The device key is the host's alone.** `device.json` is `0600` in the connector's `0700` state directory, linked into place so that two starts make one key, and refused if it is readable by anyone else or doesn't match its public half. It never leaves the computer: an exported identity doesn't carry it. The recovery code a host makes with its person is saved beside it, as private, until its owner forgets it there, and the host says at each start that it still keeps it.
- **One key, one endpoint.** `pikibun mesh` acts through the running host (files in the host's own `0700` directory) and never opens a second endpoint with its key.
- **A browser's key is the one exception to "iroh proves who asks", and it is proven for each connection** (proposed, [design](mesh-browser.md#what-a-host-accepts)). A page can't export its device key, so its endpoint has another; the device key signs for that one, for this host and for a nonce this host made in the last minute, and the host then takes the device key for the asker on that connection alone, for fifteen minutes by its own clock. The connection's key is never read from the message: it is the one iroh proved. A nonce and a proof are taken once; a connection proves one device; and a proof is taken only on a connection the other side opened. A host answers a browser's key nowhere else, so a page gains nothing by keeping a key it could export and connecting with it; and it answers a full device's key never on a proven connection. A code says whether it enrols a browser, so a page handed a code can't enrol itself as an app.
- **Requests go both ways on a connection** (proposed, [design](mesh-apps.md#which-connection-carries-a-request)). A host asks a peer on a connection that peer opened where it holds one, which is how it reaches an app or a page that signed no address. What it asks is what it would ask by dialling: the peer's key is iroh's word either way, and a peer's answer about a log is judged as any operation is.
- **A host tells the devices connected to it when a log they asked for changed** (proposed), by the log's ID. It noted the log only where it had answered for it on that connection, and doesn't decide again before telling: a device removed since learns that the log changed and is refused its content.
- **Bounded.** A request's first line is at most 64 KiB, and is all a host reads before it decides; a session's request may then carry a body of 1 MiB, which is read only once the request was allowed. An answer for a session may be 24 MiB, sent in pieces and only to someone the log allows, and a connection holds at most 8 watches. An endpoint holds 64 connections, at most 4 of them from one peer's key, answers 16 of a connection's streams at a time and gives a peer 30 seconds to send a request whole, so a peer that opens streams and sends nothing holds a bounded number of them. When it is full, or a peer already holds 4, a new connection takes the place of the one idle the longest: one carrying no request, watch or transfer, that this endpoint isn't using to ask anything, a connection that proved a browser's key last. Only when every connection is busy is the new one turned away. So a stranger who opens 64 connections holds none of them against the next peer, and makes a busy host drop only its idle connections, which their peers open again when they next ask. The endpoint doesn't know who is a member, so it ranks by what it sees; and it doesn't count by address, since iroh reports a relay's address for a relayed connection and a network's shared address for everyone behind it. The endpoint counts those 16 itself. iroh's bindings take a connection's stream limit only once the connection is accepted, not when the endpoint is made, and by then iroh's handshake has allowed the peer a hundred streams, which a limit set afterwards doesn't take back: against a limit of 2, a peer opened a hundred at once ([measured](mesh-apps.md#how-many-streams-a-peer-holds)). A stream beyond the 16 waits unread, and holds what iroh's flow control lets a peer send before anyone reads, which wasn't measured. A relay never sees a message: iroh encrypts between the two endpoints.
- **A relay learns who talks to whom.** The relays are the ones a device's workspaces name, which their owners and admins choose for every device of their members ([a workspace's relays](mesh-relays.md#a-workspaces-relays)), such as one a host serves beside itself ([A relay beside a host](#a-relay-beside-a-host)); by default Pikibun's `relay.pikibun.com`, open to everyone, whose operator learns this of every device of the workspaces that keep it, until their owners and admins choose others or none ([the relay](mesh-relays.md#relaypikibuncom)); where none is named, iroh's public ones ([which](mesh-nearby.md#the-public-relays)). A member chooses no relays of their own, so whoever runs the workspace's relays learns which of its members' devices talk to which, and when, and they can't keep their address from it but by leaving the workspace; what passes stays encrypted between the two ends. A relay may be addressed by plain `http://`, for one on a machine without a certificate ([decision 9](mesh.md#decisions)): the network between then sees what the relay sees, and still nothing of what the peers say.
- **A workspace's relays are addresses on the internet** (finding 142 of #654). Every member's host and app dials the relays a workspace's owners and admins name, from inside its own network, so a relay on loopback, a private or link-local address (`169.254.169.254` among them), a carrier-grade NAT or Tailscale address, or a name without a dot or under `.local`, `.internal`, `.localhost` or `.home.arpa` is refused when it is named (`relayProblem`, `localRelay`) and left out by every device that reads it (`relayPolicy`'s `unusable`), which keeps the relays it would use otherwise. A team with a relay on its own network names it with `pikibun mesh relays WORKSPACE RELAY --local`, and only devices that opted in use it: a host started with `PIKIBUN_MESH_LOCAL_RELAYS=on`, a page served from such an address, and a host for the relay it serves itself. The server's console keeps its `MESH_RELAYS` and follows no workspace's relays, so no workspace's admin makes the server dial anything. A device whose workspaces include one that names no relay while another names some says so (`unnamed`), as it says when they name different ones. Not covered: a public name that resolves to a private address (the check reads the address, not what it resolves to), and how often an admin may change the relays, each change of which reopens every member's endpoint ([what is left](mesh-relays.md#what-is-left-of-finding-142)).
- **Not covered:** whoever has a host's address learns that it is online; whoever names a person's log reads their devices' names and their hosts' addresses, which is why nothing private goes in it; a peer may open streams the endpoint doesn't read, up to what iroh's handshake allows (a hundred two-way ones, measured; as many one-way ones by iroh's source), since iroh's Node.js binding can't set that before a handshake; every open app and page holds one of a host's 64 connections, and once all 64 are busy the next is turned away, while a flood of new connections keeps dropping the idle ones, which their peers then open again; whoever serves a page, or injects script into it, signs as that browser while the page is open ([what that comes to](mesh-browser.md#what-whoever-serves-the-page-can-do)); a host counts a proof's fifteen minutes on a clock nobody checked across a computer's sleep; and on Windows two requests that arrive together with one code may both be taken ([seen in a host's files, not in a request](mesh-apps.md#what-a-platform-supplies-of-storage)).

## Hosts found on their networks, and a host's token

A host answers the devices on its networks that look for hosts, and connects one by its token ([design](mesh-nearby.md)). What keeps that safe:

- **It answers private networks only, and says little.** Port 47474 answers `GET /.well-known/pikibun-host` to a source address of a private network (RFC 1918, 100.64.0.0/10, link-local, loopback, fc00::/7) and closes every other connection unanswered. The answer is the host's key, its device name, its mesh address and whether it takes a token, which its endpoint and its person's log already give those who reach it; not its person. `--no-discovery` turns it off.
- **A page can't read it.** A `Host` header that isn't an address, a single label or a private network's name (`.local`, `.ts.net`, ...) is closed unanswered, so a page that rebound its own name to a private address gets nothing, and the answer carries no CORS header for another site's page. Its headers and body are bounded, and it holds 64 connections.
- **Its loopback endpoint is reached from its own computer alone, and proves the same key.** A host that answers nearby also listens with a second iroh endpoint on `127.0.0.1` and `[::1]` only, with no relay, and says where at `GET /.well-known/pikibun-host/local` only to a connection from a loopback address. It is the host's key that answers there, with the same handler and the same limit of connections, so it opens nothing that its main endpoint doesn't: a process on the computer that answers in a host's name can make an app wait 1.5 seconds once, and can't finish the dial ([design](mesh-nearby.md#a-host-and-an-app-on-the-same-computer-over-loopback)).
- **The token is never sent to a key that hasn't proven it knows it.** An answer nearby isn't signed, so an app proves the token to the host's key with a hash bound to both keys that iroh proved, and waits for the host's own proof back before it sends an enrolment or a code. An impostor learns a proof that works for its own key and that app alone ([tried](mesh-nearby.md#what-was-checked)).
- **A token is made when asked, works for 15 minutes and enrols once** (finding 120 of #654): no host holds one standing by default. `pikibun mesh token` makes it, the person reads it at the host's console and types it in the app; the enrolment it makes, or the code that carries it, uses it up, so a token that leaked later (the scrollback, a screenshot, the state directory) enrols nobody. `--keep` makes one that lasts and enrols as often as it is given, by its owner's choice; `--new` and `--off` end it. It is kept `0600` in the host's state, shown only to its own user, and never in a log. Taking a host for another identity with it is allowed only where the host is its person's only device and shares no workspace, so it never takes a host from people who use it, and the host then drops its token, so the one shown on its screen enrols nobody into the identity it joined.
- **Not covered:** whoever is on a host's network learns that it runs there, its name and its key; a device can answer in a host's name, which the list shows as given until a connection proves its key; and a sweep looks like a port scan to a network's monitoring.

## A relay beside a host

`pikibun connect --serve-relay` runs iroh's relay server beside the host and uses it first ([design](mesh-relays.md)). What keeps that safe:

- **A relay has no authority** ([decision 9](mesh.md#decisions)). iroh encrypts between the two endpoints, so the relay reads and changes nothing; a peer's key is proven by iroh end to end, not by the relay. A relay of one's own learns what every relay does: who talks to whom, from which address, when and how much.
- **It is limited to the host's people** (proposed): iroh's relay asks the host for each endpoint that connects, and the host admits itself, its person's devices and the devices of the members of its workspaces, from its own logs, and anyone while a code it made is unused (15 minutes), since whoever the code is for has no key in the logs yet. A host's token, which may be kept for good, doesn't open it. A member removed is refused once the host has the removal; an answer is kept for 5 seconds. `--relay-access everyone` opens it, as iroh's default is.
- **Hosts that use it vouch for their other workspaces' members** ([vouching](mesh-relays.md#vouching-for-a-hosts-other-workspaces)), whom the relay's host doesn't keep. Only its person's devices and the members of a workspace it keeps that names the relay are listened to, each over its own endpoint's key, for up to 1,024 keys, for 15 minutes, and only while it would still listen to them: a member removed, or the workspace naming another relay, ends it within 5 seconds. So such a member can have the relay carry anyone they choose, which costs its bandwidth and gives no authority (a key carried still reaches only the hosts that admit it); the relay's host learns those keys, and nothing else of the other workspaces.
- **Only the relay asks.** The host answers on `127.0.0.1` alone, and only a request with a secret it made for this start and gave the relay in its environment, never in a file. The relay's configuration is `0600` in the host's state directory.
- **The relay is a program of its own**, iroh's, at the version CI tests (1.6.0). Ports below 1024 are the binary's right to bind, not the host's. It ends with the host; a host started where something already listens on the relay's port refuses to start, rather than run beside a relay that asks a host no longer there.
- **Not covered:** a relay limited to members carries no browser, whose endpoint key changes at each page load and is in no log; strangers are carried while a code is open; the relay's own HTTPS and QUIC ports face the internet, with iroh's server behind them; and a member's new device is refused until the host has synced its log.

## The logs of the mesh

In the mesh no server says who may do what: each host computes it from signed operations, a log for each person and
one for each workspace ([the rules, and why each is as it is](mesh-log.md)). They are on the cut-over's branch, where
hosts decide the mesh's session requests from them ([Sessions over the mesh](#sessions-over-the-mesh)). What they rest
on:

- **An operation's past is fixed by its hash.** Each operation names the ones its author had seen by the SHA-256 of
  their content, so "before" and "after" are read from the operations themselves and never from a time someone
  claims.
- **A person has no key.** Devices sign, and a device is a person's because that person's log says so. An older
  device outranks a newer one and a recovery key outranks them all, so a stolen new device can't take the identity.
- **Nobody changes an equal or a senior**, the founder is fixed, and an appointed owner is always below their
  appointer, so two people can never validly remove each other and no tie has to be broken between them. Devices
  follow the same rules, by the same code.
- **A senior's change beats what its target did unseen.** A removed member's or device's key can still sign, and can
  name only old operations to look earlier; whatever the removal didn't name is dropped, with everything that stood
  on it. Across logs, where nothing orders two operations, a device's removal lists what it keeps of each workspace.
- **The state is one function of the operations held**, whatever order they arrived in. The tests judge hundreds of
  random logs on every run, shuffled, and also check that judging every operation again against the result changes
  nothing.
- **The first owner's place is never handed over inside a log**, where its former holder's key could take it back:
  the workspace is handed to a successor log. A recovery key is fixed when its log is founded, for the same reason.
- **A browser's key counts as an admin's at most** (proposed, [design](mesh-log.md#a-browsers-key-proposed)).
  Whoever serves a page signs with its key while it is open, and an operation is signed for good. So from a
  browser nothing counts that appoints, changes or removes an owner or an admin, hands the workspace over or sets
  a reserved key, an owner or an admin doesn't step down from one, and against a change made alongside it stands
  as an admin's would. A host removes a browser from its person's log once its time is up, keeping what it had
  seen, since the rules read no clock.
- **A browser's key asks its person's hosts only for what the web app needs** (#750,
  [design](mesh-browser.md#what-else-limits-a-browsers-key-proposed)). A browser is the least protected of a
  person's devices, so of the `own` actions it is answered only those on one list, `browserOwnActions`, which
  every action is on, said to be a browser's or not: the host's models and directories, its sessions' backups,
  notifications and private preferences. Credentials, GitHub sign-ins, MCP servers, document accounts, claims,
  bundles, the host's settings, accounts and former sessions are refused before the request's body is read, with
  the action's name and where to go instead. The web app doesn't ask for them at all: it reads the same list
  through `ownAvailable` and `askAvailable` (`packages/client/src/own-availability.ts`, #774) and shows why
  instead. That is for the person, not a defence: a script in the page could still ask, and the host still refuses.
- **A browser sets all of its person's private preferences** (the owner's decision on #794,
  [design](mesh-preferences.md#how-they-travel)), the session environment, the person's instructions and the host
  defaults included, though those outlast its key on every host. A host takes from a browser only the entries
  named by its own key, so it sets nothing in another device's name, and no device takes an entry dated more than
  five minutes ahead of its clock, so none is pinned by a time in the future. Entries between hosts and from apps
  aren't signed, and their `by` isn't checked.
- **A browser's key trusts no host with its person's tokens** (#773,
  [design](mesh-browser.md#what-else-limits-a-browsers-key-proposed)). A person's log keeps its rules until it is handed over, which
  nothing does yet ([the design](mesh-person-successor.md)), so its rules still count a browser's `trusted.` and `served.` settings; the log's state records who wrote each, and hosts and
  apps read only a full device's. Git tokens and model keys go to no host only a browser trusted, and no other
  member's host serves a person because a browser said so. Such a host isn't untrusted either: it keeps what
  other hosts gave it while a browser's trust still counted, and forgets it only once an app, a host or the
  recovery key untrusts it, or its person removes it (#823). The cost is that those copies stay where they were;
  the other way, a change to how trust is read, or a copy of the log read short, made hosts forget for their
  person. Forgetting a copy withdraws no lend, since the lend names the credential and the host that was given it
  still serves it (#830). The app lists such a host apart, as trusted only from a browser, and confirms it in
  one press, without the dialog that turning trust on shows (#835): the person chose it before, from a browser
  that showed them the same dialog, and the row names the host and what confirming does. A script in a page
  could have written that setting instead; then the person is shown a host of theirs, or another member's, as
  trusted by them, and only a press in the app or a command on a host makes it count, as it would for any host.
- **Not covered:** the founder's key is the workspace, and the oldest device's key is the person where there is no
  recovery key; someone who stepped down can act at their old role by signing as if before, until someone above
  confirms it; a removed key that is enrolled again is trusted in all it ever signed, and a browser's key enrolled
  again as a host or an app is a full device in all of it; from a browser, an owner still adds, changes and
  removes everyone below admin, and names and sets up the workspace; between a browser's time and its removal
  what it signs counts; and a host learns of a removal only when the operation reaches it.

## A person's backup

A backup holds a person's recovery code with their logs, sealed with a passphrase ([design](mesh-backup.md)). What
keeps that safe:

- **Nothing in it can be read or changed without the passphrase.** AES-256-GCM under a key from PBKDF2-HMAC-SHA-256,
  600,000 rounds and a random salt for each file, with the header as additional data, so changed rounds, salt or
  nonce open nothing. The header names nobody: the person's ID is sealed with the rest.
- **Opening is bounded.** A file is read strictly, at most 64 MiB, with 100,000 to 10,000,000 rounds, so a crafted
  one neither runs for ever nor opens with almost no work.
- **Restoring checks before it writes.** The person's log in it must be valid and founded, and the recovery code's
  key the one its founding named; the logs are then judged as a peer's would be, and only the recovery key, which
  the code alone gives, enrols the device.
- **A device key never leaves its device**: restoring enrols a new one. The passphrase and the backup's logs never
  pass through a running host's control directory; the recovery code does, as it does for `pikibun mesh recover`, and
  so do its private preferences, which the host keeps in the same state directory.
- **The code isn't an argument.** `remove`, `recover` and `backup` take it with `--recovery-code -`, asked for without
  echo or read from standard input, or from `--recovery-code-file`, and `recover` asks for it on a terminal when it is
  not given. A code written as the argument itself still works, so scripts and the documented commands keep working,
  and the command warns that it shows in the list of processes and the shell's history (finding 117 of #654).
- **Not covered:** whoever has the file can guess passphrases offline, and whoever opens it holds the recovery code;
  a backup can't be revoked, since the code can't be changed; the passphrase's only rule is its length.

In the app ([design](mesh-preferences.md)):

- **The passphrase stays on the device.** It crosses the door to the device's own `MeshClient` and nothing else;
  sealing and opening are the device's. A file chosen to restore is read for its header before any passphrase is
  typed, so one that is no backup is refused without trying one.
- **The saved file is sealed wherever it goes**: a browser's downloads, the share sheet's target, and the copy left
  in the app's data folder, since Native Shell has no dialog that saves where its user chooses.
- **A browser restores nothing**, as before: it is enrolled by a code from one of its person's devices.

## Exports in the mesh

A session's export is made by its host, and a workspace's on the device that asks ([design](mesh-exports.md)). What
keeps that safe:

- **A session's export is decided as every session request is**, by the session's host from its logs: the device,
  the person, their role in the log the session's own record names. It needs `read`, and someone with no role is told
  what a wrong ID is told. **Proposed**: a Pikibun server let only the owner export; here a reader gets nothing they
  couldn't read through `view` and `entries`, and the session's roles only where they manage it.
- **It is shaped on the host** by the function that shapes a view: secrets redacted, for the owner too, brief tool
  output where the session is brief, a tunnel's link only for writers, no approval or sudo prompt.
- **It is bounded.** At most a session's answer over the mesh, 24 MiB less 64 KiB, the latest entries kept; the device
  checks that what came back is that session's export before it saves it.
- **A workspace's export holds what its member's device already keeps**, the log and the lists its hosts give every
  member, and no secret, since no log holds one. **Proposed**: any member may make it, where a Pikibun server let
  owners and admins.
- **A copy is a new workspace.** `pikibun mesh import` founds one with its importer as first owner, who could set
  everything it carries anyway; it drops the records that would make the copy claim a Pikibun server's sessions,
  and carries no member, no member's offer and no session.
- **An imported file doesn't choose code to run.** The file is unsigned, so whoever handed it over chose what it
  names. Extensions other than Pikibun's own and the defaults a new workspace offers (at the version and digest Pikibun gives them, so the `cc-safety-net` guard stays on where it was) come turned off, for
  a copy and for a Pikibun server's export alike, and the command lists each with the name that turns it on
  (`importKeepsOn` in `packages/shared/src/mesh-import.ts`; finding 130 of #654). The settings it carries are named
  one by one, so the importer sees a network policy or repositories the file set; they are carried, as the importer,
  an owner, could set them anyway.
- **The command line writes `0600`**, through the running host where there is one, which writes the path its own
  user named in its control directory.
- **Not covered:** the file is plain text, unsigned, and outlives what made it: whoever has it reads it, anyone can
  change it, and a member removed after exporting keeps it. The app's copy stays in its data folder and wherever it
  is shared.

## A host's secrets and backups at rest

A host seals its sessions' backups, can seal its secrets with a key its operating system keeps, and says when its disk
isn't encrypted ([design](mesh-e2ee.md#where-it-isnt-worst-first)). What keeps that safe:

- **A backup is sealed before it is saved**, in the host's state, a folder or a bucket: AES-256-GCM under the
  host's backup key, a fresh nonce, and the backup's ID as additional data, so neither another backup's file nor one
  sealed by another key opens in its place. Its size and digest are checked once it is opened.
- **A backup outlives its host only through its person's backup.** In a folder or a bucket, the list of what a host
  saved there is beside it, sealed with the same key under its own name, so the folder learns no title and a list put
  in its place doesn't open. The key itself leaves the host only for its own person: into their sealed backup, made
  on the host or by one of their devices that asks for it (`backup-keys`, answered for the host's own person's
  devices alone, and never for a browser's key, which a script in the page could carry off and use with no host
  asked again), and to the person's other hosts they trust with their tokens (`backup-keys-sync`, between two such
  hosts alone, as credentials go), so that a backup made while a host is off still holds its key. Whoever opens
  that backup reads those session backups, as they can already act as the person; a device of the person can
  already have any of them handed to a host of theirs, and a trusted host already holds every token. A host
  restored from it, or given them, keeps the keys sealed by the keychain like its own (`other-keys.json`), and
  brings the backups in only from the list each key opens ([design](mesh-e2ee.md#where-it-isnt-worst-first)).
- **Sealing the secrets is the host's person's choice** (`pikibun mesh keychain on`, on a stopped host), and so is
  undoing it. Each secret file is AES-256-GCM under a key that only the keychain keeps, with its name as additional
  data; the host checks that the keychain gives the key back, and records where it is, before it seals anything,
  and writes each file whole (`0600`, by a rename) so a file is either the old or the new one. A sealing that
  stopped partway leaves plain files that are read as they are, and `keychain on` again seals them with the key
  the record names.
- **A sealed host fails rather than forgets.** Where the keychain doesn't give the key, or a sealed file doesn't
  open, the host doesn't start, and nothing it keeps is written over with a fresh one.
- **One list says what is sealed** (`SEALED_FILES` in `apps/runner/src/mesh/sealed.ts`): `keychain on` seals what it
  names, `keychain off` opens what it names before the key is deleted, a host's own keeping (`FileKeep`) seals by it,
  and sealing a file it doesn't name is refused, since `keychain off` would leave that file sealed with a key that is
  gone. A workspace's database and its copies are on it (they were sealed and not opened again before). The test
  seals a host holding each kind of secret and reads every file in its state for one still plain; CI's macOS and
  Windows jobs run it with the macOS keychain and Windows' DPAPI for real.
- **The keychain's programs are named by full path**: `/usr/bin/security` on macOS, and System32's
  `WindowsPowerShell\v1.0\powershell.exe` on Windows, which is given the key on standard input. Windows looks for a
  program named without a folder in the current directory before `PATH` (checked on Windows 11 with Node 26: a
  `powershell.exe` in the folder a host started in ran in place of Windows' own), so a bare name would hand the key
  to whatever program that folder holds. The rest of the host's own programs are found the same way (below).
- **On Windows, a secret file's ACL grants its user, SYSTEM and Administrators alone.** A file mode means nothing
  there: a file takes the ACL its folder passes on, which in a state folder outside the user's profile
  (`C:\pikibun`, a second drive) lets every user of the computer read it, and even in the profile carries whatever
  was granted on the folders above it. Each file that holds a secret (the files `SEALED_FILES` names: the device
  key, tokens, the recovery code, credentials, sign-ins, the backup key; and the command files `pikibun mesh` hands
  the running host, which can carry a recovery code or a token) is made with `icacls` (System32's), before anything
  is written to it, inheriting nothing and granting full control to the host's Windows user (by SID, from
  `whoami`), SYSTEM and Administrators, as a user profile's own folders do: those two can take any file anyway, as
  root reads a `0600` one. CI's Windows job reads the ACL back. Other files (logs, sessions, settings) keep what
  their folder passes on: an `icacls` for each would cost a process per log entry. Folders keep what they inherit
  too, so the names of the files in them can be listed. Where the ACL can't be set (`whoami` or `icacls` failing,
  or a volume without ACLs such as FAT or exFAT), the secret is still written, as readable as its folder as
  before, and the host says so once on its standard error; refusing would stop a host on such a drive from
  starting. A failed `whoami` is asked again at the next secret.
- **Not covered:** a program running as the host's user asks the keychain as the host does; sessions and logs are
  as plain as the disk is; the key in Windows' data protection is as strong as the Windows user's password; and a
  host whose state is lost loses the backups it kept in its own state, and those in a folder or a bucket that no
  backup of its person holds the key of.

## The programs a host runs

- **By full path, never from the current directory.** Windows looks for a program named without a folder in the
  current directory (the child's working directory, or the host's) before `PATH`, so a host started in a folder, or a
  command run in a session's worktree, a clone or a relay's folder, would run a program of that name found there. On
  Windows that let a sandboxed session put `gh.exe` (or `az.cmd`) in its worktree for the host to run as its user,
  where the host's owner lets CLI tools use the host's own sign-in. Windows' own programs (`powershell.exe`,
  `taskkill`, `reg`, `icacls`, `whoami`, `cmd.exe`) are run from System32 under `SystemRoot`, and macOS's from
  `/usr/bin`. Programs that live where their install put them (`git`, `tailscale`, `secret-tool`, `nvidia-smi`, the
  CLI tools, `iroh-relay`) are looked for in `PATH`'s absolute folders only (`apps/runner/src/program-path.ts`),
  never an empty, `.` or relative entry, and where `PATH` doesn't hold one, in the system's own folder (`/usr/bin`,
  System32), where it is most likely missing, as it was before. A path given explicitly (`--iroh-relay`,
  `PIKIBUN_CLOUDFLARED`) is taken as given.

## A backup kept by an account

An account service keeps one sealed backup per account ([design](mesh-account-backup.md)). What keeps that safe:

- **The service can't open it.** It is sealed on the device with a passphrase that never leaves it; the service reads
  its header alone, to refuse what isn't a backup, and keeps it whole. The passphrase and the account's password are
  two secrets, and the commands say so.
- **Only the account's own sign-ins read, replace or delete it**: a bearer session from an app or a host, or a
  browser's cookie with its CSRF token for a change. Each save and deletion is in the audit log, with its size.
- **A host keeps a session, never a password** (`mesh/account.json`, `0600`). Signing in with GitHub from a host shows
  the person a one-use code on the service's page, which is worth nothing without the PKCE verifier the host kept;
  the page shows it only where it has a code's form.
- **Bounded**: 16 MiB a backup, one per account.
- **Not covered:** the service holds the file and can guess passphrases offline; whoever takes over the account can
  replace or delete it; the service can lose it or refuse it.

## A person's private preferences

The theme, the language, the order of the workspaces and which are hidden, the environment of the person's sessions,
their own instructions, the host, model and reasoning level a new session starts with, their hosts' defaults, how messages are translated, and
what they put aside in Work
([design](mesh-preferences.md#a-persons-private-preferences)).

- **Their own devices only.** A host answers `preferences` for its own person's devices, as every request of the
  `own` kind, and passes them only to its person's other hosts. Another member's host, and every log, never has
  them.
- **Read strictly and bounded**: ten names (`preferenceNames` in `packages/shared/src/mesh-preferences.ts`), each
  value of its kind, lists of at most 512 workspaces' IDs and 200 things put aside; a set with any other value is refused whole. A name a device doesn't
  know, from a newer device, is left out of a merge, and a change that sets one is refused.
- **Not covered:** they aren't encrypted beyond iroh's connections and the devices' storage, since they are private
  but no secret; and the latest wins by each device's clock, so a device whose clock is ahead wins until the others
  pass it, by five minutes at most, as no device takes an entry dated further ahead of its own clock; and a device
  of the person's that lies sets them everywhere, as it can sign anything into their log, a browser among them,
  which sets them all in its own name ([design](mesh-preferences.md#how-they-travel)).

## Notifications from hosts

A session's host tells its owner and its latest sender when it waits for them, finishes or fails, and their own hosts
push to their browsers ([design](mesh-notifications.md)). What keeps that safe:

- **A feed is its person's devices' alone.** The host answers `feed` and `handled` only for a device its copy of that
  person's log lists, and a browser's only on a connection that proved its key. It holds only what it told that
  person, about sessions the workspace's log let them read when it told them.
- **Only your own hosts push to your browsers.** A browser's subscription goes to one of its person's hosts, with
  `notify-subscribe`, which a host answers for its own person's devices alone; no other person's host ever holds
  it. A host pushes to a subscription only while its person's log lists the device that made it.
- **Pushes go to the four push services only**, over HTTPS on port 443, never to an address a browser chose, and are
  sealed for that browser's keys ([RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)) and signed with the host's own
  VAPID key, kept `0600` in its mesh directory.
- **Another host's `push` is bounded.** It is taken only from a device of kind `host` of a person who shares a
  workspace with the host's own, names a session on the asking host, and at most 30 in ten minutes from one host.
- **No phone is pushed to**: no host holds the project's key for Apple's push service, and none is given one.
- **Not covered:** a fellow member's host can make your browsers show a notification of its wording within that
  bound; push services see that a push passed and to which browser; whoever controls one of your hosts can push to
  the browsers subscribed with it.

## Sessions over the mesh

A host answers its peers' requests for the sessions it keeps for the mesh, with no Pikibun server between
([design](mesh-sessions.md)). What keeps that safe:

- **The device, then the person, then the role.** iroh proves the asking key, or for a browser the key its
  connection proved ([A host's endpoint in the mesh](#a-hosts-endpoint-in-the-mesh)). A request names the person it
  acts for, and the host answers only if its copy of that person's log lists the key now; a browser's key ends at
  the time its enrolment says, by the host's clock, and a watch ends when its connection's proof ran out. The person's role comes from the workspace's log that the session's own
  record names, never from the request. Naming the person matters: anyone can enrol any key in a log of their own, so
  a host that searched its members' logs for a key could be told a device is someone else's. Where a host does
  search for a key (whose host asks for a lent account or the workspace's database, whose device an owner or admin
  turns off), a key that more than one member's log lists is the member's in whose log the key itself has signed an
  operation, since only the key signs there and an operation can't be carried from one log into another; where it
  has signed in none of them or in more than one, it is nobody's and refused, with the members who list it and where
  it signed, rather than given to the first ([a key two members list](mesh-networks.md#how-it-is-kept)). Only
  current members' logs are searched, by one resolver every such place calls: a removed member's log, which hosts
  keep for the grant to the log up to the removal, lists nobody's device, so removing the member who listed a key
  releases it (#723).
- **A request to join is counted before the stranger's log is fetched**, the log fetched is a person's of at most
  1,024 operations, at most 16 a network in ten minutes, and it is forgotten once the request fails, is refused or
  expires ([joining by a link](mesh-networks.md#joining-by-a-networks-link)). The name a request shows is the
  asker's own setting, shown as unverified beside the start of their ID.
- **The Pikibun server's rules, on the host.** What each role, a session's owner and a session role may do is the
  table the server used (`packages/shared/src/policy.ts`), applied to the log's state by one shared function
  (`packages/shared/src/mesh-sessions.ts`). Every tool call of a run is decided again, for the message's sender, from
  the logs as they are then, with the owner's and the sender's tool groups read from the same log
  ([Whose tools a message runs](#whose-tools-a-message-runs)).
- **Someone with no role learns nothing.** A session that doesn't exist and one the asker has no role for are
  answered alike.
- **Nothing is read before the decision.** A request's body follows its first line and is read only after the
  request was allowed.
- **What leaves the host is shaped on the host.** Secrets are redacted in views, files, changes and artifacts before
  they are sent, for the owner too, and a tunnel's link goes only to people who may write. The Pikibun server did
  this for every app; without one, a reader's device would otherwise hold what a reader may not see.
- **Two sets of sessions that don't meet.** The mesh's sessions are in a directory of their own, served by a runner
  that has no control plane: a call that would ask a Pikibun server fails, with nothing to fall back to. The Pikibun
  server's sessions aren't reached over the mesh, and the mesh's aren't reached by a ticket. A session crosses once,
  from the first set to the second, when its host's own person has the host give it
  ([below](#sessions-a-pikibun-server-made-given-to-the-mesh)).
- **A host shares itself.** It takes sessions from other members only in the workspaces its own person shared it
  with, a list kept on the host. On a host without the sandbox, commands run only for the host's person.
- **What it allowed is kept.** A removal reaches a host when it next syncs
  ([decision 4](mesh.md#decisions)). The host keeps what it allowed for seven days and, when its logs change, lists
  what they now refuse ([the list, and whose clock it reads](mesh-sessions.md#what-a-host-allowed-that-the-merged-log-refuses)).
- **Not covered:** a removed member or device keeps what a host offers until that host hears; a message a removed
  device already sent runs on while its person may write; in a session a browser's key is limited only in time, so
  a script in a page does there whatever its person may; nothing limits how
  often a member asks; the host's own person reads every session on it; and a modified host skips all of this for
  what it runs.

## An agent's sessions on other hosts

A session's agent reaches the sessions of its workspace on other hosts, for the person whose message it works on
([design](mesh-between-sessions.md#other-sessions)). The asking host is not that person's device in general, so the
host asked has to decide whether it may speak for them at all. What keeps that safe:

- **The person said so.** A host answers another host's `between` request for a person only where that person's own
  log lists the asking host as one of their devices, or says `served.<that host>`: the same setting that lets their
  tokens serve their sessions there. A host of someone else acts for nobody it wasn't told it may.
- **Then as their device would.** The person's role, the session's owner and its session roles decide each action,
  with the same function an app's request is decided by; a host that a person lets act for them gets nothing that
  person's own device wouldn't.
- **The asking host is a member's.** The asking key must be a host of a member of the workspace, and not turned off
  in it.
- **Chains stay bounded across hosts.** The hop count and the sessions a message came through travel with the request,
  named by session and host, so three hops and no message back to where it came from hold across hosts too. The
  one exception, a message to the session that started the sender (up to 12 hops), travels as `toParent`, and only
  climbs from child to parent. A Read-only message changes nothing on any host.
- **A notification is taken only for a message sent.** A host takes the end of a message from the host it sent it
  to, for that message, once, and puts it in the session that sent it.
- **Not covered:** the asking host carries the chain, `toParent` and the Read-only mark, so a modified host can lie about them
  (it can do no more than the person it acts for, who let it); and the host that ran the message learns the titles
  and contents it read.

## Sessions a Pikibun server made, given to the mesh

A host starts with no Pikibun server, and gives the sessions such a server made to the people their owners became
([design](mesh-host-alone.md)). What keeps that safe:

- **A host alone opens nothing new.** With no pairing it is the endpoint, the logs and the mesh's sessions a paired
  host already had, and nothing else: no connection to a Pikibun server, no Pikibun of the computer's own, no
  identity key.
- **Only the host's own person gives, and only by naming the workspace.** Giving is a command in the host's own
  `0700` directory, never a request over the network. Without `--give` it only lists: each session, whom it would
  go to, the log's ID and who imported it. The host's person must have a role in the workspace.
- **Whose a session becomes is an owner's word in the log.** A record that a person was a member of the Pikibun
  server is a setting under `reserved.`, which the logs' rules keep for owners: an admin's doesn't count on any
  host. A host gives a session only to someone with a role in the workspace now.
- **Which workspace a session is in is fixed when the workspace is founded.** A host reads where a workspace was
  imported from in the founding operation of the first log of its chain that it keeps, not in a setting someone may
  change, so nobody points a workspace at another one's sessions afterwards.
- **A session is in one set of sessions at a time.** A paired host's runner for its Pikibun server closes a session
  before it is given, opens none while one is being given, and lets go of none that is working. The session's
  folder then leaves where that runner looks.
- **What a session's owner had on the Pikibun server stays behind.** Its new record carries no environment
  variables, Git address or account of the member it belonged to, and none of the tools a Pikibun server served.
- **Idle, and whole.** Only a session with nothing running or waiting is given. Its folder moves by a rename, then
  its record is written; a host stopped in between leaves a folder nobody reaches, which the next run finishes.
- **Not covered:** the file a workspace is imported from proves nothing, so whoever imports it and the workspace's
  owners decide who becomes the owner of whose sessions; anyone can found a workspace that says it was imported
  from another's, and a host's person who gives it their sessions has given them, which is why the command lists
  first; a session given by a wrong record isn't given back; a host that keeps only a handed-over workspace's
  successor believes its founding for where it came from; and every member reads which account on the Pikibun
  server each recorded person was.

## An app's side of the mesh

`MeshClient` is the mesh as an app has it: a device of kind `app` on the endpoint, the log store and the rules a
host uses ([design](mesh-apps.md)), and as a page has it, a device of kind `browser`
([design](mesh-browser.md)). No app runs it yet. What keeps it safe:

- **One implementation, not three.** The endpoint's bounds, the strict parsing, what is kept of a log and who is
  given one are a host's own code, moved to `packages/shared`. A platform supplies only what differs: bytes on
  iroh's streams, storage for texts, and a signature.
- **Nothing a platform supplies is taken on trust where it can be checked.** An operation read from storage is
  kept only if its ID is the hash of its content, and one a signer signed only if the signature fits the key the
  operation names. The peer's key is iroh's word on every platform.
- **An app decides nothing.** It computes a workspace's state to show what a person may do. A host allows a request
  from its own logs, whatever the app believes.
- **It answers about logs what a host answers, and nothing about sessions**: a person's log to whoever names it, a
  workspace's to its members' devices, the workspaces it keeps to its own person's devices and to others those
  they may read, and a code it showed, once, for 15 minutes.
- **It is nobody's device until its person says**: it makes no identity by being opened.
- **It signs no address** (proposed, [design](mesh-apps.md#where-it-is-reached)). Only a host's address is in a
  person's log, so the people someone shares a workspace with don't read which relay their phone uses, and no
  host waits for an app that isn't open. An app is reached by a code it shows, by the address a request of its
  own carried, and on a connection it holds to a host, over which that host tells it of changes.
- **A page accepts no connection and shows no code.** Its endpoint's key lasts one opening and its device key
  never leaves WebCrypto; what it keeps is in IndexedDB of its origin, and the key there is refused if it could be
  exported or isn't its record's.
- **Not covered:** whoever reads an app's storage is the device, as whoever reads a host's state directory is, and
  Native Shell has no Keychain or Keystore storage yet; whoever reads a browser's profile directory has what
  WebCrypto keeps from scripts and promises nothing more about; a person with no host that is on has no lasting
  path between their own devices; and an app or page that lost its connection hears nothing until it syncs.

## Single instance

The server holds a database lock while it runs ([One server per database](../self-hosting.md)): live state (connected hosts, requests in flight, live updates, the password hashing queue) is in memory, and a second server would split it. On Postgres the lock lives on a connection of its own, which the server keeps watching (`apps/server/src/db/instance-lock.ts`): if that connection drops it takes the lock again, and if another server got it first, or the database stays unreachable for a minute, it stops rather than run beside it.

## Host build caches

`packages/shared/src/build-caches.ts` (`buildCacheScope`, `buildCacheWrites`), `apps/server/src/build-caches.ts`, `apps/runner/src/build-caches.ts`, `build-cache-janitor.ts`; the design is [build-caches.md](build-caches.md). A build cache is a directory several sessions write, named by its inputs, so nobody can check what is in it.

- **Only people who can already change each other's sessions write one copy.** The workspace owner, admins and collaborators whose tool group has `write` share the workspace's copy: each of them can already send any session of the workspace a message that writes files there. Everyone else writes and reads only their own copy. Writer groups narrow this and never widen it, and a writer group that was deleted leaves the cache to the workspace owner rather than to everyone. The rule runs on the Pikibun server, which answers the host per session and sender; a host in `owner` mode shares nothing, and the host asks again every 30 seconds, keeping an answer it couldn't renew for 5 minutes at most.
- **The sender counts, not only the session's owner.** A session's commands run for whoever sent the message, and a member with a session role of Collaborator on an admin's session is not someone who can change every admin's sessions. Choosing the copy from the owner alone let that member write the copy every admin and collaborator reads (finding 75 of #479). So the copy comes from the owner and its access from the sender: the host names the sender of the message whose command it is about to run (`run.initiatedBy`, the admission's actor; a scheduled prompt's is the owner, a cross-session message's is the person it is sent as), and the Pikibun server answers `write` only where that sender passes the copy's writer rule, and `read` otherwise, which the host mounts read-only. An owner's own copy has the same rule (its owner, or a role that messages every session, with `write`), since all of that owner's sessions read it. While someone who fails the rule holds a session role that sends the session messages, nobody's message writes the copy from there: the owner's next build would run whatever that person's message left in the worktree. Each sender's answer is kept apart on the host, so one sender's never serves another's command.
- **Services only read, and commands without a sender get none.** A server the session keeps running outlives the message that started it and runs files later messages change, so it never gets a cache writable: the Pikibun server answers `read` for a request that names no person, and the host mounts read-only whatever it was answered.
- **An older connector gets no cache it would mount writable for the wrong person.** It names no sender and mounts read-write for every message. The Pikibun server answers it with a cache only where everyone who may send the session a message that acts passes the copy's rule, and leaves it out otherwise. A connector with the change is refused by an older Pikibun server and mounts nothing; an answer without an access is read as `read`.
- **What writes a cache is code, not a person; this is not prevented.** The rules above are about people, but a cache is written by whatever a command runs: a dependency's install script, the tests of a repository from outside the workspace, a program the agent ran after reading something hostile, a file an earlier message left in the worktree. Without caches that code is confined to its session. With a writable shared copy it can leave an entry, named by its inputs, that a later build in another writer's session runs with that session's credentials, so a shared cache carries one sandbox's compromise into the other writers' sessions, like a shared CI cache (finding 77 of #479). It is bounded, not closed: caches are off by default and the host's owner turns them on knowing this; `owner` mode keeps it within one person's sessions; caches never reach sessions on the host; senders outside the writers and services mount read-only; and `identity` tells the agent what a writable shared cache means. Keeping sessions that cloned a repository from outside the workspace off the shared copy was considered and not built: the Pikibun server doesn't know a session's clones, and a workspace's own repositories pull in unreviewed dependencies just the same ([build-caches.md](build-caches.md#what-writes-a-cache-is-code-not-a-person)).
- **Only sandboxed commands see a cache.** Sessions on the host get none, since a link a sandboxed writer left would be followed there. Read-only steps get it read-only. A cache's variable never replaces one the sandbox sets, and names the sandbox or the tools rely on (`PATH`, `HOME`, `LD_*`, `DYLD_*`, `PYTHON*`, `NODE_OPTIONS`, `GIT_*`, the proxy and CA variables, `SANDBOX_*`, ...) are refused when the cache is declared.
- **The host never follows what a session left.** The host-only levels above a cache are checked as directories, not links, before each mount; listing, pruning and eviction open each level with `O_NOFOLLOW` relative to its parent's descriptor and unlink relative to the directory's, so a directory a session swapped for a link mid-walk is skipped, never followed.
- **The disk stays bounded.** A writable cache lies outside the session's own bounded filesystem, so a connector with `--resources` keeps caches only on a dedicated filesystem (`--build-caches PATH`) the resource supervisor checks as it checks session volumes; elsewhere commands run only for the host's owner and the members they granted host commands, and the host evicts above its size limit.
- **One copy can't evict another.** Every copy on a host counts against the same root, and sessions set their files' modification times, so eviction never orders files across copies: the room is split equally between workspaces, then between each workspace's copies, with unused parts passed on, and only a copy over its share loses files, the one furthest over first and its oldest files first. A copy within its share keeps everything, however another copy is filled or dated. A file dated ahead of the host's clock is read at its inode's change time, which sessions can't set, so a future date protects nothing, in eviction or in `pikibun cache prune`. What a walk can't size (a directory nested past its depth, a copy of more than a million entries) is removed before anything that was counted, since it would otherwise hold space the others paid for; each copy's walk has its own bound, so one copy can't cut another's short. Without a dedicated filesystem such a copy is under-counted and can keep the root from reaching its limit, where nothing bounds the disk between passes either.

## CI's Rust build cache

`.github/actions/cargo` restores the crates a job built before from the repository's R2 bucket, and `.github/actions/cargo/save` stores them after the build ([mesh-native.md](mesh-native.md)). What a release restores is linked into the packages the release then signs, so whoever writes the bucket writes code into a signed release. Until this change every run with the bucket's keys saved, and a pull request from a branch of this repository has them: the iroh upgrade's pull request (run 47885356043, December 7th) uploaded the macOS and Windows objects that the `app-v0.47.0`, `0.48.0` and `0.49.0` releases restored exactly and linked (finding 110 of #654).

- **Only runs on main or a tag save.** The save step runs only where the event isn't `pull_request` or `pull_request_target` and the ref is `refs/heads/main` or a tag. The runner evaluates that condition before the step, so a build script that wrote `GITHUB_ENV` or `GITHUB_PATH` can't change it, and on any other run the keys don't reach a step after the build. `r2.sh` checks the same again. A pull request, or a run by hand on a branch, restores what main and the releases built and writes nothing; a fork's pull request has no keys at all.
- **Older objects are left behind.** The key's version went from `cargo-v2` to `cargo-v3`, so nothing a pull request saved before is restored again; each job's first run after the change builds from nothing.
- **The write keys are an environment's, not the repository's.** A pull request from a branch of this repository runs its own copy of the action and of the workflows, so checking the ref in `r2.sh` or in the save step wouldn't stop its author from writing the bucket on purpose, with a step of their own that uses a repository secret. So the write key (`R2_WRITE_ACCESS_KEY_ID` and `R2_WRITE_SECRET_ACCESS_KEY`) is a secret of the `rust-cache-write` environment, whose deployment branches are `main` and the release tags (`app-v*.*.*`), and of `release` for the jobs a tag's run builds there (a job has one environment). Each job that builds Rust sets `environment:` to that name only where the event isn't a pull request and the ref is main or a tag, and to nothing on any other run; a pull request's workflow that names it anyway fails at the start of the job, since its ref isn't allowed to deploy there, and gets no secret of the environment. Every other run has only the repository's read-only key (`R2_READ_ACCESS_KEY_ID` and `R2_READ_SECRET_ACCESS_KEY`, an R2 token with object read on that bucket alone), which restores the cache and can't upload, delete or copy. A restore on such a run doesn't mark the object as used (that copy is a write), so only main's and the tags' runs keep a cache from expiring. The repository holds no write key. The save step takes the write key alone, so a read-only key is never used to write.
- **Not covered: who may change the environment or the read-only key.** Whoever can edit the environment's branch rules or secrets, or the repository's secrets, can still write the bucket: the repository's administrators, who can also change the `main` ruleset. An environment must not get required reviewers, which would hold every main run until a person approves it. GitHub's own Actions cache (`actions/cache`, used for Native Shell's download) isn't affected: a pull request's entries are scoped to its own ref, and a tag's run reads only its own and main's. It concerns whoever can push a branch to this repository, who can't otherwise get unreviewed code into a release, since a release tag must be on `main`.

## CI's own Mac

`.github/workflows/ci.yml` runs the macOS part of its `platforms` job (the Seatbelt sandbox's conformance tests, the native sandboxes' and the host and mesh tests) on a Mac of ours when the repository variable `MAC_RUNNER` names its runner's label (`pikibun-mbp`) and the Mac is online and idle, and on GitHub's `macos-latest` otherwise (#867). Until the owner installs the throwaway VMs described below, that runner isn't a throwaway virtual machine: its jobs run as a local, non-admin account of a machine we keep, with that machine's network and no egress proxy, outside any session's sandbox (#870).

- **Only merged code runs there.** The `changes` job asks for the Mac only on a push to `main`. Every pull request's run, from a fork or from a branch of this repository, Dependabot's, a run by hand on any branch, a merge queue's (none is configured) and the CI a release calls run on GitHub's runners. A session's first push opens a draft pull request, and CI runs on it before anyone reviews it; that code, and whatever the session read on the web while writing it, never reached the Mac this way. Pull requests give up the Mac's speed for it.
- **The condition is in the file a pull request changes, so it routes and doesn't guard.** A branch's run takes that branch's `ci.yml`, so a branch that edits it can name the runner's label, which is in the public job logs. Two repository settings, which no file records, are what keep a stranger's code off it; check both before changing either, and after any change to the runner:
  - Fork pull requests' runs wait for approval for **all external contributors** (Settings, Actions, General; `gh api repos/OpenCara/pikibun/actions/permissions/fork-pr-contributor-approval` answers `all_external_contributors`).
  - The runner has **its own label alone**, without the default `self-hosted`, `macOS` and `ARM64` (`gh api repos/OpenCara/pikibun/actions/runners`), so a workflow that asks for `self-hosted` or a macOS runner by kind never lands there: only one that names `pikibun-mbp` does.
- **Read a fork's workflow changes before approving its run.** Approving runs the fork's own `.github/workflows` and `.github/actions`, whatever they say: look for a changed `runs-on` or a new job first, and don't approve one that names the runner or that you can't read through.
- **Not covered: a branch of this repository that names the runner on purpose.** Whoever can push a branch, which agent sessions can, can still send that branch's own run to the Mac by editing its workflow. Once each job has a VM of its own (below), such a run gets a fresh one: it can do there what a job on GitHub's runners can, and leaves nothing for `main`'s next run, though it still takes the Mac's turn. Keeping it off the Mac altogether takes an organization runner group limited to selected workflows on `refs/heads/main`.
- **A release doesn't take the Mac's result.** `release-ci.yml` accepts a passed push run on the tagged commit only if every job of every attempt ran in the runner group GitHub's API names "GitHub Actions"; a job on any other runner, or jobs it can't list, makes it run CI again, and a run a release calls never asks for the Mac. Since `main`'s pushes normally do their macOS part there, a release usually runs CI once more, about the time of a CI run.
- **Not reset between jobs until the owner installs the VM runner.** Until then the runner isn't ephemeral: its account's home, the tool cache (`setup-node`'s Node, pnpm's store), `~/Library/Preferences` and the keychain list the `platforms` job's keychain step writes, a crontab, and any process a job leaves running all outlast the job, so one job can change what later ones run, `main`'s included. Only merged code runs there, which bounds who can. The fix, a throwaway macOS VM for each job, is in the repository ([Each job in a throwaway VM](#each-job-in-a-throwaway-vm)); installing it is the owner's step on the machine (#870).

### Each job in a throwaway VM

The owner's decision on #870: the Mac stops running jobs itself. It runs `scripts/mac-runner/runner-loop.sh`, which gives each job a macOS virtual machine of its own, with [tart](https://tart.run), and deletes it afterwards. Until the owner installs it (the checklist is in the pull request that added it, #929), everything above holds as it is: `MAC_RUNNER` names `pikibun-mbp`, the old runner runs on the Mac, and nothing is reset between its jobs.

- **The host Mac never runs a job's code.** A LaunchAgent of the account that runs tart (`com.opencara.pikibun.mac-runner`, loaded by `scripts/mac-runner/install.sh`) starts the loop from a copy `install.sh` made of the reviewed script, not from a checkout a later pull would change. Each round, the loop clones the local image `pikibun-ci` into `pikibun-ci-job-<time>` (an APFS copy-on-write clone, with a new MAC address and serial number), asks GitHub for a just-in-time runner configuration (`POST /repos/OpenCara/pikibun/actions/runners/generate-jitconfig`: the Default group, and the label `pikibun-mbp` alone, as the old runner had, so the settings above still hold), writes it into a temporary directory only its account can read, and starts the VM with that directory shared read-only, without graphics, audio or clipboard. In the VM, an agent of the account that logs in automatically (`guest/start-job.sh`) reads the configuration and runs `run.sh --jitconfig`: that runner takes one job, GitHub unregisters it when the job ends, and the VM shuts itself down. The host then stops what is left, deletes the VM and the directory, and unregisters the runner if it still exists. A round that was interrupted (a crash, a reboot, `launchctl bootout`) leaves VMs named `pikibun-ci-job-*` and offline runners named `pikibun-mbp-vm-*`, which the next round deletes first.
- **Limits on one VM.** One that has no online runner `BOOT_MINUTES` (10) after it started is deleted, and so is one whose runner, once seen online, has been offline that long. A failed read of the runner's state (a GitHub error, a timeout: each call has 30 seconds) changes nothing, and neither does a failed renewal of the App's token, which keeps the one it has and tries again at the next read. A round fails when its VM didn't start, `tart run` ended with an error, or the VM shut down while its runner was still registered without having taken a job; the loop then waits longer after each failed round (1 minute, doubling to 30), so a fault doesn't clone and register a VM every minute. One whose runner waited `IDLE_HOURS` (6) without a job is unregistered and replaced, so a waiting VM doesn't get old. A job past `JOB_HOURS` (3) is stopped; the `platforms` job's own limit is 20 minutes. One VM at a time: Apple's licence allows two macOS VMs on a Mac, and one keeps the host's CPU and memory for it.
- **What a job can reach.** The VM's own disk, thrown away afterwards; its `admin` account with passwordless `sudo`, as cirruslabs' images have it, so a job can change anything in its VM and nothing after it; the shared directory, read-only, with that VM's own configuration, already used by its runner and good for no other registration. Nothing of the host's: no folder but that one, no keychain, no credential. Leaving the VM takes an escape from Apple's Virtualization framework.
- **Network fencing.** `NETWORK=softnet`, the default, uses tart's [Softnet](https://github.com/openai/softnet) (`openai/tools/softnet` in Homebrew; macOS 26 on the host; the `softnet` binary needs its SUID bit or passwordless `sudo`, as its README says, and the loop won't start without it). The VM then sends only from its own MAC address and the address Softnet's DHCP gave it, and only to globally routable IPv4 addresses and to its bridge's gateway: not the local network (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), not the router's admin page, not another VM. The gateway is the host itself, which answers the VM's DNS there, so any service of the host's that listens on all addresses is reachable from the VM: keep the host's firewall on (System Settings, Network, Firewall, with stealth mode) and the host's own services on `localhost`. `SOFTNET_BLOCK` and `SOFTNET_ALLOW` tighten or widen that by CIDR (`SOFTNET_BLOCK=0.0.0.0/0` with an allow list is a default deny), but GitHub, npm, Node.js's and the actions' downloads come from wide CDN ranges that change, so an allow list by address breaks jobs and isn't proposed. `NETWORK=nat` is tart's default network, which reaches the local network too: only by choice. Not covered: the internet is open both ways the job initiates, so a job can still send what it has (its checkout, public; its `GITHUB_TOKEN`, with `ci.yml`'s permissions, valid for the job) anywhere, as on GitHub's runners.
- **The registration credential stays on the host.** A just-in-time configuration takes the repository permission Administration: write. The loop takes either of two, from `~/.config/pikibun-mac-runner/config`:
  - **A GitHub App (preferred):** one of the organization's, installed on `OpenCara/pikibun` only, with the repository permission Administration: read and write and nothing else, no webhook. Its private key is a file beside the config (`APP_ID`, `APP_KEY`). The loop signs a JWT of 10 minutes with it and asks for an installation token narrowed to that repository and that permission, valid an hour, which it renews after 45 minutes. It belongs to no person and expires on its own.
  - **A fine-grained personal access token** for `OpenCara/pikibun` only, with Administration: read and write (`TOKEN_FILE`). It is a person's, and lasts until its expiry date.

  The directory is `0700` and every file `0600`; the loop refuses a file another account could read or write. It passes the token to `curl` through a file descriptor, never on a command line, and never writes it to a log. The VM gets the just-in-time configuration alone, which registers that one runner, once, in the Default group with that label, and is spent when the runner starts. Administration: write can change the repository's settings and its runners, which is why it never enters a VM; the account that holds it on the host is then what remains to protect: give tart an account of its own, which isn't an administrator of the Mac. `RUNNERS_TOKEN`, the Actions secret the `changes` job lists runners with, is a different credential and stays as it is.
- **Routing stays as it is.** The loop keeps one VM waiting with an online, idle runner labelled `pikibun-mbp`, which is what the `changes` job looks for, so `MAC_RUNNER` keeps its value. Between one VM's end and the next one's registration (a clone and a boot, about a minute) the Mac counts as busy and that push's macOS part runs on GitHub's runners. A release still doesn't count a run whose macOS part ran there (the VM's runner is in the Default group, not "GitHub Actions"); counting a VM's run is a decision for later, not made here.
- **The image is rebuilt from the repository.** `scripts/mac-runner/image.pkr.hcl`, built by `scripts/mac-runner/build-image.sh` with Packer's tart plugin (pinned): cirruslabs' `macos-tahoe-base` pinned by digest, the Command Line Tools (`git`, and `swiftc` for the Metal probe of `tests/native-sandboxes.test.ts`), Node.js 24 and pnpm (`packageManager`'s version) in `/usr/local`, and the Actions runner, each download checked against a pinned SHA-256, plus the login agent. The workflow still installs its Node with `setup-node` and pnpm with `pnpm/action-setup`, into the VM's tool cache, which goes with the VM. The image keeps cirruslabs' `admin`/`admin` login and SSH, which Packer uses to build it; with Softnet the VM's address is on the host's bridge alone, so only the host reaches them. Bumping a pin and building again replaces the image; the loop's next clone takes it. A runner older than GitHub accepts updates itself when it starts, which costs a minute: rebuilding about monthly with the current runner avoids that.
- **What a job sees differently.** The VM's `admin` logs in automatically, so it has a login keychain, and `ci.yml`'s "A keychain for the runner's account" step leaves it as it is. `runner.environment` is still `self-hosted`.
- **Not covered: the host's state.** The Mac has to stay awake and logged in to the account the LaunchAgent belongs to; asleep or logged out, there is no waiting VM and pushes' macOS part runs on GitHub's runners. The loop's log is `~/Library/Logs/pikibun-mac-runner.log`, and each VM's console output is in `~/Library/Logs/pikibun-mac-runner/` for 14 days.
