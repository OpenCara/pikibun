# MCP servers and document accounts: a person's sign-ins, on their host, used by them or lent to a workspace

Status: built on the cut-over branch of [the mesh](mesh.md), as part of step 6 (decision 6). Every choice here that
changes what people may do or what others can read is marked **Proposed**: it is built that way, and it is the
owner's to confirm.

The mesh's design names, among a person's own things, their MCP sign-ins and their Google Drive and Notion accounts,
and says of the Pikibun server's vault that its Git, document and MCP credentials go to their owner's trusted hosts
and are lent through those hosts. [Git credentials](mesh-credentials.md) were built first. This is the other two,
which went with the Pikibun server when it was deleted and are built again here, on hosts.

Both follow one shape, which is decision 6's:

- **A host keeps the sign-in**, in a file only its user reads. It is in no log, and no session sees it.
- **Lending is an offer** in a workspace's log, which an owner or admin accepts, disables or disallows
  ([offers](mesh-offers.md)). The offer names what is lent and never what signs in to it.
- **A call goes through the lender's host.** A session on another member's host asks the lender's host, which
  decides from its own copy of the log and makes the call itself. It works while that host is up, and stops when
  the lender withdraws the offer, forgets the sign-in or leaves.

## Remote MCP servers

### What a host keeps

`pikibun mesh mcp add NAME URL`, or the app, keeps a server: its name, its `https://` address, and how it signs in
(`mesh/mcp/<id>.json`). The host then asks the server for its tools (`tools/list`, over MCP's streamable HTTP) and
keeps the list with the server: up to 1,024 tools and 2 MB, as a Pikibun server did.

It speaks both revisions of MCP, as Pi 1.8.0 does (`mesh/mcp/client.ts`). Every connection starts with `initialize`
(offering `2025-06-18`, then sending the version the answer chose, with its `Mcp-Session-Id`), so every server that
answers it works as before, and no older server is asked anything it may not know. A server that rejects
`initialize` with a JSON-RPC error (over HTTP 400 or not), or answers it with `2026-07-28`, is asked
`server/discover` and, where it lists `2026-07-28`, spoken to statelessly: no session and no
`notifications/initialized`; each request carries `_meta` with the protocol version, Pikibun as the client and no
capabilities, and `MCP-Protocol-Version`, `Mcp-Method` and, for `tools/call`, `Mcp-Name` headers. A rejection with one
of that revision's own error codes (-32020 to -32022) proves a stateless server, so its `server/discover` answer is the
reason it fails with; after any other rejection `server/discover` gets 5 seconds, and the reason is `initialize`'s.
A tool's arguments that its input schema marks with `x-mcp-header` go as `Mcp-Param-<name>` headers too (as they are
when printable ASCII without surrounding spaces, otherwise `=?base64?…?=`): the bindings are read from the schema when
the tools are listed and kept with each tool (`paramHeaders`), since the schema Pikibun keeps is fitted and has lost
them; a tool whose annotation is invalid is left out, counted as unusable. A `paramHeaders` field in the server's own
`tools/list` answer is dropped before the list is read, so bindings come from annotations alone. A value longer than
a connection's header may be (4,096 characters as sent) refuses the call before `tools/call` goes, saying which
argument; to a server of an earlier revision, which gets no such headers, it goes as it is. A result that asks for more input
(`input_required`) or has a result type Pikibun doesn't know fails the call with a reason saying so.

A server signs in with:

- **a token**, sent as `Authorization: Bearer`; **a header** of any allowed name, such as `X-API-Key`; **a username
  and password**; or **nothing**;
- **OAuth**, on the server's own page ([below](#signing-in-with-oauth)).

The host says how a server signs in (which header names, or OAuth) and never with what.

**Which tools only read** is the host's person's to say (`pikibun mesh mcp tools NAME --reads TOOL`). A tool is
taken to change things until they say otherwise, so a Read-only message runs none of them by default. The server's
own hint (`readOnlyHint`) is not believed: it is the server's word about itself.

