# Design: sessions that use plain Git through a host egress proxy

> **From before the mesh.** This note describes Pikibun with a Pikibun server. [Pikibun as a mesh](mesh.md) replaces that server, and [what went with it](mesh.md#what-went-with-the-pikibun-server) says what of this is gone. What a host itself does, in its sandbox and with its sessions, is as described here unless a mesh note says otherwise.

> Approvals were removed: nothing in a session waits for a person's approval any more. A call runs, as [What a session may do](../approvals.md) describes, or is refused. What this document says about approval cards, permission requests and Auto-approve describes the design before that.

Status: implemented: phases 1 (the egress proxy and Git relay), 2 (clone sessions), 3 (the host cache for clones), 4
(session-branch pushes, and backups and moves of clone sessions) and 5 (every session clones; pinned sessions are
read-only, and the pin machinery is gone). This replaced the pinned snapshot model; the host cache it shares is in
[repository-cache.md](repository-cache.md).

## Goal

A session starts with an empty sandbox. The agent uses Git as usual (`git clone`, `checkout`, `fetch`) and other
HTTPS clients as usual. Credentials and policy stay outside the sandbox, in a proxy on the host and in the control
plane. Nothing is resolved, downloaded or pinned when a session is created.

The rules this keeps from today:

- **No credential enters the sandbox.** A sandboxed process can read and send anything it holds, so it holds none.
- **Session owners read with their own accounts.** On a shared host the host owner's credentials never serve other
  members' sessions, and owners' tokens never reach other people's hosts, except a host its owner chose to trust with their account (**Trust with my account**). (Since direct transfers, below, the control plane may give
  a host a token that can only read one repository; the owner's own account still reaches only the owner's own hosts and those they trust.)
- **Policy is enforced where the agent can't change it:** in the runner, outside the sandbox, and in the control plane.

## Phases

1. **Egress proxy (this change).** The sandbox's only network is a per-session proxy on the host. Git reads of the
   workspace's repositories go to a control-plane relay that adds the session owner's credential; other HTTPS
   follows a per-workspace network policy (off, allowlist, open).
2. **Repositories on demand, no pins.** Sessions start empty; the agent clones what it needs with plain Git. The
   commits served and pushed are recorded for audit instead of pins. Branches are plain Git.
3. **Host cache.** A bare mirror per repository on the host, filled by the host and mounted read-only into sandboxes
   authorized for it; sessions borrow its objects through `objects/info/alternates` (a `git` shim adds
   `--reference-if-able` to clones of bound repositories). Keep refs per live session, prune with a grace period,
   `pikibun cache add` / `pikibun cache prune`. Sparse checkout and partial clone served from the mirror.
