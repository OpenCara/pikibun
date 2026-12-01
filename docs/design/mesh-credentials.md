# A person's credentials, on their hosts

Status: the first part of 6c of [step 6](mesh.md#step-6-in-parts) of [the cut-over](mesh.md#the-cut-over), on its
branch. A host keeps its person's tokens for Git hosts and uses them for the sessions it runs for that person: to
clone, to push a session's branch, and for a forge's API. Adding one from the app, syncing them among a person's
hosts, lending one to a workspace, and the tools that open pull requests and write to GitHub are not built. Where a
choice here is the owner's to make, it is marked **Proposed**.

[Decision 6](mesh.md#decisions): secrets never enter a log, a person's credentials live on the hosts they trust,
and a workspace owns no secret. On the Pikibun server these were the vault's rows, and a host was handed a token
or had its Git relayed. Here the host that runs the session holds the token.

## What a host keeps

One file for each credential, in `mesh/credentials` in the host's state directory, which only that computer's user
reads (`0600`, in a `0700` directory): its provider and host, a name for the account, the token, the user name Git
signs in with where the token needs one, and the repositories it is limited to.

- **`pikibun mesh credential HOST`** keeps one, with the token read from standard input or from `--token-file`,
  never from the command line. `pikibun mesh credentials` lists them without their tokens, and
  `credential ID --remove` forgets one. The commands write the files themselves, whether the host runs or not, and
  a running host reads the directory each time it needs a credential, so nothing carries a token between two
  processes.
- **It is in no log**, and no request of the mesh reads or writes it. Nothing a peer sends reaches the directory.
- **A token is kept as it was given.** The host doesn't ask the provider whether it works, what it may do or when
  it ends: the first clone says. **Proposed**: a host that can't reach a provider should still keep the token for
  it.
- **Which credential serves a repository**: one for its host. Of several, one limited to that repository by name
  comes first, then one limited to its owner (`owner/*`), then one with no limit; a credential limited to other
  repositories doesn't serve it.

## Who it serves

**A host gives its person's credentials to the sessions it runs for that person, and to no other.** A session
another member started on the host reads as anyone reads and pushes nowhere, whatever role they have. Lending a
credential to a workspace is what changes that, as [an offer](mesh-offers.md) the workspace accepts (part 6d).

That is narrower than the Pikibun server, where a member's session on someone else's host used the member's own
account through the server. The mesh has no place to keep the member's token that the host's person can't read
but the host can use, so a member who wants their own account on a host uses a host of their own.

## What a session gets

The session's sandbox never holds the token. Its commands reach the network through the session's egress proxy,
which runs in the host's own process ([how](egress.md)), and the host answers the proxy from its files and its
copy of the workspace's log:

| The proxy asks | A host answers |
|---|---|
| To read a repository of the workspace (`gitDirect`) | Its provider's address, with the credential that serves it, or none where the host has none |
| To push to one | The same, where a credential serves it. The proxy lets through the session's own branch only, as it always has; a host with no credential refuses in words |
| For a forge's API, to read or to write (`apiCredential`) | For `api.github.com`, `gitlab.com` and `dev.azure.com`: the credentials that serve the workspace's repositories there, each for the repositories it serves. To write, the session's owner's [tool group](mesh-sessions.md#tool-groups) must hold the tools that write to a forge |
| What the session may reach (`egressGrant`) | Also the forges' APIs for which the host holds a credential |

A removed credential serves nothing from the next asking; a grant the proxy already holds lasts at most a minute.

## What it doesn't protect against

- **The host's own user**, and anything that runs as them, reads the tokens. A host is a computer its person
  trusts with them; that is the decision.
- **A token wider than its use.** A personal access token usually reaches more than the workspace's repositories.
  The proxy holds Git to those repositories and to the session's branch, and the forge's API to those repositories;
  what a session does inside them is as its owner.
- **A session's own person.** Whoever may write to a session the host runs for its person acts with these
  credentials, as with everything else of that session.

## What was checked

- `tests/mesh-git.test.ts`, in the Linux sandbox against a Git server on the same computer that wants a token: a
  session the host's person started from another of their devices clones the workspace's repository through its
  host, with the host asking the server itself and the token in every request; pushes its own branch, which
  arrives; is refused a push to `main`; and holds the token nowhere in its sandbox. A member's session on the same
  host is asked for no token and clones nothing.
- `tests/mesh-sessions.test.ts`: the store (what it refuses, the file's mode, files that aren't credentials, the
  one that serves a repository among several), what a host answers the proxy for its person's session and for
  another member's, the API's answer parsed by the runner's own parser, a tool group that leaves out the writing
  tools, and the commands.

## Not checked, not built

- **A forge's API through the proxy**, and the forges' command lines in a session: what a host answers was checked,
  not a request that used it.
- **A real provider.** Every run was against a server on the same computer, with one token shape.
- **Adding, listing and removing credentials from the app** (the Git accounts under Settings › Profile), which
  means sending a token to one of the person's hosts over the mesh.
- **The hosts a person trusts**, and syncing credentials among them: a credential is on the host it was given to.
- **Lending** (part 6d), and a call through a lender's host from a session elsewhere.
- **`git_push` with its pull request, and the GitHub tools** (`github_read`, `github_comment`, `github_issue`,
  `github_merge`): a session of the mesh pushes with Git itself.
- **Tokens that expire or rotate**, sign-in with a provider (OAuth, GitHub's device flow), and a GitHub App's
  short-lived tokens: a credential is a token someone pasted.
- **Document and MCP credentials.**
- **Windows**: the files' modes mean nothing there, as for a host's other private files.
