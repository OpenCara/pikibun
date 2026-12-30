# A person's credentials, on their hosts

Status: parts 6c and 6d of [step 6](mesh.md#step-6-in-parts) of [the cut-over](mesh.md#the-cut-over), on its
branch. A host keeps its person's tokens for Git hosts and uses them for the sessions it runs for that person: to
clone, to push a session's branch, and for a forge's API. A person adds, lists and forgets them from the app, and
the hosts they trust pass them to each other. Lent to a workspace, a credential serves the sessions of the
workspace's other members too: on the lender's hosts, and through them from a session on another host. The GitHub
tools and `git_push` use the same credentials. Pull requests on forges other than github.com, and `git_push` and
the forges' command lines through another host, are not built. Where a choice here is the owner's to make, it is
marked **Proposed**.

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

## The host's Git credentials

A host whose person turned on `gitCredentials` ([its settings](mesh-host-settings.md)) also serves that person's
sessions with the credentials Git on the computer has, where it keeps no token of theirs for the repository's
Git host: what `git credential fill` gives for the repository's address, asked without a prompt (after
`gh auth setup-git`, say, or from Git Credential Manager, which a WSL2 host shares with Windows). It is the Pikibun
server's **Host's Git credentials** push identity, carried over as the host's own choice, since the mesh keeps no
workspace's push access.

- **Its person's sessions alone**, on that host. It is never lent, passed to trusted hosts, or used for a call
  through another host, and another member's session never gets it.
- **It is kept in memory only**, for a minute for each repository's address, and so is the answer that there is
  none, so that a host without a helper doesn't ask Git each time. Turned off, it serves nothing from the next
  asking.
- **It serves what a kept token does**: clones, pushes of the session's branch, `git_push` and its pull request,
  the GitHub tools, and a forge's API through the proxy. The user name Git gives signs in to Git, and the password
  is the API's token, which a helper's GitHub token is.

The problem it answers: a host where `gh` and Git work, a WSL2 one for instance, had nothing kept with
`pikibun mesh credential`, so its person's sessions cloned and fetched, through the computer's own Git, and their
`github_issue`, `github_comment`, `github_merge` and `git_push` were refused.

## Who it serves

**A host gives its person's credentials to the sessions it runs for that person, and to no other.** A session
another member started on the host reads as anyone reads and pushes nowhere, whatever role they have, unless the
host's person lent the workspace a credential.

What a credential reads for the host follows the same rule where it reaches a session's prompt: a
[workspace memory kept in a repository](workspace-memory-repository.md) is read once for the host's person's own
sessions, with their credentials, and once for the other members' sessions on a shared host, with what they lent
the workspace or with none, and each session gets the answer read for it.

That is narrower than the Pikibun server, where a member's session on someone else's host used the member's own
account through the server. The mesh has no place to keep the member's token that the host's person can't read
but the host can use, so a member who wants their own account on a host uses a host of their own.

## From a person's devices