4. **Pushes and durability.** Pushes to the session branch (`pikibun/<title-slug>-<short id>`) go through the proxy without
   approval; pushes elsewhere need approval. Pull requests, comments and merges keep the broker. Backups and moves
   keep each clone's local work (branches, unpushed commits, uncommitted changes) as a Git bundle and clone the rest
   again. (The first plan pushed a WIP commit to the session branch instead; see below for why it doesn't.)
5. **Removal.** Pin resolution at creation, archive downloads and their validation, `repositoryLimits`,
   `git_repin`, the push rewrite (`pushPrepare`) and snapshot restores go away. Sessions created before the change
   stay readable but frozen.

## Phase 1: the egress proxy

### In the sandbox

Every `bwrap` invocation already unshares the network namespace, leaving only loopback. For shell commands
(`bash` requests only), the runner bind-mounts the session's proxy socket read-only at `/run/pikibun/egress.sock`,
and the sandbox helper relays the loopback port `127.0.0.1:41080` to it byte for byte. Commands get:

- `HTTPS_PROXY` / `HTTP_PROXY` (both cases) pointing at the loopback port, `NO_PROXY` for loopback, and
  `NODE_USE_ENV_PROXY=1`;
- `GIT_CONFIG_COUNT` entries rewriting `https://` remotes, and SSH remotes of github.com, gitlab.com and
  bitbucket.org, to `http://127.0.0.1:41080/git/<host>/<path>`;
- `PIKIBUN_EGRESS_STATUS`, the proxy's status endpoint;
- the host's trusted certificates (`trust-store.ts`), bound read-only at `/etc/ssl/certs/ca-certificates.crt` and named
  by `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO`, `REQUESTS_CA_BUNDLE` and `NODE_EXTRA_CA_CERTS`. The sandbox has
  no `/etc`, so without them only clients with a store of their own (Node) could verify a tunnel's host (#63). The
  runner writes them into the session's private root at each open, from the host's system store (Node's bundled store
  where it has none) plus its `NODE_EXTRA_CA_CERTS`; no other file of the host's `/etc` is mounted.

None of this is a boundary: a command that ignores it has no network at all. File tools, commits and the other helper
steps get neither the socket nor the variables.

### The proxy (`apps/runner/src/egress.ts`)

One `EgressProxy` per open session, listening on a Unix socket in a private per-process directory (socket paths are
limited to about 100 bytes). Only that session's sandbox can reach the socket, so every request it serves is that
session's. It asks the control plane for the session's **grant** (network policy and workspace repositories), caches
it for a minute, and keeps a stale one for up to five minutes if the control plane is briefly unreachable.

- **`/git/<host>/<path>/info/refs?service=git-upload-pack` and `…/git-upload-pack`** for a workspace repository
  (matched against `bindingRemote`, case-insensitively, with or without `.git`) are relayed to the control plane.
  Other repositories on a host the policy allows are read without credentials. On the big forges (`PUBLIC_GIT_HOSTS`:
  github.com, gitlab.com, bitbucket.org, codeberg.org) the proxy makes both requests itself (`#relayPublic`, through
  `fetchGit` with no authorization), for a plain repository path only (`publicGitRemote`: no percent-encoding, dot or
  empty segments), so they reach nothing but that forge's upload-pack endpoints for that path. A moved or renamed
  repository's redirect (301, 302, 307, 308) is followed up to three times (`publicGitFetch`), only to the same endpoint
  of another such path on those forges, with the same query and body; any other redirect reaches Git as a refusal. The
  upstream request is aborted when Git disconnects. Those names are fixed,
  not picked by the session, so the host's own DNS and proxy may route them, as for workspace repositories read
  directly; a tunnel would be refused where they resolve to fake-IP addresses, and gitlab.com's would be intercepted for
  its API. Other hosts get a redirect to their real `https://` URL, which the client then fetches through the tunnel
  below. Everything else, and every `git-receive-pack`, is refused with a `text/plain` reason that Git shows as
  `remote: …`.
- **`CONNECT host:443`** opens a tunnel if the policy allows the host and every address it resolves to is public
  (no loopback, private, CGNAT, link-local, multicast or documentation ranges, IPv4-mapped included); the
  connection goes to a checked address, so DNS can't be swapped in between. One exception: on a host whose DNS answers
  with a local proxy's fake-IP addresses (198.18.0.0/15: Clash, mihomo, sing-box, Surge, a TUN mode), a name the
  policy names itself exactly (`hostNamed`: an allowlist's exact domains, not its `*.` entries, and package registries,
  and in open mode the package registries) may resolve to them, as the host's own traffic does; that proxy resolves the
  name again on its side, where nothing checks the address, so names a session picks (any host in open mode, any
  subdomain under a `*.` entry) and bare 198.18 addresses are refused, saying why. A host's owner who trusts that proxy
  with every name turns on `HostConfig.fakeIpTunnels` (Settings → Hosts → the host → Configuration → Advanced → Fake-IP proxy, off
  by default, owner-only): then any host the policy allows may resolve to fake-IP addresses, accepting that a name a
  session picks which really points at the host or its network is reached through that proxy on port 443. The proxy
  asks for it on each such tunnel (the connector caches the host's configuration for 30 seconds) and counts an error as
  off; bare 198.18 addresses stay refused. The proxy never looks inside tunnels.
  Other ports and plain-HTTP proxying are refused.
- **`/__pikibun/status`** shows the policy, the relayed repositories and the last 50 decisions (the proxy keeps
  200 in memory).

### The control plane (`apps/server/src/authority/network.ts`)

- `GET|PUT /api/workspaces/:id/network-policy`: members read, owners and admins write (audited as
  `workspace.network_policy.updated`). Stored in `workspace_network_policies`; no row means `open` (`defaultNetworkPolicy`). It meant
  `off` until [open defaults](security-rationale.md#open-defaults), whose migration wrote `off` as a row for every shared
  workspace that had none. Included in workspace exports.
- `POST /api/connectors/self/network` (and `/api/internal/network`): the grant for one session, only for the
  connector serving it over its current connection. Archived sessions get none.
- `POST /api/connectors/self/git/relay/:bindingId/:service?sessionId=…` (and `/api/internal/git/relay/…`), `service`
  being `info-refs` or `upload-pack`. Each request re-checks the session's authority and the connector, requires the
  binding to belong to the session's workspace, loads the session owner's own account for it, verifies the
  repository's identity on every request, adds the owner's credential
  (`ownerGitAuthorization`) and streams the provider's answer back after checking its content type. Upload requests
  are bounded to 64 MiB. Refusals by the provider become fixed, credential-free reasons.

### Not in phase 1

- Pushes through the proxy (phase 4: only the session branch, in clone sessions); `git_push` keeps working as before.
- Hosts without the sandbox: their commands use the host's network directly, and the policy doesn't apply.
- Persisting the proxy's decisions: they live in memory for the open session.
- Shell commands still stop after the host's command time limit (an hour by default; 30 seconds at first), which limits large clones
  until the host cache (phase 3) or a longer limit in the host's configuration.

## Phase 2: clone sessions

### Which sessions clone

A session is created as a **clone session** (`sessions.repository_mode = 'clone'`, `SessionRecord.repositoryMode`) when
its host's connector advertises `plainGit` (sandboxed connectors of this version) and can run the session owner's shell
commands: the host has resource limits (`productionShell`), or the owner is the host's owner (or, since, holds a host
command grant there, on a connector advertising `unboundedShellGrants`). The session's agent must
also have `bash` (a session started from a model always does). Shell access is what cloning needs, so elsewhere
sessions keep pinning as before, and an agent with only file and Git tools keeps its pinned snapshots; phase 5
revisits that. The mode is immutable like the pins
(a trigger refuses updates), carried by restores, and required of a host a clone session moves to.

A clone session pins nothing: creation checks the workspace has a repository and that its bindings don't change before
the insert, but resolves nothing with the owner's accounts. The relay checks the owner's own access on every read.

### In the session

- The worktree starts empty. The agent clones through the proxy, fetches and switches branches with Git, and commits
  with Git. The instructions say so and list the workspace's repositories from the grant.
- `git_status`, `git_commit` and `git_repin` are not offered, and their operations are refused; the control plane
  refuses repins of clone sessions too.
- `git_push {directory, branch, pull_request?}` pushes a clone. The runner reads the clone's checked-out commit and its
  `origin` (`clone-head`), maps the origin to a workspace repository (`repositoryForRemote`: `https://`, SSH and the
  proxy's own form) and asks for approval of `{kind, repository, directory, branch, commit}`, `repository` being that
  binding's path.
- The push broker and the GitHub broker resolve a clone session's repository from the workspace's bindings
  (`cloneSessionRepository`) instead of its pins; everything else about minting, policies and pull requests is
  unchanged.
- `performClonePush` sends the commit as it is: the remote's advertisement gives the branch's tip and the other tips;
  the sandbox (`clone-push-prepare`) reports which tips the clone has, whether the branch's tip is an ancestor of the
  commit, and the new commits; a branch that moved is refused (fetch and merge or rebase first); the pack
  (`clone-push-pack`) excludes what the present tips reach. Git runs in the clone read-only, with its own config but the
  hardened flags, inside the sandbox.
- `git_push {directory, branch, tag}` creates a lightweight tag instead, and moves no branch (`performTagPush`). The
  operation carries `tag`, so the approval names it. The remote's `refs/heads/<branch>` must exist, and the clone must have
  its tip and count no commits between it and the clone's commit (`clone-push-prepare` with that tip as the only tip), so
  the commit is already on the branch. A tag already at another object is refused, one at the commit is up to date, and
  the pack is empty. In the control plane, tag pushes check the owner's repository-level push permission (Azure DevOps:
  CreateTag on the tag's token) instead of the branch's, skip the default-branch policy, take no pull request, and mint
  with the `ref` claim `refs/tags/<tag>`. Through the proxy, tags are refused like any ref but the session branch.

### Not in phase 2

- Clone sessions have backups as before; the snapshot includes the clones and their `.git`, so large clones hit the
  backup size limit until durability moves to the session branch (phase 4).
- Recording the commits served by the relay; pushes are recorded in the push ledger as before.

## Phase 3: the host cache for clone sessions

Hosts whose configuration keeps a repository cache keep one bare mirror per repository ([repository-cache.md](repository-cache.md)),
which pinned sessions were checked out of until phase 5. Clone sessions borrow from the same mirrors.

- **Filled with the host's own Git credentials.** Before a session asks for a mirror, the relay lists the repository's
  branches and tags with the session owner's own account, which confirms they may read it. `RepositoryCache.refresh`
  then fetches the history of the listed tips the mirror lacks straight from the provider, with the credential Git on
  the host would use (or anonymously, for a public repository on a host without one), and mirrors that listing. No
  pack goes through the relay for the cache. Refreshes are serialized per repository with a lock, report progress, and
  try again after a failure another attempt may get past.
- **Waited for by the clone.** Clone sessions' shell commands get a `git` shim first on `PATH`. For `git clone` of a
  URL, it asks the proxy's `/__pikibun/mirror?remote=…`, which maps the URL to a workspace repository, confirms the
  owner's access, makes its mirror ready (`RepositoryCache.ready`) and answers its path in the sandbox, streaming the
  fill's progress until then (one JSON object per line, with a heartbeat); the shim then adds `--reference-if-able`.
  A mirror's first fill is waited for however long it takes, and the shim says so on stderr: the clone never downloads
  the repository through the relay beside it. The fill goes on if the command stops (its time limit, say), so running
  the clone again picks it up. A mirror filled before is refreshed first, but borrowed as it is after 10 seconds. Only a
  mirror the host can't fill at all (its credential can't read the repository, or the relay's listing of it fails the
  same way every time) lets the clone go ahead without it, with the reason. A dropped connection is asked again while
  the fill goes on, and so, twice, is a failure another attempt may get past (answered with `retry`: the relay was busy,
  failing or too slow to list the repository just now, or the host's download kept breaking off); a mirror that stays
  unavailable stops the clone, to be run again. Relayed reads keep to their caller's time limit (`relayFetch` honours
  its signal), so a relay that hangs is a failure to ask again rather than a wait without end. Clones that already chose `--reference`, `--shared` or `--dissociate`, and
  everything else, run Git unchanged.
- **Mounted only while authorized.** A mirror is mounted read-only at `/repository-mirrors/<provider>/<host>/<id>.git`
  (`mirrorPath`) for shell commands and for the steps that run Git in a clone (`clone-head`, `clone-push-*`; a
  borrowing clone can't read its objects without it). Each open creates the mirror of every workspace repository the
  host lacks, empty, before any command runs. It is mounted only while the repository is in the session's grant and the
  relay let the owner read it in the last 10 minutes: after a ref listing through the relay confirms it, at the first
  step that needs it and again every 10 minutes, or when a clone asks for it. A refusal from the relay (a 4xx other than
  a timeout or rate limit), or the grant dropping the repository, unmounts it for the rest of the open; a timeout, a
  rate limit or an outage only leaves it out of that step. Mounts are fixed when a step starts: a mirror the command's
  step couldn't mount fails its clone with a message to run it again, rather than cloning without it.
- **Kept and pruned.** Each refresh moves the session's keep ref (`refs/pikibun/sessions/<hash>`) to a new commit whose
  parents are its previous keep commit and the branch tips it saw (500 per commit, chained), so the objects its clones
  borrowed stay reachable; each confirmation moves it on too (`touch`), dating its last use. `pikibun cache prune
  --older-than DAYS` drops keep refs older than that and runs `git gc` with the same cutoff; pins are never dropped.
  `pikibun cache list` shows sizes and how many sessions and pins each mirror keeps.
- **Older control planes.** A grant without provider repository ids still works; its repositories just get no mirror.
- **The macOS sandbox** (Seatbelt) has no bind mounts. Its clone sessions get the same Python shim, in the layout's
  `bin` first on `PATH`, with the developer tools' Python in its `#!` line; it finds the session's proxy port and
  credentials in `PIKIBUN_EGRESS_STATUS` and runs the developer tools' Git (`SANDBOX_GIT`). The proxy answers a mirror's
  path on the host (`SessionMirrors` with `hostPaths`), and each step that runs Git in a clone gets a read grant for
  every authorized mirror (`MIRROR_<n>` profile parameters, resolved with `realpath`, as Seatbelt matches real paths),
  fixed when the step starts as a mount is. A mirror the step wasn't given is unreadable rather than missing, so the
  shim checks that it can list the mirror's objects. A clone restoration takes a host path only if the step was
  given it (`SANDBOX_MIRRORS`).
- **Sessions on the host** run the host's Git as the connector's user, with no proxy. Their commands find
  `HostGitShim`'s `git` first on `PATH`: a POSIX shell launcher that runs the next `git` on `PATH`, except for
  `git clone`, which goes to a Node program. That program asks the runner over a private Unix socket, with the session's
  token, for the mirror (the same `SessionMirrors.mirror`: the owner's listing through the relay, then the fill), and
  adds `--reference-if-able` with the mirror's host path. Its answers and messages are the proxy's. The session
  confirms its mirrors and moves their keep refs now and then while commands run. Nothing confines such a session, so
  the cache's read-only rule doesn't hold for it; it holds nothing the connector's user can't reach anyway. On Windows
  the launcher runs in Git for Windows' bash: the socket is a named pipe, and the launcher turns the real git's MSYS
  path into a Windows one (`cygpath -w`) for the Node program.
  - **Inside another session's git.** A session on the host can start another (running Pikibun's own tests, or a
    connector), so `PATH` may hold several Pikibun gits. The "next `git` on `PATH`" skips them all, not only its own:
    a directory whose parent holds `git-clone.cjs` (another `HostGitShim`) or which holds `git-shim.cjs` (the Windows
    sandbox's). Skipping only its own, each took the other for the real git and handed it the clone, which handed it
    back: one `git clone` started Node programs without end, each waiting on the next, until the host (a WSL host,
    whose sessions then couldn't start their extension processes within 60 seconds) ran out of memory. The innermost
    git alone hands the clone over. As a backstop, the Node program counts how deep it runs inside itself
    (`PIKIBUN_GIT_SHIM_DEPTH`, passed to the git it runs) and refuses past `GIT_SHIM_MAX_DEPTH` (8). On Windows the
    session's `BASH_ENV` is its `path.sh`, and the owner's own `BASH_ENV` goes in `PIKIBUN_BASH_ENV`: inside another
    session's git, the owner's one is the `PIKIBUN_BASH_ENV` already set (its name in any case, as Windows has it),
    never a session's `path.sh`, which would run itself without end: one an earlier connector set to a `path.sh` is
    emptied.
- **The Windows sandbox** has no bind mounts and no Python. Its clone sessions get the same Node program, asking the
  session's proxy as the Python shim does (port and credentials from `PIKIBUN_EGRESS_STATUS`), behind a busybox `sh`
  launcher in the layout's `bin`, first on `PATH`, that runs `SANDBOX_GIT` for everything but `git clone`. Each step
  that runs Git in a clone gets the session's authorized mirrors as read-only container paths, fixed when the step
  starts; a mirror it wasn't given can't be listed, and the clone stops to be run again, as in the other sandboxes.
  It adds no LFS filters: Git would run them through Git for Windows' `sh`, which can't start in the container.

### Not in phase 3

- Shell commands still stop after the host's command time limit (an hour by default; 30 seconds at first). A first clone of a big
  repository can outlast that; its mirror keeps filling in the runner, so the clone run again borrows from it.
- Pre-filling a mirror without a session: which repositories to fill, and when, needs a session to say.

## Phase 4: pushing the session branch

A clone session's own branch is named for its work when the session is created: `pikibun/<title-slug>-<short id>`
(`sessionBranchName`), for example `pikibun/add-dark-mode-toggle-1a2b3c4d5e6f` for a session titled "Add dark mode toggle".
The slug comes from the title, which the apps take from the first prompt; the first 12 hex digits of the session id (48 random bits) keep
sessions with the same title apart (the column is unique too). It is stored in `sessions.branch`, is immutable (renaming
the session doesn't move it) and reaches the host in the runner binding (`session.branch`). A restored or moved
session gets a branch of its own, never its source's. Sessions from before named branches, and those started on a
connector that doesn't advertise `sessionBranches`, keep `pikibun/<session-id>` (`sessionBranch`). The branch is given
to shell commands as `PIKIBUN_SESSION_BRANCH`. The agent pushes it with plain Git, without approval; every other branch still goes through
`git_push` and its approval, and so do pull requests (the agent calls `git_push` with the session branch once it has
pushed it). Pinned sessions push only with `git_push`.

- **In the proxy.** `info/refs?service=git-receive-pack` (`receive-refs`) and `git-receive-pack` (`receive-pack`) of a
  workspace repository are relayed only when the session has a branch. The proxy reads a push's command section
  (`readPushCommands`: pkt-lines up to the first flush, at most 64 KiB) and lets through exactly one command that creates
  or moves `refs/heads/<session branch>` (`sessionBranchRefusal`); anything else is answered as a forge answers it
  (`pushRejection`: `ng <ref> <reason>`, on side-band 1 when negotiated), so Git shows `! [remote rejected] … (reason)`.
  Git's probe before a chunked upload (a lone flush) is answered here. The pack then streams to the control plane as Git
  sends it, up to 2 GiB. Closing the proxy (a session closing, as when its connector stops; a reconnect leaves sessions open) waits for pushes under way,
  within the relay's hour, so Git hears how one the forge took went.
- **In the control plane** (`push/session-branch.ts`, behind the same relay route). Only clone sessions, and only while the
  owner holds `write` on them, no restore or move is pending, and the binding is still configured. As for an approved
  push, the owner's own account must be able to push the repository (`pushTarget`), and the binding's default-branch
  policy applies. The command section is checked again, then the workspace's push
  identity is minted (`mintPushToken` with `relay`) and used by the control plane itself: the owner's token needs no
  reset, the host's own Git credentials can't serve (`host_git_credentials_relay`), and the owner's account still serves
  only sessions on their own hosts. The advertisement and the push each mint, and an installation token is revoked once
  its answer has streamed back. Each push is audited as `git.push.session_branch` with its old and new commit.
- **Errors.** The control plane's refusals of the advertisement reach Git as `remote: …` text, which covers a missing or
  unusable push identity and missing permission before any pack is sent. Answers the proxy gives itself (a probe, a
  rejection) come once the request is read, so the connection stays up for Git to read them.
- **Force pushes** of the session branch are allowed: it is the session's own, and receive-pack can't tell a fast-forward
  from a rewrite without the objects. Branch rules on the forge can forbid them; pull requests from it are opened with
  `git_push` and its approval.
- **The owner's account** as push identity still serves only sessions on the owner's own hosts, although its token stays
  on the control plane: on another person's host, that host's owner decides what the session pushes under the member's
  name. A member who trusts a host with their account (`member_trusted_hosts`) accepts that for that host, and their
  sessions' relayed pushes there go ahead ([security rationale](security-rationale.md#the-owners-account-on-other-peoples-hosts)).

### Not yet

- A push's upload must finish within the control plane's request timeout (Node's default is five minutes) and its
  outbound fetch's; the proxy itself allows an hour.

## Phase 4: backups and moves of clone sessions

A clone session's backup (and the snapshot a move carries) keeps its clones' local work, not the clones: what a clone's
`origin` already has is cloned again on restore. That keeps backups small whatever the repository's size, and works for
clones that borrow from the host's mirror.

- **Taking it** (`clone-backup`, before the snapshot). The helper finds the worktree's clones (directories up to four
  levels down holding a `.git` directory, clones inside clones included; `node_modules` is not searched) and, in each,
  without touching its HEAD or index: records `origin`, the checked-out branch, HEAD and every local branch (a name Git
  allows but `validPushBranch` doesn't fails the backup rather than being dropped); commits the working tree (untracked
  files included, ignored ones and clones inside it not) on top of HEAD from a copy of its index, so sparse checkouts
  stay as they are, or uses HEAD when nothing changed; and bundles that commit and the local branches, less what
  `refs/remotes/origin/*` reaches. Bundles share a 16 MiB budget. The snapshot (`files`) then leaves the clones out. The
  backup lists them as `clones` (`CloneBackup`); restorations still pending are carried as they were.
- **Restoring it** (`restore.ts`). Only into a clone session. Each clone is checked (path, branch names, commits, bundle
  header, no duplicate paths); clones may nest, and a pending clone may share its path with files. Its bundle and the
  list of pending clones are staged in the worktree's `.git/pikibun-clones`, which shell commands see read-only.
- **Opening the restored session.** Pending clones are cloned again in the background, as a cache host prepares pinned
  repositories, and runs wait for it. For each (`clone-restore`, with the proxy socket and the mirrors): its origin must
  be one of the workspace's repositories; where the host keeps a cache, the mirror is made ready (with the host's own Git
  credentials, once the relay confirms the owner's access) and borrowed from; `git clone --no-checkout` goes through the
  proxy into a staging directory; commits the bundle builds on that the origin no longer lists (a branch merged and
  deleted) are fetched by commit; the bundle is fetched; branches
  and HEAD are set; the working tree is checked out from the backup commit and the index reset to HEAD, so the changes
  show as uncommitted again; and the clone is moved into place. A path already taken is never overwritten, unless it is
  this restoration's own result (a marker in its `.git`), left by a runner that stopped before updating the list. A
  clone that fails stays pending, carried by later backups, and is retried at the next open; the agent's instructions say
  which and where their bundles are. The runner looks for the list on the host before asking the sandbox.
- **Moves.** The successor's host must advertise `cloneBackups`: an older connector would restore the other files and
  drop the clones.

### Why not a WIP commit on the session branch

The plan was to push a WIP commit to the session branch and clone it on restore. It would put uncommitted work, including
untracked files the agent never meant to publish, on the forge, publicly for a public repository; it would need a push
identity for every backup; it would race the agent's own pushes to that branch; and it would leave a branch per session
on the forge. Bundles in the backup keep all of that where backups already go.

### Not in phase 4

- A clone whose origin no longer serves commits its bundle builds on, not even by commit, fails to restore; its bundle
  is kept for the agent to recover from.
- Clones of repositories outside the workspace, worktrees and submodules (`.git` files) are not restored automatically.

## Git LFS downloads

Each workspace repository has a Git LFS switch (`repository_lfs_settings`, beside the immutable binding like its push
policy; no row means off). `PUT /api/workspaces/:id/repositories/:bindingId/lfs {enabled}` is for owners and admins,
audited as `repository.lfs.updated`; the setting is in `WorkspaceRepository.lfs`, in exports, and in the grant
(`EgressRepository.lfs`).

- **Off** (the default): nothing changes. Clones check out LFS pointer files, and the proxy refuses git-lfs's requests
  with a message saying LFS is off for the repository.
- **In the sandbox.** Where the host has `git-lfs` (`/usr/bin` or `/usr/local/bin`, seen through the read-only `/usr`
  mount), clone sessions get the `git` shim even without a repository cache. Before `git clone` of a URL it asks the
  proxy's `/__pikibun/lfs?remote=…`, and for a repository with LFS on adds `-c filter.lfs.{process,smudge,clean}` and
  `filter.lfs.required` to the clone, so the setting lands in that clone's own `.git/config` (the session's global
  config is read-only). The agent is told which repositories have LFS on, and how to turn the filters on in a clone
  made otherwise.
- **In the proxy.** git-lfs finds its endpoint by applying the session's `url.<base>.insteadOf` rewrites to the remote,
  so it asks `http://127.0.0.1:41080/git/<host>/<path>/info/lfs/objects/batch`. For a workspace repository with LFS
  on, the proxy accepts only `download` batches of the `basic` transfer and sha256 objects, and sends each object's id
  and size to the relay as `lfs-batch`. It answers git-lfs with `authenticated: true` and download links pointing back
  at itself (`…/info/lfs/objects/<oid>?size=<n>`), which it relays as `lfs-object`. A proxy reached over TCP (the
  macOS and Windows sandboxes) points them at its own port, with its credentials as the action's `Authorization`
  header, since git-lfs sends a download link only the headers its action names. Uploads, locks and anything else
  under `info/lfs` are refused in git-lfs's JSON error format, so git-lfs shows the reason. Smart-HTTP paths are matched
  first, so a repository whose path contains `info/lfs` is still fetched with Git.
- **In the control plane** (`lfs.ts`, behind the relay route; `lfs-batch` and `lfs-object` are relay services). Each
  request re-checks the switch, so turning it off stops downloads at once, and verifies the repository's identity, as
  every Git read does: nothing makes the host ask for a batch before a download, so a repository that took a renamed
  binding's name serves nothing, not even by oid. `lfs-batch` makes the provider's batch request with the session
  owner's own credential (`ownerGitAuthorization`) and answers only, per object, whether it can be downloaded or the
  provider's error.
  `lfs-object` makes a one-object batch and downloads the object itself: the action's headers are sent only to its
  `href`, the owner's credential only to the provider's own origin and only when the action brings no authorization,
  `href`s and redirects (three at most) must be `https` on a public DNS name (`validGitHost`), and a redirect to another
  origin drops the action's headers. The answer streams back, cut off with an error if it isn't exactly the pointer's
  size; git-lfs checks the content's sha256 itself.
- **What reaches the host:** object ids, sizes, provider error messages (printable ASCII, bounded) and content. The
  provider's download URLs and the short-lived tokens in their headers never do.
- **Shared through the host cache.** On a host that keeps a [repository cache](repository-cache.md), the proxy keeps
  each LFS file it downloads in the cache's LFS store (`LfsObjectCache`, `repo-cache/lfs/objects/<aa>/<bb>/<oid>`, or
  under `owners/<hash of owner>/` in the per-owner scope), and serves later downloads of it from there, in any session
  of the host (or of the owner).
  - **The cache decides no access.** A session's proxy serves a file from the store only for an oid and size that a
    batch of its own, for the same repository, answered as downloadable in the last 30 minutes
    (`LFS_AUTHORIZATION_MS`). That batch went through the relay as before, so the control plane checked the session,
    the workspace's LFS switch and the repository's identity, and the provider confirmed with the owner's own
    credential that the repository serves that object. Anything else (no batch, another repository's batch, an older
    one, another size, a file the store lacks) is relayed as `lfs-object`, as without a cache. The grant is checked
    first, as for every LFS request, so a repository whose LFS was turned off serves nothing from the store either
    once the proxy's grant is refreshed (within a minute).
  - **Content-addressed.** A file is the content whose sha256 is its oid, so serving it from the store gives a session
    exactly what the provider would. A relayed download is written to `tmp/` beside the store as it streams, hashed,
    and renamed into place only if it is exactly the pointer's size and its sha256 is the oid; a download that breaks
    off, or a client that goes away, leaves nothing. A file served from the store is hashed again as it goes, and its
    last bytes are held back until the hash matches: a damaged copy is deleted (unless another download replaced
    it meanwhile) and the download ended, so git-lfs tries again and the retry is relayed.
  - **Sharing across repositories** is safe for the same reason: the batch proved the session may have that content.
  - The store is written only by the runner, outside any sandbox, and never mounted into one: git-lfs takes files from an
    alternate's `lfs/objects`, so files kept in a mirror would bypass these checks. Sessions on the host, which have
    no proxy and run as the runner's user, are the exception: their clones list the store as an alternate, and the
    runner takes in what they downloaded ([repository-cache.md](repository-cache.md), Lifetime).
  - Each file served from the store is counted as used (its mtime), and `pikibun cache prune --older-than DAYS`
    deletes those unused for longer.
- **A refused LFS request** doesn't unmount the session's mirror: only refused Git reads (`info-refs`, `upload-pack`)
  mean the owner lost the repository.
- **Backups and restores.** A clone's backup stages its working tree with the LFS filters turned off, so an LFS-tracked
  file changed in the session goes into the bundle as its content (within the bundle budget; a larger change fails the
  backup rather than being dropped). With git-lfs's clean filter it would be a pointer to an object in `.git/lfs`, which
  the bundle doesn't carry and the session can't upload. Restores check out without filters, as before: changed files
  come back as their content, unchanged ones as pointers, which `git lfs install --local` and `git lfs pull` fetch
  again.

### Not yet

- Uploads. Sessions run Git without hooks, so git-lfs's pre-push upload never runs, and a pushed commit that adds or
  changes LFS-tracked files would point at objects the forge doesn't have. The agent is told not to push such commits.
- Without a host repository cache, LFS objects are downloaded for each clone, and each download costs a repository
  identity check with the provider (an API request). With one, each batch still does, but files the host has are not
  downloaded again.
- The LFS store has no size budget beyond pruning by age, like the mirrors.
- Restored clones don't get the LFS filters back by themselves.
- Like other control-plane fetches of self-hosted providers, the relay checks download hosts by name, not by the
  addresses they resolve to.

## Phase 5: every session clones, pinned sessions are read-only

- **New sessions** are all clone sessions (`repository_mode = 'clone'`), and pin nothing. The host must advertise
  `plainGit`; a connector from before can't start one (`connector_update_required`). Every connector of this version
  advertises `plainGit` (and, unless unsandboxed, `cloneBackups`) whatever its `sandbox` claim says: a connector advertises
  `sandbox: true` only where its isolation self-test passed when it started (`verifySandboxIsolation`), isolation is still
  verified per session, and sessions of a sandboxed host always run in the sandbox either way.
- **Unsandboxed hosts** advertise `plainGit` too. Their clone sessions have no proxy: the agent clones, commits and pushes
  with the host's own Git, network and credentials, each command with the owner's approval as before. Their Git config
  gets a credential helper that asks the host user's own helpers with their real HOME (`hostCredentialConfig`), which
  sessions from before don't (their owner config is immutable). `git_push` is not offered there. Backups keep the
  worktree as files, so a session with a clone in its worktree can't be backed up: a clone's history has no bound.
- **Sessions that can't clone.** An agent without `bash`, or another member's session on a host without resource limits
  where they hold no host command grant (whose shell commands are refused), works in an empty worktree. The session is
  created anyway, and its record says why (`cloneUnavailable`, on creation and on single-session reads, so a grant given
  or ended later shows). A member holding a grant there runs commands without the limits the host lacks, as its owner
  does in their own sessions, decided like host commands (`unboundedShellGrants`).
- **Pinned sessions are read-only** (`frozenSession`: not a clone session, with pins). Every runner request but `view`,
  `create`, `restart` and `stop` (which open it to show its history, and end work) is refused
  (`session_frozen`), and so are push credentials, GitHub comments and merges, restores of their backups and moves.
  Opening one ends whatever it had queued or at work, and the cards waiting on decisions, as `interrupted`. Their transcript, approvals, backups (to download) and exports stay available; the session
  record says `frozen`, and the web and mobile apps offer nothing that would be refused.

## Direct transfers: Git's data without the control plane

Status: implemented. Relaying every pack, push and LFS object through the control plane spent its bandwidth twice per
byte (from the forge, then down to the host), and big repositories or many sessions used it up quickly. Now the
control plane still decides every Git request, but where it can give the host a credential limited enough for that
host, the host's proxy makes the request at the forge itself.

- **Asking** (`apps/runner/src/git-direct.ts`, `DirectGit`). The session's one Git choke point (`RunnerSession.relay`,
  which serves the proxy and the host cache's mirror fills) first asks `POST /api/connectors/self/git/direct` (or
  `/api/internal/git/direct` on the control plane's own runner) with `{ sessionId, bindingId, access }`, `access` being
  `read`, `lfs` or `push`; a push's request also names its one command, which the proxy has read and checked
  (`sessionBranchRefusal`). The answer (`GitDirectGrant`) is either `direct: false`, and the request is relayed as
  before, or a remote, an `Authorization` header (null for none), what kind of credential it is, its expiry and how long
  it may be reused. A runner configured with a relay of its own and no way to ask relays everything.
- **Deciding** (`apps/server/src/authority/network.ts`, `gitDirect`). The same authority as for a relayed request
  (`gitAuthority`: the session, its owner, connector and connection, the binding, the owner's account), then:
  - reads and LFS downloads verify the repository with the owner's account (`verifyRepository`, so renames and transfers
    still fail closed) and, for LFS, the workspace's switch. A **public** repository is read without a credential, on
    any host. A **private** one gets a GitHub App installation token limited to the repository and to `contents: read`
    (`mintRepositoryReadToken`: the workspace's GitHub App push identity for the host, else the operator's app on
    github.com), on any host; such tokens are shared while they have 20 minutes left. Without one, the **owner's own
    account** serves only on the owner's own host or the control plane's own runner. Anything else is relayed.
  - pushes of the session branch are direct only on the **owner's own host or the control plane's own runner**: a push
    token can't be limited to one branch, and only the proxy enforces the session branch, so a host shared with the
    workspace relays its pushes (answered before anything is minted). There, after the relay's own checks
    (`sessionBranchTarget`: no restore pending, the binding, the owner able to push, the default-branch policy) and the
    command's, the workspace's push identity is minted for each request. The owner's GitHub sign-in token (which would
    have to be reset after leaving the server) and the host's own Git credentials stay relayed. A push's command is
    audited as `git.push.session_branch` with `direct: true`; an installation token comes with its revocation, which the
    host makes once the forge's answer has been read.
  - `GIT_DIRECT` lets the operator choose: `on` (default), `own-hosts` (credentials only to owners' own hosts and the
    control plane's runner; public repositories stay direct everywhere) or `off` (everything relayed).
- **Transferring** (`packages/shared/src/git-transfer.ts`). The relay and the host make the same requests with the same
  code: `gitUpstreamHeaders` (Git's own user agent, protocol and request types only), `fetchGit` (manual redirects,
  fixed credential-free errors) and the LFS batch and download (`lfsProviderBatch`, `lfsDownload`: the credential only
  for the provider's origin and only when the action brings none, an action's headers never across origins, exactly
  the pointer's size). A download link must be https without a password; a user name is taken only where the
  credential may go (the provider's origin), and is dropped rather than sent: Azure DevOps names the organization there
  (`https://<org>@dev.azure.com/<org>/<project>/_git/<repo>/info/lfs/objects/<oid>`), as in its clone URLs. For Azure
  DevOps, an organization's legacy `https://<org>.visualstudio.com` counts as the provider's origin, as its batch
  answers may name it, and no other organization's does. Redirects take no user name and keep the credential and the
  action's headers only on the same origin. Azure DevOps downloads ask for `application/octet-stream`, since Azure
  DevOps answers a JSON-preferring request with the object's description instead of its content; other providers'
  downloads send no Accept of their own. On the host, a download that points off the provider's own origin is made only when every address
  of its name is public, as for the proxy's tunnels, since its content goes to the sandbox, and it connects to exactly
  the addresses checked (`pinnedFetch`: its own agent, which never resolves the name again or takes a proxy from the
  environment), so DNS rebinding can't send it elsewhere; otherwise it is relayed. On a host whose DNS answers with a
  local proxy's fake-IP addresses, a download's name may resolve to them only where the host's owner turned on
  `HostConfig.fakeIpTunnels`, the same trust the proxy's tunnels take: the provider's batch answer names the download's
  host, and a self-hosted provider can name any. Without it, or where the setting can't be read, the download is
  relayed as before, saying why; a bare fake-IP address, or fake-IP answers mixed with private ones, are never fetched.
  Direct answers keep the relay's form (a Git service's stream, the relay's LFS batch answer and
  object content), so the proxy and the mirror fills don't change; an internal header marks them for the proxy's log,
  `(direct <kind>)`, and never reaches the sandbox.
- **Falling back.** A read grant is reused for a minute at most (`GIT_DIRECT_CACHE_SECONDS`) and never within five
  minutes of its expiry; a push asks for each request. A read the forge fails is made again through the relay (its
  request is whole in memory), and a host that can't reach the forge relays that repository for five minutes; an
  older control plane, or a failed grant request, means relaying for a minute. A push the forge refuses is not retried:
  its pack has been sent. Why a request was relayed after all shows in the proxy's log (`relayed: …`).

What this gives up, and where: on a host shared with the workspace, the host's owner can take a read token while it
lasts (an hour at most) and read that one repository with it, where before they could take nothing. Pushes, and the
owner's own account, still never reach such a host. The sandbox still holds no credential, and LFS download links and
their tokens still never reach it.

## Credentialed APIs: `gh` without a token in the sandbox

Status: implemented for api.github.com, gitlab.com and dev.azure.com; reads, and the writes of an approved call of a
Pikibun extension's command on the session owner's own host. Agents kept needing the forges' APIs (a failed Actions
run's log, a pull request's checks), and the only ways there were the brokers' fixed reads or `host_bash` with the
host's own `gh` login, outside the sandbox. Putting a token in the sandbox would make it readable by everything that
runs there (build scripts, and whatever a prompt injection in a repository or issue asks for), and every later command
could use it. Instead the proxy adds the credential, the way the Git relay does, for a short list of hosts
(`credentialedApiHosts`), and always the session owner's access, never the host's.

- **In the sandbox.** `GH_TOKEN`, `GITHUB_TOKEN`, `GITLAB_TOKEN` and `AZURE_DEVOPS_EXT_PAT` hold
  `API_TOKEN_PLACEHOLDER`, so `gh`, `glab`, `az devops` and the forges' SDKs send their requests at all. The session's
  CA bundle includes the connector's interception authority.
- **The authority** (`apps/runner/src/interception-ca.ts`). An ECDSA P-256 key made in memory when the connector starts
  and never written anywhere; a restart makes a new one, which sessions get when they next open (the bundle is written
  at every open). Its certificate is name-constrained (critical `permittedSubtrees`) to `credentialedApiHosts`, so even
  its key couldn't vouch for another host to OpenSSL, Go, Node.js or Python. It issues week-long leaf certificates per
  host, with the extensions Python 3.13's strict verification requires (key identifiers, key usage). X.509 is written
  as DER from Node's own keys and signatures, so no dependency is added.
- **The proxy** (`apps/runner/src/api-access.ts`, `apiRules`; `apps/runner/src/egress.ts`). A CONNECT to a credentialed
  API host is answered by the proxy, whatever the network policy, and also where the grant lists no credential for it
  (`apis`: a pinned session, `SANDBOX_GITHUB_API=off`, an older control plane), so the placeholder never reaches the API:
  TLS with the authority's certificate, HTTP/1.1 only, the request's `Host` must match the CONNECT's. Which requests are
  the API's is each host's rule: all of api.github.com and dev.azure.com, and gitlab.com's `/api/`; on gitlab.com and
  dev.azure.com only a request that carries the placeholder (in `Authorization`, as Basic credentials' password as
  `az devops` sends a PAT, or GitLab's `PRIVATE-TOKEN`). Anything else to the host (gitlab.com's website) goes on as
  through a tunnel, where the policy allows the host, without a credential. Each API request is then checked: GET and
  HEAD read, and a POST to the GraphQL endpoint (`/graphql`, `/api/graphql`) unless the document defines a mutation or
  subscription; anything else writes, and is refused, with the API's error shape pointing at the approved tools, unless
  it carries a write lease (below). The credential is the one for the request's repository (`/repos/{owner}/{name}` on
  GitHub), its account (the Azure DevOps organization the path starts with; the owner a GraphQL query's `owner` variable
  names), else the first. A repository no credential covers, or a request carrying a credential of its own, goes on
  without Pikibun's credential only where the network policy allows the host. The proxy makes the request itself, at
  the API's public addresses only and connected to exactly the addresses checked, and streams the answer back. GitHub's
  redirects to its download hosts (`codeload.github.com`, `*.githubusercontent.com`, `*.blob.core.windows.net`) are
  followed without the credential, so `gh run view --log` works with network access off; other redirects reach the
  client. Every request is logged (kind `api`) with the credential it was made with.
- **Write leases** (`ApiAccess.lease`, `EgressProxy.apiLease`). A session's call of a Pikibun extension's command
  (`piki:gh`, `piki:glab`, `piki:azure-cli`; see [their design](piki-extensions.md), rule 8) that a person decided, outside
  the workspace's read-only setting, gets a lease for as long as it runs: 32 random bytes, which its token variables hold
  instead of the plain placeholder (`apiWriteToken`). The proxy knows a lease only until the call ends; its requests
  then go with the session's **write** credential where the control plane gives one, and a write without a lease, or
  with one it doesn't know, is refused. Sandbox operations run one at a time per session, so no other command of the
  session runs while a lease holds. A lease of a call whose message the session owner sent asks for its write credential
  with `reach: "any"` (`SessionPiki#runCommand`); the Pikibun server marks the owner's credential `anyRepository` only
  where they turned their [GitHub reach](../github.md#repositories-outside-the-workspace) on, and the proxy then uses it
  for a repository no credential names (`credentialFor`). Grants are cached per access and reach, so another sender's
  lease never gets the wider credential. A Pikibun server older than reach refuses the field (`400`); the proxy then
  asks again without it and keeps the workspace's credential for that reach, so a new connector's writes still work there. Why: [security rationale](security-rationale.md#github-repositories-outside-the-workspace). GitHub REST reads of a repository the read credential covers keep that credential
  under a lease: the owner's sign-in has one hourly quota for all of their sessions and Pikibun's own reads, and a
  lease's call is usually one that mostly reads (`gh run watch` polls; `gh pr create` reads before it writes), so those
  reads go on the App's quota instead. GraphQL, which may ask about the owner (`viewer`), and reads outside the
  workspace's repositories (`/user`) still go as the owner, and so does a read the App's token is refused (`403` or
  `404` without a rate limit's headers, as where the installation lacks a permission the owner has): the proxy asks
  once more with the owner's credential, as the lease's reads went before.
- **Requests that go without a credential because Pikibun had none to give** (the grant was unavailable, and the
  network policy lets them through) pass on what the API answers, except its refusal for its rate limit (`429`, or `403`
  with no requests left), which is answered with Pikibun's reason instead (`unaided`): otherwise a dead sign-in looks
  like a rate limit that never lifts.
- **The credential** (`apps/server/src/authority/api-access.ts`, `apiCredential`; `POST /api/connectors/self/api/credential` or
  `/api/internal/api/credential`, with `access: write` for a lease's). The session's authority as for its Git requests
  (owner, not archived, connector and connection), a clone session, then the workspace's repositories of the host's
  forge:
  - **api.github.com, reads**: every github.com repository of the workspace verified with the owner's own account
    (`verifyRepository`): only those the owner can read now, under the identity they were bound with, are covered.
    `mintGitHubApiReadTokens` then asks the workspace's GitHub App (or the operator's) for one token per installation the
    repositories belong to, limited to them and to reading the permissions `gh` needs that the installation has
    (`actions`, `checks`, `contents`, `deployments`, `discussions`, `issues`, `metadata`, `pages`, `pull_requests`,
    `statuses`), shared while it has 20 minutes left. Any host running the session gets these.
  - **The session owner's own credentials**: for api.github.com's writes, their GitHub sign-in token, covering the
    same verified repositories, and any repository where the request asks `reach: "any"` and the owner's reach is on; for gitlab.com, their personal access token for it; for dev.azure.com, theirs for each
    organization of the workspace's repositories, as Basic credentials. These reach everything the owner can (a
    personal access token can't be limited to a repository), so they go **only to the session owner's own hosts** (and
    the server's own runner), never to a host someone else owns, whose owner could take them from its connector; there
    the answer says why, and the proxy passes it on with its refusals.
  The proxy reuses an answer for a minute at most (`API_CREDENTIAL_CACHE_SECONDS`), and an unavailable one (no app, not
  installed, no account, another's host, `SANDBOX_GITHUB_API=off`) is passed on as the reason for its refusals.
- **A token the API refuses is dropped at once** (`ApiAccess`, `#fresh`; #480). The owner's sign-in token doesn't last
  the minute it is cached for: a `git_push` with the owner's account (the `owner-account` push identity) resets it
  afterwards (`resetGitHubToken`), in whichever of the owner's sessions it ran, so every proxy that still held the old
  one sent a dead token, and `gh` answered `401 Bad credentials` until the cache ran out. It was meant to be dropped on a
  `401`, but under a key the cache never used, so it stayed. Now a `401` for a request that went with Pikibun's
  credential drops the cached grant that token came from (its access and reach, and the workspace's grant an older
  server's fallback kept under `any`), asks the server once, and sends the request again, once, with the token it
  gives then; the command sees only the second answer. A `401` means the API did nothing with the request, so a write
  goes again like a read, with the body the proxy already held. Requests refused together share one question to the
  server. Where the server gives the same token again (a sign-in that is dead for good, or a read token GitHub
  revoked), the `401` passes as it is and the server isn't asked again about that token for ten seconds
  (`REJECTED_AGAIN_MS`), so a dead sign-in costs one question, not one for each request. A request carrying the
  command's own credential is never retried.
- **`SANDBOX_GITHUB_API`**, for every credentialed API: `on` (default), `own-hosts` (credentials only to owners' own
  hosts and the control plane's runner) or `off` (no `apis` in grants; the API hosts are hosts like any other).

What this gives up: as with direct Git reads, a host shared with the workspace could take a read token while it lasts
(an hour at most) and read the workspace's repositories the owner can read with it. Reads through the token aren't
limited to the workspace's repositories by the proxy for GraphQL and non-repository paths; the token's own repository
scope is what limits them. On the owner's own host, the owner's own credentials reach what the owner can, through the
proxy, for the session's API requests (GitLab and Azure DevOps reads) and its approved calls (writes). Under a lease,
GitHub requests the proxy can't tie to a repository go with the owner's sign-in whatever their reach: GraphQL queries
and mutations, and REST paths outside `/repos/{owner}/{name}` (`/user/repos`, `/search/...`, `/repositories/{id}/...`).
So a lease's call reads, and through mutations writes, any repository the owner can; only REST paths that name a
repository, and Git, are held to the workspace's. This is intended; why: [security
rationale](security-rationale.md#github-repositories-outside-the-workspace) (#398).

### Not yet

- **Writes on a shared host**: the proxy forwards an approved call's writes to the control plane, which adds the
  owner's credential there, so it never reaches the host.
- **Each write approved**: a write the proxy holds until someone approves that one request, as the brokers' are,
  instead of the call that makes it.
- **Other APIs**: Azure Resource Manager (`management.azure.com`, with a federated credential of the workspace's),
  GitHub Enterprise Server and self-managed GitLab (hosts the authority would vouch for from the workspace's
  repositories).

## Tunnels stay out of the sandbox

Status: implemented for Cloudflare quick tunnels (`piki:tunnel`; see [its design](tunnel.md)). A session that serves what
it builds at a public address needs something to carry requests from the internet to its server. Cloudflare's
`cloudflared` does that by holding connections to Cloudflare's edge, which listens on **port 7844** (QUIC or HTTP/2)
and nowhere else; it also resolves `api.trycloudflare.com` itself, ignoring `HTTPS_PROXY`. Neither works from the
sandbox: the proxy tunnels only `CONNECT host:443`, and the sandbox has no DNS. So `cloudflared` runs **in the
connector, on the host**, with the host's network, and the sandbox's egress stays exactly as above.

- **The way in, not out.** The session's server listens on its own loopback, in the sandbox's network namespace, which
  nothing outside can reach. Its service's driver also listens on a Unix socket in a directory of the session's own,
  which the Linux sandbox mounts writable for the service alone (`/run/pikibun-service`), and relays each connection to
  the declared port and nowhere else. The connector listens on a loopback port of the host's, forwards each connection
  there to that socket, and points `cloudflared` at the port (`--url http://127.0.0.1:<port>`). A socket path works
  across network namespaces, so nothing of the sandbox's network changes: it still has only loopback and its proxy.
  The connector never connects by the shared directory's path, where the session could put a link to a host socket in
  the socket's place: it hard-links the socket the service bound into a directory of its own, checked to be a socket of
  its user, and connects only there.
- **No tunnel credential in the sandbox.** A quick tunnel has none to hold, and a named tunnel's token (later) would stay
  in the connector too. `cloudflared` runs with an empty configuration, a home of its own and nothing of the connector's
  environment but its `PATH` and certificate settings, never in a session's sandbox, so nothing a session runs can read
  what it holds or reuse its connection.
- **Not considered further: allowing `CONNECT *.argotunnel.com:7844`** for sessions with the extension on. A smaller
  change, but the sandbox would then hold a tunnel to the internet the proxy can't see into, carrying whatever the
  session chose, its credentials would live in the sandbox, and it would still need DNS and a process that outlives a
  command. The proxy's rule stays: HTTPS on 443, and only to public addresses.
- **Visible, decided, bounded.** Each start is a card decided like a host command, since it publishes from the host's
  network; the audit log records each start and stop with the address; the server stops at the host's service lifetime
  at most, and with everything that ends the session's work.
