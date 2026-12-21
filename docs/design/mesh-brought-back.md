# What comes back from the Pikibun server, and how, on the mesh

Status: phases 1 to 9 are **built**. The owner decided these come back (a workspace's database with its memory, auto
mode, a workspace's schedules, sessions across hosts from an agent, the forge features, a new session's repositories,
read-only share links, and OAuth pages that come back to the host), and this note says how each is built on
[the mesh](mesh.md), where there is no server that knows every host. Each phase's section says where what was built
differs from what was proposed. Phase 9 signs in only where a host has a client: the project's own clients are
still to be registered.

[What went with the Pikibun server](mesh.md#what-went-with-the-pikibun-server) lists what is gone. Three facts of the
mesh shape every answer here:

- **Nothing is central.** What a workspace keeps is in its log (small, signed, every member's devices hold it, at
  most 16 KiB a setting and 8,192 operations a log, never a secret) or on a host (anything, but only while that host
  is up).
- **A host decides from its own copy of the logs.** A request is answered by the host it reaches, for the person its
  device acts for.
- **A host acts for a person on another person's host only where that person said so.** A person's own hosts are
  their devices; another member's host serves them once their log says `served.<host>`
  ([credentials](mesh-credentials.md)). Phase 2 uses the same word for acting across hosts.

## The phases

| Phase | What | Needs |
|---|---|---|
| 1 | Remote MCP servers checked against ElevenLabs, Higgsfield, Runway, Notion and Tripo; sign-in by a client ID document; MCP behind a fake-IP proxy | Built |
| 2 | Sessions across hosts from an agent | Built |
| 3 | A workspace's database, its memory in it | Built |
| 4 | A workspace's schedules | Built |
| 5 | Auto mode | Built |
| 6 | A new session's repositories, pinned to a commit | Built |
| 7 | The forge features | Built |
| 8 | Read-only share links | Built |
| 9 | OAuth for document providers, coming back to the host | Built; the project's clients are still to be registered |

Incoming webhooks are no phase: [what they would be for](#incoming-webhooks) is a question for the owner first.

## Phase 1: remote MCP servers (built)

What was checked, on 7 December 2026, from a host on macOS, by driving the host's own code
(`HostMcp.add` and `signIn`) against each real server: discovery (RFC 9728 and RFC 8414), how a client is had, and
the authorization page the address it gives opens. Nobody signed in, so no tool was listed or called.

| Server | Address | Client | The authorization page | Before this change |
|---|---|---|---|---|
| ElevenLabs | `https://api.elevenlabs.io/v1/mcp` | No dynamic registration; a client ID metadata document | Its sign-in page (200), with Pikibun's document as `client_id` | **Couldn't sign in**: a host only registered itself |
| Higgsfield | `https://mcp.higgsfield.ai/mcp` | Registered (Clerk) with the loopback address | Clerk's sign-in (302) | Worked, once reached |
| Runway | `https://mcp.runwayml.com/mcp` | Registered with the loopback address | "Connect Runway" (200) | Worked, once reached |
| Notion | `https://mcp.notion.com/mcp` | Registered with the loopback address | Notion's OAuth (302) | Worked, once reached |
| Tripo Studio | `https://msapi.tripo3d.ai/mcp` | Registered with the loopback address (it lets clients register now) | Tripo's consent (302) | Worked, once reached |

Two things were wrong, and are fixed:

1. **A host behind a fake-IP proxy reached no MCP server at all.** That host's DNS answered every name with an
   address in `198.18.0.0/15` (Clash, mihomo, sing-box, Surge or a TUN mode), which the MCP transport refused as not
   public, so all five failed before anything was asked. The transport now does what a session's egress proxy and
   Git LFS do: a *name* that resolves to fake-IP addresses is reached once the host's owner trusts that proxy
   (`fakeIpTunnels`, **Settings → Hosts →** the host **→ Configuration → Advanced → Fake-IP proxy**), and refused, saying where
   to turn it on, until then. A bare fake-IP address, and fake-IP answers mixed with a private one, stay refused.
   The proxy then decides where the connection goes, which Pikibun can't check: that is what trusting it means.
   The setting itself had gone from the app on the mesh: the app's door never said a host offers it, so the page
   said the host's connector predated it and kept the switch off, and it hid the row on a host without the sandbox.
   Every mesh host has it, and a host without the sandbox needs it for its MCP servers, so both are shown again,
   with a confirmation that says what it means there.
2. **An authorization server that lets no client register couldn't be signed in to.** ElevenLabs is one. A Pikibun
   server signed in there with a client ID metadata document it served itself, whose redirects were its own pages.
   A host now does the same with a document the account service serves at `/oauth/mcp-host-client.json`
   (`mcpHostClientDocument`): its `client_id` is its own address, it is a public client (`none`), and its one redirect
   is `http://127.0.0.1:38421/callback`, a fixed address on the host's own computer, since the document can't name a
   port chosen at the moment. The host listens there only for such a sign-in, and only for ten minutes; a second one
   on the same host ends the first. Where another program holds that port, the sign-in says so. Registration still
   comes first where a server offers it, so no sign-in depends on the account service that doesn't need it.
   `PIKIBUN_MCP_CLIENT_ID` on a host names another document, for an account service of one's own.

**Not checked**: a whole sign-in and a call to each server, which needs each service's account; ElevenLabs'
page accepting the document, which it fetches from `pikibun.com` once a `server-v` release with the route is
deployed (production served the Pikibun server's own document, with its own redirects, when this was checked); the
fixed port on Windows. **Not built**: the Tripo *HTTP API* preset (`tripo_text_to_model` and the rest, with an API
key), which was a Pikibun server's "HTTP API given as tools": Tripo Studio's MCP server above is reached instead.
Bringing HTTP APIs back on hosts is the same shape as an MCP server a member lends, and can join phase 7 if wanted.

## Phase 2: sessions across hosts from an agent

Built as below; [Across hosts](mesh-between-sessions.md#across-hosts) says how, and what was and wasn't run. The
owner confirmed the rule for whose request it is. Before it, an agent's `sessions` tool reached the sessions of its
own host and workspace only. It reaches every host of the workspace that answers:

- **list and search** ask each host in the workspace's hosts list (`sessions`, as an app does), at most 16 at once,
  each with a time limit, and say which hosts didn't answer.
- **read, ask, send, stop, archive** go to the session's host, by its address, with the request an app sends.
- **create** starts a session on the host the agent names, or on its own where it names none (phase 5 chooses one
  where it says `auto`).

**Whose request it is.** The session's host signs these requests with its own device key, naming the person whose
message the agent works on. The other host answers only where that person's log lists the asking host as one of
their own devices, or says `served.<asking host>` (the person lets that host act for them, as `pikibun mesh serve`
already says for their tokens). So an agent on a colleague's host reaches your sessions elsewhere only if you said
that host may act for you. The other host then decides as it would for that person's own device, so their role,
tool groups and a session's roles all hold.

**Limits** stay as they are: three hops, no message back to where it came from, twenty sessions started by one
session, a Read-only message changing nothing. Notifications of an answer come back by a request from the other
host to the asking one (`notify`), which the asking host takes only for a message it sent.

A session an agent starts on another host runs in that host's sandbox, as on its own. In the app, **Trust with your
account** on another member's host (Settings → Hosts) writes that `served.` setting; it asked the mesh's door for
the person's own hosts' trust before, which refused every host that wasn't theirs.

## Phase 3: a workspace's database, with its memory in it

A Pikibun server's "session database" was a Postgres a workspace's owner connected, where backups went. The
workspace's memory was two texts and their notes on the server. Both come back as one thing: **the workspace's
database, kept by one host, its home**.

- **Which host.** A member offers one of their hosts as the workspace's home (an offer `database` in the log, as a
  host is offered today); an owner or admin accepts it. One home at a time; accepting another moves it (the old home
  sends the database to the new one, as a session is moved between hosts).
- **What it is.** A SQLite file in the home host's state, sealed as the host seals its other files, or a Postgres the
  home host connects to (the Pikibun server's settings for one, kept by that host and in no log). Its tables:
  - `memory`: `instructions` (at most 16,000 characters) and `memory` (at most 32,000), with a `revision`, as before;
  - `memory_notes`: what agents propose, at most 200 waiting;
  - `schedules` (phase 4);
  - `backups`: an index of the sessions' backups, and their files where the workspace chooses to keep them there
    rather than on each owner's host.
- **Who reaches it.** Every host of the workspace, through the home host (`lent`, actions `memory-read`,
  `memory-note`, `memory-update`, `memory-resolve`, and the rest per table), which decides from its copy of the log
  as for any lent thing. As before, agents propose notes and only owners and admins change the texts; a save names the
  revision it read, and an older one is refused with the current one.
- **Into each message.** A session's host reads the memory with each message, and keeps the last answer for 30
  seconds, as connectors asked the server; while the home host is off it uses what it read last, and says so in the
  instructions.
- **Backed up.** The home host writes a sealed copy to the workspace's owners' hosts each day, at most seven kept,
  so a home that is lost doesn't take the memory with it.

**Proposed**: one home, not every host's copy; a Postgres only where the home host reaches it (no member's host
other than the home's is given its password); the memory still opt-in (`piki:memory`).

**Built**: the offer is `database.<host>` and the owner's or admin's choice the setting `database.home`. The home keeps
the database as a file sealed in its state (no SQLite or Postgres yet), with the memory, its notes and the
schedules; hosts and apps ask it with a new request, `database`. Sessions read the memory through it every 30 seconds
at most. It sends a sealed copy to the owners' hosts each day, and a new home starts from the newest copy it finds.
Backups stay on each owner's host.

## Phase 4: a workspace's schedules

A schedule that belongs to the workspace and to no session is a row of its database (phase 3), with the person who
made it, the host it runs on (a host that person may start sessions on), the model, a cron expression in a time zone,
and the message. **The home host keeps the clock**: when one is due it asks the schedule's host to start a session and
send the message, as its maker (phase 2's rule: the home host must be one the maker's log lets act for them, which
it is where the home is their own host; otherwise they say so once). The settings page lists and edits them as it
did. A run while the chosen host is off is retried every five minutes for an hour, then marked missed.

**Built**: the home checks every 30 seconds. A due run stays due until the schedule's host takes it: one the host
doesn't take is tried again every five minutes for an hour from its first try (`retryingSince` on the row), then recorded as missed, and
the next time is computed from then. A run the home may not start pauses the schedule with the reason. A one-shot run
archives its session once it ended, and at once where its message wasn't taken; the host keeps the sessions it still
has to archive in a file, so a restart doesn't leave them open.

## Phase 5: auto mode

Choosing a host and a model for a message came from the server, which knew every host's models, load and hardware.
In the mesh the device that starts a session asks the workspace's hosts what they offer (they already answer with
their models) and now also their load and hardware (`hardware` and a count of running sessions in that answer), and
chooses with the same code (`assessTask`, `modelTier` in `packages/shared/src/auto-mode.ts`) and the workspace's
allowed models (a log setting, `auto.models`). The app and an agent's `create` with `auto` both use it. The choice is
shown with its reasons, as before.

**Built**: the app sends `auto: true`, and the session's host chooses among its own models that the workspace
(`piki:auto-mode`'s models setting) and the member (Your Auto models, a setting in their log) allow. It doesn't choose
the host. An agent's `create` with model `auto` chooses the model the same way and says why.

## Phase 6: a new session's repositories, pinned to a commit

A session starts empty and clones on demand. A new session may again name repositories of the workspace and, for
each, a branch, tag or commit: the host clones them before the first message, with the credential that serves them
([credentials](mesh-credentials.md)), and checks out what was named. The request to start a session carries the
list; nothing changes in the log.

**Built**: `session-create` carries the list. The host checks that each repository is the workspace's and each ref is
plain, and asks the repository's remote (`git ls-remote`, with the credential that serves it) for each named branch or
tag: one it lacks fails the start; a commit can't be listed, so it isn't checked. The session's binding names each
clone (`startClones`: a folder of its own, `owner-name` where two share a name, its URL and its ref). Before its first
message runs, the session clones each one in its sandbox (the helpers' `clone-start`) through its egress proxy, as
every clone does, so the credential never enters the sandbox, and checks out what was named, fetching a commit the
clone lacks. Messages wait in the queue meanwhile; a clone that fails leaves the session's repositories failed, with
the reason, until a restart tries again. A session that runs directly on its host's computer has no sandbox to clone
in: its agent is told to clone them.

## Phase 7: the forge features

| Feature | How it comes back |
|---|---|
| Pull requests on GitLab, Gitea, Forgejo, Bitbucket and Azure DevOps | The pushing host opens them with the member's own token for that forge (kept on their trusted hosts), with the Pikibun server's code for each forge's API, moved to the host as GitHub's was |
| Reading a pull request's files and commits in the app | The session's host reads them from the forge with the credential that pushed, and answers the app (`pull-request`) |
| Who may push to a repository's default branch | A field of the repository's setting in the log (`protect: "owners" \| "admins" \| "everyone"`), which the pushing host checks before it pushes |
| Push identities | A member lends the workspace a token, which its hosts push the sessions' own branches with (built); a GitHub App or a bot's OAuth identity would need a minting service, which is **not** proposed |
| The GitHub repositories a workspace's sessions reach beyond its own | A log setting `github.reach` listing them, which the hosts' GitHub tools read |

**Built**: pull requests on every forge are opened by the pushing host, with the credential that pushed
(`apps/runner/src/mesh/forges.ts`); a push finds the branch's open pull request by the branch alone, whatever its
base, as on github.com (#714). The session keeps the pull
request on any forge (a session's `pull` is any https address ending in the forge's pull or merge request path), its host looks at its state, and the app reads its files and commits from the session's host.
The default-branch rule is a boolean field of the repository's setting, `forbidDefaultBranch`, which forbids every
session's push there, not a choice of who may. The pushing host refuses such a push unless it read the default branch
and the branch isn't it; on a plain Git server, which has no API that says, only the session's own branch is pushed. GitHub reach is
each member's own setting in their log, Your GitHub reach, rather than a list per workspace: it covers that member's
own messages in their own sessions, on their own host. The app reads a session's pull request, with its files and
commits, from the session's host.

## Phase 8: read-only share links

The first option of [share links](mesh-notifications.md#share-links-proposed): no new server.

- A session's owner makes a link on its host: a secret of 32 random bytes, which the host keeps beside the session's
  roles (only its hash), with an optional end, and which the owner revokes there.
- The link is `https://pikibun.com/#share=<host address>.<session>.<secret>`. The page opens an iroh endpoint with a
  key made for the visit, reaches the host through a relay, and asks `share-view` with the secret.
- The host answers the view as for a **viewer** of the workspace, and only that: the conversation (redacted, as for
  any reader), the artifacts, never the files, changes, approvals, tunnels or anything that writes. No message, side
  ask or upload is taken on such a connection.
- It works while the host is up. Whoever has the link reads; whoever serves the page and runs the relay sees what is
  read, as for any browser of the mesh.

**Built**: the link is `https://pikibun.com/#/shared/<token>`, where the token carries the host's address, the session
and the secret. The host keeps the secret itself rather than its hash, so the session's owner can see and copy the link again; this
means that whoever reads the host's state can read the link too, as they can read the session itself. A link that is
turned off ends at once. The reader's page asks with its own device's key, not one made for the visit, and doesn't
show artifacts yet. The
session's owner or a workspace manager turns it off. Any device, enrolled or not, asks with a new request, `share`.
The page shows the title and the conversation as a viewer reads it, without side asks or who sent each message, and
follows the session while its host is on.

## Phase 9: OAuth that comes back to the host, for document providers

MCP servers' OAuth already comes back to the host (a loopback address, and since phase 1 a client ID document where
a server lets none register). Dropbox, OneDrive, Google Drive and Notion sign in only clients registered with them
beforehand. The project registers one **public, native** client with each (PKCE, a loopback redirect, no secret
that matters: Google's installed-app clients, Microsoft's public clients, Dropbox's PKCE apps, Notion's public
integration) and ships their IDs in the host. A host then signs in to each as it does to an MCP server, and the page
comes back to `127.0.0.1`. Tencent Docs, whose OAuth takes no loopback address, stays out.

**Built**: a host signs in to Notion, Google Drive, Dropbox and OneDrive (`apps/runner/src/mesh/sources/oauth.ts`)
with PKCE where the provider takes it. The page comes back to `http://127.0.0.1:38421/callback`, the port MCP
sign-ins use. The host keeps the tokens sealed and refreshes them a minute before they expire. The app's
**Sign in** under Connected accounts → Documents asks one of the person's hosts (`POST
/api/source-accounts/:provider/sign-in`, own actions `source-sign-in` and `source-sign-in-finish`) and opens the page.
Where the browser runs on another device and the page can't come back, the person pastes its address into the app,
which hands it to the host. `publishedOAuthClients` in `packages/shared/src/source-oauth.ts` is still empty until the
project registers its clients, so for now a host signs in only where its person sets `PIKIBUN_<KIND>_CLIENT_ID` (and,
for Google Drive and Notion, `_SECRET`). A host with no client doesn't list the provider.

## Incoming webhooks

A Pikibun server never had them: they were listed with share links as things that need a public address. What they
would be for: an outside service telling Pikibun something happened, to **start a session or send one a message**
without anyone in the app:

- a forge event: an issue labelled `pikibun`, a review asking for changes, a comment mentioning it;
- a failed CI run or a deploy, so a session looks at the log and proposes a fix;
- a monitor's alert (Sentry, Datadog, an uptime check), so a session investigates;
- a form, a chat command or another automation (Zapier, n8n) handing over a task.

What works without them: a session waits on a pull request's checks or comments (`github_read` with `wait`), a
schedule polls, and a session can already put a receiver online itself through its tunnel (`access: "public"`).
Whether to build them, and through which [option](mesh-notifications.md#incoming-webhooks-proposed), is the owner's.

## Decisions for the owner

1. Phase 2: that another member's host acts for a person only where that person's log says `served.` for it.
2. Phase 3: one home host for a workspace's database, with daily sealed copies on its owners' hosts.
3. Phase 7: no minting service for push identities.
4. Phase 8: the link's reader sees what a viewer sees, and no more.
5. Phase 9: the project registers a public client with each document provider.
6. Webhooks: whether, and for what.
