# A person's credentials, on their hosts

Status: the first parts of 6c and 6d of [step 6](mesh.md#step-6-in-parts) of [the cut-over](mesh.md#the-cut-over),
on its branch. A host keeps its person's tokens for Git hosts and uses them for the sessions it runs for that
person: to clone, to push a session's branch, and for a forge's API. Lent to a workspace, a credential serves the
sessions that host runs for the workspace's other members too, and the GitHub tools and `git_push` use the same
credentials. Adding one from the app, syncing them among a person's hosts, a call through a lender's host from a
session on another, and pull requests on forges other than github.com are not built. Where a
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
another member started on the host reads as anyone reads and pushes nowhere, whatever role they have, unless the
host's person lent the workspace a credential.

That is narrower than the Pikibun server, where a member's session on someone else's host used the member's own
account through the server. The mesh has no place to keep the member's token that the host's person can't read
but the host can use, so a member who wants their own account on a host uses a host of their own.

## Lending one to a workspace

`pikibun mesh lend WORKSPACE CREDENTIAL` signs [an offer](mesh-offers.md) named `credential.` and the credential's
ID, whose value says what it is for and holds nothing of the token:
`{ "kind": "credential", "provider", "host", "account", "repositories", "writes" }`. `--read-only` lends it to clone
only; `--withdraw` takes the offer back, and forgetting a credential withdraws it everywhere.

- **Once an owner or admin accepts it**, the host that keeps the credential uses it in the sessions it runs for the
  workspace's other members: to read the workspace's repositories it serves and, lent to write, to push their
  sessions' branches and for a forge's API. An owner's or admin's own is accepted as it is lent
  ([proposed there](mesh-offers.md#a-shared-host)).
- **The token stays on the lender's host** ([decision 6](mesh.md#decisions)). The member's commands run in a
  sandbox that never holds it; the host's proxy adds it to what it lets through.
- **It works where the lender's host runs the session.** A session on another member's host isn't served by it:
  a call that goes through the lender's host from elsewhere is the rest of part 6d.
- **Writing through a forge's API still needs the session's owner to hold the tools that write to a forge**
  ([tool groups](mesh-sessions.md#tool-groups)), which a collaborator's default group doesn't: such a member
  pushes their session's branch and reads the API.
- **A lent credential serves as widely as the credential does.** One for a whole host serves every repository of
  the workspace on that host. **Proposed**: the offer names the credential, not a narrower set, so what an owner
  accepts is what the lender's host will use.
- **Disabled, disallowed or withdrawn**, it serves its own person only, from the next asking.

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

## The GitHub tools

`github_read`, `github_comment`, `github_issue` and `github_merge` are the runner's as they were: who may call
them, the approval each effect needs and the record of it are the session's own. What changed is who talks to
GitHub. The Pikibun server did, with the session owner's sign-in; here the session's host does
(`apps/runner/src/mesh/github.ts`), with the credential that serves the session for that repository.

- **Only the workspace's github.com repositories.** A repository is named without regard to case and reached by
  the name the workspace's setting gives it. Another repository is refused before GitHub is asked anything: the
  Pikibun server's setting that let a session owner's own messages reach any repository they can isn't carried
  over.
- **Reading needs a credential that reads; a comment, an issue and a merge need one that writes**: the host's
  person's own for their sessions, a lent one for another member's.
- **What a read holds** is what the Pikibun server's held, built by the same steps: the newest hundred comments,
  reviews and review comments, the checks that didn't pass first, bodies cut at 16,000 characters, and the whole
  held to 96 KiB by dropping the oldest. A host remembers what GitHub says didn't change, and asks GitHub
  nothing while a credential's rate limit is used up.
- **An outcome GitHub didn't confirm is read back**: a merge that did happen is reported as one, and an issue is
  opened once for a title within a quarter of an hour, counted by the account the credential is.
- **Nothing records these on the host beyond the session's own record.** The Pikibun server's audit log isn't
  rebuilt ([where its work goes](mesh.md#where-the-servers-work-goes)).

## `git_push`

A session of the mesh has a branch of its own, named as the Pikibun server named it: `pikibun/`, its title as a
slug, and twelve digits of its ID. Git in its sandbox pushes that branch through the proxy
([above](#what-a-session-gets)). The `git_push` tool pushes a clone from outside the sandbox and can open a pull
request; the runner asks its host for a credential before, and tells it the outcome after, as it asked a Pikibun
server.

- **The host's person's own session pushes any branch or tag** of the workspace's repositories its credential
  serves, as on the Pikibun server, where a workspace could forbid the default branch: that setting
  [waits](mesh-repositories.md#the-commands-and-the-app).
- **With a lent credential, a session pushes its own branch only**, and no tag. **Proposed**: it is what lending
  says ("their sessions' branches"), and what the proxy already holds Git in the sandbox to.
- **A pull request is opened by the host, on github.com**, for the tip that was pushed: if the branch moved in
  between, none is opened. Its base is the one asked for, or the repository's default branch. One that is already
  open for the branch is found and reported, and made ready for review where the push asks for that. A push that
  asks for none is told of the open one for its branch.
- **A push is completed once**, by the tool call that asked for its credential. What a host remembers of a push
  between the two is in memory: a host that restarts in between opens no pull request for it, and the tool says
  that completion wasn't confirmed.
- **Other forges**: the branch is pushed, and a pull request is refused before the push, in words.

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
  host is given no token and clones nothing, until the credential is lent: then it clones, pushes nothing while
  the credential is lent to read, pushes its own branch once it is lent to write, and never another session's.
- `tests/mesh-sessions.test.ts`: the store (what it refuses, the file's mode, files that aren't credentials, the
  one that serves a repository among several), what a host answers the proxy for its person's session and for
  another member's, the API's answer parsed by the runner's own parser, a tool group that leaves out the writing
  tools, what lending, disabling and withdrawing change, that a member's offer of a credential this host doesn't
  keep serves nothing here, and the commands. Four of the checks were removed in turn to see a test fail for each:
  that an offer is accepted, that one lent to read doesn't write, that a lent credential opens no other of the
  host's, and the tool group's.
- `tests/mesh-github.test.ts`: a read of the pull request the Pikibun server's own test reads, with the same
  answers expected; what is remembered and a rate limit; a comment, an issue opened once, a merge, one GitHub
  refuses and one it doesn't confirm; and, on a host, that the tools reach the workspace's github.com
  repositories only, with its person's credential for their session and a lent one, by what it was lent for,
  for another member's; and what a host answers `git_push`: the credential, what it refuses before a push, a pull
  request opened for the pushed tip, one found and made ready, one linked, and a lent credential held to the
  session's branch.

## Not checked, not built

- **A forge's API through the proxy**, and the forges' command lines in a session: what a host answers was checked,
  not a request that used it.
- **A real provider.** Every run was against a server on the same computer, with one token shape.
- **Adding, listing and removing credentials from the app** (the Git accounts under Settings › Profile), which
  means sending a token to one of the person's hosts over the mesh.
- **The hosts a person trusts**, and syncing credentials among them: a credential is on the host it was given to.
- **A call through a lender's host** from a session on another host (the rest of part 6d): a lent credential
  serves on the hosts that keep it.
- **Lending from the app**, and a screen that shows what a workspace was lent.
- **Pull requests on GitLab, Bitbucket, Azure DevOps and Gitea**, which the Pikibun server opened, and its push
  identities (a GitHub App's short-lived tokens and the like): a host pushes with a token someone gave it.
- **Whether a workspace forbids pushes to a repository's default branch.**
- **The GitHub tools and `git_push` against GitHub.** They were run against a stand-in for its API that answers
  as the Pikibun server's tests have it answer, and never by a session's own call: the model that tests use calls
  no such tool. The push itself, by the tool, wasn't run on the mesh at all: the runner's own tests cover it with
  a Pikibun server's answers.
- **GitHub Enterprise Server**, and reaching a repository outside the workspace.
- **Tokens that expire or rotate**, sign-in with a provider (OAuth, GitHub's device flow), and a GitHub App's
  short-lived tokens: a credential is a token someone pasted.
- **Document and MCP credentials.**
- **Windows**: the files' modes mean nothing there, as for a host's other private files.