A host answers one more kind of request, `own`, for the devices of its own person and for nobody else: it reads
its copy of that person's log, as for a session's request, and a browser's key counts only on a connection that
proved it, and only for the actions a browser may ask for, none of those below among them
([what else limits a browser's key](mesh-browser.md#what-else-limits-a-browsers-key-proposed)).

| Action | What |
|---|---|
| `credentials` | What the host keeps, without the tokens, and whether its person trusts it |
| `credential-add` | A host and a token, with a provider, an account's name, a user name and repositories where they are needed. The token crosses the connection iroh encrypts between the device and the host, and is kept nowhere else |
| `credential-remove` | Forgets one, and withdraws it from the workspaces it was lent to |
| `credential-repositories` | What a github.com token reaches, which the host asks GitHub: the app's list to pick a workspace's repositories from; or, given a `fullName`, that one repository as the token's forge (GitHub, GitHub Enterprise Server, GitLab, Bitbucket Cloud, Azure DevOps, Gitea or Forgejo) names it, which the app's **By URL** looks up |
| `credentials-sync` | Between two hosts their person trusts (below) |
| `github-device` | Starts signing in to GitHub by a code: the host asks GitHub for a device code and a user code, and answers with the user code alone (below) |
| `github-device-check` | Whether GitHub granted that sign-in yet; once it has, the host keeps the token as a github.com credential and answers with it, without the token |

A person's keys for model providers are kept the same way, by actions of their own (`model-keys`, `model-key-add`,
`model-key-remove`, `model-keys-sync`), between the same trusted hosts: [model keys](mesh-model-keys.md). So are the
backup keys that open the session backups a host saved in a folder or a bucket (`backup-keys-sync`, #777), which
only ever grow: [why](mesh-e2ee.md#where-it-isnt-worst-first).

The app's Git accounts (You › Accounts) ask every host of the person that says where it is reached, and show
each credential once with the hosts that keep it. A token typed there goes to the first host the person trusts,
or the first that is up, or the one the request names.

Any of a person's hosts and apps adds and forgets a credential on their hosts; a browser doesn't (#750), and is
told to use the app or one of its person's hosts.

### Signing in to GitHub by a code

The app's **Sign in with GitHub** (You › Accounts) runs GitHub's device flow on one of the
person's hosts (`apps/runner/src/mesh/github-device.ts`), chosen as a pasted token's host is. The cut-over first
dropped it, reasoning that it signs in to a GitHub app nobody runs on the mesh; but the device flow needs only the
OAuth app's client ID, a public identifier (`GITHUB_DEVICE_CLIENT_ID`, Pikibun's own OAuth app, the one the
self-hosted Pikibun used), and no secret, so nothing has to run besides GitHub. Without it the app's button opened a
route that was gone, and the only way in was a token made on GitHub and pasted, which is still offered.

- **The device code stays on the host.** It is kept in the host's memory under a random ID, at most five waiting,
  until GitHub's expiry; the app gets the user code, the address to enter it at and the ID, prefixed with the host's
  device key so the app's door asks the same host again. A host's restart drops a sign-in that was waiting.
- **GitHub's pace is kept by the host**: it asks GitHub no more often than GitHub's interval, and slower after a
  `slow_down`, however often the app asks.
- **The token is kept as a pasted one is**, named by the login GitHub's `/user` gives, and passed to the hosts the
  person trusts. Signing in again as the same login forgets the older tokens of that login first, except one lent
  to a workspace, which stays until the person forgets it, and one the person limited to repositories, which stays
  and still wins for those repositories, being the more specific (finding 141 of #654); so a host at its limit of
  credentials still has room. The sign-in keeps the granted token until the host has kept it: where keeping it
  failed, the next check keeps it again rather than lose a token GitHub won't grant twice. Keeping it is one at a
  time per sign-in (`GitHubDeviceSignIns.finish`): a check that comes while another keeps the token waits for it and
  answers the same, so two checks don't each forget and add.
- **Nobody can revoke it but the person**: without the OAuth app's secret, neither a host nor Pikibun resets or
  revokes the token, so it is valid until it is revoked under github.com/settings/applications, as the sheet says.

## The hosts a person trusts

Which of their hosts a person trusts with their tokens is a setting of their log (`trusted.<device>`), written from
the app (You › Accounts › Hosts that keep your tokens, or Machines › the host › Access › Your tokens) or with
`pikibun mesh trust`. It starts off for every host. Until two are trusted, a token stays on the one host that got
it: a session on another host of the same person doesn't reach it, since a host asks another host to make a call
only for a session that isn't its own person's ([below](#a-call-through-another-host)), and the error a clone gets
then says to trust the host or give it the token.

- **Trusted hosts keep the same tokens.** Each sends the others what it keeps and the IDs of what it forgot (kept
  a year), when one is added or forgotten, when its person's log changes, and once an hour; whichever was down
  catches up at the next of those. A token forgotten on one is forgotten on all, and doesn't come back from one
  that still had it, even from a sync that arrives while it is being forgotten: the host's changes to its tokens
  run one after another, in the store tokens share with model keys ([a person's records](personal-records.md)).
- **A host that isn't trusted is sent nothing**, and answers no such request. It keeps what was given to it
  directly.
- **A host that is no longer trusted forgets what another host gave it**, the next time it hears of the change.
  It keeps the ones given to it directly. It does so at every sync that finds it untrusted, not only where the
  same process saw it trusted before ([#795](https://github.com/OpenCara/pikibun/issues/795)): a host that was off
  or restarted when the change was made forgets once it hears of it, and `pikibun mesh trust --untrust` for this
  host, run where no host is running, forgets at once. A sync that was under way when the change came writes
  nothing back: its merge checks the trust again when its turn comes in the store
  ([a person's records](personal-records.md)). A later sync finds nothing more to forget. A host acts on
  its own copy of its person's log: one that reads itself untrusted while the person already trusts it again
  forgets them too, and is given them again at its next sync once it hears. A host that doesn't hear, or that
  someone else now controls, forgets nothing: untrusting a host is no substitute for replacing the tokens it held.
- **Forgetting a copy withdraws nothing** ([#830](https://github.com/OpenCara/pikibun/issues/830)). An offer names
  the person and the credential, not a host, so withdrawing it would take the lend away from every host of the
  person, the one that was given the token directly included, which keeps it and goes on serving the lend. A host
  that dropped its copy serves nothing anyway: it answers that the lend isn't served through it, and the asking
  host asks the person's other hosts. A lend is withdrawn where the credential itself is forgotten:
  `credential-remove`, `pikibun mesh credential ID --remove`, and a sync that brings that removal to another
  host. Through cli-v0.66.0, a host withdrew each lent token it forgot this way, and a withdrawal stays.
- **Only an untrust forgets** ([#823](https://github.com/OpenCara/pikibun/issues/823)). A host forgets where the
  latest write of its `trusted.` key by an app, a host or the recovery key isn't `true`, or where its person
  removed it (`untrustsHost` in `packages/shared/src/mesh-trust.ts`). Where no full device wrote that key, as for a
  host only a browser trusted (below), or where its copy of the log lacks the write (an entry it couldn't read is
  left out, and so are the entries that follow from it), the host is neither trusted nor untrusted: it passes
  nothing and is passed nothing, and keeps what it holds. Where that includes a token or a model key another host
  gave it, it says once in its log, while it runs, that it is trusted only from a browser or that its trust isn't
  known, and to confirm it from the app or a host. Forgetting acts on a negative, and the negative is what a
  change to how trust is read, or a log read short, gives too: cli-v0.66.0, which stopped counting a browser's
  trust (#773), made every host only a browser trusted forget, and withdraw what it had lent, at its first sync.
- **Only a person's own hosts.** A token never goes to another person's host: a session there that needs it calls
  through one of its owner's hosts ([below](#a-call-through-another-host)).
- **Only a full device trusts a host** (#773). The setting is read as the latest value an app, a host or the
  recovery key wrote; a browser's write counts in the log, which can't move to other rules, and is passed over
  ([why](mesh-browser.md#what-else-limits-a-browsers-key-proposed)). So a browser's key trusts no host, and
  untrusts none. In a browser, the app shows the toggles disabled and says to use the app or a host. A host whose
  setting is `true` by a browser's write alone (`trustedFromBrowserOnly`) is shown as trusted only from a
  browser: the app confirms it with one press, a browser says to confirm it from the app or a host, and both say
  what to do if it ran cli-v0.66.0 (#835).

**Proposed**: that the setting is in the person's log, which the people they share a workspace with can read, so
they can see which of someone's hosts are trusted and not what with; and that trust starts off.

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

## A call through another host

A session doesn't always run on a host that keeps the token it needs: a member's session on a host someone else
shared, or a member's own host that was lent nothing. The token doesn't move. The host that runs the session asks
a host that keeps it to make the call:

- **Which host it asks.** The hosts of the session's owner, where the owner said this host's sessions of theirs
  may use their own credentials (a setting of their log, `served.<device>`, read as the latest value a full device
  wrote, as `trusted.` is [above](#the-hosts-a-person-trusts)); then the hosts of each member who
  lent the workspace a credential for that Git host. It asks each, at most sixteen, whether it would serve
  (`through`, `check`), and remembers the first that says yes until the logs it keeps change.
- **What the asked host decides**, from its own logs alone: that the asker is a host of a member of the workspace
  and speaks for its own person; that the session's owner, as the asker names them, starts sessions there; that
  the asker's host was accepted for the workspace, unless the session is its own person's; that the repository is
  one of the workspace's; and that it keeps a credential for it that its person lent the workspace, to write
  where the call writes, or that the session is its own person's and they allowed that host. It can't see the
  session: it trusts the asker for whose it is, which is why a host must be accepted before it is carried for
  anyone but its own person.
- **Git.** The runner's proxy already sends Git through a relay where its host holds no token (a Pikibun server
  was that relay). The mesh's is a new exchange of the endpoint, a **pipe** (`relay`): a head, then bytes both ways
  with no bound on their number, each chunk within two minutes of the last, eight to a connection. The asked host
  adds the token and talks to the Git host itself. A push is carried only to the session's own branch.
- **The GitHub tools.** `github_read`, `github_comment`, `github_merge` and `github_issue` go as one request and
  one answer (`through`), run by the asked host with its token.
- **What isn't carried**: `git_push`, which pushes from the host with a header it is given, and so a pull request
  it would open; and a forge's API through the proxy, for the forges' command lines. A session there pushes its
  branch with Git.

**Proposed**: that lending a credential to a workspace lets every member's own host use it through the lender's,
for that member's own sessions, without an owner or admin accepting each host; and the owner's setting for their
own sessions on a host someone shared (`served.<device>`, written by `pikibun mesh serve HOST` and the app's door),
which is in their log, so the people they share a workspace with read which hosts they let their tokens serve.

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
- **An outcome GitHub didn't confirm is read back**: a merge that did happen is reported as one, an issue is
  opened once for a title within a quarter of an hour, counted by the account the credential is, and a comment is
  looked for on GitHub's clock and isn't posted twice within ten minutes.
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
  between, none is opened. The branch's open pull request, found by head alone, is the one used when the push names
  no base or names its base: it is reported, and made ready for review where the push asks for that. A base other
  than the open one's is refused, naming it, and so is a missing base when several are open. With none open, one is
  opened against the base asked for, or the repository's default branch. A push that asks for none is told of the
  open one for its branch.
- **On GitLab, Gitea and Forgejo, Bitbucket, Azure DevOps and GitHub Enterprise** the host finds and opens the pull
  request by the same rules, with the credential that pushed (`apps/runner/src/mesh/forges.ts`): found by the branch
  alone, another base refused, naming it. It doesn't check the pushed tip there, reports an open draft as it is
  rather than make it ready, and tells a push that asks for no pull request nothing.
- **A push is completed once**, by the tool call that asked for its credential. What a host remembers of a push
  between the two is in memory: a host that restarts in between opens no pull request for it, and the tool says
  that completion wasn't confirmed.
- **A Git server without a forge's API**: the branch is pushed, and a pull request is refused before the push, in
  words.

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

- `tests/mesh-sessions.test.ts`, for a person's own devices: who is answered and who isn't, what is refused, that
  an answer never holds a token, that trusted hosts end with the same tokens whichever was given one, that a
  forgotten token is forgotten on the others and doesn't return, that an untrusted host is sent nothing and
  answers no sync, that a host never trusted keeps what it was given directly, and that a host no longer trusted
  forgets what it was given and keeps what is its own: as it runs, after a restart that missed the change, and
  when `pikibun mesh trust --untrust` runs with no host running (#795), withdrawing nothing each time, so the
  host that gave a lent model key still serves another member's session with it (#830). That a host with no
  trust write in its copy of its person's log, and then one only a browser trusted, keeps the token and the
  model key another host gave it, withdraws neither and says so once in its log, while forgetting them on the
  host that was given them withdraws them (#823). That host holds both before it starts, as a host restarted with
  them does: one whose trust isn't known is never given them as it runs. When the test put them in its stores
  one after the other while it ran, a sync that a log change started between the two counted only the first,
  said so with that count and then stayed quiet, so the line the test looks for never came (#857). Each of those
  tests fails on the `#sync` before #823. And the endpoint's pipe: 5 MiB out and back whole, an empty answer, a
  refusal as the head.
- `tests/user-log.test.ts`: `untrustsHost` is true for a full device's untrust and for a host its person
  removed, and false for a host only a browser trusted, one a browser untrusted after an app trusted it, one no
  device wrote for, and a key the log doesn't list as the person's host.
- `tests/mesh-app.test.ts`: the same from the app's door, with the token on the host and nowhere in what the door
  answers; a list of repositories asked of a stand-in for GitHub by the host; trusting a host; and an account lent
  to a workspace, read by another member, taken back by its lender alone, and withdrawn when it is forgotten.
- `tests/mesh-git.test.ts`, a third run in the Linux sandbox: a session on a host that keeps no token clones the
  workspace's repository through the lender's host, pushes nothing while the credential is lent to read, pushes
  its own branch once it is lent to write and no other, and opens an issue through the lender's host; and the
  lender's host refuses a host that wasn't accepted for another member's session, a host that speaks for
  another person, a repository that isn't the workspace's, a push to `main`, and everything once the credential
  is withdrawn.

## Not checked, not built

- **A forge's API through the proxy**, and the forges' command lines in a session: what a host answers was checked,
  not a request that used it.
- **A real provider.** Every run was against a server on the same computer, with one token shape.
- **`git_push`, pull requests and the forges' command lines through another host**
  ([above](#a-call-through-another-host)).
- **A session on a shared host cloning or pushing with its owner's own token.** The setting that allows it is
  written by `pikibun mesh serve HOST` and by the app's door (`/api/served-hosts`), and the owner's host then says
  it would serve (`tests/mesh-served.test.ts`). No clone or push was run that way.
- **Two hosts that add or forget at the same moment while apart** were not run; a token is a file by its ID, so
  two additions keep both.
- **Pull requests on GitLab, Bitbucket, Azure DevOps and Gitea**, which the Pikibun server opened, and its push
  identities (a GitHub App's short-lived tokens and the like): a host pushes with a token someone gave it.
- **Whether a workspace forbids pushes to a repository's default branch.**
- **The GitHub tools and `git_push` against GitHub.** They were run against a stand-in for its API that answers
  as the Pikibun server's tests had it answer, and never by a session's own call. The push itself, by the tool,
  wasn't run on the mesh at all: the runner's own tests cover it, through the seam its tests still use
  ([what it replaced](mesh-sessions.md#what-it-replaced)).
- **GitHub Enterprise Server**, and reaching a repository outside the workspace.
- **Tokens that expire or rotate**, sign-in with a provider other than GitHub's device flow (OAuth), and a GitHub
  App's short-lived tokens: a credential is a token someone pasted, or one GitHub's device flow granted.
- **Document and MCP credentials** are kept and lent on their own terms: [MCP servers and document accounts](mesh-connections.md).
- **Windows**: the files' modes mean nothing there, as for a host's other private files.
