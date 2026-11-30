# A workspace's repositories and its network, on the mesh

Status: part 6b of [step 6](mesh.md#step-6-in-parts) of [the cut-over](mesh.md#the-cut-over), on its branch, as far
as a host's side and the names the app asks by. A workspace's repositories and its network policy are settings of
its log, and a host gives its sessions what they say. A host holds no credential yet
([part 6c](mesh.md#step-6-in-parts)), so a session reads repositories anyone may read and pushes nowhere. Nothing
here was run against a Git server: [what was checked](#what-was-checked) says what was.

On the Pikibun server these were rows that the server read for a host at each request
([how a session reaches the network](egress.md)). A host of the mesh reads them from its own copy of the
workspace's log, as it reads who may do what.

## The settings

| Key | Value | Who sets it |
|---|---|---|
| `network` | `{ "mode": "open" \| "allowlist" \| "off", "domains": […], "packageRegistries": true \| false }`, as the Pikibun server's policy was | An owner or admin |
| `repository.` and 16 hexadecimal digits | `{ "provider", "host", "fullName" }`, with `"ref"` for the branch or tag sessions start from and `"lfs": true` for its Git LFS files | An owner or admin |

- **A workspace that set no policy has the default**: open, as a new workspace had on the Pikibun server. **A
  policy that can't be read reaches nothing**, rather than everything.
- **A repository is the workspace's once.** Two settings that name one repository, by host and name without regard
  to case, count as the first. One whose value isn't a repository, or whose host isn't its provider's, counts as
  none. A workspace has at most 100.
- **Nothing in a setting is a secret**, and none says who reads the repository: that is the credential's, in part
  6c. A repository's ID at its provider, whether it is private, and who may push to its default branch aren't
  kept: the Pikibun server learned the first two by asking the provider with an account.
- **Every member's device reads them**, with the rest of the log.

## What a host gives a session

A session of the mesh starts with an empty worktree and clones what it needs, as sessions of the Pikibun server
have since they stopped starting from snapshots. Its host answers the three things the runner asked a Pikibun
server (`RunnerConfig` in `apps/runner/src/session.ts`), from the workspace's log as it is at each asking:

- **What the session may reach** (`egressGrant`): the workspace's policy and its repositories. A workspace the host
  no longer keeps reaches nothing.
- **How to read a repository** (`gitDirect`): straight from its provider, with no credential. A repository that
  needs one fails as its provider says, and the session is told that this host holds none.
- **Pushing, and the forges' command lines** (`gitRelay`, `apiCredential`): refused, saying that the host holds no
  credential.

The session's sandbox and its egress proxy are the runner's as they were: the policy confines sandboxed commands,
and a host without the sandbox isn't confined by it ([what that means](egress.md)).

A session that a host [was given](mesh-host-alone.md#giving-the-sessions) keeps the mode the Pikibun server
started it in.

## The commands and the app

- `pikibun mesh repositories WORKSPACE` lists them; `repository WORKSPACE ADDRESS` adds one by its HTTPS address,
  with `--ref`, `--lfs` and, where the host isn't one of four known forges, `--provider`; `--remove` takes one away.
  `pikibun mesh network WORKSPACE` shows the policy, and `open`, `off` or `allowlist DOMAIN…` sets it.
- The app's door answers `GET` and `POST /api/workspaces/:workspace/repositories`, `DELETE` of one, `PUT …/lfs`,
  and `GET` and `PUT /api/workspaces/:workspace/network-policy`. The screen for a workspace's network asks those
  as it did. The screen for its sources lists and removes repositories and switches Git LFS; **it adds none**,
  since it picks a repository from an account's list, and accounts are part 6c.

## What was checked

- `tests/mesh-sessions.test.ts`: what a host's authority answers for the policy, the repositories and a read, for
  settings that are well formed, malformed and doubled, and for a workspace it doesn't keep; the answers parsed by
  the runner's own parsers; and the commands. Sessions started in this mode run as before: the tests that start,
  message and follow one pass unchanged.
- `tests/mesh-app.test.ts`: the door's names between two apps with no host: adding by address and by parts, a
  repository written two ways refused the second time, a member refused, Git LFS, removing, and the policy.

## Not checked, not built

- **A clone.** No test ran `git clone` in a session of the mesh, against a provider or a Git server of its own, in
  the sandbox or without it. The runner's proxy and its direct path are covered by their own tests against a
  Pikibun server's answers; what is new here is who answers.
- **Adding a repository from the app**, and choosing repositories for a new session, which says it starts with an
  empty worktree.
- **Credentials** (part 6c): private repositories, pushes, pull requests, the forges' command lines and the GitHub
  tools.
- **A repository cache** on the host, and Git LFS through one.
- **What the export of a Pikibun server's workspace carries** of its repositories and its policy isn't read into
  these settings yet ([the file](workspace-export.md)).