The address must be `https://` and resolve to a public address, as on a Pikibun server: a host refuses loopback,
private and link-local addresses, so a member can't use a lent server's name to reach the lender's own network.

### Signing in with OAuth

The mesh's open question was that OAuth's redirect address expects a public server. A host answers it the way
command-line programs do: **the page comes back to the host's own computer.**

1. `pikibun mesh mcp sign-in NAME` (while the host runs), or the app, asks the host to start. The host finds the
   server's authorization server (RFC 9728, then RFC 8414), opens a listener on `127.0.0.1` at a port of its own,
   registers itself there as a client with that address as its redirect (RFC 7591), and answers with the address
   to open. The sign-in uses PKCE with S256.
2. The person opens it in a browser and signs in. The page then goes to `http://127.0.0.1:<port>/callback`.
   - **Where the browser is on the host's computer**, the listener takes it, exchanges the code, and the page says
     so.
   - **Where it isn't** (a host in a rack, a phone), that page doesn't load. Its address still holds the code: the
     person copies it into the app, or into `pikibun mesh mcp sign-in NAME --address '…'`, and the host does the
     same with it.
3. The listener is closed once it was used, and after ten minutes otherwise.

**One host renews it.** A server that rotates its refresh token gives each one a single use, so two hosts renewing
the same sign-in would lock each other out (decision 6). An MCP server's sign-in therefore stays on the host that
made it and is not passed between a person's trusted hosts: that host renews it a minute before it runs out, once
for however many calls are waiting, and again when the server answers 401.

**Where an authorization server lets no client register itself** but takes a client ID metadata document
(ElevenLabs, for one), the host signs in with Pikibun's document instead, which the account service serves at
`https://pikibun.com/oauth/mcp-host-client.json`: its `client_id` is that address and its one redirect a fixed
address, `http://127.0.0.1:38421/callback`, where the host listens for that sign-in alone. Registration comes first
where both are offered. A server that offers neither can't be signed in to this way: the host says so, and it is
given a token instead ([why, and what was checked](mesh-brought-back.md#phase-1-remote-mcp-servers-built)).

**Behind a fake-IP proxy** (a host whose DNS answers with `198.18.0.0/15`), a server's name is reached once the
host's owner trusts that proxy (**Fake-IP proxy** in the host's configuration, as for tunnels), and refused until
then, saying so.

### Lending one

`pikibun mesh mcp lend WORKSPACE NAME`, or the app, signs the offer `mcp.<id>`: the server's name, its address's
origin, and **the prefix its tools take**, made from the name (`Notes` gives `notes_echo`). A workspace has one
server for each prefix, and at most eight. Lending or accepting another is refused while it has them (`mcpNoRoom`): it
would otherwise move the workspace's sessions from one member's account to another's. Where two were accepted at once,
on devices that hadn't heard of each other, every host takes the same one, the lower offer ID.

Once accepted, every host that runs a session of the workspace gives it the server's tools:

- the lender's own host from the list it keeps;
- any other host by asking the lender's (`lent`, action `mcp-tools`), which it believes for ten minutes and asks
  again a minute after a failure.

A session calls a tool by its name. Its host checks the arguments against the tool's schema, then calls the server
itself where it is the lender's, and asks the lender's host otherwise (`lent`, action `mcp-call`). The lender's
host answers when:

1. the asking device is a host of a member of that workspace, by its copy of the logs;
2. its own person's offer of that server is accepted in that workspace's log;
3. the session's owner starts sessions in the workspace, and the asking host is theirs or shared with the
   workspace.

A lent server also reaches the lender's own sessions, on each of their hosts in that workspace. A host that doesn't
keep the server lists its tools and calls it through one of the person's other hosts, under the same three
conditions, just as for another member's session. The sign-in stays on the host that keeps it.

### Using one in one's own sessions

`pikibun mesh mcp use NAME` (own action `mcp-use`), or **Use in all my sessions** in the app, marks a kept server
`ownSessions`. The person's own sessions then have its tools in every workspace, their personal one included. It is a
mark in the host's file: no log says so, and no workspace is asked. It is off for a server until its person turns it
on, so servers kept before it existed reach no session by themselves.

- **Which sessions.** The host passes the tools apart from the workspace's (`ownerTools`, `ownerServers`), and its
  runner gives them only to a session whose owner is the host's own person, as it does their instructions and library.
- **Whose messages.** Someone else with a grant to write in that session would otherwise act with its owner's
  account. So the tools are off in a message that isn't the owner's, a call checks its sender again, and the host
  refuses a call whose message isn't the owner's (`actorId`).
- **Whose words.** A host also submits messages itself, as a person: what another session's agent sends for them, a
  notification, a schedule's run. An agent wrote the first two, perhaps in another member's session, so the host
  refuses a call whose message it recorded as its own, or whose run is marked so, however long it has been at work
  ([who sent a message](mesh-between-sessions.md), #886, #941), but for
  the run of a session's schedule whose prompt its owner wrote. A schedule is marked so (`ownWords` in
  `mesh/schedules.json`) when it is made, or its prompt is changed, in the app or by the `schedule` tool in a message
  the owner sent themselves; saving it in the app marks it with its prompt as it is, since the owner sees it there. A
  change of its prompt, its access or whether it runs in the session or a new one, in any other message, takes the
  mark away: moved into the session, it would run after what that message left there. Pausing it or changing when it
  runs doesn't. A run someone else starts (an owner or admin of the workspace, with **Run now**) isn't the owner's.
  A message the host submits itself never steers a run at work (`unattended`, `steersInto`): it would act with the
  reach of the owner's own message. The admissions of such runs are kept beside the schedules (`ownRuns`, the last
  2,000), written before each is submitted; a run that isn't among them is refused, and so are a schedule from before
  the mark, until its owner saves it again, and a workspace's schedule: its prompt comes from the workspace's
  database, which another member's host may keep, so this host can't tell who wrote it. A server lent to the
  workspace is checked for none of this: it is there for every session, whoever sent the message.
- **By ID, not by prefix.** A call's route is `own-mcp/<prefix>/<id>/<tool>`. A workspace's server with the same prefix
  takes the person's place in that workspace's sessions, and a call made for the person's server as that happens still
  goes to the person's server, never to the other member's. A session's runner looks a tool up again by its name
  before each call, so it compares the two routes: where the name has come to mean another server since the message was
  offered it, in either direction, the call is refused, and the next message is offered the tool as it is now, with
  the description that says whose it is.
- **On the person's other hosts.** Each asks the others which servers are so marked (own action `mcp`, believed for a
  minute, and for as long as a host that answered before doesn't), then lists their tools and calls them with the
  same `lent` request. The keeping host answers it for a server that isn't lent only when the asking host is its own
  person's, and calls it only for a session of theirs.
- **Bounds.** Eight servers, one for each prefix, and 64 tools beside the workspace's 64. A workspace that turns
  `piki:remote-mcp` off has none of them.

## Document accounts

### What a host keeps

One account for each provider, sealed in `mesh/sources/<provider>.json`, kept by a secret or by signing in:

| Provider | The secret | Signing in |
|---|---|---|
| Notion | An internal integration's secret | A public integration |
| Google Drive | A service account's JSON key | A desktop-app OAuth client |
| Dropbox | — | A PKCE app, no secret |
| OneDrive and SharePoint | — | A Microsoft public client |
| Feishu, Lark | A custom app's App ID and App Secret | — |

The host checks a secret with the provider before it keeps it, and names the account as the provider does.

**Signing in** ([phase 9](mesh-brought-back.md#phase-9-oauth-that-comes-back-to-the-host-for-document-providers))
opens the provider's page with PKCE where the provider takes it. The page comes back to
`http://127.0.0.1:38421/callback` on the host, or the person pastes the address it went to into the app, which hands
it to the host (own actions `source-sign-in` and `source-sign-in-finish`). The host keeps the access and refresh
tokens and refreshes them a minute before they expire. A host signs in only to providers it has a client for: one
the project publishes (none yet), or one its person sets with `PIKIBUN_<KIND>_CLIENT_ID` (and, for Notion and Google
Drive, `_SECRET`). The app lists **Sign in** only for those. Tencent Docs signs in only to a registered website, so
it isn't built.

### Lending a document

`pikibun mesh source lend WORKSPACE PROVIDER LINK`, or the app, asks the host what the link names (a Notion page
or database; a Drive folder, document, spreadsheet or file; a Feishu folder, document or wiki page), and signs the
offer `source.<id>`: the provider, the item's ID, its type, title and address. The ID is made from the provider and
the item, so one item is one source however often it is offered. A workspace reads at most twenty.

Once accepted, a session is told which documents its workspace has (in its instructions, where the tool is
described) and reads one with `source_read`: the source's ID, and optionally an item under it. A page or document
comes as text, a folder or database as its items. **A source is the item that was lent and what is under it**: the
host checks an item's ancestry with the provider and refuses what is beside it. An answer is at most 96 KB.

The read is made by the lender's host with the account it keeps, as for an MCP call (`lent`, action
`source-read`), under the same three conditions. This includes a read for the lender's own session on another
of their hosts that doesn't keep the account.

## Proposed

- **A document is read with its lender's account, for every member.** A Pikibun server read "as members" by
  default: each session's owner needed their own account with the provider. Here whoever lends a document lends
  their account's reach of it, to every member, through their host. It is what "lent" means in decision 6, and it
  is a wider grant than the server's default.
- **A sign-in stays on one host.** Git tokens pass between the hosts a person trusts; these don't. For OAuth that
  is decision 6's own rule: a refresh token that works once can't be kept by two hosts. For a token or a document
  secret it is a choice, made so that both kinds behave alike. The person's other hosts reach the server or
  document through the one that keeps it. The cost: a lent server or document is unreachable while that one host
  is off ([a person's records](personal-records.md)).
- **OAuth by a page that comes back to the host.** It needs no server, and it means a host accepts a connection on
  loopback for ten minutes. The address pasted by hand is as secret as the sign-in until it is used.
- **The lender says which tools only read.** A Pikibun server let a workspace's owners and admins mark them. Here
  the offer carries no such list: it is the lender's host that would be asked to run them.
- **Only public `https://` addresses.** A person can't keep an MCP server that runs on their own computer or
  network, even for their own sessions.
- **Any member lends**, an owner or admin accepts, as for every offer. A workspace's owners no longer add a server
  or a source themselves, except by lending their own.
- **The app has a screen for what a host and the logs know**, which is less than a Pikibun server's had: no sign-in per
  member, no HTTP API given as tools, no single tool turned off for a workspace. The workspace's page doesn't list a
  lent server's tools: its log doesn't hold them, and only a member's host may ask the lender's for them.

## From the command line and the app

```
pikibun mesh mcp                                   the servers this host keeps
pikibun mesh mcp add NAME URL [--token-file F | --header NAME | --oauth | --no-sign-in]
pikibun mesh mcp sign-in NAME [--address URL]
pikibun mesh mcp tools NAME [--reads TOOL]...
pikibun mesh mcp use NAME [--off]
pikibun mesh mcp lend WORKSPACE NAME [--withdraw]
pikibun mesh mcp remove NAME

pikibun mesh sources                               the document accounts this host keeps
pikibun mesh source notion | google-drive | feishu APP_ID [--lark]      (the secret on standard input)
pikibun mesh source PROVIDER --remove
pikibun mesh source lend WORKSPACE PROVIDER LINK [--withdraw]
```

Forgetting a server or an account withdraws what was lent of it. The app's door answers
`/api/mcp-connections` and what is under it, `/api/workspaces/:workspace/mcp-servers`, `/api/source-accounts`
and `/api/workspaces/:workspace/sources` ([the map](mesh-app-screens.md#the-map) has each).

## What was checked

`tests/mesh-mcp.test.ts`, against a stand-in for an MCP server and its authorization server:

- The offer and the request between hosts, strictly parsed; the prefix made from a name.
- A host keeping a server by a token, refusing a plain `http://` address and a header it may not set; the tools it
  lists, with one it can't offer left out; a call; a server that refuses the sign-in, kept with what it said.
- OAuth: the address to open and what it carries; a callback with another sign-in's state and one the page
  refused; the listener answering and then gone; two calls at once renewing an expired sign-in once; the address
  pasted by hand.
- Three hosts: a lent server's tools on the lender's host and on another member's; a call from that host made by
  the lender's, with the lender's token; refusals for a host outside the workspace, for a viewer's session, for a
  member whose sessions the asking host doesn't take; forgetting a server withdraws it.
- Two hosts of one person: the server's tools on the host that doesn't keep it, and a call from that host made
  by the other with its token. Once the keeping host is off in the workspace, the call fails, saying none of the
  person's other hosts could be reached.
- A server used in its person's own sessions: its tools on both their hosts, in a workspace it isn't lent to and in
  their personal one; refusals for another member's message, session and host; a workspace's server of the same
  prefix taking its place without taking its calls; turning it off. An open session gets it from its owner's next
  message, and another member's message in that session runs none of it. Nor does a message another session's agent
  sends as the owner, or a schedule made or rewritten in one, while a schedule the owner made does; once the server is
  lent to the workspace, all of them run it, and another member's message too.
- A session whose model calls two of a lent server's tools by name, and whose invalid arguments never leave the
  host.
- `pikibun mesh mcp` against a running host, and the app's door.

`tests/mesh-documents.test.ts`, against a stand-in for Notion's API:

- The offer, strictly parsed, and which a workspace reads.
- A host keeping an account, refusing a provider it can't, a malformed secret and one Notion rejects; a link
  resolved; a page read as text with its child pages listed; an item under it; an item beside it refused.
- Hosts: a lent document read on the lender's host and, through it, from another member's; the same refusals as
  above; the provider rejecting the account reaching the session that asked; forgetting an account withdraws what
  it read.
- Two hosts of one person: a lent document read for their session on the host that keeps no account, by the
  other.
- A session whose model calls `source_read`.
- `pikibun mesh source` and the app's door.

## Not built, not checked

- **Any real MCP server, authorization server or document provider.** Google Drive and Feishu ran against nothing:
  their code is the Pikibun server's, moved to the host with its refusals reworded, and only Notion's was driven.
- **OAuth in a real browser**, and a server that needs a registered client. Discovery, registration and the
  authorization page were checked against ElevenLabs, Higgsfield, Runway, Notion and Tripo Studio
  ([phase 1](mesh-brought-back.md#phase-1-remote-mcp-servers-built)); nobody signed in.
- **Signing in to a real document provider**: the sign-in was driven against a stand-in for Dropbox's token
  endpoint only, and the Dropbox and OneDrive readers ran against nothing. Tencent Docs isn't built.
- **An HTTP API given as tools**, which a Pikibun server took beside MCP servers.
- **A server on a private address.**
- **A Read-only message running a tool marked as reading**: the mark reaches the session's tool list, and no check
  sent such a message.
- **The app's screens against a running host.** The profile's and the workspace's MCP screens were rewritten for the
  door's answers and are tested against stand-ins for them; the door itself is tested against a host. The documents'
  workspace screen was not rewritten.
- **Passing a sign-in between a person's trusted hosts**, by choice ([Proposed](#proposed)).
